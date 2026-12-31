import type { Artist, Track, UserPlaylist } from '../types';

/**
 * Writes the listener's activity to the AGHANI backend so the data layer has real
 * rows to recommend from later.
 *
 * Local storage stays the source of truth. This module is a strict fire-and-forget
 * mirror: if the API is missing (bundled APK, static build, offline, old server)
 * every call quietly does nothing and the app keeps working exactly as before.
 */

const DEVICE_KEY = 'vibe.device';
const BLOCK_MS = 5 * 60_000;
const RETRY_MS = 60_000;

let blockedUntil = 0;
let userPromise: Promise<string | null> | null = null;

export function getDeviceId(): string {
  return deviceId();
}

function deviceId(): string {
  try {
    const stored = localStorage.getItem(DEVICE_KEY);
    if (stored && /^[A-Za-z0-9_-]{8,100}$/.test(stored)) return stored;
    const created = (typeof crypto !== 'undefined' && crypto.randomUUID
      ? crypto.randomUUID()
      : `dev-${Date.now()}-${Math.random().toString(36).slice(2)}`)
      .replace(/[^A-Za-z0-9_-]/g, '')
      .slice(0, 64);
    localStorage.setItem(DEVICE_KEY, created);
    return created;
  } catch {
    return '';
  }
}

function trackPayload(track: Track) {
  return {
    id: track.id,
    title: track.title,
    artist: track.artist,
    artistId: track.artistId,
    album: track.album,
    artwork: track.artwork,
    duration: Number.isFinite(track.duration) ? Math.round(track.duration) : undefined,
    sceneId: track.sceneId,
    releaseDate: track.releaseDate,
    explicit: Boolean(track.explicit),
    fullLength: track.fullLength,
  };
}

/** Returns the HTTP status, or null when the mirror is skipped or unreachable. */
async function request(path: string, body: unknown): Promise<number | null> {
  if (Date.now() < blockedUntil) return null;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return null;
  try {
    const response = await fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      keepalive: true,
    });
    const type = response.headers.get('content-type') ?? '';
    const answeredByApi = type.includes('application/json');
    // A non-JSON 404 (or 405/501) means this build has no backend at all: stay local.
    // A JSON 404 is a real API answer (unknown playlist…) and must not silence the mirror.
    if ((response.status === 404 && !answeredByApi) || response.status === 405 || response.status === 501) {
      blockedUntil = Date.now() + BLOCK_MS;
    }
    if (response.status === 429) blockedUntil = Date.now() + RETRY_MS;
    return response.status;
  } catch {
    blockedUntil = Date.now() + RETRY_MS;
    return null;
  }
}

async function currentUser(): Promise<string | null> {
  if (userPromise) return userPromise;
  userPromise = (async () => {
    const id = deviceId();
    if (!id) return null;
    const status = await request('/api/users', { deviceId: id });
    return status !== null && status < 400 ? id : null;
  })();
  const resolved = await userPromise;
  if (!resolved) userPromise = null;
  return resolved;
}

async function authed(path: string, body: unknown): Promise<number | null> {
  const user = await currentUser();
  if (!user) return null;
  return request(`/api/users/${encodeURIComponent(user)}${path}`, body);
}

export function mirrorPlay(track: Track) {
  void authed('/events', { type: 'play', track: trackPayload(track) });
}

export function mirrorSkip(track: Track, positionMs?: number) {
  void authed('/events', { type: 'skip', track: trackPayload(track), positionMs });
}

export function mirrorListening(track: Track, listenedMs: number) {
  void authed('/events', { type: 'listen', track: trackPayload(track), listenedMs });
}

export function mirrorSearch(query: string, resultCount?: number) {
  if (!query.trim()) return;
  void authed('/events', { type: 'search', query, resultCount });
}

export function mirrorLike(track: Track, liked: boolean) {
  void authed('/likes', { track: trackPayload(track), liked });
}

export function mirrorFollow(artist: Artist, following: boolean) {
  void authed('/follows', { artist: { id: artist.id, name: artist.name, image: artist.photo }, following });
}

export function mirrorPlaylistCreate(playlist: UserPlaylist) {
  void authed('/playlists', { id: playlist.id, name: playlist.name, description: playlist.description });
}

/**
 * Playlists made offline (or by an older build) only exist locally, so a 404 means
 * "create it on the server first", not "there is no backend".
 */
export function mirrorPlaylistTrack(playlist: UserPlaylist, track: Track, added: boolean) {
  void (async () => {
    const path = `/playlists/${encodeURIComponent(playlist.id)}/tracks`;
    const body = { track: trackPayload(track), added };
    const status = await authed(path, body);
    if (status !== 404) return;
    await authed('/playlists', { id: playlist.id, name: playlist.name, description: playlist.description });
    await authed(path, body);
  })();
}
