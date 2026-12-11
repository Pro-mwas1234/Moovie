const MEOW_ORIGIN = '/api/meow';
const MEOW_REFERER = 'https://meowtv.ru/';

// MeowTV's stream endpoints take a provider id, tried in the same order their
// own player uses. Some providers intermittently answer with challenge HTML or
// PNG placeholders while still returning 200, so a stream is only accepted once
// its playlist/segment body looks like real media rather than a block page.
// (The "hindi"/"english" providers are deliberately omitted: they currently
// return a fixed placeholder stream for every title, which must never be saved
// as a download.)
const PROVIDER_ORDER = ['peak', 'dcloud', 'acme', 'tik'];

export function encodeMeowHeaders(headers) {
  try {
    const bytes = new TextEncoder().encode(JSON.stringify(headers || {}));
    let binary = '';
    bytes.forEach((byte) => { binary += String.fromCharCode(byte); });
    return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  } catch {
    return '';
  }
}

// Media hosts reject foreign Referer/Origin headers, which browsers refuse to
// set from JS. Route playback through the same-origin proxy that adds them.
export function meowProxiedUrl(url, headers) {
  if (!url) return '';
  return `/api/hls?u=${encodeURIComponent(url)}&h=${encodeMeowHeaders(headers)}`;
}

export async function fetchMeowTicket() {
  const res = await fetch(`${MEOW_ORIGIN}/streams/ticket`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Referer: MEOW_REFERER, Origin: 'https://meowtv.ru' },
    body: JSON.stringify({}),
  });
  if (!res.ok) throw new Error(`meow ticket failed (${res.status})`);
  const data = await res.json();
  if (!data?.ticket) throw new Error('meow ticket missing');
  return data.ticket;
}

async function decodeStream(payload) {
  // Decode via meowtv's own WASM module (hosted locally from their chunks).
  const dynamicImport = new Function('p', 'return import(p)');
  const mod = await dynamicImport('/meow/s-core-BV-FBiej.js');
  const decode = mod.w || mod.V || mod.default;
  if (typeof decode !== 'function') throw new Error('meow decoder unavailable');
  const decoded = await decode(payload);
  if (!decoded?.url) throw new Error('meow returned no stream url');
  return decoded;
}

// Reads the first bytes of a proxied resource without downloading all of it.
async function readHead(url, byteLimit) {
  const controller = new AbortController();
  const res = await fetch(url, { signal: controller.signal, cache: 'no-store' });
  if (!res.ok || !res.body) { controller.abort(); return null; }
  const reader = res.body.getReader();
  const chunks = [];
  let length = 0;
  try {
    while (length < byteLimit) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      length += value.byteLength;
      // A playlist is small, so anything that starts with a bracket but keeps
      // streaming is binary; enough has been seen by the first chunk.
      if (chunks.length && value.byteLength > byteLimit) break;
    }
  } finally {
    controller.abort();
  }
  const out = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) { out.set(chunk, offset); offset += chunk.byteLength; }
  return out;
}

function looksLikePlaylist(bytes) {
  return bytes && bytes[0] === 0x23 && bytes[1] === 0x45; // '#E'
}

// Blocked CDNs answer with HTML challenge pages or a PNG placeholder while
// still using 200, so those two shapes are rejected. Everything else is trusted
// as media (TS, fMP4, WebM, AAC, encryption, …) to avoid false negatives.
function looksBlocked(bytes) {
  if (!bytes || bytes.length === 0) return true;
  if (bytes[0] === 0x3c) return true; // '<' HTML/XML
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return true; // PNG
  return false;
}

/**
 * Confirms the proxied stream resolves to real video. MeowTV CDNs answer
 * blocked requests with a 200 HTML/PNG body, so the status code is not enough;
 * the playlist and its first segment are followed and checked for a media
 * container signature.
 */
async function streamIsPlayable(proxyUrl) {
  let url = proxyUrl;
  try {
    for (let depth = 0; depth < 4; depth += 1) {
      const bytes = await readHead(url, 4096);
      if (!bytes || bytes.length === 0) return false;
      if (!looksLikePlaylist(bytes)) return !looksBlocked(bytes);
      const text = new TextDecoder().decode(bytes);
      const next = text.split(/\r?\n/).map((line) => line.trim()).find((line) => line && !line.startsWith('#'));
      if (!next) return false;
      url = next;
    }
    return false;
  } catch {
    return false;
  }
}

async function resolveWithProvider(ticket, movie, provider) {
  const mediaType = movie?.media_type === 'tv' ? 'tv' : 'movie';
  const id = Number(movie?.id);
  let path;
  if (mediaType === 'tv') {
    const season = Math.max(1, Math.floor(Number(movie?.season) || 1));
    const episode = Math.max(1, Math.floor(Number(movie?.episode) || 1));
    path = `/streams/tv/${id}/${season}/${episode}?s=${encodeURIComponent(provider)}`;
  } else {
    path = `/streams/movie/${id}?s=${encodeURIComponent(provider)}`;
  }

  const res = await fetch(`${MEOW_ORIGIN}${path}`, {
    headers: { 'x-stream-ticket': ticket, Referer: MEOW_REFERER, Origin: 'https://meowtv.ru' },
  });
  if (!res.ok) throw new Error(`meow stream failed (${res.status})`);
  const payload = await res.json();
  if (payload?.error) throw new Error(payload.error);
  return decodeStream(payload);
}

/**
 * Resolves a MeowTV stream. When no provider is given (or "auto"), providers
 * are tried in order and the first one that yields real media is returned.
 * A specific provider can still be forced by passing its id.
 */
export async function fetchMeowStream(movie, provider = 'auto') {
  const mediaType = movie?.media_type === 'tv' ? 'tv' : 'movie';
  const id = Number(movie?.id);
  if (!Number.isFinite(id) || id <= 0) throw new Error('invalid title id');

  const candidates = provider && provider !== 'auto'
    ? [provider, ...PROVIDER_ORDER.filter((item) => item !== provider)]
    : PROVIDER_ORDER;

  let lastError = null;
  let sawUnverified = false;
  for (const candidate of candidates) {
    let decoded;
    try {
      // MeowTV issues a fresh ticket per stream request, so mirror that.
      const ticket = await fetchMeowTicket();
      decoded = await resolveWithProvider(ticket, { ...movie, media_type: mediaType }, candidate);
    } catch (error) {
      lastError = error;
      continue;
    }
    const proxyUrl = meowProxiedUrl(decoded.url, decoded.headers);
    if (await streamIsPlayable(proxyUrl)) {
      return { ...decoded, provider: candidate, proxyUrl };
    }
    sawUnverified = true;
  }

  // Nothing validated. Handing back an unvalidated URL (often the decoder's
  // decoy.invalid placeholder) only produces a black player with no message, so
  // fail loudly instead — the callers surface this text to the user.
  if (sawUnverified) {
    throw new Error('MeowTV returned a block page instead of a stream for this title.');
  }
  if (lastError) throw lastError;
  throw new Error('MeowTV has no playable stream for this title right now.');
}