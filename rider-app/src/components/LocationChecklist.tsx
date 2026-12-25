import React, { useRef, useState } from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { takeLocationStep } from '../services/location.service';
import { useDutyStore } from '../store/dutyStore';
import { useT, type TranslationKey } from '../i18n';
import Button from './Button';
import { colors, radius, spacing, typography } from '../theme';
import type { LocationNeed, LocationReadiness } from '../types';

const NEEDS: readonly LocationNeed[] = ['gps', 'always', 'precise'];

const TEXT: Record<LocationNeed, { title: TranslationKey; why: TranslationKey; how: TranslationKey; button: TranslationKey }> = {
  gps: { title: 'location.gps', why: 'location.gpsWhy', how: 'location.gpsHow', button: 'location.gpsButton' },
  always: { title: 'location.always', why: 'location.alwaysWhy', how: 'location.alwaysHow', button: 'location.alwaysButton' },
  precise: { title: 'location.precise', why: 'location.preciseWhy', how: 'location.preciseHow', button: 'location.preciseButton' },
};

/** What live tracking needs, each with a tick or a cross. `steps` adds the reason and the button for each missing one. */
const LocationChecklist: React.FC<{ location: LocationReadiness; steps?: boolean }> = ({ location, steps = false }) => {
  const { t } = useT();
  const [busy, setBusy] = useState<LocationNeed | null>(null);
  // Asked once and still missing → the next press opens the settings page.
  const tried = useRef(new Set<string>());

  const run = async (need: LocationNeed) => {
    // "Allow location" (first prompt) and "all the time" are two different steps.
    const step = need === 'always' && !location.allowed ? 'allow' : need;
    setBusy(need);
    try {
      await takeLocationStep(need, tried.current.has(step));
    } catch (error) {
      console.warn('[Location] step failed:', error);
    } finally {
      tried.current.add(step);
      await useDutyStore.getState().checkLocation();
      setBusy(null);
    }
  };

  return (
    <View style={styles.list}>
      {NEEDS.map((need) => {
        const ok = location[need];
        const text = TEXT[need];
        const first = need === 'always' && !location.allowed;
        // Without any permission, "precise" is chosen in that same first prompt.
        const covered = need === 'precise' && !location.allowed;
        return (
          <View key={need} style={steps ? [styles.box, ok ? styles.boxOk : styles.boxMissing] : null} testID={`location-${need}-${ok ? 'ok' : 'missing'}`}>
            <View style={styles.row}>
              <MaterialCommunityIcons name={ok ? 'check-circle' : 'close-circle'} size={22} color={ok ? colors.success : colors.danger} />
              <Text style={styles.title}>{t(text.title)}</Text>
            </View>
            {steps && !ok ? (
              <>
                <Text style={styles.text}>{t(text.why)}</Text>
                <Text style={[styles.text, styles.how]}>{t(first ? 'location.allowHow' : covered ? 'location.preciseWithAllow' : text.how)}</Text>
                {covered ? null : (
                  <Button
                    title={t(first ? 'location.allowButton' : text.button)}
                    icon="map-marker-check-outline"
                    onPress={() => void run(need)}
                    loading={busy === need}
                    disabled={busy !== null}
                    fullWidth
                    style={styles.button}
                    testID={`location-fix-${need}`}
                  />
                )}
              </>
            ) : null}
          </View>
        );
      })}
    </View>
  );
};

const styles = StyleSheet.create({
  list: { gap: spacing.sm },
  box: { borderRadius: radius.lg, borderWidth: 1, padding: spacing.lg, backgroundColor: colors.surface },
  boxOk: { borderColor: colors.border },
  boxMissing: { borderColor: `${colors.danger}55` },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  title: { flex: 1, fontSize: typography.size.md, fontWeight: typography.weight.semibold, color: colors.text },
  text: { fontSize: typography.size.sm, color: colors.textSecondary, lineHeight: typography.size.sm * typography.lineHeight.relaxed, marginTop: spacing.sm },
  how: { color: colors.text, fontWeight: typography.weight.semibold },
  button: { marginTop: spacing.md },
});

export default LocationChecklist;
