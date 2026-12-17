# AD3: Auto Draw opens with Fibonacci unticked (17 December 2026 IST)

## Status

**Implemented on branch `claude/ad3-fib-off-by-default`** (cut from `origin/main @ 1bd52e8`, after AD2 #256). Owner-approved ("Yes, untick Fib", 17 December 2026). Renderer only. The agent ran no tests or builds; the owner runs the chained command.

## Finding

On-screen test of portable build `75D082B6…9C37` (17 December 2026, INFY daily, 284 bars), with Auto Draw open:
- the app's Fibonacci retracement tool filled the whole chart height with coloured bands, hiding the trendline, support and key-level lines;
- with Fibonacci unticked, the preview was clean.

## Change

- `src/features/autoDraw/preview.ts`: new `AUTO_DRAW_GROUPS_OFF_BY_DEFAULT = ['fib']`. `createAutoDrawPreview` ticks every found group except those.
- Fibonacci is still found and listed in the panel with its count. One click ticks it, and **Apply all** still includes it.
- Nothing else changes: the engine, the drawings and the panel.

## Tests

`src/components/__tests__/AutoDrawAD2.test.tsx`:
- the INFY preview finds a Fibonacci item, but the opening ticked groups are every found group except `fib`;
- the opening preview drawings contain no `fib` drawing;
- with every group ticked, all items are drawn.

## Backup

`backups/pre_opencode_changes_20261217_125858_ad3` (`preview.ts` and the AD2 test, inside the worktree).
