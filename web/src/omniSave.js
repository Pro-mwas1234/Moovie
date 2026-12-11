/**
 * Direct-MP4 source for downloads (OmniSave BFF behind videodownloader.site).
 *
 * The API only answers requests carrying its own Origin/Referer, which a browser
 * cannot set, so the lookup runs on our server (/api/omnisave/resolve) and this
 * module just asks it for a title. The result is a signed MP4 the CDN serves as
 * one file, so a download is a plain byte copy — no HLS stitching involved —
 * and the player can use it directly instead of an HLS manifest.
 */

export async function resolveOmniSource(target, maxResolution) {
  const title = String(target?.title || target?.name || '').trim();
  if (!title) throw new Error('Missing title');

  const isTv = target?.media_type === 'tv' && Boolean(target?.season);
  const params = new URLSearchParams({ t: title, k: isTv ? 'tv' : 'movie' });
  const cap = Number(maxResolution);
  if (Number.isFinite(cap) && cap >= 144) params.set('max', String(Math.floor(cap)));
  const year = (target?.release_date || target?.first_air_date || '').slice(0, 4);
  if (year) params.set('y', year);
  if (isTv) {
    params.set('s', String(target.season));
    params.set('e', String(target.episode || 1));
  }

  const response = await fetch(`/api/omnisave/resolve?${params.toString()}`);
  const data = await response.json().catch(() => null);
  if (!response.ok || !data?.ok || !data?.url) {
    throw new Error(data?.error || `No direct MP4 for this title (${response.status})`);
  }
  return data; // { url, resolution, format, size }
}

export function buildDirectDownloadUrl(source, filename) {
  return `/api/download/mp4?u=${encodeURIComponent(source.url)}&n=${encodeURIComponent(filename)}`;
}

/** Same-origin URL the <video> element can play (inline, Range-capable). */
export function buildPlaybackUrl(source) {
  return `/api/play/mp4?u=${encodeURIComponent(source.url)}`;
}
