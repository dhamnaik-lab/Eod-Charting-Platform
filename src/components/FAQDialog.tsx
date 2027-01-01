import React, { useEffect } from 'react';
import { useUiStore } from '@/store/uiStore';
import { useWindowStore } from '@/store/windowStore';
import { FloatingWindow } from '@/components/FloatingWindow';
import { TIME_FRAME_TAB } from '@/features/charts/chartArrangement';
import { MAX_CHARTS_IN_TAB } from '@/features/workspace/chartGroups';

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
            question="What is TickAnvil?"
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
            answer="Each chart can have several sheets, with different indicators or drawings for example. The numbers below the chart switch between them, and the + beside them adds one."
          />
          <Item
            question="Indicators & Drawings"
            answer="Add Moving Averages, RSI, MACD, etc., via the Chart menu. Every drawing tool is in the Tool Dock and in the Draw menu. A selected drawing shows a small bar with its color, width, clone, lock and delete. The list of drawings in the Tool Dock shows every drawing of the chart, also a hidden one. Drawings stay with their symbol: the next chart you open on it has those of a chart you closed, until you delete them. To see the same drawings on all charts of a symbol, choose Draw > All Drawings > Same on All Charts of a Symbol."
          />
        </Section>

        <Section title="Tabs with Several Charts">
          <Item
            question="How do I put several charts in one tab?"
            answer={`Right-click the tab and choose Add chart. It copies the selected chart into the tab. A bar above the charts then shows + Add chart and the grids. A tab holds up to ${MAX_CHARTS_IN_TAB} charts.`}
          />
          <Item
            question="How do I choose the grid?"
            answer="Click a grid in the bar above the charts, or Auto to let the tab arrange them. A grid with too few places is dimmed. A grid with more places adds blank charts. In a narrow window the grid takes fewer columns and scrolls."
          />
          <Item
            question="What do the links Symbol, Time frame and Crosshair do?"
            answer="They work inside one tab. Symbol shows the symbol you choose on every chart of the tab. Time frame sets the time frame you choose on every chart whose symbol has the data for it. Crosshair shows the crosshair of one chart on the others; choose the crosshair with X to see the lines."
          />
          <Item
            question="How do I move, maximize or close one chart?"
            answer="Use the menu with three dots in the header of the chart. It maximizes or closes the chart, moves it left or right, to a new tab or to another tab. The x of a tab closes the whole tab."
          />
          <Item
            question="How do I rename a tab?"
            answer="Double-click the tab, or select it and press F2. Type a name and press Enter. An empty name brings the automatic one back."
          />
          <Item
            question="How do I see one symbol on several time frames?"
            answer={`Click the small arrow beside + in the tab row and choose ${TIME_FRAME_TAB.label}. It opens a new tab with four charts of the symbol shown. The symbol needs 1-minute bars or ticks.`}
          />
          <Item
            question="I closed a tab by mistake. Can I get it back?"
            answer="Press Ctrl+Shift+T, or click Undo in the message. The tab comes back with its charts, drawings, grid, links and name. This works until you close the application or open another database."
          />
        </Section>

        <Section title="Intraday, Replay & Live Scans">
          <Item
            question="How do I get intraday charts?"
            answer="Import ticks or 1-minute bars with File > Import Data, then pick a time frame above the chart. Seconds, tick and range charts need ticks."
          />
          <Item
            question="Why are some time frame buttons dimmed?"
            answer="The symbol has no data for them, and a click on them does nothing. Minutes and hours need 1-minute bars or ticks. Seconds, ticks and ranges need ticks. A chart that gets a symbol without the data shows its daily chart instead."
          />
          <Item
            question="What do Live, Replay and Stored mean?"
            answer="They say where the prices of a chart come from: a running feed, stored trades played again, or the database. The label is in the status bar and beside the symbol of an intraday chart."
          />
          <Item
            question="How do I get live prices from my broker?"
            answer="Add the broker's plugin in Settings > Brokers. Then open Database > Database Settings, choose the broker as the data source, pick a watchlist for the live symbols, log in and press Connect. The choice belongs to this database; a local database gets no live prices. The status bar names the database that the prices are saved into. The broker stays connected when you open another database: the status bar then turns amber and says that it is saving into a database that is not open, until you disconnect. Symbols that you add to the live watchlist later start by themselves: the prices pause for some seconds."
          />
          <Item
            question="Which live prices are saved?"
            answer="Those of today, Monday to Friday, within the trading hours of the exchange. Database Settings has these hours beside each exchange, filled in by the broker. Type other times there when the exchange changes its hours: they count from the next price on, and one click brings the hours of the broker back. The window also shows how many prices were left out. On a special trading day, choose Save today’s prices anyway. Imports and replays save every price."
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
            answer="Open Chart > Backtester (or search Backtester in Ctrl+K). Load a starter template or build an entry from your Signal rules, a Formula (clickable chips insert sma, ema, rsi, atr, macd, bbupper/mid/lower, adx, supertrend, stochk/d, vwap, donchianupper/mid/lower, roc, obv, highest/lowest, change, abs, min/max, ref, crossover/crossunder, and/or), or a Pattern. Run Long only, Short only, or Long & Short on the active chart symbol, one or more Watchlists, or a whole Exchange."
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
            question="What stops, costs, filters, and shorting guardrails are supported?"
            answer="Advanced stops (optional) add trailing stop %, breakeven trigger/offset %, and Wilder ATR stop/target/trailing multipliers updated at bar close for the next bar. Cost models offer Flat %, editable NSE Equity Delivery (CNC) / Intraday (MIS) statutory rate snapshots (GST strictly on brokerage + exchange txn + SEBI), and adverse slippage % per side — confirm rates against your broker contract note. Entry-only filters support 20-bar turnover, min/max close price, and a market regime benchmark gate (false or missing benchmark dates block entries, never exits). Daily NSE/BSE shorting requires explicit checkbox acknowledgement (theoretical / F&O proxy); intraday allows shorting natively."
          />
          <Item
            question="What analytics, exports, and comparisons does the Backtester provide?"
            answer="Results include Profit Factor, Payoff Ratio, Median return, Streaks, SQN, Exit-reason breakdown, before-cost MAE/MFE, and pure SVG Running Profit / Underwater Drawdown curves, Monthly P&L heatmap, Return histogram, and MAE vs MFE scatter (fixed-amount closed trades, not compounded portfolio equity). Filter/sort trades, click any trade to jump to it on the chart, export RFC-4180 CSV or standalone offline HTML tearsheets outside the database folder, and check saved runs to compare A/B with compatibility warnings."
          />
        </Section>

        <Section title="ICT Indicators & Backtester">
          <Item
            question="What are the ICT indicators and where do I find them?"
            answer="There are 30 causal ICT_* overlays in two indicator groups. Smart Money, Levels & Patterns has 23 of them: Market Structure, Liquidity, Premium/Discount & IPDA, Fair Value Gaps (FVG with 50% CE midline, IFVG, BPR, Volume Imbalance, Liquidity Void), Order/Breaker/Mitigation/Rejection Blocks, and SMT Divergence. Strategies, also a menu in the toolbar, has the 7 flagship execution models (2022 Model, Turtle Soup, Power of Three, OTE, Unicorn, MMBM, MMSM). Legacy ORDER_BLOCKS and FVG indicators remain separate and unchanged."
          />
          <Item
            question="Do ICT indicators repaint past bars?"
            answer="No. Every ICT overlay and Backtester formula uses closed bars only and emits pivots, structure shifts, blocks, imbalances, models, and SMT signals on their confirmation bar without rewriting past values. Active shaded zones are capped at 32 per side and evicted historical zones remain archived."
          />
          <Item
            question="How do I use ICT functions in the Backtester (and why not in the Scanner)?"
            answer="The Backtester formula editor provides 38 ict_* functions as clickable chips and curated ICT starter templates with matching TypeScript and Rust evaluation. Standard Scanner expressions intentionally remain isolated and reject Backtester-only ict_* functions."
          />
          <Item
            question="How does ICT SMT Divergence work, and what about shorting rules?"
            answer="Attach a compare symbol on daily/HTF (D/W/M/Q/Y) or time-based intraday (1s-4h) charts to compute ICT SMT Divergence (leave Compare Symbol blank to use the first attached compare overlay, or enter a specific ticker such as BANKNIFTY) with strict date/timestamp alignment and zero forward-fill. Intraday compare overlays reflect stored/saved intraday history (live tick streaming is not subscribed for compare symbols); tick (100t), range (10r), and Renko charts remain excluded and show an unavailable status because bar timestamps cannot align across symbols. In the Backtester, supply secondarySymbol with strict date/timestamp alignment and zero forward-fill. Daily shorting of NSE/BSE cash shares is blocked by default, so a short-only strategy such as ICT Market Maker Sell Model (MMSM) runs there only on an intraday time frame, or after you tick Allow daily cash short (theoretical / F&O proxy)."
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
          <Item
            question="How do I see a whole watchlist at once?"
            answer={`Click Open as one tab above the list. The first ${MAX_CHARTS_IN_TAB} symbols open as charts of one new tab, on the time frame of the selected chart, with Time frame and Crosshair linked.`}
          />
          <Item
            question="Why is a price dimmed?"
            answer="It is from an older day than the newest one stored for the exchange. The row shows that day in place of the change when the panel is wide enough; otherwise rest the pointer on the price."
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
