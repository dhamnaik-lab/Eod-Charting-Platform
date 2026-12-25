import { createIntradayMatchOpener } from '@/features/charts/openIntradayMatch';
import { useChartStore } from '@/store/chartStore';

/** One for the whole app: the last match opened keeps its place on the chart, wherever it was opened from. */
export const showIntradayMatch = createIntradayMatchOpener(useChartStore);
