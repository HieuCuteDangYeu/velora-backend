import { SEMANTIC_INDEX_EMBEDDING_DIMENSIONS } from '@common/processing/interfaces/semantic-index.interface';
import type { SemanticIndexCandidate } from '@indexing/domain/interfaces/semantic-index.repository.interface';
import { vectorPointId } from '@indexing/domain/services/reel-vector-manifest';
import { PrismaSemanticIndexRepository } from './prisma-semantic-index.repository';

const embeddingIdentity = {
  provider: 'cloudflare-workers-ai',
  model: '@cf/baai/bge-m3',
  dimensions: SEMANTIC_INDEX_EMBEDDING_DIMENSIONS,
  version: 'cf-bge-m3-v1',
};

const configValues: Record<string, string> = {
  INDEX_EMBEDDING_PROVIDER: embeddingIdentity.provider,
  AI_EMBEDDING_MODEL: embeddingIdentity.model,
  AI_EMBEDDING_DIMENSIONS: String(embeddingIdentity.dimensions),
  AI_EMBEDDING_VERSION: embeddingIdentity.version,
};

const config = {
  get: jest.fn((key: string) => configValues[key]),
};

function qdrantScopeFixture(hitId?: string) {
  const record = {
    id: 'doc-1',
    reelId: 'reel-1',
    indexAttemptId: 'attempt-1',
    userId: 'user-1',
    parentId: null,
    tags: ['food'],
    sourceLengthClass: 'SHORT',
    indexVersion: 'v1',
    embeddingProvider: embeddingIdentity.provider,
    embeddingModel: embeddingIdentity.model,
    embeddingVersion: embeddingIdentity.version,
    embeddingDimensions: embeddingIdentity.dimensions,
    ordinal: 0,
    embeddingInputHash: 'input-hash',
    retrievalHash: 'retrieval-hash',
    evidenceHash: null,
  };
  const scopeRow = {
    rowId: 'row-1',
    record,
    digest: '1234',
    generation: 3n,
    manifestHash: 'manifest',
    readyCollection: 'test',
    readyFingerprint: 'stable',
    readyEpoch: 'epoch-1',
    readyAt: new Date('2026-11-01T00:00:00Z'),
    epoch: 'epoch-1',
  };
  const finalRow = {
    id: 'doc-1',
    reelId: 'reel-1',
    text: 'noodles',
    vectorDistance: 0.2,
  };
  const queries: string[] = [];
  // Answers each query by its kind; `fingerprints` is consumed one per fingerprint read.
  const fingerprints: string[] = [];
  const tx = {
    $queryRaw: jest.fn((sql: { strings: string[] }) => {
      queries.push(sql.strings.join('?'));
      const text = sql.strings.join('?');
      if (text.includes('string_agg('))
        return Promise.resolve([
          { rows: 1n, digest: fingerprints.shift() ?? 'stable-digest' },
        ]);
      if (text.includes('jsonb_build_object(') || text.includes('to_jsonb(t)'))
        return Promise.resolve([scopeRow]);
      return Promise.resolve([finalRow]);
    }),
  };
  const db = {
    $transaction: jest.fn((fn: (client: typeof tx) => unknown) =>
      Promise.resolve(fn(tx)),
    ),
  };
  const pointId = vectorPointId('REEL', 'reel-1', 'attempt-1', '3', 'doc-1');
  const search = jest.fn().mockResolvedValue([
    {
      id: hitId ?? pointId,
      score: 0.8,
      payload: {
        ...record,
        kind: 'REEL',
        stableId: 'doc-1',
        projectionGeneration: '3',
        manifestHash: 'manifest',
      },
    },
  ]);
  const repository = new PrismaSemanticIndexRepository(
    db as never,
    {
      get: (key: string) =>
        key === 'INDEX_VECTOR_SEARCH_BACKEND' ? 'qdrant' : configValues[key],
    } as never,
    { required: true } as never,
    {
      identity: jest
        .fn()
        .mockResolvedValue({ collection: 'test', fingerprint: 'stable' }),
      search,
    } as never,
  );

  const scopeReads = () =>
    queries.filter((query) => query.includes('jsonb_build_object(')).length;
  return { repository, search, queries, pointId, fingerprints, scopeReads };
}

const qdrantQuery = {
  fastScopeCheck: true,
  queryText: 'noodles',
  queryEmbedding: Array(SEMANTIC_INDEX_EMBEDDING_DIMENSIONS).fill(0.01),
  queryEmbeddingModel: embeddingIdentity.model,
  queryEmbeddingVersion: embeddingIdentity.version,
};

describe('PrismaSemanticIndexRepository single-vector search', () => {
  it('keeps Qdrant request deadlines independent of a slow SQL scope check', async () => {
    const tx = {
      $queryRaw: jest.fn((sql: { strings: string[] }) =>
        Promise.resolve(
          sql.strings.join('?').includes('string_agg(')
            ? [{ rows: 0n, digest: '' }]
            : [],
        ),
      ),
    };
    let calls = 0;
    const db = {
      $transaction: jest.fn(async (fn: (tx: typeof tx) => unknown) => {
        if (calls++ === 0)
          await new Promise((resolve) => setTimeout(resolve, 300));
        return fn(tx);
      }),
    };
    const identity = jest.fn(async (signal: AbortSignal) => {
      if (signal.aborted) throw new Error('expired');
      return { collection: 'test', fingerprint: 'stable' };
    });
    const search = jest.fn(async ({ signal }: { signal: AbortSignal }) => {
      if (signal.aborted) throw new Error('expired');
      return [];
    });
    const cfg = {
      get: (key: string) =>
        key === 'INDEX_VECTOR_SEARCH_BACKEND' ? 'qdrant' : configValues[key],
    };
    const repository = new PrismaSemanticIndexRepository(
      db as never,
      cfg as never,
      { required: true } as never,
      { identity, search } as never,
    );
    await expect(
      repository.searchReels({
        queryEmbedding: Array(SEMANTIC_INDEX_EMBEDDING_DIMENSIONS).fill(0.01),
        queryEmbeddingModel: embeddingIdentity.model,
        queryEmbeddingVersion: embeddingIdentity.version,
      }),
    ).resolves.toEqual([]);
    expect(search).toHaveBeenCalledTimes(1);
    expect(identity).toHaveBeenCalledTimes(2);
  });

  it('checks Qdrant hits against identity columns without serialising whole rows', async () => {
    const { repository, search, queries, pointId } = qdrantScopeFixture();

    const hits = await repository.searchReels(qdrantQuery);

    expect(hits.map((hit) => hit.reelId)).toEqual(['reel-1']);
    expect(search).toHaveBeenCalledWith(
      expect.objectContaining({ pointIds: [pointId] }),
    );
    const scopeQueries = queries.filter((query) =>
      query.includes('jsonb_build_object('),
    );
    expect(scopeQueries).toHaveLength(1);
    for (const query of scopeQueries) {
      expect(query).toContain('t.xmin::text AS digest');
      expect(query).not.toContain('to_jsonb(t)');
    }
  });

  it('keeps the original whole-row scope check for callers that do not opt in (the AI agent)', async () => {
    const { repository, search, queries } = qdrantScopeFixture();

    const hits = await repository.searchReels({
      ...qdrantQuery,
      fastScopeCheck: undefined,
    });

    expect(hits.map((hit) => hit.reelId)).toEqual(['reel-1']);

    // The original check reads whole rows before and after the Qdrant query and no fingerprint.
    expect(
      queries.filter((query) => query.includes('to_jsonb(t)')),
    ).toHaveLength(2);
    expect(queries.some((query) => query.includes('string_agg('))).toBe(false);
    expect(search).toHaveBeenCalledTimes(1);
  });

  it('reuses the captured scope while its fingerprint is unchanged', async () => {
    const { repository, search, scopeReads } = qdrantScopeFixture();

    await repository.searchReels(qdrantQuery);
    await repository.searchReels(qdrantQuery);

    expect(scopeReads()).toBe(1);
    expect(search).toHaveBeenCalledTimes(2);
  });

  it('reads the scope again when its fingerprint changes', async () => {
    const { repository, fingerprints, scopeReads } = qdrantScopeFixture();
    fingerprints.push('v1', 'v1', 'v2', 'v2');

    await repository.searchReels(qdrantQuery);
    await repository.searchReels(qdrantQuery);

    expect(scopeReads()).toBe(2);
  });

  it('fails the search when the scope changes while Qdrant is queried', async () => {
    const { repository, fingerprints } = qdrantScopeFixture();
    fingerprints.push('before', 'after');

    await expect(repository.searchReels(qdrantQuery)).rejects.toThrow(
      'Qdrant semantic retrieval is unavailable',
    );
  });

  it('rejects a Qdrant hit whose point id is outside the captured scope', async () => {
    const { repository } = qdrantScopeFixture(
      vectorPointId('REEL', 'reel-2', 'attempt-1', '3', 'doc-9'),
    );

    await expect(repository.searchReels(qdrantQuery)).rejects.toThrow(
      'Qdrant semantic retrieval is unavailable',
    );
  });

  it('reads a timestamp-scoped active visual scene with Reel and version fences', async () => {
    const query = jest.fn().mockResolvedValue([]);
    const repository = new PrismaSemanticIndexRepository(
      { $queryRaw: query } as never,
      config as never,
    );
    await repository.searchVisualScenes({
      sourceOrder: 'ASC',
      sourceTimestampSec: 0,
      filters: { reelIds: ['authorized'] },
      requiredIndexVersion: 'v1',
      limit: 1,
    });
    const sql = query.mock.calls[0][0] as {
      strings: string[];
      values: unknown[];
    };
    expect(sql.strings.join('')).toContain('ReelVisualScene');
    expect(sql.strings.join('')).toContain('"startTime" <=');
    expect(sql.strings.join('')).toContain('"endTime" >');
    expect(sql.values).toEqual(
      expect.arrayContaining(['authorized', 'v1', 0, 'VISUAL']),
    );
  });

  it('answers a moment between sampled frames from the nearest frame within the tolerance', async () => {
    const query = jest.fn().mockResolvedValue([]);
    const repository = new PrismaSemanticIndexRepository(
      { $queryRaw: query } as never,
      config as never,
    );
    await repository.searchVisualScenes({
      sourceOrder: 'ASC',
      sourceTimestampSec: 182,
      filters: { reelIds: ['authorized'] },
      requiredIndexVersion: 'v1',
      limit: 1,
    });
    const sql = query.mock.calls[0][0] as {
      strings: string[];
      values: unknown[];
    };
    const text = sql.strings.join('');
    expect(text).toContain('ABS(t."startTime" - ');
    expect(text).toContain('ASC, t."startTime" ASC NULLS LAST');
    expect(sql.values).toEqual(expect.arrayContaining([182, 45]));
  });

  it('reads the chunk centred on a requested second, not the earliest one that covers it', async () => {
    const query = jest.fn().mockResolvedValue([]);
    const repository = new PrismaSemanticIndexRepository(
      { $queryRaw: query } as never,
      config as never,
    );
    await repository.searchChunks({
      sourceOrder: 'ASC',
      sourceTimestampSec: 213,
      filters: { reelIds: ['authorized'] },
      requiredIndexVersion: 'v1',
      limit: 1,
    });
    const text = (query.mock.calls[0][0] as { strings: string[] }).strings.join(
      '',
    );
    expect(text).toContain('ORDER BY ABS((COALESCE(t."startTime", 0)');
    expect(text).not.toContain('ORDER BY t."startTime" ASC NULLS LAST');
  });

  it('rejects unscoped or invalid timestamp source reads without querying', async () => {
    const query = jest.fn();
    const repository = new PrismaSemanticIndexRepository(
      { $queryRaw: query } as never,
      config as never,
    );
    await expect(
      repository.searchVisualScenes({
        sourceOrder: 'ASC',
        sourceTimestampSec: 0,
      }),
    ).resolves.toEqual([]);
    await expect(
      repository.searchVisualScenes({
        sourceOrder: 'ASC',
        sourceTimestampSec: -1,
        filters: { reelIds: ['authorized'] },
      }),
    ).resolves.toEqual([]);
    expect(query).not.toHaveBeenCalled();
  });
  it('fails source-order reads closed without an explicit Reel scope', async () => {
    const query = jest.fn();
    const repository = new PrismaSemanticIndexRepository(
      { $queryRaw: query } as never,
      config as never,
    );
    await expect(
      repository.searchChunks({ sourceOrder: 'ASC' }),
    ).resolves.toEqual([]);
    expect(query).not.toHaveBeenCalled();
  });

  it('reads active source windows chronologically within the requested scope', async () => {
    const query = jest.fn().mockResolvedValue([]);
    const repository = new PrismaSemanticIndexRepository(
      { $queryRaw: query } as never,
      config as never,
    );
    await repository.searchChunks({
      sourceOrder: 'ASC',
      filters: { reelIds: ['authorized'] },
      requiredIndexVersion: 'v1',
      limit: 1,
    });
    const sql = query.mock.calls[0][0] as {
      strings: string[];
      values: unknown[];
    };
    expect(sql.strings.join('')).toContain(
      'ORDER BY t."startTime" ASC NULLS LAST',
    );
    expect(sql.strings.join('')).toContain('"isActive"');
    expect(sql.values).toContain('authorized');
    expect(sql.values).toContain('v1');
  });

  it('prioritizes the exact requested window before contained or overlapping chunks', async () => {
    const query = jest.fn().mockResolvedValue([]);
    const repository = new PrismaSemanticIndexRepository(
      { $queryRaw: query } as never,
      config as never,
    );
    await repository.searchChunks({
      sourceOrder: 'ASC',
      sourceTimestampSec: 8,
      sourceTimestampEndSec: 63.9,
      filters: { reelIds: ['authorized'] },
      requiredIndexVersion: 'v1',
      limit: 2,
    });
    const sql = query.mock.calls[0][0] as {
      strings: string[];
      values: unknown[];
    };
    const sqlText = sql.strings.join('');
    expect(sqlText).toContain('ABS(t."startTime" -');
    expect(sqlText).toContain('ABS(t."endTime" -');
    expect(sqlText.indexOf('ABS(t."startTime"')).toBeLessThan(
      sqlText.indexOf('WHEN t."startTime" >='),
    );
    expect(sqlText).toContain('t."endTime" ASC NULLS LAST');
    expect(sql.values).toEqual(expect.arrayContaining([8, 63.9]));
  });
  const queries: unknown[] = [];
  const transaction = {
    $executeRawUnsafe: jest.fn(),
    $queryRaw: jest.fn((query: unknown) => {
      queries.push(query);
      return Promise.resolve([]);
    }),
  };
  const prisma = {
    $transaction: jest.fn((callback: (tx: typeof transaction) => unknown) =>
      Promise.resolve(callback(transaction)),
    ),
  };

  beforeEach(() => {
    queries.length = 0;
    jest.clearAllMocks();
  });

  it('refuses SQL vector fallback when Qdrant is not configured', async () => {
    const repository = new PrismaSemanticIndexRepository(
      prisma as never,
      config as never,
    );
    await expect(
      repository.searchChunks({
        queryEmbedding: Array.from(
          { length: SEMANTIC_INDEX_EMBEDDING_DIMENSIONS },
          () => 0.01,
        ),
        queryEmbeddingModel: embeddingIdentity.model,
        queryEmbeddingVersion: embeddingIdentity.version,
      }),
    ).rejects.toThrow('Qdrant vector retrieval is required');
    expect(transaction.$queryRaw).not.toHaveBeenCalled();
  });

  it.each([384, 768])(
    'rejects a %i-dimensional query before constructing SQL',
    async (dimensions) => {
      const repository = new PrismaSemanticIndexRepository(
        prisma as never,
        config as never,
      );
      await expect(
        repository.searchChunks({
          queryEmbedding: Array.from({ length: dimensions }, () => 0.01),
          queryEmbeddingModel: embeddingIdentity.model,
          queryEmbeddingVersion: embeddingIdentity.version,
        }),
      ).rejects.toThrow('unsupported dimension');
      expect(prisma.$transaction).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['@cf/google/legacy-embedding', embeddingIdentity.version],
    [embeddingIdentity.model, 'legacy-v1'],
    [undefined, embeddingIdentity.version],
    [embeddingIdentity.model, undefined],
  ])(
    'rejects mismatched query identity model=%s version=%s',
    async (model, version) => {
      const repository = new PrismaSemanticIndexRepository(
        prisma as never,
        config as never,
      );
      await expect(
        repository.searchChunks({
          queryEmbedding: Array.from(
            { length: SEMANTIC_INDEX_EMBEDDING_DIMENSIONS },
            () => 0.01,
          ),
          queryEmbeddingModel: model,
          queryEmbeddingVersion: version,
        }),
      ).rejects.toThrow('model/version does not match');
      expect(prisma.$transaction).not.toHaveBeenCalled();
    },
  );
});

describe('PrismaSemanticIndexRepository single-vector persistence', () => {
  const deleteMany = jest.fn().mockResolvedValue({ count: 0 });
  const transaction = {
    $executeRaw: jest.fn().mockResolvedValue(1),
    reelDocument: { deleteMany },
    reelSection: { deleteMany },
    reelChunk: { deleteMany },
    reelVisualScene: { deleteMany },
    transcriptionSegment: { deleteMany, createMany: jest.fn() },
  };
  const prisma = {
    $transaction: jest.fn((callback: (tx: typeof transaction) => unknown) =>
      Promise.resolve(callback(transaction)),
    ),
  };

  const candidate = (
    model = embeddingIdentity.model,
  ): SemanticIndexCandidate => ({
    job: {
      jobId: 'job-1',
      reelId: 'reel-1',
      userId: 'user-1',
      mediaAttemptId: 'media-1',
      indexAttemptId: 'attempt-1',
      indexVersion: 'index-v1',
      mediaKey: 'reels/reel-1/source.mp4',
      sourceDurationMs: 30_000,
      sourceOrientation: 'PORTRAIT',
      sourceLengthClass: 'SHORT',
      tags: [],
      createdAt: new Date(0).toISOString(),
      schemaVersion: 1,
    },
    metadata: { title: 'Reel', tags: [] },
    documents: [
      {
        id: 'reel:reel-1',
        reelId: 'reel-1',
        kind: 'REEL',
        ordinal: 0,
        retrievalText: 'A semantic reel document',
        sourceSectionIds: [],
        sourceSegmentIds: [],
        sourceAudioArtifactIds: [],
        retrievalHash: 'retrieval-hash',
        evidenceQuality: 'METADATA_ONLY',
        sectioningVersion: 'section-v1',
        chunkingVersion: 'chunk-v1',
        summaryVersion: 'summary-v1',
        indexVersion: 'index-v1',
        embeddingProvider: embeddingIdentity.provider,
        embeddingModel: model,
        embeddingDimensions: embeddingIdentity.dimensions,
        embeddingVersion: embeddingIdentity.version,
        embeddingInputHash: 'embedding-input-hash',
        embedding: Array.from(
          { length: SEMANTIC_INDEX_EMBEDDING_DIMENSIONS },
          () => 0.01,
        ),
        tokenCount: 4,
      },
    ],
  });

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('requires Qdrant publication before persisting a semantic candidate', async () => {
    const repository = new PrismaSemanticIndexRepository(
      prisma as never,
      config as never,
    );
    await expect(repository.persistCandidate(candidate())).rejects.toThrow(
      'Qdrant vector publication must be enabled',
    );
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('rejects a document whose embedding model does not match BGE-M3', async () => {
    const repository = new PrismaSemanticIndexRepository(
      prisma as never,
      config as never,
    );
    await expect(
      repository.persistCandidate(candidate('legacy-model')),
    ).rejects.toThrow('incompatible embedding identity or dimension');
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});

describe('PrismaSemanticIndexRepository activation', () => {
  it('deactivates and activates a complete candidate in one transaction', async () => {
    const updateMany = jest.fn().mockResolvedValue({ count: 1 });
    const deleteMany = jest.fn().mockResolvedValue({ count: 0 });
    const transaction = {
      $executeRaw: jest.fn(),
      reelDocument: { updateMany, deleteMany },
      reelSection: { updateMany, deleteMany },
      reelChunk: { updateMany, deleteMany },
      reelVisualScene: { updateMany, deleteMany },
      transcriptionSegment: { deleteMany },
      indexingAttempt: { updateMany },
    };
    const prisma = {
      $transaction: jest.fn((callback: (tx: typeof transaction) => unknown) =>
        Promise.resolve(callback(transaction)),
      ),
    };
    const repository = new PrismaSemanticIndexRepository(
      prisma as never,
      { get: jest.fn() } as never,
    );

    await repository.activateCandidate('reel-1', 'attempt-2');

    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(updateMany).toHaveBeenCalledWith({
      where: { reelId: 'reel-1', indexAttemptId: 'attempt-2' },
      data: { isActive: true },
    });
    expect(transaction.indexingAttempt.updateMany).toHaveBeenCalledWith({
      where: { reelId: 'reel-1', indexAttemptId: 'attempt-2' },
      data: { status: 'COMPLETED', lastError: null },
    });
  });
});
