// Temp copy of NAS videos: a NAS file is copied to the app's cache folder first and played from there,
// so playback is not interrupted if the Wi-Fi / NAS connection drops. A file already in the folder is reused, not copied again.
import { Directory, File, Paths } from 'expo-file-system';

const MAX_AGE_MS = 3 * 24 * 3600 * 1000; // old temp copies are removed when the app starts

export function isNasFileUrl(uri: string) {
  return /^https?:\/\//i.test(uri) && /[?&]action=file&/.test(uri);
}

/** NAS file or a file on the SSD / USB drive (file:// or content://) that is not already a temp copy. */
export function needsCopy(uri: string) {
  if (isNasFileUrl(uri)) return true;
  return /^(file|content):\/\//i.test(uri) && !uri.includes('/nas-temp/');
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
    path = decodeURIComponent(isNasFileUrl(uri) ? uri.split('path=')[1] ?? '' : uri);
  } catch {}
  const base = (path.split('/').pop() || 'media').replace(/[^\w.\- ]+/g, '_').slice(-80);
  return `${h.toString(36)}_${base}`;
}

// Local copy: include the size so a changed file is copied again.
function keyFor(uri: string) {
  if (isNasFileUrl(uri)) return uri;
  let size = 0;
  try {
    size = new File(uri).size;
  } catch {}
  return `${uri}|${size}`;
}

const inflight = new Map<string, Promise<string>>();

/** Local file:// uri of the temp copy. Copies from the NAS / drive first unless the copy is already there. */
export function localCopy(uri: string): Promise<string> {
  const name = nameFor(keyFor(uri));
  const done = new File(tempDir(), name);
  if (done.exists && done.size > 0) return Promise.resolve(done.uri);
  let p = inflight.get(name);
  if (!p) {
    p = (async () => {
      const part = new File(tempDir(), name + '.part');
      try {
        if (part.exists) part.delete();
        if (isNasFileUrl(uri)) await File.downloadFileAsync(uri, part);
        else new File(uri).copy(part);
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
