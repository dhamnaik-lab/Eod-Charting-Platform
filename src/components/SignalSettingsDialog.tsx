import { useEffect, useState, type CSSProperties } from 'react';
import type { ChartSignalRule, OverlayIndicator, SignalConditionType, SignalMarkerPosition, SignalMarkerShape, SignalTarget } from '@/engine/types';
import { rememberedIndicatorName, signalIndicatorNames } from '@/features/signals/signalIndicators';
import { useWindowStore } from '@/store/windowStore';
import { FloatingWindow } from '@/components/FloatingWindow';
import { ColorToolbox } from '@/components/common/ColorToolbox';

const SIGNAL_SETTINGS_WINDOW_ID = 'signal-settings-dialog';

interface SignalSettingsDialogProps {
  rules: ChartSignalRule[];
  allIndicators?: OverlayIndicator[];
  onSaveRules: (rules: ChartSignalRule[]) => void;
  onClose: () => void;
}

export function SignalSettingsDialog({
  rules,
  allIndicators = [],
  onSaveRules,
  onClose,
}: SignalSettingsDialogProps) {
  const registerWindow = useWindowStore((state) => state.registerWindow);
  const openWindow = useWindowStore((state) => state.openWindow);
  const focusWindow = useWindowStore((state) => state.focusWindow);

  const [ruleList, setRuleList] = useState<ChartSignalRule[]>(() => JSON.parse(JSON.stringify(rules)));
  const [editingRule, setEditingRule] = useState<ChartSignalRule | null>(null);

  useEffect(() => {
    registerWindow({
      id: SIGNAL_SETTINGS_WINDOW_ID,
      title: 'Visual Crossover Signals & Alerts',
      bounds: {
        x: 240,
        y: 110,
        width: 660,
        height: 540,
      },
      minWidth: 540,
      minHeight: 380,
    });
  }, [registerWindow]);

  useEffect(() => {
    openWindow(SIGNAL_SETTINGS_WINDOW_ID);
    focusWindow(SIGNAL_SETTINGS_WINDOW_ID);
  }, [openWindow, focusWindow]);

  const handleToggleRule = (id: string, enabled: boolean) => {
    const updated = ruleList.map((r) => (r.id === id ? { ...r, enabled } : r));
    setRuleList(updated);
  };

  const handleDeleteRule = (id: string) => {
    const updated = ruleList.filter((r) => r.id !== id);
    setRuleList(updated);
  };

  const handleSaveEdit = (updatedRule: ChartSignalRule) => {
    const exists = ruleList.some((r) => r.id === updatedRule.id);
    const updated = exists
      ? ruleList.map((r) => (r.id === updatedRule.id ? updatedRule : r))
      : [...ruleList, updatedRule];
    setRuleList(updated);
    setEditingRule(null);
  };

  const handleDone = () => {
    onSaveRules(ruleList);
    onClose();
  };

  return (
    <FloatingWindow id={SIGNAL_SETTINGS_WINDOW_ID} onClose={onClose}>
      <div style={containerStyle}>
        <div style={dialogBodyStyle}>
          {editingRule ? (
            <RuleEditorForm
              rule={editingRule}
              allIndicators={allIndicators}
              onSave={handleSaveEdit}
              onCancel={() => setEditingRule(null)}
            />
          ) : (
            <>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
                <span style={{ fontSize: 13, color: 'var(--text-dim)' }}>Configured Signal Triggers</span>
                <button
                  type="button"
                  style={btnPrimaryStyle}
                  onClick={() => setEditingRule(createNewRule())}
                >
                  + Add Signal Rule
                </button>
              </div>

              {!ruleList.length ? (
                <div style={emptyStyle}>No signal rules configured. Click "+ Add Signal Rule" to create one.</div>
              ) : (
                <div style={ruleListContainerStyle}>
                  {ruleList.map((rule) => (
                    <div key={rule.id} style={ruleRowStyle}>
                      <label style={{ display: 'flex', alignItems: 'center', gap: 8, flex: 1, cursor: 'pointer' }}>
                        <input
                          type="checkbox"
                          checked={rule.enabled}
                          onChange={(e) => handleToggleRule(rule.id, e.target.checked)}
                        />
                        <span style={{ width: 12, height: 12, borderRadius: 2, background: rule.color ?? '#22c55e' }} />
                        <strong>{rule.label}</strong>
                      </label>
                      <button
                        type="button"
                        style={btnSecondaryStyle}
                        onClick={() => setEditingRule(rule)}
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        style={btnDangerStyle}
                        onClick={() => handleDeleteRule(rule.id)}
                      >
                        Delete
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </>
          )}
        </div>

        {!editingRule && (
          <div style={dialogFooterStyle}>
            <button type="button" style={btnSecondaryStyle} onClick={onClose}>
              Cancel
            </button>
            <button type="button" style={btnPrimaryStyle} onClick={handleDone}>
              Save & Apply
            </button>
          </div>
        )}
      </div>
    </FloatingWindow>
  );
}

/** The levels with a name. Any other number can be typed. */
const NAMED_LEVELS: ReadonlyArray<{ value: number; label: string }> = [
  { value: 0, label: '0' },
  { value: 20, label: '20 (Oversold)' },
  { value: 30, label: '30 (Oversold)' },
  { value: 50, label: '50 (Midline)' },
  { value: 70, label: '70 (Overbought)' },
  { value: 80, label: '80 (Overbought)' },
];
const OTHER_LEVEL = 'static:other';

/** A typed level, or null while it is not a number yet. */
export function readSignalLevel(text: string): number | null {
  const value = text.trim() === '' ? NaN : Number(text);
  return Number.isFinite(value) ? value : null;
}

export function RuleEditorForm({
  rule,
  allIndicators,
  onSave,
  onCancel,
}: {
  rule: ChartSignalRule;
  allIndicators: OverlayIndicator[];
  onSave: (rule: ChartSignalRule) => void;
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState<ChartSignalRule>(() => JSON.parse(JSON.stringify(rule)));
  const [asksForLevel, setAsksForLevel] = useState(false);
  const level = draft.seriesB.staticValue;
  const isOtherLevel = typeof level === 'number' && (asksForLevel || !NAMED_LEVELS.some(({ value }) => value === level));

  const indicatorNames = signalIndicatorNames(allIndicators);
  /** The indicators of this chart, and the one the rule uses when it is not among them. */
  const indicatorOptions = ({ indicatorId, staticValue, indicator }: SignalTarget) => (
    <>
      {indicatorId && typeof staticValue !== 'number' && !indicatorNames.has(indicatorId) ? (
        <option value={`ind:${indicatorId}`}>
          {indicator ? `${rememberedIndicatorName(indicator)} (not on this chart)` : 'An indicator that is not on this chart'}
        </option>
      ) : null}
      {allIndicators.length > 0 && (
        <optgroup label="Active Indicators">
          {allIndicators.map(({ id }) => <option key={id} value={`ind:${id}`}>{indicatorNames.get(id)}</option>)}
        </optgroup>
      )}
    </>
  );

  const handleTargetChange = (key: 'seriesA' | 'seriesB', valueStr: string) => {
    if (valueStr.startsWith('ind:')) {
      const targetId = valueStr.replace('ind:', '');
      setDraft((prev) => ({ ...prev, [key]: { indicatorId: targetId } }));
    } else if (valueStr.startsWith('static:')) {
      const num = Number(valueStr.replace('static:', '')) || 0;
      setDraft((prev) => ({ ...prev, [key]: { staticValue: num } }));
    } else {
      setDraft((prev) => ({ ...prev, [key]: { source: valueStr as import('@/engine/types').IndicatorSource } }));
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <label style={fieldStyle}>
        <span>Rule Label</span>
        <input
          type="text"
          value={draft.label}
          onChange={(e) => setDraft((p) => ({ ...p, label: e.target.value }))}
          style={inputTextStyle}
        />
      </label>

      <div style={grid2Style}>
        <label style={fieldStyle}>
          <span>Series A (Source)</span>
          <select
            value={formatTargetValue(draft.seriesA)}
            onChange={(e) => handleTargetChange('seriesA', e.target.value)}
            style={selectStyle}
          >
            <optgroup label="Price Data">
              <option value="close">Close</option>
              <option value="open">Open</option>
              <option value="high">High</option>
              <option value="low">Low</option>
            </optgroup>
            {indicatorOptions(draft.seriesA)}
          </select>
        </label>

        <label style={fieldStyle}>
          <span>Condition</span>
          <select
            value={draft.conditionType}
            onChange={(e) => setDraft((p) => ({ ...p, conditionType: e.target.value as SignalConditionType }))}
            style={selectStyle}
          >
            <option value="crosses_above">Crosses Above (Bullish)</option>
            <option value="crosses_below">Crosses Below (Bearish)</option>
            <option value="greater_than">Greater Than</option>
            <option value="less_than">Less Than</option>
          </select>
        </label>
      </div>

      <div style={grid2Style}>
        <label style={fieldStyle}>
          <span>Series B (Target / Threshold)</span>
          <select
            value={isOtherLevel ? OTHER_LEVEL : formatTargetValue(draft.seriesB)}
            onChange={(e) => {
              const isOther = e.target.value === OTHER_LEVEL;
              setAsksForLevel(isOther);
              handleTargetChange('seriesB', isOther ? `static:${level ?? 0}` : e.target.value);
            }}
            style={selectStyle}
          >
            <optgroup label="Price Data">
              <option value="close">Close</option>
              <option value="open">Open</option>
              <option value="high">High</option>
              <option value="low">Low</option>
            </optgroup>
            <optgroup label="Static Thresholds">
              {NAMED_LEVELS.map(({ value, label }) => <option key={value} value={`static:${value}`}>{label}</option>)}
              <option value={OTHER_LEVEL}>Other level...</option>
            </optgroup>
            {indicatorOptions(draft.seriesB)}
          </select>
        </label>

        {typeof level === 'number' && (
          <LevelField value={level} onChange={(staticValue) => setDraft((p) => ({ ...p, seriesB: { staticValue } }))} />
        )}
      </div>

      <div style={grid3Style}>
        <label style={fieldStyle}>
          <span>Marker Shape</span>
          <select
            value={draft.shape ?? 'arrow_up'}
            onChange={(e) => setDraft((p) => ({ ...p, shape: e.target.value as SignalMarkerShape }))}
            style={selectStyle}
          >
            <option value="arrow_up">Up Arrow (▲)</option>
            <option value="arrow_down">Down Arrow (▼)</option>
            <option value="circle">Circle (•)</option>
            <option value="square">Square (■)</option>
            <option value="cross">Cross (+)</option>
          </select>
        </label>

        <div style={fieldStyle}>
          <span>Color</span>
          <ColorToolbox
            value={draft.color ?? '#22c55e'}
            onChange={(color) => setDraft((p) => ({ ...p, color }))}
            ariaLabel="Signal color"
          />
        </div>

        <label style={fieldStyle}>
          <span>Position</span>
          <select
            value={draft.position ?? 'below_bar'}
            onChange={(e) => setDraft((p) => ({ ...p, position: e.target.value as SignalMarkerPosition }))}
            style={selectStyle}
          >
            <option value="below_bar">Below Bar</option>
            <option value="above_bar">Above Bar</option>
            <option value="on_series">On Series</option>
          </select>
        </label>
      </div>

      <label style={fieldStyle}>
        <span>Marker Text Badge</span>
        <input
          type="text"
          value={draft.text ?? ''}
          placeholder="e.g. BUY, SELL, CROSS"
          onChange={(e) => setDraft((p) => ({ ...p, text: e.target.value }))}
          style={inputTextStyle}
        />
      </label>

      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 12, paddingTop: 12, borderTop: '1px solid #26384d' }}>
        <button type="button" style={btnSecondaryStyle} onClick={onCancel}>
          Cancel
        </button>
        <button type="button" style={btnPrimaryStyle} onClick={() => onSave(draft)}>
          Save Rule
        </button>
      </div>
    </div>
  );
}

/** The level as a number of any size. What is typed counts once it is a number. */
function LevelField({ value, onChange }: { value: number; onChange: (value: number) => void }) {
  const [text, setText] = useState<string | null>(null);
  return (
    <label style={fieldStyle}>
      <span>Level (any number)</span>
      <input
        type="number"
        step="any"
        value={text ?? String(value)}
        aria-invalid={text !== null && readSignalLevel(text) === null}
        onChange={(e) => {
          setText(e.target.value);
          const typed = readSignalLevel(e.target.value);
          if (typed !== null) onChange(typed);
        }}
        onBlur={() => setText(null)}
        style={inputTextStyle}
      />
    </label>
  );
}

function createNewRule(): ChartSignalRule {
  return {
    id: `rule_${Date.now()}`,
    label: 'New Crossover Signal',
    enabled: true,
    conditionType: 'crosses_above',
    seriesA: { source: 'close' },
    seriesB: { staticValue: 50 },
    shape: 'arrow_up',
    color: '#22c55e',
    position: 'below_bar',
    text: 'BUY',
  };
}

function formatTargetValue(target: SignalTarget): string {
  if (typeof target.staticValue === 'number') {
    return `static:${target.staticValue}`;
  }
  if (target.indicatorId) {
    return `ind:${target.indicatorId}`;
  }
  return target.source ?? 'close';
}

const containerStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  width: '100%',
  height: '100%',
  background: 'var(--bg2)',
  color: 'var(--text)',
  overflow: 'hidden',
};

const dialogBodyStyle: CSSProperties = {
  padding: 16,
  overflowY: 'auto',
  flex: 1,
};

const dialogFooterStyle: CSSProperties = {
  padding: '12px 16px',
  borderTop: '1px solid var(--border)',
  display: 'flex',
  justifyContent: 'flex-end',
  gap: 8,
  background: 'var(--bg3)',
};

const ruleListContainerStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 8,
};

const ruleRowStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  padding: '8px 12px',
  background: 'var(--bg3)',
  borderRadius: 6,
  border: '1px solid var(--border2)',
};

const fieldStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 4,
  fontSize: 12,
  color: 'var(--text-dim)',
};

const inputTextStyle: CSSProperties = {
  background: 'var(--control-bg)',
  border: '1px solid var(--border2)',
  borderRadius: 4,
  padding: '6px 8px',
  color: 'var(--text)',
  fontSize: 13,
};

const selectStyle: CSSProperties = {
  background: 'var(--control-bg)',
  border: '1px solid var(--border2)',
  borderRadius: 4,
  padding: '6px 8px',
  color: 'var(--text)',
  fontSize: 13,
};

const grid2Style: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
  gap: 12,
};

const grid3Style: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
  gap: 12,
};

const emptyStyle: CSSProperties = {
  padding: 24,
  textAlign: 'center',
  color: 'var(--text-mute)',
  fontSize: 13,
};

const btnPrimaryStyle: CSSProperties = {
  background: 'var(--accent)',
  color: 'var(--accent-contrast)',
  border: 'none',
  borderRadius: 4,
  padding: '6px 12px',
  fontSize: 12,
  fontWeight: 600,
  cursor: 'pointer',
};

const btnSecondaryStyle: CSSProperties = {
  background: 'var(--control-bg-hover)',
  color: 'var(--text)',
  border: 'none',
  borderRadius: 4,
  padding: '6px 12px',
  fontSize: 12,
  cursor: 'pointer',
};
const btnDangerStyle: CSSProperties = {
  background: 'var(--red)',
  color: '#ffffff',
  border: 'none',
  borderRadius: 4,
  padding: '6px 12px',
  fontSize: 12,
  cursor: 'pointer',
};
