/**
 * Schema history for the AGHANI data layer.
 *
 * Rules:
 *  - Never edit a migration that has shipped: add a new one.
 *  - Each migration runs once, inside a transaction, tracked in schema_migrations.
 *  - Cross-device ids stay opaque (device id, provider track id); the server never
 *    invents catalog ids for tracks.
 */

export interface Migration {
  version: number;
  name: string;
  sql: string;
}

export const migrations: Migration[] = [
  {
    version: 1,
    name: 'catalog, users and library',
    sql: `
      CREATE TABLE users (
        id TEXT PRIMARY KEY,
        display_name TEXT,
        created_at INTEGER NOT NULL,
        last_seen_at INTEGER NOT NULL
      );

      CREATE TABLE artists (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        bio TEXT,
        image TEXT,
        genres TEXT,
        country TEXT,
        followers INTEGER NOT NULL DEFAULT 0,
        popularity REAL NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE albums (
        id TEXT PRIMARY KEY,
        artist_id TEXT REFERENCES artists(id) ON DELETE SET NULL,
        title TEXT NOT NULL,
        cover TEXT,
        release_date TEXT,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE tracks (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        artist_id TEXT REFERENCES artists(id) ON DELETE SET NULL,
        album_id TEXT REFERENCES albums(id) ON DELETE SET NULL,
        duration INTEGER,
        genre TEXT,
        subgenre TEXT,
        release_date TEXT,
        source TEXT NOT NULL DEFAULT 'unknown',
        artwork TEXT,
        language TEXT,
        explicit INTEGER NOT NULL DEFAULT 0,
        quality TEXT,
        available INTEGER NOT NULL DEFAULT 1,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE likes (
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        track_id TEXT NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (user_id, track_id)
      );

      CREATE TABLE follows (
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        artist_id TEXT NOT NULL REFERENCES artists(id) ON DELETE CASCADE,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (user_id, artist_id)
      );

      CREATE TABLE playlists (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        description TEXT,
        is_public INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE playlist_tracks (
        playlist_id TEXT NOT NULL REFERENCES playlists(id) ON DELETE CASCADE,
        track_id TEXT NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
        position INTEGER NOT NULL DEFAULT 0,
        added_at INTEGER NOT NULL,
        PRIMARY KEY (playlist_id, track_id)
      );

      CREATE INDEX idx_tracks_artist ON tracks(artist_id);
      CREATE INDEX idx_tracks_album ON tracks(album_id);
      CREATE INDEX idx_tracks_release ON tracks(release_date);
      CREATE INDEX idx_likes_track ON likes(track_id);
      CREATE INDEX idx_follows_artist ON follows(artist_id);
      CREATE INDEX idx_playlists_user ON playlists(user_id);
      CREATE INDEX idx_playlist_tracks_order ON playlist_tracks(playlist_id, position);
    `,
  },
  {
    version: 2,
    name: 'listening events',
    sql: `
      CREATE TABLE plays (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        track_id TEXT NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
        source TEXT,
        session_id TEXT,
        listened_ms INTEGER,
        completed INTEGER NOT NULL DEFAULT 0,
        started_at INTEGER NOT NULL
      );

      CREATE TABLE skips (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        track_id TEXT NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
        position_ms INTEGER,
        skipped_at INTEGER NOT NULL
      );

      CREATE TABLE events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        type TEXT NOT NULL,
        track_id TEXT,
        payload TEXT,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE searches (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        query TEXT NOT NULL,
        result_count INTEGER,
        created_at INTEGER NOT NULL
      );

      CREATE INDEX idx_plays_user_time ON plays(user_id, started_at);
      CREATE INDEX idx_plays_track ON plays(track_id);
      CREATE INDEX idx_skips_user_time ON skips(user_id, skipped_at);
      CREATE INDEX idx_events_user_time ON events(user_id, created_at);
      CREATE INDEX idx_searches_user_time ON searches(user_id, created_at);
    `,
  },
  {
    version: 3,
    name: 'playable track payload and measured listening time',
    sql: `
      ALTER TABLE tracks ADD COLUMN audio_url TEXT;
      ALTER TABLE tracks ADD COLUMN external_url TEXT;
      ALTER TABLE tracks ADD COLUMN scene_id TEXT;
      ALTER TABLE tracks ADD COLUMN artist_handle TEXT;
      ALTER TABLE tracks ADD COLUMN artist_photo TEXT;
      ALTER TABLE tracks ADD COLUMN full_length INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE tracks ADD COLUMN plays INTEGER;
      ALTER TABLE tracks ADD COLUMN favorites INTEGER;
      ALTER TABLE tracks ADD COLUMN mood TEXT;
      ALTER TABLE tracks ADD COLUMN youtube_id TEXT;

      CREATE TABLE listens (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        track_id TEXT NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
        ms INTEGER NOT NULL,
        created_at INTEGER NOT NULL
      );

      CREATE INDEX idx_listens_user_time ON listens(user_id, created_at);
    `,
  },
];
