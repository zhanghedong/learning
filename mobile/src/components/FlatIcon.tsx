import React from 'react';
import { StyleSheet, View } from 'react-native';

export type FlatIconName =
  | 'sun'
  | 'moon'
  | 'book'
  | 'notebook'
  | 'award'
  | 'flag'
  | 'plus'
  | 'play'
  | 'volume'
  | 'close'
  | 'check'
  | 'refresh'
  | 'user';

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
    const bodyW = Math.max(3, Math.round(s * 0.2));
    const bodyH = Math.max(5, Math.round(s * 0.34));
    const coneW = Math.max(4, Math.round(s * 0.28));
    const coneWing = Math.max(3, Math.round(s * 0.24));
    const arc1 = Math.max(6, Math.round(s * 0.38));
    const arc2 = Math.max(10, Math.round(s * 0.64));
    return (
      <View style={[styles.box, { width: s, height: s, flexDirection: 'row', alignItems: 'center', justifyContent: 'center' }]}>
        {/* Classic speaker body + flared horn cone */}
        <View style={{ flexDirection: 'row', alignItems: 'center' }}>
          <View
            style={{
              width: bodyW,
              height: bodyH,
              backgroundColor: color,
              borderTopLeftRadius: 2,
              borderBottomLeftRadius: 2,
              marginRight: -1,
            }}
          />
          <View
            style={{
              width: 0,
              height: 0,
              borderRightWidth: coneW,
              borderRightColor: color,
              borderTopWidth: coneWing,
              borderBottomWidth: coneWing,
              borderTopColor: 'transparent',
              borderBottomColor: 'transparent',
            }}
          />
        </View>
        {/* Two crisp curved sound wave arcs */}
        <View style={{ width: s * 0.38, height: s, justifyContent: 'center', alignItems: 'flex-start', marginLeft: 1 }}>
          <View
            style={{
              position: 'absolute',
              left: -arc1 * 0.45,
              width: arc1,
              height: arc1,
              borderRadius: arc1 / 2,
              borderWidth: stroke,
              borderColor: 'transparent',
              borderRightColor: color,
            }}
          />
          <View
            style={{
              position: 'absolute',
              left: -arc2 * 0.42,
              width: arc2,
              height: arc2,
              borderRadius: arc2 / 2,
              borderWidth: stroke,
              borderColor: 'transparent',
              borderRightColor: color,
            }}
          />
        </View>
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

  if (name === 'moon') {
    const d = s * 0.68;
    return (
      <View style={[styles.box, { width: s, height: s }]}>
        <View style={{ width: d, height: d, borderRadius: d / 2, borderWidth: stroke, borderColor: color, borderTopColor: 'transparent', borderRightColor: 'transparent', transform: [{ rotate: '35deg' }] }} />
      </View>
    );
  }

  if (name === 'notebook') {
    return (
      <View style={[styles.box, { width: s, height: s }]}>
        <View style={{ width: s * 0.7, height: s * 0.84, borderWidth: stroke, borderColor: color, borderRadius: 3, justifyContent: 'space-evenly', paddingHorizontal: s * 0.14 }}>
          <View style={{ height: stroke, backgroundColor: color, borderRadius: 1 }} />
          <View style={{ height: stroke, backgroundColor: color, borderRadius: 1 }} />
          <View style={{ height: stroke, width: '65%', backgroundColor: color, borderRadius: 1 }} />
        </View>
      </View>
    );
  }

  if (name === 'award') {
    const ring = s * 0.54;
    return (
      <View style={[styles.box, { width: s, height: s }]}>
        <View style={{ width: ring, height: ring, borderRadius: ring / 2, borderWidth: stroke, borderColor: color }} />
        <View style={{ width: s * 0.28, height: s * 0.24, borderLeftWidth: stroke, borderRightWidth: stroke, borderColor: color, marginTop: -1 }} />
      </View>
    );
  }

  if (name === 'flag') {
    return (
      <View style={[styles.box, { width: s, height: s, alignItems: 'flex-start', paddingLeft: s * 0.2 }]}>
        <View style={{ width: s * 0.56, height: s * 0.4, borderWidth: stroke, borderColor: color, borderRadius: 2 }} />
        <View style={{ width: stroke, height: s * 0.42, backgroundColor: color }} />
      </View>
    );
  }

  if (name === 'plus') {
    const len = s * 0.64;
    return (
      <View style={[styles.box, { width: s, height: s }]}>
        <View style={{ position: 'absolute', width: len, height: stroke, backgroundColor: color, borderRadius: 1 }} />
        <View style={{ position: 'absolute', width: stroke, height: len, backgroundColor: color, borderRadius: 1 }} />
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
