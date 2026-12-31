export const ICT_MAX_ACTIVE_ZONES_PER_SIDE = 32;
export const ICT_DEFAULT_LEFT_LEN = 5;
export const ICT_DEFAULT_RIGHT_LEN = 2;
export const ICT_DEFAULT_ATR_PERIOD = 14;
export const ICT_DEFAULT_BODY_ATR_MULT = 1.2;
export const ICT_DEFAULT_MIN_BODY_RATIO = 0.65;
export const ICT_EPSILON = 1e-9;

export type IctDirection = 1 | -1;
export type IctPivotKind = 'high' | 'low';

export interface ConfirmedPivot {
  kind: IctPivotKind;
  pivotIndex: number;
  confirmIndex: number;
  price: number;
}

export interface DisplacementBar {
  index: number;
  direction: IctDirection;
  bodySize: number;
  rangeSize: number;
  bodyRatio: number;
  atr: number;
}

export type IctMitigationMode = 'close' | 'wick';
export type IctZoneState = 'active' | 'mitigated' | 'inverted';

export interface IctZone {
  id: string;
  zoneType: string;
  direction: IctDirection;
  startIndex: number;
  endIndex: number;
  top: number;
  bottom: number;
  midline: number;
  state: IctZoneState;
  mitigatedIndex: number | null;
  invertedIndex: number | null;
}

export type StructureEventKind = 'BOS' | 'CHOCH' | 'MSS' | 'CISD';

export interface StructureEvent {
  kind: StructureEventKind;
  direction: IctDirection;
  confirmIndex: number;
  brokenLevel: number;
  referencePivotIndex: number | null;
  withDisplacement: boolean;
}

export type LiquidityPoolKind = 'BSL' | 'SSL' | 'EQH' | 'EQL';

export interface LiquidityPool {
  id: string;
  kind: LiquidityPoolKind;
  price: number;
  startIndex: number;
  endIndex: number;
  sweptIndex: number | null;
  touchCount: number;
}

export interface SessionLevel {
  key: number;
  startIndex: number;
  endIndex: number;
  high: number;
  low: number;
  close: number;
  complete: boolean;
  prevDayHigh: number | null;
  prevDayLow: number | null;
  prevDayClose: number | null;
}
