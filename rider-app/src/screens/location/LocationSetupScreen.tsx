import React, { useEffect } from 'react';
import { View, Text, StyleSheet, ScrollView } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useDutyStore } from '../../store/dutyStore';
import { useDutySwitch } from '../../hooks/useDutySwitch';
import { useT } from '../../i18n';
import Button from '../../components/Button';
import LocationChecklist from '../../components/LocationChecklist';
import { Banner, Card, ScreenHeader } from '../../components/ui';
import { colors, spacing, typography } from '../../theme';

/**
 * "Turn on location to start work": what is missing, why it is needed and one
 * button for each step. Nothing is forced — "Not now" always leaves, and the
 * rest of the app keeps working (Google Play background-location policy).
 */
const LocationSetupScreen: React.FC = () => {
  const { t } = useT();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const { location, stoppedByLocation, isOnDuty, isSwitching, checkLocation } = useDutyStore();
  const { goOn } = useDutySwitch();
  const ready = location?.ready ?? false;

  useEffect(() => {
    void checkLocation();
  }, [checkLocation]);

  const startWork = async () => {
    if (await goOn()) navigation.goBack();
  };

  return (
    <View style={styles.container}>
      <ScreenHeader title={t('location.header')} onBack={() => navigation.goBack()} />
      <ScrollView contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + spacing.xl }]}>
        {stoppedByLocation && !ready ? (
          <Banner tone="danger" icon="map-marker-off-outline" title={t('location.stoppedTitle')} message={t('location.stoppedBody')} />
        ) : null}
        <View>
          <Text style={styles.title}>{t(ready ? 'location.readyTitle' : 'location.title')}</Text>
          <Text style={styles.body}>{t(ready ? 'location.readyBody' : 'location.why')}</Text>
        </View>
        {location ? <LocationChecklist location={location} steps /> : null}
        {ready && !isOnDuty ? (
          <Button title={t('duty.goOn')} icon="power" size="large" fullWidth onPress={() => void startWork()} loading={isSwitching} testID="location-go-on-duty" />
        ) : null}
        {!ready ? (
          <Card>
            <Text style={styles.cardTitle}>{t('location.worksTitle')}</Text>
            <Text style={styles.body}>{t('location.worksBody')}</Text>
          </Card>
        ) : null}
        <Button title={t(ready && isOnDuty ? 'common.close' : 'location.notNow')} variant="ghost" fullWidth onPress={() => navigation.goBack()} testID="location-not-now" />
      </ScrollView>
    </View>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background },
  content: { padding: spacing.lg, gap: spacing.lg },
  title: { fontSize: typography.size.xl, fontWeight: typography.weight.bold, color: colors.text },
  body: { fontSize: typography.size.md, color: colors.textSecondary, lineHeight: typography.size.md * typography.lineHeight.relaxed, marginTop: spacing.xs },
  cardTitle: { fontSize: typography.size.md, fontWeight: typography.weight.bold, color: colors.text },
});

export default LocationSetupScreen;
