#!/usr/bin/env node
/* Delete exactly the reels this experiment created, and nothing else. DRY RUN unless --apply.
 *   VELORA_TEST_EMAIL=... VELORA_TEST_PASSWORD=... node eval/streaming/cleanup.cjs --out <results dir> [--r2-env <env file with R2_*>] [--apply]
 * A reel is ours only if ALL hold: title starts with "[paper-test] ", tags contain "paper-test", and it belongs to the logged-in test user.
 * Per reel (--apply): 1) DELETE /content/reels/:id (removes the row and the HLS prefix in R2); 2) `index.delete_reel` on queue reel_index_query, sent
 * from inside the reel-indexing container (the API delete does not touch the index; the projection worker then removes the Qdrant points);
 * 3) the uploaded source object in R2 (the API delete keeps it) -- the key recorded in freshness.jsonl at upload time, exact match only.
 * Then it verifies: Reel row gone, no indexing rows, the HLS master playlist is 404 on the CDN, projection DELETE task completed (the Qdrant points go with it). */
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > -1 ? process.argv[i + 1] : d; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const BASE = arg('base-url', 'https://velora-app.me'), HOST = arg('ssh', 'velora-homelab');
const CONTENT = { container: 'microservices-boilerplate-postgres-1', db: 'content-service' };
const INDEXING = { container: 'microservices-boilerplate-reel-indexing-postgres-1', db: 'reel_indexing' };
const INDEXER = 'microservices-boilerplate-reel-indexing-service-1';
const PREFIX = '[paper-test] ';
const remote = (t, ro = true) => `export PATH=$PATH:/usr/local/bin; docker exec -i ${t.container} sh -c '${ro ? 'PGOPTIONS="-c default_transaction_read_only=on" ' : ''}psql -U "$POSTGRES_USER" -d ${t.db} -At -F "|"'`;
const rows = (t, q) => execFileSync('ssh', ['-o', 'BatchMode=yes', HOST, remote(t)], { encoding: 'utf8', input: `select row_to_json(x) from (${q}) x;`, timeout: 120000 }).split('\n').filter(Boolean).map((l) => JSON.parse(l));
const uuid = (s) => /^[0-9a-f-]{36}$/i.test(s);

// pure: the reels this tool is allowed to delete
function ours(candidates, userId) {
  return candidates.filter((r) => r.title?.startsWith(PREFIX) && (r.tags || []).includes('paper-test') && r.userId === userId && uuid(r.id));
}

async function main() {
  const out = arg('out'); if (!out) throw new Error('--out required');
  const apply = process.argv.includes('--apply');
  let cookie = '';
  const login = async () => { const r = await fetch(`${BASE}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: process.env.VELORA_TEST_EMAIL, password: process.env.VELORA_TEST_PASSWORD }) }); if (!r.ok) throw new Error(`login ${r.status}`); cookie = r.headers.getSetCookie().map((c) => c.split(';', 1)[0]).join('; '); };
  await login();
  const me = await (await fetch(`${BASE}/auth/me`, { headers: { Cookie: cookie } })).json(); const userId = me.id || me.user?.id;
  if (!uuid(userId || '')) throw new Error('could not resolve the test user id');
  const recorded = fs.existsSync(path.join(out, 'freshness.jsonl')) ? fs.readFileSync(path.join(out, 'freshness.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
  const inflight = fs.existsSync(path.join(out, 'inflight.json')) ? [JSON.parse(fs.readFileSync(path.join(out, 'inflight.json'), 'utf8'))] : [];
  const keyOf = new Map([...recorded, ...inflight].filter((r) => r.reelId).map((r) => [r.reelId, r.mediaKey]));
  const found = rows(CONTENT, `select id, title, tags, "userId", "mediaKey", "hlsMasterKey" from "Reel" where title like '${PREFIX.replace(/\[/g, '[')}%'`);
  const mine = ours(found, userId);
  const report = { dryRun: !apply, titlePrefixMatches: found.length, ownedByTestUser: mine.length, notOurs: found.length - mine.length, recordedByRun: keyOf.size, strayNotRecorded: mine.filter((r) => !keyOf.has(r.id)).length, reels: [] };
  if (!apply) { console.log(JSON.stringify(report, null, 2)); return; }

  let s3, DeleteObjectCommand; const r2env = arg('r2-env');
  if (r2env) {
    ({ S3Client: s3, DeleteObjectCommand } = (() => { const m = require('@aws-sdk/client-s3'); return { S3Client: m.S3Client, DeleteObjectCommand: m.DeleteObjectCommand }; })());
    const env = Object.fromEntries(fs.readFileSync(r2env, 'utf8').split('\n').filter((l) => /^R2_[A-Z_]+=/.test(l)).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim().replace(/^"|"$/g, '')]));
    report.r2 = { client: new s3({ region: 'auto', endpoint: `https://${env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`, credentials: { accessKeyId: env.R2_ACCESS_KEY_ID, secretAccessKey: env.R2_SECRET_ACCESS_KEY } }), bucket: env.R2_BUCKET_NAME, cdn: (env.R2_PUBLIC_DOMAIN || '').replace(/\/+$/, '') };
  }
  const client = report.r2?.client; delete report.r2?.client;
  const script = (id) => `const {ClientProxyFactory,Transport}=require('@nestjs/microservices');const {firstValueFrom,timeout}=require('rxjs');(async()=>{const c=ClientProxyFactory.create({transport:Transport.RMQ,options:{urls:[process.env.RABBITMQ_URL],queue:'reel_index_query',queueOptions:{durable:true}}});const r=await firstValueFrom(c.send('index.delete_reel',{reelId:'${id}'}).pipe(timeout(60000)));console.log(JSON.stringify(r));await c.close();process.exit(0)})().catch(e=>{console.error(e.message);process.exit(1)})`;
  for (const r of mine) {
    const item = { reelId: r.id, title: r.title };
    try {
      const del = await fetch(`${BASE}/content/reels/${r.id}`, { method: 'DELETE', headers: { Cookie: cookie } }); item.apiDelete = del.status;
      item.indexDelete = execFileSync('ssh', ['-o', 'BatchMode=yes', HOST, `export PATH=$PATH:/usr/local/bin; docker exec -e NODE_PATH=/usr/src/app/node_modules ${INDEXER} node -e "${script(r.id).replace(/"/g, '\\"')}"`], { encoding: 'utf8', timeout: 120000 }).trim().slice(0, 200);
      const key = keyOf.get(r.id) || r.mediaKey;
      if (client && key && key === r.mediaKey) { await client.send(new DeleteObjectCommand({ Bucket: report.r2.bucket, Key: key })); item.sourceDeleted = key; }
    } catch (e) { item.error = String(e.message).slice(0, 200); }
    report.reels.push(item);
  }
  await sleep(15000); // let the projection worker apply the DELETE tasks
  for (const item of report.reels) {
    const left = rows(CONTENT, `select count(*)::int n from "Reel" where id='${item.reelId}'`)[0].n;
    const idx = rows(INDEXING, `select (select count(*) from "IndexingAttempt" where "reelId"='${item.reelId}')::int attempts, (select count(*) from "ReelDocument" where "reelId"='${item.reelId}')::int documents, (select count(*) from "VectorProjection" where "reelId"='${item.reelId}' and not revoked)::int live_projections, (select count(*) from "VectorProjectionTask" where "reelId"='${item.reelId}' and "completedAt" is null)::int open_tasks`)[0];
    item.verify = { reelRowsLeft: left, ...idx };
    const hls = mine.find((m) => m.id === item.reelId)?.hlsMasterKey;
    if (hls && report.r2?.cdn) item.verify.hlsMasterStatus = (await fetch(`${report.r2.cdn}/${hls.replace(/^\/+/, '')}`, { method: 'HEAD' })).status;
  }
  report.allClean = report.reels.every((i) => !i.error && i.verify.reelRowsLeft === 0 && i.verify.documents === 0 && i.verify.live_projections === 0 && i.verify.open_tasks === 0 && (i.verify.hlsMasterStatus === undefined || i.verify.hlsMasterStatus === 404 || i.verify.hlsMasterStatus === 403));
  fs.writeFileSync(path.join(out, 'cleanup.json'), `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify({ reels: report.reels.length, allClean: report.allClean, errors: report.reels.filter((i) => i.error).length }));
}
module.exports = { ours, PREFIX };
if (require.main === module) main().catch((e) => { console.error(e.message); process.exit(1); });
