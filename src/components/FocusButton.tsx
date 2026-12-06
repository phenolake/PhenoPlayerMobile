// A button that works with a TV / projector remote: D-pad moves focus, OK presses it.
import React, { useState } from 'react';
import { Pressable, StyleProp, StyleSheet, Text, ViewStyle } from 'react-native';
import { C, FOCUS_RING } from '../theme';

type Props = {
  label?: string;
  icon?: string;
  onPress: () => void;
  onFocus?: () => void;
  active?: boolean; // highlighted state (e.g. DJ on)
  activeColor?: string;
  big?: boolean;
  preferredFocus?: boolean;
  style?: StyleProp<ViewStyle>;
  children?: React.ReactNode;
};

export default function FocusButton({ label, icon, onPress, onFocus, active, activeColor, big, preferredFocus, style, children }: Props) {
  const [focused, setFocused] = useState(false);
  const color = active ? activeColor ?? C.accent : C.text;
  return (
    <Pressable
      focusable
      hasTVPreferredFocus={preferredFocus}
      onPress={onPress}
      onFocus={() => {
        setFocused(true);
        onFocus?.();
      }}
      onBlur={() => setFocused(false)}
      style={({ pressed }) => [
        styles.btn,
        big && styles.big,
        active && { borderColor: activeColor ?? C.accent },
        focused && FOCUS_RING,
        focused && styles.focused,
        pressed && { opacity: 0.7 },
        style,
      ]}
    >
      {children ?? (
        <>
          {icon ? <Text style={[styles.icon, big && styles.iconBig, { color }]}>{icon}</Text> : null}
          {label ? <Text style={[styles.label, { color }]} numberOfLines={1}>{label}</Text> : null}
        </>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  btn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderRadius: 12,
    borderWidth: 2,
    borderColor: 'transparent',
    backgroundColor: 'rgba(255,255,255,0.07)',
  },
  big: { paddingHorizontal: 18, paddingVertical: 12 },
  focused: { backgroundColor: 'rgba(0,229,255,0.18)', transform: [{ scale: 1.06 }] },
  icon: { fontSize: 18, fontWeight: '700' },
  iconBig: { fontSize: 24 },
  label: { fontSize: 15, fontWeight: '600' },
});
