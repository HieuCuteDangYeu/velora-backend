#!/usr/bin/env node
'use strict';
/** Refuses when held-out text of the study (question, answer, claim, key point; 25+ characters) appears in any given file or folder.
 *    node eval/human_calibration/leak_check.cjs eval/human_calibration eval/results/human-calibration eval/stats
 * The text comes from the private items.json written by prepare.cjs page. Used before every commit of this goal. */
const fs = require('node:fs');
const path = require('node:path');
const L = require('./lib.cjs');

const items = L.readJson(L.privatePath('items.json')).items;
const secrets = [...new Set(items.flatMap((i) => [i.question, i.answer, ...i.claims, ...i.nuggets.map((n) => n.text)]).map((s) => String(s).trim()).filter((s) => s.length >= 25))];
let files = 0; const hits = [];
const visit = (p) => {
  const st = fs.statSync(p);
  if (st.isDirectory()) { for (const e of fs.readdirSync(p)) if (!['node_modules', '.git', '__pycache__'].includes(e)) visit(path.join(p, e)); return; }
  if (st.size > 20 * 1024 * 1024) return;
  const text = fs.readFileSync(p, 'utf8'); files += 1;
  for (const s of secrets) if (text.includes(s)) hits.push(`${p}: "${s.slice(0, 40)}..."`);
};
for (const arg of process.argv.slice(2)) visit(path.resolve(arg));
console.log(JSON.stringify({ secrets: secrets.length, filesScanned: files, hits: hits.length }));
if (hits.length) { console.error(hits.slice(0, 10).join('\n')); process.exit(1); }
