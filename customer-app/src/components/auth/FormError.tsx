import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { MaterialIcons } from '@expo/vector-icons';
import { COLORS, SPACING, BORDER_RADIUS } from '@utils/constants';

/**
 * Why the last try was refused, on the same screen, in full and for as long as
 * it applies. These used to be pop-up toasts: one line, cut off, and gone after
 * four seconds.
 */
export const FormError: React.FC<{ message?: string | null }> = ({ message }) => {
  if (!message) return null;
  return (
    <View style={styles.box} accessibilityRole="alert" accessibilityLiveRegion="assertive">
      <MaterialIcons name="error-outline" size={18} color={COLORS.error} style={styles.icon} />
      <Text style={styles.text}>{message}</Text>
    </View>
  );
};

const styles = StyleSheet.create({
  box: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: SPACING.sm,
    marginTop: SPACING.md,
    paddingVertical: SPACING.sm,
    paddingHorizontal: SPACING.md,
    borderRadius: BORDER_RADIUS.md,
    borderWidth: 1,
    borderColor: COLORS.error + '55',
    backgroundColor: COLORS.error + '10',
  },
  icon: { marginTop: 1 },
  text: { flex: 1, fontSize: 14, lineHeight: 20, color: COLORS.error },
});

export default FormError;
