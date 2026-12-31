# vibe — Android shell (APK)

Had l'projet huwa l'shell dyal **vibe** 3la Android: WebView kaydwi l'web app li mabniya f `dist/index.html`, w kayzid 3liha l'7wayej li l'browser ma kayqderch ydiri:

- **media notification** (play / pause / next / previous) via `VibePlaybackService`
- **InnerTube native** (`InnerTube.java`): search + extraction d l'audio mn l'telephon, b7al InnerTune/NewPipe
- **bridge JS ↔ Java**: `window.VibeNative.searchYouTube(...)`, `window.VibeNative.resolveStream(...)`, `window.VibeNative.nowPlaying(...)`

## 📁 Structure

```
apk/android/
├── settings.gradle.kts        # project name + modules
├── build.gradle.kts           # Android Gradle Plugin 8.5.2
├── gradle.properties          # AndroidX flags
├── gradle/wrapper/…           # Gradle 8.7 (wrapper properties)
└── app/
    ├── build.gradle.kts       # applicationId com.vibe.app, minSdk 24, targetSdk 34
    └── src/main/
        ├── AndroidManifest.xml
        ├── assets/index.html  # ⚠️ l'web app mabniya (l'build d dist)
        └── java/com/vibe/app/
            ├── MainActivity.java          # WebView + JS bridge
            ├── InnerTube.java             # YouTube search + audio URL
            └── VibePlaybackService.java   # foreground service + notification
```

## 🧰 Chno khassek

| 7aja | version |
| --- | --- |
| JDK | 17 |
| Android SDK platform | 34 |
| Android SDK build-tools | 34.0.0 |
| Gradle | 8.7 (wla l'wrapper) |

```bash
export JAVA_HOME=/path/to/jdk-17
export ANDROID_HOME=/path/to/android-sdk
export ANDROID_SDK_ROOT="$ANDROID_HOME"
export PATH="$JAVA_HOME/bin:$PATH"
```

Ila ma 3ndkch l'sdk:

```bash
# JDK
sudo apt-get install -y openjdk-17-jdk-headless

# Android command line tools
mkdir -p "$ANDROID_HOME/cmdline-tools" && cd "$ANDROID_HOME/cmdline-tools"
curl -LO https://dl.google.com/android/repository/commandlinetools-linux-11076708_latest.zip
unzip -q commandlinetools-linux-11076708_latest.zip && mv cmdline-tools latest

yes | "$ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager" --licenses
"$ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager" "platform-tools" "platforms;android-34" "build-tools;34.0.0"
```

Ila ma 3ndkch Gradle 8.7:

```bash
curl -LO https://services.gradle.org/distributions/gradle-8.7-bin.zip
unzip -q gradle-8.7-bin.zip    # kay3tik gradle-8.7/bin/gradle
```

## 🔨 Bina l'APK

1. **Bni l'web app** (mn l'root dyal l'repo):

```bash
bun install
bun run lint          # tsc --noEmit
bun run build         # kay3tik dist/index.html
```

2. **Dwwez l'bundle l l'assets d l'APK** (kola marra tbdel l'web code!):

```bash
cp dist/index.html apk/android/app/src/main/assets/index.html
```

3. **Bni l'APK**:

```bash
cd apk/android
gradle --no-daemon --console=plain assembleDebug   # wla: ../gradle-8.7/bin/gradle …
```

L'output:

```
apk/android/app/build/outputs/apk/debug/app-debug.apk
```

4. **Install 3la telephon** (USB debugging m7loul):

```bash
adb install -r app/build/outputs/apk/debug/app-debug.apk
```

Wla copi l'APK l telephon w 7ello (khass "Install unknown apps" + "Install anyway" 7it m3mmer b debug key).

## 🔐 Release (ila bghit tsignih b key dyalek)

```bash
keytool -genkeypair -v -keystore vibe.jks -alias vibe -keyalg RSA -keysize 2048 -validity 10000
gradle assembleRelease -Pandroid.injected.signing.store.file=vibe.jks \
  -Pandroid.injected.signing.store.password=… -Pandroid.injected.signing.key.alias=vibe \
  -Pandroid.injected.signing.key.password=…
```

(ma t'commitich `vibe.jks` wla les passwords)

## 🎵 Kifach kaykhdem l'audio

Kola track kaymchi f had l'tartib, w l'awel li ynja7 kaybqa:

1. **InnerTube native** (`InnerTube.audioJson`) → direct audio URL → `<audio>` f WebView
2. **Serveur** `/api/stream?videoId=…&artist=…&title=…` (ghir ila l'serveur mawjoud)
3. **YouTube iframe player** (`youtube.com/iframe_api`)
4. **Audius full stream** ila l'track `audius:`

⚠️ **Ma kaynch preview dyal 30s.** Ila ma lqach full stream, l'app katqffez l'track li mn ba3d (w katwerri f diagnostics `✕ Preview — previews are off`).

L'extraction native kadwi b tartib: **`VISIONOS`** → `ANDROID` → `ANDROID_VR` (ghir Android: l'client `IOS` t7ayed).

3lach `VISIONOS` l'awel: mn **August 2026** YouTube kay3ti l `ANDROID_VR` w `IOS` ghir ~1 MB d l'audio (≈30–60s) w mn ba3d kola request katrje3 **403** — hada huwa sabab li bih l'track kay9ta3. `VISIONOS` (Apple Vision Pro, client id `101`) mazal kay3ti l'track kaml bla PO token, ghir khass `visitorData` (kayjibha l'app wa7edha).

Ila YouTube ybeddel chi 7aja, bbeddel f `CLIENTS` f `InnerTube.java` (name, version, client id, user agent, context fields). Kola client 3ndo l'context dyalo (deviceMake/Model/osName/osVersion) — ma t3awedch tkhdem b wa7ed l'context l kola client.

## 🔍 Diagnostics f l'app

F "Now playing" (drawer) kayn panel **"Why this quality"**: kaywerri kola source li tjarreb (Device / Server / YouTube / Preview) b `✓` wla `✕` + l'sabab (HTTP code, player error, wla l'error li rje3 mn l'telephon).

## ⚠️ Notes

- `app/src/main/assets/index.html` huwa build artifact: 3awdo b `cp dist/index.html …` 9bel kola bina.
- `versionCode` khass yzid f kola update (daba `16`, `versionName 1.8.0`, label `vibe`).
- L'`applicationId` bqa `com.vibe.app` 3la 9asd: bdelt ghir l'label l **vibe** bach l'APK jdid yzid ytnseb 3la l'9dim bla ma tkhser l'library w l'playlists. Ila bghit package jdid (`com.aghani.app`) ghadi ykoun app mnfsla w t3awed tبدا mn ziro.
- Ila l'track t9ta3 f l'wost: l'app kat3awed tleb URL jdida mn l'telephon w katkemmel mn nafs l'blassa (`streamRecovery` f `useMusicPlayer.ts`), ghir 2 marrat. Had l'7aja katghatti l'403 li kayji mn ba3d chi MB.
- La notification katbda ghir mnin ykoun chi track 3zel (machi mn l'bidaya).

## 💾 Offline music (1.8.0)

`OfflineStore.java` kaykhezn l'audio kaml f `getFilesDir()/offline/`, m3a `index.json` fih
title/artist/artwork/duration/mime. L'page katqra l'playlist men `window.VibeNative.listDownloads()`,
w kat3ti `<audio>` URL `https://appassets.androidplatform.net/dl/<file>` — hadi `MainActivity`
kayjaweb 3liha nfso (m3a byte ranges) 7ta bla internet.

```java
downloadSong(url, key, metaJson, callbackId)  // GET kaml → key.m4a/.webm
listDownloads(callbackId)                     // JSON array
removeDownload(key, callbackId)
```

L'JS f `src/services/offline.ts`: `downloadTrack()`, `offlineSrc()`, `loadDownloads()`.
`useMusicPlayer` kaybda b `offlineSrc(track)` 9bel YouTube, 7it ila l'track mkhzzen kayt9ra
men l'telephone nichan.
