// Browsing and streaming the WD My Cloud over Wi-Fi through nas/phenoplayer.php (installed in NASFlow).
// A NAS folder is written as   nas:<helper url>#<path>   e.g. nas:http://192.168.1.37/nasflow/phenoplayer.php#Public/Movies
import { extOf, isMedia, Item, PLAYLIST_EXT, SUB_EXT, titleOf } from './media';

export type NasServer = { url: string; label: string };

export const DEFAULT_NAS = '192.168.1.37';

export function isNas(uri: string) {
  return uri.startsWith('nas:');
}

export function nasFolderUri(url: string, path = '') {
  return `nas:${url}#${path}`;
}

function split(uri: string) {
  const s = uri.slice(4);
  const i = s.indexOf('#');
  return i < 0 ? { url: s, path: '' } : { url: s.slice(0, i), path: s.slice(i + 1) };
}

export function fileUrl(url: string, path: string) {
  return `${url}?action=file&path=${encodeURIComponent(path)}`;
}

/** "192.168.1.37" → "http://192.168.1.37/nasflow/phenoplayer.php" (a full address is kept as it is). */
export function helperUrl(input: string) {
  let s = input.trim().replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(s)) s = 'http://' + s;
  if (!/\.php$/i.test(s)) s += '/nasflow/phenoplayer.php';
  return s;
}

async function getJson(u: string, ms = 8000) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms);
  try {
    const r = await fetch(u, { signal: ctl.signal });
    const text = await r.text();
    try {
      return { status: r.status, data: JSON.parse(text) };
    } catch {
      return { status: r.status, data: null };
    }
  } finally {
    clearTimeout(t);
  }
}

/** Checks the helper answers. Returns an error message, or '' when it works. */
export async function nasPing(url: string): Promise<string> {
  try {
    const { status, data } = await getJson(url);
    if (data?.ok && data?.app === 'PhenoPlayer NAS') return '';
    if (status === 404) return 'The NAS answered, but phenoplayer.php is not in the nasflow folder yet.';
    return `The NAS answered with an unexpected page (HTTP ${status}).`;
  } catch {
    return "Can't reach the NAS. Check the IP address and that this device is on the same Wi-Fi.";
  }
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

export async function nasList(uri: string): Promise<Item[]> {
  const { url, path } = split(uri);
  const { status, data } = await getJson(`${url}?action=list&path=${encodeURIComponent(path)}`, 15000);
  if (!data?.ok) throw new Error(data?.error || `NAS error ${status}`);
  const out: Item[] = [];
  const subs = new Map<string, string>();
  for (const e of data.items as { name: string; path: string; dir: boolean }[]) {
    const ext = extOf(e.name);
    if (e.dir) out.push({ uri: nasFolderUri(url, e.path), name: e.name, isDir: true, ext: '' });
    else if (isMedia(e.name)) out.push({ uri: fileUrl(url, e.path), name: e.name, isDir: false, ext });
    else if (PLAYLIST_EXT.has(ext)) out.push({ uri: fileUrl(url, e.path), name: e.name, isDir: false, ext, playlist: true });
    else if (SUB_EXT.has(ext)) {
      const base = titleOf(e.name).toLowerCase();
      if (!subs.has(base)) subs.set(base, fileUrl(url, e.path));
      const short = base.replace(/\.[a-z]{2,3}(-[a-z]{2})?$/, '');
      if (short !== base && !subs.has(short)) subs.set(short, fileUrl(url, e.path));
    }
  }
  if (subs.size) for (const it of out) if (!it.isDir && !it.playlist) it.sub = subs.get(titleOf(it.name).toLowerCase());
  out.sort((a, b) => (a.isDir !== b.isDir ? (a.isDir ? -1 : 1) : collator.compare(a.name, b.name)));
  return out;
}
