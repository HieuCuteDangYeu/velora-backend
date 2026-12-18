#!/usr/bin/env node
'use strict';
/**
 * Selection of the new held-out videos (Goal 13A), implementing section 5 of eval/dataset-v2/PREREG.md exactly.
 * The query plan below was committed before the first search was run.
 *
 *   node eval/dataset-v2/select.cjs plan-check                 quotas of the plan itself (no network)
 *   node eval/dataset-v2/select.cjs known-ids                  every 11-character token in tracked files, .benchmarks, test-data json/text (the novelty set)
 *   node eval/dataset-v2/select.cjs pool [--reserve] [--cells a,b]  YouTube Creative Commons search, first 40 results per query and duration filter
 *   node eval/dataset-v2/select.cjs choose                     apply the rule; writes rag-diverse-sources-v3.json and the (git-ignored) selection log
 *   (replacement before the first upload: add the failed id and the reason to .benchmarks/dataset-v2/excluded.json and run `choose` again; the order is fixed, so the next candidate of the cell comes in)
 *
 * Private working files (candidate metadata, descriptions) live in .benchmarks/dataset-v2/; git gets the sources file and counts.
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync, execFileSync } = require('node:child_process');

const SEED = '20261218';
const WORK = path.resolve('.benchmarks/dataset-v2');
const SOURCES = path.resolve('eval/rag/datasets/rag-diverse-sources-v3.json');
const RESULTS_PER_QUERY = 40;
const PER_CHANNEL = 2;
const BAND = { short: [20, 180], long: [300, 1800] };
// YouTube search filter (sp): Creative Commons + a duration class (under 4 min, 4-20 min, over 20 min)
const SP = { short: ['EgQYATAB'], long: ['EgQYAzAB', 'EgQYAjAB'] };
const LICENSE = 'Creative Commons Attribution license (reuse allowed)';
const KIDS = /kid|child|toddler|baby|nursery|preschool|school ?girl|school ?boy|trẻ em|em bé|bé |thiếu nhi|아이|어린이|아기|孩子|儿童|兒童|宝宝|寶寶/i;

// Cells. n = videos wanted. labels are the planned stratum labels (PREREG 5.9). queries first; reserve only if a cell has fewer than 10 survivors.
const c = (id, length, n, genre, language, audioCondition, visualType, queries, reserve) => ({ id, length, n, genre, language, audioCondition, visualType, queries, reserve });
const CELLS = [
  // ---- short, Vietnamese
  c('S-vi-vlog', 'short', 2, 'vlog-travel', 'vi', 'clean-speech', 'scene-heavy', ['du lịch vlog', 'chuyến đi Đà Lạt', 'khám phá Hà Nội'], ['vlog một ngày', 'du lịch Việt Nam']),
  c('S-vi-cooking', 'short', 1, 'cooking', 'vi', 'clean-speech', 'scene-heavy', ['cách nấu ăn', 'công thức món ăn', 'làm bánh'], ['món ngon mỗi ngày', 'nấu ăn đơn giản']),
  c('S-vi-news', 'short', 1, 'news-interview', 'vi', 'clean-speech', 'talking-head', ['bản tin', 'phỏng vấn', 'tin tức hôm nay'], ['thời sự', 'trò chuyện cùng khách mời']),
  c('S-vi-tutorial', 'short', 1, 'tutorial', 'vi', 'clean-speech', 'screen-recording', ['hướng dẫn cài đặt', 'hướng dẫn excel', 'hướng dẫn sử dụng phần mềm'], ['học lập trình', 'mẹo máy tính']),
  // ---- short, Korean / Chinese
  c('S-ko-vlog', 'short', 1, 'vlog-travel', 'ko', 'clean-speech', 'scene-heavy', ['여행 브이로그', '서울 여행', '제주도 여행'], ['일상 브이로그', '한국 여행']),
  c('S-zh-cooking', 'short', 1, 'cooking', 'zh', 'clean-speech', 'scene-heavy', ['做菜教程', '家常菜做法', '美食制作'], ['烘焙教程', '早餐做法']),
  c('S-zh-screen', 'short', 1, 'screen-recording', 'zh', 'clean-speech', 'screen-recording', ['软件教程', '电脑使用技巧', 'Excel教程'], ['编程入门', '手机使用技巧']),
  // ---- short, music and no speech
  c('S-music', 'short', 1, 'music', 'none', 'music-only', 'static', ['instrumental music no copyright', 'piano music', 'ambient music loop'], ['lofi beat', 'guitar instrumental']),
  c('S-sports-nospeech', 'short', 1, 'sports', 'none', 'no-speech', 'scene-heavy', ['skateboarding clip', 'surfing footage', 'mountain biking footage'], ['parkour clip', 'snowboarding footage']),
  c('S-nature-nospeech', 'short', 1, 'documentary-nature', 'none', 'no-speech', 'scene-heavy', ['nature footage 4k', 'ocean waves footage', 'forest timelapse'], ['wildlife footage', 'waterfall footage']),
  // ---- short, other languages
  c('S-hi-gameplay', 'short', 1, 'gameplay', 'hi', 'noisy', 'scene-heavy', ['gameplay हिंदी', 'गेम खेलना', 'मोबाइल गेम हिंदी'], ['गेमिंग वीडियो', 'हिंदी गेमप्ले']),
  c('S-es-news', 'short', 1, 'news-interview', 'es', 'clean-speech', 'talking-head', ['entrevista noticias', 'noticias de hoy', 'conversación con invitado'], ['reportaje', 'análisis noticias']),
  c('S-fr-lecture', 'short', 1, 'lecture-slides', 'fr', 'clean-speech', 'slides', ['cours présentation diapositives', 'cours en ligne', 'conférence courte'], ['introduction cours', 'présentation recherche']),
  c('S-ar-news', 'short', 1, 'news-interview', 'ar', 'clean-speech', 'talking-head', ['مقابلة', 'نشرة الأخبار', 'حوار'], ['تقرير إخباري', 'لقاء']),
  // ---- short, English
  c('S-en-lecture', 'short', 2, 'lecture-slides', 'en', 'clean-speech', 'slides', ['lecture slides explained', 'presentation slides overview', 'course introduction slides'], ['short lecture', 'academic talk clip']),
  c('S-en-news', 'short', 2, 'news-interview', 'en', 'clean-speech', 'talking-head', ['interview clip', 'news report', 'press conference'], ['panel discussion', 'expert interview']),
  c('S-en-news-music', 'short', 1, 'news-interview', 'en', 'music-over-speech', 'scene-heavy', ['news package with music', 'documentary news clip', 'report with background music'], ['voiceover report', 'feature story']),
  c('S-en-tutorial', 'short', 1, 'tutorial', 'en', 'clean-speech', 'screen-recording', ['how to tutorial software', 'quick tutorial screen recording', 'tips and tricks tutorial'], ['beginner tutorial', 'step by step tutorial']),
  c('S-en-vlog', 'short', 1, 'vlog-travel', 'en', 'clean-speech', 'scene-heavy', ['travel vlog', 'day in the life vlog', 'city walk vlog'], ['weekend trip vlog', 'road trip vlog']),
  c('S-en-cooking', 'short', 1, 'cooking', 'en', 'clean-speech', 'scene-heavy', ['recipe how to cook', 'easy recipe', 'baking recipe'], ['kitchen tips', 'dinner recipe']),
  c('S-en-gameplay', 'short', 2, 'gameplay', 'en', 'noisy', 'scene-heavy', ['gameplay walkthrough', 'game highlights', 'indie game gameplay'], ['speedrun clip', 'game review gameplay']),
  c('S-en-sports', 'short', 2, 'sports', 'en', 'noisy', 'scene-heavy', ['match highlights', 'sports commentary clip', 'training session'], ['game highlights soccer', 'basketball highlights']),
  c('S-en-podcast', 'short', 1, 'podcast', 'en', 'clean-speech', 'talking-head', ['podcast clip', 'podcast excerpt', 'conversation clip'], ['talk show clip', 'podcast highlights']),
  c('S-en-animation', 'short', 1, 'animation', 'en', 'music-over-speech', 'scene-heavy', ['animated explainer', 'animation short film', 'motion graphics explainer'], ['animated story', 'cartoon explainer adults']),
  c('S-en-screen', 'short', 1, 'screen-recording', 'en', 'clean-speech', 'screen-recording', ['screen recording demo', 'software demo', 'coding demo'], ['terminal demo', 'app walkthrough']),
  c('S-en-blackboard', 'short', 0, 'lecture-slides', 'en', 'clean-speech', 'blackboard', ['blackboard lecture'], ['chalkboard lesson']),
  // ---- long, Vietnamese
  c('L-vi-lecture', 'long', 2, 'lecture-slides', 'vi', 'clean-speech', 'slides', ['bài giảng', 'hội thảo', 'giới thiệu khóa học'], ['bài giảng đại học', 'thuyết trình']),
  c('L-vi-podcast', 'long', 1, 'podcast', 'vi', 'clean-speech', 'talking-head', ['podcast tiếng Việt', 'trò chuyện podcast', 'chia sẻ kinh nghiệm'], ['podcast cuộc sống', 'tọa đàm']),
  c('L-vi-vlog', 'long', 1, 'vlog-travel', 'vi', 'clean-speech', 'scene-heavy', ['vlog du lịch dài', 'phượt xe máy', 'khám phá ẩm thực'], ['hành trình', 'trải nghiệm du lịch']),
  c('L-vi-gameplay', 'long', 1, 'gameplay', 'vi', 'noisy', 'scene-heavy', ['chơi game', 'gameplay tiếng Việt', 'livestream game cắt'], ['trải nghiệm game', 'review game']),
  c('L-vi-news-music', 'long', 1, 'news-interview', 'vi', 'music-over-speech', 'scene-heavy', ['phóng sự', 'phim tài liệu', 'câu chuyện địa phương'], ['ký sự', 'phóng sự điều tra']),
  // ---- long, Korean / Chinese
  c('L-ko-lecture', 'long', 1, 'lecture-slides', 'ko', 'clean-speech', 'slides', ['강의', '대학 강의', '세미나 발표'], ['온라인 강의', '컨퍼런스 발표']),
  c('L-zh-news', 'long', 1, 'news-interview', 'zh', 'clean-speech', 'talking-head', ['访谈', '新闻采访', '讲座'], ['对话', '圆桌讨论']),
  c('L-ko-screen', 'long', 1, 'screen-recording', 'ko', 'clean-speech', 'screen-recording', ['프로그래밍 강의', '엑셀 강좌', '소프트웨어 사용법'], ['코딩 튜토리얼', '프로그램 사용 방법']),
  // ---- long, music and no speech
  c('L-music', 'long', 1, 'music', 'none', 'music-only', 'static', ['ambient music long', 'study music instrumental', 'classical piano long'], ['relaxing music', 'jazz instrumental']),
  c('L-nature-nospeech', 'long', 1, 'documentary-nature', 'none', 'no-speech', 'scene-heavy', ['nature relaxation footage', 'aquarium footage', 'national park scenery'], ['coral reef footage', 'mountain scenery']),
  c('L-animation-music', 'long', 1, 'animation', 'none', 'music-only', 'scene-heavy', ['animated film no dialogue', 'open source animated short', 'animation music video'], ['abstract animation', 'visualizer animation']),
  // ---- long, other languages
  c('L-es-screen', 'long', 1, 'screen-recording', 'es', 'clean-speech', 'screen-recording', ['tutorial programación', 'curso de excel', 'tutorial de software'], ['curso en español', 'cómo usar']),
  c('L-hi-tutorial', 'long', 1, 'tutorial', 'hi', 'clean-speech', 'screen-recording', ['कंप्यूटर ट्यूटोरियल', 'हिंदी में सीखें', 'प्रोग्रामिंग हिंदी'], ['एक्सेल ट्यूटोरियल', 'सीखें हिंदी में']),
  c('L-fr-cooking', 'long', 1, 'cooking', 'fr', 'clean-speech', 'scene-heavy', ['recette de cuisine', 'cuisine traditionnelle', 'pâtisserie recette'], ['cuisine facile', 'recette maison']),
  // ---- long, English
  c('L-en-lecture', 'long', 3, 'lecture-slides', 'en', 'clean-speech', 'slides', ['university lecture', 'conference talk slides', 'online course lecture'], ['guest lecture', 'keynote talk']),
  c('L-en-news', 'long', 2, 'news-interview', 'en', 'clean-speech', 'talking-head', ['long interview', 'panel interview', 'fireside chat'], ['in conversation with', 'interview with author']),
  c('L-en-tutorial', 'long', 2, 'tutorial', 'en', 'clean-speech', 'screen-recording', ['full tutorial course', 'programming tutorial', 'software tutorial for beginners'], ['workshop tutorial', 'hands on tutorial']),
  c('L-en-vlog', 'long', 1, 'vlog-travel', 'en', 'clean-speech', 'scene-heavy', ['long travel vlog', 'hiking vlog', 'cycling trip vlog'], ['backpacking vlog', 'van life vlog']),
  c('L-en-cooking', 'long', 1, 'cooking', 'en', 'clean-speech', 'scene-heavy', ['cooking show full', 'bread baking full process', 'cooking class'], ['baking class', 'chef demo']),
  c('L-en-gameplay', 'long', 1, 'gameplay', 'en', 'noisy', 'scene-heavy', ['full gameplay', 'let\'s play', 'game playthrough part 1'], ['long gameplay session', 'strategy game gameplay']),
  c('L-en-sports', 'long', 1, 'sports', 'en', 'noisy', 'scene-heavy', ['full match', 'sports documentary', 'race full'], ['match replay', 'training camp']),
  c('L-en-podcast', 'long', 2, 'podcast', 'en', 'clean-speech', 'talking-head', ['full podcast episode', 'podcast conversation', 'long form interview podcast'], ['podcast episode', 'roundtable discussion']),
  c('L-en-documentary', 'long', 1, 'documentary-nature', 'en', 'clean-speech', 'scene-heavy', ['nature documentary', 'wildlife documentary', 'science documentary'], ['ocean documentary', 'geology documentary']),
  c('L-en-blackboard', 'long', 1, 'lecture-slides', 'en', 'clean-speech', 'blackboard', ['blackboard lecture mathematics', 'chalkboard lecture', 'whiteboard lecture'], ['math lecture board', 'physics lecture board']),
].filter((x) => x.n > 0);

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const hashKey = (id) => sha(`${SEED}:${id}`);
const write = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, typeof v === 'string' ? v : `${JSON.stringify(v, null, 1)}\n`); };
const read = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));

function planCheck() {
  const count = (pred) => CELLS.filter(pred).reduce((a, x) => a + x.n, 0);
  const total = count(() => true);
  const checks = {
    total: [total, total === 60],
    short: [count((x) => x.length === 'short'), count((x) => x.length === 'short') === 30],
    long: [count((x) => x.length === 'long'), count((x) => x.length === 'long') === 30],
    vi: [count((x) => x.language === 'vi'), count((x) => x.language === 'vi') >= 10],
    koZh: [count((x) => ['ko', 'zh'].includes(x.language)), count((x) => ['ko', 'zh'].includes(x.language)) >= 5],
    zh: [count((x) => x.language === 'zh'), count((x) => x.language === 'zh') >= 2],
    ko: [count((x) => x.language === 'ko'), count((x) => x.language === 'ko') >= 2],
    musicOrNoSpeech: [count((x) => ['music-only', 'no-speech'].includes(x.audioCondition)), count((x) => ['music-only', 'no-speech'].includes(x.audioCondition)) >= 5],
    enShare: [count((x) => x.language === 'en') / total, count((x) => x.language === 'en') / total <= 0.5],
    noisy: [count((x) => x.audioCondition === 'noisy'), count((x) => x.audioCondition === 'noisy') >= 3],
    musicOverSpeech: [count((x) => x.audioCondition === 'music-over-speech'), count((x) => x.audioCondition === 'music-over-speech') >= 3],
  };
  for (const g of ['lecture-slides', 'news-interview', 'tutorial', 'vlog-travel', 'cooking', 'sports', 'screen-recording', 'podcast', 'gameplay', 'documentary-nature', 'music', 'animation']) checks[`genre:${g}`] = [count((x) => x.genre === g), count((x) => x.genre === g) >= 2];
  for (const v of ['scene-heavy', 'talking-head', 'slides', 'screen-recording']) checks[`visual:${v}`] = [count((x) => x.visualType === v), count((x) => x.visualType === v) >= 4];
  const bad = Object.entries(checks).filter(([, [, ok]]) => !ok);
  for (const [k, [v, ok]] of Object.entries(checks)) console.log(`${ok ? 'ok ' : 'BAD'} ${k} ${typeof v === 'number' && v % 1 ? v.toFixed(2) : v}`);
  if (bad.length) { console.error(`plan fails: ${bad.map(([k]) => k).join(', ')}`); process.exit(1); }
  console.log(`plan ok: ${CELLS.length} cells, ${total} videos`);
}

// ---------------------------------------------------------------- novelty set
function knownIds() {
  const roots = [];
  const files = execFileSync('git', ['ls-files'], { encoding: 'utf8', maxBuffer: 1 << 28 }).split('\n').filter(Boolean);
  for (const f of files) roots.push(f);
  const walk = (dir, accept) => {
    if (!fs.existsSync(dir)) return;
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) walk(p, accept); else if (accept(p)) roots.push(p);
    }
  };
  const text = (p) => /\.(json|jsonl|md|txt|csv|cjs|js|ts|py|sh|tsv|yml|yaml)$/i.test(p) || p.endsWith('.info.json');
  const real = (d) => fs.realpathSync(d);
  walk(real('.benchmarks'), text);
  walk(path.resolve(process.env.HOME, 'Documents/microservices-boilerplate/microservices-boilerplate/test-data'), text);
  walk(path.resolve(process.env.HOME, 'Documents/velora-eval-archives'), (p) => /\.(json|jsonl|md|csv|txt)$/i.test(p));
  const ids = new Set(); let scanned = 0;
  for (const f of roots) {
    let st; try { st = fs.statSync(f); } catch { continue; }
    if (!st.isFile() || st.size > 400 * 1024 * 1024) continue;
    if (/\.(png|jpg|jpeg|mp4|pdf|gz|tar|zip|webp|svg|ico|woff2?|mov|mp3|wav)$/i.test(f)) continue;
    let s; try { s = fs.readFileSync(f, 'latin1'); } catch { continue; }
    scanned += 1;
    for (const m of s.matchAll(/[A-Za-z0-9_-]{11,}/g)) {
      const t = m[0];
      if (t.length === 11) ids.add(t);
      else for (let i = 0; i + 11 <= t.length && i < 4000; i += 1) { if (i === 0 || i + 11 === t.length) ids.add(t.slice(i, i + 11)); }
    }
  }
  write(path.join(WORK, 'known-ids.json'), { scanned, count: ids.size, ids: [...ids] });
  console.log(`scanned ${scanned} files, ${ids.size} tokens`);
}

// ---------------------------------------------------------------- pool
const YTDLP = process.env.YT_DLP || path.join(process.env.HOME, '.venvs/yt-dlp/bin/yt-dlp'); // the distro yt-dlp (2024.04) can no longer read YouTube formats or licences
const ytdlp = (args, opts = {}) => spawnSync(fs.existsSync(YTDLP) ? YTDLP : 'yt-dlp', ['--no-warnings', ...args], { encoding: 'utf8', maxBuffer: 1 << 28, timeout: 180000, ...opts });
const poolFile = (cell, q, sp) => path.join(WORK, 'pool', `${cell.id}__${sha(q).slice(0, 8)}__${sp}.json`);
function pool(reserve, only) {
  for (const cell of CELLS) {
    if (only && !only.includes(cell.id)) continue;
    for (const q of reserve ? cell.reserve : cell.queries) {
      for (const sp of SP[cell.length]) {
        const file = poolFile(cell, q, sp);
        if (fs.existsSync(file)) continue;
        const url = `https://www.youtube.com/results?search_query=${encodeURIComponent(q)}&sp=${sp}`;
        const r = ytdlp(['--flat-playlist', '--dump-json', '-I', `1:${RESULTS_PER_QUERY}`, url]);
        const rows = (r.stdout || '').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean)
          .map((x) => ({ id: x.id, title: x.title, duration: x.duration, channelId: x.channel_id, channel: x.channel || x.uploader, liveStatus: x.live_status }));
        write(file, { cell: cell.id, query: q, sp, url, readAt: new Date().toISOString(), status: r.status, results: rows });
        console.log(`${cell.id} "${q}" ${sp}: ${rows.length}`);
        spawnSync('sleep', ['2']);
      }
    }
  }
}

// ---------------------------------------------------------------- choose
function candidatesOf(cell, known, log) {
  const seen = new Set(); const out = [];
  const files = fs.existsSync(path.join(WORK, 'pool')) ? fs.readdirSync(path.join(WORK, 'pool')).filter((f) => f.startsWith(`${cell.id}__`)) : [];
  const [lo, hi] = BAND[cell.length];
  for (const f of files) {
    for (const x of read(path.join(WORK, 'pool', f)).results) {
      if (seen.has(x.id)) continue; seen.add(x.id);
      const why = (r) => { log.push({ cell: cell.id, id: x.id, dropped: r }); };
      if (!/^[A-Za-z0-9_-]{11}$/.test(x.id)) { why('bad-id'); continue; }
      if (!(x.duration >= lo && x.duration <= hi)) { why('length'); continue; }
      if (x.liveStatus && x.liveStatus !== 'not_live') { why('live'); continue; }
      if (known.has(x.id)) { why('known-id'); continue; }
      if (KIDS.test(`${x.title} ${x.channel}`)) { why('children-title'); continue; }
      out.push(x);
    }
  }
  return out.sort((a, b) => hashKey(a.id).localeCompare(hashKey(b.id)));
}

function metadata(id) {
  const r = ytdlp(['--dump-json', '--no-playlist', `https://www.youtube.com/watch?v=${id}`]);
  if (r.status !== 0 || !r.stdout) return null;
  try { return JSON.parse(r.stdout); } catch { return null; }
}

function choose() {
  const known = new Set(read(path.join(WORK, 'known-ids.json')).ids);
  const excluded = fs.existsSync(path.join(WORK, 'excluded.json')) ? read(path.join(WORK, 'excluded.json')) : {};
  const log = []; const chosen = []; const channelCount = new Map(); const shortfalls = [];
  const prior = fs.existsSync(path.join(WORK, 'meta-cache.json')) ? read(path.join(WORK, 'meta-cache.json')) : {};
  for (const cell of CELLS) {
    const cands = candidatesOf(cell, known, log);
    let got = 0;
    for (const x of cands) {
      if (got >= cell.n) break;
      if (excluded[x.id]) { log.push({ cell: cell.id, id: x.id, dropped: `excluded:${excluded[x.id]}` }); continue; }
      if (chosen.some((s) => s.youtubeId === x.id)) { log.push({ cell: cell.id, id: x.id, dropped: 'chosen-in-other-cell' }); continue; }
      const m = prior[x.id] || metadata(x.id); prior[x.id] = m; write(path.join(WORK, 'meta-cache.json'), prior);
      if (!m) { log.push({ cell: cell.id, id: x.id, dropped: 'no-metadata' }); continue; }
      if (m.license !== LICENSE) { log.push({ cell: cell.id, id: x.id, dropped: `licence:${m.license}` }); continue; }
      if (m.live_status && m.live_status !== 'not_live') { log.push({ cell: cell.id, id: x.id, dropped: 'live' }); continue; }
      if (KIDS.test(`${m.title} ${m.description || ''} ${(m.tags || []).join(' ')} ${m.channel || ''}`)) { log.push({ cell: cell.id, id: x.id, dropped: 'children-text' }); continue; }
      const fmts = m.formats || [];
      const hasAudio = fmts.some((f) => f.acodec && f.acodec !== 'none');
      const width = Math.max(0, ...fmts.filter((f) => f.vcodec && f.vcodec !== 'none').map((f) => f.width || 0));
      if (!hasAudio && !['no-speech', 'music-only'].includes(cell.audioCondition)) { log.push({ cell: cell.id, id: x.id, dropped: 'no-audio' }); continue; }
      if (width < 360) { log.push({ cell: cell.id, id: x.id, dropped: `width:${width}` }); continue; }
      const ch = m.channel_id || x.channelId;
      if ((channelCount.get(ch) || 0) >= PER_CHANNEL) { log.push({ cell: cell.id, id: x.id, dropped: 'channel-cap' }); continue; }
      channelCount.set(ch, (channelCount.get(ch) || 0) + 1);
      got += 1;
      chosen.push({
        youtubeId: x.id, genre: cell.genre, language: cell.language, audioCondition: cell.audioCondition, visualType: cell.visualType,
        cell: cell.id, lengthClass: cell.length, durationSec: m.duration, title: m.title, uploader: m.channel || m.uploader, channelId: ch,
        url: `https://www.youtube.com/watch?v=${x.id}`, license: m.license, licenseReadAt: new Date().toISOString(), uploadDate: m.upload_date, hashRank: hashKey(x.id).slice(0, 12),
      });
    }
    if (got < cell.n) shortfalls.push({ cell: cell.id, wanted: cell.n, got, candidates: cands.length });
    console.log(`${cell.id}: ${got}/${cell.n} (${cands.length} candidates)`);
  }
  write(path.join(WORK, 'selection-log.json'), { seed: SEED, at: new Date().toISOString(), dropped: log, shortfalls });
  const dropCounts = {}; for (const l of log) dropCounts[l.dropped.split(':')[0]] = (dropCounts[l.dropped.split(':')[0]] || 0) + 1;
  write(SOURCES, {
    version: 1, name: 'rag-diverse-sources-v3',
    note: 'Held-out sources for Goal 13A, selected by the rule in eval/dataset-v2/PREREG.md section 5 (script eval/dataset-v2/select.cjs, seed 20261218). Every video is split=heldout. Licence is what the uploader declared on YouTube (CC BY), read on licenseReadAt; media is never committed or redistributed. Stratum labels are the planned ones from the query cell.',
    tag: 'bench-diverse-v3',
    selection: { seed: SEED, preregCommit: process.env.PREREG_COMMIT || null, shortfalls, dropCounts, candidateFilesRead: fs.readdirSync(path.join(WORK, 'pool')).length },
    sources: chosen, derived: [],
  });
  console.log(`chosen ${chosen.length}; dropped ${JSON.stringify(dropCounts)}; shortfalls ${shortfalls.length}`);
}

function survivors() {
  const known = new Set(read(path.join(WORK, 'known-ids.json')).ids);
  for (const cell of CELLS) {
    const log = []; const n = candidatesOf(cell, known, log).length;
    const why = {}; for (const l of log) why[l.dropped] = (why[l.dropped] || 0) + 1;
    console.log(`${n < 10 ? 'LOW ' : 'ok  '}${cell.id.padEnd(20)} survivors ${String(n).padStart(3)} (needs ${cell.n})  dropped ${JSON.stringify(why)}`);
  }
}

const cmd = process.argv[2];
if (cmd === 'plan-check') planCheck();
else if (cmd === 'known-ids') knownIds();
else if (cmd === 'pool') pool(process.argv.includes('--reserve'), (process.argv.find((a) => a.startsWith('--cells=')) || '').slice(8).split(',').filter(Boolean).join(',') ? process.argv.find((a) => a.startsWith('--cells=')).slice(8).split(',') : null);
else if (cmd === 'survivors') survivors();
else if (cmd === 'choose') choose();
else { console.error('plan-check | known-ids | pool [--reserve] | choose'); process.exit(2); }
