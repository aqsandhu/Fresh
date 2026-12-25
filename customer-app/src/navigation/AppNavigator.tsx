import React, { useEffect, useRef } from 'react';
import { NavigationContainer } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { StatusBar } from 'expo-status-bar';
import Toast from 'react-native-toast-message';
import { toastConfig } from '@components/common/toastConfig';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { RootStackParamList } from '@app-types';
import { COLORS, STORAGE_KEYS } from '@utils/constants';
import { useAuthStore } from '@store';
import { getStoredToken } from '@/lib/secureTokens';
import { LoadingOverlay } from '@components';
import { CityProvider, useCityContext } from '@/context/CityContext';

import { AuthNavigator } from './AuthNavigator';
import { TabNavigator } from './TabNavigator';
import { CartNavigator } from './CartNavigator';
import { SelectCityScreen } from '@screens/city';
import { navigationRef, getPendingRedirect, clearPendingRedirect, navigateRoot } from './navigationUtils';
import { useSavedCartSync } from '@/hooks/useSavedCartSync';
import { useArticleLinks, useHomeWidget } from './widgetHooks';

const Stack = createNativeStackNavigator<RootStackParamList>();

const RootNavigator: React.FC = () => {
  const { isReady, selectedCityId } = useCityContext();
  const { isAuthenticated, setToken, setUser, refreshUser } = useAuthStore();
  // The cart belongs to the account: keep this device in line with it.
  useSavedCartSync();
  const prevAuth = useRef(isAuthenticated);
  const [bootstrapped, setBootstrapped] = React.useState(false);
  const inShop = isReady && bootstrapped && Boolean(selectedCityId);
  useArticleLinks(inShop);
  useHomeWidget(inShop ? selectedCityId : null);

  useEffect(() => {
    const checkAuth = async () => {
      try {
        const token = await getStoredToken();
        const userJson = await AsyncStorage.getItem(STORAGE_KEYS.USER);
        if (token && userJson) {
          setToken(token);
          setUser(JSON.parse(userJson));
          // Then the profile as the server has it now (name, picture).
          void refreshUser();
        }
      } catch (error) {
        console.error('Error checking auth:', error);
      } finally {
        setBootstrapped(true);
      }
    };
    checkAuth();
  }, [setToken, setUser, refreshUser]);

  useEffect(() => {
    if (isAuthenticated && !prevAuth.current) {
      const pending = getPendingRedirect();
      if (pending) {
        clearPendingRedirect();
        setTimeout(() => {
          if (navigationRef.isReady()) {
            if (pending === 'CartFlow') {
              navigateRoot('CartFlow');
            } else {
              navigateRoot('Main', { screen: pending });
            }
          }
        }, 100);
      }
    }
    prevAuth.current = isAuthenticated;
  }, [isAuthenticated]);

  if (!isReady || !bootstrapped) {
    return <LoadingOverlay visible message="Loading..." />;
  }

  return (
    <>
      <StatusBar style="dark" backgroundColor={COLORS.white} />
      <Stack.Navigator
        id="RootStack"
        screenOptions={{ headerShown: false }}
        initialRouteName={selectedCityId ? 'Main' : 'SelectCity'}
      >
        <Stack.Screen name="SelectCity" component={SelectCityScreen} />
        <Stack.Screen name="Main" component={TabNavigator} />
        <Stack.Screen
          name="Auth"
          component={AuthNavigator}
          options={{ presentation: 'modal', animation: 'slide_from_bottom' }}
        />
        <Stack.Screen
          name="CartFlow"
          component={CartNavigator}
          options={{ animation: 'slide_from_bottom' }}
        />
      </Stack.Navigator>
      <Toast config={toastConfig} />
    </>
  );
};

export const AppNavigator: React.FC = () => {
  return (
    <CityProvider>
      <NavigationContainer ref={navigationRef}>
        <RootNavigator />
      </NavigationContainer>
    </CityProvider>
  );
};

export default AppNavigator;
