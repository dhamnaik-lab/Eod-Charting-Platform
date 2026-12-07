import { afterEach, describe, expect, it } from 'vitest';
import { useChartStore } from '@/store/chartStore';

describe('chartStore canonical Adjusted startup defaults', () => {
  const initialState = useChartStore.getState();

  afterEach(() => {
    useChartStore.setState({
      adjustedMode: initialState.adjustedMode,
      includeDividendAdjustments: initialState.includeDividendAdjustments,
      includeRightsAdjustments: initialState.includeRightsAdjustments,
    });
  });

  it('starts in canonical Option A Adjusted mode (Split + Bonus + Demerger + Rights, Dividends OFF)', () => {
    const state = useChartStore.getState();
    expect(state.adjustedMode).toBe(true);
    expect(state.includeRightsAdjustments).toBe(true);
    expect(state.includeDividendAdjustments).toBe(false);
  });

  it('preserves one-click toggle to Raw and back without mutating Dividend or Rights flags', () => {
    const store = useChartStore.getState();
    store.setAdjustedMode(false);
    expect(useChartStore.getState().adjustedMode).toBe(false);
    expect(useChartStore.getState().includeRightsAdjustments).toBe(true);
    expect(useChartStore.getState().includeDividendAdjustments).toBe(false);

    store.setAdjustedMode(true);
    expect(useChartStore.getState().adjustedMode).toBe(true);
    expect(useChartStore.getState().includeRightsAdjustments).toBe(true);
    expect(useChartStore.getState().includeDividendAdjustments).toBe(false);
  });
});
