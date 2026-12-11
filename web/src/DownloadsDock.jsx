import { useSyncExternalStore } from 'react';
import { AlertTriangle, CheckCircle2, Download, LoaderCircle, X } from 'lucide-react';
import { cancelDownload, getDownloadsSnapshot, subscribeDownloads } from './downloads';
import './downloads.css';

export function useDownloads() {
  return useSyncExternalStore(subscribeDownloads, getDownloadsSnapshot, getDownloadsSnapshot);
}

function jobLabel(job) {
  switch (job.state) {
    case 'preparing': return 'Preparing stream…';
    case 'downloading':
      return job.percent != null ? `${job.percent}%` : 'Downloading…';
    case 'done': return 'Saved';
    case 'failed': return job.error || 'Download failed';
    case 'handed-off': return 'Sent to browser downloads';
    default: return 'Queued';
  }
}

/**
 * Small always-available panel for downloads that are still running while the
 * player is closed — the job itself is owned by downloads.js, not the player.
 */
export default function DownloadsDock({ hidden = false }) {
  const jobs = useDownloads();
  const active = jobs.filter((job) => job.state !== 'handed-off');
  if (hidden || active.length === 0) return null;

  return (
    <aside className="dl-dock" aria-live="polite" aria-label="Downloads">
      <header className="dl-dock-head">
        <Download size={13} />
        <strong>Downloads</strong>
        <span>{active.length}</span>
      </header>
      <ul className="dl-list">
        {active.map((job) => (
          <li key={job.key} className={`dl-item dl-${job.state}`}>
            <div className="dl-item-top">
              <span className="dl-title" title={job.filename}>{job.title}</span>
              {job.quality && job.state !== 'failed' ? <span className="dl-quality">{job.quality}</span> : null}
              {job.state !== 'done' && (
                <button type="button" onClick={() => cancelDownload(job.key)} aria-label={`Cancel ${job.title} download`}>
                  <X size={13} />
                </button>
              )}
            </div>
            <div className="dl-item-state">
              {job.state === 'failed' ? <AlertTriangle size={12} /> : null}
              {job.state === 'done' ? <CheckCircle2 size={12} /> : null}
              {['preparing', 'downloading'].includes(job.state) ? <LoaderCircle size={12} className="dl-spin" /> : null}
              <span>{jobLabel(job)}</span>
            </div>
            {job.state === 'downloading' && (
              job.percent != null
                ? <div className="dl-bar"><span style={{ width: `${job.percent}%` }} /></div>
                : <div className="dl-bar is-indeterminate"><span /></div>
            )}
          </li>
        ))}
      </ul>
    </aside>
  );
}
