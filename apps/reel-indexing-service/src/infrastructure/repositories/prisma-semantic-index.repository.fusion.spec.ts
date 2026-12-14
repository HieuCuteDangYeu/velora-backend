import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  SEMANTIC_INDEX_EMBEDDING_DIMENSIONS,
  type SemanticIndexSearchRequest,
} from '@common/processing/interfaces/semantic-index.interface';
import { PrismaSemanticIndexRepository } from './prisma-semantic-index.repository';

const identity = {
  INDEX_EMBEDDING_PROVIDER: 'cloudflare-workers-ai',
  AI_EMBEDDING_MODEL: '@cf/baai/bge-m3',
  AI_EMBEDDING_DIMENSIONS: String(SEMANTIC_INDEX_EMBEDDING_DIMENSIONS),
  AI_EMBEDDING_VERSION: 'cf-bge-m3-v1',
};

function repository() {
  return new PrismaSemanticIndexRepository(
    {} as never,
    {
      get: (key: string) => (identity as Record<string, string>)[key],
    } as never,
  ) as unknown as {
    normalizeSearch(input: SemanticIndexSearchRequest): unknown;
    searchQuery(
      target: string,
      normalized: unknown,
      external?: { rowId: string; rank: number; distance: number }[],
    ): { sql: string; values: unknown[] };
  };
}

const base: SemanticIndexSearchRequest = {
  queryText: 'noodle recipe',
  queryTags: ['food', 'cooking'],
  filters: { reelIds: ['reel-1'] },
  limit: 8,
};
const embedded: SemanticIndexSearchRequest = {
  ...base,
  queryEmbedding: Array.from(
    { length: SEMANTIC_INDEX_EMBEDDING_DIMENSIONS },
    () => 0.01,
  ),
  queryEmbeddingModel: identity.AI_EMBEDDING_MODEL,
  queryEmbeddingVersion: identity.AI_EMBEDDING_VERSION,
};
const external = [
  { rowId: 'row-a', rank: 1, distance: 0.1 },
  { rowId: 'row-b', rank: 2, distance: 0.4 },
];

function build(
  input: SemanticIndexSearchRequest,
  target = 'ReelChunk',
  ext?: typeof external,
) {
  const repo = repository();
  const query = repo.searchQuery(target, repo.normalizeSearch(input), ext);
  return {
    sql: query.sql,
    values: query.values.map((v) =>
      Array.isArray(v) ? `[${v.length} items]` : v,
    ),
  };
}

const GOLDEN = path.join(__dirname, '__golden__', 'search-query-default.json');
const scenarios = {
  hybridPostgres: () => build(base),
  hybridWithVectorCandidates: () => build(embedded, 'ReelChunk', external),
  visualScenes: () => build(base, 'ReelVisualScene'),
  sections: () =>
    build(
      { ...base, filters: { sourceLengthClasses: ['LONG'] } },
      'ReelSection',
    ),
};

describe('semantic search fusion', () => {
  it('without a fusion override the query is exactly the original reciprocal rank fusion (k = 60)', () => {
    const actual = Object.fromEntries(
      Object.entries(scenarios).map(([k, f]) => [k, f()]),
    );
    if (process.env.GOLDEN_WRITE === '1') {
      fs.writeFileSync(GOLDEN, `${JSON.stringify(actual, null, 2)}\n`);
    }
    expect(actual).toEqual(JSON.parse(fs.readFileSync(GOLDEN, 'utf8')));
  });

  it('an explicit rrf k=60 override is the same query as no override', () => {
    const plain = build(embedded, 'ReelChunk', external);
    const explicit = build(
      {
        ...embedded,
        fusion: {
          fusionMode: 'rrf',
          rrfK: 60,
          convexWeights: { vector: 1, keyword: 1, tag: 1 },
        },
      },
      'ReelChunk',
      external,
    );
    expect(explicit).toEqual(plain);
  });

  it('rrf with another k changes only the constant', () => {
    const k10 = build(
      {
        ...embedded,
        fusion: {
          fusionMode: 'rrf',
          rrfK: 10,
          convexWeights: { vector: 1, keyword: 1, tag: 1 },
        },
      },
      'ReelChunk',
      external,
    );
    expect(k10.sql).toContain('1.0 / (10 + v.rank)');
    expect(k10.sql).not.toContain('(60 +');
    expect(k10.sql).toBe(
      build(embedded, 'ReelChunk', external).sql.replaceAll('(60 +', '(10 +'),
    );
  });

  it('convex mode scores the branches by normalised weighted score and keeps the output columns', () => {
    const q = build(
      {
        ...embedded,
        fusion: {
          fusionMode: 'convex',
          rrfK: 60,
          convexWeights: { vector: 2, keyword: 1, tag: 1 },
        },
      },
      'ReelChunk',
      external,
    );
    expect(q.sql).not.toContain('1.0 / (');
    expect(q.sql).toContain('ts_rank_cd(t."searchVector"');
    expect(q.sql).toContain('AS score');
    expect(q.sql).toContain('AS "rrfScore"');
    expect(q.values).toEqual(expect.arrayContaining([0.5, 0.25]));
  });

  it('returns the raw keyword and tag scores only when asked, leaving the ranking unchanged', () => {
    const plain = build(embedded, 'ReelChunk', external);
    const withScores = build(
      { ...embedded, includeBranchScores: true },
      'ReelChunk',
      external,
    );
    expect(plain.sql).not.toContain('"keywordScore"');
    expect(withScores.sql).toContain('k.score AS "keywordScore"');
    expect(withScores.sql).toContain('m.score AS "tagScore"');
    expect(withScores.sql).toContain('ORDER BY "rrfScore" DESC');
    expect(withScores.sql).toContain('1.0 / (60 + v.rank)');
  });

  const fusionWith = (keywordQueryMode?: 'all_words' | 'any_words') => ({
    fusionMode: 'rrf' as const,
    rrfK: 60,
    convexWeights: { vector: 1, keyword: 1, tag: 1 },
    ...(keywordQueryMode ? { keywordQueryMode } : {}),
  });

  it('an explicit all_words keyword mode is the same query as no override', () => {
    expect(
      build(
        { ...embedded, fusion: fusionWith('all_words') },
        'ReelChunk',
        external,
      ),
    ).toEqual(build(embedded, 'ReelChunk', external));
  });

  it('any_words ORs the parsed words and ranks by ts_rank; the default stays websearch_to_tsquery', () => {
    const plain = build(embedded, 'ReelChunk', external);
    const any = build(
      { ...embedded, fusion: fusionWith('any_words') },
      'ReelChunk',
      external,
    );
    expect(plain.sql).toContain("websearch_to_tsquery('simple'");
    expect(plain.sql).not.toContain('string_agg');
    expect(any.sql).not.toContain('websearch_to_tsquery');
    expect(any.sql).toContain(
      "to_tsquery('simple', string_agg(quote_literal(w.lexeme), ' | '))",
    );
    expect(any.sql).toContain('ts_rank(t."searchVector"');
    expect(any.sql).not.toContain('ts_rank_cd');
    // the query text is only ever a bound parameter, never part of the SQL text
    expect(any.sql).not.toContain('noodle');
    expect(any.values).toContain('noodle recipe');
    // fusion and the vector/tag branches are untouched
    expect(any.sql).toContain('1.0 / (60 + v.rank)');
  });

  it('any_words scores the keyword branch with ts_rank when branch scores are requested', () => {
    const q = build(
      {
        ...embedded,
        fusion: fusionWith('any_words'),
        includeBranchScores: true,
      },
      'ReelChunk',
      external,
    );
    expect(q.sql).toMatch(
      /ts_rank\(t\."searchVector", \(SELECT to_tsquery[\s\S]*\) AS score/,
    );
    expect(q.sql).toContain('k.score AS "keywordScore"');
  });

  it('rejects an unknown keyword query mode', () => {
    expect(() =>
      repository().normalizeSearch({
        ...base,
        fusion: { ...fusionWith(), keywordQueryMode: 'some' as never },
      }),
    ).toThrow(/keywordQueryMode/);
  });

  it('rejects an invalid fusion override instead of running another configuration', () => {
    const repo = repository();
    const bad = [
      {
        fusionMode: 'sum',
        rrfK: 60,
        convexWeights: { vector: 1, keyword: 1, tag: 1 },
      },
      {
        fusionMode: 'rrf',
        rrfK: 0,
        convexWeights: { vector: 1, keyword: 1, tag: 1 },
      },
      {
        fusionMode: 'rrf',
        rrfK: 1.5,
        convexWeights: { vector: 1, keyword: 1, tag: 1 },
      },
      {
        fusionMode: 'convex',
        rrfK: 60,
        convexWeights: { vector: 0, keyword: 0, tag: 0 },
      },
      {
        fusionMode: 'convex',
        rrfK: 60,
        convexWeights: { vector: -1, keyword: 1, tag: 1 },
      },
    ];
    for (const fusion of bad) {
      expect(() =>
        repo.normalizeSearch({ ...base, fusion: fusion as never }),
      ).toThrow(/fusion/);
    }
  });
});
