/* Shared wiring for the isolated streaming experiment: the real projection/commit code from
 * apps/reel-indexing-service, pointed at the disposable stack in stack.compose.yml (loopback only).
 * Run from the repository root. */
require('ts-node/register/transpile-only');
require('tsconfig-paths/register');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { ConfigService } = require('@nestjs/config');
const { PrismaClient, Prisma } = require('@prisma/reel-indexing-client');
const { QdrantReelVectorStoreAdapter } = require('../../apps/reel-indexing-service/src/infrastructure/adapters/qdrant-reel-vector-store.adapter');
const { PrismaVectorProjectionRepository } = require('../../apps/reel-indexing-service/src/infrastructure/repositories/prisma-vector-projection.repository');
const { PrismaSemanticIndexRepository } = require('../../apps/reel-indexing-service/src/infrastructure/repositories/prisma-semantic-index.repository');
const { PrismaSemanticCandidateLifecycle } = require('../../apps/reel-indexing-service/src/infrastructure/repositories/prisma-semantic-candidate-lifecycle');
const { CommitSemanticCandidateUseCase } = require('../../apps/reel-indexing-service/src/application/use-cases/commit-semantic-candidate.use-case');
const { VectorProjectionWorker } = require('../../apps/reel-indexing-service/src/infrastructure/services/vector-projection-worker.service');
const { VECTOR_TABLES, vectorPointId } = require('../../apps/reel-indexing-service/src/domain/services/reel-vector-manifest');
const { sqlIdentities, presentPointIds } = require('../../scripts/ops/reel-qdrant-audit.cjs');

const LOOPBACK = ['127.0.0.1', 'localhost', '[::1]'];
const vector = (sign = 1) => [sign, ...Array(1023).fill(0)];

// Filesystem stand-in for the object storage the repository stages vector bundles in (R2 in production).
class FsArtifacts {
  constructor(dir) { this.dir = dir; fs.mkdirSync(dir, { recursive: true }); }
  file(key) { return path.join(this.dir, crypto.createHash('sha256').update(key).digest('hex')); }
  async putVerifiedArtifact({ key, bytes, sha256 }) {
    if (crypto.createHash('sha256').update(bytes).digest('hex') !== sha256) throw new Error('checksum');
    const tmp = `${this.file(key)}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, bytes); fs.renameSync(tmp, this.file(key));
  }
  async getArtifactBytes(key) { return fs.readFileSync(this.file(key)); }
  async getVerifiedArtifactBytes({ key, sha256 }) {
    const b = fs.readFileSync(this.file(key));
    if (crypto.createHash('sha256').update(b).digest('hex') !== sha256) throw new Error('checksum');
    return b;
  }
  async deleteArtifact(key) { fs.rmSync(this.file(key), { force: true }); }
  async artifactExists(key) { return fs.existsSync(this.file(key)); }
  async getTranscriptionAudioManifest() { throw new Error('not used'); }
  async getVisualFrameManifest() { throw new Error('not used'); }
}

function connect(env, hooks = {}) {
  for (const u of [env.QDRANT_URL, env.DATABASE_URL]) if (!LOOPBACK.includes(new URL(u).hostname)) throw new Error('isolated stack must be on loopback');
  const dir = fs.mkdtempSync(path.join(env.WORKDIR, 'cfg-'));
  fs.writeFileSync(path.join(dir, 'key'), 'local-disposable-key', { mode: 0o600 });
  const config = new ConfigService({
    QDRANT_URL: env.QDRANT_URL, QDRANT_COLLECTION: env.COLLECTION, QDRANT_ALLOW_LOCAL_HTTP: 'true', QDRANT_API_KEY_FILE: path.join(dir, 'key'),
    INDEX_VECTOR_PROJECTION_ENABLED: 'true', INDEX_VECTOR_PUBLICATION_REQUIRED: 'true', INDEX_VECTOR_SEARCH_BACKEND: 'qdrant',
    INDEX_EMBEDDING_PROVIDER: 'self-hosted-tei', AI_EMBEDDING_MODEL: 'BAAI/bge-m3', AI_EMBEDDING_DIMENSIONS: '1024', AI_EMBEDDING_VERSION: 'bge-m3-tei-v1',
  });
  const prisma = new PrismaClient({ datasources: { db: { url: env.DATABASE_URL } } });
  const store = new QdrantReelVectorStoreAdapter(config);
  const artifacts = new FsArtifacts(env.ARTIFACTS);
  const projection = new PrismaVectorProjectionRepository(prisma, config, store, artifacts);
  const repository = new PrismaSemanticIndexRepository(prisma, config, projection, store, artifacts);
  const lifecycle = new PrismaSemanticCandidateLifecycle(prisma, projection);
  // Content-service stand-in: accepts every completion. Production calls it over RPC; its latency is not part of this experiment.
  const content = {
    isIndexingAttemptCurrent: async () => true,
    completeIndexing: async (c) => { hooks.onComplete?.(c); return true; },
  };
  const commit = new CommitSemanticCandidateUseCase(content, lifecycle, projection);
  const worker = new VectorProjectionWorker(projection, commit);
  return { prisma, store, projection, repository, lifecycle, commit, worker, config };
}

// A candidate shaped like production's: 1 REEL, `sections` SECTION, `chunks` CHUNK, `scenes` VISUAL_SCENE documents.
function candidate({ reelId, attemptId, jobId, sections = 10, chunks = 150, scenes = 150, sign = 1 }) {
  const kinds = [['REEL', 1], ['SECTION', sections], ['CHUNK', chunks], ['VISUAL_SCENE', scenes]];
  const documents = [];
  for (const [kind, n] of kinds) for (let i = 0; i < n; i++) documents.push({
    id: `${kind}:${reelId}:${i}`, reelId, kind, ordinal: documents.length, parentId: kind === 'REEL' ? undefined : `REEL:${reelId}:0`,
    startTime: i, endTime: i + 1, retrievalText: `paper stream ${kind} ${i}`, sourceSectionIds: [], sourceSegmentIds: [], sourceAudioArtifactIds: [],
    retrievalHash: 'retrieval', evidenceHash: 'evidence', evidenceText: `paper stream ${kind} ${i}`, evidenceQuality: 'VERIFIED',
    sectioningVersion: 'v1', chunkingVersion: 'v1', summaryVersion: 'v1', indexVersion: 'reel-index-v2', embeddingProvider: 'self-hosted-tei',
    embeddingModel: 'BAAI/bge-m3', embeddingDimensions: 1024, embeddingVersion: 'bge-m3-tei-v1', embeddingInputHash: 'input', embedding: vector(sign), tokenCount: 3,
  });
  return {
    job: { jobId, reelId, userId: 'paper-test', mediaAttemptId: 'media', indexAttemptId: attemptId, indexVersion: 'reel-index-v2', mediaKey: 'paper-test.mp4',
      sourceDurationMs: 30000, sourceOrientation: 'PORTRAIT', sourceLengthClass: 'SHORT', tags: ['paper-test'], createdAt: new Date().toISOString(), schemaVersion: 1 },
    metadata: { title: '[paper-test] stream', tags: ['paper-test'] },
    documents,
  };
}

// One indexing job as the consumer runs it: persist the candidate (stages the bundle, enqueues projection), then try to publish.
async function runJob(ctx, msg) {
  const c = candidate(msg);
  await ctx.prisma.indexingAttempt.upsert({
    where: { indexAttemptId: msg.attemptId }, update: {},
    create: { indexAttemptId: msg.attemptId, reelId: msg.reelId, jobId: msg.jobId, mediaAttemptId: 'media', indexVersion: 'reel-index-v2' },
  });
  await ctx.repository.persistCandidate(c);
  await ctx.commit.execute({ job: c.job, completion: { reelId: msg.reelId, indexAttemptId: msg.attemptId } });
}

// What a reader can see right now, from one reel's perspective. The four tables are read in ONE statement (one snapshot);
// the SQL snapshot is read again after the Qdrant checks, and a probe whose snapshot moved in between is reported `unstable`
// instead of being judged (a publication landing mid-probe is not a violation, and not a pass either).
async function snapshot(ctx, reelId) {
  const parts = Object.values(VECTOR_TABLES).map((table) => Prisma.sql`SELECT ${table}::text t, "indexAttemptId" a, count(*)::int n FROM ${Prisma.raw(`"${table}"`)} WHERE "reelId" = ${reelId} AND "isActive" GROUP BY 2`);
  const rows = await ctx.prisma.$queryRaw(Prisma.join(parts, ' UNION ALL '));
  const proj = await ctx.prisma.vectorProjection.findMany({ where: { reelId, revoked: false, readyAt: { not: null } }, select: { indexAttemptId: true, generation: true, pointCount: true } });
  return { rows, proj, key: JSON.stringify([rows.map((r) => [r.t, r.a, r.n]).sort(), proj.map((p) => [p.indexAttemptId, String(p.generation)]).sort()]) };
}

async function observe(ctx, reelId, expected) {
  const snap = await snapshot(ctx, reelId);
  const attempts = new Set(snap.rows.map((r) => r.a));
  const obs = { state: 'absent', violations: [], stagedPoints: 0 };
  if (!attempts.size) {
    const total = await ctx.store.request(`/collections/${ctx.store.collection}/points/count`, 'POST', { exact: true, filter: { must: [{ key: 'reelId', match: { value: reelId } }] } });
    obs.stagedPoints = total.count;
    if ((await snapshot(ctx, reelId)).rows.length) obs.state = 'unstable';
    return obs;
  }
  obs.state = 'active';
  if (attempts.size > 1) obs.violations.push('mixes_attempts');
  const [attempt] = [...attempts];
  for (const [kind, table] of Object.entries(VECTOR_TABLES)) {
    const n = snap.rows.filter((r) => r.t === table).reduce((a, r) => a + r.n, 0);
    if (expected && n !== expected[kind]) obs.violations.push(`partial_${kind}_${n}_of_${expected[kind]}`);
  }
  const row = snap.proj.find((p) => p.indexAttemptId === attempt);
  if (!row) obs.violations.push('active_without_ready_projection');
  else {
    const ids = (await sqlIdentities(ctx.prisma, { reelId, indexAttemptId: attempt })).map((i) => vectorPointId(i.kind, reelId, attempt, row.generation.toString(), i.id));
    const present = await presentPointIds(ctx.store, ids);
    const missing = ids.filter((id) => !present.has(id)).length;
    if (missing) obs.violations.push(`active_points_missing_${missing}`);
    if (ids.length !== row.pointCount) obs.violations.push('sql_rows_differ_from_manifest');
    const idSet = new Set(ids);
    let offset, orphan = false;
    for (;;) {
      const page = await ctx.store.request(`/collections/${ctx.store.collection}/points/scroll`, 'POST', {
        limit: 512, with_payload: false, with_vector: false, offset,
        filter: { must: [{ key: 'reelId', match: { value: reelId } }, { key: 'indexAttemptId', match: { value: attempt } }, { key: 'projectionGeneration', match: { value: row.generation.toString() } }] } });
      for (const p of page.points) if (!idSet.has(String(p.id))) orphan = true;
      if (!page.next_page_offset) break;
      offset = page.next_page_offset;
    }
    if (orphan) obs.violations.push('qdrant_hit_without_sql_row');
  }
  if ((await snapshot(ctx, reelId)).key !== snap.key) return { state: 'unstable', violations: [], stagedPoints: 0 };
  return obs;
}

module.exports = { connect, candidate, runJob, observe, vector, FsArtifacts, VECTOR_TABLES, vectorPointId, Prisma };
