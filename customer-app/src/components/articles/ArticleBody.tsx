import React, { useState } from 'react';
import { Linking, StyleSheet, Text, View } from 'react-native';
import { parseArticleBody, type ArticleInline } from '@freshbazar/shared-types';
import { SmartImage } from '@components/common/SmartImage';
import { BORDER_RADIUS, COLORS, SPACING } from '@utils/constants';
import { slugFromHref, WEBSITE_URL } from '@/lib/articleLinks';

/** A picture in its own proportions, once they are known. */
export const ArticleImage: React.FC<{ uri: string; label?: string }> = ({ uri, label }) => {
  const [ratio, setRatio] = useState(16 / 9);
  return (
    <SmartImage
      uri={uri}
      fallback={null}
      accessibilityLabel={label || undefined}
      accessible={Boolean(label)}
      resizeMode="cover"
      style={[styles.image, { aspectRatio: ratio }]}
      onLoad={(e) => {
        const { width, height } = e.nativeEvent.source ?? {};
        if (width > 0 && height > 0) setRatio(width / height);
      }}
    />
  );
};

/** The typed text of a post as native text, lists and pictures — the same rules as the website. */
export const ArticleBody: React.FC<{ body: string; language: 'ur' | 'en'; onOpenArticle: (slug: string) => void }> = ({
  body,
  language,
  onOpenArticle,
}) => {
  const dir = language === 'ur' ? styles.ur : styles.en;
  const open = (href: string) => {
    const slug = slugFromHref(href);
    if (slug) onOpenArticle(slug);
    else Linking.openURL(href.startsWith('/') ? `${WEBSITE_URL}${href}` : href).catch(() => {});
  };
  const inline = (content: ArticleInline[]) =>
    content.map((p, i) =>
      p.type === 'link' ? (
        <Text key={i} style={styles.link} accessibilityRole="link" onPress={() => open(p.href)}>
          {p.text}
        </Text>
      ) : (
        <Text key={i} style={p.bold ? styles.bold : undefined}>{p.text}</Text>
      )
    );

  return (
    <View style={styles.body}>
      {parseArticleBody(body).map((block, i) => {
        switch (block.type) {
          case 'heading':
            return (
              <Text key={i} accessibilityRole="header" style={[styles.text, dir, block.level === 2 ? styles.h2 : styles.h3]}>
                {inline(block.content)}
              </Text>
            );
          case 'list':
            return (
              <View key={i} style={styles.list}>
                {block.items.map((item, j) => (
                  <View key={j} style={[styles.item, language === 'ur' && styles.itemUr]}>
                    <Text style={[styles.text, dir]}>{block.ordered ? `${block.start + j}.` : '•'}</Text>
                    <Text style={[styles.text, dir, styles.grow]}>{inline(item)}</Text>
                  </View>
                ))}
              </View>
            );
          case 'image':
            return (
              <View key={i}>
                <ArticleImage uri={block.url} label={block.caption} />
                {block.caption ? <Text style={styles.caption}>{block.caption}</Text> : null}
              </View>
            );
          default:
            return <Text key={i} selectable style={[styles.text, dir]}>{inline(block.content)}</Text>;
        }
      })}
    </View>
  );
};

const styles = StyleSheet.create({
  body: { gap: SPACING.md },
  text: { fontSize: 16, color: COLORS.gray800 },
  ur: { writingDirection: 'rtl', textAlign: 'right', lineHeight: 32 },
  en: { writingDirection: 'ltr', textAlign: 'left', lineHeight: 25 },
  h2: { fontSize: 21, lineHeight: 38, fontWeight: '700', color: COLORS.gray900 },
  h3: { fontSize: 18, lineHeight: 34, fontWeight: '600', color: COLORS.gray900 },
  bold: { fontWeight: '700' },
  link: { color: COLORS.primary700, textDecorationLine: 'underline' },
  list: { gap: SPACING.xs },
  item: { flexDirection: 'row', gap: SPACING.sm },
  itemUr: { flexDirection: 'row-reverse' },
  grow: { flex: 1 },
  image: { width: '100%', borderRadius: BORDER_RADIUS.lg, backgroundColor: COLORS.gray100 },
  caption: { marginTop: SPACING.xs, textAlign: 'center', fontSize: 13, color: COLORS.gray500 },
});
