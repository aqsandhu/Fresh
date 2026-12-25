import { useCallback } from 'react';
import { Alert } from 'react-native';
import { useDutyStore } from '../store/dutyStore';
import { useTaskStore } from '../store/taskStore';
import { navigateToLocationSetup } from '../navigation/navigationUtils';
import { useT } from '../i18n';

/** The on / off duty button, with everything that has to be said on the way. */
export const useDutySwitch = () => {
  const { t } = useT();

  /** True when he is on duty now. */
  const goOn = useCallback(async (): Promise<boolean> => {
    const outcome = await useDutyStore.getState().goOnDuty();
    if (outcome === 'location_needed') navigateToLocationSetup();
    else if (outcome === 'error') Alert.alert(t('common.error'), useDutyStore.getState().error || t('duty.toggleFailed'));
    return outcome === 'ok';
  }, [t]);

  const goOff = useCallback(() => {
    const now = async () => {
      await useDutyStore.getState().goOffDuty();
      if (useDutyStore.getState().error) Alert.alert(t('common.error'), t('duty.toggleFailed'));
    };
    const inHand = useTaskStore.getState().activeTasks.length;
    if (inHand === 0) return void now();
    // Not the logout text: say what happens to the orders in hand.
    Alert.alert(t('duty.goOff'), t('duty.goOffActiveBody', { count: inHand }), [
      { text: t('common.cancel'), style: 'cancel' },
      { text: t('duty.goOff'), style: 'destructive', onPress: () => void now() },
    ]);
  }, [t]);

  return { goOn, goOff };
};
