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

export interface HistoricalPatternExplorerProps {
  episodes: readonly HistoricalPatternEpisode[];
  activeIndex: number;
  topOffset: number;
  rightOffset: number;
  onStep: (direction: HistoricalPatternStepDirection) => void;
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
