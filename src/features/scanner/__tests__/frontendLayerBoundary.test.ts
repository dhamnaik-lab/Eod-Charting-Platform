import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import * as engineColorUtils from '@/engine/colorUtils';
import * as componentColorUtils from '@/components/common/colorUtils';
import * as featureDatabaseGuard from '@/features/scanner/scanDatabaseGuard';
import * as pluginDatabaseGuard from '@/plugins/scanner/scanDatabaseGuard';
import * as featurePriceBasis from '@/features/scanner/scannerChartPriceBasis';
import * as pluginPriceBasis from '@/plugins/scanner/scannerChartPriceBasis';
import * as featureTimeframe from '@/features/scanner/scannerChartTimeframe';
import * as pluginTimeframe from '@/plugins/scanner/scannerChartTimeframe';
import * as featurePatternMap from '@/features/scanner/scannerPatternMap';
import * as pluginPatternMap from '@/plugins/scanner/scannerPatternMap';
import * as featurePriority from '@/features/scanner/scannerPriority';
import * as pluginPriority from '@/plugins/scanner/scannerPriority';
import * as featureRunConfig from '@/features/scanner/scannerRunConfig';
import * as pluginRunConfig from '@/plugins/scanner/scannerRunConfig';
import * as featureWorkspace from '@/features/scanner/scannerWorkspace';
import * as pluginWorkspace from '@/plugins/scanner/scannerWorkspace';
import * as featureRunner from '@/features/scanner/scannerRunner';
import * as pluginRunner from '@/plugins/scanner/scannerRunner';
import * as featureNativeScannerRun from '@/features/scanner/nativeScannerRun';
import * as pluginNativeScannerRun from '@/plugins/scanner/nativeScannerRun';

const readSource = (relativePath: string): string =>
  readFileSync(resolve(process.cwd(), relativePath), 'utf8');

describe('P0-D2/P0-D3 frontend layer boundary inversions', () => {
  it('owns colorUtils canonically in src/engine without imports and re-exports from components/common', () => {
    expect(readSource('src/engine/colorUtils.ts')).not.toMatch(/^\s*import\s+/m);
    expect(componentColorUtils.parseColor).toBe(engineColorUtils.parseColor);
    expect(componentColorUtils.hexToRgb).toBe(engineColorUtils.hexToRgb);
    expect(componentColorUtils.serializeColor).toBe(engineColorUtils.serializeColor);
    expect(componentColorUtils.TRADING_PALETTE_MATRIX).toBe(engineColorUtils.TRADING_PALETTE_MATRIX);
  });

  it('re-exports the 8 moved scanner orchestration modules identically from src/plugins/scanner', () => {
    expect(pluginDatabaseGuard.createScanDatabaseGuard).toBe(featureDatabaseGuard.createScanDatabaseGuard);
    expect(pluginPriceBasis.resolveScannerOverlayPriceBasis).toBe(featurePriceBasis.resolveScannerOverlayPriceBasis);
    expect(pluginTimeframe.buildScannerTimeframeBars).toBe(featureTimeframe.buildScannerTimeframeBars);
    expect(pluginPatternMap.buildScannerPatternMapEntries).toBe(featurePatternMap.buildScannerPatternMapEntries);
    expect(pluginPriority.filterAndSortScannerDefinitions).toBe(featurePriority.filterAndSortScannerDefinitions);
    expect(pluginRunConfig.resolveScannerTargets).toBe(featureRunConfig.resolveScannerTargets);
    expect(pluginWorkspace.createScannerWorkspaceProfile).toBe(featureWorkspace.createScannerWorkspaceProfile);
    expect(pluginRunner.runCoreEodScannerBatch).toBe(featureRunner.runCoreEodScannerBatch);
    expect(pluginRunner.runCustomFormulaScannerBatch).toBe(featureRunner.runCustomFormulaScannerBatch);
  });

  it('keeps store and core feature modules free of @/plugins/scanner orchestration imports', () => {
    const guardedFiles = [
      'src/store/uiStore.ts',
      'src/features/scanner/types.ts',
      'src/features/chartPatterns/scanService.ts',
      'src/features/app/appSettingsService.ts',
    ];

    for (const file of guardedFiles) {
      expect(readSource(file), `${file} must not import from @/plugins/scanner`).not.toMatch(
        /from\s+['"]@\/plugins\/scanner\//,
      );
    }
  });

  it('re-exports the moved native scanner run adapter identically from src/plugins/scanner', () => {
    expect(pluginNativeScannerRun.runNativeOrTypeScriptScannerBatch).toBe(
      featureNativeScannerRun.runNativeOrTypeScriptScannerBatch,
    );
    expect(pluginNativeScannerRun.describeNativeCapability).toBe(
      featureNativeScannerRun.describeNativeCapability,
    );
    expect(readSource('src/plugins/scanner/nativeScannerRun.ts')).toMatch(
      /^\/\/ Compatibility re-export[\s\S]*export \* from '@\/features\/scanner\/nativeScannerRun';\s*$/,
    );
  });

  it('keeps Chart engine modules free of @/components imports', () => {
    const renderer = readSource('src/engine/Renderer.ts');
    expect(renderer).not.toMatch(/from\s+['"]@\/components\//);
    expect(renderer).toMatch(/import \{ hexToRgb, parseColor \} from '\.\/colorUtils';/);
  });

  it('keeps cross-feature consumers off the plugin boundary for moved scanner modules', () => {
    const guardedFiles = [
      'src/components/Toolbar.tsx',
      'src/components/ChartCanvas.tsx',
      'src/components/ScannerWindow.tsx',
      'src/features/alerts/eodAlerts.ts',
      'src/features/alerts/indicatorAlertContracts.ts',
      'src/features/marketMovers/marketMoversSnapshotService.ts',
    ];
    const movedModules = [
      'nativeScannerRun',
      'scanDatabaseGuard',
      'scannerChartPriceBasis',
      'scannerChartTimeframe',
      'scannerPatternMap',
      'scannerPriority',
      'scannerRunConfig',
      'scannerRunner',
      'scannerWorkspace',
      'types',
    ];
    for (const file of guardedFiles) {
      const source = readSource(file);
      for (const moduleName of movedModules) {
        expect(
          source,
          `${file} must import ${moduleName} from @/features/scanner`,
        ).not.toMatch(new RegExp(`['"]@/plugins/scanner/${moduleName}['"]`));
      }
    }
  });
});
