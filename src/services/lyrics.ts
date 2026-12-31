import type { Track } from '../types';

/** Lyrics for the current track: time-synced when the source has it. */

export interface LyricLine {
  time: number;
  text: string;
}

export interface LyricsResult {
  found: boolean;
  synced: boolean;
  instrumental: boolean;
  lines: LyricLine[];
  plain: string[];
  source: string;
  matched: { title: string; artist: string; album: string; duration: number } | null;
}

const cache = new Map<string, Promise<LyricsResult>>();

const TIMEOUT_MS = 8000;
/** LRCLIB answers with `Access-Control-Allow-Origin: *`, so the page can ask it itself. */
const DIRECT_API = 'https://lrclib.net/api';

/** Parses LRC: `[mm:ss.xx] text`, several timestamps on one line allowed. */
export function parseLrc(lrc: string): LyricLine[] {
  const lines: LyricLine[] = [];
  for (const raw of lrc.split('\n')) {
    const stamps = [...raw.matchAll(/\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g)];
    if (!stamps.length) continue;
    const text = raw.replace(/\[[^\]]*\]/g, '').trim();
    for (const stamp of stamps) {
      const minutes = Number(stamp[1]);
      const seconds = Number(stamp[2]);
      const fraction = stamp[3] ? Number(`0.${stamp[3]}`) : 0;
      lines.push({ time: minutes * 60 + seconds + fraction, text });
    }
  }
  return lines.sort((a, b) => a.time - b.time);
}

/** Index of the line playing at `time`, or -1 before the first line. */
export function activeLineIndex(lines: LyricLine[], time: number): number {
  let active = -1;
  for (let index = 0; index < lines.length; index += 1) {
    if (lines[index].time <= time + 0.15) active = index;
    else break;
  }
  return active;
}

interface ApiPayload {
  found: boolean;
  synced: boolean;
  instrumental: boolean;
  lyrics: string;
  plain: string;
  source: string;
  matched: { title: string; artist: string; album: string; duration: number } | null;
}

interface LrclibHit {
  trackName?: string;
  artistName?: string;
  albumName?: string;
  duration?: number;
  instrumental?: boolean;
  plainLyrics?: string | null;
  syncedLyrics?: string | null;
}

const EMPTY: ApiPayload = {
  found: false, synced: false, instrumental: false, lyrics: '', plain: '', source: 'LRCLIB', matched: null,
};

function toPayload(hit: LrclibHit | null | undefined): ApiPayload {
  if (!hit) return EMPTY;
  const syncedLyrics = (hit.syncedLyrics ?? '').trim();
  const plain = (hit.plainLyrics ?? '').trim();
  if (!syncedLyrics && !plain) return EMPTY;
  return {
    found: true,
    synced: Boolean(syncedLyrics),
    instrumental: Boolean(hit.instrumental),
    lyrics: syncedLyrics || plain,
    plain,
    source: 'LRCLIB',
    matched: {
      title: hit.trackName ?? '',
      artist: hit.artistName ?? '',
      album: hit.albumName ?? '',
      duration: Number(hit.duration ?? 0),
    },
  };
}

/** Closest duration wins; synced lyrics beat plain text. */
function bestHit(hits: LrclibHit[], duration?: number) {
  return [...hits].sort((a, b) => {
    const syncedA = a.syncedLyrics ? 1 : 0;
    const syncedB = b.syncedLyrics ? 1 : 0;
    if (syncedA !== syncedB) return syncedB - syncedA;
    if (!duration) return 0;
    return Math.abs((a.duration ?? 0) - duration) - Math.abs((b.duration ?? 0) - duration);
  })[0];
}

function key(track: Track) {
  return `${track.id}|${track.title}|${track.artist}`;
}

/**
 * The app's own route, when a backend is serving it. The Android build ships without
 * one, so this request lands on the asset host and comes back as HTML, not JSON.
 */
async function fromBackend(query: URLSearchParams): Promise<ApiPayload | null> {
  try {
    const response = await fetch(`/api/lyrics?${query.toString()}`);
    if (!response.ok) return null;
    const body = (await response.text()).trim();
    if (!body.startsWith('{')) return null;
    return JSON.parse(body) as ApiPayload;
  } catch {
    return null;
  }
}

async function lrclibJson(path: string, signal: AbortSignal): Promise<unknown> {
  const response = await fetch(`${DIRECT_API}/${path}`, { signal, headers: { Accept: 'application/json' } });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`lyrics service answered ${response.status}`);
  return await response.json();
}

/** The same lookup the server does, run from the page: exact match first, then search. */
async function fromLrclib(track: Track): Promise<ApiPayload> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const exact = new URLSearchParams({ track_name: track.title });
    if (track.artist) exact.set('artist_name', track.artist);
    if (track.album) exact.set('album_name', track.album);
    if (track.duration) exact.set('duration', String(Math.round(track.duration)));

    const direct = toPayload(await lrclibJson(`get?${exact.toString()}`, controller.signal) as LrclibHit | null);
    if (direct.found) return direct;

    const search = new URLSearchParams({ track_name: track.title });
    if (track.artist) search.set('artist_name', track.artist);
    const results = await lrclibJson(`search?${search.toString()}`, controller.signal);
    return Array.isArray(results) ? toPayload(bestHit(results as LrclibHit[], track.duration)) : EMPTY;
  } finally {
    window.clearTimeout(timer);
  }
}

export function loadLyrics(track: Track): Promise<LyricsResult> {
  const cached = cache.get(key(track));
  if (cached) return cached;

  const request = (async (): Promise<LyricsResult> => {
    const query = new URLSearchParams({ title: track.title, artist: track.artist });
    if (track.album) query.set('album', track.album);
    if (track.duration) query.set('duration', String(Math.round(track.duration)));

    const payload = await fromBackend(query) ?? await fromLrclib(track).catch((error: unknown) => {
      const aborted = error instanceof Error && error.name === 'AbortError';
      throw new Error(aborted
        ? 'The lyrics lookup timed out. Try again in a moment.'
        : 'Lyrics need a connection. Check your internet and try again.');
    });

    if (!payload.found || !payload.lyrics.trim()) {
      return { found: false, synced: false, instrumental: false, lines: [], plain: [], source: payload.source ?? 'LRCLIB', matched: payload.matched };
    }
    const lines = payload.synced ? parseLrc(payload.lyrics) : [];
    const plain = lines.length
      ? []
      : (payload.plain || payload.lyrics).split('\n').map((line) => line.trim()).filter(Boolean);
    return {
      found: true,
      synced: lines.length > 0,
      instrumental: payload.instrumental,
      lines,
      plain,
      source: payload.source ?? 'LRCLIB',
      matched: payload.matched,
    };
  })();

  cache.set(key(track), request);
  request.catch(() => cache.delete(key(track)));
  return request;
}
