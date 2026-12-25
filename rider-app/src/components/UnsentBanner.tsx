import React, { useState } from 'react';
import { Alert, StyleSheet, StyleProp, Text, TouchableOpacity, View, ViewStyle } from 'react-native';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { offlineQueue } from '../utils/offlineQueue';
import { sendUnsent, unsentKindKey, useUnsentEntries } from '../hooks/useOfflineSync';
import { useTaskStore, PHOTO_GONE } from '../store/taskStore';
import { navigateToTask } from '../navigation/navigationUtils';
import { useT } from '../i18n';
import Button from './Button';
import { colors, radius, spacing, toneColors, typography } from '../theme';
import { formatCurrency, formatDateTime } from '../utils/helpers';
import type { QueuedAction } from '../types';

const LINES = 5;

/**
 * What the rider did that the server does not have: waiting entries ("Send
 * now") and refused ones ("Try again" / "Remove"). Without `taskId` it covers
 * all his tasks (Home); with it, that task only. Renders nothing when all is sent.
 */
const UnsentBanner: React.FC<{ taskId?: string; style?: StyleProp<ViewStyle> }> = ({ taskId, style }) => {
  const { t } = useT();
  const entries = useUnsentEntries(taskId);
  const [sending, setSending] = useState(false);
  const waiting = entries.filter((e) => e.state === 'queued');
  const refused = entries.filter((e) => e.state === 'attention');
  if (entries.length === 0) return null;

  const cash = waiting.reduce((sum, e) => sum + (e.payload.action === 'deliver' ? Number(e.payload.cashAmount) || 0 : 0), 0);
  const describe = (e: QueuedAction) => t('unsent.line', { what: t(unsentKindKey(e)), reference: e.payload.reference ?? '—' });

  const run = async (work: () => Promise<void>) => {
    setSending(true);
    try {
      await work();
    } finally {
      setSending(false);
    }
  };

  const tryAgain = (e: QueuedAction) =>
    run(async () => {
      await offlineQueue.retry(e.id);
      await useTaskStore.getState().refreshAll();
    });

  const remove = (e: QueuedAction) =>
    Alert.alert(t('unsent.removeTitle'), `${describe(e)}\n${t('unsent.removeBody')}`, [
      { text: t('common.cancel'), style: 'cancel' },
      { text: t('unsent.remove'), style: 'destructive', onPress: () => void offlineQueue.dismiss(e.id) },
    ]);

  return (
    <View style={style}>
      {refused.map((e) => (
        <View key={e.id} style={[styles.box, styles.danger]} accessibilityRole="alert" testID="unsent-refused">
          <Text style={[styles.title, { color: toneColors.danger.fg }]}>
            {t('unsent.refusedTitle', { what: t(unsentKindKey(e)), reference: e.payload.reference ?? '—' })}
          </Text>
          <Text style={styles.text}>
            {t('unsent.refusedBody', { reason: e.refusal?.status === PHOTO_GONE ? t('unsent.photoGone') : e.refusal?.message ?? '—' })}
          </Text>
          {e.payload.action === 'deliver' && e.payload.cashAmount ? (
            <Text style={[styles.text, styles.strong]}>{t('unsent.refusedCash', { amount: formatCurrency(e.payload.cashAmount) })}</Text>
          ) : null}
          <Text style={styles.small}>
            {t(e.reportedReason === e.refusal?.message ? 'unsent.officeTold' : 'unsent.officeNotTold')} · {formatDateTime(new Date(e.timestamp))}
          </Text>
          <View style={styles.buttons}>
            {e.refusal?.status !== PHOTO_GONE ? (
              <Button title={t('unsent.tryAgain')} size="small" icon="refresh" onPress={() => void tryAgain(e)} loading={sending} style={styles.flex} testID="unsent-retry" />
            ) : null}
            <Button title={t('unsent.remove')} size="small" variant="ghost" onPress={() => remove(e)} disabled={sending} testID="unsent-remove" />
          </View>
        </View>
      ))}

      {waiting.length > 0 ? (
        <View style={[styles.box, styles.warning]} accessibilityRole="alert" testID="unsent-waiting">
          <View style={styles.row}>
            <MaterialCommunityIcons name="cellphone-arrow-down" size={20} color={toneColors.warning.fg} />
            <Text style={[styles.title, styles.flex, { color: toneColors.warning.fg }]}>
              {taskId ? t('unsent.taskTitle') : t('unsent.title', { count: waiting.length })}
            </Text>
          </View>
          {waiting.slice(0, LINES).map((e) => (
            <TouchableOpacity key={e.id} disabled={!!taskId || !e.payload.taskId} onPress={() => navigateToTask(String(e.payload.taskId))}>
              <Text style={styles.text}>
                {describe(e)} · {formatDateTime(new Date(e.timestamp))}
              </Text>
            </TouchableOpacity>
          ))}
          {waiting.length > LINES ? <Text style={styles.text}>{t('unsent.more', { count: waiting.length - LINES })}</Text> : null}
          {cash > 0 ? <Text style={[styles.text, styles.strong]}>{t('unsent.cash', { amount: formatCurrency(cash) })}</Text> : null}
          <Text style={styles.small}>{t('unsent.body')}</Text>
          <Button
            title={t(sending ? 'unsent.sending' : 'unsent.sendNow')}
            size="small"
            icon="cloud-upload-outline"
            onPress={() => void run(() => sendUnsent(true))}
            loading={sending}
            testID="unsent-send"
          />
        </View>
      ) : null}
    </View>
  );
};

/** Small mark for a task card: this task has something the server does not have yet. */
export const UnsentChip: React.FC<{ taskId: string }> = ({ taskId }) => {
  const { t } = useT();
  const entries = useUnsentEntries(taskId);
  if (entries.length === 0) return null;
  const refused = entries.some((e) => e.state === 'attention');
  const color = refused ? colors.danger : toneColors.warning.fg;
  return (
    <View style={styles.row} testID="unsent-chip">
      <MaterialCommunityIcons name={refused ? 'alert-circle-outline' : 'cellphone-arrow-down'} size={14} color={color} />
      <Text style={[styles.small, styles.shrink, { color }]}>
        {t(refused ? 'unsent.refusedShort' : 'unsent.taskTitle')}
      </Text>
    </View>
  );
};

const styles = StyleSheet.create({
  flex: { flex: 1 },
  shrink: { flexShrink: 1 },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  box: { borderWidth: 1, borderRadius: radius.md, padding: spacing.md, marginBottom: spacing.md, gap: spacing.xs },
  warning: { backgroundColor: toneColors.warning.bg, borderColor: `${toneColors.warning.fg}33` },
  danger: { backgroundColor: toneColors.danger.bg, borderColor: `${toneColors.danger.fg}55` },
  title: { fontSize: typography.size.md, fontWeight: typography.weight.bold },
  text: { fontSize: typography.size.sm, color: colors.text, lineHeight: typography.size.sm * typography.lineHeight.normal },
  strong: { fontWeight: typography.weight.bold },
  small: { fontSize: typography.size.xs, color: colors.textSecondary },
  buttons: { flexDirection: 'row', gap: spacing.sm, marginTop: spacing.xs },
});

export default UnsentBanner;
