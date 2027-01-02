import { useEffect, useRef, useState, type CSSProperties, type Dispatch, type PointerEvent as ReactPointerEvent, type ReactNode, type RefObject, type SetStateAction } from 'react';
import { useDialogFocus } from '@/features/app/useDialogFocus';
import type { ChartDrawing, DrawingLabelPosition, DrawingLineStyle, TextDrawingBase } from '@/engine/types';
import type { DrawingPresentationSettings, TimeframeGroup, UnifiedFillPresentationSettings, UnifiedLinePresentationSettings, UnifiedTimeframeVisibilitySettings } from '@/engine/UnifiedStyleContracts';
import { TIMEFRAME_GROUPS } from '@/engine/chartTimeframeKind';
import {
  DRAWING_SETTINGS_TABS,
  getDrawingSettingsTabs,
  getDrawingStyleSchemaForDrawing,
  hasDrawingBorder,
  ARROW_MARKER_KINDS,
  DRAWING_LINE_WIDTHS,
  isAdvancedDrawingStyleKind,
  resolveDrawingFillPresentationForSlot,
  resolveDrawingLinePresentationForSlot,
  leastLineOpacity,
  resolveOwnLine,
  type DrawingLineSlotDefinition,
  type DrawingSettingsTab,
} from '@/engine/DrawingStyleSchema';
import { drawingSupportsExtension, drawingSupportsLabelPosition, drawingSupportsLabelVisibility } from '@/engine/DrawingCapabilities';
import { getDrawingKindTitle } from '@/engine/DrawingMetadata';
import { hasOwnScaleTag } from '@/engine/drawingScaleTags';
import {
  getDrawingTemplates,
  saveDrawingTemplate,
  deleteDrawingTemplate,
  setDefaultDrawingTemplate,
  saveMyDefaultDrawingStyle,
  removeMyDefaultDrawingStyle,
  type DrawingTemplate,
} from '@/features/drawings/drawingTemplates';
import {
  isPositionKind,
  presentationToSave,
  readPositionSizing,
  withEditedStyle,
  withTemplateStyle,
  withTickAnvilStyle,
  type FibonacciLevelRow,
  type PositionSizingFields,
} from '@/features/drawings/drawingPropertiesForm';
import { calculatePositionMetrics, calculatePositionSize } from '@/engine/DrawingD3CGeometry';
import { formatMoney, formatPrice } from '@/engine/Renderer';
import type { BarDates } from '@/features/drawings/barDates';
import { FibonacciLevelEditor } from './drawings/FibonacciLevelEditor';
import {
  ActionMenu,
  type ActionMenuItem,
  BarDateInput,
  COMPACT_SETTINGS_WIDTH,
  ColorSwatch,
  CompactSelect,
  compactButtonStyle,
  compactFooterStyle,
  compactInputStyle,
  compactLineStyle,
  compactPanelStyle,
  compactPrimaryButtonStyle,
  compactScrollStyle,
  LineStyleSelect,
  LineWidthSelect,
  OpacityInput,
  SettingsNote,
  SettingsRow,
  SettingsTabs,
  TickName,
  ToggleChips,
} from './common/CompactSettings';

export interface DrawingPropertiesState {
  drawingId: string;
  color: string;
  lineWidth: string;
  lineStyle: DrawingLineStyle;
  locked: boolean;
  extendLeft: boolean;
  extendRight: boolean;
  showLabel: boolean;
  /** The price or the date of a level on the scale, also while the drawing is not selected. */
  scaleTag: boolean;
  labelPosition: DrawingLabelPosition;
  price: string;
  barIndex: string;
  startIndex: string;
  endIndex: string;
  startPrice: string;
  endPrice: string;
  anchorCoordinates: Array<{ barIndex: string; price: string }>;
  offset: string;
  text: string;
  fontSize: string;
  fontFamily: NonNullable<TextDrawingBase['fontFamily']>;
  bold: boolean;
  italic: boolean;
  textAlign: NonNullable<TextDrawingBase['textAlign']>;
  boxWidth: string;
  boxHeight: string;
  presentation: DrawingPresentationSettings;
  visibility: UnifiedTimeframeVisibilitySettings;
  positionEntry: string;
  positionTarget: string;
  positionStop: string;
  /** How many to trade: typed, or worked out from what may be lost. */
  positionSizing: PositionSizingFields;
  /** The levels of a Fibonacci tool that can be edited, in the order of the window. */
  fibLevels: FibonacciLevelRow[];
  fibCoefficientFormat: 'coefficient' | 'percent';
  fibReverse: boolean;
  fibShowPrices: boolean;
  fibLogLevels: boolean;
  fibArcFullCircles: boolean;
  fibArcCoefficientFormat: 'coefficient' | 'percent';
  fibArcLabelSides: { left: boolean; right: boolean; top: boolean; bottom: boolean };
  fibWedgeCoefficientFormat: 'coefficient' | 'percent';
  fibSpiralCounterclockwise: boolean;
  fibFanCoefficientFormat: 'coefficient' | 'percent';
  fibFanReverse: boolean;
  fibFanShowBackground: boolean;
  fibFanShowGrid: boolean;
  fibFanPriceLabelSides: { left: boolean; right: boolean };
  fibFanTimeLabelSides: { top: boolean; bottom: boolean };
}

export interface ChartDrawingPropertiesDialogProps {
  drawingProperties: DrawingPropertiesState | null;
  selectedDrawing: ChartDrawing | null;
  setDrawingProperties: Dispatch<SetStateAction<DrawingPropertiesState | null>>;
  onClose: () => void;
  onDelete: (drawingId: string) => void;
  onSave: () => void;
  /** The dates of the bars. Left out, a place on the chart is typed as a bar number. */
  barDates?: BarDates | null;
  /** The sign of the money that the instrument is traded in. */
  currency?: string;
  /** PW2: rendered inside its FloatingWindow (`DrawingPropertiesWindow`): no backdrop, own drag/resize or focus trap. */
  embedded?: boolean;
}

export function ChartDrawingPropertiesDialog({
  drawingProperties,
  selectedDrawing,
  setDrawingProperties,
  onClose,
  onDelete,
  onSave,
  barDates = null,
  currency = '',
  embedded = false,
}: ChartDrawingPropertiesDialogProps) {
  const backdropRef = useRef<HTMLDivElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  // PW2: inside its window the FloatingWindow handles focus and Escape.
  useDialogFocus(panelRef, onClose, true, Boolean(drawingProperties) && !embedded);
  const [activeTab, setActiveTab] = useState<DrawingSettingsTab>('style');
  const [dialogBounds, setDialogBounds] = useState<DialogBounds>(() => readDrawingPropertiesDialogBounds());

  const [templates, setTemplates] = useState<DrawingTemplate[]>([]);
  const [selectedTemplateId, setSelectedTemplateId] = useState<string>('');
  const [isSavingTemplate, setIsSavingTemplate] = useState(false);
  const [templateNameInput, setTemplateNameInput] = useState('');

  const drawingId = drawingProperties?.drawingId ?? '';
  const isPositionDrawing = selectedDrawing !== null && isPositionKind(selectedDrawing.kind);
  const isFibArcsDrawing = selectedDrawing?.kind === 'fibArcs';
  const isFibWedgeDrawing = selectedDrawing?.kind === 'fibWedge';
  const isFibSpiralDrawing = selectedDrawing?.kind === 'fibSpiral';
  const isFibFanDrawing = selectedDrawing?.kind === 'fibFan';
  const settingsTabs = selectedDrawing ? getDrawingSettingsTabs(selectedDrawing.kind) : DRAWING_SETTINGS_TABS;

  const templateKind = selectedDrawing?.kind ?? null;
  // By the drawing it was opened for: a new candle makes a new object of the same drawing.
  useEffect(() => {
    if (!drawingId || !templateKind) return;
    setTemplates(getDrawingTemplates(templateKind));
    setSelectedTemplateId('');
  }, [drawingId, templateKind]);

  const handleApplyTemplate = (templateId: string) => {
    setSelectedTemplateId(templateId);
    const target = templates.find((t) => t.id === templateId);
    if (target && selectedDrawing) {
      setDrawingProperties((state) => (state ? withTemplateStyle(selectedDrawing, state, target.style) : state));
    }
  };

  /** What a template keeps: the style in the window, without the older names of its lines. */
  const styleToKeep = (drawing: ChartDrawing, state: DrawingPropertiesState): DrawingPropertiesState =>
    ({ ...state, presentation: presentationToSave(withEditedStyle(drawing, state), state.presentation) });

  const handleSaveTemplate = () => {
    if (!templateNameInput.trim() || !selectedDrawing || !drawingProperties) return;
    const created = saveDrawingTemplate(templateNameInput.trim(), selectedDrawing.kind, styleToKeep(selectedDrawing, drawingProperties));
    const updated = getDrawingTemplates(selectedDrawing.kind);
    setTemplates(updated);
    setSelectedTemplateId(created.id);
    setTemplateNameInput('');
    setIsSavingTemplate(false);
  };

  const handleDeleteTemplate = (templateId: string) => {
    deleteDrawingTemplate(templateId);
    if (selectedDrawing) {
      const updated = getDrawingTemplates(selectedDrawing.kind);
      setTemplates(updated);
      setSelectedTemplateId('');
    }
  };

  const handleToggleDefaultTemplate = (templateId: string) => {
    setDefaultDrawingTemplate(templateId);
    if (selectedDrawing) {
      const updated = getDrawingTemplates(selectedDrawing.kind);
      setTemplates(updated);
    }
  };

  const handleTemplateAction = (action: string) => {
    if (action === 'save') {
      setIsSavingTemplate(true);
      return;
    }
    if (!selectedDrawing || !drawingProperties) return;
    if (action === 'reset') setDrawingProperties((state) => (state ? withTickAnvilStyle(selectedDrawing, state) : state));
    if (action === 'save-default') saveMyDefaultDrawingStyle(selectedDrawing.kind, styleToKeep(selectedDrawing, drawingProperties));
    if (action === 'forget-default') removeMyDefaultDrawingStyle(selectedDrawing.kind);
    setTemplates(getDrawingTemplates(selectedDrawing.kind));
    setSelectedTemplateId('');
  };

  useEffect(() => {
    setActiveTab(isPositionDrawing ? 'inputs' : 'style');
  }, [drawingId, isPositionDrawing]);

  useEffect(() => {
    const panel = panelRef.current;
    const backdrop = backdropRef.current;
    if (!panel || !backdrop) return;

    const clampBounds = (next: DialogBounds): DialogBounds => {
      const maxWidth = Math.max(340, backdrop.clientWidth - 16);
      const maxHeight = Math.max(200, backdrop.clientHeight - 16);
      const width = Math.min(Math.max(next.width, 340), maxWidth);
      const height = Math.min(Math.max(next.height, 200), maxHeight);
      const x = Math.min(Math.max(next.x, 8), Math.max(8, backdrop.clientWidth - width - 8));
      const y = Math.min(Math.max(next.y, 8), Math.max(8, backdrop.clientHeight - height - 8));
      return { x, y, width, height };
    };

    setDialogBounds((current) => {
      const seeded = current.x < 0 || current.y < 0
        ? {
            ...current,
            x: Math.max(8, (backdrop.clientWidth - current.width) / 2),
            y: Math.max(8, (backdrop.clientHeight - current.height) / 2),
          }
        : current;
      return clampBounds(seeded);
    });

    const observer = new ResizeObserver(() => {
      const rect = panel.getBoundingClientRect();
      setDialogBounds((current) => {
        const next = clampBounds({ ...current, width: rect.width, height: rect.height });
        persistDrawingPropertiesDialogBounds(next);
        return next;
      });
    });
    observer.observe(panel);

    const handleWindowResize = () => {
      setDialogBounds((current) => {
        const next = clampBounds(current);
        persistDrawingPropertiesDialogBounds(next);
        return next;
      });
    };
    window.addEventListener('resize', handleWindowResize);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', handleWindowResize);
    };
  }, [drawingId]);

  if (!drawingProperties) {
    return null;
  }

  const selectedTextDrawing = selectedDrawing?.kind === 'text' ? selectedDrawing : null;
  const selectedAnchoredDrawing = selectedDrawing && 'startIndex' in selectedDrawing ? selectedDrawing : null;
  const selectedPointDrawing =
    selectedDrawing && 'barIndex' in selectedDrawing && 'price' in selectedDrawing && !('startIndex' in selectedDrawing)
      ? selectedDrawing
      : null;
  const selectedMultiAnchorDrawing = selectedDrawing && 'anchors' in selectedDrawing ? selectedDrawing : null;
  const supportsExtension = selectedDrawing ? drawingSupportsExtension(selectedDrawing.kind) : false;
  const supportsLabelVisibility = selectedDrawing ? drawingSupportsLabelVisibility(selectedDrawing.kind) : false;
  const supportsLabelPosition = selectedDrawing ? drawingSupportsLabelPosition(selectedDrawing.kind) : false;
  const propertiesTitle = selectedDrawing ? `${getDrawingKindTitle(selectedDrawing.kind)} Properties` : 'Drawing Properties';
  const selectedDrawingPaneId =
    selectedDrawing && selectedDrawing.kind !== 'vline' ? selectedDrawing.paneId ?? 'price' : 'price';
  const valueLabel = selectedDrawingPaneId === 'price' ? 'Price' : 'Value';
  /** The drawing as the window shows it: its rows and their values are read from it. */
  const styledDrawing = selectedDrawing ? withEditedStyle(selectedDrawing, drawingProperties) : null;
  const styleSchema = styledDrawing ? getDrawingStyleSchemaForDrawing(styledDrawing) : null;
  const isAdvanced = selectedDrawing !== null && isAdvancedDrawingStyleKind(selectedDrawing.kind);

  const updateLinePresentation = (slotId: string, patch: Partial<UnifiedLinePresentationSettings>) => {
    setDrawingProperties((state) => {
      if (!state) return state;
      const current = state.presentation.lines?.[slotId] ?? {};
      return {
        ...state,
        presentation: {
          ...state.presentation,
          useOneColor: false,
          lines: { ...state.presentation.lines, [slotId]: { ...current, ...patch } },
        },
      };
    });
  };

  const updateFillPresentation = (slotId: string, patch: Partial<UnifiedFillPresentationSettings>) => {
    setDrawingProperties((state) => {
      if (!state) return state;
      const current = state.presentation.fills?.[slotId] ?? {};
      return {
        ...state,
        presentation: {
          ...state.presentation,
          fills: { ...state.presentation.fills, [slotId]: { ...current, ...patch } },
        },
      };
    });
  };

  const updateLabelPresentation = (patch: Partial<NonNullable<DrawingPresentationSettings['labels']>>) => {
    setDrawingProperties((state) => {
      if (!state) return state;
      return {
        ...state,
        presentation: {
          ...state.presentation,
          labels: { ...state.presentation.labels, ...patch },
        },
      };
    });
  };

  const updateVisibility = (patch: Partial<UnifiedTimeframeVisibilitySettings>) => {
    setDrawingProperties((state) => (state ? { ...state, visibility: { ...state.visibility, ...patch } } : state));
  };

  const isShownOnTimeframes = ({ timeframes }: UnifiedTimeframeVisibilitySettings, group: TimeframeGroup) =>
    (timeframes?.[group] ?? (INTRADAY_GROUPS.includes(group) ? timeframes?.D : undefined)) !== false;

  const updateTimeframeVisibility = (group: TimeframeGroup, visible: boolean) => {
    setDrawingProperties((state) => {
      if (!state) return state;
      // An intraday group that was never set follows D. It stays as it is shown when D is pressed.
      const kept = group === 'D'
        ? Object.fromEntries(INTRADAY_GROUPS.map((intraday) => [intraday, isShownOnTimeframes(state.visibility, intraday)]))
        : {};
      return {
        ...state,
        visibility: { ...state.visibility, timeframes: { ...state.visibility.timeframes, ...kept, [group]: visible } },
      };
    });
  };

  const hasLevelOptions = selectedDrawing?.kind === 'fib' || selectedDrawing?.kind === 'trendFibExtension';
  const labelFontSize = drawingProperties.presentation.labels?.fontSize ?? (selectedDrawing?.kind === 'measure' ? 12 : 11);
  const extensionMode = drawingProperties.extendLeft
    ? drawingProperties.extendRight ? 'both' : 'left'
    : drawingProperties.extendRight ? 'right' : 'none';

  const beginHeaderDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    if ((event.target as HTMLElement).closest('button')) return;
    const backdrop = backdropRef.current;
    if (!backdrop) return;
    event.preventDefault();
    const startX = event.clientX;
    const startY = event.clientY;
    const startBounds = dialogBounds;
    const onMove = (moveEvent: PointerEvent) => {
      const maxX = Math.max(8, backdrop.clientWidth - startBounds.width - 8);
      const maxY = Math.max(8, backdrop.clientHeight - startBounds.height - 8);
      setDialogBounds((current) => ({
        ...current,
        x: Math.min(Math.max(startBounds.x + moveEvent.clientX - startX, 8), maxX),
        y: Math.min(Math.max(startBounds.y + moveEvent.clientY - startY, 8), maxY),
      }));
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      setDialogBounds((current) => {
        persistDrawingPropertiesDialogBounds(current);
        return current;
      });
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const update = (patch: Partial<DrawingPropertiesState>) =>
    setDrawingProperties((state) => (state ? { ...state, ...patch } : state));

  const lineRow = (slotDefinition: DrawingLineSlotDefinition) => {
    const line = resolveDrawingLinePresentationForSlot(styledDrawing!, slotDefinition.id);
    return (
      <div key={slotDefinition.id} style={compactLineStyle}>
        <TickName
          checked={line.visible}
          label={slotDefinition.label}
          onChange={(visible) => updateLinePresentation(slotDefinition.id, { visible })}
        />
        <ColorSwatch
          value={line.color}
          onChange={(color) => updateLinePresentation(slotDefinition.id, { color })}
          label={`Choose ${slotDefinition.label} color`}
          allowAlpha={false}
        />
        <LineWidthSelect
          value={line.lineWidth}
          widths={DRAWING_LINE_WIDTHS}
          onChange={(lineWidth) => updateLinePresentation(slotDefinition.id, { lineWidth })}
          label={`${slotDefinition.label} width`}
        />
        <LineStyleSelect
          value={line.lineStyle}
          onChange={(lineStyle) => updateLinePresentation(slotDefinition.id, { lineStyle })}
          label={`${slotDefinition.label} style`}
        />
        <OpacityInput
          short
          value={line.opacity}
          onChange={(opacity) => updateLinePresentation(slotDefinition.id, { opacity })}
          label={`${slotDefinition.label} opacity percent`}
        />
      </div>
    );
  };

  const fillRows = styleSchema?.fills.map((slotDefinition) => {
    const fill = resolveDrawingFillPresentationForSlot(styledDrawing!, slotDefinition.id);
    return (
      <div key={slotDefinition.id} style={compactLineStyle}>
        <TickName
          checked={fill.visible}
          label={slotDefinition.label}
          onChange={(visible) => updateFillPresentation(slotDefinition.id, { visible })}
        />
        {slotDefinition.usesLineColors ? (
          <span style={{ color: 'var(--text-dim)', fontSize: 11 }}>Level colors</span>
        ) : (
          <ColorSwatch
            value={fill.color}
            onChange={(color) => updateFillPresentation(slotDefinition.id, { color })}
            label={`Choose ${slotDefinition.label} color`}
            allowAlpha={false}
          />
        )}
        <OpacityInput
          value={fill.opacity}
          onChange={(opacity) => updateFillPresentation(slotDefinition.id, { opacity })}
          label={`${slotDefinition.label} opacity percent`}
        />
      </div>
    );
  });

  const renderAdvancedStyle = () => (
    <>
      {styleSchema?.lines.filter(({ semantic }) => semantic !== 'level' || !drawingProperties.fibLevels.length).map(lineRow)}
      {drawingProperties.fibLevels.length ? (
        <FibonacciLevelEditor
          drawing={styledDrawing!}
          levels={drawingProperties.fibLevels}
          lineWidths={DRAWING_LINE_WIDTHS}
          updateLine={updateLinePresentation}
          update={(change) => setDrawingProperties((state) => (state ? { ...state, ...change(state) } : state))}
        />
      ) : null}
      {fillRows}
      <SettingsRow label="Handles" title="Handle / construction color">
        <ColorSwatch
          value={drawingProperties.color}
          onChange={(color) => update({ color })}
          label="Choose handle and construction color"
          allowAlpha={false}
        />
      </SettingsRow>
    </>
  );

  /** A tool with one line: its color, width and style are the drawing's own. */
  const renderOwnStyle = () => {
    if (!styledDrawing || !styleSchema) return null;
    if (styledDrawing.kind === 'text') {
      return (
        <>
          <SettingsRow label="Color">
            <ColorSwatch value={drawingProperties.color} onChange={(color) => update({ color })} label="Choose text color" allowAlpha={false} />
          </SettingsRow>
          {styleSchema.lines.map(lineRow)}
          {fillRows}
        </>
      );
    }
    const slot = styleSchema.lines[0];
    const line = resolveOwnLine(styledDrawing);
    const isArrow = ARROW_MARKER_KINDS.includes(styledDrawing.kind);
    return (
      <>
        <div style={compactLineStyle}>
          {hasDrawingBorder(styledDrawing.kind) ? (
            <TickName checked={line.visible} label={slot.label} onChange={(visible) => updateLinePresentation(slot.id, { visible })} />
          ) : (
            <span style={{ flex: '1 1 0', color: 'var(--text-dim)' }}>{isArrow ? 'Arrow' : slot.label}</span>
          )}
          <ColorSwatch value={drawingProperties.color} onChange={(color) => update({ color })} label="Choose drawing color" allowAlpha={false} />
          <LineWidthSelect
            value={Number(drawingProperties.lineWidth)}
            widths={DRAWING_LINE_WIDTHS}
            onChange={(lineWidth) => update({ lineWidth: String(lineWidth) })}
            label={isArrow ? 'Size' : 'Line width'}
          />
          {isArrow ? null : (
            <LineStyleSelect value={drawingProperties.lineStyle} onChange={(lineStyle) => update({ lineStyle })} label="Line style" />
          )}
          <OpacityInput short least={leastLineOpacity(styledDrawing.kind)} value={line.opacity} onChange={(opacity) => updateLinePresentation(slot.id, { opacity })} label="Line opacity percent" />
        </div>
        {fillRows}
      </>
    );
  };

  const levelFormatRow = (
    value: 'coefficient' | 'percent',
    onChange: (value: 'coefficient' | 'percent') => void,
  ) => (
    <SettingsRow label="Level format">
      <CompactSelect value={value} onChange={onChange} options={LEVEL_FORMAT_OPTIONS} label="Level format" width={100} />
    </SettingsRow>
  );

  const renderStyleTab = () => (
    <>
      {isAdvanced ? renderAdvancedStyle() : renderOwnStyle()}

      {hasLevelOptions ? (
        <SettingsRow label="Levels">
          <TickName grow={false} label="Reverse" checked={drawingProperties.fibReverse} onChange={(fibReverse) => update({ fibReverse })} />
          <TickName grow={false} label="Prices" title="Show the price in the label of a level" checked={drawingProperties.fibShowPrices} onChange={(fibShowPrices) => update({ fibShowPrices })} />
          <TickName grow={false} label="Log" title="Measure the levels on a log scale, by percent instead of points" checked={drawingProperties.fibLogLevels} onChange={(fibLogLevels) => update({ fibLogLevels })} />
        </SettingsRow>
      ) : null}
      {drawingProperties.fibLevels.length && !isFibArcsDrawing && !isFibWedgeDrawing && !isFibFanDrawing
        ? levelFormatRow(drawingProperties.fibCoefficientFormat, (fibCoefficientFormat) => update({ fibCoefficientFormat }))
        : null}

      {isFibArcsDrawing ? (
        <>
          <SettingsRow label="Arcs">
            <TickName grow={false} label="Full circles" checked={drawingProperties.fibArcFullCircles} onChange={(fibArcFullCircles) => update({ fibArcFullCircles })} />
          </SettingsRow>
          {levelFormatRow(drawingProperties.fibArcCoefficientFormat, (fibArcCoefficientFormat) => update({ fibArcCoefficientFormat }))}
        </>
      ) : null}
      {isFibSpiralDrawing ? (
        <SettingsRow label="Direction">
          <TickName grow={false} label="Counterclockwise" checked={drawingProperties.fibSpiralCounterclockwise} onChange={(fibSpiralCounterclockwise) => update({ fibSpiralCounterclockwise })} />
        </SettingsRow>
      ) : null}
      {isFibWedgeDrawing
        ? levelFormatRow(drawingProperties.fibWedgeCoefficientFormat, (fibWedgeCoefficientFormat) => update({ fibWedgeCoefficientFormat }))
        : null}
      {isFibFanDrawing ? (
        <>
          <SettingsRow label="Fan">
            <TickName grow={false} label="Reverse" checked={drawingProperties.fibFanReverse} onChange={(fibFanReverse) => update({ fibFanReverse })} />
            <TickName grow={false} label="Grid" checked={drawingProperties.fibFanShowGrid} onChange={(fibFanShowGrid) => update({ fibFanShowGrid })} />
            <TickName grow={false} label="Background" checked={drawingProperties.fibFanShowBackground} onChange={(fibFanShowBackground) => update({ fibFanShowBackground })} />
          </SettingsRow>
          {levelFormatRow(drawingProperties.fibFanCoefficientFormat, (fibFanCoefficientFormat) => update({ fibFanCoefficientFormat }))}
        </>
      ) : null}

      {supportsExtension ? (
        <SettingsRow label="Extend">
          <CompactSelect
            value={extensionMode}
            onChange={(mode) => update({
              extendLeft: mode === 'left' || mode === 'both',
              extendRight: mode === 'right' || mode === 'both',
            })}
            options={EXTENSION_OPTIONS}
            label="Extend"
            width={100}
          />
        </SettingsRow>
      ) : null}

      {supportsLabelVisibility || supportsLabelPosition || styleSchema?.supportsLabelStyle ? (
        <SettingsRow label="Labels">
          {supportsLabelVisibility ? (
            <TickName grow={false} label="Show" title="Show labels" checked={drawingProperties.showLabel} onChange={(showLabel) => update({ showLabel })} />
          ) : null}
          {supportsLabelPosition ? (
            <CompactSelect value={drawingProperties.labelPosition} onChange={(labelPosition) => update({ labelPosition })} options={LABEL_POSITION_OPTIONS} label="Label position" width={64} />
          ) : null}
          {styleSchema?.supportsLabelStyle ? (
            <CompactSelect
              value={String(labelFontSize)}
              onChange={(fontSize) => updateLabelPresentation({ fontSize: Number(fontSize) })}
              options={sizeOptions(10, 16, labelFontSize)}
              label="Label font size"
              width={62}
            />
          ) : null}
        </SettingsRow>
      ) : null}
      {selectedDrawing && hasOwnScaleTag(selectedDrawing.kind) ? (
        <SettingsRow label="Scale">
          <TickName
            grow={false}
            label="Tag on the scale"
            title="Without it the tag shows only while the drawing is selected"
            checked={drawingProperties.scaleTag}
            onChange={(scaleTag) => update({ scaleTag })}
          />
        </SettingsRow>
      ) : null}
      {isFibArcsDrawing ? (
        <SettingsRow label="Label sides">
          {(['left', 'right', 'top', 'bottom'] as const).map((side) => (
            <TickName
              key={side}
              grow={false}
              label={side[0].toUpperCase() + side.slice(1)}
              checked={drawingProperties.fibArcLabelSides[side]}
              onChange={(shown) => setDrawingProperties((state) => state ? {
                ...state,
                fibArcLabelSides: { ...state.fibArcLabelSides, [side]: shown },
              } : state)}
            />
          ))}
        </SettingsRow>
      ) : null}

      {selectedTextDrawing ? (
        <>
          <SettingsRow label="Text" alignTop>
            <textarea
              aria-label="Text"
              rows={Math.max(2, Math.min(6, drawingProperties.text.split('\n').length))}
              value={drawingProperties.text}
              onChange={(event) => update({ text: event.target.value })}
              style={{ ...propertyInputStyle, flex: 1, height: 'auto', padding: '3px 6px', resize: 'vertical', fontFamily: 'inherit' }}
            />
          </SettingsRow>
          <SettingsRow label="Font">
            <CompactSelect value={drawingProperties.fontFamily} onChange={(fontFamily) => update({ fontFamily })} options={FONT_OPTIONS} label="Font" width={96} />
            <CompactSelect value={drawingProperties.fontSize} onChange={(fontSize) => update({ fontSize })} options={sizeOptions(10, 28, Number(drawingProperties.fontSize))} label="Font size" width={62} />
          </SettingsRow>
          <SettingsRow label="Format">
            <CompactSelect value={drawingProperties.textAlign} onChange={(textAlign) => update({ textAlign })} options={TEXT_ALIGN_OPTIONS} label="Alignment" width={76} />
            <TickName grow={false} label="Bold" checked={drawingProperties.bold} onChange={(bold) => update({ bold })} />
            <TickName grow={false} label="Italic" checked={drawingProperties.italic} onChange={(italic) => update({ italic })} />
          </SettingsRow>
        </>
      ) : null}
      <div style={compactLineStyle}>
        <TickName label="Lock position" checked={drawingProperties.locked} onChange={(locked) => update({ locked })} />
      </div>
    </>
  );

  // The lock keeps the place of a drawing, not its style. Taking the tick off here unlocks these fields too.
  const placeIsLocked = selectedDrawing?.locked === true && drawingProperties.locked;
  const lockedHint = placeIsLocked ? (
    <SettingsNote>This drawing is locked. Untick Lock position on the Style tab to move it.</SettingsNote>
  ) : null;

  const numberInput = (label: string, value: string, onChange: (value: string) => void, step: '1' | '0.01', rule: string) => {
    const isBad = value.trim() === '' || !Number.isFinite(Number(value));
    return (
      <input
        type="number"
        step={step}
        value={value}
        aria-label={label}
        aria-invalid={isBad}
        title={isBad ? `${label}: ${rule}` : label}
        onChange={(event) => onChange(event.target.value)}
        style={{ ...(step === '1' ? barInputStyle : priceInputStyle), ...(isBad ? { border: '1px solid var(--red-text)' } : {}) }}
      />
    );
  };
  const priceInput = (label: string, value: string, onChange: (value: string) => void) =>
    numberInput(label, value, onChange, '0.01', 'type a number');
  /** The place of a point in time: its date, or its bar number where a date does not tell the bar. */
  const barInput = (label: string, value: string, onChange: (value: string) => void) => (
    barDates && Number.isFinite(Number(value)) && value.trim() !== ''
      ? <BarDateInput bar={Number(value)} onChange={(bar) => onChange(String(bar))} label={`${label} date`} dates={barDates} />
      : numberInput(`${label} bar`, value, onChange, '1', 'type a bar number')
  );

  /** One point in one line: its date or its bar, then its price. */
  const pointRow = (
    label: string,
    bar: { value: string; onChange: (value: string) => void },
    price: { value: string; onChange: (value: string) => void },
  ) => (
    <div key={label} style={compactLineStyle}>
      <span style={pointLabelStyle}>{label}</span>
      {barDates ? null : <span style={coordinateLabelStyle}>Bar</span>}
      {barInput(label, bar.value, bar.onChange)}
      {barDates?.type === 'datetime-local' ? null : <span style={coordinateLabelStyle}>{valueLabel}</span>}
      {priceInput(`${label} ${valueLabel.toLowerCase()}`, price.value, price.onChange)}
    </div>
  );

  const setAnchor = (index: number, patch: Partial<{ barIndex: string; price: string }>) =>
    setDrawingProperties((state) => state ? {
      ...state,
      anchorCoordinates: state.anchorCoordinates.map((item, rowIndex) => (rowIndex === index ? { ...item, ...patch } : item)),
    } : state);

  const renderCoordinatesTab = () => (
    <fieldset disabled={placeIsLocked} style={placeFieldsetStyle}>
      {lockedHint}
      {selectedDrawing?.kind === 'hline' ? (
        <SettingsRow label={valueLabel}>
          {priceInput(valueLabel, drawingProperties.price, (price) => update({ price }))}
        </SettingsRow>
      ) : null}
      {selectedDrawing?.kind === 'vline' ? (
        <SettingsRow label={barDates ? 'Date' : 'Bar'}>
          {barInput('Line', drawingProperties.barIndex, (barIndex) => update({ barIndex }))}
        </SettingsRow>
      ) : null}
      {selectedPointDrawing && selectedDrawing?.kind !== 'vline' ? pointRow(
        'Point',
        { value: drawingProperties.barIndex, onChange: (barIndex) => update({ barIndex }) },
        { value: drawingProperties.price, onChange: (price) => update({ price }) },
      ) : null}
      {selectedAnchoredDrawing ? (
        <>
          {pointRow(
            'Point 1',
            { value: drawingProperties.startIndex, onChange: (startIndex) => update({ startIndex }) },
            { value: drawingProperties.startPrice, onChange: (startPrice) => update({ startPrice }) },
          )}
          {pointRow(
            'Point 2',
            { value: drawingProperties.endIndex, onChange: (endIndex) => update({ endIndex }) },
            { value: drawingProperties.endPrice, onChange: (endPrice) => update({ endPrice }) },
          )}
          {selectedDrawing?.kind === 'channel' ? (
            <SettingsRow label="Channel offset">
              {priceInput('Channel offset', drawingProperties.offset, (offset) => update({ offset }))}
            </SettingsRow>
          ) : null}
        </>
      ) : null}
      {selectedMultiAnchorDrawing && !isPositionDrawing ? (
        <>
          {drawingProperties.anchorCoordinates.map((anchor, index) => pointRow(
            `Point ${index + 1}`,
            { value: anchor.barIndex, onChange: (barIndex) => setAnchor(index, { barIndex }) },
            { value: anchor.price, onChange: (price) => setAnchor(index, { price }) },
          ))}
          <SettingsNote>Only the points you change here are moved.</SettingsNote>
        </>
      ) : null}
      {!selectedAnchoredDrawing && !selectedPointDrawing && !selectedMultiAnchorDrawing && selectedDrawing?.kind !== 'hline' && selectedDrawing?.kind !== 'vline' ? (
        <SettingsNote>This drawing has no point that can be typed.</SettingsNote>
      ) : null}
    </fieldset>
  );

  const renderVisibilityTab = () => (
    <>
      <SettingsRow label="On the chart">
        <TickName grow={false} label="Visible" checked={drawingProperties.visibility.visible !== false} onChange={(visible) => updateVisibility({ visible })} />
      </SettingsRow>
      <SettingsRow label="Time frames" alignTop>
        <ToggleChips
          items={TIMEFRAME_GROUPS}
          label="Time frames that show this drawing"
          isOn={(group) => isShownOnTimeframes(drawingProperties.visibility, group)}
          onToggle={updateTimeframeVisibility}
        />
      </SettingsRow>
    </>
  );

  const positionPrices = [drawingProperties.positionEntry, drawingProperties.positionTarget, drawingProperties.positionStop];
  const positionMetrics = selectedDrawing && isPositionKind(selectedDrawing.kind) && positionPrices.every((price) => Number.isFinite(Number(price)) && price.trim())
    ? calculatePositionMetrics(selectedDrawing.kind, positionPrices.map((price) => ({ price: Number(price) })))
    : null;

  const renderInputsTab = () => {
    if (!selectedDrawing || !isPositionKind(selectedDrawing.kind)) return null;
    return (
      <fieldset disabled={placeIsLocked} style={placeFieldsetStyle}>
        {lockedHint}
        <SettingsRow label="Entry">
          {priceInput('Entry price', drawingProperties.positionEntry, (positionEntry) => update({ positionEntry }))}
        </SettingsRow>
        <SettingsRow label="Target">
          {priceInput('Target price', drawingProperties.positionTarget, (positionTarget) => update({ positionTarget }))}
        </SettingsRow>
        <SettingsRow label="Stop">
          {priceInput('Stop price', drawingProperties.positionStop, (positionStop) => update({ positionStop }))}
        </SettingsRow>
        {(['From', 'To'] as const).map((label, index) => (
          <SettingsRow key={label} label={label}>
            {barInput(label, drawingProperties.anchorCoordinates[index]?.barIndex ?? '', (barIndex) => setAnchor(index, { barIndex }))}
          </SettingsRow>
        ))}
        <SettingsNote tone={positionMetrics?.validOrientation === false ? 'error' : 'quiet'}>
          {selectedDrawing.kind === 'longPosition' ? 'Long: Target > Entry > Stop.' : 'Short: Stop > Entry > Target.'}
        </SettingsNote>
      </fieldset>
    );
  };

  const sizing = drawingProperties.positionSizing;
  const sizeInput = (label: string, field: Exclude<keyof PositionSizingFields, 'riskUnit'>, placeholder = '') => {
    const isBad = sizing[field].trim() !== '' && !(Number(sizing[field]) > 0);
    return (
      <input
        type="number"
        min="0"
        step="any"
        value={sizing[field]}
        placeholder={placeholder}
        aria-label={label}
        aria-invalid={isBad}
        title={isBad ? `${label}: type a number above 0, or leave it empty` : label}
        onChange={(event) => update({ positionSizing: { ...sizing, [field]: event.target.value } })}
        style={{ ...priceInputStyle, ...(isBad ? { border: '1px solid var(--red-text)' } : {}) }}
      />
    );
  };

  /** How many to trade, and what that makes or loses. A lock holds the place of the drawing, not these. */
  const renderPositionSize = () => {
    if (!selectedDrawing || !isPositionKind(selectedDrawing.kind)) return null;
    const metrics = positionMetrics?.validOrientation ? positionMetrics : null;
    const typed = readPositionSizing(sizing);
    const size = metrics && typed ? calculatePositionSize(metrics, typed) : null;
    const fromRisk = metrics && typed ? calculatePositionSize(metrics, { ...typed, quantity: undefined }) : null;
    return (
      <>
        <SettingsRow label={`Account ${currency}`.trim()}>{sizeInput(`Account ${currency}`.trim(), 'account')}</SettingsRow>
        <SettingsRow label="Risk" title="What may be lost at the stop">
          {sizeInput('Risk', 'risk')}
          <CompactSelect
            value={sizing.riskUnit}
            onChange={(riskUnit) => update({ positionSizing: { ...sizing, riskUnit } })}
            options={[{ value: 'percent', label: '%' }, { value: 'amount', label: currency || 'Cash' }]}
            label="Risk in percent or money"
            width={58}
          />
        </SettingsRow>
        <SettingsRow label="Lot size">{sizeInput('Lot size', 'lot', '1')}</SettingsRow>
        <SettingsRow label="Quantity" title="Left empty, it follows from the account, the risk and the lot size">
          {sizeInput('Quantity', 'quantity', fromRisk ? String(fromRisk.quantity) : '')}
        </SettingsRow>
        {metrics && typed ? <SettingsNote>
          {!size
            ? 'Type an account and a risk, and the quantity follows. Or type a quantity.'
            : size.quantity === 0
              ? 'One lot would lose more at the stop than this risk.'
              : `${formatPrice(size.quantity, 0, 2)} for ${formatMoney(size.value, currency)}: +${formatMoney(size.profit, currency)} at the target, -${formatMoney(size.loss, currency)} at the stop, before costs.${typed?.accountSize && size.value > typed.accountSize ? ' That is more than the account.' : ''}`}
        </SettingsNote> : null}
        <SettingsNote>For planning on the chart only. No order is sent.</SettingsNote>
      </>
    );
  };

  const templateItems: ActionMenuItem[] = [
    { kind: 'action', id: 'reset', label: 'Reset to default' },
    { kind: 'heading', label: 'My default, for new ones' },
    { kind: 'action', id: 'save-default', label: 'Save as my default' },
    ...(templates.some((template) => template.isDefault) ? [{ kind: 'action' as const, id: 'forget-default', label: 'Remove my default' }] : []),
    { kind: 'heading', label: 'Templates' },
    ...templates.map((template) => ({
      kind: 'template' as const,
      id: template.id,
      name: template.name,
      note: template.isDefault ? '(default)' : undefined,
      more: template.isDefault ? undefined : { label: 'Make default', onChoose: () => handleToggleDefaultTemplate(template.id) },
    })),
    { kind: 'action', id: 'save', label: 'Save as template…' },
  ];
  const usedTemplate = templates.find((template) => template.id === selectedTemplateId);

  return (
    <DrawingPropertiesFrame
      embedded={embedded}
      backdropRef={backdropRef}
      panelRef={panelRef}
      bounds={dialogBounds}
      onClose={onClose}
    >
        {embedded ? null : (
          <div style={propertiesHeaderStyle} onPointerDown={beginHeaderDrag}>
            <strong>{propertiesTitle}</strong>
            <button type="button" style={propertiesCloseButtonStyle} onClick={onClose} aria-label="Close drawing properties">×</button>
          </div>
        )}
        <SettingsTabs tabs={settingsTabs} active={activeTab} onChange={setActiveTab} label="Drawing properties" />
        {/* The lines stand in a column inside the part that scrolls: as its own children they would be pressed together first. */}
        <div style={compactScrollStyle}>
          <div style={compactPanelStyle}>
            {activeTab === 'inputs' ? <>{renderInputsTab()}{renderPositionSize()}</> : null}
            {activeTab === 'style' ? renderStyleTab() : null}
            {activeTab === 'coordinates' ? renderCoordinatesTab() : null}
            {activeTab === 'visibility' ? renderVisibilityTab() : null}
          </div>
        </div>
        {isSavingTemplate ? (
          <form
            style={compactFooterStyle}
            onSubmit={(event) => {
              event.preventDefault();
              handleSaveTemplate();
            }}
          >
            <input
              autoFocus
              type="text"
              value={templateNameInput}
              maxLength={40}
              placeholder="Name of the template"
              aria-label="Name of the template"
              onChange={(event) => setTemplateNameInput(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== 'Escape') return;
                // Escape leaves the name, not the window.
                event.preventDefault();
                event.stopPropagation();
                setIsSavingTemplate(false);
              }}
              style={{ ...propertyInputStyle, flex: 1 }}
            />
            <button type="button" style={compactButtonStyle} onClick={() => setIsSavingTemplate(false)}>Back</button>
            <button type="submit" style={compactPrimaryButtonStyle} disabled={!templateNameInput.trim()}>Keep</button>
          </form>
        ) : (
          <div style={compactFooterStyle}>
            <ActionMenu
              label="Templates"
              title={usedTemplate ? `Defaults and templates. Now: ${usedTemplate.name}` : 'Defaults and templates'}
              items={templateItems}
              onAction={handleTemplateAction}
              onUseTemplate={handleApplyTemplate}
              onDeleteTemplate={handleDeleteTemplate}
            />
            <button
              type="button"
              disabled={Boolean(selectedDrawing?.locked)}
              title={selectedDrawing?.locked ? 'Unlock the drawing before deleting it.' : 'Delete this drawing'}
              style={{ ...compactButtonStyle, opacity: selectedDrawing?.locked ? 0.45 : 1 }}
              onClick={() => {
                if (!selectedDrawing?.locked) onDelete(drawingProperties.drawingId);
              }}
            >
              Delete
            </button>
            <span style={{ flex: 1 }} />
            <button type="button" style={compactButtonStyle} onClick={onClose} title="Close and put the drawing back">
              Cancel
            </button>
            <button type="button" style={compactPrimaryButtonStyle} onClick={onSave}>
              OK
            </button>
          </div>
        )}
    </DrawingPropertiesFrame>
  );
}

const LEVEL_FORMAT_OPTIONS = [
  { value: 'coefficient' as const, label: 'Coefficient' },
  { value: 'percent' as const, label: 'Percent' },
];

const EXTENSION_OPTIONS = [
  { value: 'none' as const, label: "Don't extend" },
  { value: 'left' as const, label: 'Left' },
  { value: 'right' as const, label: 'Right' },
  { value: 'both' as const, label: 'Both' },
];

const LABEL_POSITION_OPTIONS = [
  { value: 'left' as const, label: 'Left' },
  { value: 'right' as const, label: 'Right' },
];

const FONT_OPTIONS = [
  { value: 'sans' as const, label: 'Sans-serif' },
  { value: 'serif' as const, label: 'Serif' },
  { value: 'mono' as const, label: 'Monospace' },
];

const TEXT_ALIGN_OPTIONS = [
  { value: 'left' as const, label: 'Left' },
  { value: 'center' as const, label: 'Center' },
  { value: 'right' as const, label: 'Right' },
];

const INTRADAY_GROUPS: readonly TimeframeGroup[] = ['ticks', 'seconds', 'minutes', 'hours', 'ranges'];

/** A line style does nothing for these. Their width sets their size. */

/** Whole sizes from the least to the most, and the present one if it is another. */
function sizeOptions(least: number, most: number, present: number): Array<{ value: string; label: string }> {
  const sizes = Array.from({ length: most - least + 1 }, (_, index) => least + index);
  if (Number.isFinite(present) && !sizes.includes(present)) sizes.push(present);
  return sizes.sort((a, b) => a - b).map((size) => ({ value: String(size), label: `${size} px` }));
}

/**
 * PW2: the stand-alone panel over the chart (backdrop, own drag and resize, dialog role) or,
 * when embedded in its window, a plain panel that fills the window body.
 */
function DrawingPropertiesFrame({
  embedded,
  backdropRef,
  panelRef,
  bounds,
  onClose,
  children,
}: {
  embedded: boolean;
  backdropRef: RefObject<HTMLDivElement>;
  panelRef: RefObject<HTMLDivElement>;
  bounds: DialogBounds;
  onClose: () => void;
  children: ReactNode;
}) {
  if (embedded) {
    return (
      <div ref={panelRef} tabIndex={-1} style={embeddedPanelStyle}>
        {children}
      </div>
    );
  }
  return (
    <div ref={backdropRef} style={propertiesBackdropStyle} onMouseDown={onClose}>
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label="Drawing properties"
        tabIndex={-1}
        style={{ ...propertiesPanelStyle, left: bounds.x, top: bounds.y, width: bounds.width, height: bounds.height }}
        onMouseDown={(event) => event.stopPropagation()}
      >
        {children}
      </div>
    </div>
  );
}

export interface DialogBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

const DRAWING_PROPERTIES_BOUNDS_KEY = 'eod.chart.drawing-properties.bounds.v2';

export function readDrawingPropertiesDialogBounds(): DialogBounds {
  if (typeof window === 'undefined') return { x: -1, y: -1, width: COMPACT_SETTINGS_WIDTH, height: 300 };
  try {
    const raw = window.localStorage.getItem(DRAWING_PROPERTIES_BOUNDS_KEY);
    if (!raw) return { x: -1, y: -1, width: COMPACT_SETTINGS_WIDTH, height: 300 };
    const parsed = JSON.parse(raw) as Partial<DialogBounds>;
    return {
      x: Number.isFinite(parsed.x) ? Number(parsed.x) : -1,
      y: Number.isFinite(parsed.y) ? Number(parsed.y) : -1,
      width: Number.isFinite(parsed.width) ? Number(parsed.width) : COMPACT_SETTINGS_WIDTH,
      height: Number.isFinite(parsed.height) ? Number(parsed.height) : 300,
    };
  } catch {
    return { x: -1, y: -1, width: COMPACT_SETTINGS_WIDTH, height: 300 };
  }
}

export function persistDrawingPropertiesDialogBounds(bounds: DialogBounds): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(DRAWING_PROPERTIES_BOUNDS_KEY, JSON.stringify(bounds));
  } catch {
    // Non-critical UI preference persistence.
  }
}

const propertyInputStyle: CSSProperties = { ...compactInputStyle, flex: 'none' };
const barInputStyle: CSSProperties = { ...propertyInputStyle, width: 62 };
const priceInputStyle: CSSProperties = { ...propertyInputStyle, width: 88 };
const coordinateLabelStyle: CSSProperties = { color: 'var(--text-dim)' };
const pointLabelStyle: CSSProperties = { width: 46, flex: 'none', color: 'var(--text-dim)' };

/** A fieldset switches all its fields off together; it looks like the other tabs. */
const placeFieldsetStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 4,
  minWidth: 0,
  margin: 0,
  padding: 0,
  border: 0,
};

// PW2: inside the FloatingWindow, which is as tall as this panel.
const embeddedPanelStyle: CSSProperties = {
  minHeight: 0,
  display: 'flex',
  flexDirection: 'column',
  background: 'var(--bg)',
  overflow: 'hidden',
};

const propertiesBackdropStyle: CSSProperties = {
  position: 'absolute',
  inset: 0,
  background: 'rgba(0, 0, 0, 0.15)', // Clear non-blur overlay
  zIndex: 900,
  overflow: 'hidden',
};

const propertiesPanelStyle: CSSProperties = {
  position: 'absolute',
  display: 'flex',
  flexDirection: 'column',
  minWidth: 340,
  minHeight: 200,
  maxWidth: 'calc(100% - 16px)',
  maxHeight: 'calc(100% - 16px)',
  border: '1px solid var(--border2)',
  borderRadius: 10,
  background: 'var(--bg2)',
  boxShadow: '0 20px 35px -5px rgba(0, 0, 0, 0.6), 0 0 0 1px var(--border2)',
  overflow: 'hidden',
  resize: 'both',
};

const propertiesHeaderStyle: CSSProperties = {
  display: 'flex',
  flexShrink: 0,
  alignItems: 'center',
  justifyContent: 'space-between',
  padding: '8px 12px',
  borderBottom: '1px solid var(--border)',
  background: 'var(--bg)',
  color: 'var(--text)',
  fontSize: 13,
  cursor: 'grab',
  userSelect: 'none',
  touchAction: 'none',
};

const propertiesCloseButtonStyle: CSSProperties = {
  width: 24,
  height: 24,
  border: '1px solid var(--border2)',
  borderRadius: 5,
  background: 'transparent',
  color: 'var(--text)',
  cursor: 'pointer',
  fontSize: 13,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
};
