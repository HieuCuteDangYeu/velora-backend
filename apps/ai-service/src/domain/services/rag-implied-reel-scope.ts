import type { AiChatMessageContext } from '@common/ai/interfaces/chat-memory-context.interface';
import { scopeAccessibleReelsToReplyTarget } from './rag-reply-reel-scope';

export type ImpliedReelScopeReason =
  /** The user swipe-replied to the Reel. */
  | 'REPLY'
  /** The message names one Reel by its title. */
  | 'NAMED'
  /** The message points at "the video" without naming it, so the Reel the chat is on is used. */
  | 'FOCUS'
  /**
   * The message points at "the video" and the history carries no Reel ids (it was built by an older
   * conversation-service), so the Reel shared last is used.
   */
  | 'LATEST_SHARE'
  /** Nothing singles one Reel out; every Reel shared in the chat stays a candidate. */
  | 'ALL';

export interface ImpliedReelScope {
  reelIds: string[];
  reason: ImpliedReelScopeReason;
  /** Title of the chosen Reel when the history shows it, so the answer can say which Reel it used. */
  title?: string;
}

export interface ImpliedReelScopeInput {
  /**
   * Reels shared in this conversation, newest share first. The result is always a subset, so a guess
   * never widens access.
   */
  accessibleReelIds: readonly string[];
  replyToReelId?: string;
  message: string;
  /** Oldest first. Messages without a `reelId` are ignored. */
  history?: readonly AiChatMessageContext[];
}

const SHARE_PREFIX = /^\[shared reel\]\s*/i;

/** Words that appear in many titles and questions and say nothing about which Reel is meant. */
const FILLER_WORDS = new Set([
  'video',
  'reel',
  'clip',
  'this',
  'that',
  'the',
  'and',
  'for',
  'with',
  'from',
  'about',
  'what',
  'how',
  'why',
  'who',
  'when',
  'does',
  'did',
  'are',
  'was',
  'you',
  'your',
  'can',
  'tell',
  'show',
  'say',
  'says',
  'said',
  'cua',
  'va',
  'la',
  'nay',
  'khong',
  'nhu',
  'nhung',
  'trong',
  'cho',
  'mot',
]);

/**
 * Phrases that only make sense about one particular Reel: "this video", "the speaker", "summarise it",
 * a timestamp, a chapter number, "the one I just sent". Matched on lower-case text with accents removed.
 */
const IMPLICIT_REEL_CUES: readonly RegExp[] = [
  /\b(this|that|the same|the above|the previous|the earlier|the last)\s+(video|reel|clip|lecture|recording|one)\b/,
  /\b(the|this|that)\s+(speaker|presenter|narrator|creator|lecturer|chef|host)\b/,
  /\b(summari[sz]e|explain|translate|recap|transcribe)\s+(it|this|that)\b/,
  /\b(in|from|of|about|after|before|during)\s+(it|this|that)\b/,
  /\bwhat('s| is| was)\s+(it|this|that)\s+about\b/,
  /\bwhat\s+(happens|happened|is said|was said|does (he|she|they|the \w+) say)\b/,
  /\bjust\s+(sent|shared|posted|forwarded)\b/,
  /\b\d{1,2}:\d{2}(:\d{2})?\b/,
  /\bchapter\s+\d+\b/,
  /\b(video|reel|clip|bai giang|doan|phan)\s+(nay|do|kia|ay|vua (gui|chia se))\b/,
  /\bvua\s+(gui|chia se)\b/,
  /\btom tat\s+(no|cai nay|cai do|video|reel)\b/,
  /\btrong\s+(do|video|reel|clip)\b/,
];

/** The line an implied-Reel answer starts with: Re: “title”. */
const ANSWER_NOTE = /^Re:\s*“([^”]+)”/;

/** True when the history shows Reels only by title (its builder sent no Reel ids), so titles are needed. */
export function needsLegacyReelIds(
  history: readonly AiChatMessageContext[],
): boolean {
  if (history.some((entry) => entry.reelId)) return false;
  return history.some(
    (entry) =>
      entry.eventType === 'REEL_SHARE' ||
      (entry.role === 'assistant' && ANSWER_NOTE.test(entry.content)),
  );
}

/**
 * Gives history lines a `reelId` by matching the title a share line or an answer note shows to the
 * titles of the Reels shared in this chat. A title two Reels share is left unmatched, never guessed.
 */
export function attachReelIdsByTitle(
  history: readonly AiChatMessageContext[],
  titles: Readonly<Record<string, string>>,
): AiChatMessageContext[] {
  const byTitle = new Map<string, string | null>();
  for (const [reelId, title] of Object.entries(titles)) {
    const key = normalize(title).trim();
    byTitle.set(key, byTitle.has(key) ? null : reelId);
  }

  const lookup = (shown: string): string | undefined => {
    const clipped = shown.endsWith('…');
    const key = normalize(clipped ? shown.slice(0, -1) : shown).trim();
    if (!clipped) return byTitle.get(key) ?? undefined;
    const matches = [...byTitle].filter(([title]) => title.startsWith(key));
    return matches.length === 1 ? (matches[0][1] ?? undefined) : undefined;
  };

  return history.map((entry) => {
    if (entry.reelId) return entry;
    const shown =
      entry.eventType === 'REEL_SHARE'
        ? entry.content.replace(SHARE_PREFIX, '').trim()
        : entry.role === 'assistant'
          ? ANSWER_NOTE.exec(entry.content)?.[1]
          : undefined;
    const reelId = shown ? lookup(shown) : undefined;
    return reelId ? { ...entry, reelId } : entry;
  });
}

function normalize(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'd')
    .toLowerCase();
}

function significantTokens(text: string): Set<string> {
  const tokens = normalize(text).match(/[\p{L}\p{N}]{3,}/gu) ?? [];
  return new Set(tokens.filter((token) => !FILLER_WORDS.has(token)));
}

/** True when the message cannot be understood without knowing which Reel is meant. */
export function refersToImplicitReel(message: string): boolean {
  const text = normalize(message);
  return IMPLICIT_REEL_CUES.some((cue) => cue.test(text));
}

/** Title of each accessible Reel, taken from the newest history line that shows it. */
function collectTitles(
  history: readonly AiChatMessageContext[],
  accessible: ReadonlySet<string>,
): Map<string, string> {
  const titles = new Map<string, string>();
  for (const entry of history) {
    if (
      entry.eventType === 'REEL_SHARE' &&
      entry.reelId &&
      accessible.has(entry.reelId)
    ) {
      titles.set(entry.reelId, entry.content.replace(SHARE_PREFIX, '').trim());
    }
  }
  return titles;
}

/**
 * The one Reel whose title the message names, or undefined when none or several do. A title counts
 * when at least two of its distinctive words appear in the message, or when its only distinctive
 * word does. Two named Reels ("compare the docker one with the pasta one") are ambiguous, however
 * many words each matched.
 */
function findNamedReel(
  message: string,
  titles: ReadonlyMap<string, string>,
): string | undefined {
  const messageTokens = significantTokens(message);
  const named: string[] = [];

  for (const [reelId, title] of titles) {
    const titleTokens = significantTokens(title);
    let score = 0;
    for (const token of titleTokens) {
      if (messageTokens.has(token)) score += 1;
    }
    if (score >= 2 || (titleTokens.size === 1 && score === 1)) {
      named.push(reelId);
    }
  }

  return named.length === 1 ? named[0] : undefined;
}

/** The Reel the chat touched last: the most recent share or bot answer that points at an accessible Reel. */
function findFocusedReel(
  history: readonly AiChatMessageContext[],
  accessible: ReadonlySet<string>,
): string | undefined {
  for (let index = history.length - 1; index >= 0; index -= 1) {
    const reelId = history[index].reelId;
    if (reelId && accessible.has(reelId)) return reelId;
  }
  return undefined;
}

/**
 * History from a conversation-service that does not send Reel ids: no line has one, yet a share is
 * there. The title is the last share's, and the Reel is the newest share the content service lists.
 */
function findLegacyLatestShare(
  history: readonly AiChatMessageContext[],
): { title: string } | undefined {
  if (history.some((entry) => entry.reelId)) return undefined;

  for (let index = history.length - 1; index >= 0; index -= 1) {
    if (history[index].eventType === 'REEL_SHARE') {
      return { title: history[index].content.replace(SHARE_PREFIX, '').trim() };
    }
  }
  return undefined;
}

/**
 * Decides which of the Reels shared in a chat a message is about, without the user swiping to reply.
 * Narrowing is a preference, never a lock: it only happens when the message names one Reel or points
 * at "the video" with nothing else to go on, and any other question keeps every shared Reel in play
 * so the search can find the right one by content. It only ever picks from `accessibleReelIds`.
 */
export function resolveImpliedReelScope(
  input: ImpliedReelScopeInput,
): ImpliedReelScope {
  const accessible = [...input.accessibleReelIds];
  const replyScoped = scopeAccessibleReelsToReplyTarget(
    accessible,
    input.replyToReelId,
  );

  if (accessible.length > 1 && replyScoped.length === 1) {
    return { reelIds: replyScoped, reason: 'REPLY' };
  }
  if (accessible.length <= 1) {
    return { reelIds: accessible, reason: 'ALL' };
  }

  const history = input.history ?? [];
  const accessibleSet = new Set(accessible);

  const titles = collectTitles(history, accessibleSet);
  const named = findNamedReel(input.message, titles);
  if (named) {
    return { reelIds: [named], reason: 'NAMED', title: titles.get(named) };
  }

  if (refersToImplicitReel(input.message)) {
    const focused = findFocusedReel(history, accessibleSet);
    if (focused) {
      return {
        reelIds: [focused],
        reason: 'FOCUS',
        title: titles.get(focused),
      };
    }

    const legacy = findLegacyLatestShare(history);
    if (legacy) {
      return {
        reelIds: [accessible[0]],
        reason: 'LATEST_SHARE',
        title: legacy.title,
      };
    }
  }

  return { reelIds: accessible, reason: 'ALL' };
}
