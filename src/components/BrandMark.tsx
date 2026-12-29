import React from 'react';

/**
 * The TickAnvil mark, drawn as the app icon (`src-tauri-shell/icons/icon.png`).
 * `simple` leaves out the price steps, which are lost at title bar size.
 */
export function BrandMark({ size, simple = false }: { size: number; simple?: boolean }) {
  return (
    <svg width={size} height={size} viewBox="0 0 512 512" aria-hidden="true" data-testid="brand-mark">
      <rect width="512" height="512" rx="96" fill="#061331" />
      {simple ? (
        <>
          <path d="M70 262 C70 150 153 62 256 62 C359 62 442 150 442 262 Z" fill="#00d8ff" />
          <rect x="24" y="262" width="464" height="34" fill="#ffa400" />
          <rect x="190" y="156" width="132" height="284" fill="#061331" />
          <rect x="236" y="96" width="40" height="384" fill="#00c878" />
          <rect x="208" y="176" width="96" height="244" fill="#00c878" />
        </>
      ) : (
        <>
          <path d="M91 233 C91 143 165 71 256 71 C347 71 421 143 421 233 Z" fill="#00d8ff" />
          <path d="M20 246 L90 237 L213 237 L213 247 Z M492 246 L422 237 L297 237 L297 247 Z" fill="#ffa400" />
          <path d="M245 130 H266 V174 H297 V247 H213 V174 H245 Z" fill="#061331" />
          <path d="M228 188 H283 V405 H263 V441 H247 V405 H228 Z" fill="#00c878" />
          <path d="M214 273 H186 V317 H141 V366" fill="none" stroke="#00d8ff" strokeWidth="16" />
          <path d="M297 309 H326 V352 H370 V401" fill="none" stroke="#00c878" strokeWidth="16" />
        </>
      )}
    </svg>
  );
}
