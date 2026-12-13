// Folder library: SSD / USB drives, saved folders, playlists and a file browser.
// Works with a TV / projector remote (D-pad + OK) and with touch on phones.
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, BackHandler, FlatList, Pressable, ScrollView, StyleSheet, Text, TextInput, useWindowDimensions, View } from 'react-native';
import { copyState, CopyState, getCopyJobs } from '../cache';
import CopiesPanel from '../components/CopiesPanel';
import FocusButton from '../components/FocusButton';
import { Engine, EngineState } from '../engine';
import { collectMedia, isAudio, Item, listAny } from '../media';
import { DEFAULT_NAS, helperUrl, isNas, nasFolderUri, nasPing } from '../nas';
import { deletePlaylist, listPlaylists, readPlaylist, SavedPlaylist } from '../playlists';
import { saveSettings } from '../settings';
import { hasDirectAccess, pickFolder, requestDirectAccess, Root, storageRoots } from '../storageAccess';
import { C, FOCUS_RING } from '../theme';

type Props = { engine: Engine; state: EngineState; onOpenPlayer: () => void };
type Place = { uri: string; label: string };

export default function LibraryScreen({ engine, state, onOpenPlayer }: Props) {
  const s = state.settings;
  const { width } = useWindowDimensions();
  const compact = width < 760; // phone in portrait (or a small phone in landscape)
  const [roots, setRoots] = useState<Root[]>([]);
  const [playlists, setPlaylists] = useState<SavedPlaylist[]>([]);
  const [stack, setStack] = useState<Place[]>([]);
  const [items, setItems] = useState<Item[]>([]);
  const [copiesOpen, setCopiesOpen] = useState(false);
  const jobs = getCopyJobs();
  const pendingCopies = jobs.filter((j) => j.state === 'waiting' || j.state === 'copying' || j.state === 'paused').length;
  const copyingNow = jobs.find((j) => j.state === 'copying');
  // copy-to-phone status of the queued videos (shown as a tag on their rows)
  const copies = new Map<string, CopyState>(state.queue.map((e) => [e.uri, copyState(e.uri)]));
  const copySig = [...copies].map(([u, c]) => u + c).join('|');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [direct, setDirect] = useState(false);
  const [nasOpen, setNasOpen] = useState(false);
  const [nasIp, setNasIp] = useState(DEFAULT_NAS);
  const [nasMsg, setNasMsg] = useState('');
  const [loading, setLoading] = useState(false);

  const refreshRoots = useCallback(() => {
    const ok = hasDirectAccess();
    setDirect(ok);
    const sys = ok ? storageRoots() : [];
    const saved: Root[] = s.folders.map((f) => ({ uri: f.uri, label: f.label, kind: 'saved' }));
    setRoots([...sys.filter((r) => r.kind === 'usb'), ...saved, ...sys.filter((r) => r.kind === 'internal')]);
    setPlaylists(listPlaylists());
  }, [s.folders]);

  useEffect(refreshRoots, [refreshRoots]);
  // playlists saved from the player show up when you come back
  useEffect(() => setPlaylists(listPlaylists()), [state.message]);

  const here = stack[stack.length - 1];

  useEffect(() => {
    if (!here) return setItems([]);
    let live = true;
    setError('');
    setLoading(true);
    listAny(here.uri)
      .then((list) => live && setItems(list))
      .catch((e: any) => {
        if (!live) return;
        setItems([]);
        setError(isNas(here.uri) ? `Can't open this NAS folder: ${e?.message ?? e}. Is the NAS on and on the same Wi-Fi?` : `Can't open this folder: ${e?.message ?? e}`);
      })
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
  }, [here?.uri]);

  const connectNas = async () => {
    const url = helperUrl(nasIp);
    setNasMsg('Connecting…');
    const err = await nasPing(url);
    if (err) return setNasMsg(err);
    const label = `NAS ${nasIp.replace(/^https?:\/\//, '').split('/')[0]}`;
    if (!s.nas.some((n) => n.uri === url)) {
      s.nas = [...s.nas, { uri: url, label }];
      saveSettings(s);
    }
    setNasMsg('');
    setNasOpen(false);
    setStack([{ uri: nasFolderUri(url), label }]);
  };

  const removeNas = (url: string) => {
    s.nas = s.nas.filter((n) => n.uri !== url);
    saveSettings(s);
    setStack([]);
  };

  // Remote / phone BACK goes up one folder
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (copiesOpen) {
        setCopiesOpen(false);
        return true;
      }
      if (stack.length) {
        setStack((st) => st.slice(0, -1));
        return true;
      }
      if (state.currentId != null) {
        onOpenPlayer();
        return true;
      }
      return false;
    });
    return () => sub.remove();
  }, [stack.length, state.currentId, copiesOpen]);

  const openRoot = (r: Place) => setStack([{ uri: r.uri, label: r.label }]);

  const addFolder = async () => {
    try {
      const r = await pickFolder();
      if (!s.folders.some((f) => f.uri === r.uri)) {
        s.folders = [...s.folders, { uri: r.uri, label: r.label }];
        saveSettings(s);
      }
      refreshRoots();
      openRoot(r);
    } catch {
      setError('This device has no folder picker. Use "Allow full storage access" instead.');
    }
  };

  const allowAccess = async () => {
    const ok = await requestDirectAccess();
    refreshRoots();
    if (!ok) setError('Turn on "Allow access to manage all files" for PhenoPlayer, then come back.');
  };

  const removeSaved = (uri: string) => {
    s.folders = s.folders.filter((f) => f.uri !== uri);
    saveSettings(s);
    refreshRoots();
  };

  const files = useMemo(() => items.filter((i) => !i.isDir && !i.playlist), [items]);

  const playFrom = (it: Item) => {
    engine.setQueue(files, files.indexOf(it));
    onOpenPlayer();
  };

  const playFolder = async (uri: string, shuffle: boolean) => {
    setBusy('Scanning…');
    const all = await collectMedia(uri, 5000, (n) => setBusy(`Scanning… ${n} files`));
    setBusy('');
    if (!all.length) return setError('No videos or songs found in this folder.');
    engine.setQueue(all, 0, false);
    if (shuffle) engine.shuffle();
    engine.playIndex(0);
    onOpenPlayer();
  };

  const openPlaylist = async (uri: string) => {
    try {
      const entries = await readPlaylist(uri);
      if (!entries.length) return setError('This playlist has no files that can be found on this device.');
      engine.setQueue(entries, 0);
      onOpenPlayer();
    } catch (e: any) {
      setError(`Can't open playlist: ${e?.message ?? e}`);
    }
  };

  // ---------------------------------------------------------------- home panel
  const home = (
    <ScrollView style={compact ? styles.homeCompact : styles.side} contentContainerStyle={{ gap: 6, paddingBottom: 24 }}>
      <Text style={styles.brand}>
        Pheno<Text style={{ color: C.accent }}>Player</Text>
      </Text>

      {state.currentId != null && (
        <FocusButton style={styles.nowBtn} onPress={onOpenPlayer}>
          <View style={{ flex: 1 }}>
            <Text style={styles.nowLabel}>{state.playing ? '▶ NOW PLAYING' : '❚❚ PAUSED'}</Text>
            <Text style={styles.nowTitle} numberOfLines={1}>
              {state.queue[state.index]?.title ?? ''}
            </Text>
          </View>
        </FocusButton>
      )}

      <Text style={styles.section}>DRIVES & FOLDERS</Text>
      {!roots.length && <Text style={styles.hintLeft}>No drives yet. Plug in the SSD, then allow access below.</Text>}
      {roots.map((r, index) => (
        <FocusButton
          key={r.uri}
          preferredFocus={index === 0 && !here && state.currentId == null}
          icon={r.kind === 'usb' ? '🖴' : r.kind === 'internal' ? '📱' : '📁'}
          label={r.label}
          onPress={() => openRoot(r)}
          active={here?.uri === r.uri}
        />
      ))}
      {!direct && <FocusButton icon="🔓" label="Allow full storage access" onPress={allowAccess} />}
      <FocusButton icon="＋" label="Pick a folder" onPress={addFolder} />
      {direct && <FocusButton icon="⟳" label="Refresh drives" onPress={refreshRoots} />}

      <Text style={styles.section}>NAS (WI-FI)</Text>
      {s.nas.map((n) => (
        <FocusButton key={n.uri} icon="🗄" label={n.label} onPress={() => setStack([{ uri: nasFolderUri(n.uri), label: n.label }])} active={!!here && here.uri.startsWith('nas:' + n.uri)} />
      ))}
      {nasOpen ? (
        <View style={styles.nasBox}>
          <Text style={styles.hintLeft}>NAS IP address</Text>
          <TextInput
            value={nasIp}
            onChangeText={setNasIp}
            onSubmitEditing={connectNas}
            keyboardType="url"
            autoCapitalize="none"
            autoCorrect={false}
            style={styles.input}
            placeholder="192.168.1.37"
            placeholderTextColor={C.text2}
          />
          <View style={{ flexDirection: 'row', gap: 6 }}>
            <FocusButton label="Connect" onPress={connectNas} style={{ flex: 1 }} active activeColor={C.green} />
            <FocusButton label="Cancel" onPress={() => { setNasOpen(false); setNasMsg(''); }} />
          </View>
          {!!nasMsg && <Text style={[styles.hintLeft, { color: nasMsg.startsWith('Connecting') ? C.text2 : C.accent2 }]}>{nasMsg}</Text>}
        </View>
      ) : (
        <FocusButton icon="＋" label={s.nas.length ? 'Add another NAS' : 'Add NAS (192.168.1.37)'} onPress={() => setNasOpen(true)} />
      )}

      <Text style={styles.section}>COPY TO PHONE</Text>
      <FocusButton
        label={
          pendingCopies
            ? `⇣ Copies: ${pendingCopies} pending${copyingNow && copyingNow.total ? ` (${Math.round((copyingNow.bytes / copyingNow.total) * 100)}%)` : ''}`
            : `⇣ Copies${jobs.length ? ` (${jobs.length})` : ''}`
        }
        active={copiesOpen}
        onPress={() => setCopiesOpen((c) => !c)}
      />

      <Text style={styles.section}>PLAYLISTS</Text>
      {!playlists.length && <Text style={styles.hintLeft}>Save the queue from the player (Save playlist), or open any .m3u on the drive.</Text>}
      {playlists.map((p) => (
        <View key={p.uri} style={{ flexDirection: 'row', gap: 6 }}>
          <FocusButton icon="☰" label={p.name} onPress={() => openPlaylist(p.uri)} style={{ flex: 1 }} />
          <FocusButton
            icon="✕"
            onPress={() => {
              deletePlaylist(p.uri);
              setPlaylists(listPlaylists());
            }}
          />
        </View>
      ))}

      <Text style={styles.section}>DJ MODE</Text>
      <FocusButton label={s.djMode ? 'DJ on' : 'DJ off'} onPress={() => engine.setDj(!s.djMode)} active={s.djMode} activeColor={C.accent2} />
      <View style={{ flexDirection: 'row', gap: 6 }}>
        <FocusButton label={`${s.djOverlap}s fade`} onPress={() => engine.cycleOverlap()} style={{ flex: 1 }} />
        <FocusButton label={s.djView === 'pip' ? 'PIP' : 'Split'} onPress={() => engine.toggleDjView()} style={{ flex: 1 }} />
      </View>
      {!!error && !here && <Text style={[styles.hintLeft, { color: C.accent2 }]}>{error}</Text>}
    </ScrollView>
  );

  // ---------------------------------------------------------------- browser
  const browser = here ? (
    <View style={styles.main}>
      <View style={styles.header}>
        <FocusButton icon="←" label={compact ? undefined : 'Back'} onPress={() => setStack((st) => st.slice(0, -1))} />
        <Text style={styles.path} numberOfLines={compact ? 2 : 1}>
          {compact ? here.label : stack.map((x) => x.label).join('  ›  ')}
        </Text>
        {!compact && (
          <>
            <FocusButton icon="▶" label="Play all" onPress={() => playFolder(here.uri, false)} />
            <FocusButton icon="🔀" label="Shuffle" onPress={() => playFolder(here.uri, true)} />
          </>
        )}
        {stack.length === 1 && isNas(here.uri) && (
          <FocusButton icon="✕" label={compact ? undefined : 'Forget'} onPress={() => removeNas(here.uri.slice(4).split('#')[0])} />
        )}
        {roots.find((r) => r.uri === here.uri && r.kind === 'saved') && stack.length === 1 && (
          <FocusButton icon="✕" label={compact ? undefined : 'Forget'} onPress={() => { removeSaved(here.uri); setStack([]); }} />
        )}
      </View>
      {compact && (
        <View style={[styles.header, { marginTop: -4 }]}>
          <FocusButton icon="▶" label="Play all" onPress={() => playFolder(here.uri, false)} style={{ flex: 1 }} />
          <FocusButton icon="🔀" label="Shuffle" onPress={() => playFolder(here.uri, true)} style={{ flex: 1 }} />
        </View>
      )}
      {busy || loading ? (
        <View style={styles.center}>
          <ActivityIndicator color={C.accent} size="large" />
          <Text style={styles.hint}>{busy || 'Loading…'}</Text>
        </View>
      ) : (
        <FlatList
          data={items}
          extraData={copySig}
          keyExtractor={(i) => i.uri}
          initialNumToRender={20}
          ListEmptyComponent={<Text style={styles.hint}>{error || 'No folders, videos or songs here.'}</Text>}
          renderItem={({ item, index }) => (
            <Row
              item={item}
              compact={compact}
              first={index === 0}
              current={state.queue[state.index]?.uri === item.uri}
              copy={copies.get(item.uri)}
              onOpen={() =>
                item.isDir ? setStack((st) => [...st, { uri: item.uri, label: item.name }]) : item.playlist ? openPlaylist(item.uri) : playFrom(item)
              }
              onAdd={() => engine.add([item], 'end')}
              onNext={() => engine.add([item], 'next')}
            />
          )}
        />
      )}
    </View>
  ) : (
    <View style={styles.center}>
      <Text style={styles.welcome}>Open your SSD from the left</Text>
      <Text style={styles.hint}>
        {direct
          ? 'Your USB drive shows as "USB drive / SD". If it is missing, re-plug it and press Refresh drives.'
          : 'Press "Allow full storage access" and switch it on, or use "Pick a folder".'}
      </Text>
      {!!error && <Text style={[styles.hint, { color: C.accent2 }]}>{error}</Text>}
    </View>
  );

  return (
    <View style={[styles.root, compact && { flexDirection: 'column' }]}>
      {compact ? (here ? browser : home) : (
        <>
          {home}
          {browser}
        </>
      )}
      {copiesOpen && <CopiesPanel compact={compact} onClose={() => setCopiesOpen(false)} />}
      {!!state.message && <Text style={styles.toast}>{state.message}</Text>}
    </View>
  );
}

const COPY_TAG: Partial<Record<CopyState, string>> = { waiting: 'COPY QUEUED', copying: 'COPYING…', paused: 'COPY PAUSED', done: 'ON PHONE', failed: 'COPY FAILED' };

function Row({ item, compact, first, current, copy, onOpen, onAdd, onNext }: { item: Item; compact: boolean; first: boolean; current: boolean; copy?: CopyState; onOpen: () => void; onAdd: () => void; onNext: () => void }) {
  const [focused, setFocused] = useState(false);
  const icon = item.isDir ? '📁' : item.playlist ? '☰' : isAudio(item.name) ? '♪' : '🎬';
  const media = !item.isDir && !item.playlist;
  return (
    <View style={styles.row}>
      <Pressable
        focusable
        hasTVPreferredFocus={first}
        onPress={onOpen}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        style={[styles.rowMain, current && { borderColor: C.green }, focused && FOCUS_RING, focused && { backgroundColor: 'rgba(0,229,255,0.14)' }]}
      >
        <Text style={styles.rowIcon}>{icon}</Text>
        <Text style={[styles.rowName, current && { color: C.green }]} numberOfLines={compact ? 2 : 1}>
          {item.name}
        </Text>
        {media && !!copy && !!COPY_TAG[copy] && (
          <Text style={[styles.ext, { color: copy === 'failed' ? C.accent2 : C.green, borderColor: copy === 'failed' ? C.accent2 : C.green }]}>{COPY_TAG[copy]}</Text>
        )}
        {media && !!item.sub && <Text style={styles.ext}>SUB</Text>}
        {!item.isDir && !compact && <Text style={styles.ext}>{item.ext.toUpperCase()}</Text>}
      </Pressable>
      {media && (
        <>
          <FocusButton label={compact ? undefined : 'Next'} icon={compact ? '⤵' : undefined} onPress={onNext} />
          <FocusButton label={compact ? undefined : '+ Queue'} icon={compact ? '＋' : undefined} onPress={onAdd} />
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, flexDirection: 'row', backgroundColor: C.bg },
  side: { width: 300, flexGrow: 0, padding: 16, backgroundColor: C.panel, borderRightWidth: 1, borderRightColor: C.border },
  homeCompact: { flex: 1, padding: 16, paddingTop: 28 },
  brand: { color: C.text, fontSize: 26, fontWeight: '800', marginBottom: 6 },
  section: { color: C.text2, fontSize: 12, fontWeight: '700', letterSpacing: 1.5, marginTop: 10 },
  nowBtn: { borderColor: C.green, paddingVertical: 10 },
  nowLabel: { color: C.green, fontSize: 11, fontWeight: '800', letterSpacing: 1 },
  nowTitle: { color: C.text, fontSize: 14, fontWeight: '600' },
  main: { flex: 1, padding: 16, paddingTop: 20 },
  header: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 12 },
  path: { flex: 1, color: C.text2, fontSize: 15 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12, padding: 24 },
  welcome: { color: C.text, fontSize: 24, fontWeight: '700' },
  hint: { color: C.text2, fontSize: 15, textAlign: 'center', padding: 12 },
  nasBox: { gap: 6, padding: 10, borderRadius: 12, backgroundColor: C.panel2 },
  input: { color: C.text, fontSize: 16, borderWidth: 2, borderColor: C.border, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 8, backgroundColor: C.bg },
  hintLeft: { color: C.text2, fontSize: 13, paddingVertical: 4 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 6 },
  rowMain: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 14,
    paddingVertical: 11,
    borderRadius: 12,
    borderWidth: 2,
    borderColor: 'transparent',
    backgroundColor: C.panel2,
  },
  rowIcon: { fontSize: 20, width: 28, textAlign: 'center', color: C.text },
  rowName: { flex: 1, color: C.text, fontSize: 16 },
  ext: { color: C.text2, fontSize: 11, fontWeight: '700', borderWidth: 1, borderColor: C.border, borderRadius: 6, paddingHorizontal: 6, paddingVertical: 2 },
  toast: {
    position: 'absolute',
    bottom: 20,
    alignSelf: 'center',
    backgroundColor: 'rgba(0,0,0,0.85)',
    color: C.text,
    paddingHorizontal: 18,
    paddingVertical: 10,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: C.border,
    overflow: 'hidden',
  },
});
