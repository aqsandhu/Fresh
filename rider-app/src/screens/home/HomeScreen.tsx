import React, { useCallback, useState } from 'react';
import { View, Text, StyleSheet, ScrollView, RefreshControl } from 'react-native';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useAuthStore } from '../../store/authStore';
import { useTaskStore } from '../../store/taskStore';
import { useDutyStore, isLocationLocked } from '../../store/dutyStore';
import { useOnlineStatus } from '../../hooks/useOnlineStatus';
import { useT } from '../../i18n';
import DutyCard from '../../components/DutyCard';
import TaskCard from '../../components/TaskCard';
import UnsentBanner from '../../components/UnsentBanner';
import Button from '../../components/Button';
import { Banner, EmptyState, SectionTitle, StatTile } from '../../components/ui';
import { colors, spacing, typography } from '../../theme';
import { formatCurrency, getInitials, openNavigation } from '../../utils/helpers';
import { navigateToLocationSetup } from '../../navigation/navigationUtils';
import type { RootStackParamList, Task } from '../../types';

type Nav = NativeStackNavigationProp<RootStackParamList>;

const HomeScreen: React.FC = () => {
  const { t } = useT();
  const navigation = useNavigation<Nav>();
  const insets = useSafeAreaInsets();
  const [refreshing, setRefreshing] = useState(false);

  const rider = useAuthStore((s) => s.rider);
  const refreshProfile = useAuthStore((s) => s.refreshProfile);
  const { activeTasks, todayStats, myStats, refreshAll } = useTaskStore();
  const { isOnDuty, lastFix, checkLocation } = useDutyStore();
  const locked = useDutyStore(isLocationLocked);
  const { isOffline } = useOnlineStatus();

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    await Promise.all([refreshAll(), refreshProfile(), checkLocation()]);
    setRefreshing(false);
  }, [refreshAll, refreshProfile, checkLocation]);

  const openTask = (task: Task) => navigation.navigate('TaskDetail', { taskId: task.id });

  const hour = new Date().getHours();
  const greeting = hour < 12 ? t('home.greeting.morning') : hour < 17 ? t('home.greeting.afternoon') : t('home.greeting.evening');
  const nextTask = activeTasks[0] ?? null;
  const otherTasks = activeTasks.slice(1);
  // On the way to a new order only with live location; one he carries already is never blocked.
  const nextLocked = locked && nextTask?.status === 'assigned';

  return (
    <View style={styles.container}>
      {/* Dark header */}
      <View style={[styles.header, { paddingTop: insets.top + spacing.md }]}>
        <View style={styles.headerText}>
          <Text style={styles.greeting}>{greeting}</Text>
          <Text style={styles.name} numberOfLines={2}>
            {rider?.name || t('home.rider')}
          </Text>
        </View>
        <View style={styles.avatar}>
          <Text style={styles.avatarText}>{getInitials(rider?.name || 'R')}</Text>
        </View>
      </View>

      <ScrollView
        contentContainerStyle={styles.content}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.primary} />}
        showsVerticalScrollIndicator={false}
      >
        {isOffline ? <Banner tone="warning" icon="wifi-off" message={t('common.offlineBanner')} style={styles.banner} /> : null}
        <UnsentBanner style={styles.banner} />
        <View style={styles.inset}>
          <DutyCard />
        </View>

        {/* Next task */}
        <View style={styles.section}>
          <SectionTitle
            style={styles.inset}
            title={t('home.nextTask')}
            count={activeTasks.length}
            actionLabel={activeTasks.length > 0 ? t('common.viewAll') : undefined}
            onAction={() => navigation.navigate('MainTabs', { screen: 'Tasks', params: { tab: 'active' } })}
          />
          {nextTask ? (
            <>
              <TaskCard task={nextTask} onPress={openTask} riderPoint={lastFix} />
              <View style={[styles.nextActions, styles.inset]}>
                {nextTask.location ? (
                  <Button
                    title={t('home.navigate')}
                    icon={nextLocked ? 'lock-outline' : 'navigation-variant'}
                    variant={nextLocked ? 'outline' : 'dark'}
                    onPress={() => (nextLocked ? void navigateToLocationSetup() : openNavigation(nextTask.location!, nextTask.address))}
                    style={styles.nextButton}
                  />
                ) : null}
                <Button title={t('home.openTask')} icon="arrow-right" iconPosition="right" onPress={() => openTask(nextTask)} style={styles.nextButton} />
              </View>
            </>
          ) : (
            <EmptyState
              compact
              icon={isOnDuty ? 'timer-sand' : 'power-standby'}
              title={t('home.noActiveTitle')}
              body={isOnDuty ? t('home.noActiveBodyOn') : t('home.noActiveBodyOff')}
              style={styles.empty}
            />
          )}
        </View>

        {/* Today */}
        <View style={styles.section}>
          <SectionTitle title={t('home.today')} style={styles.inset} />
          <View style={[styles.tiles, styles.inset]}>
            <StatTile label={t('home.deliveries')} value={String(todayStats?.totalDeliveries ?? 0)} icon="package-variant-closed-check" tone="primary" />
            <StatTile label={t('home.earned')} value={formatCurrency(todayStats?.totalEarnings ?? 0)} icon="wallet-outline" tone="success" />
            <StatTile
              label={t('home.cashInHand')}
              value={formatCurrency(myStats?.payment.cashInHand ?? 0)}
              icon="cash"
              tone={(myStats?.payment.paymentPending ?? 0) > 0 ? 'warning' : 'neutral'}
              emphasis={(myStats?.payment.paymentPending ?? 0) > 0}
            />
          </View>
        </View>

        {otherTasks.length > 0 ? (
          <View style={styles.section}>
            <SectionTitle title={t('home.activeTasks')} count={otherTasks.length} style={styles.inset} />
            {otherTasks.map((task) => (
              <TaskCard key={task.id} task={task} onPress={openTask} riderPoint={lastFix} compact />
            ))}
          </View>
        ) : null}

        <View style={styles.footerNote}>
          <MaterialCommunityIcons name="shield-check-outline" size={14} color={colors.gray400} />
          <Text style={styles.footerNoteText}>Fresh Bazar Rider</Text>
        </View>
      </ScrollView>
    </View>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.gray900,
    paddingHorizontal: spacing.lg,
    paddingBottom: spacing.lg,
    gap: spacing.md,
  },
  headerText: { flex: 1 },
  greeting: { fontSize: typography.size.sm, color: colors.gray400 },
  name: { fontSize: typography.size.xl, fontWeight: typography.weight.bold, color: colors.white, marginTop: 2 },
  avatar: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarText: { color: colors.white, fontWeight: typography.weight.bold, fontSize: typography.size.md },
  content: { paddingTop: spacing.lg, paddingBottom: spacing.xxl },
  inset: { paddingHorizontal: spacing.lg },
  banner: { marginHorizontal: spacing.lg, marginBottom: spacing.md },
  section: { marginTop: spacing.xl },
  tiles: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  nextActions: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  nextButton: { flexGrow: 1 },
  empty: { marginHorizontal: spacing.lg },
  footerNote: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 4, marginTop: spacing.xxl },
  footerNoteText: { fontSize: typography.size.xs, color: colors.gray400 },
});

export default HomeScreen;
