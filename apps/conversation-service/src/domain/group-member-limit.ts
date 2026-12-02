/**
 * Every message fans out to each member (push, socket payload, read state),
 * so a group stays bounded. Groups already above the limit keep their members;
 * they only cannot grow.
 */
export const MAX_GROUP_MEMBERS = 100;

export const isGroupFull = (participantIds: readonly string[]): boolean =>
  participantIds.length >= MAX_GROUP_MEMBERS;
