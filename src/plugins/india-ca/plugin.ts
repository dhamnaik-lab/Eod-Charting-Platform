import { lazy } from 'react';
import { getDesktopApi } from '@/platform';
import type { RegisteredPlugin } from '@/plugins/types';
import { useUiStore } from '@/store/uiStore';
import { useWindowStore } from '@/store/windowStore';
import { BUILT_IN_INDIA_EXCHANGE_PROFILES } from './exchangeProfiles';

const PLUGIN_ID = 'india-ca';
const WINDOW_ID = 'corporate-actions';
const TITLE = 'Corporate Actions / Identity';

const CorporateActionHostDialog = lazy(async () => ({
  default: (await import('./components/CorporateActionHostDialog')).CorporateActionHostDialog,
}));

export const indiaCaPlugin: RegisteredPlugin = {
  defaultEnabled: true,
  externalLoadingSupported: false,
  manifest: {
    id: PLUGIN_ID,
    name: 'India Corporate Actions & Identity',
    version: '0.1.0',
    status: 'bundled',
    type: 'data-import',
    capabilities: ['corporate-actions', 'identity-recovery', 'official-sources'],
    description: 'Review exchange corporate actions and reconcile NSE and BSE instrument identity.',
  },
  lifecycle: {
    async init(context) {
      const api = getDesktopApi();
      if (!api?.getRuntimeCapabilities) throw new Error('Desktop capabilities unavailable.');
      const capabilities = await api.getRuntimeCapabilities();
      if (!capabilities.plugins.some((plugin) => plugin.id === PLUGIN_ID)
        || capabilities.degradedPlugins.includes(PLUGIN_ID)) {
        throw new Error(`Backend provider ${PLUGIN_ID} is unavailable or degraded.`);
      }

      const open = () => useUiStore.getState().openPluginWindow(WINDOW_ID);
      context.registerWindow({ id: WINDOW_ID, title: TITLE, component: CorporateActionHostDialog });
      context.registerMenuContribution({
        id: 'open_corporate_action', label: TITLE, parentMenu: 'Database',
        commandEvent: 'menu:openCorporateAction', onTrigger: open,
      });
      context.registerCommandPaletteItems([{ id: WINDOW_ID, name: TITLE, category: 'Data', icon: '🏢', action: open }]);
      for (const profile of Object.values(BUILT_IN_INDIA_EXCHANGE_PROFILES)) {
        context.registerExchangeProfile(profile);
      }
      context.registerCleanup(() => {
        useUiStore.getState().closePluginWindow(WINDOW_ID);
        useWindowStore.getState().closeWindow(WINDOW_ID);
      });
    },
  },
};
