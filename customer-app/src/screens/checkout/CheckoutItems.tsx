import React from 'react';
import { Image, ScrollView, Text, View } from 'react-native';
import { MaterialIcons } from '@expo/vector-icons';
import { COLORS } from '@utils/constants';
import { formatCurrency, formatProductUnitSuffix } from '@utils/helpers';
import { resolveLineUnitPrice, unitLabelShort, unitPriceCaption } from '@/lib/unitPricing';
import type { useCartStore } from '@store';
import { styles } from './CheckoutScreen.styles';

type CartItems = ReturnType<typeof useCartStore.getState>['items'];

/** The lines of the order summary. */
export const CheckoutItems: React.FC<{ items: CartItems }> = ({ items }) => (
  <ScrollView style={styles.itemsList} nestedScrollEnabled showsVerticalScrollIndicator={false}>
    {items.map((item) => {
      const unit = item.unit || 'full';
      const unitSuffix = unitLabelShort(unit);
      const linePrice = resolveLineUnitPrice(item);
      const caption = unitPriceCaption(unit);
      const imageUri = item.product.images?.[0] || item.product.imageUrl;
      return (
        <View key={`${item.product.id}::${unit}`} style={styles.lineItem}>
          <View style={styles.lineThumb}>
            {imageUri ? (
              <Image source={{ uri: imageUri }} style={styles.lineImage} />
            ) : (
              <MaterialIcons name="shopping-bag" size={20} color={COLORS.gray400} />
            )}
          </View>
          <View style={styles.lineContent}>
            <Text style={styles.lineName} numberOfLines={2}>
              {item.product.name}
              {unitSuffix ? (
                <Text style={styles.lineUnitSuffix}> ({unitSuffix})</Text>
              ) : null}
            </Text>
            <Text style={styles.lineMeta}>
              {item.quantity} x {formatCurrency(linePrice)}
              {unit === 'full' ? (
                <Text style={styles.lineMetaMuted}>
                  {formatProductUnitSuffix(item.product.unit)}
                </Text>
              ) : caption ? (
                <Text style={styles.lineMetaCaption}> {caption}</Text>
              ) : null}
            </Text>
          </View>
          <Text style={styles.linePrice}>{formatCurrency(linePrice * item.quantity)}</Text>
        </View>
      );
    })}
  </ScrollView>
);
