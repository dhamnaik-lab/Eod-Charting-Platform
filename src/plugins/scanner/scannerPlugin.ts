import type { ScannerDefinition } from '@/plugins/scanner/types';
import { coreOhlcvScannerDefinitions } from '@/plugins/scanner/coreOhlcvScanners';
import { dailyMarketScannerDefinitions } from '@/plugins/scanner/dailyMarketScanners';
import { signalScannerDefinitions } from '@/plugins/scanner/signalScanners';
import { pluginHost } from '@/plugins/hostRuntime';

/**
 * The Core EOD Scanner is built into the app and always on. It is not a plugin.
 * The id stays reserved, so that no outside package can take it.
 */
export const CORE_EOD_SCANNER_FEATURE_ID = 'core-eod-scanner';

export function listExternalScannerDefinitions(): ScannerDefinition[] {
  return pluginHost
    .listRegisteredScanners()
    .filter((s) => !pluginHost.isReservedScannerId(s.id))
    .map((s) => ({
      id: s.id,
      name: s.name,
      categoryId: 'external_plugins',
      categoryName: s.categoryName || 'External Plugins',
      priority: s.priority ?? 2,
      scannerType: 'pattern',
      description: s.description || 'External plugin scanner.',
      logicText: s.description || 'External plugin evaluation.',
      requiredData: ['ohlcv'],
      suggestedOutputColumns: [],
      implementationStatus: 'ready_for_engine',
    }));
}

export function listCoreScannerDefinitions(): ScannerDefinition[] {
  return [
    ...dailyMarketScannerDefinitions,
    ...coreOhlcvScannerDefinitions,
    ...signalScannerDefinitions,
    ...listExternalScannerDefinitions(),
  ];
}
