// CA-07C: one summary for a daily update, with each part reported on its own.
// Pure functions. The combined "Update EOD" shortcut that would run the
// preparation steps together stays switched off until the owner decides.

/** Owner decision pending. Nothing in the app reads this as `true`. */
export const COMBINED_UPDATE_SHORTCUT_ENABLED = false;

export type StepState = 'DONE' | 'PARTIAL' | 'FAILED' | 'NOT_RUN';

export interface DailyUpdateInput {
  quotation: { state: StepState; detail?: string };
  officialSources: Array<{ exchange: string; state: StepState; detail?: string }>;
  validation: { state: StepState; total: number; reused: number; checkedAgain: number; couldNotCheck: number };
  adjustedFiles: { state: StepState; written: number; fresh: number; blocked: number; failed: number; stopReason?: string | null };
  /** Dates the official fetch covered. */
  fetchRange: { from: string; to: string } | null;
  /** Everything still pending, whatever its date. */
  outstandingEvents: number;
  readyEvents: number;
  /** Ready events whose ex-date is before the fetch range. */
  olderReadyEvents: number;
  /** Ready events on an exchange other than the one in view. */
  otherExchangeReadyEvents: number;
}

export interface DailyUpdateSummary {
  headline: string;
  lines: string[];
  /** A confirmation is asked only when there is something to approve. */
  needsConfirmation: boolean;
  /** Shown before any confirmation so nothing outside the view is approved unseen. */
  beforeConfirmation: string[];
}

const word: Record<StepState, string> = { DONE: 'done', PARTIAL: 'partly done', FAILED: 'failed', NOT_RUN: 'not run' };
const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

export function summarizeDailyUpdate(input: DailyUpdateInput): DailyUpdateSummary {
  const lines = [
    `Quotations: ${word[input.quotation.state]}${input.quotation.detail ? ` · ${input.quotation.detail}` : ''}`,
    ...(input.officialSources.length > 0
      ? input.officialSources.map(source =>
        `Official source ${source.exchange}: ${word[source.state]}${source.detail ? ` · ${source.detail}` : ''}`)
      : ['Official sources: not run']),
    `Validation: ${word[input.validation.state]} · ${input.validation.total} checked in all, ${input.validation.reused} reused, `
      + `${input.validation.checkedAgain} checked again, ${input.validation.couldNotCheck} could not be checked`,
    `Adjusted files: ${word[input.adjustedFiles.state]} · ${input.adjustedFiles.written} written, ${input.adjustedFiles.fresh} already current, `
      + `${input.adjustedFiles.blocked} blocked, ${input.adjustedFiles.failed} failed`
      + (input.adjustedFiles.stopReason ? ` · stopped: ${input.adjustedFiles.stopReason}` : ''),
    input.fetchRange
      ? `Fetch range ${input.fetchRange.from} to ${input.fetchRange.to}. The whole outstanding queue holds ${plural(input.outstandingEvents, 'event')}, including dates outside that range.`
      : `No official fetch ran. The outstanding queue holds ${plural(input.outstandingEvents, 'event')}.`,
  ];
  const gaps = [input.quotation.state, ...input.officialSources.map(source => source.state),
    input.validation.state, input.adjustedFiles.state].some(state => state === 'FAILED' || state === 'PARTIAL');
  const needsConfirmation = input.readyEvents > 0;
  const beforeConfirmation: string[] = [];
  if (needsConfirmation && input.olderReadyEvents > 0) {
    beforeConfirmation.push(`${plural(input.olderReadyEvents, 'ready event')} ${input.olderReadyEvents === 1 ? 'is' : 'are'} older than the fetch range.`);
  }
  if (needsConfirmation && input.otherExchangeReadyEvents > 0) {
    beforeConfirmation.push(`${plural(input.otherExchangeReadyEvents, 'ready event')} ${input.otherExchangeReadyEvents === 1 ? 'is' : 'are'} on another exchange.`);
  }
  const headline = needsConfirmation
    ? `${plural(input.readyEvents, 'event')} ${input.readyEvents === 1 ? 'is' : 'are'} ready for your review. Nothing was approved.`
    : gaps
      ? 'Update finished with gaps. Nothing is ready to approve and nothing was approved.'
      : 'Update finished. Nothing is ready to approve and nothing was approved.';
  return { headline, lines, needsConfirmation, beforeConfirmation };
}

export interface LostResponseInput {
  /** The exact ids whose approval was sent when the reply was lost. */
  sentImportIds: number[];
  /** The database those ids were reviewed in. */
  reviewedDatabasePath: string;
  activeDatabasePath: string | null;
  /** A fresh exact read of the sent ids, or null when it could not be read. */
  freshRows: Array<{ id: number; approvedCorporateActionId: number | null }> | null;
}

export interface LostResponseOutcome {
  state: 'ALL_SAVED' | 'NONE_SAVED' | 'PARTLY_SAVED' | 'DATABASE_CHANGED' | 'CANNOT_RECONCILE';
  savedIds: number[];
  notSavedIds: number[];
  missingIds: number[];
  message: string;
  /** Only true when every sent id is accounted for in the original database. */
  mayOfferFurtherApproval: boolean;
}

const samePath = (left: string, right: string | null) =>
  right != null && left.replace(/\\/g, '/').toLowerCase() === right.replace(/\\/g, '/').toLowerCase();

/** After a lost reply, account for the exact ids before anything else is offered. */
export function reconcileLostResponse(input: LostResponseInput): LostResponseOutcome {
  const none = { savedIds: [], notSavedIds: [], missingIds: [], mayOfferFurtherApproval: false };
  if (!samePath(input.reviewedDatabasePath, input.activeDatabasePath)) {
    return { ...none, state: 'DATABASE_CHANGED',
      message: 'The open database is not the one the approval was sent to. Open the original database to check what was saved. No further approval is offered here.' };
  }
  if (input.freshRows == null) {
    return { ...none, state: 'CANNOT_RECONCILE',
      message: 'The sent actions could not be read back. Check Approved history before approving anything again.' };
  }
  const byId = new Map(input.freshRows.map(row => [row.id, row]));
  const savedIds = input.sentImportIds.filter(id => byId.get(id)?.approvedCorporateActionId != null);
  const missingIds = input.sentImportIds.filter(id => !byId.has(id));
  const notSavedIds = input.sentImportIds.filter(id => byId.has(id) && byId.get(id)!.approvedCorporateActionId == null);
  if (missingIds.length > 0) {
    return { state: 'CANNOT_RECONCILE', savedIds, notSavedIds, missingIds, mayOfferFurtherApproval: false,
      message: `${plural(missingIds.length, 'sent action')} could not be found again. Check Approved history before approving anything again.` };
  }
  const state = notSavedIds.length === 0 ? 'ALL_SAVED' : savedIds.length === 0 ? 'NONE_SAVED' : 'PARTLY_SAVED';
  const message = state === 'ALL_SAVED'
    ? `All ${plural(savedIds.length, 'sent action')} were saved. Do not approve them again; retry the refresh if a chart looks out of date.`
    : state === 'NONE_SAVED'
      ? `None of the ${plural(notSavedIds.length, 'sent action')} was saved. Run Load & Validate before reviewing them again.`
      : `${savedIds.length} saved and ${notSavedIds.length} not saved. Run Load & Validate; only the unsaved ones can be reviewed again.`;
  return { state, savedIds, notSavedIds, missingIds, message, mayOfferFurtherApproval: true };
}
