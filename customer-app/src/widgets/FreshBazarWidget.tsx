import React from 'react';
import { FlexWidget, TextWidget } from 'react-native-android-widget';
import type { AppWidgetConfig } from '@/lib/appWidget';
import { articleAppUrl } from '@/lib/articleLinks';

/**
 * The Android home-screen widget. Content is chosen per city in the admin
 * panel; a tap opens the chosen offer or info page, or just the app.
 */
export function FreshBazarWidget({ config }: { config: AppWidgetConfig }) {
  const tap = config.link
    ? ({ clickAction: 'OPEN_URI', clickActionData: { uri: articleAppUrl(config.link.slug) } } as const)
    : ({ clickAction: 'OPEN_APP' } as const);
  return (
    <FlexWidget
      {...tap}
      accessibilityLabel={[config.title, config.messageUr, config.message].filter(Boolean).join('. ')}
      style={{
        height: 'match_parent',
        width: 'match_parent',
        flexDirection: 'column',
        backgroundColor: '#15803d',
        borderRadius: 24,
        padding: 14,
      }}
    >
      <FlexWidget style={{ flexDirection: 'row', alignItems: 'center' }}>
        <TextWidget text="🥬" style={{ fontSize: 16 }} />
        <TextWidget
          text={config.title}
          maxLines={1}
          truncate="END"
          style={{ fontSize: 15, fontWeight: 'bold', color: '#ffffff', marginLeft: 6 }}
        />
      </FlexWidget>
      {config.messageUr ? (
        <TextWidget
          text={config.messageUr}
          maxLines={config.message ? 1 : 2}
          truncate="END"
          style={{ fontSize: 13, color: '#ffffff', marginTop: 6, width: 'match_parent', textAlign: 'right' }}
        />
      ) : null}
      {config.message ? (
        <TextWidget
          text={config.message}
          maxLines={config.messageUr ? 1 : 2}
          truncate="END"
          style={{ fontSize: 12, color: '#dcfce7', marginTop: 4 }}
        />
      ) : null}
      <FlexWidget
        style={{
          marginTop: 8,
          backgroundColor: '#ffffff',
          borderRadius: 999,
          paddingHorizontal: 12,
          paddingVertical: 5,
        }}
      >
        <TextWidget
          text={config.buttonText || (config.link ? 'تفصیل دیکھیں' : 'Shop Now')}
          maxLines={1}
          style={{ fontSize: 11, fontWeight: 'bold', color: '#15803d' }}
        />
      </FlexWidget>
    </FlexWidget>
  );
}
