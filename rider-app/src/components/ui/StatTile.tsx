import React from 'react';
import { View, Text, StyleSheet, ViewStyle, StyleProp, useWindowDimensions } from 'react-native';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { colors, radius, spacing, typography, toneColors, Tone } from '../../theme';

interface StatTileProps {
  label: string;
  value: string;
  icon?: keyof typeof MaterialCommunityIcons.glyphMap;
  tone?: Tone;
  hint?: string;
  style?: StyleProp<ViewStyle>;
  emphasis?: boolean;
}

/** Put tiles in a row with `flexWrap: 'wrap'`: with big fonts or on a narrow phone they go below each other. */
const StatTile: React.FC<StatTileProps> = ({ label, value, icon, tone = 'neutral', hint, style, emphasis }) => {
  const { fg, bg } = toneColors[tone];
  const { width, fontScale } = useWindowDimensions();
  return (
    <View style={[styles.tile, { minWidth: Math.min(MIN_WIDTH * fontScale, width - 64) }, emphasis && { backgroundColor: bg, borderColor: `${fg}33` }, style]}>
      <View style={styles.head}>
        {icon ? <MaterialCommunityIcons name={icon} size={16} color={fg} /> : null}
        <Text style={[styles.label, icon ? { marginLeft: 4 } : null]} numberOfLines={2}>
          {label}
        </Text>
      </View>
      <Text style={[styles.value, emphasis && { color: fg }]} numberOfLines={1} adjustsFontSizeToFit>
        {value}
      </Text>
      {hint ? <Text style={styles.hint} numberOfLines={2}>{hint}</Text> : null}
    </View>
  );
};

/** Fits "Rs. 125,450" at the normal font size. */
const MIN_WIDTH = 130;

const styles = StyleSheet.create({
  tile: {
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: 0,
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    padding: spacing.md,
  },
  head: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: spacing.xs,
  },
  label: {
    fontSize: typography.size.sm,
    fontWeight: typography.weight.semibold,
    color: colors.textMuted,
    flexShrink: 1,
  },
  value: {
    fontSize: typography.size.xl,
    fontWeight: typography.weight.bold,
    color: colors.text,
  },
  hint: {
    marginTop: 2,
    fontSize: typography.size.xs,
    color: colors.textMuted,
  },
});

export default StatTile;
