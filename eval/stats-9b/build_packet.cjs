'use strict';
/** Builds the single-labeller page for labeller B from the study's private items.json and the drawn sample (item ids, in page order).
 *  Held-out text goes only into the output html (mode 0600) in the private folder; stdout carries hashes and counts.
 *    node eval/stats-9b/build_packet.cjs --items <items.json> --sample <packet sample.json> --out <labelling-B.html> --key <packet key.json> */
const fs = require('node:fs');
const { renderPage } = require('../human_calibration/build_page.cjs');

const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, all) => (a.startsWith('--') ? [...acc, [a.slice(2), all[i + 1]]] : acc), []));
for (const k of ['items', 'sample', 'out', 'key']) if (!args[k]) { console.error(`missing --${k}`); process.exit(2); }
const items = JSON.parse(fs.readFileSync(args.items, 'utf8'));
const sample = JSON.parse(fs.readFileSync(args.sample, 'utf8'));
const byId = new Map(items.items.map((i) => [i.itemId, i]));
const chosen = sample.itemIds.map((id) => { const it = byId.get(id); if (!it) throw new Error(`item ${id} is not in the study`); return it; });
const data = { format: 'velora-human-calibration-page-v1', sampleSha256: items.sampleSha256, onlyLabeller: sample.labeller, packetTitle: 'Velora answer labelling: second labeller (30 items)', items: chosen };
const { html, dataSha, pageSha } = renderPage(data);
fs.writeFileSync(args.out, html, { mode: 0o600 });
fs.writeFileSync(args.key, `${JSON.stringify({ labeller: sample.labeller, itemIds: sample.itemIds, pageDataSha256: dataSha, pageSha256: pageSha }, null, 2)}\n`, { mode: 0o600 });
console.log(JSON.stringify({ items: chosen.length, claims: chosen.reduce((a, i) => a + i.claims.length, 0), keyPoints: chosen.reduce((a, i) => a + i.nuggets.length, 0), pageDataSha256: dataSha, pageSha256: pageSha }));
