// The one import screen (File > Import Data), phase N2: what the screen works
// out from the inspection of the picked files. No React and no desktop calls.
//
// Design: docs/plans/2026-12-19_IST_ONE_IMPORT_SCREEN_DESIGN.md, sections 2 and 3.
//
// The backend says what each file looks like. That is a suggestion: the
// screen shows it and the user may read a file as something else or leave it
// out. Nothing here stores anything, and nothing here names a market.

import type { ImportFileInspection, ImportFileKind } from '@/platform';

/** What a picked file is imported as, or that it is not imported. */
export type ReadAs = ImportFileKind | 'leaveOut';

/** The order of the kinds wherever they are listed, and of their parts on the screen. */
export const IMPORT_KINDS: readonly ImportFileKind[] = ['dailyBars', 'minuteBars', 'ticks'];

const KIND_LABELS: Record<ImportFileKind, string> = {
  dailyBars: 'Daily bars',
  minuteBars: '1-minute bars',
  ticks: 'Ticks',
};

export function importKindLabel(kind: ImportFileKind): string {
  return KIND_LABELS[kind];
}

/** The last part of a path, for either kind of slash. */
export function importFileName(filePath: string): string {
  const parts = filePath.split(/[\\/]/);
  return parts[parts.length - 1] || filePath;
}

function sentence(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) return '';
  const capital = trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
  return /[.!?]$/.test(capital) ? capital : `${capital}.`;
}

/** What the file looks like, in a word or two. */
export function detectedLabel(inspection: ImportFileInspection): string {
  if (inspection.error !== null) return 'Cannot be read';
  return inspection.kind === null ? 'Not decided' : importKindLabel(inspection.kind);
}

/** Why, as one sentence. For a file that cannot be read, the error itself. */
export function detectedReason(inspection: ImportFileInspection): string {
  return sentence(inspection.error ?? inspection.reason);
}

/** A file that could not be opened or read at all can only be left out. */
export function canBeImported(inspection: ImportFileInspection): boolean {
  return inspection.error === null;
}

/**
 * What a file is read as before the user chooses: the kind it looks like.
 * A file whose kind is not decided is left out until the user says what it is.
 */
export function defaultReadAs(inspection: ImportFileInspection): ReadAs {
  return canBeImported(inspection) && inspection.kind !== null ? inspection.kind : 'leaveOut';
}

/** The user's choices, by file path. A file without one keeps its default. */
export type ReadAsChoices = Readonly<Record<string, ReadAs>>;

export function readAsOf(inspection: ImportFileInspection, choices: ReadAsChoices): ReadAs {
  if (!canBeImported(inspection)) return 'leaveOut';
  return choices[inspection.filePath] ?? defaultReadAs(inspection);
}

export interface ImportGroups {
  dailyBars: string[];
  minuteBars: string[];
  ticks: string[];
  leftOut: string[];
}

/** The picked files by what they are read as, each group in the order of the pick. */
export function groupImportFiles(
  inspections: readonly ImportFileInspection[],
  choices: ReadAsChoices,
): ImportGroups {
  const groups: ImportGroups = { dailyBars: [], minuteBars: [], ticks: [], leftOut: [] };
  for (const inspection of inspections) {
    const readAs = readAsOf(inspection, choices);
    (readAs === 'leaveOut' ? groups.leftOut : groups[readAs]).push(inspection.filePath);
  }
  return groups;
}

export interface ReaderLine {
  kind: ImportFileKind;
  /** "As ticks", "As daily bars". */
  label: string;
  fits: boolean;
  message: string;
}

function readerLine(inspection: ImportFileInspection, kind: ImportFileKind): ReaderLine | null {
  const reader = inspection.readers.find((entry) => entry.kind === kind);
  if (!reader) return null;
  return {
    kind,
    label: `As ${importKindLabel(kind).toLowerCase()}`,
    fits: reader.fits,
    message: reader.message,
  };
}

/**
 * What is shown under a file, so that a choice is made with the readers' own
 * words in view:
 * - nothing for a file read as the kind it looks like;
 * - all three readers for a file whose kind is not decided;
 * - the chosen reader alone for a file the user reads as another kind than it
 *   looks like, since that reader said why the file does not fit it.
 */
export function readerLinesToShow(inspection: ImportFileInspection, readAs: ReadAs): ReaderLine[] {
  if (!canBeImported(inspection)) return [];
  const lines = (kinds: readonly ImportFileKind[]) =>
    kinds.map((kind) => readerLine(inspection, kind)).filter((line): line is ReaderLine => line !== null);
  if (inspection.kind === null) return lines(IMPORT_KINDS);
  if (readAs !== 'leaveOut' && readAs !== inspection.kind) return lines([readAs]);
  return [];
}

function countOf(count: number, one: string, many: string): string {
  return `${count.toLocaleString('en-US')} ${count === 1 ? one : many}`;
}

/** "2 files as daily bars, 1 file as ticks, 1 file left out". Empty for no files. */
export function importGroupsSummary(groups: ImportGroups): string {
  const parts: string[] = [];
  for (const kind of IMPORT_KINDS) {
    const count = groups[kind].length;
    if (count > 0) parts.push(`${countOf(count, 'file', 'files')} as ${importKindLabel(kind).toLowerCase()}`);
  }
  if (groups.leftOut.length > 0) parts.push(`${countOf(groups.leftOut.length, 'file', 'files')} left out`);
  return parts.join(', ');
}

/** The heading of a kind's part of the screen: "Daily bars: 2 files". */
export function importPartHeading(kind: ImportFileKind, fileCount: number): string {
  return `${importKindLabel(kind)}: ${countOf(fileCount, 'file', 'files')}`;
}

/** The intraday import's own name for a kind. Daily bars have none there. */
export function intradayKindOf(kind: 'minuteBars' | 'ticks'): 'bars' | 'ticks' {
  return kind === 'minuteBars' ? 'bars' : 'ticks';
}
