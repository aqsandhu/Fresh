import React, { useEffect, useMemo, useState } from 'react';
import { Alert, StyleSheet, Text, TextInput, TouchableOpacity } from 'react-native';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useT } from '../../i18n';
import Button from '../../components/Button';
import { Sheet } from '../../components/ui';
import { colors, radius, spacing, typography } from '../../theme';
import { PROBLEM_REASONS, ProblemReason } from '../../types';

/** English on purpose: this text is stored with the task and read by the office. */
export const problemLabel = (reason: ProblemReason): string =>
  ({
    customer_unreachable: 'Customer not reachable',
    wrong_address: 'Wrong or incomplete address',
    customer_refused: 'Customer refused the order',
    damaged_items: 'Items damaged or missing',
    vehicle_issue: 'Vehicle / personal emergency',
    other: 'Other',
  })[reason];

/** "Report a problem": why the task could not be done. */
const ProblemSheet: React.FC<{
  visible: boolean;
  busy: boolean;
  onClose: () => void;
  onSubmit: (reason: ProblemReason, details: string) => void;
}> = ({ visible, busy, onClose, onSubmit }) => {
  const { t } = useT();
  const [reason, setReason] = useState<ProblemReason | null>(null);
  const [details, setDetails] = useState('');

  useEffect(() => {
    if (visible) {
      setReason(null);
      setDetails('');
    }
  }, [visible]);

  const detailsRequired = reason === 'other';
  const canSubmit = useMemo(() => !!reason && (!detailsRequired || details.trim().length >= 5), [reason, detailsRequired, details]);

  const submit = () => {
    if (!reason) return;
    if (detailsRequired && details.trim().length < 5) {
      Alert.alert(t('action.problemTitle'), t('action.problemDetailsRequired'));
      return;
    }
    Alert.alert(t('action.problemTitle'), t('action.problemBody'), [
      { text: t('common.cancel'), style: 'cancel' },
      { text: t('action.problemSubmit'), style: 'destructive', onPress: () => onSubmit(reason, details) },
    ]);
  };

  return (
    <Sheet
      visible={visible}
      title={t('action.problemTitle')}
      onClose={onClose}
      footer={<Button title={t('action.problemSubmit')} icon="alert-circle-outline" variant="danger" size="large" fullWidth onPress={submit} loading={busy} disabled={!canSubmit} testID="problem-submit" />}
    >
      <Text style={styles.sheetBody}>{t('action.problemBody')}</Text>
      {PROBLEM_REASONS.map((r) => {
        const on = reason === r;
        return (
          <TouchableOpacity key={r} style={[styles.radioRow, on && styles.radioRowOn]} onPress={() => setReason(r)} accessibilityRole="radio" accessibilityState={{ selected: on }}>
            <MaterialCommunityIcons name={on ? 'radiobox-marked' : 'radiobox-blank'} size={24} color={on ? colors.danger : colors.gray500} />
            <Text style={[styles.radioText, on && styles.radioTextOn]}>{t(`action.problem.${r}` as const)}</Text>
          </TouchableOpacity>
        );
      })}
      <Text style={styles.inputLabel}>{t('action.problemDetails')}{detailsRequired ? ' *' : ''}</Text>
      <TextInput style={styles.textArea} value={details} onChangeText={setDetails} placeholder={t('action.problemDetailsPlaceholder')} placeholderTextColor={colors.gray400} multiline maxLength={400} />
    </Sheet>
  );
};

const styles = StyleSheet.create({
  inputLabel: { fontSize: typography.size.sm, fontWeight: typography.weight.semibold, color: colors.text, marginTop: spacing.lg, marginBottom: spacing.xs },
  radioRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, paddingVertical: spacing.md, paddingHorizontal: spacing.sm, borderRadius: radius.md },
  radioRowOn: { backgroundColor: colors.dangerSoft },
  radioText: { fontSize: typography.size.md, color: colors.text },
  radioTextOn: { fontWeight: typography.weight.bold, color: colors.danger },
  sheetBody: { fontSize: typography.size.sm, color: colors.textSecondary, marginBottom: spacing.md, lineHeight: typography.size.sm * 1.5 },
  textArea: { minHeight: 80, borderWidth: 1.5, borderColor: colors.border, borderRadius: radius.md, padding: spacing.md, fontSize: typography.size.md, color: colors.text, textAlignVertical: 'top', backgroundColor: colors.gray50 },
});

export default ProblemSheet;
