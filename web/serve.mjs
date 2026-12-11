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

// ---- OmniSave (direct MP4) --------------------------------------------------
// The public BFF behind videodownloader.site resolves a title to a signed MP4
// that its CDN serves as one file, so a download becomes a plain byte copy: no
// HLS stitching, no ffmpeg, no disk. The API only answers requests carrying the
// videodownloader.site Origin/Referer, which a browser cannot set, so lookups
// run here. A guest JWT is minted on the first call and re-issued on every
// response in the x-user header.

const OMNI_BASE = 'https://h5-api.aoneroom.com/wefeed-h5api-bff/';
const OMNI_ORIGIN = 'https://videodownloader.site';
const OMNI_MAX_AGE = 20 * 60 * 1000;
// Reuse the CDN connection across a download and the next one: a fresh TLS
// handshake for every 8 MB range request is pure latency on a slow link.
const cdnAgent = new https.Agent({ keepAlive: true, keepAliveMsecs: 30000, maxSockets: 16 });
let omniToken = null;
const omniCache = new Map();

function omniRequest(pathname, { body, query, attempt = 0 } = {}) {
  return new Promise((resolve, reject) => {
    let url;
    try {
      url = new URL(pathname + (query ? '?' + new URLSearchParams(query).toString() : ''), OMNI_BASE);
    } catch (error) {
      reject(error);
      return;
    }
    const payload = body ? Buffer.from(JSON.stringify(body)) : null;
    const headers = {
      accept: 'application/json',
      'content-type': 'application/json',
      'x-source': 'downloader',
      'x-request-lang': 'en',
      origin: OMNI_ORIGIN,
      referer: OMNI_ORIGIN + '/',
      'user-agent': FALLBACK_UA,
    };
    if (payload) headers['content-length'] = String(payload.length);
    if (omniToken) headers.authorization = 'Bearer ' + omniToken;

    const upstream = https.request({
      agent: cdnAgent,
      hostname: url.hostname,
      port: url.port || 443,
      path: url.pathname + url.search,
      method: payload ? 'POST' : 'GET',
      headers,
    }, (upstreamRes) => {
      const user = upstreamRes.headers['x-user'];
      if (user) {
        try {
          const token = JSON.parse(user).token;
          if (token) omniToken = token;
        } catch {}
      }
      const chunks = [];
      upstreamRes.on('data', (chunk) => chunks.push(chunk));
      upstreamRes.on('end', () => {
        const status = upstreamRes.statusCode || 500;
        if (status >= 400) {
          // The BFF rate-limits bursts of lookups; one short retry is enough to
          // turn a spurious 429 into a hit instead of a failed download.
          if ((status === 429 || status >= 500) && attempt < 1) {
            setTimeout(() => {
              omniRequest(pathname, { body, query, attempt: attempt + 1 }).then(resolve, reject);
            }, 900);
            return;
          }
          reject(new Error('OmniSave API ' + status));
          return;
        }
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
        } catch {
          reject(new Error('OmniSave returned non-JSON'));
        }
      });
    });
    upstream.setTimeout(20000, () => upstream.destroy(new Error('OmniSave timed out')));
    upstream.on('error', reject);
    if (payload) upstream.write(payload);
    upstream.end();
  });
}

async function omniTokenReady() {
  if (omniToken) return;
  // Anonymous suggest call: the response header above carries the guest JWT.
  await omniRequest('subject/search-suggest', { body: { keyword: 'a', perPage: 5 } });
  if (!omniToken) throw new Error('OmniSave token unavailable');
}

function normalizeTitle(value) {
  return String(value || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

// Only titles that actually overlap are candidates: a wrong film is worse than
// no download at all, since the caller falls back to the HLS path.
function rankOmniItems(items, { title, isTv, year }) {
  const wanted = normalizeTitle(title);
  if (!wanted) return [];
  const scored = [];
  for (const item of items || []) {
    if (!item || !item.hasResource || !item.detailPath) continue;
    const found = normalizeTitle(item.title);
    let titleScore = 0;
    if (found === wanted) titleScore = 60;
    else if (found.startsWith(wanted + ' ') || wanted.startsWith(found + ' ')) titleScore = 35;
    else if (found.includes(wanted) || wanted.includes(found)) titleScore = 20;
    if (!titleScore) continue;
    let score = titleScore;
    if (year && String(item.releaseDate || '').slice(0, 4) === String(year)) score += 25;
    const itemIsMovie = item.subjectType === 1;
    if (isTv ? !itemIsMovie : itemIsMovie) score += 20;
    scored.push({ item, score });
  }
  return scored.sort((a, b) => b.score - a.score).map((entry) => entry.item);
}

// 4K on these sources means 8+ GB files that take an hour to pull, so the best
// tier up to the cap wins; a title that only offers above the cap still
// downloads at its lowest tier rather than failing.
const MAX_OMNI_RESOLUTION = 1080;

function bestOmniStream(streams, maxResolution = MAX_OMNI_RESOLUTION) {
  const usable = [];
  for (const stream of streams || []) {
    if (!stream || stream.vipLocked || !stream.url) continue;
    usable.push({
      url: stream.url,
      resolution: Number.parseInt(stream.resolutions || stream.resolution || 0, 10) || 0,
      format: stream.format || 'MP4',
      size: stream.size || null,
    });
  }
  const withinCap = usable.filter((stream) => stream.resolution > 0 && stream.resolution <= maxResolution);
  const pool = withinCap.length ? withinCap : usable;
  return pool.sort((a, b) => a.resolution - b.resolution).at(-1) || null;
}

async function resolveOmniTitle({ title, isTv, year, season, episode, maxResolution }) {
  await omniTokenReady();
  const search = await omniRequest('subject/search', {
    body: { keyword: title, page: 1, perPage: 20, subjectType: 0 },
  });
  const candidates = rankOmniItems(search && search.data && search.data.items, { title, isTv, year });

  for (const candidate of candidates.slice(0, 5)) {
    const query = {
      subjectId: String(candidate.subjectId),
      se: String(season || 0),
      ep: String(episode || 0),
      'supportCodecs[h264]': '1',
    };
    // subject/play hands out every tier for free; the VIP gate sits on
    // subject/download, which is only tried as a fallback.
    try {
      const play = await omniRequest('subject/play', { query });
      const stream = bestOmniStream(play && play.data && play.data.streams, maxResolution);
      if (stream) return stream;
    } catch {}
    try {
      const download = await omniRequest('subject/download', {
        query: { ...query, detailPath: candidate.detailPath },
      });
      const stream = bestOmniStream(download && download.data && download.data.downloads, maxResolution);
      if (stream) return stream;
    } catch {}
  }
  return null;
}

function sendJson(res, status, payload) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(payload));
}

// Usage: /api/omnisave/resolve?t=<title>&k=movie|tv&y=<year>&s=<season>&e=<episode>
function omniResolve(req, res) {
  const reqUrl = new URL(req.url, 'http://localhost');
  const title = (reqUrl.searchParams.get('t') || '').trim();
  if (!title) {
    sendJson(res, 400, { ok: false, error: 'Missing title' });
    return;
  }
  const isTv = reqUrl.searchParams.get('k') === 'tv';
  const season = Number.parseInt(reqUrl.searchParams.get('s') || '0', 10) || 0;
  const episode = Number.parseInt(reqUrl.searchParams.get('e') || '0', 10) || 0;
  const year = (reqUrl.searchParams.get('y') || '').slice(0, 4);
  const requestedMax = Number.parseInt(reqUrl.searchParams.get('max') || '', 10);
  const maxResolution = Number.isFinite(requestedMax) && requestedMax >= 144
    ? Math.min(requestedMax, 2160)
    : MAX_OMNI_RESOLUTION;
  const cacheKey = [isTv ? 'tv' : 'movie', normalizeTitle(title), year, season, episode, maxResolution].join(':');

  const cached = omniCache.get(cacheKey);
  if (cached && Date.now() - cached.at < OMNI_MAX_AGE) {
    sendJson(res, 200, { ok: true, ...cached.stream });
    return;
  }

  resolveOmniTitle({ title, isTv, year, season, episode, maxResolution })
    .then((stream) => {
      if (!stream) {
        sendJson(res, 404, { ok: false, error: 'No direct MP4 for this title' });
        return;
      }
      omniCache.set(cacheKey, { at: Date.now(), stream });
      sendJson(res, 200, { ok: true, ...stream });
    })
    .catch((error) => sendJson(res, 502, { ok: false, error: (error && error.message) || 'Lookup failed' }));
}

// Byte-for-byte passthrough of a signed MP4. The CDN answers Range requests, so
// Content-Length gives the UI real progress and a dropped download can resume.
// Usage: /api/download/mp4?u=<url>&n=<filename>
function proxyDirectMp4(req, res) {
  const reqUrl = new URL(req.url, 'http://localhost');
  // Without `n` this is a playback passthrough (no attachment header).
  const filenameParam = reqUrl.searchParams.get('n');
  let targetUrl;
  try {
    targetUrl = new URL(reqUrl.searchParams.get('u'));
  } catch {
    res.statusCode = 400;
    res.end('Bad stream url');
    return;
  }
  if (targetUrl.protocol !== 'https:' || isPrivateHost(targetUrl.hostname)) {
    res.statusCode = 403;
    res.end('Stream host not allowed');
    return;
  }
  const filename = safeFilename(filenameParam);
  const headers = {
    'user-agent': FALLBACK_UA,
    accept: '*/*',
    referer: OMNI_ORIGIN + '/',
    origin: OMNI_ORIGIN,
  };
  if (req.headers.range) headers.range = req.headers.range;

  const upstream = https.request({
    agent: cdnAgent,
    hostname: targetUrl.hostname,
    port: targetUrl.port || 443,
    path: targetUrl.pathname + targetUrl.search,
    method: 'GET',
    headers,
  }, (upstreamRes) => {
    const status = upstreamRes.statusCode || 502;
    if (status >= 400) {
      upstreamRes.resume();
      res.statusCode = status >= 500 || status === 429 ? 502 : status;
      res.end('Upstream rejected the download (' + status + ')');
      return;
    }
    res.statusCode = status === 206 ? 206 : 200;
    res.socket?.setNoDelay(true);
    res.setHeader('Content-Type', 'video/mp4');
    if (filenameParam) {
      res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`);
    }
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Cache-Control', 'no-store');
    if (upstreamRes.headers['content-length']) res.setHeader('Content-Length', upstreamRes.headers['content-length']);
    if (upstreamRes.headers['content-range']) res.setHeader('Content-Range', upstreamRes.headers['content-range']);
    res.on('drain', () => upstreamRes.resume());
    upstreamRes.on('data', (chunk) => { if (!res.write(chunk)) upstreamRes.pause(); });
    upstreamRes.on('end', () => res.end());
    upstreamRes.on('error', () => res.destroy());
  });
  upstream.setTimeout(30000, () => upstream.destroy(new Error('CDN timed out')));
  upstream.on('error', (error) => {
    if (!res.headersSent) {
      res.statusCode = 502;
      res.end('Bad gateway: ' + error.message);
    } else {
      res.destroy();
    }
  });
  res.on('close', () => upstream.destroy());
  upstream.end();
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
  res.socket?.setNoDelay(true);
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

  if (urlPath === '/api/omnisave/resolve') {
    omniResolve(req, res);
    return;
  }

  if (urlPath === '/api/download/mp4' || urlPath === '/api/play/mp4') {
    proxyDirectMp4(req, res);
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