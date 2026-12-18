import type { CorporateActionImportBulkApprovalInput, CorporateActionImportRow } from '@/platform';
import { savedImportDecision } from '../legacy/corporateActionAllTypeReadinessSummary';

type CorporateActionConfirmation = NonNullable<CorporateActionImportBulkApprovalInput['confirmation']>;

// Only called from an explicit approval handler. Keep the click time across batches.
// A receipt describes the reviewed scope and must never be accepted as a grant.
export function confirmationForReview(
  rows: readonly CorporateActionImportRow[],
  mode: CorporateActionConfirmation['mode'],
  confirmedAt: string,
) {
  const reviewed = new Map<number, string>();
  const database = rows[0]?.decision?.databaseId;
  for (const row of rows) {
    const decision = savedImportDecision(row);
    if (!database || !decision || decision.databaseId !== database ||
      !/^[0-9a-f]{64}$/.test(decision.reviewFingerprint) || reviewed.has(row.id)) {
      throw new Error('Review evidence is missing or changed. Load & Validate again.');
    }
    reviewed.set(row.id, decision.reviewFingerprint);
  }
  return (ids: readonly number[]): CorporateActionConfirmation => {
    if (!ids.length || new Set(ids).size !== ids.length) throw new Error('Invalid approval batch.');
    const items = ids.map(importId => {
      const fingerprint = reviewed.get(importId);
      if (!fingerprint) throw new Error('The batch includes an import outside the confirmation.');
      return { importId, fingerprint };
    });
    return { mode, confirmedAt, items };
  };
}
