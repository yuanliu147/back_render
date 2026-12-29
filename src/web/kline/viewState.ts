import type { IndicatorId } from '../../indicators/types';
import type { PositionItem, PositionSnapshot, Trade } from '../../shared/types';
import { addDays, indexAtOrBefore } from '../../shared/dateCode';

export type StageSize = 'compact' | 'normal' | 'roomy';

export interface KlineViewState {
  span: number;
  shift: number;
  accX: number;
  yPan: number;
  mainIds: IndicatorId[];
  lineOff: Record<string, boolean>;
  params: Record<string, Record<string, number>>;
  subIds: IndicatorId[];
  viewSubs: IndicatorId[];
  stageSize: StageSize;
  priceMode: 'raw' | 'qfq';
}

export interface MarkPoint {
  date: string;
  price: number;
  info: string;
}

export interface HoldingBand {
  startDate: string;
  endDate: string;
}

export interface WindowContext {
  dayBarIdx: number;
  totalBars: number;
  maskFuture: boolean;
  maxBarIdx?: number | null;
}

const MIN_SPAN = 15;
const MAX_SPAN = 600;
const MAX_VIEW_SUBS = 3;
const Y_PAN_LIMIT = 3;
const Y_PAN_PER_DELTA = 0.005;
const MAIN_OVERLAY_WHITELIST: readonly IndicatorId[] = ['ma', 'ema', 'boll'];

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

function effectiveSpan(span: number, totalBars: number): number {
  return Math.max(1, Math.min(span, totalBars));
}

/** 默认（未手动平移）窗口右端：遮罩时为游标 bar，非遮罩时游标约在窗口 72% 处（右侧留约 28%）。 */
function defaultEnd(spanEff: number, ctx: WindowContext): number {
  const baseIdx = ctx.dayBarIdx >= 0 ? ctx.dayBarIdx : ctx.totalBars - 1;
  if (ctx.maskFuture) return baseIdx;
  return Math.min(ctx.totalBars - 1, baseIdx + Math.round((spanEff - 1) * 0.28));
}

/** 窗口右端允许区间对应的边界（供 maxBarIdx 封顶时的 shift 回夹使用）。 */
function allowedEnd(span: number, ctx: WindowContext): { minEnd: number; maxEnd: number; defEnd: number } {
  const spanEff = effectiveSpan(span, ctx.totalBars);
  const defEnd = defaultEnd(spanEff, ctx);
  const rawMax = Math.min(
    ctx.totalBars - 1,
    ctx.maskFuture ? ctx.dayBarIdx : ctx.totalBars - 1,
    ctx.maxBarIdx != null ? ctx.maxBarIdx : ctx.totalBars - 1,
  );
  const maxEnd = Math.max(0, rawMax);
  const minEnd = Math.max(0, Math.min(maxEnd, spanEff - 1));
  return { minEnd, maxEnd, defEnd };
}

export function initialKlineView(isBoard: boolean, hasBoardRank = false): KlineViewState {
  const withRank = isBoard && hasBoardRank;
  return {
    span: 110,
    shift: 0,
    accX: 0,
    yPan: 0,
    mainIds: ['ma'],
    lineOff: {},
    params: {},
    subIds: withRank ? ['brank', 'vol', 'macd'] : ['vol', 'macd'],
    viewSubs: withRank ? ['brank'] : ['macd'],
    stageSize: 'normal',
    priceMode: 'raw',
  };
}

export function toggleMainId(s: KlineViewState, id: IndicatorId): KlineViewState {
  if (!MAIN_OVERLAY_WHITELIST.includes(id)) {
    return { ...s, mainIds: [...s.mainIds] };
  }
  const mainIds = s.mainIds.includes(id)
    ? s.mainIds.filter((item) => item !== id)
    : [...s.mainIds, id];
  return { ...s, mainIds };
}

export function addSubId(s: KlineViewState, id: IndicatorId): KlineViewState {
  const subIds = s.subIds.includes(id) ? [...s.subIds] : [...s.subIds, id];
  return { ...s, subIds, viewSubs: [id] };
}

export function removeSubId(s: KlineViewState, id: IndicatorId): KlineViewState {
  const subIds = s.subIds.filter((item) => item !== id);
  let viewSubs = s.viewSubs.filter((item) => item !== id);
  if (viewSubs.length === 0 && subIds.length > 0) viewSubs = [subIds[0]];
  return { ...s, subIds, viewSubs };
}

export function soloSub(s: KlineViewState, id: IndicatorId): KlineViewState {
  return { ...s, viewSubs: [id] };
}

export function togglePinSub(s: KlineViewState, id: IndicatorId): KlineViewState {
  if (s.viewSubs.includes(id)) {
    if (s.viewSubs.length <= 1) return { ...s, viewSubs: [...s.viewSubs] };
    return { ...s, viewSubs: s.viewSubs.filter((item) => item !== id) };
  }
  const next = [...s.viewSubs, id];
  return { ...s, viewSubs: next.slice(Math.max(0, next.length - MAX_VIEW_SUBS)) };
}

export function setSubParams(
  s: KlineViewState,
  id: string,
  params: Record<string, number>,
): KlineViewState {
  return { ...s, params: { ...s.params, [id]: { ...params } } };
}

export function toggleLineOff(s: KlineViewState, label: string): KlineViewState {
  return { ...s, lineOff: { ...s.lineOff, [label]: !s.lineOff[label] } };
}

export function panKlineX(s: KlineViewState, dBars: number, ctx?: WindowContext): KlineViewState {
  const acc = s.accX + dBars;
  const whole = Math.trunc(acc);
  const next = { ...s, shift: s.shift + whole, accX: acc - whole };
  if (ctx && ctx.maxBarIdx != null) {
    const { minEnd, maxEnd, defEnd } = allowedEnd(next.span, ctx);
    const clamped = clamp(next.shift, minEnd - defEnd, maxEnd - defEnd);
    if (clamped !== next.shift) return { ...next, shift: clamped, accX: 0 };
  }
  return next;
}

export function panKlineY(s: KlineViewState, deltaY: number): KlineViewState {
  const yPan = clamp(s.yPan + deltaY * Y_PAN_PER_DELTA, -Y_PAN_LIMIT, Y_PAN_LIMIT);
  return { ...s, yPan };
}

export function computeKlineWindow(
  s: KlineViewState,
  opts: WindowContext,
): { s: number; e: number } {
  if (opts.totalBars <= 0) return { s: 0, e: -1 };
  if (opts.maskFuture && opts.dayBarIdx < 0) return { s: 0, e: -1 };

  const spanEff = effectiveSpan(s.span, opts.totalBars);
  const rawEnd = defaultEnd(spanEff, opts) + s.shift;
  const targetE = opts.maskFuture ? Math.min(opts.dayBarIdx, rawEnd) : rawEnd;
  const e = Math.max(0, Math.min(opts.totalBars - 1, targetE));
  let sIdx = Math.max(0, e - spanEff + 1);
  if (opts.maskFuture) sIdx = Math.min(sIdx, Math.max(0, opts.dayBarIdx));
  sIdx = Math.min(sIdx, e);
  if (opts.maxBarIdx != null) {
    if (opts.maxBarIdx < 0) return { s: 0, e: -1 };
    const capE = Math.max(0, Math.min(e, opts.maxBarIdx));
    const capS = Math.max(0, capE - spanEff + 1);
    return { s: Math.min(capS, capE), e: capE };
  }
  return { s: sIdx, e };
}

export function zoomKline(
  s: KlineViewState,
  factor: number,
  anchorFrac: number,
  ctx: WindowContext,
): KlineViewState {
  const span = clamp(Math.round(s.span * factor), MIN_SPAN, MAX_SPAN);
  const oldWin = computeKlineWindow(s, ctx);
  if (oldWin.e < oldWin.s || ctx.totalBars <= 0) return { ...s, span };

  const anchorIdx = oldWin.s + anchorFrac * (oldWin.e - oldWin.s);
  const newEnd = Math.round(anchorIdx + (1 - anchorFrac) * (span - 1));
  const defEndNew = defaultEnd(effectiveSpan(span, ctx.totalBars), ctx);
  const z = { ...s, span, shift: newEnd - defEndNew };
  if (ctx.maxBarIdx != null) {
    const { minEnd, maxEnd } = allowedEnd(z.span, ctx);
    return { ...z, shift: clamp(z.shift, minEnd - defEndNew, maxEnd - defEndNew), accX: 0 };
  }
  return z;
}

export function applyInitialWindow(
  s: KlineViewState,
  range: { startIdx: number; endIdx: number },
  totalBars: number,
  ctx: { dayBarIdx: number; maskFuture: boolean; maxBarIdx?: number | null },
): KlineViewState {
  const span = clamp(Math.max(range.endIdx - range.startIdx + 1, 20), MIN_SPAN, MAX_SPAN);
  const fullCtx = { ...ctx, totalBars };
  const maxEnd = allowedEnd(span, fullCtx).maxEnd;
  const targetEnd = Math.max(0, Math.min(maxEnd, range.endIdx));
  const spanEff = effectiveSpan(span, totalBars);
  const shift = targetEnd - defaultEnd(spanEff, fullCtx);
  return { ...s, span, shift, yPan: 0, accX: 0 };
}

export function dragPanKline(
  s: KlineViewState,
  start: { shift: number; yPan: number; accX: number },
  dXBars: number,
  dYPan: number,
  ctx?: WindowContext,
): KlineViewState {
  const base = { ...s, shift: start.shift, yPan: start.yPan, accX: start.accX };
  const panned = panKlineX(base, dXBars, ctx);
  return { ...panned, yPan: clamp(start.yPan + dYPan, -Y_PAN_LIMIT, Y_PAN_LIMIT) };
}

function compareStr(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function matchesPositionItem(item: PositionItem, code: string, assetType: 'stock' | 'board'): boolean {
  return item.code === code && item.type === assetType;
}

function positionBandsFromSnapshots(
  positions: PositionSnapshot[],
  code: string,
  assetType: 'stock' | 'board',
  lastBarDate: string,
): HoldingBand[] {
  const snaps = [...positions].sort((a, b) => compareStr(a.date, b.date));
  const out: HoldingBand[] = [];
  let runStart: string | null = null;
  for (const snap of snaps) {
    const held = snap.items.some((item) => matchesPositionItem(item, code, assetType));
    if (held && runStart === null) {
      runStart = snap.date;
    } else if (!held && runStart !== null) {
      out.push({ startDate: runStart, endDate: addDays(snap.date, -1) });
      runStart = null;
    }
  }
  if (runStart !== null) out.push({ startDate: runStart, endDate: lastBarDate });
  return out;
}

export function computeTradeOverlays(args: {
  trades: Trade[];
  code: string;
  assetType: 'stock' | 'board';
  positions: PositionSnapshot[];
  posAtCursor: PositionItem | undefined;
  cursorDate: string;
  maskFuture: boolean;
  bars: { date: string; low: number | null; high: number | null }[];
  priceAt: (date: string, rawPrice: number) => number;
}): { buys: MarkPoint[]; sells: MarkPoint[]; bands: HoldingBand[]; costLines: number[] } {
  const { code, assetType, cursorDate, maskFuture, bars, priceAt } = args;
  const cost = args.posAtCursor?.costPrice;
  const costLines = cost != null ? [priceAt(cursorDate, cost)] : [];
  if (bars.length === 0) return { buys: [], sells: [], bands: [], costLines };

  const barDates = bars.map((b) => b.date);
  const firstBarDate = barDates[0];
  const lastBarDate = barDates[barDates.length - 1];
  const inBarRange = (date: string): boolean =>
    date <= lastBarDate && indexAtOrBefore(barDates, date) >= 0;
  const barAt = (date: string) => {
    const i = indexAtOrBefore(barDates, date);
    return i >= 0 ? bars[i] : undefined;
  };

  const matchedTrades = args.trades.filter(
    (t) => t.code === code && (t.type ?? 'stock') === assetType,
  );

  const buys: MarkPoint[] = [];
  const sells: MarkPoint[] = [];
  const rawBands: HoldingBand[] = [];

  for (const t of matchedTrades) {
    if (inBarRange(t.buyDate) && (!maskFuture || t.buyDate <= cursorDate)) {
      const bar = barAt(t.buyDate);
      const rawPrice = t.buyPrice ?? bar?.low ?? bar?.high ?? null;
      if (rawPrice != null) {
        const info = `买入 ${t.buyDate}，成交价 ${rawPrice}` + (t.shares != null ? `，股数 ${t.shares}` : '');
        buys.push({ date: t.buyDate, price: priceAt(t.buyDate, rawPrice), info });
      }
    }

    if (t.sellDate != null && inBarRange(t.sellDate) && (!maskFuture || t.sellDate <= cursorDate)) {
      const bar = barAt(t.sellDate);
      const rawPrice = t.sellPrice ?? bar?.high ?? bar?.low ?? null;
      if (rawPrice != null) {
        const info =
          `卖出 ${t.sellDate}，成交价 ${rawPrice}` +
          (t.shares != null ? `，股数 ${t.shares}` : '') +
          (t.pnlNet != null ? `，净盈亏 ${t.pnlNet}` : '') +
          (t.exitReason ? `，退出：${t.exitReason}` : '');
        sells.push({ date: t.sellDate, price: priceAt(t.sellDate, rawPrice), info });
      }
    }

    rawBands.push({ startDate: t.buyDate, endDate: t.sellDate ?? lastBarDate });
  }

  buys.sort((a, b) => compareStr(a.date, b.date));
  sells.sort((a, b) => compareStr(a.date, b.date));

  rawBands.push(...positionBandsFromSnapshots(args.positions, code, assetType, lastBarDate));

  const endCap = maskFuture ? cursorDate : lastBarDate;
  const clipped: HoldingBand[] = [];
  for (const band of rawBands) {
    const startDate = band.startDate < firstBarDate ? firstBarDate : band.startDate;
    const endDate = band.endDate > endCap ? endCap : band.endDate;
    if (startDate <= endDate) clipped.push({ startDate, endDate });
  }
  clipped.sort((a, b) => compareStr(a.startDate, b.startDate) || compareStr(a.endDate, b.endDate));

  const bands: HoldingBand[] = [];
  for (const band of clipped) {
    const last = bands[bands.length - 1];
    if (last && band.startDate <= last.endDate) {
      if (band.endDate > last.endDate) last.endDate = band.endDate;
    } else {
      bands.push({ ...band });
    }
  }

  return { buys, sells, bands, costLines };
}
