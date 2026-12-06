// .m3u playlists: saved in the app's own storage, and any .m3u found on the SSD can be opened.
import { Directory, File, Paths } from 'expo-file-system';
import { nameOf, parentOf, titleOf } from './media';

export type PlEntry = { uri: string; title: string; sub?: string };
export type SavedPlaylist = { uri: string; name: string };

function dir() {
  const d = new Directory(Paths.document, 'playlists');
  if (!d.exists) d.create({ intermediates: true });
  return d;
}

export function listPlaylists(): SavedPlaylist[] {
  try {
    return dir()
      .list()
      .filter((f) => f instanceof File && /\.m3u8?$/i.test(f.name))
      .map((f) => ({ uri: f.uri, name: titleOf(f.name) }))
      .sort((a, b) => b.name.localeCompare(a.name));
  } catch {
    return [];
  }
}

export function savePlaylist(entries: PlEntry[], name?: string): string {
  const stamp = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  const nm = (name || `Playlist ${stamp.getFullYear()}-${pad(stamp.getMonth() + 1)}-${pad(stamp.getDate())} ${pad(stamp.getHours())}-${pad(stamp.getMinutes())}`).replace(/[\\/:*?"<>|]/g, '-');
  const body = ['#EXTM3U', ...entries.flatMap((e) => [`#EXTINF:-1,${e.title}`, ...(e.sub ? [`#EXTVLCOPT:sub-file=${e.sub}`] : []), e.uri])].join('\n') + '\n';
  const f = new File(dir(), `${nm}.m3u`);
  if (!f.exists) f.create();
  f.writeSync(body);
  return nm;
}

export function deletePlaylist(uri: string) {
  try {
    new File(uri).delete();
  } catch {}
}

/** Read a .m3u. Relative paths are resolved next to the playlist (works for file:// locations). */
export async function readPlaylist(uri: string): Promise<PlEntry[]> {
  const raw = (/^https?:/i.test(uri) ? await (await fetch(uri)).text() : await new File(uri).text()).replace(/^﻿/, '').replace(/\r/g, '');
  const base = parentOf(uri);
  const out: PlEntry[] = [];
  let title = '';
  let sub: string | undefined;
  for (const line of raw.split('\n').map((l) => l.trim())) {
    if (!line) continue;
    if (line.startsWith('#EXTINF')) {
      title = line.slice(line.indexOf(',') + 1).trim();
      continue;
    }
    if (line.startsWith('#EXTVLCOPT:sub-file=')) {
      sub = line.slice('#EXTVLCOPT:sub-file='.length);
      continue;
    }
    if (line.startsWith('#')) continue;
    let u = line;
    if (/^[a-z]+:\/\//i.test(u)) {
      // already a uri
    } else if (u.startsWith('/')) {
      u = 'file://' + encodeURI(u);
    } else if (/^[A-Za-z]:[\\/]/.test(u)) {
      continue; // a Windows path from PhenoPlayer Desktop: not reachable on Android
    } else if (base) {
      u = base + '/' + encodeURI(u.replace(/\\/g, '/'));
    } else continue;
    out.push({ uri: u, title: title || titleOf(nameOf(u)), sub });
    title = '';
    sub = undefined;
  }
  return out;
}
