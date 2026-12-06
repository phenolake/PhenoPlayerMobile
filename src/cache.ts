// Temp copy of NAS videos: a NAS file is copied to the app's cache folder first and played from there,
// so playback is not interrupted if the Wi-Fi / NAS connection drops. A file already in the folder is reused, not copied again.
import { Directory, File, Paths } from 'expo-file-system';

const MAX_AGE_MS = 3 * 24 * 3600 * 1000; // old temp copies are removed when the app starts

export function isNasFileUrl(uri: string) {
  return /^https?:\/\//i.test(uri) && /[?&]action=file&/.test(uri);
}

let dir: Directory | null = null;
function tempDir() {
  if (!dir) {
    dir = new Directory(Paths.cache, 'nas-temp');
    if (!dir.exists) dir.create({ intermediates: true });
  }
  return dir;
}

function nameFor(uri: string) {
  let h = 5381;
  for (let i = 0; i < uri.length; i++) h = ((h * 33) ^ uri.charCodeAt(i)) >>> 0;
  let path = '';
  try {
    path = decodeURIComponent(uri.split('path=')[1] ?? '');
  } catch {}
  const base = (path.split('/').pop() || 'media').replace(/[^\w.\- ]+/g, '_').slice(-80);
  return `${h.toString(36)}_${base}`;
}

const inflight = new Map<string, Promise<string>>();

/** Local file:// uri of the temp copy. Copies from the NAS first unless the copy is already there. */
export function localCopy(uri: string): Promise<string> {
  const name = nameFor(uri);
  const done = new File(tempDir(), name);
  if (done.exists && done.size > 0) return Promise.resolve(done.uri);
  let p = inflight.get(name);
  if (!p) {
    p = (async () => {
      const part = new File(tempDir(), name + '.part');
      try {
        if (part.exists) part.delete();
        await File.downloadFileAsync(uri, part);
        if (done.exists) done.delete();
        part.move(done);
        return done.uri;
      } catch (e) {
        try {
          if (part.exists) part.delete();
        } catch {}
        throw e;
      } finally {
        inflight.delete(name);
      }
    })();
    inflight.set(name, p);
  }
  return p;
}

/** Remove half-copied and old temp files (call at start-up, when nothing is playing). */
export function cleanTemp() {
  try {
    for (const e of tempDir().list()) {
      if (!(e instanceof File)) continue;
      const old = (e.modificationTime ?? 0) < Date.now() - MAX_AGE_MS;
      if (e.name.endsWith('.part') || old) e.delete();
    }
  } catch {}
}
