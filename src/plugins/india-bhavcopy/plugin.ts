import { lazy } from 'react';
import { registerWatchlistImportService } from '@/features/watchlists/watchlistImportService';
import { getDesktopApi } from '@/platform';
import type { RegisteredPlugin } from '@/plugins/types';
import { useUiStore } from '@/store/uiStore';
import { applyDownloadProgress } from './bhavcopy/downloadRunState';
import { useWindowStore } from '@/store/windowStore';

const PLUGIN_ID = 'india-bhavcopy';
const DOWNLOAD_WINDOW = 'bhavcopy-download';
const WATCHLIST_WINDOW = 'official-watchlist-import';

const BhavcopyDownloadWindow = lazy(async () => ({
  default: (await import('./components/BhavcopyDownloadWindow')).BhavcopyDownloadWindow,
}));
const OfficialWatchlistImportDialog = lazy(async () => ({
  default: (await import('./components/OfficialWatchlistImportDialog')).OfficialWatchlistImportDialog,
}));
const NiftyHistoryReview = lazy(async () => ({
  default: (await import('./components/NiftyHistoryReview')).NiftyHistoryReview,
}));

export const indiaBhavcopyPlugin: RegisteredPlugin = {
  defaultEnabled: true,
  externalLoadingSupported: false,
  manifest: {
    id: PLUGIN_ID,
    name: 'India Bhavcopy & Exchange Feeds',
    version: '0.1.0',
    status: 'bundled',
    type: 'data-import',
    capabilities: ['bhavcopy', 'market-holidays', 'nifty-history-review', 'official-watchlists'],
    description: 'NSE and BSE end-of-day downloads, exchange calendars, NIFTY history review, and official watchlists.',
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

      const [{ useBhavcopyStore }, { listOfficialWatchlistSources, loadOfficialWatchlistGroups }, { useChartStore }] =
        await Promise.all([
          import('./bhavcopyStore'),
          import('./watchlists/officialWatchlistProviders'),
          import('@/store/chartStore'),
        ]);
      const openDownloads = () => useUiStore.getState().openPluginWindow(DOWNLOAD_WINDOW);
      const openWatchlists = () => useUiStore.getState().openPluginWindow(WATCHLIST_WINDOW, 'nse-sectors');

      context.registerWindow({ id: DOWNLOAD_WINDOW, title: 'Bhavcopy downloads', component: BhavcopyDownloadWindow });
      context.registerWindow({ id: WATCHLIST_WINDOW, title: 'Official watchlist import', component: OfficialWatchlistImportDialog });
      context.registerPanel({ id: 'reviewed-nifty-history', title: 'Reviewed NIFTY history', location: 'import-review', component: NiftyHistoryReview });
      context.registerMenuContribution({
        id: 'india_bhavcopy_download', label: 'Download Bhavcopy', parentMenu: 'File',
        commandEvent: 'menu:openBhavcopyWindow', onTrigger: openDownloads,
      });
      context.registerMenuContribution({
        id: 'india_bhavcopy_watchlists', label: 'Import Watchlist Groups', parentMenu: 'Watchlist',
        commandEvent: 'menu:openOfficialWatchlistImport', onTrigger: openWatchlists,
      });
      context.registerCommandPaletteItems([
        { id: DOWNLOAD_WINDOW, name: 'Download Bhavcopy...', category: 'Data', icon: '📥', action: openDownloads },
        { id: WATCHLIST_WINDOW, name: 'Official Watchlist Import...', category: 'Watchlist', icon: '📋', action: openWatchlists },
      ]);
      for (const source of listOfficialWatchlistSources()) {
        context.registerWatchlistProvider({
          ...source,
          loadGroups: (groupIds) => loadOfficialWatchlistGroups(source.id, groupIds),
        });
      }
      context.registerCleanup(registerWatchlistImportService(async () =>
        (await import('./watchlists/officialWatchlistImportService')).officialWatchlistImportService));

      const unsubscribe = useBhavcopyStore.getState().initGlobalListeners((progress, message) => {
        const chart = useChartStore.getState();
        chart.setDownloadProgress(applyDownloadProgress(chart.downloadProgress, progress, message));
      });
      context.registerCleanup(() => {
        const store = useBhavcopyStore.getState();
        if (store.activeBatch) void store.requestBatchStop(api.cancelBhavcopyBatch);
        unsubscribe();
        for (const id of [DOWNLOAD_WINDOW, WATCHLIST_WINDOW]) {
          useUiStore.getState().closePluginWindow(id);
          useWindowStore.getState().closeWindow(id);
        }
      });
    },
  },
};
