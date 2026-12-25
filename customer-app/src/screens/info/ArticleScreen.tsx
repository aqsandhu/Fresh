import React from 'react';
import { ActivityIndicator, ScrollView, Share, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { RouteProp, useNavigation, useRoute } from '@react-navigation/native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useQuery } from '@tanstack/react-query';
import { MaterialIcons } from '@expo/vector-icons';
import { ARTICLE_KIND_LABELS, articleDate } from '@freshbazar/shared-types';
import { ProfileStackParamList } from '@app-types';
import { articlesService } from '@services/articles.service';
import { ArticleBody, ArticleImage } from '@components/articles/ArticleBody';
import { articleWebUrl } from '@/lib/articleLinks';
import { useTabBarMetrics } from '@/lib/tabBarMetrics';
import { BORDER_RADIUS, COLORS, SPACING } from '@utils/constants';

/** One offer, info page or blog post (website: /blog/<slug>). The home-screen widget opens this too. */
export const ArticleScreen: React.FC = () => {
  const navigation = useNavigation<NativeStackNavigationProp<ProfileStackParamList>>();
  const { slug } = useRoute<RouteProp<ProfileStackParamList, 'Article'>>().params;
  const { inset } = useTabBarMetrics();
  const { data: article, isLoading, isError, refetch } = useQuery({
    queryKey: ['article', slug],
    queryFn: () => articlesService.get(slug),
  });
  const ur = article?.language === 'ur';
  const dir = ur ? styles.ur : styles.en;

  return (
    <SafeAreaView style={styles.container} edges={['top']}>
      <View style={styles.header}>
        <TouchableOpacity
          onPress={() => (navigation.canGoBack() ? navigation.goBack() : navigation.navigate('Articles'))}
          accessibilityRole="button"
          accessibilityLabel="Back"
          hitSlop={8}
        >
          <MaterialIcons name="arrow-back" size={24} color={COLORS.gray700} />
        </TouchableOpacity>
        <Text style={styles.headerTitle} numberOfLines={1}>
          {article ? ARTICLE_KIND_LABELS[article.kind][article.language] : 'Info & Blog'}
        </Text>
        {article ? (
          <TouchableOpacity
            onPress={() => Share.share({ message: `${article.title}\n${articleWebUrl(article.slug)}` }).catch(() => {})}
            accessibilityRole="button"
            accessibilityLabel="Share"
            hitSlop={8}
          >
            <MaterialIcons name="share" size={22} color={COLORS.gray700} />
          </TouchableOpacity>
        ) : <View style={{ width: 24 }} />}
      </View>

      {isLoading ? (
        <ActivityIndicator style={styles.state} color={COLORS.primary} />
      ) : isError || !article ? (
        <View style={styles.state}>
          <Text style={styles.stateText}>
            {isError ? 'This could not be loaded. Please check your internet.' : 'یہ صفحہ اب دستیاب نہیں ہے۔\nThis page is no longer available.'}
          </Text>
          <TouchableOpacity style={styles.button} onPress={() => (isError ? refetch() : navigation.navigate('Articles'))} accessibilityRole="button">
            <Text style={styles.buttonText}>{isError ? 'Try again' : 'See all posts'}</Text>
          </TouchableOpacity>
        </View>
      ) : (
        <ScrollView contentContainerStyle={[styles.content, { paddingBottom: inset + SPACING.xl }]}>
          <Text style={[styles.title, dir]} accessibilityRole="header">{article.title}</Text>
          <Text style={[styles.date, dir]}>{articleDate(article.published_at, article.language)}{article.city_name ? ` · ${article.city_name}` : ''}</Text>
          {article.offer_ends_on ? (
            <Text style={[styles.offer, dir, article.offer_ended && styles.offerEnded]}>
              {article.offer_ended
                ? ur ? 'یہ آفر ختم ہو چکی ہے۔' : 'This offer has ended.'
                : `${ur ? 'آخری دن:' : 'Last day:'} ${articleDate(article.offer_ends_on, article.language)}`}
            </Text>
          ) : null}
          {article.cover_url ? <ArticleImage uri={article.cover_url} /> : null}
          <ArticleBody body={article.body} language={article.language} onOpenArticle={(s) => navigation.push('Article', { slug: s })} />
        </ScrollView>
      )}
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: COLORS.white },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: SPACING.md, paddingVertical: SPACING.sm, borderBottomWidth: 1, borderBottomColor: COLORS.gray200 },
  headerTitle: { flex: 1, textAlign: 'center', fontSize: 16, fontWeight: '600', color: COLORS.gray900 },
  content: { padding: SPACING.md, gap: SPACING.md },
  title: { fontSize: 24, lineHeight: 42, fontWeight: '700', color: COLORS.gray900 },
  date: { fontSize: 13, color: COLORS.gray500 },
  offer: { overflow: 'hidden', borderRadius: BORDER_RADIUS.md, backgroundColor: '#fef3c7', color: '#78350f', fontSize: 15, fontWeight: '700', lineHeight: 26, paddingHorizontal: SPACING.md, paddingVertical: SPACING.sm },
  offerEnded: { backgroundColor: COLORS.gray200, color: COLORS.gray700 },
  ur: { writingDirection: 'rtl', textAlign: 'right' },
  en: { writingDirection: 'ltr', textAlign: 'left' },
  state: { flex: 1, padding: SPACING.xl, alignItems: 'center', justifyContent: 'center', gap: SPACING.md },
  stateText: { fontSize: 15, lineHeight: 26, color: COLORS.gray600, textAlign: 'center' },
  button: { backgroundColor: COLORS.primary, borderRadius: BORDER_RADIUS.md, paddingHorizontal: SPACING.lg, paddingVertical: 10 },
  buttonText: { color: COLORS.white, fontWeight: '600' },
});

export default ArticleScreen;
