// Start / end marks per video: playback starts at the start mark and moves on to the next song at the end mark.
// Saved by file address in marks.json in the app's private storage, so they apply wherever the video is played from
// (library, queue, playlists, DJ mixes).
import { File, Paths } from 'expo-file-system';

export type Mark = { start?: number; end?: number };

const file = () => new File(Paths.document, 'marks.json');
let cache: Record<string, Mark> | null = null;

function all(): Record<string, Mark> {
  if (cache) return cache;
  cache = {};
  try {
    const f = file();
    if (f.exists) {
      const data = JSON.parse(f.textSync());
      if (data && typeof data === 'object') cache = data;
    }
  } catch {}
  return cache!;
}

function persist() {
  try {
    const f = file();
    if (!f.exists) f.create();
    f.writeSync(JSON.stringify(all()));
  } catch {}
}

export function getMark(uri: string): Mark {
  return all()[uri] ?? {};
}

export function setMark(uri: string, m: Mark) {
  const clean: Mark = {};
  if (m.start != null && m.start > 0) clean.start = Math.round(m.start * 10) / 10;
  if (m.end != null && m.end > 0) clean.end = Math.round(m.end * 10) / 10;
  if (clean.start == null && clean.end == null) delete all()[uri];
  else all()[uri] = clean;
  persist();
}
