// Settings saved as JSON in the app's private storage (like %APPDATA%\PhenoPlayer\settings.json on desktop).
import { File, Paths } from 'expo-file-system';

export type Aspect = 'fit' | 'fill' | 'stretch';
export type Repeat = 'off' | 'all' | 'one';
export type DjView = 'pip' | 'split';

export type SavedFolder = { uri: string; label: string };
export type SavedEntry = { uri: string; title: string; sub?: string };

export type Settings = {
  folders: SavedFolder[];
  nas: SavedFolder[]; // NAS helper addresses (uri = helper url)
  volume: number; // 0..1
  muted: boolean;
  djMode: boolean;
  djOverlap: number; // seconds of crossfade
  djView: DjView;
  aspect: Aspect;
  showBadge: boolean;
  extSubs: boolean; // show subtitle files found next to the video
  subDelay: number; // seconds, + = later
  repeat: Repeat;
  resumeSession: boolean;
  lastQueue: SavedEntry[];
  lastIndex: number;
  lastPos: number;
};

export const DEFAULTS: Settings = {
  folders: [],
  nas: [],
  volume: 1,
  muted: false,
  djMode: true,
  djOverlap: 10,
  djView: 'pip',
  aspect: 'fit',
  showBadge: true,
  extSubs: true,
  subDelay: 0,
  repeat: 'off',
  resumeSession: true,
  lastQueue: [],
  lastIndex: -1,
  lastPos: 0,
};

const file = () => new File(Paths.document, 'settings.json');

export function loadSettings(): Settings {
  try {
    const f = file();
    if (f.exists) {
      const data = JSON.parse(f.textSync());
      if (data && typeof data === 'object') return { ...DEFAULTS, ...data };
    }
  } catch {
    // corrupt or unreadable: fall back to defaults
  }
  return { ...DEFAULTS };
}

export function saveSettings(s: Settings) {
  try {
    const f = file();
    if (!f.exists) f.create();
    f.writeSync(JSON.stringify(s));
  } catch {
    // best effort
  }
}
