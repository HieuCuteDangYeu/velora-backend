#!/usr/bin/env node
/* Live check of the non-fatal metadata path on the ISOLATED stack (laptop, loopback RabbitMQ).
 *   PAPER_STREAM_PASSWORD=... node eval/streaming/metadata-degraded.cjs --out <results dir>
 * The real AiServiceAdapter (RabbitMQ client, its own 120 s timeout) and the real ExtractHierarchicalMetadataUseCase run against a
 * broker whose ai queue has no consumer, so every metadata call times out, as when the AI service is down. A long transcript with several
 * sections makes the use case call once per section; after two failures in a row it must stop asking. Expected: no throw, the creator's
 * metadata kept, degraded = { failedCalls: 2, skippedCalls >= 1 }, total time ~ 2 x 120 s. */
const fs = require('node:fs');
const path = require('node:path');
require('ts-node/register/transpile-only');
require('tsconfig-paths/register');
const { ClientProxyFactory, Transport } = require('@nestjs/microservices');
const { AiServiceAdapter } = require('../../apps/reel-indexing-service/src/infrastructure/adapters/ai-service.adapter');
const { ExtractHierarchicalMetadataUseCase } = require('../../apps/reel-indexing-service/src/application/use-cases/extract-hierarchical-metadata.use-case');

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > -1 ? process.argv[i + 1] : d; };
(async () => {
  const out = arg('out'); if (!out) throw new Error('--out is required');
  const pw = process.env.PAPER_STREAM_PASSWORD; if (!pw) throw new Error('PAPER_STREAM_PASSWORD is required');
  const url = `amqp://paper:${pw}@127.0.0.1:32792`;
  const queue = `paper-no-consumer-${Date.now()}`; // nobody consumes it
  const client = ClientProxyFactory.create({ transport: Transport.RMQ, options: { urls: [url], queue, queueOptions: { durable: false } } });
  await client.connect();
  const useCase = new ExtractHierarchicalMetadataUseCase(new AiServiceAdapter(client));
  const sections = Array.from({ length: 5 }, (_, i) => ({ index: i, startMs: i * 300000, endMs: (i + 1) * 300000, text: `Section ${i + 1} of a long talk about resource exhaustion. `.repeat(40) }));
  const job = { jobId: 'j', reelId: 'paper-metadata-degraded', userId: 'u', mediaAttemptId: 'm', indexAttemptId: 'i', indexVersion: 'v', mediaKey: 'k', sourceDurationMs: 1500000, sourceOrientation: 'LANDSCAPE', sourceLengthClass: 'LONG', title: '[paper-test] talk', tags: ['paper-test'], createdAt: new Date().toISOString(), schemaVersion: 1 };
  const t0 = Date.now(); let result, error;
  try { result = await useCase.execute(job, sections.map((s) => s.text).join('\n'), sections); } catch (e) { error = String(e.message).slice(0, 200); }
  const seconds = (Date.now() - t0) / 1000;
  await client.close();
  const report = { startedAt: new Date(t0).toISOString(), seconds: Number(seconds.toFixed(1)), threw: error || null, sections: sections.length, degraded: result && result.degraded || null,
    metadata: result && result.metadata || null, sectionsReturned: result && result.sections.length, sectionsWithSummary: result && result.sections.filter((s) => s.summary).length,
    pass: !error && !!result && !!result.degraded && result.degraded.failedCalls === 2 && result.degraded.skippedCalls >= 1 && result.sections.length === sections.length };
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, 'metadata_degraded.json'), JSON.stringify(report, null, 1));
  console.log(JSON.stringify(report));
  process.exit(report.pass ? 0 : 1);
})().catch((e) => { console.error(String(e.stack || e).slice(0, 600)); process.exit(2); });
