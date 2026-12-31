import { sceneById } from '../data';
import type { Track } from '../types';
import { trackKey } from './catalog';

/**
 * The taste engine behind "Made for you".
 *
 * It keeps a small, positive-only profile of what the listener actually does: what they
 * play, what they skip before 30 seconds, and what they like. Scores are weighted by
 * artist first, then scene, with a penalty for repeating something that just played.
 * Nothing here needs a server or an account: the profile lives in localStorage.
 */

export interface TasteProfile {
  version: 1;
  /** Plays per artist, keyed by lowercased name. */
  artists: Record<string, number>;
  /** Plays per Top 50 scene. */
  scenes: Record<string, number>;
  /** Plays per song. */
  played: Record<string, number>;
  /** Skips per song. */
  skipped: Record<string, number>;
  /** Most recent track keys, newest first: stops a mix from repeating itself. */
  recent: string[];
  updatedAt: number;
}

export const emptyTaste = (): TasteProfile => ({
  version: 1, artists: {}, scenes: {}, played: {}, skipped: {}, recent: [], updatedAt: 0,
});

const DAY = 86400000;
const artistKey = (track: Track) => track.artist.toLowerCase().trim();

/** Old taste fades: after three quiet weeks every weight is halved. */
function refreshed(profile: TasteProfile): TasteProfile {
  if (!profile.updatedAt || Date.now() - profile.updatedAt < 21 * DAY) return profile;
  const halve = (map: Record<string, number>) =>
    Object.fromEntries(Object.entries(map).map(([key, value]) => [key, value * 0.5]));
  return {
    ...profile, artists: halve(profile.artists), scenes: halve(profile.scenes),
    played: halve(profile.played), skipped: halve(profile.skipped),
  };
}

const copy = (profile: TasteProfile): TasteProfile => ({
  ...profile,
  artists: { ...profile.artists }, scenes: { ...profile.scenes },
  played: { ...profile.played }, skipped: { ...profile.skipped },
  recent: [...profile.recent],
});

/** A finished track (or one played well past the skip line) teaches the taste its artist. */
export function recordPlay(profile: TasteProfile, track: Track): TasteProfile {
  const next = copy(refreshed(profile));
  const artist = artistKey(track);
  next.artists[artist] = Math.min(60, (next.artists[artist] ?? 0) + 1);
  next.scenes[track.sceneId] = Math.min(60, (next.scenes[track.sceneId] ?? 0) + 1);
  const key = trackKey(track);
  next.played[key] = (next.played[key] ?? 0) + 1;
  next.recent = [key, ...next.recent.filter((item) => item !== key)].slice(0, 40);
  next.updatedAt = Date.now();
  return next;
}

/** Skipping early is a signal too: the song drops, the artist loses a little weight. */
export function recordSkip(profile: TasteProfile, track: Track): TasteProfile {
  const next = copy(refreshed(profile));
  const key = trackKey(track);
  next.skipped[key] = Math.min(10, (next.skipped[key] ?? 0) + 1);
  const artist = artistKey(track);
  next.artists[artist] = Math.max(-3, (next.artists[artist] ?? 0) - 0.4);
  next.updatedAt = Date.now();
  return next;
}

/** A like is worth two plays. */
export function recordLike(profile: TasteProfile, track: Track): TasteProfile {
  const next = copy(refreshed(profile));
  const artist = artistKey(track);
  next.artists[artist] = Math.min(60, (next.artists[artist] ?? 0) + 2);
  next.scenes[track.sceneId] = Math.min(60, (next.scenes[track.sceneId] ?? 0) + 2);
  next.updatedAt = Date.now();
  return next;
}

/** Deterministic per-day jitter, so the same taste produces a fresh order each morning. */
function hash(text: string) {
  let value = 2166136261;
  for (let index = 0; index < text.length; index++) {
    value ^= text.charCodeAt(index);
    value = Math.imul(value, 16777619);
  }
  return value >>> 0;
}

const today = () => new Date().toISOString().slice(0, 10);

function dailyNoise(track: Track, salt: string) {
  return (hash(`${salt}:${today()}:${trackKey(track)}`) % 1000) / 1000 * 5;
}

/** How much this song fits the profile, with repeats and skips pushing it down. */
export function tasteScore(track: Track, profile: TasteProfile): number {
  const key = trackKey(track);
  const artist = profile.artists[artistKey(track)] ?? 0;
  const scene = profile.scenes[track.sceneId] ?? 0;
  const plays = profile.played[key] ?? 0;
  const skips = profile.skipped[key] ?? 0;
  const recentIndex = profile.recent.indexOf(key);
  const popularity = Math.log10((track.plays || 0) + 10) * 3;
  const released = track.releaseDate ? Date.parse(track.releaseDate) : Number.NaN;
  const freshness = Number.isFinite(released)
    ? Math.max(0, 1 - (Date.now() - released) / (90 * DAY)) * 8
    : 0;
  // Anything the listener has actually engaged with comes before unknown chart entries.
  const signal = artist > 0 || scene >= 1;
  const knownBonus = signal && skips < 2 ? 40 : 0;
  // Taste leads, popularity nudges, and the charts' own ranking never overrules a favourite.
  return artist * 4 + scene * 2 + popularity + freshness + knownBonus
    - Math.min(plays, 4) * 2 - skips * 7
    - (recentIndex >= 0 ? Math.max(0, 6 - recentIndex * 0.8) : 0);
}

/** Hand-picks the best songs while keeping one artist from taking over the list. */
function diversify(
  tracks: Track[], score: (track: Track) => number, size: number, perArtist = 2,
): Track[] {
  const sorted = [...tracks].sort((a, b) => score(b) - score(a));
  const seen = new Map<string, number>();
  const picked: Track[] = [];
  for (const track of sorted) {
    const artist = artistKey(track);
    const count = seen.get(artist) ?? 0;
    if (count >= perArtist) continue;
    seen.set(artist, count + 1);
    picked.push(track);
    if (picked.length >= size) break;
  }
  return picked;
}

const SCENE_ENERGY: Record<string, number> = {
  dance: 1, electro: 0.95, rap: 0.92, afro: 0.9, reggaeton: 0.9, rock: 0.85, funk: 0.82,
  pop: 0.76, global: 0.7, alternative: 0.7, fulltracks: 0.62, rnb: 0.6, country: 0.55,
  reggae: 0.5, jazz: 0.42, new: 0.65, search: 0.6, radio: 0.7,
};

const HIGH_ENERGY = /\b(energ|hype|motivat|workout|gym|power|upbeat|happy|party|run|drive|focus|study|banger|phonk|hard|fast)\b/i;
const LOW_ENERGY = /\b(chill|calm|sleep|sad|ambient|slow|acoustic|mellow|lo-?fi|night|piano|ballad)\b/i;

/** 0 = a lullaby, 1 = a workout record. Derived from the scene and the release's own mood text. */
export function energyOf(track: Track): number {
  const base = SCENE_ENERGY[track.sceneId] ?? 0.6;
  const text = `${track.mood ?? ''} ${track.title} ${track.album}`;
  const boost = HIGH_ENERGY.test(text) ? 0.2 : 0;
  const drop = LOW_ENERGY.test(text) ? 0.35 : 0;
  return Math.max(0, Math.min(1.2, base + boost - drop));
}

/** The mix the listener hears first: their taste, rotated a little every day. */
export function buildTasteMix(catalog: Track[], profile: TasteProfile, size = 40): Track[] {
  return diversify(catalog, (track) => tasteScore(track, profile) + dailyNoise(track, 'mix'), size);
}

/** Motivation: the high-energy half of the catalog, still ordered by taste. */
export function buildMotivation(catalog: Track[], profile: TasteProfile, size = 35): Track[] {
  // Never fall back to the whole catalog: a small library still keeps its quiet tracks out.
  const energetic = catalog.filter((track) => energyOf(track) >= 0.62);
  const rankedByEnergy = [...catalog].sort((a, b) => energyOf(b) - energyOf(a));
  const pool = energetic.length >= 10
    ? energetic
    : rankedByEnergy.slice(0, Math.max(1, Math.min(10, Math.ceil(catalog.length * 0.6))));
  return diversify(
    pool,
    (track) => energyOf(track) * 120 + tasteScore(track, profile) * 0.9 + dailyNoise(track, 'motivation'),
    size,
  );
}

/** Today's releases, ranked against the taste instead of by chart position. */
export function buildFreshForYou(releases: Track[], profile: TasteProfile, size = 30): Track[] {
  return diversify(releases, (track) => tasteScore(track, profile), size);
}

/** One line for the section header: which parts of the taste are driving the mix. */
export function tasteHighlights(profile: TasteProfile, count = 2): string {
  const plays = Object.values(profile.played).reduce((sum, value) => sum + value, 0);
  const scenes = Object.entries(profile.scenes)
    .filter(([, weight]) => weight > 0)
    .sort((a, b) => b[1] - a[1])
    .slice(0, count)
    .map(([id]) => sceneById(id)?.short)
    .filter((name): name is string => Boolean(name));
  if (!scenes.length) return plays ? 'Learning from your first plays' : 'Play something and it starts learning';
  return `Leaning on ${scenes.join(' + ')}`;
}
