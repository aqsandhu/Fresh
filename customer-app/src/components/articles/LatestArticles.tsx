import React from 'react';
import { ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { useQuery } from '@tanstack/react-query';
import { useCityContext } from '@/context/CityContext';
import { articlesService } from '@services/articles.service';
import { COLORS, SPACING } from '@utils/constants';
import { ArticleCard } from './ArticleCard';

/** Home strip with the newest offers and posts. Nothing is drawn until the office has published one. */
export const LatestArticles: React.FC<{ onOpen: (slug: string) => void; onSeeAll: () => void }> = ({ onOpen, onSeeAll }) => {
  const { selectedCityId } = useCityContext();
  const { data } = useQuery({
    queryKey: ['articles', selectedCityId, 'latest'],
    queryFn: () => articlesService.list({ limit: 5 }),
    enabled: !!selectedCityId,
  });
  if (!data?.items.length) return null;
  return (
    <View style={styles.section}>
      <View style={styles.head}>
        <Text style={styles.title} accessibilityRole="header">Info &amp; Blog</Text>
        <TouchableOpacity onPress={onSeeAll} accessibilityRole="button" hitSlop={8}>
          <Text style={styles.all}>See all</Text>
        </TouchableOpacity>
      </View>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.row}>
        {data.items.map((a) => <ArticleCard key={a.id} article={a} compact onPress={() => onOpen(a.slug)} />)}
      </ScrollView>
    </View>
  );
};

const styles = StyleSheet.create({
  section: { paddingVertical: SPACING.md },
  head: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: SPACING.md, marginBottom: SPACING.sm },
  title: { fontSize: 20, fontWeight: '700', color: COLORS.gray900 },
  all: { fontSize: 14, fontWeight: '600', color: COLORS.primary700 },
  row: { paddingHorizontal: SPACING.md, gap: SPACING.md },
});
