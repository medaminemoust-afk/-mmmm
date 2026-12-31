package com.vibe.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.drawable.Icon;
import android.media.MediaMetadata;
import android.media.session.MediaSession;
import android.media.session.PlaybackState;
import android.os.Build;
import android.os.IBinder;

import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * The media session Android draws in the notification shade, on the lock screen and on the
 * Bluetooth/AirPods controls.
 *
 * A plain notification can show a title, but a headset does not know what to do with it: pause
 * on AirPods, the car wheel, a watch or the lock-screen seek bar all go through a MediaSession.
 * So the service owns one session, publishes the cover, duration and live position, and turns
 * every transport command back into a call on the page's player.
 */
public class VibePlaybackService extends Service {
    private static final String CHANNEL_ID = "vibe-playback";
    private static final int NOTIFICATION_ID = 41;
    private static final String ACTION_UPDATE = "com.vibe.app.action.UPDATE";
    private static final String ACTION_PLAY = "com.vibe.app.action.PLAY";
    private static final String ACTION_PAUSE = "com.vibe.app.action.PAUSE";
    private static final String ACTION_NEXT = "com.vibe.app.action.NEXT";
    private static final String ACTION_PREVIOUS = "com.vibe.app.action.PREVIOUS";

    /** Current track, shared with the page through update(). */
    private static String title = "vibe.";
    private static String artist = "";
    private static String artworkUrl = "";
    private static boolean playing;
    private static long positionMs;
    private static long durationMs;

    /** The cover is fetched once per artwork URL and reused for both the session and the shade. */
    private static Bitmap artwork;
    private static String artworkLoadedFrom = "";
    private static boolean artworkLoading;

    private MediaSession session;
    private final ExecutorService images = Executors.newSingleThreadExecutor();

    /** Called from the page whenever the track, the play state or the position changes. */
    static void update(Context context, String nextTitle, String nextArtist, String nextArtwork,
                       boolean isPlaying, long position, long duration) {
        title = nextTitle == null || nextTitle.isEmpty() ? "vibe." : nextTitle;
        artist = nextArtist == null ? "" : nextArtist;
        artworkUrl = nextArtwork == null ? "" : nextArtwork;
        playing = isPlaying;
        positionMs = Math.max(0, position);
        durationMs = Math.max(0, duration);
        Intent intent = new Intent(context, VibePlaybackService.class);
        intent.setAction(ACTION_UPDATE);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) context.startForegroundService(intent);
        else context.startService(intent);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String action = intent == null ? ACTION_UPDATE : intent.getAction();
        ensureSession();

        if (ACTION_PLAY.equals(action)) {
            playing = true;
            MainActivity.dispatchMedia("play");
        } else if (ACTION_PAUSE.equals(action)) {
            playing = false;
            MainActivity.dispatchMedia("pause");
        } else if (ACTION_NEXT.equals(action)) {
            MainActivity.dispatchMedia("next");
        } else if (ACTION_PREVIOUS.equals(action)) {
            MainActivity.dispatchMedia("previous");
        }

        publish();
        startForegroundCompat(buildNotification());
        return START_STICKY;
    }

    private void ensureSession() {
        if (session != null) return;
        session = new MediaSession(this, "vibe");
        session.setFlags(MediaSession.FLAG_HANDLES_MEDIA_BUTTONS
                | MediaSession.FLAG_HANDLES_TRANSPORT_CONTROLS);
        session.setCallback(new MediaSession.Callback() {
            @Override
            public void onPlay() {
                playing = true;
                MainActivity.dispatchMedia("play");
                publish();
            }

            @Override
            public void onPause() {
                playing = false;
                MainActivity.dispatchMedia("pause");
                publish();
            }

            @Override
            public void onStop() {
                playing = false;
                MainActivity.dispatchMedia("pause");
                publish();
            }

            @Override
            public void onSkipToNext() {
                MainActivity.dispatchMedia("next");
            }

            @Override
            public void onSkipToPrevious() {
                MainActivity.dispatchMedia("previous");
            }

            @Override
            public void onSeekTo(long position) {
                MainActivity.dispatchMedia("seek", position / 1000.0);
            }
        });
        session.setActive(true);
    }

    /** Metadata + state: this is what the lock screen, the seek bar and Bluetooth read. */
    private void publish() {
        ensureSession();
        MediaMetadata.Builder metadata = new MediaMetadata.Builder()
                .putString(MediaMetadata.METADATA_KEY_TITLE, title)
                .putString(MediaMetadata.METADATA_KEY_ARTIST, artist)
                .putLong(MediaMetadata.METADATA_KEY_DURATION, durationMs);
        if (artwork != null) {
            metadata.putBitmap(MediaMetadata.METADATA_KEY_ART, artwork)
                    .putBitmap(MediaMetadata.METADATA_KEY_ALBUM_ART, artwork);
        }
        session.setMetadata(metadata.build());

        long actions = PlaybackState.ACTION_PLAY | PlaybackState.ACTION_PAUSE
                | PlaybackState.ACTION_PLAY_PAUSE | PlaybackState.ACTION_STOP
                | PlaybackState.ACTION_SKIP_TO_NEXT | PlaybackState.ACTION_SKIP_TO_PREVIOUS
                | PlaybackState.ACTION_SEEK_TO;
        PlaybackState state = new PlaybackState.Builder()
                .setActions(actions)
                .setState(playing ? PlaybackState.STATE_PLAYING : PlaybackState.STATE_PAUSED,
                        positionMs, playing ? 1f : 0f)
                .build();
        session.setPlaybackState(state);

        if (!artworkUrl.isEmpty() && !artworkUrl.equals(artworkLoadedFrom) && !artworkLoading) {
            final String url = artworkUrl;
            artworkLoading = true;
            images.execute(() -> {
                Bitmap bitmap = fetchArtwork(url);
                artworkLoading = false;
                if (bitmap == null || !url.equals(artworkUrl)) return;
                artwork = bitmap;
                artworkLoadedFrom = url;
                publish();
                notifyShade();
            });
        }
    }

    private static Bitmap fetchArtwork(String url) {
        HttpURLConnection connection = null;
        try {
            connection = (HttpURLConnection) new URL(url).openConnection();
            connection.setConnectTimeout(8000);
            connection.setReadTimeout(8000);
            connection.setInstanceFollowRedirects(true);
            connection.setRequestProperty("User-Agent", "vibe/1.8 (Android)");
            try (InputStream in = connection.getInputStream()) {
                return BitmapFactory.decodeStream(in);
            }
        } catch (Exception ignored) {
            // No cover is a cosmetic loss; the notification still works.
            return null;
        } finally {
            if (connection != null) connection.disconnect();
        }
    }

    /** Redraws the shade after the cover arrives. */
    private void notifyShade() {
        NotificationManager manager = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        if (manager != null) manager.notify(NOTIFICATION_ID, buildNotification());
    }

    private Notification buildNotification() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationManager manager = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
            if (manager != null && manager.getNotificationChannel(CHANNEL_ID) == null) {
                NotificationChannel channel = new NotificationChannel(
                        CHANNEL_ID, "Playback", NotificationManager.IMPORTANCE_LOW);
                channel.setShowBadge(false);
                manager.createNotificationChannel(channel);
            }
        }

        PendingIntent open = PendingIntent.getActivity(
                this, 0, new Intent(this, MainActivity.class), flags());

        Notification.Builder builder = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                ? new Notification.Builder(this, CHANNEL_ID)
                : new Notification.Builder(this);
        builder.setContentTitle(title)
                .setContentText(artist)
                .setSmallIcon(android.R.drawable.ic_media_play)
                .setOngoing(playing)
                .setShowWhen(false)
                .setOnlyAlertOnce(true)
                .setContentIntent(open)
                .setPriority(Notification.PRIORITY_LOW)
                .setVisibility(Notification.VISIBILITY_PUBLIC)
                .addAction(action(android.R.drawable.ic_media_previous, "Previous", ACTION_PREVIOUS, 1))
                .addAction(action(
                        playing ? android.R.drawable.ic_media_pause : android.R.drawable.ic_media_play,
                        playing ? "Pause" : "Play",
                        playing ? ACTION_PAUSE : ACTION_PLAY, 2))
                .addAction(action(android.R.drawable.ic_media_next, "Next", ACTION_NEXT, 3));

        if (artwork != null) builder.setLargeIcon(artwork);
        if (session != null) {
            builder.setStyle(new Notification.MediaStyle()
                    .setMediaSession(session.getSessionToken())
                    .setShowActionsInCompactView(0, 1, 2));
        }
        return builder.build();
    }

    private Notification.Action action(int icon, String label, String action, int requestCode) {
        return new Notification.Action.Builder(
                Icon.createWithResource(this, icon), label, pending(action, requestCode)).build();
    }

    private PendingIntent pending(String action, int requestCode) {
        Intent intent = new Intent(this, VibePlaybackService.class).setAction(action);
        return PendingIntent.getService(this, requestCode, intent, flags());
    }

    private static int flags() {
        return Build.VERSION.SDK_INT >= Build.VERSION_CODES.M
                ? PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
                : PendingIntent.FLAG_UPDATE_CURRENT;
    }

    private void startForegroundCompat(Notification notification) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(NOTIFICATION_ID, notification,
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK);
        } else {
            startForeground(NOTIFICATION_ID, notification);
        }
    }

    @Override
    public void onDestroy() {
        images.shutdownNow();
        if (session != null) {
            session.setActive(false);
            session.release();
            session = null;
        }
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    /** Kept for the diagnostics panel: which client answered is not needed here. */
    static String describe() {
        return String.format(Locale.US, "%s — %s (%.1fs)", title, artist, durationMs / 1000.0);
    }
}
