# TickAnvil — ICT Concepts Introduction & Glossary (Concept #1)

> Concept #1 (`Intro`) overview and reference glossary for the causal ICT (Inner Circle Trader) suite in TickAnvil. All names, parameter signatures, outputs, and guardrails match the active implementation on `docs/ict-intro-glossary` (stacked on `feat/ict-4-smt-divergence @ 85e2a80a`).

## Core TickAnvil ICT Guarantees

1. **Zero-repainting / causal confirmation:** All **30** `ICT_*` chart overlays and **38** `ict_*` Backtester formula functions operate strictly on closed bars. Swings, structure breaks, PD arrays, blocks, models, and SMT divergences emit on their confirmation bar (`confirmIndex`) and never rewrite past values. Prefix stability is locked on both daily and 5-minute intraday bars by `src/indicators/__tests__/prefixStability.test.ts` with zero `CHANGES_PAST_VALUES` entries.
2. **Bounded active zones:** Shaded zone overlays (`RenderableZone`, drawn pre-candle via viewport-culled `drawOverlayZones`) enforce a FIFO cap of **32 active zones per `(zoneType, direction)` side**. Evicted historical zones remain archived so past bars are never retroactively deleted or altered.
3. **Non-breaking namespace:** Causal ICT overlays use the `ICT_*` prefix under the **Smart Money & Patterns** indicator subcategory. Legacy community indicators `ORDER_BLOCKS` and `FVG` remain separate and untouched.
4. **TS <-> Rust parity & Scanner isolation:** Every `ict_*` Backtester function has a 1:1 Rust mirror (`src-tauri-shell/src/native_scanner/ast/ict_ext.rs`) locked to `<= 1e-9` across daily and 5-minute intraday bars in `src/features/scanner/fixtures/backtesterIctParityFixtures.v1.json`. All **38** functions are gated strictly behind `allowBacktesterExt` / `allow_backtester_ext = true` and rejected by the standard Scanner (`parse_native_scan_request_v1`).

---

## Complete Reference: Concepts #1–#35

### Phase ICT-1 — Structure, Displacement, Liquidity & Macro Pricing

#### Structure & Displacement (6 overlays, 6 functions)

| Overlay (`ICT_*`) | Backtester Function | Output | Notes |
| --- | --- | --- | --- |
| `ICT_MARKET_STRUCTURE` | `ict_ms_bias(leftLen, rightLen)` | `+1 / -1 / 0` | Swing bias (`HH/HL/LH/LL`) absorbed strictly at `confirmIndex` |
| `ICT_BOS` | `ict_bos(leftLen, rightLen)` | `+1 / -1 / 0` | Break of Structure continuation close past confirmed swing |
| `ICT_CHOCH` | `ict_choch(leftLen, rightLen)` | `+1 / -1 / 0` | Change of Character close against prior structure bias |
| `ICT_MSS` | `ict_mss(leftLen, rightLen, atrMult)` | `+1 / -1 / 0` | Market Structure Shift (CHoCH confirmed with displacement) |
| `ICT_CISD` | `ict_cisd(minRun)` | `+1 / -1 / 0` | Change in State of Delivery (close through opposing run open) |
| `ICT_DISPLACEMENT` | `ict_disp(atrPeriod, atrMult, minBodyRatio)` | `+1 / -1 / 0` | Impulse candle exceeding both ATR multiple and body-to-range ratio |

#### Liquidity Pools, Sweeps & Runs (3 overlays, 6 functions)

| Overlay (`ICT_*`) | Backtester Function | Output | Notes |
| --- | --- | --- | --- |
| `ICT_LIQUIDITY` | `ict_bsl(leftLen, rightLen)` | price / `null` | Active Buy Side Liquidity level (bounded `<= 32` pools/side) |
| `ICT_LIQUIDITY` | `ict_ssl(leftLen, rightLen)` | price / `null` | Active Sell Side Liquidity level |
| `ICT_LIQUIDITY` | `ict_eqh_level(leftLen, rightLen, atrTol)` | price / `null` | Equal Highs pool clustered within ATR tolerance |
| `ICT_LIQUIDITY` | `ict_eql_level(leftLen, rightLen, atrTol)` | price / `null` | Equal Lows pool clustered within ATR tolerance |
| `ICT_LIQUIDITY_SWEEP` | `ict_sweep(leftLen, rightLen)` | `+1 / -1 / 0` | `+1` Sell Side sweep & reclaim; `-1` Buy Side sweep & reclaim |
| `ICT_LIQUIDITY_RUN` | `ict_liq_run(leftLen, rightLen, atrMult)` | `+1 / -1 / 0` | Liquidity run through swing extreme with displacement |

#### Range, Equilibrium & Macro Pricing (4 overlays, 6 functions)

| Overlay (`ICT_*`) | Backtester Function | Output | Notes |
| --- | --- | --- | --- |
| `ICT_PREMIUM_DISCOUNT` | `ict_eq(leftLen, rightLen)` | price / `null` | Dealing-range 50% Equilibrium price |
| `ICT_PREMIUM_DISCOUNT` | `ict_pd_zone(leftLen, rightLen)` | `+1 / -1 / 0` | `+1` Premium (above EQ), `-1` Discount (below EQ), `0` equilibrium |
| `ICT_IPDA` | `ict_ipda_high(lookback)` | price / `null` | Rolling IPDA range high over `lookback` bars |
| `ICT_IPDA` | `ict_ipda_low(lookback)` | price / `null` | Rolling IPDA range low over `lookback` bars |
| `ICT_DAILY_BIAS` | `ict_daily_bias()` | `+1 / -1 / 0` | Prior-completed-session bias; skips incomplete leading intraday days |
| `ICT_DOL` | `ict_dol(leftLen, rightLen)` | price / `null` | Draw on Liquidity target level |

---

### Phase ICT-2 — PD Arrays, Imbalances & Reference Blocks

#### Imbalances & Consequent Encroachment (5 overlays, 8 functions)

| Overlay (`ICT_*`) | Backtester Function | Output | Notes |
| --- | --- | --- | --- |
| `ICT_FVG` | `ict_fvg_dir(atrMult)` | `+1 / -1 / 0` | Causal 3-bar Fair Value Gap formed (`ICT_FVG` draws dashed 50% CE midline) |
| `ICT_FVG` | `ict_fvg_retest(atrMult)` | `+1 / -1 / 0` | Active FVG retest |
| `ICT_FVG` | `ict_fvg_ce(atrMult)` | price / `null` | Latest active FVG 50% Consequent Encroachment price |
| `ICT_IFVG` | `ict_ifvg(atrMult)` | `+1 / -1 / 0` | Inversion FVG flip on full close-through |
| `ICT_BPR` | `ict_bpr(atrMult)` | `+1 / -1 / 0` | Balanced Price Range (overlapping opposite-direction active FVGs) |
| `ICT_BPR` | `ict_bpr_retest(atrMult)` | `+1 / -1 / 0` | Active BPR retest |
| `ICT_VOLUME_IMBALANCE` | `ict_vol_imb()` | `+1 / -1 / 0` | Candle-body gap with overlapping wicks |
| `ICT_LIQUIDITY_VOID` | `ict_liq_void(atrMult, minBars)` | `+1 / -1 / 0` | Consecutive ATR impulse streak emitted strictly on confirmation bar |

#### Reference Blocks (4 overlays, 4 functions)

| Overlay (`ICT_*`) | Backtester Function | Output | Notes |
| --- | --- | --- | --- |
| `ICT_ORDER_BLOCK` | `ict_ob_retest(leftLen, rightLen, atrMult)` | `+1 / -1 / 0` | Last opposing candle within prior 20 bars confirmed on displacement BOS/CHoCH |
| `ICT_BREAKER_BLOCK` | `ict_breaker_retest(leftLen, rightLen, atrMult)` | `+1 / -1 / 0` | Failed Order Block closed through with displacement after a liquidity sweep |
| `ICT_MITIGATION_BLOCK` | `ict_mitigation_retest(leftLen, rightLen, atrMult)` | `+1 / -1 / 0` | Failed Order Block closed through with displacement without a prior sweep |
| `ICT_REJECTION_BLOCK` | `ict_rejection_retest(leftLen, rightLen, wickRatio)` | `+1 / -1 / 0` | Body-edge to wick-tip zone on confirmed swing (`wick >= wickRatio * body`) |

---

### Phase ICT-3 — Flagship Execution Models (7 overlays, 7 functions)

| Overlay (`ICT_*`) | Backtester Function | Output | Notes |
| --- | --- | --- | --- |
| `ICT_MODEL_2022` | `ict_2022_signal(leftLen, rightLen, atrMult)` | `+1 / -1 / 0` | Sweep -> opposing displacement MSS -> fresh FVG -> Discount/Premium retest |
| `ICT_TURTLE_SOUP` | `ict_turtle_soup(lookback, maxBars)` | `+1 / -1 / 0` | Sweep of rolling `lookback`-bar extreme and reclaim within `maxBars` |
| `ICT_POWER_OF_THREE` | `ict_po3_signal(accumBars)` | `+1 / -1 / 0` | Accumulation -> Manipulation sweep -> Distribution reclaim (`dayKey` / daily fallback) |
| `ICT_OTE` | `ict_ote_signal(leftLen, rightLen, fibLow, fibHigh)` | `+1 / -1 / 0` | Fib pullback entry (default `0.62–0.79` with dashed `70.5%` sweet-spot midline) |
| `ICT_UNICORN` | `ict_unicorn_signal(leftLen, rightLen, atrMult)` | `+1 / -1 / 0` | Geometric overlap of active Breaker Block and same-direction active FVG |
| `ICT_MMBM` | `ict_mmbm_signal(leftLen, rightLen, htfMult)` | `1 / 0` | Market Maker Buy Model (closed HTF Discount -> SMR -> buy-curve retest) |
| `ICT_MMSM` | `ict_mmsm_signal(leftLen, rightLen, htfMult)` | `-1 / 0` | Market Maker Sell Model (closed HTF Premium -> SMR -> sell-curve retest) |

---

### Phase ICT-4 — Multi-Symbol SMT Divergence (Concept #35 — 1 overlay, 1 function)

| Overlay (`ICT_*`) | Backtester Function | Output | Notes |
| --- | --- | --- | --- |
| `ICT_SMT_DIVERGENCE` | `ict_smt_div(leftLen, rightLen)` | `+1 / -1 / 0` | `+1` bullish divergence at lows, `-1` bearish divergence at highs, strictly aligned with zero forward-fill |

---

## Backtester Starter Templates (11 Total)

- **Phase ICT-3 (7 templates on this branch, `src/features/backtester/strategyRequest.ts`):**
  `ict-model-2022`, `ict-turtle-soup-model`, `ict-power-of-three`, `ict-ote-pullback`, `ict-unicorn-model`, `ict-mmbm`, `ict-mmsm`.
- **Phase ICT-0A (4 zero-engine-change templates on `feat/ict-0a-starter-templates`, combined when ICT branches merge):**
  `ict-turtle-soup-20`, `ict-displacement-momentum`, `ict-3bar-fvg-impulse`, `ict-ipda-20-60-discount-reclaim`.

---

## Usage Notes & Safety Guardrails

- **SMT Divergence (`ICT_SMT_DIVERGENCE` / `ict_smt_div`):**
  - Alignment is strictly exact by calendar date (daily/HTF) or timestamp (intraday) with **zero forward-fill**. A missing peer bar at `prevPivotIndex`, `pivotIndex`, or `confirmIndex` suppresses the signal rather than carrying stale values forward.
  - On charts, attach a compare symbol. Leave **Compare Symbol** blank to use the first attached compare overlay, or enter a specific symbol (`BANKNIFTY` or `NSE:BANKNIFTY`). Because compare overlays currently hold daily history only, intraday charts emit a graceful `'unavailable'` diagnostic instead of throwing or substituting daily bars.
  - In Backtester requests (`BacktestRequestV1` stays at version 1), pass optional `secondarySymbol` (`{ exchange, symbol }`). Requests using `ict_smt_div` without `secondarySymbol` are refused (`missing-secondary-symbol`), and `ict_smt_div` is disallowed inside `filters.regime.expression` (`smt-not-allowed-in-regime`).
- **Power of Three (`ICT_POWER_OF_THREE` / `ict_po3_signal`):**
  - Groups intraday sessions via market-clock `dayKey` (skipping incomplete leading days flagged `olderBarsNotLoaded: true`) and falls back to tight-range accumulation (`<= 3 * ATR(14)`) on daily bars.
- **India Cash-Short Guardrail (F6):**
  - Short-only strategies such as `ict-mmsm` keep `allowDailyCashShort` off by default on daily NSE/BSE cash equities. Use an intraday timeframe (`1m`–`4h` with `squareOffMinute`) or explicitly acknowledge theoretical / F&O proxy shorting.

---

## Related Records

- `docs/changes/2026-12-30_IST_ICT_0A_STARTER_TEMPLATES.md` (on branch `feat/ict-0a-starter-templates` until merged)
- [ICT-0B Zone Renderer & Core](changes/2026-12-30_IST_ICT_0B_ZONE_RENDERER_AND_CORE.md)
- [ICT-1 Structure, Liquidity & Macro](changes/2026-12-30_IST_ICT_1_STRUCTURE_LIQUIDITY_MACRO.md)
- [ICT-2 PD Arrays & Reference Blocks](changes/2026-12-30_IST_ICT_2_PD_ARRAYS_BLOCKS.md)
- [ICT-3 Flagship Execution Models](changes/2026-12-30_IST_ICT_3_FLAGSHIP_MODELS.md)
- [ICT-4 Multi-Symbol SMT Divergence](changes/2026-12-30_IST_ICT_4_SMT_DIVERGENCE.md)
- [Concept #1 Intro & Glossary Change Record](changes/2026-12-30_IST_ICT_INTRO_GLOSSARY.md)
