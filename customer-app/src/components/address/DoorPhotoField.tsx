import React, { useState } from 'react';
import { Alert, Image, Linking, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { MaterialIcons } from '@expo/vector-icons';
import { useCameraPermissions } from 'expo-camera';
import type { MaterialIconName } from '@/types/icons';
import { BORDER_RADIUS, COLORS, SPACING } from '@utils/constants';
import { DoorPhotoCropModal } from '@components/common/DoorPhotoCropModal';
import { pickDoorPhotoFromLibrary, type PickedDoorPhoto } from '@/lib/pickDoorPhoto';
import { shrinkDoorPhoto } from '@/lib/doorPhotoFile';
import { DoorCameraModal } from './DoorCameraModal';

type Props = {
  /** The photo to show: one just taken (file://) or the saved one (https://). */
  value: string | null;
  /** A new photo, or null when the customer takes the new one away again. */
  onChange: (uri: string | null) => void;
  label?: string;
};

/**
 * The door picture of an address: take it now with the camera, or choose one
 * from the gallery. The camera permission is asked for only when "Take photo"
 * is pressed; the gallery needs none (the system picker hands over one photo).
 */
export const DoorPhotoField: React.FC<Props> = ({ value, onChange, label = 'Door Picture (Optional)' }) => {
  const [permission, requestPermission] = useCameraPermissions();
  const [cameraOpen, setCameraOpen] = useState(false);
  const [cropping, setCropping] = useState<PickedDoorPhoto | null>(null);
  const isNew = Boolean(value) && !/^https?:/i.test(value as string);

  const openCamera = async () => {
    try {
      const allowed = permission?.granted ? permission : await requestPermission();
      if (allowed.granted) {
        setCameraOpen(true);
        return;
      }
      // Android asks twice at most; after that only the settings can allow it.
      Alert.alert(
        'Camera is not allowed',
        allowed.canAskAgain
          ? 'To take a photo of your door, please allow the camera. You can also choose a photo from your gallery.'
          : 'The camera is switched off for Fresh Bazar. Turn it on in your phone settings, or choose a photo from your gallery.',
        [
          { text: 'Not now', style: 'cancel' },
          { text: 'Choose from gallery', onPress: () => void openGallery() },
          ...(allowed.canAskAgain ? [] : [{ text: 'Open settings', onPress: () => void Linking.openSettings() }]),
        ]
      );
    } catch {
      Alert.alert('Camera could not be opened', 'Please try again, or choose a photo from your gallery.');
    }
  };

  const openGallery = async () => {
    try {
      const picked = await pickDoorPhotoFromLibrary();
      if (picked) setCropping(picked);
    } catch {
      Alert.alert('Gallery could not be opened', 'Please try again.');
    }
  };

  const keepPhoto = async (photo: PickedDoorPhoto) => {
    setCameraOpen(false);
    try {
      onChange(await shrinkDoorPhoto(photo));
    } catch {
      onChange(photo.uri);
    }
  };

  return (
    <View>
      <Text style={styles.label}>{label}</Text>
      {value ? (
        <Image source={{ uri: value }} style={styles.photo} accessibilityLabel="Your door picture" />
      ) : (
        <Text style={styles.hint}>A picture of your door helps the rider find you</Text>
      )}
      <View style={styles.actions}>
        <Action icon="photo-camera" text={value ? 'Take new photo' : 'Take photo'} onPress={openCamera} />
        <Action icon="photo-library" text="Gallery" onPress={openGallery} />
      </View>
      {isNew && (
        <TouchableOpacity style={styles.remove} onPress={() => onChange(null)} accessibilityRole="button">
          <MaterialIcons name="delete-outline" size={18} color={COLORS.error} />
          <Text style={styles.removeText}>Remove photo</Text>
        </TouchableOpacity>
      )}

      <DoorCameraModal visible={cameraOpen} onClose={() => setCameraOpen(false)} onPhoto={(p) => void keepPhoto(p)} />
      <DoorPhotoCropModal
        visible={Boolean(cropping)}
        imageUri={cropping?.uri ?? null}
        imageWidth={cropping?.width}
        imageHeight={cropping?.height}
        onCancel={() => setCropping(null)}
        onConfirm={(uri) => {
          setCropping(null);
          onChange(uri);
        }}
      />
    </View>
  );
};

const Action: React.FC<{ icon: MaterialIconName; text: string; onPress: () => void }> = ({ icon, text, onPress }) => (
  <TouchableOpacity style={styles.action} onPress={onPress} accessibilityRole="button">
    <MaterialIcons name={icon} size={22} color={COLORS.primary600} />
    <Text style={styles.actionText}>{text}</Text>
  </TouchableOpacity>
);

const styles = StyleSheet.create({
  label: { fontSize: 14, fontWeight: '600', color: COLORS.gray700, marginBottom: SPACING.xs },
  hint: { fontSize: 13, color: COLORS.gray500, marginBottom: SPACING.sm },
  photo: {
    width: '100%',
    height: 160,
    borderRadius: BORDER_RADIUS.lg,
    backgroundColor: COLORS.gray100,
    marginBottom: SPACING.sm,
  },
  actions: { flexDirection: 'row', gap: SPACING.sm },
  action: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    paddingVertical: SPACING.md,
    paddingHorizontal: SPACING.sm,
    borderRadius: BORDER_RADIUS.lg,
    borderWidth: 1,
    borderColor: COLORS.gray300,
    backgroundColor: COLORS.gray50,
  },
  actionText: { fontSize: 14, fontWeight: '600', color: COLORS.gray700, textAlign: 'center' },
  remove: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'center',
    gap: 4,
    padding: SPACING.sm,
  },
  removeText: { fontSize: 13, fontWeight: '600', color: COLORS.error },
});

export default DoorPhotoField;
