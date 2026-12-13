'use strict';
/** Fills the labelling page template with item data. Pure: the caller decides where the result is written. */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const TEMPLATE = path.join(__dirname, 'label_page.template.html');

function renderPage(data) {
  const json = JSON.stringify(data);
  const dataSha = crypto.createHash('sha256').update(json).digest('hex');
  const template = fs.readFileSync(TEMPLATE, 'utf8');
  if (!template.includes('/*__DATA__*/null') || !template.includes('__DATA_SHA256__')) throw new Error('template placeholders missing');
  const html = template.replace('/*__DATA__*/null', () => json.replace(/</g, '\\u003c')).replace('__DATA_SHA256__', dataSha);
  return { html, dataSha, pageSha: crypto.createHash('sha256').update(html).digest('hex') };
}
module.exports = { renderPage, TEMPLATE };
