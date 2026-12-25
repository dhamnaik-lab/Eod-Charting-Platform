import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import type { ChartTimeframe } from '@/engine/types';
import {
  TYPED_TIMEFRAME_PAUSE_MS,
  typedTimeframeHint,
  typedTimeframeStep,
} from '@/features/charts/typedTimeframe';

/** UX-10: keeps what is typed on a chart. `take` answers whether a key was part of it. */
export function useTypedTimeframe(onChosen: (timeframe: ChartTimeframe) => void): {
  text: string;
  take: (key: string) => boolean;
} {
  const [text, setText] = useState('');
  const typed = useRef('');
  const chosen = useRef(onChosen);
  chosen.current = onChosen;

  const write = useCallback((next: string) => {
    typed.current = next;
    setText(next);
  }, []);

  useEffect(() => {
    if (text === '') return undefined;
    const timer = window.setTimeout(() => write(''), TYPED_TIMEFRAME_PAUSE_MS);
    return () => window.clearTimeout(timer);
  }, [text, write]);

  const take = useCallback((key: string): boolean => {
    const step = typedTimeframeStep(typed.current, key);
    if (step.kind === 'ignored') {
      if (typed.current !== '') write('');
      return false;
    }
    write(step.kind === 'typing' ? step.text : '');
    if (step.kind === 'chosen') chosen.current(step.timeframe);
    return true;
  }, [write]);

  return { text, take };
}

export function TypedTimeframeBox({ text }: { text: string }) {
  if (text === '') return null;
  return (
    <div style={boxStyle} role="status" aria-live="polite" data-typed-timeframe={text}>
      <strong style={textStyle}>{text}</strong>
      <span>{typedTimeframeHint(text)}</span>
    </div>
  );
}

const boxStyle: CSSProperties = {
  position: 'absolute',
  left: '50%',
  top: 48,
  transform: 'translateX(-50%)',
  zIndex: 30,
  display: 'flex',
  alignItems: 'baseline',
  gap: 10,
  padding: '8px 14px',
  border: '1px solid var(--accent)',
  borderRadius: 6,
  background: 'var(--bg2)',
  color: 'var(--text)',
  boxShadow: 'var(--shadow-lg)',
  fontSize: 12,
  pointerEvents: 'none',
};

const textStyle: CSSProperties = { fontSize: 18, fontVariantNumeric: 'tabular-nums' };
