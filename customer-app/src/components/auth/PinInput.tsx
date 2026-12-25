import React from 'react';
import { DigitBoxes } from './DigitBoxes';

// 4-digit PIN — register / login / change-PIN / checkout re-auth all use this.

interface PinInputProps {
  value: string;
  onChange: (next: string) => void;
  onComplete?: (pin: string) => void;
  disabled?: boolean;
  autoFocus?: boolean;
  mask?: boolean;
  /** Red boxes: the last PIN was refused. */
  hasError?: boolean;
  label?: string;
}

export default function PinInput({ mask = true, label = '4-digit PIN', ...rest }: PinInputProps) {
  return <DigitBoxes length={4} mask={mask} accessibilityLabel={label} {...rest} />;
}
