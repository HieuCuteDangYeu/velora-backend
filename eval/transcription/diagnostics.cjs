#!/usr/bin/env node
/* Two failure-mode counters per fixture and arm, from the stored transcripts (transcript-accuracy.cjs fetch output).
 *   node eval/transcription/diagnostics.cjs <a.json> <b.json> --out <csv>
 * repeat_share: share of word 5-grams that already appeared earlier in the same transcript (looping output).
 * vowelless_share: share of word tokens (letters only, length <= 3) with no vowel (a e i o u y, incl. accented forms);
 *   only meaningful for Latin-script languages with diacritics (vi, fr, es), where dropped diacritics leave stray consonants. */
'use strict';
const fs = require('node:fs');
const arg = (n) => { const i = process.argv.indexOf(`--${n}`); return i > -1 ? process.argv[i + 1] : undefined; };
const arms = [JSON.parse(fs.readFileSync(process.argv[2], 'utf8')), JSON.parse(fs.readFileSync(process.argv[3], 'utf8'))];
const words = (t) => String(t).normalize('NFKC').toLowerCase().replace(/[\p{P}\p{S}]+/gu, ' ').split(/\s+/).filter(Boolean);
function repeatShare(w) { const seen = new Set(); let rep = 0; let n = 0; for (let i = 0; i + 5 <= w.length; i++) { const g = w.slice(i, i + 5).join(' '); n++; if (seen.has(g)) rep++; else seen.add(g); } return n ? rep / n : 0; }
function vowelless(w) { let s = 0; let n = 0; for (const t of w) { if (!/^\p{L}+$/u.test(t) || !/^[a-zÀ-ỹ]+$/u.test(t) || t.length > 3) continue; n++; if (!/[aeiouyàáâãäåèéêëìíîïòóôõöùúûüýăđơưạảấầẩẫậắằẳẵặẹẻẽếềểễệỉịọỏốồổỗộớờởỡợụủứừửữự]/u.test(t)) s++; } return n ? s / n : 0; }
const lines = ['fixture,' + arms.map((a) => `${a.arm}_repeat_share,${a.arm}_vowelless_share`).join(',')];
for (const f of Object.keys(arms[0].fixtures)) {
  const row = [f];
  for (const a of arms) { const w = words(a.fixtures[f]?.text || ''); row.push(repeatShare(w).toFixed(4), vowelless(w).toFixed(4)); }
  lines.push(row.join(','));
}
if (arg('out')) fs.writeFileSync(arg('out'), `${lines.join('\n')}\n`);
console.log(lines.join('\n'));
