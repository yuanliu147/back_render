export type IndicatorId = 'ma' | 'ema' | 'boll' | 'vol' | 'amt' | 'turn' | 'macd' | 'kdj' | 'rsi' | 'wr' | 'cci' | 'bias' | 'atr' | 'atrp' | 'amp' | 'bscore' | 'brank';
export interface ParamDef { k: string; label: string; def: number; min?: number; step?: number }
export interface IndicatorLine { label: string; values: (number | null)[]; color: string; width?: number }
export type DomainKind = 'auto' | 'zero' | 'zeroSym' | 'fixed' | 'kdj' | 'rank';
export interface IndicatorRenderSpec {
  id: IndicatorId; kind: 'main' | 'sub'; nd: number; unit?: string;
  domain: DomainKind; dMin?: number; dMax?: number; invertY?: boolean;
  title: string; lines: IndicatorLine[];
  bars?: { values: (number | null)[]; byCandle?: boolean; fixedColor?: string };
  band?: { up: (number | null)[]; dn: (number | null)[]; fill: string };
  refs?: { v: number; label?: string }[];
}
export interface IndicatorDef {
  id: IndicatorId; kind: 'main' | 'sub'; name: string; short: string;
  cat: 'overlay' | 'vol' | 'osc' | 'risk' | 'board'; sectorOnly?: boolean;
  desc: string; params: ParamDef[];
  compute(bars: (import('../shared/types').KBar | null)[], params: Record<string, number>, extra?: { score?: (number | null)[]; rank?: (number | null)[] }): Omit<IndicatorRenderSpec, 'id' | 'kind' | 'title'>;
}
