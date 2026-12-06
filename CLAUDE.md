# PhenoPlayer Mobile

Android (phone + Android 11 projector/TV) video player built with Expo / React Native, a port of PhenoPlayer Desktop. Plays from an external SSD or from a WD My Cloud NAS over Wi-Fi. Has a DJ-crossfade mode (two video decks), subtitles, playlists (.m3u), screenshots and resume.

## Stack
- Expo ~58, React 19, React Native 0.88, TypeScript (strict via `tsconfig.json`)
- `expo-video` (two `useVideoPlayer` decks), `expo-file-system`, `expo-media-library`, `expo-navigation-bar`, `expo-intent-launcher`, `expo-image-manipulator`
- Android only in practice (package `com.phenolake.phenoplayer`); `ios`/`web` scripts are Expo defaults and untested.

## Commands
- `npm install`
- `npx tsc --noEmit` — type check (there are no tests or linter)
- `npm start` / `npm run android` — Expo dev server (needs a device/emulator; native modules mean Expo Go may not suffice)
- APK: built by GitHub Actions (`.github/workflows/build-apk.yml`) on push, published to Releases. Manual alternative: `npx eas-cli build -p android --profile preview`.

## Layout
- `App.tsx` — entry; creates two video decks and one `Engine`, keeps `PlayerScreen` mounted while the library is shown so playback/DJ mixes continue.
- `src/engine.ts` — queue, shuffle/repeat, DJ crossfade, resume state (port of desktop `engine.py`). Screens subscribe via `useSyncExternalStore`.
- `src/screens/LibraryScreen.tsx` — drives, folders, NAS, file browser. `PlayerScreen.tsx` — fullscreen player, DJ stage, controls, queue panel.
- `src/media.ts` (listing/media types), `src/nas.ts` (NAS browsing), `src/storageAccess.ts` (all-files permission / folder picker), `src/subtitles.ts` (.srt/.vtt/.ass), `src/playlists.ts` (.m3u), `src/settings.ts` (persisted settings), `src/theme.ts`.
- `src/components/FocusButton.tsx` — D-pad-focusable button; all interactive UI must work with a TV remote *and* touch.
- `nas/phenoplayer.php` — read-only helper (list folders, stream files incl. >2 GB) the user copies into NASFlow on the NAS; `src/nas.ts` must stay compatible with it.
- `plugins/withTvLauncher.js` — Expo config plugin adding the TV launcher intent.

## Conventions / gotchas
- Remote (D-pad) support is a first-class requirement: use `FocusButton`, test focus order, handle Back.
- Versions: bump both `app.json` `expo.version` and `android.versionCode` for releases. Builds use Expo's debug signing key so APKs update in place.
- Cleartext HTTP is enabled on purpose (NAS at a LAN IP).
- Desktop `.m3u` files contain Windows paths; those entries are intentionally skipped.
- Keep `README.md` (user-facing setup, feature table, file list) in sync with behavior changes.
