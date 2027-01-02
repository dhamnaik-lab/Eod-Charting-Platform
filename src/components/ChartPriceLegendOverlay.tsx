import { useMemo, useState, type CSSProperties, type MouseEvent, type ReactNode, type SyntheticEvent } from "react";
import { formatBarDateForReadout } from '@/engine/IntradayTimeAxis';
import { changeReferenceOf } from '@/engine/barChange';
import { isIntradayChartTimeframe, isTradeBuiltChartTimeframe } from '@/engine/chartTimeframeKind';
import { canTakeFuturesVolume, shortFutureName } from '@/features/charts/indexFuturesVolume';
import { intradayChangeTooltip } from '@/features/charts/intradayPreviousClose';
import { createPortal } from "react-dom";
import { buildCompareSeriesMap, buildRenderableIndicators } from "@/engine/Indicators";
import { formatVolume } from "@/engine/Crosshair";
import { formatIndicatorValue, formatPrice, formatSignedValue } from "@/engine/Renderer";
import type {
  ChartCompareOverlay,
  ChartTimeframe,
  ChartType,
  OHLCBar,
  OverlayIndicator,
  PaneScaleOverrides,
  RenkoSettings,
  Viewport,
} from "@/engine/types";
import type { ChartLayout } from "@/engine/ChartEngine";
import { getCompactIndicatorDisplayLabel } from "@/indicators/catalog";
import { indicatorLegendTitle, indicatorMainColor, isIndicatorShownOnTimeframe } from "@/indicators/indicatorPresentation";
import { valueAt } from "@/indicators/seriesValues";
import { getIndicatorPaneScaleStatus } from '@/features/charts/indicatorPaneScaleStatusService';
import { resolveExchangeProfile } from "@/plugins/exchangeProfiles";
import { CustomFormulaWindow } from "./CustomFormulaWindow";
import { IndicatorSettingsWindow } from "./IndicatorSettingsWindow";
interface ChartPriceLegendOverlayProps {
  instrument: { symbol: string; exchange: string } | null;
  instrumentName: string | null;
  timeframe: ChartTimeframe;
  chartType: ChartType;
  renkoSettings: RenkoSettings;
  bars: OHLCBar[];
  viewport: Viewport;
  compareOverlays: ChartCompareOverlay[];
  overlays: OverlayIndicator[];
  paneScaleOverrides?: PaneScaleOverrides;
  layout: ChartLayout;
  hoverBarIndex: number | null;
  showPriceSummary?: boolean;
  /** UX-03: what stands beside the symbol. */
  titleTag?: ReactNode;
  onSaveIndicator: (indicator: OverlayIndicator) => void;
  onRemoveIndicator: (indicatorId: string) => void;
  onToggleIndicatorVisibility: (indicatorId: string, visible: boolean) => void;
  /**
   * Review item 3: when given, the chart opens (and owns) the indicator's settings window, so
   * the window stays with its own chart tab. Without it the legend opens its own window.
   */
  onOpenIndicatorSettings?: (indicatorId: string) => void;
  secondaryLegendExpanded?: boolean;
  onSecondaryLegendExpandedChange?: (expanded: boolean) => void;
}
export interface ChartLegendSegment {
  text: string;
  color: string;
  muted?: boolean;
  tooltip?: string;
}
interface LegendSegment extends ChartLegendSegment {}
interface IndicatorLegendItem {
  kind: "indicator";
  indicator: OverlayIndicator;
  label: string;
  color: string;
  hidden: boolean;
  segments: LegendSegment[];
}
interface CompareLegendItem {
  kind: "compare";
  id: string;
  label: string;
  color: string;
  segments: LegendSegment[];
}
type LegendItem = IndicatorLegendItem | CompareLegendItem;
const MAX_SECONDARY_ITEMS = 5;

export interface ChartPriceLegendSnapshot {
  title: string;
  segments: ChartLegendSegment[];
  secondaryItems: Array<{
    label: string;
    color: string;
    hidden: boolean;
    segments: ChartLegendSegment[];
  }>;
  hiddenItemCount: number;
}

export function buildChartPriceLegendSnapshot({
  instrument,
  instrumentName,
  timeframe,
  chartType,
  renkoSettings,
  bars,
  viewport,
  compareOverlays,
  overlays,
  hoverBarIndex,
  showPriceSummary = true,
}: Pick<
  ChartPriceLegendOverlayProps,
  | 'instrument'
  | 'instrumentName'
  | 'timeframe'
  | 'chartType'
  | 'renkoSettings'
  | 'bars'
  | 'viewport'
  | 'compareOverlays'
  | 'overlays'
  | 'hoverBarIndex'
  | 'showPriceSummary'
>): ChartPriceLegendSnapshot {
  const valueIndex = resolveValueIndex(bars, viewport, hoverBarIndex);
  const priceSummary = buildPriceSummary(
    instrument,
    instrumentName,
    timeframe,
    chartType,
    renkoSettings,
    bars,
    valueIndex,
  );
  const renderableOverlays = buildRenderableIndicators(bars, overlays, {
    timeframe,
    compareSeriesMap: buildCompareSeriesMap(compareOverlays),
  }).overlays;
  const legendItems = [
    ...buildIndicatorLegendItems(overlays, renderableOverlays, valueIndex, timeframe),
    ...buildCompareLegendItems(bars, compareOverlays, viewport, chartType, valueIndex, timeframe),
  ];

  return {
    title: priceSummary.title,
    segments: showPriceSummary ? priceSummary.segments : [],
    secondaryItems: legendItems.map((item) => ({
      label: item.label,
      color: item.color,
      hidden: item.kind === 'indicator' && item.hidden,
      segments: item.segments,
    })),
    hiddenItemCount: 0,
  };
}

export function ChartPriceLegendOverlay({
  instrument,
  instrumentName,
  timeframe,
  chartType,
  renkoSettings,
  bars,
  viewport,
  compareOverlays,
  overlays,
  paneScaleOverrides,
  layout,
  hoverBarIndex,
  showPriceSummary = true,
  titleTag,
  onSaveIndicator,
  onRemoveIndicator,
  onToggleIndicatorVisibility,
  onOpenIndicatorSettings,
  secondaryLegendExpanded: controlledSecondaryLegendExpanded,
  onSecondaryLegendExpandedChange,
}: ChartPriceLegendOverlayProps) {
  const [editingIndicatorId, setEditingIndicatorId] = useState<string | null>(
    null,
  );
  const [uncontrolledSecondaryLegendExpanded, setUncontrolledSecondaryLegendExpanded] = useState(true);
  const secondaryLegendExpanded = controlledSecondaryLegendExpanded ?? uncontrolledSecondaryLegendExpanded;
  const setSecondaryLegendExpanded = (expanded: boolean) => {
    onSecondaryLegendExpandedChange?.(expanded);
    if (controlledSecondaryLegendExpanded === undefined) {
      setUncontrolledSecondaryLegendExpanded(expanded);
    }
  };
  const activeIndicator = editingIndicatorId
    ? (overlays.find((indicator) => indicator.id === editingIndicatorId) ??
      null)
    : null;
  const valueIndex = resolveValueIndex(bars, viewport, hoverBarIndex);
  const priceSummary = useMemo(
    () =>
      buildPriceSummary(
        instrument,
        instrumentName,
        timeframe,
        chartType,
        renkoSettings,
        bars,
        valueIndex,
      ),
    [bars, chartType, instrument, instrumentName, renkoSettings, timeframe, valueIndex],
  );
  const compareSeriesMap = useMemo(
    () => buildCompareSeriesMap(compareOverlays),
    [compareOverlays],
  );
  const indicatorBundle = useMemo(
    () => buildRenderableIndicators(bars, overlays, { timeframe, chartType, compareSeriesMap }),
    [bars, overlays, timeframe, chartType, compareSeriesMap],
  );
  const renderableOverlays = indicatorBundle.overlays;
  const indicatorDiagnostics = indicatorBundle.diagnostics ?? [];
  const legendItems = useMemo(
    () => [
      ...buildIndicatorLegendItems(overlays, renderableOverlays, valueIndex, timeframe),
      ...buildCompareLegendItems(
        bars,
        compareOverlays,
        viewport,
        chartType,
        valueIndex,
        timeframe,
      ),
    ],
    [
      bars,
      chartType,
      compareOverlays,
      overlays,
      renderableOverlays,
      timeframe,
      valueIndex,
      viewport,
    ],
  );
  const [allLegendItemsShown, setAllLegendItemsShown] = useState(false);
  const visibleLegendItems = allLegendItemsShown ? legendItems : legendItems.slice(0, MAX_SECONDARY_ITEMS);
  const hiddenItemCount = legendItems.length - visibleLegendItems.length;
  const hasSecondaryLegend = visibleLegendItems.length > 0;
  if (
    !instrument &&
    !priceSummary.segments.length &&
    !visibleLegendItems.length &&
    !indicatorDiagnostics.length
  ) {
    return null;
  }
  const settingsDialog = activeIndicator?.kind === "CUSTOM" ? (
    <CustomFormulaWindow
      indicator={activeIndicator}
      onSubmit={(draft) => {
        onSaveIndicator({ ...activeIndicator, ...draft });
        setEditingIndicatorId(null);
      }}
      onRemove={(id) => {
        onRemoveIndicator(id);
        setEditingIndicatorId(null);
      }}
      onClose={() => setEditingIndicatorId(null)}
    />
  ) : activeIndicator ? (
    <IndicatorSettingsWindow
      indicator={activeIndicator}
      scaleMode={paneScaleOverrides ? getIndicatorPaneScaleStatus(activeIndicator, paneScaleOverrides) : undefined}
      allIndicators={overlays}
      sourceBars={bars}
      onSave={(updated) => {
        onSaveIndicator(updated);
        setEditingIndicatorId(null);
      }}
      onRemove={(id) => {
        onRemoveIndicator(id);
        setEditingIndicatorId(null);
      }}
      onClose={() => setEditingIndicatorId(null)}
    />
  ) : null;
  return (
    <>
      {" "}
      <div
        style={priceLegendShellStyle(layout.leftAxisWidth, layout.axisWidth)}
      >
        {" "}
        <div className="price-legend-main-row" style={mainRowStyle}>
          {" "}
          {hasSecondaryLegend ? (
            <button
              type="button"
              style={legendToggleButtonStyle(secondaryLegendExpanded)}
              aria-label={
                secondaryLegendExpanded
                  ? "Hide indicator legend"
                  : "Show indicator legend"
              }
              onMouseDown={stopLegendPointer}
              onClick={(event) => {
                stopLegendPointer(event);
                setSecondaryLegendExpanded(!secondaryLegendExpanded);
              }}
            >
              {" "}
              <LegendToggleIcon expanded={secondaryLegendExpanded} />{" "}
            </button>
          ) : null}{" "}
          {priceSummary.title ? (
            <span style={summaryTitleStyle}>{priceSummary.title}</span>
          ) : null}{" "}
          {titleTag}{" "}
          {showPriceSummary && priceSummary.segments.map((segment, index) => (
            <span
              key={`${segment.text}-${index}`}
              style={segment.tooltip ? { ...segmentStyle(segment), pointerEvents: "auto" } : segmentStyle(segment)}
              title={segment.tooltip}
            >
              {" "}
              {segment.text}{" "}
            </span>
          ))}{" "}
        </div>{" "}
        {indicatorDiagnostics.length > 0 ? (
          <div
            role="status"
            aria-label="Indicator calculation status"
            style={indicatorDiagnosticListStyle}
            onWheel={stopPortalBubble}
          >
            {indicatorDiagnostics.map((diagnostic) => {
              const indicator = overlays.find((item) => item.id === diagnostic.indicatorId);
              const label = indicator ? getCompactIndicatorDisplayLabel(indicator) : diagnostic.indicatorKind;
              return (
                <span
                  key={diagnostic.indicatorId}
                  style={{
                    color: diagnostic.severity === 'error' ? 'var(--red)' : 'var(--legend-text)',
                  }}
                >
                  {label}: {diagnostic.message}
                </span>
              );
            })}
          </div>
        ) : null}{" "}
        {hasSecondaryLegend && secondaryLegendExpanded ? (
          <div style={secondaryRowStyle} onWheel={stopPortalBubble}>
            {" "}
            {visibleLegendItems.map((item) => (
              <LegendItemView
                key={item.kind === "indicator" ? item.indicator.id : item.id}
                item={item}
                onOpenSettings={onOpenIndicatorSettings ?? setEditingIndicatorId}
                onRemoveIndicator={onRemoveIndicator}
                onToggleIndicatorVisibility={onToggleIndicatorVisibility}
              />
            ))}{" "}
            {legendItems.length > MAX_SECONDARY_ITEMS ? (
              <button
                type="button"
                style={moreItemsStyle}
                aria-expanded={allLegendItemsShown}
                title={allLegendItemsShown ? "Show the first five only" : "Show every indicator of this chart"}
                onMouseDown={stopLegendPointer}
                onDoubleClick={stopLegendPointer}
                onClick={() => setAllLegendItemsShown(!allLegendItemsShown)}
              >
                {allLegendItemsShown ? "Show less" : `+${hiddenItemCount} more`}
              </button>
            ) : null}{" "}
          </div>
        ) : null}{" "}
      </div>{" "}
      {settingsDialog
        ? (typeof document !== "undefined" && document.body
            ? createPortal(
                <div
                  style={{ display: "contents" }}
                  onMouseDown={stopPortalBubble}
                  onPointerDown={stopPortalBubble}
                  onClick={stopPortalBubble}
                  onDoubleClick={stopPortalBubble}
                  onContextMenu={stopPortalBubble}
                  onWheel={stopPortalBubble}
                >
                  {settingsDialog}
                </div>,
                document.body,
              )
            : settingsDialog)
        : null}{" "}
    </>
  );
}
function LegendItemView({
  item,
  onOpenSettings,
  onRemoveIndicator,
  onToggleIndicatorVisibility,
}: {
  item: LegendItem;
  onOpenSettings: (indicatorId: string) => void;
  onRemoveIndicator: (indicatorId: string) => void;
  onToggleIndicatorVisibility: (indicatorId: string, visible: boolean) => void;
}) {
  if (item.kind === "compare") {
    return (
      <span className="price-legend-item" style={legendItemStyle()}>
        {" "}
        <span style={{ ...legendSwatchStyle, background: item.color }} />{" "}
        <span style={legendLabelStyle(item.color)}>{item.label}</span>{" "}
        {item.segments.map((segment, index) => (
          <span key={`${segment.text}-${index}`} style={segmentStyle(segment)}>
            {" "}
            {segment.text}{" "}
          </span>
        ))}{" "}
      </span>
    );
  }
  const isVisible = !item.hidden;
  return (
    <span className="price-legend-item" style={legendItemStyle(item.hidden)}>
      {" "}
      <span style={{ ...legendSwatchStyle, background: item.color }} />{" "}
      <span
        style={legendLabelStyle(
          item.hidden ? "var(--legend-muted)" : item.color,
        )}
      >
        {item.label}
      </span>{" "}
      <span
        className="price-legend-actions"
        style={legendActionsStyle}
        onMouseDown={stopLegendPointer}
        onClick={(event) => event.stopPropagation()}
        onDoubleClick={stopLegendPointer}
      >
        {" "}
        <button
          type="button"
          style={legendButtonStyle}
          aria-label={`${item.label} settings`}
          title={`${item.label} settings`}
          onMouseDown={stopLegendPointer}
          onClick={(event) => {
            stopLegendPointer(event);
            onOpenSettings(item.indicator.id);
          }}
        >
          {" "}
          <SettingsIcon />{" "}
        </button>{" "}
        <button
          type="button"
          style={legendButtonStyle}
          aria-label={isVisible ? `Hide ${item.label}` : `Show ${item.label}`}
          title={isVisible ? `Hide ${item.label}` : `Show ${item.label}`}
          onMouseDown={stopLegendPointer}
          onClick={(event) => {
            stopLegendPointer(event);
            onToggleIndicatorVisibility(item.indicator.id, !isVisible);
          }}
        >
          {" "}
          {isVisible ? <EyeIcon /> : <EyeOffIcon />}{" "}
        </button>{" "}
        <button
          type="button"
          data-tone="danger"
          style={{ ...legendButtonStyle, color: "var(--red-text)" }}
          aria-label={`Remove ${item.label}`}
          title={`Remove ${item.label}`}
          onMouseDown={stopLegendPointer}
          onClick={(event) => {
            stopLegendPointer(event);
            onRemoveIndicator(item.indicator.id);
          }}
        >
          {" "}
          <RemoveIcon />{" "}
        </button>{" "}
      </span>{" "}
      {item.segments.map((segment, index) => (
        <span key={`${segment.text}-${index}`} style={segmentStyle(segment)}>
          {" "}
          {segment.text}{" "}
        </span>
      ))}{" "}
    </span>
  );
}
function SettingsIcon() {
  return (
    <svg viewBox="0 0 16 16" style={iconStyle} aria-hidden="true">
      {" "}
      <circle
        cx="8"
        cy="8"
        r="2.3"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
      />{" "}
      <path
        d="M8 2.2v2M8 11.8v2M3.9 3.9l1.4 1.4M10.7 10.7l1.4 1.4M2.2 8h2M11.8 8h2M3.9 12.1l1.4-1.4M10.7 5.3l1.4-1.4"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeWidth="1.3"
      />{" "}
    </svg>
  );
}
function EyeIcon() {
  return (
    <svg viewBox="0 0 16 16" style={iconStyle} aria-hidden="true">
      {" "}
      <path
        d="M1.8 8s2.2-3.5 6.2-3.5S14.2 8 14.2 8 12 11.5 8 11.5 1.8 8 1.8 8Z"
        fill="none"
        stroke="currentColor"
        strokeLinejoin="round"
        strokeWidth="1.3"
      />{" "}
      <circle
        cx="8"
        cy="8"
        r="1.8"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.3"
      />{" "}
    </svg>
  );
}
function EyeOffIcon() {
  return (
    <svg viewBox="0 0 16 16" style={iconStyle} aria-hidden="true">
      {" "}
      <path
        d="M2 2l12 12M6.2 4.9A6.4 6.4 0 0 1 8 4.5c4 0 6.2 3.5 6.2 3.5a10 10 0 0 1-2 2.2M9.7 11.2A6.2 6.2 0 0 1 8 11.5C4 11.5 1.8 8 1.8 8a10.4 10.4 0 0 1 2.1-2.3"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="1.3"
      />{" "}
    </svg>
  );
}
function RemoveIcon() {
  return (
    <svg viewBox="0 0 16 16" style={iconStyle} aria-hidden="true">
      {" "}
      <path
        d="M4 4l8 8M12 4l-8 8"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeWidth="1.6"
      />{" "}
    </svg>
  );
}
function LegendToggleIcon({ expanded }: { expanded: boolean }) {
  return (
    <svg viewBox="0 0 16 16" style={iconStyle} aria-hidden="true">
      {" "}
      <path
        d={expanded ? "M4 6l4 4 4-4" : "M6 4l4 4-4 4"}
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="1.7"
      />{" "}
    </svg>
  );
}
function stopLegendPointer(event: MouseEvent<HTMLElement>) {
  event.preventDefault();
  event.stopPropagation();
}
function stopPortalBubble(event: SyntheticEvent) {
  event.stopPropagation();
}
function resolveValueIndex(
  bars: OHLCBar[],
  viewport: Viewport,
  hoverBarIndex: number | null,
): number {
  if (!bars.length) {
    return -1;
  }
  if (
    typeof hoverBarIndex === "number" &&
    hoverBarIndex >= 0 &&
    hoverBarIndex < bars.length
  ) {
    return hoverBarIndex;
  }
  const lastVisible = Math.min(bars.length, viewport.endIndex);
  return Math.max(0, Math.min(bars.length - 1, Math.ceil(lastVisible) - 1));
}

function buildRenkoTitleDetail(settings: RenkoSettings, bar: OHLCBar | null, timeframe: ChartTimeframe): string {
  const boxSize = typeof bar?.renkoBoxSize === "number" ? bar.renkoBoxSize : settings.boxSize;
  const formattedBoxSize = formatPrice(boxSize);

  switch (settings.boxSizeMode) {
    case "traditional":
      return `Renko [Traditional, ${formattedBoxSize}]`;
    case "percent":
      return `Renko [Percentage, ${formatPrice(settings.percent)}%, ${formattedBoxSize}]`;
    case "atr":
      // On an intraday chart it is that of the whole day before.
      return `Renko [${isIntradayChartTimeframe(timeframe) ? "ATR" : `ATR(${settings.atrPeriod})`}, ${formattedBoxSize}]`;
  }
}

function buildInstrumentTitleLabel(
  instrument: { symbol: string; exchange: string } | null,
  instrumentName: string | null,
): string | null {
  if (!instrument) {
    return null;
  }

  const cleanName = instrumentName?.trim();
  if (!cleanName || cleanName.toUpperCase() === instrument.symbol.toUpperCase()) {
    return instrument.symbol;
  }

  return `${cleanName} (${instrument.symbol})`;
}

function buildPriceSummary(
  instrument: { symbol: string; exchange: string } | null,
  instrumentName: string | null,
  timeframe: ChartTimeframe,
  chartType: ChartType,
  renkoSettings: RenkoSettings,
  bars: OHLCBar[],
  valueIndex: number,
): { title: string; segments: LegendSegment[] } {
  const titleBar = valueIndex >= 0 && valueIndex < bars.length ? bars[valueIndex] : null;
  const chartTypeLabel = chartType === "renko" ? buildRenkoTitleDetail(renkoSettings, titleBar, timeframe) : null;
  const instrumentLabel = buildInstrumentTitleLabel(instrument, instrumentName);
  const title = [instrumentLabel, timeframe, instrument?.exchange, chartTypeLabel]
    .filter(Boolean)
    .join(" | ");
  if (valueIndex < 0 || valueIndex >= bars.length) {
    return { title, segments: [] };
  }
  const bar = bars[valueIndex];
  const exchangeProfile = resolveExchangeProfile(instrument?.exchange);
  const settlementNote =
    instrument && timeframe === "D" && chartType === "candles"
      ? (exchangeProfile.settlementCloseNote?.(
          instrument.symbol,
          bar,
          (value) => formatPrice(value, 2, 2),
        ) ?? null)
      : null;
  const separateSettlementClose = settlementNote !== null;
  const intraday = isIntradayChartTimeframe(timeframe);
  const knownReference = changeReferenceOf(bar, {
    intraday,
    suppressOpenFallback: Boolean(exchangeProfile.suppressPrevCloseFallback),
  });
  const missingReference = knownReference === null;
  const referenceClose = knownReference ?? bar.open;
  const change = bar.close - referenceClose;
  const changePct = referenceClose !== 0 ? (change / referenceClose) * 100 : 0;
  const closeColor = missingReference ? "var(--legend-text)"
    : change >= 0 ? "var(--green)" : "var(--red)";
  const volumeScheme = exchangeProfile.volumeUnitScheme ?? "metric";
  const numberLocale = exchangeProfile.numberLocale ?? "en-US";
  return {
    title,
    segments: [
      // IEOD-01 I7: an intraday bar shows its date and time, not the stored text with a "T".
      { text: formatBarDateForReadout(bar.date), color: "var(--legend-text)", muted: false },
      { text: "O", color: "var(--legend-muted)", muted: true },
      { text: formatPrice(bar.open, 2, 2), color: closeColor },
      { text: "H", color: "var(--legend-muted)", muted: true },
      { text: formatPrice(bar.high, 2, 2), color: closeColor },
      { text: "L", color: "var(--legend-muted)", muted: true },
      { text: formatPrice(bar.low, 2, 2), color: closeColor },
      { text: separateSettlementClose ? "Official close" : "C", color: "var(--legend-muted)", muted: true },
      {
        text: formatPrice(bar.close, 2, 2),
        color: closeColor,
        tooltip: settlementNote ?? undefined,
      },
      {
        text: bar.volumeFrom ? `Vol (${shortFutureName(bar.volumeFrom)})` : "Vol",
        color: "var(--legend-muted)",
        muted: true,
      },
      {
        text: Number.isFinite(bar.volume) && bar.volume >= 0 ? formatVolume(bar.volume, volumeScheme) : "—",
        color: "var(--legend-text)",
        tooltip: volumeTooltip(
          bar,
          numberLocale,
          // Bricks made of every price take no volume of a future.
          canTakeFuturesVolume(instrument, timeframe) && !(chartType === "renko" && isTradeBuiltChartTimeframe(timeframe)),
        ),
      },
      {
        text: missingReference ? "Change unavailable"
          : `${formatSignedValue(change, 2, 2)} (${formatSignedValue(changePct, 2, 2)}%)`,
        color: closeColor,
        ...(intraday ? { tooltip: intradayChangeTooltip(bar) } : {}),
      },
    ],
  };
}

/** An index has no volume of its own. Its chart says whose volume it shows, or how it can get one. */
function volumeTooltip(bar: OHLCBar, numberLocale: string, isIndexWithFutures: boolean): string {
  if (!Number.isFinite(bar.volume) || bar.volume < 0) return "Volume unavailable";
  const volume = `Volume ${bar.volume.toLocaleString(numberLocale)}`;
  if (bar.volumeFrom) return `${volume} of ${bar.volumeFrom}. The index itself is not traded.`;
  return isIndexWithFutures && bar.volume === 0
    ? "An index has no volume of its own. Add its nearest future to the live watchlist to see that volume here."
    : volume;
}

function buildIndicatorLegendItems(
  overlays: OverlayIndicator[],
  renderableOverlays: ReturnType<typeof buildRenderableIndicators>["overlays"],
  valueIndex: number,
  timeframe: ChartTimeframe,
): IndicatorLegendItem[] {
  const renderableById = new Map(
    renderableOverlays.map((renderable) => [
      renderable.indicator.id,
      renderable,
    ]),
  );
  return overlays
    .filter((indicator) => indicator.placement === "overlay")
    .map((indicator) => {
      const renderable = renderableById.get(indicator.id);
      const label = getCompactIndicatorLabel(indicator);
      const color = getPrimaryIndicatorColor(indicator);
      const shownHere = isIndicatorShownOnTimeframe(indicator, timeframe);
      const hidden = indicator.visible === false || !shownHere;
      const segments: LegendSegment[] = [];
      if (hidden) {
        segments.push({
          text: shownHere ? "hidden" : "hidden on this time frame",
          color: "var(--legend-muted)",
          muted: true,
        });
      } else if (renderable && valueIndex >= 0) {
        renderable.lines.forEach((line) => {
          const value = valueAt(line.values, valueIndex);
          if (typeof value !== "number" || line.readout === false) {
            return;
          }
          if (line.label !== renderable.title) {
            segments.push({
              text: line.label,
              color: "var(--legend-muted)",
              muted: true,
            });
          }
          segments.push({
            text: formatIndicatorValue(renderable, value),
            color: line.colorValues?.[valueIndex] ?? line.color,
          });
        });
        if (segments.length === 0 && (indicator.kind === "VWAP" || indicator.kind === "AVWAP" || indicator.kind === "VWMA")) {
          segments.push({ text: "—", color: "var(--legend-muted)", tooltip: "Volume-weighted value unavailable for this bar" });
        }
        if (renderable.points) {
          const pointValue = valueAt(renderable.points.values, valueIndex);
          if (typeof pointValue === "number") {
            segments.push({
              text: formatIndicatorValue(renderable, pointValue),
              color: renderable.points.color,
            });
          }
        }
        if (renderable.markers && renderable.markers.length > 0) {
          const hoveredMarkers = renderable.markers.filter((m) => m.index === valueIndex);
          if (hoveredMarkers.length > 0) {
            const patternTitles = Array.from(new Set(hoveredMarkers.map((m) => m.title || m.label))).join(", ");
            segments.push({
              text: patternTitles,
              color: hoveredMarkers[0].color,
            });
          }
        }
      }
      return { kind: "indicator", indicator, label, color, hidden, segments };
    });
}
function buildCompareLegendItems(
  bars: OHLCBar[],
  compareOverlays: ChartCompareOverlay[],
  viewport: Viewport,
  chartType: ChartType,
  valueIndex: number,
  timeframe: ChartTimeframe,
): CompareLegendItem[] {
  if (
    !bars.length ||
    !compareOverlays.length ||
    chartType === "renko" ||
    valueIndex < 0 ||
    valueIndex >= bars.length
  ) {
    return [];
  }
  const visibleStartIndex = Math.max(0, Math.floor(viewport.startIndex));
  const visibleEndIndex = Math.min(
    bars.length - 1,
    Math.max(visibleStartIndex, Math.ceil(viewport.endIndex) - 1),
  );
  const useTimestamp = isIntradayChartTimeframe(timeframe);
  return compareOverlays.flatMap((overlay) => {
    if (!overlay.displayBars.length) {
      return [];
    }
    const compareCloseByKey = new Map<string | number, number>();
    overlay.displayBars.forEach((bar) => {
      if (useTimestamp) {
        if (Number.isFinite(bar.timestamp)) {
          compareCloseByKey.set(bar.timestamp, bar.close);
        }
      } else {
        compareCloseByKey.set(bar.date, bar.close);
      }
    });
    const lookupClose = (bar: OHLCBar) =>
      useTimestamp
        ? (Number.isFinite(bar.timestamp) ? compareCloseByKey.get(bar.timestamp) : undefined)
        : compareCloseByKey.get(bar.date);
    let referenceCompareClose: number | null = null;
    for (let index = visibleStartIndex; index <= visibleEndIndex; index += 1) {
      const compareClose = lookupClose(bars[index]);
      if (
        typeof compareClose === "number" &&
        Number.isFinite(compareClose) &&
        compareClose !== 0
      ) {
        referenceCompareClose = compareClose;
        break;
      }
    }
    const activeCompareClose = lookupClose(bars[valueIndex]);
    if (
      referenceCompareClose === null ||
      typeof activeCompareClose !== "number" ||
      !Number.isFinite(activeCompareClose)
    ) {
      return [];
    }
    const percentValue = (activeCompareClose / referenceCompareClose - 1) * 100;
    return [
      {
        kind: "compare" as const,
        id: overlay.id,
        label: overlay.instrument.symbol,
        color: overlay.color,
        segments: [
          {
            text: `${formatSignedValue(percentValue, 2, 2)}%`,
            color: overlay.color,
          },
        ],
      },
    ];
  });
}
function getCompactIndicatorLabel(indicator: OverlayIndicator): string {
  return indicatorLegendTitle(indicator);
}
function normalizeLegendColor(color: string | undefined): string {
  if (
    !color ||
    color === "#ffffff" ||
    color === "#fff" ||
    color.toLowerCase() === "white" ||
    color.toLowerCase() === "rgb(255, 255, 255)" ||
    color.toLowerCase() === "rgba(255, 255, 255, 1)"
  ) {
    return "var(--legend-text)";
  }
  return color;
}
function getPrimaryIndicatorColor(indicator: OverlayIndicator): string {
  return normalizeLegendColor(indicatorMainColor(indicator));
}
const priceLegendShellStyle = (
  leftAxisWidth: number,
  axisWidth: number,
): CSSProperties => ({
  position: "absolute",
  top: 10,
  left: leftAxisWidth + 14,
  right: axisWidth + 78,
  zIndex: 6,
  display: "flex",
  flexDirection: "column",
  alignItems: "flex-start",
  gap: 3,
  maxHeight: 280,
  minWidth: 0,
  overflow: "hidden",
  pointerEvents: "none",
});
const mainRowStyle: CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 6,
  minWidth: 0,
  height: 18,
  overflow: "hidden",
  whiteSpace: "nowrap",
  color: "var(--legend-text)",
  fontSize: 12.5,
  fontWeight: 600,
  fontVariantNumeric: "tabular-nums",
  lineHeight: "18px",
  textShadow: "var(--chart-overlay-text-shadow)",
};
const legendToggleButtonStyle = (expanded: boolean): CSSProperties => ({
  width: 18,
  height: 18,
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  flex: "0 0 auto",
  padding: 0,
  border: `1px solid ${expanded ? "var(--border2)" : "var(--border)"}`,
  borderRadius: "var(--control-radius)",
  background: expanded ? "var(--legend-bg)" : "var(--control-bg)",
  color: "var(--legend-text)",
  cursor: "pointer",
  pointerEvents: "auto",
});
const indicatorDiagnosticListStyle: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: 2,
  maxHeight: 84,
  maxWidth: "100%",
  overflowY: "auto",
  overscrollBehavior: "contain",
  pointerEvents: "auto",
  whiteSpace: "normal",
  fontSize: 11,
  lineHeight: "15px",
  background: "var(--legend-bg)",
  borderRadius: 4,
  padding: "2px 4px",
};

const secondaryRowStyle: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  alignItems: "flex-start",
  gap: 1,
  minWidth: 0,
  maxHeight: 250,
  overflowY: "auto",
  overscrollBehavior: "contain",
  pointerEvents: "auto",
  whiteSpace: "nowrap",
  fontSize: 11.5,
  fontWeight: 500,
  fontVariantNumeric: "tabular-nums",
  lineHeight: "16px",
};
const summaryTitleStyle: CSSProperties = {
  color: "var(--legend-text)",
  fontSize: 13,
  fontWeight: 700,
  flex: "0 1 auto",
  minWidth: 0,
  overflow: "hidden",
  textOverflow: "ellipsis",
};
const legendItemStyle = (hidden = false): CSSProperties => ({
  display: "inline-flex",
  alignItems: "center",
  gap: 4,
  minWidth: 0,
  maxWidth: "100%",
  minHeight: 16,
  opacity: hidden ? 0.62 : 1,
  overflow: "hidden",
  textOverflow: "ellipsis",
  pointerEvents: "auto",
});
const legendSwatchStyle: CSSProperties = {
  width: 6,
  height: 6,
  borderRadius: 999,
  flex: "0 0 auto",
};
const legendLabelStyle = (color: string): CSSProperties => ({
  color: normalizeLegendColor(color),
  overflow: "hidden",
  textOverflow: "ellipsis",
  // The name stays when the values of many lines need the room.
  flex: "0 0 auto",
  maxWidth: 220,
});
const segmentStyle = (segment: LegendSegment): CSSProperties => ({
  color: normalizeLegendColor(segment.color),
  opacity: segment.muted ? 0.72 : 1,
  fontWeight: segment.muted ? 500 : undefined,
  flex: "0 0 auto",
});
const legendActionsStyle: CSSProperties = {
  display: "inline-flex",
  alignItems: "center",
  gap: 2,
  flex: "0 0 auto",
  pointerEvents: "auto",
};
const legendButtonStyle: CSSProperties = {
  width: 16,
  height: 16,
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  flex: "0 0 auto",
  padding: 0,
  border: "1px solid var(--border)",
  borderRadius: "var(--control-radius)",
  background: "var(--legend-bg)",
  color: "var(--legend-text)",
  cursor: "pointer",
  fontSize: 10,
  lineHeight: 1,
};
const iconStyle: CSSProperties = { width: 12, height: 12, display: "block" };
const moreItemsStyle: CSSProperties = {
  color: "var(--legend-muted)",
  flex: "0 0 auto",
  padding: 0,
  border: "none",
  background: "transparent",
  font: "inherit",
  cursor: "pointer",
  textDecoration: "underline",
};
