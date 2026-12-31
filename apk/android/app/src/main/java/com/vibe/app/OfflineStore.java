package com.vibe.app;

import android.content.Context;
import android.webkit.WebResourceResponse;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.RandomAccessFile;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Iterator;
import java.util.Map;

/**
 * Music saved on the phone.
 *
 * A download is the full audio stream written to the app's private files dir, plus a small
 * index entry (title, artist, artwork, duration, mime). The page plays it back from
 * https://appassets.androidplatform.net/dl/&lt;file&gt;, which this class answers itself so the
 * <audio> element sees a normal, same-origin media response with byte ranges — no network,
 * no CORS, and playback keeps working with the phone in airplane mode.
 */
final class OfflineStore {
    /** URL prefix the page uses; served by MainActivity.shouldInterceptRequest. */
    static final String ROUTE = "/dl/";

    private static final String DIR = "offline";
    private static final String INDEX = "index.json";
    private static final Object LOCK = new Object();

    private OfflineStore() {}

    private static File dir(Context context) {
        File dir = new File(context.getFilesDir(), DIR);
        //noinspection ResultOfMethodCallIgnored
        dir.mkdirs();
        return dir;
    }

    private static File indexFile(Context context) {
        return new File(dir(context), INDEX);
    }

    private static JSONObject readIndex(Context context) {
        File file = indexFile(context);
        if (!file.exists()) return new JSONObject();
        try (FileInputStream in = new FileInputStream(file)) {
            byte[] buffer = new byte[(int) file.length()];
            int read = in.read(buffer);
            if (read <= 0) return new JSONObject();
            return new JSONObject(new String(buffer, 0, read, StandardCharsets.UTF_8));
        } catch (Exception ignored) {
            return new JSONObject();
        }
    }

    private static void writeIndex(Context context, JSONObject index) {
        try (java.io.FileOutputStream out = new java.io.FileOutputStream(indexFile(context))) {
            out.write(index.toString().getBytes(StandardCharsets.UTF_8));
            out.flush();
        } catch (Exception ignored) {
            // A failed index write only costs the pretty listing, never the audio itself.
        }
    }

    /** Downloads a stream to disk. Returns {"ok":true,...} or {"error":"..."}. */
    static String download(Context context, String url, String key, String metaJson) {
        if (url == null || url.isEmpty()) return error("no audio url to download");
        String safeKey = safeKey(key);
        if (safeKey.isEmpty()) return error("bad track key");

        File target = new File(dir(context), safeKey + ".part");
        HttpURLConnection connection = null;
        try {
            connection = (HttpURLConnection) new URL(url).openConnection();
            connection.setRequestMethod("GET");
            connection.setConnectTimeout(15000);
            connection.setReadTimeout(30000);
            connection.setInstanceFollowRedirects(true);
            connection.setRequestProperty("User-Agent", "vibe/1.8 (Android; offline cache)");
            connection.setRequestProperty("Accept", "*/*");
            int status = connection.getResponseCode();
            if (status != 200 && status != 206) {
                return error("download HTTP " + status);
            }

            String mime = connection.getContentType();
            if (mime == null || !mime.startsWith("audio/")) mime = "audio/mp4";
            int semicolon = mime.indexOf(';');
            if (semicolon > 0) mime = mime.substring(0, semicolon).trim();
            String extension = mime.contains("webm") ? ".webm"
                    : mime.contains("ogg") ? ".ogg"
                    : mime.contains("mpeg") ? ".mp3"
                    : ".m4a";

            long total = 0;
            try (InputStream in = connection.getInputStream();
                 java.io.FileOutputStream out = new java.io.FileOutputStream(target)) {
                byte[] buffer = new byte[64 * 1024];
                int read;
                while ((read = in.read(buffer)) > 0) {
                    out.write(buffer, 0, read);
                    total += read;
                }
                out.flush();
            }

            if (total < 100_000L) {
                // A truncated fragment is worse than nothing: it plays for ten seconds and stops.
                //noinspection ResultOfMethodCallIgnored
                target.delete();
                return error("the stream stopped after " + total + " bytes");
            }

            File audio = new File(dir(context), safeKey + extension);
            //noinspection ResultOfMethodCallIgnored
            target.renameTo(audio);
            // Drop any previous copy saved with another extension.
            for (String other : new String[]{".m4a", ".webm", ".ogg", ".mp3"}) {
                if (other.equals(extension)) continue;
                File stale = new File(dir(context), safeKey + other);
                //noinspection ResultOfMethodCallIgnored
                if (stale.exists()) stale.delete();
            }

            JSONObject entry;
            try {
                entry = new JSONObject(metaJson == null ? "{}" : metaJson);
            } catch (Exception ignored) {
                entry = new JSONObject();
            }
            entry.put("key", safeKey);
            entry.put("file", audio.getName());
            entry.put("mime", mime);
            entry.put("bytes", total);
            entry.put("savedAt", System.currentTimeMillis());

            synchronized (LOCK) {
                JSONObject index = readIndex(context);
                index.put(safeKey, entry);
                writeIndex(context, index);
            }

            JSONObject result = new JSONObject();
            result.put("ok", true);
            result.put("key", safeKey);
            result.put("file", audio.getName());
            result.put("mime", mime);
            result.put("bytes", total);
            return result.toString();
        } catch (Exception failure) {
            //noinspection ResultOfMethodCallIgnored
            target.delete();
            return error("download failed: " + failure.getClass().getSimpleName()
                    + (failure.getMessage() == null ? "" : " " + failure.getMessage()));
        } finally {
            if (connection != null) connection.disconnect();
        }
    }

    /** Every saved track, newest first. Files that vanished are dropped from the index. */
    static String list(Context context) {
        JSONArray out = new JSONArray();
        synchronized (LOCK) {
            JSONObject index = readIndex(context);
            JSONObject kept = new JSONObject();
            Iterator<String> keys = index.keys();
            while (keys.hasNext()) {
                String key = keys.next();
                JSONObject entry = index.optJSONObject(key);
                if (entry == null) continue;
                File audio = new File(dir(context), entry.optString("file", ""));
                if (!audio.exists() || audio.length() == 0) continue;
                try {
                    entry.put("bytes", audio.length());
                    kept.put(key, entry);
                    out.put(entry);
                } catch (Exception ignored) {
                    // Skip an entry that cannot be serialised.
                }
            }
            if (kept.length() != index.length()) writeIndex(context, kept);
        }
        return out.toString();
    }

    static String remove(Context context, String key) {
        String safe = safeKey(key);
        synchronized (LOCK) {
            JSONObject index = readIndex(context);
            JSONObject entry = index.optJSONObject(safe);
            if (entry != null) {
                File audio = new File(dir(context), entry.optString("file", ""));
                //noinspection ResultOfMethodCallIgnored
                if (audio.exists()) audio.delete();
                index.remove(safe);
                writeIndex(context, index);
            }
        }
        return "{\"ok\":true}";
    }

    /** Serves /dl/&lt;file&gt; to the WebView, honouring Range so seeking works offline. */
    static WebResourceResponse response(Context context, String path, String rangeHeader) {
        String name = path == null ? "" : path.replace(ROUTE, "");
        if (name.isEmpty() || name.contains("/") || name.contains("..")) return null;
        File file = new File(dir(context), name);
        if (!file.exists() || file.length() == 0) return null;

        String mime = mimeFor(context, name);
        long length = file.length();
        long start = 0;
        long end = length - 1;
        boolean partial = false;

        if (rangeHeader != null && rangeHeader.startsWith("bytes=")) {
            String spec = rangeHeader.substring(6).split(",")[0].trim();
            int dash = spec.indexOf('-');
            if (dash >= 0) {
                String from = spec.substring(0, dash).trim();
                String to = spec.substring(dash + 1).trim();
                try {
                    if (!from.isEmpty()) start = Long.parseLong(from);
                    if (!to.isEmpty()) end = Math.min(Long.parseLong(to), length - 1);
                    partial = true;
                } catch (NumberFormatException ignored) {
                    start = 0;
                    end = length - 1;
                    partial = false;
                }
            }
        }
        if (start < 0 || start >= length) { start = 0; end = length - 1; partial = false; }
        if (end < start) end = length - 1;
        long count = end - start + 1;

        Map<String, String> headers = new HashMap<>();
        headers.put("Content-Type", mime);
        headers.put("Content-Length", Long.toString(count));
        headers.put("Accept-Ranges", "bytes");
        headers.put("Cache-Control", "no-store");
        if (partial) headers.put("Content-Range", "bytes " + start + "-" + end + "/" + length);

        try {
            InputStream body = partial
                    ? new Slice(file, start, count)
                    : new FileInputStream(file);
            return new WebResourceResponse(
                    mime,
                    null,
                    partial ? 206 : 200,
                    partial ? "Partial Content" : "OK",
                    headers,
                    body);
        } catch (IOException failure) {
            return null;
        }
    }

    private static String mimeFor(Context context, String name) {
        JSONObject index = readIndex(context);
        Iterator<String> keys = index.keys();
        while (keys.hasNext()) {
            JSONObject entry = index.optJSONObject(keys.next());
            if (entry != null && name.equals(entry.optString("file"))) {
                String mime = entry.optString("mime", "");
                if (!mime.isEmpty()) return mime;
            }
        }
        if (name.endsWith(".webm")) return "audio/webm";
        if (name.endsWith(".ogg")) return "audio/ogg";
        if (name.endsWith(".mp3")) return "audio/mpeg";
        return "audio/mp4";
    }

    private static String safeKey(String key) {
        if (key == null) return "";
        StringBuilder out = new StringBuilder();
        for (int i = 0; i < key.length() && out.length() < 64; i++) {
            char c = key.charAt(i);
            if (Character.isLetterOrDigit(c) || c == '_' || c == '-') out.append(c);
        }
        return out.toString();
    }

    private static String error(String message) {
        try {
            return new JSONObject().put("error", message).toString();
        } catch (Exception ignored) {
            return "{\"error\":\"download failed\"}";
        }
    }

    /** A read-only window into a file, so a 206 answer streams only the requested bytes. */
    private static final class Slice extends InputStream {
        private final RandomAccessFile file;
        private long remaining;

        Slice(File source, long start, long length) throws IOException {
            file = new RandomAccessFile(source, "r");
            file.seek(start);
            remaining = length;
        }

        @Override
        public int read() throws IOException {
            if (remaining <= 0) return -1;
            int value = file.read();
            if (value >= 0) remaining--;
            return value;
        }

        @Override
        public int read(byte[] buffer, int offset, int length) throws IOException {
            if (remaining <= 0) return -1;
            int wanted = (int) Math.min(length, remaining);
            int read = file.read(buffer, offset, wanted);
            if (read > 0) remaining -= read;
            return read;
        }

        @Override
        public void close() throws IOException {
            file.close();
        }
    }
}
