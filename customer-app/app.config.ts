import type { ExpoConfig, ConfigContext } from 'expo/config';

// app.config.ts runs under Node (Expo CLI); Node globals/modules aren't in
// the React Native tsconfig, so pull them in untyped.
declare const __dirname: string;
 
const fs = require('fs');
 
const path = require('path');

function firstEnv(...names: string[]): string {
  for (const name of names) {
    const value = process.env[name]?.trim();
    if (value) return value;
  }
  return '';
}

/** Platform-specific keys allow proper Android/iOS API key restrictions. */
function resolveGoogleMapsApiKey(platform: 'android' | 'ios'): string {
  const shared = firstEnv(
    'EXPO_PUBLIC_GOOGLE_MAPS_API_KEY',
    'GOOGLE_MAPS_API_KEY',
    'NEXT_PUBLIC_GOOGLE_MAPS_API_KEY'
  );

  if (platform === 'android') {
    return firstEnv(
      'EXPO_PUBLIC_GOOGLE_MAPS_ANDROID_API_KEY',
      'GOOGLE_MAPS_ANDROID_API_KEY'
    ) || shared;
  }

  return firstEnv(
    'EXPO_PUBLIC_GOOGLE_MAPS_IOS_API_KEY',
    'GOOGLE_MAPS_IOS_API_KEY'
  ) || shared;
}

export default ({ config }: ConfigContext): ExpoConfig => {
  const androidGoogleMapsKey = resolveGoogleMapsApiKey('android');
  const iosGoogleMapsKey = resolveGoogleMapsApiKey('ios');
  // Firebase file for phone notifications: from the EAS file variable
  // GOOGLE_SERVICES_JSON, or google-services.json next to this file. Without it
  // the app still builds, but no Android phone can get a notification.
  const googleServicesFile = [
    process.env.GOOGLE_SERVICES_JSON,
    path.join(__dirname, 'google-services.json'),
  ].find((file) => file && fs.existsSync(file));
  if (!googleServicesFile && process.env.EAS_BUILD_PLATFORM === 'android') {
    console.warn(
      '\n*** google-services.json is missing: this Android build will get NO phone notifications. See docs/PUSH_NOTIFICATIONS.md ***\n'
    );
  }

  return {
    ...config,
    name: config.name ?? 'FreshBazar',
    slug: config.slug ?? 'freshbazar',
    extra: {
      ...config.extra,
      googleMapsApiKey: androidGoogleMapsKey || iosGoogleMapsKey,
      googleMapsAndroidApiKey: androidGoogleMapsKey,
      googleMapsIosApiKey: iosGoogleMapsKey,
    },
    // react-native-maps@1.20.x has no Expo config plugin (needs 1.22+).
    // API keys are injected via android/ios config below (works on prebuild/EAS).
    plugins: [...(config.plugins ?? [])],
    android: {
      ...config.android,
      ...(googleServicesFile ? { googleServicesFile } : {}),
      config: {
        ...(config.android?.config ?? {}),
        googleMaps: {
          apiKey: androidGoogleMapsKey,
        },
      },
    },
    ios: {
      ...config.ios,
      config: {
        ...(config.ios?.config ?? {}),
        googleMapsApiKey: iosGoogleMapsKey,
      },
    },
  };
};
