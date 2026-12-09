import type {
  RagKeywordQueryMode,
  RagRetrievalFlagsForIndex,
} from '@common/ai/rag-experiment-flags';
import type {
  ReelSourceLengthClass,
  ReelSourceOrientation,
} from '@common/content/interfaces/reel-state.interface';

export const SEMANTIC_INDEX_PATTERNS = {
  SEARCH_REELS: 'index.search_reels',
  SEARCH_SECTIONS: 'index.search_sections',
  SEARCH_CHUNKS: 'index.search_chunks',
  SEARCH_VISUAL_SCENES: 'index.search_visual_scenes',
  GET_ADJACENT_CHUNKS: 'index.get_adjacent_chunks',
  GET_REEL_DOCUMENT: 'index.get_reel_document',
  DELETE_REEL: 'index.delete_reel',
  REINDEX_REEL: 'index.reindex_reel',
} as const;

export const REEL_INDEX_QUERY_QUEUE = 'reel_index_query';
export const SEMANTIC_INDEX_EMBEDDING_DIMENSIONS = 1024;

export type SemanticIndexEvidenceType = 'TRANSCRIPT' | 'VISUAL' | 'METADATA';

export interface SemanticIndexSearchFilters {
  reelIds?: string[];
  userIds?: string[];
  parentIds?: string[];
  tags?: string[];
  sourceLengthClasses?: ReelSourceLengthClass[];
}

export interface SemanticIndexSearchRequest {
  /** Read scoped source evidence chronologically rather than by similarity. */
  sourceOrder?: 'ASC';
  /** User-provided playback time; applied only to scoped chronological reads. */
  sourceTimestampSec?: number;
  /** End of an explicit source-time window; used with sourceTimestampSec. */
  sourceTimestampEndSec?: number;
  queryText?: string;
  queryEmbedding?: number[];
  queryEmbeddingModel?: string;
  queryEmbeddingVersion?: string;
  queryTags?: string[];
  filters?: SemanticIndexSearchFilters;
  excludedIds?: string[];
  requiredIndexVersion?: string;
  limit?: number;
  candidateLimit?: number;
  /**
   * Opt in to the faster Qdrant scope check (scope fingerprint cache, point-id map, parallel identity
   * reads). Set only by the app's reel search; every other caller, the AI agent included, keeps the
   * original check.
   */
  fastScopeCheck?: boolean;
  /**
   * Fusion override for ablation experiments (FUSION_MODE, RRF_K, CONVEX_WEIGHTS). Absent means the
   * built-in reciprocal rank fusion with k = 60; it is sent only when an experiment changes it.
   */
  fusion?: RagRetrievalFlagsForIndex;
  /**
   * Keyword branch query form (KEYWORD_QUERY_MODE). Absent means `all_words`: websearch_to_tsquery, every word
   * required. `any_words` ORs the words and ranks by ts_rank. Sent only when an experiment changes it.
   */
  keywordQueryMode?: RagKeywordQueryMode;
  /**
   * Return the raw keyword and tag scores next to the ranks, so an experiment can re-fuse one candidate
   * pool offline. Off by default; the query is unchanged without it.
   */
  includeBranchScores?: boolean;
}

export interface SemanticIndexSearchResult {
  id: string;
  indexVersion?: string;
  reelId: string;
  parentId?: string;
  ordinal: number;
  userId: string;
  /** Backward-compatible alias of retrievalText. */
  text: string;
  retrievalText: string;
  evidenceText?: string;
  evidenceType: SemanticIndexEvidenceType;
  tags: string[];
  startTime?: number;
  endTime?: number;
  sourceDurationMs: number;
  sourceOrientation: ReelSourceOrientation;
  sourceLengthClass: ReelSourceLengthClass;
  rrfScore: number;
  vectorDistance?: number;
  vectorRank?: number;
  keywordRank?: number;
  metadataRank?: number;
  /** Raw keyword (ts_rank_cd) and tag-overlap scores; only present when the request set `includeBranchScores`. */
  keywordScore?: number;
  tagScore?: number;
}

export interface AdjacentChunkRequest {
  chunkId: string;
  reelId: string;
  parentId: string;
  eligibleReelIds: string[];
  requiredIndexVersion?: string;
  limit?: number;
}

export interface SemanticReelDocument {
  id: string;
  reelId: string;
  userId: string;
  title?: string;
  description?: string;
  text: string;
  tags: string[];
  sourceDurationMs: number;
  sourceOrientation: ReelSourceOrientation;
  sourceLengthClass: ReelSourceLengthClass;
  indexAttemptId: string;
  indexVersion: string;
  embeddingProvider: string;
  embeddingModel: string;
  embeddingDimensions: number;
  embeddingVersion: string;
  chunkingVersion: string;
  summaryVersion: string;
  createdAt: string;
  updatedAt: string;
}

export interface SemanticIndexDeleteResult {
  deleted: boolean;
}

export interface SemanticIndexReindexResult {
  queued: boolean;
  indexAttemptId?: string;
  embeddingIdentity?: {
    model: string;
    dimensions: number;
    version: string;
  };
}

export interface SemanticIndexReindexRequest {
  reelId?: string;
  expectedEmbeddingIdentity?: {
    model: string;
    dimensions: number;
    version: string;
  };
  /** Require visual-frame analysis before this reindex may be committed. */
  requireVisualAnalysis?: boolean;
}
