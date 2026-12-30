import { useEffect, useRef, useState, type CSSProperties, type Dispatch, type PointerEvent as ReactPointerEvent, type ReactNode, type RefObject, type SetStateAction } from 'react';
import { useDialogFocus } from '@/features/app/useDialogFocus';
import type { ChartDrawing, DrawingLabelPosition, DrawingLineStyle, TextDrawingBase } from '@/engine/types';
import type { DrawingPresentationSettings, UnifiedFillPresentationSettings, UnifiedLinePresentationSettings, UnifiedSettingsTimeframe, UnifiedTimeframeVisibilitySettings } from '@/engine/UnifiedStyleContracts';
import { DRAWING_SETTINGS_TABS, getDrawingSettingsTabs, getDrawingStyleSchemaForDrawing, isAdvancedDrawingStyleKind, type DrawingSettingsTab } from '@/engine/DrawingStyleSchema';
import { drawingSupportsExtension, drawingSupportsLabelPosition, drawingSupportsLabelVisibility } from '@/engine/DrawingCapabilities';
import { getDrawingKindTitle } from '@/engine/DrawingMetadata';
import {
  getDrawingTemplates,
  saveDrawingTemplate,
  deleteDrawingTemplate,
  setDefaultDrawingTemplate,
  applyDrawingTemplate,
  type DrawingTemplate,
} from '@/features/drawings/drawingTemplates';
import { adaptTemplatePresentation, presentationToSave } from '@/features/drawings/drawingPropertiesForm';
import {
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
  compactSelectStyle,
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
  const isPositionDrawing = selectedDrawing?.kind === 'longPosition' || selectedDrawing?.kind === 'shortPosition';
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
      setDrawingProperties((state) => (state ? {
        ...applyDrawingTemplate(target, state),
        presentation: target.style.presentation
          ? adaptTemplatePresentation(selectedDrawing, state.presentation, target.style.presentation)
          : state.presentation,
      } : state));
    }
  };

  const handleSaveTemplate = () => {
    if (!templateNameInput.trim() || !selectedDrawing || !drawingProperties) return;
    const created = saveDrawingTemplate(templateNameInput.trim(), selectedDrawing.kind, {
      ...drawingProperties,
      presentation: presentationToSave(selectedDrawing, drawingProperties.presentation),
    });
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
  const advancedStyleSchema =
    selectedDrawing && isAdvancedDrawingStyleKind(selectedDrawing.kind) ? getDrawingStyleSchemaForDrawing(selectedDrawing) : null;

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

  const updateTimeframeVisibility = (timeframe: UnifiedSettingsTimeframe, visible: boolean) => {
    setDrawingProperties((state) =>
      state
        ? {
            ...state,
            visibility: {
              ...state.visibility,
              timeframes: { ...state.visibility.timeframes, [timeframe]: visible },
            },
          }
        : state,
    );
  };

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

  const renderAdvancedStyle = () => {
    if (!advancedStyleSchema) return null;
    return (
      <>
        {advancedStyleSchema.lines.map((slotDefinition) => {
          const line = drawingProperties.presentation.lines?.[slotDefinition.id] ?? {};
          return (
            <div key={slotDefinition.id} style={compactLineStyle}>
              <TickName
                checked={line.visible !== false}
                label={slotDefinition.label}
                onChange={(visible) => updateLinePresentation(slotDefinition.id, { visible })}
              />
              <ColorSwatch
                value={line.color ?? slotDefinition.defaultColor ?? drawingProperties.color}
                onChange={(color) => updateLinePresentation(slotDefinition.id, { color })}
                label={`Choose ${slotDefinition.label} color`}
              />
              <LineWidthSelect
                value={line.lineWidth ?? Number(drawingProperties.lineWidth)}
                widths={DRAWING_LINE_WIDTHS}
                onChange={(lineWidth) => updateLinePresentation(slotDefinition.id, { lineWidth })}
                label={`${slotDefinition.label} width`}
              />
              <LineStyleSelect
                value={line.lineStyle ?? drawingProperties.lineStyle}
                onChange={(lineStyle) => updateLinePresentation(slotDefinition.id, { lineStyle })}
                label={`${slotDefinition.label} style`}
              />
              <OpacityInput
                short
                value={line.opacity ?? 1}
                onChange={(opacity) => updateLinePresentation(slotDefinition.id, { opacity })}
                label={`${slotDefinition.label} opacity percent`}
              />
            </div>
          );
        })}
        {advancedStyleSchema.fills.map((slotDefinition) => {
          const fillState = drawingProperties.presentation.fills?.[slotDefinition.id] ?? {};
          return (
            <div key={slotDefinition.id} style={compactLineStyle}>
              <TickName
                checked={fillState.visible !== false}
                label={slotDefinition.label}
                onChange={(visible) => updateFillPresentation(slotDefinition.id, { visible })}
              />
              {slotDefinition.usesLineColors ? (
                <span style={{ color: 'var(--text-dim)', fontSize: 11 }}>Level colors</span>
              ) : (
                <ColorSwatch
                  value={fillState.color ?? slotDefinition.defaultColor ?? drawingProperties.color}
                  onChange={(color) => updateFillPresentation(slotDefinition.id, { color })}
                  label={`Choose ${slotDefinition.label} color`}
                />
              )}
              <OpacityInput
                value={fillState.opacity ?? slotDefinition.defaultOpacity ?? 0.08}
                onChange={(opacity) => updateFillPresentation(slotDefinition.id, { opacity })}
                label={`${slotDefinition.label} opacity percent`}
              />
            </div>
          );
        })}
        <SettingsRow label="Handles" title="Handle / construction color">
          <ColorSwatch
            value={drawingProperties.color}
            onChange={(color) => update({ color })}
            label="Choose handle and construction color"
          />
        </SettingsRow>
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
      {advancedStyleSchema ? renderAdvancedStyle() : (
        <SettingsRow label="Line">
          <ColorSwatch value={drawingProperties.color} onChange={(color) => update({ color })} label="Choose drawing color" />
          <LineWidthSelect
            value={Number(drawingProperties.lineWidth)}
            widths={DRAWING_LINE_WIDTHS}
            onChange={(lineWidth) => update({ lineWidth: String(lineWidth) })}
            label="Line width"
          />
          <LineStyleSelect value={drawingProperties.lineStyle} onChange={(lineStyle) => update({ lineStyle })} label="Line style" />
        </SettingsRow>
      )}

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

      {supportsLabelVisibility || supportsLabelPosition || advancedStyleSchema?.supportsLabelStyle ? (
        <SettingsRow label="Labels">
          {supportsLabelVisibility ? (
            <TickName grow={false} label="Show" title="Show labels" checked={drawingProperties.showLabel} onChange={(showLabel) => update({ showLabel })} />
          ) : null}
          {supportsLabelPosition ? (
            <CompactSelect value={drawingProperties.labelPosition} onChange={(labelPosition) => update({ labelPosition })} options={LABEL_POSITION_OPTIONS} label="Label position" width={64} />
          ) : null}
          {advancedStyleSchema?.supportsLabelStyle ? (
            <CompactSelect
              value={String(drawingProperties.presentation.labels?.fontSize ?? 11)}
              onChange={(fontSize) => updateLabelPresentation({ fontSize: Number(fontSize) })}
              options={sizeOptions(10, 16, drawingProperties.presentation.labels?.fontSize ?? 11)}
              label="Label font size"
              width={62}
            />
          ) : null}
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
          <SettingsRow label="Text">
            <input type="text" aria-label="Text" value={drawingProperties.text} onChange={(event) => update({ text: event.target.value })} style={{ ...propertyInputStyle, flex: 1 }} />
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

  const coordinateInput = (label: string, value: string, onChange: (value: string) => void, step: '1' | '0.01') => (
    <input
      type="number"
      step={step}
      value={value}
      aria-label={label}
      title={label}
      onChange={(event) => onChange(event.target.value)}
      style={step === '1' ? barInputStyle : priceInputStyle}
    />
  );

  /** One point in one line: its bar, then its price. */
  const pointRow = (
    label: string,
    bar: { value: string; onChange: (value: string) => void },
    price: { value: string; onChange: (value: string) => void },
  ) => (
    <SettingsRow key={label} label={label}>
      <span style={coordinateLabelStyle}>Bar</span>
      {coordinateInput(`${label} bar`, bar.value, bar.onChange, '1')}
      <span style={coordinateLabelStyle}>{valueLabel}</span>
      {coordinateInput(`${label} ${valueLabel.toLowerCase()}`, price.value, price.onChange, '0.01')}
    </SettingsRow>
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
          {coordinateInput(valueLabel, drawingProperties.price, (price) => update({ price }), '0.01')}
        </SettingsRow>
      ) : null}
      {selectedDrawing?.kind === 'vline' ? (
        <SettingsRow label="Bar">
          {coordinateInput('Bar', drawingProperties.barIndex, (barIndex) => update({ barIndex }), '1')}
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
              {coordinateInput('Channel offset', drawingProperties.offset, (offset) => update({ offset }), '0.01')}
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
          items={DRAWING_TIMEFRAME_CHIPS}
          label="Time frames that show this drawing"
          isOn={(timeframe) => drawingProperties.visibility.timeframes?.[timeframe] !== false}
          onToggle={updateTimeframeVisibility}
        />
      </SettingsRow>
    </>
  );

  const renderInputsTab = () => {
    if (!isPositionDrawing) return null;
    return (
      <fieldset disabled={placeIsLocked} style={placeFieldsetStyle}>
        {lockedHint}
        <SettingsRow label="Entry">
          {coordinateInput('Entry price', drawingProperties.positionEntry, (positionEntry) => update({ positionEntry }), '0.01')}
        </SettingsRow>
        <SettingsRow label="Target">
          {coordinateInput('Target price', drawingProperties.positionTarget, (positionTarget) => update({ positionTarget }), '0.01')}
        </SettingsRow>
        <SettingsRow label="Stop">
          {coordinateInput('Stop price', drawingProperties.positionStop, (positionStop) => update({ positionStop }), '0.01')}
        </SettingsRow>
        <SettingsNote>
          {selectedDrawing?.kind === 'longPosition' ? 'Long: Target > Entry > Stop.' : 'Short: Stop > Entry > Target.'}
          {' '}A price on the wrong side of the entry is put at the same distance on the right side.
        </SettingsNote>
        <SettingsNote>For planning on the chart only. No order is sent.</SettingsNote>
      </fieldset>
    );
  };

  const templateAction = (action: string) => {
    if (action === 'save') setIsSavingTemplate(true);
    else if (action.startsWith('use:')) handleApplyTemplate(action.slice(4));
    else if (action.startsWith('default:')) handleToggleDefaultTemplate(action.slice(8));
    else if (action.startsWith('delete:')) handleDeleteTemplate(action.slice(7));
  };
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
        <div style={{ ...compactPanelStyle, ...compactScrollStyle }}>
          {activeTab === 'inputs' ? renderInputsTab() : null}
          {activeTab === 'style' ? renderStyleTab() : null}
          {activeTab === 'coordinates' ? renderCoordinatesTab() : null}
          {activeTab === 'visibility' ? renderVisibilityTab() : null}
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
            <select
              value=""
              aria-label="Templates"
              title={usedTemplate ? `Templates. Now: ${usedTemplate.name}` : 'Templates'}
              onChange={(event) => templateAction(event.target.value)}
              style={{ ...compactSelectStyle, width: 88 }}
            >
              <option value="" disabled hidden>Templates</option>
              <option value="save">Save as template…</option>
              {templates.length > 0 ? (
                <>
                  <optgroup label="Use a template">
                    {templates.map((t) => <option key={t.id} value={`use:${t.id}`}>{t.name}</option>)}
                  </optgroup>
                  <optgroup label="Default for new drawings">
                    {templates.map((t) => <option key={t.id} value={`default:${t.id}`}>{t.isDefault ? `${t.name} (now the default)` : t.name}</option>)}
                  </optgroup>
                  <optgroup label="Delete a template">
                    {templates.map((t) => <option key={t.id} value={`delete:${t.id}`}>{t.name}</option>)}
                  </optgroup>
                </>
              ) : null}
            </select>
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

const DRAWING_LINE_WIDTHS = [1, 1.5, 2, 3, 4, 5, 6];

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

const DRAWING_TIMEFRAME_CHIPS = (['D', 'W', 'M', 'Q', 'Y'] as UnifiedSettingsTimeframe[]).map((id) => ({ id, label: id }));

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
