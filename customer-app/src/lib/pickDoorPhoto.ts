import * as ImagePicker from 'expo-image-picker';

export type PickedDoorPhoto = {
  uri: string;
  width: number;
  height: number;
};

/**
 * Opens the gallery without the native crop UI (we use DoorPhotoCropModal instead).
 *
 * No permission is asked for. The system photo picker (Android) and PHPicker
 * (iOS) run outside the app and hand back only the one photo the customer
 * chose, so the app never needs access to the whole gallery. Asking for it
 * anyway showed a "allow access to all your photos" prompt for nothing — and
 * the stores' photo-permission rules say an app that picks one photo now and
 * then must use the picker, not the broad permission.
 */
export async function pickDoorPhotoFromLibrary(): Promise<PickedDoorPhoto | null> {
  const result = await ImagePicker.launchImageLibraryAsync({
    mediaTypes: ['images'],
    allowsEditing: false,
    quality: 1,
  });

  if (result.canceled || !result.assets[0]) return null;

  const asset = result.assets[0];
  return {
    uri: asset.uri,
    width: asset.width ?? 0,
    height: asset.height ?? 0,
  };
}
