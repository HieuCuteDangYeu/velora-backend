#!/usr/bin/env node
/* One indexing worker of the isolated stack: consumes index jobs from its own RabbitMQ queue, runs the real persist+commit path,
 * and ticks the real VectorProjectionWorker (projection tasks, deferred publication). It can be SIGKILLed at any moment.
 * Config comes from the environment (set by fault.cjs). Each event is one JSON line on stdout with an epoch-ms timestamp. */
const amqp = require('amqplib');
const L = require('./lib.cjs'); // registers ts-node first
const { ProjectionPendingError } = require('../../apps/reel-indexing-service/src/domain/interfaces/reel-vector-store.interface');
const log = (event, extra = {}) => process.stdout.write(`${JSON.stringify({ t: Date.now(), pid: process.pid, event, ...extra })}\n`);

(async () => {
  const env = { QDRANT_URL: process.env.QDRANT_URL, DATABASE_URL: process.env.DATABASE_URL, COLLECTION: process.env.COLLECTION, WORKDIR: process.env.WORKDIR, ARTIFACTS: process.env.ARTIFACTS };
  const ctx = L.connect(env, { onComplete: (c) => log('completeIndexing', { reelId: c.reelId, attemptId: c.indexAttemptId }) });
  await ctx.store.initialize();
  const conn = await amqp.connect(process.env.AMQP_URL);
  const ch = await conn.createChannel();
  await ch.assertQueue('index-jobs', { durable: false });
  await ch.prefetch(1);
  let ticking = false;
  setInterval(async () => { if (ticking) return; ticking = true; try { await ctx.worker.tick(); } catch (e) { log('tick_error', { message: String(e.message).slice(0, 120) }); } finally { ticking = false; } }, 100);
  log('ready');
  ch.consume('index-jobs', async (m) => {
    if (!m) return;
    const msg = JSON.parse(m.content.toString());
    log('job_start', { reelId: msg.reelId, attemptId: msg.attemptId, redelivered: m.fields.redelivered });
    try { await L.runJob(ctx, msg); log('job_done', { reelId: msg.reelId, attemptId: msg.attemptId }); ch.ack(m); }
    catch (e) {
      if (e instanceof ProjectionPendingError) { log('job_deferred', { reelId: msg.reelId, attemptId: msg.attemptId }); ch.ack(m); }
      else { log('job_error', { reelId: msg.reelId, message: String(e.message).slice(0, 160) }); ch.nack(m, false, true); }
    }
  });
})().catch((e) => { log('fatal', { message: String(e.message).slice(0, 200) }); process.exit(1); });
