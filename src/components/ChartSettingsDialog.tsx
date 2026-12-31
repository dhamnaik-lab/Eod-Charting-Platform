import { useEffect, useMemo, useState, useRef, useId, type CSSProperties, type ReactNode, type RefObject } from 'react';
import { useDialogFocus } from '@/features/app/useDialogFocus';
import { setUiPreferences, useUiPreference } from '@/features/app/uiPreferences';
import { isIntradayChartTimeframe, isTradeBuiltChartTimeframe } from '@/engine/chartTimeframeKind';
import { setAllChartValueLabelVisibility } from '@/engine/valueLabelSettings';
import {
  createChartSettingsDraft,
  getChartSettingsChanges,
  type ChartSettingsChanges,
  type ChartSettingsDraft,
} from '@/features/charts/chartSettingsDraftService';
import type { InstrumentKey } from '@/platform';
import type {
  ChartEventVisibility,
  ChartMarkerEventType,
  ChartTimeframe,
  ChartType,
  ChartVisualSettings,
  ChartValueLabelSettings,
  FutureMarginMode,
  RenkoSettings,
} from '@/engine/types';
import {
  DEFAULT_RENKO_SETTINGS,
  DEFAULT_RENKO_BRICK_SIZE,
  MIN_RENKO_ATR_PERIOD,
  MIN_RENKO_BRICK_SIZE,
  MIN_RENKO_PERCENT,
  normalizeRenkoSettings,
} from '@/features/charts/chartTypeTransformService';
import {
  formatAlertCondition,
  formatAlertFrequency,
  formatAlertRuleName,
  type EodAlertFrequency,
  type EodAlertRule,
} from '@/features/alerts/eodAlerts';
import { useAlertSettings } from '@/features/alerts/useAlertSettings';
import { ColorToolbox } from '@/components/common/ColorToolbox';

type SettingsSection = 'Symbol' | 'Axis value labels' | 'Scales and lines' | 'Canvas' | 'Alerts' | 'Events';

export interface ChartSettingsDialogProps extends ChartSettingsDraft {
  chartType: ChartType;
  /** The time frame of the chart, for what its Renko settings mean there. */
  timeframe: ChartTimeframe;
  renkoSettings: RenkoSettings;
  priceAutoFit: boolean;
  allPanesAutoFit: boolean;
  instrument: InstrumentKey | null;
  onSave: (chartType: ChartType, renkoSettings: RenkoSettings, changes: ChartSettingsChanges) => string | null;
  onAutoFitPriceScale: () => void;
  onFitAllPanes: () => void;
  onClose: () => void;
  /** PW2: rendered inside its FloatingWindow (`ChartSettingsWindow`): no backdrop, title bar or focus trap. */
  embedded?: boolean;
}

export function ChartSettingsDialog({
  chartType,
  timeframe,
  renkoSettings,
  visualSettings,
  showVolume,
  priceAutoFit,
  allPanesAutoFit,
  adjustedMode,
  includeDividendAdjustments,
  includeRightsAdjustments,
  logScale,
  invertPriceScale,
  valueLabelSettings,
  showLeftAxis,
  futureMarginMode,
  chartEventVisibility,
  instrument,
  onSave,
  onAutoFitPriceScale,
  onFitAllPanes,
  onClose,
  embedded = false,
}: ChartSettingsDialogProps) {
  const normalizedInitialRenkoSettings = useMemo(
    () => normalizeRenkoSettings(renkoSettings ?? DEFAULT_RENKO_SETTINGS),
    [renkoSettings],
  );
  const [draftSettings, setDraftSettings] = useState(() => createChartSettingsDraft({
    visualSettings, showVolume, adjustedMode, includeDividendAdjustments,
    includeRightsAdjustments, logScale, invertPriceScale, valueLabelSettings,
    showLeftAxis, futureMarginMode, chartEventVisibility,
  }));
  const initialSettingsRef = useRef(draftSettings);
  // Settings for all charts, so they are not part of the chart's own draft. Null: not touched here.
  const savedBarCompression = useUiPreference('barCompression');
  const [draftBarCompression, setDraftBarCompression] = useState<boolean | null>(null);
  const savedIndexFuturesVolume = useUiPreference('indexFuturesVolume');
  const [draftIndexFuturesVolume, setDraftIndexFuturesVolume] = useState<boolean | null>(null);
  const saveForAllCharts = () => {
    const barCompression = draftBarCompression ?? savedBarCompression;
    const indexFuturesVolume = draftIndexFuturesVolume ?? savedIndexFuturesVolume;
    if (barCompression === savedBarCompression && indexFuturesVolume === savedIndexFuturesVolume) return;
    // In one write: of two at the same time, one could be lost.
    void setUiPreferences({ barCompression, indexFuturesVolume });
  };
  const editDraft = (patch: Partial<ChartSettingsDraft>) =>
    setDraftSettings((current) => ({ ...current, ...patch }));
  const editVisualSettings = (patch: Partial<ChartVisualSettings>) =>
    setDraftSettings((current) => ({
      ...current, visualSettings: { ...current.visualSettings, ...patch },
    }));
  const editValueLabelSettings = (patch: Partial<ChartValueLabelSettings>) =>
    setDraftSettings((current) => ({
      ...current, valueLabelSettings: { ...current.valueLabelSettings, ...patch },
    }));
  const [activeSection, setActiveSection] = useState<SettingsSection>('Symbol');
  const [draftChartType, setDraftChartType] = useState<ChartType>(chartType);
  const [draftRenkoSettings, setDraftRenkoSettings] = useState<RenkoSettings>(normalizedInitialRenkoSettings);
  const [draftValue, setDraftValue] = useState(() => String(getRenkoModeValue(normalizedInitialRenkoSettings)));
  const [valueError, setValueError] = useState<string | null>(null);

  const allValueLabelsEnabled =
    draftSettings.valueLabelSettings.showSymbolNameLabel &&
    draftSettings.valueLabelSettings.showSymbolLastPrice &&
    draftSettings.valueLabelSettings.showSymbolPreviousClose &&
    draftSettings.valueLabelSettings.showHighLowPriceLabels &&
    draftSettings.valueLabelSettings.showIndicatorNameLabels &&
    draftSettings.valueLabelSettings.showOverlayIndicatorValues &&
    draftSettings.valueLabelSettings.showCompareValues &&
    draftSettings.valueLabelSettings.showIndicatorPaneValues;

  useEffect(() => {
    const nextRenkoSettings = normalizeRenkoSettings(renkoSettings ?? DEFAULT_RENKO_SETTINGS);
    setDraftChartType(chartType);
    setDraftRenkoSettings(nextRenkoSettings);
    setDraftValue(String(getRenkoModeValue(nextRenkoSettings)));
    setValueError(null);
  }, [chartType, renkoSettings]);

  const dialogRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  // PW2: inside its window the FloatingWindow handles focus and Escape.
  useDialogFocus(dialogRef, onClose, true, !embedded);
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || !dialogRef.current?.contains(event.target as Node)) return;
      if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
        applyDraft();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  });

  const updateRenkoSettings = (settings: Partial<RenkoSettings>) => {
    setDraftRenkoSettings((current) => ({ ...current, ...settings }));
    setValueError(null);
  };

  const setRenkoMode = (boxSizeMode: RenkoSettings['boxSizeMode']) => {
    setDraftRenkoSettings((current) => {
      const nextSettings = {
        ...current,
        boxSizeMode,
        ...(boxSizeMode === 'traditional' && current.boxSizeMode !== 'traditional'
          ? { boxSize: DEFAULT_RENKO_BRICK_SIZE }
          : {}),
      };
      setDraftValue(String(getRenkoModeValue(nextSettings)));
      setValueError(null);
      return nextSettings;
    });
  };

  const setDraftChartTypeWithDefaults = (nextChartType: ChartType) => {
    setDraftChartType(nextChartType);
    setValueError(null);
    if (nextChartType !== 'renko' || draftChartType === 'renko') {
      return;
    }

    setDraftRenkoSettings((current) => {
      if (current.boxSizeMode !== 'traditional') {
        setDraftValue(String(getRenkoModeValue(current)));
        return current;
      }

      const nextSettings = {
        ...current,
        boxSize: chartType === 'renko' ? current.boxSize : DEFAULT_RENKO_BRICK_SIZE,
      };
      setDraftValue(String(getRenkoModeValue(nextSettings)));
      return nextSettings;
    });
  };

  const applyDraft = () => {
    if (draftChartType !== 'renko') {
      const error = onSave(draftChartType, normalizeRenkoSettings(draftRenkoSettings), getChartSettingsChanges(initialSettingsRef.current, draftSettings));
      if (error) {
        setValueError(error);
        return;
      }
      saveForAllCharts();
      return;
    }

    const nextValue = Number(draftValue);
    const minimum = getRenkoModeMinimum(draftRenkoSettings);
    if (!Number.isFinite(nextValue) || nextValue < minimum) {
      setValueError(`${getRenkoValueLabel(draftRenkoSettings)} must be ${minimum} or higher.`);
      return;
    }

    const normalizedValue = draftRenkoSettings.boxSizeMode === 'atr'
      ? Math.max(MIN_RENKO_ATR_PERIOD, Math.round(nextValue))
      : Number(nextValue.toFixed(4));
    const nextRenkoSettings = normalizeRenkoSettings({
      ...draftRenkoSettings,
      ...getRenkoModePatch(draftRenkoSettings, normalizedValue),
    });
    const error = onSave(draftChartType, nextRenkoSettings, getChartSettingsChanges(initialSettingsRef.current, draftSettings));
    if (error) {
      setValueError(error);
      return;
    }
    saveForAllCharts();
  };

  return (
    <ChartSettingsFrame embedded={embedded} dialogRef={dialogRef} titleId={titleId} onClose={onClose}>
        {embedded ? null : (
          <div style={headerStyle}>
            <div id={titleId} style={titleStyle}>Chart Settings</div>
            <button type="button" style={closeButtonStyle} onClick={onClose} aria-label="Close chart settings">
              x
            </button>
          </div>
        )}

        <div style={bodyStyle}>
          <nav style={sidebarStyle} aria-label="Chart settings sections">
            {SETTINGS_SECTIONS.map((section) => (
              <button
                key={section}
                type="button"
                style={sidebarButtonStyle(section === activeSection)}
                onClick={() => setActiveSection(section)}
              >
                <span style={sidebarGlyphStyle}>{getSectionGlyph(section)}</span>
                <span>{section}</span>
              </button>
            ))}
          </nav>

          <div style={contentStyle}>
            {activeSection === 'Symbol' ? (
              <SymbolSettings
                draftChartType={draftChartType}
                timeframe={timeframe}
                draftRenkoSettings={draftRenkoSettings}
                draftValue={draftValue}
                valueError={valueError}
                onSetDraftChartType={setDraftChartTypeWithDefaults}
                onSetRenkoMode={setRenkoMode}
                onSetDraftValue={setDraftValue}
                onUpdateRenkoSettings={updateRenkoSettings}
                visualSettings={draftSettings.visualSettings}
                onSetChartVisualSettings={editVisualSettings}
              />
            ) : null}
            {activeSection === 'Axis value labels' ? (
              <AxisValueLabelSettings
                allValueLabelsEnabled={allValueLabelsEnabled}
                valueLabelSettings={draftSettings.valueLabelSettings}
                onSetShowValueLabels={(show) => editValueLabelSettings(
                  setAllChartValueLabelVisibility(show, draftSettings.valueLabelSettings),
                )}
                onSetValueLabelSettings={editValueLabelSettings}
              />
            ) : null}
            {activeSection === 'Scales and lines' ? (
              <ScalesAndLinesSettings
                priceAutoFit={priceAutoFit}
                allPanesAutoFit={allPanesAutoFit}
                logScale={draftSettings.logScale}
                invertPriceScale={draftSettings.invertPriceScale}
                showLeftAxis={draftSettings.showLeftAxis}
                futureMarginMode={draftSettings.futureMarginMode}
                adjustedMode={draftSettings.adjustedMode}
                includeDividendAdjustments={draftSettings.includeDividendAdjustments}
                includeRightsAdjustments={draftSettings.includeRightsAdjustments}
                onAutoFitPriceScale={onAutoFitPriceScale}
                onFitAllPanes={onFitAllPanes}
                onSetLogScale={(logScale) => editDraft({ logScale })}
                onSetInvertPriceScale={(invertPriceScale) => editDraft({ invertPriceScale })}
                onSetShowLeftAxis={(showLeftAxis) => editDraft({ showLeftAxis })}
                onSetFutureMarginMode={(futureMarginMode) => editDraft({ futureMarginMode })}
                onSetAdjustedMode={(adjustedMode) => editDraft({ adjustedMode })}
                onSetIncludeDividendAdjustments={(includeDividendAdjustments) => editDraft({ includeDividendAdjustments })}
                onSetIncludeRightsAdjustments={(includeRightsAdjustments) => editDraft({ includeRightsAdjustments })}
              />
            ) : null}
            {activeSection === 'Canvas' ? (
              <CanvasSettings
                showVolume={draftSettings.showVolume}
                visualSettings={draftSettings.visualSettings}
                barCompression={draftBarCompression ?? savedBarCompression}
                onSetBarCompression={setDraftBarCompression}
                indexFuturesVolume={draftIndexFuturesVolume ?? savedIndexFuturesVolume}
                onSetIndexFuturesVolume={setDraftIndexFuturesVolume}
                onSetShowVolume={(showVolume) => editDraft({ showVolume })}
                onSetChartVisualSettings={editVisualSettings}
              />
            ) : null}
            {activeSection === 'Alerts' ? (
              <AlertsSettings instrument={instrument} />
            ) : null}
            {activeSection === 'Events' ? (
              <EventsSettings
                chartEventVisibility={draftSettings.chartEventVisibility}
                onToggleChartEventVisibility={(eventType) => setDraftSettings((current) => ({
                  ...current,
                  chartEventVisibility: {
                    ...current.chartEventVisibility,
                    [eventType]: current.chartEventVisibility[eventType] === false,
                  },
                }))}
              />
            ) : null}
          </div>
        </div>

        <div style={footerStyle}>
          <span style={{ color: 'var(--muted)', fontSize: 11, marginRight: 'auto' }}>
            Chart changes apply on OK. Auto-fit and alert edits apply immediately.
          </span>
          <button type="button" style={secondaryButtonStyle} onClick={onClose}>
            Cancel
          </button>
          <button type="button" style={primaryButtonStyle} onClick={applyDraft}>
            OK
          </button>
        </div>
    </ChartSettingsFrame>
  );
}

/**
 * PW2: the stand-alone modal (backdrop, dialog role) or, when embedded in its window, a plain
 * panel that fills the window body.
 */
function ChartSettingsFrame({
  embedded,
  dialogRef,
  titleId,
  onClose,
  children,
}: {
  embedded: boolean;
  dialogRef: RefObject<HTMLDivElement>;
  titleId: string;
  onClose: () => void;
  children: ReactNode;
}) {
  if (embedded) {
    return (
      <div ref={dialogRef} tabIndex={-1} style={embeddedPanelStyle}>
        {children}
      </div>
    );
  }
  return (
    <div style={backdropStyle} onMouseDown={onClose}>
      <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}
        style={dialogStyle} onMouseDown={(event) => event.stopPropagation()}>
        {children}
      </div>
    </div>
  );
}

/** What the source and the size of the bricks mean on the time frame of the chart. */
export function renkoNotes(
  { priceSource, boxSizeMode }: Pick<RenkoSettings, 'priceSource' | 'boxSizeMode'>,
  timeframe: ChartTimeframe,
): { source: string; size: string | null } {
  const fromTrades = priceSource === 'every_price' && isTradeBuiltChartTimeframe(timeframe);
  const source = fromTrades
    ? 'A brick is there as soon as the price has reached it, and it stays.'
    : 'A brick is finished when its bar is finished. Until then it is drawn in the colors of a projection.';
  if (!isIntradayChartTimeframe(timeframe)) return { source, size: null };
  const sizes: Record<RenkoSettings['boxSizeMode'], string> = {
    traditional: 'Bricks are at multiples of their size and go on from day to day.',
    percent: 'The size is that part of the close of the day before, and the same for the whole day.',
    atr: `The size is the average range of the ${fromTrades ? '1-minute ' : ''}bars of the whole day before, and the same for the whole day. The length only counts on the first day of a symbol.`,
  };
  return { source, size: sizes[boxSizeMode] };
}

function SymbolSettings({
  draftChartType,
  timeframe,
  draftRenkoSettings,
  draftValue,
  valueError,
  onSetDraftChartType,
  onSetRenkoMode,
  onSetDraftValue,
  onUpdateRenkoSettings,
  visualSettings,
  onSetChartVisualSettings,
}: {
  draftChartType: ChartType;
  timeframe: ChartTimeframe;
  draftRenkoSettings: RenkoSettings;
  draftValue: string;
  valueError: string | null;
  onSetDraftChartType: (chartType: ChartType) => void;
  onSetRenkoMode: (mode: RenkoSettings['boxSizeMode']) => void;
  onSetDraftValue: (value: string) => void;
  onUpdateRenkoSettings: (settings: Partial<RenkoSettings>) => void;
  visualSettings: ChartVisualSettings;
  onSetChartVisualSettings: (settings: Partial<ChartVisualSettings>) => void;
}) {
  const notes = renkoNotes(draftRenkoSettings, timeframe);
  return (
    <>
      <div style={sectionEyebrowStyle}>Symbol</div>
      <label style={fieldRowStyle}>
        <span style={fieldNameStyle}>Chart type</span>
        <select
          value={draftChartType}
          onChange={(event) => onSetDraftChartType(event.target.value as ChartType)}
          style={fieldControlStyle}
        >
          {CHART_TYPE_OPTIONS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </label>

      <div style={sectionEyebrowStyle}>Renko</div>
      {draftChartType === 'renko' ? (
        <>
          <label style={fieldRowStyle}>
            <span style={fieldNameStyle}>Source</span>
            <select
              value={draftRenkoSettings.priceSource}
              onChange={(event) => onUpdateRenkoSettings({ priceSource: event.target.value as RenkoSettings['priceSource'] })}
              style={fieldControlStyle}
            >
              <option value="every_price">Every price</option>
              <option value="bar_close">Close</option>
              <option value="high_low">OHLC</option>
            </select>
          </label>
          <div style={alertHelpStyle}>{notes.source}</div>
          <label style={fieldRowStyle}>
            <span style={fieldNameStyle}>Box size assignment method</span>
            <select
              value={draftRenkoSettings.boxSizeMode}
              onChange={(event) => onSetRenkoMode(event.target.value as RenkoSettings['boxSizeMode'])}
              style={fieldControlStyle}
            >
              <option value="atr">ATR</option>
              <option value="traditional">Traditional</option>
              <option value="percent">Percentage (LTP)</option>
            </select>
          </label>
          <label style={fieldRowStyle}>
            <span style={fieldNameStyle}>{getRenkoValueLabel(draftRenkoSettings)}</span>
            <input
              type="text"
              inputMode="decimal"
              value={draftValue}
              onChange={(event) => onSetDraftValue(event.target.value)}
              style={fieldControlStyle}
            />
          </label>
          {valueError ? <div style={errorStyle}>{valueError}</div> : null}
          {notes.size !== null ? <div style={alertHelpStyle}>{notes.size}</div> : (
            // The bricks of an intraday chart are always at multiples of their size.
            <label style={fieldRowStyle}>
              <span style={fieldNameStyle}>Anchor</span>
              <select
                value={draftRenkoSettings.anchorPolicy}
                onChange={(event) => onUpdateRenkoSettings({ anchorPolicy: event.target.value as RenkoSettings['anchorPolicy'] })}
                style={fieldControlStyle}
              >
                <option value="first_close">First close</option>
                <option value="rounded_to_box">Rounded to box</option>
              </select>
            </label>
          )}
          <ToggleRow
            label="Wicks"
            checked={draftRenkoSettings.showWicks}
            onChange={(checked) => onUpdateRenkoSettings({ showWicks: checked })}
          />
          {draftRenkoSettings.showWicks ? (
            <label style={fieldRowStyle}>
              <span style={fieldNameStyle}>Wick mode</span>
              <select
                value={draftRenkoSettings.wickMode}
                onChange={(event) => onUpdateRenkoSettings({ wickMode: event.target.value as RenkoSettings['wickMode'] })}
                style={fieldControlStyle}
              >
                <option value="reversal_attempt">Reversal attempt</option>
                <option value="source_range">Full source range</option>
              </select>
            </label>
          ) : null}
          <ToggleRow
            label="Include incomplete brick"
            checked={draftRenkoSettings.includeIncompleteBrick}
            onChange={(checked) => onUpdateRenkoSettings({ includeIncompleteBrick: checked })}
          />
          <div style={sectionEyebrowStyle}>Bar colors</div>
          <ColorEditRow
            label="Up bars"
            value={visualSettings.renkoUpColor}
            onChange={(renkoUpColor) => onSetChartVisualSettings({ renkoUpColor })}
          />
          <ColorEditRow
            label="Down bars"
            value={visualSettings.renkoDownColor}
            onChange={(renkoDownColor) => onSetChartVisualSettings({ renkoDownColor })}
          />
          <ColorEditRow
            label="Projection up bars"
            value={visualSettings.renkoProjectionUpColor}
            borderColor={visualSettings.renkoProjectionUpBorderColor}
            onChange={(renkoProjectionUpColor) => onSetChartVisualSettings({ renkoProjectionUpColor })}
          />
          <ColorEditRow
            label="Projection up border"
            value={visualSettings.renkoProjectionUpBorderColor}
            onChange={(renkoProjectionUpBorderColor) => onSetChartVisualSettings({ renkoProjectionUpBorderColor })}
          />
          <ColorEditRow
            label="Projection down bars"
            value={visualSettings.renkoProjectionDownColor}
            borderColor={visualSettings.renkoProjectionDownBorderColor}
            onChange={(renkoProjectionDownColor) => onSetChartVisualSettings({ renkoProjectionDownColor })}
          />
          <ColorEditRow
            label="Projection down border"
            value={visualSettings.renkoProjectionDownBorderColor}
            onChange={(renkoProjectionDownBorderColor) => onSetChartVisualSettings({ renkoProjectionDownBorderColor })}
          />
          <ColorEditRow
            label="Up wicks"
            value={visualSettings.renkoWickUpColor}
            onChange={(renkoWickUpColor) => onSetChartVisualSettings({ renkoWickUpColor })}
          />
          <ColorEditRow
            label="Down wicks"
            value={visualSettings.renkoWickDownColor}
            onChange={(renkoWickDownColor) => onSetChartVisualSettings({ renkoWickDownColor })}
          />
        </>
      ) : (
        <div style={emptyStateStyle}>Select Renko as the chart type to edit brick settings.</div>
      )}
    </>
  );
}

function AxisValueLabelSettings({
  allValueLabelsEnabled,
  valueLabelSettings,
  onSetShowValueLabels,
  onSetValueLabelSettings,
}: {
  allValueLabelsEnabled: boolean;
  valueLabelSettings: ChartValueLabelSettings;
  onSetShowValueLabels: (show: boolean) => void;
  onSetValueLabelSettings: (settings: Partial<ChartValueLabelSettings>) => void;
}) {
  return (
    <>
      <div style={sectionEyebrowStyle}>Axis value labels</div>
      <ToggleRow label="Show all axis value labels" checked={allValueLabelsEnabled} onChange={onSetShowValueLabels} />
      <ToggleRow
        label="Symbol name"
        checked={valueLabelSettings.showSymbolNameLabel}
        onChange={(checked) => onSetValueLabelSettings({ showSymbolNameLabel: checked })}
      />
      <ToggleRow
        label="Last price"
        checked={valueLabelSettings.showSymbolLastPrice}
        onChange={(checked) => onSetValueLabelSettings({ showSymbolLastPrice: checked })}
      />
      <ToggleRow
        label="Previous close"
        checked={valueLabelSettings.showSymbolPreviousClose}
        onChange={(checked) => onSetValueLabelSettings({ showSymbolPreviousClose: checked })}
      />
      <ToggleRow
        label="High and low"
        checked={valueLabelSettings.showHighLowPriceLabels}
        onChange={(checked) => onSetValueLabelSettings({ showHighLowPriceLabels: checked })}
      />
      <ToggleRow
        label="Indicator names"
        checked={valueLabelSettings.showIndicatorNameLabels}
        onChange={(checked) => onSetValueLabelSettings({ showIndicatorNameLabels: checked })}
      />
      <ToggleRow
        label="Overlay indicator values"
        checked={valueLabelSettings.showOverlayIndicatorValues}
        onChange={(checked) => onSetValueLabelSettings({ showOverlayIndicatorValues: checked })}
      />
      <ToggleRow
        label="Compare values"
        checked={valueLabelSettings.showCompareValues}
        onChange={(checked) => onSetValueLabelSettings({ showCompareValues: checked })}
      />
      <ToggleRow
        label="Indicator pane values"
        checked={valueLabelSettings.showIndicatorPaneValues}
        onChange={(checked) => onSetValueLabelSettings({ showIndicatorPaneValues: checked })}
      />
      <ToggleRow
        label="No overlapping labels"
        checked={valueLabelSettings.noOverlappingLabels}
        onChange={(checked) => onSetValueLabelSettings({ noOverlappingLabels: checked })}
      />
    </>
  );
}

function ScalesAndLinesSettings({
  priceAutoFit,
  allPanesAutoFit,
  logScale,
  invertPriceScale,
  showLeftAxis,
  futureMarginMode,
  adjustedMode,
  includeDividendAdjustments,
  includeRightsAdjustments,
  onAutoFitPriceScale,
  onFitAllPanes,
  onSetLogScale,
  onSetInvertPriceScale,
  onSetShowLeftAxis,
  onSetFutureMarginMode,
  onSetAdjustedMode,
  onSetIncludeDividendAdjustments,
  onSetIncludeRightsAdjustments,
}: {
  priceAutoFit: boolean;
  allPanesAutoFit: boolean;
  logScale: boolean;
  invertPriceScale: boolean;
  showLeftAxis: boolean;
  futureMarginMode: FutureMarginMode;
  adjustedMode: boolean;
  includeDividendAdjustments: boolean;
  includeRightsAdjustments: boolean;
  onAutoFitPriceScale: () => void;
  onFitAllPanes: () => void;
  onSetLogScale: (enabled: boolean) => void;
  onSetInvertPriceScale: (enabled: boolean) => void;
  onSetShowLeftAxis: (show: boolean) => void;
  onSetFutureMarginMode: (mode: FutureMarginMode) => void;
  onSetAdjustedMode: (adjusted: boolean) => void;
  onSetIncludeDividendAdjustments: (enabled: boolean) => void;
  onSetIncludeRightsAdjustments: (enabled: boolean) => void;
}) {
  return (
    <>
      <div style={sectionEyebrowStyle}>Scale range</div>
      <ActionRow label="Auto fit price pane" state={priceAutoFit ? 'On' : 'Reset'} active={priceAutoFit} onClick={onAutoFitPriceScale} />
      <ActionRow label="Fit all panes" state={allPanesAutoFit ? 'On' : 'Reset'} active={allPanesAutoFit} onClick={onFitAllPanes} />

      <div style={sectionEyebrowStyle}>Scale mode</div>
      <ChoiceRow label="Regular" active={!logScale} onClick={() => onSetLogScale(false)} />
      <ChoiceRow label="Logarithmic" active={logScale} onClick={() => onSetLogScale(true)} />
      <ToggleRow label="Invert scale" checked={invertPriceScale} onChange={onSetInvertPriceScale} />
      <ToggleRow label="Show left-axis price scale" checked={showLeftAxis} onChange={onSetShowLeftAxis} />

      <div style={sectionEyebrowStyle}>Future bar space</div>
      <ChoiceRow label="Tight" detail="4 bars" active={futureMarginMode === 'tight'} onClick={() => onSetFutureMarginMode('tight')} />
      <ChoiceRow label="Normal" detail="8 bars" active={futureMarginMode === 'normal'} onClick={() => onSetFutureMarginMode('normal')} />
      <ChoiceRow label="Wide" detail="12 bars" active={futureMarginMode === 'wide'} onClick={() => onSetFutureMarginMode('wide')} />

      <div style={sectionEyebrowStyle}>Price data</div>
      <ChoiceRow label="Raw prices" active={!adjustedMode} onClick={() => onSetAdjustedMode(false)} />
      <ChoiceRow label="Adjusted prices" active={adjustedMode} onClick={() => onSetAdjustedMode(true)} />
      <ToggleRow label="Include dividend adjustments" checked={includeDividendAdjustments} onChange={onSetIncludeDividendAdjustments} />
      <ToggleRow label="Include rights adjustments" checked={includeRightsAdjustments} onChange={onSetIncludeRightsAdjustments} />
    </>
  );
}

function CanvasSettings({
  showVolume,
  visualSettings,
  barCompression,
  onSetBarCompression,
  indexFuturesVolume,
  onSetIndexFuturesVolume,
  onSetShowVolume,
  onSetChartVisualSettings,
}: {
  showVolume: boolean;
  visualSettings: ChartVisualSettings;
  barCompression: boolean;
  onSetBarCompression: (enabled: boolean) => void;
  indexFuturesVolume: boolean;
  onSetIndexFuturesVolume: (enabled: boolean) => void;
  onSetShowVolume: (show: boolean) => void;
  onSetChartVisualSettings: (settings: Partial<ChartVisualSettings>) => void;
}) {
  const crosshairDataPanel = useUiPreference('crosshairDataPanel');
  return (
    <>
      <div style={sectionEyebrowStyle}>Canvas overlays</div>
      <ToggleRow label="Volume" checked={showVolume} onChange={onSetShowVolume} />
      <ToggleRow
        label="Grid"
        checked={visualSettings.gridVisible}
        onChange={(gridVisible) => onSetChartVisualSettings({ gridVisible })}
      />
      <ColorEditRow
        label="Grid color"
        value={visualSettings.gridColor}
        onChange={(gridColor) => onSetChartVisualSettings({ gridColor })}
      />
      <ColorEditRow
        label="Major grid color"
        value={visualSettings.gridMajorColor}
        onChange={(gridMajorColor) => onSetChartVisualSettings({ gridMajorColor })}
      />
      <ColorEditRow
        label="Background"
        value={visualSettings.backgroundColor}
        onChange={(backgroundColor) => onSetChartVisualSettings({ backgroundColor })}
      />

      <div style={sectionEyebrowStyle}>Pointer overlays</div>
      <ToggleRow
        label="Crosshair"
        checked={visualSettings.crosshairVisible}
        onChange={(crosshairVisible) => onSetChartVisualSettings({ crosshairVisible })}
      />
      <ColorEditRow
        label="Crosshair color"
        value={visualSettings.crosshairColor}
        onChange={(crosshairColor) => onSetChartVisualSettings({ crosshairColor })}
      />
      <ToggleRow
        label="Floating data panel"
        checked={crosshairDataPanel}
        onChange={(enabled) => setUiPreferences({ crosshairDataPanel: enabled })}
      />
      <ToggleRow
        label="Watermark"
        checked={visualSettings.watermarkVisible}
        onChange={(watermarkVisible) => onSetChartVisualSettings({ watermarkVisible })}
      />
      <ColorEditRow
        label="Watermark color"
        value={visualSettings.watermarkColor}
        onChange={(watermarkColor) => onSetChartVisualSettings({ watermarkColor })}
      />

      <div style={sectionEyebrowStyle}>Volume of an index (all charts)</div>
      <ToggleRow
        label="Intraday: show the volume of its nearest future"
        checked={indexFuturesVolume}
        onChange={onSetIndexFuturesVolume}
      />

      <div style={sectionEyebrowStyle}>Performance (all charts)</div>
      <ToggleRow
        label="Bar compression (merge bars narrower than one pixel)"
        checked={barCompression}
        onChange={onSetBarCompression}
      />
    </>
  );
}

function AlertsSettings({
  instrument,
}: {
  instrument: InstrumentKey | null;
}) {
  const { settings, loadError, changeRules } = useAlertSettings(true);
  const [message, setMessage] = useState('');
  const status = loadError || (settings ? message : 'Loading alert rules...');

  const chartRules = useMemo(
    () => (settings?.eodAlertRules ?? []).filter((rule) => isRuleForInstrument(rule, instrument)),
    [settings?.eodAlertRules, instrument],
  );

  const updateRule = async (ruleId: string, patch: Partial<EodAlertRule>) => {
    const now = new Date().toISOString();
    setMessage('Alert rule updated.');
    try {
      await changeRules((rules) =>
        rules.map((rule) => (rule.id === ruleId ? { ...rule, ...patch, updatedAt: now } : rule)),
      );
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Failed to save alert rules.');
    }
  };

  return (
    <>
      <div style={sectionEyebrowStyle}>EOD scan alerts</div>
      <div style={alertHelpStyle}>
        Alerts evaluate on completed EOD bars when the Scanner runs. Create new alerts from chart or indicator context menus.
      </div>
      {!instrument ? <div style={emptyStateStyle}>Load a chart symbol before reviewing chart-specific alerts.</div> : null}
      {status ? <div style={alertStatusStyle}>{status}</div> : null}
      {chartRules.length === 0 ? (
        <div style={emptyStateStyle}>No alert rules for this chart.</div>
      ) : (
        <div style={alertListStyle}>
          {chartRules.map((rule) => (
            <div key={rule.id} style={alertCardStyle}>
              <label style={alertCheckRowStyle}>
                <input
                  type="checkbox"
                  checked={rule.enabled}
                  onChange={(event) => void updateRule(rule.id, { enabled: event.target.checked })}
                />
                <span>{rule.enabled ? 'Enabled' : 'Disabled'}</span>
              </label>
              <div style={alertNameDisplayStyle}>{formatAlertRuleName(rule)}</div>
              <select
                style={fieldControlStyle}
                value={rule.frequency}
                onChange={(event) =>
                  void updateRule(rule.id, { frequency: event.target.value as EodAlertFrequency })
                }
                title="Alert frequency"
              >
                <option value="once">Once</option>
                <option value="once_per_symbol_date">Once per symbol/date</option>
                <option value="every_scan">Every scan</option>
                <option value="once_until_reset">Once until reset</option>
              </select>
              <div style={alertHelpStyle}>{formatAlertCondition(rule)}</div>
              <input
                type="text"
                style={alertMessageInputStyle}
                placeholder="Message"
                value={rule.message ?? ''}
                onChange={(event) => void updateRule(rule.id, { message: event.target.value })}
              />
              <div style={alertCardFooterStyle}>
                <span>{formatAlertCondition(rule)} | {formatAlertFrequency(rule.frequency, rule.scope)}</span>
              </div>
            </div>
          ))}
        </div>
      )}
    </>
  );
}

function EventsSettings({
  chartEventVisibility,
  onToggleChartEventVisibility,
}: {
  chartEventVisibility: ChartEventVisibility;
  onToggleChartEventVisibility: (eventType: ChartMarkerEventType) => void;
}) {
  return (
    <>
      <div style={sectionEyebrowStyle}>Corporate action markers</div>
      {CHART_EVENT_OPTIONS.map((eventType) => (
        <ToggleRow
          key={eventType}
          label={getChartEventLabel(eventType)}
          checked={chartEventVisibility[eventType] !== false}
          onChange={() => onToggleChartEventVisibility(eventType)}
        />
      ))}
    </>
  );
}

function ToggleRow({ label, checked, onChange }: { label: string; checked: boolean; onChange: (checked: boolean) => void }) {
  return (
    <label style={toggleRowStyle}>
      <span>{label}</span>
      <input type="checkbox" checked={checked} onChange={(event) => onChange(event.target.checked)} />
    </label>
  );
}

function ColorEditRow({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  borderColor?: string;
  onChange: (value: string) => void;
}) {
  return (
    <div style={colorPreviewRowStyle}>
      <span>{label}</span>
      <ColorToolbox
        value={value}
        onChange={onChange}
        label={label}
        allowAlpha={true}
        ariaLabel={`${label} color`}
      />
    </div>
  );
}

function ActionRow({
  label,
  state,
  active,
  onClick,
}: {
  label: string;
  state: string;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button type="button" style={actionRowStyle(active)} onClick={onClick}>
      <span>{label}</span>
      <span style={rowStateStyle}>{state}</span>
    </button>
  );
}

function ChoiceRow({ label, detail, active, onClick }: { label: string; detail?: string; active: boolean; onClick: () => void }) {
  return (
    <button type="button" style={choiceRowStyle(active)} onClick={onClick}>
      <span>{label}</span>
      <span style={rowStateStyle}>{detail ?? (active ? 'Active' : '')}</span>
    </button>
  );
}

function getRenkoModeValue(settings: RenkoSettings): number {
  switch (settings.boxSizeMode) {
    case 'traditional':
      return settings.boxSize || DEFAULT_RENKO_BRICK_SIZE;
    case 'percent':
      return settings.percent;
    case 'atr':
      return settings.atrPeriod;
  }
}

function getRenkoModeMinimum(settings: RenkoSettings): number {
  switch (settings.boxSizeMode) {
    case 'traditional':
      return MIN_RENKO_BRICK_SIZE;
    case 'percent':
      return MIN_RENKO_PERCENT;
    case 'atr':
      return MIN_RENKO_ATR_PERIOD;
  }
}

function getRenkoModePatch(settings: RenkoSettings, value: number): Partial<RenkoSettings> {
  switch (settings.boxSizeMode) {
    case 'traditional':
      return { boxSize: value };
    case 'percent':
      return { percent: value };
    case 'atr':
      return { atrPeriod: value };
  }
}

function getRenkoValueLabel(settings: RenkoSettings): string {
  switch (settings.boxSizeMode) {
    case 'traditional':
      return 'Box size';
    case 'percent':
      return 'Percentage (LTP)';
    case 'atr':
      return 'ATR length';
  }
}

function getSectionGlyph(section: SettingsSection): string {
  switch (section) {
    case 'Symbol':
      return '|';
    case 'Axis value labels':
      return '-';
    case 'Scales and lines':
      return '+';
    case 'Canvas':
      return '/';
    case 'Alerts':
      return '!';
    case 'Events':
      return '#';
  }
}

function getChartEventLabel(eventType: ChartMarkerEventType): string {
  switch (eventType) {
    case 'BONUS':
      return 'Bonus';
    case 'SPLIT':
      return 'Split';
    case 'DIVIDEND':
      return 'Dividend';
    case 'RIGHTS':
      return 'Rights';
    case 'DEMERGER':
      return 'Demerger';
    case 'NAME_CHANGE':
      return 'Name change';
    case 'SYMBOL_CHANGE':
      return 'Symbol change';
  }
}

function isRuleForInstrument(rule: EodAlertRule, instrument: InstrumentKey | null): boolean {
  if (rule.conditionType === 'scanner_match' && rule.scope === 'any-scanned-symbol') {
    return true;
  }
  if (!instrument) {
    return false;
  }
  return (
    rule.exchange?.toUpperCase() === instrument.exchange.toUpperCase() &&
    rule.symbol?.toUpperCase() === instrument.symbol.toUpperCase()
  );
}

const SETTINGS_SECTIONS: SettingsSection[] = ['Symbol', 'Axis value labels', 'Scales and lines', 'Canvas', 'Alerts', 'Events'];
const CHART_EVENT_OPTIONS: ChartMarkerEventType[] = ['BONUS', 'SPLIT', 'DIVIDEND', 'RIGHTS', 'NAME_CHANGE', 'SYMBOL_CHANGE'];

const CHART_TYPE_OPTIONS: Array<{ value: ChartType; label: string }> = [
  { value: 'candles', label: 'Candles' },
  { value: 'line', label: 'Line' },
  { value: 'area', label: 'Area' },
  { value: 'bar', label: 'Bar (OHLC)' },
  { value: 'baseline', label: 'Baseline' },
  { value: 'hlcArea', label: 'HLC Area' },
  { value: 'heikinAshi', label: 'Heikin Ashi' },
  { value: 'renko', label: 'Renko' },
];

// PW2: fills the FloatingWindow body.
const embeddedPanelStyle: CSSProperties = {
  height: '100%',
  minHeight: 0,
  display: 'flex',
  flexDirection: 'column',
  background: 'var(--bg2)',
  color: 'var(--text)',
  overflow: 'hidden',
};

const backdropStyle: CSSProperties = {
  position: 'absolute',
  inset: 0,
  display: 'grid',
  placeItems: 'center',
  padding: 24,
  background: 'rgba(0, 0, 0, 0.42)',
  zIndex: 900,
};

const dialogStyle: CSSProperties = {
  width: 'min(920px, calc(100vw - 80px))',
  maxHeight: 'min(780px, calc(100vh - 120px))',
  display: 'flex',
  flexDirection: 'column',
  border: '1px solid var(--border)',
  borderRadius: 8,
  background: 'var(--bg2)',
  boxShadow: 'var(--shadow-lg)',
  color: 'var(--text)',
  overflow: 'hidden',
};

const headerStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  minHeight: 56,
  padding: '0 24px',
  borderBottom: '1px solid var(--border)',
};

const titleStyle: CSSProperties = {
  fontSize: 22,
  fontWeight: 700,
};

const closeButtonStyle: CSSProperties = {
  width: 32,
  height: 32,
  border: '1px solid transparent',
  borderRadius: 6,
  background: 'transparent',
  color: 'var(--text)',
  cursor: 'pointer',
  fontSize: 20,
  lineHeight: 1,
};

const bodyStyle: CSSProperties = {
  minHeight: 0,
  display: 'grid',
  gridTemplateColumns: '260px minmax(360px, 1fr)',
  flex: 1,
};

const sidebarStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 8,
  padding: 24,
  borderRight: '1px solid var(--border)',
  background: 'var(--bg1)',
};

const sidebarButtonStyle = (active: boolean): CSSProperties => ({
  display: 'flex',
  alignItems: 'center',
  gap: 12,
  minHeight: 42,
  padding: '0 14px',
  border: '1px solid transparent',
  borderRadius: 8,
  background: active ? 'var(--control-bg-active)' : 'transparent',
  color: active ? 'var(--text)' : 'var(--text-dim)',
  cursor: 'pointer',
  fontSize: 14,
  fontWeight: 700,
  textAlign: 'left',
});

const sidebarGlyphStyle: CSSProperties = {
  width: 18,
  textAlign: 'center',
  color: 'var(--text)',
  fontWeight: 800,
};

const contentStyle: CSSProperties = {
  minHeight: 0,
  overflow: 'auto',
  padding: '24px 28px',
  display: 'flex',
  flexDirection: 'column',
  gap: 12,
};

const sectionEyebrowStyle: CSSProperties = {
  marginTop: 2,
  color: 'var(--text-dim)',
  fontSize: 11,
  fontWeight: 700,
  letterSpacing: '0.04em',
  textTransform: 'uppercase',
};

const fieldRowStyle: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: '220px minmax(220px, 1fr)',
  alignItems: 'center',
  gap: 28,
  minHeight: 44,
};

const fieldNameStyle: CSSProperties = {
  color: 'var(--text)',
  fontSize: 13,
  fontWeight: 700,
};

const fieldControlStyle: CSSProperties = {
  height: 36,
  width: 'min(280px, 100%)',
  padding: '0 12px',
  border: '1px solid var(--border2)',
  borderRadius: 6,
  background: 'var(--bg3)',
  color: 'var(--text)',
  fontSize: 13,
  fontWeight: 700,
};

const toggleRowStyle: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: '220px 24px',
  alignItems: 'center',
  gap: 28,
  minHeight: 36,
  color: 'var(--text)',
  fontSize: 13,
  fontWeight: 700,
};

const colorPreviewRowStyle: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: '220px minmax(220px, 1fr)',
  alignItems: 'center',
  gap: 28,
  minHeight: 36,
  color: 'var(--text)',
  fontSize: 13,
  fontWeight: 700,
};

const alertHelpStyle: CSSProperties = {
  maxWidth: 640,
  color: 'var(--text-dim)',
  fontSize: 12,
  lineHeight: 1.45,
};

const alertStatusStyle: CSSProperties = {
  color: 'var(--accent-text)',
  fontSize: 12,
  fontWeight: 700,
};

const alertListStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 10,
  maxWidth: 680,
};

const alertCardStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 8,
  padding: 12,
  border: '1px solid var(--border)',
  borderRadius: 8,
  background: 'var(--bg1)',
};

const alertCheckRowStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  color: 'var(--text)',
  fontSize: 12,
  fontWeight: 700,
};

const alertNameDisplayStyle: CSSProperties = {
  padding: '10px 12px',
  border: '1px solid var(--border)',
  borderRadius: 6,
  background: 'var(--control-bg)',
  color: 'var(--text)',
  fontSize: 13,
  fontWeight: 700,
};

const alertMessageInputStyle: CSSProperties = {
  ...fieldControlStyle,
  width: '100%',
  fontWeight: 500,
};

const alertCardFooterStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 12,
  color: 'var(--text-dim)',
  fontSize: 12,
};

const actionRowStyle = (active: boolean): CSSProperties => ({
  display: 'grid',
  gridTemplateColumns: '220px minmax(80px, 1fr)',
  alignItems: 'center',
  gap: 28,
  minHeight: 36,
  width: 'min(520px, 100%)',
  padding: '0 12px',
  border: `1px solid ${active ? 'var(--accent)' : 'var(--border)'}`,
  borderRadius: 6,
  background: active ? 'var(--accent-soft)' : 'var(--control-bg)',
  color: 'var(--text)',
  cursor: 'pointer',
  fontSize: 13,
  fontWeight: 700,
  textAlign: 'left',
});

const choiceRowStyle = (active: boolean): CSSProperties => ({
  display: 'grid',
  gridTemplateColumns: '220px minmax(80px, 1fr)',
  alignItems: 'center',
  gap: 28,
  minHeight: 36,
  width: 'min(520px, 100%)',
  padding: '0 12px',
  border: '1px solid var(--border)',
  borderRadius: 6,
  background: active ? 'var(--control-bg-active)' : 'var(--control-bg)',
  color: active ? 'var(--text)' : 'var(--text-dim)',
  cursor: 'pointer',
  fontSize: 13,
  fontWeight: 700,
  textAlign: 'left',
});

const rowStateStyle: CSSProperties = {
  color: 'var(--text-dim)',
  fontSize: 11,
  fontWeight: 700,
  textAlign: 'right',
};

const errorStyle: CSSProperties = {
  marginLeft: 248,
  color: '#ff4d5a',
  fontSize: 11,
  fontWeight: 700,
};

const emptyStateStyle: CSSProperties = {
  width: 'min(520px, 100%)',
  padding: 14,
  border: '1px solid var(--border)',
  borderRadius: 8,
  background: 'var(--control-bg)',
  color: 'var(--text-dim)',
  fontSize: 12,
  fontWeight: 600,
};

const footerStyle: CSSProperties = {
  display: 'flex',
  justifyContent: 'flex-end',
  gap: 12,
  padding: '16px 24px',
  borderTop: '1px solid var(--border)',
  background: 'var(--bg2)',
};

const secondaryButtonStyle: CSSProperties = {
  minWidth: 86,
  height: 36,
  padding: '0 18px',
  border: '1px solid var(--border2)',
  borderRadius: 6,
  background: 'var(--bg2)',
  color: 'var(--text)',
  cursor: 'pointer',
  fontSize: 13,
  fontWeight: 700,
};

const primaryButtonStyle: CSSProperties = {
  minWidth: 72,
  height: 36,
  padding: '0 18px',
  border: '1px solid var(--accent)',
  borderRadius: 6,
  background: 'var(--accent)',
  color: 'var(--accent-contrast)',
  cursor: 'pointer',
  fontSize: 13,
  fontWeight: 800,
};
