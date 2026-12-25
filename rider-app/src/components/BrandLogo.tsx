import React, { useEffect, useState } from 'react';
import { Image, StyleSheet, View } from 'react-native';
import { fetchBrandLogoUrl } from '../services/brand.service';
import { colors, radius, spacing, shadow } from '../theme';

const BUNDLED = require('../../assets/icon.png');
/** Widest logo shown at full height; a longer one gets lower instead of wider. */
const MAX_RATIO = 2.8;
/** A thin grey edge: hardly seen on a dark logo, but it draws a white one on the white plate. */
const EDGE = [[-1, -1], [1, -1], [-1, 1], [1, 1]] as const;

/**
 * The shop's logo on a white plate, so it reads on any background. The logo
 * that ships with the app shows until the office's own has really loaded, and
 * stays when that cannot be loaded.
 */
export const BrandLogo: React.FC<{ height?: number }> = ({ height = 88 }) => {
  const [url, setUrl] = useState<string | null>(null);
  /** Width / height of the office's logo; null until its picture is there. */
  const [ratio, setRatio] = useState<number | null>(null);

  useEffect(() => {
    let alive = true;
    void fetchBrandLogoUrl().then((u) => {
      if (alive) setUrl(u);
    });
    return () => {
      alive = false;
    };
  }, []);

  const shown = ratio !== null;
  const width = height * Math.min(Math.max(ratio ?? 1, 1), MAX_RATIO);

  return (
    <View style={styles.plate} accessible accessibilityRole="image" accessibilityLabel="Fresh Bazar">
      <View style={[styles.box, { width, height }]}>
        {/* The app icon has a wide empty border; enlarged, its drawing fills the plate. */}
        {!shown ? <Image source={BUNDLED} style={{ width: height * 1.4, height: height * 1.4 }} resizeMode="contain" testID="brand-logo-bundled" /> : null}
        {url && shown
          ? EDGE.map(([x, y]) => (
              <Image key={`${x}${y}`} source={{ uri: url }} style={[styles.fill, styles.edge, { transform: [{ translateX: x }, { translateY: y }] }]} resizeMode="contain" />
            ))
          : null}
        {url ? (
          <Image
            source={{ uri: url }}
            style={[styles.fill, { opacity: shown ? 1 : 0 }]}
            resizeMode="contain"
            onLoad={({ nativeEvent }) => {
              const { width: w, height: h } = nativeEvent?.source ?? {};
              setRatio(w && h ? w / h : 1);
            }}
            onError={() => {
              setUrl(null);
              setRatio(null);
            }}
            testID="brand-logo-remote"
          />
        ) : null}
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  plate: {
    alignSelf: 'center',
    maxWidth: '100%',
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    borderRadius: radius.xl,
    backgroundColor: colors.white,
    ...shadow.raised,
  },
  box: { maxWidth: '100%', alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  fill: { position: 'absolute', top: 1, bottom: 1, left: 1, right: 1 },
  edge: { tintColor: colors.gray500, opacity: 0.55 },
});

export default BrandLogo;
