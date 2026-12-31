import type { Artist, Track, UserPlaylist } from '../types';
import { getDeviceId, mirrorFollow, mirrorLike, mirrorPlaylistCreate, mirrorPlaylistTrack } from './cloud';
import { trackKey } from './catalog';

/**
 * Two-way library sync with the account-less backend.
 *
 * There is no login: the device id already stored for the event mirror *is* the
 * account. On start-up the app pulls that library, merges it with what is on this
 * device (union, local copy wins for playback data), and pushes whatever only exists
 * locally. If no backend answers, sync reports `local-only` and changes nothing.
 */

export interface LocalLibrary {
  likes: Track[];
  playlists: UserPlaylist[];
  follows: Artist[];
}

export interface SyncOutcome {
  status: 'merged' | 'local-only';
  likes: Track[];
  playlists: UserPlaylist[];
  follows: Artist[];
  /** Items that only existed on the server and are now on this device. */
  pulled: number;
  /** Items that only existed on this device and are now on the server. */
  pushed: number;
}

export interface ListeningInsights {
  plays: number;
  skips: number;
  minutes: number;
  skipRate: number;
  likes: number;
  distinctTracks: number;
  distinctArtists: number;
  firstPlayedAt: number | null;
  topArtists: { artistId: string; name: string; photo: string | null; plays: number }[];
  topTracks: { id: string; title: string; artist: string; artwork: string | null; plays: number }[];
  days: { day: string; plays: number; listenedMs: number }[];
}

const TIMEOUT_MS = 6000;

async function call(path: string, init: RequestInit = {}): Promise<Response | null> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const response = await fetch(path, { ...init, signal: controller.signal });
    return response.ok ? response : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

interface SyncPayload {
  likes?: Track[];
  follows?: { id: string; name: string; photo: string | null }[];
  playlists?: { id: string; name: string; description?: string; tracks?: Track[]; createdAt?: number }[];
}

export async function runCloudSync(local: LocalLibrary): Promise<SyncOutcome> {
  const localOnly: SyncOutcome = { status: 'local-only', ...local, pulled: 0, pushed: 0 };
  const device = getDeviceId();
  if (!device) return localOnly;

  const created = await call('/api/users', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ deviceId: device }),
  });
  if (!created) return localOnly;

  const response = await call(`/api/users/${encodeURIComponent(device)}/sync`);
  if (!response) return localOnly;

  let payload: SyncPayload;
  try {
    payload = (await response.json()) as SyncPayload;
  } catch {
    return localOnly;
  }

  let pulled = 0;
  let pushed = 0;

  /* likes: local copy wins (it carries the stream URL), server adds what is new */
  const localLikeKeys = new Map(local.likes.map((track) => [trackKey(track), track]));
  const likes = [...local.likes];
  for (const track of payload.likes ?? []) {
    const key = trackKey(track);
    if (!localLikeKeys.has(key)) {
      localLikeKeys.set(key, track);
      likes.push(track);
      pulled += 1;
    }
  }
  const remoteLikeKeys = new Set((payload.likes ?? []).map((track) => trackKey(track)));
  for (const track of local.likes) {
    if (!remoteLikeKeys.has(trackKey(track))) {
      mirrorLike(track, true);
      pushed += 1;
    }
  }

  /* playlists: same id means the same playlist; tracks are unioned in local order */
  const playlists = [...local.playlists];
  for (const remote of payload.playlists ?? []) {
    const existingIndex = playlists.findIndex((playlist) => playlist.id === remote.id);
    const remoteTracks = remote.tracks ?? [];
    if (existingIndex === -1) {
      playlists.push({
        id: remote.id,
        name: remote.name,
        description: remote.description ?? '',
        tracks: remoteTracks,
        createdAt: remote.createdAt ?? Date.now(),
      });
      pulled += 1;
      continue;
    }
    const existing = playlists[existingIndex];
    const keys = new Set(existing.tracks.map(trackKey));
    const extra = remoteTracks.filter((track) => !keys.has(trackKey(track)));
    if (extra.length) {
      playlists[existingIndex] = { ...existing, tracks: [...existing.tracks, ...extra] };
      pulled += extra.length;
    }
  }
  const remotePlaylistIds = new Set((payload.playlists ?? []).map((playlist) => playlist.id));
  for (const playlist of local.playlists) {
    if (remotePlaylistIds.has(playlist.id)) continue;
    mirrorPlaylistCreate(playlist);
    playlist.tracks.forEach((track) => mirrorPlaylistTrack(playlist, track, true));
    pushed += 1 + playlist.tracks.length;
  }

  /* follows: union by artist id */
  const follows = [...local.follows];
  const knownFollows = new Set(follows.map((artist) => artist.id));
  for (const remote of payload.follows ?? []) {
    if (knownFollows.has(remote.id)) continue;
    knownFollows.add(remote.id);
    follows.push({
      id: remote.id,
      name: remote.name,
      handle: remote.name,
      photo: remote.photo ?? '',
      genre: '',
    });
    pulled += 1;
  }
  const remoteFollowIds = new Set((payload.follows ?? []).map((artist) => artist.id));
  for (const artist of local.follows) {
    if (!remoteFollowIds.has(artist.id)) {
      mirrorFollow(artist, true);
      pushed += 1;
    }
  }

  return { status: 'merged', likes, playlists, follows, pulled, pushed };
}

export async function fetchInsights(): Promise<ListeningInsights> {
  const device = getDeviceId();
  if (!device) throw new Error('This device has no listener id yet.');
  const response = await call(`/api/users/${encodeURIComponent(device)}/insights`);
  if (!response) throw new Error('Listening insights live on the AGHANI server, and this build has no backend or cannot reach it.');
  return (await response.json()) as ListeningInsights;
}
