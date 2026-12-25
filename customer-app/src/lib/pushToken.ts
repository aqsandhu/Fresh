import AsyncStorage from '@react-native-async-storage/async-storage';

/** The push token this phone last registered — sent along at sign-out so the server drops it. */
const KEY = '@freshbazar-push-token';

export async function getRegisteredPushToken(): Promise<string | null> {
  try {
    return await AsyncStorage.getItem(KEY);
  } catch {
    return null;
  }
}

export async function setRegisteredPushToken(token: string): Promise<void> {
  await AsyncStorage.setItem(KEY, token).catch(() => undefined);
}

export async function forgetRegisteredPushToken(): Promise<void> {
  await AsyncStorage.removeItem(KEY).catch(() => undefined);
}
