# Scanner: own signal rules on intraday bars, design — 25 December 2026 IST

**Status:** approved by the owner on 25 December 2026. Built and merged ([PR #373](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/373)), see the [change record](../changes/2026-12-25_IST_SCN_OWN_SIGNAL_RULES.md). Part 7c, step 3, of the [plan](2026-12-24_IST_SCANNER_REMAINING_WORK_PLAN.md).
**Baseline:** `main @ 929c2ad3`, with step 1 (candles) and step 2 (ready-made signals and free time frames).

## Goal

A rule such as "EMA 9 crosses above EMA 21" or "RSI goes above 60" works in the Intraday scan, stored and live, and for its alerts. The rules are made in the Signals window, as today.

## What was found

| Finding | What it means |
| --- | --- |
| A rule stores only the id of an indicator on a chart. When that indicator is removed, the rule stops working | The rule also remembers what the indicator was |
| The Signals window shows an indicator with its long internal id, so two EMAs look alike | It says "EMA 9" and "EMA 21" |
| Fixed levels are only 0, 20, 30, 50, 70 and 80 | Any number can be typed |
| The Daily Scan refuses rules with chart indicators | Not changed here. It can get the same as a later step |

**History that slow averages need.** The rules of the chart were run on the stored bars of BAJAJ-AUTO, BANKNIFTY and NIFTY, 60 days each. The table shows how many crossings upward were wrong or missing in those days, compared with all stored bars.

| Rule | 300 bars before the day | 500 bars | 1,000 and 2,000 bars |
| --- | --- | --- | --- |
| Close and EMA 200, 5m and 15m | 17 to 62 | 2 to 7 | 0 |
| Close and EMA 100, 5m and 15m | 0 to 3 | 0 | 0 |
| RSI 50 and 50, 5m and 15m | 0 to 6 | 0 | 0 |
| EMA 9 and 21, EMA 20 and 50, close and SMA 200, RSI 14 and 60, RSI 21 and 50 | 0 | 0 | 0 |

On 1h, with BANKNIFTY and NIFTY only, EMA 200 was wrong 4 and 5 times with 300 bars, and never with 1,000.

## What the user sees

- **Group Signals in the Intraday scan and its alerts:** the own rules stand below the four ready-made ones, by their names, each with its own tick. All start switched off. The tick in the scan decides, not the chart's switch of the rule.
- **A rule that cannot be scanned** is grey, with the reason.
- **Signals window:** clear names of indicators, and a field for any fixed number, such as RSI 60 or a price of 1,500.

## Which rules can be scanned

- Close, open, high and low, any fixed number, and EMA, SMA and RSI with their own period and price source.
- Periods up to 200 for EMA and SMA, and up to 100 for RSI.
- Refused with the reason: any other indicator, one that is shifted, one with a time frame of its own, and one calculated from another indicator.

## How it works

- The scan uses the indicator as it is now on an open chart. If it is on no chart, it uses what the rule remembered when it was saved.
- The calculation is the one of the chart: a match lies on the bar of the crossing, also for "greater than" and "less than", and RSI has two decimals.
- **History:** 10 times the longest EMA period, 20 times the longest RSI period, or the SMA period and one more bar, and at least 300 bars. Candles and ready-made signals keep their 300 bars, so an own rule never changes their matches.
- Bars from before a split or bonus are not used. A symbol with too few bars is named in the notes.
- The Level column shows the line that was crossed when it is a price, and a dash for RSI.
- A live scan keeps the rules it was started with. The alert history keeps the name of a rule, also after it was deleted.
- Saved rules get one more field. Older rules still load, and an older version of the app still reads the new ones.

## What does not change

The nine intraday rules, candles and ready-made signals, how the chart draws signals, the Daily Scan, and database tables. No dependency is added.

## Left for later

- The same rules in the Daily Scan.
- "Wilder Moving Average" is calculated as a normal EMA (`src/indicators/standard/moving-averages/wema.ts`). The owner decides about the repair, because it changes what charts show.
