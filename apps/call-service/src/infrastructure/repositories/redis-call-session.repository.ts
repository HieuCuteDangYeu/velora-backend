import { Inject, Injectable } from '@nestjs/common';
import Redis from 'ioredis';
import { CallSession } from '../../domain/entities/call-session.entity';
import {
  type CallActivationTransition,
  type CallAnswerOutboxEvent,
  type CallAnswerTransition,
  type CallExpiryTransition,
  type GroupInvitationOutboxEvent,
  type GroupInvitationRejection,
  type CallJoinTransition,
  type CallTerminalOutboxEvent,
  type CallTerminalTransition,
  ICallSessionRepository,
} from '../../domain/interfaces/call-session.repository.interface';

const SESSION_TTL_SECONDS = 60 * 60 * 6;
const ANSWER_ACCEPT_LEASE_MS = 10_000;
const ANSWER_EVENT_PUBLICATION_LEASE_MS = 10_000;
const TERMINAL_EVENT_PUBLICATION_LEASE_MS = 10_000;
const EXPIRING_CALLS_KEY = 'call:sessions:expiring';
const ANSWER_EVENT_OUTBOX_KEY = 'call:sessions:answer-events';
const GROUP_INVITATION_EVENT_OUTBOX_KEY =
  'call:sessions:group-invitation-events';
const TERMINAL_EVENT_OUTBOX_KEY = 'call:sessions:terminal-events';
// Calls whose terminal event is published and whose history is not recorded.
const HISTORY_EVENT_OUTBOX_KEY = 'call:sessions:history-events';
const HISTORY_EVENT_LEASE_MS = 30_000;
const ACTIVE_CALLS_KEY = 'call:sessions:active';
const ACTIVE_CALLS_BY_USER_KEY = 'call:sessions:active-by-user';
// ponytail: Conservative source-only cap; replace with E07 measured SFU limit.
const GROUP_VOICE_PROVISIONAL_MAX_PARTICIPANTS = 8;
const activeGroupConversationKey = (conversationId: string) =>
  `call:conversation:${conversationId}:active-group`;

const LIVE_ACTIVE_CALL_ID_LUA = `
local function liveActiveCallId(indexKey, userId)
  local callId = redis.call('HGET', indexKey, userId)
  if not callId then return nil end
  local raw = redis.call('GET', 'call:' .. callId .. ':session')
  if not raw or cjson.decode(raw).status ~= 'active' then
    redis.call('HDEL', indexKey, userId)
    return nil
  end
  return callId
end
`;

const CREATE_ACTIVE_GROUP_SESSION_SCRIPT = `
${LIVE_ACTIVE_CALL_ID_LUA}
if liveActiveCallId(KEYS[3], ARGV[2]) then return 0 end
local existingCallId = redis.call('GET', KEYS[4])
if existingCallId then
  local existing = redis.call('GET', 'call:' .. existingCallId .. ':session')
  if existing and cjson.decode(existing).status == 'active' then return 0 end
end
redis.call('SET', KEYS[1], ARGV[1], 'EX', ${SESSION_TTL_SECONDS})
redis.call('ZADD', KEYS[2], ARGV[3], ARGV[4])
redis.call('HSET', KEYS[3], ARGV[2], ARGV[4])
redis.call('SET', KEYS[4], ARGV[4], 'EX', ${SESSION_TTL_SECONDS})
return 1
`;

const JOIN_PARTICIPANT_SCRIPT = `
${LIVE_ACTIVE_CALL_ID_LUA}
local raw = redis.call('GET', KEYS[1])
if not raw then return {'not_found'} end

local session = cjson.decode(raw)
local now = ARGV[1]
local userId = ARGV[2]
local actionId = ARGV[4] or ''
local allowLateJoin = session.isGroupCall and ARGV[5] == '1'
local invitation = (session.groupInvitations or {})[userId]
if session.expiresAt and session.expiresAt <= now and (session.status == 'initiated' or session.status == 'ringing') then
  session.status = 'ended'
  session.terminalReason = 'no_answer'
  session.terminalActorId = session.initiatorId
  session.terminalEventPublishedAt = cjson.null
  session.terminalEventPublishLeaseUntil = cjson.null
  session.endedAt = now
  session.updatedAt = now
  session.lifecycleRevision = (session.lifecycleRevision or 0) + 1
  local ttl = redis.call('TTL', KEYS[1])
  if ttl < 1 then ttl = ${SESSION_TTL_SECONDS} end
  local encoded = cjson.encode(session)
  redis.call('SET', KEYS[1], encoded, 'EX', ttl)
  redis.call('ZREM', KEYS[2], session.callId)
  redis.call('ZREM', KEYS[3], session.callId)
  redis.call('ZREM', KEYS[4], session.callId)
  redis.call('ZADD', KEYS[6], ARGV[3], session.callId)
  if redis.call('HGET', KEYS[5], session.initiatorId) == session.callId then
    redis.call('HDEL', KEYS[5], session.initiatorId)
  end
  if redis.call('HGET', KEYS[5], session.targetUserId) == session.callId then
    redis.call('HDEL', KEYS[5], session.targetUserId)
  end
  return {'expired', encoded, '0'}
end
local isInvited = userId == session.initiatorId or userId == session.targetUserId
for _, invitedUserId in ipairs(session.invitedUserIds or {}) do
  if invitedUserId == userId then
    isInvited = true
    break
  end
end
if not isInvited and not allowLateJoin then
  return {'forbidden', raw, '0'}
end
if session.status == 'ended' or session.status == 'cancelled' or session.status == 'rejected' then
  return {'terminal', raw, '0'}
end
for _, declinedUserId in ipairs(session.declinedUserIds or {}) do
  if declinedUserId == userId and not allowLateJoin then return {'declined', raw, '0'} end
end
local isAlreadyParticipant = false
for _, participantId in ipairs(session.participantIds or {}) do
  if participantId == userId then
    isAlreadyParticipant = true
    break
  end
end
-- The creator's original seat is exempt from invitation/action-id checks, but a
-- creator who left and re-enters is an ordinary member in every way.
local guestLike = userId ~= session.initiatorId or not isAlreadyParticipant
local invitationExpiresAt = invitation and invitation.expiresAt or session.expiresAt
local recovering = isAlreadyParticipant and actionId ~= '' and
   (session.groupConfirmedAnswerActionIds or {})[userId] == actionId
if session.isGroupCall and not allowLateJoin and guestLike and
   invitation and invitation.invitationId ~= (ARGV[7] ~= '' and ARGV[7] or session.callId) and
   not (ARGV[7] == '' and recovering) then
  return {'invitation_expired', raw, '0'}
end
if session.isGroupCall and not isAlreadyParticipant and not allowLateJoin and invitationExpiresAt and invitationExpiresAt <= now then
  return {'invitation_expired', raw, '0'}
end
if session.isGroupCall and not isAlreadyParticipant and #session.participantIds >= tonumber(ARGV[6]) then
  return {'full', raw, '0'}
end
if session.isGroupCall then
  if guestLike then
    local winningActionId = (session.groupAnswerActionIds or {})[userId]
    if actionId ~= '' and winningActionId and winningActionId ~= actionId then
      return {'answered_elsewhere', raw, '0'}
    end
    if actionId == '' then
      return {'forbidden', raw, '0'}
    end
  end
  local activeCallId = liveActiveCallId(KEYS[5], userId)
  if activeCallId and activeCallId ~= session.callId then
    return {'busy', raw, '0'}
  end
end

local joinedNow = not isAlreadyParticipant
local supersededInvitationId = nil
if allowLateJoin and joinedNow and guestLike then
  if invitation and invitation.status == 'ringing' and ARGV[7] ~= '' and invitation.invitationId ~= ARGV[7] then
    local outboxType = redis.call('TYPE', KEYS[7]).ok
    if outboxType ~= 'none' and outboxType ~= 'zset' then return redis.error_reply('Invalid group invitation outbox type') end
    supersededInvitationId = invitation.invitationId
  end
  session.groupInvitations = session.groupInvitations or {}
  session.groupInvitations[userId] = {invitationId = ARGV[7] ~= '' and ARGV[7] or session.callId,
    sentAt = now, expiresAt = session.expiresAt or now, status = 'joining'}
  invitation = session.groupInvitations[userId]
  -- A fresh private identity rings nowhere, so its join needs no
  -- answered-elsewhere push (see CONFIRM_GROUP_INVITATION_JOIN_SCRIPT).
  if ARGV[7] ~= '' then invitation.lateJoin = true end
end
if joinedNow then
  table.insert(session.participantIds, userId)
  if session.isGroupCall then
    local remainingDeclined = {}
    for _, declinedUserId in ipairs(session.declinedUserIds or {}) do
      if declinedUserId ~= userId then table.insert(remainingDeclined, declinedUserId) end
    end
    session.declinedUserIds = remainingDeclined
  end
end
if session.isGroupCall and guestLike and actionId ~= '' then
  session.groupAnswerActionIds = session.groupAnswerActionIds or {}
  session.groupAnswerActionIds[userId] = actionId
  if invitation and not recovering then invitation.status = 'joining' end
end
if userId == session.targetUserId and session.status == 'initiated' then
  session.status = 'ringing'
end
session.updatedAt = now
session.lifecycleRevision = (session.lifecycleRevision or 0) + 1

local ttl = redis.call('TTL', KEYS[1])
if ttl < 1 then ttl = ${SESSION_TTL_SECONDS} end
local encoded = cjson.encode(session)
redis.call('SET', KEYS[1], encoded, 'EX', ttl)
if session.isGroupCall then
  redis.call('HSET', KEYS[5], userId, session.callId)
end
if supersededInvitationId then
  redis.call('ZADD', KEYS[7], ARGV[3], cjson.encode({event = 'call.rejected', callId = session.callId, userId = userId, invitationId = supersededInvitationId, reason = 'answered_elsewhere', lifecycleRevision = session.lifecycleRevision, at = now}))
end
return {'joined', encoded, joinedNow and '1' or '0'}
`;

const CONFIRM_GROUP_INVITATION_JOIN_SCRIPT = `
local raw = redis.call('GET', KEYS[1])
if not raw then return 0 end
local session = cjson.decode(raw)
local userId = ARGV[1]
local actionId = ARGV[2]
if not session.isGroupCall or session.status ~= 'active' or
   (session.groupAnswerActionIds or {})[userId] ~= actionId then return 0 end
local joined = false
for _, participantId in ipairs(session.participantIds or {}) do
  if participantId == userId then joined = true break end
end
if not joined then return 0 end
session.groupConfirmedAnswerActionIds = session.groupConfirmedAnswerActionIds or {}
if session.groupConfirmedAnswerActionIds[userId] == actionId then return 1 end
session.groupConfirmedAnswerActionIds[userId] = actionId
local invitation = (session.groupInvitations or {})[userId]
if invitation then invitation.status = 'in_call' end
session.updatedAt = ARGV[3]
session.lifecycleRevision = (session.lifecycleRevision or 0) + 1
local ttl = redis.call('TTL', KEYS[1])
if ttl < 1 then ttl = ${SESSION_TTL_SECONDS} end
redis.call('SET', KEYS[1], cjson.encode(session), 'EX', ttl)
-- call.answered only tells the joiner's other devices to stop ringing for this
-- invitation. A late join's identity was minted for the joining device alone
-- (any older ringing invitation already got call.rejected answered_elsewhere),
-- and the joiner's own phone reads an "active" push for its outgoing call as
-- answered elsewhere and hangs up, so nobody could rejoin a group call.
if not (invitation and invitation.lateJoin) then
  redis.call('ZADD', KEYS[2], ARGV[4], cjson.encode({
    event = 'call.answered', callId = session.callId, userId = userId,
    actionId = actionId, lifecycleRevision = session.lifecycleRevision, at = ARGV[3],
    invitationId = invitation and invitation.invitationId or nil
  }))
end
return 1
`;

const ABORT_GROUP_INVITATION_JOIN_SCRIPT = `
local raw = redis.call('GET', KEYS[1])
if not raw then return 0 end
local session = cjson.decode(raw)
local userId = ARGV[1]
local actionId = ARGV[2]
if not session.isGroupCall or session.status ~= 'active' or
   (session.groupAnswerActionIds or {})[userId] ~= actionId or
   (session.groupConfirmedAnswerActionIds or {})[userId] == actionId then return 0 end
local remaining = {}
local joined = false
for _, participantId in ipairs(session.participantIds or {}) do
  if participantId == userId then joined = true else table.insert(remaining, participantId) end
end
if not joined then return 0 end
session.participantIds = remaining
session.groupAnswerActionIds[userId] = nil
local invitation = (session.groupInvitations or {})[userId]
if invitation then invitation.status = 'ringing' end
session.updatedAt = ARGV[3]
session.lifecycleRevision = (session.lifecycleRevision or 0) + 1
local ttl = redis.call('TTL', KEYS[1])
if ttl < 1 then ttl = ${SESSION_TTL_SECONDS} end
redis.call('SET', KEYS[1], cjson.encode(session), 'EX', ttl)
if redis.call('HGET', KEYS[2], userId) == session.callId then
  redis.call('HDEL', KEYS[2], userId)
end
return 1
`;

const REJECT_GROUP_INVITATION_SCRIPT = `
local raw = redis.call('GET', KEYS[1])
if not raw then return {'not_found'} end
local session = cjson.decode(raw)
local userId = ARGV[1]
local now = ARGV[2]
local invitation = (session.groupInvitations or {})[userId]
if invitation and invitation.invitationId ~= (ARGV[5] ~= '' and ARGV[5] or session.callId) then
  return {'terminal', raw}
end
if not session.isGroupCall then
  return {'forbidden', raw}
end
local invited = false
for _, invitedUserId in ipairs(session.invitedUserIds or {}) do
  if invitedUserId == userId then invited = true break end
end
if not invited then return {'forbidden', raw} end
local invitationExpiresAt = invitation and invitation.expiresAt or session.expiresAt
if session.status ~= 'active' or (invitationExpiresAt and invitationExpiresAt <= now) then
  return {'terminal', raw}
end
for _, participantId in ipairs(session.participantIds or {}) do
  if participantId == userId then return {'active', raw} end
end
for _, declinedUserId in ipairs(session.declinedUserIds or {}) do
  if declinedUserId == userId then return {'already_rejected', raw} end
end
session.declinedUserIds = session.declinedUserIds or {}
table.insert(session.declinedUserIds, userId)
if invitation then invitation.status = ARGV[4] == 'busy' and 'busy' or 'declined' end
session.updatedAt = now
session.lifecycleRevision = (session.lifecycleRevision or 0) + 1
local ttl = redis.call('TTL', KEYS[1])
if ttl < 1 then ttl = ${SESSION_TTL_SECONDS} end
local encoded = cjson.encode(session)
redis.call('SET', KEYS[1], encoded, 'EX', ttl)
redis.call('ZADD', KEYS[2], ARGV[3], cjson.encode({
  event = 'call.rejected', callId = session.callId, userId = userId,
  reason = ARGV[4], lifecycleRevision = session.lifecycleRevision, at = now,
  invitationId = invitation and invitation.invitationId or nil
}))
return {'rejected', encoded}
`;

const CLAIM_GROUP_INVITATION_EVENTS_SCRIPT = `
local events = redis.call('ZRANGEBYSCORE', KEYS[1], '-inf', ARGV[1], 'LIMIT', 0, tonumber(ARGV[3]))
for _, event in ipairs(events) do
  redis.call('ZADD', KEYS[1], ARGV[2], event)
end
return events
`;

const INVITE_GROUP_MEMBER_SCRIPT = `
${LIVE_ACTIVE_CALL_ID_LUA}
local raw = redis.call('GET', KEYS[1])
if not raw then return {'terminal'} end
local session = cjson.decode(raw)
if not session.isGroupCall or session.status ~= 'active' then return {'terminal', raw} end
local actorJoined = false
for _, id in ipairs(session.participantIds or {}) do
  if id == ARGV[1] then actorJoined = true end
  if id == ARGV[2] then return {'joined', raw} end
end
if not actorJoined or ARGV[1] == ARGV[2] then return {'forbidden', raw} end
local priorRequest = redis.call('GET', KEYS[4])
if priorRequest then return {priorRequest == 'busy' and 'busy' or 'already_sent', raw} end
local previous = (session.groupInvitations or {})[ARGV[2]]
if previous and previous.requestId == ARGV[3] then return {previous.status == 'busy' and 'busy' or 'already_sent', raw} end
if previous and (previous.status == 'joining' or previous.status == 'in_call' or
   (previous.status == 'ringing' and previous.expiresAt > ARGV[5])) then return {'cooldown', raw} end
if previous and ARGV[8] < previous.sentAt then return {'cooldown', raw} end
if #session.participantIds >= ${GROUP_VOICE_PROVISIONAL_MAX_PARTICIPANTS} then return {'full', raw} end
local outboxType = redis.call('TYPE', KEYS[3]).ok
if outboxType ~= 'none' and outboxType ~= 'zset' then return redis.error_reply('Invalid group invitation outbox type') end
local busyCall = liveActiveCallId(KEYS[2], ARGV[2])
local status = busyCall and busyCall ~= session.callId and 'busy' or 'ringing'
session.groupInvitations = session.groupInvitations or {}
session.groupInvitations[ARGV[2]] = {invitationId = ARGV[4], requestId = ARGV[3], sentAt = ARGV[5], expiresAt = ARGV[6], status = status}
local invited = false
for _, id in ipairs(session.invitedUserIds or {}) do if id == ARGV[2] then invited = true end end
if not invited then table.insert(session.invitedUserIds, ARGV[2]) end
local remaining = {}
for _, id in ipairs(session.declinedUserIds or {}) do if id ~= ARGV[2] then table.insert(remaining, id) end end
session.declinedUserIds = remaining
session.groupAnswerActionIds = session.groupAnswerActionIds or {}
session.groupConfirmedAnswerActionIds = session.groupConfirmedAnswerActionIds or {}
session.groupAnswerActionIds[ARGV[2]] = nil
session.groupConfirmedAnswerActionIds[ARGV[2]] = nil
session.lifecycleRevision = (session.lifecycleRevision or 0) + 1
session.updatedAt = ARGV[5]
local ttl = redis.call('TTL', KEYS[1])
if ttl < 1 then ttl = ${SESSION_TTL_SECONDS} end
local encoded = cjson.encode(session)
redis.call('SET', KEYS[1], encoded, 'EX', ttl)
redis.call('SET', KEYS[4], status, 'EX', ttl)
if status == 'ringing' then
  redis.call('ZADD', KEYS[3], ARGV[7], cjson.encode({event = 'call.initiated', callId = session.callId, userId = ARGV[2], invitationId = ARGV[4], expiresAt = ARGV[6], lifecycleRevision = session.lifecycleRevision, at = ARGV[5]}))
end
return {status == 'busy' and 'busy' or 'sent', encoded}
`;

const EXPIRE_GROUP_INVITATIONS_SCRIPT = `
local raw = redis.call('GET', KEYS[1])
if not raw then return '' end
local session = cjson.decode(raw)
if not session.isGroupCall or session.status ~= 'active' then return '' end
local outboxType = redis.call('TYPE', KEYS[2]).ok
if outboxType ~= 'none' and outboxType ~= 'zset' then return redis.error_reply('Invalid group invitation outbox type') end
local changed = false
for id, invitation in pairs(session.groupInvitations or {}) do
  if invitation.status == 'ringing' and invitation.expiresAt <= ARGV[1] then
    invitation.status = 'expired'
    session.lifecycleRevision = (session.lifecycleRevision or 0) + 1
    redis.call('ZADD', KEYS[2], ARGV[2], cjson.encode({event = 'call.rejected', callId = session.callId, userId = id, invitationId = invitation.invitationId, reason = 'timeout', lifecycleRevision = session.lifecycleRevision, at = ARGV[1]}))
    changed = true
  end
end
if not changed then return raw end
session.updatedAt = ARGV[1]
local ttl = redis.call('TTL', KEYS[1])
if ttl < 1 then ttl = ${SESSION_TTL_SECONDS} end
local encoded = cjson.encode(session)
redis.call('SET', KEYS[1], encoded, 'EX', ttl)
return encoded
`;

const CLAIM_INCOMING_ANSWER_SCRIPT = `
${LIVE_ACTIVE_CALL_ID_LUA}
local raw = redis.call('GET', KEYS[1])
if not raw then return {'not_found'} end

local session = cjson.decode(raw)
local now = ARGV[1]
local userId = ARGV[2]
local actionId = ARGV[3]
local acceptingLeaseUntil = ARGV[4]
local acceptingLeaseUntilMs = ARGV[5]
if userId ~= session.targetUserId then
  return {'forbidden', raw, '0'}
end
if session.expiresAt and session.expiresAt <= now and (session.status == 'initiated' or session.status == 'ringing') then
  session.status = 'ended'
  session.terminalReason = 'no_answer'
  session.terminalActorId = session.initiatorId
  session.terminalEventPublishedAt = cjson.null
  session.terminalEventPublishLeaseUntil = cjson.null
  session.endedAt = now
  session.updatedAt = now
  session.lifecycleRevision = (session.lifecycleRevision or 0) + 1
  local ttl = redis.call('TTL', KEYS[1])
  if ttl < 1 then ttl = ${SESSION_TTL_SECONDS} end
  local encoded = cjson.encode(session)
  redis.call('SET', KEYS[1], encoded, 'EX', ttl)
  redis.call('ZREM', KEYS[2], session.callId)
  redis.call('ZREM', KEYS[3], session.callId)
  redis.call('ZREM', KEYS[4], session.callId)
  redis.call('ZADD', KEYS[6], ARGV[6], session.callId)
  if redis.call('HGET', KEYS[5], session.initiatorId) == session.callId then
    redis.call('HDEL', KEYS[5], session.initiatorId)
  end
  if redis.call('HGET', KEYS[5], session.targetUserId) == session.callId then
    redis.call('HDEL', KEYS[5], session.targetUserId)
  end
  return {'expired', encoded, '0'}
end
if session.status == 'accepting' or session.status == 'active' then
  if session.answerActionId == actionId then
    return {'already_accepted', raw, '0'}
  end
  return {'answered_elsewhere', raw, '0'}
end
if session.status == 'ended' or session.status == 'cancelled' or session.status == 'rejected' then
  return {'terminal', raw, '0'}
end
local targetActiveCallId = liveActiveCallId(KEYS[5], session.targetUserId)
local initiatorActiveCallId = liveActiveCallId(KEYS[5], session.initiatorId)
if (targetActiveCallId and targetActiveCallId ~= session.callId) or
   (initiatorActiveCallId and initiatorActiveCallId ~= session.callId) then
  return {'busy', raw, '0'}
end

local isParticipant = false
for _, participantId in ipairs(session.participantIds or {}) do
  if participantId == userId then
    isParticipant = true
    break
  end
end
if not isParticipant then
  table.insert(session.participantIds, userId)
end
session.status = 'accepting'
session.answerActionId = actionId
session.answerLeaseExpiresAt = acceptingLeaseUntil
session.answeredAt = now
session.updatedAt = now
session.lifecycleRevision = (session.lifecycleRevision or 0) + 1

local ttl = redis.call('TTL', KEYS[1])
if ttl < 1 then ttl = ${SESSION_TTL_SECONDS} end
local encoded = cjson.encode(session)
redis.call('SET', KEYS[1], encoded, 'EX', ttl)
redis.call('ZADD', KEYS[2], acceptingLeaseUntilMs, session.callId)
return {'accepted', encoded, '0'}
`;

const ACTIVATE_INCOMING_ANSWER_SCRIPT = `
${LIVE_ACTIVE_CALL_ID_LUA}
local raw = redis.call('GET', KEYS[1])
if not raw then return {'not_found'} end

local session = cjson.decode(raw)
local now = ARGV[1]
local nowMs = ARGV[2]
local userId = ARGV[3]
local actionId = ARGV[4]
if userId ~= session.targetUserId then
  return {'forbidden', raw}
end
if session.status == 'active' then
  if session.answerActionId == actionId then
    return {'already_accepted', raw}
  end
  return {'answered_elsewhere', raw}
end
if session.status == 'ended' or session.status == 'cancelled' or session.status == 'rejected' then
  return {'terminal', raw}
end
if session.status ~= 'accepting' or session.answerActionId ~= actionId then
  return {'answered_elsewhere', raw}
end
local targetActiveCallId = liveActiveCallId(KEYS[5], session.targetUserId)
local initiatorActiveCallId = liveActiveCallId(KEYS[5], session.initiatorId)
if (targetActiveCallId and targetActiveCallId ~= session.callId) or
   (initiatorActiveCallId and initiatorActiveCallId ~= session.callId) then
  return {'busy', raw}
end
if session.answerLeaseExpiresAt and session.answerLeaseExpiresAt <= now then
  session.status = 'ended'
  session.terminalReason = 'media_unavailable'
  session.terminalActorId = userId
  session.terminalEventPublishedAt = cjson.null
  session.terminalEventPublishLeaseUntil = cjson.null
  session.endedAt = now
  session.updatedAt = now
  session.lifecycleRevision = (session.lifecycleRevision or 0) + 1
  local ttl = redis.call('TTL', KEYS[1])
  if ttl < 1 then ttl = ${SESSION_TTL_SECONDS} end
  local encoded = cjson.encode(session)
  redis.call('SET', KEYS[1], encoded, 'EX', ttl)
  redis.call('ZREM', KEYS[2], session.callId)
  redis.call('ZREM', KEYS[3], session.callId)
  redis.call('ZREM', KEYS[4], session.callId)
  redis.call('ZADD', KEYS[6], nowMs, session.callId)
  if redis.call('HGET', KEYS[5], session.initiatorId) == session.callId then
    redis.call('HDEL', KEYS[5], session.initiatorId)
  end
  if redis.call('HGET', KEYS[5], session.targetUserId) == session.callId then
    redis.call('HDEL', KEYS[5], session.targetUserId)
  end
  return {'terminal', encoded}
end

session.status = 'active'
session.answerLeaseExpiresAt = cjson.null
session.answerEventPublishedAt = cjson.null
session.answerEventPublishLeaseUntil = cjson.null
session.updatedAt = now
session.lifecycleRevision = (session.lifecycleRevision or 0) + 1
local ttl = redis.call('TTL', KEYS[1])
if ttl < 1 then ttl = ${SESSION_TTL_SECONDS} end
local encoded = cjson.encode(session)
redis.call('SET', KEYS[1], encoded, 'EX', ttl)
redis.call('ZREM', KEYS[2], session.callId)
redis.call('ZADD', KEYS[3], nowMs, session.callId)
redis.call('ZADD', KEYS[4], nowMs, session.callId)
redis.call('HSET', KEYS[5], session.initiatorId, session.callId)
redis.call('HSET', KEYS[5], session.targetUserId, session.callId)
return {'accepted', encoded}
`;

const CLAIM_PENDING_ANSWER_EVENTS_SCRIPT = `
local nowMs = ARGV[1]
local now = ARGV[2]
local leaseUntilMs = ARGV[3]
local leaseUntil = ARGV[4]
local limit = tonumber(ARGV[5])
local keyPrefix = ARGV[6]
local keySuffix = ARGV[7]
local callIds = redis.call('ZRANGEBYSCORE', KEYS[1], '-inf', nowMs, 'LIMIT', 0, limit)
local results = {}

for _, callId in ipairs(callIds) do
  local callKey = keyPrefix .. callId .. keySuffix
  local raw = redis.call('GET', callKey)
  if not raw then
    redis.call('ZREM', KEYS[1], callId)
  else
    local session = cjson.decode(raw)
    local eventLeaseExpired = not session.answerEventPublishLeaseUntil or
      session.answerEventPublishLeaseUntil == cjson.null or
      session.answerEventPublishLeaseUntil <= now
    local answerEventIsPending = not session.answerEventPublishedAt or
      session.answerEventPublishedAt == cjson.null
    if session.status == 'active' and session.answerActionId and
       answerEventIsPending and eventLeaseExpired then
      session.answerEventPublishLeaseUntil = leaseUntil
      session.updatedAt = now
      local ttl = redis.call('TTL', callKey)
      if ttl < 1 then ttl = ${SESSION_TTL_SECONDS} end
      local encoded = cjson.encode(session)
      redis.call('SET', callKey, encoded, 'EX', ttl)
      redis.call('ZADD', KEYS[1], leaseUntilMs, callId)
      table.insert(results, encoded)
    elseif session.status ~= 'active' or not answerEventIsPending then
      redis.call('ZREM', KEYS[1], callId)
    end
  end
end

return results
`;

const MARK_ANSWER_EVENT_PUBLISHED_SCRIPT = `
local raw = redis.call('GET', KEYS[1])
if not raw then return 0 end

local session = cjson.decode(raw)
if session.answerActionId ~= ARGV[1] or
   (session.answerEventPublishedAt and session.answerEventPublishedAt ~= cjson.null) then
  return 0
end
session.answerEventPublishedAt = ARGV[2]
session.answerEventPublishLeaseUntil = cjson.null
session.updatedAt = ARGV[2]
local ttl = redis.call('TTL', KEYS[1])
if ttl < 1 then ttl = ${SESSION_TTL_SECONDS} end
redis.call('SET', KEYS[1], cjson.encode(session), 'EX', ttl)
redis.call('ZREM', KEYS[2], session.callId)
return 1
`;

const CLAIM_PENDING_TERMINAL_EVENTS_SCRIPT = `
local nowMs = ARGV[1]
local now = ARGV[2]
local leaseUntilMs = ARGV[3]
local leaseUntil = ARGV[4]
local limit = tonumber(ARGV[5])
local keyPrefix = ARGV[6]
local keySuffix = ARGV[7]
local callIds = redis.call('ZRANGEBYSCORE', KEYS[1], '-inf', nowMs, 'LIMIT', 0, limit)
local results = {}

for _, callId in ipairs(callIds) do
  local callKey = keyPrefix .. callId .. keySuffix
  local raw = redis.call('GET', callKey)
  if not raw then
    redis.call('ZREM', KEYS[1], callId)
  else
    local session = cjson.decode(raw)
    local isTerminal = session.status == 'ended' or session.status == 'cancelled' or session.status == 'rejected'
    local eventLeaseExpired = not session.terminalEventPublishLeaseUntil or
      session.terminalEventPublishLeaseUntil == cjson.null or
      session.terminalEventPublishLeaseUntil <= now
    local eventIsPending = not session.terminalEventPublishedAt or
      session.terminalEventPublishedAt == cjson.null
    if isTerminal and eventIsPending and eventLeaseExpired then
      session.terminalEventPublishLeaseUntil = leaseUntil
      session.updatedAt = now
      local ttl = redis.call('TTL', callKey)
      if ttl < 1 then ttl = ${SESSION_TTL_SECONDS} end
      local encoded = cjson.encode(session)
      redis.call('SET', callKey, encoded, 'EX', ttl)
      redis.call('ZADD', KEYS[1], leaseUntilMs, callId)
      table.insert(results, encoded)
    elseif not isTerminal or not eventIsPending then
      redis.call('ZREM', KEYS[1], callId)
    end
  end
end

return results
`;

const MARK_TERMINAL_EVENT_PUBLISHED_SCRIPT = `
local raw = redis.call('GET', KEYS[1])
if not raw then return 0 end

local session = cjson.decode(raw)
local isTerminal = session.status == 'ended' or session.status == 'cancelled' or session.status == 'rejected'
if not isTerminal or tostring(session.lifecycleRevision or 0) ~= ARGV[1] or
   (session.terminalEventPublishedAt and session.terminalEventPublishedAt ~= cjson.null) then
  return 0
end
session.terminalEventPublishedAt = ARGV[2]
session.terminalEventPublishLeaseUntil = cjson.null
session.updatedAt = ARGV[2]
local ttl = redis.call('TTL', KEYS[1])
if ttl < 1 then ttl = ${SESSION_TTL_SECONDS} end
redis.call('SET', KEYS[1], cjson.encode(session), 'EX', ttl)
redis.call('ZREM', KEYS[2], session.callId)
redis.call('ZADD', KEYS[3], ARGV[3], session.callId)
return 1
`;

// The ZSET score is the lease: a claimed call becomes due again only if it is
// not marked recorded before the lease ends. A missing session (expired TTL)
// can no longer be recorded and is dropped.
const CLAIM_PENDING_HISTORY_EVENTS_SCRIPT = `
local nowMs = ARGV[1]
local leaseUntilMs = ARGV[2]
local limit = tonumber(ARGV[3])
local keyPrefix = ARGV[4]
local keySuffix = ARGV[5]
local callIds = redis.call('ZRANGEBYSCORE', KEYS[1], '-inf', nowMs, 'LIMIT', 0, limit)
local results = {}

for _, callId in ipairs(callIds) do
  local raw = redis.call('GET', keyPrefix .. callId .. keySuffix)
  if not raw then
    redis.call('ZREM', KEYS[1], callId)
  else
    redis.call('ZADD', KEYS[1], leaseUntilMs, callId)
    table.insert(results, raw)
  end
end

return results
`;

const TRANSITION_TO_TERMINAL_SCRIPT = `
local raw = redis.call('GET', KEYS[1])
if not raw then return {'not_found'} end

local session = cjson.decode(raw)
local userId = ARGV[1]
local requestedReason = ARGV[2]
local now = ARGV[3]
local mode = ARGV[4]
local nowMs = ARGV[5]
local expectedAnswerActionId = ARGV[6]
local isTerminal = session.status == 'ended' or session.status == 'cancelled' or session.status == 'rejected'
local wasActive = session.status == 'active'

if mode == 'membership_removed' then
  if not session.isGroupCall then return {'forbidden', raw, '', '0'} end
  if isTerminal then return {'already_terminal', raw, session.terminalReason or '', '0'} end
  if not wasActive then return {'stale', raw, '', '0'} end
end

if mode == 'accept_failure' then
  if userId ~= session.targetUserId then
    return {'forbidden', raw, '', '0'}
  end
  if isTerminal then
    return {'already_terminal', raw, session.terminalReason or '', '0'}
  end
  if session.status == 'active' then
    if session.answerActionId == expectedAnswerActionId then
      return {'active', raw, '', '1'}
    end
    return {'stale', raw, '', '1'}
  end
  if session.status ~= 'accepting' or session.answerActionId ~= expectedAnswerActionId then
    return {'stale', raw, '', '0'}
  end
  session.status = 'ended'
  session.terminalReason = requestedReason ~= '' and requestedReason or 'media_unavailable'
elseif mode == 'reject' then
  if userId ~= session.targetUserId then
    return {'forbidden', raw, '', '0'}
  end
  if session.status == 'active' then
    return {'active', raw, '', '1'}
  end
  if isTerminal then
    return {'already_terminal', raw, session.terminalReason or '', '0'}
  end
  session.status = 'rejected'
  session.terminalReason = requestedReason ~= '' and requestedReason or 'rejected'
else
  local isParticipant = false
  for _, participantId in ipairs(session.participantIds or {}) do
    if participantId == userId then
      isParticipant = true
      break
    end
  end
  if mode == 'membership_removed' and not isParticipant then
    for _, id in ipairs(session.declinedUserIds or {}) do
      if id == userId then return {'already_terminal', raw, '', '0'} end
    end
    local invited = false
    for _, id in ipairs(session.invitedUserIds or {}) do
      if id == userId then invited = true break end
    end
    if not invited then return {'forbidden', raw, '', '0'} end
  elseif not isParticipant and mode ~= 'media_lost' then
    if session.isGroupCall and wasActive then
      for _, id in ipairs(session.declinedUserIds or {}) do
        if id == userId then return {'already_terminal', raw, 'left', '0'} end
      end
    end
    return {'forbidden', raw, '', '0'}
  end
  if isTerminal then
    return {'already_terminal', raw, session.terminalReason or '', '0'}
  end
  -- A group call has no host: leaving only removes this member. The call ends
  -- when the last participant goes.
  local othersInCall = 0
  for _, participantId in ipairs(session.participantIds or {}) do
    if participantId ~= userId then othersInCall = othersInCall + 1 end
  end
  -- 'media_lost' (server only) ends the whole call whoever is still in it: the
  -- media worker carrying the room died, so nobody can be left behind in it.
  if session.isGroupCall and othersInCall > 0 and mode ~= 'media_lost' then
    if mode == 'membership_removed' then
      local outboxType = redis.call('TYPE', KEYS[10]).ok
      if outboxType ~= 'none' and outboxType ~= 'zset' then
        return redis.error_reply('Invalid group invitation outbox type')
      end
    end
    local participantStateType = redis.call('TYPE', KEYS[7]).ok
    if participantStateType ~= 'none' and participantStateType ~= 'hash' then
      return redis.error_reply('Invalid call participant state type')
    end
    local mediaKeys = {}
    for _, mediaIndex in ipairs({
      {KEYS[8], 'call:' .. session.callId .. ':transport:'},
      {KEYS[9], 'call:' .. session.callId .. ':producer:'}
    }) do
      local indexKey = mediaIndex[1]
      local keyPrefix = mediaIndex[2]
      local indexType = redis.call('TYPE', indexKey).ok
      if indexType ~= 'none' and indexType ~= 'set' then
        return redis.error_reply('Invalid call media index type')
      end
      for _, mediaKey in ipairs(redis.call('SMEMBERS', indexKey)) do
        if string.sub(mediaKey, 1, #keyPrefix) == keyPrefix then
          local mediaRaw = redis.call('GET', mediaKey)
          if mediaRaw and cjson.decode(mediaRaw).userId == userId then
            table.insert(mediaKeys, {indexKey, mediaKey})
          end
        end
      end
    end
    local remaining = {}
    for _, participantId in ipairs(session.participantIds or {}) do
      if participantId ~= userId then table.insert(remaining, participantId) end
    end
    session.participantIds = remaining
    session.declinedUserIds = session.declinedUserIds or {}
    table.insert(session.declinedUserIds, userId)
    session.groupAnswerActionIds = session.groupAnswerActionIds or {}
    session.groupAnswerActionIds[userId] = nil
    session.groupConfirmedAnswerActionIds = session.groupConfirmedAnswerActionIds or {}
    session.groupConfirmedAnswerActionIds[userId] = nil
    local invitation = (session.groupInvitations or {})[userId]
    if invitation then invitation.status = 'left' end
    session.updatedAt = now
    session.lifecycleRevision = (session.lifecycleRevision or 0) + 1
    local ttl = redis.call('TTL', KEYS[1])
    if ttl < 1 then ttl = ${SESSION_TTL_SECONDS} end
    local encoded = cjson.encode(session)
    redis.call('SET', KEYS[1], encoded, 'EX', ttl)
    if redis.call('HGET', KEYS[5], userId) == session.callId then
      redis.call('HDEL', KEYS[5], userId)
    end
    redis.call('HDEL', KEYS[7], userId)
    for _, entry in ipairs(mediaKeys) do
      redis.call('DEL', entry[2])
      redis.call('SREM', entry[1], entry[2])
    end
    if mode == 'membership_removed' then
      redis.call('ZADD', KEYS[10], nowMs, cjson.encode({
        event = 'call.rejected', callId = session.callId, userId = userId,
        reason = 'membership_removed', lifecycleRevision = session.lifecycleRevision, at = now,
        invitationId = invitation and invitation.invitationId or nil
      }))
    end
    return {'participant_left', encoded, requestedReason ~= '' and requestedReason or 'left', '1'}
  end
  local reason = requestedReason
  if reason == '' then
    if session.status == 'active' then
      reason = 'ended'
    elseif userId == session.initiatorId then
      reason = 'cancelled'
    else
      reason = 'ended'
    end
  end
  session.status = reason == 'cancelled' and 'cancelled' or 'ended'
  session.terminalReason = reason
end

session.endedAt = now
session.updatedAt = now
session.terminalActorId = userId
session.terminalEventPublishedAt = cjson.null
session.terminalEventPublishLeaseUntil = cjson.null
session.lifecycleRevision = (session.lifecycleRevision or 0) + 1
local ttl = redis.call('TTL', KEYS[1])
if ttl < 1 then ttl = ${SESSION_TTL_SECONDS} end
local encoded = cjson.encode(session)
redis.call('SET', KEYS[1], encoded, 'EX', ttl)
redis.call('ZREM', KEYS[2], session.callId)
redis.call('ZREM', KEYS[3], session.callId)
redis.call('ZREM', KEYS[4], session.callId)
redis.call('ZADD', KEYS[6], nowMs, session.callId)
redis.call('DEL', KEYS[7])
for _, participantId in ipairs(session.participantIds or {}) do
  if redis.call('HGET', KEYS[5], participantId) == session.callId then
    redis.call('HDEL', KEYS[5], participantId)
  end
end
return {'transitioned', encoded, session.terminalReason or '', wasActive and '1' or '0'}
`;

const EXPIRE_DUE_CALLS_SCRIPT = `
local nowMs = ARGV[1]
local now = ARGV[2]
local limit = tonumber(ARGV[3])
local keyPrefix = ARGV[4]
local keySuffix = ARGV[5]
local callIds = redis.call('ZRANGEBYSCORE', KEYS[1], '-inf', nowMs, 'LIMIT', 0, limit)
local results = {}

for _, callId in ipairs(callIds) do
  local callKey = keyPrefix .. callId .. keySuffix
  local raw = redis.call('GET', callKey)
  if not raw then
    redis.call('ZREM', KEYS[1], callId)
  else
    local session = cjson.decode(raw)
    if (session.status == 'initiated' or session.status == 'ringing') and
       session.expiresAt and session.expiresAt <= now then
      session.status = 'ended'
      session.terminalReason = 'no_answer'
      session.terminalActorId = session.initiatorId
      session.terminalEventPublishedAt = cjson.null
      session.terminalEventPublishLeaseUntil = cjson.null
      session.endedAt = now
      session.updatedAt = now
      session.lifecycleRevision = (session.lifecycleRevision or 0) + 1
      local ttl = redis.call('TTL', callKey)
      if ttl < 1 then ttl = ${SESSION_TTL_SECONDS} end
      local encoded = cjson.encode(session)
      redis.call('SET', callKey, encoded, 'EX', ttl)
      redis.call('ZREM', KEYS[1], callId)
      redis.call('ZREM', KEYS[2], callId)
      redis.call('ZREM', KEYS[3], callId)
      redis.call('ZADD', KEYS[5], nowMs, callId)
      if redis.call('HGET', KEYS[4], session.initiatorId) == session.callId then
        redis.call('HDEL', KEYS[4], session.initiatorId)
      end
      if redis.call('HGET', KEYS[4], session.targetUserId) == session.callId then
        redis.call('HDEL', KEYS[4], session.targetUserId)
      end
      table.insert(results, encoded)
    elseif session.status == 'accepting' and session.answerLeaseExpiresAt and
       session.answerLeaseExpiresAt <= now then
      session.status = 'ended'
      session.terminalReason = 'media_unavailable'
      session.terminalActorId = session.targetUserId
      session.terminalEventPublishedAt = cjson.null
      session.terminalEventPublishLeaseUntil = cjson.null
      session.endedAt = now
      session.updatedAt = now
      session.lifecycleRevision = (session.lifecycleRevision or 0) + 1
      local ttl = redis.call('TTL', callKey)
      if ttl < 1 then ttl = ${SESSION_TTL_SECONDS} end
      local encoded = cjson.encode(session)
      redis.call('SET', callKey, encoded, 'EX', ttl)
      redis.call('ZREM', KEYS[1], callId)
      redis.call('ZREM', KEYS[2], callId)
      redis.call('ZREM', KEYS[3], callId)
      redis.call('ZADD', KEYS[5], nowMs, callId)
      if redis.call('HGET', KEYS[4], session.initiatorId) == session.callId then
        redis.call('HDEL', KEYS[4], session.initiatorId)
      end
      if redis.call('HGET', KEYS[4], session.targetUserId) == session.callId then
        redis.call('HDEL', KEYS[4], session.targetUserId)
      end
      table.insert(results, encoded)
    else
      redis.call('ZREM', KEYS[1], callId)
    end
  end
end

return results
`;

const TERMINATE_ACTIVE_CALLS_FOR_MEDIA_RESTART_SCRIPT = `
local now = ARGV[1]
local nowMs = ARGV[2]
local limit = tonumber(ARGV[3])
local keyPrefix = ARGV[4]
local keySuffix = ARGV[5]
local callIds = redis.call('ZRANGE', KEYS[1], 0, limit - 1)
local results = {}

for _, callId in ipairs(callIds) do
  local callKey = keyPrefix .. callId .. keySuffix
  local raw = redis.call('GET', callKey)
  if not raw then
    redis.call('ZREM', KEYS[1], callId)
  else
    local session = cjson.decode(raw)
    if session.status == 'active' then
      session.status = 'ended'
      session.terminalReason = 'media_unavailable'
      session.terminalActorId = session.initiatorId
      session.terminalEventPublishedAt = cjson.null
      session.terminalEventPublishLeaseUntil = cjson.null
      session.endedAt = now
      session.updatedAt = now
      session.lifecycleRevision = (session.lifecycleRevision or 0) + 1
      local ttl = redis.call('TTL', callKey)
      if ttl < 1 then ttl = ${SESSION_TTL_SECONDS} end
      local encoded = cjson.encode(session)
      redis.call('SET', callKey, encoded, 'EX', ttl)
      redis.call('ZREM', KEYS[1], callId)
      redis.call('ZREM', KEYS[2], callId)
      redis.call('ZADD', KEYS[4], nowMs, callId)
      for _, participantId in ipairs(session.participantIds or {}) do
        if redis.call('HGET', KEYS[3], participantId) == session.callId then
          redis.call('HDEL', KEYS[3], participantId)
        end
      end
      table.insert(results, encoded)
    else
      redis.call('ZREM', KEYS[1], callId)
    end
  end
end

return results
`;

const CLEAR_ACTIVE_CALL_USER_INDEX_SCRIPT = `
local callId = ARGV[1]
local initiatorId = ARGV[2]
local targetUserId = ARGV[3]
if redis.call('HGET', KEYS[1], initiatorId) == callId then
  redis.call('HDEL', KEYS[1], initiatorId)
end
if redis.call('HGET', KEYS[1], targetUserId) == callId then
  redis.call('HDEL', KEYS[1], targetUserId)
end
return 1
`;

@Injectable()
export class RedisCallSessionRepository implements ICallSessionRepository {
  constructor(@Inject('REDIS_CLIENT') private readonly redis: Redis) {}

  async createActiveGroupSession(session: CallSession): Promise<boolean> {
    const result = await this.redis.eval(
      CREATE_ACTIVE_GROUP_SESSION_SCRIPT,
      4,
      this.key(session.callId),
      ACTIVE_CALLS_KEY,
      ACTIVE_CALLS_BY_USER_KEY,
      activeGroupConversationKey(session.conversationId),
      JSON.stringify(session),
      session.initiatorId,
      String((session.answeredAt ?? session.updatedAt).getTime()),
      session.callId,
    );
    return result === 1;
  }

  async save(session: CallSession): Promise<CallSession> {
    const transaction = this.redis.multi();
    transaction.set(
      this.key(session.callId),
      JSON.stringify(session),
      'EX',
      SESSION_TTL_SECONDS,
    );
    if (
      (session.status === 'initiated' || session.status === 'ringing') &&
      session.expiresAt
    ) {
      transaction.zadd(
        EXPIRING_CALLS_KEY,
        session.expiresAt.getTime(),
        session.callId,
      );
    } else if (session.status === 'accepting' && session.answerLeaseExpiresAt) {
      transaction.zadd(
        EXPIRING_CALLS_KEY,
        session.answerLeaseExpiresAt.getTime(),
        session.callId,
      );
    } else {
      transaction.zrem(EXPIRING_CALLS_KEY, session.callId);
    }
    if (session.status === 'active') {
      transaction.zadd(
        ACTIVE_CALLS_KEY,
        (session.answeredAt ?? session.updatedAt).getTime(),
        session.callId,
      );
      for (const participantId of new Set(session.participantIds)) {
        transaction.hset(
          ACTIVE_CALLS_BY_USER_KEY,
          participantId,
          session.callId,
        );
      }
    } else {
      transaction.zrem(ACTIVE_CALLS_KEY, session.callId);
    }
    if (
      session.status === 'ended' ||
      session.status === 'cancelled' ||
      session.status === 'rejected'
    ) {
      transaction.zrem(ANSWER_EVENT_OUTBOX_KEY, session.callId);
      transaction.zadd(
        TERMINAL_EVENT_OUTBOX_KEY,
        (session.endedAt ?? session.updatedAt).getTime(),
        session.callId,
      );
    } else {
      transaction.zrem(TERMINAL_EVENT_OUTBOX_KEY, session.callId);
    }
    await transaction.exec();
    if (this.isTerminal(session)) {
      await this.clearActiveUserIndex(session);
    }
    return session;
  }

  async refreshGroupIdentity(
    callId: string,
    expectedIdentityRevision: number,
    name: string,
    avatarUrl: string | null,
    now: Date,
  ): Promise<CallSession | null> {
    const result = await this.redis.eval(
      `local raw = redis.call('GET', KEYS[1])
       if not raw then return '' end
       local session = cjson.decode(raw)
       if not session.isGroupCall or session.status ~= 'active' then return '' end
       local avatar = session.groupAvatarUrl
       if not avatar or avatar == cjson.null then avatar = '' end
       if session.groupName == ARGV[2] and avatar == ARGV[3] then return raw end
       if tostring(session.groupIdentityRevision or 0) ~= ARGV[1] then return '' end
       session.groupName = ARGV[2]
       session.groupAvatarUrl = nil
       if ARGV[3] ~= '' then session.groupAvatarUrl = ARGV[3] end
       session.groupIdentityRevision = (session.groupIdentityRevision or 0) + 1
       session.updatedAt = ARGV[4]
       local ttl = redis.call('TTL', KEYS[1])
       if ttl < 1 then ttl = ${SESSION_TTL_SECONDS} end
       local updated = cjson.encode(session)
       redis.call('SET', KEYS[1], updated, 'EX', ttl)
       return updated`,
      1,
      this.key(callId),
      String(expectedIdentityRevision),
      name,
      avatarUrl ?? '',
      now.toISOString(),
    );
    return this.toSession(typeof result === 'string' ? result : undefined);
  }

  async changeCallType(
    callId: string,
    userId: string,
    expectedRevision: number,
    callType: 'VOICE' | 'VIDEO',
    now: Date,
  ): Promise<boolean> {
    const result = await this.redis.eval(
      `local raw = redis.call('GET', KEYS[1])
       if not raw then return 0 end
       local session = cjson.decode(raw)
       if (ARGV[3] ~= 'VOICE' and ARGV[3] ~= 'VIDEO') or session.status ~= 'active' or
          (session.initiatorId ~= ARGV[1] and session.targetUserId ~= ARGV[1]) or
          (session.isGroupCall and ARGV[3] ~= 'VOICE') then return 0 end
       if session.callType == ARGV[3] then return 1 end
       if tostring(session.lifecycleRevision or 0) ~= ARGV[2] then return 0 end
       session.callType = ARGV[3]
       session.updatedAt = ARGV[4]
       session.lifecycleRevision = (session.lifecycleRevision or 0) + 1
       local ttl = redis.call('TTL', KEYS[1])
       if ttl < 1 then ttl = ${SESSION_TTL_SECONDS} end
       redis.call('SET', KEYS[1], cjson.encode(session), 'EX', ttl)
       return 1`,
      1,
      this.key(callId),
      userId,
      String(expectedRevision),
      callType,
      now.toISOString(),
    );
    return result === 1;
  }

  async findByCallId(callId: string): Promise<CallSession | null> {
    const raw = await this.redis.get(this.key(callId));
    if (!raw) return null;
    return this.toSession(raw);
  }

  async findActiveGroupCallByConversationId(
    conversationId: string,
  ): Promise<CallSession | null> {
    const callId = await this.redis.get(
      activeGroupConversationKey(conversationId),
    );
    if (!callId) return null;
    const session = await this.findByCallId(callId);
    return session?.isGroupCall &&
      session.conversationId === conversationId &&
      session.status === 'active'
      ? session
      : null;
  }

  async scanActiveGroupCalls(cursor: string): Promise<{
    cursor: string;
    sessions: CallSession[];
  }> {
    const [nextCursor, entries] = await this.redis.zscan(
      ACTIVE_CALLS_KEY,
      cursor,
      'COUNT',
      50,
    );
    const callIds = entries.filter((_, index) => index % 2 === 0);
    const raw = callIds.length
      ? await this.redis.mget(...callIds.map((callId) => this.key(callId)))
      : [];
    return {
      cursor: nextCursor,
      sessions: raw
        .map((value) => this.toSession(value ?? undefined))
        .filter(
          (session): session is CallSession =>
            session?.isGroupCall === true && session.status === 'active',
        ),
    };
  }

  listActiveCallIds(): Promise<string[]> {
    return this.redis.zrange(ACTIVE_CALLS_KEY, 0, -1);
  }

  async delete(callId: string): Promise<void> {
    const session = await this.findByCallId(callId);
    await this.redis
      .multi()
      .del(this.key(callId))
      .zrem(EXPIRING_CALLS_KEY, callId)
      .zrem(ANSWER_EVENT_OUTBOX_KEY, callId)
      .zrem(TERMINAL_EVENT_OUTBOX_KEY, callId)
      .zrem(ACTIVE_CALLS_KEY, callId)
      .exec();
    if (session) {
      await this.clearActiveUserIndex(session);
    }
  }

  async inviteGroupMember(
    callId: string,
    actorId: string,
    userId: string,
    requestId: string,
    invitationId: string,
    now: Date,
    expiresAt: Date,
  ) {
    const result = await this.redis.eval(
      INVITE_GROUP_MEMBER_SCRIPT,
      4,
      this.key(callId),
      ACTIVE_CALLS_BY_USER_KEY,
      GROUP_INVITATION_EVENT_OUTBOX_KEY,
      `${this.key(callId)}:invite:${userId}:${requestId}`,
      actorId,
      userId,
      requestId,
      invitationId,
      now.toISOString(),
      expiresAt.toISOString(),
      String(now.getTime()),
      new Date(now.getTime() - 10_000).toISOString(),
    );
    if (!Array.isArray(result))
      throw new Error('Invalid group invitation result');
    return {
      outcome: String(result[0]) as Awaited<
        ReturnType<ICallSessionRepository['inviteGroupMember']>
      >['outcome'],
      session: this.toSession(result[1] ? String(result[1]) : undefined),
    };
  }

  async expireGroupInvitations(callId: string, now: Date) {
    const raw = await this.redis.eval(
      EXPIRE_GROUP_INVITATIONS_SCRIPT,
      2,
      this.key(callId),
      GROUP_INVITATION_EVENT_OUTBOX_KEY,
      now.toISOString(),
      String(now.getTime()),
    );
    return this.toSession(raw ? String(raw) : undefined);
  }

  async joinParticipant(
    callId: string,
    userId: string,
    now: Date,
    actionId?: string,
    allowLateJoin = false,
    invitationId?: string,
  ): Promise<CallJoinTransition> {
    const result = await this.redis.eval(
      JOIN_PARTICIPANT_SCRIPT,
      7,
      this.key(callId),
      EXPIRING_CALLS_KEY,
      ANSWER_EVENT_OUTBOX_KEY,
      ACTIVE_CALLS_KEY,
      ACTIVE_CALLS_BY_USER_KEY,
      TERMINAL_EVENT_OUTBOX_KEY,
      GROUP_INVITATION_EVENT_OUTBOX_KEY,
      now.toISOString(),
      userId,
      String(now.getTime()),
      actionId ?? '',
      allowLateJoin ? '1' : '0',
      String(GROUP_VOICE_PROVISIONAL_MAX_PARTICIPANTS),
      invitationId ?? '',
    );
    if (!Array.isArray(result)) {
      throw new Error('Invalid call join transition result');
    }
    const [outcome, raw, joinedNow] = result.map((value) => String(value));
    return {
      outcome: outcome as CallJoinTransition['outcome'],
      session: this.toSession(raw),
      joinedNow: joinedNow === '1',
    };
  }

  async rejectGroupInvitation(
    callId: string,
    userId: string,
    now: Date,
    reason: string,
    invitationId?: string,
  ): Promise<GroupInvitationRejection> {
    const result = await this.redis.eval(
      REJECT_GROUP_INVITATION_SCRIPT,
      2,
      this.key(callId),
      GROUP_INVITATION_EVENT_OUTBOX_KEY,
      userId,
      now.toISOString(),
      String(now.getTime()),
      reason,
      invitationId ?? '',
    );
    if (!Array.isArray(result)) {
      throw new Error('Invalid group rejection transition result');
    }
    return {
      outcome: String(result[0]) as GroupInvitationRejection['outcome'],
      session: this.toSession(result[1] ? String(result[1]) : undefined),
    };
  }

  async confirmGroupInvitationJoin(
    callId: string,
    userId: string,
    actionId: string,
    now: Date,
  ): Promise<boolean> {
    return (
      (await this.redis.eval(
        CONFIRM_GROUP_INVITATION_JOIN_SCRIPT,
        2,
        this.key(callId),
        GROUP_INVITATION_EVENT_OUTBOX_KEY,
        userId,
        actionId,
        now.toISOString(),
        String(now.getTime()),
      )) === 1
    );
  }

  async abortGroupInvitationJoin(
    callId: string,
    userId: string,
    actionId: string,
    now: Date,
  ): Promise<boolean> {
    return (
      (await this.redis.eval(
        ABORT_GROUP_INVITATION_JOIN_SCRIPT,
        2,
        this.key(callId),
        ACTIVE_CALLS_BY_USER_KEY,
        userId,
        actionId,
        now.toISOString(),
      )) === 1
    );
  }

  async claimPendingGroupInvitationEvents(
    now: Date,
    limit: number,
  ): Promise<GroupInvitationOutboxEvent[]> {
    const result = await this.redis.eval(
      CLAIM_GROUP_INVITATION_EVENTS_SCRIPT,
      1,
      GROUP_INVITATION_EVENT_OUTBOX_KEY,
      String(now.getTime()),
      String(now.getTime() + ANSWER_EVENT_PUBLICATION_LEASE_MS),
      String(Math.max(1, limit)),
    );
    if (!Array.isArray(result)) {
      throw new Error('Invalid group invitation outbox claim result');
    }
    return result.map((key) => ({
      ...(JSON.parse(String(key)) as Omit<GroupInvitationOutboxEvent, 'key'>),
      key: String(key),
    }));
  }

  async markGroupInvitationEventPublished(key: string): Promise<void> {
    await this.redis.zrem(GROUP_INVITATION_EVENT_OUTBOX_KEY, key);
  }

  async claimIncomingAnswer(
    callId: string,
    userId: string,
    actionId: string,
    now: Date,
  ): Promise<CallAnswerTransition> {
    const acceptingLeaseUntil = new Date(
      now.getTime() + ANSWER_ACCEPT_LEASE_MS,
    ).toISOString();
    const [outcome, raw, shouldPublishEvent] = await this.runTransition(
      CLAIM_INCOMING_ANSWER_SCRIPT,
      callId,
      now.toISOString(),
      userId,
      actionId,
      acceptingLeaseUntil,
      String(now.getTime() + ANSWER_ACCEPT_LEASE_MS),
      String(now.getTime()),
    );
    return {
      outcome: outcome as CallAnswerTransition['outcome'],
      session: this.toSession(raw),
      shouldPublishEvent: shouldPublishEvent === '1',
    };
  }

  async activateIncomingAnswer(
    callId: string,
    userId: string,
    actionId: string,
    now: Date,
  ): Promise<CallActivationTransition> {
    const [outcome, raw] = await this.runTransition(
      ACTIVATE_INCOMING_ANSWER_SCRIPT,
      callId,
      now.toISOString(),
      String(now.getTime()),
      userId,
      actionId,
    );
    return {
      outcome: outcome as CallActivationTransition['outcome'],
      session: this.toSession(raw),
    };
  }

  async claimPendingAnswerEvents(
    now: Date,
    limit: number,
  ): Promise<CallAnswerOutboxEvent[]> {
    const leaseUntil = new Date(
      now.getTime() + ANSWER_EVENT_PUBLICATION_LEASE_MS,
    );
    const result = await this.redis.eval(
      CLAIM_PENDING_ANSWER_EVENTS_SCRIPT,
      1,
      ANSWER_EVENT_OUTBOX_KEY,
      String(now.getTime()),
      now.toISOString(),
      String(leaseUntil.getTime()),
      leaseUntil.toISOString(),
      String(Math.max(1, limit)),
      'call:',
      ':session',
    );
    if (!Array.isArray(result)) {
      throw new Error('Invalid call answer outbox transition result');
    }
    return result
      .map((raw) => this.toSession(String(raw)))
      .filter((session): session is CallSession =>
        Boolean(session?.answerActionId),
      )
      .map((session) => ({ session, actionId: session.answerActionId! }));
  }

  async markAnswerEventPublished(
    callId: string,
    actionId: string,
    now: Date,
  ): Promise<void> {
    await this.redis.eval(
      MARK_ANSWER_EVENT_PUBLISHED_SCRIPT,
      2,
      this.key(callId),
      ANSWER_EVENT_OUTBOX_KEY,
      actionId,
      now.toISOString(),
    );
  }

  async claimPendingTerminalEvents(
    now: Date,
    limit: number,
  ): Promise<CallTerminalOutboxEvent[]> {
    const leaseUntil = new Date(
      now.getTime() + TERMINAL_EVENT_PUBLICATION_LEASE_MS,
    );
    const result = await this.redis.eval(
      CLAIM_PENDING_TERMINAL_EVENTS_SCRIPT,
      1,
      TERMINAL_EVENT_OUTBOX_KEY,
      String(now.getTime()),
      now.toISOString(),
      String(leaseUntil.getTime()),
      leaseUntil.toISOString(),
      String(Math.max(1, limit)),
      'call:',
      ':session',
    );
    if (!Array.isArray(result)) {
      throw new Error('Invalid call terminal outbox transition result');
    }

    return result
      .map((raw) => this.toSession(String(raw)))
      .filter((session): session is CallSession =>
        Boolean(session && this.isTerminal(session)),
      )
      .map((session) => ({
        session,
        event: session.status === 'rejected' ? 'call.rejected' : 'call.ended',
        reason: session.terminalReason ?? 'ended',
        userId:
          session.terminalActorId ??
          (session.status === 'rejected'
            ? session.targetUserId
            : session.initiatorId),
      }));
  }

  async markTerminalEventPublished(
    callId: string,
    lifecycleRevision: number,
    now: Date,
  ): Promise<void> {
    await this.redis.eval(
      MARK_TERMINAL_EVENT_PUBLISHED_SCRIPT,
      3,
      this.key(callId),
      TERMINAL_EVENT_OUTBOX_KEY,
      HISTORY_EVENT_OUTBOX_KEY,
      String(lifecycleRevision),
      now.toISOString(),
      String(now.getTime()),
    );
  }

  async claimPendingHistoryEvents(
    now: Date,
    limit: number,
  ): Promise<CallSession[]> {
    const result = await this.redis.eval(
      CLAIM_PENDING_HISTORY_EVENTS_SCRIPT,
      1,
      HISTORY_EVENT_OUTBOX_KEY,
      String(now.getTime()),
      String(now.getTime() + HISTORY_EVENT_LEASE_MS),
      String(Math.max(1, limit)),
      'call:',
      ':session',
    );
    if (!Array.isArray(result)) {
      throw new Error('Invalid call history outbox result');
    }
    return result
      .map((raw) => this.toSession(String(raw)))
      .filter((session): session is CallSession =>
        Boolean(session && this.isTerminal(session)),
      );
  }

  async markHistoryRecorded(callId: string): Promise<void> {
    await this.redis.zrem(HISTORY_EVENT_OUTBOX_KEY, callId);
  }

  async transitionToTerminal(
    callId: string,
    userId: string,
    requestedReason: string | undefined,
    now: Date,
    mode:
      | 'leave'
      | 'reject'
      | 'accept_failure'
      | 'membership_removed'
      | 'media_lost',
    expectedAnswerActionId?: string,
  ): Promise<CallTerminalTransition> {
    const [outcome, raw, reason, wasActive] = await this.runTransition(
      TRANSITION_TO_TERMINAL_SCRIPT,
      callId,
      userId,
      requestedReason ?? '',
      now.toISOString(),
      mode,
      String(now.getTime()),
      expectedAnswerActionId ?? '',
    );
    return {
      outcome: outcome as CallTerminalTransition['outcome'],
      session: this.toSession(raw),
      ...(reason ? { reason } : {}),
      wasActive: wasActive === '1',
    };
  }

  async expireDueCalls(
    now: Date,
    limit: number,
  ): Promise<CallExpiryTransition[]> {
    const result = await this.redis.eval(
      EXPIRE_DUE_CALLS_SCRIPT,
      5,
      EXPIRING_CALLS_KEY,
      ANSWER_EVENT_OUTBOX_KEY,
      ACTIVE_CALLS_KEY,
      ACTIVE_CALLS_BY_USER_KEY,
      TERMINAL_EVENT_OUTBOX_KEY,
      String(now.getTime()),
      now.toISOString(),
      String(Math.max(1, limit)),
      'call:',
      ':session',
    );
    if (!Array.isArray(result)) {
      throw new Error('Invalid call expiry transition result');
    }
    return result
      .map((raw) => this.toSession(String(raw)))
      .filter((session): session is CallSession => session !== null)
      .map((session) => ({
        session,
        reason:
          session.terminalReason === 'media_unavailable'
            ? 'media_unavailable'
            : 'no_answer',
      }));
  }

  async terminateActiveCallsForMediaRestart(
    now: Date,
    limit: number,
  ): Promise<CallSession[]> {
    const result = await this.redis.eval(
      TERMINATE_ACTIVE_CALLS_FOR_MEDIA_RESTART_SCRIPT,
      4,
      ACTIVE_CALLS_KEY,
      ANSWER_EVENT_OUTBOX_KEY,
      ACTIVE_CALLS_BY_USER_KEY,
      TERMINAL_EVENT_OUTBOX_KEY,
      now.toISOString(),
      String(now.getTime()),
      String(Math.max(1, limit)),
      'call:',
      ':session',
    );
    if (!Array.isArray(result)) {
      throw new Error('Invalid active media restart transition result');
    }
    return result
      .map((raw) => this.toSession(String(raw)))
      .filter((session): session is CallSession => session !== null);
  }

  private async runTransition(
    script: string,
    callId: string,
    ...args: string[]
  ): Promise<string[]> {
    const result = await this.redis.eval(
      script,
      10,
      this.key(callId),
      EXPIRING_CALLS_KEY,
      ANSWER_EVENT_OUTBOX_KEY,
      ACTIVE_CALLS_KEY,
      ACTIVE_CALLS_BY_USER_KEY,
      TERMINAL_EVENT_OUTBOX_KEY,
      `call:${callId}:participants`,
      `call:${callId}:transport-index`,
      `call:${callId}:producer-index`,
      GROUP_INVITATION_EVENT_OUTBOX_KEY,
      ...args,
    );
    if (!Array.isArray(result)) {
      throw new Error('Invalid call lifecycle transition result');
    }
    return result.map((value) => String(value));
  }

  private toSession(raw?: string): CallSession | null {
    if (!raw) return null;
    return new CallSession(JSON.parse(raw) as Partial<CallSession>);
  }

  private key(callId: string): string {
    return `call:${callId}:session`;
  }

  private isTerminal(session: CallSession): boolean {
    return ['ended', 'cancelled', 'rejected'].includes(session.status);
  }

  private async clearActiveUserIndex(session: CallSession): Promise<void> {
    await Promise.all(
      [...new Set(session.participantIds)].map((userId) =>
        this.redis.eval(
          CLEAR_ACTIVE_CALL_USER_INDEX_SCRIPT,
          1,
          ACTIVE_CALLS_BY_USER_KEY,
          session.callId,
          userId,
          userId,
        ),
      ),
    );
  }
}
