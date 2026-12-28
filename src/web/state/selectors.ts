import { computeIndicator } from '../../indicators/registry';
import type {
  CandidateItem,
  DailyRow,
  KBar,
  MarketPayload,
  PositionItem,
  PositionSnapshot,
  Trade,
} from '../../shared/types';

export interface AccountMetrics {
  equity: number | null;
  cumReturn: number | null;
  dayReturn: number;
  drawdown: number | null;
  posRatio: number;
  cashRatio: number;
}

function finiteOr(v: number | null | undefined, fallback: number | null): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

/** 账户截至 dayIdx 的指标（回撤取 0..dayIdx 历史峰值，非正） */
export function computeAccountMetrics(
  daily: DailyRow[],
  dayIdx: number,
  initCash: number,
): AccountMetrics {
  if (!daily || daily.length === 0) {
    return { equity: initCash, cumReturn: 0, dayReturn: 0, drawdown: 0, posRatio: 0, cashRatio: 1 };
  }
  const idx = Math.max(0, Math.min(daily.length - 1, Math.floor(dayIdx)));
  const row = daily[idx];
  const firstValidEquity = daily.find(
    (r) => typeof r.equity === 'number' && Number.isFinite(r.equity) && r.equity > 0,
  )?.equity;
  const baseCash = Number.isFinite(initCash) && initCash > 0 ? initCash : (firstValidEquity ?? 1);
  const equity = finiteOr(row.equity, null);

  let peak = equity ?? 0;
  for (let i = 0; i <= idx; i++) {
    const e = daily[i]?.equity;
    if (typeof e === 'number' && Number.isFinite(e) && e > peak) peak = e;
  }

  const prevEquity = idx > 0 ? finiteOr(daily[idx - 1]?.equity, null) : null;
  const cumReturn = equity != null && baseCash > 0 ? equity / baseCash - 1 : null;
  const explicitDayReturn = finiteOr(row.dayReturn, null);
  const dayReturn =
    explicitDayReturn != null
      ? explicitDayReturn
      : equity != null && prevEquity != null && prevEquity > 0
        ? equity / prevEquity - 1
        : 0;
  const drawdown = equity != null && peak > 0 ? Math.min(0, equity / peak - 1) : null;

  const cash = finiteOr(row.cash, null);
  let posRatio = finiteOr(row.posRatio, null);
  if (posRatio == null && cash != null && equity != null && equity > 0) posRatio = 1 - cash / equity;
  if (posRatio == null) posRatio = 0;
  const cashRatio = cash != null && equity != null && equity > 0 ? cash / equity : 1 - posRatio;

  return { equity, cumReturn, dayReturn, drawdown, posRatio, cashRatio };
}

export interface FactorCardData {
  title: string;
  pairs: { k: string; v: string }[];
  isFallback: boolean;
}

function fmtFactorVal(v: number | string | null | undefined): string {
  if (v == null) return '--';
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) return '--';
    return Number.isInteger(v) ? String(v) : String(Number(v.toFixed(4)));
  }
  return v === '' ? '--' : String(v);
}

function fmtPct(v: number | null | undefined, digits = 2): string {
  return v != null && Number.isFinite(v) ? `${v.toFixed(digits)}%` : '--';
}

function fmtNum(v: number | null | undefined, digits = 2): string {
  return v != null && Number.isFinite(v) ? v.toFixed(digits) : '--';
}

/** 因子卡纯计算：优先自报 factors（持仓优先于候选），缺失时回退 K 线通用技术指标 */
export function computeFactorCardData(args: {
  item: PositionItem | undefined;
  candidate: CandidateItem | undefined;
  barsAligned: (KBar | null)[];
  inspectIdx: number;
  kind: 'stock' | 'board';
  rank?: number | null;
}): FactorCardData {
  const { item, candidate, barsAligned, inspectIdx, kind, rank } = args;
  const name = item?.name || candidate?.name || '';
  const code = item?.code || candidate?.code || '';
  const title = code ? (name ? `${name}（${code}）` : code) : kind === 'board' ? '板块参考指标' : '个股参考指标';

  const itemFactors =
    item?.factors && Object.keys(item.factors).length > 0 ? item.factors : undefined;
  const candFactors =
    candidate?.factors && Object.keys(candidate.factors).length > 0
      ? candidate.factors
      : undefined;
  const factors = itemFactors ?? candFactors;
  if (factors) {
    const keys = Object.keys(factors).sort();
    return {
      title,
      isFallback: false,
      pairs: keys.map((k) => ({ k, v: fmtFactorVal(factors[k]) })),
    };
  }

  const i = inspectIdx;
  const validIdx = i >= 0 && i < barsAligned.length;
  const closeAt = (idx: number): number | null =>
    idx >= 0 && idx < barsAligned.length ? finiteOr(barsAligned[idx]?.close, null) : null;
  const close = closeAt(i);
  const close20 = closeAt(i - 20);
  const close60 = closeAt(i - 60);
  const mom20 =
    validIdx && close != null && close20 != null && close20 !== 0
      ? (close / close20 - 1) * 100
      : null;
  const mom60 =
    validIdx && close != null && close60 != null && close60 !== 0
      ? (close / close60 - 1) * 100
      : null;

  let rsi14: number | null = null;
  let bias20: number | null = null;
  let atrp14: number | null = null;
  if (validIdx) {
    const rsiLines = computeIndicator('rsi', barsAligned, { n: 14 }).lines;
    rsi14 = finiteOr(rsiLines[0]?.values[i], null);
    const biasLines = computeIndicator('bias', barsAligned, { n: 20 }).lines;
    bias20 = finiteOr(biasLines[0]?.values[i], null);
    const atrLines = computeIndicator('atrp', barsAligned, { n: 14 }).lines;
    atrp14 = finiteOr(atrLines[0]?.values[i], null);
  }

  const turn = validIdx ? finiteOr(barsAligned[i]?.turn, null) : null;
  let volRatio: number | null = null;
  if (validIdx && i >= 5) {
    const volNow = finiteOr(barsAligned[i]?.volume, null);
    let sum = 0;
    let cnt = 0;
    for (let j = i - 5; j < i; j++) {
      const v = finiteOr(barsAligned[j]?.volume, null);
      if (v != null) {
        sum += v;
        cnt++;
      }
    }
    if (volNow != null && cnt > 0 && sum / cnt > 0) volRatio = volNow / (sum / cnt);
  }

  const pairs: { k: string; v: string }[] = [
    { k: '20日动量', v: fmtPct(mom20) },
    { k: '60日动量', v: fmtPct(mom60) },
    { k: 'RSI14', v: fmtNum(rsi14) },
    { k: '20日乖离率', v: fmtPct(bias20) },
    { k: '换手率', v: turn != null ? fmtPct(turn) : '--' },
    { k: '5日量比', v: volRatio != null ? fmtNum(volRatio) : '--' },
    { k: 'ATR%', v: fmtPct(atrp14) },
  ];
  if (kind === 'board') {
    pairs.push({ k: '当日排名', v: rank != null && Number.isFinite(rank) ? String(rank) : '--' });
  }

  if (!validIdx) {
    return {
      title,
      isFallback: true,
      pairs: pairs.map((p) => ({ k: p.k, v: '--' })),
    };
  }
  return { title, isFallback: true, pairs };
}

type MarketNumField =
  | 'totalAmt'
  | 'mainAmt'
  | 'upCnt'
  | 'downCnt'
  | 'hs300Close'
  | 'hs300Pct'
  | 'shIndexClose'
  | 'shIndexPct';

const MARKET_FIELDS: MarketNumField[] = [
  'totalAmt',
  'mainAmt',
  'upCnt',
  'downCnt',
  'hs300Close',
  'hs300Pct',
  'shIndexClose',
  'shIndexPct',
];

function mergeField(
  targetDates: string[],
  nextDates: string[],
  nextVals: (number | null)[],
  prevDates: string[] | undefined,
  prevVals: (number | null)[] | undefined,
): (number | null)[] {
  const prevMap = new Map<string, number | null>();
  if (prevDates && prevVals) {
    for (let i = 0; i < prevDates.length; i++) {
      const v = prevVals[i];
      prevMap.set(prevDates[i], v != null && Number.isFinite(v) ? v : null);
    }
  }
  const nextMap = new Map<string, number | null>();
  for (let i = 0; i < nextDates.length; i++) {
    const v = nextVals?.[i];
    nextMap.set(nextDates[i], v != null && Number.isFinite(v) ? v : null);
  }
  return targetDates.map((d) => {
    const nv = nextMap.get(d);
    if (nv != null) return nv;
    const pv = prevMap.get(d);
    return pv != null ? pv : null;
  });
}

/** 把新拉到的 MarketPayload 按日期键合并非 null 值，轴对齐到 next.dates，partial 采用 next.partial */
export function mergeMarketPayload(
  prev: MarketPayload | null,
  next: MarketPayload,
): MarketPayload {
  const dates = next.dates && next.dates.length > 0 ? next.dates : (prev?.dates ?? []);
  const out: MarketPayload = {
    dates,
    hs300Close: mergeField(dates, next.dates ?? [], next.hs300Close, prev?.dates, prev?.hs300Close),
    hs300Pct: mergeField(dates, next.dates ?? [], next.hs300Pct, prev?.dates, prev?.hs300Pct),
    shIndexClose: mergeField(dates, next.dates ?? [], next.shIndexClose, prev?.dates, prev?.shIndexClose),
    shIndexPct: mergeField(dates, next.dates ?? [], next.shIndexPct, prev?.dates, prev?.shIndexPct),
    totalAmt: mergeField(dates, next.dates ?? [], next.totalAmt, prev?.dates, prev?.totalAmt),
    mainAmt: mergeField(dates, next.dates ?? [], next.mainAmt, prev?.dates, prev?.mainAmt),
    upCnt: mergeField(dates, next.dates ?? [], next.upCnt, prev?.dates, prev?.upCnt),
    downCnt: mergeField(dates, next.dates ?? [], next.downCnt, prev?.dates, prev?.downCnt),
    partial: Boolean(next.partial),
  };
  return out;
}

/** 把 market 某数值字段按日期对齐到 targetDates（精确匹配优先，缺失 null） */
export function alignMarketField(
  market: MarketPayload | null,
  field: MarketNumField,
  targetDates: string[],
): (number | null)[] {
  if (!market) return targetDates.map(() => null);
  const map = new Map<string, number | null>();
  for (let i = 0; i < market.dates.length; i++) {
    map.set(market.dates[i], market[field][i] ?? null);
  }
  return targetDates.map((d) => map.get(d) ?? null);
}

/** 查询个股所属行业代码：当日及历史持仓 sectorCode → 成交记录 sectorCode */
export function findSectorCodeForStock(
  code: string | null,
  positions: PositionSnapshot[],
  trades: Trade[],
): string | null {
  if (!code) return null;
  for (let s = positions.length - 1; s >= 0; s--) {
    const hit = positions[s]?.items.find((it) => it.code === code && it.sectorCode);
    if (hit?.sectorCode) return hit.sectorCode;
  }
  const tr = trades.find((t) => t.code === code && t.sectorCode);
  return tr?.sectorCode ?? null;
}
