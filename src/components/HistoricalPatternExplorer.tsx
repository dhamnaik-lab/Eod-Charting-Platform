import type { CSSProperties, SyntheticEvent } from 'react';
import {
  formatLifecycleStageLabel,
  isDevelopingLifecycleStage,
  isTerminalLifecycleStage,
} from '@/features/chartPatterns/lifecycle';
import type { ChartPatternLifecycleStage } from '@/features/chartPatterns/types';
import type {
  HistoricalPatternEpisode,
  HistoricalPatternStepDirection,
} from '@/features/scanner/historicalPatternExplorer';
import type { PatternListRow } from '@/features/chartPatterns/patternToDrawings';

export interface HistoricalPatternExplorerProps {
  episodes: readonly HistoricalPatternEpisode[];
  activeIndex: number;
  topOffset: number;
  rightOffset: number;
  onStep: (direction: HistoricalPatternStepDirection) => void;
  /** P3: the pattern list panel. The caller owns the open state and computes the rows. */
  listOpen?: boolean;
  listRows?: readonly PatternListRow[];
  onToggleList?: () => void;
  onSelectEpisode?: (episodeIndex: number) => void;
  /** P3: keep the episode at this index as normal, editable drawings. */
  onKeep?: (episodeIndex: number) => void;
}

const stopPointerEvent = (event: SyntheticEvent) => {
  event.stopPropagation();
};

function getLifecycleBadgeColors(stage: ChartPatternLifecycleStage): {
  color: string;
  background: string;
  borderColor: string;
} {
  if (stage === 'target-reached') {
    return {
      color: '#5a9e82',
      background: 'rgba(90, 158, 130, 0.14)',
      borderColor: 'rgba(90, 158, 130, 0.35)',
    };
  }
  if (stage === 'failed') {
    return {
      color: '#a8646a',
      background: 'rgba(168, 100, 106, 0.14)',
      borderColor: 'rgba(168, 100, 106, 0.35)',
    };
  }
  if (stage === 'expired') {
    return {
      color: '#7f8a99',
      background: 'rgba(127, 138, 153, 0.14)',
      borderColor: 'rgba(127, 138, 153, 0.35)',
    };
  }
  if (isDevelopingLifecycleStage(stage)) {
    return {
      color: 'var(--accent)',
      background: 'var(--accent-soft)',
      borderColor: 'var(--accent)',
    };
  }
  if (!isTerminalLifecycleStage(stage)) {
    return {
      color: '#20d18b',
      background: 'rgba(32, 209, 139, 0.12)',
      borderColor: 'rgba(32, 209, 139, 0.32)',
    };
  }
  return {
    color: 'var(--text-dim)',
    background: 'transparent',
    borderColor: 'var(--border)',
  };
}

export function HistoricalPatternExplorer({
  episodes,
  activeIndex,
  topOffset,
  rightOffset,
  onStep,
  listOpen,
  listRows,
  onToggleList,
  onSelectEpisode,
  onKeep,
}: HistoricalPatternExplorerProps) {
  if (episodes.length === 0) {
    return null;
  }

  const safeIndex =
    activeIndex >= 0 && activeIndex < episodes.length ? activeIndex : episodes.length - 1;
  const episode = episodes[safeIndex];
  if (!episode) {
    return null;
  }

  const atFirst = safeIndex <= 0;
  const atLast = safeIndex >= episodes.length - 1;
  const roundedScore =
    typeof episode.score === 'number' && Number.isFinite(episode.score)
      ? Math.round(episode.score)
      : null;

  const stageBadgeText = episode.lifecycleStage
    ? `${formatLifecycleStageLabel(episode.lifecycleStage)}${
        isDevelopingLifecycleStage(episode.lifecycleStage) &&
        typeof episode.breakoutDistancePct === 'number' &&
        Number.isFinite(episode.breakoutDistancePct)
          ? ` · ${episode.breakoutDistancePct.toFixed(1)}%`
          : ''
      }`
    : null;

  return (
    <div
      data-testid="historical-pattern-explorer"
      role="region"
      aria-label="Historical pattern explorer"
      style={{
        ...explorerShellStyle,
        top: topOffset,
        right: rightOffset,
      }}
      onMouseDown={stopPointerEvent}
      onClick={stopPointerEvent}
      onDoubleClick={stopPointerEvent}
      onWheel={stopPointerEvent}
    >
      <div style={navGroupStyle}>
        <button
          type="button"
          aria-label="Previous pattern"
          title="Previous pattern"
          disabled={atFirst}
          style={navButtonStyle(atFirst)}
          onMouseDown={stopPointerEvent}
          onClick={(event) => {
            event.stopPropagation();
            onStep('prev');
          }}
        >
          ‹
        </button>
        <span data-testid="historical-pattern-explorer-counter" style={counterStyle}>
          {`${safeIndex + 1} / ${episodes.length}`}
        </span>
        <button
          type="button"
          aria-label="Next pattern"
          title="Next pattern"
          disabled={atLast}
          style={navButtonStyle(atLast)}
          onMouseDown={stopPointerEvent}
          onClick={(event) => {
            event.stopPropagation();
            onStep('next');
          }}
        >
          ›
        </button>
        <button
          type="button"
          aria-label="Latest pattern"
          title={atLast ? 'Center on latest pattern' : 'Jump to latest pattern'}
          style={latestButtonStyle(!atLast)}
          onMouseDown={stopPointerEvent}
          onClick={(event) => {
            event.stopPropagation();
            onStep('latest');
          }}
        >
          Latest
        </button>
      </div>
      <span aria-hidden="true" style={dividerStyle} />
      <div style={detailsGroupStyle}>
        <span
          data-testid="historical-pattern-explorer-name"
          title={episode.scannerName}
          style={patternNameStyle}
        >
          {episode.scannerName}
        </span>
        <span data-testid="historical-pattern-explorer-date" style={dateStyle}>
          {episode.date}
        </span>
        {roundedScore !== null ? (
          <span
            data-testid="historical-pattern-explorer-score"
            title={`Quality score ${roundedScore}/100`}
            style={scorePillStyle}
          >
            {`Q${roundedScore}`}
          </span>
        ) : null}
        {stageBadgeText && episode.lifecycleStage ? (
          <span
            data-testid="historical-pattern-explorer-stage"
            style={{
              ...stageBadgeStyle,
              ...getLifecycleBadgeColors(episode.lifecycleStage),
            }}
          >
            {stageBadgeText}
          </span>
        ) : null}
      </div>
      {onKeep || onToggleList ? <span aria-hidden="true" style={dividerStyle} /> : null}
      {onKeep ? (
        <button
          type="button"
          data-testid="historical-pattern-explorer-keep"
          aria-label="Keep pattern as drawing"
          title="Keep this pattern as editable drawings saved with the chart"
          style={latestButtonStyle(false)}
          onMouseDown={stopPointerEvent}
          onClick={(event) => {
            event.stopPropagation();
            onKeep(safeIndex);
          }}
        >
          Keep
        </button>
      ) : null}
      {onToggleList ? (
        <button
          type="button"
          data-testid="historical-pattern-explorer-list-toggle"
          aria-label="Pattern list"
          aria-expanded={Boolean(listOpen)}
          title={listOpen ? 'Hide the pattern list' : 'Show all patterns on this chart'}
          style={latestButtonStyle(Boolean(listOpen))}
          onMouseDown={stopPointerEvent}
          onClick={(event) => {
            event.stopPropagation();
            onToggleList();
          }}
        >
          List
        </button>
      ) : null}
      {listOpen && listRows ? (
        <PatternListPanel
          rows={listRows}
          activeIndex={safeIndex}
          {...(onSelectEpisode ? { onSelectEpisode } : {})}
          {...(onKeep ? { onKeep } : {})}
        />
      ) : null}
    </div>
  );
}

function formatPrice(value: number): string {
  return value.toFixed(2);
}

interface PatternListPanelProps {
  rows: readonly PatternListRow[];
  activeIndex: number;
  onSelectEpisode?: (episodeIndex: number) => void;
  onKeep?: (episodeIndex: number) => void;
}

/** P3: every pattern the explorer steps through, newest first; a row click shows that pattern. */
export function PatternListPanel({ rows, activeIndex, onSelectEpisode, onKeep }: PatternListPanelProps) {
  return (
    <div
      data-testid="historical-pattern-list"
      role="dialog"
      aria-label="Patterns on this chart"
      style={listPanelStyle}
      onMouseDown={stopPointerEvent}
      onClick={stopPointerEvent}
      onDoubleClick={stopPointerEvent}
      onWheel={stopPointerEvent}
    >
      <table style={listTableStyle}>
        <thead>
          <tr>
            <th style={listHeadCellStyle}>Pattern</th>
            <th style={listHeadCellStyle}>End date</th>
            <th style={listHeadCellStyle}>Stage</th>
            <th style={listNumericHeadCellStyle} title="Quality score">Q</th>
            <th style={listNumericHeadCellStyle} title="Length in bars">Bars</th>
            <th style={listNumericHeadCellStyle}>Breakout</th>
            <th style={listNumericHeadCellStyle}>Target</th>
            {onKeep ? <th style={listHeadCellStyle} aria-label="Keep as drawing" /> : null}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const active = row.episodeIndex === activeIndex;
            return (
              <tr
                key={row.id}
                data-testid="historical-pattern-list-row"
                data-active={active ? 'true' : undefined}
                aria-current={active ? 'true' : undefined}
                style={listRowStyle(active)}
                onClick={(event) => {
                  event.stopPropagation();
                  onSelectEpisode?.(row.episodeIndex);
                }}
              >
                <td style={listNameCellStyle} title={row.name}>{row.name}</td>
                <td style={listCellStyle}>{row.date}</td>
                <td style={listCellStyle}>
                  {row.lifecycleStage ? formatLifecycleStageLabel(row.lifecycleStage) : '—'}
                </td>
                <td style={listNumericCellStyle}>{row.score !== null ? row.score : '—'}</td>
                <td style={listNumericCellStyle}>{row.bars !== null ? row.bars : '—'}</td>
                <td style={listNumericCellStyle}>
                  {row.breakout.length > 0 ? row.breakout.map(formatPrice).join(' / ') : '—'}
                </td>
                <td style={listNumericCellStyle}>{row.target !== null ? formatPrice(row.target) : '—'}</td>
                {onKeep ? (
                  <td style={listCellStyle}>
                    <button
                      type="button"
                      data-testid="historical-pattern-list-keep"
                      aria-label={`Keep ${row.name} of ${row.date} as drawing`}
                      title="Keep as editable drawings"
                      style={latestButtonStyle(false)}
                      onMouseDown={stopPointerEvent}
                      onClick={(event) => {
                        event.stopPropagation();
                        onKeep(row.episodeIndex);
                      }}
                    >
                      Keep
                    </button>
                  </td>
                ) : null}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

const explorerShellStyle: CSSProperties = {
  position: 'absolute',
  zIndex: 11,
  display: 'inline-flex',
  alignItems: 'center',
  gap: 6,
  maxWidth: 'calc(100% - 120px)',
  height: 24,
  padding: '0 6px',
  border: '1px solid var(--border)',
  borderRadius: 5,
  background: 'var(--bg3)',
  color: 'var(--text)',
  fontSize: 11,
  lineHeight: '16px',
  boxShadow: '0 4px 14px rgba(0, 0, 0, 0.24)',
  pointerEvents: 'auto',
  userSelect: 'none',
  whiteSpace: 'nowrap',
};

const navGroupStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 3,
  flex: '0 0 auto',
};

const navButtonStyle = (disabled: boolean): CSSProperties => ({
  width: 18,
  height: 18,
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  padding: 0,
  border: '1px solid var(--border)',
  borderRadius: 3,
  background: 'transparent',
  color: disabled ? 'var(--text-dim)' : 'var(--text)',
  opacity: disabled ? 0.45 : 1,
  cursor: disabled ? 'default' : 'pointer',
  fontSize: 12,
  fontWeight: 700,
  lineHeight: 1,
});

const latestButtonStyle = (emphasized: boolean): CSSProperties => ({
  height: 18,
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  padding: '0 5px',
  border: `1px solid ${emphasized ? 'var(--accent)' : 'var(--border)'}`,
  borderRadius: 3,
  background: emphasized ? 'var(--accent-soft)' : 'transparent',
  color: emphasized ? 'var(--text)' : 'var(--text-dim)',
  cursor: 'pointer',
  fontSize: 10,
  fontWeight: 600,
  lineHeight: 1,
});

const counterStyle: CSSProperties = {
  minWidth: 34,
  textAlign: 'center',
  fontVariantNumeric: 'tabular-nums',
  fontWeight: 600,
  color: 'var(--text)',
  padding: '0 2px',
};

const dividerStyle: CSSProperties = {
  width: 1,
  height: 14,
  background: 'var(--border)',
  flex: '0 0 auto',
};

const detailsGroupStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 5,
  minWidth: 0,
  overflow: 'hidden',
};

const patternNameStyle: CSSProperties = {
  maxWidth: 148,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
  fontWeight: 600,
  color: 'var(--text)',
};

const dateStyle: CSSProperties = {
  color: 'var(--text-dim)',
  fontVariantNumeric: 'tabular-nums',
  flex: '0 0 auto',
};

const scorePillStyle: CSSProperties = {
  padding: '0 4px',
  borderRadius: 3,
  border: '1px solid var(--border)',
  color: 'var(--text)',
  fontSize: 10,
  fontWeight: 600,
  fontVariantNumeric: 'tabular-nums',
  flex: '0 0 auto',
};

const stageBadgeStyle: CSSProperties = {
  padding: '0 5px',
  borderRadius: 3,
  border: '1px solid var(--border)',
  fontSize: 10,
  fontWeight: 600,
  flex: '0 0 auto',
};

// P3 pattern list panel: opens under the pill, right-aligned with it.
const listPanelStyle: CSSProperties = {
  position: 'absolute',
  top: 28,
  right: 0,
  zIndex: 12,
  width: 560,
  maxWidth: '80vw',
  maxHeight: 300,
  overflowY: 'auto',
  border: '1px solid var(--border)',
  borderRadius: 5,
  background: 'var(--bg3)',
  color: 'var(--text)',
  boxShadow: '0 6px 18px rgba(0, 0, 0, 0.28)',
  whiteSpace: 'nowrap',
  cursor: 'default',
};

const listTableStyle: CSSProperties = {
  width: '100%',
  borderCollapse: 'collapse',
  fontSize: 11,
};

const listHeadCellStyle: CSSProperties = {
  position: 'sticky',
  top: 0,
  padding: '3px 6px',
  textAlign: 'left',
  fontWeight: 600,
  color: 'var(--text-dim)',
  background: 'var(--bg3)',
  borderBottom: '1px solid var(--border)',
};

const listNumericHeadCellStyle: CSSProperties = {
  ...listHeadCellStyle,
  textAlign: 'right',
};

const listRowStyle = (active: boolean): CSSProperties => ({
  cursor: 'pointer',
  background: active ? 'var(--accent-soft)' : 'transparent',
});

const listCellStyle: CSSProperties = {
  padding: '2px 6px',
  borderBottom: '1px solid var(--border)',
};

const listNameCellStyle: CSSProperties = {
  ...listCellStyle,
  maxWidth: 170,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  fontWeight: 600,
};

const listNumericCellStyle: CSSProperties = {
  ...listCellStyle,
  textAlign: 'right',
  fontVariantNumeric: 'tabular-nums',
};
