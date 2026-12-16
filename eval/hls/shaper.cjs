'use strict';
// A constant-rate, constant-latency HTTP proxy in front of the local origin. The Android emulator cannot be shaped by
// Chrome DevTools, so the validation runs both players through this same shaper (the emulator reaches it at 10.0.2.2).
// One shared "link": response bytes leave at `kbps` in total, and each response starts one `rttMs` after its request.
const http = require('node:http');

function startShaper({ originPort, kbps, rttMs, port = 0, host = '0.0.0.0' }) {
  let nextFree = 0;
  const log = [];
  const server = http.createServer((req, res) => {
    const tReq = Date.now();
    setTimeout(() => {
      const up = http.request({ host: '127.0.0.1', port: originPort, path: req.url, method: 'GET', headers: { ...req.headers, host: `127.0.0.1:${originPort}` } }, (ur) => {
        res.writeHead(ur.statusCode, { ...ur.headers, 'Access-Control-Allow-Origin': '*' });
        let bytes = 0;
        ur.on('data', (chunk) => {
          ur.pause();
          const now = Date.now();
          const start = Math.max(now, nextFree);
          nextFree = start + (chunk.length * 8) / kbps; // kbps = bits per ms
          bytes += chunk.length;
          setTimeout(() => { res.write(chunk); ur.resume(); }, Math.max(0, start - now));
        });
        ur.on('end', () => setTimeout(() => { res.end(); log.push({ url: req.url, tReq, tEnd: Date.now(), bytes }); }, Math.max(0, nextFree - Date.now())));
      });
      up.on('error', () => res.destroy());
      up.end();
    }, rttMs);
  });
  server.keepAliveTimeout = 30000;
  return new Promise((resolve) => server.listen(port, host, () => resolve({ server, port: server.address().port, log, close: () => new Promise((r) => server.close(r)) })));
}

module.exports = { startShaper };
