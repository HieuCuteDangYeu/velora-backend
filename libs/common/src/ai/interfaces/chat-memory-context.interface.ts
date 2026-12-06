export type AiChatMemoryRole = 'user' | 'assistant';
export type AiChatMessageEventType = 'TEXT' | 'REEL_SHARE';

export interface AiChatMessageContext {
  role: AiChatMemoryRole;
  content: string;
  createdAt: string;
  eventType?: AiChatMessageEventType;
  /**
   * The Reel this message is about: the shared Reel on a `REEL_SHARE`, or the first Reel an
   * assistant answer cited. Lets the AI tell which Reel the conversation is on without a reply.
   */
  reelId?: string;
  /**
   * For `user` messages: whether the person this turn is for wrote it. A group
   * chat that includes the bot has several human authors, so only the
   * requester's own words may become that person's long-term memory.
   * Unset means the author is unknown (legacy callers) and is not filtered.
   */
  authorIsRequester?: boolean;
}

export interface AiChatMemoryContext {
  recentMessages: AiChatMessageContext[];
  /**
   * Earlier messages that no longer fit in `recentMessages`, oldest first and each
   * shortened. They are never put in a prompt as a block: the AI ranks them against a
   * question that asks about the earlier conversation and uses only the few that match.
   */
  olderMessages?: AiChatMessageContext[];
}
