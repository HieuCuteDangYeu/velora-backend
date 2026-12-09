import { isLongRangeTurn } from '@ai/domain/services/long-range-turn';
import { currentExperimentFlags } from '@ai/domain/services/rag-experiment-scope';
import {
  toIndexFusionOptions,
  toIndexKeywordQueryMode,
} from '@common/ai/rag-experiment-flags';
import { trimTranscriptToWindow } from '@ai/domain/services/transcript-window-trim';
import {
  requiresReelCoverage,
  sourceRetrievalPlan,
} from '@ai/domain/services/rag-source-retrieval-plan';
import type {
  IContentService,
  TranscriptMatch,
} from '@ai/domain/interfaces/content-service.interface';
import type { IEmbeddingService } from '@ai/domain/interfaces/embedding.service.interface';
import type { IAiApplicationConfig } from '@ai/domain/interfaces/ai-application-config.interface';
import type {
  RagChatRouteDecision,
  RagRequiredEvidence,
  RagRetrievalExecutionDiagnostics,
  RagRetrievalFailureStage,
  RagRetrievalMode,
  RagRetrievalPlan,
  RagRetrievalQueryDiagnostics,
  RagStructuredCallFailureDiagnostic,
} from '@ai/domain/interfaces/rag-chat-workflow.interface';
import type { IRagHierarchyShadowObservationRepository } from '@ai/domain/interfaces/rag-hierarchy-shadow-observation.repository.interface';
import type { IRetrievalEngine } from '@ai/domain/interfaces/retrieval-engine.interface';
import type { IReelSemanticIndexService } from '@ai/domain/interfaces/reel-semantic-index.service.interface';
import type { IRerankerService } from '@ai/domain/interfaces/reranker.service.interface';
import type {
  IStructuredLlmService,
  StructuredLlmJsonSchema,
} from '@ai/domain/interfaces/structured-llm.service.interface';
import type {
  SemanticIndexSearchRequest,
  SemanticIndexSearchResult,
  SemanticReelDocument,
} from '@common/processing/interfaces/semantic-index.interface';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  boundPromptText,
  readRagPromptBounds,
} from '@ai/domain/services/rag-prompt-bounds';

interface RawRetrievalPlan {
  mode?: unknown;
  query?: unknown;
  rewrittenQuery?: unknown;
  queries?: unknown;
  searchLimit?: unknown;
  rerankLimit?: unknown;
  shouldRerank?: unknown;
  requiresReelCoverage?: unknown;
  reason?: unknown;
}

interface RetrievalExecutionInput {
  userId: string;
  conversationId: string;
  mode: Exclude<RagRetrievalMode, 'NONE'>;
  queryText: string;
  queryEmbedding: number[];
  queryEmbeddingModel: string;
  queryEmbeddingVersion?: string;
  accessibleReelIds: string[];
  limit: number;
  includeTranscript: boolean;
  includeVisual: boolean;
  requiredEvidence: RagRequiredEvidence[];
  sourceOrder?: 'ASC';
  sourceTimestampSec?: number;
  sourceTimestampEndSec?: number;
  visualTimestampSec?: number;
  transcriptTimestampSec?: number;
  transcriptTimestampEndSec?: number;
  diagnostics?: RagRetrievalExecutionDiagnostics;
}

type RetrievalTemporalPlan = Pick<
  RagRetrievalPlan,
  | 'sourceTimestampSec'
  | 'sourceTimestampEndSec'
  | 'visualTimestampSec'
  | 'transcriptTimestampSec'
  | 'transcriptTimestampEndSec'
>;

// A summary range longer than this is read as sub-windows of about this length (see sampledRangeWindows).
const SAMPLED_RANGE_WINDOW_SECONDS = 150;
const MAX_SAMPLED_RANGE_WINDOWS = 8;
// A long-range turn (see long-range-turn.ts) reads up to 8 windows of the index's 20-result maximum.
const MAX_FULL_RANGE_WINDOWS = 8;
const MAX_CHUNKS_PER_READ = 20;
// Only the large reads of range summaries are sampled; the plan's read limit is 2 for other range questions.
const MIN_SAMPLED_RANGE_READ_LIMIT = 8;
// Matches the reel-indexing nearest-frame tolerance: a moment between sampled frames reads the nearest one.
const NEAREST_FRAME_TOLERANCE_SEC = 45;

@Injectable()
export class DeterministicRetrievalEngineAdapter implements IRetrievalEngine {
  private readonly logger = new Logger(
    DeterministicRetrievalEngineAdapter.name,
  );
  private hasWarnedBlockedHierarchyPromotion = false;

  constructor(
    @Inject('IStructuredLlmService')
    private readonly structuredLlmService: IStructuredLlmService,
    @Inject('IEmbeddingService')
    private readonly embeddingService: IEmbeddingService,
    @Inject('IContentService')
    private readonly contentService: IContentService,
    @Inject('IReelSemanticIndexService')
    private readonly semanticIndexService: IReelSemanticIndexService,
    @Inject('IRerankerService')
    private readonly rerankerService: IRerankerService,
    @Inject('IRagHierarchyShadowObservationRepository')
    private readonly hierarchyObservationRepository: IRagHierarchyShadowObservationRepository,
    private readonly config: ConfigService,
    @Inject('IAiApplicationConfig')
    private readonly applicationConfig: IAiApplicationConfig,
  ) {}

  async plan(input: {
    message: string;
    route: RagChatRouteDecision;
  }): Promise<RagRetrievalPlan> {
    return await this.planRetrieval(input);
  }

  async retrieve(input: {
    userId: string;
    conversationId: string;
    route: RagChatRouteDecision;
    plan: RagRetrievalPlan;
    accessibleReelIds?: string[];
    diagnostics?: RagRetrievalExecutionDiagnostics;
  }): Promise<TranscriptMatch[]> {
    const results = await this.retrieveWithinFlags(input);
    // USE_FRAME_EVIDENCE=false is transcript-only: no visual-scene search ran, and none may come back.
    return currentExperimentFlags().USE_FRAME_EVIDENCE
      ? results
      : results.filter((item) => item.evidenceType !== 'VISUAL');
  }

  private async retrieveWithinFlags(input: {
    userId: string;
    conversationId: string;
    route: RagChatRouteDecision;
    plan: RagRetrievalPlan;
    accessibleReelIds?: string[];
    diagnostics?: RagRetrievalExecutionDiagnostics;
  }): Promise<TranscriptMatch[]> {
    const diagnostics = input.diagnostics;
    this.initializeAccessDiagnostics(diagnostics, input.accessibleReelIds);
    const queries = this.getQueries(input.plan);
    const frameEvidence = currentExperimentFlags().USE_FRAME_EVIDENCE;
    const wantsVisual = input.route.requiredEvidence.includes('VISUAL');
    const includeVisual = frameEvidence && wantsVisual;
    const includeTranscript =
      (!wantsVisual && !input.route.requiredEvidence.includes('METADATA')) ||
      input.route.requiredEvidence.includes('TRANSCRIPT') ||
      input.route.requiredEvidence.includes('AUDIO') ||
      // Transcript-only: a question that needed frames is answered from the transcript instead.
      (!frameEvidence && wantsVisual);
    const allCandidates: TranscriptMatch[] = [];
    let accessibleReelIds: string[];
    try {
      accessibleReelIds =
        input.accessibleReelIds ??
        (await this.contentService.resolveReelContextAccess({
          userId: input.userId,
          conversationId: input.conversationId,
        }));
    } catch (error: unknown) {
      this.recordFailure(diagnostics, 'ACCESS_RESOLUTION', error);
      throw error;
    }
    this.initializeAccessDiagnostics(diagnostics, accessibleReelIds);
    if (
      input.route.reelQuestionType === 'REEL_METADATA' &&
      accessibleReelIds.length > 0
    ) {
      const targets =
        accessibleReelIds.length === 1
          ? accessibleReelIds
          : (
              await this.semanticIndexService.searchReels({
                queryText: queries.join(' '),
                filters: { reelIds: accessibleReelIds },
                limit: input.plan.searchLimit,
              })
            )
              .filter((item) => accessibleReelIds.includes(item.reelId))
              .map((item) => item.reelId);
      const targetIds = [...new Set(targets)];
      if (targetIds.length !== 1) return [];
      const documents = await Promise.all(
        targetIds.map(async (id) => {
          const document = await this.semanticIndexService.getReelDocument(id);
          return document?.reelId === id ? document : null;
        }),
      );
      const metadata = documents.flatMap((document): TranscriptMatch[] => {
        if (!document || !accessibleReelIds.includes(document.reelId))
          return [];
        const evidenceText = [
          document.title ? `Title: ${document.title}` : '',
          document.description ? `Description: ${document.description}` : '',
          document.tags.length ? `Tags: ${document.tags.join(', ')}` : '',
        ]
          .filter(Boolean)
          .join('\n');
        return evidenceText
          ? [
              {
                chunkId: document.id,
                reelId: document.reelId,
                indexVersion: document.indexVersion,
                title: document.title,
                description: document.description,
                tags: document.tags,
                evidenceType: 'METADATA',
                evidenceText,
                chunkText: evidenceText,
                distance: null,
              },
            ]
          : [];
      });
      if (diagnostics) diagnostics.retrievedCount = metadata.length;
      return metadata;
    }
    if (
      input.plan.sourceOrder === 'ASC' &&
      includeVisual &&
      includeTranscript &&
      input.plan.visualTimestampSec !== undefined &&
      input.plan.transcriptTimestampSec !== undefined &&
      accessibleReelIds.length === 1
    ) {
      const document = await this.semanticIndexService.getReelDocument(
        accessibleReelIds[0],
      );
      if (!document) return [];
      const transcriptTime = this.temporalSearchConstraints(
        input.plan,
        'TRANSCRIPT',
      );
      const visualTime = this.temporalSearchConstraints(input.plan, 'VISUAL');
      const [chunks, scenes] = await Promise.all([
        this.semanticIndexService.searchChunks({
          filters: { reelIds: accessibleReelIds },
          sourceOrder: 'ASC',
          ...transcriptTime,
          requiredIndexVersion: document.indexVersion,
          limit:
            transcriptTime.sourceTimestampEndSec !== undefined
              ? Math.max(2, Math.ceil(input.plan.searchLimit / 2))
              : Math.max(1, Math.ceil(input.plan.searchLimit / 2)),
        }),
        this.semanticIndexService.searchVisualScenes({
          filters: { reelIds: accessibleReelIds },
          sourceOrder: 'ASC',
          ...visualTime,
          requiredIndexVersion: document.indexVersion,
          limit:
            visualTime.sourceTimestampEndSec !== undefined
              ? Math.max(2, Math.ceil(input.plan.searchLimit / 2))
              : Math.max(1, Math.ceil(input.plan.searchLimit / 2)),
        }),
      ]);
      const hydrated = await this.hydrateAndExpand(
        [...chunks, ...scenes],
        accessibleReelIds,
      );
      if (diagnostics) diagnostics.retrievedCount = hydrated.length;
      return hydrated;
    }
    if (
      input.plan.sourceOrder === 'ASC' &&
      includeVisual &&
      !includeTranscript &&
      accessibleReelIds.length === 1
    ) {
      const document = await this.semanticIndexService.getReelDocument(
        accessibleReelIds[0],
      );
      if (!document) return [];
      const visualTime = this.temporalSearchConstraints(input.plan, 'VISUAL');
      const scenes = await this.semanticIndexService.searchVisualScenes({
        filters: { reelIds: accessibleReelIds },
        sourceOrder: 'ASC',
        ...visualTime,
        requiredIndexVersion: document.indexVersion,
        limit:
          visualTime.sourceTimestampEndSec !== undefined
            ? Math.max(2, input.plan.searchLimit)
            : 1,
      });
      const results: TranscriptMatch[] = [];
      for (const scene of scenes) {
        if (
          !accessibleReelIds.includes(scene.reelId) ||
          scene.evidenceType !== 'VISUAL'
        )
          continue;
        const point = visualTime.sourceTimestampSec;
        if (scene.indexVersion && scene.indexVersion !== document.indexVersion)
          continue;
        if (
          point !== undefined &&
          !(
            scene.startTime === point ||
            (typeof scene.startTime === 'number' &&
              typeof scene.endTime === 'number' &&
              scene.startTime <= point &&
              scene.endTime > point) ||
            // The index returns the nearest sampled frame for a moment between frames.
            (typeof scene.startTime === 'number' &&
              Math.abs(scene.startTime - point) <= NEAREST_FRAME_TOLERANCE_SEC)
          )
        )
          continue;
        results.push(this.toTranscriptMatch(scene, document));
      }
      if (diagnostics) diagnostics.retrievedCount = results.length;
      return results;
    }
    if (
      input.plan.sourceOrder === 'ASC' &&
      accessibleReelIds.length > 0 &&
      accessibleReelIds.length <= 8 &&
      (accessibleReelIds.length === 1 ||
        input.plan.requiresReelCoverage === true) &&
      includeTranscript &&
      !includeVisual
    ) {
      const transcriptTime = this.temporalSearchConstraints(
        input.plan,
        'TRANSCRIPT',
      );
      const perReelLimit =
        transcriptTime.sourceTimestampEndSec !== undefined
          ? Math.max(2, input.plan.searchLimit)
          : accessibleReelIds.length === 1
            ? 1
            : Math.max(
                1,
                Math.ceil(input.plan.searchLimit / accessibleReelIds.length),
              );
      const resultsByReel = await Promise.all(
        accessibleReelIds.map(async (reelId) => {
          const document =
            await this.semanticIndexService.getReelDocument(reelId);
          if (!document || document.reelId !== reelId) return [];
          const windows =
            accessibleReelIds.length === 1
              ? this.sampledRangeWindows(transcriptTime, perReelLimit)
              : undefined;
          const candidates = windows
            ? await this.readSampledRange(
                reelId,
                document.indexVersion,
                windows,
              )
            : await this.semanticIndexService.searchChunks({
                filters: { reelIds: [reelId] },
                sourceOrder: 'ASC',
                ...transcriptTime,
                requiredIndexVersion: document.indexVersion,
                limit: perReelLimit,
              });
          return candidates.flatMap((candidate) =>
            candidate.reelId === reelId &&
            (!candidate.indexVersion ||
              candidate.indexVersion === document.indexVersion)
              ? [
                  this.toTranscriptMatch(
                    this.trimToTranscriptWindow(candidate, transcriptTime),
                    document,
                  ),
                ]
              : [],
          );
        }),
      );
      const hydrated = resultsByReel.flat();
      if (diagnostics) diagnostics.retrievedCount = hydrated.length;
      return hydrated;
    }
    if (input.plan.mode === 'NONE') {
      if (diagnostics) {
        diagnostics.queryCount = diagnostics.queries.length;
        diagnostics.retrievedCount = 0;
      }
      return [];
    }
    if (accessibleReelIds.length === 0) {
      if (diagnostics) diagnostics.queryCount = 0;
      return [];
    }

    for (const queryText of queries) {
      const queryDiagnostics = this.beginQueryDiagnostics(
        diagnostics,
        input.plan.mode,
        includeTranscript,
        includeVisual,
      );
      let queryEmbedding: Awaited<
        ReturnType<IEmbeddingService['generateVector']>
      >;
      try {
        queryEmbedding = await this.embeddingService.generateVector({
          text: queryText,
          taskType: 'RETRIEVAL_QUERY',
        });
      } catch (error: unknown) {
        this.recordFailure(diagnostics, 'EMBEDDING', error);
        throw error;
      }
      const queryResults = await this.retrieveForQuery(
        {
          userId: input.userId,
          conversationId: input.conversationId,
          mode: input.plan.mode,
          queryText,
          queryEmbedding: queryEmbedding.values,
          queryEmbeddingModel: queryEmbedding.model,
          queryEmbeddingVersion: queryEmbedding.version,
          accessibleReelIds,
          limit: input.plan.searchLimit,
          includeTranscript,
          includeVisual,
          requiredEvidence: input.route.requiredEvidence,
          sourceOrder: input.plan.sourceOrder,
          sourceTimestampSec: input.plan.sourceTimestampSec,
          sourceTimestampEndSec: input.plan.sourceTimestampEndSec,
          visualTimestampSec: input.plan.visualTimestampSec,
          transcriptTimestampSec: input.plan.transcriptTimestampSec,
          transcriptTimestampEndSec: input.plan.transcriptTimestampEndSec,
          diagnostics,
        },
        queryDiagnostics,
      );
      allCandidates.push(...queryResults);
    }

    const retrieved = this.dedupeByChunkId(allCandidates);
    if (diagnostics) {
      diagnostics.queryCount = diagnostics.queries.length;
      diagnostics.retrievedCount = retrieved.length;
    }
    return retrieved;
  }

  async rerank(input: {
    plan: RagRetrievalPlan;
    retrievedChunks: TranscriptMatch[];
    requiredEvidence?: RagRequiredEvidence[];
    diagnostics?: RagRetrievalExecutionDiagnostics;
  }): Promise<TranscriptMatch[]> {
    if (input.diagnostics) {
      input.diagnostics.retrievedCount = input.retrievedChunks.length;
    }
    if (input.plan.mode === 'NONE' || input.retrievedChunks.length === 0) {
      if (input.diagnostics) input.diagnostics.rerankedCount = 0;
      return [];
    }

    try {
      // A long-range turn keeps every chunk of its chronological read; ranking them would drop most of the range.
      const keepAll = isLongRangeTurn() && input.plan.sourceOrder === 'ASC';
      const reranked = keepAll
        ? input.retrievedChunks
        : input.plan.shouldRerank && currentExperimentFlags().USE_RERANKER
          ? await this.rerankerService.rerank({
              queryText: this.getQueries(input.plan).join('\n'),
              candidates: input.retrievedChunks,
              limit: input.plan.rerankLimit,
            })
          : input.retrievedChunks.slice(0, input.plan.rerankLimit);
      const scoped = reranked.flatMap((item) => {
        const original = input.retrievedChunks.find(
          (candidate) =>
            candidate.chunkId === item.chunkId &&
            candidate.reelId === item.reelId,
        );
        return original ? [{ ...original, rerankScore: item.rerankScore }] : [];
      });
      const assembled: TranscriptMatch[] = [...scoped];
      const eligibleReelIds = [
        ...new Set(input.retrievedChunks.map((item) => item.reelId)),
      ];
      for (const item of scoped) {
        if (
          item.evidenceType !== 'TRANSCRIPT' ||
          !item.parentId ||
          !item.indexVersion
        )
          continue;
        const neighbors = await this.semanticIndexService.getAdjacentChunks({
          chunkId: item.chunkId,
          reelId: item.reelId,
          parentId: item.parentId,
          eligibleReelIds,
          requiredIndexVersion: item.indexVersion,
          limit: 2,
        });
        const document = await this.semanticIndexService.getReelDocument(
          item.reelId,
        );
        for (const neighbor of neighbors.sort(
          (a, b) => a.ordinal - b.ordinal || a.id.localeCompare(b.id),
        )) {
          if (
            neighbor.reelId !== item.reelId ||
            neighbor.parentId !== item.parentId ||
            neighbor.indexVersion !== item.indexVersion ||
            neighbor.evidenceType !== 'TRANSCRIPT'
          )
            continue;
          assembled.push(this.toTranscriptMatch(neighbor, document));
        }
      }
      const result = this.ensureRequiredEvidenceCoverage(
        this.ensureRequiredReelCoverage(
          this.dedupeByChunkId(assembled),
          input.retrievedChunks,
          input.plan.requiresReelCoverage === true,
        ),
        input.retrievedChunks,
        input.requiredEvidence ?? [],
        input.plan.requiresReelCoverage === true,
      );
      if (input.diagnostics) input.diagnostics.rerankedCount = result.length;
      return result;
    } catch (error: unknown) {
      this.recordFailure(input.diagnostics, 'RERANK', error);
      throw error;
    }
  }

  private async retrieveForQuery(
    input: RetrievalExecutionInput,
    queryDiagnostics?: RagRetrievalQueryDiagnostics,
  ): Promise<TranscriptMatch[]> {
    // USE_SECTION_SUMMARIES=false forces direct chunk retrieval and skips the section-based shadow comparison.
    // true (the default) leaves the RAG_HIERARCHICAL_* configuration in charge, as before.
    const sectionSummaries = currentExperimentFlags().USE_SECTION_SUMMARIES;
    const hierarchyRequested =
      sectionSummaries &&
      this.readBoolean('RAG_HIERARCHICAL_RETRIEVAL_ENABLED', false);
    const hierarchicalEnabled =
      this.hierarchicalRetrievalEnabled(hierarchyRequested);
    const shadowEnabled =
      sectionSummaries &&
      !hierarchicalEnabled &&
      (hierarchyRequested ||
        this.readBoolean('RAG_HIERARCHICAL_RETRIEVAL_SHADOW_ENABLED', true));

    if (hierarchicalEnabled) {
      return await this.retrieveHierarchically(input, queryDiagnostics);
    }

    const startedAt = Date.now();
    const direct = await this.retrieveDirectly(input, queryDiagnostics);
    const directMs = Date.now() - startedAt;

    if (shadowEnabled && input.includeTranscript) {
      try {
        const shadowStartedAt = Date.now();
        const hierarchical = await this.retrieveHierarchically(input);
        const hierarchicalMs = Date.now() - shadowStartedAt;
        await this.recordHierarchyShadowComparison({
          input,
          direct,
          hierarchical,
          directMs,
          hierarchicalMs,
        });
      } catch (error: unknown) {
        this.recordFailure(input.diagnostics, 'SEMANTIC_SEARCH', error);
        throw error;
      }
    }

    return direct;
  }

  private async retrieveHierarchically(
    input: RetrievalExecutionInput,
    queryDiagnostics?: RagRetrievalQueryDiagnostics,
  ): Promise<TranscriptMatch[]> {
    let candidates: SemanticIndexSearchResult[];
    try {
      const [transcriptCandidates, visualCandidates] = await Promise.all([
        input.includeTranscript
          ? this.retrieveTranscriptHierarchically(input)
          : Promise.resolve([] as SemanticIndexSearchResult[]),
        input.includeVisual
          ? this.retrieveVisualScenes(input)
          : Promise.resolve([] as SemanticIndexSearchResult[]),
      ]);
      candidates = [...transcriptCandidates, ...visualCandidates];
    } catch (error: unknown) {
      this.recordFailure(input.diagnostics, 'SEMANTIC_SEARCH', error);
      throw error;
    }
    if (queryDiagnostics)
      queryDiagnostics.semanticCandidateCount = candidates.length;
    try {
      const hydrated = await this.hydrateAndExpand(
        candidates,
        input.accessibleReelIds,
      );
      this.recordHydrationCounts(queryDiagnostics, hydrated.length);
      return hydrated;
    } catch (error: unknown) {
      this.recordFailure(input.diagnostics, 'HYDRATION', error);
      throw error;
    }
  }

  private async retrieveTranscriptHierarchically(
    input: RetrievalExecutionInput,
  ): Promise<SemanticIndexSearchResult[]> {
    const search = this.buildSearchRequest(input, 'TRANSCRIPT');
    const reelCandidates = await this.semanticIndexService.searchReels({
      ...search,
      filters: { reelIds: input.accessibleReelIds },
      limit: Math.min(Math.max(input.limit * 2, 8), 40),
    });
    if (reelCandidates.length === 0) return [];

    const longReelIds = reelCandidates
      .filter((candidate) => candidate.sourceLengthClass === 'LONG')
      .map((candidate) => candidate.reelId);
    const sectionCandidates =
      longReelIds.length > 0
        ? await this.semanticIndexService.searchSections({
            ...search,
            filters: {
              reelIds: longReelIds,
              sourceLengthClasses: ['LONG'],
            },
            limit: Math.min(Math.max(input.limit * 2, 8), 40),
          })
        : [];
    const parentIds = [
      ...reelCandidates
        .filter((candidate) => candidate.sourceLengthClass === 'SHORT')
        .map((candidate) => candidate.id),
      ...sectionCandidates.map((candidate) => candidate.id),
    ];
    if (parentIds.length === 0) return [];

    return await this.semanticIndexService.searchChunks({
      ...search,
      filters: {
        reelIds: reelCandidates.map((candidate) => candidate.reelId),
        parentIds,
      },
      limit: input.limit,
      candidateLimit: Math.min(Math.max(input.limit * 8, 50), 200),
    });
  }

  private async retrieveDirectly(
    input: RetrievalExecutionInput,
    queryDiagnostics?: RagRetrievalQueryDiagnostics,
  ): Promise<TranscriptMatch[]> {
    let candidates: SemanticIndexSearchResult[];
    try {
      const multiReel = input.accessibleReelIds.length > 1;
      const scopedReelIds = multiReel
        ? input.accessibleReelIds.slice(0, 8)
        : input.accessibleReelIds;
      const perReelLimit = multiReel
        ? Math.max(1, Math.ceil(input.limit / scopedReelIds.length))
        : input.limit;
      const [chunks, visualScenes] = await Promise.all([
        input.includeTranscript
          ? Promise.all(
              scopedReelIds.map((reelId) =>
                this.semanticIndexService.searchChunks({
                  ...this.buildSearchRequest(input, 'TRANSCRIPT'),
                  filters: { reelIds: [reelId] },
                  limit: perReelLimit,
                  candidateLimit: Math.min(Math.max(perReelLimit * 8, 50), 200),
                }),
              ),
            ).then((results) => results.flat())
          : Promise.resolve([] as SemanticIndexSearchResult[]),
        input.includeVisual
          ? multiReel
            ? Promise.all(
                scopedReelIds.map((reelId) =>
                  this.semanticIndexService.searchVisualScenes({
                    ...this.buildSearchRequest(input, 'VISUAL'),
                    filters: { reelIds: [reelId] },
                    limit: perReelLimit,
                    candidateLimit: Math.min(
                      Math.max(perReelLimit * 8, 50),
                      200,
                    ),
                  }),
                ),
              ).then((results) => results.flat())
            : this.retrieveVisualScenes(input)
          : Promise.resolve([] as SemanticIndexSearchResult[]),
      ]);
      candidates = [...chunks, ...visualScenes];
    } catch (error: unknown) {
      this.recordFailure(input.diagnostics, 'SEMANTIC_SEARCH', error);
      throw error;
    }
    if (queryDiagnostics)
      queryDiagnostics.semanticCandidateCount = candidates.length;
    try {
      const hydrated = await this.hydrateAndExpand(
        candidates,
        input.accessibleReelIds,
      );
      this.recordHydrationCounts(queryDiagnostics, hydrated.length);
      return hydrated;
    } catch (error: unknown) {
      this.recordFailure(input.diagnostics, 'HYDRATION', error);
      throw error;
    }
  }

  private async retrieveVisualScenes(
    input: RetrievalExecutionInput,
  ): Promise<SemanticIndexSearchResult[]> {
    return await this.semanticIndexService.searchVisualScenes({
      ...this.buildSearchRequest(input, 'VISUAL'),
      filters: { reelIds: input.accessibleReelIds },
      limit: input.limit,
      candidateLimit: Math.min(Math.max(input.limit * 8, 50), 200),
    });
  }

  private async hydrateAndExpand(
    candidates: SemanticIndexSearchResult[],
    accessibleReelIds: string[],
  ): Promise<TranscriptMatch[]> {
    const expanded = candidates.filter((candidate) =>
      accessibleReelIds.includes(candidate.reelId),
    );
    const documents = await Promise.all(
      [...new Set(expanded.map((candidate) => candidate.reelId))].map(
        async (reelId) =>
          [
            reelId,
            await this.semanticIndexService.getReelDocument(reelId),
          ] as const,
      ),
    );
    const documentByReelId = new Map<string, SemanticReelDocument | null>(
      documents,
    );
    return expanded.flatMap((candidate) => {
      const document = documentByReelId.get(candidate.reelId) ?? null;
      if (
        candidate.indexVersion &&
        document &&
        candidate.indexVersion !== document.indexVersion
      )
        return [];
      return [this.toTranscriptMatch(candidate, document)];
    });
  }

  private buildSearchRequest(
    input: RetrievalExecutionInput,
    evidenceType: 'TRANSCRIPT' | 'VISUAL',
  ): Pick<
    SemanticIndexSearchRequest,
    | 'queryText'
    | 'queryEmbedding'
    | 'queryEmbeddingModel'
    | 'queryEmbeddingVersion'
    | 'queryTags'
    | 'sourceOrder'
    | 'sourceTimestampSec'
    | 'sourceTimestampEndSec'
    | 'fusion'
    | 'keywordQueryMode'
  > {
    const flags = currentExperimentFlags();
    const fusion = toIndexFusionOptions(flags);
    const keywordQueryMode = toIndexKeywordQueryMode(flags);
    const sourceConstraints = {
      ...(input.sourceOrder ? { sourceOrder: input.sourceOrder } : {}),
      ...this.temporalSearchConstraints(input, evidenceType),
      ...(fusion ? { fusion } : {}),
    };
    // A branch is switched off by not sending its input: no embedding (no vector branch), no query
    // text (no keyword branch), no tags (no tag branch). With every flag on this is the original request.
    const vector = flags.USE_VECTOR_BRANCH
      ? {
          queryEmbedding: input.queryEmbedding,
          queryEmbeddingModel: input.queryEmbeddingModel,
          queryEmbeddingVersion: input.queryEmbeddingVersion,
        }
      : {};
    if (input.mode === 'REEL_VECTOR') {
      return { ...sourceConstraints, ...vector };
    }
    return {
      ...sourceConstraints,
      ...(flags.USE_KEYWORD_BRANCH
        ? {
            queryText: input.queryText,
            ...(keywordQueryMode ? { keywordQueryMode } : {}),
          }
        : {}),
      ...vector,
      ...(flags.USE_TAG_BRANCH
        ? { queryTags: this.extractExplicitQueryTags(input.queryText) }
        : {}),
    };
  }

  /**
   * One chronological read returns the first `limit` chunks of the range (at most 20, about the first
   * 2-3 minutes), so "summarize what is said from 7:17 to 14:45" never saw most of the range. A long
   * summary range is therefore read as several sub-windows with a few chunks each: the evidence stays the
   * same size but covers the whole range. Ranges of a few minutes and the small reads of other
   * questions are untouched. Opt-in (AI_TRANSCRIPT_RANGE_SAMPLING=true): measured on 26 chapter-by-time rows it
   * lowered long ranges 0.47 to 0.37 and raised "could not verify" answers from 2 to 5, because the local
   * verifier cannot tie a summary of scattered excerpts to the evidence.
   */
  private sampledRangeWindows(
    time: Pick<
      SemanticIndexSearchRequest,
      'sourceTimestampSec' | 'sourceTimestampEndSec'
    >,
    limit: number,
  ): Array<{ start: number; end: number; limit: number }> | undefined {
    const start = time.sourceTimestampSec;
    const end = time.sourceTimestampEndSec;
    // A long-range turn reads the whole range: contiguous windows, each as large as one read allows.
    if (
      isLongRangeTurn() &&
      start !== undefined &&
      end !== undefined &&
      Number.isFinite(start) &&
      Number.isFinite(end) &&
      end - start > SAMPLED_RANGE_WINDOW_SECONDS
    ) {
      const count = Math.min(
        MAX_FULL_RANGE_WINDOWS,
        Math.ceil((end - start) / SAMPLED_RANGE_WINDOW_SECONDS),
      );
      const width = (end - start) / count;
      return Array.from({ length: count }, (_, index) => ({
        start: start + index * width,
        end: index === count - 1 ? end : start + (index + 1) * width,
        limit: MAX_CHUNKS_PER_READ,
      }));
    }
    if (
      this.config.get<string>('AI_TRANSCRIPT_RANGE_SAMPLING') !== 'true' ||
      start === undefined ||
      end === undefined ||
      !Number.isFinite(start) ||
      !Number.isFinite(end) ||
      limit < MIN_SAMPLED_RANGE_READ_LIMIT ||
      end - start <= SAMPLED_RANGE_WINDOW_SECONDS
    ) {
      return undefined;
    }
    const count = Math.min(
      MAX_SAMPLED_RANGE_WINDOWS,
      Math.ceil((end - start) / SAMPLED_RANGE_WINDOW_SECONDS),
    );
    const width = (end - start) / count;
    const perWindow = Math.max(2, Math.floor(limit / count));
    return Array.from({ length: count }, (_, index) => ({
      start: start + index * width,
      end: index === count - 1 ? end : start + (index + 1) * width,
      limit: perWindow,
    }));
  }

  private async readSampledRange(
    reelId: string,
    indexVersion: string | undefined,
    windows: Array<{ start: number; end: number; limit: number }>,
  ): Promise<SemanticIndexSearchResult[]> {
    const reads = await Promise.all(
      windows.map((window) =>
        this.semanticIndexService.searchChunks({
          filters: { reelIds: [reelId] },
          sourceOrder: 'ASC',
          sourceTimestampSec: window.start,
          sourceTimestampEndSec: window.end,
          requiredIndexVersion: indexVersion,
          limit: window.limit,
        }),
      ),
    );
    const seen = new Set<string>();
    return reads
      .flat()
      .filter(
        (candidate) => !seen.has(candidate.id) && !!seen.add(candidate.id),
      )
      .sort((a, b) => (a.startTime ?? 0) - (b.startTime ?? 0));
  }

  private temporalSearchConstraints(
    plan: RetrievalTemporalPlan,
    evidenceType: 'TRANSCRIPT' | 'VISUAL',
  ): Pick<
    SemanticIndexSearchRequest,
    'sourceTimestampSec' | 'sourceTimestampEndSec'
  > {
    const hasModalitySpecificTime =
      plan.visualTimestampSec !== undefined ||
      plan.transcriptTimestampSec !== undefined ||
      plan.transcriptTimestampEndSec !== undefined;
    const sourceTimestampSec = hasModalitySpecificTime
      ? evidenceType === 'VISUAL'
        ? plan.visualTimestampSec
        : plan.transcriptTimestampSec
      : plan.sourceTimestampSec;
    const sourceTimestampEndSec = hasModalitySpecificTime
      ? evidenceType === 'TRANSCRIPT'
        ? plan.transcriptTimestampEndSec
        : undefined
      : plan.sourceTimestampEndSec;
    return {
      ...(sourceTimestampSec !== undefined ? { sourceTimestampSec } : {}),
      ...(sourceTimestampEndSec !== undefined ? { sourceTimestampEndSec } : {}),
    };
  }

  private extractExplicitQueryTags(queryText: string): string[] {
    const tags = queryText
      .split(/[^#\p{L}\p{N}_-]+/u)
      .filter((token) => /^#[\p{L}\p{N}_-]+$/u.test(token));
    return [...new Set(tags.map((tag) => tag.slice(1).toLowerCase()))].slice(
      0,
      8,
    );
  }

  private hierarchicalRetrievalEnabled(requested: boolean): boolean {
    if (!requested) {
      return false;
    }

    const environment =
      this.config.get<string>('NODE_ENV')?.trim().toLowerCase() ?? '';
    if (environment !== 'production') {
      return true;
    }

    const promotionApproved = this.readBoolean(
      'RAG_HIERARCHICAL_RETRIEVAL_PROMOTION_APPROVED',
      false,
    );
    if (promotionApproved) {
      return true;
    }

    if (!this.hasWarnedBlockedHierarchyPromotion) {
      this.hasWarnedBlockedHierarchyPromotion = true;
      this.logger.warn(
        '[HierarchyRollout] production hierarchy serving was requested but promotion is not approved; serving direct retrieval and forcing hierarchy shadow instead',
      );
    }

    return false;
  }

  private readBoolean(name: string, fallback: boolean): boolean {
    const value = this.config.get<string>(name)?.trim().toLowerCase();
    if (value === 'true') return true;
    if (value === 'false') return false;
    return fallback;
  }

  private initializeAccessDiagnostics(
    diagnostics: RagRetrievalExecutionDiagnostics | undefined,
    accessibleReelIds: string[] | undefined,
  ): void {
    if (!diagnostics || !accessibleReelIds) return;
    if (
      diagnostics.accessibleReelCount > 0 ||
      diagnostics.accessibleReelIds.length > 0
    ) {
      return;
    }
    diagnostics.accessibleReelCount = accessibleReelIds.length;
    diagnostics.accessibleReelIds = accessibleReelIds.slice(0, 32);
    diagnostics.accessibleReelIdsTruncated = accessibleReelIds.length > 32;
  }

  private beginQueryDiagnostics(
    diagnostics: RagRetrievalExecutionDiagnostics | undefined,
    mode: Exclude<RagRetrievalMode, 'NONE'>,
    includeTranscript: boolean,
    includeVisual: boolean,
  ): RagRetrievalQueryDiagnostics | undefined {
    if (!diagnostics) return undefined;
    const query: RagRetrievalQueryDiagnostics = {
      queryOrdinal: diagnostics.queries.length + 1,
      mode,
      includeTranscript,
      includeVisual,
      semanticCandidateCount: 0,
      hydratedCandidateCount: 0,
      returnedChunkCount: 0,
    };
    diagnostics.queries.push(query);
    return query;
  }

  private recordHydrationCounts(
    diagnostics: RagRetrievalQueryDiagnostics | undefined,
    count: number,
  ): void {
    if (!diagnostics) return;
    diagnostics.hydratedCandidateCount = count;
    diagnostics.returnedChunkCount = count;
  }

  private recordFailure(
    diagnostics: RagRetrievalExecutionDiagnostics | undefined,
    failedStage: RagRetrievalFailureStage,
    error: unknown,
  ): void {
    if (!diagnostics || diagnostics.failedStage) return;
    diagnostics.failedStage = failedStage;
    const record =
      error && typeof error === 'object'
        ? (error as Record<string, unknown>)
        : {};
    if (error instanceof Error) diagnostics.errorName = error.name;
    if (typeof record.code === 'string') diagnostics.errorCode = record.code;
    if (typeof record.providerCategory === 'string') {
      diagnostics.providerCategory = record.providerCategory as NonNullable<
        RagRetrievalExecutionDiagnostics['providerCategory']
      >;
    }
  }

  /** A range read keeps only the speech inside the asked window (see trimTranscriptToWindow). */
  private trimToTranscriptWindow(
    candidate: SemanticIndexSearchResult,
    time: Pick<
      SemanticIndexSearchRequest,
      'sourceTimestampSec' | 'sourceTimestampEndSec'
    >,
  ): SemanticIndexSearchResult {
    const start = time.sourceTimestampSec;
    const end = time.sourceTimestampEndSec;
    if (
      start === undefined ||
      end === undefined ||
      typeof candidate.startTime !== 'number' ||
      typeof candidate.endTime !== 'number' ||
      !candidate.evidenceText?.trim()
    )
      return candidate;
    return {
      ...candidate,
      evidenceText: trimTranscriptToWindow(
        candidate.evidenceText.trim(),
        candidate.startTime,
        candidate.endTime,
        start,
        end,
      ),
    };
  }

  private toTranscriptMatch(
    candidate: SemanticIndexSearchResult,
    document: SemanticReelDocument | null,
  ): TranscriptMatch {
    const vectorScore =
      candidate.vectorDistance === undefined
        ? 0
        : Math.min(Math.max(1 - candidate.vectorDistance, 0), 1);
    const keywordScore = candidate.keywordRank ? 1 / candidate.keywordRank : 0;
    const metadataScore = candidate.metadataRank
      ? 1 / candidate.metadataRank
      : 0;
    const hasVector = candidate.vectorRank !== undefined;
    const hasLexical =
      candidate.keywordRank !== undefined ||
      candidate.metadataRank !== undefined;
    const retrievalText = candidate.retrievalText || candidate.text;
    const evidenceText = candidate.evidenceText?.trim() || undefined;
    return {
      chunkId: candidate.id,
      parentId: candidate.parentId,
      ordinal: candidate.ordinal,
      indexVersion: candidate.indexVersion,
      reelId: candidate.reelId,
      title: document?.title,
      description: document?.description,
      tags: candidate.tags,
      chunkText: evidenceText ?? '',
      retrievalText,
      evidenceText,
      evidenceType: candidate.evidenceType,
      startTime: candidate.startTime,
      endTime: candidate.endTime,
      distance: candidate.vectorDistance ?? null,
      score: candidate.rrfScore,
      vectorScore,
      keywordScore,
      metadataScore,
      matchedBy:
        hasVector && hasLexical ? 'HYBRID' : hasVector ? 'VECTOR' : 'KEYWORD',
    };
  }

  private async recordHierarchyShadowComparison(input: {
    input: RetrievalExecutionInput;
    direct: TranscriptMatch[];
    hierarchical: TranscriptMatch[];
    directMs: number;
    hierarchicalMs: number;
  }): Promise<void> {
    const limit = Math.max(input.direct.length, input.hierarchical.length, 1);
    const directIds = input.direct.map((item) => item.chunkId);
    const hierarchicalIds = input.hierarchical.map((item) => item.chunkId);
    const directIdSet = new Set(directIds);
    const hierarchicalIdSet = new Set(hierarchicalIds);
    const intersection = [...directIdSet].filter((id) =>
      hierarchicalIdSet.has(id),
    );
    const union = new Set([...directIdSet, ...hierarchicalIdSet]);
    const overlapAtK = intersection.length / limit;
    const jaccard = union.size ? intersection.length / union.size : 1;

    this.logger.log(
      `[HierarchicalRetrievalShadow] ${JSON.stringify({
        directMs: input.directMs,
        hierarchicalMs: input.hierarchicalMs,
        direct: directIds.length,
        hierarchical: hierarchicalIds.length,
        overlapAtK: Number(overlapAtK.toFixed(4)),
        jaccard: Number(jaccard.toFixed(4)),
      })}`,
    );

    try {
      await this.hierarchyObservationRepository.save({
        userId: input.input.userId,
        conversationId: input.input.conversationId,
        queryText: input.input.queryText,
        retrievalMode: input.input.mode,
        requiredEvidence: input.input.requiredEvidence,
        directChunkIds: directIds,
        hierarchicalChunkIds: hierarchicalIds,
        directMs: input.directMs,
        hierarchicalMs: input.hierarchicalMs,
        overlapAtK,
        jaccard,
      });
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(
        `[HierarchyRollout] failed to persist shadow observation: ${message}`,
      );
    }
  }

  private async planRetrieval(input: {
    message: string;
    route: RagChatRouteDecision;
  }): Promise<RagRetrievalPlan> {
    const message = boundPromptText(
      input.message,
      readRagPromptBounds(this.config).maxUserMessageChars,
    );
    if (!input.route.needsRetrieval) {
      return {
        mode: 'NONE',
        query: message,
        queries: [],
        searchLimit: 0,
        rerankLimit: 0,
        shouldRerank: false,
        reason: 'Router decided retrieval is not needed.',
        diagnostics: {
          modelRole: 'RETRIEVAL_PLANNER',
          providerStatus: 'NOT_CALLED',
          decisionSource: 'NOT_REQUIRED',
        },
      };
    }
    if (input.route.requiredEvidence.includes('AUDIO')) {
      return {
        mode: 'NONE',
        query: message,
        queries: [],
        searchLimit: 0,
        rerankLimit: 0,
        shouldRerank: false,
        requiresReelCoverage: false,
        reason:
          'Non-speech audio evidence is not available in the semantic index.',
        diagnostics: {
          modelRole: 'RETRIEVAL_PLANNER',
          providerStatus: 'NOT_CALLED',
          decisionSource: 'NOT_REQUIRED',
        },
      };
    }
    const sourcePlan = sourceRetrievalPlan(message, input.route);
    if (sourcePlan) return sourcePlan;
    const semanticCalls: RagStructuredCallFailureDiagnostic[] = [];
    try {
      const raw =
        await this.structuredLlmService.generateObject<RawRetrievalPlan>({
          systemPrompt: this.buildSystemPrompt(),
          userPrompt: this.buildUserPrompt(message, input.route),
          jsonSchema: this.getJsonSchema(),
          maxTokens:
            this.applicationConfig.maxCompletionTokens('RETRIEVAL_PLANNER'),
          modelRole: 'RETRIEVAL_PLANNER',
          temperature: 0,
          model: this.config.getOrThrow<string>('AI_RETRIEVAL_PLANNER_MODEL'),
          timeoutMs: Number(
            this.config.get<string>('AI_RETRIEVAL_PLANNER_TIMEOUT_MS') ??
              '8000',
          ),
          onDiagnostics: (diagnostics) => {
            const safeDiagnostics = { ...diagnostics };
            delete safeDiagnostics.requestId;
            semanticCalls.push(safeDiagnostics);
          },
        });
      return {
        ...this.normalize(raw, message),
        diagnostics: {
          modelRole: 'RETRIEVAL_PLANNER',
          model: this.config.getOrThrow<string>('AI_RETRIEVAL_PLANNER_MODEL'),
          providerStatus: 'SUCCESS',
          decisionSource: 'LLM',
          semanticCalls,
        },
      };
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(
        `[RetrievalEngine] semantic planner failed closed: ${message}`,
      );
      return {
        mode: 'NONE',
        query: message,
        queries: [],
        searchLimit: 0,
        rerankLimit: 0,
        shouldRerank: false,
        reason: 'Structured semantic retrieval planner unavailable.',
        diagnostics: {
          modelRole: 'RETRIEVAL_PLANNER',
          providerStatus: 'ERROR',
          decisionSource: 'FAIL_CLOSED',
          semanticCalls,
        },
      };
    }
  }

  private buildSystemPrompt(): string {
    return `
You are a retrieval planning agent for reel/video RAG.

Decide the best retrieval queries and retrieval settings.

Rules:
1. Return only structured JSON matching the schema.
2. Do not answer the user.
3. Keep each query focused on the requested reel evidence.
4. Rewrite only when the user message is conversational, ambiguous, or contains references.
5. Do not invent facts not present in the user message.
6. Retrieval is scoped to reels shared into the current conversation.
7. For complex questions, produce up to 3 focused queries.
8. For simple questions, produce 1 query.
9. REEL_VECTOR means semantic vector search only. Use it when lexical wording is likely noisy or paraphrased.
10. REEL_HYBRID means semantic vector + full-text search, with explicit #hashtags also eligible for tag matching. Prefer it for normal factual reel questions.
11. The execution layer selects transcript and/or sampled visual-scene evidence from the router's required-evidence decision. Do not try to change that evidence policy.
12. Return exactly these nine fields: mode, query, rewrittenQuery, queries, searchLimit, rerankLimit, shouldRerank, requiresReelCoverage, reason.
13. Set requiresReelCoverage=true when the user asks for a comparison, contrast, difference, or a fact about both/each of multiple shared Reels. Also set it when the question separately names distinct Episode or Reel numbers as source references, even without comparison wording. Set it false for a single-Reel request. This only controls evidence allocation; it does not choose which Reels the user may access.
14. mode must be NONE, REEL_VECTOR, or REEL_HYBRID. query and rewrittenQuery are strings; use an empty rewrittenQuery when no rewrite is needed. queries is an array of one to three query strings. searchLimit is an integer from 1 to 20, rerankLimit is an integer from 1 to 10, shouldRerank and requiresReelCoverage are booleans, and reason is a concise string.
`.trim();
  }

  private buildUserPrompt(
    message: string,
    route: RagChatRouteDecision,
  ): string {
    return `
User message:
${message}

Required evidence:
${route.requiredEvidence.join(', ')}
`.trim();
  }

  private getJsonSchema(): StructuredLlmJsonSchema {
    return {
      type: 'object',
      additionalProperties: false,
      required: [
        'mode',
        'query',
        'rewrittenQuery',
        'queries',
        'searchLimit',
        'rerankLimit',
        'shouldRerank',
        'requiresReelCoverage',
        'reason',
      ],
      properties: {
        mode: {
          type: 'string',
          enum: ['NONE', 'REEL_VECTOR', 'REEL_HYBRID'],
        },
        query: { type: 'string', maxLength: 500 },
        rewrittenQuery: { type: 'string', maxLength: 500 },
        queries: {
          type: 'array',
          minItems: 1,
          maxItems: 3,
          items: { type: 'string', minLength: 1, maxLength: 500 },
        },
        searchLimit: { type: 'number', minimum: 1, maximum: 20 },
        rerankLimit: { type: 'number', minimum: 1, maximum: 10 },
        shouldRerank: { type: 'boolean' },
        requiresReelCoverage: { type: 'boolean' },
        reason: { type: 'string', minLength: 1, maxLength: 240 },
      },
    };
  }

  private normalize(
    raw: RawRetrievalPlan,
    fallbackQuery: string,
  ): RagRetrievalPlan {
    const mode =
      raw.mode === 'REEL_VECTOR' || raw.mode === 'REEL_HYBRID'
        ? raw.mode
        : 'REEL_HYBRID';
    const query =
      typeof raw.query === 'string' && raw.query.trim()
        ? raw.query.trim()
        : fallbackQuery;
    const rewrittenQuery =
      typeof raw.rewrittenQuery === 'string' && raw.rewrittenQuery.trim()
        ? raw.rewrittenQuery.trim()
        : undefined;
    const queries = this.normalizeQueries(raw.queries, rewrittenQuery || query);
    return {
      mode,
      query,
      rewrittenQuery,
      queries,
      searchLimit: this.normalizeLimit(raw.searchLimit, 8, 1, 20),
      rerankLimit: this.normalizeLimit(raw.rerankLimit, 5, 1, 10),
      shouldRerank:
        typeof raw.shouldRerank === 'boolean' ? raw.shouldRerank : true,
      requiresReelCoverage:
        raw.requiresReelCoverage === true ||
        requiresReelCoverage(fallbackQuery),
      reason:
        typeof raw.reason === 'string' && raw.reason.trim()
          ? raw.reason.trim()
          : 'No retrieval reason provided.',
    };
  }

  private normalizeQueries(value: unknown, fallbackQuery: string): string[] {
    if (!Array.isArray(value)) return [fallbackQuery];
    const seen = new Set<string>();
    const queries: string[] = [];
    for (const item of value) {
      if (typeof item !== 'string') continue;
      const query = item.replace(/\s+/g, ' ').trim();
      if (!query || seen.has(query.toLowerCase())) continue;
      seen.add(query.toLowerCase());
      queries.push(query);
      if (queries.length >= 3) break;
    }
    return queries.length > 0 ? queries : [fallbackQuery];
  }

  private getQueries(plan: RagRetrievalPlan): string[] {
    if (plan.queries && plan.queries.length > 0) return plan.queries;
    return [plan.rewrittenQuery?.trim() || plan.query];
  }

  private dedupeByChunkId(chunks: TranscriptMatch[]): TranscriptMatch[] {
    const map = new Map<string, TranscriptMatch>();
    for (const chunk of chunks) {
      const existing = map.get(chunk.chunkId);
      if (!existing || (chunk.score ?? 0) > (existing.score ?? 0)) {
        map.set(chunk.chunkId, chunk);
      }
    }
    return [...map.values()];
  }

  private ensureRequiredEvidenceCoverage(
    selected: TranscriptMatch[],
    retrieved: TranscriptMatch[],
    requiredEvidence: RagRequiredEvidence[],
    preserveReelCoverage: boolean,
  ): TranscriptMatch[] {
    const result = [...selected];
    const supportedTypes = requiredEvidence.filter((type) =>
      ['TRANSCRIPT', 'VISUAL', 'METADATA'].includes(type),
    );
    if (preserveReelCoverage) {
      const reelIds = [...new Set(retrieved.map((item) => item.reelId))];
      for (const reelId of reelIds) {
        for (const evidenceType of supportedTypes) {
          if (
            result.some(
              (item) =>
                item.reelId === reelId && item.evidenceType === evidenceType,
            )
          )
            continue;
          const fallback = retrieved.find(
            (item) =>
              item.reelId === reelId && item.evidenceType === evidenceType,
          );
          if (
            fallback &&
            !result.some((item) => item.chunkId === fallback.chunkId)
          ) {
            result.push(fallback);
          }
        }
      }
      return result;
    }
    for (const evidenceType of supportedTypes) {
      if (result.some((item) => item.evidenceType === evidenceType)) continue;
      const fallback = retrieved.find(
        (item) => item.evidenceType === evidenceType,
      );
      if (
        fallback &&
        !result.some((item) => item.chunkId === fallback.chunkId)
      ) {
        result.push(fallback);
      }
    }
    return result;
  }

  private ensureRequiredReelCoverage(
    selected: TranscriptMatch[],
    retrieved: TranscriptMatch[],
    required: boolean,
  ): TranscriptMatch[] {
    if (!required) return selected;
    const reelIds = [...new Set(retrieved.map((item) => item.reelId))];
    if (reelIds.length <= 1) return selected;
    const result = [...selected];
    for (const reelId of reelIds) {
      if (result.some((item) => item.reelId === reelId)) continue;
      const fallback = retrieved.find((item) => item.reelId === reelId);
      if (fallback) result.push(fallback);
    }
    return result;
  }

  private normalizeLimit(
    value: unknown,
    fallback: number,
    min: number,
    max: number,
  ): number {
    if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
    return Math.min(Math.max(Math.floor(value), min), max);
  }
}
