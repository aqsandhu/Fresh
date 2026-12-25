import React from 'react';
import type { WidgetTaskHandlerProps } from 'react-native-android-widget';
import { FreshBazarWidget } from './FreshBazarWidget';
import { getCachedWidgetConfig, loadWidgetConfig, markWidgetPlaced } from '@/lib/appWidget';

/**
 * Called by Android whenever a Fresh Bazar widget needs (re)drawing, also
 * while the app is closed. The periodic update asks the server (at most every
 * few hours), so a new offer appears, and an ended one goes, without the
 * customer opening the app.
 */
export async function widgetTaskHandler(props: WidgetTaskHandlerProps) {
  const draw = async (load: () => ReturnType<typeof getCachedWidgetConfig>) =>
    props.renderWidget(<FreshBazarWidget config={await load()} />);
  switch (props.widgetAction) {
    case 'WIDGET_ADDED':
      await draw(getCachedWidgetConfig); // something at once, then the newest
      await markWidgetPlaced();
      await draw(loadWidgetConfig);
      break;
    case 'WIDGET_UPDATE':
      await draw(loadWidgetConfig);
      break;
    case 'WIDGET_RESIZED':
      await draw(getCachedWidgetConfig);
      break;
    default:
      break;
  }
}
