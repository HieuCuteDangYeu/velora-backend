import type {
  AdjacentChunkRequest,
  SemanticIndexEvidenceType,
  SemanticIndexSearchFilters,
  SemanticIndexSearchRequest,
  SemanticIndexSearchResult,
  SemanticReelDocument,
} from '@common/processing/interfaces/semantic-index.interface';
import { SEMANTIC_INDEX_EMBEDDING_DIMENSIONS } from '@common/processing/interfaces/semantic-index.interface';
import type {
  ISemanticIndexRepository,
  SemanticIndexCandidate,
} from '@indexing/domain/interfaces/semantic-index.repository.interface';
import type { IArtifactStorage } from '@indexing/domain/interfaces/artifact-storage.interface';
import { PrismaService } from '@indexing/infrastructure/prisma/prisma.service';
import type {
  IReelVectorStore,
  ReelVectorPayload,
  VectorKind,
  VectorTuple,
} from '@indexing/domain/interfaces/reel-vector-store.interface';
import {
  VECTOR_TABLES,
  validateVector,
  vectorHash,
  vectorPointId,
} from '@indexing/domain/services/reel-vector-manifest';
import { PrismaVectorProjectionRepository } from './prisma-vector-projection.repository';
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/reel-indexing-client';
import { createHash, randomUUID } from 'crypto';

// A question about 3:02 is answered from the nearest sampled frame no further than this away; at one frame a
// minute every moment has one, and a sparser older index refuses rather than describe a distant scene.
const NEAREST_FRAME_TOLERANCE_SEC = 45;

type SemanticTable =
  | 'ReelDocument'
  | 'ReelSection'
  | 'ReelChunk'
  | 'ReelVisualScene';

interface NormalizedFusion {
  mode: 'rrf' | 'convex';
  rrfK: number;
  weights: { vector: number; keyword: number; tag: number };
}

interface SearchRow {
  id: string;
  indexVersion?: string;
  reelId: string;
  parentId: string | null;
  ordinal: number;
  userId: string;
  text: string;
  retrievalText: string;
  evidenceText: string | null;
  evidenceType: SemanticIndexEvidenceType;
  tags: string[];
  startTime: number | null;
  endTime: number | null;
  sourceDurationMs: number;
  sourceOrientation: SemanticIndexSearchResult['sourceOrientation'];
  sourceLengthClass: SemanticIndexSearchResult['sourceLengthClass'];
  rrfScore: number;
  vectorDistance: number | null;
  vectorRank: bigint | null;
  keywordRank: bigint | null;
  metadataRank: bigint | null;
  keywordScore?: number | null;
  tagScore?: number | null;
}

interface ScopeRow {
  rowId: string;
  record: ReelVectorPayload & { id: string; [key: string]: unknown };
  digest: string;
  generation: bigint | null;
  manifestHash: string | null;
  readyCollection: string | null;
  readyFingerprint: string | null;
  readyEpoch: string | null;
  readyAt: Date | null;
  epoch: string | null;
}

/** The in-scope rows of one search scope, with what the Qdrant query and hit check derive from them. */
interface CapturedScope {
  fingerprint: string;
  rows: ScopeRow[];
  tuples: VectorTuple[];
  pointIds: string[];
  rowByPointId: Map<string, ScopeRow>;
  capturedAt: number;
}

// Reading the whole scope costs 100-160 ms for ~5-7k rows, while its fingerprint costs ~15-30 ms; the
// rows are re-read only when the fingerprint changes. The age limit is a safety net, not the freshness
// mechanism.
const SCOPE_CACHE_MAX_ENTRIES = 32;
const SCOPE_CACHE_MAX_AGE_MS = 5 * 60_000;

interface ReelDocumentRow {
  id: string;
  reelId: string;
  userId: string;
  title: string | null;
  description: string | null;
  text: string;
  tags: string[];
  sourceDurationMs: number;
  sourceOrientation: SemanticReelDocument['sourceOrientation'];
  sourceLengthClass: SemanticReelDocument['sourceLengthClass'];
  indexAttemptId: string;
  indexVersion: string;
  embeddingProvider: string;
  embeddingModel: string;
  embeddingDimensions: number;
  embeddingVersion: string;
  chunkingVersion: string;
  summaryVersion: string;
  createdAt: Date;
  updatedAt: Date;
}

@Injectable()
export class PrismaSemanticIndexRepository implements ISemanticIndexRepository {
  private readonly scopeCache = new Map<string, CapturedScope>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    @Optional() private readonly projections?: PrismaVectorProjectionRepository,
    @Optional()
    @Inject('IReelVectorStore')
    private readonly vectors?: IReelVectorStore,
    @Optional()
    @Inject('IArtifactStorage')
    private readonly artifacts?: IArtifactStorage,
  ) {}

  async persistCandidate(input: SemanticIndexCandidate): Promise<void> {
    const reel = input.documents.filter((document) => document.kind === 'REEL');
    const sections = input.documents.filter(
      (document) => document.kind === 'SECTION',
    );
    const chunks = input.documents.filter(
      (document) => document.kind === 'CHUNK',
    );
    const visualScenes = input.documents.filter(
      (document) => document.kind === 'VISUAL_SCENE',
    );
    if (reel.length !== 1) {
      throw new Error('Semantic index requires exactly one Reel document');
    }
    input.documents.forEach((document) => this.validateDocument(document));
    if (!this.projections?.enabled)
      throw new Error('Qdrant vector publication must be enabled');
    const staged = await this.stageVectorBundle(input);

    await this.prisma.$transaction(async (transaction) => {
      await transaction.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${input.job.reelId}))`;
      await this.projections?.assertReplaceable(
        transaction,
        input.job.reelId,
        input.job.indexAttemptId,
      );
      await transaction.transcriptionSegment.deleteMany({
        where: { indexAttemptId: input.job.indexAttemptId },
      });
      await transaction.reelVisualScene.deleteMany({
        where: { indexAttemptId: input.job.indexAttemptId },
      });
      await transaction.reelChunk.deleteMany({
        where: { indexAttemptId: input.job.indexAttemptId },
      });
      await transaction.reelSection.deleteMany({
        where: { indexAttemptId: input.job.indexAttemptId },
      });
      await transaction.reelDocument.deleteMany({
        where: { indexAttemptId: input.job.indexAttemptId },
      });

      await transaction.$executeRaw(
        this.insertDocuments('ReelDocument', reel, input),
      );
      if (sections.length) {
        await transaction.$executeRaw(
          this.insertDocuments('ReelSection', sections, input),
        );
      }
      if (chunks.length) {
        await transaction.$executeRaw(
          this.insertDocuments('ReelChunk', chunks, input),
        );
      }
      if (visualScenes.length) {
        await transaction.$executeRaw(
          this.insertDocuments('ReelVisualScene', visualScenes, input),
        );
      }
      if (input.transcriptSegments?.length) {
        await transaction.transcriptionSegment.createMany({
          data: input.transcriptSegments.map((segment, ordinal) => ({
            id: randomUUID(),
            reelId: input.job.reelId,
            indexAttemptId: input.job.indexAttemptId,
            ordinal,
            startTime: segment.start,
            endTime: segment.end,
            text: segment.text,
          })),
        });
      }
      await this.projections?.capture(
        transaction,
        input.job.reelId,
        input.job.indexAttemptId,
        { key: staged.key, sha256: staged.sha256, candidate: input },
      );
    });
  }

  private async stageVectorBundle(
    input: SemanticIndexCandidate,
  ): Promise<{ key: string; sha256: string }> {
    if (!this.artifacts)
      throw new Error('Qdrant staging storage is unavailable');
    if (!input.documents.length || input.documents.length > 20000)
      throw new Error('Semantic projection exceeds the point limit');
    const scope = createHash('sha256')
      .update(`${input.job.reelId}\0${input.job.indexAttemptId}`)
      .digest('hex');
    const prefix = `reel-indexing/semantic-bundles/${scope}`;
    const shards: { key: string; sha256: string; count: number }[] = [];
    for (let offset = 0; offset < input.documents.length; offset += 128) {
      const documents = input.documents
        .slice(offset, offset + 128)
        .map((document) => ({
          kind: document.kind,
          id: document.id,
          embedding: document.embedding,
        }));
      const bytes = Buffer.from(JSON.stringify({ version: 1, documents }));
      const sha256 = createHash('sha256').update(bytes).digest('hex');
      const key = `${prefix}/${sha256}.part.json`;
      await this.artifacts.putVerifiedArtifact({ key, bytes, sha256 });
      shards.push({ key, sha256, count: documents.length });
    }
    const manifestBytes = Buffer.from(
      JSON.stringify({ version: 1, count: input.documents.length, shards }),
    );
    const sha256 = createHash('sha256').update(manifestBytes).digest('hex');
    const key = `${prefix}/${sha256}.manifest.json`;
    await this.artifacts.putVerifiedArtifact({
      key,
      bytes: manifestBytes,
      sha256,
    });
    return { key, sha256 };
  }

  async activateCandidate(
    reelId: string,
    indexAttemptId: string,
  ): Promise<void> {
    await this.prisma.$transaction(async (transaction) => {
      await transaction.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${reelId}))`;
      await this.projections?.assertReady(transaction, reelId, indexAttemptId);
      await transaction.reelVisualScene.updateMany({
        where: { reelId, isActive: true },
        data: { isActive: false },
      });
      await transaction.reelChunk.updateMany({
        where: { reelId, isActive: true },
        data: { isActive: false },
      });
      await transaction.reelSection.updateMany({
        where: { reelId, isActive: true },
        data: { isActive: false },
      });
      await transaction.reelDocument.updateMany({
        where: { reelId, isActive: true },
        data: { isActive: false },
      });
      const activated = await transaction.reelDocument.updateMany({
        where: { reelId, indexAttemptId },
        data: { isActive: true },
      });
      if (activated.count !== 1) {
        throw new Error(`Semantic candidate ${indexAttemptId} is missing`);
      }
      await transaction.reelSection.updateMany({
        where: { reelId, indexAttemptId },
        data: { isActive: true },
      });
      await transaction.reelChunk.updateMany({
        where: { reelId, indexAttemptId },
        data: { isActive: true },
      });
      await transaction.reelVisualScene.updateMany({
        where: { reelId, indexAttemptId },
        data: { isActive: true },
      });
      await this.projections?.revoke(transaction, reelId, {
        exceptAttempt: indexAttemptId,
      });
      await transaction.reelVisualScene.deleteMany({
        where: { reelId, indexAttemptId: { not: indexAttemptId } },
      });
      await transaction.reelChunk.deleteMany({
        where: { reelId, indexAttemptId: { not: indexAttemptId } },
      });
      await transaction.reelSection.deleteMany({
        where: { reelId, indexAttemptId: { not: indexAttemptId } },
      });
      await transaction.reelDocument.deleteMany({
        where: { reelId, indexAttemptId: { not: indexAttemptId } },
      });
      await transaction.transcriptionSegment.deleteMany({
        where: { reelId, indexAttemptId: { not: indexAttemptId } },
      });
      const completed = await transaction.indexingAttempt.updateMany({
        where: { reelId, indexAttemptId },
        data: { status: 'COMPLETED', lastError: null },
      });
      if (completed.count !== 1) {
        throw new Error(`Indexing attempt ${indexAttemptId} is missing`);
      }
    });
  }

  async discardCandidate(
    reelId: string,
    indexAttemptId: string,
  ): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${reelId}))`;
      if (
        await tx.reelDocument.count({
          where: { reelId, indexAttemptId, isActive: true },
        })
      )
        return;
      await this.projections?.revoke(tx, reelId, { indexAttemptId });
      await tx.reelVisualScene.deleteMany({
        where: { reelId, indexAttemptId },
      });
      await tx.reelChunk.deleteMany({ where: { reelId, indexAttemptId } });
      await tx.reelSection.deleteMany({ where: { reelId, indexAttemptId } });
      await tx.reelDocument.deleteMany({ where: { reelId, indexAttemptId } });
      await tx.transcriptionSegment.deleteMany({
        where: { reelId, indexAttemptId },
      });
    });
  }

  async searchReels(
    input: SemanticIndexSearchRequest,
  ): Promise<SemanticIndexSearchResult[]> {
    return await this.search('ReelDocument', input);
  }

  async searchSections(
    input: SemanticIndexSearchRequest,
  ): Promise<SemanticIndexSearchResult[]> {
    return await this.search('ReelSection', input);
  }

  async searchChunks(
    input: SemanticIndexSearchRequest,
  ): Promise<SemanticIndexSearchResult[]> {
    return await this.search('ReelChunk', input);
  }

  async searchVisualScenes(
    input: SemanticIndexSearchRequest,
  ): Promise<SemanticIndexSearchResult[]> {
    return await this.search('ReelVisualScene', input);
  }

  async getAdjacentChunks(
    input: AdjacentChunkRequest,
  ): Promise<SemanticIndexSearchResult[]> {
    const chunkId = input.chunkId?.trim();
    const reelId = input.reelId?.trim();
    const parentId = input.parentId?.trim();
    const eligibleReelIds = this.cleanStrings(input.eligibleReelIds);
    if (!chunkId || !reelId || !parentId || !eligibleReelIds.includes(reelId)) {
      return [];
    }

    const requiredIndexVersion = input.requiredIndexVersion?.trim();
    const rows = await this.prisma.$queryRaw<SearchRow[]>(Prisma.sql`
      WITH target AS (
        SELECT "ordinal" FROM "ReelChunk"
        WHERE "id" = ${chunkId} AND "reelId" = ${reelId}
          AND "parentId" = ${parentId} AND "isActive" = true
          ${requiredIndexVersion ? Prisma.sql`AND "indexVersion" = ${requiredIndexVersion}` : Prisma.empty}
        LIMIT 1
      )
      SELECT c."id", c."indexVersion", c."reelId", c."parentId", c."ordinal", c."userId",
        c."retrievalText" AS "text", c."retrievalText" AS "retrievalText",
        c."evidenceText", 'TRANSCRIPT'::text AS "evidenceType", c."tags",
        c."startTime", c."endTime", c."sourceDurationMs", c."sourceOrientation",
        c."sourceLengthClass", 0::double precision AS "rrfScore",
        NULL::double precision AS "vectorDistance", NULL::bigint AS "vectorRank",
        NULL::bigint AS "keywordRank", NULL::bigint AS "metadataRank"
      FROM "ReelChunk" c, target
      WHERE c."reelId" = ${reelId}
        AND c."parentId" = ${parentId}
        AND c."isActive" = true
        AND c."ordinal" BETWEEN target."ordinal" - 1 AND target."ordinal" + 1
        ${requiredIndexVersion ? Prisma.sql`AND c."indexVersion" = ${requiredIndexVersion}` : Prisma.empty}
      ORDER BY c."ordinal"
      LIMIT ${this.boundedInt(input.limit, 3, 1, 3)}
    `);
    return rows.map((row) => this.toSearchResult(row));
  }

  async getReelDocument(reelId: string): Promise<SemanticReelDocument | null> {
    const rows = await this.prisma.$queryRaw<ReelDocumentRow[]>(Prisma.sql`
      SELECT "id", "reelId", "userId", "title", "description",
        "retrievalText" AS "text", "tags", "sourceDurationMs",
        "sourceOrientation", "sourceLengthClass", "indexAttemptId", "indexVersion",
        "embeddingProvider", "embeddingModel", "embeddingDimensions", "embeddingVersion",
        "chunkingVersion", "summaryVersion", "createdAt", "updatedAt"
      FROM "ReelDocument"
      WHERE "reelId" = ${reelId} AND "isActive" = true
      LIMIT 1
    `);
    const row = rows[0];
    if (!row) return null;
    return {
      ...row,
      title: row.title ?? undefined,
      description: row.description ?? undefined,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  async deleteReel(reelId: string): Promise<boolean> {
    return await this.prisma.$transaction(async (transaction) => {
      await transaction.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${reelId}))`;
      await this.projections?.tombstone(transaction, reelId);
      const deleted = await transaction.reelDocument.deleteMany({
        where: { reelId },
      });
      await transaction.reelVisualScene.deleteMany({ where: { reelId } });
      await transaction.reelSection.deleteMany({ where: { reelId } });
      await transaction.reelChunk.deleteMany({ where: { reelId } });
      await transaction.transcriptionSegment.deleteMany({ where: { reelId } });
      await transaction.embeddingCacheEntry.deleteMany({
        where: {
          OR: [
            { stableItemId: `reel:${reelId}` },
            { stableItemId: { startsWith: `reel:${reelId}:` } },
          ],
        },
      });
      await transaction.indexingAttempt.deleteMany({ where: { reelId } });
      return deleted.count > 0;
    });
  }

  private async search(
    target: SemanticTable,
    input: SemanticIndexSearchRequest,
  ): Promise<SemanticIndexSearchResult[]> {
    if (
      input.filters?.reelIds !== undefined &&
      !this.cleanStrings(input.filters.reelIds).length
    )
      return [];
    if (
      (target === 'ReelChunk' || target === 'ReelVisualScene') &&
      input.sourceOrder === 'ASC'
    ) {
      if (!this.cleanStrings(input.filters?.reelIds).length) return [];
      const where = this.filters(
        input.filters ?? {},
        [],
        input.requiredIndexVersion,
      );
      const limit = this.boundedInt(input.limit, 1, 1, 20);
      const point = input.sourceTimestampSec;
      if (point !== undefined && (!Number.isFinite(point) || point < 0))
        return [];
      const endPoint = input.sourceTimestampEndSec;
      if (
        endPoint !== undefined &&
        (!Number.isFinite(endPoint) || endPoint < 0 || endPoint < (point ?? 0))
      )
        return [];
      // Frames are sampled points, so "what is on screen at 3:02" rarely names a sampled second exactly;
      // the nearest sampled frame within the tolerance answers it.
      const nearestFrame =
        point !== undefined &&
        endPoint === undefined &&
        target === 'ReelVisualScene';
      const timeFilter =
        point === undefined
          ? Prisma.empty
          : endPoint !== undefined
            ? Prisma.sql`AND t."startTime" <= ${endPoint} AND t."endTime" >= ${point}`
            : nearestFrame
              ? Prisma.sql`AND (t."startTime" = ${point} OR (t."startTime" <= ${point} AND t."endTime" > ${point}) OR ABS(t."startTime" - ${point}) <= ${NEAREST_FRAME_TOLERANCE_SEC})`
              : Prisma.sql`AND (t."startTime" = ${point} OR (t."startTime" <= ${point} AND t."endTime" > ${point}))`;
      const timeOrder =
        endPoint !== undefined && point !== undefined
          ? Prisma.sql`ORDER BY CASE WHEN ABS(t."startTime" - ${point}) <= 0.05 AND ABS(t."endTime" - ${endPoint}) <= 0.05 THEN 0 WHEN t."startTime" >= ${point} AND t."endTime" <= ${endPoint} THEN 1 ELSE 2 END, t."startTime" ASC NULLS LAST, t."endTime" ASC NULLS LAST, t."ordinal" ASC, t."id" ASC`
          : nearestFrame
            ? Prisma.sql`ORDER BY CASE WHEN t."startTime" = ${point} OR (t."startTime" <= ${point} AND t."endTime" > ${point}) THEN 0 ELSE 1 END, ABS(t."startTime" - ${point}) ASC, t."startTime" ASC NULLS LAST, t."ordinal" ASC, t."id" ASC`
            : point !== undefined && target === 'ReelChunk'
              ? // "What is said at 3:33": several chunks cover the second, and the earliest one starts
                // up to a window earlier. The chunk whose middle is nearest the asked time is the
                // one about it.
                Prisma.sql`ORDER BY ABS((COALESCE(t."startTime", 0) + COALESCE(t."endTime", 0)) / 2.0 - ${point}) ASC, t."startTime" ASC NULLS LAST, t."ordinal" ASC, t."id" ASC`
              : Prisma.sql`ORDER BY t."startTime" ASC NULLS LAST, t."ordinal" ASC, t."id" ASC`;
      const chronologicalTable = Prisma.raw(`"${target}"`);
      const chronologicalType =
        target === 'ReelVisualScene' ? 'VISUAL' : 'TRANSCRIPT';
      const rows = await this.prisma.$queryRaw<SearchRow[]>(Prisma.sql`
        SELECT t."id", t."indexVersion", t."reelId", t."parentId", t."ordinal", t."userId",
          t."retrievalText" AS "text", t."retrievalText", t."evidenceText", ${chronologicalType}::text AS "evidenceType", t."tags",
          t."startTime", t."endTime", t."sourceDurationMs", t."sourceOrientation", t."sourceLengthClass",
          0::double precision AS "rrfScore", NULL::double precision AS "vectorDistance", NULL::bigint AS "vectorRank", NULL::bigint AS "keywordRank", NULL::bigint AS "metadataRank"
        FROM ${chronologicalTable} t WHERE t."isActive" = true ${where} ${timeFilter}
        ${timeOrder} LIMIT ${limit}
      `);
      return rows.map((row) => this.toSearchResult(row));
    }
    const normalized = this.normalizeSearch(input);
    if (normalized.queryEmbedding) {
      if (
        this.config.get<string>('INDEX_VECTOR_SEARCH_BACKEND') !== 'qdrant' ||
        !this.projections ||
        !this.vectors ||
        !this.projections.required
      )
        throw new Error('Qdrant vector retrieval is required');
      const started = Date.now();
      let fallback = 'unavailable';
      let cause: unknown;
      const timing = { qdrantMs: 0, sqlMs: 0 };
      const measured = async <T>(
        key: 'qdrantMs' | 'sqlMs',
        operation: () => Promise<T>,
      ): Promise<T> => {
        const start = Date.now();
        try {
          return await operation();
        } finally {
          timing[key] += Date.now() - start;
        }
      };
      try {
        const result = input.fastScopeCheck
          ? await this.searchQdrant(target, normalized, measured)
          : await this.searchQdrantLegacy(target, normalized, measured);
        this.vectorTelemetry({
          backend: 'qdrant',
          ...timing,
          totalMs: Date.now() - started,
        });
        return result.map((row) => this.toSearchResult(row));
      } catch (error) {
        cause = error;
        fallback =
          error instanceof Error &&
          [
            'publication_not_required',
            'projection_incomplete',
            'scope_changed',
            'hit_mismatch',
          ].includes(error.message)
            ? error.message
            : 'unavailable';
      }
      this.vectorTelemetry({
        backend: 'qdrant',
        fallback,
        ...timing,
        totalMs: Date.now() - started,
      });
      throw new Error('Qdrant semantic retrieval is unavailable', {
        cause,
      });
    }
    return (await this.searchPostgres(target, normalized)).map((row) =>
      this.toSearchResult(row),
    );
  }

  private vectorTelemetry(
    fields: Record<string, string | number | boolean>,
  ): void {
    new Logger('SemanticVectorSearch').log(JSON.stringify(fields));
  }

  private async searchPostgres(
    target: SemanticTable,
    normalized: ReturnType<PrismaSemanticIndexRepository['normalizeSearch']>,
  ): Promise<SearchRow[]> {
    if (normalized.queryEmbedding)
      throw new Error('Vector similarity search must use Qdrant');
    const query = this.searchQuery(target, normalized);
    const rows = await this.prisma.$queryRaw<SearchRow[]>(query);
    return rows;
  }

  private searchQuery(
    target: SemanticTable,
    normalized: ReturnType<PrismaSemanticIndexRepository['normalizeSearch']>,
    external?: { rowId: string; rank: number; distance: number }[],
  ): Prisma.Sql {
    const table = Prisma.raw(`"${target}"`);
    const evidenceType: SemanticIndexEvidenceType =
      target === 'ReelVisualScene'
        ? 'VISUAL'
        : target === 'ReelDocument'
          ? 'METADATA'
          : 'TRANSCRIPT';
    const where = this.filters(
      normalized.filters,
      normalized.excludedIds,
      normalized.requiredIndexVersion,
    );
    const embeddingIdentity = normalized.embeddingDimensions
      ? Prisma.sql`AND t."embeddingDimensions" = ${normalized.embeddingDimensions}
          AND t."embeddingModel" = ${normalized.queryEmbeddingModel}
          AND t."embeddingVersion" = ${normalized.queryEmbeddingVersion}`
      : Prisma.empty;
    const vectorCandidates = Prisma.sql`
      SELECT "rowId", rank::bigint, distance FROM jsonb_to_recordset(${JSON.stringify(external ?? [])}::jsonb)
        AS x("rowId" text, rank integer, distance double precision)
    `;
    // Default: reciprocal rank fusion with k = 60, the original query. `fusion` is set only by ablation experiments.
    // rrfK is validated to an integer in normalizeFusion, so inlining it as a literal cannot inject SQL.
    const convex =
      normalized.fusion?.mode === 'convex' ? normalized.fusion : undefined;
    const rrfK = Prisma.raw(String(normalized.fusion?.rrfK ?? 60));
    const branchScores =
      convex !== undefined || normalized.includeBranchScores === true;
    // Keyword branch query. Default: websearch_to_tsquery, every word required, ranked by ts_rank_cd.
    // any_words (ablation only): the OR of the words, ranked by ts_rank. The words come from the same
    // parser that built the index (to_tsvector 'simple'), quoted with quote_literal, so no query text can
    // add an operator. A text with no words yields a NULL query and matches nothing.
    const anyWords = normalized.keywordQueryMode === 'any_words';
    const tsQuery = anyWords
      ? Prisma.sql`(SELECT to_tsquery('simple', string_agg(quote_literal(w.lexeme), ' | '))
          FROM unnest(to_tsvector('simple', ${normalized.queryText})) AS w)`
      : Prisma.sql`websearch_to_tsquery('simple', ${normalized.queryText})`;
    const keywordRank = anyWords
      ? Prisma.sql`ts_rank(t."searchVector", ${tsQuery})`
      : Prisma.sql`ts_rank_cd(t."searchVector", ${tsQuery})`;
    const keywordScore = branchScores
      ? Prisma.sql`, ${keywordRank} AS score`
      : Prisma.empty;
    const metadataScore = branchScores
      ? Prisma.sql`, cardinality(ARRAY(
              SELECT unnest(t."tags") INTERSECT SELECT unnest(${normalized.queryTags}::text[])
            )) AS score`
      : Prisma.empty;
    // Convex fusion: each branch score is min-max normalised over the fused candidates, then weighted.
    // A branch with a single distinct score normalises to 1 for rows it returned and 0 for the rest.
    const norm = (value: string, present: string) =>
      Prisma.raw(`(CASE WHEN ${present} IS NULL THEN 0
        WHEN max(${value}) OVER () = min(${value}) OVER () THEN 1
        ELSE (${value} - min(${value}) OVER ()) / (max(${value}) OVER () - min(${value}) OVER ()) END)`);
    const w = convex ? convex.weights : undefined;
    const total = w ? w.vector + w.keyword + w.tag : 1;
    const fusedScore = convex
      ? Prisma.sql`((${w!.vector / total}::double precision) * ${norm('(1 - v.distance)', 'v.distance')} +
         (${w!.keyword / total}::double precision) * ${norm('k.score', 'k.score')} +
         (${w!.tag / total}::double precision) * ${norm('m.score', 'm.score')})::double precision`
      : Prisma.sql`(coalesce(1.0 / (${rrfK} + v.rank), 0) +
         coalesce(1.0 / (${rrfK} + k.rank), 0) +
         coalesce(1.0 / (${rrfK} + m.rank), 0))::double precision`;
    const branchScoreColumns = normalized.includeBranchScores
      ? Prisma.sql` k.score AS "keywordScore", m.score AS "tagScore",`
      : Prisma.empty;
    return Prisma.sql`
      WITH vector_candidates AS (
        ${vectorCandidates}
      ), keyword_candidates AS (
        SELECT t."rowId",
          row_number() OVER (
            ORDER BY ${keywordRank} DESC,
              t."rowId"
          ) AS rank${keywordScore}
        FROM ${table} t
        WHERE t."isActive" = true
          AND ${normalized.queryText} <> ''
          AND t."searchVector" @@ ${tsQuery}
          ${embeddingIdentity}
          ${where}
        ORDER BY ${keywordRank} DESC,
          t."rowId"
        LIMIT ${normalized.candidateLimit}
      ), metadata_candidates AS (
        SELECT t."rowId",
          row_number() OVER (
            ORDER BY cardinality(ARRAY(
              SELECT unnest(t."tags") INTERSECT SELECT unnest(${normalized.queryTags}::text[])
            )) DESC, t."rowId"
          ) AS rank${metadataScore}
        FROM ${table} t
        WHERE t."isActive" = true
          AND cardinality(${normalized.queryTags}::text[]) > 0
          AND t."tags" && ${normalized.queryTags}::text[]
          ${embeddingIdentity}
          ${where}
        ORDER BY cardinality(ARRAY(
          SELECT unnest(t."tags") INTERSECT SELECT unnest(${normalized.queryTags}::text[])
        )) DESC, t."rowId"
        LIMIT ${normalized.candidateLimit}
      ), candidates AS (
        SELECT "rowId" FROM vector_candidates
        UNION SELECT "rowId" FROM keyword_candidates
        UNION SELECT "rowId" FROM metadata_candidates
      )
      SELECT t."id", t."indexVersion", t."reelId", t."parentId", t."ordinal", t."userId",
        t."retrievalText" AS "text", t."retrievalText" AS "retrievalText",
        t."evidenceText", ${evidenceType}::text AS "evidenceType", t."tags",
        t."startTime", t."endTime", t."sourceDurationMs", t."sourceOrientation",
        t."sourceLengthClass", v.distance AS "vectorDistance", v.rank AS "vectorRank",
        k.rank AS "keywordRank", m.rank AS "metadataRank",${branchScoreColumns}
        ${fusedScore} AS "rrfScore"
      FROM candidates c
      JOIN ${table} t ON t."rowId" = c."rowId"
      LEFT JOIN vector_candidates v ON v."rowId" = c."rowId"
      LEFT JOIN keyword_candidates k ON k."rowId" = c."rowId"
      LEFT JOIN metadata_candidates m ON m."rowId" = c."rowId"
      ORDER BY "rrfScore" DESC, t."id"
      LIMIT ${normalized.limit}
    `;
  }

  private async captureScope(
    tx: Prisma.TransactionClient,
    target: SemanticTable,
    normalized: ReturnType<PrismaSemanticIndexRepository['normalizeSearch']>,
  ) {
    const where = this.filters(
      normalized.filters,
      normalized.excludedIds,
      normalized.requiredIndexVersion,
    );
    const rows = await tx.$queryRaw<ScopeRow[]>(
      // An unscoped search captures every active row twice, so read only the columns the Qdrant hit
      // check compares; serialising and hashing whole rows (texts included) cost 1-3 s per search.
      // xmin changes on every write to a row, so it detects a change between the two captures as the
      // old full-row md5 did.
      Prisma.sql`
      SELECT t."rowId",
        jsonb_build_object(
          'id', t."id", 'reelId', t."reelId", 'indexAttemptId', t."indexAttemptId",
          'userId', t."userId", 'parentId', t."parentId", 'tags', t."tags",
          'sourceLengthClass', t."sourceLengthClass", 'indexVersion', t."indexVersion",
          'embeddingProvider', t."embeddingProvider", 'embeddingModel', t."embeddingModel",
          'embeddingVersion', t."embeddingVersion", 'embeddingDimensions', t."embeddingDimensions",
          'ordinal', t."ordinal", 'embeddingInputHash', t."embeddingInputHash",
          'retrievalHash', t."retrievalHash", 'evidenceHash', t."evidenceHash"
        ) AS record,
        t.xmin::text AS digest,
        p."generation", p."manifestHash", p."readyCollection", p."readyFingerprint", p."readyEpoch", p."readyAt", s."epoch"
      FROM ${Prisma.raw(`"${target}"`)} t
      LEFT JOIN "VectorProjection" p ON p."reelId" = t."reelId" AND p."indexAttemptId" = t."indexAttemptId" AND NOT p."revoked"
      LEFT JOIN "VectorCollectionState" s ON s."collection" = p."readyCollection" AND s."fingerprint" = p."readyFingerprint" AND NOT s."maintenance"
      WHERE t."isActive" = true ${where}
        AND t."embeddingDimensions" = ${normalized.embeddingDimensions}
        AND t."embeddingModel" = ${normalized.queryEmbeddingModel} AND t."embeddingVersion" = ${normalized.queryEmbeddingVersion}
      ORDER BY t."rowId" LIMIT 20001
    `,
    );
    if (rows.length > 20000) throw new Error('projection_incomplete');
    return rows;
  }
  /**
   * A digest of exactly what captureScope returns: each in-scope row's id and version (xmin changes on
   * every write to the row) plus the projection and collection-state columns joined to it.
   */
  private async scopeFingerprint(
    tx: Prisma.TransactionClient,
    target: SemanticTable,
    normalized: ReturnType<PrismaSemanticIndexRepository['normalizeSearch']>,
  ): Promise<string> {
    const where = this.filters(
      normalized.filters,
      normalized.excludedIds,
      normalized.requiredIndexVersion,
    );
    const [row] = await tx.$queryRaw<{ rows: bigint; digest: string }[]>(
      Prisma.sql`
      SELECT count(*) AS rows,
        coalesce(md5(string_agg(
          json_build_array(t."rowId", t.xmin::text, p."generation"::text, p."manifestHash",
            p."readyCollection", p."readyFingerprint", p."readyEpoch", p."readyAt", s."epoch")::text,
          ',' ORDER BY t."rowId", p."generation", p."manifestHash"
        )), '') AS digest
      FROM ${Prisma.raw(`"${target}"`)} t
      LEFT JOIN "VectorProjection" p ON p."reelId" = t."reelId" AND p."indexAttemptId" = t."indexAttemptId" AND NOT p."revoked"
      LEFT JOIN "VectorCollectionState" s ON s."collection" = p."readyCollection" AND s."fingerprint" = p."readyFingerprint" AND NOT s."maintenance"
      WHERE t."isActive" = true ${where}
        AND t."embeddingDimensions" = ${normalized.embeddingDimensions}
        AND t."embeddingModel" = ${normalized.queryEmbeddingModel} AND t."embeddingVersion" = ${normalized.queryEmbeddingVersion}
    `,
    );
    if (!row || Number(row.rows) > 20000)
      throw new Error('projection_incomplete');
    return `${String(row.rows)}:${row.digest}`;
  }

  private scopeCacheKey(
    target: SemanticTable,
    normalized: ReturnType<PrismaSemanticIndexRepository['normalizeSearch']>,
  ): string {
    return JSON.stringify([
      target,
      normalized.filters,
      normalized.excludedIds,
      normalized.requiredIndexVersion ?? null,
      normalized.embeddingDimensions,
      normalized.queryEmbeddingModel,
      normalized.queryEmbeddingVersion,
    ]);
  }

  /** The scope as of this transaction: the cached copy when its fingerprint still matches. */
  private async currentScope(
    tx: Prisma.TransactionClient,
    target: SemanticTable,
    kind: VectorKind,
    normalized: ReturnType<PrismaSemanticIndexRepository['normalizeSearch']>,
  ): Promise<CapturedScope> {
    const key = this.scopeCacheKey(target, normalized);
    const fingerprint = await this.scopeFingerprint(tx, target, normalized);
    const cached = this.scopeCache.get(key);
    if (
      cached &&
      cached.fingerprint === fingerprint &&
      Date.now() - cached.capturedAt < SCOPE_CACHE_MAX_AGE_MS
    )
      return cached;
    const rows = await this.captureScope(tx, target, normalized);
    const tuples = [
      ...new Map(
        rows
          .filter((row) => row.generation !== null && row.manifestHash)
          .map((row) => {
            const tuple: VectorTuple = {
              reelId: row.record.reelId,
              indexAttemptId: row.record.indexAttemptId,
              projectionGeneration: row.generation!.toString(),
              manifestHash: row.manifestHash!,
            };
            return [JSON.stringify(tuple), tuple];
          }),
      ).values(),
    ];
    // Each point id is hashed once per capture. Looking a hit up by re-hashing every row cost
    // 120 hits x ~6,750 rows of SHA-256 (~1 s) and blocked the event loop, so a parallel
    // search's 250 ms Qdrant deadline expired while it waited.
    const pointIds = rows.map((r) =>
      r.generation === null
        ? ''
        : vectorPointId(
            kind,
            r.record.reelId,
            r.record.indexAttemptId,
            r.generation.toString(),
            String(r.record['id']),
          ),
    );
    const scope: CapturedScope = {
      fingerprint,
      rows,
      tuples,
      pointIds,
      rowByPointId: new Map(pointIds.map((id, i) => [id, rows[i]])),
      capturedAt: Date.now(),
    };
    this.scopeCache.delete(key);
    this.scopeCache.set(key, scope);
    for (const oldest of this.scopeCache.keys()) {
      if (this.scopeCache.size <= SCOPE_CACHE_MAX_ENTRIES) break;
      this.scopeCache.delete(oldest);
    }
    return scope;
  }

  private async searchQdrant(
    target: SemanticTable,
    normalized: ReturnType<PrismaSemanticIndexRepository['normalizeSearch']>,
    measured: <T>(
      key: 'qdrantMs' | 'sqlMs',
      operation: () => Promise<T>,
    ) => Promise<T>,
  ): Promise<SearchRow[]> {
    const kind = Object.keys(VECTOR_TABLES).find(
      (k) => VECTOR_TABLES[k] === target,
    ) as VectorKind;
    // The Qdrant identity and the scope are independent reads; the identity and scope are read again
    // after the search, so reading them together here does not weaken the check.
    const [physical, scope] = await Promise.all([
      measured('qdrantMs', () =>
        this.vectors!.identity(AbortSignal.timeout(250), true),
      ),
      measured('sqlMs', () =>
        this.prisma.$transaction(
          (tx) => this.currentScope(tx, target, kind, normalized),
          { isolationLevel: 'RepeatableRead' },
        ),
      ),
    ]);
    const before = scope.rows;
    if (
      before.some(
        (r) =>
          !r.readyAt ||
          r.generation === null ||
          !r.manifestHash ||
          r.readyCollection !== physical.collection ||
          r.readyFingerprint !== physical.fingerprint ||
          !r.epoch ||
          r.readyEpoch !== r.epoch,
      )
    )
      throw new Error('projection_incomplete');
    const { tuples, pointIds, rowByPointId } = scope;
    const hits = await measured('qdrantMs', () =>
      this.vectors!.search({
        kind,
        tuples,
        pointIds,
        vector: normalized.queryEmbedding!,
        limit: normalized.candidateLimit,
        signal: AbortSignal.timeout(250),
      }),
    );
    if (hits.length !== Math.min(before.length, normalized.candidateLimit))
      throw new Error('projection_incomplete');
    const external = hits.map((hit, i) => {
      const row = rowByPointId.get(hit.id);
      if (!row) throw new Error('hit_mismatch');
      const expected = {
        kind,
        stableId: row.record['id'],
        reelId: row.record.reelId,
        indexAttemptId: row.record.indexAttemptId,
        projectionGeneration: row.generation!.toString(),
        manifestHash: row.manifestHash,
        ...Object.fromEntries(
          [
            'userId',
            'parentId',
            'tags',
            'sourceLengthClass',
            'indexVersion',
            'embeddingProvider',
            'embeddingModel',
            'embeddingVersion',
            'embeddingDimensions',
            'ordinal',
            'embeddingInputHash',
            'retrievalHash',
            'evidenceHash',
          ].map((key) => [key, row.record[key]]),
        ),
      };
      if (
        Object.entries(expected).some(
          ([key, value]) =>
            JSON.stringify(hit.payload[key]) !== JSON.stringify(value),
        )
      )
        throw new Error('hit_mismatch');
      return { rowId: row.rowId, rank: i + 1, distance: 1 - hit.score };
    });
    const afterPhysical = await measured('qdrantMs', () =>
      this.vectors!.identity(AbortSignal.timeout(250), true),
    );
    if (afterPhysical.fingerprint !== physical.fingerprint)
      throw new Error('scope_changed');
    return measured('sqlMs', () =>
      this.prisma.$transaction(
        async (tx) => {
          const after = await this.scopeFingerprint(tx, target, normalized);
          if (after !== scope.fingerprint) throw new Error('scope_changed');
          return tx.$queryRaw<SearchRow[]>(
            this.searchQuery(target, normalized, external),
          );
        },
        { isolationLevel: 'RepeatableRead' },
      ),
    );
  }

  // The scope check as it was before the app-search speed-ups (f3f972d3). Every caller except the app's
  // reel search (SemanticIndexSearchRequest.fastScopeCheck) still uses it, so the AI agent's retrieval
  // is unchanged; keep it byte-for-byte unless the agent is meant to change too.
  private async captureScopeLegacy(
    tx: Prisma.TransactionClient,
    target: SemanticTable,
    normalized: ReturnType<PrismaSemanticIndexRepository['normalizeSearch']>,
  ) {
    const where = this.filters(
      normalized.filters,
      normalized.excludedIds,
      normalized.requiredIndexVersion,
    );
    const rows = await tx.$queryRaw<
      {
        rowId: string;
        record: ReelVectorPayload & { id: string; [key: string]: unknown };
        digest: string;
        generation: bigint | null;
        manifestHash: string | null;
        readyCollection: string | null;
        readyFingerprint: string | null;
        readyEpoch: string | null;
        readyAt: Date | null;
        epoch: string | null;
      }[]
    >(Prisma.sql`
      SELECT t."rowId", (to_jsonb(t) - 'searchVector') AS record, md5(to_jsonb(t)::text) AS digest,
        p."generation", p."manifestHash", p."readyCollection", p."readyFingerprint", p."readyEpoch", p."readyAt", s."epoch"
      FROM ${Prisma.raw(`"${target}"`)} t
      LEFT JOIN "VectorProjection" p ON p."reelId" = t."reelId" AND p."indexAttemptId" = t."indexAttemptId" AND NOT p."revoked"
      LEFT JOIN "VectorCollectionState" s ON s."collection" = p."readyCollection" AND s."fingerprint" = p."readyFingerprint" AND NOT s."maintenance"
      WHERE t."isActive" = true ${where}
        AND t."embeddingDimensions" = ${normalized.embeddingDimensions}
        AND t."embeddingModel" = ${normalized.queryEmbeddingModel} AND t."embeddingVersion" = ${normalized.queryEmbeddingVersion}
      ORDER BY t."rowId" LIMIT 20001
    `);
    if (rows.length > 20000) throw new Error('projection_incomplete');
    return rows;
  }
  private async searchQdrantLegacy(
    target: SemanticTable,
    normalized: ReturnType<PrismaSemanticIndexRepository['normalizeSearch']>,
    measured: <T>(
      key: 'qdrantMs' | 'sqlMs',
      operation: () => Promise<T>,
    ) => Promise<T>,
  ): Promise<SearchRow[]> {
    const physical = await measured('qdrantMs', () =>
      this.vectors!.identity(AbortSignal.timeout(250)),
    );
    const before = await measured('sqlMs', () =>
      this.prisma.$transaction(
        (tx) => this.captureScopeLegacy(tx, target, normalized),
        { isolationLevel: 'RepeatableRead' },
      ),
    );
    if (
      before.some(
        (r) =>
          !r.readyAt ||
          r.generation === null ||
          !r.manifestHash ||
          r.readyCollection !== physical.collection ||
          r.readyFingerprint !== physical.fingerprint ||
          !r.epoch ||
          r.readyEpoch !== r.epoch,
      )
    )
      throw new Error('projection_incomplete');
    const kind = Object.keys(VECTOR_TABLES).find(
      (k) => VECTOR_TABLES[k] === target,
    ) as VectorKind;
    const tuples = [
      ...new Map(
        before.map((row) => {
          const tuple: VectorTuple = {
            reelId: row.record.reelId,
            indexAttemptId: row.record.indexAttemptId,
            projectionGeneration: row.generation!.toString(),
            manifestHash: row.manifestHash!,
          };
          return [JSON.stringify(tuple), tuple];
        }),
      ).values(),
    ];
    const hits = await measured('qdrantMs', () =>
      this.vectors!.search({
        kind,
        tuples,
        pointIds: before.map((r) =>
          vectorPointId(
            kind,
            r.record.reelId,
            r.record.indexAttemptId,
            r.generation!.toString(),
            String(r.record['id']),
          ),
        ),
        vector: normalized.queryEmbedding!,
        limit: normalized.candidateLimit,
        signal: AbortSignal.timeout(250),
      }),
    );
    if (hits.length !== Math.min(before.length, normalized.candidateLimit))
      throw new Error('projection_incomplete');
    const external = hits.map((hit, i) => {
      const row = before.find(
        (r) =>
          vectorPointId(
            kind,
            r.record.reelId,
            r.record.indexAttemptId,
            r.generation!.toString(),
            String(r.record['id']),
          ) === hit.id,
      );
      if (!row) throw new Error('hit_mismatch');
      const expected = {
        kind,
        stableId: row.record['id'],
        reelId: row.record.reelId,
        indexAttemptId: row.record.indexAttemptId,
        projectionGeneration: row.generation!.toString(),
        manifestHash: row.manifestHash,
        ...Object.fromEntries(
          [
            'userId',
            'parentId',
            'tags',
            'sourceLengthClass',
            'indexVersion',
            'embeddingProvider',
            'embeddingModel',
            'embeddingVersion',
            'embeddingDimensions',
            'ordinal',
            'embeddingInputHash',
            'retrievalHash',
            'evidenceHash',
          ].map((key) => [key, row.record[key]]),
        ),
      };
      if (
        Object.entries(expected).some(
          ([key, value]) =>
            JSON.stringify(hit.payload[key]) !== JSON.stringify(value),
        )
      )
        throw new Error('hit_mismatch');
      return { rowId: row.rowId, rank: i + 1, distance: 1 - hit.score };
    });
    const afterPhysical = await measured('qdrantMs', () =>
      this.vectors!.identity(AbortSignal.timeout(250)),
    );
    if (afterPhysical.fingerprint !== physical.fingerprint)
      throw new Error('scope_changed');
    return measured('sqlMs', () =>
      this.prisma.$transaction(
        async (tx) => {
          const after = await this.captureScopeLegacy(tx, target, normalized);
          if (vectorHash(before) !== vectorHash(after))
            throw new Error('scope_changed');
          return tx.$queryRaw<SearchRow[]>(
            this.searchQuery(target, normalized, external),
          );
        },
        { isolationLevel: 'RepeatableRead' },
      ),
    );
  }

  private normalizeSearch(input: SemanticIndexSearchRequest): {
    queryText: string;
    queryEmbedding?: number[];
    queryEmbeddingModel?: string;
    queryEmbeddingVersion?: string;
    embeddingDimensions?: number;
    queryTags: string[];
    filters: SemanticIndexSearchFilters;
    excludedIds: string[];
    requiredIndexVersion?: string;
    limit: number;
    candidateLimit: number;
    fusion?: NormalizedFusion;
    includeBranchScores?: boolean;
    keywordQueryMode?: 'any_words';
  } {
    const queryText = input.queryText?.trim() ?? '';
    const queryTags = this.cleanStrings(input.queryTags);
    if (input.queryEmbedding) {
      const expected = this.configuredEmbeddingIdentity();
      const queryEmbeddingModel = input.queryEmbeddingModel?.trim();
      const queryEmbeddingVersion = input.queryEmbeddingVersion?.trim();
      if (
        input.queryEmbedding.length !== SEMANTIC_INDEX_EMBEDDING_DIMENSIONS ||
        input.queryEmbedding.some((value) => !Number.isFinite(value))
      ) {
        throw new Error(
          'queryEmbedding has an unsupported dimension or non-finite value',
        );
      }
      if (
        queryEmbeddingModel !== expected.model ||
        queryEmbeddingVersion !== expected.version
      ) {
        throw new Error(
          'queryEmbedding model/version does not match the configured semantic index',
        );
      }
    }
    if (!queryText && !input.queryEmbedding && queryTags.length === 0) {
      throw new Error('Semantic search requires text, an embedding, or tags');
    }
    const limit = this.boundedInt(input.limit, 20, 1, 100);
    return {
      queryText,
      queryEmbedding: input.queryEmbedding,
      queryEmbeddingModel: input.queryEmbeddingModel?.trim() || undefined,
      queryEmbeddingVersion: input.queryEmbeddingVersion?.trim() || undefined,
      embeddingDimensions: input.queryEmbedding?.length,
      queryTags,
      filters: input.filters ?? {},
      excludedIds: this.cleanStrings(input.excludedIds),
      requiredIndexVersion: input.requiredIndexVersion?.trim() || undefined,
      limit,
      candidateLimit: Math.max(
        limit,
        this.boundedInt(input.candidateLimit, 100, 1, 1_000),
      ),
      ...(input.fusion ? { fusion: this.normalizeFusion(input.fusion) } : {}),
      ...(input.includeBranchScores ? { includeBranchScores: true } : {}),
      ...this.normalizeKeywordQueryMode(input.keywordQueryMode),
    };
  }

  /** Only `any_words` changes the query; an unknown value is an error so a mislabelled experiment cannot run. */
  private normalizeKeywordQueryMode(
    mode: unknown,
  ): { keywordQueryMode: 'any_words' } | Record<string, never> {
    if (mode === undefined || mode === 'all_words') return {};
    if (mode === 'any_words') return { keywordQueryMode: 'any_words' };
    throw new Error('keywordQueryMode must be all_words or any_words');
  }

  /** Validated fusion override. An invalid one is an error: a mislabelled experiment must not run. */
  private normalizeFusion(
    fusion: NonNullable<SemanticIndexSearchRequest['fusion']>,
  ): NormalizedFusion {
    if (fusion.fusionMode !== 'rrf' && fusion.fusionMode !== 'convex') {
      throw new Error('fusion.fusionMode must be rrf or convex');
    }
    if (
      !Number.isInteger(fusion.rrfK) ||
      fusion.rrfK < 1 ||
      fusion.rrfK > 1000
    ) {
      throw new Error('fusion.rrfK must be an integer from 1 to 1000');
    }
    const { vector, keyword, tag } = fusion.convexWeights ?? {};
    const weights = [vector, keyword, tag];
    if (
      !weights.every(
        (w) => typeof w === 'number' && Number.isFinite(w) && w >= 0,
      ) ||
      (weights as number[]).reduce((a, b) => a + b, 0) <= 0
    ) {
      throw new Error(
        'fusion.convexWeights must be three non-negative numbers, not all zero',
      );
    }
    return {
      mode: fusion.fusionMode,
      rrfK: fusion.rrfK,
      weights: { vector: vector!, keyword: keyword!, tag: tag! },
    };
  }

  private filters(
    filters: SemanticIndexSearchFilters,
    excludedIds: string[] = [],
    requiredIndexVersion?: string,
  ): Prisma.Sql {
    const reelIds = this.cleanStrings(filters.reelIds);
    const userIds = this.cleanStrings(filters.userIds);
    const parentIds = this.cleanStrings(filters.parentIds);
    const tags = this.cleanStrings(filters.tags);
    const lengthClasses = (filters.sourceLengthClasses ?? []).filter(
      (value) => value === 'SHORT' || value === 'LONG',
    );
    return Prisma.sql`
      ${reelIds.length ? Prisma.sql`AND t."reelId" IN (${Prisma.join(reelIds)})` : Prisma.empty}
      ${userIds.length ? Prisma.sql`AND t."userId" IN (${Prisma.join(userIds)})` : Prisma.empty}
      ${parentIds.length ? Prisma.sql`AND t."parentId" IN (${Prisma.join(parentIds)})` : Prisma.empty}
      ${tags.length ? Prisma.sql`AND t."tags" && ${tags}::text[]` : Prisma.empty}
      ${lengthClasses.length ? Prisma.sql`AND t."sourceLengthClass" IN (${Prisma.join(lengthClasses)})` : Prisma.empty}
      ${excludedIds.length ? Prisma.sql`AND t."id" NOT IN (${Prisma.join(excludedIds)})` : Prisma.empty}
      ${requiredIndexVersion ? Prisma.sql`AND t."indexVersion" = ${requiredIndexVersion}` : Prisma.empty}
    `;
  }

  private insertDocuments(
    table: SemanticTable,
    documents: SemanticIndexCandidate['documents'],
    input: SemanticIndexCandidate,
  ): Prisma.Sql {
    const title = input.metadata.title ?? input.job.title ?? null;
    const description =
      input.metadata.description ?? input.job.description ?? null;
    const tags = this.cleanStrings(input.metadata.tags);
    const rows = documents.map((document) => {
      return Prisma.sql`(
      ${randomUUID()}, ${document.id}, ${document.reelId}, ${input.job.indexAttemptId}, false, false,
      ${input.job.userId}, ${document.parentId ?? null}, ${document.ordinal}, ${title}, ${description},
      ${document.evidenceText ?? null}, ${document.retrievalText}, ${document.derivedSummary ?? null},
      ${document.sourceSectionIds}::text[], ${document.sourceSegmentIds}::text[],
      ${document.sourceAudioArtifactIds}::text[], ${document.evidenceHash ?? null},
      ${document.retrievalHash}, ${document.evidenceQuality}::"EvidenceQuality",
      ${document.transcriptVersion ?? null}, ${document.sectioningVersion}, ${document.tokenCount},
      ${tags}::text[], ${document.startTime ?? null}, ${document.endTime ?? null},
      ${input.job.sourceDurationMs}, ${input.job.sourceOrientation}, ${input.job.sourceLengthClass},
      ${document.embeddingProvider},
      ${document.embeddingModel}, ${document.embeddingDimensions}, ${document.embeddingVersion},
      ${document.embeddingInputHash}, ${document.indexVersion}, ${document.chunkingVersion},
      ${document.summaryVersion}, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
    )`;
    });
    return Prisma.sql`
      INSERT INTO ${Prisma.raw(`"${table}"`)} (
        "rowId", "id", "reelId", "indexAttemptId", "isActive", "isLegacyImport", "userId", "parentId", "ordinal",
        "title", "description", "evidenceText", "retrievalText", "derivedSummary",
        "sourceSectionIds", "sourceSegmentIds", "sourceAudioArtifactIds", "evidenceHash",
        "retrievalHash", "evidenceQuality", "transcriptVersion", "sectioningVersion",
        "tokenCount", "tags", "startTime", "endTime", "sourceDurationMs",
        "sourceOrientation", "sourceLengthClass", "embeddingProvider",
        "embeddingModel", "embeddingDimensions", "embeddingVersion", "embeddingInputHash",
        "indexVersion", "chunkingVersion", "summaryVersion", "createdAt", "updatedAt"
      ) VALUES ${Prisma.join(rows)}
    `;
  }

  private validateDocument(
    document: SemanticIndexCandidate['documents'][number],
  ): void {
    const expected = this.configuredEmbeddingIdentity();
    if (
      document.embeddingProvider !== expected.provider ||
      document.embeddingModel !== expected.model ||
      document.embeddingDimensions !== expected.dimensions ||
      document.embeddingVersion !== expected.version ||
      document.embedding.length !== document.embeddingDimensions ||
      document.embedding.some((value) => !Number.isFinite(value))
    ) {
      throw new Error(
        `Document ${document.id} has an incompatible embedding identity or dimension`,
      );
    }
    validateVector(document.embedding);
    if (
      !document.retrievalText.trim() ||
      !document.retrievalHash.trim() ||
      document.tokenCount < 1
    ) {
      throw new Error(`Document ${document.id} has invalid retrieval evidence`);
    }
  }

  private configuredEmbeddingIdentity(): {
    provider: string;
    model: string;
    dimensions: number;
    version: string;
  } {
    const provider =
      this.config.get<string>('INDEX_EMBEDDING_PROVIDER')?.trim() ||
      'self-hosted-tei';
    const model = this.config.get<string>('AI_EMBEDDING_MODEL')?.trim();
    const dimensions = Number(
      this.config.get<string>('AI_EMBEDDING_DIMENSIONS'),
    );
    const version = this.config.get<string>('AI_EMBEDDING_VERSION')?.trim();
    if (
      !model ||
      dimensions !== SEMANTIC_INDEX_EMBEDDING_DIMENSIONS ||
      !version
    ) {
      throw new Error('Invalid reel semantic embedding configuration');
    }
    return { provider, model, dimensions, version };
  }

  private toSearchResult(row: SearchRow): SemanticIndexSearchResult {
    return {
      ...row,
      parentId: row.parentId ?? undefined,
      evidenceText: row.evidenceText ?? undefined,
      startTime: row.startTime ?? undefined,
      endTime: row.endTime ?? undefined,
      vectorDistance: row.vectorDistance ?? undefined,
      vectorRank: row.vectorRank === null ? undefined : Number(row.vectorRank),
      keywordRank:
        row.keywordRank === null ? undefined : Number(row.keywordRank),
      metadataRank:
        row.metadataRank === null ? undefined : Number(row.metadataRank),
      keywordScore: row.keywordScore ?? undefined,
      tagScore: row.tagScore ?? undefined,
    };
  }

  private cleanStrings(values?: string[]): string[] {
    return Array.from(
      new Set((values ?? []).map((value) => value.trim()).filter(Boolean)),
    );
  }

  private boundedInt(
    value: number | undefined,
    fallback: number,
    minimum: number,
    maximum: number,
  ): number {
    return Number.isInteger(value) && value! >= minimum && value! <= maximum
      ? value!
      : fallback;
  }
}
