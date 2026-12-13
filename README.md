# PhenoPlayer Mobile (Android / projector)

The Android version of PhenoPlayer Desktop, built with Expo. Made for your Android 11 projector and its remote, and works on Android phones with touch: it opens every folder and file on the external SSD and has the same **DJ crossfade** mode as the desktop app.

## Get the APK (from your phone, no laptop needed)

GitHub builds the APK automatically every time the code changes (`.github/workflows/build-apk.yml`).

1. Open the repository on GitHub and go to **Releases**, or use the link Claude gives you.
2. Tap the newest **PhenoPlayer-…apk** to download it.
3. Open the download. Allow "Install unknown apps" for your browser or file manager when Android asks.

To rebuild by hand: go to **Actions → Build APK → Run workflow**.

Builds use Expo's debug signing key, so each new APK installs over the old one and keeps your settings.

### Optional: build on the laptop with Expo instead

```
npm install
npx eas-cli login
npx eas-cli build -p android --profile preview
```

## First run on the projector

1. Plug in the SSD.
2. In PhenoPlayer, press **Allow full storage access**. Android opens a settings screen: switch on **Allow access to manage all files**, then press Back.
3. The SSD appears on the left as **USB drive / SD (XXXX-XXXX)**. Open it and browse.
   - If the projector has a folder picker, **Pick a folder** also works and is remembered.

## Your WD My Cloud NAS over Wi-Fi

PhenoPlayer streams folders from the NAS through a small helper, `nas/phenoplayer.php`, that sits next to NASFlow. It can only list folders and send files, and it works with 4K files larger than 2 GB.

1. **Put the helper on the NAS (once).** Copy `phenoplayer.php` into `\\MYCLOUD\Public\nasflow\`.
   - From a phone: download https://raw.githubusercontent.com/phenolake/PhenoPlayerMobile/main/nas/phenoplayer.php, then use NASFlow's **Turbo Uploader** to upload it into `Public/nasflow`.
2. **Check it.** Opening http://192.168.1.37/nasflow/phenoplayer.php should show `"ok":true`.
3. **Connect.** In PhenoPlayer, go to **NAS (Wi-Fi) → Add NAS**, keep `192.168.1.37`, and press **Connect**. Your shares (Public, …) appear like a drive. Play all, shuffle, subtitles, DJ mode and playlists all work.

The phone or projector must be on the same Wi-Fi as the NAS.

## Using it

| Where | Remote (projector) | Touch (phone) |
|---|---|---|
| Library | D-pad moves, **OK** opens a folder or plays from that file (the rest of the folder is queued). **Back** goes up a folder. | Tap to open or play. ⤵ = play next, ＋ = add to queue. |
| Player, controls hidden | **OK** shows the controls. **← / →** seek 10 s. **↑ / ↓** change the volume. | Tap the middle to show the controls. Tap the left or right edge to seek 10 s, the top or bottom edge for volume. |
| Player, controls shown | Only the main buttons show: ⏮ ⟲10 ▶ ⟳30 ⏭, Set start / Set end, Queue, ⇣ Copies. **⋯ More** shows the rest (volume, DJ, aspect, audio, subtitles, repeat, shuffle, screenshot, playlist, rotate, library). Buttons hide after 5 s. **Back** hides them, then returns to the library (playback continues). | Tap the progress bar to jump to that point. |
| DJ mode | In the last 5–30 s of a song, the next one starts in a corner picture-in-picture (or split screen) while the sound crossfades. Select the small video, or **Switch now**, to jump to it straight away. | Same. Tap the small video to switch. |

## Features

- **Playback:** 4K / 1080p / 720p badge in the top-left corner (toggle **4K badge**). Fit / Fill / Stretch. **Rotate** on phones: auto / wide / tall.
- **Start / end marks:** while a video plays, **Set start** and **Set end** save the current position for that video. From then on it always starts at the start mark, and at the end mark the next song starts (or DJ-mixes in, so the crossfade happens before the end mark). The marks show as green ticks on the progress bar and ✂ in the queue; **Clear marks** removes them. ⏮ jumps back to the start mark. Marks are kept per file in the app's storage, so they work from the library, the queue and playlists.
- **Queue:** shuffle, repeat off / all / one. Reorder or remove items in the **Queue** panel.
- **Copy to phone on queue:** **Next / + Queue** starts copying the video to `Download/temp` on the phone straight away, one file at a time in queue order (📱 copied, ⇣ copying, ⏳ waiting in the queue panel; ON PHONE / COPYING… tags in the library). Playing a NAS or SSD video also copies it there first. Copies are **never deleted by the app** — delete them yourself from `Download/temp` with a file manager. **⇣ Copies** (in the player's buttons and in the library under COPY TO PHONE) lists every copy with progress: pause / resume each one or all, cancel, move one to **Next**, **Download** a failed or cancelled one again, and **Clear list** (removes finished entries; the files stay). NAS copies resume where they paused; the list survives an app restart. Copying pauses if less than 500 MB is left on the phone. Without **All files access** the app cannot write to Download and uses its own cache folder instead.
- **Playlists:** **Save playlist** stores the queue as a `.m3u`. Saved playlists are listed in the library, and any `.m3u` on the drive opens with **OK** or a tap.
- **Subtitles:** a `.srt / .vtt / .ass / .ssa` with the same name as the video (`movie.srt`, `movie.en.srt`) loads automatically and shows a **SUB** tag in the library. **Subs** cycles subtitle file → subtitles inside the file → off. **Sub − / Sub +** shift the timing by 100 ms.
- **Tracks:** the **Audio** button switches between multi-language audio tracks.
- **Screenshots:** **📷 Screenshot** saves the current frame to Gallery › PhenoPlayer.
- **DJ mode:** on or off, crossfade 5–30 s, picture-in-picture or split view.
- **Resume:** reopening the app restores the last queue, paused at the same song and position.
- **Launchers:** shows in both the normal Android launcher and Android TV launchers.

## Known limits

- Playlists saved by PhenoPlayer Desktop contain Windows paths (`Z:\…`). Those entries are skipped on Android. Playlists using relative paths work when the `.m3u` sits on the SSD with the videos.
- Subtitle styling (colours, positions) from `.ass` files is simplified to plain white text.

## Files

```
App.tsx                      app entry: two video decks + screens
src/engine.ts                queue, repeat/shuffle, DJ crossfade (port of phenoplayer/engine.py)
src/screens/LibraryScreen.tsx   drives, folders, file browser
src/screens/PlayerScreen.tsx    fullscreen player, DJ stage, controls, queue panel
src/media.ts                 folder listing, media types (port of library.py)
src/nas.ts                   NAS browsing over Wi-Fi
src/cache.ts                 NAS / SSD videos are copied to Download/temp (on queue and before playing)
src/marks.ts                 start / end marks per video
nas/phenoplayer.php          helper to copy into NASFlow on the NAS
src/storageAccess.ts         SSD access: all-files permission or folder picker
src/settings.ts              settings saved in the app's storage
src/subtitles.ts             .srt / .vtt / .ass parser for subtitle files
src/playlists.ts             .m3u save / open
.github/workflows/build-apk.yml   builds the APK on GitHub
plugins/withTvLauncher.js    TV launcher entry, remote-only devices
eas.json                     APK build profile
```
