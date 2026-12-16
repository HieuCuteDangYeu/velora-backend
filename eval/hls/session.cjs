'use strict';
// One browser session: open the player page, shape the network with Chrome DevTools throttling, run one playback
// session, and return the page's event log together with the browser's own network log.
const path = require('node:path');
const { chromium } = require(path.join(__dirname, 'node_modules', 'playwright-core'));

const CHROME = process.env.HLS_CHROME || '/usr/bin/google-chrome'; // Playwright's bundled Chromium has no H.264

async function launch() {
  return chromium.launch({ executablePath: CHROME, headless: true, args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows'] });
}

const toCdp = (kbps, rttMs) => kbps === null ? { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 } : ({ offline: false, latency: rttMs, downloadThroughput: Math.round((kbps * 1000) / 8), uploadThroughput: Math.round((kbps * 1000) / 8) });

/** profile: { name, steps: [{ atMs, kbps, rttMs }] } with atMs relative to the tap; the first step must be at 0. */
async function runSession(browser, baseUrl, spec, profile) {
  const context = await browser.newContext({ viewport: { width: 360, height: 640 } });
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await page.goto(`${baseUrl}/player.html`);
  await cdp.send('Network.enable');
  await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
  const reqs = new Map();
  let base = null; // maps the browser's monotonic clock to epoch milliseconds
  const toEpoch = (ts) => base.wall + (ts - base.ts) * 1000;
  cdp.on('Network.requestWillBeSent', (e) => {
    if (!base) base = { wall: e.wallTime * 1000, ts: e.timestamp };
    reqs.set(e.requestId, { url: new URL(e.request.url).pathname, tStartEpoch: toEpoch(e.timestamp), bytes: 0 });
  });
  cdp.on('Network.responseReceived', (e) => { const r = reqs.get(e.requestId); if (r) { r.tRespEpoch = toEpoch(e.timestamp); r.status = e.response.status; } });
  cdp.on('Network.dataReceived', (e) => { const r = reqs.get(e.requestId); if (r) r.bytes += e.encodedDataLength || e.dataLength; });
  cdp.on('Network.loadingFinished', (e) => { const r = reqs.get(e.requestId); if (r) { r.tEndEpoch = toEpoch(e.timestamp); r.encoded = e.encodedDataLength; } });
  cdp.on('Network.loadingFailed', (e) => { const r = reqs.get(e.requestId); if (r) { r.tEndEpoch = toEpoch(e.timestamp); r.failed = e.errorText; } });

  const applied = [];
  const timers = [];
  const apply = async (s) => { await cdp.send('Network.emulateNetworkConditions', toCdp(s.kbps, s.rttMs)); applied.push({ epoch: Date.now(), kbps: s.kbps, rttMs: s.rttMs }); };
  await apply(profile.steps[0]);
  const startEpoch = Date.now();
  for (const s of profile.steps.slice(1)) timers.push(setTimeout(() => apply(s).catch(() => {}), s.atMs));
  let result;
  try {
    result = await page.evaluate((sp) => window.runSession(sp), spec);
  } finally {
    timers.forEach(clearTimeout);
  }
  await new Promise((r) => setTimeout(r, 50));
  const e0 = result.epoch0;
  const net = [...reqs.values()].filter((r) => r.url.startsWith('/media/')).map((r) => ({
    url: r.url.slice(7), t0: Math.round(r.tStartEpoch - e0), tResp: r.tRespEpoch ? Math.round(r.tRespEpoch - e0) : null, tEnd: r.tEndEpoch ? Math.round(r.tEndEpoch - e0) : null,
    bytes: r.encoded || r.bytes, status: r.status, failed: r.failed || null }));
  await context.close();
  return { spec, profile: profile.name, throttle: applied.map((a) => ({ t: Math.round(a.epoch - e0), kbps: a.kbps, rttMs: a.rttMs })), startOffsetMs: Math.round(startEpoch - e0), page: result, net };
}

module.exports = { launch, runSession };
