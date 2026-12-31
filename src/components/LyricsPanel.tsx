import { useEffect, useRef, useState } from 'react';
import { LoaderCircle, Mic2 } from 'lucide-react';
import { activeLineIndex, loadLyrics, type LyricLine, type LyricsResult } from '../services/lyrics';
import type { Track } from '../types';

type PanelState =
  | { status: 'loading' }
  | { status: 'ready'; data: LyricsResult }
  | { status: 'error'; message: string };

interface Word {
  text: string;
  start: number;
}

/** Seconds per weight unit: how fast the karaoke fill crosses a line. */
const UNIT = 0.085;

/**
 * Splits a line into words and gives each one a start time inside the line's slot, so
 * the highlight travels word by word instead of jumping line to line. Long words take
 * longer than short ones, and the fill never spills into the next line.
 */
function wordTimings(line: LyricLine, next: number | undefined): Word[] {
  const words = line.text.split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const gap = Math.max(0.6, (next ?? line.time + 4) - line.time);
  const weights = words.map((word) => word.length + 2.2);
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  const span = Math.min(gap * 0.92, Math.max(0.9, total * UNIT));
  let travelled = 0;
  return words.map((word, index) => {
    const start = line.time + (travelled / total) * span;
    travelled += weights[index];
    return { text: word, start };
  });
}

function sungCount(words: Word[], time: number): number {
  let count = 0;
  for (const word of words) if (time >= word.start) count += 1;
  return count;
}

/**
 * Karaoke lyrics, in the style of Spicetify's lyrics-plus: the active line grows and
 * centres itself, its words light up one after another as the voice reaches them, and
 * the lines around it fall back and blur. Tapping a line seeks the audio there.
 */
export function LyricsPanel({
  track, time, playing, offset = 0, onNudge, onReset, onSeek,
}: {
  track: Track;
  time: number;
  playing: boolean;
  offset?: number;
  /** Moves this song's words by a fraction of a second and saves it for this song. */
  onNudge?: (delta: number) => void;
  onReset?: () => void;
  onSeek: (seconds: number) => void;
}) {
  const [state, setState] = useState<PanelState>({ status: 'loading' });
  const [tick, setTick] = useState<{ active: number; sung: number }>({ active: -1, sung: 0 });
  const scrollRef = useRef<HTMLDivElement>(null);
  const lineRefs = useRef<(HTMLButtonElement | null)[]>([]);

  const lines = state.status === 'ready' ? state.data.lines : [];
  const synced = state.status === 'ready' && state.data.synced && lines.length > 0;

  // The rAF loop below reads these refs, so it never has to be rebuilt on every tick.
  const linesRef = useRef<LyricLine[]>(lines);
  const wordsRef = useRef<Word[]>([]);
  const wordsIndexRef = useRef(-1);
  const timeRef = useRef(time);
  const anchorRef = useRef(0);
  const playingRef = useRef(playing);
  /** Positive delays the words, negative pulls them ahead: the fix for a drifting LRC file. */
  const offsetRef = useRef(offset);
  offsetRef.current = offset;
  linesRef.current = lines;

  useEffect(() => {
    linesRef.current = state.status === 'ready' ? state.data.lines : [];
  }, [state]);

  // Audio time arrives a few times a second; between updates we coast on the clock so
  // the fill moves smoothly, and re-anchor whenever the player reports a new position.
  useEffect(() => { timeRef.current = time; anchorRef.current = performance.now(); }, [time]);
  useEffect(() => { playingRef.current = playing; anchorRef.current = performance.now(); }, [playing]);

  useEffect(() => {
    let cancelled = false;
    setState({ status: 'loading' });
    lineRefs.current = [];
    loadLyrics(track)
      .then((data) => { if (!cancelled) setState({ status: 'ready', data }); })
      .catch((error: unknown) => {
        if (!cancelled) setState({ status: 'error', message: error instanceof Error ? error.message : 'Lyrics are unreachable right now.' });
      });
    return () => { cancelled = true; };
  }, [track.id, track.title, track.artist]);

  useEffect(() => {
    if (!synced) {
      setTick({ active: -1, sung: 0 });
      return;
    }
    let frame = 0;
    let lastActive = -2;
    let lastSung = -1;
    const step = () => {
      const list = linesRef.current;
      const drift = playingRef.current ? (performance.now() - anchorRef.current) / 1000 : 0;
      const estimate = timeRef.current + drift - offsetRef.current;
      const active = activeLineIndex(list, estimate);
      if (active !== wordsIndexRef.current) {
        wordsRef.current = active >= 0 ? wordTimings(list[active], list[active + 1]?.time) : [];
        wordsIndexRef.current = active;
        lastSung = -1;
      }
      const sung = active >= 0 ? sungCount(wordsRef.current, estimate) : 0;
      if (active !== lastActive || sung !== lastSung) {
        lastActive = active;
        lastSung = sung;
        setTick({ active, sung });
      }
      frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [synced, state]);

  useEffect(() => {
    if (tick.active < 0) return;
    const line = lineRefs.current[tick.active];
    const container = scrollRef.current;
    if (!line || !container) return;
    container.scrollTo({ top: Math.max(0, line.offsetTop - container.clientHeight / 2 + line.clientHeight / 2), behavior: 'smooth' });
  }, [tick.active]);

  if (state.status === 'loading') {
    return <div className="lyrics-panel lyrics-loading"><LoaderCircle className="spin" size={22} /><p>Finding the lyrics...</p></div>;
  }

  if (state.status === 'error') {
    return <div className="lyrics-panel"><p className="lyrics-note">{state.message}</p></div>;
  }

  const data = state.data;
  if (!data.found) {
    return <div className="lyrics-panel">
      <div className="lyrics-empty">
        <Mic2 size={26} strokeWidth={1.4} />
        <strong>No lyrics for this one yet</strong>
        <p>vibe looks lyrics up by track and artist on {data.source}. Nothing matched “{track.title}” by {track.artist}.</p>
      </div>
    </div>;
  }

  return <div className="lyrics-panel">
    <div className="lyrics-head">
      <span className="eyebrow">{data.synced ? 'KARAOKE · SYNCED TO THE MUSIC' : 'FULL LYRICS'}{data.instrumental ? ' · INSTRUMENTAL' : ''}</span>
      <span className="lyrics-source">via {data.source}</span>
    </div>
    {synced && <div className="lyrics-sync">
      <span className="lyrics-sync-label">{offset === 0 ? 'Timing matches the voice' : `Timing saved for this song · ${offset > 0 ? '+' : ''}${offset.toFixed(1)}s`}</span>
      <div className="lyrics-sync-actions">
        <button type="button" onClick={() => onNudge?.(-0.2)} aria-label={`Show this song's words 0.2 seconds earlier`} title="Words earlier">−0.2</button>
        <button type="button" onClick={() => onNudge?.(0.2)} aria-label={`Show this song's words 0.2 seconds later`} title="Words later">+0.2</button>
        {offset !== 0 && <button type="button" className="lyrics-sync-reset" onClick={() => onReset?.()} title="Back to the default timing">Reset</button>}
      </div>
    </div>}
    {synced ? <div className="lyrics-scroll" ref={scrollRef}>
      {lines.map((line, index) => {
        const active = index === tick.active;
        const distance = active ? 0 : tick.active < 0 ? 3 : Math.min(3, Math.abs(index - tick.active));
        const words = active ? wordsRef.current : [];
        return <button
          key={`${line.time}-${index}`}
          ref={(node) => { lineRefs.current[index] = node; }}
          className={`lyric-line dy-line dy-d${distance}${active ? ' dy-active' : ''}${index < tick.active ? ' dy-past' : ''}`}
          onClick={() => onSeek(line.time)}
        >{active && words.length
          ? words.map((word, wordIndex) => <span
            key={`${wordIndex}-${word.text}`}
            className={`dy-word${wordIndex < tick.sung ? ' sung' : ''}`}
          >{word.text}{wordIndex < words.length - 1 ? ' ' : ''}</span>)
          : (line.text || '♪')}</button>;
      })}
    </div> : <div className="lyrics-scroll" ref={scrollRef}>
      <div className="lyrics-plain">{data.plain.map((line, index) => <p key={index}>{line}</p>)}</div>
    </div>}
  </div>;
}
