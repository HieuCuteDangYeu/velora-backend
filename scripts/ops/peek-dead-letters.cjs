#!/usr/bin/env node
/*
 * Lists what is waiting in the reel dead-letter queues, and can remove messages you have checked.
 *
 *   node scripts/ops/peek-dead-letters.cjs [--queue=reel_index_short_dlq] [--limit=20]
 *   node scripts/ops/peek-dead-letters.cjs --purge --job=<jobId>[,<jobId>...] [--backup=<file>]
 *   node scripts/ops/peek-dead-letters.cjs --purge --all [--queue=<name>] [--backup=<file>]
 *
 * Without --purge nothing is removed: each message is fetched and immediately put back (nack with
 * requeue), so the queues keep their contents. Environment: RABBITMQ_URL (through the SSH tunnel:
 * amqp://...@127.0.0.1:25672). Run it from a checkout with node_modules (NODE_PATH=<repo>/node_modules
 * works from elsewhere).
 *
 * --purge deletes, so it is deliberately narrow:
 *   - it needs --job (only those job ids) or --all (everything it fetched; --queue narrows it);
 *   - it writes every message it is about to delete (headers and body) to the backup file first
 *     (default ./dlq-backup-<timestamp>.json) and deletes nothing if that write fails;
 *   - it only touches the first --limit messages of a queue, and puts the rest back;
 *   - a job id that was not found is reported and the run exits 1.
 * Check each message first (reason below) and purge once the reel is fixed or no longer exists:
 * nothing consumes these queues, so a stale message keeps the VeloraReelDeadLetters warning on.
 *
 * The queue only says THAT a job died and where. The reason is in the reel-indexing database
 * ("IndexingAttempt"."lastError", matched on reelId) for index jobs, and in the media worker log
 * for media jobs. The usual causes seen so far:
 *   - (before 2026-11-17) "Visual provider rate limit or quota exhausted": the Groq daily token allowance of every
 *     organization was spent while an index job required visual analysis. Retrying in the queue
 *     cannot help; re-run the index for that reel after the quota recovers.
 *   - an embedding or database error that survived the retry lane.
 *   - media: VIDEO_TOO_SHORT and other permanent failures. The reel is already marked FAILED.
 */
const fs = require('node:fs');

const QUEUES = [
  'reel_index_short_dlq',
  'reel_index_long_dlq',
  'reel_media_short_dlq',
  'reel_media_long_dlq',
];

// The broker timestamp header is in milliseconds on some publishers and seconds on others.
function toDate(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return undefined;
  return new Date(n > 1e14 ? n / 1000 : n > 1e11 ? n : n * 1000);
}

/** The job payload, whether published as a bare object or inside a Nest `{ pattern, data }` envelope. */
function parseBody(message) {
  try {
    const body = JSON.parse(message.content.toString());
    return body.data || body;
  } catch {
    return {};
  }
}

/** Whether --purge may delete this message: only a listed job id, or anything when --all is set. */
function shouldPurge(data, filter) {
  if (filter.all) return true;
  return typeof data.jobId === 'string' && filter.jobIds.has(data.jobId);
}

function parsePurgeFilter(opt, flag) {
  const jobs = opt('job');
  const all = flag('all');
  if (jobs && all) return { error: '--job and --all cannot be combined' };
  if (!jobs && !all) return { error: '--purge needs --job=<jobId>[,<jobId>...] or --all' };
  const jobIds = new Set((jobs || '').split(',').map((id) => id.trim()).filter(Boolean));
  if (jobs && jobIds.size === 0) return { error: '--job needs at least one job id' };
  return { all, jobIds };
}

async function main() {
  const args = process.argv.slice(2);
  const opt = (name, fallback) => {
    const hit = args.find((arg) => arg.startsWith(`--${name}=`));
    return hit ? hit.slice(name.length + 3) : fallback;
  };
  const flag = (name) => args.includes(`--${name}`);
  const queues = opt('queue') ? [opt('queue')] : QUEUES;
  const limit = Number(opt('limit', 20));
  const purge = flag('purge');

  if (!process.env.RABBITMQ_URL) {
    console.error('error: set RABBITMQ_URL');
    return 2;
  }
  let filter;
  if (purge) {
    filter = parsePurgeFilter(opt, flag);
    if (filter.error) {
      console.error(`error: ${filter.error}`);
      return 2;
    }
  }
  const backupPath =
    opt('backup') || `dlq-backup-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;

  const amqp = require('amqplib');
  const connection = await amqp.connect(process.env.RABBITMQ_URL);
  const channel = await connection.createChannel();
  const backup = [];
  const purgedJobIds = new Set();
  let purged = 0;
  for (const queue of queues) {
    const info = await channel.checkQueue(queue);
    console.log(`${queue}: ${info.messageCount} message(s)`);
    const fetched = [];
    for (let i = 0; i < Math.min(info.messageCount, limit); i += 1) {
      const message = await channel.get(queue, { noAck: false });
      if (!message) break;
      fetched.push(message);
    }
    const doomed = new Set();
    for (const message of fetched) {
      const data = parseBody(message);
      const headers = message.properties.headers || {};
      const death = (headers['x-death'] || [])[0] || {};
      const diedAt =
        death.time && death.time.value
          ? new Date(Number(death.time.value) * 1000)
          : toDate(message.properties.timestamp);
      const remove = purge && shouldPurge(data, filter);
      if (remove) {
        doomed.add(message);
        backup.push({ queue, headers, data });
      }
      console.log(
        '  ' +
          [
            remove ? 'to-purge' : '',
            `reel=${data.reelId}`,
            `job=${data.jobId}`,
            data.createdAt ? `created=${data.createdAt}` : '',
            diedAt ? `died=${diedAt.toISOString()}` : '',
            `from=${headers['x-first-death-queue'] || death.queue || '?'}`,
            `reason=${headers['x-first-death-reason'] || death.reason || '?'}`,
            `retries=${headers['x-reel-index-retry-count'] ?? '-'}`,
          ]
            .filter(Boolean)
            .join(' '),
      );
    }
    try {
      // The copy must be on disk before anything is acked; a failed write leaves the queue intact.
      if (doomed.size > 0) fs.writeFileSync(backupPath, JSON.stringify(backup, null, 1));
    } catch (error) {
      for (const message of fetched) channel.nack(message, false, true);
      throw new Error(`backup write failed (${error.message}); nothing was deleted from ${queue}`);
    }
    for (const message of fetched) {
      if (doomed.has(message)) {
        channel.ack(message);
        purged += 1;
        purgedJobIds.add(parseBody(message).jobId);
      } else {
        channel.nack(message, false, true);
      }
    }
  }
  await channel.close();
  await connection.close();

  if (!purge) return 0;
  console.log(
    purged > 0
      ? `purged ${purged} message(s); copy in ${backupPath}`
      : 'purged 0 message(s)',
  );
  const missing = filter.all ? [] : [...filter.jobIds].filter((id) => !purgedJobIds.has(id));
  if (missing.length > 0) {
    console.error(`not found (within --limit=${limit}): ${missing.join(', ')}`);
    return 1;
  }
  return 0;
}

if (require.main === module) {
  main()
    .then((code) => process.exit(code))
    .catch((error) => {
      console.error('ERR', error && (error.message || error));
      process.exit(1);
    });
}

module.exports = { parseBody, parsePurgeFilter, shouldPurge, toDate };
