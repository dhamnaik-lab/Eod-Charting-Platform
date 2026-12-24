/** What "Adj" adjusts for now. Rights and dividends follow their own chart settings. */
export function adjustmentKinds({ includeRightsAdjustments, includeDividendAdjustments }: {
  includeRightsAdjustments: boolean; includeDividendAdjustments: boolean;
}): string {
  const kinds = ['splits', 'bonuses', 'demergers', ...(includeRightsAdjustments ? ['rights'] : []),
    ...(includeDividendAdjustments ? ['dividends'] : [])];
  return `${kinds.slice(0, -1).join(', ')} and ${kinds.at(-1)}`;
}
