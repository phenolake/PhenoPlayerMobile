// Finding the SSD: either pick a folder with Android's folder picker, or use "all files" access
// and read the drive directly from /storage/XXXX-XXXX (works on projectors with no folder picker).
import { Directory, File } from 'expo-file-system';
import * as IntentLauncher from 'expo-intent-launcher';
import { PermissionsAndroid, Platform } from 'react-native';

export const PACKAGE = 'com.phenolake.phenoplayer';

export type Root = { uri: string; label: string; kind: 'usb' | 'internal' | 'saved' };

function canList(path: string) {
  try {
    new Directory(path).list();
    return true;
  } catch {
    return false;
  }
}

export function hasDirectAccess() {
  return canList('file:///storage/emulated/0');
}

/** Ask for storage permission. Opens the "All files access" screen when available. */
export async function requestDirectAccess(): Promise<boolean> {
  if (Platform.OS !== 'android') return false;
  try {
    await PermissionsAndroid.requestMultiple([
      PermissionsAndroid.PERMISSIONS.READ_EXTERNAL_STORAGE,
      'android.permission.READ_MEDIA_VIDEO' as any,
      'android.permission.READ_MEDIA_AUDIO' as any,
    ]);
  } catch {}
  // Reading media files may already work now; listing a whole USB drive needs "All files access".
  if (storageRoots().some((r) => r.kind === 'usb')) return true;
  {
    try {
      await IntentLauncher.startActivityAsync('android.settings.MANAGE_APP_ALL_FILES_ACCESS_PERMISSION', {
        data: `package:${PACKAGE}`,
      });
    } catch {
      try {
        await IntentLauncher.startActivityAsync('android.settings.MANAGE_ALL_FILES_ACCESS_PERMISSION');
      } catch {}
    }
  }
  return hasDirectAccess();
}

/** USB drives / SD cards / internal storage visible through direct file access. */
export function storageRoots(): Root[] {
  const roots: Root[] = [];
  const seen = new Set<string>();
  const add = (path: string, label: string, kind: Root['kind']) => {
    const uri = 'file://' + path;
    if (seen.has(uri) || !canList(uri)) return;
    seen.add(uri);
    roots.push({ uri, label, kind });
  };
  // 1) /storage lists every mounted volume (XXXX-XXXX = USB drive or SD card)
  try {
    for (const e of new Directory('file:///storage').list()) {
      const n = e.name;
      if (n === 'self' || n === 'emulated' || !(e instanceof Directory)) continue;
      add(`/storage/${n}`, `USB drive / SD (${n})`, 'usb');
    }
  } catch {}
  // 2) Fallback: read the mount table
  try {
    const mounts = new File('file:///proc/mounts').textSync().split('\n');
    for (const line of mounts) {
      const m = line.split(' ')[1];
      if (!m) continue;
      const mm = m.match(/^\/(?:storage|mnt\/media_rw)\/([0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}|[0-9A-Fa-f]{8,16})$/);
      if (mm) add(`/storage/${mm[1]}`, `USB drive / SD (${mm[1]})`, 'usb');
    }
  } catch {}
  add('/storage/emulated/0', 'Internal storage', 'internal');
  return roots;
}

/** Android's folder picker (Storage Access Framework). Throws if the device has no picker. */
export async function pickFolder(): Promise<Root> {
  const dir = await Directory.pickDirectoryAsync();
  let label = '';
  try {
    label = dir.name;
  } catch {}
  return { uri: dir.uri, label: label || 'Folder', kind: 'saved' };
}
