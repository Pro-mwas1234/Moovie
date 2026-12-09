const MEOW_ORIGIN = '/api/meow';
const MEOW_REFERER = 'https://meowtv.ru/';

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

export async function fetchMeowStream(movie, provider = 'peak') {
  const mediaType = movie?.media_type === 'tv' ? 'tv' : 'movie';
  const id = Number(movie?.id);
  if (!Number.isFinite(id) || id <= 0) throw new Error('invalid title id');

  const ticket = await fetchMeowTicket();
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

  // Decode via meowtv's own WASM module (hosted locally from their chunks).
  const dynamicImport = new Function('p', 'return import(p)');
  const mod = await dynamicImport('/meow/s-core-BV-FBiej.js');
  const decode = mod.w || mod.V || mod.default;
  if (typeof decode !== 'function') throw new Error('meow decoder unavailable');
  const decoded = await decode(payload);
  if (!decoded?.url) throw new Error('meow returned no stream url');
  return { ...decoded, proxyUrl: meowProxiedUrl(decoded.url, decoded.headers) };
}