'use strict';
// Live preview of the project: a static file server for the project folder (127.0.0.1 only, random
// port, nothing outside the folder), plus detection of a dev server that is already running
// (Vite, Next, CRA, Angular, Flask, Django…), so the Preview window can show either.
const http = require('http');
const net = require('net');
const fs = require('fs');
const path = require('path');
const { abs } = require('../util');

const MIME = {
  '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8', '.md': 'text/plain; charset=utf-8', '.wasm': 'application/wasm', '.mp4': 'video/mp4', '.webm': 'video/webm', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.pdf': 'application/pdf'
};
const DEV_PORTS = [5173, 3000, 8080, 4200, 8000, 5000, 4321, 1234, 3001, 8081, 5500, 9000];

module.exports = (core) => {
  const servers = new Map(); // root -> {server, port}
  core.onShutdown(() => { for (const s of servers.values()) try { s.server.close(); } catch { /* closed */ } });

  function serve(root) {
    return (req, res) => {
      let p;
      try { p = decodeURIComponent(new URL(req.url, 'http://x').pathname); } catch { res.writeHead(400); res.end(); return; }
      let file = path.normalize(path.join(root, p));
      if (file !== root && !file.startsWith(root + path.sep)) { res.writeHead(403); res.end('forbidden'); return; }
      fs.stat(file, (err, st) => {
        if (!err && st.isDirectory()) {
          const idx = path.join(file, 'index.html');
          if (fs.existsSync(idx)) { file = idx; st = fs.statSync(idx); }
          else {
            // A simple listing, so a folder without index.html is still browsable.
            let ents = [];
            try { ents = fs.readdirSync(file, { withFileTypes: true }).filter((e) => !e.name.startsWith('.') && e.name !== 'node_modules'); } catch { /* unreadable */ }
            const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
            const base = p.endsWith('/') ? p : p + '/';
            res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
            res.end(`<!doctype html><meta charset=utf-8><title>${esc(p)}</title><style>body{font:14px system-ui;background:#0b1510;color:#c5e8d2;padding:20px}a{color:#00ff66;text-decoration:none;display:block;padding:2px 0}</style><h3>${esc(p)}</h3>${p !== '/' ? '<a href="../">..</a>' : ''}${ents.map((e) => `<a href="${esc(base + encodeURIComponent(e.name))}${e.isDirectory() ? '/' : ''}">${esc(e.name)}${e.isDirectory() ? '/' : ''}</a>`).join('')}`);
            return;
          }
        } else if (err) { res.writeHead(404, { 'content-type': 'text/plain' }); res.end('not found: ' + p); return; }
        res.writeHead(200, { 'content-type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream', 'content-length': st.size, 'cache-control': 'no-store' });
        if (req.method === 'HEAD') { res.end(); return; }
        fs.createReadStream(file).on('error', () => res.end()).pipe(res);
      });
    };
  }

  function probe(port) {
    return new Promise((resolve) => {
      const s = net.connect({ host: '127.0.0.1', port }, () => { s.destroy(); resolve(true); });
      s.setTimeout(300, () => { s.destroy(); resolve(false); });
      s.on('error', () => resolve(false));
    });
  }
  function title(port) {
    return new Promise((resolve) => {
      const req = http.get({ host: '127.0.0.1', port, path: '/', timeout: 800 }, (res) => {
        let body = ''; res.setEncoding('utf8');
        res.on('data', (d) => { body += d; if (body.length > 20000) res.destroy(); });
        res.on('close', () => {
          // Only a web page counts: other local services (APIs, system helpers) also listen on these ports.
          const html = /text\/html/i.test(res.headers['content-type'] || '') && /<(html|head|body|script|div)/i.test(body);
          resolve(html && res.statusCode < 500 ? { title: ((/<title[^>]*>([^<]*)/i.exec(body) || [])[1] || '').trim().slice(0, 80) } : null);
        });
      });
      req.on('error', () => resolve(null)); req.on('timeout', () => { req.destroy(); resolve(null); });
    });
  }

  return {
    /** Serve a folder; returns the URL. One server per folder, reused. */
    'preview:serve': async (root) => {
      root = abs(root);
      if (!fs.statSync(root).isDirectory()) throw new Error('Not a folder');
      const have = servers.get(root);
      if (have) return { url: `http://127.0.0.1:${have.port}/`, root };
      const server = http.createServer(serve(root));
      await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
      const port = server.address().port;
      servers.set(root, { server, port });
      core.event('NET', `preview server for ${path.basename(root)} on 127.0.0.1:${port}`);
      return { url: `http://127.0.0.1:${port}/`, root };
    },
    /** Dev servers already running on the usual ports. */
    'preview:detect': async () => {
      const ours = new Set([...servers.values()].map((s) => s.port));
      const open = (await Promise.all(DEV_PORTS.filter((p) => !ours.has(p)).map(async (p) => ((await probe(p)) ? p : null)))).filter(Boolean);
      const out = [];
      for (const port of open) { const t = await title(port); if (t) out.push({ port, url: `http://localhost:${port}/`, title: t.title }); }
      return out;
    }
  };
};
