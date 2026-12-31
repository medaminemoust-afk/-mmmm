import { Router } from 'express';
import type { Request, Response } from 'express';
import type { Database } from './db';
import { createRepo, type ArtistInput, type TrackInput } from './repo';
import { getLyrics } from './lyrics';

const text = (value: unknown) => (typeof value === 'string' ? value : undefined);
const number = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : undefined);
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
const fail = (res: Response, status: number, error: string) => {
  res.status(status).json({ error });
  return null;
};

/** Express 5 types route params as string | string[]; only the first value is meaningful. */
const p = (value: string | string[]) => (Array.isArray(value) ? value[0] : value) ?? '';

function readTrack(value: unknown): TrackInput | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Record<string, unknown>;
  const id = text(raw.id) ?? '';
  const title = text(raw.title) ?? '';
  const artist = text(raw.artist) ?? '';
  if (!id || !title) return null;
  return {
    id, title, artist,
    artistId: text(raw.artistId),
    artistHandle: text(raw.artistHandle),
    artistPhoto: text(raw.artistPhoto),
    album: text(raw.album),
    artwork: text(raw.artwork),
    duration: number(raw.duration),
    sceneId: text(raw.sceneId),
    releaseDate: text(raw.releaseDate),
    explicit: raw.explicit === true,
    fullLength: raw.fullLength === true,
    source: text(raw.source),
    audioUrl: text(raw.audioUrl),
    externalUrl: text(raw.externalUrl),
    plays: number(raw.plays),
    favorites: number(raw.favorites),
    mood: text(raw.mood),
    youtubeId: text(raw.youtubeId),
  };
}

function readArtist(value: unknown): ArtistInput | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Record<string, unknown>;
  const id = text(raw.id) ?? '';
  if (!id) return null;
  return { id, name: text(raw.name) ?? id, image: text(raw.image) };
}

export function createApi(database: Database) {
  const repo = createRepo(database);
  const api = Router();

  /** Operational view: real row counts, never fabricated numbers. */
  api.get('/stats', (_req: Request, res: Response) => {
    res.json({ schemaVersion: database.version, ...repo.stats() });
  });

  /**
   * Lyrics for a track: time-synced LRC when the source has it.
   * Lookup is by track metadata, so a remix may occasionally match its original.
   */
  api.get('/lyrics', async (req: Request, res: Response) => {
    const title = text(req.query.title) ?? '';
    if (!title.trim()) return fail(res, 400, 'title is required');
    try {
      const payload = await getLyrics({
        title,
        artist: text(req.query.artist),
        album: text(req.query.album),
        duration: number(Number(req.query.duration)),
      });
      res.set('Cache-Control', 'public, max-age=600');
      return res.json(payload);
    } catch (error) {
      return fail(res, 502, message(error));
    }
  });

  /** Device-id pseudo-user: created on first use, refreshed on every call. */
  api.post('/users', (req: Request, res: Response) => {
    const deviceId = text(req.body?.deviceId) ?? '';
    if (!deviceId) return fail(res, 400, 'deviceId is required');
    try {
      return res.json(repo.ensureUser(deviceId, text(req.body?.displayName)));
    } catch (error) {
      return fail(res, 400, message(error));
    }
  });

  api.get('/users/:userId/library', (req: Request, res: Response) => {
    if (!repo.hasUser(p(req.params.userId))) return fail(res, 404, 'user not found');
    return res.json(repo.library(p(req.params.userId)));
  });

  /** Full, playable library for a second device (likes, follows, playlist tracks). */
  api.get('/users/:userId/sync', (req: Request, res: Response) => {
    if (!repo.hasUser(p(req.params.userId))) return fail(res, 404, 'user not found');
    return res.json(repo.syncState(p(req.params.userId)));
  });

  /** Aggregates computed from real stored events; nothing here is estimated. */
  api.get('/users/:userId/insights', (req: Request, res: Response) => {
    if (!repo.hasUser(p(req.params.userId))) return fail(res, 404, 'user not found');
    return res.json(repo.insights(p(req.params.userId)));
  });

  api.post('/users/:userId/likes', (req: Request, res: Response) => {
    if (!repo.hasUser(p(req.params.userId))) return fail(res, 404, 'user not found');
    const track = readTrack(req.body?.track);
    if (!track) return fail(res, 400, 'track is required');
    const liked = req.body?.liked !== false;
    try {
      repo.setLike(p(req.params.userId), track, liked);
      return res.json({ trackId: track.id, liked });
    } catch (error) {
      return fail(res, 400, message(error));
    }
  });

  api.post('/users/:userId/follows', (req: Request, res: Response) => {
    if (!repo.hasUser(p(req.params.userId))) return fail(res, 404, 'user not found');
    const artist = readArtist(req.body?.artist);
    if (!artist) return fail(res, 400, 'artist is required');
    const following = req.body?.following !== false;
    try {
      repo.setFollow(p(req.params.userId), artist, following);
      return res.json({ artistId: artist.id, following });
    } catch (error) {
      return fail(res, 400, message(error));
    }
  });

  api.post('/users/:userId/playlists', (req: Request, res: Response) => {
    if (!repo.hasUser(p(req.params.userId))) return fail(res, 404, 'user not found');
    const name = text(req.body?.name) ?? '';
    if (!name.trim()) return fail(res, 400, 'name is required');
    try {
      return res.json(repo.createPlaylist(p(req.params.userId), {
        id: text(req.body?.id), name, description: text(req.body?.description),
      }));
    } catch (error) {
      return fail(res, 400, message(error));
    }
  });

  api.post('/users/:userId/playlists/:playlistId/tracks', (req: Request, res: Response) => {
    if (!repo.hasUser(p(req.params.userId))) return fail(res, 404, 'user not found');
    const track = readTrack(req.body?.track);
    if (!track) return fail(res, 400, 'track is required');
    const added = req.body?.added !== false;
    try {
      repo.addPlaylistTrack(p(req.params.userId), p(req.params.playlistId), track, added);
      return res.json({ playlistId: p(req.params.playlistId), trackId: track.id, added });
    } catch (error) {
      return fail(res, 404, message(error));
    }
  });

  api.delete('/users/:userId/playlists/:playlistId', (req: Request, res: Response) => {
    if (!repo.hasUser(p(req.params.userId))) return fail(res, 404, 'user not found');
    return res.json({ deleted: repo.deletePlaylist(p(req.params.userId), p(req.params.playlistId)) });
  });

  /**
   * One event endpoint for the whole listening history.
   * play / skip / search are stored in their own tables, everything else in `events`.
   */
  api.post('/users/:userId/events', (req: Request, res: Response) => {
    if (!repo.hasUser(p(req.params.userId))) return fail(res, 404, 'user not found');
    const type = text(req.body?.type) ?? '';
    const track = readTrack(req.body?.track);
    const options = {
      positionMs: number(req.body?.positionMs),
      listenedMs: number(req.body?.listenedMs),
      completed: req.body?.completed === true,
      sessionId: text(req.body?.sessionId),
      resultCount: number(req.body?.resultCount),
      payload: (req.body?.payload && typeof req.body.payload === 'object') ? req.body.payload as Record<string, unknown> : undefined,
      track: track ?? undefined,
    };

    try {
      switch (type) {
        case 'play':
          if (!track) return fail(res, 400, 'track is required for play');
          repo.recordPlay(p(req.params.userId), track, options);
          break;
        case 'skip':
          if (!track) return fail(res, 400, 'track is required for skip');
          repo.recordSkip(p(req.params.userId), track, options.positionMs);
          break;
        case 'listen':
          if (!track) return fail(res, 400, 'track is required for listen');
          repo.recordListening(p(req.params.userId), track, options.listenedMs);
          break;
        case 'search': {
          const query = text(req.body?.query) ?? '';
          if (!query.trim()) return fail(res, 400, 'query is required for search');
          repo.recordSearch(p(req.params.userId), query, options.resultCount);
          break;
        }
        default:
          if (!type) return fail(res, 400, 'type is required');
          repo.recordEvent(p(req.params.userId), type, options);
      }
      return res.status(202).json({ recorded: type });
    } catch (error) {
      return fail(res, 400, message(error));
    }
  });

  return api;
}
