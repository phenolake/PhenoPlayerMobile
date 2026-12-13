// Copies on the phone: a NAS / SSD video is copied to Download/temp on the phone first and played from there,
// so playback is not interrupted if the Wi-Fi / NAS connection drops. A file already in the folder is reused, not copied again.
// Copies are never deleted by the app: delete them yourself from Download/temp with a file manager.
// (Without "All files access" the app cannot write to Download, and uses its own cache folder instead.)
import { Directory, File, Paths } from 'expo-file-system';

export const DOWNLOAD_TEMP = 'file:///storage/emulated/0/Download/temp';

export function isNasFileUrl(uri: string) {
  return /^https?:\/\//i.test(uri) && /[?&]action=file&/.test(uri);
}

/** NAS file or a file on the SSD / USB drive (file:// or content://) that is not already a temp copy. */
export function needsCopy(uri: string) {
  if (isNasFileUrl(uri)) return true;
  return /^(file|content):\/\//i.test(uri) && !isCopy(uri);
}

/** Already one of our copies (in Download/temp or the fallback cache folder). */
function isCopy(uri: string) {
  let u = uri;
  try {
    u = decodeURIComponent(uri);
  } catch {}
  return u.includes('/nas-temp/') || u.includes('/Download/temp/') || u.includes('%2FDownload%2Ftemp%2F');
}

let dir: Directory | null = null;
let usingFallback = false;
let lastTry = 0;
function tempDir() {
  if (dir && (!usingFallback || Date.now() - lastTry < 30000)) return dir;
  lastTry = Date.now();
  try {
    const d = new Directory(DOWNLOAD_TEMP);
    if (!d.exists) d.create({ intermediates: true });
    d.list(); // throws without "All files access"
    dir = d;
    usingFallback = false;
    return d;
  } catch {}
  if (!dir) {
    dir = new Directory(Paths.cache, 'nas-temp');
    if (!dir.exists) dir.create({ intermediates: true });
  }
  usingFallback = true;
  return dir;
}

/** Where copies go, for messages: "Download/temp" or "app cache". */
export function copyFolderLabel() {
  tempDir();
  return usingFallback ? 'app cache (allow All files access to use Download/temp)' : 'Download/temp';
}

function nameFor(uri: string, key: string) {
  let h = 5381;
  for (let i = 0; i < key.length; i++) h = ((h * 33) ^ key.charCodeAt(i)) >>> 0;
  let path = '';
  try {
    path = decodeURIComponent(isNasFileUrl(uri) ? (uri.split('path=')[1] ?? '').split('&')[0] : uri);
  } catch {}
  // readable name: "Song name ~k3x9a.mp4" (the short code keeps two different files with the same name apart)
  // only plain characters: Android's file layer rejects names with [ ] { } ^ etc. (that crashed 1.2.0 at start-up)
  const base = (path.split('/').pop() || 'media').replace(/[^A-Za-z0-9 ._()\-]+/g, '_').replace(/_+/g, '_');
  const dot = base.lastIndexOf('.');
  const stem = (dot > 0 ? base.slice(0, dot) : base).slice(0, 80).trim();
  const ext = dot > 0 ? base.slice(dot) : '';
  return `${stem} ~${h.toString(36).slice(0, 5)}${ext}`;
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
const names = new Map<string, string>(); // uri -> temp file name (looked up once, it reads the file size)
function tempName(uri: string) {
  let n = names.get(uri);
  if (!n) {
    n = nameFor(uri, keyFor(uri));
    names.set(uri, n);
  }
  return n;
}

/** Local file:// uri of the temp copy. Copies from the NAS / drive first unless the copy is already there. */
export function localCopy(uri: string): Promise<string> {
  const name = tempName(uri);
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
        failed.delete(uri);
        return done.uri;
      } catch (e) {
        try {
          if (part.exists) part.delete();
        } catch {}
        failed.add(uri);
        throw e;
      } finally {
        inflight.delete(name);
        changed();
      }
    })();
    inflight.set(name, p);
    changed();
  }
  return p;
}

// ---------------------------------------------------------------- copy on queue
// Videos added to the queue are copied to the phone straight away, one at a time in queue order,
// so they are ready (and play without the NAS / drive) by the time their turn comes.
export type CopyState = 'none' | 'waiting' | 'copying' | 'done' | 'failed';

const waiting: string[] = [];
const failed = new Set<string>();
const doneSet = new Set<string>();
const listeners = new Set<() => void>();
let running = false;

function changed() {
  listeners.forEach((l) => l());
}

export function onCopyChange(fn: () => void) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function copyState(uri: string): CopyState {
  try {
    return copyStateUnsafe(uri);
  } catch {
    return 'none'; // never let a status check break the screen
  }
}

function copyStateUnsafe(uri: string): CopyState {
  if (!needsCopy(uri)) return 'none';
  const name = tempName(uri);
  if (inflight.has(name)) return 'copying';
  if (waiting.includes(uri)) return 'waiting';
  if (doneSet.has(uri)) return 'done';
  const f = new File(tempDir(), name);
  if (f.exists && f.size > 0) {
    doneSet.add(uri); // temp files are only cleaned at start-up, so this stays true for the session
    return 'done';
  }
  return failed.has(uri) ? 'failed' : 'none';
}

const MIN_FREE = 500 * 1024 * 1024; // leave at least 500 MB free on the phone

/** Queue videos for copying to the phone. Returns how many will be copied (not already there). */
export function prefetch(uris: string[]): number {
  let n = 0;
  for (const u of uris) {
    const st = copyState(u);
    if (st === 'none' || st === 'failed') {
      failed.delete(u);
      waiting.push(u);
      n++;
    }
  }
  if (n) changed();
  pump();
  return n;
}

/** Stop copying videos that were removed from the queue (a copy already in progress finishes). */
export function unprefetch(uris: string[]) {
  let hit = false;
  for (const u of uris) {
    const i = waiting.indexOf(u);
    if (i >= 0) {
      waiting.splice(i, 1);
      hit = true;
    }
  }
  if (hit) changed();
}

async function pump() {
  if (running) return;
  running = true;
  try {
    while (waiting.length) {
      const u = waiting[0];
      try {
        if (Paths.availableDiskSpace < MIN_FREE) {
          waiting.length = 0;
          failed.add(u);
          changed();
          lowSpace?.();
          break;
        }
      } catch {}
      try {
        await localCopy(u);
      } catch {}
      const i = waiting.indexOf(u);
      if (i >= 0) waiting.splice(i, 1);
      changed();
    }
  } finally {
    running = false;
  }
}

let lowSpace: (() => void) | null = null;
export function onLowSpace(fn: () => void) {
  lowSpace = fn;
}

/** Remove only half-finished copies (*.part) left by an interrupted copy. Finished copies are never deleted. */
export function cleanTemp() {
  try {
    for (const e of tempDir().list()) {
      if (e instanceof File && e.name.endsWith('.part')) e.delete();
    }
  } catch {}
}
