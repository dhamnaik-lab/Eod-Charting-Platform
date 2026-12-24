// Rights self-service: the text and values behind "Complete this notice".
// Every rule lives in the backend; this only fills the form and words the answer.
import type {
  CorporateActionImportRow, CorporateActionRightsApproval, CorporateActionRightsSavedTerms, CorporateActionRightsTermsInput,
  CorporateActionRightsTermsPreview,
} from '@/types/desktop';

export interface RightsForm {
  newShares: string;
  heldShares: string;
  premium: string;
  faceValue: string;
  issuePrice: string;
  documentName: string;
  documentDate: string;
  ratioReason: string;
  companyReason: string;
}

/** Unsaved entries. They outlive the panel, which is rebuilt when the window size or the notice changes. */
export interface RightsDraft { form: RightsForm | null; asideReason: string | null }
export type RightsDrafts = Map<string, RightsDraft>;

export const EMPTY_RIGHTS_FORM: RightsForm = {
  newShares: '', heldShares: '', premium: '', faceValue: '', issuePrice: '',
  documentName: '', documentDate: '', ratioReason: '', companyReason: '',
};

const text = (value: number | null | undefined) => (value == null ? '' : String(value));

/** The saved terms when there are any, otherwise what the application knows. */
export function rightsFormFrom(
  known: CorporateActionRightsTermsPreview['known'],
  saved?: CorporateActionRightsSavedTerms | null,
): RightsForm {
  const terms = saved?.terms ?? known;
  // The price follows from the face value and the premium when both are known.
  const calculated = terms.faceValue != null && terms.premium != null;
  return {
    ...EMPTY_RIGHTS_FORM,
    newShares: text(terms.newShares),
    heldShares: text(terms.heldShares),
    premium: text(terms.premium),
    faceValue: text(terms.faceValue),
    issuePrice: calculated ? '' : text(terms.issuePrice),
    documentName: saved?.terms.document?.name ?? '',
    documentDate: saved?.terms.document?.date ?? '',
    ratioReason: saved?.terms.ratioReason ?? '',
    companyReason: saved?.terms.company?.reason ?? '',
  };
}

const amountFields = [
  ['newShares', 'New shares'], ['heldShares', 'Shares held'], ['premium', 'Premium'],
  ['faceValue', 'Face value'], ['issuePrice', 'Full issue price'],
] as const;

/** Plain decimal numbers only: "1,250" or "Rs 10" is asked for again. */
const number = (value: string) => (/^\d+(\.\d+)?$/.test(value.trim()) ? Number(value.trim()) : null);

export function rightsEntryProblems(form: RightsForm): string[] {
  return amountFields.filter(([key]) => form[key].trim() && number(form[key]) == null)
    .map(([, label]) => `${label} must be a number, for example 10 or 48.25.`);
}

/** The issue price contradicts the other entries, so a result calculated from it would mislead. */
export const rightsPriceIsWrong = (problems: readonly string[]) =>
  problems.some(problem => /^(?:Full issue price must|The issue price |This is the premium )/.test(problem));

export function rightsTermsInput(
  row: Pick<CorporateActionImportRow, 'id' | 'decision'>, form: RightsForm, expectedDatabasePath: string,
): CorporateActionRightsTermsInput {
  const words = (value: string) => value.trim() || null;
  return {
    expectedDatabasePath,
    importId: row.id,
    newShares: number(form.newShares),
    heldShares: number(form.heldShares),
    premium: number(form.premium),
    faceValue: number(form.faceValue),
    issuePrice: number(form.issuePrice),
    documentName: words(form.documentName),
    documentDate: words(form.documentDate),
    ratioReason: words(form.ratioReason),
    companyReason: words(form.companyReason),
    reviewFingerprint: row.decision?.reviewFingerprint ?? null,
  };
}

/**
 * What the form opens with. The filled form is checked before it is shown:
 * otherwise it would first say that its own values are missing.
 */
export async function openedRightsForm(
  preview: (input: CorporateActionRightsTermsInput) => Promise<CorporateActionRightsTermsPreview>,
  row: CorporateActionImportRow, expectedDatabasePath: string,
): Promise<{ form: RightsForm; preview: CorporateActionRightsTermsPreview }> {
  const { known } = await preview(rightsTermsInput(row, EMPTY_RIGHTS_FORM, expectedDatabasePath));
  const form = rightsFormFrom(known, row.rightsSavedTerms);
  return { form, preview: await preview(rightsTermsInput(row, form, expectedDatabasePath)) };
}

const rounded = (value: number, digits = 2) => String(Number(value.toFixed(digits)));

/** Price before, price after rights, factor and the ex-date comparison. */
export function rightsResultLines(approval: CorporateActionRightsApproval | null | undefined): string[] {
  const calculation = approval?.calculation;
  if (!approval || !calculation) return ['No calculated price: there are no saved prices on both sides of the ex-date.'];
  const difference = approval.priceDifferencePercent;
  return [
    `Price before the ex-date: Rs ${rounded(calculation.cumPrice)}${calculation.cumPriceDate ? ` (close of ${calculation.cumPriceDate})` : ''}`,
    `Calculated price after rights: Rs ${rounded(calculation.terp)}`,
    `Factor: earlier prices × ${calculation.priceFactor.toFixed(6)}`,
    approval.exDateOpen == null || difference == null
      ? 'The ex-date price could not be compared.'
      : `The ex-date opened at Rs ${rounded(approval.exDateOpen)}${approval.exBarDate ? ` (${approval.exBarDate})` : ''}, ${Math.abs(difference).toFixed(1)}% ${
        difference < 0 ? 'below' : 'above'} the calculated price. ${approval.agreesWithExDatePrice ? 'This agrees.' : 'This does not agree.'}`,
  ];
}

export const rightsIdentityText: Record<CorporateActionRightsApproval['identityBasis'], string> = {
  VERIFIED: 'Company verified for the ex-date',
  CONSISTENT: 'Consistent with local records, not formally proven',
  OWNER_CONFIRMED: 'Company confirmed by you',
  UNCONFIRMED: 'Company not confirmed',
};

/**
 * Notes about a factor read from the price gap, stored by older versions, or
 * the refusal to use one. The calculated factor is the only one that counts.
 */
export const isRightsPriceGapNote = (note: string | null | undefined) =>
  /^(?:Verified EOD-implied rights adjustment factor|Awaiting official Rights ratio and issue price; EOD price movement)/.test(note ?? '');

/** Kinds of notice the form cannot complete. They can still be set aside. */
export const rightsCanBeCompleted = (row: Pick<CorporateActionImportRow, 'rightsApproval'>) =>
  !['NOT_SUPPORTED', 'UNMATCHED', 'INACTIVE_SECURITY', 'SET_ASIDE'].includes(row.rightsApproval?.status ?? '');

export const isOpenRightsNotice = (row: CorporateActionImportRow) =>
  row.actionType === 'RIGHTS' && row.approvedCorporateActionId == null && row.reviewStatus !== 'APPROVED';
