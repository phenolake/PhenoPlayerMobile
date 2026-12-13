// Copies on the phone: a NAS / SSD video is copied to Download/temp on the phone first and played from there,
// so playback is not interrupted if the Wi-Fi / NAS connection drops. A file already in the folder is reused, not copied again.
// Copies are never deleted by the app: delete them yourself from Download/temp with a file manager.
// (Without "All files access" the app cannot write to Download, and uses its own cache folder instead.)
import { Directory, DownloadTask, File, Paths } from 'expo-file-system';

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
  try {
    tempDir();
  } catch {}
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

const names = new Map<string, string>(); // uri -> temp file name (looked up once, it reads the file size)
function tempName(uri: string) {
  let n = names.get(uri);
  if (!n) {
    n = nameFor(uri, keyFor(uri));
    names.set(uri, n);
  }
  return n;
}

// ------------------------------------------------------------------ copy list
// Every copy is a job in one list (shown in the Copies panel): queued videos are copied one at a time in order;
// a video you play is copied straight away. NAS copies can be paused, resumed and cancelled.
export type JobState = 'waiting' | 'copying' | 'paused' | 'done' | 'failed' | 'cancelled';
export type CopyState = 'none' | JobState;
export type CopyJob = { uri: string; title: string; state: JobState; bytes: number; total: number; error?: string; nas: boolean };

type Job = CopyJob & { task?: DownloadTask | null; promise?: Promise<string> | null };

const jobs: Job[] = [];
const doneSet = new Set<string>();
const listeners = new Set<() => void>();
let snapshot: CopyJob[] = [];
let pausedAll = false;
let pumping = false;
let lastEmit = 0;
let emitTimer: any = null;

function changed(throttled = false) {
  if (throttled) {
    const now = Date.now();
    if (now - lastEmit < 500) {
      if (!emitTimer) emitTimer = setTimeout(() => changed(), 500);
      return;
    }
  }
  clearTimeout(emitTimer);
  emitTimer = null;
  lastEmit = Date.now();
  snapshot = jobs.map(({ uri, title, state, bytes, total, error, nas }) => ({ uri, title, state, bytes, total, error, nas }));
  persistJobs();
  listeners.forEach((l) => l());
}

export function onCopyChange(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
export const getCopyJobs = () => snapshot;
export const isPausedAll = () => pausedAll;

const find = (uri: string) => jobs.find((j) => j.uri === uri);

function titleFrom(uri: string) {
  try {
    const p = decodeURIComponent(isNasFileUrl(uri) ? (uri.split('path=')[1] ?? '').split('&')[0] : uri);
    return (p.split('/').pop() || p.split(':').pop() || 'video').replace(/\.[^.]+$/, '');
  } catch {
    return 'video';
  }
}

function ensureJob(uri: string, title?: string): Job {
  let j = find(uri);
  if (!j) {
    j = { uri, title: title || titleFrom(uri), state: 'waiting', bytes: 0, total: 0, nas: isNasFileUrl(uri) };
    jobs.push(j);
  } else if (title) j.title = title;
  return j;
}

function partFile(uri: string) {
  return new File(tempDir(), tempName(uri) + '.part');
}
function doneFile(uri: string) {
  return new File(tempDir(), tempName(uri));
}
function dropPart(uri: string) {
  try {
    const p = partFile(uri);
    if (p.exists) p.delete();
  } catch {}
}

class Stopped extends Error {}

/** Copy one job. Resolves with the file:// uri of the copy; rejects if it failed, was paused or cancelled. */
function runJob(j: Job): Promise<string> {
  if (j.promise) return j.promise;
  j.promise = (async () => {
    const done = doneFile(j.uri);
    if (done.exists && done.size > 0) {
      j.state = 'done';
      doneSet.add(j.uri);
      return done.uri;
    }
    j.state = 'copying';
    j.error = undefined;
    changed();
    const part = partFile(j.uri);
    try {
      if (j.nas) {
        let res: File | null = null;
        const onProgress = (d: { bytesWritten: number; totalBytes: number }) => {
          j.bytes = d.bytesWritten;
          j.total = d.totalBytes > 0 ? d.totalBytes : j.total;
          changed(true);
        };
        if (j.task && j.task.state === 'paused') {
          try {
            res = await j.task.resumeAsync();
          } catch (e) {
            if ((j.state as JobState) === 'cancelled') throw e;
            j.task = null; // no resume data: start again
          }
        }
        if (!j.task) {
          if (part.exists) part.delete();
          j.bytes = 0;
          j.task = File.createDownloadTask(j.uri, part, { onProgress });
          res = await j.task.downloadAsync();
        }
        if (!res) {
          // paused
          j.state = 'paused';
          throw new Stopped('Copy paused');
        }
      } else {
        if (part.exists) part.delete();
        try {
          j.total = new File(j.uri).size;
        } catch {}
        new File(j.uri).copy(part);
        j.bytes = j.total;
      }
      if (done.exists) done.delete();
      part.move(done);
      j.task = null;
      j.state = 'done';
      j.bytes = j.total || j.bytes;
      doneSet.add(j.uri);
      return done.uri;
    } catch (e: any) {
      if ((j.state as JobState) === 'paused') throw e instanceof Stopped ? e : new Stopped('Copy paused');
      if ((j.state as JobState) === 'cancelled') {
        dropPart(j.uri);
        throw new Stopped('Copy cancelled');
      }
      j.task = null;
      dropPart(j.uri);
      j.state = 'failed';
      j.error = e?.message ?? String(e);
      throw e;
    } finally {
      j.promise = null;
      changed();
      setTimeout(pump, 300); // carry on with the list
    }
  })();
  return j.promise;
}

/** Local file:// uri of the copy, for playing. Copies now (ahead of the list) unless it is already on the phone. */
export function localCopy(uri: string, title?: string): Promise<string> {
  const done = doneFile(uri);
  if (done.exists && done.size > 0) {
    doneSet.add(uri);
    const j = find(uri);
    if (j && j.state !== 'done') {
      j.state = 'done';
      changed();
    }
    return Promise.resolve(done.uri);
  }
  const j = ensureJob(uri, title);
  return runJob(j);
}

export function copyState(uri: string): CopyState {
  try {
    if (!needsCopy(uri)) return 'none';
    const j = find(uri);
    if (j && j.state !== 'done') return j.state;
    if (doneSet.has(uri)) return 'done';
    const f = doneFile(uri);
    if (f.exists && f.size > 0) {
      doneSet.add(uri); // copies are never deleted by the app, so this stays true for the session
      return 'done';
    }
    return 'none';
  } catch {
    return 'none'; // never let a status check break the screen
  }
}

const MIN_FREE = 500 * 1024 * 1024; // leave at least 500 MB free on the phone

/** Add videos to the copy list (copied one at a time, in order). Returns how many were added. */
export function prefetch(items: { uri: string; title?: string }[]): number {
  let n = 0;
  for (const it of items) {
    const st = copyState(it.uri);
    if (st === 'none' || st === 'failed' || st === 'cancelled') {
      const j = ensureJob(it.uri, it.title);
      j.state = 'waiting';
      j.error = undefined;
      n++;
    }
  }
  if (n) changed();
  pump();
  return n;
}

/** Videos removed from the queue: drop them from the list if they have not started copying. */
export function unprefetch(uris: string[]) {
  let hit = false;
  for (const u of uris) {
    const i = jobs.findIndex((j) => j.uri === u && j.state === 'waiting');
    if (i >= 0) {
      jobs.splice(i, 1);
      hit = true;
    }
  }
  if (hit) changed();
}

async function pump() {
  if (pumping) return;
  pumping = true;
  try {
    while (!pausedAll) {
      if (jobs.some((j) => j.state === 'copying')) break; // one at a time (a playing video's copy counts)
      const j = jobs.find((x) => x.state === 'waiting');
      if (!j) break;
      try {
        if (Paths.availableDiskSpace < MIN_FREE) {
          pausedAll = true;
          changed();
          lowSpace?.();
          break;
        }
      } catch {}
      try {
        await runJob(j);
      } catch {}
    }
  } finally {
    pumping = false;
  }
}

// ------------------------------------------------------- buttons in the Copies panel
export function pauseJob(uri: string) {
  const j = find(uri);
  if (!j) return;
  if (j.state === 'copying' && j.task) {
    j.state = 'paused';
    j.task.pause();
  } else if (j.state === 'waiting') j.state = 'paused';
  changed();
}

/** Resume a paused copy, or download a failed / cancelled one again. Starts it now. */
export function resumeJob(uri: string) {
  const j = find(uri);
  if (!j || j.state === 'copying' || j.state === 'done') return;
  j.state = 'waiting';
  j.error = undefined;
  jobs.splice(jobs.indexOf(j), 1);
  const first = jobs.findIndex((x) => x.state === 'waiting');
  jobs.splice(first < 0 ? jobs.length : first, 0, j); // next in line
  changed();
  if (jobs.some((x) => x.state === 'copying') || pausedAll) runJob(j).catch(() => {});
  else pump();
}

/** Move a waiting copy to the front of the list. */
export function copyNext(uri: string) {
  const j = find(uri);
  if (!j || j.state !== 'waiting') return;
  jobs.splice(jobs.indexOf(j), 1);
  const first = jobs.findIndex((x) => x.state === 'waiting');
  jobs.splice(first < 0 ? jobs.length : first, 0, j);
  changed();
}

export function cancelJob(uri: string) {
  const j = find(uri);
  if (!j || j.state === 'done') return;
  const wasCopying = j.state === 'copying';
  j.state = 'cancelled';
  if (j.task) {
    try {
      j.task.cancel();
    } catch {}
    j.task = null;
  }
  if (!wasCopying) dropPart(j.uri);
  changed();
  pump();
}

/** Remove one finished / failed / cancelled entry from the list (a copied file stays in the folder). */
export function removeJob(uri: string) {
  const i = jobs.findIndex((j) => j.uri === uri && j.state !== 'copying');
  if (i < 0) return;
  if (jobs[i].state !== 'done') cancelJob(uri);
  jobs.splice(jobs.findIndex((j) => j.uri === uri), 1);
  changed();
}

export function pauseAll() {
  pausedAll = true;
  for (const j of jobs) if (j.state === 'copying' && j.task) pauseJob(j.uri);
  changed();
}

export function resumeAll() {
  pausedAll = false;
  for (const j of jobs) if (j.state === 'paused') j.state = 'waiting';
  changed();
  pump();
}

export function cancelAll() {
  for (const j of [...jobs]) if (j.state === 'waiting' || j.state === 'paused' || j.state === 'copying') cancelJob(j.uri);
}

/** Clear finished, failed and cancelled entries (copied files stay in the folder). */
export function clearFinished() {
  for (let i = jobs.length - 1; i >= 0; i--) if (['done', 'failed', 'cancelled'].includes(jobs[i].state)) jobs.splice(i, 1);
  changed();
}

// The list survives an app restart: unfinished copies continue (paused ones stay paused).
const listFile = () => new File(Paths.document, 'copies.json');
let persistTimer: any = null;
function persistJobs() {
  clearTimeout(persistTimer);
  persistTimer = setTimeout(() => {
    try {
      const f = listFile();
      if (!f.exists) f.create();
      f.writeSync(JSON.stringify({ pausedAll, jobs: jobs.slice(-300).map(({ uri, title, state, total, error }) => ({ uri, title, state, total, error })) }));
    } catch {}
  }, 1000);
}

/** Load the saved list (call once at start-up, after cleanTemp). */
export function restoreJobs() {
  try {
    const f = listFile();
    if (!f.exists) return;
    const data = JSON.parse(f.textSync());
    pausedAll = !!data?.pausedAll;
    for (const it of data?.jobs ?? []) {
      if (!it?.uri || find(it.uri)) continue;
      const state: JobState = it.state === 'copying' ? 'waiting' : it.state;
      jobs.push({ uri: it.uri, title: it.title || titleFrom(it.uri), state, bytes: 0, total: it.total || 0, error: it.error, nas: isNasFileUrl(it.uri) });
    }
    changed();
    pump();
  } catch {}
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
