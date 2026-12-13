// "Copies to phone" panel: every queued / playing video being copied to Download/temp,
// with pause, resume, cancel, download-again and clear buttons. Works with the remote and touch.
import React, { useSyncExternalStore } from 'react';
import { FlatList, StyleSheet, Text, View } from 'react-native';
import {
  cancelAll,
  cancelJob,
  clearFinished,
  copyFolderLabel,
  copyNext,
  CopyJob,
  getCopyJobs,
  isPausedAll,
  onCopyChange,
  pauseAll,
  pauseJob,
  removeJob,
  resumeAll,
  resumeJob,
} from '../cache';
import { C } from '../theme';
import FocusButton from './FocusButton';

function size(b: number) {
  if (!b) return '';
  if (b >= 1024 ** 3) return (b / 1024 ** 3).toFixed(2) + ' GB';
  return Math.round(b / 1024 ** 2) + ' MB';
}

const LABEL: Record<CopyJob['state'], { text: string; color: string }> = {
  waiting: { text: 'Waiting', color: C.text2 },
  copying: { text: 'Copying', color: C.accent },
  paused: { text: 'Paused', color: C.yellow },
  done: { text: 'On phone', color: C.green },
  failed: { text: 'Failed', color: C.accent2 },
  cancelled: { text: 'Cancelled', color: C.text2 },
};

export default function CopiesPanel({ onClose, compact }: { onClose: () => void; compact?: boolean }) {
  const jobs = useSyncExternalStore(onCopyChange, getCopyJobs);
  const paused = isPausedAll();
  const pending = jobs.filter((j) => j.state === 'waiting' || j.state === 'copying' || j.state === 'paused').length;
  const finished = jobs.length - pending;
  const folder = copyFolderLabel();

  return (
    <View style={[styles.panel, compact && { width: '100%' }]}>
      <Text style={styles.head}>
        Copies to phone ({pending} pending{finished ? `, ${finished} finished` : ''})
      </Text>
      <Text style={[styles.folder, folder !== 'Download/temp' && { color: C.yellow }]}>Saving to: {folder}</Text>

      <View style={styles.row}>
        {paused ? (
          <FocusButton label="▶ Resume all" active activeColor={C.green} preferredFocus onPress={resumeAll} />
        ) : (
          <FocusButton label="⏸ Pause all" preferredFocus onPress={pauseAll} />
        )}
        <FocusButton label="✕ Cancel all" onPress={cancelAll} />
        <FocusButton label="🧹 Clear list" onPress={clearFinished} />
        <View style={{ flex: 1 }} />
        <FocusButton label="Close" onPress={onClose} />
      </View>
      {paused && <Text style={[styles.folder, { color: C.yellow }]}>Copying is paused (videos you play are still copied).</Text>}

      <FlatList
        data={jobs}
        keyExtractor={(j) => j.uri}
        ListEmptyComponent={<Text style={styles.empty}>Nothing here. Videos you add with Next / + Queue are copied to the phone and listed here.</Text>}
        renderItem={({ item: j }) => {
          const lb = LABEL[j.state];
          const pct = j.total > 0 ? Math.min(100, Math.round((j.bytes / j.total) * 100)) : 0;
          const detail =
            j.state === 'copying' && j.total
              ? `${pct}%  •  ${size(j.bytes)} of ${size(j.total)}`
              : j.state === 'failed'
                ? j.error ?? ''
                : j.total
                  ? size(j.total)
                  : '';
          return (
            <View style={styles.item}>
              <View style={{ flex: 1 }}>
                <Text style={styles.title} numberOfLines={1}>
                  {j.title}
                </Text>
                <Text style={[styles.state, { color: lb.color }]} numberOfLines={1}>
                  {lb.text}
                  {detail ? `  •  ${detail}` : ''}
                </Text>
                {(j.state === 'copying' || j.state === 'paused') && j.total > 0 && (
                  <View style={styles.bar}>
                    <View style={[styles.fill, { width: `${pct}%`, backgroundColor: lb.color }]} />
                  </View>
                )}
              </View>
              {j.state === 'waiting' && <FocusButton label="Next" onPress={() => copyNext(j.uri)} />}
              {j.state === 'waiting' && <FocusButton icon="⏸" onPress={() => pauseJob(j.uri)} />}
              {j.state === 'copying' && j.nas && <FocusButton icon="⏸" onPress={() => pauseJob(j.uri)} />}
              {j.state === 'paused' && <FocusButton icon="▶" label="Resume" onPress={() => resumeJob(j.uri)} />}
              {(j.state === 'failed' || j.state === 'cancelled') && <FocusButton icon="⬇" label="Download" onPress={() => resumeJob(j.uri)} />}
              {(j.state === 'waiting' || j.state === 'copying' || j.state === 'paused') && <FocusButton icon="✕" onPress={() => cancelJob(j.uri)} />}
              {(j.state === 'done' || j.state === 'failed' || j.state === 'cancelled') && <FocusButton icon="🗑" onPress={() => removeJob(j.uri)} />}
            </View>
          );
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  panel: {
    position: 'absolute',
    right: 0,
    top: 0,
    bottom: 0,
    width: '52%',
    padding: 14,
    zIndex: 30,
    backgroundColor: 'rgba(10,13,20,0.97)',
    borderLeftWidth: 1,
    borderLeftColor: C.border,
  },
  head: { color: C.text, fontSize: 18, fontWeight: '800' },
  folder: { color: C.text2, fontSize: 12, marginTop: 2, marginBottom: 8 },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'center', marginBottom: 8 },
  empty: { color: C.text2, fontSize: 14, marginTop: 20 },
  item: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: C.border },
  title: { color: C.text, fontSize: 15, fontWeight: '600' },
  state: { fontSize: 12, marginTop: 2 },
  bar: { height: 4, borderRadius: 2, backgroundColor: 'rgba(255,255,255,0.12)', overflow: 'hidden', marginTop: 5 },
  fill: { height: '100%' },
});
