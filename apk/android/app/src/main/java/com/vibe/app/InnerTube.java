package com.vibe.app;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Keyless InnerTube client. Runs on the phone's own connection, so YouTube does not treat it
 * as a datacenter bot the way it does for server-side extractors.
 *
 * Every call returns a JSON string:
 *   search -> {"videoId":"...","client":"VISIONOS"} or {"error":"..."}
 *   stream -> {"url":"https://...","client":"VISIONOS","itag":140} or {"error":"..."}
 * The error text is what the in-app diagnostics panel shows.
 *
 * Client order matters. Since August 2026 YouTube gives the token-free ANDROID_VR / IOS clients
 * a ~1 MB cold-start allowance and then answers 403, which is why playback used to stop after
 * 30-60 seconds. VISIONOS (Apple Vision Pro, client id 101) is still served whole tracks without
 * a PO token or signature work, so it goes first. It needs a visitorData to clear the bot check.
 */
final class InnerTube {
    private static final String PLAYER = "https://www.youtube.com/youtubei/v1/player?prettyPrint=false";
    private static final String SEARCH = "https://www.youtube.com/youtubei/v1/search?prettyPrint=false";
    private static final String VISITOR = "https://www.youtube.com/youtubei/v1/visitor_id?prettyPrint=false";

    /** VISIONOS answers with compactVideoRenderer (mobile layout), web clients with videoRenderer. */
    private static final Pattern VIDEO_ID = Pattern.compile(
        "\"(?:compact)?[vV]ideoRenderer\":\\{\"videoId\":\"([A-Za-z0-9_-]{11})\"");
    private static final Pattern ANY_VIDEO_ID = Pattern.compile("\"videoId\":\"([A-Za-z0-9_-]{11})\"");
    private static final Pattern VISITOR_JSON = Pattern.compile("\"visitorData\"\\s*:\\s*\"([^\"]{20,})\"");
    private static final Object VISITOR_LOCK = new Object();

    /** One InnerTube client: name, version, numeric id header, user agent, extra context fields. */
    private static final class Client {
        final String name;
        final String version;
        final String id;
        final String userAgent;
        final String extra;

        Client(String name, String version, String id, String userAgent, String extra) {
            this.name = name;
            this.version = version;
            this.id = id;
            this.userAgent = userAgent;
            this.extra = extra;
        }
    }

    /**
     * Highest priority first. VISIONOS needs no GVS token, IOS and ANDROID do, ANDROID_VR is
     * capped at ~1 MB — kept only so an old device gets a short audio url instead of nothing.
     */
    private static final Client[] CLIENTS = {
        new Client("VISIONOS", "1.02", "101",
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 15_7_3) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15",
            "\"deviceMake\":\"Apple\",\"deviceModel\":\"RealityDevice17,1\",\"osName\":\"visionOS\",\"osVersion\":\"26.5.23O471\""),
        new Client("ANDROID", "21.26.364", "3",
            "com.google.android.youtube/21.26.364 (Linux; U; Android 11) gzip",
            "\"osName\":\"Android\",\"osVersion\":\"11\",\"androidSdkVersion\":30"),
        new Client("ANDROID_VR", "1.65.10", "28",
            "com.google.android.apps.youtube.vr.oculus/1.65.10 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip",
            "\"deviceMake\":\"Oculus\",\"deviceModel\":\"Quest 3\",\"osName\":\"Android\",\"osVersion\":\"12L\",\"androidSdkVersion\":32"),
    };

    /** Cached anonymous session id; YouTube's bot check wants it on every call. */
    private static volatile String visitorData;

    private InnerTube() {}

    /** First video id YouTube returns for a free-text query. */
    static String searchJson(String query) {
        StringBuilder reasons = new StringBuilder();
        for (Client client : CLIENTS) {
            try {
                String body = "{\"context\":{\"client\":" + clientJson(client) + "},\"query\":" + JSONObject.quote(query) + "}";
                String text = post(SEARCH, body, client);
                if (text == null) {
                    addReason(reasons, client.name + " HTTP error");
                    continue;
                }
                JSONObject root = new JSONObject(text);
                rememberVisitor(root);
                Matcher matcher = VIDEO_ID.matcher(text);
                if (matcher.find()) return ok("videoId", matcher.group(1), client.name, -1);
                Matcher any = ANY_VIDEO_ID.matcher(text);
                if (any.find()) return ok("videoId", any.group(1), client.name, -1);
                addReason(reasons, client.name + " no results");
            } catch (Exception error) {
                addReason(reasons, client.name + " " + shortMessage(error));
            }
        }
        return failure(reasons);
    }

    /** Direct audio-only URL for a video id. */
    static String audioJson(String videoId) {
        StringBuilder reasons = new StringBuilder();
        for (Client client : CLIENTS) {
            try {
                String body = "{\"context\":{\"client\":" + clientJson(client) + "},\"videoId\":\"" + videoId
                        + "\",\"contentCheckOk\":true,\"racyCheckOk\":true}";
                String text = post(PLAYER, body, client);
                if (text == null) {
                    addReason(reasons, client.name + " HTTP error");
                    continue;
                }

                JSONObject root = new JSONObject(text);
                rememberVisitor(root);
                JSONObject playability = root.optJSONObject("playabilityStatus");
                String status = playability == null ? "" : playability.optString("status");
                if (!status.isEmpty() && !"OK".equals(status)) {
                    String reason = playability.optString("reason", status);
                    addReason(reasons, client.name + ": " + reason);
                    continue;
                }

                JSONObject streaming = root.optJSONObject("streamingData");
                if (streaming == null) {
                    addReason(reasons, client.name + ": no streamingData");
                    continue;
                }
                int[] itagOut = new int[1];
                String url = chooseAudio(streaming.optJSONArray("adaptiveFormats"), itagOut);
                if (url == null) url = chooseAudio(streaming.optJSONArray("formats"), itagOut);
                if (url != null) return ok("url", url, client.name, itagOut[0]);
                if (streaming.optString("serverAbrStreamingUrl", "").length() > 0) {
                    addReason(reasons, client.name + ": SABR only (no plain audio url)");
                } else {
                    addReason(reasons, client.name + ": no audio format");
                }
            } catch (Exception error) {
                addReason(reasons, client.name + " " + shortMessage(error));
            }
        }
        return failure(reasons);
    }

    /** Prefers AAC 128k (itag 140), then Opus 160k (251), then the highest bitrate plain URL. */
    private static String chooseAudio(JSONArray formats, int[] itagOut) {
        if (formats == null) return null;

        String best = null;
        int bestBitrate = -1;
        int bestItag = -1;
        for (int i = 0; i < formats.length(); i++) {
            JSONObject format = formats.optJSONObject(i);
            if (format == null) continue;
            String mime = format.optString("mimeType", "");
            String url = format.optString("url", "");
            if (!mime.startsWith("audio/") || url.isEmpty()) continue;
            int itag = format.optInt("itag", 0);
            if (itag == 140 || itag == 251) {
                itagOut[0] = itag;
                return url;
            }
            int bitrate = format.optInt("bitrate", 0);
            if (bitrate > bestBitrate) {
                bestBitrate = bitrate;
                best = url;
                bestItag = itag;
            }
        }
        itagOut[0] = bestItag;
        return best;
    }

    private static String clientJson(Client client) {
        return clientJson(client, visitorData());
    }

    /** The context body. The visitor request passes "" so it cannot ask for visitorData itself. */
    private static String clientJson(Client client, String visitor) {
        return "{\"clientName\":\"" + client.name + "\",\"clientVersion\":\"" + client.version + "\""
                + ",\"hl\":\"en\",\"gl\":\"US\""
                + (visitor.isEmpty() ? "" : ",\"visitorData\":" + JSONObject.quote(visitor))
                + (client.extra.isEmpty() ? "" : "," + client.extra)
                + "}";
    }

    private static String post(String endpoint, String body, Client client) throws Exception {
        HttpURLConnection connection = (HttpURLConnection) new URL(endpoint).openConnection();
        connection.setRequestMethod("POST");
        connection.setConnectTimeout(8000);
        connection.setReadTimeout(12000);
        connection.setDoOutput(true);
        connection.setRequestProperty("Content-Type", "application/json");
        connection.setRequestProperty("User-Agent", client.userAgent);
        connection.setRequestProperty("X-Youtube-Client-Name", client.id);
        connection.setRequestProperty("X-Youtube-Client-Version", client.version);
        connection.setRequestProperty("X-Goog-Api-Format-Version", "2");
        connection.setRequestProperty("Accept-Language", "en-US,en;q=0.9");
        connection.setRequestProperty("Origin", "https://www.youtube.com");
        // Read the cached value only: asking for it here would recurse through the visitor request.
        String visitor = visitorData;
        if (visitor != null && !visitor.isEmpty()) connection.setRequestProperty("X-Goog-Visitor-Id", visitor);

        try (OutputStream out = connection.getOutputStream()) {
            out.write(body.getBytes(StandardCharsets.UTF_8));
        }
        int code = connection.getResponseCode();
        if (code < 200 || code >= 300) {
            connection.disconnect();
            return null;
        }
        try (InputStream in = connection.getInputStream()) {
            ByteArrayOutputStream buffer = new ByteArrayOutputStream();
            byte[] chunk = new byte[8192];
            int read;
            while ((read = in.read(chunk)) != -1) buffer.write(chunk, 0, read);
            return buffer.toString("UTF-8");
        } finally {
            connection.disconnect();
        }
    }

    /** The anonymous session id. Without it VISIONOS answers LOGIN_REQUIRED / bot check. */
    private static String visitorData() {
        String cached = visitorData;
        if (cached != null) return cached;
        synchronized (VISITOR_LOCK) {
            if (visitorData != null) return visitorData;
            String found = null;
            try {
                found = parseVisitor(requestVisitor());
            } catch (Exception ignored) {
                // Fall through to the homepage scrape.
            }
            if (found == null) {
                try {
                    found = parseVisitor(get("https://www.youtube.com/"));
                } catch (Exception ignored) {
                    // No visitor data: the clients still work on a friendly connection.
                }
            }
            visitorData = found == null ? "" : found;
            return visitorData;
        }
    }

    private static String requestVisitor() throws Exception {
        Client client = CLIENTS[0];
        String body = "{\"context\":{\"client\":" + clientJson(client, "") + "}}";
        return post(VISITOR, body, client);
    }

    private static String get(String endpoint) throws Exception {
        HttpURLConnection connection = (HttpURLConnection) new URL(endpoint).openConnection();
        connection.setRequestMethod("GET");
        connection.setConnectTimeout(8000);
        connection.setReadTimeout(12000);
        connection.setRequestProperty("User-Agent", CLIENTS[0].userAgent);
        connection.setRequestProperty("Accept-Language", "en-US,en;q=0.9");
        connection.setRequestProperty("Cookie", "CONSENT=PENDING+742");
        try {
            int code = connection.getResponseCode();
            if (code < 200 || code >= 300) return "";
            try (InputStream in = connection.getInputStream()) {
                ByteArrayOutputStream buffer = new ByteArrayOutputStream();
                byte[] chunk = new byte[8192];
                int read;
                while ((read = in.read(chunk)) != -1) buffer.write(chunk, 0, read);
                return buffer.toString("UTF-8");
            }
        } finally {
            connection.disconnect();
        }
    }

    private static String parseVisitor(String text) {
        if (text == null || text.isEmpty()) return null;
        try {
            JSONObject root = new JSONObject(text);
            JSONObject context = root.optJSONObject("responseContext");
            String found = context == null ? null : context.optString("visitorData", null);
            if (found != null && !found.isEmpty()) return found;
            JSONObject inner = root.optJSONObject("context");
            if (inner != null) {
                JSONObject clientInfo = inner.optJSONObject("client");
                String fromClient = clientInfo == null ? null : clientInfo.optString("visitorData", null);
                if (fromClient != null && !fromClient.isEmpty()) return fromClient;
            }
        } catch (Exception ignored) {
            // Not JSON (the homepage): scrape it below.
        }
        Matcher matcher = VISITOR_JSON.matcher(text);
        return matcher.find() ? matcher.group(1) : null;
    }

    private static void rememberVisitor(JSONObject root) {
        if (visitorData != null && !visitorData.isEmpty()) return;
        JSONObject context = root.optJSONObject("responseContext");
        String found = context == null ? null : context.optString("visitorData", null);
        if (found != null && !found.isEmpty()) visitorData = found;
    }

    private static void addReason(StringBuilder reasons, String reason) {
        if (reasons.length() > 0) reasons.append("; ");
        reasons.append(reason);
    }

    private static String failure(StringBuilder reasons) {
        String message = reasons.length() > 0 ? reasons.toString() : "no InnerTube client answered";
        return ok("error", message, "none", -1);
    }

    private static String ok(String key, String value, String client, int itag) {
        try {
            JSONObject result = new JSONObject().put(key, value).put("client", client);
            if (itag > 0) result.put("itag", itag);
            return result.toString();
        } catch (Exception error) {
            return "{\"error\":\"could not build result\",\"client\":\"none\"}";
        }
    }

    private static String shortMessage(Exception error) {
        String message = error.getMessage();
        if (message == null) return error.getClass().getSimpleName();
        return message.length() > 90 ? message.substring(0, 90) : message;
    }
}
