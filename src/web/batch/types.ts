import type { Trade } from '../../shared/types';

export interface BatchLeg {
  trade: Trade; legIndex: number; code: string; name?: string;
  sectorCode?: string; sectorName?: string; buyDate: string; sellDate: string | null;
  buyIdx: number; sellIdx: number | null; legEndIdx: number;
}
export interface BatchModel {
  id: string; no: number; buyDate: string; buyIdx: number; batchEndIdx: number;
  batchEndDate: string; isOpen: boolean; legs: BatchLeg[]; mainSectorCode: string | null;
}
export interface SectorChipOption { code: string; name: string; isMain: boolean; }
export interface LegReturnInfo {
  legIndex: number; entryPrice: number | null; exitOrLastPrice: number | null;
  legRetPct: number | null; weight: number; contribPct: number | null; priceMissing: boolean;
}
export interface BatchReturnStats { legs: LegReturnInfo[]; batchRetPct: number | null; weightMode: 'amount' | 'equal'; }
export interface BatchExtremes { maxGainPct: number | null; maxLossPct: number | null; }
export type BatchMaskCategory = 'normal' | 'A' | 'B' | 'C';
export interface BatchLegMaskView { legIndex: number; subStartIdx: number; subEndIdx: number; tone: 'real' | 'neutral'; }
export interface BatchMaskItem {
  category: BatchMaskCategory; showBatchRet: boolean; showLegs: boolean;
  subBars: BatchLegMaskView[]; barKind: 'real' | 'neutral';
}
export interface BatchMaskView { maskFuture: boolean; FIdx: number; FDate: string; items: BatchMaskItem[]; }
