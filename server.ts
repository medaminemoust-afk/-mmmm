import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import cors from 'cors';
import fs from 'fs';
import path from 'path';
import { Readable } from 'stream';
import { fileURLToPath } from 'url';
import ytdl from '@distube/ytdl-core';
import { openDatabase } from './server/db';
import { createApi } from './server/api';
import { loadSpotifyChart } from './server/charts';

process.env.YTDL_NO_UPDATE = process.env.YTDL_NO_UPDATE || '1';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

interface CachedVideo {
  videoId: string;
  title: string;
  duration?: number;
  thumbnail?: string;
  timestamp: number;
}

const searchCache = new Map<string, CachedVideo>();
const CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours

const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

interface AudioStream {
  url: string;
  type: string;
  timestamp: number;
}

const audioStreams = new Map<string, AudioStream>();
const STREAM_TTL_MS = 20 * 60 * 1000; // googlevideo links expire, refresh after 20 minutes

/** Extracts the direct audio-only URL of a video so the app can stream the whole song. */
async function resolveAudioStream(videoId: string): Promise<AudioStream> {
  const cached = audioStreams.get(videoId);
  if (cached && Date.now() - cached.timestamp < STREAM_TTL_MS) return cached;

  const info = await ytdl.getInfo(videoId, {
    requestOptions: { headers: { 'User-Agent': BROWSER_UA, 'Accept-Language': 'en-US,en;q=0.9' } },
  });
  const format = ytdl.chooseFormat(info.formats, { quality: 'highestaudio', filter: 'audioonly' });
  if (!format?.url) throw new Error('No audio-only format available');

  const entry: AudioStream = {
    url: format.url,
    type: String(format.mimeType || 'audio/mp4').split(';')[0],
    timestamp: Date.now(),
  };
  audioStreams.set(videoId, entry);
  return entry;
}

const audiusCache = new Map<string, string | null>();

const normalize = (value: string) => value
  .toLowerCase()
  .replace(/\((?:[^)]*)\)|\[(?:[^\]]*)\]/g, ' ')
  .replace(/[^a-z0-9]+/g, ' ')
  .trim();

/**
 * YouTube refuses to hand out audio when the server sits on a flagged IP.
 * Audius hosts full-length uploads of the same songs and allows direct streaming.
 */
async function findAudiusStream(artist: string, title: string): Promise<string | null> {
  const key = `${artist}|${title}`.toLowerCase();
  if (audiusCache.has(key)) return audiusCache.get(key) ?? null;

  try {
    const query = `${artist} ${title}`.trim();
    const response = await fetch(`https://api.audius.co/v1/tracks/search?query=${encodeURIComponent(query)}&limit=8&app_name=Vibe`, {
      headers: { Accept: 'application/json', 'User-Agent': BROWSER_UA },
    });
    if (!response.ok) throw new Error(`Audius responded ${response.status}`);

    const payload = await response.json() as {
      data?: Array<{ id: string; title: string; duration?: number; user?: { name?: string }; is_streamable?: boolean; is_delete?: boolean; is_available?: boolean; is_stream_gated?: boolean }>;
    };
    const words = normalize(title).split(' ').filter((word) => word.length > 2);
    const variants = ['live', 'remix', 'cover', 'sped', 'slowed', 'nightcore', 'instrumental', 'karaoke', 'reaction'];
    const best = (payload.data ?? [])
      // Search also lists taken-down uploads; only keep playable ones.
      .filter((track) => track.is_streamable !== false && !track.is_delete && track.is_available !== false && !track.is_stream_gated)
      .map((track) => {
        const text = normalize(`${track.title} ${track.user?.name ?? ''}`);
        const hits = words.filter((word) => text.includes(word)).length;
        // Do not swap in a live take or a remix when the real studio track was asked for.
        const raw = `${track.title} ${track.user?.name ?? ''}`.toLowerCase();
        const asked = `${title} ${artist}`.toLowerCase();
        const otherVersion = variants.some((variant) => raw.includes(variant) && !asked.includes(variant));
        return { track, ratio: words.length ? hits / words.length : 0, otherVersion };
      })
      .filter((entry) => !entry.otherVersion && entry.ratio >= 0.6 && (entry.track.duration ?? 0) > 60)
      .sort((a, b) => b.ratio - a.ratio || (b.track.duration ?? 0) - (a.track.duration ?? 0))[0]?.track;

    const url = best ? `https://api.audius.co/v1/tracks/${best.id}/stream?app_name=Vibe` : null;
    audiusCache.set(key, url);
    return url;
  } catch (error) {
    console.warn('[Stream] Audius lookup failed:', error instanceof Error ? error.message : error);
    audiusCache.set(key, null);
    return null;
  }
}

/**
 * Searches YouTube using Google YouTube Data API v3 if an API key is provided,
 * or fallback to YouTube web search parsing.
 */
async function searchYouTube(query: string): Promise<CachedVideo | null> {
  const cleanQuery = query.trim().toLowerCase();
  const cached = searchCache.get(cleanQuery);
  if (cached && Date.now() - cached.timestamp < CACHE_TTL_MS) {
    return cached;
  }

  const apiKey = process.env.YOUTUBE_API_KEY || process.env.GOOGLE_API_KEY;

  // 1. Try official YouTube Data API v3 if key exists
  if (apiKey) {
    try {
      const url = `https://www.googleapis.com/youtube/v3/search?part=snippet&type=video&videoCategoryId=10&maxResults=3&q=${encodeURIComponent(query)}&key=${apiKey}`;
      const response = await fetch(url);
      if (response.ok) {
        const data = await response.json();
        const item = data.items?.[0];
        if (item?.id?.videoId) {
          const result: CachedVideo = {
            videoId: item.id.videoId,
            title: item.snippet?.title || query,
            thumbnail: item.snippet?.thumbnails?.high?.url || item.snippet?.thumbnails?.default?.url,
            timestamp: Date.now(),
          };
          searchCache.set(cleanQuery, result);
          return result;
        }
      }
    } catch (err) {
      console.warn('[YouTube API v3] Error fetching from official API, falling back to direct search:', err);
    }
  }

  // 2. Direct web search parser
  try {
    const searchUrl = `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}&hl=en&gl=US`;
    const res = await fetch(searchUrl, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
        'Accept-Language': 'en-US,en;q=0.9',
        // Without a consent cookie YouTube redirects to its consent wall and the search loops.
        'Cookie': 'SOCS=CAI; CONSENT=YES+1',
      },
      redirect: 'follow',
    });

    const text = await res.text();

    let videoId: string | null = null;
    let title: string | null = null;
    let duration: number | undefined;
    let thumbnail: string | undefined;

    // Parse ytInitialData for rich metadata
    const initialDataMatch = text.match(/var ytInitialData = ({.*?});<\/script>/s);
    if (initialDataMatch) {
      try {
        const data = JSON.parse(initialDataMatch[1]);
        const contents = data?.contents?.twoColumnSearchResultsRenderer?.primaryContents?.sectionListRenderer?.contents;
        if (Array.isArray(contents)) {
          for (const section of contents) {
            const items = section?.itemSectionRenderer?.contents;
            if (Array.isArray(items)) {
              for (const item of items) {
                const vr = item?.videoRenderer;
                if (vr && vr.videoId) {
                  videoId = vr.videoId;
                  title = vr.title?.runs?.[0]?.text || vr.title?.simpleText || null;
                  thumbnail = vr.thumbnail?.thumbnails?.slice(-1)[0]?.url;
                  const lengthText = vr.lengthText?.simpleText;
                  if (lengthText) {
                    const parts = lengthText.split(':').map(Number);
                    duration = parts.length === 2 ? parts[0] * 60 + parts[1] : parts[0] * 3600 + parts[1] * 60 + parts[2];
                  }
                  break;
                }
              }
            }
            if (videoId) break;
          }
        }
      } catch {
        // Fallback to regex
      }
    }

    // Fallback regex matching
    if (!videoId) {
      const match = text.match(/"videoId":"([a-zA-Z0-9_-]{11})"/);
      if (match) videoId = match[1];
    }

    if (videoId) {
      const result: CachedVideo = {
        videoId,
        title: title || query,
        duration,
        thumbnail,
        timestamp: Date.now(),
      };
      searchCache.set(cleanQuery, result);
      return result;
    }
  } catch (err) {
    console.error('[YouTube Search] Failed to query YouTube:', err);
  }

  return null;
}

/* ---------- API rate limiting: keeps one client from hammering the upstream catalogs ---------- */

const RATE_WINDOW_MS = 60_000;
// One listener skipping through tracks spends a lot of these: a search, a chart page, a stream
// and the cover lookups all pass through here. The limit is there to stop a loop, not a person.
const RATE_MAX = 600;
const rateHits = new Map<string, { count: number; resetAt: number }>();

function clientKey(req: Request) {
  const forwarded = req.headers['x-forwarded-for'];
  const raw = Array.isArray(forwarded) ? forwarded[0] : forwarded ?? '';
  return raw.split(',')[0].trim() || req.socket.remoteAddress || 'unknown';
}

function rateLimit(req: Request, res: Response, next: NextFunction) {
  const key = clientKey(req);
  const now = Date.now();
  const entry = rateHits.get(key);

  if (!entry || now > entry.resetAt) {
    rateHits.set(key, { count: 1, resetAt: now + RATE_WINDOW_MS });
  } else {
    entry.count += 1;
    if (entry.count > RATE_MAX) {
      const retryAfter = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
      res.setHeader('Retry-After', String(retryAfter));
      res.status(429).json({ error: 'Too many requests', retryAfter });
      return;
    }
  }

  // Keep the map small: expired counters are dropped once it grows.
  if (rateHits.size > 5000) {
    for (const [ip, value] of rateHits) if (now > value.resetAt) rateHits.delete(ip);
  }
  next();
}

async function startServer() {
  const app = express();
  const PORT = Number(process.env.PORT) || 3000;
  const distPath = path.resolve(__dirname, 'dist');
  const distExists = fs.existsSync(path.join(distPath, 'index.html'));
  const isProd = process.env.NODE_ENV === 'production' || process.env.npm_lifecycle_event === 'start' || (distExists && process.env.npm_lifecycle_event !== 'dev');

  app.use(cors());
  app.use(express.json());
  app.use('/api', rateLimit);

  // Library, playlists and listening events: SQLite, migrated on boot.
  const database = openDatabase();
  app.use('/api', createApi(database));

  // Health check
  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({
      status: 'ok', service: 'aghani-backend', cachedSongs: searchCache.size,
      schemaVersion: database.version,
    });
  });

  // YouTube search for full track
  app.get('/api/youtube/track', async (req: Request, res: Response) => {
    const artist = (req.query.artist as string) || '';
    const title = (req.query.title as string) || '';

    if (!artist && !title) {
      return res.status(400).json({ error: 'Missing artist or title parameter' });
    }

    const query = `${artist} - ${title} official audio`;
    const video = await searchYouTube(query);

    if (!video) {
      // Retry with just artist and title
      const fallbackVideo = await searchYouTube(`${artist} ${title}`);
      if (fallbackVideo) {
        return res.json(fallbackVideo);
      }
      return res.status(404).json({ error: 'Video not found' });
    }

    res.json(video);
  });

  // Full-length audio stream: the whole song, proxied so the browser can seek it.
  app.get('/api/stream', async (req: Request, res: Response) => {
    const videoId = String(req.query.videoId ?? req.query.id ?? '');
    if (!/^[A-Za-z0-9_-]{11}$/.test(videoId)) {
      res.status(400).json({ error: 'Invalid video id' });
      return;
    }

    try {
      const stream = await resolveAudioStream(videoId);
      const range = req.headers.range;
      const upstream = await fetch(stream.url, {
        headers: range ? { Range: range, 'User-Agent': BROWSER_UA } : { 'User-Agent': BROWSER_UA },
      });

      if (!upstream.ok && upstream.status !== 206) {
        throw new Error(`Upstream responded ${upstream.status}`);
      }
      if (!upstream.body) throw new Error('Upstream sent no body');

      res.status(upstream.status === 206 ? 206 : 200);
      res.setHeader('Content-Type', stream.type);
      res.setHeader('Accept-Ranges', 'bytes');
      res.setHeader('Cache-Control', 'no-store');
      const length = upstream.headers.get('content-length');
      const contentRange = upstream.headers.get('content-range');
      if (length) res.setHeader('Content-Length', length);
      if (contentRange) res.setHeader('Content-Range', contentRange);

      const body = Readable.fromWeb(upstream.body as Parameters<typeof Readable.fromWeb>[0]);
      res.on('close', () => body.destroy());
      body.on('error', () => res.destroy());
      body.pipe(res);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const artist = String(req.query.artist ?? '');
      const title = String(req.query.title ?? '');

      // Full-length fallback: the same song, hosted and streamable on Audius.
      if (artist || title) {
        const audiusUrl = await findAudiusStream(artist, title);
        if (audiusUrl) {
          console.log('[Stream] YouTube extraction blocked, using Audius for', artist, '-', title);
          res.redirect(302, audiusUrl);
          return;
        }
      }

      console.warn('[Stream] Could not stream', videoId, '-', message);
      res.status(502).json({ error: 'Stream unavailable', detail: message });
    }
  });

  // General YouTube search
  app.get('/api/youtube/search', async (req: Request, res: Response) => {
    const q = (req.query.q as string) || '';
    if (!q) {
      return res.status(400).json({ error: 'Missing q query parameter' });
    }

    const video = await searchYouTube(q);
    if (!video) {
      return res.status(404).json({ error: 'Video not found' });
    }

    res.json(video);
  });

  // The real Global Top 50 — Spotify's published chart — so the app's number one is today's number one.
  app.get('/api/charts/spotify', async (req: Request, res: Response) => {
    try {
      const payload = await loadSpotifyChart(String(req.query.playlist ?? 'global'));
      res.setHeader('Cache-Control', 'public, max-age=1800');
      res.json(payload);
    } catch (error) {
      res.status(502).json({ error: 'Chart unavailable', detail: error instanceof Error ? error.message : String(error) });
    }
  });

  // Deezer API proxy to avoid JSONP cross-origin script errors
  app.get('/api/deezer', async (req: Request, res: Response) => {
    const apiPath = (req.query.path as string) || '';
    if (!apiPath) {
      return res.status(400).json({ error: 'Missing path parameter' });
    }

    try {
      const url = `https://api.deezer.com/${apiPath}`;
      const response = await fetch(url, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
          'Accept': 'application/json',
        },
      });

      if (!response.ok) {
        return res.status(response.status).json({ error: 'Upstream Deezer error' });
      }

      const data = await response.json();
      res.json(data);
    } catch (err) {
      console.warn('[Deezer Proxy] Error fetching from Deezer:', err);
      res.status(502).json({ error: 'Failed to proxy Deezer request' });
    }
  });

  /* ---------- Android build download: lets a phone install the APK straight from the app ---------- */

  const apkDir = path.resolve(__dirname, 'apk');

  // Newest build first, so the page always links the latest version.
  const listApks = (): string[] => {
    try {
      return fs.readdirSync(apkDir)
        .filter((name) => /^(?:aghani|vibe)-.*\.apk$/.test(name))
        .map((name) => ({ name, time: fs.statSync(path.join(apkDir, name)).mtimeMs }))
        .sort((a, b) => b.time - a.time)
        .map((entry) => entry.name);
    } catch {
      return [];
    }
  };

  app.get('/download', (_req: Request, res: Response) => {
    const [latest, ...others] = listApks();
    if (!latest) {
      res.status(404).type('html').send('<h1>No Android build yet</h1>');
      return;
    }

    const version = latest.replace(/^(?:aghani|vibe)-/, '').replace(/\.apk$/, '');
    const sizeMb = (fs.statSync(path.join(apkDir, latest)).size / (1024 * 1024)).toFixed(1);
    const older = others
      .map((name) => `<li><a href="/download/${name}">${name.replace(/^(?:aghani|vibe)-/, '').replace(/\.apk$/, '')}</a></li>`)
      .join('');

    res.type('html').send(`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>vibe ${version} — Android</title>
<style>
  :root{color-scheme:dark}
  body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0b0b0f;color:#f5f5f7;font-family:system-ui,-apple-system,Segoe UI,sans-serif;padding:24px}
  main{max-width:420px;width:100%;text-align:center}
  h1{font-size:1.6rem;margin:0 0 6px}
  p{color:#9b9ba4;line-height:1.6;margin:0 0 22px;font-size:.95rem}
  a.button{display:block;padding:16px;border-radius:14px;background:linear-gradient(135deg,#1ed760,#12b886);color:#04120a;font-weight:700;text-decoration:none;font-size:1.05rem}
  small{display:block;margin-top:18px;color:#6f6f78;font-size:.8rem;line-height:1.6}
  ul{list-style:none;padding:0;margin:26px 0 0;font-size:.85rem;color:#6f6f78}
  ul a{color:#9b9ba4}
</style></head>
<body><main>
  <h1>vibe ${version}</h1>
  <p>Android build · ${sizeMb} MB<br>Full songs, offline downloads, synced lyrics and your saved library.</p>
  <a class="button" href="/download/${latest}" download>Download APK</a>
  <small>After the download, open the file and allow “Install unknown apps” for your browser.<br>
  Tap the download icon next to a song and it plays with no internet at all.</small>
  ${older ? `<ul><li>Older builds</li>${older}</ul>` : ''}
</main></body></html>`);
  });

  app.get('/download/:file', (req: Request, res: Response) => {
    const file = path.basename(String(req.params.file));
    if (!listApks().includes(file)) {
      res.status(404).json({ error: 'Not found' });
      return;
    }
    // Streamed by hand: the file sender ignores paths that contain a dot directory,
    // and this project can live inside one (.freebuff/worktrees/...).
    const full = path.join(apkDir, file);
    res.setHeader('Content-Type', 'application/vnd.android.package-archive');
    res.setHeader('Content-Disposition', `attachment; filename="${file}"`);
    res.setHeader('Content-Length', String(fs.statSync(full).size));
    fs.createReadStream(full).pipe(res);
  });

  if (isProd) {
    app.use(express.static(distPath));
    app.use((_req: Request, res: Response) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`vibe server running at http://0.0.0.0:${PORT} (db schema v${database.version})`);
  });

  const shutdown = () => {
    try { database.db.close(); } catch { /* already closed */ }
  };
  process.once('SIGINT', () => { shutdown(); process.exit(0); });
  process.once('SIGTERM', () => { shutdown(); process.exit(0); });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
