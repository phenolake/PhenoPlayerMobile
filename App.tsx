import { useVideoPlayer } from 'expo-video';
import * as NavigationBar from 'expo-navigation-bar';
import { StatusBar } from 'expo-status-bar';
import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { StyleSheet, View } from 'react-native';
import { cleanTemp, restoreJobs } from './src/cache';
import { Engine } from './src/engine';
import LibraryScreen from './src/screens/LibraryScreen';
import PlayerScreen from './src/screens/PlayerScreen';
import { loadSettings } from './src/settings';

export default function App() {
  const deckA = useVideoPlayer(null);
  const deckB = useVideoPlayer(null);
  const engineRef = useRef<Engine | null>(null);
  if (!engineRef.current) engineRef.current = new Engine([deckA, deckB], loadSettings());
  const engine = engineRef.current;
  const state = useSyncExternalStore(engine.subscribe, engine.getState);
  const [screen, setScreen] = useState<'library' | 'player'>('library');

  useEffect(() => {
    NavigationBar.setVisibilityAsync('hidden').catch(() => {});
    cleanTemp();
    restoreJobs();
    engine.restore();
    return () => {
      engine.save();
      engine.destroy();
    };
  }, []);

  return (
    <View style={styles.root}>
      <StatusBar hidden />
      {/* The player stays mounted so video keeps playing (and DJ mixes keep running) while you browse. */}
      <PlayerScreen engine={engine} state={state} visible={screen === 'player'} onOpenLibrary={() => setScreen('library')} />
      {screen === 'library' && (
        <View style={StyleSheet.absoluteFill}>
          <LibraryScreen engine={engine} state={state} onOpenPlayer={() => setScreen('player')} />
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({ root: { flex: 1, backgroundColor: '#000' } });
