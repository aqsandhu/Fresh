import React from 'react';
import { View, StyleSheet } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { colors, spacing, shadow } from '../../theme';

interface BottomActionBarProps {
  children: React.ReactNode;
}

/** Action buttons fixed below a scrolling page: put it after the ScrollView, in the normal flow, so it never covers content. */
const BottomActionBar: React.FC<BottomActionBarProps> = ({ children }) => {
  const insets = useSafeAreaInsets();
  return (
    <View style={[styles.bar, { paddingBottom: Math.max(insets.bottom, spacing.md) }]}>
      {children}
    </View>
  );
};

const styles = StyleSheet.create({
  bar: {
    backgroundColor: colors.surface,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.md,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
    gap: spacing.sm,
    ...shadow.raised,
  },
});

export default BottomActionBar;
