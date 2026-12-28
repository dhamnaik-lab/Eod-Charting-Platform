# First live test with the real Definedge — 28 December 2026 IST

Done by the owner in the application, build `20261228.121220`, with the Definedge plugin 0.2.0 and the owner's own `Intraday Database Test`, about 13:07 to 13:14 with the market open. The results are read from the owner's screenshots, and the last line of the table is the owner's word.

| What | Result |
| --- | --- |
| Login with token, secret and one-time password | PASS. The app says that it ends on 29 December, 5:30 |
| Connect, 10 symbols of the live watchlist | PASS, "Prices for 10 symbols", none unknown |
| Time of the prices | PASS, the exchange's time in India time. So the form of `ft`, which Definedge does not document, was understood rightly |
| No volume for the three indices, and the status says so | PASS |
| A price for each of the 10 symbols in the watchlist | PASS: `SENSEX` of BSE_INDEX, `NIFTY` and `BANKNIFTY` of NSE_INDEX, shares of NSE and BSE |
| The live 1-minute chart of `SENSEX` | PASS |
| Prices tick by tick | Works, says the owner. Each price is received and saved, but **open charts are drawn again only about once a minute.** Later that day they stood still from 15:20 to 15:58: a [fault of the app](2026-12-28_IST_LIVE_SAVES_WITHOUT_PAUSES.md), corrected |

## Not tested yet

- Price, volume and 5-minute bars beside Definedge's own screen.
- One minute without internet: a gap in the status, and then connected again.
- A login in DhamTaHub-X meanwhile, and the next morning after the login has ended.
- Linked symbols with real prices. The owner's watchlist has the indices of `NSE_INDEX`, not the imported `NSE:NIFTY` and `NSE:BANKNIFTY`.
- Prices after the market has closed. What came is in the [plan](../plans/2026-12-28_IST_LIVE_PRICES_HOURS_STORAGE_CHARTS_PLAN.md), section 2. The [trading hours](2026-12-28_IST_LIVE_TRADING_HOURS.md) keep them out since the same evening; the count of them is not seen yet.
- Real history. The app loads it since the [backfill](2026-12-29_IST_BROKER_BACKFILL.md) of 29 December, not seen with the real account yet. Definedge writes the start of a minute.
