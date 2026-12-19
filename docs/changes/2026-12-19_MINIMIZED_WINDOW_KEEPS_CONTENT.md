# A Minimized Window Keeps Its Contents, for Every Window (19 December 2026, IST)

**Branch:** `fix/minimized-window-keeps-content`, cut from `main @ 02e5aae`.
**Status:** merged (PR #292, `main @ c27ee3c`). **Checked by the owner on Windows on 19 December:** he rebuilt and wrote "Done. Checked"; his screenshots show File > Import Data minimized and restored with the time zone and the rule for a stored minute still set. Other windows are not reported.
**Why:** on 19 December the owner rebuilt with phases N3 and N4 of the one import screen, picked a 1-minute file in File > Import Data, chose the time zone and the rule for a stored minute, minimized the window and restored it. The two choices were gone. He wrote: "One issue restore window after minimize, settings are disappeared. ALso make sure in this app how many popup/floating window loses settings after restore."

## Cause

[FloatingWindow.tsx](../../src/components/FloatingWindow.tsx) rendered nothing for a minimized window unless the window passed `preserveChildrenWhenMinimized`. The contents were unmounted, so every part inside the window started again at the restore: what was typed or chosen in a part, an opened section, the scroll position. What a window's own component held outside `FloatingWindow` stayed, which is why the file list and the exchange name of Import Data were still there and the part's time zone was not.

The same fault was fixed on 17 December for nine windows by passing the flag ([RF1, item 1](2026-12-17_RF1_REVIEW_FIXES_ITEMS_1_6.md)). The other windows were left as they were.

## How many windows

The app has 29 windows built on `FloatingWindow`.

- **10 already kept their contents:** Chart Patterns settings, Chart Settings, Indicator Settings, Drawing Properties, Compare, Custom Formula, Chart Layouts, Pattern Quick View, Series Settings, and the Corporate Actions managed window.
- **19 threw their contents away while minimized:** Import Data, Scanner, Quote Editor, Settings, Intraday Settings, Binary EOD Parity, Indicator Picker, Alert Manager, Merge Symbols, Signal Settings, Watchlist Manager, Recent Databases, About, Keyboard Shortcuts, FAQ, the plugin's Bhavcopy Download and Official Watchlist Import, and the two old import windows that no menu opens since phase N4.

How much each of the 19 lost depends on where it keeps what the user entered. Anything held by a part inside the window was lost; so were opened sections and the scroll position in all of them. Each window was not tried one by one for what exactly it lost.

## Fix

Keeping the contents is now the rule of `FloatingWindow` itself: `preserveChildrenWhenMinimized` is `true` unless a window passes `false`, and no window does. A minimized window is rendered hidden (`display: none`), as the ten windows already were. A closed window still renders nothing, so closing a window and opening it again starts fresh as before.

One line of the fix covers all 19 windows and any window added later.

## What this changes besides the fault

- A window's contents stay in memory while it is minimized, as they do while it is open.
- A minimized window no longer reads its data again at the restore; it shows what it showed, as a window that was never minimized does.

## Checks

| Command | Result |
| --- | --- |
| `npx tsc -p tsconfig.json --noEmit` | PASS |
| `npm test` | PASS |
| `npm run build:renderer` | PASS |
| `git diff --check` | PASS |

Tests: [floatingWindowKeepMinimizedReview1.test.tsx](../../src/components/__tests__/floatingWindowKeepMinimizedReview1.test.tsx) (a minimized window with no flag keeps its contents hidden; `false` still throws them away; a restored window shows them; a closed window renders nothing; no window file of the app passes `false`). One assertion in a Corporate Actions test that read the old default from the source now reads the new one.

## For the owner on Windows

1. File > Import Data: pick a file, choose the time zone and the rule for a stored minute, minimize, restore. Both choices are still set.
2. Any other window, for example Scanner or Settings: change something without saving, minimize, restore. It is as it was left.

## Limits

- Not seen in a real window.
- The 19 windows were found by reading the code, not by minimizing each one.
