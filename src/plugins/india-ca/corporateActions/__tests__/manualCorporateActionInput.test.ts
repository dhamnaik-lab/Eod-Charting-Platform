import { describe, expect, it } from 'vitest';
import {
  buildManualCorporateActionInput,
  manualActionHasSymbol,
  type ManualCorporateActionForm,
} from '../manualCorporateActionInput';

/** Every field is filled in, as after switching between actions with RELIANCE on the chart. */
const filledForm: ManualCorporateActionForm = {
  actionType: 'NAME_CHANGE',
  exchange: ' nse ',
  effectiveDate: '2022-11-18',
  recordDate: '',
  isin: ' INE482D01024 ',
  note: '',
  currentSymbol: ' carysil ',
  currentName: '',
  oldSymbol: 'oldco',
  newSymbol: 'RELIANCE',
  oldName: 'Acrysil Limited',
  newName: ' CARYSIL LIMITED ',
  ratio: { newValue: 2, oldValue: 1 },
  oldFaceValue: 10,
  newFaceValue: 5,
  cashAmount: 3,
  adjustVolume: true,
};

const build = (changes: Partial<ManualCorporateActionForm>) =>
  buildManualCorporateActionInput({ ...filledForm, ...changes });

describe('manual corporate action input', () => {
  it('sends a Name Change without the hidden symbols of another company', () => {
    expect(build({})).toEqual({
      actionType: 'NAME_CHANGE',
      exchange: 'NSE',
      effectiveDate: '2022-11-18',
      symbol: 'CARYSIL',
      currentSymbol: 'CARYSIL',
      isin: 'INE482D01024',
      recordDate: null,
      note: null,
      source: 'MANUAL',
      oldName: 'Acrysil Limited',
      newName: 'CARYSIL LIMITED',
      currentName: 'CARYSIL LIMITED',
    });
    expect(JSON.stringify(build({ currentSymbol: '' }))).not.toContain('RELIANCE');
  });

  it('sends a Symbol Change without the hidden names', () => {
    const input = build({ actionType: 'SYMBOL_CHANGE', newSymbol: 'newco' });
    expect(input).toMatchObject({ oldSymbol: 'OLDCO', newSymbol: 'NEWCO', currentName: null });
    expect(input).not.toHaveProperty('oldName');
    expect(input).not.toHaveProperty('newName');
  });

  it('sends symbols and names for Symbol + Name Change', () => {
    expect(build({ actionType: 'BOTH', newSymbol: 'CARYSIL', currentSymbol: '' })).toMatchObject({
      symbol: 'CARYSIL',
      currentSymbol: 'CARYSIL',
      oldSymbol: 'OLDCO',
      newSymbol: 'CARYSIL',
      oldName: 'Acrysil Limited',
      newName: 'CARYSIL LIMITED',
    });
  });

  it('sends only the visible terms of price actions', () => {
    const none = { ratioNum: null, ratioDen: null, oldFaceValue: null, newFaceValue: null, cashAmount: null };
    const ratio = { ratioNum: 2, ratioDen: 1 };
    expect(build({ actionType: 'DIVIDEND' })).toMatchObject({ ...none, cashAmount: 3, adjustVolume: false });
    expect(build({ actionType: 'RIGHTS' })).toMatchObject({ ...none, ...ratio, cashAmount: 3, adjustVolume: false });
    expect(build({ actionType: 'BONUS' })).toMatchObject({ ...none, ...ratio, adjustVolume: true });
    expect(build({ actionType: 'SPLIT' })).toMatchObject({
      ...none,
      ...ratio,
      oldFaceValue: 10,
      newFaceValue: 5,
      adjustVolume: true,
    });
    for (const actionType of ['SPLIT', 'BONUS', 'DIVIDEND', 'RIGHTS'] as const) {
      const input = build({ actionType });
      expect(input.currentSymbol).toBe('CARYSIL');
      expect(input).not.toHaveProperty('newSymbol');
      expect(input).not.toHaveProperty('newName');
    }
  });

  it('needs Current unless New Symbol is shown and filled in', () => {
    for (const actionType of ['SPLIT', 'BONUS', 'DIVIDEND', 'RIGHTS', 'NAME_CHANGE'] as const) {
      expect(manualActionHasSymbol({ actionType, currentSymbol: ' ', newSymbol: 'RELIANCE' })).toBe(false);
      expect(manualActionHasSymbol({ actionType, currentSymbol: 'CARYSIL', newSymbol: '' })).toBe(true);
    }
    for (const actionType of ['SYMBOL_CHANGE', 'BOTH'] as const) {
      expect(manualActionHasSymbol({ actionType, currentSymbol: '', newSymbol: 'CARYSIL' })).toBe(true);
      expect(manualActionHasSymbol({ actionType, currentSymbol: '', newSymbol: '' })).toBe(false);
    }
  });
});
