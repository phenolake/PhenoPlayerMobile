// Folder browsing and media detection (port of phenoplayer/library.py).
import { Directory } from 'expo-file-system';
import { nasList } from './nas';

export const VIDEO_EXT = new Set([
  'mp4', 'mkv', 'webm', 'mov', 'avi', 'ts', 'm2ts', 'mts', 'wmv', 'flv', 'm4v', 'mpg', 'mpeg', '3gp', 'vob', 'ogv',
]);
export const AUDIO_EXT = new Set(['mp3', 'm4a', 'aac', 'flac', 'wav', 'ogg', 'opus', 'wma']);

export const SUB_EXT = new Set(['srt', 'vtt', 'ass', 'ssa']);
export const PLAYLIST_EXT = new Set(['m3u', 'm3u8']);

/** A folder, a media file (with its matching subtitle file if one sits next to it) or a .m3u playlist. */
export type Item = { uri: string; name: string; isDir: boolean; ext: string; sub?: string; playlist?: boolean };

export function extOf(name: string) {
  const i = name.lastIndexOf('.');
  return i > 0 ? name.slice(i + 1).toLowerCase() : '';
}

export function isMedia(name: string) {
  const e = extOf(name);
  return VIDEO_EXT.has(e) || AUDIO_EXT.has(e);
}

export function isPlaylist(name: string) {
  return PLAYLIST_EXT.has(extOf(name));
}

export function isAudio(name: string) {
  return AUDIO_EXT.has(extOf(name));
}

/** Readable name from a file:// or content:// (SAF) uri. */
export function nameOf(uri: string) {
  let s = uri;
  try {
    s = decodeURIComponent(uri);
  } catch {}
  s = s.replace(/\/+$/, '');
  const cut = Math.max(s.lastIndexOf('/'), s.lastIndexOf(':'));
  return cut >= 0 ? s.slice(cut + 1) : s;
}

export function titleOf(name: string) {
  const i = name.lastIndexOf('.');
  return i > 0 ? name.slice(0, i) : name;
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

/** Folders first, then media files and playlists, both in natural order. Hidden files skipped.
 *  Subtitle files are not listed; they are attached to the video with the same name (movie.srt, movie.en.srt …). */
export function listDir(uri: string): Item[] {
  const dir = new Directory(uri);
  const out: Item[] = [];
  const subs = new Map<string, string>();
  for (const e of dir.list()) {
    let name = '';
    try {
      name = e.name || nameOf(e.uri);
    } catch {
      name = nameOf(e.uri);
    }
    if (!name || name.startsWith('.')) continue;
    const isDir = e instanceof Directory;
    const ext = extOf(name);
    if (isDir) out.push({ uri: e.uri, name, isDir: true, ext: '' });
    else if (isMedia(name)) out.push({ uri: e.uri, name, isDir: false, ext });
    else if (PLAYLIST_EXT.has(ext)) out.push({ uri: e.uri, name, isDir: false, ext, playlist: true });
    else if (SUB_EXT.has(ext)) {
      const base = titleOf(name).toLowerCase();
      // prefer movie.srt over movie.en.srt
      if (!subs.has(base)) subs.set(base, e.uri);
      const short = base.replace(/\.[a-z]{2,3}(-[a-z]{2})?$/, '');
      if (short !== base && !subs.has(short)) subs.set(short, e.uri);
    }
  }
  if (subs.size) for (const it of out) if (!it.isDir && !it.playlist) it.sub = subs.get(titleOf(it.name).toLowerCase());
  out.sort((a, b) => (a.isDir !== b.isDir ? (a.isDir ? -1 : 1) : collator.compare(a.name, b.name)));
  return out;
}

/** Parent folder of a file:// uri (content:// uris have no usable parent). */
export function parentOf(uri: string) {
  if (!uri.startsWith('file://')) return null;
  const i = uri.replace(/\/+$/, '').lastIndexOf('/');
  return i > 7 ? uri.slice(0, i) : null;
}

/** Look next to a file:// video for a subtitle with the same name. */
export function findSubFor(uri: string): string | undefined {
  const parent = parentOf(uri);
  if (!parent) return undefined;
  try {
    const me = listDir(parent).find((i) => i.uri === uri || decodeURIComponent(i.uri) === decodeURIComponent(uri));
    return me?.sub;
  } catch {
    return undefined;
  }
}

const tick = () => new Promise((r) => setTimeout(r, 0));

/** Local folder or NAS folder. */
export async function listAny(uri: string): Promise<Item[]> {
  if (uri.startsWith('nas:')) return nasList(uri);
  return listDir(uri);
}

/** All media under a folder (sub-folders included), in folder order. Yields to the UI between folders. */
export async function collectMedia(uri: string, limit = 5000, onProgress?: (n: number) => void): Promise<Item[]> {
  const found: Item[] = [];
  const walk = async (u: string, depth: number) => {
    if (found.length >= limit || depth > 12) return;
    let items: Item[] = [];
    try {
      items = await listAny(u);
    } catch {
      return;
    }
    for (const it of items) if (!it.isDir && !it.playlist && found.length < limit) found.push(it);
    onProgress?.(found.length);
    await tick();
    for (const it of items) if (it.isDir) await walk(it.uri, depth + 1);
  };
  await walk(uri, 0);
  return found;
}
