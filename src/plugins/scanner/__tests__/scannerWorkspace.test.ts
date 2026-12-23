import { describe, expect, it } from 'vitest';
import {
  normalizeScannerWorkspaceConfig,
  type ScannerWorkspaceConfig,
} from '../scannerWorkspace';

const DEFAULT_CONFIG: ScannerWorkspaceConfig = {
  exchange: 'NSE',
  universeSource: 'active-chart',
  selectedWatchlistIds: [],
  selectedScannerIds: [],
  lookbackBars: 800,
  searchMode: 'latest',
  maxSymbols: 100,
  executionMode: 'responsive',
  familyFilter: 'all',
  directionFilter: 'all',
  minScore: 0,
  recentOnly: true,
  activeSection: 'run',
  resultView: 'values',
  priorityFilter: 'all',
  prioritySort: 'category',
};

describe('scannerWorkspace normalization', () => {
  it('preserves activeSection: market-movers during normalization', () => {
    const raw = {
      activeSection: 'market-movers',
      exchange: 'NSE',
    };

    const normalized = normalizeScannerWorkspaceConfig(raw, DEFAULT_CONFIG);
    expect(normalized.activeSection).toBe('market-movers');
    expect(normalizeScannerWorkspaceConfig({ activeSection: 'warnings' }, DEFAULT_CONFIG).activeSection).toBe('warnings');
  });

  it('reverts invalid activeSection to default', () => {
    const raw = {
      activeSection: 'invalid-section-name',
    };

    const normalized = normalizeScannerWorkspaceConfig(raw, DEFAULT_CONFIG);
    expect(normalized.activeSection).toBe('run');
  });

  it('decouples searchMode from lookbackBars while migrating legacy All-history workspaces (ACP-02C)', () => {
    // Bounded lookback + Historical search mode persists cleanly
    expect(
      normalizeScannerWorkspaceConfig({ lookbackBars: 800, searchMode: 'historical' }, DEFAULT_CONFIG),
    ).toMatchObject({ lookbackBars: 800, searchMode: 'historical' });

    // All history + Latest-only search mode persists cleanly
    expect(
      normalizeScannerWorkspaceConfig({ lookbackBars: null, searchMode: 'latest' }, DEFAULT_CONFIG),
    ).toMatchObject({ lookbackBars: null, searchMode: 'latest' });

    // Legacy workspace without searchMode and lookbackBars === null migrates to historical
    expect(
      normalizeScannerWorkspaceConfig({ lookbackBars: null }, DEFAULT_CONFIG),
    ).toMatchObject({ lookbackBars: null, searchMode: 'historical' });

    // Legacy workspace without searchMode and bounded lookbackBars defaults to latest
    expect(
      normalizeScannerWorkspaceConfig({ lookbackBars: 250 }, DEFAULT_CONFIG),
    ).toMatchObject({ lookbackBars: 250, searchMode: 'latest' });

    // Invalid searchMode falls back to default
    expect(
      normalizeScannerWorkspaceConfig({ lookbackBars: 250, searchMode: 'invalid' }, DEFAULT_CONFIG),
    ).toMatchObject({ lookbackBars: 250, searchMode: 'latest' });
  });
});
