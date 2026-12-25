import React, { useState } from 'react';
import { Alert, StyleSheet, Text, TextInput, View } from 'react-native';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useAuthStore } from '../../store/authStore';
import { NO_ANSWER, useCashStore } from '../../store/cashStore';
import { useUnsentEntries } from '../../hooks/useOfflineSync';
import { useT } from '../../i18n';
import Button from '../../components/Button';
import { Sheet } from '../../components/ui';
import { colors, radius, spacing, toneColors, typography } from '../../theme';
import { formatCurrency, formatDateTime } from '../../utils/helpers';
import type { CashHandOver, HandOverStatus } from '../../types';

/** "1,250" / "۱۲۵۰" → 1250; null when it is not an amount. */
export const parseAmount = (typed: string): number | null => {
  const ascii = typed
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[,٬\s]/g, '')
    .replace('٫', '.');
  if (!/^\d{1,9}(\.\d{1,2})?$/.test(ascii)) return null;
  const n = Number(ascii);
  return n > 0 ? n : null;
};

/**
 * "Hand in cash": the rider writes how much he gives to the office; it waits
 * until the office has counted it. Renders nothing while the office system
 * cannot take hand-ins, or when there is nothing to hand in.
 */
export const HandInCash: React.FC<{ onChanged: () => void }> = ({ onChanged }) => {
  const { t } = useT();
  const riderId = useAuthStore((s) => s.rider?.id ?? null);
  const cash = useCashStore((s) => (s.riderId === riderId ? s.data : null));
  const { busy, handIn, cancel } = useCashStore();
  // Deliveries still on the phone: their cash is not in the balance yet.
  const unsent = useUnsentEntries().filter((e) => e.state === 'queued' && e.payload.action === 'deliver');
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState('');
  const [note, setNote] = useState('');
  const [problem, setProblem] = useState<string | null>(null);

  if (!cash?.supported) return null;

  const say = (p: string) => (p === NO_ANSWER ? t('handIn.noAnswer') : p);

  if (cash.waiting) {
    const { waiting } = cash;
    const doCancel = async () => {
      const failed = await cancel(waiting.handInId ?? waiting.id);
      onChanged();
      if (failed) Alert.alert(t('handIn.cancel'), say(failed));
    };
    return (
      <View style={styles.waiting} accessibilityRole="alert" testID="hand-in-waiting">
        <View style={styles.row}>
          <MaterialCommunityIcons name="timer-sand" size={20} color={toneColors.warning.fg} />
          <Text style={[styles.waitingTitle, styles.flex]}>{t('handIn.waitingTitle')}</Text>
        </View>
        <Text style={styles.text}>{t('handIn.waitingBody', { amount: formatCurrency(waiting.declared), when: formatDateTime(waiting.at) })}</Text>
        <Button
          title={t('handIn.cancel')}
          size="small"
          variant="ghost"
          loading={busy}
          onPress={() =>
            Alert.alert(t('handIn.cancel'), t('handIn.cancelBody'), [
              { text: t('common.back'), style: 'cancel' },
              { text: t('handIn.cancelYes'), style: 'destructive', onPress: () => void doCancel() },
            ])
          }
          testID="hand-in-cancel"
        />
      </View>
    );
  }

  if (cash.owed <= 0) return null;

  const amount = parseAmount(typed);
  const left = amount === null ? 0 : Math.round((cash.owed - amount) * 100) / 100;
  const hint = amount === null ? t('handIn.invalid') : left < 0 ? t('handIn.tooMuch', { amount: formatCurrency(cash.owed) }) : left > 0 ? t('handIn.rest', { amount: formatCurrency(left) }) : null;
  const canSend = amount !== null && left >= 0 && !busy;

  const start = () => {
    setTyped(String(cash.owed));
    setNote('');
    setProblem(null);
    setOpen(true);
  };
  const send = async () => {
    if (amount === null) return;
    setProblem(null);
    const failed = await handIn(amount, note.trim());
    onChanged();
    if (failed) setProblem(say(failed));
    else setOpen(false);
  };

  return (
    <View style={styles.block}>
      {unsent.length > 0 ? <Text style={styles.warn}>{t('handIn.sendFirst', { count: unsent.length })}</Text> : null}
      <Button title={t('handIn.button')} icon="hand-coin-outline" onPress={start} disabled={unsent.length > 0} fullWidth testID="hand-in-open" />
      <Sheet
        visible={open}
        title={t('handIn.title')}
        onClose={() => setOpen(false)}
        footer={<Button title={t('handIn.send')} icon="check" size="large" fullWidth onPress={() => void send()} loading={busy} disabled={!canSend} testID="hand-in-send" />}
      >
        <View style={styles.owed}>
          <Text style={styles.text}>{t('handIn.owed')}</Text>
          <Text style={styles.owedAmount}>{formatCurrency(cash.owed)}</Text>
        </View>
        <Text style={styles.label}>{t('handIn.amount')}</Text>
        <TextInput
          style={styles.amount}
          value={typed}
          onChangeText={setTyped}
          keyboardType="decimal-pad"
          maxLength={12}
          selectTextOnFocus
          accessibilityLabel={t('handIn.amount')}
          testID="hand-in-amount"
        />
        {hint ? <Text style={[styles.hint, (amount === null || left < 0) && styles.bad]}>{hint}</Text> : null}
        <Text style={styles.label}>{t('handIn.note')}</Text>
        <TextInput
          style={styles.note}
          value={note}
          onChangeText={setNote}
          placeholder={t('handIn.notePlaceholder')}
          placeholderTextColor={colors.gray400}
          maxLength={300}
          accessibilityLabel={t('handIn.note')}
          testID="hand-in-note"
        />
        <Text style={styles.hint}>{t('handIn.explain')}</Text>
        {problem ? <Text style={[styles.hint, styles.bad]} accessibilityRole="alert">{problem}</Text> : null}
      </Sheet>
    </View>
  );
};

const LOOK: Record<HandOverStatus, { icon: keyof typeof MaterialCommunityIcons.glyphMap; color: string }> = {
  waiting: { icon: 'timer-sand', color: toneColors.warning.fg },
  received: { icon: 'check-circle', color: colors.success },
  received_with_difference: { icon: 'alert-circle', color: colors.danger },
  rejected: { icon: 'close-circle', color: colors.danger },
  cancelled: { icon: 'cancel', color: colors.gray500 },
};

/** One past hand-over: both numbers, and the difference in red. */
export const HandOverRow: React.FC<{ item: CashHandOver; first: boolean }> = ({ item: h, first }) => {
  const { t } = useT();
  const look = LOOK[h.status];
  const line = (label: string, value: string, bad = false) => (
    <View style={styles.pair}>
      <Text style={[styles.meta, bad && styles.bad]}>{label}</Text>
      <Text style={[styles.value, bad && styles.bad]}>{value}</Text>
    </View>
  );
  return (
    <View style={[styles.item, !first && styles.border]} testID="hand-over">
      <View style={styles.row}>
        <MaterialCommunityIcons name={look.icon} size={18} color={look.color} />
        <Text style={[styles.status, styles.flex, { color: look.color }]}>{t(`handIn.status.${h.status}` as const)}</Text>
        <Text style={styles.meta}>{formatDateTime(h.decidedAt ?? h.at)}</Text>
      </View>
      {h.declared !== null ? line(t('handIn.declared'), formatCurrency(h.declared)) : null}
      {h.received !== null ? line(t('handIn.received'), formatCurrency(h.received)) : null}
      {h.difference ? line(t('handIn.difference'), `${h.difference < 0 ? '−' : '+'} ${formatCurrency(Math.abs(h.difference))}`, true) : null}
      {h.stillOwed ? line(t('handIn.stillOwed'), formatCurrency(h.stillOwed)) : null}
      {h.receivedByName ? <Text style={styles.meta}>{t('handIn.by', { name: h.receivedByName })}</Text> : null}
      {h.riderNote ? <Text style={styles.meta}>{t('handIn.riderNote', { note: h.riderNote })}</Text> : null}
      {h.officeNote ? <Text style={styles.meta}>{t('handIn.officeNote', { note: h.officeNote })}</Text> : null}
    </View>
  );
};

const styles = StyleSheet.create({
  flex: { flex: 1 },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  block: { marginTop: spacing.md, gap: spacing.sm },
  warn: { fontSize: typography.size.sm, color: toneColors.warning.fg, fontWeight: typography.weight.semibold },
  waiting: { marginTop: spacing.md, padding: spacing.md, gap: spacing.xs, borderRadius: radius.md, borderWidth: 1, borderColor: `${toneColors.warning.fg}33`, backgroundColor: toneColors.warning.bg },
  waitingTitle: { fontSize: typography.size.md, fontWeight: typography.weight.bold, color: toneColors.warning.fg },
  text: { fontSize: typography.size.sm, color: colors.text, lineHeight: typography.size.sm * typography.lineHeight.normal },
  owed: { padding: spacing.md, borderRadius: radius.md, backgroundColor: colors.warningSoft },
  owedAmount: { fontSize: typography.size.xxl, fontWeight: typography.weight.heavy, color: colors.text },
  label: { fontSize: typography.size.sm, fontWeight: typography.weight.semibold, color: colors.text, marginTop: spacing.lg, marginBottom: spacing.xs },
  amount: { borderWidth: 1.5, borderColor: colors.border, borderRadius: radius.md, paddingHorizontal: spacing.md, height: 56, fontSize: typography.size.xl, fontWeight: typography.weight.bold, color: colors.text, backgroundColor: colors.gray50 },
  note: { borderWidth: 1.5, borderColor: colors.border, borderRadius: radius.md, paddingHorizontal: spacing.md, height: 48, fontSize: typography.size.md, color: colors.text, backgroundColor: colors.gray50 },
  hint: { fontSize: typography.size.sm, color: colors.textSecondary, marginTop: spacing.xs, lineHeight: typography.size.sm * typography.lineHeight.normal },
  bad: { color: colors.danger, fontWeight: typography.weight.semibold },
  item: { paddingVertical: spacing.sm, gap: 2 },
  border: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
  status: { fontSize: typography.size.sm, fontWeight: typography.weight.bold },
  pair: { flexDirection: 'row', justifyContent: 'space-between', gap: spacing.md },
  meta: { fontSize: typography.size.xs, color: colors.textMuted },
  value: { fontSize: typography.size.sm, color: colors.text, fontWeight: typography.weight.semibold },
});
