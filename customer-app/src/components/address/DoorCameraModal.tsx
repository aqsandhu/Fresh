import React, { useRef, useState } from 'react';
import { ActivityIndicator, Modal, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { MaterialIcons } from '@expo/vector-icons';
import { CameraView } from 'expo-camera';
import { COLORS, SPACING } from '@utils/constants';

type Props = {
  visible: boolean;
  onClose: () => void;
  onPhoto: (photo: { uri: string; width: number; height: number }) => void;
};

/** Full-screen live camera with one shutter button. Mounted only while open. */
export const DoorCameraModal: React.FC<Props> = ({ visible, onClose, onPhoto }) => {
  const camera = useRef<CameraView>(null);
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  const close = () => {
    setReady(false);
    setFailed(false);
    onClose();
  };

  const takePhoto = async () => {
    if (busy || !camera.current) return;
    setBusy(true);
    setFailed(false);
    try {
      const photo = await camera.current.takePictureAsync({ quality: 0.8 });
      if (!photo?.uri) throw new Error('no photo');
      setReady(false);
      onPhoto({ uri: photo.uri, width: photo.width ?? 0, height: photo.height ?? 0 });
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };

  if (!visible) return null;

  return (
    <Modal visible animationType="slide" presentationStyle="fullScreen" onRequestClose={close}>
      <View style={styles.fill}>
        {/* CameraView takes no children: the buttons lie on top of it. */}
        <CameraView
          ref={camera}
          style={StyleSheet.absoluteFill}
          facing="back"
          onCameraReady={() => setReady(true)}
          onMountError={() => setFailed(true)}
        />
        <SafeAreaView style={styles.controls} pointerEvents="box-none">
          <TouchableOpacity style={styles.close} onPress={close} accessibilityRole="button" accessibilityLabel="Close camera">
            <MaterialIcons name="close" size={28} color={COLORS.white} />
          </TouchableOpacity>
          <View style={styles.bottom}>
            <Text style={styles.hint}>
              {failed ? 'The photo could not be taken. Please try again, or choose one from the gallery.' : 'Point the camera at your door'}
            </Text>
            <TouchableOpacity
              style={[styles.shutter, (!ready || busy) && styles.shutterWaiting]}
              onPress={takePhoto}
              disabled={!ready || busy}
              accessibilityRole="button"
              accessibilityLabel="Take photo"
            >
              {busy ? <ActivityIndicator color={COLORS.primary} /> : <View style={styles.shutterInner} />}
            </TouchableOpacity>
          </View>
        </SafeAreaView>
      </View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  fill: { flex: 1, backgroundColor: COLORS.black },
  controls: { flex: 1, justifyContent: 'space-between', padding: SPACING.lg },
  close: {
    alignSelf: 'flex-start',
    padding: SPACING.sm,
    borderRadius: 24,
    backgroundColor: 'rgba(0,0,0,0.45)',
  },
  bottom: { alignItems: 'center', gap: SPACING.md },
  hint: {
    color: COLORS.white,
    fontSize: 14,
    textAlign: 'center',
    paddingHorizontal: SPACING.md,
    paddingVertical: SPACING.xs,
    borderRadius: 8,
    overflow: 'hidden',
    backgroundColor: 'rgba(0,0,0,0.45)',
  },
  shutter: {
    width: 72,
    height: 72,
    borderRadius: 36,
    backgroundColor: COLORS.white,
    justifyContent: 'center',
    alignItems: 'center',
  },
  shutterWaiting: { opacity: 0.5 },
  shutterInner: {
    width: 56,
    height: 56,
    borderRadius: 28,
    borderWidth: 2,
    borderColor: COLORS.gray300,
    backgroundColor: COLORS.white,
  },
});

export default DoorCameraModal;
