import React from 'react';

/**
 * The TickAnvil mark for the title bar: the app icon without its frame and price
 * steps, which are lost at this size. The whole picture is in `src/assets`.
 */
export function BrandMark({ size }: { size: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 512 512" aria-hidden="true" data-testid="brand-mark">
      <rect width="512" height="512" rx="96" fill="#1b2129" />
      <path d="M70 262 C70 150 153 62 256 62 C359 62 442 150 442 262 Z" fill="#14c8f5" />
      <rect x="24" y="262" width="464" height="34" fill="#ff7f17" />
      <rect x="190" y="156" width="132" height="284" fill="#1b2129" />
      <rect x="236" y="96" width="40" height="384" fill="#12cb78" />
      <rect x="208" y="176" width="96" height="244" fill="#12cb78" />
    </svg>
  );
}
