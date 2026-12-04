import React from 'react';
import { StyleSheet, View } from 'react-native';

export type FlatIconName = 'sun' | 'book' | 'play' | 'volume' | 'close' | 'check' | 'refresh' | 'user';

interface FlatIconProps {
  name: FlatIconName;
  size?: number;
  color?: string;
}

/**
 * Unified flat linear icon set (24x24 logical box, 1.75px stroke, zero emojis, zero native module dependency).
 * Keeps visual parity with Lucide linear style until native react-native-svg prebuild is enabled.
 */
export function FlatIcon({ name, size = 20, color = '#686E77' }: FlatIconProps) {
  const s = size;
  const stroke = size <= 16 ? 1.8 : 1.75;

  if (name === 'sun') {
    const core = s * 0.42;
    return (
      <View style={[styles.box, { width: s, height: s }]}>
        <View style={{ width: core, height: core, borderRadius: core / 2, borderWidth: stroke, borderColor: color }} />
        <View style={[styles.rayV, { top: 1, height: s * 0.16, width: stroke, backgroundColor: color }]} />
        <View style={[styles.rayV, { bottom: 1, height: s * 0.16, width: stroke, backgroundColor: color }]} />
        <View style={[styles.rayH, { left: 1, width: s * 0.16, height: stroke, backgroundColor: color }]} />
        <View style={[styles.rayH, { right: 1, width: s * 0.16, height: stroke, backgroundColor: color }]} />
      </View>
    );
  }

  if (name === 'book') {
    return (
      <View style={[styles.box, { width: s, height: s }]}>
        <View
          style={{
            width: s * 0.72,
            height: s * 0.84,
            borderWidth: stroke,
            borderColor: color,
            borderRadius: 3,
            justifyContent: 'flex-end',
            paddingBottom: s * 0.14,
            paddingHorizontal: s * 0.12,
          }}
        >
          <View style={{ height: stroke, backgroundColor: color, borderRadius: 1 }} />
        </View>
      </View>
    );
  }

  if (name === 'play') {
    const tri = s * 0.34;
    return (
      <View style={[styles.box, { width: s, height: s }]}>
        <View
          style={{
            marginLeft: s * 0.1,
            width: 0,
            height: 0,
            borderTopWidth: tri,
            borderBottomWidth: tri,
            borderLeftWidth: tri * 1.45,
            borderTopColor: 'transparent',
            borderBottomColor: 'transparent',
            borderLeftColor: color,
          }}
        />
      </View>
    );
  }

  if (name === 'volume') {
    return (
      <View style={[styles.box, { width: s, height: s, flexDirection: 'row', gap: 2 }]}>
        <View style={{ width: s * 0.24, height: s * 0.36, borderWidth: stroke, borderColor: color, borderRadius: 2 }} />
        <View style={{ width: s * 0.2, height: s * 0.46, borderRightWidth: stroke, borderColor: color, borderRadius: s * 0.2 }} />
        <View style={{ width: s * 0.2, height: s * 0.72, borderRightWidth: stroke, borderColor: color, borderRadius: s * 0.3 }} />
      </View>
    );
  }

  if (name === 'close') {
    const len = s * 0.68;
    return (
      <View style={[styles.box, { width: s, height: s }]}>
        <View style={{ position: 'absolute', width: len, height: stroke, backgroundColor: color, borderRadius: 1, transform: [{ rotate: '45deg' }] }} />
        <View style={{ position: 'absolute', width: len, height: stroke, backgroundColor: color, borderRadius: 1, transform: [{ rotate: '-45deg' }] }} />
      </View>
    );
  }

  if (name === 'check') {
    return (
      <View style={[styles.box, { width: s, height: s }]}>
        <View
          style={{
            width: s * 0.56,
            height: s * 0.3,
            borderLeftWidth: stroke,
            borderBottomWidth: stroke,
            borderColor: color,
            transform: [{ rotate: '-45deg' }, { translateY: -s * 0.06 }],
          }}
        />
      </View>
    );
  }

  if (name === 'refresh') {
    const ring = s * 0.68;
    return (
      <View style={[styles.box, { width: s, height: s }]}>
        <View
          style={{
            width: ring,
            height: ring,
            borderRadius: ring / 2,
            borderWidth: stroke,
            borderColor: color,
            borderTopColor: 'transparent',
          }}
        />
      </View>
    );
  }

  // user
  return (
    <View style={[styles.box, { width: s, height: s }]}>
      <View style={{ width: s * 0.34, height: s * 0.34, borderRadius: s * 0.17, borderWidth: stroke, borderColor: color, marginBottom: 2 }} />
      <View style={{ width: s * 0.64, height: s * 0.28, borderTopLeftRadius: s * 0.3, borderTopRightRadius: s * 0.3, borderWidth: stroke, borderBottomWidth: 0, borderColor: color }} />
    </View>
  );
}

const styles = StyleSheet.create({
  box: { alignItems: 'center', justifyContent: 'center', position: 'relative' },
  rayV: { position: 'absolute', borderRadius: 1 },
  rayH: { position: 'absolute', borderRadius: 1 },
});
