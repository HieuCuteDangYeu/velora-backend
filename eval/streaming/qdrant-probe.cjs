/* Read-only Qdrant-side probe for one reel, run INSIDE the indexer container:
 *   node qdrant-probe.cjs <reelId> <maxMinutes> [pauseMs between ticks, default 1000]
 * Each tick reads Qdrant FIRST and PostgreSQL second (rows are written before points), so a point whose
 * (attempt, generation) has no VectorProjection row, or more points than that row announces, is a violation.
 * Prints one JSON line per change and a final summary. Exits 20 s after the attempt reaches COMPLETED or
 * FAILED, when stdin closes, or when time is up. */
const fs = require('fs');
const { PrismaClient } = require('@prisma/reel-indexing-client');
const [reelId, minutes = '90', intervalMs = '1000'] = process.argv.slice(2);
const url = process.env.QDRANT_URL.replace(/\/+$/, ''), col = process.env.QDRANT_COLLECTION;
const headers = { 'content-type': 'application/json', 'api-key': fs.readFileSync(process.env.QDRANT_API_KEY_FILE, 'utf8').trim() };
// two connections at most: the indexing database has 100 slots and production shares them
const dbUrl = process.env.REEL_INDEXING_DATABASE_URL;
const prisma = new PrismaClient({ datasources: { db: { url: `${dbUrl}${dbUrl.includes('?') ? '&' : '?'}connection_limit=2` } } });
const sum = { probes: 0, ticksWithPoints: 0, maxPoints: 0, violations: 0, errors: 0 };
let stop = false, last = '';
process.stdin.on('end', () => { stop = true; }).resume();
process.on('SIGTERM', () => { stop = true; });

async function points() {
  const out = []; let offset = null;
  do {
    const res = await fetch(`${url}/collections/${col}/points/scroll`, { method: 'POST', headers, body: JSON.stringify({ limit: 2000, offset, with_vector: false, with_payload: ['indexAttemptId', 'projectionGeneration'], filter: { must: [{ key: 'reelId', match: { value: reelId } }] } }) });
    if (!res.ok) throw new Error(`qdrant ${res.status}`);
    const body = (await res.json()).result; out.push(...body.points); offset = body.next_page_offset;
  } while (offset);
  return out;
}

(async () => {
  const end = Date.now() + Number(minutes) * 60e3;
  let terminalAt = 0;
  while (!stop && Date.now() < end && !(terminalAt && Date.now() - terminalAt > 20e3)) {
    try {
      const found = await points();
      const rows = await prisma.vectorProjection.findMany({ where: { reelId }, select: { indexAttemptId: true, generation: true, pointCount: true, revoked: true, publicationPhase: true } });
      const groups = {};
      for (const p of found) { const k = `${p.payload.indexAttemptId}:${p.payload.projectionGeneration}`; groups[k] = (groups[k] || 0) + 1; }
      const bad = Object.entries(groups).filter(([k, n]) => { const row = rows.find((r) => `${r.indexAttemptId}:${r.generation}` === k); return !row || n > row.pointCount; });
      const attempt = await prisma.indexingAttempt.findFirst({ where: { reelId }, select: { status: true }, orderBy: { createdAt: 'desc' } });
      if (!terminalAt && ['COMPLETED', 'FAILED'].includes(attempt?.status)) terminalAt = Date.now();
      sum.probes += 1; sum.ticksWithPoints += found.length ? 1 : 0; sum.maxPoints = Math.max(sum.maxPoints, found.length); sum.violations += bad.length ? 1 : 0;
      const state = JSON.stringify({ groups, rows: rows.map((r) => [String(r.generation), r.publicationPhase, r.revoked, r.pointCount]), bad });
      if (state !== last) { last = state; console.log(JSON.stringify({ t: Date.now(), ...JSON.parse(state) })); }
    } catch (error) { sum.errors += 1; if (sum.errors <= 5) console.log(JSON.stringify({ t: Date.now(), error: String(error.message).slice(0, 200) })); }
    await new Promise((r) => setTimeout(r, Number(intervalMs)));
  }
  console.log(JSON.stringify({ summary: sum }));
  await prisma.$disconnect(); process.exit(0);
})();
