import { READY_MADE_PATTERN_SCREENS, resolveReadyMadeScreenScannerIds } from '@/features/scanner/patternScannerPresets';

// P2: named chart-pattern sets. Built-in options (all chart patterns and the ready-made
// screens) plus the user's own sets, which are saved in the profile's scanner workspace and
// shared by the chart toolbar and the Daily Scan.

export const ALL_CHART_PATTERNS_SET_ID = 'all-chart-patterns';
export const SAVED_PATTERN_SET_ID_PREFIX = 'set-';
export const PATTERN_SET_NAME_MAX_LENGTH = 60;

export interface SavedPatternSet {
  id: string;
  name: string;
  /** Chart-pattern scanner ids, in catalogue order. Unknown ids are kept and ignored on use. */
  scannerIds: string[];
  createdAt: string;
  updatedAt: string;
}

export type PatternSetKind = 'all' | 'ready-made' | 'saved';

export interface PatternSetOption {
  id: string;
  label: string;
  description: string;
  kind: PatternSetKind;
}

export const BUILT_IN_PATTERN_SET_OPTIONS: readonly PatternSetOption[] = [
  {
    id: ALL_CHART_PATTERNS_SET_ID,
    label: 'All chart patterns',
    description: 'Every built-in chart pattern.',
    kind: 'all',
  },
  ...READY_MADE_PATTERN_SCREENS.map((screen) => ({
    id: screen.id,
    label: screen.label,
    description: screen.description,
    kind: 'ready-made' as const,
  })),
];

export function listPatternSetOptions(savedSets: readonly SavedPatternSet[]): PatternSetOption[] {
  return [
    ...BUILT_IN_PATTERN_SET_OPTIONS,
    ...savedSets.map((set) => ({
      id: set.id,
      label: set.name,
      description: `${set.scannerIds.length} pattern${set.scannerIds.length === 1 ? '' : 's'} (my set)`,
      kind: 'saved' as const,
    })),
  ];
}

export function findSavedPatternSet(
  savedSets: readonly SavedPatternSet[],
  id: string | null | undefined,
): SavedPatternSet | undefined {
  return id ? savedSets.find((set) => set.id === id) : undefined;
}

export function isKnownPatternSetId(id: unknown, savedSets: readonly SavedPatternSet[]): id is string {
  return typeof id === 'string' &&
    (BUILT_IN_PATTERN_SET_OPTIONS.some((option) => option.id === id) || savedSets.some((set) => set.id === id));
}

export interface PatternSetCatalogue {
  /** Every chart-pattern scanner id, in catalogue order. */
  chartPatternIds: readonly string[];
  /** Every scanner id the application offers. */
  availableScannerIds: ReadonlySet<string>;
  /** Drop scanners that are not chart patterns (the toolbar scans chart patterns only). */
  chartPatternsOnly?: boolean;
}

/** The scanner ids a set stands for, or null when the id names no set (for example deleted). */
export function resolvePatternSetScannerIds(
  id: string,
  savedSets: readonly SavedPatternSet[],
  catalogue: PatternSetCatalogue,
): string[] | null {
  const chartPatternIdSet = new Set(catalogue.chartPatternIds);
  let ids: string[];
  if (id === ALL_CHART_PATTERNS_SET_ID) {
    ids = catalogue.chartPatternIds.filter((scannerId) => catalogue.availableScannerIds.has(scannerId));
  } else if (BUILT_IN_PATTERN_SET_OPTIONS.some((option) => option.id === id)) {
    ids = resolveReadyMadeScreenScannerIds(id, catalogue.availableScannerIds);
  } else {
    const saved = findSavedPatternSet(savedSets, id);
    if (!saved) return null;
    const wanted = new Set(saved.scannerIds);
    ids = catalogue.chartPatternIds.filter(
      (scannerId) => wanted.has(scannerId) && catalogue.availableScannerIds.has(scannerId),
    );
  }
  return catalogue.chartPatternsOnly ? ids.filter((scannerId) => chartPatternIdSet.has(scannerId)) : ids;
}

export function normalizeSavedPatternSets(value: unknown): SavedPatternSet[] {
  if (!Array.isArray(value)) return [];
  const sets: SavedPatternSet[] = [];
  const seenIds = new Set<string>();
  const seenNames = new Set<string>();
  for (const item of value) {
    if (!item || typeof item !== 'object') continue;
    const record = item as Record<string, unknown>;
    const id = typeof record.id === 'string' ? record.id.trim() : '';
    const name = typeof record.name === 'string' ? record.name.trim().slice(0, PATTERN_SET_NAME_MAX_LENGTH) : '';
    if (!id || !name || seenIds.has(id) || seenNames.has(name.toLowerCase())) continue;
    const scannerIds = Array.isArray(record.scannerIds)
      ? Array.from(new Set(record.scannerIds.filter((scannerId): scannerId is string => typeof scannerId === 'string' && scannerId.length > 0)))
      : [];
    const createdAt = typeof record.createdAt === 'string' ? record.createdAt : '';
    const updatedAt = typeof record.updatedAt === 'string' ? record.updatedAt : createdAt;
    seenIds.add(id);
    seenNames.add(name.toLowerCase());
    sets.push({ id, name, scannerIds, createdAt, updatedAt });
  }
  return sets;
}

/** An error message, or null when the name can be used. */
export function validatePatternSetName(
  savedSets: readonly SavedPatternSet[],
  name: string,
  exceptId?: string,
): string | null {
  const trimmed = name.trim();
  if (!trimmed) return 'Enter a name for the pattern set.';
  if (trimmed.length > PATTERN_SET_NAME_MAX_LENGTH) {
    return `Use at most ${PATTERN_SET_NAME_MAX_LENGTH} characters.`;
  }
  const lower = trimmed.toLowerCase();
  if (BUILT_IN_PATTERN_SET_OPTIONS.some((option) => option.label.toLowerCase() === lower)) {
    return `"${trimmed}" is a built-in set name.`;
  }
  if (savedSets.some((set) => set.id !== exceptId && set.name.toLowerCase() === lower)) {
    return `A pattern set named "${trimmed}" already exists.`;
  }
  return null;
}

export type PatternSetChange =
  | { ok: true; sets: SavedPatternSet[]; set: SavedPatternSet | null }
  | { ok: false; error: string };

export function createPatternSet(
  savedSets: readonly SavedPatternSet[],
  name: string,
  scannerIds: readonly string[],
  now: string,
): PatternSetChange {
  const error = validatePatternSetName(savedSets, name);
  if (error) return { ok: false, error };
  if (scannerIds.length === 0) return { ok: false, error: 'Select at least one pattern before saving a set.' };
  const set: SavedPatternSet = {
    id: createPatternSetId(now, savedSets),
    name: name.trim(),
    scannerIds: Array.from(new Set(scannerIds)),
    createdAt: now,
    updatedAt: now,
  };
  return { ok: true, sets: [...savedSets, set], set };
}

export function savePatternSetIds(
  savedSets: readonly SavedPatternSet[],
  id: string,
  scannerIds: readonly string[],
  now: string,
): PatternSetChange {
  const existing = findSavedPatternSet(savedSets, id);
  if (!existing) return { ok: false, error: 'That pattern set no longer exists.' };
  if (scannerIds.length === 0) return { ok: false, error: 'Select at least one pattern before saving a set.' };
  const set = { ...existing, scannerIds: Array.from(new Set(scannerIds)), updatedAt: now };
  return { ok: true, sets: savedSets.map((item) => (item.id === id ? set : item)), set };
}

export function renamePatternSet(
  savedSets: readonly SavedPatternSet[],
  id: string,
  name: string,
  now: string,
): PatternSetChange {
  const existing = findSavedPatternSet(savedSets, id);
  if (!existing) return { ok: false, error: 'That pattern set no longer exists.' };
  const error = validatePatternSetName(savedSets, name, id);
  if (error) return { ok: false, error };
  const set = { ...existing, name: name.trim(), updatedAt: now };
  return { ok: true, sets: savedSets.map((item) => (item.id === id ? set : item)), set };
}

export function deletePatternSet(savedSets: readonly SavedPatternSet[], id: string): PatternSetChange {
  if (!findSavedPatternSet(savedSets, id)) return { ok: false, error: 'That pattern set no longer exists.' };
  return { ok: true, sets: savedSets.filter((set) => set.id !== id), set: null };
}

function createPatternSetId(now: string, savedSets: readonly SavedPatternSet[]): string {
  const stamp = Number.isFinite(Date.parse(now)) ? Date.parse(now).toString(36) : 'x';
  const base = `${SAVED_PATTERN_SET_ID_PREFIX}${stamp}`;
  let candidate = base;
  let suffix = 1;
  while (savedSets.some((set) => set.id === candidate)) {
    suffix += 1;
    candidate = `${base}-${suffix}`;
  }
  return candidate;
}
