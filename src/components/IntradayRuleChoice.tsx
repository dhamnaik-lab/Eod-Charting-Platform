// Which rules a scan of intraday bars looks for, or which of them give alerts
// (scanner roadmap, part 7c). The nine intraday rules are always in sight. The
// candle patterns and the signals lie in groups that start closed. The user's
// own rules from the Signals window stand below the ready-made signals.

import type { ReactNode } from 'react';
import {
  allChecksStyle,
  buttonStyle,
  checksStyle,
  checkStyle,
  dimStyle,
  groupBodyStyle,
  groupHeadStyle,
  groupStyle,
  rowStyle,
} from '@/components/scannerIntradayStyles';
import type { PatternCategory } from '@/engine/candlestick/definitions';
import {
  INTRADAY_CANDLE_RULES,
  INTRADAY_SCAN_RULES,
  INTRADAY_SIGNAL_RULES,
  knownIntradayRules,
  type IntradayRuleInfo,
} from '@/features/scanner/intradayScan';
import type { OwnIntradayRule } from '@/features/scanner/ownSignalRules';

const CANDLE_GROUPS: ReadonlyArray<{ category: PatternCategory; title: string }> = [
  { category: 'single', title: 'One candle' },
  { category: 'double', title: 'Two candles' },
  { category: 'multi', title: 'Three or more candles' },
];

export interface IntradayRuleChoiceProps {
  /** What the choice is for, for a screen reader. */
  label: string;
  chosen: readonly string[];
  /** The rules of the Signals window. */
  ownRules: readonly OwnIntradayRule[];
  disabled?: boolean;
  onChange: (rules: string[]) => void;
}

/** The rules after one of them was switched on or off. */
export function withIntradayRule(chosen: readonly string[], ruleId: string, on: boolean): string[] {
  return knownIntradayRules(on ? [...chosen, ruleId] : chosen.filter((id) => id !== ruleId));
}

export function IntradayRuleChoice({ label, chosen, ownRules, disabled = false, onChange }: IntradayRuleChoiceProps) {
  const check = (rule: IntradayRuleInfo, note = '', refused = false) => (
    <label key={rule.id} style={refused ? { ...checkStyle, ...dimStyle } : checkStyle} title={rule.hint}>
      <input
        type="checkbox"
        checked={chosen.includes(rule.id)}
        // One that was chosen before it could no longer be scanned can still be switched off.
        disabled={disabled || (refused && !chosen.includes(rule.id))}
        onChange={(event) => onChange(withIntradayRule(chosen, rule.id, event.target.checked))}
      />
      {rule.label}
      {note ? <span style={dimStyle}>{note}</span> : null}
    </label>
  );
  const group = (name: string, text: string, rules: readonly IntradayRuleInfo[], checks: ReactNode) => {
    const count = rules.filter((rule) => chosen.includes(rule.id)).length;
    return (
      <details style={groupStyle}>
        <summary style={groupHeadStyle}>{name}: {count} of {rules.length} chosen</summary>
        <div style={groupBodyStyle}>
          <div style={rowStyle}>
            <span style={dimStyle}>{text}</span>
            <button
              type="button"
              style={buttonStyle}
              disabled={disabled || count === 0}
              onClick={() => onChange(chosen.filter((id) => !rules.some((rule) => rule.id === id)))}
            >
              Clear {name.toLowerCase()}
            </button>
          </div>
          {checks}
        </div>
      </details>
    );
  };
  return (
    <>
      <div style={checksStyle} role="group" aria-label={label}>
        {INTRADAY_SCAN_RULES.map((rule) => check(rule))}
      </div>
      {group(
        'Candles',
        'The candles of the chart. The first bars of a day are compared with the last bars of the day before.',
        INTRADAY_CANDLE_RULES,
        CANDLE_GROUPS.map(({ category, title }) => (
          <div key={category}>
            <div style={dimStyle}>{title}</div>
            <div style={allChecksStyle} role="group" aria-label={`${label}: ${title}`}>
              {INTRADAY_CANDLE_RULES.filter((rule) => rule.category === category).map((rule) =>
                check(rule, rule.frequent ? '(matches very often)' : ''))}
            </div>
          </div>
        )),
      )}
      {group(
        'Signals',
        'The ready-made signals of the Daily Scan and your own rules, on the bars of this time frame.',
        [...INTRADAY_SIGNAL_RULES, ...ownRules],
        <>
          <div style={allChecksStyle} role="group" aria-label={`${label}: Signals`}>
            {INTRADAY_SIGNAL_RULES.map((rule) => check(rule))}
          </div>
          <div>
            <div style={dimStyle}>
              {ownRules.length > 0
                ? 'Own rules, from the Signals window'
                : 'Own rules: none yet. Make them with Signals in the toolbar.'}
            </div>
            <div style={allChecksStyle} role="group" aria-label={`${label}: Own rules`}>
              {ownRules.map((rule) => (rule.refusal === null
                ? check(rule)
                : check(rule, `(cannot be scanned: ${rule.refusal})`, true)))}
            </div>
          </div>
        </>,
      )}
    </>
  );
}
