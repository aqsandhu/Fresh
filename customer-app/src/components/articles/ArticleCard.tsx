import React from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { ARTICLE_KIND_LABELS, articleDate, type ApiArticleCard } from '@freshbazar/shared-types';
import { SmartImage } from '@components/common/SmartImage';
import { BORDER_RADIUS, COLORS, SPACING } from '@utils/constants';

/** One post in a list; `compact` is the card of the home strip. */
export const ArticleCard: React.FC<{ article: ApiArticleCard; compact?: boolean; onPress: () => void }> = ({ article, compact, onPress }) => {
  const ur = article.language === 'ur';
  const dir = ur ? styles.ur : styles.en;
  const when = article.offer_ends_on
    ? `${ur ? 'آخری دن:' : 'Until'} ${articleDate(article.offer_ends_on, article.language)}`
    : articleDate(article.published_at, article.language);
  return (
    <TouchableOpacity style={[styles.card, compact && styles.compact]} onPress={onPress} activeOpacity={0.8} accessibilityRole="button" accessibilityLabel={article.title}>
      <SmartImage uri={article.cover_url} fallback={null} resizeMode="cover" style={[styles.cover, compact && styles.coverCompact]} />
      <View style={styles.inner}>
        <Text style={[styles.meta, dir]}>{ARTICLE_KIND_LABELS[article.kind][article.language]} · {when}</Text>
        <Text style={[styles.title, dir]} numberOfLines={2}>{article.title}</Text>
        {article.excerpt && !compact ? <Text style={[styles.excerpt, dir]} numberOfLines={3}>{article.excerpt}</Text> : null}
      </View>
    </TouchableOpacity>
  );
};

const styles = StyleSheet.create({
  card: { backgroundColor: COLORS.white, borderRadius: BORDER_RADIUS.lg, overflow: 'hidden', marginBottom: SPACING.md, borderWidth: 1, borderColor: COLORS.gray200 },
  compact: { width: 240, marginBottom: 0 },
  cover: { width: '100%', height: 170, backgroundColor: COLORS.gray100 },
  coverCompact: { height: 110 },
  inner: { padding: SPACING.md, gap: SPACING.xs },
  meta: { fontSize: 12, fontWeight: '600', color: COLORS.primary700 },
  title: { fontSize: 17, lineHeight: 30, fontWeight: '700', color: COLORS.gray900 },
  excerpt: { fontSize: 14, lineHeight: 25, color: COLORS.gray600 },
  ur: { writingDirection: 'rtl', textAlign: 'right' },
  en: { writingDirection: 'ltr', textAlign: 'left' },
});
