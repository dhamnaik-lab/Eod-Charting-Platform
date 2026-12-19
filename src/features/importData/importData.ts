// The one import screen (File > Import Data), phase N2: what the screen works
// out from the inspection of the picked files. No React and no desktop calls.
//
// Design: docs/plans/2026-12-19_IST_ONE_IMPORT_SCREEN_DESIGN.md, sections 2 and 3.
//
// The backend says what each file looks like. That is a suggestion: the
// screen shows it and the user may read a file as something else or leave it
// out. Nothing here stores anything, and nothing here names a market.

import type {
  ImportFileInspection,
  ImportFileKind,
  ImportResult,
  IntradayCsvImportResult,
} from '@/platform';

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

// ---------------------------------------------------------------------------
// Phase N3: one exchange field, one Import button for every part, one report.
//
// The screen starts the parts one after the other, in the order of
// IMPORT_KINDS, so daily bars come first (design default E2). A part that does
// not finish ends the run: the parts after it are not started.

/** The exchange name as both imports store it: trimmed, upper case, with "-" written as "_". */
export function importExchangeName(text: string): string {
  return text.trim().toUpperCase().replace(/-/g, '_');
}

export type ImportFileStatus = 'imported' | 'failed' | 'cancelled' | 'needsAnswer' | 'notStarted';

export interface ImportFileOutcome {
  filePath: string;
  status: ImportFileStatus;
  /** What happened, as one sentence. */
  text: string;
}

/** What became of every file of one part, in the order of the part. */
export type ImportPartOutcome = readonly ImportFileOutcome[];

/** What the screen gives a part, and what the part tells the screen. */
export interface ImportPartShared {
  /** The name in the screen's one exchange field, as it is stored. */
  exchange: string;
  /** Counts up each time the screen starts this part. */
  runRequest: number;
  /** Whether the part can be started now, and why not. */
  onReadyChange: (ready: boolean, reason: string | null) => void;
  /** Every file of the part and what became of it, after each import of the part. */
  onOutcome: (outcome: ImportPartOutcome) => void;
}

export interface ImportPartRecord {
  /** The files the outcome is of. A part with other files has no outcome yet. */
  filesKey: string;
  outcome: ImportPartOutcome;
}

export type ImportPartRecords = Readonly<Partial<Record<ImportFileKind, ImportPartRecord>>>;

export function importFilesKey(files: readonly string[]): string {
  return files.join('\n');
}

function recordOf(kind: ImportFileKind, groups: ImportGroups, records: ImportPartRecords): ImportPartRecord | null {
  const record = records[kind];
  return record && record.filesKey === importFilesKey(groups[kind]) ? record : null;
}

/** True when the part has files and every one of them was imported. */
export function isImportPartDone(kind: ImportFileKind, groups: ImportGroups, records: ImportPartRecords): boolean {
  const files = groups[kind];
  const record = recordOf(kind, groups, records);
  return record !== null && importOutcomeComplete(files, record.outcome);
}

/** True when there are files and the outcome says every one of them was imported. */
export function importOutcomeComplete(files: readonly string[], outcome: ImportPartOutcome): boolean {
  return (
    files.length > 0 &&
    files.every((filePath) => outcome.some((entry) => entry.filePath === filePath && entry.status === 'imported'))
  );
}

/** The parts the Import button starts, in order: those with files that are not all imported. */
export function importPartsToRun(groups: ImportGroups, records: ImportPartRecords): ImportFileKind[] {
  return IMPORT_KINDS.filter((kind) => groups[kind].length > 0 && !isImportPartDone(kind, groups, records));
}

export function importRunButtonLabel(groups: ImportGroups, records: ImportPartRecords): string {
  if (IMPORT_KINDS.some((kind) => isImportPartDone(kind, groups, records))) {
    return importPartsToRun(groups, records).length === 0 ? 'Imported' : 'Import the Rest';
  }
  return 'Import';
}

export interface ImportPartReadiness {
  ready: boolean;
  reason: string | null;
}

export type ImportReadiness = Readonly<Partial<Record<ImportFileKind, ImportPartReadiness>>>;

/** Why the Import button cannot be pressed, as one sentence, or null when it can. */
export function importRunBlocker(
  groups: ImportGroups,
  records: ImportPartRecords,
  readiness: ImportReadiness,
  exchangeText: string,
): string | null {
  if (IMPORT_KINDS.every((kind) => groups[kind].length === 0)) return 'No file is set to be imported.';
  const toRun = importPartsToRun(groups, records);
  if (toRun.length === 0) return 'Every file of this pick was imported. Choose other files to import more.';
  if (importExchangeName(exchangeText) === '') return 'Type the exchange name the symbols are stored under.';
  for (const kind of toRun) {
    const part = readiness[kind];
    if (!part) return `${importKindLabel(kind)}: getting ready.`;
    if (!part.ready) return `${importKindLabel(kind)}: ${sentence(part.reason ?? 'not ready')}`;
  }
  return null;
}

/**
 * The part to start after `finished`, or null when the run ends: at its end,
 * or because the part did not import every file.
 */
export function nextImportPart(
  queue: readonly ImportFileKind[],
  finished: ImportFileKind,
  done: boolean,
): ImportFileKind | null {
  const at = queue.indexOf(finished);
  if (!done || at < 0) return null;
  return queue[at + 1] ?? null;
}

export interface ImportReportRow {
  filePath: string;
  fileName: string;
  /** "Daily bars", "Ticks", or "Left out". */
  readAs: string;
  status: ImportFileStatus | 'leftOut';
  result: string;
}

/**
 * The one report: every picked file with what became of it. Empty until a
 * part of the pick as it stands now has been run.
 */
export function importReportRows(groups: ImportGroups, records: ImportPartRecords): ImportReportRow[] {
  if (IMPORT_KINDS.every((kind) => recordOf(kind, groups, records) === null)) return [];
  const rows: ImportReportRow[] = [];
  for (const kind of IMPORT_KINDS) {
    const record = recordOf(kind, groups, records);
    for (const filePath of groups[kind]) {
      const entry = record?.outcome.find((candidate) => candidate.filePath === filePath);
      rows.push({
        filePath,
        fileName: importFileName(filePath),
        readAs: importKindLabel(kind),
        status: entry?.status ?? 'notStarted',
        result: entry?.text ?? 'Not started.',
      });
    }
  }
  for (const filePath of groups.leftOut) {
    rows.push({ filePath, fileName: importFileName(filePath), readAs: 'Left out', status: 'leftOut', result: 'Left out.' });
  }
  return rows;
}

/** "2 of 3 files imported." Files left out are not counted. */
export function importReportSummary(rows: readonly ImportReportRow[]): string {
  const counted = rows.filter((row) => row.status !== 'leftOut');
  const imported = counted.filter((row) => row.status === 'imported').length;
  return `${imported.toLocaleString('en-US')} of ${countOf(counted.length, 'file', 'files')} imported.`;
}

const STATUS_LABELS: Record<ImportReportRow['status'], string> = {
  imported: 'Imported',
  failed: 'Not imported',
  cancelled: 'Cancelled',
  needsAnswer: 'Waits for your answer',
  notStarted: 'Not started',
  leftOut: 'Left out',
};

export function importStatusLabel(status: ImportReportRow['status']): string {
  return STATUS_LABELS[status];
}

function num(count: number): string {
  return count.toLocaleString('en-US');
}

/** What became of one intraday file, from the answer of its import. */
export function intradayFileOutcome(
  filePath: string,
  result: IntradayCsvImportResult | null,
  error: string | null,
): ImportFileOutcome {
  if (error !== null) return { filePath, status: 'failed', text: sentence(error) };
  if (result === null) return { filePath, status: 'failed', text: 'The import returned no result.' };
  if (result.status === 'needsSparseMinutesConfirmation') {
    return {
      filePath,
      status: 'needsAnswer',
      text: 'Looks like another bar size. Nothing was stored. Answer in the 1-minute bars part.',
    };
  }
  if (result.status === 'cancelled') {
    return { filePath, status: 'cancelled', text: 'Cancelled. Nothing of this file was stored.' };
  }
  const report = result.report;
  if (report === null) return { filePath, status: 'imported', text: 'Imported.' };
  return {
    filePath,
    status: 'imported',
    text: `${num(report.rowsStored)} rows stored, ${num(report.rowsDuplicate)} skipped as duplicates, ${num(report.rowsRejected)} rejected.`,
  };
}

/** What became of the daily files. The daily import reads them in one run and counts them together. */
export function dailyImportOutcome(
  files: readonly string[],
  result: ImportResult | null,
  error: string | null,
): ImportPartOutcome {
  if (error !== null || result === null) {
    const text = sentence(error ?? 'The import returned no result.');
    return files.map((filePath) => ({ filePath, status: 'failed' as const, text }));
  }
  if (result.rowsInserted === 0 && result.rowsSkipped === 0 && result.rowsError > 0) {
    const text = `No row was stored. ${num(result.rowsError)} rows had errors. See the daily bars part for them.`;
    return files.map((filePath) => ({ filePath, status: 'failed' as const, text }));
  }
  const counts =
    `${num(result.rowsInserted)} rows inserted, ${num(result.rowsSkipped)} skipped, ${num(result.rowsError)} with errors`;
  const text = files.length === 1 ? `${counts}.` : `${counts}, counted over the ${num(files.length)} daily files.`;
  return files.map((filePath) => ({ filePath, status: 'imported' as const, text }));
}

/** Every file of a part as not started, with the reason. */
export function notStartedOutcome(files: readonly string[], reason: string): ImportPartOutcome {
  const text = sentence(reason);
  return files.map((filePath) => ({ filePath, status: 'notStarted' as const, text }));
}
