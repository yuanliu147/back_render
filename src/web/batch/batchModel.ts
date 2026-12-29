import type { Manifest, Trade } from '../../shared/types';
import { indexAtOrBefore, isBoardCode } from '../../shared/dateCode';
import { topBoardsAt } from '../../shared/sectorScores';
import type {
  BatchExtremes, BatchLeg, BatchMaskItem, BatchMaskView,
  BatchModel, BatchReturnStats, LegReturnInfo, SectorChipOption,
} from './types';

/** 从个股交易按建仓日派生调仓批次（排除板块与超出数据截止日的交易） */
export function deriveBatches(
  trades: Trade[],
  dates: string[],
  dataEndDate: string,
  sectorScores?: Manifest['sectorScores'],
): BatchModel[] {
  if (dates.length === 0) return [];
  let dataEndIdx = indexAtOrBefore(dates, dataEndDate);
  if (dataEndIdx < 0) dataEndIdx = dates.length - 1;

  const groups = new Map<number, BatchLeg[]>();
  for (const t of trades) {
    if (
      !t.buyDate || t.buyDate > dataEndDate || dates.length === 0 ||
      t.type === 'board' || (t.type == null && isBoardCode(t.code))
    ) {
      continue;
    }
    const buyIdx = indexAtOrBefore(dates, t.buyDate);
    if (buyIdx < 0) continue;

    let sellIdx: number | null = null;
    let legEndIdx = dataEndIdx;
    if (t.sellDate != null) {
      const rawSellIdx = indexAtOrBefore(dates, t.sellDate);
      sellIdx = rawSellIdx < 0 ? buyIdx : Math.max(buyIdx, Math.min(dataEndIdx, rawSellIdx));
      legEndIdx = sellIdx;
    }

    const leg: BatchLeg = {
      trade: t,
      legIndex: 0,
      code: t.code,
      buyDate: t.buyDate,
      sellDate: t.sellDate ?? null,
      buyIdx,
      sellIdx,
      legEndIdx,
    };
    if (t.name) leg.name = t.name;
    if (t.sectorCode) leg.sectorCode = t.sectorCode;
    if (t.sectorName) leg.sectorName = t.sectorName;

    const arr = groups.get(buyIdx);
    if (arr) {
      leg.legIndex = arr.length;
      arr.push(leg);
    } else {
      groups.set(buyIdx, [leg]);
    }
  }

  const buyIdxs = [...groups.keys()].sort((a, b) => a - b);
  return buyIdxs.map((buyIdx, i) => {
    const legs = groups.get(buyIdx)!;
    const batchEndIdx = Math.max(buyIdx, ...legs.map((l) => l.legEndIdx));
    return {
      id: 'batch-' + buyIdx,
      no: i + 1,
      buyDate: dates[buyIdx],
      buyIdx,
      batchEndIdx,
      batchEndDate: dates[batchEndIdx],
      isOpen: legs.some((l) => l.sellDate == null),
      legs,
      mainSectorCode: mainSectorForBatch(legs, dates[buyIdx], sectorScores),
    };
  });
}

/** 批内出现次数最多的板块（并列比建仓日打分再比先出现顺序），无腿板块时取 Top1 */
export function mainSectorForBatch(
  legs: BatchLeg[],
  buyDate: string,
  sectorScores?: Manifest['sectorScores'],
): string | null {
  const counts = new Map<string, number>();
  for (const leg of legs) {
    if (leg.sectorCode) counts.set(leg.sectorCode, (counts.get(leg.sectorCode) ?? 0) + 1);
  }
  if (counts.size === 0) {
    if (!sectorScores) return null;
    return topBoardsAt(sectorScores, buyDate, 1)[0]?.code ?? null;
  }

  const di = sectorScores ? indexAtOrBefore(sectorScores.dates, buyDate) : -1;
  const scoreOf = (code: string): number => {
    if (!sectorScores || di < 0) return -Infinity;
    const codeIdx = sectorScores.codes.indexOf(code);
    if (codeIdx < 0) return -Infinity;
    const v = sectorScores.values[codeIdx]?.[di];
    return typeof v === 'number' ? v : -Infinity;
  };

  let best: string | null = null;
  let bestCount = -1;
  let bestScore = -Infinity;
  for (const [code, count] of counts) {
    const s = scoreOf(code);
    if (best === null || count > bestCount || (count === bestCount && s > bestScore)) {
      best = code;
      bestCount = count;
      bestScore = s;
    }
  }
  return best;
}

/** 板块选择 chips：主线 → 批内其他板块 → 建仓日 Top5，按序去重 */
export function buildSectorChips(
  batch: BatchModel,
  sectorScores?: Manifest['sectorScores'],
  sectorUniverse?: { code: string; name: string }[],
): SectorChipOption[] {
  const top5 = sectorScores ? topBoardsAt(sectorScores, batch.buyDate, 5) : [];
  const ordered: { code: string; isMain: boolean }[] = [];
  const seen = new Set<string>();
  const add = (code: string | null | undefined, isMain: boolean) => {
    if (!code || seen.has(code)) return;
    seen.add(code);
    ordered.push({ code, isMain });
  };

  if (batch.mainSectorCode != null) add(batch.mainSectorCode, true);
  for (const leg of batch.legs) add(leg.sectorCode, false);
  for (const item of top5) add(item.code, false);

  return ordered.map(({ code, isMain }) => ({
    code,
    name:
      sectorUniverse?.find((u) => u.code === code)?.name ||
      batch.legs.find((l) => l.sectorCode === code)?.sectorName ||
      top5.find((t) => t.code === code)?.name ||
      code,
    isMain,
  }));
}

/** 仅用价格比率计算批次收益与逐腿贡献（严禁读 retNet 与未平仓腿的卖出字段） */
export function computeBatchReturns(
  batch: BatchModel,
  entryFallback: Record<string, number | null>,
  lastClose: Record<string, number | null>,
): BatchReturnStats {
  const legs: LegReturnInfo[] = batch.legs.map((leg) => {
    const bp = leg.trade.buyPrice;
    const fb = entryFallback[leg.code];
    const entryPrice = bp != null && bp > 0 ? bp : fb != null && fb > 0 ? fb : null;

    let exitOrLastPrice: number | null;
    if (leg.sellDate != null) {
      const sp = leg.trade.sellPrice;
      const lc = lastClose[leg.code];
      exitOrLastPrice = sp != null && sp > 0 ? sp : lc != null && lc > 0 ? lc : null;
    } else {
      const lc = lastClose[leg.code];
      exitOrLastPrice = lc != null && lc > 0 ? lc : null;
    }

    const legRetPct = entryPrice != null && exitOrLastPrice != null
      ? (exitOrLastPrice / entryPrice - 1) * 100
      : null;
    return {
      legIndex: leg.legIndex,
      entryPrice,
      exitOrLastPrice,
      legRetPct,
      weight: 0,
      contribPct: null,
      priceMissing: legRetPct == null,
    };
  });

  const pricedIdxs: number[] = [];
  for (let i = 0; i < legs.length; i++) {
    if (legs[i].legRetPct != null) pricedIdxs.push(i);
  }

  let weightMode: 'amount' | 'equal' = 'equal';
  let totalAmount = 0;
  if (pricedIdxs.length > 0) {
    let allSharesValid = true;
    for (const i of pricedIdxs) {
      const shares = batch.legs[i].trade.shares;
      const entry = legs[i].entryPrice!;
      if (shares == null || shares <= 0) {
        allSharesValid = false;
        break;
      }
      totalAmount += shares * entry;
    }
    if (allSharesValid && totalAmount > 0) weightMode = 'amount';
  }

  let batchRetPct: number | null = null;
  if (pricedIdxs.length > 0) {
    let sum = 0;
    for (const i of pricedIdxs) {
      const info = legs[i];
      const w = weightMode === 'amount'
        ? (batch.legs[i].trade.shares! * info.entryPrice!) / totalAmount
        : 1 / pricedIdxs.length;
      const contrib = w * info.legRetPct!;
      info.weight = w;
      info.contribPct = contrib;
      sum += contrib;
    }
    batchRetPct = sum;
  }

  return { legs, batchRetPct, weightMode };
}

/** 逐日组合净值极值：卖出腿锁定卖出价因子，其余腿按 <= 当日最近非空收盘价前向填充 */
export function computeBatchExtremes(
  batch: BatchModel,
  stats: BatchReturnStats,
  closesByCode: Record<string, Record<string, number | null>>,
  dates?: string[],
): BatchExtremes {
  const dayCount = batch.batchEndIdx - batch.buyIdx + 1;
  if (dayCount <= 0 || batch.buyIdx < 0) {
    return { maxGainPct: null, maxLossPct: null };
  }

  const useAxis = dates != null && dates.length > 0;
  const days: { dayDate: string; d: number | null }[] = [];
  if (useAxis) {
    const end = Math.min(batch.batchEndIdx, dates.length - 1);
    for (let d = batch.buyIdx; d <= end; d++) {
      days.push({ dayDate: dates[d], d });
    }
  } else {
    const dateSet = new Set<string>();
    for (const map of Object.values(closesByCode)) {
      for (const k of Object.keys(map)) {
        if (k >= batch.buyDate && k <= batch.batchEndDate) dateSet.add(k);
      }
    }
    for (const dayDate of [...dateSet].sort()) {
      days.push({ dayDate, d: null });
    }
  }
  if (days.length === 0) return { maxGainPct: null, maxLossPct: null };

  const sortedCloses = new Map<string, { date: string; close: number }[]>();
  const closeEntriesFor = (code: string): { date: string; close: number }[] => {
    let arr = sortedCloses.get(code);
    if (!arr) {
      arr = [];
      const map = closesByCode[code] ?? {};
      for (const [date, v] of Object.entries(map)) {
        if (typeof v === 'number' && v > 0) arr.push({ date, close: v });
      }
      arr.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
      sortedCloses.set(code, arr);
    }
    return arr;
  };

  // 行情尚未加载（所有可计价腿连一个有效收盘价都没有）时不编造极值
  const hasPricedClose = stats.legs.some((info, k) => {
    if (!info || info.weight <= 0) return false;
    const leg = batch.legs[k];
    return leg ? closeEntriesFor(leg.code).length > 0 : false;
  });
  if (!hasPricedClose) return { maxGainPct: null, maxLossPct: null };

  const closeAtOrBefore = (code: string, dayDate: string, fallback: number): number => {
    const arr = closeEntriesFor(code);
    let lo = 0;
    let hi = arr.length - 1;
    let ans = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      if (arr[mid].date <= dayDate) {
        ans = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    return ans >= 0 ? arr[ans].close : fallback;
  };

  let maxBnav = -Infinity;
  let minBnav = Infinity;
  for (const { dayDate, d } of days) {
    let bnav = 0;
    for (let k = 0; k < batch.legs.length; k++) {
      const info = stats.legs[k];
      if (!info) continue;
      const w = info.weight;
      const entry = info.entryPrice;
      if (w === 0 || entry == null || entry <= 0) continue;
      const leg = batch.legs[k];
      const locked = useAxis
        ? leg.sellDate != null && leg.sellIdx != null && d != null && d >= leg.sellIdx
        : leg.sellDate != null && dayDate >= leg.sellDate;
      const f = locked && info.exitOrLastPrice != null
        ? info.exitOrLastPrice / entry
        : closeAtOrBefore(leg.code, dayDate, entry) / entry;
      bnav += w * f;
    }
    if (bnav > maxBnav) maxBnav = bnav;
    if (bnav < minBnav) minBnav = bnav;
  }

  return { maxGainPct: (maxBnav - 1) * 100, maxLossPct: (minBnav - 1) * 100 };
}

/** 个股 K 线可视右端硬上限：遮罩上限与卖后隐藏上限取较早日期 */
export function computeBatchMaxVisibleDate(args: {
  maskFuture: boolean; FDate: string; dataEndDate: string; hidePostSell: boolean; focusLeg: BatchLeg | null;
}): string {
  const maskLimit = args.maskFuture ? args.FDate : args.dataEndDate;
  const hideLimit = args.hidePostSell && args.focusLeg && args.focusLeg.sellDate != null
    ? (args.focusLeg.sellDate < args.dataEndDate ? args.focusLeg.sellDate : args.dataEndDate)
    : args.dataEndDate;
  return maskLimit < hideLimit ? maskLimit : hideLimit;
}

/** 默认窗口：买前 6 根起，批末（或聚焦腿结束）+5 根止，右端不超过 maxVisibleDate */
export function computeBatchWindowDates(
  batch: BatchModel,
  dates: string[],
  focusLeg: BatchLeg | null,
  maxVisibleDate: string,
  hidePostSell: boolean,
): { startDate: string; endDate: string } {
  const startIdx = Math.max(0, batch.buyIdx - 6);
  let maxVisIdx = indexAtOrBefore(dates, maxVisibleDate);
  if (maxVisIdx < 0) maxVisIdx = 0;
  const rawEnd = hidePostSell && focusLeg
    ? Math.min(maxVisIdx, focusLeg.legEndIdx)
    : Math.min(maxVisIdx, batch.batchEndIdx + 5);
  const endIdx = Math.max(startIdx, Math.min(dates.length - 1, rawEnd));
  return { startDate: dates[startIdx] ?? '', endDate: dates[endIdx] ?? '' };
}

/** 按观察前沿下标 FIdx 将批次分为 A/B/C/normal 遮蔽视图（与数组序号无关） */
export function computeBatchMaskView(
  batches: BatchModel[],
  selectedBatchIdx: number,
  dates: string[],
  maskFuture: boolean,
): BatchMaskView {
  if (batches.length === 0) {
    return { maskFuture, FIdx: 0, FDate: dates[0] ?? '', items: [] };
  }
  const sel = batches[Math.max(0, Math.min(batches.length - 1, selectedBatchIdx))];
  const FIdx = sel.batchEndIdx;
  const FDate = dates[FIdx] ?? '';

  const items: BatchMaskItem[] = batches.map((b) => {
    if (!maskFuture) {
      return {
        category: 'normal',
        showBatchRet: true,
        showLegs: true,
        subBars: b.legs.map((l) => ({
          legIndex: l.legIndex, subStartIdx: l.buyIdx, subEndIdx: l.legEndIdx, tone: 'real',
        })),
        barKind: 'real',
      };
    }
    if (b.batchEndIdx <= FIdx) {
      return {
        category: 'C',
        showBatchRet: true,
        showLegs: true,
        subBars: b.legs.map((l) => ({
          legIndex: l.legIndex, subStartIdx: l.buyIdx, subEndIdx: l.legEndIdx, tone: 'real',
        })),
        barKind: 'real',
      };
    }
    if (b.buyIdx <= FIdx) {
      return {
        category: 'B',
        showBatchRet: false,
        showLegs: true,
        subBars: b.legs.map((l) => ({
          legIndex: l.legIndex, subStartIdx: l.buyIdx, subEndIdx: FIdx, tone: 'neutral',
        })),
        barKind: 'neutral',
      };
    }
    return {
      category: 'A',
      showBatchRet: false,
      showLegs: false,
      subBars: [],
      barKind: 'neutral',
    };
  });

  return { maskFuture, FIdx, FDate, items };
}

/** 盲测传给 K 线的 trades 副本：清洗卖出日晚于 F 或未平仓的 7 个卖出字段 */
export function sanitizeTradesForMask(trades: Trade[], maskFuture: boolean, FDate: string): Trade[] {
  if (!maskFuture) return trades;
  return trades.map((t) => (t.sellDate == null || t.sellDate > FDate)
    ? {
        ...t,
        sellDate: null,
        sellPrice: null,
        pnlNet: null,
        retNet: null,
        exitReason: null,
        divCash: null,
        holdDays: null,
      }
    : t);
}

function hasSectorCodeField(v: unknown): boolean {
  if (typeof v !== 'object' || v === null) return false;
  const sectorCode = (v as Record<string, unknown>).sectorCode;
  return typeof sectorCode === 'string' && sectorCode !== '';
}

function positionHasSectorSource(p: unknown): boolean {
  if (hasSectorCodeField(p)) return true;
  if (typeof p !== 'object' || p === null) return false;
  const items = (p as Record<string, unknown>).items;
  return Array.isArray(items) && items.some(hasSectorCodeField);
}

/** 当前方案是否存在可用板块来源（决定板块选择/三态开关是否展示） */
export function hasBoardSources(
  batches: BatchModel[],
  manifest: Pick<Manifest, 'sectorScores' | 'sectorUniverse' | 'layers'>,
  positions?: readonly unknown[],
): boolean {
  if (manifest.layers?.sector === true) return true;
  if ((manifest.sectorScores?.codes?.length ?? 0) > 0) return true;
  if ((manifest.sectorUniverse?.length ?? 0) > 0) return true;
  if (batches.some((b) => b.legs.some((l) => Boolean(l.sectorCode)))) return true;
  if (positions && positions.some(positionHasSectorSource)) return true;
  return false;
}

/** 优先按 trade 引用精确定位腿，找不到回退 code + buyDate 首个匹配 */
export function findBatchForLeg(
  batches: BatchModel[],
  trade: Trade,
): { batchIdx: number; legIndex: number } | null {
  for (let bi = 0; bi < batches.length; bi++) {
    for (const leg of batches[bi].legs) {
      if (leg.trade === trade) return { batchIdx: bi, legIndex: leg.legIndex };
    }
  }
  for (let bi = 0; bi < batches.length; bi++) {
    for (const leg of batches[bi].legs) {
      if (leg.code === trade.code && leg.trade.buyDate === trade.buyDate) {
        return { batchIdx: bi, legIndex: leg.legIndex };
      }
    }
  }
  return null;
}

/** 找出建仓日恰为 dayIdx 的批次下标，以及持有区间覆盖 dayIdx 的批次下标 */
export function findBatchesCoveringDay(
  batches: BatchModel[],
  dayIdx: number,
): { exact: number[]; covering: number[] } {
  const exact: number[] = [];
  const covering: number[] = [];
  for (let bi = 0; bi < batches.length; bi++) {
    const b = batches[bi];
    if (b.buyIdx === dayIdx) exact.push(bi);
    if (b.buyIdx <= dayIdx && dayIdx <= b.batchEndIdx) covering.push(bi);
  }
  return { exact, covering };
}
