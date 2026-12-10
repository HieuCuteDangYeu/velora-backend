#!/usr/bin/env node
/* Build the results folder's manifest, fault tables and archive.
 *   node eval/streaming/assemble.cjs --out <results dir> --logs <freshness logs dir> --videos <videos.json> --archive <tar.gz>
 *        --fault <label=dir> [--fault <label=dir> ...]   (each dir holds trials.jsonl from fault.cjs, and its worker logs in <dir>-logs)
 * Writes: videos_used.json, fault_trials.jsonl, fault_scenarios.csv, manifest.json. The archive (outside the repo) holds the per-reel
 * probe streams and SQL rows, and every fault worker log; its sha256 goes in the manifest. */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { summarize, toCsv } = require('./summarize.cjs');

const args = (n) => process.argv.flatMap((a, i) => (a === `--${n}` ? [process.argv[i + 1]] : []));
const arg = (n, d) => args(n)[0] ?? d;
const sh = (cmd, a, o = {}) => execFileSync(cmd, a, { encoding: 'utf8', timeout: 60000, ...o }).trim();
const ssh = (c) => sh('ssh', ['-o', 'BatchMode=yes', 'velora-homelab', `export PATH=$PATH:/usr/local/bin; ${c}`]);

function main() {
  const out = arg('out'), logs = arg('logs'), videos = arg('videos'), archive = arg('archive');
  if (!out || !logs || !videos || !archive) throw new Error('--out --logs --videos --archive required');
  // videos: licence evidence and durations, no local paths
  const list = JSON.parse(fs.readFileSync(videos, 'utf8')).map(({ group, guid, title, speakers, conference, page, talkSeconds, url, licenceTag, licenceUrl, licenceTagInFile, clipStart, clipSeconds, durationSeconds, hasAudio, width, height, sha256 }) => ({ group, guid, title, speakers, conference, page, sourceUrl: url, talkSeconds, clipStart: clipStart ?? null, clipSeconds: clipSeconds ?? null, durationSeconds, hasAudio, width, height, sha256, licence: licenceUrl, licenceTagInFile }));
  fs.writeFileSync(path.join(out, 'videos_used.json'), `${JSON.stringify(list, null, 2)}\n`);
  // fault trials from every pass
  const trials = []; const faultDirs = [];
  for (const spec of args('fault')) {
    const [label, dir] = spec.split('=');
    for (const l of fs.readFileSync(path.join(dir, 'trials.jsonl'), 'utf8').split('\n').filter(Boolean)) trials.push({ pass: label, ...JSON.parse(l) });
    faultDirs.push(`${dir}-logs`);
  }
  fs.writeFileSync(path.join(out, 'fault_trials.jsonl'), `${trials.map((t) => JSON.stringify(t)).join('\n')}\n`);
  // the first pass gave the duplicate scenario only 120 s to publish; two trials ran out of time. Later passes allow 400 s and supersede it in the table (the first-pass trials stay in fault_trials.jsonl).
  fs.writeFileSync(path.join(out, 'fault_scenarios.csv'), toCsv(summarize(trials.filter((t) => !(t.pass === 'first' && t.scenario === 'duplicate')))));
  // archive of per-item logs (outside the repo)
  fs.mkdirSync(path.dirname(archive), { recursive: true });
  const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'streaming-archive-'));
  fs.cpSync(logs, path.join(staging, 'freshness-logs'), { recursive: true });
  faultDirs.forEach((d, i) => fs.existsSync(d) && fs.cpSync(d, path.join(staging, `fault-logs-${i}`), { recursive: true }));
  sh('tar', ['-czf', archive, '-C', staging, '.']); fs.rmSync(staging, { recursive: true, force: true });
  const sha = crypto.createHash('sha256').update(fs.readFileSync(archive)).digest('hex');
  const fresh = fs.existsSync(path.join(out, 'freshness.jsonl')) ? fs.readFileSync(path.join(out, 'freshness.jsonl'), 'utf8').split('\n').filter(Boolean).map(JSON.parse) : [];
  const stamps = [...fresh.map((r) => r.startedAt), ...fresh.map((r) => r.finishedAt), ...trials.map((t) => t.startedAt), ...trials.map((t) => t.finishedAt)].filter(Boolean).sort();
  const manifestPath = path.join(out, 'manifest.json'); const prior = fs.existsSync(manifestPath) ? JSON.parse(fs.readFileSync(manifestPath, 'utf8')) : {};
  const images = ssh('docker ps --format "{{.Names}} {{.Image}}"').split('\n').filter((l) => /content-service|reel-indexing-service|reel-indexing-long|media-processing|api-gateway|ai-service|qdrant/.test(l)).sort();
  const manifest = {
    ...prior, partial: false,
    commit: sh('git', ['rev-parse', 'HEAD']), dirtyTree: sh('git', ['status', '--porcelain']).split('\n').filter((l) => l && !l.startsWith('??')).length > 0,
    start: stamps[0], end: stamps[stamps.length - 1],
    production: { host: 'homelab (OrbStack on macOS); services as running during the freshness run', images, hardware: ssh('sysctl -n machdep.cpu.brand_string; sysctl -n hw.ncpu; sysctl -n hw.memsize').split('\n') },
    laptop: { cpu: os.cpus()[0].model, cores: os.cpus().length, memGiB: Math.round(os.totalmem() / 2 ** 30), note: 'runs the isolated fault stack and the production laptop media workers; the fault trials used capped containers (see stack.compose.yml)' },
    isolatedStack: { compose: 'eval/streaming/stack.compose.yml', images: sh('docker', ['ps', '--filter', 'name=paper-stream', '--format', '{{.Names}} {{.Image}}']).split('\n') },
    videos: { count: list.length, byGroup: Object.fromEntries([...new Set(list.map((v) => v.group))].map((g) => [g, list.filter((v) => v.group === g).length])), file: 'videos_used.json' },
    faultPasses: Object.fromEntries(args('fault').map((s) => s.split('='))),
    archive: { path: archive, sha256: sha, contents: 'freshness probe streams + SQL rows per reel; every fault worker log' },
  };
  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  console.log(JSON.stringify({ trials: trials.length, videos: list.length, archiveSha256: sha.slice(0, 16), start: manifest.start, end: manifest.end }));
}
main();
