import React from 'react';
import { BaseToast, type ToastConfig, type ToastConfigParams } from 'react-native-toast-message';
import { COLORS } from '@utils/constants';

// The library shows ONE line and cuts the rest, so longer messages (stock,
// coupon, delivery area) could not be read. Up to five lines, box grows with it.
const make = (color: string) => {
  const AppToast = (props: ToastConfigParams<unknown>) => (
    <BaseToast
      {...props}
      style={{ borderLeftColor: color, height: undefined, minHeight: 56, paddingVertical: 10 }}
      contentContainerStyle={{ paddingHorizontal: 14 }}
      text1Style={{ fontSize: 14, fontWeight: '600', color: COLORS.gray900 }}
      text2Style={{ fontSize: 13, color: COLORS.gray600 }}
      text1NumberOfLines={5}
      text2NumberOfLines={5}
    />
  );
  AppToast.displayName = 'AppToast';
  return AppToast;
};

export const toastConfig: ToastConfig = {
  success: make(COLORS.success),
  error: make(COLORS.error),
  info: make(COLORS.primary),
};
