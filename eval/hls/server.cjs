'use strict';
// Local origin for the experiments: the player page, hls.js, and the packaged test copies. Nothing here talks to
// production; the media root is a local folder (the "test bucket").
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const MIME = { '.m3u8': 'application/vnd.apple.mpegurl', '.ts': 'video/mp2t', '.html': 'text/html', '.js': 'text/javascript' };

function startServer({ mediaRoot, port = 0, host = '127.0.0.1' }) {
  const web = path.join(__dirname, 'web');
  const hlsJs = path.join(__dirname, 'node_modules', 'hls.js', 'dist', 'hls.js');
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    let file;
    if (url.pathname === '/vendor/hls.js') file = hlsJs;
    else if (url.pathname.startsWith('/media/')) file = path.join(mediaRoot, path.normalize(decodeURIComponent(url.pathname.slice(7))));
    else file = path.join(web, path.normalize(url.pathname === '/' ? 'player.html' : url.pathname.slice(1)));
    const root = url.pathname.startsWith('/media/') ? mediaRoot : url.pathname === '/vendor/hls.js' ? path.dirname(hlsJs) : web;
    if (!file.startsWith(root) || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404); res.end(); return; }
    const size = fs.statSync(file).size;
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Content-Length': size, 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' });
    fs.createReadStream(file).pipe(res);
  });
  server.keepAliveTimeout = 30000;
  return new Promise((resolve) => server.listen(port, host, () => resolve({ server, port: server.address().port, close: () => new Promise((r) => server.close(r)) })));
}

module.exports = { startServer };
if (require.main === module) {
  const root = process.argv[2] || path.join(process.env.HOME, 'hls-test-bucket', 'hls');
  startServer({ mediaRoot: root, port: Number(process.argv[3] || 8099) }).then((s) => console.log(`serving ${root} on :${s.port}`));
}
