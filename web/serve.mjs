import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import https from 'node:https';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, 'dist');
const PORT = process.env.PORT || 3000;

const MEOW_TARGET = 'https://api.meowtv.ru';
const MEOW_PREFIX = '/api/meow';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
};

function proxyMeow(req, res) {
  const targetPath = req.url.slice(MEOW_PREFIX.length) || '/';
  let url;
  try {
    url = new URL(targetPath.startsWith('/') ? targetPath : '/' + targetPath, MEOW_TARGET);
  } catch {
    res.statusCode = 400;
    res.end('Bad request');
    return;
  }

  const headers = {
    'content-type': req.headers['content-type'] || 'application/json',
    'referer': 'https://meowtv.ru/',
    'origin': 'https://meowtv.ru',
    'user-agent': req.headers['user-agent'] || 'Mozilla/5.0',
  };
  if (req.headers['x-stream-ticket']) headers['x-stream-ticket'] = req.headers['x-stream-ticket'];

  const options = {
    hostname: url.hostname,
    port: 443,
    path: url.pathname + url.search,
    method: req.method,
    headers,
  };

  const chunks = [];
  req.on('data', (chunk) => chunks.push(chunk));
  req.on('end', () => {
    const body = Buffer.concat(chunks);
    const proxyReq = https.request(options, (proxyRes) => {
      res.statusCode = proxyRes.statusCode || 502;
      for (const [key, value] of Object.entries(proxyRes.headers)) {
        if (key.toLowerCase() === 'transfer-encoding') continue;
        try { res.setHeader(key, value); } catch {}
      }
      proxyRes.pipe(res);
    });
    proxyReq.on('error', (err) => {
      if (!res.headersSent) {
        res.statusCode = 502;
        res.end('Bad gateway: ' + err.message);
      }
    });
    if (body.length) proxyReq.write(body);
    proxyReq.end();
  });
  req.on('error', () => {
    if (!res.headersSent) { res.statusCode = 400; res.end('Bad request'); }
  });
}

http.createServer((req, res) => {
  let urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
  if (urlPath === MEOW_PREFIX || urlPath.startsWith(MEOW_PREFIX + '/')) {
    if (req.method === 'OPTIONS') {
      res.statusCode = 204;
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type,x-stream-ticket');
      res.end();
      return;
    }
    proxyMeow(req, res);
    return;
  }

  if (urlPath === '/') urlPath = '/index.html';
  let filePath = path.join(ROOT, urlPath);
  if (!filePath.startsWith(ROOT)) { res.statusCode = 403; res.end('Forbidden'); return; }

  fs.stat(filePath, (err, stat) => {
    if (err || !stat.isFile()) {
      filePath = path.join(ROOT, 'index.html');
    }
    fs.readFile(filePath, (err2, data) => {
      if (err2) { res.statusCode = 500; res.end('Server error'); return; }
      const ext = path.extname(filePath).toLowerCase();
      res.setHeader('Content-Type', MIME[ext] || 'application/octet-stream');
      if (filePath.includes('/assets/')) {
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      }
      res.end(data);
    });
  });
}).listen(PORT, '0.0.0.0', () => {
  console.log('Moovie web serving on port ' + PORT);
});