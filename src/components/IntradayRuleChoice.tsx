// Which rules a scan of intraday bars looks for, or which of them give alerts
// (scanner roadmap, part 7c). The nine intraday rules are always in sight. The
// candle patterns are many, so they lie in a group that starts closed.

import {
  buttonStyle,
  candlesBodyStyle,
  candlesHeadStyle,
  candlesStyle,
  checksStyle,
  checkStyle,
  dimStyle,
  rowStyle,
} from '@/components/scannerIntradayStyles';
import type { PatternCategory } from '@/engine/candlestick/definitions';
import {
  INTRADAY_CANDLE_RULES,
  INTRADAY_SCAN_RULES,
  knownIntradayRules,
  type IntradayRuleInfo,
} from '@/features/scanner/intradayScan';

const CANDLE_GROUPS: ReadonlyArray<{ category: PatternCategory; title: string }> = [
  { category: 'single', title: 'One candle' },
  { category: 'double', title: 'Two candles' },
  { category: 'multi', title: 'Three or more candles' },
];

export interface IntradayRuleChoiceProps {
  /** What the choice is for, for a screen reader. */
  label: string;
  chosen: readonly string[];
  disabled?: boolean;
  onChange: (rules: string[]) => void;
}

/** The rules after one of them was switched on or off. */
export function withIntradayRule(chosen: readonly string[], ruleId: string, on: boolean): string[] {
  return knownIntradayRules(on ? [...chosen, ruleId] : chosen.filter((id) => id !== ruleId));
}

export function IntradayRuleChoice({ label, chosen, disabled = false, onChange }: IntradayRuleChoiceProps) {
  const candles = INTRADAY_CANDLE_RULES.filter((rule) => chosen.includes(rule.id)).length;
  const check = (rule: IntradayRuleInfo, note = '') => (
    <label key={rule.id} style={checkStyle} title={rule.hint}>
      <input
        type="checkbox"
        checked={chosen.includes(rule.id)}
        disabled={disabled}
        onChange={(event) => onChange(withIntradayRule(chosen, rule.id, event.target.checked))}
      />
      {rule.label}
      {note ? <span style={dimStyle}>{note}</span> : null}
    </label>
  );
  return (
    <>
      <div style={checksStyle} role="group" aria-label={label}>
        {INTRADAY_SCAN_RULES.map((rule) => check(rule))}
      </div>
      <details style={candlesStyle}>
        <summary style={candlesHeadStyle}>Candles: {candles} of {INTRADAY_CANDLE_RULES.length} chosen</summary>
        <div style={candlesBodyStyle}>
          <div style={rowStyle}>
            <span style={dimStyle}>
              The candles of the chart. The first bars of a day are compared with the last bars of the day before.
            </span>
            <button
              type="button"
              style={buttonStyle}
              disabled={disabled || candles === 0}
              onClick={() => onChange(chosen.filter((id) => !INTRADAY_CANDLE_RULES.some((rule) => rule.id === id)))}
            >
              Clear candles
            </button>
          </div>
          {CANDLE_GROUPS.map(({ category, title }) => (
            <div key={category}>
              <div style={dimStyle}>{title}</div>
              <div style={{ ...checksStyle, maxHeight: undefined }} role="group" aria-label={`${label}: ${title}`}>
                {INTRADAY_CANDLE_RULES.filter((rule) => rule.category === category).map((rule) =>
                  check(rule, rule.frequent ? '(matches very often)' : ''))}
              </div>
            </div>
          ))}
        </div>
      </details>
    </>
  );
}
