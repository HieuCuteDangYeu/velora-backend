#!/usr/bin/env node
/* Pick and fetch CC BY test videos: conference talks from media.ccc.de whose own file metadata carries the licence
 * ("copyright: Licensed to the public under https://creativecommons.org/licenses/by/4.0/"). The licence is read from each file with ffprobe,
 * not assumed from the site. Long group = whole talks (10-45 min); the two short groups are stream-copied clips of other talks
 * (metadata kept, so the licence tag travels with the clip). Clips are derivatives under CC BY: attribution (title, speaker, conference, URL) is in videos.json.
 *   node eval/streaming/videos.cjs pick  --out <dir>    -> <dir>/videos.json (no download of full files; ffprobe reads headers only)
 *   node eval/streaming/videos.cjs fetch --out <dir>    -> downloads/clips every pick, adds sha256 + probed duration
 * Groups: shortLane 100 s clips (short media lane is <= 180 s); short 300-540 s clips (under 10 min, long media lane); long 600-2700 s talks. */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > -1 ? process.argv[i + 1] : d; };
const LICENCE = /creativecommons\.org\/licenses\/(by|by-sa)\/\d\.\d\//;
const CONFERENCES = ['36c3', '35c3', '34c3', '37c3', '33c3', 'rc3', '38c3'];
const PLAN = [['shortLane', 10], ['short', 10], ['long', 10]];
const CLIP = { shortLane: [100, 100], short: [300, 540] };

const json = async (url) => { const r = await fetch(url, { signal: AbortSignal.timeout(40000) }); if (!r.ok) throw new Error(`${r.status} ${url}`); return r.json(); };
const tags = (url) => { try { return JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format_tags', '-of', 'json', url], { encoding: 'utf8', timeout: 60000 })).format.tags || {}; } catch { return {}; } };

async function pick(out) {
  const picks = []; const seen = new Set(); const need = Object.fromEntries(PLAN); const have = (g) => picks.filter((p) => p.group === g).length;
  for (const conf of CONFERENCES) {
    const events = (await json(`https://api.media.ccc.de/public/conferences/${conf}`)).events.filter((e) => e.original_language === 'eng' && e.duration >= 600 && e.duration <= 2700);
    for (const e of events.sort((a, b) => a.guid.localeCompare(b.guid))) {
      const group = PLAN.map(([g]) => g).find((g) => have(g) < need[g]); if (!group) break;
      if (seen.has(e.guid)) continue; seen.add(e.guid);
      const d = await json(e.url);
      const rec = d.recordings.filter((r) => r.mime_type === 'video/mp4' && r.language === 'eng').sort((a, b) => a.size - b.size)[0];
      if (!rec) continue;
      const t = tags(rec.recording_url);
      if (!LICENCE.test(t.copyright || '')) continue;
      picks.push({ group, guid: e.guid, title: d.title, speakers: d.persons, conference: d.conference_title, page: d.frontend_link, talkSeconds: d.duration, url: rec.recording_url, sizeMB: rec.size, licenceTag: t.copyright, licenceUrl: (t.copyright.match(/https?:\/\/\S+/) || [])[0],
        ...(group === 'long' ? {} : { clipSeconds: CLIP[group][0] === CLIP[group][1] ? CLIP[group][0] : 300 + (picks.length % 5) * 60, clipStart: 120 }) });
    }
    if (PLAN.every(([g, n]) => have(g) >= n)) break;
  }
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, 'videos.json'), `${JSON.stringify(picks, null, 2)}\n`);
  console.log(JSON.stringify(Object.fromEntries(PLAN.map(([g]) => [g, have(g)]))));
}

async function fetchAll(out) {
  const file = path.join(out, 'videos.json'); const videos = JSON.parse(fs.readFileSync(file, 'utf8'));
  for (const v of videos) {
    const dest = path.join(out, `${v.group}-${v.guid.slice(0, 8)}.mp4`);
    if (!fs.existsSync(dest)) {
      if (v.group === 'long') { const r = await fetch(v.url); if (!r.ok) throw new Error(`${r.status} ${v.url}`); fs.writeFileSync(dest, Buffer.from(await r.arrayBuffer())); }
      else execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-ss', String(v.clipStart), '-t', String(v.clipSeconds), '-i', v.url, '-c', 'copy', '-map_metadata', '0', '-movflags', '+faststart', dest], { timeout: 600000 });
    }
    v.sha256 = crypto.createHash('sha256').update(fs.readFileSync(dest)).digest('hex'); v.localFile = path.basename(dest);
    const probe = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', dest], { encoding: 'utf8' }));
    v.durationSeconds = Number(probe.format.duration); v.hasAudio = probe.streams.some((s) => s.codec_type === 'audio'); v.licenceTagInFile = probe.format.tags?.copyright || null;
    const vs = probe.streams.find((s) => s.codec_type === 'video'); v.width = vs?.width; v.height = vs?.height;
    console.log(`${v.group} ${path.basename(dest)} ${Math.round(v.durationSeconds)}s audio=${v.hasAudio} licenceInFile=${!!v.licenceTagInFile}`);
  }
  fs.writeFileSync(file, `${JSON.stringify(videos, null, 2)}\n`);
}

module.exports = { LICENCE, PLAN, CLIP };
if (require.main === module) {
  const [cmd] = process.argv.slice(2); const out = arg('out');
  (cmd === 'pick' ? pick(out) : cmd === 'fetch' ? fetchAll(out) : Promise.reject(new Error('pick | fetch'))).catch((e) => { console.error(e.message); process.exit(1); });
}
