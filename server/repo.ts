import type { Database } from './db';

/** What the app sends about a track: exactly the fields it actually knows. */
export interface TrackInput {
  id: string;
  title: string;
  artist: string;
  artistId?: string;
  artistHandle?: string;
  artistPhoto?: string;
  album?: string;
  artwork?: string;
  duration?: number;
  sceneId?: string;
  releaseDate?: string;
  explicit?: boolean;
  fullLength?: boolean;
  source?: string;
  audioUrl?: string;
  externalUrl?: string;
  plays?: number;
  favorites?: number;
  mood?: string;
  youtubeId?: string;
}

export interface ArtistInput {
  id: string;
  name: string;
  image?: string;
}

export interface PlaylistInput {
  id?: string;
  name: string;
  description?: string;
}

export interface EventOptions {
  positionMs?: number;
  listenedMs?: number;
  completed?: boolean;
  sessionId?: string;
  resultCount?: number;
  payload?: Record<string, unknown>;
}

/** A track as the app models it, rebuilt from the stored row. */
export interface StoredTrack {
  id: string;
  title: string;
  artist: string;
  artistId: string;
  artistHandle: string;
  artistPhoto: string;
  album: string;
  artwork: string;
  duration: number;
  audioUrl: string;
  externalUrl: string;
  sceneId: string;
  plays: number;
  favorites: number;
  fullLength: boolean;
  explicit: boolean;
  releaseDate?: string;
  mood?: string;
  youtubeId?: string;
}

const now = () => Date.now();

const clean = (value: unknown, max: number) => (typeof value === 'string' ? value.slice(0, max) : '');

const slug = (value: string) => value
  .toLowerCase()
  .normalize('NFKD')
  .replace(/[^\p{L}\p{N}]+/gu, '-')
  .replace(/^-|-$/g, '')
  .slice(0, 60);

/** A track id must be stable and opaque; provider ids are used as-is. */
export const isValidId = (value: string) => /^[A-Za-z0-9_:.-]{2,160}$/.test(value);

function trackSource(track: TrackInput) {
  if (track.source) return clean(track.source, 40);
  const prefix = track.id.includes(':') ? track.id.split(':')[0] : '';
  return prefix || 'unknown';
}

type TrackRow = {
  id: string; title: string; artist_id: string | null; artist_name: string | null;
  artist_handle: string | null; artist_photo: string | null; album_title: string | null;
  artwork: string | null; duration: number | null; audio_url: string | null; external_url: string | null;
  scene_id: string | null; plays: number | null; favorites: number | null; full_length: number;
  youtube_id: string | null; explicit: number; release_date: string | null; mood: string | null;
};

const TRACK_SELECT = `
  SELECT t.id, t.title, t.artist_id, a.name AS artist_name, t.artist_handle, t.artist_photo,
         ab.title AS album_title, t.artwork, t.duration, t.audio_url, t.external_url, t.scene_id,
         t.plays, t.favorites, t.full_length, t.youtube_id, t.explicit, t.release_date, t.mood
  FROM tracks t
  LEFT JOIN artists a ON a.id = t.artist_id
  LEFT JOIN albums ab ON ab.id = t.album_id
`;

function toStoredTrack(row: TrackRow): StoredTrack {
  return {
    id: row.id,
    title: row.title,
    artist: row.artist_name ?? 'Unknown artist',
    artistId: row.artist_id ?? '',
    artistHandle: row.artist_handle ?? '',
    artistPhoto: row.artist_photo ?? '',
    album: row.album_title ?? '',
    artwork: row.artwork ?? '',
    duration: Number(row.duration ?? 0),
    audioUrl: row.audio_url ?? '',
    externalUrl: row.external_url ?? '',
    sceneId: row.scene_id ?? '',
    plays: Number(row.plays ?? 0),
    favorites: Number(row.favorites ?? 0),
    fullLength: Boolean(row.full_length),
    explicit: Boolean(row.explicit),
    releaseDate: row.release_date ?? undefined,
    mood: row.mood ?? undefined,
    youtubeId: row.youtube_id ?? undefined,
  };
}

export function createRepo({ db }: Database) {
  /* ---------------- users ---------------- */

  function ensureUser(deviceId: string, displayName?: string) {
    const id = clean(deviceId, 100);
    if (!/^[A-Za-z0-9_-]{8,100}$/.test(id)) throw new Error('invalid device id');
    const stamp = now();
    db.prepare(`
      INSERT INTO users (id, display_name, created_at, last_seen_at) VALUES (?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        last_seen_at = excluded.last_seen_at,
        display_name = COALESCE(excluded.display_name, users.display_name)
    `).run(id, clean(displayName ?? '', 80) || null, stamp, stamp);
    return db.prepare('SELECT id, display_name AS displayName, created_at AS createdAt, last_seen_at AS lastSeenAt FROM users WHERE id = ?').get(id);
  }

  function hasUser(id: string) {
    return Boolean(db.prepare('SELECT 1 AS ok FROM users WHERE id = ?').get(id));
  }

  /* ---------------- catalog ---------------- */

  /** Upserts artist → album → track, so events and sync can always reference a real row. */
  function saveTrack(track: TrackInput) {
    const trackId = clean(track.id, 160);
    if (!isValidId(trackId)) throw new Error('invalid track id');
    const title = clean(track.title, 300) || 'Untitled';
    const artistName = clean(track.artist, 160) || 'Unknown artist';
    const artistId = isValidId(clean(track.artistId, 160)) ? clean(track.artistId, 160) : `artist:${slug(artistName)}`;
    const albumTitle = clean(track.album, 200);
    const artwork = clean(track.artwork, 600) || null;
    const releaseDate = clean(track.releaseDate, 40) || null;
    const stamp = now();

    db.prepare(`
      INSERT INTO artists (id, name, image, created_at) VALUES (?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        name = excluded.name,
        image = COALESCE(excluded.image, artists.image)
    `).run(artistId, artistName, clean(track.artistPhoto, 600) || null, stamp);

    let albumId: string | null = null;
    if (albumTitle) {
      albumId = `album:${slug(artistName)}:${slug(albumTitle)}`;
      db.prepare(`
        INSERT INTO albums (id, artist_id, title, cover, release_date, created_at) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          cover = COALESCE(excluded.cover, albums.cover),
          release_date = COALESCE(excluded.release_date, albums.release_date)
      `).run(albumId, artistId, albumTitle, artwork, releaseDate, stamp);
    }

    db.prepare(`
      INSERT INTO tracks (
        id, title, artist_id, album_id, duration, source, artwork, release_date, explicit, available,
        audio_url, external_url, scene_id, artist_handle, artist_photo, full_length, plays, favorites,
        mood, youtube_id, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        title = excluded.title,
        artist_id = excluded.artist_id,
        album_id = COALESCE(excluded.album_id, tracks.album_id),
        duration = COALESCE(excluded.duration, tracks.duration),
        artwork = COALESCE(excluded.artwork, tracks.artwork),
        release_date = COALESCE(excluded.release_date, tracks.release_date),
        explicit = excluded.explicit,
        audio_url = COALESCE(excluded.audio_url, tracks.audio_url),
        external_url = COALESCE(excluded.external_url, tracks.external_url),
        scene_id = COALESCE(excluded.scene_id, tracks.scene_id),
        artist_handle = COALESCE(excluded.artist_handle, tracks.artist_handle),
        artist_photo = COALESCE(excluded.artist_photo, tracks.artist_photo),
        full_length = excluded.full_length,
        plays = COALESCE(excluded.plays, tracks.plays),
        favorites = COALESCE(excluded.favorites, tracks.favorites),
        mood = COALESCE(excluded.mood, tracks.mood),
        youtube_id = COALESCE(excluded.youtube_id, tracks.youtube_id),
        available = 1,
        updated_at = excluded.updated_at
    `).run(
      trackId, title, artistId, albumId,
      typeof track.duration === 'number' && Number.isFinite(track.duration) ? Math.round(track.duration) : null,
      trackSource(track), artwork, releaseDate, track.explicit ? 1 : 0,
      clean(track.audioUrl, 1000) || null,
      clean(track.externalUrl, 1000) || null,
      clean(track.sceneId, 60) || null,
      clean(track.artistHandle, 120) || null,
      clean(track.artistPhoto, 600) || null,
      track.fullLength ? 1 : 0,
      typeof track.plays === 'number' && Number.isFinite(track.plays) ? Math.round(track.plays) : null,
      typeof track.favorites === 'number' && Number.isFinite(track.favorites) ? Math.round(track.favorites) : null,
      clean(track.mood, 40) || null,
      clean(track.youtubeId, 40) || null,
      stamp, stamp,
    );

    return { id: trackId, artistId, albumId };
  }

  /* ---------------- library ---------------- */

  function setLike(userId: string, track: TrackInput, liked: boolean) {
    saveTrack(track);
    if (liked) {
      db.prepare('INSERT INTO likes (user_id, track_id, created_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING')
        .run(userId, track.id, now());
    } else {
      db.prepare('DELETE FROM likes WHERE user_id = ? AND track_id = ?').run(userId, track.id);
    }
    return liked;
  }

  function setFollow(userId: string, artist: ArtistInput, following: boolean) {
    const artistId = clean(artist.id, 160);
    if (!isValidId(artistId)) throw new Error('invalid artist id');
    db.prepare(`
      INSERT INTO artists (id, name, image, created_at) VALUES (?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET name = excluded.name, image = COALESCE(excluded.image, artists.image)
    `).run(artistId, clean(artist.name, 160) || artistId, clean(artist.image, 600) || null, now());

    if (following) {
      const existing = db.prepare('SELECT 1 AS ok FROM follows WHERE user_id = ? AND artist_id = ?').get(userId, artistId);
      db.prepare('INSERT INTO follows (user_id, artist_id, created_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING')
        .run(userId, artistId, now());
      if (!existing) db.prepare('UPDATE artists SET followers = followers + 1 WHERE id = ?').run(artistId);
    } else {
      db.prepare('DELETE FROM follows WHERE user_id = ? AND artist_id = ?').run(userId, artistId);
    }
    return following;
  }

  function library(userId: string) {
    return {
      likes: db.prepare(`
        SELECT l.track_id AS trackId, l.created_at AS createdAt, t.title, t.artist_id AS artistId
        FROM likes l JOIN tracks t ON t.id = l.track_id
        WHERE l.user_id = ? ORDER BY l.created_at DESC LIMIT 1000
      `).all(userId),
      follows: db.prepare(`
        SELECT f.artist_id AS artistId, f.created_at AS createdAt, a.name
        FROM follows f JOIN artists a ON a.id = f.artist_id
        WHERE f.user_id = ? ORDER BY f.created_at DESC LIMIT 500
      `).all(userId),
      playlists: db.prepare(`
        SELECT p.id, p.name, p.description, p.is_public AS isPublic, p.created_at AS createdAt,
               (SELECT COUNT(*) FROM playlist_tracks pt WHERE pt.playlist_id = p.id) AS trackCount
        FROM playlists p WHERE p.user_id = ? ORDER BY p.created_at DESC
      `).all(userId),
    };
  }

  /* ---------------- playlists ---------------- */

  function createPlaylist(userId: string, input: PlaylistInput) {
    const id = isValidId(clean(input.id, 160)) ? clean(input.id, 160) : `playlist-${now()}`;
    const stamp = now();
    db.prepare(`
      INSERT INTO playlists (id, user_id, name, description, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET name = excluded.name, description = excluded.description, updated_at = excluded.updated_at
    `).run(id, userId, clean(input.name, 120) || 'New playlist', clean(input.description ?? '', 400) || null, stamp, stamp);
    return { id };
  }

  function addPlaylistTrack(userId: string, playlistId: string, track: TrackInput, added: boolean) {
    const owned = db.prepare('SELECT 1 AS ok FROM playlists WHERE id = ? AND user_id = ?').get(playlistId, userId);
    if (!owned) throw new Error('playlist not found');
    saveTrack(track);

    if (added) {
      const next = db.prepare('SELECT COALESCE(MAX(position), 0) + 1 AS position FROM playlist_tracks WHERE playlist_id = ?')
        .get(playlistId) as { position: number } | undefined;
      db.prepare(`
        INSERT INTO playlist_tracks (playlist_id, track_id, position, added_at) VALUES (?, ?, ?, ?)
        ON CONFLICT(playlist_id, track_id) DO NOTHING
      `).run(playlistId, track.id, next?.position ?? 1, now());
    } else {
      db.prepare('DELETE FROM playlist_tracks WHERE playlist_id = ? AND track_id = ?').run(playlistId, track.id);
    }
    db.prepare('UPDATE playlists SET updated_at = ? WHERE id = ?').run(now(), playlistId);
    return added;
  }

  function deletePlaylist(userId: string, playlistId: string) {
    const result = db.prepare('DELETE FROM playlists WHERE id = ? AND user_id = ?').run(playlistId, userId);
    return Number(result.changes) > 0;
  }

  /* ---------------- listening events ---------------- */

  function recordPlay(userId: string, track: TrackInput, options: EventOptions = {}) {
    saveTrack(track);
    db.prepare(`
      INSERT INTO plays (user_id, track_id, source, session_id, listened_ms, completed, started_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(
      userId, track.id, trackSource(track), clean(options.sessionId ?? '', 80) || null,
      typeof options.listenedMs === 'number' ? Math.max(0, Math.round(options.listenedMs)) : null,
      options.completed ? 1 : 0, now(),
    );
  }

  function recordSkip(userId: string, track: TrackInput, positionMs?: number) {
    saveTrack(track);
    db.prepare('INSERT INTO skips (user_id, track_id, position_ms, skipped_at) VALUES (?, ?, ?, ?)')
      .run(userId, track.id, typeof positionMs === 'number' ? Math.max(0, Math.round(positionMs)) : null, now());
  }

  /** Wall-clock time the audio actually played, reported in chunks by the app. */
  function recordListening(userId: string, track: TrackInput, ms?: number) {
    if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) return;
    saveTrack(track);
    db.prepare('INSERT INTO listens (user_id, track_id, ms, created_at) VALUES (?, ?, ?, ?)')
      .run(userId, track.id, Math.min(Math.round(ms), 15 * 60_000), now());
  }

  function recordSearch(userId: string, query: string, resultCount?: number) {
    const text = clean(query, 160);
    if (!text) return;
    db.prepare('INSERT INTO searches (user_id, query, result_count, created_at) VALUES (?, ?, ?, ?)')
      .run(userId, text, typeof resultCount === 'number' ? Math.round(resultCount) : null, now());
  }

  /** Anything else the app wants to log (artist visit, queue move, playlist play…). */
  function recordEvent(userId: string, type: string, options: EventOptions & { track?: TrackInput } = {}) {
    const eventType = clean(type, 60);
    if (!eventType) throw new Error('missing event type');
    if (options.track) saveTrack(options.track);
    db.prepare('INSERT INTO events (user_id, type, track_id, payload, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(
        userId, eventType, options.track?.id ?? null,
        options.payload ? JSON.stringify(options.payload).slice(0, 2000) : null, now(),
      );
  }

  /* ---------------- cross-device sync ---------------- */

  function playlistTracks(playlistId: string) {
    const rows = db.prepare(`
      ${TRACK_SELECT}
      JOIN playlist_tracks pt ON pt.track_id = t.id
      WHERE pt.playlist_id = ?
      ORDER BY pt.position, pt.added_at
    `).all(playlistId) as TrackRow[];
    return rows.map(toStoredTrack);
  }

  /** Everything a second device needs to rebuild this library, playable. */
  function syncState(userId: string) {
    const user = db.prepare(`
      SELECT id, display_name AS displayName, created_at AS createdAt
      FROM users WHERE id = ?
    `).get(userId);

    const likeRows = db.prepare(`
      ${TRACK_SELECT}
      JOIN likes l ON l.track_id = t.id
      WHERE l.user_id = ? ORDER BY l.created_at DESC LIMIT 2000
    `).all(userId) as TrackRow[];

    const follows = db.prepare(`
      SELECT f.artist_id AS id, COALESCE(a.name, f.artist_id) AS name, a.image AS photo, f.created_at AS createdAt
      FROM follows f LEFT JOIN artists a ON a.id = f.artist_id
      WHERE f.user_id = ? ORDER BY f.created_at DESC
    `).all(userId) as { id: string; name: string; photo: string | null; createdAt: number }[];

    const playlists = db.prepare(`
      SELECT id, name, description, created_at AS createdAt
      FROM playlists WHERE user_id = ? ORDER BY created_at DESC
    `).all(userId) as { id: string; name: string; description: string | null; createdAt: number }[];

    return {
      user: user ?? null,
      likes: likeRows.map(toStoredTrack),
      follows,
      playlists: playlists.map((playlist) => ({
        ...playlist,
        description: playlist.description ?? '',
        tracks: playlistTracks(playlist.id),
      })),
      serverTime: now(),
    };
  }

  /* ---------------- insights ---------------- */

  /**
   * Real aggregates only: plays, skips, likes and measured listen time.
   * No projected, estimated or invented numbers.
   */
  function insights(userId: string) {
    const row = (sql: string) => db.prepare(sql).get(userId) as Record<string, number | null> | undefined;

    const playTotals = row(`
      SELECT COUNT(*) AS plays, COALESCE(SUM(listened_ms), 0) AS listenedMs,
             COUNT(DISTINCT track_id) AS tracks
      FROM plays WHERE user_id = ?
    `);
    const listenTotals = row('SELECT COALESCE(SUM(ms), 0) AS ms FROM listens WHERE user_id = ?');
    const skipTotals = row('SELECT COUNT(*) AS skips FROM skips WHERE user_id = ?');
    const likeTotals = row('SELECT COUNT(*) AS likes FROM likes WHERE user_id = ?');
    const firstPlay = row('SELECT MIN(started_at) AS first FROM plays WHERE user_id = ?');

    const playCount = Number(playTotals?.plays ?? 0);
    const skipCount = Number(skipTotals?.skips ?? 0);
    const listenedMs = Number(playTotals?.listenedMs ?? 0) + Number(listenTotals?.ms ?? 0);

    const topArtists = db.prepare(`
      SELECT t.artist_id AS artistId, COALESCE(a.name, 'Unknown artist') AS name, a.image AS photo,
             COUNT(*) AS plays, MAX(p.started_at) AS lastPlayedAt
      FROM plays p
      JOIN tracks t ON t.id = p.track_id
      LEFT JOIN artists a ON a.id = t.artist_id
      WHERE p.user_id = ?
      GROUP BY t.artist_id
      ORDER BY plays DESC, lastPlayedAt DESC
      LIMIT 10
    `).all(userId);

    const topTracks = db.prepare(`
      SELECT t.id, t.title, t.artwork, COALESCE(a.name, 'Unknown artist') AS artist, COUNT(*) AS plays
      FROM plays p
      JOIN tracks t ON t.id = p.track_id
      LEFT JOIN artists a ON a.id = t.artist_id
      WHERE p.user_id = ?
      GROUP BY t.id
      ORDER BY plays DESC
      LIMIT 10
    `).all(userId);

    const days = db.prepare(`
      SELECT date(p.started_at / 1000, 'unixepoch') AS day,
             COUNT(*) AS plays,
             COALESCE(SUM(p.listened_ms), 0) AS listenedMs
      FROM plays p
      WHERE p.user_id = ? AND p.started_at >= ?
      GROUP BY day ORDER BY day
    `).all(userId, now() - 14 * 86_400_000);

    const distinctArtists = db.prepare(`
      SELECT COUNT(DISTINCT t.artist_id) AS n
      FROM plays p JOIN tracks t ON t.id = p.track_id WHERE p.user_id = ?
    `).get(userId) as { n: number } | undefined;

    return {
      plays: playCount,
      skips: skipCount,
      minutes: Math.round(listenedMs / 60_000),
      skipRate: playCount + skipCount ? skipCount / (playCount + skipCount) : 0,
      likes: Number(likeTotals?.likes ?? 0),
      distinctTracks: Number(playTotals?.tracks ?? 0),
      distinctArtists: Number(distinctArtists?.n ?? 0),
      firstPlayedAt: firstPlay?.first ?? null,
      topArtists,
      topTracks,
      days,
    };
  }

  /* ---------------- operational ---------------- */

  function stats() {
    const count = (table: string) => {
      const row = db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number } | undefined;
      return Number(row?.n ?? 0);
    };
    return {
      users: count('users'), artists: count('artists'), albums: count('albums'), tracks: count('tracks'),
      likes: count('likes'), follows: count('follows'), playlists: count('playlists'),
      plays: count('plays'), skips: count('skips'), events: count('events'), searches: count('searches'),
    };
  }

  return {
    ensureUser, hasUser, saveTrack, setLike, setFollow, library,
    createPlaylist, addPlaylistTrack, deletePlaylist,
    recordPlay, recordSkip, recordListening, recordSearch, recordEvent,
    syncState, insights, stats,
  };
}

export type Repo = ReturnType<typeof createRepo>;
