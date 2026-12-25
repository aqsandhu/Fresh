import React, { useEffect, useRef } from 'react';
import { View, Text, TextInput, StyleSheet } from 'react-native';
import { COLORS } from '@utils/constants';

// Digit boxes (4-digit PIN, 6-digit one-time code) drawn over ONE real text
// field. The boxes used to be separate one-letter fields that passed the focus
// on after every digit: when somebody typed quickly, a digit that arrived
// before the focus had moved was dropped, so a correct PIN reached the server
// with a digit missing or in the wrong place — and because the digits are
// hidden, nobody could see it. One field cannot lose or reorder digits.

interface DigitBoxesProps {
  length: number;
  value: string;
  onChange: (next: string) => void;
  /** Fires once each time all boxes are filled. */
  onComplete?: (value: string) => void;
  disabled?: boolean;
  autoFocus?: boolean;
  /** Show dots instead of the digits. */
  mask?: boolean;
  /** Red boxes: the last try was refused. */
  hasError?: boolean;
  /** An SMS code may be filled in by the keyboard; a PIN never. */
  oneTimeCode?: boolean;
  boxWidth?: number;
  boxHeight?: number;
  gap?: number;
  accessibilityLabel: string;
  testID?: string;
}

export const DigitBoxes: React.FC<DigitBoxesProps> = ({
  length,
  value,
  onChange,
  onComplete,
  disabled = false,
  autoFocus = true,
  mask = false,
  hasError = false,
  oneTimeCode = false,
  boxWidth = 56,
  boxHeight = 64,
  gap = 12,
  accessibilityLabel,
  testID,
}) => {
  const inputRef = useRef<TextInput>(null);

  // Empty and usable → ready to type: on arrival, and again after a refused
  // try (the "please wait" box closes the keyboard while the server answers).
  useEffect(() => {
    if (!autoFocus || disabled || value !== '') return;
    const timer = setTimeout(() => inputRef.current?.focus(), 250);
    return () => clearTimeout(timer);
  }, [autoFocus, disabled, value]);

  const handleChange = (raw: string) => {
    if (disabled) return;
    const next = raw.replace(/\D/g, '').slice(0, length);
    if (next === value) return;
    onChange(next);
    if (next.length === length) onComplete?.(next);
  };

  return (
    <View style={styles.wrap}>
      <View style={[styles.row, { gap }]} importantForAccessibility="no-hide-descendants">
        {Array.from({ length }, (_, i) => {
          const digit = value[i] ?? '';
          const active = !disabled && i === Math.min(value.length, length - 1);
          return (
            <View
              key={i}
              style={[
                styles.box,
                { maxWidth: boxWidth, height: boxHeight },
                digit !== '' && styles.boxFilled,
                active && styles.boxActive,
                hasError && styles.boxError,
              ]}
            >
              <Text style={styles.digit} allowFontScaling={false}>
                {digit === '' ? '' : mask ? '●' : digit}
              </Text>
            </View>
          );
        })}
      </View>
      <TextInput
        ref={inputRef}
        testID={testID}
        value={value}
        onChangeText={handleChange}
        editable={!disabled}
        maxLength={length}
        keyboardType="number-pad"
        caretHidden
        autoCorrect={false}
        contextMenuHidden={!oneTimeCode}
        secureTextEntry={mask}
        textContentType={oneTimeCode ? 'oneTimeCode' : 'none'}
        autoComplete={oneTimeCode ? 'sms-otp' : 'off'}
        importantForAutofill={oneTimeCode ? 'yes' : 'no'}
        accessibilityLabel={accessibilityLabel}
        style={styles.input}
      />
    </View>
  );
};

const styles = StyleSheet.create({
  wrap: { width: '100%', alignItems: 'center' },
  row: { flexDirection: 'row', justifyContent: 'center', width: '100%' },
  box: {
    flex: 1,
    borderWidth: 2,
    borderColor: COLORS.gray200,
    borderRadius: 12,
    backgroundColor: COLORS.gray50,
    alignItems: 'center',
    justifyContent: 'center',
  },
  boxFilled: { borderColor: COLORS.primary, backgroundColor: COLORS.primaryLighter },
  boxActive: { borderColor: COLORS.primary },
  boxError: { borderColor: COLORS.error },
  digit: { fontSize: 24, fontWeight: '700', color: COLORS.gray900 },
  // Covers the boxes, so a tap anywhere on them opens the keyboard.
  input: {
    ...StyleSheet.absoluteFillObject,
    opacity: 0.02,
    color: 'transparent',
    fontSize: 1,
    padding: 0,
  },
});

export default DigitBoxes;
