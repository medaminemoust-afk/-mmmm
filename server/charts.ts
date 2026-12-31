/**
 * The real Global Top 50, read from Spotify's own published chart.
 *
 * The embed page of the "Top 50 - Global" playlist ships its fifty tracks (title, artists,
 * length, artwork preview) as JSON inside `__NEXT_DATA__`, so no key and no account are needed.
 * The result is cached for half an hour: one upstream fetch serves every phone.
 */

const PLAYLISTS: Record<string, string> = {
  global: '37i9dQZEVXbMDoHDwVN2tF',
};

const CACHE_TTL_MS = 30 * 60 * 1000;

export interface ChartTrack {
  position: number;
  id: string;
  title: string;
  artist: string;
  duration: number;
  preview: string;
}

export interface ChartPayload {
  source: 'spotify';
  playlist: string;
  playlistId: string;
  updated: string;
  tracks: ChartTrack[];
}

interface EmbedTrack {
  uri?: string;
  title?: string;
  subtitle?: string;
  duration?: number;
  audioPreview?: { url?: string };
}

const cache = new Map<string, { at: number; payload: ChartPayload }>();

/** Spotify writes non-breaking spaces between artists; the app wants plain ones. */
const clean = (value: string) => value.replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();

function findTracks(node: unknown, depth = 0): EmbedTrack[] | null {
  if (!node || typeof node !== 'object' || depth > 8) return null;
  const record = node as Record<string, unknown>;
  if (Array.isArray(record.trackList) && record.trackList.length) return record.trackList as EmbedTrack[];
  for (const value of Object.values(record)) {
    const found = findTracks(value, depth + 1);
    if (found) return found;
  }
  return null;
}

export async function loadSpotifyChart(key = 'global'): Promise<ChartPayload> {
  const playlistId = PLAYLISTS[key];
  if (!playlistId) throw new Error(`Unknown chart: ${key}`);

  const cached = cache.get(key);
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) return cached.payload;

  const response = await fetch(`https://open.spotify.com/embed/playlist/${playlistId}`, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
      'Accept-Language': 'en-US,en;q=0.9',
    },
  });
  if (!response.ok) throw new Error(`Spotify answered ${response.status}`);

  const html = await response.text();
  const match = html.match(/<script id="__NEXT_DATA__" type="application\/json">([\s\S]*?)<\/script>/);
  if (!match) throw new Error('The chart page carried no data');

  const list = findTracks(JSON.parse(match[1]));
  if (!list?.length) throw new Error('The chart was empty');

  const tracks: ChartTrack[] = [];
  list.slice(0, 50).forEach((raw, index) => {
    const id = (raw.uri ?? '').split(':').pop() ?? '';
    const title = clean(raw.title ?? '');
    if (!id || !title) return;
    tracks.push({
      position: index + 1,
      id,
      title,
      artist: clean(raw.subtitle ?? '') || 'Unknown artist',
      duration: Math.round((raw.duration ?? 210000) / 1000) || 210,
      preview: raw.audioPreview?.url ?? '',
    });
  });
  if (tracks.length < 10) throw new Error('The chart came back incomplete');

  const payload: ChartPayload = {
    source: 'spotify',
    playlist: key === 'global' ? 'Top 50 - Global' : key,
    playlistId,
    updated: new Date().toISOString(),
    tracks,
  };
  cache.set(key, { at: Date.now(), payload });
  return payload;
}
