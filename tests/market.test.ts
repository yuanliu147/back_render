import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { KBar, MarketDailyRow, SourceSpec } from '../src/shared/types';
import { resolvePaths, type ResolvedPaths } from '../src/shared/paths';
import { addDays } from '../src/shared/dateCode';
import type {
  BoardsDriver,
  IndicesDriver,
  ResolvedDrivers,
  StocksDriver,
} from '../src/datasources/types';
import { openMarketCache } from '../src/market/cache';
import { defaultPrewarmScheduler, chunkDates, type PrewarmScheduler } from '../src/market/prewarm';
import { getMarketPayload } from '../src/market/service';

const tmpDirs: string[] = [];

function makeTmpPaths(): ResolvedPaths {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'br-market-test-'));
  tmpDirs.push(dir);
  return resolvePaths({ BACK_RENDER_HOME: dir });
}

afterEach(() => {
  vi.restoreAllMocks();
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function tradingDays(start: string, count: number): string[] {
  const out: string[] = [];
  let cur = start;
  while (out.length < count) {
    const dow = new Date(cur + 'T00:00:00Z').getUTCDay();
    if (dow !== 0 && dow !== 6) out.push(cur);
    cur = addDays(cur, 1);
  }
  return out;
}

function fakeRow(date: string, overrides: Partial<MarketDailyRow> = {}): MarketDailyRow {
  return {
    date,
    totalAmt: 9.8e11,
    mainAmt: 6.1e11,
    upCnt: 2500,
    downCnt: 2100,
    flatCnt: 200,
    ...overrides,
  };
}

interface MockOpts {
  sourceKey?: string;
  type?: string;
  isFast?: boolean;
  getStockKline?: StocksDriver['getStockKline'];
  getMarketDailyOne?: StocksDriver['getMarketDailyOne'];
  getMarketDailyRange?: StocksDriver['getMarketDailyRange'];
  getIndexKline?: IndicesDriver['getIndexKline'];
}

function makeDrivers(o: MockOpts = {}): ResolvedDrivers {
  const stocksType = o.type ?? 'baostock-sqlite';
  const stocks: StocksDriver = {
    type: stocksType,
    sourceKey: o.sourceKey ?? 'mock-src-default',
    getStockKline: vi.fn(o.getStockKline ?? (async () => [])),
    getMarketDailyOne: vi.fn(o.getMarketDailyOne ?? (async () => null)),
    getMarketDailyRange: vi.fn(o.getMarketDailyRange ?? (async () => [])),
    isFastFullRange: () => o.isFast ?? false,
  };
  const indices: IndicesDriver = {
    type: 'baostock-sqlite',
    getIndexKline: vi.fn(o.getIndexKline ?? (async () => [])),
  };
  const boards: BoardsDriver = {
    type: 'ths-sqlite',
    getBoardKline: vi.fn(async () => null),
    lookupBoardMeta: () => null,
  };
  return {
    stocks,
    indices,
    boards,
    dataSources: {
      stocks: { type: stocksType, path: '/tmp/mock-stocks.db' } as SourceSpec,
      indices: { type: 'baostock-sqlite', path: '/tmp/mock-indices.db' } as SourceSpec,
      boards: { type: 'ths-sqlite', path: '/tmp/mock-boards.db' } as SourceSpec,
    },
    closeAll() {},
  };
}

describe('openMarketCache', () => {
  it('分块纯函数 chunkDates 每 20 天一块且 defaultPrewarmScheduler 为函数', () => {
    const dates = Array.from({ length: 45 }, (_, i) => `2023-01-${String(i + 1).padStart(2, '0')}`);
    // 45 个元素按 20 切分为 20/20/5，且保持顺序
    const chunks = chunkDates(dates, 20);
    expect(chunks.map((c) => c.length)).toEqual([20, 20, 5]);
    expect(chunks.flat()).toEqual(dates);
    expect(chunkDates([], 20)).toEqual([]);
    expect(chunkDates(dates)).toHaveLength(3);
    expect(typeof defaultPrewarmScheduler).toBe('function');
  });

  it('按 sourceKey 隔离读写、missingDates 只看行是否存在、close 幂等且重开持久化', () => {
    const paths = makeTmpPaths();
    expect(fs.existsSync(paths.marketCacheFile)).toBe(false);
    const dates = ['2023-01-03', '2023-01-04', '2023-01-05'];

    const c = openMarketCache(paths.marketCacheFile);
    c.putMany('src-A', [fakeRow('2023-01-03', { totalAmt: null }), fakeRow('2023-01-04', { totalAmt: 1.5e11 })]);
    // src-A 两天都有记录行（即使其中一天 totalAmt 为 null）
    expect(c.missingDates('src-A', dates)).toEqual(['2023-01-05']);
    const gotA = c.getMany('src-A', dates);
    expect(gotA.size).toBe(2);
    expect(gotA.get('2023-01-03')?.totalAmt).toBeNull();
    expect(gotA.get('2023-01-03')?.flatCnt).toBe(200);
    expect(gotA.get('2023-01-04')?.totalAmt).toBe(1.5e11);

    // src-B 完全读不到 src-A 的行
    expect(c.missingDates('src-B', dates)).toEqual(dates);
    expect(c.getMany('src-B', dates).size).toBe(0);

    c.close();
    expect(() => c.close()).not.toThrow();

    const c2 = openMarketCache(paths.marketCacheFile);
    expect(c2.missingDates('src-A', dates)).toEqual(['2023-01-05']);
    expect(c2.getMany('src-A', ['2023-01-04']).get('2023-01-04')?.totalAmt).toBe(1.5e11);
    c2.close();
  });
});

describe('getMarketPayload', () => {
  it('dailyDates 为空时立即返回全空数组且 partial 为 false，不查指数也不开缓存', async () => {
    const paths = makeTmpPaths();
    const drivers = makeDrivers();
    const r = await getMarketPayload(drivers, '/tmp/run', 'main', '2023-12-31', [], { paths });
    expect(r.dates).toEqual([]);
    expect(r.hs300Close).toEqual([]);
    expect(r.hs300Pct).toEqual([]);
    expect(r.shIndexClose).toEqual([]);
    expect(r.shIndexPct).toEqual([]);
    expect(r.totalAmt).toEqual([]);
    expect(r.mainAmt).toEqual([]);
    expect(r.upCnt).toEqual([]);
    expect(r.downCnt).toEqual([]);
    expect(r.partial).toBe(false);
    expect(drivers.indices.getIndexKline).not.toHaveBeenCalled();
    expect(fs.existsSync(paths.marketCacheFile)).toBe(false);
  });

  it('指数序列按 indexAtOrBefore 对齐到 dailyDates，pct 规则与预热起点 -320 正确', async () => {
    const paths = makeTmpPaths();
    const dataEndDate = '2023-03-08';
    const dailyDates = ['2023-03-01', '2023-03-03', '2023-03-06', '2023-03-07', '2023-03-08'];
    const mkBar = (date: string, close: number, preclose: number | null): KBar => ({
      date,
      open: close,
      high: close,
      low: close,
      close,
      preclose,
      volume: 1,
      amount: 1,
    });
    const hs300Bars = [
      mkBar('2023-03-02', 100, 0),
      mkBar('2023-03-06', 110, null),
      mkBar('2023-03-08', 121, 110),
    ];
    const shBars = [
      mkBar('2023-03-06', 3000, 3000),
      mkBar('2023-03-08', 3030, 3000),
    ];
    const getIndexKline = vi.fn(async (code: string) => (code === 'sh.000300' ? hs300Bars : shBars));
    const drivers = makeDrivers({
      type: 'duckdb',
      isFast: true,
      getIndexKline,
      getMarketDailyRange: async (start, end) =>
        dailyDates.filter((d) => d >= start && d <= end).map((d) => fakeRow(d)),
    });

    const r = await getMarketPayload(drivers, '/tmp/run', 'main', dataEndDate, dailyDates, { paths });
    expect(r.dates).toBe(dailyDates);
    expect(r.partial).toBe(false);
    expect(getIndexKline).toHaveBeenCalledWith('sh.000300', addDays(dailyDates[0], -320), dataEndDate, dataEndDate);
    expect(getIndexKline).toHaveBeenCalledWith('sh.000001', addDays(dailyDates[0], -320), dataEndDate, dataEndDate);

    expect(r.hs300Close).toEqual([null, 100, 110, 110, 121]);
    expect(r.hs300Pct[0]).toBeNull();
    expect(r.hs300Pct[1]).toBeNull(); // preclose=0 且无前一根有效 close
    expect(r.hs300Pct[2]).toBeCloseTo(110 / 100 - 1, 12); // preclose=null 回退前一根有效 close 100
    expect(r.hs300Pct[3]).toBeCloseTo(110 / 100 - 1, 12);
    expect(r.hs300Pct[4]).toBeCloseTo(121 / 110 - 1, 12);

    expect(r.shIndexClose).toEqual([null, null, 3000, 3000, 3030]);
    expect(r.shIndexPct[2]).toBe(0);
    expect(r.shIndexPct[4]).toBeCloseTo(0.01, 12);

    expect(r.totalAmt).toEqual(dailyDates.map(() => 9800));
    expect(r.mainAmt).toEqual(dailyDates.map(() => 6100));
    expect(r.upCnt).toEqual(dailyDates.map(() => 2500));
    expect(r.downCnt).toEqual(dailyDates.map(() => 2100));
  });

  it('baostock 慢路径：priorityDate 只同步补 1 天（转亿元）、deferred 控制 partial、scheduler 按 sourceKey 去重', async () => {
    const paths = makeTmpPaths();
    const dailyDates = tradingDays('2023-11-01', 30);
    const dataEndDate = '2023-12-31';

    const oneSpy = vi.fn(async (date: string) => fakeRow(date));
    const rangeSpy = vi.fn(async () => {
      throw new Error('慢路径不应同步调用 getMarketDailyRange');
    });
    const drivers = makeDrivers({
      sourceKey: 'mock-slow-1',
      type: 'baostock-sqlite',
      isFast: false,
      getMarketDailyOne: oneSpy,
      getMarketDailyRange: rangeSpy,
    });

    let release!: () => void;
    const gatePromise = new Promise<void>((resolve) => {
      release = resolve;
    });

    const mockScheduler = vi.fn(async (args: Parameters<PrewarmScheduler>[0]) => {
      await gatePromise;
      const c = openMarketCache(args.cacheDbPath);
      try {
        c.putMany(args.sourceKey, args.dates.map((d) => fakeRow(d)));
      } finally {
        c.close();
      }
    });

    const r1 = await getMarketPayload(drivers, '/tmp/run', 'main', dataEndDate, dailyDates, {
      prewarm: true,
      priorityDate: dailyDates[10],
      paths,
      scheduler: mockScheduler,
    });
    expect(r1.partial).toBe(true);
    expect(r1.dates).toEqual(dailyDates);
    expect(r1.totalAmt).toHaveLength(dailyDates.length);
    expect(r1.totalAmt[10]).toBe(9800);
    expect(r1.mainAmt[10]).toBe(6100);
    expect(r1.upCnt[10]).toBe(2500);
    expect(r1.downCnt[10]).toBe(2100);
    expect(oneSpy).toHaveBeenCalledTimes(1);
    expect(oneSpy).toHaveBeenCalledWith(dailyDates[10], dataEndDate);
    expect(rangeSpy).not.toHaveBeenCalled();
    expect(mockScheduler).toHaveBeenCalledTimes(1);
    expect(mockScheduler.mock.calls[0][0].sourceKey).toBe('mock-slow-1');
    expect(mockScheduler.mock.calls[0][0].cacheDbPath).toBe(paths.marketCacheFile);
    expect(mockScheduler.mock.calls[0][0].dataEndDate).toBe(dataEndDate);

    // 不 release 再调第二次：仍在 pendingByKey 中，不重复触发 scheduler
    const r2 = await getMarketPayload(drivers, '/tmp/run', 'main', dataEndDate, dailyDates, {
      prewarm: true,
      priorityDate: dailyDates[10],
      paths,
      scheduler: mockScheduler,
    });
    expect(r2.partial).toBe(true);
    expect(mockScheduler).toHaveBeenCalledTimes(1);
    expect(oneSpy).toHaveBeenCalledTimes(1); // dailyDates[10] 已缓存，不再同步查

    release();
    await vi.waitFor(
      async () => {
        const r = await getMarketPayload(drivers, '/tmp/run', 'main', dataEndDate, dailyDates, {
          prewarm: false,
          paths,
          scheduler: mockScheduler,
        });
        expect(r.partial).toBe(false);
        expect(r.totalAmt.every((v) => v === 9800)).toBe(true);
      },
      { timeout: 3000 },
    );
  });

  it('priorityDate 确认无数据时写 null 占位行，不再 partial 轮询或重复单日查询', async () => {
    const paths = makeTmpPaths();
    const dailyDates = ['2023-06-04'];
    const oneSpy = vi.fn(async () => null);
    const scheduler = vi.fn(async () => {});
    const drivers = makeDrivers({ sourceKey: 'priority-null-placeholder', isFast: false, getMarketDailyOne: oneSpy });

    const first = await getMarketPayload(drivers, '/tmp/run', 'main', '2023-12-31', dailyDates, {
      prewarm: true,
      priorityDate: dailyDates[0],
      paths,
      scheduler,
    });
    expect(first.partial).toBe(false);
    expect(first.totalAmt).toEqual([null]);
    expect(first.mainAmt).toEqual([null]);
    expect(oneSpy).toHaveBeenCalledTimes(1);
    expect(scheduler).not.toHaveBeenCalled();

    const second = await getMarketPayload(drivers, '/tmp/run', 'main', '2023-12-31', dailyDates, {
      prewarm: true,
      priorityDate: dailyDates[0],
      paths,
      scheduler,
    });
    expect(second.partial).toBe(false);
    expect(second.totalAmt).toEqual([null]);
    expect(oneSpy).toHaveBeenCalledTimes(1);
    expect(scheduler).not.toHaveBeenCalled();
  });

  it('partial 按缓存行是否存在判断：某行 totalAmt 为 null 仍返回 partial: false', async () => {
    const paths = makeTmpPaths();
    const dailyDates = tradingDays('2023-11-01', 20);
    const dataEndDate = '2023-12-31';
    const nullDate = dailyDates[5];

    const scheduler: PrewarmScheduler = async (args) => {
      const c = openMarketCache(args.cacheDbPath);
      try {
        c.putMany(
          args.sourceKey,
          args.dates.map((d) => fakeRow(d, d === nullDate ? { totalAmt: null } : {})),
        );
      } finally {
        c.close();
      }
    };

    const drivers = makeDrivers({ sourceKey: 'mock-null-amt-source', type: 'baostock-sqlite', isFast: false });
    const r1 = await getMarketPayload(drivers, '/tmp/run', 'main', dataEndDate, dailyDates, {
      prewarm: true,
      paths,
      scheduler,
    });
    expect(r1.partial).toBe(true);

    await vi.waitFor(
      async () => {
        const r = await getMarketPayload(drivers, '/tmp/run', 'main', dataEndDate, dailyDates, {
          prewarm: true,
          paths,
          scheduler,
        });
        expect(r.partial).toBe(false);
      },
      { timeout: 3000 },
    );

    // 稳定后再次读取依然 partial === false（不会无限轮询），且 null 天为 null、其余天数读回缓存值
    const stable = await getMarketPayload(drivers, '/tmp/run', 'main', dataEndDate, dailyDates, {
      prewarm: true,
      paths,
      scheduler,
    });
    expect(stable.partial).toBe(false);
    expect(stable.totalAmt[5]).toBeNull();
    for (let i = 0; i < dailyDates.length; i++) {
      if (i !== 5) expect(stable.totalAmt[i]).toBe(9800);
    }
  });

  it('不同 sourceKey 在同一缓存文件中互不串用', async () => {
    const paths = makeTmpPaths();
    const dailyDates = ['2023-01-03', '2023-01-04', '2023-01-05'];
    const c = openMarketCache(paths.marketCacheFile);
    c.putMany('src-A', dailyDates.map((d) => fakeRow(d, { totalAmt: 2e11 })));
    c.close();

    const driversB = makeDrivers({
      sourceKey: 'src-B',
      isFast: false,
      getMarketDailyOne: async (d) => null,
    });
    const schedulerB = vi.fn(async (_args: Parameters<PrewarmScheduler>[0]) => {});
    const r = await getMarketPayload(driversB, '/tmp/run', 'main', '2023-12-31', dailyDates, {
      prewarm: true,
      paths,
      scheduler: schedulerB,
    });
    expect(r.partial).toBe(true);
    expect(r.totalAmt).toEqual([null, null, null]);
    expect(schedulerB).toHaveBeenCalledTimes(1);
    expect(schedulerB.mock.calls[0][0].sourceKey).toBe('src-B');
  });

  it('DuckDB 快路径：首次全段查写缓存，后续同 sourceKey 优先读缓存且不再查驱动、partial 恒 false', async () => {
    const paths = makeTmpPaths();
    const dailyDates = tradingDays('2023-02-01', 15);
    const dataEndDate = '2023-12-31';
    const rangeSpy = vi.fn(async (start: string, end: string) =>
      dailyDates.filter((d) => d >= start && d <= end).map((d) => fakeRow(d, { totalAmt: 1.23e11 })),
    );
    const scheduler = vi.fn(async () => {});

    const d1 = makeDrivers({ sourceKey: 'duck-key-1', type: 'duckdb', isFast: true, getMarketDailyRange: rangeSpy });
    const r1 = await getMarketPayload(d1, '/tmp/run', 'main', dataEndDate, dailyDates, { paths, scheduler });
    expect(r1.partial).toBe(false);
    expect(r1.totalAmt).toEqual(dailyDates.map(() => 1230));
    expect(rangeSpy).toHaveBeenCalledTimes(1);
    expect(rangeSpy).toHaveBeenCalledWith(dailyDates[0], dataEndDate, dataEndDate);
    expect(scheduler).not.toHaveBeenCalled();

    const rangeSpy2 = vi.fn(async () => {
      throw new Error('不应再查询 getMarketDailyRange');
    });
    const d2 = makeDrivers({ sourceKey: 'duck-key-1', type: 'duckdb', isFast: true, getMarketDailyRange: rangeSpy2 });
    const r2 = await getMarketPayload(d2, '/tmp/run', 'main', dataEndDate, dailyDates, { paths, scheduler });
    expect(r2.partial).toBe(false);
    expect(r2.totalAmt).toEqual(dailyDates.map(() => 1230));
    expect(rangeSpy2).not.toHaveBeenCalled();
    expect(scheduler).not.toHaveBeenCalled();
  });

  it('priorityDate 超过 dataEndDate 或已缓存时不查 getMarketDailyOne；prewarm 为 false 时不触发 scheduler', async () => {
    const paths = makeTmpPaths();
    const dailyDates = ['2023-05-04', '2023-05-05', '2023-05-08'];
    const oneSpy = vi.fn(async (date: string) => fakeRow(date));
    const scheduler = vi.fn(async () => {});
    const drivers = makeDrivers({ sourceKey: 'prio-check-key', isFast: false, getMarketDailyOne: oneSpy });

    const r1 = await getMarketPayload(drivers, '/tmp/run', 'main', '2023-05-08', dailyDates, {
      prewarm: false,
      priorityDate: '2023-05-09',
      paths,
      scheduler,
    });
    expect(r1.partial).toBe(true);
    expect(oneSpy).not.toHaveBeenCalled();
    expect(scheduler).not.toHaveBeenCalled();

    // 预写全部行后即使 priorityDate 合法且缓存命中也不查 One
    const c = openMarketCache(paths.marketCacheFile);
    c.putMany('prio-check-key', dailyDates.map((d) => fakeRow(d)));
    c.close();
    const r2 = await getMarketPayload(drivers, '/tmp/run', 'main', '2023-05-08', dailyDates, {
      prewarm: true,
      priorityDate: dailyDates[0],
      paths,
      scheduler,
    });
    expect(r2.partial).toBe(false);
    expect(oneSpy).not.toHaveBeenCalled();
    expect(scheduler).not.toHaveBeenCalled();
  });

  it('后台 scheduler 失败被捕获记录并清理 pendingByKey，后续请求可重新触发且不产生未处理 rejection', async () => {
    const paths = makeTmpPaths();
    const dailyDates = ['2023-06-01', '2023-06-02'];
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    let attempt = 0;
    const scheduler = vi.fn(async (args: Parameters<PrewarmScheduler>[0]) => {
      attempt++;
      if (attempt === 1) throw new Error('模拟后台预热失败');
      const c = openMarketCache(args.cacheDbPath);
      try {
        c.putMany(args.sourceKey, args.dates.map((d) => fakeRow(d)));
      } finally {
        c.close();
      }
    });
    const drivers = makeDrivers({ sourceKey: 'retry-after-fail-key', isFast: false });

    const r1 = await getMarketPayload(drivers, '/tmp/run', 'main', '2023-12-31', dailyDates, {
      prewarm: true,
      paths,
      scheduler,
    });
    expect(r1.partial).toBe(true);
    await vi.waitFor(() => {
      expect(errSpy).toHaveBeenCalled();
    });

    await vi.waitFor(
      async () => {
        const r = await getMarketPayload(drivers, '/tmp/run', 'main', '2023-12-31', dailyDates, {
          prewarm: true,
          paths,
          scheduler,
        });
        expect(r.partial).toBe(false);
      },
      { timeout: 3000 },
    );
    expect(scheduler).toHaveBeenCalledTimes(2);
  });
});
