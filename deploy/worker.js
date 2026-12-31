const BUNDLE_ID = 'com.vibe.app';
const APP_VERSION = '1.8.9';
const APP_TITLE = 'vibe';
const SIGNED_IPA = '/vibe-1.8.9-signed.ipa';

/*
 * The app's Global Top 50, served from here.
 * A phone running the bundled build cannot call a relative /api path, so it asks this site by
 * its full address; everything is public read-only data, so the response is CORS-open.
 */
const CHARTS = { global: '37i9dQZEVXbMDoHDwVN2tF' };
const chartCache = new Map();
const CHART_TTL_MS = 30 * 60 * 1000;

const cleanText = (value) => String(value ?? '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();

function findTrackList(node, depth = 0) {
  if (!node || typeof node !== 'object' || depth > 8) return null;
  if (Array.isArray(node.trackList) && node.trackList.length) return node.trackList;
  for (const value of Object.values(node)) {
    const found = findTrackList(value, depth + 1);
    if (found) return found;
  }
  return null;
}

async function loadSpotifyChart(key = 'global') {
  const playlistId = CHARTS[key];
  if (!playlistId) throw new Error(`Unknown chart: ${key}`);
  const cached = chartCache.get(key);
  if (cached && Date.now() - cached.at < CHART_TTL_MS) return cached.payload;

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
  const list = findTrackList(JSON.parse(match[1]));
  if (!list) throw new Error('The chart was empty');

  const tracks = [];
  list.slice(0, 50).forEach((raw, index) => {
    const id = String(raw.uri || '').split(':').pop();
    const title = cleanText(raw.title);
    if (!id || !title) return;
    tracks.push({
      position: index + 1,
      id,
      title,
      artist: cleanText(raw.subtitle) || 'Unknown artist',
      duration: Math.round((raw.duration || 210000) / 1000) || 210,
      preview: raw.audioPreview && raw.audioPreview.url ? raw.audioPreview.url : '',
    });
  });
  if (tracks.length < 10) throw new Error('The chart came back incomplete');

  const payload = {
    source: 'spotify',
    playlist: key === 'global' ? 'Top 50 - Global' : key,
    playlistId,
    updated: new Date().toISOString(),
    tracks,
  };
  chartCache.set(key, { at: Date.now(), payload });
  return payload;
}

function xmlEscape(value) {
  return String(value).replace(/[<>&'"]/g, (c) =>
    ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' })[c]);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === '/api/charts/spotify') {
      const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*' };
      if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
      try {
        const payload = await loadSpotifyChart(url.searchParams.get('playlist') || 'global');
        return new Response(JSON.stringify(payload), {
          headers: { ...cors, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'public, max-age=1800' },
        });
      } catch (error) {
        return new Response(JSON.stringify({ error: 'Chart unavailable', detail: String((error && error.message) || error) }), {
          status: 502,
          headers: { ...cors, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
        });
      }
    }

    if (url.pathname === '/download' || url.pathname === '/download/') {
      // Served as a file, so Android saves it instead of trying to open it in a tab.
      const asset = await env.ASSETS.fetch(new Request(new URL('/vibe-1.8.9.apk', url)));
      if (!asset.ok) return asset;
      const headers = new Headers(asset.headers);
      headers.set('Content-Type', 'application/vnd.android.package-archive');
      headers.set('Content-Disposition', 'attachment; filename="vibe-1.8.9.apk"');
      headers.set('Cache-Control', 'public, max-age=300');
      return new Response(asset.body, { status: asset.status, headers });
    }

    if (url.pathname === '/download-ios' || url.pathname === '/download-ios/') {
      // Unsigned IPA: Sideloadly signs it with the user's own Apple ID.
      const asset = await env.ASSETS.fetch(new Request(new URL('/vibe-1.8.9-unsigned.ipa', url)));
      if (!asset.ok) return asset;
      const headers = new Headers(asset.headers);
      headers.set('Content-Type', 'application/octet-stream');
      headers.set('Content-Disposition', 'attachment; filename="vibe-1.8.9-unsigned.ipa"');
      headers.set('Cache-Control', 'public, max-age=300');
      return new Response(asset.body, { status: asset.status, headers });
    }

    // A signed build (paid Apple Developer certificate or a signing service).
    // Only exists once that .ipa is uploaded; until then this is a 404.
    if (url.pathname === SIGNED_IPA) {
      const asset = await env.ASSETS.fetch(new Request(new URL(SIGNED_IPA, url)));
      if (!asset.ok) {
        return new Response('No signed build is published yet. See /install.\n', {
          status: 404,
          headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
        });
      }
      const headers = new Headers(asset.headers);
      headers.set('Content-Type', 'application/octet-stream');
      headers.set('Content-Disposition', 'attachment; filename="vibe-1.8.9.ipa"');
      headers.set('Cache-Control', 'no-store');
      return new Response(asset.body, { status: asset.status, headers });
    }

    // Over-the-air manifest that iOS reads from an itms-services:// link.
    if (url.pathname === '/install.plist') {
      const body = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>items</key>
  <array>
    <dict>
      <key>assets</key>
      <array>
        <dict>
          <key>kind</key>
          <string>software-package</string>
          <key>url</key>
          <string>${xmlEscape(url.origin + SIGNED_IPA)}</string>
        </dict>
      </array>
      <key>metadata</key>
      <dict>
        <key>bundle-identifier</key>
        <string>${xmlEscape(BUNDLE_ID)}</string>
        <key>bundle-version</key>
        <string>${xmlEscape(APP_VERSION)}</string>
        <key>kind</key>
        <string>software</string>
        <key>title</key>
        <string>${xmlEscape(APP_TITLE)}</string>
      </dict>
    </dict>
  </array>
</dict>
</plist>
`;
      return new Response(body, {
        headers: {
          'Content-Type': 'application/xml; charset=utf-8',
          'Cache-Control': 'no-store',
        },
      });
    }

    if (url.pathname === '/install' || url.pathname === '/install/') {
      const asset = await env.ASSETS.fetch(
        new Request(new URL('/install.html', url), { method: 'GET', headers: request.headers }),
      );
      return asset;
    }

    return env.ASSETS.fetch(request);
  },
};
