# Three clearer texts for live feeds — 27 December 2026 IST

Found in the test of Broker step 4 in the application, and corrected on the owner's word. **Texts only.** Merged in [PR #423](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/423), `main @ 0b9ee7e3`. A rebuild is needed to see them.

| Where | Before | Now |
| --- | --- | --- |
| Chart > Live Feed and Replay, the first lines | "No broker is connected, and nothing runs until you start it." This stood there also while a broker was connected | "A replay needs no broker. It runs only when you start it." |
| The same window, after the app was closed while connected | "A feed was cut off before its last ticks were saved. 1 live log (2 KB) waits. The next feed saves it too." In the test, all ticks were saved already | "1 live log (2 KB) waits. It is from an earlier feed, and the last ticks may not be saved yet. The next feed saves them too." |
| Settings > Brokers, the status | "1 symbol is not known to this broker and get no prices." | "… and gets no prices." |

**Not changed:** that a log is left when the app is closed while a feed runs. Only the button **Save waiting ticks**, or the next feed, reads it and finds out whether something is missing.

**Files:** `src/components/LiveFeedSection.tsx`, `src/features/intraday/liveFeed.ts`, `src/features/brokers/brokerTexts.ts`, and three tests.

Backup, in the worktree `broker-dhamtahub-x-plugin-e81e3b`: `pre_opencode_changes_20261227_182413_live-feed-texts` and `pre_opencode_changes_20261227_182506_live-feed-texts-test`. **Recovery:** revert the commit.

## Checks

- Renderer typecheck: PASS.
- Tests of the brokers page, the intraday feature and the Live window: 169 of 169 PASS. One test held the old wording and was changed with it.
- No Rust changed.
- **Not run:** the whole renderer suite, which passed on GitHub with the pull request, and the application, because that needs a rebuild.
