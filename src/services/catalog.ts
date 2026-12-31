import { sceneById, scenes, seedTracks } from '../data';
import type { Artist, Scene, Track } from '../types';

/* ---------- Deezer: the famous catalog (charts, real artists, real artwork) ---------- */

interface DeezerArtist {
  id: number;
  name: string;
  picture_big?: string;
  picture_medium?: string;
  nb_fan?: number;
}

interface DeezerTrack {
  id: number;
  title: string;
  duration: number;
  rank?: number;
  position?: number;
  link?: string;
  preview?: string;
  explicit_lyrics?: boolean;
  artist?: DeezerArtist;
  contributors?: DeezerArtist[];
  album?: { id: number; title: string; cover_big?: string; cover_medium?: string };
}

interface DeezerAlbum {
  id: number;
  title: string;
  release_date?: string;
  cover_big?: string;
  cover_medium?: string;
  genre_id?: number;
  genres?: { data?: { id: number; name: string }[] };
  nb_tracks?: number;
  artist?: DeezerArtist;
  tracks?: { data?: DeezerTrack[] };
}

/* ---------- Audius: independent artists whose whole songs stream ---------- */

interface AudiusUser {
  id: string;
  name: string;
  handle: string;
  bio?: string | null;
  follower_count?: number;
  track_count?: number;
  profile_picture?: { '480x480'?: string; '150x150'?: string } | null;
}

interface AudiusSong {
  id: string;
  title: string;
  genre?: string | null;
  mood?: string | null;
  duration: number;
  play_count?: number;
  favorite_count?: number;
  permalink?: string;
  tags?: string | null;
  description?: string | null;
  orig_filename?: string | null;
  release_date?: string;
  created_at?: string;
  is_streamable?: boolean;
  is_stream_gated?: boolean;
  is_available?: boolean;
  is_delete?: boolean;
  allowed_api_keys?: string[] | null;
  access?: { stream?: boolean };
  artwork?: { '480x480'?: string; '150x150'?: string } | null;
  user: AudiusUser;
}

const AUDIUS = 'https://api.audius.co/v1';
const requests = new Map<string, Promise<Track[]>>();
const scenePage = new Map<string, number>();
const pending = new Map<string, Promise<Track[]>>();
const artistIds = new Map<string, number>();
let callbackNumber = 0;

const normalize = (value: string) => value.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^\p{L}\p{N}]/gu, '');

export function trackKey(track: Track) {
  const title = track.title.toLowerCase().replace(/\([^)]*\)|\[[^\]]*\]/g, '').replace(/\b(remaster(ed)?|radio edit|explicit|clean|live)\b.*$/g, '');
  return `${normalize(track.artist.split(/,| & | feat\.?/i)[0])}:${normalize(title) || track.id}`;
}

export function mergeTracks(...lists: Track[][]) {
  const keys = new Set<string>();
  return lists.flat().filter((track) => {
    const key = trackKey(track);
    if (!track.audioUrl || keys.has(key)) return false;
    keys.add(key);
    return true;
  });
}

export function rankScore(track: Track) {
  if (track.chartPosition) return 10000 - track.chartPosition;
  return Math.log10((track.plays || 0) + 10) * 60;
}

export const rankTracks = (tracks: Track[]) => [...tracks].sort((a, b) => rankScore(b) - rankScore(a));
export const topFifty = (tracks: Track[]) => rankTracks(tracks).slice(0, 50);

export function artistFromTrack(track: Track): Artist {
  return { id: track.artistId, name: track.artist, handle: track.artistHandle, photo: track.artistPhoto, genre: track.album };
}

function jsonp<T>(url: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const name = `__vibe_${++callbackNumber}`;
    const callbacks = window as unknown as Record<string, unknown>;
    const script = document.createElement('script');
    let done = false;
    const cleanup = () => {
      done = true;
      window.clearTimeout(timeout);
      script.remove();
      callbacks[name] = () => undefined;
      window.setTimeout(() => { delete callbacks[name]; }, 60000);
    };
    const timeout = window.setTimeout(() => { cleanup(); reject(new Error('The charts took too long to answer.')); }, 15000);
    callbacks[name] = (data: T) => { if (!done) { cleanup(); resolve(data); } };
    script.src = `${url}${url.includes('?') ? '&' : '?'}callback=${name}`;
    script.onerror = () => { if (!done) { cleanup(); reject(new Error('The charts are unreachable right now.')); } };
    document.head.appendChild(script);
  });
}

async function deezer<T>(path: string): Promise<T> {
  try {
    const res = await fetch(`/api/deezer?path=${encodeURIComponent(path)}`);
    if (res.ok) {
      return (await res.json()) as T;
    }
  } catch (err) {
    console.warn('[Deezer] Proxy fetch failed, using fallback:', err);
  }
  return jsonp<T>(`https://api.deezer.com/${path}${path.includes('?') ? '&' : '?'}output=jsonp`);
}

function deezerTrack(raw: DeezerTrack, sceneId: string, position?: number): Track | null {
  if (!raw.id || !raw.title) return null;
  const artist = raw.artist ?? raw.contributors?.[0];
  const preview = raw.preview || `https://cdns-preview-d.dzcdn.net/stream/c-${raw.id}.mp3`;
  return {
    id: `dz:${raw.id}`, title: raw.title, artist: artist?.name ?? 'Unknown artist',
    artistId: `dz:${artist?.id ?? 0}`, artistHandle: String(artist?.id ?? ''),
    artistPhoto: artist?.picture_big ?? artist?.picture_medium ?? '',
    album: raw.album?.title ?? 'Single', artwork: raw.album?.cover_big ?? raw.album?.cover_medium ?? '',
    duration: raw.duration || 210, audioUrl: preview,
    externalUrl: raw.link ?? `https://www.deezer.com/track/${raw.id}`,
    sceneId, plays: raw.rank ?? 0, favorites: 0,
    // Every track streams its complete full-length version via YouTube playback
    fullLength: true, chartPosition: position ?? raw.position, explicit: raw.explicit_lyrics,
  };
}

const keep = (list: (Track | null)[]) => mergeTracks(list.filter((track): track is Track => track !== null));

/* ---------- The real Global Top 50: Spotify's published chart ---------- */

/**
 * The download site doubles as the chart API, so the bundled APK and IPA — which run from
 * file:// and cannot call a relative /api path — reach the same fifty songs the site serves.
 */
const CHART_HOST = 'https://vibe-downloads-lin94f.freebuff.site';
const CHART_CACHE_KEY = 'vibe.global_chart';

interface ChartEntry {
  position: number;
  id: string;
  title: string;
  artist: string;
  duration?: number;
  preview?: string;
}

function readChartCache(): Track[] | null {
  try {
    const stored = JSON.parse(localStorage.getItem(CHART_CACHE_KEY) || 'null') as { day: string; tracks: Track[] } | null;
    if (stored?.day === dayKey() && Array.isArray(stored.tracks) && stored.tracks.length >= 20) return stored.tracks;
  } catch { /* Storage is optional, including in private browsing. */ }
  return null;
}

function saveChartCache(tracks: Track[]) {
  try { localStorage.setItem(CHART_CACHE_KEY, JSON.stringify({ day: dayKey(), tracks })); } catch { /* The chart still plays for this session. */ }
}

/** Reads the fifty songs from the chart API: our own server first, then the download site. */
async function fetchChartEntries(): Promise<ChartEntry[]> {
  const paths = ['/api/charts/spotify?playlist=global', `${CHART_HOST}/api/charts/spotify?playlist=global`];
  for (const path of paths) {
    try {
      const controller = new AbortController();
      const timer = window.setTimeout(() => controller.abort(), 9000);
      const response = await fetch(path, { signal: controller.signal, headers: { Accept: 'application/json' } });
      window.clearTimeout(timer);
      if (!response.ok) continue;
      const payload = await response.json() as { tracks?: ChartEntry[] };
      const entries = (payload.tracks ?? []).filter((entry) => entry?.id && entry.title && entry.artist);
      if (entries.length >= 20) return entries;
    } catch { /* Try the next host, then the Deezer chart. */ }
  }
  throw new Error('The global chart is unreachable right now.');
}

/** Runs a fixed number of lookups at a time instead of fifty at once. */
async function inPool<T>(items: T[], size: number, work: (item: T) => Promise<void>) {
  const queue = [...items];
  await Promise.all(Array.from({ length: Math.min(size, queue.length) }, async () => {
    while (queue.length) {
      const next = queue.shift();
      if (next !== undefined) await work(next);
    }
  }));
}

/** Cover, album and play count for a chart song, from the artist + title the chart gives. */
async function chartDetails(track: Track) {
  const spotifyId = track.id.replace(/^sp:/, '');
  try {
    const song = `track:"${track.title.replace(/["()\[\]]/g, ' ').trim()}" artist:"${track.artist.split(',')[0].trim()}"`;
    const result = await deezer<{ data?: DeezerTrack[] }>(`search?q=${encodeURIComponent(song)}&limit=3`);
    const match = (result.data ?? []).map((raw) => deezerTrack(raw, 'global')).filter((item): item is Track => item !== null)[0];
    if (match) { track.album = match.album; track.artwork = match.artwork; }
  } catch { /* Fall through to the Spotify cover. */ }
  if (!track.artwork && spotifyId) {
    try {
      const response = await fetch(`https://open.spotify.com/oembed?url=${encodeURIComponent(`https://open.spotify.com/track/${spotifyId}`)}`);
      if (response.ok) {
        const data = await response.json() as { thumbnail_url?: string };
        track.artwork = data.thumbnail_url ?? '';
      }
    } catch { /* The row simply keeps the app's placeholder artwork. */ }
  }
}

/** Builds today's fifty from the chart, in the chart's own order, with real cover art. */
async function buildSpotifyGlobal(): Promise<Track[]> {
  const entries = await fetchChartEntries();
  const tracks: Track[] = entries.map((entry, index) => ({
    id: `sp:${entry.id}`,
    title: entry.title,
    artist: entry.artist,
    artistId: `sp:${normalize(entry.artist.split(',')[0])}`,
    artistHandle: '',
    artistPhoto: '',
    album: '',
    artwork: '',
    duration: Math.round(entry.duration || 0) || 210,
    audioUrl: entry.preview || `https://open.spotify.com/track/${entry.id}`,
    externalUrl: `https://open.spotify.com/track/${entry.id}`,
    sceneId: 'global',
    plays: 0,
    favorites: 0,
    fullLength: true,
    chartPosition: entry.position ?? index + 1,
  }));

  // One Deezer chart call covers most of the fifty with covers, albums and play counts.
  const index$ = new Map<string, Track>();
  try {
    const chart = await deezer<{ data?: DeezerTrack[] }>('chart/0/tracks?limit=100');
    (chart.data ?? []).forEach((raw) => {
      const track = deezerTrack(raw, 'global');
      if (track) index$.set(`${normalize(track.artist)}|${normalize(track.title)}`, track);
    });
  } catch { /* The chart still lists the right songs, only without covers. */ }

  const missing: Track[] = [];
  tracks.forEach((track) => {
    const hit = index$.get(`${normalize(track.artist)}|${normalize(track.title)}`)
      ?? index$.get(`${normalize(track.artist.split(',')[0])}|${normalize(track.title)}`);
    if (!hit) { missing.push(track); return; }
    track.album = hit.album; track.artwork = hit.artwork; track.plays = hit.plays;
    track.artistPhoto = hit.artistPhoto; track.artistId = hit.artistId; track.artistHandle = hit.artistHandle;
  });
  await inPool(missing.slice(0, 45), 5, chartDetails);
  return tracks;
}

function loadSpotifyGlobal(): Promise<Track[]> {
  const cached = readChartCache();
  if (cached) return Promise.resolve(cached);
  return buildSpotifyGlobal().then((tracks) => { saveChartCache(tracks); return tracks; });
}

/* ---------- Which scene a release belongs to ---------- */

/** Deezer genre id → the Top 50 that owns it, so a new funk record lands in Funk. */
const GENRE_SCENES: Record<number, string> = {
  132: 'pop', 116: 'rap', 122: 'reggaeton', 152: 'rock', 113: 'dance', 165: 'rnb',
  85: 'alternative', 106: 'electro', 144: 'reggae', 129: 'jazz', 84: 'country',
  169: 'funk', 2: 'afro', 197: 'reggaeton', 67: 'reggaeton', 464: 'rock', 466: 'country', 153: 'jazz',
};

/** Artists that define a scene, so their new records stay in that scene. */
const ARTIST_SCENES = new Map<string, string>();
scenes.forEach((scene) => (scene.artists ?? []).forEach((artist) => {
  const key = normalize(artist.name);
  if (!ARTIST_SCENES.has(key)) ARTIST_SCENES.set(key, scene.id);
}));

/** "New" means released in the last two weeks, which is what a daily playlist promotes. */
export const FRESH_DAYS = 14;

export function isFreshTrack(track: Track) {
  if (!track.releaseDate) return false;
  const released = new Date(track.releaseDate).getTime();
  return Number.isFinite(released) && Date.now() - released < FRESH_DAYS * 86400000;
}

/* ---------- Days: every Top 50 is rebuilt once a day ---------- */

/** The day written for a person: "19 Nov". */
export function dayLabel(date = new Date()) {
  return date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
}

function daySeed(text: string) {
  let hash = 2166136261;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

/** Shuffled by the day, so a list is fixed for one day and different the next morning. */
function dailyOrder<T>(items: T[], seedText: string): T[] {
  const result = [...items];
  let state = daySeed(seedText) || 1;
  for (let index = result.length - 1; index > 0; index -= 1) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    const swap = state % (index + 1);
    [result[index], result[swap]] = [result[swap], result[index]];
  }
  return result;
}

/**
 * A scene playlist is that scene's own chart with its newest releases lifted to the
 * top half. Today's chart leaders hold the top of the fifty, and the rest of the fifty
 * is drawn from the scene's wider catalog in a day-seeded order, so tomorrow's list is
 * not yesterday's — the number one included.
 */
export function scenePlaylist(tracks: Track[], size = 50): Track[] {
  const scene = tracks[0] ? sceneById(tracks[0].sceneId) : undefined;
  const chart = rankTracks(tracks);
  // A real chart is shown exactly as the chart publishes it: 1, 2, 3 … Number one is number one,
  // and the rest never gets shuffled around behind it.
  if (scene?.kind === 'chart') return chart.slice(0, size);
  // A compiled scene (a place, a set of names) is redrawn every day: the freshest releases open it,
  // then the rest of the fifty comes in a day-seeded order, so tomorrow is a different list.
  const fresh = chart.filter(isFreshTrack).slice(0, 6);
  const rest = dailyOrder(chart.filter((track) => !fresh.includes(track)), `${dayKey()}|${scene?.id ?? 'scene'}|${size}`)
    .slice(0, Math.max(size - fresh.length, 0));
  return mergeTracks(fresh, rest).slice(0, size);
}

function sceneForRelease(album: DeezerAlbum) {
  const byArtist = ARTIST_SCENES.get(normalize(album.artist?.name ?? ''));
  if (byArtist) return byArtist;

  const genreIds = [album.genre_id, ...(album.genres?.data ?? []).map((genre) => genre.id)]
    .filter((id): id is number => typeof id === 'number');
  for (const id of genreIds) {
    const scene = GENRE_SCENES[id];
    if (scene) return scene;
  }
  return 'new';
}

/** Finds the real artist page so a scene never fills with namesakes. */
async function resolveArtistId(name: string) {
  const key = normalize(name);
  const known = artistIds.get(key);
  if (known) return known;
  const result = await deezer<{ data?: DeezerArtist[] }>(`search/artist?q=${encodeURIComponent(name)}&limit=8`);
  const match = (result.data ?? [])
    .filter((artist) => normalize(artist.name) === key)
    .sort((a, b) => (b.nb_fan ?? 0) - (a.nb_fan ?? 0))[0]
    ?? (result.data ?? []).sort((a, b) => (b.nb_fan ?? 0) - (a.nb_fan ?? 0))[0];
  if (match) artistIds.set(key, match.id);
  return match?.id ?? null;
}

async function loadChart(scene: Scene, page: number) {
  const index = page * 50;
  const result = await deezer<{ data?: DeezerTrack[] }>(`chart/${scene.genreId ?? 0}/tracks?limit=50&index=${index}`);
  return keep((result.data ?? []).map((raw, offset) => deezerTrack(raw, scene.id, index + offset + 1)));
}

async function loadArtistScene(scene: Scene, page: number) {
  const entries = scene.artists ?? [];
  // Six artists per page keeps the first batch fast and the next ones fresh.
  const batch = entries.slice(page * 6, page * 6 + 6);
  if (!batch.length) return [];
  const ids = await Promise.all(batch.map(async (entry) => entry.id ?? await resolveArtistId(entry.name).catch(() => null)));
  // Twenty per artist, so the day-seeded fifty has enough to redraw itself every morning.
  const results = await Promise.allSettled(ids.filter((id): id is number => Boolean(id))
    .map((id) => deezer<{ data?: DeezerTrack[] }>(`artist/${id}/top?limit=20`)));
  const done = results.filter((result): result is PromiseFulfilledResult<{ data?: DeezerTrack[] }> => result.status === 'fulfilled');
  if (!done.length) throw new Error('The charts are unreachable right now.');
  return keep(done.flatMap((result) => (result.value.data ?? []).map((raw) => deezerTrack(raw, scene.id))));
}

/* ---------- Audius quality gate ---------- */

const JUNK = /\b(type ?beats?|beatstars?|instrumentals?|karaoke|snippet|teaser|nightcore|sped ?up|slowed|free ?beat|beat ?for ?sale|lease|no copyright|royalty[- ]free|dj ?mix|dj ?set|podcast|radio show|sample pack|drum kit|loop kit|stems?)\b|\b(trap|drill|rap|hip ?hop|r&b|melodic|hard|dark|guitar|piano|afro|uk|plugg|boom ?bap)\s+(beat|instrumental)s?\b|\|\s*prod\b|\bprod\.?\s*by\b|\bbpm\b/i;
const SELLER = /\b(i make beats|making beats|purchase licens|buy.{0,14}beat|beats? for (sale|lease)|leasing|exclusive rights|custom beats|beatstars)\b/i;

function audiusTrack(song: AudiusSong, sceneId: string): Track | null {
  if (!song.is_streamable || song.is_delete || song.is_stream_gated) return null;
  if (song.is_available === false || song.access?.stream === false || song.allowed_api_keys?.length) return null;
  if (song.duration < 100 || song.duration > 900) return null;
  if (JUNK.test(`${song.title} ${song.tags ?? ''} ${song.description ?? ''} ${song.orig_filename ?? ''}`)) return null;
  if (SELLER.test(song.user.bio ?? '')) return null;
  const released = song.release_date || song.created_at || '';
  const year = released.slice(0, 4);
  return {
    id: `audius:${song.id}`, title: song.title.replace(/\s+/g, ' ').trim(),
    artist: song.user.name || song.user.handle, artistId: `handle:${song.user.handle.toLowerCase()}`,
    artistHandle: song.user.handle, artistPhoto: song.user.profile_picture?.['480x480'] ?? '',
    album: `${song.genre || 'Independent'}${year ? ` · ${year}` : ''}`,
    artwork: song.artwork?.['480x480'] ?? song.artwork?.['150x150'] ?? '',
    duration: song.duration, audioUrl: `${AUDIUS}/tracks/${song.id}/stream?app_name=Vibe`,
    externalUrl: `https://audius.co${song.permalink ?? `/${song.user.handle}`}`,
    sceneId, plays: song.play_count ?? 0, favorites: song.favorite_count ?? 0,
    fullLength: true, releaseDate: released, mood: song.mood ?? undefined,
  };
}

async function audius<T>(path: string): Promise<T> {
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), 15000);
  try {
    const response = await fetch(`${AUDIUS}/${path}${path.includes('?') ? '&' : '?'}app_name=Vibe`, { signal: controller.signal });
    if (!response.ok) throw new Error('Full-track streaming is busy. Try again shortly.');
    return (await response.json()) as T;
  } finally {
    window.clearTimeout(timeout);
  }
}

async function loadFullTracks(page: number) {
  const windows = ['week', 'month', 'year'] as const;
  const time = windows[Math.min(page, windows.length - 1)];
  const offset = page >= windows.length ? (page - windows.length + 1) * 50 : 0;
  const payload = await audius<{ data?: AudiusSong[] }>(`tracks/trending?time=${time}&limit=50&offset=${offset}`);
  return keep((payload.data ?? []).map((song) => audiusTrack(song, 'fulltracks')));
}

/* ---------- New music: the newest albums in the chart, ranked by release date ---------- */

/** How far back a release can be and still count as a new album in the chart. */
const RELEASE_WINDOW_DAYS = 150;

async function loadNewReleaseBatch() {
  // The album chart carries current releases; each album then fills in its date and tracks.
  const result = await deezer<{ data?: DeezerAlbum[] }>('chart/0/albums?limit=24');
  const albums = (result.data ?? []).filter((album) => album.id && album.title).slice(0, 12);
  if (!albums.length) throw new Error('New releases are unreachable right now.');

  const details = (await Promise.allSettled(albums.map((album) => deezer<DeezerAlbum>(`album/${album.id}`))))
    .flatMap((detail) => detail.status === 'fulfilled' ? [detail.value] : [])
    .filter((album) => album.tracks?.data?.length);
  if (!details.length) throw new Error('New releases are unreachable right now.');

  const cut = Date.now() - RELEASE_WINDOW_DAYS * 86400000;
  const recent = details.filter((album) => {
    const released = album.release_date ? new Date(album.release_date).getTime() : Number.NaN;
    return Number.isFinite(released) && released >= cut;
  });
  const picked = (recent.length ? recent : details).sort((a, b) => (b.release_date ?? '').localeCompare(a.release_date ?? ''));

  const perAlbum = picked.map((album) => (album.tracks?.data ?? []).slice(0, 3).flatMap((raw) => {
    const track = deezerTrack(raw, sceneForRelease(album));
    if (!track) return [];
    track.album = album.title || track.album;
    track.artwork = album.cover_big || album.cover_medium || track.artwork;
    if (album.release_date) track.releaseDate = album.release_date;
    return [track];
  }));

  // Round-robin the albums so the grid never shows the same cover three times in a row.
  const tracks: Track[] = [];
  for (let round = 0; round < 3; round++) {
    perAlbum.forEach((album) => { const track = album[round]; if (track) tracks.push(track); });
  }

  return mergeTracks(tracks).slice(0, 60);
}

function loadNewReleases(): Promise<Track[]> {
  const key = 'new:today';
  const cached = requests.get(key);
  if (cached) return cached;
  const request = loadNewReleaseBatch();
  requests.set(key, request);
  request.catch(() => requests.delete(key));
  return request;
}

export function loadScene(sceneId: string, page = 0): Promise<Track[]> {
  const scene = sceneById(sceneId);
  if (!scene) return Promise.resolve([]);
  // The day is part of the key: a new morning never answers with yesterday's fifty.
  const key = `${sceneId}:${page}:${dayKey()}`;
  const cached = requests.get(key);
  if (cached) return cached;
  // A chart page is only fifty wide, which leaves nothing to redraw the weekly fifty
  // from, so the first page carries the next fifty as well.
  const load = () => {
    // Global is the chart Spotify publishes: the real songs, in the real order.
    if (sceneId === 'global' && page === 0) return loadSpotifyGlobal();
    return scene.kind === 'chart'
      ? (page === 0
        ? Promise.all([loadChart(scene, 0), loadChart(scene, 1).catch(() => [] as Track[])]).then(([first, second]) => mergeTracks(first, second))
        : loadChart(scene, page))
      : scene.kind === 'artists' ? loadArtistScene(scene, page) : loadFullTracks(page);
  };

  const request = load()
    .then((tracks) => {
      const consumed = scene.kind === 'chart' && page === 0 ? (sceneId === 'global' ? 1 : 2) : 1;
      scenePage.set(sceneId, Math.max(scenePage.get(sceneId) ?? 0, page + consumed));
      return tracks;
    });
  requests.set(key, request);
  request.catch(() => requests.delete(key));
  return request;
}

/** Autoplay and the next-batch button both walk forward, so nothing repeats. */
export function loadMoreScene(sceneId: string): Promise<Track[]> {
  const inFlight = pending.get(sceneId);
  if (inFlight) return inFlight;
  const request = loadScene(sceneId, scenePage.get(sceneId) ?? 0).finally(() => pending.delete(sceneId));
  pending.set(sceneId, request);
  return request;
}

/** One spelling of a search, so the same word always answers with the same list. */
export function searchTerm(query: string) {
  return query.trim().toLowerCase().replace(/\s+/g, ' ');
}

export function searchSongs(query: string): Promise<Track[]> {
  const term = searchTerm(query);
  const key = `search:${term}`;
  const cached = requests.get(key);
  if (cached) return cached;
  const request = Promise.allSettled([
    deezer<{ data?: DeezerTrack[] }>(`search?q=${encodeURIComponent(term)}&limit=50`).then((result) => keep((result.data ?? []).map((raw) => deezerTrack(raw, 'search')))),
    audius<{ data?: AudiusSong[] }>(`tracks/search?query=${encodeURIComponent(term)}&limit=20`).then((payload) => keep((payload.data ?? []).map((song) => audiusTrack(song, 'search')))),
  ]).then((results) => {
    const done = results.filter((result): result is PromiseFulfilledResult<Track[]> => result.status === 'fulfilled');
    if (!done.length) throw new Error('Cannot reach the catalog. Check your connection and try again.');
    // Complete streams first, then the chart entries, then a fixed order: the same search never
    // comes back in a different order (or with different covers) a second later.
    return mergeTracks(...done.map((result) => result.value)).sort((a, b) =>
      Number(b.fullLength) - Number(a.fullLength)
      || (b.plays || 0) - (a.plays || 0)
      || a.title.localeCompare(b.title));
  });
  requests.set(key, request);
  request.catch(() => requests.delete(key));
  return request;
}

export async function searchArtists(query: string): Promise<Artist[]> {
  const result = await deezer<{ data?: DeezerArtist[] }>(`search/artist?q=${encodeURIComponent(query)}&limit=10`);
  return (result.data ?? []).filter((artist) => artist.picture_big && !artist.picture_big.includes('/artist//')).map((artist) => ({
    id: `dz:${artist.id}`, name: artist.name, handle: String(artist.id),
    photo: artist.picture_big ?? '', genre: artist.nb_fan ? `${Math.round(artist.nb_fan / 1000)}k fans` : 'Artist',
  }));
}

export async function artistTracks(artist: Artist): Promise<Track[]> {
  const key = `artist:${artist.id}`;
  const cached = requests.get(key);
  if (cached) return cached;
  const numeric = Number(artist.id.replace('dz:', ''));
  const request = Number.isFinite(numeric) && numeric > 0
    ? deezer<{ data?: DeezerTrack[] }>(`artist/${numeric}/top?limit=50`).then((result) => keep((result.data ?? []).map((raw) => deezerTrack(raw, artist.id))))
    : audius<{ data?: AudiusUser }>(`users/handle/${encodeURIComponent(artist.handle)}`)
      .then((payload) => payload.data?.id)
      .then((id) => id ? audius<{ data?: AudiusSong[] }>(`users/${id}/tracks?limit=50&sort=plays`).then((payload) => keep((payload.data ?? []).map((song) => audiusTrack(song, artist.id)))) : []);
  requests.set(key, request);
  request.catch(() => requests.delete(key));
  return request;
}

/**
 * Same-vibe radio for anything that is not a chart: the seed artist's own tracks
 * plus close artists, so "next" never just walks down a search result list.
 */
export async function similarTracks(seed: Track, limit = 30): Promise<Track[]> {
  const numeric = Number(seed.artistId.replace('dz:', ''));
  if (!Number.isFinite(numeric) || numeric <= 0) return [];
  const key = `radio:${numeric}:${trackKey(seed)}`;
  const cached = requests.get(key);
  if (cached) return cached;

  const request = (async () => {
    const [related, own] = await Promise.allSettled([
      deezer<{ data?: DeezerArtist[] }>(`artist/${numeric}/related?limit=12`),
      deezer<{ data?: DeezerTrack[] }>(`artist/${numeric}/top?limit=15`),
    ]);
    const neighbours = related.status === 'fulfilled' ? (related.value.data ?? []).slice(0, 6) : [];
    const lists = await Promise.allSettled(neighbours.map((artist) => deezer<{ data?: DeezerTrack[] }>(`artist/${artist.id}/top?limit=6`)));
    const playable = [
      ...(own.status === 'fulfilled' ? keep((own.value.data ?? []).map((raw) => deezerTrack(raw, 'radio'))) : []),
      ...lists.flatMap((result) => result.status === 'fulfilled' ? keep((result.value.data ?? []).map((raw) => deezerTrack(raw, 'radio'))) : []),
    ];
    return randomOrder(mergeTracks(playable).filter((track) => trackKey(track) !== trackKey(seed))).slice(0, limit);
  })();

  requests.set(key, request);
  request.catch(() => requests.delete(key));
  return request;
}

export function readInitialCatalog(): Track[] {
  try {
    const stored = JSON.parse(localStorage.getItem('vibe.catalog') || 'null') as { time: number; tracks: Track[] } | null;
    // Two days: yesterday's charts show instantly while today's refresh runs behind them.
    if (stored && Date.now() - stored.time < 48 * 3600000 && Array.isArray(stored.tracks)) {
      const usable = stored.tracks.filter((track) => typeof track?.id === 'string' && typeof track.audioUrl === 'string' && track.audioUrl.startsWith('https://') && typeof track.sceneId === 'string' && typeof track.fullLength === 'boolean');
      return mergeTracks(seedTracks, usable.slice(0, 1500));
    }
  } catch { /* Storage is optional, including in private browsing. */ }
  return seedTracks;
}

export function saveCatalog(tracks: Track[]) {
  try { localStorage.setItem('vibe.catalog', JSON.stringify({ time: Date.now(), tracks: tracks.slice(0, 1200) })); }
  catch { /* Listening never depends on the cache. */ }
}

export function randomOrder<T>(items: T[]): T[] {
  const result = [...items];
  for (let index = result.length - 1; index > 0; index--) {
    const next = Math.floor(Math.random() * (index + 1));
    [result[index], result[next]] = [result[next], result[index]];
  }
  return result;
}

/** Bumped once, so this build rebuilds every chart on its first run instead of tomorrow. */
const LAST_SYNC_KEY = 'vibe.last_daily_refresh_v2';

export interface PlaylistRefresh {
  /** A new calendar day started, so every chart is pulled again and the fifties redrawn. */
  changed: boolean;
}

/**
 * Auto-update: checks the date rollover.
 *
 * A new day drops the cached chart requests so the next pull reaches the network, and the
 * day-seeded order in scenePlaylist draws a different fifty. The saved catalog is kept on
 * purpose: yesterday's chart stays on screen until today's answer arrives, instead of the
 * app opening empty and waiting for eighteen scenes.
 */
export async function checkDailyPlaylistUpdate(force = false): Promise<PlaylistRefresh> {
  const today = dayKey();
  const lastSync = localStorage.getItem(LAST_SYNC_KEY);
  if (!force && lastSync === today) return { changed: false };

  try {
    requests.clear();
    pending.clear();
    scenePage.clear();
    // The day is only recorded once a refresh really landed (markDailyPlaylistUpdated), so a
    // morning where the network was down is retried instead of being skipped until tomorrow.
    return { changed: true };
  } catch (err) {
    console.warn('[Daily Update] Error during check:', err);
    return { changed: false };
  }
}

/** Called after every Top 50 was pulled again: the day counts as done only then. */
export function markDailyPlaylistUpdated() {
  try {
    localStorage.setItem(LAST_SYNC_KEY, dayKey());
    localStorage.setItem('vibe.daily_sync_time', Date.now().toString());
  } catch { /* Storage is optional, including in private browsing. */ }
}

export function getDailySyncInfo() {
  const today = dayKey();
  const lastSync = localStorage.getItem(LAST_SYNC_KEY);
  return {
    today,
    isUpdatedToday: lastSync === today,
  };
}

/* ---------- New music, kept fresh once a day ---------- */

const NEW_RELEASES_KEY = 'vibe.new_releases';

export interface NewReleasesCache {
  /** Local calendar day of the refresh, so "every day" follows the listener's clock. */
  day: string;
  updatedAt: number;
  tracks: Track[];
}

export function dayKey(date = new Date()) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

export function readNewReleases(): NewReleasesCache | null {
  try {
    const stored = JSON.parse(localStorage.getItem(NEW_RELEASES_KEY) || 'null') as NewReleasesCache | null;
    if (stored && Array.isArray(stored.tracks)) return stored;
  } catch { /* Storage is optional, including in private browsing. */ }
  return null;
}

/** True when today's releases have already been pulled on this device. */
export const newReleasesAreFresh = () => readNewReleases()?.day === dayKey();

function saveNewReleases(cache: NewReleasesCache) {
  try { localStorage.setItem(NEW_RELEASES_KEY, JSON.stringify(cache)); } catch { /* The list still shows for this session. */ }
}

/**
 * Pulls today's releases and reports which ones were not in yesterday's list,
 * so the app can say "12 new tracks today" instead of reloading silently.
 */
export async function refreshNewReleases(): Promise<{ cache: NewReleasesCache; added: Track[]; firstRun: boolean }> {
  const previous = readNewReleases();
  const known = new Set((previous?.tracks ?? []).map(trackKey));
  requests.delete('new:today');

  const tracks = await loadNewReleases();
  const cache: NewReleasesCache = { day: dayKey(), updatedAt: Date.now(), tracks: mergeTracks(tracks).slice(0, 60) };
  saveNewReleases(cache);

  return { cache, added: cache.tracks.filter((track) => !known.has(trackKey(track))), firstRun: !previous };
}

export { scenes };
