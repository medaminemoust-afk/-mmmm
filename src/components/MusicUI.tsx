import { useEffect, useRef, useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import { motion } from 'framer-motion';
import { ArrowRight, Clock3, Download, Flame, Heart, LoaderCircle, MoreHorizontal, Music2, Pause, Play, Shuffle, UserRound, X } from 'lucide-react';
import { formatTime } from '../data';
import { isFreshTrack, trackKey } from '../services/catalog';
import type { MusicPlayer } from '../hooks/useMusicPlayer';
import type { Scene, Track } from '../types';

export function Artwork({ src, alt, className = '', portrait = false, eager = false }: { src: string; alt: string; className?: string; portrait?: boolean; eager?: boolean }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [src]);
  return <span className={`artwork ${className} ${portrait ? 'portrait' : ''}`}>
    {src && !failed ? <img src={src} alt={alt} loading={eager ? 'eager' : 'lazy'} decoding="async" referrerPolicy="no-referrer" onError={() => setFailed(true)} /> : <span className="artwork-fallback">{portrait ? <UserRound aria-hidden="true" /> : <Music2 aria-hidden="true" />}</span>}
  </span>;
}

export function Equalizer({ playing = true }: { playing?: boolean }) {
  return <span className={`equalizer ${playing ? 'playing' : ''}`} aria-label={playing ? 'Playing' : 'Paused'}><i /><i /><i /><i /></span>;
}

export function Toggle({ enabled, onChange, label }: { enabled: boolean; onChange: (value: boolean) => void; label: string }) {
  return <button type="button" className={`toggle ${enabled ? 'enabled' : ''}`} role="switch" aria-checked={enabled} aria-label={label} onClick={() => onChange(!enabled)}><span /></button>;
}

/** States plainly that the song plays in full length. */
export function Chip({ track }: { track: Track }) {
  return <span className="chip chip-full">FULL · {formatTime(track.duration || 210)}</span>;
}

export function SectionHeading({ title, kicker, children }: { title: string; kicker?: string; children?: ReactNode }) {
  return <div className="section-heading">
    <div className="section-heading-text">{kicker && <span className="eyebrow">{kicker}</span>}<h2>{title}</h2></div>
    {children}
  </div>;
}

export function EmptyState({ icon, title, description, action, onAction }: { icon?: ReactNode; title: string; description: string; action?: string; onAction?: () => void }) {
  return <div className="empty-state">
    <div className="empty-icon">{icon || <Music2 size={32} strokeWidth={1.4} />}</div>
    <h2>{title}</h2><p>{description}</p>
    {action && <button className="primary-button" onClick={onAction}>{action}<ArrowRight size={16} /></button>}
  </div>;
}

/** One scene = one Top 50. The tile carries the scene colour so the rail reads at a glance. */
export function SceneCard({ scene, index, busy, count, onOpen, onPlay }: { scene: Scene; index: number; busy?: boolean; count?: number; onOpen: () => void; onPlay: () => void }) {
  return <motion.button className="scene-card" style={{ '--scene': scene.color } as CSSProperties} onClick={onOpen} initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.36, delay: Math.min(index * 0.035, 0.4) }}>
    <span className="scene-card-rank">50</span>
    <span className="scene-card-copy"><span className="eyebrow">{scene.kicker}</span><strong>{scene.name}</strong><small>{scene.region ? `Only ${scene.region}.` : scene.short} · {count ? `${count} loaded` : 'Top tracks'}</small></span>
    <span className="scene-card-play" role="presentation" onClick={(event) => { event.stopPropagation(); onPlay(); }}>{busy ? <LoaderCircle size={18} className="spin" /> : <Play size={16} fill="currentColor" />}</span>
  </motion.button>;
}

/** Editorial masthead: the scene name at display size on a bone slab, with the chart facts. */
export function SceneMasthead({ scene, count, loading, playing, onPlay, onRefresh }: { scene: Scene; count: number; loading: boolean; playing: boolean; onPlay: () => void; onRefresh: () => void }) {
  return <motion.section className="masthead" style={{ '--scene': scene.color } as CSSProperties} initial={{ opacity: 0, y: 14 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.4 }}>
    <div className="masthead-slab">
      <span className="masthead-fifty" aria-hidden="true">50</span>
      <div className="masthead-copy">
        <span className="eyebrow"><Flame size={13} />{scene.kicker}</span>
        <h2>{scene.name}</h2>
        <p>{scene.blurb}</p>
        <div className="masthead-facts">
          <span>{count ? `${count} tracks ranked` : 'Loading the chart'}</span>
          <span className="fact-dot" />
          <span>{scene.kind === 'chart' ? 'Refreshed every day' : scene.kind === 'artists' ? 'Rebuilt every day' : 'Complete streams'}</span>
          {scene.region && <><span className="fact-dot" /><span>Only {scene.region}</span></>}
        </div>
        <div className="masthead-actions">
          <button className="primary-button" disabled={!count || loading} onClick={onPlay}>{playing ? <LoaderCircle size={16} className="spin" /> : <Play size={15} fill="currentColor" />}{playing ? 'Playing' : 'Play the Top 50'}</button>
          <button className="outline-button" onClick={onRefresh} disabled={loading}>{loading ? <LoaderCircle size={15} className="spin" /> : <ArrowRight size={15} />}Pull the next batch</button>
        </div>
      </div>
    </div>
    <div className="masthead-edge" aria-hidden="true" />
  </motion.section>;
}

export function Marquee({ items, color }: { items: string[]; color: string }) {
  if (!items.length) return null;
  const line = [...items, ...items];
  return <div className="marquee" style={{ '--scene': color } as CSSProperties} aria-label="Current top tracks">
    <div className="marquee-track">{line.map((item, position) => <span key={`${item}-${position}`}>{item}<i aria-hidden="true">✦</i></span>)}</div>
  </div>;
}

/**
 * Saves a song on the phone. Sits in the row next to the artist, so one tap does it.
 * When the song is already saved the icon becomes a tick and taps remove it.
 */
function SaveButton({ track, saved, busy, onSave }: { track: Track; saved: boolean; busy: boolean; onSave: (track: Track) => void }) {
  return <button
    type="button"
    className={`row-save ${saved ? 'saved' : ''}`}
    onClick={(event) => { event.stopPropagation(); onSave(track); }}
    aria-pressed={saved}
    aria-label={saved ? `Remove ${track.title} from offline music` : `Download ${track.title} to listen offline`}
    title={saved ? 'Saved on this phone — tap to remove' : 'Download for offline'}
  >
    {busy ? <LoaderCircle size={13} className="spin" /> : saved ? <span className="save-tick">✓</span> : <Download size={14} />}
  </button>;
}

interface ChartTableProps {
  tracks: Track[];
  player: MusicPlayer;
  liked: Track[];
  onLike: (track: Track) => void;
  onArtist: (track: Track) => void;
  onMore: (track: Track) => void;
  label: string;
  sceneColor?: string;
  ranked?: boolean;
  compact?: boolean;
  /** Search results start a same-vibe radio instead of playing down the result list. */
  radio?: boolean;
  /** True when the song is already saved on the phone. */
  isSaved?: (track: Track) => boolean;
  /** True while that song is downloading. */
  isSaving?: (track: Track) => boolean;
  /** Downloads the song, or removes it when it is already saved. */
  onSave?: (track: Track) => void;
}

export function ChartTable({ tracks, player, liked, onLike, onArtist, onMore, label, sceneColor = '#f6b93b', ranked = false, compact = false, radio = false, isSaved, isSaving, onSave }: ChartTableProps) {
  const likedKeys = new Set(liked.map(trackKey));
  return <div className={`chart-table ${compact ? 'compact' : ''} ${ranked ? 'ranked' : ''}`} style={{ '--scene': sceneColor } as CSSProperties} role="table" aria-label={label}>
    <div className="chart-table-head" role="row">
      <span role="columnheader">{ranked ? 'RANK' : '#'}</span>
      <span role="columnheader">TITLE</span>
      <span className="album-column" role="columnheader">RELEASE</span>
      <span className="time-heading" role="columnheader"><Clock3 size={14} aria-label="Duration" /></span>
      <span role="columnheader" className="sr-only">Length</span><span /><span />
    </div>
    {tracks.map((track, position) => {
      const active = trackKey(track) === trackKey(player.current);
      const isLiked = likedKeys.has(trackKey(track));
      const play = () => radio
        ? player.playTracks([track], 0, `Radio · ${track.artist}`, 'radio')
        : active ? player.toggle() : player.playTracks(tracks, position, label, track.sceneId);
      return <motion.div className={`chart-row ${active ? 'active-track' : ''}`} role="row" key={track.id} initial={{ opacity: 0, y: 8 }} whileInView={{ opacity: 1, y: 0 }} viewport={{ once: true, margin: '-40px' }} transition={{ duration: 0.24, delay: Math.min(position * 0.012, 0.3) }}>
        <button className={`row-rank ${ranked && position < 3 ? `medal-${position + 1}` : ''}`} onClick={play} aria-label={`${active && player.isPlaying ? 'Pause' : 'Play'} ${track.title} by ${track.artist}`}>
          {active ? <Equalizer playing={player.isPlaying} /> : <>
            <span className="rank-number">{String(position + 1).padStart(2, '0')}</span>
            <Play className="rank-play" size={14} fill="currentColor" />
          </>}
        </button>
        <div className="row-title" role="cell">
          <button className="row-art" onClick={play} tabIndex={-1} aria-hidden="true"><Artwork src={track.artwork} alt={`${track.album} cover`} className="row-artwork" /></button>
          <div className="row-names">
            <button className="row-song" onClick={play}>{track.title}</button>
            <div className="row-byline"><button className="row-artist" onClick={() => onArtist(track)}>{track.artist}</button>{isFreshTrack(track) && <span className="chip chip-new">NEW</span>}<Chip track={track} />{onSave && <SaveButton track={track} saved={Boolean(isSaved?.(track))} busy={Boolean(isSaving?.(track))} onSave={onSave} />}</div>
          </div>
        </div>
        <span className="album-column row-album" role="cell">{track.album}</span>
        <span className="row-duration" role="cell">{formatTime(track.duration)}</span>
        <button className={`icon-button row-heart ${isLiked ? 'liked' : ''}`} aria-label={`${isLiked ? 'Unlike' : 'Like'} ${track.title}`} aria-pressed={isLiked} onClick={() => onLike(track)}><Heart size={16} fill={isLiked ? 'currentColor' : 'none'} /></button>
        <button className="icon-button row-more" aria-label={`More options for ${track.title}`} onClick={() => onMore(track)}><MoreHorizontal size={18} /></button>
      </motion.div>;
    })}
  </div>;
}

export function Dialog({ title, children, onClose }: { title: string; children: ReactNode; onClose: () => void }) {
  const dialogRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const dialog = dialogRef.current;
    const focus = dialog?.querySelector<HTMLElement>('[data-autofocus]') || dialog?.querySelector<HTMLElement>('button, input, textarea');
    focus?.focus();
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
      if (event.key !== 'Tab' || !dialog) return;
      const focusable = Array.from(dialog.querySelectorAll<HTMLElement>('button:not([disabled]), input, textarea, select, a[href], [tabindex="0"]'));
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
      if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
    };
    document.addEventListener('keydown', handleKey);
    return () => { document.body.style.overflow = overflow; document.removeEventListener('keydown', handleKey); previous?.focus(); };
  }, [onClose]);
  return <motion.div className="modal-backdrop" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <motion.div className="dialog" ref={dialogRef} role="dialog" aria-modal="true" aria-label={title} initial={{ opacity: 0, y: 22, scale: 0.98 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: 10 }}>
      <div className="dialog-heading"><h2>{title}</h2><button className="icon-button" onClick={onClose} aria-label="Close dialog"><X size={20} /></button></div>
      {children}
    </motion.div>
  </motion.div>;
}

function formatTotal(seconds: number) {
  if (!seconds) return 'Nothing saved yet';
  const minutes = Math.max(1, Math.round(seconds / 60));
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest ? `${hours} hr ${rest} min` : `${hours} hr`;
}

/**
 * The big header a collection deserves: cover at display size, oversized title,
 * facts under it, then the play / shuffle row — the shape listeners already know.
 */
export function CollectionHero({ kicker, title, description, cover, count, seconds, color, playing, shuffleOn, onPlay, onShuffle, children }: {
  kicker: string; title: string; description?: string; cover: string; count: number; seconds: number;
  color: string; playing: boolean; shuffleOn: boolean; onPlay: () => void; onShuffle: () => void; children?: ReactNode;
}) {
  return <motion.section className="collection-hero" style={{ '--scene': color } as CSSProperties} initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.4 }}>
    <div className="collection-hero-cover"><Artwork src={cover} alt={`${title} cover`} className="collection-hero-art" eager /></div>
    <div className="collection-hero-copy">
      <span className="eyebrow">{kicker}</span>
      <h2>{title}</h2>
      {description && <p>{description}</p>}
      <div className="collection-meta">{count} {count === 1 ? 'song' : 'songs'}<span className="fact-dot" />{formatTotal(seconds)}<span className="fact-dot" />Full-length streams</div>
      <div className="collection-actions">
        <motion.button className="collection-play" whileTap={{ scale: 0.94 }} disabled={!count} onClick={onPlay} aria-label={`Play ${title}`}>{playing ? <Pause size={22} fill="currentColor" /> : <Play size={22} fill="currentColor" />}</motion.button>
        <button className={`icon-button collection-shuffle ${shuffleOn ? 'active-icon' : ''}`} onClick={onShuffle} aria-pressed={shuffleOn} aria-label="Shuffle this collection"><Shuffle size={20} /></button>
        {children}
      </div>
    </div>
  </motion.section>;
}

/**
 * Dense, scannable track list: number turns into a play button on hover, album and
 * length sit on the right, the heart appears in place. Used by playlists and Likes.
 */
export function TrackList({ tracks, player, liked, onLike, onArtist, onMore, label, color = '#f6b93b', isSaved, isSaving, onSave }: Omit<ChartTableProps, 'sceneColor'> & { color?: string }) {
  const likedKeys = new Set(liked.map(trackKey));
  return <div className="track-list" style={{ '--scene': color } as CSSProperties} role="table" aria-label={label}>
    <div className="track-list-head" role="row">
      <span role="columnheader">#</span><span role="columnheader">TITLE</span>
      <span className="track-album" role="columnheader">ALBUM</span>
      <span className="track-time" role="columnheader">LENGTH</span>
      <span role="columnheader" className="sr-only">Like</span>
      <span role="columnheader" className="sr-only">More</span>
    </div>
    {tracks.map((track, position) => {
      const active = trackKey(track) === trackKey(player.current);
      const isLiked = likedKeys.has(trackKey(track));
      const play = () => { if (active) player.toggle(); else player.playTracks(tracks, position, label, track.sceneId); };
      return <motion.div className={`track-row ${active ? 'active-track' : ''}`} role="row" key={track.id} initial={{ opacity: 0, y: 6 }} whileInView={{ opacity: 1, y: 0 }} viewport={{ once: true, margin: '-30px' }} transition={{ duration: 0.2, delay: Math.min(position * 0.01, 0.25) }}>
        <button className="track-index" onClick={() => play()} aria-label={`${active && player.isPlaying ? 'Pause' : 'Play'} ${track.title} by ${track.artist}`}>
          {active ? <Equalizer playing={player.isPlaying} /> : <><span className="track-index-number">{position + 1}</span><Play className="track-index-play" size={13} fill="currentColor" /></>}
        </button>
        <div className="track-main" role="cell">
          <button className="track-art" onClick={() => play()} tabIndex={-1} aria-hidden="true"><Artwork src={track.artwork} alt={`${track.album} cover`} className="track-artwork" /></button>
          <div className="track-names">
            <button className="track-title" onClick={() => play()}>{track.title}</button>
            <span className="track-sub"><button className="track-artist" onClick={() => onArtist(track)}>{track.artist}</button>{onSave && <SaveButton track={track} saved={Boolean(isSaved?.(track))} busy={Boolean(isSaving?.(track))} onSave={onSave} />}</span>
          </div>
        </div>
        <span className="track-album" role="cell">{track.album}</span>
        <span className="track-time" role="cell">{formatTime(track.duration)}</span>
        <button className={`icon-button row-heart ${isLiked ? 'liked' : ''}`} aria-label={`${isLiked ? 'Unlike' : 'Like'} ${track.title}`} aria-pressed={isLiked} onClick={() => onLike(track)}><Heart size={16} fill={isLiked ? 'currentColor' : 'none'} /></button>
        <button className="icon-button row-more" aria-label={`More options for ${track.title}`} onClick={() => onMore(track)}><MoreHorizontal size={18} /></button>
      </motion.div>;
    })}
  </div>;
}
