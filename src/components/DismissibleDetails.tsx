import React, { useEffect, useRef, useState } from 'react';

// P4: a drop-in <details> for popup dropdowns. While open it closes on a
// pointer press outside it, on Escape (which is consumed so the surrounding
// window or dialog stays open) and when keyboard focus moves out of it.
// Presses inside - ticking a multi-select checkbox, editing a filter - keep it
// open. Inline disclosure sections must keep using a plain <details>.

export type DetailsDismissInput =
  | { kind: 'pointerdown'; inside: boolean }
  | { kind: 'keydown'; key: string; defaultPrevented: boolean; isComposing: boolean }
  /** `nextInside` is null when focus leaves the document (no related target). */
  | { kind: 'focusout'; nextInside: boolean | null };

export type DetailsDismissDecision = 'keep' | 'close' | 'close-and-focus-summary';

export function detailsDismissDecision(open: boolean, input: DetailsDismissInput): DetailsDismissDecision {
  if (!open) return 'keep';
  switch (input.kind) {
    case 'pointerdown':
      return input.inside ? 'keep' : 'close';
    case 'keydown':
      if (input.key !== 'Escape' || input.defaultPrevented || input.isComposing) return 'keep';
      return 'close-and-focus-summary';
    case 'focusout':
      return input.nextInside === false ? 'close' : 'keep';
    default:
      return 'keep';
  }
}

export type DismissibleDetailsProps = React.DetailsHTMLAttributes<HTMLDetailsElement> & {
  'data-testid'?: string;
};

export function DismissibleDetails({ onToggle, onBlur, open: openProp, ...rest }: DismissibleDetailsProps) {
  const ref = useRef<HTMLDetailsElement>(null);
  const [open, setOpen] = useState(Boolean(openProp));

  useEffect(() => {
    if (!open) return;
    const apply = (decision: DetailsDismissDecision, event?: Event) => {
      const element = ref.current;
      if (!element || decision === 'keep') return;
      if (decision === 'close-and-focus-summary' && event) {
        event.preventDefault();
        event.stopPropagation();
      }
      element.open = false;
      if (decision === 'close-and-focus-summary') element.querySelector('summary')?.focus();
    };
    const handlePointerDown = (event: PointerEvent) => {
      const element = ref.current;
      if (!element) return;
      apply(detailsDismissDecision(element.open, {
        kind: 'pointerdown',
        inside: event.target instanceof Node && element.contains(event.target),
      }));
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      const element = ref.current;
      if (!element) return;
      apply(detailsDismissDecision(element.open, {
        kind: 'keydown',
        key: event.key,
        defaultPrevented: event.defaultPrevented,
        isComposing: event.isComposing,
      }), event);
    };
    // Capture phase so Escape is consumed before window/dialog Escape handlers.
    document.addEventListener('pointerdown', handlePointerDown, true);
    document.addEventListener('keydown', handleKeyDown, true);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown, true);
      document.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [open]);

  return (
    <details
      {...rest}
      ref={ref}
      open={openProp}
      onToggle={(event) => {
        setOpen(event.currentTarget.open);
        onToggle?.(event);
      }}
      onBlur={(event) => {
        onBlur?.(event);
        const next = event.relatedTarget;
        const decision = detailsDismissDecision(event.currentTarget.open, {
          kind: 'focusout',
          nextInside: next instanceof Node ? event.currentTarget.contains(next) : null,
        });
        if (decision !== 'keep') event.currentTarget.open = false;
      }}
    />
  );
}
