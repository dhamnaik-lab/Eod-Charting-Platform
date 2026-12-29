export interface AppVersionHistoryEntry {
  version: string;
  releasedOn: string;
  title: string;
  notes: string[];
}

export const APP_VERSION_HISTORY: AppVersionHistoryEntry[] = [
  // Newest first: About shows the first entry of the running version as "What Changed".
  {
    version: '0.1.0',
    releasedOn: '2026-12-29',
    title: 'TickAnvil',
    notes: [
      'EOD Chart is now TickAnvil, with a new icon. The portable app is TickAnvil.exe with a README.',
      'Intraday charts from CSV files or a broker, from ticks to daily, with custom time frames and Renko.',
      'Live prices from a connected broker: charts move with each price, past prices are loaded, and past 1-second bars are kept.',
      'With the Definedge plugin: shares, indices, futures, options and MCX.',
      'Up to ten charts in one tab, each tab with its own grid and links.',
      'Scanner for end-of-day, intraday and live data, also with your own signal rules.',
      'Backtester with lists, patterns, formulas, costs, stops, long and short trades and saved runs.',
      'NSE and BSE Bhavcopy downloads and Corporate Actions.',
      'A Symbol Manager, and a symbol can be deleted from the database by right-click.',
    ],
  },
  {
    version: '0.1.0',
    releasedOn: '2026-06-08',
    title: 'Import and build-info baseline',
    notes: [
      'Builds now stamp a build number and build time, and About shows version, build info, runtime paths, and recorded version notes.',
    ],
  },
];
