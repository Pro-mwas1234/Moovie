import { useCallback, useEffect, useRef, useState } from 'react';
import Hls from 'hls.js';
import {
  AlertTriangle, ChevronLeft, LoaderCircle, Maximize, Minimize, Pause, PictureInPicture2,
  Play, RotateCcw, Settings, SkipBack, SkipForward, Volume1, Volume2, VolumeX,
} from 'lucide-react';
import './meowVideoPlayer.css';

const HIDE_DELAY = 2600;
const RATES = [0.5, 0.75, 1, 1.25, 1.5, 2];

function formatTime(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const total = Math.floor(seconds);
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  return hrs > 0
    ? `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
    : `${mins}:${String(secs).padStart(2, '0')}`;
}

function levelLabel(level) {
  if (level.height) return `${level.height}p`;
  return `${Math.round(level.bitrate / 1000)} kbps`;
}

/**
 * MeowTV-style player chrome for the decoded HLS stream.
 *
 * hls.js itself is attached by App (it owns the stream fetch/decoding), so this
 * component only drives the <video> element through the shared ref and reads
 * quality levels from the Hls instance it is given.
 */
export default function MeowPlayer({
  videoRef,
  nativeSrc,
  hls,
  title,
  subtitle,
  loading = false,
  error = '',
  onClose,
}) {
  const rootRef = useRef(null);
  const barRef = useRef(null);
  const hideTimerRef = useRef(0);
  const lastClickRef = useRef(0);

  const [playing, setPlaying] = useState(false);
  const [ended, setEnded] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [bufferedEnd, setBufferedEnd] = useState(0);
  const [volume, setVolume] = useState(1);
  const [muted, setMuted] = useState(false);
  const [rate, setRate] = useState(1);
  const [levels, setLevels] = useState([]);
  const [activeLevel, setActiveLevel] = useState(-1);
  const [menu, setMenu] = useState(null);
  const [visible, setVisible] = useState(true);
  const [waiting, setWaiting] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [scrubTime, setScrubTime] = useState(null);
  const [hoverTime, setHoverTime] = useState(null);

  const controlsLocked = menu !== null || scrubTime !== null;

  const pokeControls = useCallback(() => {
    setVisible(true);
    window.clearTimeout(hideTimerRef.current);
    if (!playing || controlsLocked) return;
    hideTimerRef.current = window.setTimeout(() => setVisible(false), HIDE_DELAY);
  }, [playing, controlsLocked]);

  useEffect(() => {
    pokeControls();
    return () => window.clearTimeout(hideTimerRef.current);
  }, [pokeControls]);

  useEffect(() => {
    const onFullscreenChange = () => setIsFullscreen(document.fullscreenElement === rootRef.current);
    document.addEventListener('fullscreenchange', onFullscreenChange);
    return () => document.removeEventListener('fullscreenchange', onFullscreenChange);
  }, []);

  // Quality ladder comes from the live hls.js instance (App attaches it).
  useEffect(() => {
    if (!hls) return undefined;
    const sync = () => {
      setLevels(Array.isArray(hls.levels) ? hls.levels : []);
      setActiveLevel(hls.autoLevelEnabled ? -1 : hls.currentLevel);
    };
    sync();
    const events = [Hls.Events.MANIFEST_PARSED, Hls.Events.LEVEL_SWITCHED, Hls.Events.LEVELS_UPDATED];
    events.forEach((event) => hls.on(event, sync));
    return () => events.forEach((event) => hls.off(event, sync));
  }, [hls]);

  const togglePlay = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused || video.ended) {
      if (video.ended) video.currentTime = 0;
      video.play().catch(() => {});
    } else {
      video.pause();
    }
    pokeControls();
  }, [pokeControls, videoRef]);

  const skipBy = useCallback((delta) => {
    const video = videoRef.current;
    if (!video) return;
    const next = Math.min(Math.max((video.currentTime || 0) + delta, 0), video.duration || Infinity);
    video.currentTime = next;
    setCurrentTime(next);
    pokeControls();
  }, [pokeControls, videoRef]);

  const applyVolume = useCallback((value) => {
    const video = videoRef.current;
    if (!video) return;
    const next = Math.min(1, Math.max(0, value));
    video.volume = next;
    video.muted = next === 0;
    setVolume(next);
    setMuted(next === 0);
    pokeControls();
  }, [pokeControls, videoRef]);

  const toggleMute = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    const nextMuted = !video.muted;
    video.muted = nextMuted;
    if (!nextMuted && video.volume === 0) video.volume = 0.6;
    setMuted(nextMuted);
    pokeControls();
  }, [pokeControls, videoRef]);

  // A double click fires two clicks first; swallow the second so the tap that
  // means "fullscreen" does not also toggle playback twice.
  const handleVideoClick = useCallback(() => {
    const now = Date.now();
    if (now - lastClickRef.current < 280) {
      lastClickRef.current = 0;
      return;
    }
    lastClickRef.current = now;
    togglePlay();
  }, [togglePlay]);

  const toggleFullscreen = useCallback(() => {
    if (document.fullscreenElement) {
      document.exitFullscreen?.().catch(() => {});
    } else {
      rootRef.current?.requestFullscreen?.().catch(() => {});
    }
    pokeControls();
  }, [pokeControls]);

  const togglePip = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    if (document.pictureInPictureElement) document.exitPictureInPicture?.().catch(() => {});
    else video.requestPictureInPicture?.().catch(() => {});
  }, [videoRef]);

  const changeRate = useCallback((value) => {
    const video = videoRef.current;
    if (!video) return;
    video.playbackRate = value;
    setRate(value);
  }, [videoRef]);

  const changeLevel = useCallback((index) => {
    if (!hls) return;
    hls.currentLevel = index; // -1 restores auto
    setActiveLevel(index);
    setMenu(null);
  }, [hls]);

  const seekToRatio = useCallback((ratio) => {
    const video = videoRef.current;
    if (!video || !duration) return;
    const next = Math.min(Math.max(ratio, 0), 1) * duration;
    video.currentTime = next;
    setCurrentTime(next);
  }, [duration, videoRef]);

  const ratioFromPointer = (event) => {
    const rect = barRef.current?.getBoundingClientRect();
    if (!rect || !rect.width) return 0;
    return Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
  };

  const handleBarPointerDown = (event) => {
    if (!duration) return;
    barRef.current?.setPointerCapture?.(event.pointerId);
    const ratio = ratioFromPointer(event);
    setScrubTime(ratio * duration);
    seekToRatio(ratio);
    setVisible(true);
  };

  const handleBarPointerMove = (event) => {
    if (!duration) return;
    const ratio = ratioFromPointer(event);
    setHoverTime(ratio * duration);
    if (scrubTime === null) return;
    setScrubTime(ratio * duration);
    seekToRatio(ratio);
  };

  const endScrub = (event) => {
    barRef.current?.releasePointerCapture?.(event.pointerId);
    setScrubTime(null);
    pokeControls();
  };

  const handleBarKeyDown = (event) => {
    if (!duration) return;
    const step = event.shiftKey ? 30 : 10;
    if (event.key === 'ArrowRight') { event.preventDefault(); skipBy(step); }
    else if (event.key === 'ArrowLeft') { event.preventDefault(); skipBy(-step); }
    else if (event.key === 'Home') { event.preventDefault(); seekToRatio(0); }
    else if (event.key === 'End') { event.preventDefault(); seekToRatio(1); }
  };

  // Playback shortcuts, scoped to the player and ignored while typing.
  useEffect(() => {
    function onKeyDown(event) {
      const target = event.target;
      if (target instanceof HTMLElement
        && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const key = event.key.toLowerCase();
      if (key === ' ' || key === 'k') { event.preventDefault(); togglePlay(); }
      else if (key === 'j') { event.preventDefault(); skipBy(-10); }
      else if (key === 'l') { event.preventDefault(); skipBy(10); }
      else if (event.key === 'ArrowRight') { event.preventDefault(); skipBy(10); }
      else if (event.key === 'ArrowLeft') { event.preventDefault(); skipBy(-10); }
      else if (event.key === 'ArrowUp') {
        event.preventDefault();
        applyVolume((videoRef.current?.volume ?? 0) + 0.1);
      } else if (event.key === 'ArrowDown') {
        event.preventDefault();
        applyVolume((videoRef.current?.volume ?? 0) - 0.1);
      } else if (key === 'm') { event.preventDefault(); toggleMute(); }
      else if (key === 'c') { event.preventDefault(); toggleFullscreen(); }
      else pokeControls();
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [applyVolume, pokeControls, skipBy, toggleFullscreen, toggleMute, togglePlay, videoRef]);

  const progressRatio = duration ? Math.min(1, Math.max(0, (scrubTime ?? currentTime) / duration)) : 0;
  const bufferedRatio = duration ? Math.min(1, Math.max(0, bufferedEnd / duration)) : 0;
  const tipTime = hoverTime ?? scrubTime;
  const tipRatio = duration && tipTime !== null ? Math.min(1, Math.max(0, tipTime / duration)) : null;
  const VolumeIcon = muted || volume === 0 ? VolumeX : volume < 0.5 ? Volume1 : Volume2;

  return (
    <div
      ref={rootRef}
      className={`mp${visible || !playing ? ' mp-controls-visible' : ''}${scrubTime !== null ? ' mp-scrubbing' : ''}`}
      onPointerMove={pokeControls}
      onPointerDown={pokeControls}
      data-fullscreen={isFullscreen ? 'true' : undefined}
    >
      <video
        ref={videoRef}
        className="mp-video"
        src={nativeSrc || undefined}
        autoPlay
        playsInline
        preload="auto"
        onClick={handleVideoClick}
        onDoubleClick={toggleFullscreen}
        onPlay={() => { setPlaying(true); setEnded(false); setWaiting(false); }}
        onPause={() => { setPlaying(false); setVisible(true); }}
        onEnded={() => { setPlaying(false); setEnded(true); setVisible(true); }}
        onWaiting={() => setWaiting(true)}
        onPlaying={() => setWaiting(false)}
        onCanPlay={() => setWaiting(false)}
        onDurationChange={(event) => setDuration(event.currentTarget.duration || 0)}
        onTimeUpdate={(event) => {
          const video = event.currentTarget;
          setCurrentTime(video.currentTime || 0);
          if (!video.duration) return;
          let end = 0;
          for (let i = 0; i < video.buffered.length; i += 1) {
            if (video.buffered.start(i) <= video.currentTime) end = Math.max(end, video.buffered.end(i));
          }
          setBufferedEnd(end);
        }}
        onVolumeChange={(event) => {
          setVolume(event.currentTarget.volume);
          setMuted(event.currentTarget.muted);
        }}
        onRateChange={(event) => setRate(event.currentTarget.playbackRate)}
      />

      <div className="mp-scrim" aria-hidden="true" />

      <div className="mp-top">
        {onClose && (
          <button type="button" className="mp-icon-btn mp-back" onClick={onClose} aria-label="Close player">
            <ChevronLeft size={22} />
          </button>
        )}
        <div className="mp-titles">
          <strong>{title}</strong>
          {subtitle ? <span>{subtitle}</span> : null}
        </div>
      </div>

      {loading && (
        <div className="mp-center" role="status">
          <LoaderCircle size={34} className="mp-spin" />
          <span>Loading stream…</span>
        </div>
      )}

      {!loading && error && (
        <div className="mp-center mp-failure" role="alert">
          <AlertTriangle size={30} />
          <strong>Playback failed</strong>
          <span>{error}</span>
        </div>
      )}

      {!loading && !error && waiting && (
        <div className="mp-center" role="status"><LoaderCircle size={34} className="mp-spin" /></div>
      )}

      {!loading && !error && !playing && !waiting && !controlsLocked && (
        <button type="button" className="mp-big-play" onClick={togglePlay} aria-label={ended ? 'Replay' : 'Play'}>
          {ended ? <RotateCcw size={30} /> : <Play size={30} fill="currentColor" />}
        </button>
      )}

      <div className="mp-bottom">
        <div
          ref={barRef}
          className="mp-progress"
          role="slider"
          tabIndex={0}
          aria-label="Seek"
          aria-valuemin={0}
          aria-valuemax={Math.round(duration)}
          aria-valuenow={Math.round(scrubTime ?? currentTime)}
          aria-valuetext={`${formatTime(scrubTime ?? currentTime)} of ${formatTime(duration)}`}
          onPointerDown={handleBarPointerDown}
          onPointerMove={handleBarPointerMove}
          onPointerUp={endScrub}
          onPointerCancel={endScrub}
          onPointerLeave={() => setHoverTime(null)}
          onKeyDown={handleBarKeyDown}
        >
          <div className="mp-progress-track">
            <div className="mp-progress-buffered" style={{ width: `${bufferedRatio * 100}%` }} />
            <div className="mp-progress-played" style={{ width: `${progressRatio * 100}%` }}>
              <span className="mp-progress-knob" />
            </div>
          </div>
          {tipRatio !== null && (
            <span className="mp-progress-tip" style={{ left: `${tipRatio * 100}%` }}>{formatTime(tipTime)}</span>
          )}
        </div>

        <div className="mp-row">
          <button type="button" className="mp-icon-btn mp-primary" onClick={togglePlay} aria-label={playing ? 'Pause' : 'Play'}>
            {playing ? <Pause size={21} fill="currentColor" /> : <Play size={21} fill="currentColor" />}
          </button>
          <button type="button" className="mp-icon-btn" onClick={() => skipBy(-10)} aria-label="Back 10 seconds">
            <SkipBack size={19} />
          </button>
          <button type="button" className="mp-icon-btn" onClick={() => skipBy(10)} aria-label="Forward 10 seconds">
            <SkipForward size={19} />
          </button>

          <div className="mp-volume">
            <button type="button" className="mp-icon-btn" onClick={toggleMute} aria-label={muted ? 'Unmute' : 'Mute'}>
              <VolumeIcon size={20} />
            </button>
            <input
              className="mp-volume-slider"
              type="range"
              min="0"
              max="1"
              step="0.05"
              value={muted ? 0 : volume}
              aria-label="Volume"
              onChange={(event) => applyVolume(Number(event.target.value))}
            />
          </div>

          <span className="mp-time">
            {formatTime(scrubTime ?? currentTime)}
            <em> / {formatTime(duration)}</em>
          </span>

          <div className="mp-spacer" />

          <div className="mp-menu-wrap">
            <button
              type="button"
              className={`mp-icon-btn${menu === 'settings' ? ' is-active' : ''}`}
              onClick={() => setMenu(menu === 'settings' ? null : 'settings')}
              aria-label="Playback settings"
              aria-expanded={menu === 'settings'}
            >
              <Settings size={19} />
            </button>
            {menu === 'settings' && (
              <div className="mp-menu" role="dialog" aria-label="Playback settings">
                <div className="mp-menu-group">
                  <span className="mp-menu-title">Quality</span>
                  <button type="button" className={activeLevel === -1 ? 'is-selected' : ''} onClick={() => changeLevel(-1)}>
                    Auto
                  </button>
                  {levels.map((level, index) => (
                    <button
                      key={`${levelLabel(level)}-${index}`}
                      type="button"
                      className={activeLevel === index ? 'is-selected' : ''}
                      onClick={() => changeLevel(index)}
                    >
                      {levelLabel(level)}
                    </button>
                  ))}
                </div>
                <div className="mp-menu-group">
                  <span className="mp-menu-title">Speed</span>
                  <div className="mp-menu-chips">
                    {RATES.map((value) => (
                      <button
                        key={value}
                        type="button"
                        className={rate === value ? 'is-selected' : ''}
                        onClick={() => changeRate(value)}
                      >
                        {value === 1 ? 'Normal' : `${value}×`}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            )}
          </div>

          {document.pictureInPictureEnabled && (
            <button type="button" className="mp-icon-btn mp-pip" onClick={togglePip} aria-label="Picture in picture">
              <PictureInPicture2 size={19} />
            </button>
          )}
          <button type="button" className="mp-icon-btn" onClick={toggleFullscreen} aria-label={isFullscreen ? 'Exit fullscreen' : 'Fullscreen'}>
            {isFullscreen ? <Minimize size={19} /> : <Maximize size={19} />}
          </button>
        </div>
      </div>
    </div>
  );
}
