/**
 * Gann Price-Time Analysis: built into the app, not a plugin.
 *
 * ChartCanvas draws the overlay through the engine's own Gann callback. Its
 * switch is in Settings > General > Built-In Analysis Features. The choice is
 * saved in `settings.pluginEnabled` under the id below, as it always was, so a
 * profile saved earlier keeps it.
 */

import type { PluginEnabledMap } from '@/plugins/types';

export const GANN_PRICE_TIME_FEATURE_ID = 'gann-price-time';

/** Off until the user switches it on. */
export function isGannPriceTimeEnabled(enabledMap: PluginEnabledMap | null | undefined): boolean {
  return enabledMap?.[GANN_PRICE_TIME_FEATURE_ID] === true;
}
