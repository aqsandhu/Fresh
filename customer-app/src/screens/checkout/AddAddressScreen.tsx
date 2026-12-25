import { asCaughtError } from '@/lib/caughtError';
import React, { useState, useRef, useEffect } from 'react';
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  Alert,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useNavigation, useRoute, RouteProp } from '@react-navigation/native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { MaterialIcons } from '@expo/vector-icons';
import MapView, { Marker, Circle, PROVIDER_GOOGLE } from 'react-native-maps';
import { CartStackParamList } from '@app-types';
import { COLORS, SPACING, BORDER_RADIUS, ERROR_MESSAGES, REQUIRED_LOCATION_ACCURACY_M } from '@utils/constants';
import { Button, Input, LoadingOverlay, ServiceAreaModal } from '@components';
import { DoorPhotoField } from '@components/address/DoorPhotoField';
import { AddressTypePicker } from '@components/checkout/AddressTypePicker';
import { normalizeAddressType, type AddressTypeValue } from '@/constants/addressTypes';
import { addressService } from '@services/address.service';
import { productService } from '@services/product.service';
import { getAccuratePosition } from '@/lib/geolocation';
import { isWithinServiceArea, type ServiceAreaData } from '@/lib/serviceArea';
import { DEFAULT_MAP_LAT, DEFAULT_MAP_LNG } from '@/lib/googleMaps';
import { useSelectedCityName } from '@/context/CityContext';

const DEFAULT_MAP_DELTA = 0.0025;

function regionDeltaForAccuracy(accuracy?: number | null): number {
  if (typeof accuracy !== 'number' || accuracy <= 0) return DEFAULT_MAP_DELTA;
  if (accuracy <= 8) return 0.0018;
  if (accuracy <= 20) return 0.0025;
  if (accuracy <= 50) return 0.005;
  return 0.008;
}

export const AddAddressScreen: React.FC = () => {
  const navigation = useNavigation<NativeStackNavigationProp<CartStackParamList>>();
  const route = useRoute<RouteProp<CartStackParamList, 'AddAddress'>>();
  const addressId = route.params?.addressId;
  const returnTo = route.params?.returnTo || 'checkout';
  const isEditing = Boolean(addressId);
  const cityName = useSelectedCityName();

  const [addressType, setAddressType] = useState<AddressTypeValue>('home');
  const [address, setAddress] = useState('');
  // Start where the app's other maps start (Gujrat), not Lahore — and only
  // send coordinates the customer actually set (I11): an untouched pin used
  // to be saved as the delivery spot, sending riders to the map's start point.
  const [pinned, setPinned] = useState(false);
  const [region, setRegion] = useState({
    latitude: DEFAULT_MAP_LAT,
    longitude: DEFAULT_MAP_LNG,
    latitudeDelta: DEFAULT_MAP_DELTA,
    longitudeDelta: DEFAULT_MAP_DELTA,
  });
  const [doorImage, setDoorImage] = useState<string | null>(null);
  const [savedDoorImage, setSavedDoorImage] = useState<string | null>(null);
  const [errors, setErrors] = useState<{ address?: string }>({});
  const [isSaving, setIsSaving] = useState(false);
  const [isLocating, setIsLocating] = useState(false);
  const [locationAccuracy, setLocationAccuracy] = useState<number | null>(null);
  const [serviceArea, setServiceArea] = useState<ServiceAreaData | null>(null);
  const [outOfAreaVisible, setOutOfAreaVisible] = useState(false);
  const mapRef = useRef<MapView>(null);

  useEffect(() => {
    let active = true;
    productService.getServiceArea().then((res) => {
      if (active && res.success) setServiceArea(res.data as ServiceAreaData);
    });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!addressId) return;
    addressService.getAddressById(addressId).then((res) => {
      if (res.success && res.data) {
        const addr = res.data;
        setAddressType(normalizeAddressType(addr.label));
        // Only what was typed: fullAddress also holds the area and the city,
        // so every edit used to add them to the address once more.
        setAddress(addr.writtenAddress || addr.fullAddress || '');
        setRegion((prev) => ({
          ...prev,
          latitude: addr.latitude || prev.latitude,
          longitude: addr.longitude || prev.longitude,
        }));
        if (addr.latitude && addr.longitude) setPinned(true);
        if (addr.doorImage) {
          setDoorImage(addr.doorImage);
          setSavedDoorImage(addr.doorImage);
        }
      }
    }).catch((errCaught: unknown) => {
      Alert.alert('Could not open this address', asCaughtError(errCaught).message || 'Please try again.');
    });
  }, [addressId]);

  const handleLocationSelect = (e: any) => {
    const { latitude, longitude } = e.nativeEvent.coordinate;
    setLocationAccuracy(null);
    setPinned(true);
    setRegion((prev) => ({
      ...prev,
      latitude,
      longitude,
    }));
  };

  const applyRegion = (lat: number, lng: number, accuracy?: number) => {
    const delta = regionDeltaForAccuracy(accuracy);
    const next = {
      latitude: lat,
      longitude: lng,
      latitudeDelta: delta,
      longitudeDelta: delta,
    };
    setRegion(next);
    setPinned(true);
    mapRef.current?.animateToRegion(next, 400);
    if (accuracy != null) setLocationAccuracy(Math.round(accuracy));
  };

  const handleGetCurrentLocation = async () => {
    setIsLocating(true);
    setLocationAccuracy(null);

    try {
      const pos = await getAccuratePosition({
        onProgress: (acc) => setLocationAccuracy(Math.round(acc)),
        onFix: (fix) => applyRegion(fix.lat, fix.lng, fix.accuracy),
      });

      if (pos) {
        applyRegion(pos.lat, pos.lng, pos.accuracy);
        if (pos.tier !== 'tight' && pos.accuracy >= REQUIRED_LOCATION_ACCURACY_M) {
          Alert.alert(
            'Approximate location',
            `GPS is about ±${Math.round(pos.accuracy)}m. Drag the pin on the map to adjust, or try again in an open area for under ${REQUIRED_LOCATION_ACCURACY_M}m.`
          );
        }
      } else {
        setLocationAccuracy(null);
        Alert.alert(
          'Location not accurate enough',
          `Could not lock GPS within +/-${REQUIRED_LOCATION_ACCURACY_M}m. Move near a window/outdoors, try again, or adjust the pin manually.`
        );
      }
    } catch {
      setLocationAccuracy(null);
      Alert.alert('Error', 'Failed to get location. Tap the map to set your pin.');
    } finally {
      setIsLocating(false);
    }
  };

  const validate = (): boolean => {
    const newErrors: { address?: string } = {};
    if (!address.trim()) {
      newErrors.address = 'Please enter your address';
    } else if (address.trim().length < 5) {
      newErrors.address = 'Please write the full address (at least 5 letters)';
    }
    setErrors(newErrors);
    return Object.keys(newErrors).length === 0;
  };

  const handleSave = async () => {
    if (!validate()) return;

    // Block saving a delivery pin outside the city's active service boundary.
    if (
      pinned &&
      serviceArea?.enabled &&
      !isWithinServiceArea(region.latitude, region.longitude, serviceArea)
    ) {
      setOutOfAreaVisible(true);
      return;
    }

    setIsSaving(true);
    try {
      const addressData = {
        label: addressType,
        fullAddress: address.trim(),
        // The city the customer shops in — the server's guess put it elsewhere.
        ...(isEditing || !cityName ? {} : { city: cityName }),
        latitude: pinned ? region.latitude : undefined,
        longitude: pinned ? region.longitude : undefined,
        locationAccuracy: pinned ? locationAccuracy ?? undefined : undefined,
        doorImage: doorImage || undefined,
      };

      // Try to save to backend API
      let apiSuccess = false;
      let apiError: any = null;

      try {
        const response = isEditing
          ? await addressService.updateAddress(addressId!, addressData)
          : await addressService.createAddress(addressData);
        if (response.success) {
          apiSuccess = true;
        }
      } catch (errCaught: unknown) {
        const err = asCaughtError(errCaught);
        apiError = err;
      }

      if (!apiSuccess) {
        // For validation / server errors, surface the real reason so the
        // user can fix the input.
        const status = apiError?.statusCode || apiError?.response?.status;
        const serverMsg = apiError?.data?.message || apiError?.response?.data?.message;
        const isNetwork = !status && /network/i.test(String(apiError?.message || ''));

        if (!isNetwork && apiError) {
          Alert.alert('Could Not Save Address', serverMsg || apiError.message || 'Please check the details and try again.');
          return;
        }

        // Nothing was saved. It used to say "saved on this device", but that
        // copy was never shown or used anywhere: the address was simply lost.
        Alert.alert('No internet connection', 'Your address was not saved. Please check your internet and press save again.');
        return;
      }

      Alert.alert(
        'Success',
        isEditing ? 'Address updated successfully!' : 'Address saved successfully!',
        [
          {
            text: 'OK',
            onPress: () => {
              if (returnTo === 'checkout') {
                navigation.popTo('Checkout');
              } else {
                navigation.goBack();
              }
            },
          },
        ]
      );
    } catch (errorCaught: unknown) {
      const error = asCaughtError(errorCaught);
      let errorMessage = ERROR_MESSAGES.SOMETHING_WRONG;

      if (error?.message?.includes('Network Error')) {
        errorMessage = ERROR_MESSAGES.NETWORK_ERROR;
      } else if (error?.response?.data?.message) {
        errorMessage = error.response.data.message;
      } else if (error?.message) {
        errorMessage = error.message;
      }

      Alert.alert('Error', errorMessage);
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <SafeAreaView style={styles.container}>
      <LoadingOverlay visible={isSaving} message="Saving address..." />
      
      {/* Header */}
      <View style={styles.header}>
        <TouchableOpacity onPress={() => navigation.goBack()}>
          <MaterialIcons name="arrow-back" size={24} color={COLORS.gray700} />
        </TouchableOpacity>
        <Text style={styles.title}>{isEditing ? 'Edit Address' : 'Add New Address'}</Text>
        <View style={{ width: 24 }} />
      </View>

      <ScrollView showsVerticalScrollIndicator={false}>
        {/* Map */}
        <View style={styles.mapContainer}>
          <MapView
            ref={mapRef}
            provider={PROVIDER_GOOGLE}
            mapType="standard"
            style={styles.map}
            showsScale
            showsCompass
            loadingEnabled
            rotateEnabled={false}
            pitchEnabled={false}
            toolbarEnabled={false}
            minZoomLevel={12}
            maxZoomLevel={20}
            initialRegion={region}
            onPress={handleLocationSelect}
            onMapReady={() => mapRef.current?.animateToRegion(region, 0)}
          >
            {locationAccuracy != null && locationAccuracy > 0 && (
              <Circle
                center={{
                  latitude: region.latitude,
                  longitude: region.longitude,
                }}
                radius={Math.min(locationAccuracy, 80)}
                strokeColor="rgba(16, 185, 129, 0.85)"
                strokeWidth={1}
                fillColor="rgba(16, 185, 129, 0.15)"
              />
            )}
            <Marker
              coordinate={{
                latitude: region.latitude,
                longitude: region.longitude,
              }}
              draggable
              pinColor="red"
              onDragEnd={(e) => {
                const { latitude, longitude } = e.nativeEvent.coordinate;
                setLocationAccuracy(null);
                setPinned(true);
                setRegion((prev) => ({ ...prev, latitude, longitude }));
              }}
            />
          </MapView>
          <TouchableOpacity
            style={styles.currentLocationButton}
            onPress={handleGetCurrentLocation}
            disabled={isLocating}
          >
            <MaterialIcons name="my-location" size={24} color={isLocating ? COLORS.gray400 : COLORS.primary} />
          </TouchableOpacity>
          {isLocating && (
            <View style={styles.accuracyBadge}>
              <Text style={styles.accuracyText}>
                {locationAccuracy ? `Getting GPS... ~${locationAccuracy}m` : 'Waiting for GPS...'}
              </Text>
            </View>
          )}
          {!isLocating && locationAccuracy !== null && (
            <View style={styles.accuracyBadge}>
              <Text style={styles.accuracyText}>GPS accuracy: ~{locationAccuracy}m</Text>
            </View>
          )}
        </View>
        <Text style={styles.mapHint}>Tap or drag the pin to adjust your exact location</Text>
        <View style={styles.form}>
          <AddressTypePicker value={addressType} onChange={setAddressType} label="Address Type" />

          {/* Address Input */}
          <Input
            label="Complete Address"
            placeholder="House number, street, area..."
            value={address}
            onChangeText={(text) => {
              setAddress(text);
              setErrors({});
            }}
            error={errors.address}
            multiline
            numberOfLines={3}
            textAlignVertical="top"
            style={styles.addressInput}
          />

          <DoorPhotoField value={doorImage} onChange={(uri) => setDoorImage(uri ?? savedDoorImage)} />
        </View>

        {/* Bottom padding */}
        <View style={styles.bottomPadding} />
      </ScrollView>

      {/* Save Button */}
      <View style={styles.footer}>
        <Button title={isEditing ? 'Update Address' : 'Save Address'} onPress={handleSave} size="large" />
      </View>

      {serviceArea && (
        <ServiceAreaModal
          visible={outOfAreaVisible}
          onClose={() => setOutOfAreaVisible(false)}
          message={serviceArea.message}
        />
      )}
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: COLORS.white,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: SPACING.lg,
    paddingVertical: SPACING.md,
  },
  title: {
    fontSize: 18,
    fontWeight: '600',
    color: COLORS.gray900,
  },
  mapContainer: {
    height: 280,
    marginHorizontal: SPACING.lg,
    borderRadius: BORDER_RADIUS.lg,
    overflow: 'hidden',
  },
  map: {
    ...StyleSheet.absoluteFillObject,
  },
  currentLocationButton: {
    position: 'absolute',
    right: SPACING.md,
    bottom: SPACING.md,
    backgroundColor: COLORS.white,
    padding: SPACING.sm,
    borderRadius: BORDER_RADIUS.md,
    shadowColor: COLORS.black,
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.2,
    shadowRadius: 4,
    elevation: 4,
  },
  accuracyBadge: {
    position: 'absolute',
    left: SPACING.md,
    bottom: SPACING.md,
    backgroundColor: 'rgba(0,0,0,0.7)',
    paddingHorizontal: SPACING.sm,
    paddingVertical: 4,
    borderRadius: BORDER_RADIUS.sm,
  },
  accuracyText: {
    color: COLORS.white,
    fontSize: 11,
    fontWeight: '500',
  },
  mapHint: {
    fontSize: 12,
    color: COLORS.gray500,
    textAlign: 'center',
    marginTop: SPACING.xs,
    marginHorizontal: SPACING.lg,
  },
  form: {
    padding: SPACING.lg,
  },
  addressInput: {
    height: 80,
    paddingTop: SPACING.md,
  },
  bottomPadding: {
    height: 100,
  },
  footer: {
    padding: SPACING.lg,
    borderTopWidth: 1,
    borderTopColor: COLORS.gray200,
    backgroundColor: COLORS.white,
  },
});

export default AddAddressScreen;
