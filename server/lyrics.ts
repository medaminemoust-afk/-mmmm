/**
 * Lyrics lookup through LRCLIB (lrclib.net): free, no API key, and it carries
 * time-synced LRC when the community has it. Results are cached in memory because
 * a song's lyrics never change during a session.
 */

const CACHE = new Map<string, { at: number; value: LyricsPayload }>();
const TTL_MS = 30 * 60_000;
const MAX_ENTRIES = 400;
const TIMEOUT_MS = 8000;

export interface LyricsPayload {
  found: boolean;
  /** True when the lyrics carry [mm:ss.xx] timestamps the app can follow. */
  synced: boolean;
  instrumental: boolean;
  /** Synced LRC when available, otherwise the plain text. */
  lyrics: string;
  plain: string;
  source: string;
  matched: { title: string; artist: string; album: string; duration: number } | null;
}

interface LyricsInput {
  title: string;
  artist?: string;
  album?: string;
  duration?: number;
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

const EMPTY: LyricsPayload = {
  found: false, synced: false, instrumental: false, lyrics: '', plain: '', source: 'LRCLIB', matched: null,
};

function cacheKey(input: LyricsInput) {
  return [input.title, input.artist ?? '', input.album ?? '']
    .map((part) => part.trim().toLowerCase())
    .join('|');
}

async function requestJson(url: string): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      headers: {
        // LRCLIB asks clients to identify themselves.
        'User-Agent': 'AGHANI/1.6 (music player; lyrics lookup)',
        Accept: 'application/json',
      },
    });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`lyrics service answered ${response.status}`);
    return await response.json();
  } finally {
    clearTimeout(timer);
  }
}

function toPayload(hit: LrclibHit | null | undefined): LyricsPayload {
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

export async function getLyrics(input: LyricsInput): Promise<LyricsPayload> {
  const title = input.title.trim().slice(0, 200);
  const artist = (input.artist ?? '').trim().slice(0, 160);
  if (!title) return EMPTY;

  const key = cacheKey({ ...input, title, artist });
  const cached = CACHE.get(key);
  if (cached && Date.now() - cached.at < TTL_MS) return cached.value;

  const exact = new URLSearchParams({ track_name: title });
  if (artist) exact.set('artist_name', artist);
  if (input.album) exact.set('album_name', input.album.slice(0, 200));
  if (input.duration) exact.set('duration', String(Math.round(input.duration)));

  let payload = EMPTY;
  try {
    const direct = await requestJson(`https://lrclib.net/api/get?${exact.toString()}`);
    payload = toPayload(direct as LrclibHit | null);
  } catch {
    payload = EMPTY;
  }

  if (!payload.found) {
    try {
      const search = new URLSearchParams({ track_name: title });
      if (artist) search.set('artist_name', artist);
      const results = await requestJson(`https://lrclib.net/api/search?${search.toString()}`);
      if (Array.isArray(results)) payload = toPayload(bestHit(results as LrclibHit[], input.duration));
    } catch {
      payload = EMPTY;
    }
  }

  if (CACHE.size >= MAX_ENTRIES) CACHE.delete(CACHE.keys().next().value as string);
  CACHE.set(key, { at: Date.now(), value: payload });
  return payload;
}
