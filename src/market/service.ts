import type { KBar, MarketPayload } from '../shared/types';
import { addDays, indexAtOrBefore } from '../shared/dateCode';
import { resolvePaths, type ResolvedPaths } from '../shared/paths';
import type { ResolvedDrivers } from '../datasources/types';
import { nullMarketRow, openMarketCache } from './cache';
import { defaultPrewarmScheduler, type PrewarmScheduler } from './prewarm';

export type { PrewarmScheduler } from './prewarm';
export type { MarketCache } from './cache';

/** 进程内按 sourceKey 去重的后台预热 Promise；settle 后无论成败都清理 */
const pendingByKey = new Map<string, Promise<void>>();

/** 预计算指数序列每根 bar 的涨跌幅，并按目标日期用 indexAtOrBefore 对齐 */
function alignIndexSeries(dailyDates: string[], rawBars: KBar[]): {
  close: (number | null)[];
  pct: (number | null)[];
} {
  const bars = [...rawBars].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  const idxDates = bars.map((b) => b.date);
  const barPcts: (number | null)[] = [];
  let prevClose: number | null = null;
  for (const b of bars) {
    let pct: number | null = null;
    if (b.close != null) {
      if (b.preclose != null && b.preclose > 0) pct = b.close / b.preclose - 1;
      else if (prevClose != null && prevClose > 0) pct = b.close / prevClose - 1;
    }
    barPcts.push(pct);
    if (b.close != null) prevClose = b.close;
  }

  const close: (number | null)[] = [];
  const pct: (number | null)[] = [];
  for (const d of dailyDates) {
    const i = indexAtOrBefore(idxDates, d);
    if (i < 0) {
      close.push(null);
      pct.push(null);
    } else {
      close.push(bars[i].close ?? null);
      pct.push(barPcts[i] ?? null);
    }
  }
  return { close, pct };
}

export async function getMarketPayload(
  drivers: ResolvedDrivers,
  runDir: string,
  planId: string,
  dataEndDate: string,
  dailyDates: string[],
  opts?: {
    prewarm?: boolean;
    priorityDate?: string;
    paths?: ResolvedPaths;
    scheduler?: PrewarmScheduler;
  },
): Promise<MarketPayload> {
  void runDir;
  void planId;
  if (dailyDates.length === 0) {
    return {
      dates: dailyDates,
      hs300Close: [],
      hs300Pct: [],
      shIndexClose: [],
      shIndexPct: [],
      totalAmt: [],
      mainAmt: [],
      upCnt: [],
      downCnt: [],
      partial: false,
    };
  }

  const idxStart = addDays(dailyDates[0], -320);
  const [hs300Raw, shRaw] = await Promise.all([
    drivers.indices.getIndexKline('sh.000300', idxStart, dataEndDate, dataEndDate),
    drivers.indices.getIndexKline('sh.000001', idxStart, dataEndDate, dataEndDate),
  ]);
  const hs300 = alignIndexSeries(dailyDates, hs300Raw);
  const sh = alignIndexSeries(dailyDates, shRaw);

  const paths = opts?.paths ?? resolvePaths();
  const sourceKey = drivers.stocks.sourceKey;
  const c = openMarketCache(paths.marketCacheFile);
  try {
    const missing0 = c.missingDates(sourceKey, dailyDates);
    let rowsMap = c.getMany(sourceKey, dailyDates);

    let partial: boolean;
    if (drivers.stocks.isFastFullRange()) {
      if (missing0.length > 0) {
        const rows = await drivers.stocks.getMarketDailyRange(dailyDates[0], dataEndDate, dataEndDate);
        c.putMany(sourceKey, rows);
        rowsMap = c.getMany(sourceKey, dailyDates);
      }
      partial = false;
    } else {
      if (
        opts?.priorityDate &&
        opts.priorityDate <= dataEndDate &&
        missing0.includes(opts.priorityDate)
      ) {
        const one = await drivers.stocks.getMarketDailyOne(opts.priorityDate, dataEndDate);
        c.putMany(sourceKey, [one ?? nullMarketRow(opts.priorityDate)]);
      }

      const missing = c.missingDates(sourceKey, dailyDates);
      partial = missing.length > 0;
      rowsMap = c.getMany(sourceKey, dailyDates);

      if (partial && opts?.prewarm !== false && !pendingByKey.has(sourceKey)) {
        const scheduler = opts?.scheduler ?? defaultPrewarmScheduler;
        const stocksSpec = drivers.dataSources.stocks ?? { type: drivers.stocks.type, path: '' };
        const p = Promise.resolve().then(() =>
          scheduler({
            stocksSpec,
            sourceKey,
            dates: missing,
            dataEndDate,
            cacheDbPath: paths.marketCacheFile,
          }),
        );
        pendingByKey.set(sourceKey, p);
        void p.then(
          () => {
            pendingByKey.delete(sourceKey);
          },
          (err) => {
            console.error('[back-render] 市场预热失败:', err);
            pendingByKey.delete(sourceKey);
          },
        );
      }
    }

    const totalAmt: (number | null)[] = [];
    const mainAmt: (number | null)[] = [];
    const upCnt: (number | null)[] = [];
    const downCnt: (number | null)[] = [];
    for (const d of dailyDates) {
      const r = rowsMap.get(d);
      totalAmt.push(r && r.totalAmt != null ? r.totalAmt / 1e8 : null);
      mainAmt.push(r && r.mainAmt != null ? r.mainAmt / 1e8 : null);
      upCnt.push(r && r.upCnt != null ? r.upCnt : null);
      downCnt.push(r && r.downCnt != null ? r.downCnt : null);
    }

    return {
      dates: dailyDates,
      hs300Close: hs300.close,
      hs300Pct: hs300.pct,
      shIndexClose: sh.close,
      shIndexPct: sh.pct,
      totalAmt,
      mainAmt,
      upCnt,
      downCnt,
      partial,
    };
  } finally {
    c.close();
  }
}

function notifyProgress(
  onProgress: ((doneDays: number, totalDays: number) => void) | undefined,
  doneDays: number,
  totalDays: number,
): void {
  if (!onProgress) return;
  try {
    onProgress(doneDays, totalDays);
  } catch {
    // 进度回调异常不影响主流程
  }
}

/**
 * 离线导出前同步预热完整市场成交额/涨跌家数缓存：
 * - DuckDB isFastFullRange()=true 一次全段 getMarketDailyRange 写入缓存并关闭句柄；
 * - baostock 慢路径按每 20 个交易日分块 await 拉取、短句柄写缓存关闭，块间 setImmediate 让出事件循环并回调 onProgress；
 * - range 查询覆盖后仍无记录的日期直接写全 null 占位行，不再逐个 getMarketDailyOne 补查；
 * - 最后复用 getMarketPayload({ prewarm: false }) 组装，确保 partial=false 且无后台预热副作用。
 */
export async function ensureMarketComplete(
  drivers: ResolvedDrivers,
  paths: ResolvedPaths,
  planId: string,
  dailyDates: string[],
  dataEndDate: string,
  onProgress?: (doneDays: number, totalDays: number) => void,
): Promise<MarketPayload> {
  if (dailyDates.length > 0) {
    const sortedDates = Array.from(new Set(dailyDates)).sort();
    const sourceKey = drivers.stocks.sourceKey;

    if (drivers.stocks.isFastFullRange()) {
      const rows = await drivers.stocks.getMarketDailyRange(sortedDates[0], dataEndDate, dataEndDate);
      const c = openMarketCache(paths.marketCacheFile);
      try {
        c.putMany(sourceKey, (rows ?? []).filter((r) => r && r.date <= dataEndDate));
      } finally {
        c.close();
      }
      notifyProgress(onProgress, sortedDates.length, sortedDates.length);
    } else {
      const chunkSize = 20;
      let doneDays = 0;
      for (let i = 0; i < sortedDates.length; i += chunkSize) {
        const chunk = sortedDates.slice(i, i + chunkSize);
        const rows = await drivers.stocks.getMarketDailyRange(
          chunk[0],
          chunk[chunk.length - 1],
          dataEndDate,
        );
        const c = openMarketCache(paths.marketCacheFile);
        try {
          c.putMany(sourceKey, (rows ?? []).filter((r) => r && r.date <= dataEndDate));
        } finally {
          c.close();
        }
        doneDays += chunk.length;
        await new Promise<void>((resolve) => setImmediate(resolve));
        notifyProgress(onProgress, doneDays, sortedDates.length);
      }
    }

    // range 已覆盖完整区间；剩余日期代表确认无数据，直接写占位，不再逐日查询。
    const checkCache = openMarketCache(paths.marketCacheFile);
    try {
      const missing = checkCache.missingDates(sourceKey, sortedDates);
      if (missing.length > 0) checkCache.putMany(sourceKey, missing.map(nullMarketRow));
    } finally {
      checkCache.close();
    }
  }

  return getMarketPayload(drivers, '', planId, dataEndDate, dailyDates, { prewarm: false, paths });
}
