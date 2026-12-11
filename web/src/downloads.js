import { encodeMeowHeaders, fetchMeowStream } from './meowPlayer';
import { buildDirectDownloadUrl, resolveOmniSource } from './omniSave';

/**
 * Background download jobs for MeowTV sources.
 *
 * Jobs live in module scope, so they keep running while the player is closed or
 * the user browses elsewhere, and they always resolve the MeowTV stream for the
 * requested title — never the provider currently selected in the player.
 *
 * The preferred source is a signed single-file MP4 resolved through our server
 * (/api/omnisave/resolve), so the download is a plain byte copy through the
 * /api/download/mp4 passthrough. When a title has no direct MP4 the MeowTV HLS
 * source is used instead and the server stitches it into one MP4 on the fly.
 * Neither path writes to the server's disk. Where the File System Access API
 * exists (Chrome/Edge) the bytes go straight into the chosen file with live
 * progress; otherwise the browser's download manager takes over.
 */

const jobs = new Map();
const listeners = new Set();
let snapshot = [];

function notify() {
  snapshot = Array.from(jobs.values()).map((job) => ({ ...job }));
  listeners.forEach((listener) => listener());
}

export function subscribeDownloads(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getDownloadsSnapshot() {
  return snapshot;
}

export function downloadKey({ id, media_type, season, episode }) {
  return `${media_type || 'movie'}-${id}${media_type === 'tv' ? `-s${season}-e${episode}` : ''}`;
}

function setJob(key, patch) {
  const current = jobs.get(key);
  if (!current) return;
  jobs.set(key, { ...current, ...patch, updatedAt: Date.now() });
  notify();
}

function removeJob(key) {
  jobs.delete(key);
  notify();
}

export function cancelDownload(key) {
  const job = jobs.get(key);
  if (!job) return;
  job.controller?.abort();
  removeJob(key);
}

export function buildDownloadFilename(movie) {
  const base = movie?.title || movie?.name || `Title ${movie?.id ?? ''}`;
  const suffix = movie?.media_type === 'tv'
    ? ` - S${String(movie.season || 1).padStart(2, '0')}E${String(movie.episode || 1).padStart(2, '0')}`
    : '';
  const year = (movie?.release_date || movie?.first_air_date || '').slice(0, 4);
  return `${base}${year ? ` (${year})` : ''}${suffix}.mp4`;
}

/**
 * Start (or restart) a download. Call this directly from a click handler: the
 * file picker must be opened inside the user gesture.
 */
export async function startDownload(target) {
  const key = downloadKey(target);
  const existing = jobs.get(key);
  if (existing && ['preparing', 'downloading'].includes(existing.state)) return;

  const filename = buildDownloadFilename(target);
  const controller = new AbortController();

  jobs.set(key, {
    key,
    title: target.title || target.name || `Title ${target.id}`,
    filename,
    state: 'preparing',
    received: 0,
    error: '',
    controller,
  });
  notify();

  // Ask for the destination first, while the click is still a user gesture.
  let fileHandle = null;
  // The picker must be opened inside the user gesture, so it is called before
  // any await. If the API is missing or rejects for any reason other than an
  // explicit cancel, fall back to the browser's own download manager instead
  // of silently doing nothing.
  if (typeof window.showSaveFilePicker === 'function') {
    try {
      fileHandle = await window.showSaveFilePicker({
        suggestedName: filename,
        types: [{ description: 'MP4 video', accept: { 'video/mp4': ['.mp4'] } }],
      });
    } catch (error) {
      if (error?.name === 'AbortError') {
        jobs.delete(key);
        notify();
        return;
      }
      console.warn('download picker unavailable, falling back', error);
      fileHandle = null;
    }
  }

  // Preferred source: a signed single-file MP4, which needs no stitching.
  let url;
  try {
    const direct = await resolveOmniSource(target, target?.maxResolution);
    url = buildDirectDownloadUrl(direct, filename);
    setJob(key, { quality: direct.resolution ? `${direct.resolution}P` : '' });
  } catch (directError) {
    // Fall back to the HLS source, which the server stitches into one MP4.
    let stream;
    try {
      stream = await fetchMeowStream(
        { ...target, season: target.season, episode: target.episode }
      );
    } catch (error) {
      setJob(key, {
        state: 'failed',
        error: error?.message || directError?.message || 'Could not resolve the stream',
      });
      return;
    }
    url = `/api/download/stream?u=${encodeURIComponent(stream.url)}&h=${encodeMeowHeaders(stream.headers)}&n=${encodeURIComponent(filename)}`;
  }

  if (!fileHandle) {
    // No File System Access API: hand it to the browser's download manager.
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setJob(key, { state: 'handed-off' });
    window.setTimeout(() => removeJob(key), 6000);
    return;
  }

  try {
    const response = await fetch(url, { signal: controller.signal });
    if (!response.ok || !response.body) {
      const message = (await response.text().catch(() => '')).trim();
      throw new Error(message || `Download failed (${response.status})`);
    }
    const total = Number(response.headers.get('content-length') || 0);
    const writable = await fileHandle.createWritable();
    let received = 0;
    let lastPaint = 0;
    setJob(key, { state: 'downloading', received: 0, total });

    // Straight pipe instead of a read/write loop: the next chunk keeps coming
    // while the previous one is being written, so a slow disk never stalls the
    // network. The byte counter only taps the stream for progress.
    const counter = new TransformStream({
      transform(chunk, controller) {
        received += chunk.byteLength;
        const now = Date.now();
        if (now - lastPaint > 400) {
          lastPaint = now;
          setJob(key, {
            received,
            total,
            percent: total ? Math.min(99, Math.round((received / total) * 100)) : null,
          });
        }
        controller.enqueue(chunk);
      },
    });

    await response.body.pipeThrough(counter).pipeTo(writable);
    setJob(key, { state: 'done', received, percent: 100 });
    window.setTimeout(() => removeJob(key), 12000);
  } catch (error) {
    if (error?.name === 'AbortError') { removeJob(key); return; }
    setJob(key, { state: 'failed', error: error?.message || 'Download failed' });
  }
}
