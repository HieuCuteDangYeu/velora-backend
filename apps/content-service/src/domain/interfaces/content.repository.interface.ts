import { TranscriptSegment } from '@common/ai/interfaces/transcription-result.interface';
import type { CompleteReelIndexCommand } from '@common/processing/interfaces/complete-reel-index.interface';
import type { ReelContextAccessRequest } from '@common/content/interfaces/reel-context-search-request.interface';
import type { ReelMonitoringSnapshot } from '@common/content/dtos/reel-monitoring-snapshot.dto';
import type {
  ReelHlsReplacementPlan,
  ReelHlsReplacementCommand,
  ReelHlsReplacementResult,
} from '@common/content/reel-hls-replacement';
import type {
  ReelIndexStatus,
  ReelMediaStatus,
  ReelSourceLengthClass,
  ReelSourceOrientation,
} from '@common/content/interfaces/reel-state.interface';
import type { ReelMediaJob } from '@common/processing/interfaces/reel-media-job.interface';
import type { ReelMediaOutput } from '@common/processing/interfaces/reel-media-output.interface';
import { SearchTagItem } from '@common/search/interfaces/search-tag.interface';
import {
  SearchSuggestionItem,
  SearchSuggestionType,
} from '@common/search/interfaces/search-suggestions-response.interface';
import { ReelShareLink } from '../entities/reel-share-link.entity';
import { ReelShare } from '../entities/reel-share.entity';
import { ReelSeries } from '../entities/reel-series.entity';
import { Reel } from '../entities/reel.entity';

export interface ReelProcessingMediaMetadata {
  sourceDurationMs?: number;
  outputDurationMs?: number;
  sourceWidth?: number;
  sourceHeight?: number;
  sourceFps?: number;
  sourceBitrateKbps?: number;
  sourceHasAudio?: boolean;
  sourceRotation?: number;
  sourceCodec?: string;
  sourcePixelFormat?: string;
  sourceAudioCodec?: string;
  sourceFileSizeBytes?: number;
  sourceVariableFrameRate?: boolean;
  sourceOrientation?: ReelSourceOrientation;
  sourceLengthClass?: ReelSourceLengthClass;
  sourceAspectRatio?: number;
  sourceEffectiveWidth?: number;
  sourceEffectiveHeight?: number;
  encodedVariantCount?: number;
  encodedMaxHeight?: number;
  encodedFps?: number;
}

export interface ReelListQuery {
  userId?: string;
  viewerId?: string;
  visibility?: 'public' | 'friends' | 'private';
  seriesId?: string;
  limit?: number;
  cursor?: { createdAt: Date; id: string };
  onlyPublished?: boolean;
  ranked?: boolean;
}

export interface RecommendedReelsQuery {
  viewerId: string;
  limit?: number;
  cursor?: ReelCursor;
  excludeRecentlySeen?: boolean;
  excludedUserIds?: string[];
}

export interface ReelUpdateData {
  title?: string;
  description?: string;
  tags?: string[];
  visibility?: 'public' | 'friends' | 'private';
}

export interface ReelSeriesCreateData {
  ownerId: string;
  title: string;
  description?: string;
  visibility: 'public' | 'friends' | 'private';
}

export interface ReelSeriesUpdateData {
  title?: string;
  description?: string;
  visibility?: 'public' | 'friends' | 'private';
}

export interface ReelSeriesListQuery {
  ownerId: string;
  visibility?: 'public' | 'friends' | 'private';
  limit?: number;
  cursor?: ReelCursor;
}

export interface ReelSeriesCandidateQuery {
  ownerId: string;
  visibility: 'public' | 'friends' | 'private';
  limit?: number;
  cursor?: ReelCursor;
}

export interface ReelSeriesListRecord {
  id: string;
  ownerId: string;
  title: string;
  description?: string;
  visibility: 'public' | 'friends' | 'private';
  createdAt: Date;
  updatedAt: Date;
  episodeCount: number;
  firstReelId?: string;
  coverThumbnailKey?: string;
}

export type ReelSeriesMetadataRecord = Omit<
  ReelSeriesListRecord,
  'firstReelId' | 'coverThumbnailKey' | 'episodeCount'
>;

export interface ReelSeriesEpisodeCursor {
  episodeNumber: number;
  id: string;
}

export interface ReelSeriesEpisodesQuery {
  seriesId: string;
  limit: number;
  onlyCompleted: boolean;
  aroundReelId?: string;
  cursor?: ReelSeriesEpisodeCursor;
  direction?: 'previous' | 'next';
}

export interface ReelSeriesEpisodesRecord {
  items: Reel[];
  episodeCount: number;
  previousCursor: ReelSeriesEpisodeCursor | null;
  nextCursor: ReelSeriesEpisodeCursor | null;
}

export interface ReelSeriesEpisodePageRecord extends ReelSeriesEpisodesRecord {
  series: ReelSeriesMetadataRecord & { episodeCount: number };
}

export interface ReelCursor {
  createdAt: Date;
  id: string;
}

export interface ReelProfileContextQuery {
  anchor: Reel;
  before: number;
  after: number;
}

export interface ReelProfileContextResult {
  items: Reel[];
  selectedIndex: number;
  previousCursor: ReelCursor | null;
  nextCursor: ReelCursor | null;
}

export interface ReelShareCreateInput {
  reelId: string;
  ownerId: string;
  sharedByUserId: string;
  sharedWithUserId?: string | null;
  conversationId: string;
  messageId?: string | null;
}

export interface ReelShareLinkCreateInput {
  reelId: string;
  ownerId: string;
  token: string;
  createdBy: string;
  expiresAt?: Date | null;
}

export interface ReelShareLinkWithReel {
  link: ReelShareLink;
  reel: Reel;
}

export interface ReelViewEventInput {
  reelId: string;
  userId: string;
  sessionId?: string;
  eventType:
    | 'IMPRESSION'
    | 'WATCH_START'
    | 'WATCH_PROGRESS'
    | 'WATCH_END'
    | 'SKIP'
    | 'COMPLETE'
    | 'REPLAY'
    | 'PAUSE'
    | 'RESUME'
    | 'MUTE'
    | 'UNMUTE';
  watchMs?: number;
  durationMs?: number;
  percentageWatched?: number;
  muted?: boolean;
  completed?: boolean;
  replayed?: boolean;
  skipped?: boolean;
}

export interface ReelSearchQuery {
  query: string;
  viewerId?: string;
  limit?: number;
}

export interface SearchSuggestionsQuery {
  viewerId?: string;
  type?: SearchSuggestionType;
  limit?: number;
}

export type SearchSuggestion = SearchSuggestionItem;

export interface SearchReelTagsQuery {
  /** Normalized prefix/substring; omit for trending tags. */
  query?: string;
  limit: number;
}

export interface ListReelsByTagQuery {
  /** Normalized tag key (see normalizeReelSearchTag). */
  tag: string;
  limit: number;
  cursor?: ReelCursor;
  excludedUserIds?: string[];
}

export interface ReelMediaOutboxEventInput {
  id: string;
  eventType: string;
  payload: ReelMediaJob;
  createdAt: Date;
}

export interface CompleteExistingHlsEvidenceInput {
  reelId: string;
  mediaAttemptId: string;
  transcriptionAudioManifestKey: string;
  visualFrameManifestKey: string;
  mediaMetadata: ReelProcessingMediaMetadata;
}

export interface ReelSearchResult {
  reel: Reel;
  score: number;
}

export interface FriendsReelsQuery {
  friendUserIds: string[];
  excludedUserIds?: string[];
  limit?: number;
  cursor?: ReelCursor;
}

export interface IContentRepository {
  reserveReelHlsReplacement(plan: ReelHlsReplacementPlan): Promise<void>;
  completeReelHlsReplacement(
    command: ReelHlsReplacementCommand,
  ): Promise<ReelHlsReplacementResult>;
  getReelMonitoringSnapshot(): Promise<ReelMonitoringSnapshot>;

  reserveReelUploadLease(input: {
    userId: string;
    publishIntentId: string;
    mediaKey: string;
    fileType: string;
    expiresAt: Date;
  }): Promise<void>;

  listExpiredReelUploadLeases(
    now: Date,
  ): Promise<Array<{ id: string; mediaKey: string; expiresAt: Date }>>;

  cleanupExpiredReelUploadLease(id: string, now: Date): Promise<boolean>;

  completeReelUploadLeaseCleanup(id: string, now: Date): Promise<boolean>;

  isReelMediaOutputPrefixProtected(
    prefix: string,
    mediaAttemptId: string,
  ): Promise<boolean>;

  createReelWithMediaJob(
    reel: Partial<Reel>,
    outboxEvent: ReelMediaOutboxEventInput,
  ): Promise<Reel>;

  findByPublishIntentId(
    userId: string,
    publishIntentId: string,
  ): Promise<Reel | null>;

  queueReelProcessingAttemptWithMediaJob(
    reelId: string,
    mediaAttemptId: string,
    indexAttemptId: string,
    outboxEvent: ReelMediaOutboxEventInput,
    preserveMediaReady?: boolean,
  ): Promise<Reel>;

  claimProcessingAttempt(input: {
    reelId: string;
    processingAttemptId: string;
    allowReclaim?: boolean;
    evidenceOnly?: boolean;
    userId?: string;
    hlsMasterKey?: string;
  }): Promise<boolean>;

  completeMediaProcessing(input: {
    reelId: string;
    mediaAttemptId: string;
    mediaMetadata: ReelProcessingMediaMetadata;
    mediaOutput: ReelMediaOutput;
  }): Promise<boolean>;

  completeExistingHlsEvidence(
    input: CompleteExistingHlsEvidenceInput,
  ): Promise<boolean>;

  updateMediaStatus(input: {
    reelId: string;
    mediaAttemptId: string;
    mediaStatus: ReelMediaStatus;
  }): Promise<boolean>;

  updateIndexStatus(input: {
    reelId: string;
    indexAttemptId: string;
    indexStatus: ReelIndexStatus;
  }): Promise<boolean>;

  claimIndexingAttempt(input: {
    reelId: string;
    indexAttemptId: string;
    allowReclaim?: boolean;
  }): Promise<boolean>;

  reportIndexingProgress(input: {
    reelId: string;
    indexAttemptId: string;
    stage: string;
    progress: number;
  }): Promise<boolean>;

  completeIndexing(input: CompleteReelIndexCommand): Promise<boolean>;

  failIndexing(input: {
    reelId: string;
    indexAttemptId: string;
    errorDetail: string;
  }): Promise<boolean>;

  /** Finishes a reel whose index job was deliberately not sent (REEL_INDEX_SKIP_TAG). */
  markIndexSkipped(input: {
    reelId: string;
    indexAttemptId: string;
  }): Promise<boolean>;

  queueReelIndexingAttempt(
    reelId: string,
    options?: { requireVisualAnalysis?: boolean },
  ): Promise<string | null>;

  updateReelStatus(
    id: string,
    status: 'PENDING' | 'PROCESSING' | 'COMPLETED' | 'FAILED',
    transcript?: string,
    transcriptVtt?: string,
    transcriptSegments?: TranscriptSegment[],
    thumbnailKey?: string,
    processingStage?: string,
    processingMessage?: string,
    processingProgress?: number,
    title?: string,
    description?: string,
    tags?: string[],
    expectedProcessingAttemptId?: string,
    processingErrorCode?: string,
    processingErrorDetail?: string,
    mediaMetadata?: ReelProcessingMediaMetadata,
    sourceMode?: 'SOURCE_VIDEO' | 'EXISTING_HLS',
  ): Promise<Reel>;

  findById(id: string): Promise<Reel | null>;

  createReelSeries(data: ReelSeriesCreateData): Promise<ReelSeries>;

  findReelSeriesById(id: string): Promise<ReelSeries | null>;

  findReelSeriesMetadataById(
    id: string,
  ): Promise<ReelSeriesMetadataRecord | null>;

  listReelSeries(query: ReelSeriesListQuery): Promise<{
    items: ReelSeriesListRecord[];
    nextCursor: ReelCursor | null;
  }>;

  listReelSeriesEpisodes(
    query: ReelSeriesEpisodesQuery,
  ): Promise<ReelSeriesEpisodesRecord>;

  listReelSeriesCandidates(query: ReelSeriesCandidateQuery): Promise<{
    items: Reel[];
    nextCursor: ReelCursor | null;
  }>;

  updateReelSeries(
    id: string,
    ownerId: string,
    data: ReelSeriesUpdateData,
  ): Promise<ReelSeries | null>;

  deleteReelSeries(id: string, ownerId: string): Promise<boolean>;

  addReelsToSeries(input: {
    seriesId: string;
    reelIds: string[];
    ownerId: string;
  }): Promise<boolean>;

  removeReelFromSeries(input: {
    seriesId: string;
    reelId: string;
    ownerId: string;
  }): Promise<boolean>;

  reorderReelSeries(input: {
    seriesId: string;
    ownerId: string;
    reelIds: string[];
  }): Promise<boolean>;

  shareReel(input: ReelShareCreateInput): Promise<ReelShare>;

  updateReelShareMessageId(
    shareId: string,
    messageId: string,
  ): Promise<ReelShare>;

  createReelShareLink(input: ReelShareLinkCreateInput): Promise<ReelShareLink>;

  findActiveReelShareLinkByReelAndCreator(input: {
    reelId: string;
    createdBy: string;
    now: Date;
  }): Promise<ReelShareLink | null>;

  findReelShareLinkByToken(
    token: string,
  ): Promise<ReelShareLinkWithReel | null>;

  incrementReelShareLinkClickCount(id: string): Promise<ReelShareLink>;

  revokeReelShareLink(input: {
    token: string;
    revokedByUserId: string;
  }): Promise<ReelShareLink | null>;

  findAccessibleSharedReelIds(
    input: ReelContextAccessRequest,
  ): Promise<string[]>;

  /** Titles of the given Reels, keyed by id. Reels without a title are left out. */
  findReelTitles(ids: string[]): Promise<Record<string, string>>;

  findSearchablePublicReels(ids: string[]): Promise<Reel[]>;

  getSearchSuggestions(
    query: SearchSuggestionsQuery,
  ): Promise<SearchSuggestion[]>;

  searchReelTags(query: SearchReelTagsQuery): Promise<SearchTagItem[]>;

  listReelsByTag(query: ListReelsByTagQuery): Promise<{
    items: Reel[];
    nextCursor: ReelCursor | null;
  }>;

  listRecommendedReels(query: RecommendedReelsQuery): Promise<{
    items: Reel[];
    nextCursor: ReelCursor | null;
  }>;

  listReels(query: ReelListQuery): Promise<{
    items: Reel[];
    nextCursor: ReelCursor | null;
  }>;

  getProfileReelContext(
    query: ReelProfileContextQuery,
  ): Promise<ReelProfileContextResult>;

  updateReel(
    id: string,
    data: ReelUpdateData,
    userId: string,
  ): Promise<Reel | null>;

  deleteReel(id: string, userId: string): Promise<boolean>;

  listFriendsReels(query: FriendsReelsQuery): Promise<{
    items: Reel[];
    nextCursor: ReelCursor | null;
  }>;
}
