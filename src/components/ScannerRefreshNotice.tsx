import React, { useEffect, useState } from 'react';
import { getDesktopApi } from '@/platform';
import type { AdjustedEodRefreshEvent } from '@/types/desktop';

/**
 * One line while the adjusted prices are refreshed after a daily update. A scan does not have to
 * wait: it calculates the prices that are not refreshed yet. The refresh reports every half
 * second, so a window opened midway picks it up.
 */
export function ScannerRefreshNotice() {
  const [refresh, setRefresh] = useState<AdjustedEodRefreshEvent | null>(null);
  useEffect(() => getDesktopApi()?.onAdjustedEodRefresh?.(setRefresh), []);
  const text = describeRunningRefresh(refresh);
  return text ? <div style={noticeStyle} data-testid="scanner-refresh-notice">{text}</div> : null;
}

export function describeRunningRefresh(refresh: AdjustedEodRefreshEvent | null): string {
  if (refresh?.state !== 'running') return '';
  const count = refresh.total > 0
    ? ` (${refresh.processed.toLocaleString('en-IN')} of ${refresh.total.toLocaleString('en-IN')})`
    : '';
  return `Adjusted prices are being refreshed${count}. You can scan now: prices that are not refreshed yet are calculated from the raw files.`;
}

const noticeStyle: React.CSSProperties = {
  flexShrink: 0,
  color: 'var(--text-dim)',
  fontSize: 12,
};
