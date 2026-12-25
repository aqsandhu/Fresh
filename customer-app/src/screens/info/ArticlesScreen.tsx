import React, { useState } from 'react';
import { ActivityIndicator, FlatList, RefreshControl, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useNavigation } from '@react-navigation/native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useInfiniteQuery } from '@tanstack/react-query';
import { MaterialIcons } from '@expo/vector-icons';
import { ARTICLE_KIND_LABELS, type ArticleKind } from '@freshbazar/shared-types';
import { ProfileStackParamList } from '@app-types';
import { useCityContext } from '@/context/CityContext';
import { articlesService } from '@services/articles.service';
import { ArticleCard } from '@components/articles/ArticleCard';
import { useTabBarMetrics } from '@/lib/tabBarMetrics';
import { BORDER_RADIUS, COLORS, SPACING } from '@utils/constants';

const FILTERS: (ArticleKind | undefined)[] = [undefined, 'offer', 'info', 'blog'];

/** Offers, information and blog posts of the customer's city (website: /blog). */
export const ArticlesScreen: React.FC = () => {
  const navigation = useNavigation<NativeStackNavigationProp<ProfileStackParamList>>();
  const { selectedCityId } = useCityContext();
  const { inset } = useTabBarMetrics();
  const [kind, setKind] = useState<ArticleKind | undefined>(undefined);
  const { data, isLoading, isError, refetch, isRefetching, fetchNextPage, hasNextPage, isFetchingNextPage } = useInfiniteQuery({
    queryKey: ['articles', selectedCityId, 'list', kind],
    initialPageParam: 1,
    queryFn: ({ pageParam }) => articlesService.list({ kind, page: pageParam }),
    getNextPageParam: (last) => (last.page < last.totalPages ? last.page + 1 : undefined),
  });
  const items = data?.pages.flatMap((p) => p.items) ?? [];

  return (
    <SafeAreaView style={styles.container} edges={['top']}>
      <View style={styles.header}>
        <TouchableOpacity onPress={() => navigation.goBack()} accessibilityRole="button" accessibilityLabel="Back" hitSlop={8}>
          <MaterialIcons name="arrow-back" size={24} color={COLORS.gray700} />
        </TouchableOpacity>
        <Text style={styles.headerTitle}>Info &amp; Blog</Text>
        <View style={{ width: 24 }} />
      </View>
      <View style={styles.filters}>
        {FILTERS.map((f) => (
          <TouchableOpacity
            key={f ?? 'all'}
            onPress={() => setKind(f)}
            accessibilityRole="button"
            accessibilityState={{ selected: kind === f }}
            style={[styles.chip, kind === f && styles.chipOn]}
          >
            <Text style={[styles.chipText, kind === f && styles.chipTextOn]}>{f ? ARTICLE_KIND_LABELS[f].en : 'All'}</Text>
          </TouchableOpacity>
        ))}
      </View>
      <FlatList
        data={items}
        keyExtractor={(a) => a.id}
        renderItem={({ item }) => <ArticleCard article={item} onPress={() => navigation.navigate('Article', { slug: item.slug })} />}
        contentContainerStyle={[styles.list, { paddingBottom: inset + SPACING.lg }]}
        refreshControl={<RefreshControl refreshing={isRefetching && !isFetchingNextPage} onRefresh={() => refetch()} />}
        onEndReached={() => { if (hasNextPage && !isFetchingNextPage) fetchNextPage(); }}
        ListFooterComponent={isFetchingNextPage ? <ActivityIndicator color={COLORS.primary} /> : null}
        ListEmptyComponent={
          isLoading ? (
            <ActivityIndicator style={styles.state} color={COLORS.primary} />
          ) : isError ? (
            <View style={styles.state}>
              <Text style={styles.stateText}>This could not be loaded. Please check your internet.</Text>
              <TouchableOpacity style={styles.button} onPress={() => refetch()} accessibilityRole="button">
                <Text style={styles.buttonText}>Try again</Text>
              </TouchableOpacity>
            </View>
          ) : (
            <View style={styles.state}><Text style={styles.stateText}>Nothing here yet.</Text></View>
          )
        }
      />
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: COLORS.gray50 },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: SPACING.md, paddingVertical: SPACING.sm, backgroundColor: COLORS.white, borderBottomWidth: 1, borderBottomColor: COLORS.gray200 },
  headerTitle: { fontSize: 16, fontWeight: '600', color: COLORS.gray900 },
  filters: { flexDirection: 'row', gap: SPACING.sm, padding: SPACING.md, paddingBottom: 0 },
  chip: { paddingHorizontal: 12, paddingVertical: 7, borderRadius: BORDER_RADIUS.full, borderWidth: 1, borderColor: COLORS.gray300, backgroundColor: COLORS.white },
  chipOn: { backgroundColor: COLORS.primary, borderColor: COLORS.primary },
  chipText: { fontSize: 13, fontWeight: '600', color: COLORS.gray700 },
  chipTextOn: { color: COLORS.white },
  list: { padding: SPACING.md },
  state: { paddingVertical: SPACING.xxl, alignItems: 'center', gap: SPACING.md },
  stateText: { fontSize: 15, color: COLORS.gray600, textAlign: 'center' },
  button: { backgroundColor: COLORS.primary, borderRadius: BORDER_RADIUS.md, paddingHorizontal: SPACING.lg, paddingVertical: 10 },
  buttonText: { color: COLORS.white, fontWeight: '600' },
});

export default ArticlesScreen;
