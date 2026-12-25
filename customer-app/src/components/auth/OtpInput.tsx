import React from 'react';
import { DigitBoxes } from './DigitBoxes';

interface OtpInputProps {
  value: string;
  onChange: (next: string) => void;
  onComplete?: (code: string) => void;
  disabled?: boolean;
  hasError?: boolean;
}

/** The 6-digit one-time code; the keyboard may offer the code from the SMS. */
export default function OtpInput(props: OtpInputProps) {
  return (
    <DigitBoxes
      length={6}
      oneTimeCode
      boxWidth={48}
      boxHeight={54}
      gap={8}
      accessibilityLabel="6-digit verification code"
      {...props}
    />
  );
}
