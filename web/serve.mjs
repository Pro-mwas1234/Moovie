import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import https from 'node:https';
import { spawn } from 'node:child_process';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, 'dist');
const PORT = process.env.PORT || 3000;

const MEOW_TARGET = 'https://api.meowtv.ru';
const MEOW_ORIGIN = 'https://meowtv.ru';
const MEOW_PREFIX = '/api/meow';
const FALLBACK_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const STREAM_PREFIX = '/api/hls';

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

// Media CDNs behind meowtv streams serve only requests carrying both
// `Referer` and `Origin` of https://meowtv.ru plus a browser user agent;
// anything else gets a Cloudflare 403 (or the site's HTML instead of a
// playlist). Browsers cannot set those headers from JS, so every playlist and
// segment is proxied and the profile is added server-side.
// Usage: /api/hls?u=<encoded absolute url>&h=<base64url json headers>

function streamUrl(absUrl, encodedHeaders) {
  return `${STREAM_PREFIX}?u=${encodeURIComponent(absUrl)}&h=${encodedHeaders}`;
}

function rewritePlaylist(text, base, encodedHeaders) {
  return text
    .split(/\r?\n/)
    .map((line) => {
      const trimmed = line.trim();
      if (!trimmed) return line;
      if (trimmed.startsWith('#')) {
        return line.replace(/URI="([^"]+)"/g, (match, uri) => {
          try { return `URI="${streamUrl(new URL(uri, base).toString(), encodedHeaders)}"`; } catch { return match; }
        });
      }
      try { return streamUrl(new URL(trimmed, base).toString(), encodedHeaders); } catch { return line; }
    })
    .join('\n');
}

function isPrivateHost(hostname) {
  const host = hostname.toLowerCase();
  if (host === 'localhost' || host === '0.0.0.0' || host === '[::1]' || host === '::1') return true;
  if (/^127\./.test(host)) return true;
  if (/^10\./.test(host)) return true;
  if (/^192\.168\./.test(host)) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(host)) return true;
  if (/^169\.254\./.test(host)) return true;
  return false;
}

function proxyStream(req, res) {
  const reqUrl = new URL(req.url, 'http://localhost');
  const target = reqUrl.searchParams.get('u');
  const encodedHeaders = reqUrl.searchParams.get('h') || '';

  let extraHeaders = {};
  try {
    extraHeaders = JSON.parse(Buffer.from(encodedHeaders, 'base64url').toString('utf8')) || {};
  } catch { extraHeaders = {}; }

  let targetUrl;
  try { targetUrl = new URL(target); } catch { res.statusCode = 400; res.end('Bad stream url'); return; }
  if (!/^https?:$/.test(targetUrl.protocol) || isPrivateHost(targetUrl.hostname)) {
    res.statusCode = 403;
    res.end('Stream host not allowed');
    return;
  }

  const headers = {
    // Always present a browser UA to the CDN: ffmpeg and other non-browser
    // clients would otherwise leak Lavf/... and get a 403 even with the right
    // Referer/Origin.
    'user-agent': FALLBACK_UA,
    'accept': '*/*',
    'referer': MEOW_ORIGIN + '/',
    'origin': MEOW_ORIGIN,
  };
  const blocked = new Set(['host', 'connection', 'content-length', 'transfer-encoding']);
  for (const [key, value] of Object.entries(extraHeaders)) {
    const name = key.toLowerCase();
    if (typeof value === 'string' && value && !blocked.has(name)) headers[name] = value;
  }
  if (req.headers.range) headers['range'] = req.headers.range;

  const client = targetUrl.protocol === 'http:' ? http : https;
  const proxyReq = client.request({
    hostname: targetUrl.hostname,
    port: targetUrl.port || undefined,
    path: targetUrl.pathname + targetUrl.search,
    method: 'GET',
    headers,
  }, (proxyRes) => {
    const status = proxyRes.statusCode || 502;
    const location = proxyRes.headers.location;
    if (status >= 300 && status < 400 && location) {
      proxyRes.resume();
      let next = location;
      try { next = new URL(location, targetUrl).toString(); } catch {}
      res.statusCode = 302;
      res.setHeader('Location', streamUrl(next, encodedHeaders));
      res.end();
      return;
    }

    res.setHeader('Access-Control-Allow-Origin', '*');

    // MeowTV serves some media playlists from paths that carry no playlist
    // marker (e.g. /seg/<token> with a generic content-type), so the body has
    // to be sniffed. Passing such a playlist through unrewritten breaks every
    // consumer: relative segment URIs would resolve against this proxy path.
    res.on('drain', () => proxyRes.resume());
  const chunks = [];
    let mode = 'sniff';

    const sendHeaders = (playlist) => {
      res.statusCode = status;
      if (playlist) {
        res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
        res.setHeader('Cache-Control', 'no-store');
        return;
      }
      const contentType = proxyRes.headers['content-type'];
      if (contentType) res.setHeader('Content-Type', contentType);
      if (proxyRes.headers['content-range']) res.setHeader('Content-Range', proxyRes.headers['content-range']);
      if (proxyRes.headers['accept-ranges']) res.setHeader('Accept-Ranges', proxyRes.headers['accept-ranges']);
      res.setHeader('Cache-Control', 'public, max-age=600');
    };

    proxyRes.on('data', (chunk) => {
      if (mode === 'playlist') { chunks.push(chunk); return; }
      if (mode === 'binary') { if (!res.write(chunk)) proxyRes.pause(); return; }

      chunks.push(chunk);
      const head = Buffer.concat(chunks).slice(0, 7).toString('latin1');
      if (head.length < 7 && chunks.reduce((sum, part) => sum + part.length, 0) < 4096) return;

      const playlist = head.startsWith('#EXTM3U');
      mode = playlist ? 'playlist' : 'binary';
      sendHeaders(playlist);
      if (!playlist) {
        res.write(Buffer.concat(chunks));
        chunks.length = 0;
      }
    });

    proxyRes.on('end', () => {
      if (mode === 'sniff') {
        // Body shorter than the sniff window (error pages, tiny responses).
        const playlist = Buffer.concat(chunks).slice(0, 7).toString('latin1').startsWith('#EXTM3U');
        mode = playlist ? 'playlist' : 'binary';
        sendHeaders(playlist);
        if (!playlist) { res.write(Buffer.concat(chunks)); chunks.length = 0; }
      }
      if (mode === 'playlist') {
        res.end(rewritePlaylist(Buffer.concat(chunks).toString('utf8'), targetUrl, encodedHeaders));
        return;
      }
      res.end();
    });

    proxyRes.on('error', () => { if (!res.headersSent) { res.statusCode = 502; res.end('Bad gateway'); } });
  });

  proxyReq.on('error', (err) => {
    if (!res.headersSent) { res.statusCode = 502; res.end('Bad gateway: ' + err.message); }
  });
  proxyReq.end();
}

// ---- Downloads -------------------------------------------------------------
// Remux an HLS stream to a fragmented MP4 and pipe it straight to the browser.
// Nothing is written to disk: the server only has ~3 GB free, and a finished
// 1080p file would not fit. ffmpeg copies the streams (-c copy) so the cost is
// bandwidth, not CPU.
// Usage: /api/download/stream?u=<url>&h=<base64url headers>&n=<filename>

const MAX_ACTIVE_DOWNLOADS = 3;
let activeDownloads = 0;

function safeFilename(name, fallback) {
  const base = String(name || fallback || 'moovie-download')
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 90) || 'moovie-download';
  return base.toLowerCase().endsWith('.mp4') ? base : `${base}.mp4`;
}

function streamDownload(req, res) {
  const reqUrl = new URL(req.url, 'http://localhost');
  const target = reqUrl.searchParams.get('u');
  const encodedHeaders = reqUrl.searchParams.get('h') || '';
  const filename = safeFilename(reqUrl.searchParams.get('n'));

  let targetUrl;
  try { targetUrl = new URL(target); } catch { res.statusCode = 400; res.end('Bad stream url'); return; }
  if (!/^https?:$/.test(targetUrl.protocol) || isPrivateHost(targetUrl.hostname)) {
    res.statusCode = 403;
    res.end('Stream host not allowed');
    return;
  }

  if (activeDownloads >= MAX_ACTIVE_DOWNLOADS) {
    res.statusCode = 429;
    res.end('Too many downloads in progress');
    return;
  }

  // ffmpeg is pointed at this same server's /api/hls proxy rather than the
  // origin: the CDN only answers requests carrying the meowtv Referer/Origin,
  // and ffmpeg's HLS demuxer does not forward custom headers to every segment
  // request (they came back empty). The proxy adds them for every child request.
  const proxyPath = `${STREAM_PREFIX}?u=${encodeURIComponent(targetUrl.toString())}&h=${encodeURIComponent(encodedHeaders)}`;
  const inputUrl = `http://127.0.0.1:${PORT}${proxyPath}`;

  const buildArgs = (useAdtsFilter) => [
    '-hide_banner',
    '-loglevel', 'error',
    '-protocol_whitelist', 'http,https,tcp,tls,crypto,file',
    '-extension_picky', '0',
    '-allowed_extensions', 'ALL',
    '-i', inputUrl,
    '-c', 'copy',
    ...(useAdtsFilter ? ['-bsf:a', 'aac_adtstoasc'] : []),
    '-movflags', 'frag_keyframe+empty_moov+default_base_moof',
    '-f', 'mp4',
    'pipe:1',
  ];

  activeDownloads += 1;
  let settled = false;
  let bytesSent = 0;
  let child = null;
  let adtsFilter = true;
  let retried = false;

  const finish = () => {
    if (settled) return;
    settled = true;
    activeDownloads = Math.max(0, activeDownloads - 1);
  };

  res.statusCode = 200;
  res.setHeader('Content-Type', 'video/mp4');
  res.setHeader('Content-Disposition', `attachment; filename="${filename.replace(/"/g, '')}"`);
  res.setHeader('Cache-Control', 'no-store');
  res.on('drain', () => child?.stdout.resume());

  const start = () => {
    let stderrTail = '';
    try {
      child = spawn('ffmpeg', buildArgs(adtsFilter), { stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (error) {
      finish();
      res.statusCode = 500;
      res.end('ffmpeg unavailable: ' + error.message);
      return;
    }

    child.stdout.on('data', (chunk) => {
      bytesSent += chunk.length;
      if (!res.write(chunk)) child.stdout.pause();
    });

    child.stderr.on('data', (chunk) => {
      stderrTail = (stderrTail + chunk.toString()).slice(-4000);
    });

    child.on('error', (error) => {
      finish();
      if (!bytesSent) { res.statusCode = 500; res.end('ffmpeg failed: ' + error.message); }
      else res.destroy(error);
    });

    child.on('close', (code) => {
      // An AAC-only bitstream filter breaks streams with other audio codecs.
      // Nothing has been sent yet, so retry once without it.
      if (!bytesSent && !retried && /aac_adtstoasc|bitstream filter|not supported by the bitstream/i.test(stderrTail)) {
        retried = true;
        adtsFilter = false;
        start();
        return;
      }
      finish();
      if (!bytesSent) {
        res.statusCode = 502;
        res.end('Could not prepare the download. ' + stderrTail.split('\n').filter(Boolean).slice(-2).join(' '));
        return;
      }
      if (code !== 0) console.warn('download ffmpeg exited with ' + code + ': ' + stderrTail.slice(-300));
      res.end();
    });
  };

  start();

  const abort = () => {
    finish();
    if (child && !child.killed) child.kill('SIGKILL');
  };
  req.on('aborted', abort);
  res.on('close', abort);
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

  if (urlPath === STREAM_PREFIX) {
    proxyStream(req, res);
    return;
  }

  if (urlPath === '/api/download/stream') {
    streamDownload(req, res);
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