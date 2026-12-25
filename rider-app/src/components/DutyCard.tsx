import React, { useEffect, useState } from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { colors, radius, spacing, typography, shadow } from '../theme';
import { useDutyStore } from '../store/dutyStore';
import { useTaskStore } from '../store/taskStore';
import { useDutySwitch } from '../hooks/useDutySwitch';
import { navigateToLocationSetup } from '../navigation/navigationUtils';
import { useT } from '../i18n';
import Button from './Button';
import LocationChecklist from './LocationChecklist';

const relative = (ts: number, t: ReturnType<typeof useT>['t']): string => {
  const m = Math.floor((Date.now() - ts) / 60_000);
  if (m < 1) return t('common.justNow');
  if (m < 60) return t('common.minutesAgo', { count: m });
  return t('common.hoursAgo', { count: Math.floor(m / 60) });
};

/**
 * The main control on Home: on or off duty, whether the office sees a position,
 * and one full-width button. While location is not fully on, the button leads
 * there instead of offering duty.
 */
const DutyCard: React.FC = () => {
  const { t } = useT();
  const { isOnDuty, isSwitching, isTracking, location, stoppedByLocation, lastFix, lastSentAt } = useDutyStore();
  const { goOn, goOff } = useDutySwitch();
  const [, redraw] = useState(0);
  const locked = location?.ready === false;
  const carrying = useTaskStore((s) => s.activeTasks.some((task) => task.status === 'in_progress'));

  // "2 min ago" must not stand still.
  useEffect(() => {
    if (!isOnDuty) return;
    const timer = setInterval(() => redraw((n) => n + 1), 30_000);
    return () => clearInterval(timer);
  }, [isOnDuty]);

  const hint = locked
    ? t(stoppedByLocation ? 'location.stoppedBody' : 'location.cardHint')
    : t(stoppedByLocation ? 'location.readyBody' : 'duty.offHint');

  const gps = !isTracking || !lastFix
    ? t('duty.gpsWaiting')
    : [
        t('duty.gpsActive'),
        lastFix.accuracy ? t('duty.accuracy', { meters: Math.round(lastFix.accuracy) }) : null,
        lastSentAt ? t('duty.lastUpdate', { when: relative(lastSentAt, t) }) : null,
      ]
        .filter(Boolean)
        .join(' · ');

  return (
    <View style={[styles.card, isOnDuty ? styles.cardOn : locked ? styles.cardLocked : styles.cardOff]}>
      <View style={styles.row}>
        <View style={[styles.icon, { backgroundColor: isOnDuty ? colors.primary : locked ? colors.danger : colors.gray500 }]}>
          <MaterialCommunityIcons name={isOnDuty ? 'motorbike' : locked ? 'map-marker-off-outline' : 'power-standby'} size={24} color={colors.white} />
        </View>
        <View style={styles.flex}>
          <Text style={[styles.status, isOnDuty && { color: colors.primaryDarker }]}>{isOnDuty ? t('duty.on') : t('duty.off')}</Text>
          <Text style={isOnDuty ? styles.gps : styles.hint}>{isOnDuty ? gps : hint}</Text>
        </View>
      </View>
      {locked ? <LocationChecklist location={location} /> : null}
      {locked && carrying ? <Text style={styles.carrying}>{t('location.inHand')}</Text> : null}

      <Button
        title={isSwitching ? t('duty.switching') : locked ? t('location.open') : isOnDuty ? t('duty.goOff') : t('duty.goOn')}
        icon={locked ? 'map-marker-check-outline' : 'power'}
        size="large"
        variant={isOnDuty ? 'outline' : 'primary'}
        fullWidth
        loading={isSwitching}
        onPress={() => (locked ? void navigateToLocationSetup() : isOnDuty ? goOff() : void goOn())}
        testID="duty-toggle"
      />
    </View>
  );
};

const styles = StyleSheet.create({
  card: { padding: spacing.lg, borderRadius: radius.xl, borderWidth: 1.5, gap: spacing.md, ...shadow.card },
  cardOn: { backgroundColor: colors.primaryTint, borderColor: colors.primarySoft },
  cardOff: { backgroundColor: colors.surface, borderColor: colors.border },
  cardLocked: { backgroundColor: colors.surface, borderColor: `${colors.danger}55` },
  row: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.md },
  icon: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' },
  flex: { flex: 1 },
  status: { fontSize: typography.size.xxl, fontWeight: typography.weight.heavy, color: colors.gray700 },
  hint: { fontSize: typography.size.sm, color: colors.textSecondary, lineHeight: typography.size.sm * typography.lineHeight.relaxed, marginTop: spacing.xs },
  carrying: { fontSize: typography.size.sm, color: colors.text, lineHeight: typography.size.sm * typography.lineHeight.relaxed, backgroundColor: colors.warningSoft, borderRadius: radius.md, padding: spacing.md },
  gps: { marginTop: spacing.xs, fontSize: typography.size.sm, fontWeight: typography.weight.semibold, color: colors.textSecondary },
});

export default DutyCard;
