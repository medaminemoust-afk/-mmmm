package com.vibe.app;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageManager;
import android.media.AudioManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.ViewGroup;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import androidx.webkit.WebViewAssetLoader;

import org.json.JSONObject;

import java.lang.ref.WeakReference;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** Thin native shell: the whole vibe. app runs from bundled assets, charts come live. */
public class MainActivity extends Activity {
    private static final String HOME = "https://appassets.androidplatform.net/assets/index.html";
    private static WeakReference<MainActivity> instance;
    private static boolean playbackServiceStarted = false;
    private WebView webView;
    /** Full-track resolution talks to YouTube, so it never runs on the UI thread. */
    private final ExecutorService resolver = Executors.newSingleThreadExecutor();
    /** Two at a time: a download can take a minute, and the page keeps playing meanwhile. */
    private final ExecutorService downloads = Executors.newFixedThreadPool(2);
    /** Index reads stay off the download threads so the list answers instantly. */
    private final ExecutorService storage = Executors.newSingleThreadExecutor();
    /** Headphones or AirPods pulled out, Bluetooth switched off: Android asks apps to stop. */
    private final BroadcastReceiver noisy = new BroadcastReceiver() {
        @Override
        public void onReceive(Context context, Intent intent) {
            if (AudioManager.ACTION_AUDIO_BECOMING_NOISY.equals(intent.getAction())) {
                dispatchMedia("pause");
            }
        }
    };

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        instance = new WeakReference<>(this);

        final WebViewAssetLoader assetLoader = new WebViewAssetLoader.Builder()
                .addPathHandler("/assets/", new WebViewAssetLoader.AssetsPathHandler(this))
                .build();

        webView = new WebView(this);
        webView.setLayoutParams(new ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        webView.setBackgroundColor(0xFF080C1C);
        // A phone app, not a browser: no scrollbar rails and no glow when the list ends.
        webView.setVerticalScrollBarEnabled(false);
        webView.setHorizontalScrollBarEnabled(false);
        webView.setOverScrollMode(android.view.View.OVER_SCROLL_NEVER);

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setUseWideViewPort(true);
        settings.setLoadWithOverviewMode(true);
        settings.setUserAgentString(settings.getUserAgentString() + " VibeApp/1.2");

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri url = request.getUrl();
                // Saved music: answered straight off the phone's disk, so it plays with no network.
                if ("appassets.androidplatform.net".equals(url.getHost())
                        && url.getPath() != null && url.getPath().startsWith(OfflineStore.ROUTE)) {
                    String range = request.getRequestHeaders().get("Range");
                    WebResourceResponse saved = OfflineStore.response(
                            MainActivity.this, url.getPath(), range);
                    if (saved != null) return saved;
                }
                return assetLoader.shouldInterceptRequest(url);
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri url = request.getUrl();
                if ("appassets.androidplatform.net".equals(url.getHost())) return false;
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, url));
                } catch (Exception ignored) {
                    // No browser installed: stay in the app.
                }
                return true;
            }
        });

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onPermissionRequest(PermissionRequest request) {
                request.deny();
            }
        });

        webView.addJavascriptInterface(new MediaBridge(), "VibeNative");

        setContentView(webView);
        webView.loadUrl(HOME);
        registerNoisyReceiver();
        askForNotifications();
    }

    /** The player posts its current track here so Android can draw the media notification. */
    private class MediaBridge {
        @JavascriptInterface
        public void nowPlaying(String title, String artist, String artwork, String playing,
                               String positionMs, String durationMs) {
            final boolean isPlaying = "true".equals(playing);
            final String safeTitle = title == null ? "" : title;
            final String safeArtist = artist == null ? "" : artist;
            final String safeArtwork = artwork == null ? "" : artwork;
            final long position = parseMillis(positionMs);
            final long duration = parseMillis(durationMs);
            // Only own a notification once something has actually played.
            if (isPlaying) playbackServiceStarted = true;
            if (!playbackServiceStarted) return;
            runOnUiThread(() -> VibePlaybackService.update(
                    MainActivity.this, safeTitle, safeArtist, safeArtwork, isPlaying, position, duration));
        }

        /** Finds the YouTube video id for a song, on the phone. Answers {"videoId"} or {"error"}. */
        @JavascriptInterface
        public void searchYouTube(String artist, String title, int callbackId) {
            final String safeArtist = artist == null ? "" : artist;
            final String safeTitle = title == null ? "" : title;
            resolver.execute(() -> {
                String json = InnerTube.searchJson(safeArtist + " " + safeTitle + " official audio");
                if (json.contains("\"error\"")) {
                    json = InnerTube.searchJson(safeArtist + " " + safeTitle);
                }
                deliver(callbackId, json);
            });
        }

        /** Extracts a direct audio URL for a video id, on the phone. Answers {"url"} or {"error"}. */
        @JavascriptInterface
        public void resolveStream(String videoId, int callbackId) {
            final String safeId = videoId == null ? "" : videoId;
            resolver.execute(() -> deliver(callbackId, InnerTube.audioJson(safeId)));
        }

        /** Saves a whole song on the phone. Answers {"ok":true,"bytes":n} or {"error"}. */
        @JavascriptInterface
        public void downloadSong(String url, String key, String meta, int callbackId) {
            final String safeUrl = url == null ? "" : url;
            final String safeKey = key == null ? "" : key;
            final String safeMeta = meta == null ? "{}" : meta;
            downloads.execute(() -> deliver(callbackId,
                    OfflineStore.download(MainActivity.this, safeUrl, safeKey, safeMeta)));
        }

        /** Every song saved on the phone, as a JSON array. */
        @JavascriptInterface
        public void listDownloads(int callbackId) {
            storage.execute(() -> deliver(callbackId, OfflineStore.list(MainActivity.this)));
        }

        /** Deletes a saved song. */
        @JavascriptInterface
        public void removeDownload(String key, int callbackId) {
            final String safeKey = key == null ? "" : key;
            storage.execute(() -> deliver(callbackId, OfflineStore.remove(MainActivity.this, safeKey)));
        }
    }

    /**
     * The route-loss broadcast is only delivered to a registered receiver; without it the song
     * keeps playing out of the phone's speaker the moment the headset goes away.
     */
    private void registerNoisyReceiver() {
        IntentFilter filter = new IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY);
        if (Build.VERSION.SDK_INT >= 33) {
            registerReceiver(noisy, filter, Context.RECEIVER_NOT_EXPORTED);
        } else {
            registerReceiver(noisy, filter);
        }
    }

    /** Hands a JSON resolution back to the page. */
    private void deliver(int callbackId, String json) {
        final String script = "window.__vibeNativeCb && window.__vibeNativeCb(" + callbackId + ", "
                + JSONObject.quote(json) + ")";
        runOnUiThread(() -> {
            if (webView != null) webView.evaluateJavascript(script, null);
        });
    }

    /** Called by the notification buttons, the lock screen and the Bluetooth/AirPods keys. */
    static void dispatchMedia(String action) {
        MainActivity activity = instance == null ? null : instance.get();
        if (activity == null || activity.webView == null) return;
        activity.runOnUiThread(() -> activity.webView.evaluateJavascript(
                "window.__vibeMedia && window.__vibeMedia." + action + " && window.__vibeMedia." + action + "();", null));
    }

    /** A seek from the lock-screen bar or the car: the page takes seconds, not milliseconds. */
    static void dispatchMedia(String action, double seconds) {
        MainActivity activity = instance == null ? null : instance.get();
        if (activity == null || activity.webView == null) return;
        final String script = "window.__vibeMedia && window.__vibeMedia." + action + " && window.__vibeMedia."
                + action + "(" + String.format(java.util.Locale.US, "%.2f", seconds) + ");";
        activity.runOnUiThread(() -> activity.webView.evaluateJavascript(script, null));
    }

    private static long parseMillis(String value) {
        try {
            return Math.max(0L, (long) Double.parseDouble(value));
        } catch (Exception ignored) {
            return 0L;
        }
    }

    private void askForNotifications() {
        if (Build.VERSION.SDK_INT >= 33
                && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, 7);
        }
    }

    @Override
    public void onBackPressed() {
        if (webView != null && webView.canGoBack()) webView.goBack();
        else super.onBackPressed();
    }

    @Override
    protected void onDestroy() {
        try {
            unregisterReceiver(noisy);
        } catch (IllegalArgumentException ignored) {
            // Never registered (the activity died early): nothing to undo.
        }
        resolver.shutdownNow();
        downloads.shutdownNow();
        storage.shutdownNow();
        stopService(new Intent(this, VibePlaybackService.class));
        if (webView != null) {
            webView.loadUrl("about:blank");
            webView.destroy();
            webView = null;
        }
        instance = null;
        super.onDestroy();
    }
}
