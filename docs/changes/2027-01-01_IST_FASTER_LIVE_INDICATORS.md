# Six indicators worked out faster on live charts — 1 January 2027 IST

The owner started the task "Speed up TickAnvil's live indicators". Branch `claude/faster-live-indicators`, from `main @ 4e78bf3a`. **Not merged, and not tested in the application yet.**

## What is different

With each live price a chart works out its indicators again for all of its bars. SMA, EMA, RSI, MACD, ATR and Bollinger Bands did this through the library `technicalindicators`, which sends each bar through several small objects. They are now plain loops that do the same sums in the same order. The values stay the same to the last digit.

- No setting, color, line or saved chart changes.
- A period that is no whole number, a MACD whose fast period is the longer one, a value that is no number, and Bollinger Bands over a price of 0 still go to the library.
- The WMA middle of Bollinger Bands still comes from the library. So do all other indicators that use it, also those that use an EMA or ATR inside, such as Supertrend and Keltner.

## Measured

On a Linux cloud computer (4 processors, Node 22), with made-up prices: eight charts of 22,500 one-second bars, each with SMA 20, EMA 20, EMA 50, RSI, MACD, Bollinger Bands and ATR. Two runs of each version, the median of 50 updates.

| One live update of all eight charts, calculation only | Before | Now |
| --- | --- | --- |
| Run 1 | 800 ms | 131 ms |
| Run 2 | 840 ms | 141 ms |

Bollinger Bands were the slowest: about 57 ms on one chart before, 4 to 7 ms now. Not measured: the drawing, which this change does not touch, the Windows application and real prices.

## Files

- New `src/indicators/fastFormulas.ts` and its test `src/indicators/__tests__/fastFormulas.test.ts`.
- `src/indicators/standard`: `moving-averages/sma.ts`, `moving-averages/ema.ts`, `momentum/rsi.ts`, `momentum/macd.ts`, `volatility/atr.ts`, `volatility/bollinger.ts`.
- No Rust file.

## Checks

| Check | Result |
| --- | --- |
| `fastFormulas.test.ts`, new: 270 comparisons with the library, for 15 series (index, low price, quiet seconds, flat, zeros, a missing price, few bars) | PASS, no value differs |
| The whole indicators of `main` and of this branch side by side, 7.8 million values, with all price sources, EMA and WMA bands and study-as-source | PASS, no value differs |
| All renderer tests (8,557 passed, 1 skipped as before, with `--testTimeout 30000`) | PASS |
| Type check and renderer build | PASS |
| Rust | Not run, no Rust file is changed |
| In the application | Not run |

## To look at in the application

1. Write down the last values of the six indicators on a daily and on a 1s chart in the build of before. The new build shows the same ones for the same closed bar.
2. Open eight live 1s charts with these indicators. Panning and the crosshair stay smooth while prices come.
