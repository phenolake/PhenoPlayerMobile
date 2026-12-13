// Playback engine: queue, repeat/shuffle, and DJ crossfade between two decks.
// Port of phenoplayer/engine.py from PhenoPlayer Desktop.
import * as ImageManipulator from 'expo-image-manipulator';
import * as MediaLibrary from 'expo-media-library/legacy';
import type { VideoPlayer } from 'expo-video';
import { copyFolderLabel, localCopy, needsCopy, onCopyChange, onLowSpace, prefetch, unprefetch } from './cache';
import { getMark, Mark, setMark } from './marks';
import { Cue, cueAt, loadSubtitles } from './subtitles';
import { findSubFor, Item, nameOf, titleOf } from './media';
import { DjView, Settings, saveSettings } from './settings';

const TICK_MS = 200;
const PRELOAD_LEAD = 12; // seconds before the mix starts to preload the next song
const OVERLAP_STEPS = [5, 10, 15, 20, 25, 30];

function clock(t: number) {
  const m = Math.floor(t / 60);
  const sec = Math.floor(t % 60);
  return `${m}:${String(sec).padStart(2, '0')}`;
}

export type Entry = { id: number; uri: string; title: string; sub?: string };

export function badgeFor(w?: number, h?: number): { label: string; color: string } {
  if (!w || !h) return { label: '', color: '#fff' };
  if (w >= 7600 || h >= 4300) return { label: '8K', color: '#b388ff' };
  if (w >= 3800 || h >= 2100) return { label: '4K', color: '#00e5ff' };
  if (w >= 2500 || h >= 1400) return { label: '2K', color: '#00e5ff' };
  if (w >= 1900 || h >= 1000) return { label: '1080p', color: '#00e676' };
  if (w >= 1200 || h >= 700) return { label: '720p', color: '#ffea00' };
  if (h >= 470) return { label: '480p', color: '#ffffff' };
  return { label: `${h}p`, color: '#ffffff' };
}

export type EngineState = {
  queue: Entry[];
  currentId: number | null;
  index: number;
  active: number;
  position: number;
  duration: number;
  playing: boolean;
  idle: boolean;
  mixing: boolean;
  mixNext: Entry | null;
  mixCountdown: number;
  width: number;
  height: number;
  message: string;
  subText: string;
  hasExtSub: boolean;
  settings: Settings;
  mark: Mark; // start / end marks of the current video
  surfaceGen: [number, number]; // bumped to give a deck a fresh video surface after a playback error
};

export class Engine {
  decks: [VideoPlayer, VideoPlayer];
  active = 0;
  queue: Entry[] = [];
  currentId: number | null = null;
  s: Settings;

  private nextId = 1;
  private lastIndexHint = 0;
  private deckUri: [string | null, string | null] = [null, null];
  private loadGen = [0, 0];
  private wantPlay = [false, false];
  private mixing = false;
  private preloadId: number | null = null;
  private pendingSeek: [number | null, number | null] = [null, null];
  private lastPos = 0;
  private surfaceGen: [number, number] = [0, 0];
  // A deck whose video decoder failed ("Detaching surface timed out", "Player stuck playing…") can stay hung,
  // so the next songs play on the other deck and DJ fades are paused for a minute.
  private badUntil: [number, number] = [0, 0];
  private loadedAt: [number, number] = [0, 0];
  private mixStartedAt = 0;
  private stallPos = -1;
  private stallSince = 0;
  private retried = new Map<number, number>(); // entry id -> position it was retried at
  private ended = false;
  private message = '';
  private messageTimer: any = null;
  private timer: any = null;
  private saveCounter = 0;
  private listeners = new Set<() => void>();
  private snapshot: EngineState;
  private subs: { remove(): void }[] = [];
  private cues: Cue[] = [];
  private cuesFor: number | null = null;

  constructor(decks: [VideoPlayer, VideoPlayer], settings: Settings) {
    this.decks = decks;
    this.s = settings;
    decks.forEach((p, i) => {
      p.loop = false;
      p.volume = 0;
      p.muted = settings.muted;
      p.keepScreenOnWhilePlaying = true;
      p.staysActiveInBackground = false;
      this.subs.push(p.addListener('playToEnd', () => this.onEnd(i)));
      this.subs.push(
        p.addListener('statusChange', (e: any) => {
          if (e.status === 'error') this.onError(i, e.error?.message ?? 'error', true);
        }),
      );
    });
    this.subs.push({ remove: onCopyChange(() => this.emit()) as () => void });
    onLowSpace(() => this.flash('Phone storage almost full — stopped copying queued videos'));
    this.snapshot = this.buildState();
    this.timer = setInterval(() => {
      try {
        this.tick();
      } catch (e: any) {
        // an error inside a timer would close the app: report it instead
        if (!this.message) this.flash(`Player error: ${e?.message ?? e}`);
      }
    }, TICK_MS);
  }

  destroy() {
    clearInterval(this.timer);
    this.subs.forEach((s) => s.remove());
  }

  // ------------------------------------------------------------ store API
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };
  getState = () => this.snapshot;
  private emit() {
    this.snapshot = this.buildState();
    this.listeners.forEach((l) => l());
  }
  private buildState(): EngineState {
    const act = this.act;
    const size = this.deckUri[this.active] ? act.videoTrack?.size : undefined;
    const nxt = this.mixing ? this.queue.find((e) => e.id === this.preloadId) ?? null : null;
    let dur = 0,
      pos = 0;
    try {
      dur = act.duration || 0;
      pos = act.currentTime || 0;
    } catch {}
    const cur = this.current;
    return {
      queue: this.queue,
      currentId: this.currentId,
      index: this.index,
      active: this.active,
      position: pos,
      duration: dur,
      playing: !!this.deckUri[this.active] && act.playing,
      idle: !this.deckUri[this.active],
      mixing: this.mixing,
      mixNext: nxt,
      mixCountdown: Math.max(0, Math.ceil(this.endOf(cur, dur) - pos)),
      width: size?.width ?? 0,
      height: size?.height ?? 0,
      message: this.message,
      subText: this.s.extSubs && this.cues.length && this.cuesFor === this.currentId ? cueAt(this.cues, pos - this.s.subDelay) : '',
      hasExtSub: this.cues.length > 0 && this.cuesFor === this.currentId,
      settings: this.s,
      mark: cur ? getMark(cur.uri) : {},
      surfaceGen: [this.surfaceGen[0], this.surfaceGen[1]],
    };
  }

  private flash(msg: string) {
    this.message = msg;
    clearTimeout(this.messageTimer);
    this.messageTimer = setTimeout(() => {
      this.message = '';
      this.emit();
    }, 3500);
    this.emit();
  }

  save() {
    saveSettings(this.s);
  }

  notify(msg: string) {
    this.flash(msg);
  }

  // ------------------------------------------------------------- decks
  get act() {
    return this.decks[this.active];
  }
  get stb() {
    return this.decks[1 - this.active];
  }
  private get stbIndex() {
    return 1 - this.active;
  }

  private async load(i: number, entry: Entry, paused: boolean, volume: number, startPos?: number) {
    const p = this.decks[i];
    const gen = ++this.loadGen[i];
    // start at the given position, else at the video's start mark (applied by tick() once the video has loaded)
    const at = startPos != null && startPos > 1 ? startPos : getMark(entry.uri).start ?? 0;
    this.pendingSeek[i] = at > 0 ? at : null;
    this.deckUri[i] = entry.uri;
    this.wantPlay[i] = !paused;
    p.volume = volume;
    p.muted = this.s.muted;
    try {
      p.pause();
      let src = entry.uri;
      if (needsCopy(src)) {
        // copy the NAS/drive file to the temp folder first (skipped if it is already there), then play the local copy
        const hint = setTimeout(() => gen === this.loadGen[i] && this.flash(`Copying to ${copyFolderLabel()}: ${entry.title}…`), 600);
        try {
          src = await localCopy(src, entry.title);
        } finally {
          clearTimeout(hint);
        }
        if (gen !== this.loadGen[i]) return;
      }
      await p.replaceAsync({ uri: src, metadata: { title: entry.title } });
    } catch (e: any) {
      if (gen === this.loadGen[i]) this.onError(i, e?.message ?? 'load failed');
      return;
    }
    if (gen !== this.loadGen[i]) return; // superseded by a newer load
    this.loadedAt[i] = Date.now();
    if (this.wantPlay[i]) p.play();
  }

  private stopDeck(i: number) {
    const p = this.decks[i];
    this.loadGen[i]++;
    this.deckUri[i] = null;
    this.wantPlay[i] = false;
    this.pendingSeek[i] = null;
    this.loadedAt[i] = 0;
    try {
      p.pause();
      p.volume = 0;
    } catch {}
    // Release the video a moment later, not while the other deck is resizing to fullscreen:
    // releasing both at once can make Android fail with "Detaching surface timed out".
    const gen = this.loadGen[i];
    setTimeout(() => {
      if (gen !== this.loadGen[i]) return; // the deck was reused meanwhile
      try {
        p.replace(null, true);
      } catch {}
    }, 1500);
  }

  // ------------------------------------------------------------- queue
  private entry(uri: string, title?: string, sub?: string): Entry {
    return { id: this.nextId++, uri, title: title ?? titleOf(nameOf(uri)), sub };
  }

  /** Load the subtitle file that sits next to the current video. */
  private async loadCues(e: Entry | null) {
    this.cues = [];
    this.cuesFor = null;
    if (!e) return;
    let sub = e.sub;
    if (sub === undefined) {
      sub = findSubFor(e.uri);
      e.sub = sub ?? '';
    }
    if (!sub) return;
    try {
      const cues = await loadSubtitles(sub);
      if (this.currentId !== e.id) return;
      this.cues = cues;
      this.cuesFor = e.id;
      if (this.s.extSubs) this.act.subtitleTrack = null; // don't show two sets at once
    } catch {}
  }

  get index() {
    if (this.currentId == null) return -1;
    return this.queue.findIndex((e) => e.id === this.currentId);
  }
  get current() {
    const i = this.index;
    return i >= 0 ? this.queue[i] : null;
  }

  setQueue(items: (Item | { uri: string; title: string; sub?: string })[], start = 0, play = true) {
    this.cancelMix();
    this.queue = items.map((it: any) => this.entry(it.uri, it.title ?? titleOf(it.name), it.sub));
    this.currentId = null;
    if (play && this.queue.length) this.playIndex(Math.max(0, Math.min(start, this.queue.length - 1)));
    else this.emit();
  }

  add(items: Item[], mode: 'end' | 'next' | 'now' = 'end') {
    if (!items.length) return;
    const entries = items.map((it) => this.entry(it.uri, titleOf(it.name), it.sub));
    const idx = this.index;
    if (mode !== 'end' && idx >= 0) this.queue = [...this.queue.slice(0, idx + 1), ...entries, ...this.queue.slice(idx + 1)];
    else this.queue = [...this.queue, ...entries];
    this.checkPreload();
    // copy the added videos to the phone now, so they are ready when their turn comes
    const copying = prefetch(entries.map((e) => ({ uri: e.uri, title: e.title })));
    if (mode === 'now' || this.idle) {
      this.playIndex(this.queue.findIndex((e) => e.id === entries[0].id));
    } else {
      const what = entries.length === 1 ? `Added: ${entries[0].title}` : `Added ${entries.length} files`;
      this.flash(copying ? `${what} — copying to ${copyFolderLabel()}…` : what);
    }
  }

  remove(id: number) {
    const gone = this.queue.find((e) => e.id === id);
    if (gone && !this.queue.some((e) => e.id !== id && e.uri === gone.uri)) unprefetch([gone.uri]);
    if (this.currentId === id) {
      this.lastIndexHint = this.index;
      this.currentId = null;
    }
    this.queue = this.queue.filter((e) => e.id !== id);
    this.checkPreload();
    this.emit();
  }

  move(id: number, delta: number) {
    const i = this.queue.findIndex((e) => e.id === id);
    const j = i + delta;
    if (i < 0 || j < 0 || j >= this.queue.length) return;
    const q = [...this.queue];
    [q[i], q[j]] = [q[j], q[i]];
    this.queue = q;
    this.checkPreload();
    this.emit();
  }

  clear() {
    unprefetch(this.queue.map((e) => e.uri));
    this.stop();
    this.queue = [];
    this.currentId = null;
    this.emit();
  }

  shuffle() {
    const idx = this.index;
    const head = idx >= 0 ? this.queue.slice(0, idx + 1) : [];
    const rest = idx >= 0 ? this.queue.slice(idx + 1) : [...this.queue];
    for (let i = rest.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [rest[i], rest[j]] = [rest[j], rest[i]];
    }
    this.queue = [...head, ...rest];
    this.checkPreload();
    this.flash('Queue shuffled');
  }

  cycleRepeat() {
    const order = ['off', 'all', 'one'] as const;
    this.s.repeat = order[(order.indexOf(this.s.repeat) + 1) % 3];
    this.checkPreload();
    this.save();
    this.flash(`Repeat: ${this.s.repeat}`);
  }

  // ------------------------------------------------------------ navigation
  private manualNextIndex(): number | null {
    const idx = this.index;
    if (idx < 0) {
      const h = this.lastIndexHint;
      if (h >= 0 && h < this.queue.length) return h;
      return this.queue.length && this.s.repeat === 'all' ? 0 : null;
    }
    if (idx + 1 < this.queue.length) return idx + 1;
    if (this.s.repeat === 'all' && this.queue.length) return 0;
    return null;
  }

  private naturalNextIndex(): number | null {
    if (this.s.repeat === 'one' && this.index >= 0) return this.index;
    return this.manualNextIndex();
  }

  get idle() {
    return !this.deckUri[this.active];
  }

  playIndex(i: number, startPos = 0, paused = false) {
    if (i < 0 || i >= this.queue.length) return;
    this.cancelMix();
    // the current deck's decoder failed: play on the other deck
    const other = 1 - this.active;
    if (this.isBad(this.active) && !this.isBad(other)) {
      const bad = this.active;
      this.active = other;
      this.stopDeck(bad);
    }
    const e = this.queue[i];
    this.currentId = e.id;
    this.ended = false;
    this.lastPos = 0;
    this.load(this.active, e, paused, this.s.volume, startPos);
    this.loadCues(e);
    this.emit();
  }

  next() {
    if (this.mixing) return this.finishMix();
    const n = this.manualNextIndex();
    if (n == null) return this.flash('End of queue');
    this.playIndex(n);
  }

  prev() {
    const pos = this.act.currentTime || 0;
    const start = this.startOf(this.current);
    if (pos > start + 3 && !this.idle) return this.seek(start);
    const idx = this.index;
    if (idx > 0) this.playIndex(idx - 1);
    else if (idx === 0 && this.s.repeat === 'all' && this.queue.length) this.playIndex(this.queue.length - 1);
    else this.seek(start);
  }

  togglePause() {
    if (this.idle) {
      if (this.queue.length) this.playIndex(Math.max(0, this.index));
      return;
    }
    if (this.ended) {
      this.ended = false;
      this.seek(this.startOf(this.current));
      this.act.play();
      return;
    }
    if (this.act.playing) {
      this.act.pause();
      if (this.mixing) this.stb.pause();
    } else {
      this.act.play();
      if (this.mixing) this.stb.play();
    }
    this.emit();
  }

  stop() {
    this.cancelMix();
    this.stopDeck(0);
    this.stopDeck(1);
    this.emit();
  }

  seek(pos: number) {
    if (this.mixing) this.cancelMix();
    this.ended = false;
    this.act.currentTime = Math.max(0, pos);
    this.lastPos = Math.max(0, pos);
    this.emit();
  }

  // -------------------------------------------------------------- marks
  private startOf(e: Entry | null) {
    return e ? getMark(e.uri).start ?? 0 : 0;
  }

  /** Where the song is treated as finished: its end mark, or the real end. */
  private endOf(e: Entry | null, dur: number) {
    const end = e ? getMark(e.uri).end : undefined;
    return end != null && dur > 0 && end < dur ? end : dur;
  }

  /** Set the start mark at the current position: next time this video starts here. */
  markStart() {
    const e = this.current;
    if (!e || this.idle) return this.flash('Nothing playing');
    const pos = this.act.currentTime || 0;
    const m = getMark(e.uri);
    if (m.end != null && pos >= m.end - 1) return this.flash('Start must be before the end mark');
    setMark(e.uri, { ...m, start: pos });
    this.flash(`Start marked at ${clock(pos)} — this video will start here`);
  }

  /** Set the end mark at the current position: the next song starts (or DJ-mixes in) here. */
  markEnd() {
    const e = this.current;
    if (!e || this.idle) return this.flash('Nothing playing');
    const pos = this.act.currentTime || 0;
    const m = getMark(e.uri);
    if (pos <= (m.start ?? 0) + 1) return this.flash('End must be after the start mark');
    setMark(e.uri, { ...m, end: pos });
    this.checkPreload();
    this.flash(`End marked at ${clock(pos)}`);
  }

  clearMarks() {
    const e = this.current;
    if (!e) return;
    setMark(e.uri, {});
    this.flash('Start / end marks cleared');
  }

  /** Jump to the start mark (or the beginning). */
  toStart() {
    this.seek(this.startOf(this.current));
  }

  seekBy(delta: number) {
    if (this.mixing) this.cancelMix();
    this.ended = false;
    this.lastPos = Math.max(0, (this.act.currentTime || 0) + delta);
    this.act.seekBy(delta);
    this.emit();
  }

  // -------------------------------------------------------------- audio
  setVolume(v: number) {
    this.s.volume = Math.max(0, Math.min(1, v));
    if (!this.mixing) this.act.volume = this.s.volume;
    this.save();
    this.flash(`Volume ${Math.round(this.s.volume * 100)}%`);
  }

  toggleMute() {
    this.s.muted = !this.s.muted;
    this.decks.forEach((d) => (d.muted = this.s.muted));
    this.save();
    this.flash(this.s.muted ? 'Muted' : 'Sound on');
  }

  cycleAspect() {
    const order = ['fit', 'fill', 'stretch'] as const;
    this.s.aspect = order[(order.indexOf(this.s.aspect) + 1) % 3];
    this.save();
    this.flash(`Aspect: ${this.s.aspect}`);
  }

  toggleBadge() {
    this.s.showBadge = !this.s.showBadge;
    this.save();
    this.emit();
  }

  // ------------------------------------------------------------- tracks
  cycleAudioTrack() {
    const p = this.act;
    const list = p.availableAudioTracks || [];
    if (list.length < 2) return this.flash(list.length ? 'Only one audio track' : 'No audio tracks');
    const cur = list.findIndex((t) => t.id === p.audioTrack?.id && t.label === p.audioTrack?.label);
    const nt = list[(cur + 1) % list.length];
    p.audioTrack = nt;
    this.flash(`Audio: ${nt.label || nt.language || 'track ' + ((cur + 1) % list.length + 1)}`);
  }

  /** Cycles: subtitle file next to the video → subtitles inside the file → off. */
  cycleSubtitle() {
    const p = this.act;
    const list = p.availableSubtitleTracks || [];
    const ext = this.cues.length > 0 && this.cuesFor === this.currentId;
    // options: -1 = external file, 0..n-1 = embedded, n = off
    const opts: number[] = [...(ext ? [-1] : []), ...list.map((_, i) => i), list.length];
    if (opts.length === 1) return this.flash('No subtitles for this video');
    let cur = list.length;
    if (ext && this.s.extSubs) cur = -1;
    else if (p.subtitleTrack) {
      const i = list.findIndex((t) => t.id === p.subtitleTrack?.id && t.label === p.subtitleTrack?.label);
      if (i >= 0) cur = i;
    }
    const nx = opts[(opts.indexOf(cur) + 1) % opts.length];
    this.s.extSubs = nx === -1;
    if (nx === -1) {
      p.subtitleTrack = null;
      this.flash(`Subtitles: ${nameOf(this.current?.sub ?? 'file')}`);
    } else if (nx < list.length) {
      p.subtitleTrack = list[nx];
      this.flash(`Subtitles: ${list[nx].label || list[nx].language}`);
    } else {
      p.subtitleTrack = null;
      this.flash('Subtitles: off');
    }
    this.save();
  }

  adjustSubDelay(delta: number) {
    this.s.subDelay = Math.round((this.s.subDelay + delta) * 10) / 10;
    this.save();
    this.flash(`Subtitle delay: ${this.s.subDelay >= 0 ? '+' : ''}${Math.round(this.s.subDelay * 1000)} ms`);
  }

  // ------------------------------------------------------- screenshot
  /** Saves the current frame to the gallery (album "PhenoPlayer"). */
  async screenshot() {
    if (this.idle) return this.flash('Nothing playing');
    try {
      const p = this.act;
      const [thumb] = await p.generateThumbnailsAsync(p.currentTime);
      const img = await ImageManipulator.ImageManipulator.manipulate(thumb).renderAsync();
      const res = await img.saveAsync({ format: ImageManipulator.SaveFormat.JPEG, compress: 0.92 });
      const perm = await MediaLibrary.requestPermissionsAsync(true);
      if (!perm.granted) return this.flash('Allow photo access to save screenshots');
      const asset = await MediaLibrary.createAssetAsync(res.uri);
      try {
        const album = await MediaLibrary.getAlbumAsync('PhenoPlayer');
        if (album) await MediaLibrary.addAssetsToAlbumAsync([asset], album, false);
        else await MediaLibrary.createAlbumAsync('PhenoPlayer', asset, false);
      } catch {}
      this.flash('Screenshot saved to Gallery › PhenoPlayer');
    } catch (e: any) {
      this.flash(`Screenshot failed: ${e?.message ?? e}`);
    }
  }

  playlistEntries() {
    return this.queue.map((e) => ({ uri: e.uri, title: e.title, sub: e.sub || undefined }));
  }

  // ----------------------------------------------------------------- DJ
  setDj(on: boolean) {
    this.s.djMode = on;
    if (!on) {
      if (this.mixing) this.finishMix();
      else this.resetStandby();
    }
    this.save();
    this.flash(on ? `DJ mode on (${this.s.djOverlap}s crossfade)` : 'DJ mode off');
  }

  cycleOverlap() {
    const i = OVERLAP_STEPS.indexOf(this.s.djOverlap);
    this.s.djOverlap = OVERLAP_STEPS[(i + 1) % OVERLAP_STEPS.length];
    this.save();
    this.flash(`DJ crossfade: ${this.s.djOverlap}s`);
  }

  toggleDjView() {
    this.s.djView = (this.s.djView === 'pip' ? 'split' : 'pip') as DjView;
    this.save();
    this.flash(`DJ view: ${this.s.djView === 'pip' ? 'picture-in-picture' : 'split screen'}`);
  }

  /** Jump to the incoming song immediately (click on the small video). */
  switchNow() {
    if (this.mixing) this.finishMix();
  }

  private resetStandby() {
    this.preloadId = null;
    if (this.deckUri[this.stbIndex]) this.stopDeck(this.stbIndex);
    this.stb.volume = 0;
  }

  private checkPreload() {
    if (this.preloadId == null) return;
    const n = this.naturalNextIndex();
    if (n == null || n === this.index || this.queue[n].id !== this.preloadId) this.cancelMix();
  }

  private startMix(nextIdx: number) {
    const e = this.queue[nextIdx];
    const si = this.stbIndex;
    if (this.preloadId !== e.id || !this.deckUri[si]) {
      this.preloadId = e.id;
      this.load(si, e, false, 0);
    } else {
      this.stb.volume = 0;
      this.stb.muted = this.s.muted;
      this.wantPlay[si] = true;
      this.stb.play();
    }
    this.mixing = true;
    this.mixStartedAt = Date.now();
    this.flash(`DJ mix: next up → ${e.title}`);
  }

  private finishMix() {
    if (!this.mixing) return;
    const target = this.queue.findIndex((e) => e.id === this.preloadId);
    const old = this.active;
    this.mixing = false;
    this.preloadId = null;
    this.stopDeck(old);
    this.active = 1 - this.active;
    this.lastPos = 0;
    this.stallSince = 0;
    this.stallPos = -1;
    this.act.volume = this.s.volume;
    this.act.play();
    if (target >= 0) this.currentId = this.queue[target].id;
    this.ended = false;
    this.loadCues(this.current);
    const cur = this.current;
    if (cur) this.flash(cur.title);
    else this.emit();
  }

  private cancelMix() {
    this.mixing = false;
    this.resetStandby();
    this.act.volume = this.s.volume;
  }

  // ------------------------------------------------------------ events
  private onEnd(i: number) {
    if (i !== this.active) return;
    if (this.mixing) return this.finishMix();
    if (this.ended) return;
    this.ended = true;
    const n = this.naturalNextIndex();
    if (n == null) {
      this.flash('End of queue');
    } else if (n === this.index) {
      this.ended = false;
      this.seek(this.startOf(this.current));
      this.act.play();
    } else {
      this.playIndex(n);
    }
  }

  private isBad(i: number) {
    return Date.now() < this.badUntil[i];
  }

  private onError(i: number, err: string, fromPlayer = false) {
    // a deck that failed gets a fresh video surface, so it can play again (otherwise it stays stuck at 0:00)
    this.surfaceGen[i]++;
    if (fromPlayer) this.badUntil[i] = Date.now() + 60000;
    if (i !== this.active) {
      if (this.mixing || this.preloadId != null) this.cancelMix();
      this.loadGen[i]++;
      this.deckUri[i] = null;
      this.emit();
      return;
    }
    // the old song failed during a DJ fade: just finish the fade onto the next song
    if (this.mixing && this.deckUri[1 - i]) {
      this.finishMix();
      return;
    }
    const cur = this.current;
    // failed in its last seconds: count it as finished and go on, no retry
    let nearEnd = false;
    try {
      const dd = this.decks[i].duration || 0;
      nearEnd = dd > 0 && this.endOf(cur, dd) - this.lastPos < 20;
    } catch {}
    this.loadGen[i]++;
    this.deckUri[i] = null;
    if (nearEnd) {
      const n = this.naturalNextIndex();
      if (n != null && n !== this.index) {
        setTimeout(() => this.playIndex(n), 300);
        return;
      }
    }
    // first error on this song (often a passing decoder / surface hiccup): try it again from the same point
    if (cur && !this.retried.has(cur.id)) {
      const at = this.lastPos;
      this.retried.set(cur.id, at);
      this.flash(`Playback problem — retrying “${cur.title}”…`);
      setTimeout(() => {
        const idx = this.queue.findIndex((e) => e.id === cur.id);
        if (this.currentId === cur.id && idx >= 0) this.playIndex(idx, at);
      }, 900);
      return;
    }
    this.flash(`Can't play “${cur?.title ?? 'file'}” (${err}) — skipping`);
    const n = this.manualNextIndex();
    if (n != null && n !== this.index) setTimeout(() => this.playIndex(n), 900);
    else this.stop();
  }

  // -------------------------------------------------------------- tick
  private tick() {
    const d = this.act;
    if (!this.deckUri[this.active]) {
      if (this.snapshot.playing || !this.snapshot.idle) this.emit();
      return;
    }
    let pos = 0,
      dur = 0;
    try {
      pos = d.currentTime || 0;
      dur = d.duration || 0;
    } catch {
      return;
    }
    // seek each deck to its start position as soon as its video has loaded
    for (const i of [0, 1]) {
      const at = this.pendingSeek[i];
      if (at == null || !this.deckUri[i]) continue;
      let dd = 0;
      try {
        dd = this.decks[i].duration || 0;
      } catch {}
      if (dd > 0) {
        if (at < dd - 2) this.decks[i].currentTime = at;
        this.pendingSeek[i] = null;
        if (i === this.active && at < dd - 2) {
          pos = at;
          this.lastPos = at;
        }
      }
    }

    // is the active video frozen (playing, but the position does not move)?
    const now = Date.now();
    let playingNow = false;
    try {
      playingNow = d.playing;
    } catch {}
    if (playingNow && Math.abs(pos - this.stallPos) < 0.05) {
      if (!this.stallSince) this.stallSince = now;
    } else {
      this.stallPos = pos;
      this.stallSince = 0;
    }
    const stalled = this.stallSince > 0 && now - this.stallSince > 1500;

    // the video never loaded (stays at 0:00): treat it as a failed deck
    if (dur <= 0 && this.wantPlay[this.active] && this.loadedAt[this.active] && now - this.loadedAt[this.active] > 15000) {
      this.loadedAt[this.active] = 0;
      this.onError(this.active, 'video did not start', true);
      return;
    }

    if (dur > 0) {
      const cur = this.current;
      const end = this.endOf(cur, dur);
      const remaining = end - pos;
      const overlap = this.s.djOverlap;
      const nxt = this.naturalNextIndex();
      const canMix =
        this.s.djMode && nxt != null && nxt !== this.index && end - this.startOf(cur) > overlap + 1 && !this.isBad(this.stbIndex);

      if (canMix && !this.mixing) {
        const e = this.queue[nxt!];
        if (remaining <= overlap + PRELOAD_LEAD && this.preloadId !== e.id) {
          this.preloadId = e.id;
          this.load(this.stbIndex, e, true, 0);
        }
        if (remaining <= overlap && d.playing) this.startMix(nxt!);
      }

      if (this.mixing) {
        const ratio = Math.max(0, Math.min(1, remaining / overlap));
        d.volume = this.s.volume * Math.pow(ratio, 0.7);
        this.stb.volume = this.s.volume * Math.pow(1 - ratio, 0.7);
        // finish the fade at the end, or if the old video freezes before its end (its audio is often a bit
        // shorter than the video), or if the fade has run too long: never wait for a position that won't come
        if (remaining <= 0.35 || (stalled && remaining < 4) || now - this.mixStartedAt > (overlap + 4) * 1000) {
          this.finishMix();
          this.emit();
          return;
        }
      }

      // without a DJ fade: a video frozen in its last seconds counts as finished
      if (!this.mixing && !this.ended && stalled && remaining < 4) {
        this.stallSince = 0;
        this.onEnd(this.active);
        return;
      }

      // reached the end mark (only when playing across it, so seeking past it by hand still works)
      if (!this.mixing && end < dur && !this.ended && this.pendingSeek[this.active] == null && this.lastPos < end && pos >= end) {
        this.lastPos = pos;
        const n = this.naturalNextIndex();
        if (n == null) d.pause();
        this.onEnd(this.active);
        return;
      }
    }
    this.lastPos = pos;
    const cid = this.currentId;
    if (cid != null && this.retried.has(cid) && d.playing && pos > (this.retried.get(cid) ?? 0) + 15) this.retried.delete(cid);

    // remember where we are every ~5 s so the next launch resumes here
    if (++this.saveCounter >= 25) {
      this.saveCounter = 0;
      this.s.lastQueue = this.playlistEntries();
      this.s.lastIndex = this.index;
      this.s.lastPos = pos;
      this.save();
    }
    this.emit();
  }

  /** Restore the last session (paused at the same song and position). */
  restore() {
    const q = this.s.lastQueue;
    if (!this.s.resumeSession || !q?.length) return;
    this.queue = q.map((e) => this.entry(e.uri, e.title, e.sub));
    const i = this.s.lastIndex;
    if (i >= 0 && i < this.queue.length) this.playIndex(i, this.s.lastPos, true);
    else this.emit();
  }
}
