export interface ReelContextSearchRequest {
  queryVector: number[];
  queryText: string;
  userId: string;
  conversationId?: string;
  sharedOnly?: boolean;
  limit?: number;
}

export interface ReelContextAccessRequest {
  userId: string;
  conversationId: string;
  /** Also return each shared Reel's title, for history that carries titles but no Reel ids. */
  includeTitles?: boolean;
}

export interface ReelContextAccessResult {
  /** Newest share first. */
  reelIds: string[];
  titles?: Record<string, string>;
}
