import type { CorporateActionInput } from '@/types/desktop';

/** The values of the Manual Actions form, also of fields the chosen action does not show. */
export interface ManualCorporateActionForm {
  actionType: CorporateActionInput['actionType'];
  exchange: string;
  effectiveDate: string;
  recordDate: string;
  isin: string;
  note: string;
  currentSymbol: string;
  currentName: string;
  oldSymbol: string;
  newSymbol: string;
  oldName: string;
  newName: string;
  ratio: { newValue: number; oldValue: number } | null;
  oldFaceValue: number | null;
  newFaceValue: number | null;
  cashAmount: number | null;
  adjustVolume: boolean;
}

export function manualActionShowsSymbols(actionType: CorporateActionInput['actionType']): boolean {
  return actionType === 'SYMBOL_CHANGE' || actionType === 'BOTH';
}

export function manualActionShowsNames(actionType: CorporateActionInput['actionType']): boolean {
  return actionType === 'NAME_CHANGE' || actionType === 'BOTH';
}

/** Current is required, unless the action shows New Symbol and it is filled in. */
export function manualActionHasSymbol(
  form: Pick<ManualCorporateActionForm, 'actionType' | 'currentSymbol' | 'newSymbol'>,
): boolean {
  return Boolean(
    form.currentSymbol.trim() || (manualActionShowsSymbols(form.actionType) && form.newSymbol.trim()),
  );
}

/**
 * Sends only what the form shows. A hidden field can still hold a value, such as New Symbol
 * with the symbol of the open chart, and would save the action on another company.
 */
export function buildManualCorporateActionInput(form: ManualCorporateActionForm): CorporateActionInput {
  const { actionType } = form;
  const showsSymbols = manualActionShowsSymbols(actionType);
  const showsNames = manualActionShowsNames(actionType);
  const symbol = (value: string) => value.trim().toUpperCase();
  const currentSymbol = symbol(form.currentSymbol);
  const oldSymbol = showsSymbols ? symbol(form.oldSymbol) : '';
  const newSymbol = showsSymbols ? symbol(form.newSymbol) : '';

  const input: CorporateActionInput = {
    exchange: symbol(form.exchange) || 'NSE',
    effectiveDate: form.effectiveDate,
    actionType,
    symbol: currentSymbol || newSymbol || oldSymbol || undefined,
    currentSymbol: currentSymbol || newSymbol || undefined,
    isin: textOrNull(form.isin),
    recordDate: textOrNull(form.recordDate),
    note: textOrNull(form.note),
    source: 'MANUAL',
  };

  if (showsSymbols || showsNames) {
    if (showsSymbols) {
      input.oldSymbol = oldSymbol || null;
      input.newSymbol = newSymbol || null;
    }
    if (showsNames) {
      input.oldName = textOrNull(form.oldName);
      input.newName = textOrNull(form.newName);
    }
    input.currentName = textOrNull(form.currentName) ?? input.newName ?? null;
    return input;
  }

  const showsRatio = actionType !== 'DIVIDEND';
  const showsFaceValues = actionType === 'SPLIT';
  input.ratioNum = showsRatio ? form.ratio?.newValue ?? null : null;
  input.ratioDen = showsRatio ? form.ratio?.oldValue ?? null : null;
  input.oldFaceValue = showsFaceValues ? form.oldFaceValue : null;
  input.newFaceValue = showsFaceValues ? form.newFaceValue : null;
  input.cashAmount = actionType === 'DIVIDEND' || actionType === 'RIGHTS' ? form.cashAmount : null;
  input.adjustVolume = actionType === 'SPLIT' || actionType === 'BONUS' ? form.adjustVolume : false;
  return input;
}

function textOrNull(value: string): string | null {
  return value.trim() || null;
}
