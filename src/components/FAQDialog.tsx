import React, { useEffect } from 'react';
import { useUiStore } from '@/store/uiStore';
import { useWindowStore } from '@/store/windowStore';
import { FloatingWindow } from '@/components/FloatingWindow';

const FAQ_WINDOW_ID = 'faq-dialog';

export function FAQDialog() {
  const isOpen = useUiStore((state) => state.faqDialogOpen);
  const openRequestCount = useUiStore((state) => state.faqOpenRequestCount);
  const onClose = useUiStore((state) => state.closeFaqDialog);

  const registerWindow = useWindowStore((state) => state.registerWindow);
  const openWindow = useWindowStore((state) => state.openWindow);
  const focusWindow = useWindowStore((state) => state.focusWindow);
  const restoreWindow = useWindowStore((state) => state.restoreWindow);
  const closeWindow = useWindowStore((state) => state.closeWindow);

  useEffect(() => {
    registerWindow({
      id: FAQ_WINDOW_ID,
      title: 'Frequently Asked Questions',
      bounds: {
        x: 180,
        y: 90,
        width: 760,
        height: 620,
      },
      minWidth: 520,
      minHeight: 360,
    });
  }, [registerWindow]);

  useEffect(() => {
    if (isOpen) {
      openWindow(FAQ_WINDOW_ID);
      focusWindow(FAQ_WINDOW_ID);
    } else {
      closeWindow(FAQ_WINDOW_ID);
    }
  }, [isOpen, openRequestCount, openWindow, focusWindow, closeWindow]);

  if (!isOpen) return null;

  return (
    <FloatingWindow id={FAQ_WINDOW_ID} onClose={onClose}>
      <div style={contentStyle} className="tab-strip-scroll">
        <Section title="Getting Started">
          <Item
            question="What is EOD Chart?"
            answer="A high-performance Technical Analysis platform for End-Of-Day (EOD) and intraday data, built with Tauri and React."
          />
          <Item
            question="How to create a database?"
            answer="Use Database > New Database. It defaults to Binary mode for maximum performance."
          />
          <Item
            question="How to open a database?"
            answer="Use Database > Open Database to load an existing .db (SQLite) or .eod (Binary) database folder."
          />
        </Section>

        <Section title="Database & Storage">
          <Item
            question="Binary EOD (.eod)"
            answer="A high-speed, 64-bit binary format for price data (Open, High, Low, Close, Volume, Open Interest)."
          />
          <Item
            question="SQLite (.db)"
            answer="Stores metadata, symbol lists, watchlists, layouts, and download logs."
          />
          <Item
            question="Compatibility"
            answer="Legacy Hybrid databases (SQLite-only price storage) are still supported but Binary is recommended for performance."
          />
        </Section>

        <Section title="Charts">
          <Item
            question="How to zoom and scroll?"
            answer="Use the mouse wheel on the chart to zoom, and drag the chart to pan. Hold and drag a price scale up or down to stretch it, and double-click it to reset it."
          />
          <Item
            question="How do I change the time frame from the keyboard?"
            answer="Click the chart, type a number and press Enter: 5 is 5 minutes, 2h is 2 hours, 3M is 3 months. D, W, M, Q and Y work without Enter."
          />
          <Item
            question="What do the Daily and Intraday arrangements do?"
            answer="View > Arrangement opens one new tab with the charts for daily or intraday work, for the symbol shown. Your open charts and your time frame buttons stay as they are. Close the new tab to go back."
          />
          <Item
            question="What are Sheets?"
            answer="Each chart tab can have multiple 'Sheets' for different analysis views (e.g., different indicators or timeframes) of the same symbol."
          />
          <Item
            question="Indicators & Drawings"
            answer="Add Moving Averages, RSI, MACD, etc., via the Chart menu. Drawing tools like Trendlines and Fibonacci are also available."
          />
        </Section>

        <Section title="Intraday, Replay & Live Scans">
          <Item
            question="How do I get intraday charts?"
            answer="Import ticks or 1-minute bars with File > Import Data, then pick a time frame above the chart. Seconds, tick and range charts need ticks."
          />
          <Item
            question="What do Live, Replay and Stored mean?"
            answer="They say where the prices of a chart come from: a running feed, stored trades played again, or the database. The label is in the status bar and beside the symbol of an intraday chart."
          />
          <Item
            question="How do I replay a day?"
            answer="Open Chart > Live Feed and Replay, or click the label in the status bar of an intraday chart. Choose the exchange, symbols and day of stored ticks, and press Start replay. Save it under a name of its own to keep it apart from your data."
          />
          <Item
            question="How do I scan while prices run?"
            answer="Start a replay in Chart > Live Feed and Replay and press Start live scan there. It scans again after each save of the feed, about once a minute, with the rules chosen in Scanner > Intraday. Alerts > Intraday tells you about new matches."
          />
          <Item
            question="Why are Adj and Chart Patterns dimmed?"
            answer="They work on daily data. Intraday prices are shown as imported. Switch to D, W, M, Q or Y to use them. Candlestick patterns, indicators and drawings work on every time frame."
          />
        </Section>

        <Section title="Backtester">
          <Item
            question="How do I run a backtest?"
            answer="Open Chart > Backtester (or search Backtester in Ctrl+K). Choose an entry from your Signal rules, a Formula (with sma, ema, rsi, atr, macd, bbupper/mid/lower, adx, supertrend, stochk/d, highest/lowest, change, abs, min/max, ref, and/or), or a bullish chart/candlestick Pattern. Run it on the active chart symbol, one or more Watchlists, or a whole Exchange."
          />
          <Item
            question="What prices and rules does the Backtester use?"
            answer="Daily runs read up to 20,000 canonical adjusted bars (Split + Bonus + Demerger + Rights) and show raw prices beside trades. Entries fill at the next bar's open; when a stop and target fall in the same bar, the stop counts; single-price bars do not fill. Optional dividend cash (before tax) and stopped shares can be switched on per run."
          />
          <Item
            question="How do intraday backtests work?"
            answer="Choose a time frame from 1m to 4h and a market-clock Square off time. Every trade stays inside its trading day; open positions exit at square-off (or are listed separately if no fill bar remains). Indicator warm-up splits cleanly across corporate actions."
          />
          <Item
            question="Where are saved strategies and saved runs kept?"
            answer="Saved strategies live in your application profile settings. Saved runs are stored per database in <database>/backtests/backtest_runs.sqlite (up to 200,000 trades per run; figures count every trade) without modifying market-data.sqlite3 or price files."
          />
          <Item
            question="What analytics, exports, and comparisons does the Backtester provide?"
            answer="Results include Profit Factor, Payoff Ratio, Median return, Streaks, SQN, Exit-reason breakdown, before-cost MAE/MFE, and pure SVG Running Profit / Underwater Drawdown curves, Monthly P&L heatmap, Return histogram, and MAE vs MFE scatter (fixed-amount closed trades, not compounded portfolio equity). Filter/sort trades, click any trade to jump to it on the chart, export RFC-4180 CSV or standalone offline HTML tearsheets outside the database folder, and check saved runs to compare A/B with compatibility warnings."
          />
        </Section>

        <Section title="Bhavcopy Downloads">
          <Item
            question="Data Sources"
            answer="Supports NSE (National Stock Exchange) and BSE (Bombay Stock Exchange) equity and index data."
          />
          <Item
            question="Date Range"
            answer="You can download a single day or a specific range of dates. Existing data for those dates will be updated."
          />
          <Item
            question="Automatic Refresh"
            answer="Charts automatically reload and reflect new data immediately after a successful import."
          />
        </Section>

        <Section title="Watchlists">
          <Item
            question="Custom Watchlists"
            answer="Create your own groups of symbols via Watchlist > Manage Watchlists."
          />
          <Item
            question="Official Groups"
            answer="Import sector-wise or index-wise groups directly from official sources via Watchlist > Import Watchlist Groups."
          />
        </Section>

        <Section title="Quote Editor">
          <Item
            question="Manual Adjustments"
            answer="View and edit raw data rows via Database > Quote Editor. Changes are immediately reflected on the active chart."
          />
        </Section>

        <Section title="Corporate Actions">
          <Item
            question="How do I review official actions in India Edition?"
            answer="Open the intended database and choose Database → Corporate Actions / Identity. Fetch Data collects official records for the chosen exchange and dates. Load & Validate checks outstanding NSE and BSE records across all dates. NSE dividends that pass the approval rules become Ready. BSE dividends and refused ones stay under Deferred with the reason. Use Show all and Details to inspect evidence. Approve Ready submits only after you confirm the listed actions."
          />
          <Item
            question="What if matching or price checks need evidence?"
            answer="Check the instrument and official code in Identity & History. Use Download Bhavcopy for missing trading dates, then validate again. If the tool is missing, check Settings → Plugins for India Corporate Actions & Identity. Standalone users can skip this setup."
          />
        </Section>

        <Section title="Troubleshooting">
          <Item
            question="Missing data?"
            answer="Ensure the Bhavcopy for that specific date was downloaded and the symbol exists in the database."
          />
          <Item
            question="Chart not updating?"
            answer="Check if the database is locked or if there was a network error during download. Check the status bar for info."
          />
          <Item
            question="Where are the logs?"
            answer="View application information and runtime paths in the Help > About dialog."
          />
        </Section>

        <Section title="Application Behavior">
          <Item
            question="Tauri Native"
            answer="This is a native desktop application providing a smoother experience than a web-based tool."
          />
          <Item
            question="Maximized Startup"
            answer="The application is configured to open maximized by default to provide a ready-to-use workspace."
          />
        </Section>
      </div>
      <div style={footerStyle}>
        <button type="button" onClick={onClose} style={footerButtonStyle}>
          Done
        </button>
      </div>
    </FloatingWindow>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div style={sectionStyle}>
      <div style={sectionTitleStyle}>{title}</div>
      <div style={sectionContentStyle}>{children}</div>
    </div>
  );
}

function Item({ question, answer }: { question: string; answer: string }) {
  return (
    <div style={itemStyle}>
      <div style={questionStyle}>{question}</div>
      <div style={answerStyle}>{answer}</div>
    </div>
  );
}

const contentStyle: React.CSSProperties = {
  flex: 1,
  overflowY: 'auto',
  padding: '20px',
  display: 'flex',
  flexDirection: 'column',
  gap: 24,
};

const footerStyle: React.CSSProperties = {
  padding: '12px 20px',
  borderTop: '1px solid var(--border)',
  display: 'flex',
  justifyContent: 'flex-end',
  backgroundColor: 'var(--bg3)',
};

const footerButtonStyle: React.CSSProperties = {
  padding: '8px 24px',
  backgroundColor: 'var(--accent)',
  color: 'var(--accent-contrast)',
  border: 'none',
  borderRadius: 4,
  fontWeight: 600,
  cursor: 'pointer',
};

const sectionStyle: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 12,
};

const sectionTitleStyle: React.CSSProperties = {
  fontSize: 14,
  fontWeight: 700,
  color: 'var(--accent-text)',
  textTransform: 'uppercase',
  letterSpacing: '0.05em',
  borderBottom: '1px solid var(--accent-soft)',
  paddingBottom: 4,
};

const sectionContentStyle: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 16,
};

const itemStyle: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 4,
};

const questionStyle: React.CSSProperties = {
  fontWeight: 600,
  color: 'var(--text)',
  fontSize: 14,
};

const answerStyle: React.CSSProperties = {
  color: 'var(--text-dim)',
  lineHeight: 1.5,
  fontSize: 13,
};
