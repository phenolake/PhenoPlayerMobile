// Shows what went wrong instead of closing the app, with a way out (clear the saved queue and try again).
import React from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { loadSettings, saveSettings } from '../settings';
import { C } from '../theme';
import FocusButton from './FocusButton';

type State = { error: Error | null };

export default class ErrorBoundary extends React.Component<{ children: React.ReactNode }, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  private retry = (clearQueue: boolean) => {
    if (clearQueue) {
      const s = loadSettings();
      saveSettings({ ...s, lastQueue: [], lastIndex: -1, lastPos: 0 });
    }
    this.setState({ error: null }); // remounts the app from scratch
  };

  render() {
    const e = this.state.error;
    if (!e) return this.props.children;
    return (
      <View style={styles.root}>
        <Text style={styles.head}>PhenoPlayer hit a problem</Text>
        <ScrollView style={styles.box}>
          <Text style={styles.msg}>{String(e?.message ?? e)}</Text>
          <Text style={styles.stack}>{String(e?.stack ?? '').slice(0, 1500)}</Text>
        </ScrollView>
        <Text style={styles.hint}>Take a screenshot of this to report it.</Text>
        <View style={{ flexDirection: 'row', gap: 10 }}>
          <FocusButton big preferredFocus label="Clear saved queue and restart" onPress={() => this.retry(true)} />
          <FocusButton big label="Restart" onPress={() => this.retry(false)} />
        </View>
      </View>
    );
  }
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: C.bg, padding: 28, gap: 14, justifyContent: 'center' },
  head: { color: C.text, fontSize: 22, fontWeight: '800' },
  box: { maxHeight: '50%', borderWidth: 1, borderColor: C.border, borderRadius: 10, padding: 12 },
  msg: { color: C.accent2, fontSize: 16, fontWeight: '700', marginBottom: 8 },
  stack: { color: C.text2, fontSize: 11 },
  hint: { color: C.text2, fontSize: 14 },
});
