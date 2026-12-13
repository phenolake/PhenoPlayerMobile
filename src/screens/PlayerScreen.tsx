// Fullscreen player with the two-deck DJ stage, remote-friendly controls and a queue panel.
import * as ScreenOrientation from 'expo-screen-orientation';
import { VideoContentFit, VideoView } from 'expo-video';
import React, { useEffect, useRef, useState } from 'react';
import { BackHandler, FlatList, Pressable, StyleSheet, Text, useWindowDimensions, View, ViewStyle } from 'react-native';
import { copyState, getCopyJobs } from '../cache';
import CopiesPanel from '../components/CopiesPanel';
import FocusButton from '../components/FocusButton';
import { getMark } from '../marks';
import { badgeFor, Engine, EngineState } from '../engine';
import { savePlaylist } from '../playlists';
import { C } from '../theme';

type Props = { engine: Engine; state: EngineState; visible: boolean; onOpenLibrary: () => void };

const FIT: Record<string, VideoContentFit> = { fit: 'contain', fill: 'cover', stretch: 'fill' };
const HIDE_MS = 5000;

function fmt(t: number) {
  if (!isFinite(t) || t < 0) t = 0;
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const s = Math.floor(t % 60);
  const mm = h ? String(m).padStart(2, '0') : String(m);
  return (h ? h + ':' : '') + mm + ':' + String(s).padStart(2, '0');
}

export default function PlayerScreen({ engine, state, visible, onOpenLibrary }: Props) {
  const s = state.settings;
  const [controls, setControls] = useState(true);
  const [queueOpen, setQueueOpen] = useState(false);
  const [copiesOpen, setCopiesOpen] = useState(false);
  const [more, setMore] = useState(false);
  const pendingCopies = getCopyJobs().filter((j) => j.state === 'waiting' || j.state === 'copying' || j.state === 'paused').length;
  const [catcherKey, setCatcherKey] = useState(0);
  const [barW, setBarW] = useState(1);
  const [rotate, setRotate] = useState<'auto' | 'landscape' | 'portrait'>('auto');
  const { width } = useWindowDimensions();
  const compact = width < 760;
  const hideTimer = useRef<any>(null);

  // With the controls hidden, D-pad left/right/up/down lands on an invisible edge zone:
  // we do the action (seek / volume) and hand focus straight back to the centre.
  const zone = (fn: () => void) => () => {
    fn();
    setCatcherKey((k) => k + 1);
  };

  const cycleRotate = async () => {
    const next = rotate === 'auto' ? 'landscape' : rotate === 'landscape' ? 'portrait' : 'auto';
    setRotate(next);
    try {
      if (next === 'landscape') await ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.LANDSCAPE);
      else if (next === 'portrait') await ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.PORTRAIT_UP);
      else await ScreenOrientation.unlockAsync();
    } catch {}
  };

  const savePl = () => {
    if (!state.queue.length) return;
    const name = savePlaylist(engine.playlistEntries());
    engine.notify(`Saved playlist: ${name}`);
  };

  const poke = () => {
    clearTimeout(hideTimer.current);
    hideTimer.current = setTimeout(() => {
      if (!queueOpen && !copiesOpen) setControls(false);
    }, HIDE_MS);
  };

  useEffect(() => {
    if (visible) {
      setControls(true);
      poke();
    }
    return () => clearTimeout(hideTimer.current);
  }, [visible, queueOpen, copiesOpen]);

  useEffect(() => {
    if (!visible) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (copiesOpen) {
        setCopiesOpen(false);
        return true;
      }
      if (queueOpen) {
        setQueueOpen(false);
        return true;
      }
      if (controls) {
        setControls(false);
        return true;
      }
      onOpenLibrary();
      return true;
    });
    return () => sub.remove();
  }, [visible, queueOpen, copiesOpen, controls]);

  // ---- stage layout: which deck is fullscreen, which is the small / split one
  const main = state.active;
  const deckStyle = (i: number): ViewStyle => {
    if (!state.mixing) return i === main ? styles.full : styles.hidden;
    if (s.djView === 'split') return i === main ? styles.splitLeft : styles.splitRight;
    return i === main ? styles.full : styles.pip;
  };
  const fit = FIT[s.aspect] ?? 'contain';
  const badge = badgeFor(state.width, state.height);
  const cur = state.queue[state.index];
  const progress = state.duration > 0 ? Math.min(1, state.position / state.duration) : 0;
  const mk = state.mark;
  const hasMark = mk.start != null || mk.end != null;
  const pct = (t: number) => `${Math.max(0, Math.min(100, (t / (state.duration || 1)) * 100))}%` as const;
  const COPY_ICON: Record<string, string> = { waiting: '⏳ ', copying: '⇣ ', paused: '⏸ ', done: '📱 ', failed: '⚠ ', cancelled: '', none: '' };

  return (
    <View style={[StyleSheet.absoluteFill, { backgroundColor: '#000' }]} pointerEvents={visible ? 'auto' : 'none'}>
      {[0, 1].map((i) => (
        <View key={i} style={[deckStyle(i), { zIndex: i === main ? 1 : 2 }]}>
          <VideoView
            key={`deck${i}-${state.surfaceGen[i]}`}
            player={engine.decks[i]}
            style={StyleSheet.absoluteFill}
            contentFit={fit}
            nativeControls={false}
            surfaceType="textureView"
            allowsPictureInPicture={false}
          />
          {state.mixing && i !== main && (
            <Pressable
              focusable
              onPress={() => engine.switchNow()}
              style={({ focused }: any) => [StyleSheet.absoluteFill, styles.pipTouch, focused && { borderColor: C.accent }]}
            >
              <Text style={styles.pipLabel} numberOfLines={1}>
                NEXT • {state.mixNext?.title ?? ''} • {state.mixCountdown}s
              </Text>
            </Pressable>
          )}
        </View>
      ))}

      {/* resolution badge in the top-left corner of the video, like desktop */}
      {s.showBadge && !!badge.label && (
        <Text style={[styles.badge, { color: badge.color, borderColor: badge.color }]}>{badge.label}</Text>
      )}

      {state.idle && (
        <View style={styles.center} pointerEvents="none">
          <Text style={styles.idle}>Nothing playing — open the library to choose a video</Text>
        </View>
      )}

      {/* subtitle file next to the video (.srt / .vtt / .ass) */}
      {!!state.subText && (
        <View style={[styles.subWrap, controls && visible && { bottom: compact ? 230 : 190 }]} pointerEvents="none">
          <Text style={[styles.subText, compact && { fontSize: 18 }]}>{state.subText}</Text>
        </View>
      )}

      {/* controls hidden: centre = show controls; edges = seek / volume (remote D-pad or a tap on phones) */}
      {!controls && visible && (
        <View style={[StyleSheet.absoluteFill, { zIndex: 5 }]}>
          <Pressable focusable style={styles.zoneTop} onFocus={zone(() => engine.setVolume(s.volume + 0.1))} onPress={zone(() => engine.setVolume(s.volume + 0.1))} />
          <View style={{ flex: 1, flexDirection: 'row' }}>
            <Pressable focusable style={styles.zoneSide} onFocus={zone(() => engine.seekBy(-10))} onPress={zone(() => engine.seekBy(-10))} />
            <Pressable
              key={catcherKey}
              focusable
              hasTVPreferredFocus
              style={{ flex: 1 }}
              onPress={() => {
                setControls(true);
                poke();
              }}
            />
            <Pressable focusable style={styles.zoneSide} onFocus={zone(() => engine.seekBy(10))} onPress={zone(() => engine.seekBy(10))} />
          </View>
          <Pressable focusable style={styles.zoneBottom} onFocus={zone(() => engine.setVolume(s.volume - 0.1))} onPress={zone(() => engine.setVolume(s.volume - 0.1))} />
        </View>
      )}

      {controls && visible && (
        <View style={[StyleSheet.absoluteFill, { zIndex: 10 }]} pointerEvents="box-none">
          <View style={[styles.top, compact && { paddingHorizontal: 16, paddingTop: 30 }]}>
            <Text style={styles.title} numberOfLines={1}>
              {cur?.title ?? 'PhenoPlayer'}
            </Text>
            <Text style={styles.sub}>
              {state.index >= 0 ? `${state.index + 1} / ${state.queue.length}` : ''}
              {s.djMode ? `   •   DJ ${s.djOverlap}s ${s.djView === 'pip' ? 'PIP' : 'split'}` : ''}
              {state.width ? `   •   ${state.width}×${state.height}` : ''}
            </Text>
          </View>

          <View style={[styles.bottom, compact && { padding: 10, gap: 8 }]}>
            <View style={styles.timeRow}>
              <Text style={styles.time}>{fmt(state.position)}</Text>
              <Pressable
                style={styles.barTouch}
                onLayout={(e) => setBarW(e.nativeEvent.layout.width || 1)}
                onPress={(e) => {
                  if (state.duration > 0) engine.seek((e.nativeEvent.locationX / barW) * state.duration);
                  poke();
                }}
              >
                <View style={styles.bar}>
                  <View style={[styles.barFill, { width: `${progress * 100}%` }]} />
                </View>
                {/* start / end marks */}
                {state.duration > 0 && mk.start != null && <View style={[styles.markTick, { left: pct(mk.start) }]} />}
                {state.duration > 0 && mk.end != null && <View style={[styles.markTick, { left: pct(mk.end) }]} />}
              </Pressable>
              <Text style={styles.time}>{fmt(state.duration)}</Text>
            </View>

            {/* minimal controls; everything else is under "⋯ More" */}
            <View style={[styles.btnRow, { flexWrap: 'nowrap', justifyContent: 'center' }]}>
              <FocusButton big={!compact} icon="⏮" onPress={() => engine.prev()} onFocus={poke} />
              <FocusButton big={!compact} icon="⟲" label="10" onPress={() => engine.seekBy(-10)} onFocus={poke} />
              <FocusButton big preferredFocus icon={state.playing ? '❚❚' : '▶'} onPress={() => engine.togglePause()} onFocus={poke} />
              <FocusButton big={!compact} icon="⟳" label="30" onPress={() => engine.seekBy(30)} onFocus={poke} />
              <FocusButton big={!compact} icon="⏭" onPress={() => engine.next()} onFocus={poke} />
              {state.mixing && !compact && <FocusButton big label="Switch now" active activeColor={C.accent2} onPress={() => engine.switchNow()} onFocus={poke} />}
            </View>
            {state.mixing && compact && (
              <View style={[styles.btnRow, { justifyContent: 'center' }]}>
                <FocusButton label="Switch now" active activeColor={C.accent2} onPress={() => engine.switchNow()} onFocus={poke} />
              </View>
            )}

            <View style={[styles.btnRow, { justifyContent: 'center' }]}>
              <FocusButton
                label={mk.start != null ? `Start ${fmt(mk.start)}` : 'Set start'}
                active={mk.start != null}
                activeColor={C.green}
                onPress={() => engine.markStart()}
                onFocus={poke}
              />
              <FocusButton
                label={mk.end != null ? `End ${fmt(mk.end)}` : 'Set end'}
                active={mk.end != null}
                activeColor={C.green}
                onPress={() => engine.markEnd()}
                onFocus={poke}
              />
              <FocusButton label="Queue" active={queueOpen} onPress={() => { setCopiesOpen(false); setQueueOpen((q) => !q); }} onFocus={poke} />
              <FocusButton
                label={pendingCopies ? `⇣ ${pendingCopies}` : '⇣ Copies'}
                active={copiesOpen}
                onPress={() => { setQueueOpen(false); setCopiesOpen((c) => !c); }}
                onFocus={poke}
              />
              <FocusButton label={more ? '✕ Less' : '⋯ More'} active={more} onPress={() => setMore((m) => !m)} onFocus={poke} />
            </View>

            {more && (
              <View style={styles.btnRow}>
                {hasMark && <FocusButton label="Clear marks" onPress={() => engine.clearMarks()} onFocus={poke} />}
                <FocusButton icon="🔉" onPress={() => engine.setVolume(s.volume - 0.1)} onFocus={poke} />
                <FocusButton icon={s.muted ? '🔇' : '🔊'} label={`${Math.round(s.volume * 100)}`} onPress={() => engine.toggleMute()} onFocus={poke} />
                <FocusButton icon="🔊" label="+" onPress={() => engine.setVolume(s.volume + 0.1)} onFocus={poke} />
                <FocusButton label={s.djMode ? 'DJ on' : 'DJ off'} active={s.djMode} activeColor={C.accent2} onPress={() => engine.setDj(!s.djMode)} onFocus={poke} />
                <FocusButton label={`Fade ${s.djOverlap}s`} onPress={() => engine.cycleOverlap()} onFocus={poke} />
                <FocusButton label={s.djView === 'pip' ? 'View: PIP' : 'View: Split'} onPress={() => engine.toggleDjView()} onFocus={poke} />
                <FocusButton label={`Aspect: ${s.aspect}`} onPress={() => engine.cycleAspect()} onFocus={poke} />
                <FocusButton label="Audio" onPress={() => engine.cycleAudioTrack()} onFocus={poke} />
                <FocusButton label="Subs" active={state.hasExtSub && s.extSubs} onPress={() => engine.cycleSubtitle()} onFocus={poke} />
                <FocusButton label="Sub −" onPress={() => engine.adjustSubDelay(-0.1)} onFocus={poke} />
                <FocusButton label="Sub +" onPress={() => engine.adjustSubDelay(0.1)} onFocus={poke} />
                <FocusButton label={`Repeat: ${s.repeat}`} active={s.repeat !== 'off'} onPress={() => engine.cycleRepeat()} onFocus={poke} />
                <FocusButton label="Shuffle" onPress={() => engine.shuffle()} onFocus={poke} />
                <FocusButton label={s.showBadge ? '4K badge ✓' : '4K badge'} onPress={() => engine.toggleBadge()} onFocus={poke} />
                <FocusButton label="📷 Screenshot" onPress={() => engine.screenshot()} onFocus={poke} />
                <FocusButton label="Save playlist" onPress={savePl} onFocus={poke} />
                <FocusButton label={rotate === 'auto' ? 'Rotate: auto' : rotate === 'landscape' ? 'Rotate: wide' : 'Rotate: tall'} onPress={cycleRotate} onFocus={poke} />
                <FocusButton label="Library" onPress={onOpenLibrary} onFocus={poke} />
              </View>
            )}
          </View>

          {queueOpen && (
            <View style={[styles.queue, compact && { width: '100%' }]}>
              <Text style={styles.queueHead}>Queue ({state.queue.length})</Text>
              <Text style={styles.queueHint}>📱 on phone   ⇣ copying   ⏳ waiting   ⏸ paused   ✂ has start/end marks</Text>
              <FlatList
                data={state.queue}
                keyExtractor={(e) => String(e.id)}
                initialScrollIndex={state.index > 3 ? state.index - 2 : undefined}
                getItemLayout={(_, i) => ({ length: 52, offset: 52 * i, index: i })}
                renderItem={({ item, index }) => {
                  const m = getMark(item.uri);
                  const cut = m.start != null || m.end != null ? ' ✂' : '';
                  return (
                  <View style={styles.qRow}>
                    <FocusButton
                      style={{ flex: 1 }}
                      preferredFocus={item.id === state.currentId}
                      label={`${COPY_ICON[copyState(item.uri)]}${index + 1}. ${item.title}${cut}`}
                      active={item.id === state.currentId}
                      activeColor={C.green}
                      onPress={() => engine.playIndex(index)}
                    />
                    <FocusButton icon="↑" onPress={() => engine.move(item.id, -1)} />
                    <FocusButton icon="↓" onPress={() => engine.move(item.id, 1)} />
                    <FocusButton icon="✕" onPress={() => engine.remove(item.id)} />
                  </View>
                  );
                }}
              />
            </View>
          )}
        </View>
      )}

      {copiesOpen && controls && visible && <CopiesPanel compact={compact} onClose={() => setCopiesOpen(false)} />}

      {!!state.message && <Text style={styles.toast}>{state.message}</Text>}
    </View>
  );
}

const styles = StyleSheet.create({
  full: { position: "absolute", left: 0, right: 0, top: 0, bottom: 0 },
  hidden: { position: 'absolute', width: 2, height: 2, left: 0, top: 0, opacity: 0 },
  pip: {
    position: 'absolute',
    right: 24,
    bottom: 24,
    width: '32%',
    aspectRatio: 16 / 9,
    borderRadius: 12,
    overflow: 'hidden',
    borderWidth: 2,
    borderColor: C.accent2,
    backgroundColor: '#000',
  },
  splitLeft: { position: 'absolute', left: 0, top: 0, bottom: 0, width: '50%' },
  splitRight: { position: 'absolute', right: 0, top: 0, bottom: 0, width: '50%', borderLeftWidth: 2, borderLeftColor: C.accent2 },
  pipTouch: { justifyContent: 'flex-end', borderWidth: 3, borderColor: 'transparent', borderRadius: 12 },
  pipLabel: { color: '#fff', fontSize: 13, fontWeight: '700', backgroundColor: 'rgba(0,0,0,0.6)', paddingHorizontal: 8, paddingVertical: 4 },
  badge: {
    position: 'absolute',
    top: 16,
    left: 16,
    zIndex: 4,
    fontSize: 15,
    fontWeight: '900',
    borderWidth: 2,
    borderRadius: 8,
    paddingHorizontal: 8,
    paddingVertical: 2,
    backgroundColor: 'rgba(0,0,0,0.55)',
    overflow: 'hidden',
  },
  center: { position: "absolute", left: 0, right: 0, top: 0, bottom: 0, alignItems: 'center', justifyContent: 'center' },
  idle: { color: C.text2, fontSize: 18 },
  top: { paddingHorizontal: 90, paddingTop: 18, paddingBottom: 30, backgroundColor: 'rgba(0,0,0,0.55)' },
  title: { color: C.text, fontSize: 22, fontWeight: '800' },
  sub: { color: C.text2, fontSize: 14, marginTop: 2 },
  bottom: { marginTop: 'auto', padding: 18, gap: 10, backgroundColor: 'rgba(0,0,0,0.72)' },
  timeRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  time: { color: C.text, fontSize: 14, fontVariant: ['tabular-nums'], width: 70, textAlign: 'center' },
  barTouch: { flex: 1, paddingVertical: 12 },
  subWrap: { position: 'absolute', left: 24, right: 24, bottom: 40, zIndex: 3, alignItems: 'center' },
  subText: {
    color: '#fff',
    fontSize: 26,
    fontWeight: '700',
    textAlign: 'center',
    backgroundColor: 'rgba(0,0,0,0.55)',
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 6,
    overflow: 'hidden',
    textShadowColor: '#000',
    textShadowRadius: 4,
  },
  zoneTop: { height: '12%' },
  zoneBottom: { height: '12%' },
  zoneSide: { width: '22%' },
  bar: { height: 6, borderRadius: 3, backgroundColor: 'rgba(255,255,255,0.18)', overflow: 'hidden' },
  barFill: { height: '100%', backgroundColor: C.accent },
  markTick: { position: 'absolute', top: 6, width: 3, height: 18, marginLeft: -1, borderRadius: 1, backgroundColor: C.green },
  btnRow: { flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
  queue: {
    position: 'absolute',
    right: 0,
    top: 0,
    bottom: 0,
    width: '42%',
    padding: 14,
    backgroundColor: 'rgba(10,13,20,0.96)',
    borderLeftWidth: 1,
    borderLeftColor: C.border,
  },
  queueHead: { color: C.text, fontSize: 18, fontWeight: '800', marginBottom: 4 },
  queueHint: { color: C.text2, fontSize: 12, marginBottom: 10 },
  qRow: { flexDirection: 'row', gap: 6, height: 52, alignItems: 'center' },
  toast: {
    position: 'absolute',
    top: 90,
    alignSelf: 'center',
    zIndex: 20,
    backgroundColor: 'rgba(0,0,0,0.85)',
    color: C.text,
    paddingHorizontal: 18,
    paddingVertical: 10,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: C.border,
    overflow: 'hidden',
    fontSize: 16,
  },
});
