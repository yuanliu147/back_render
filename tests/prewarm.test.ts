import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { KBar, MarketDailyRow } from '../src/shared/types';
import { resolvePaths, type ResolvedPaths } from '../src/shared/paths';
import type { BoardsDriver, IndicesDriver, ResolvedDrivers, StocksDriver } from '../src/datasources/types';
import { openMarketCache } from '../src/market/cache';
import { defaultPrewarmScheduler } from '../src/market/prewarm';
import { getMarketPayload } from '../src/market/service';

interface FakeWorkerInstance extends EventEmitter {
  terminate: ReturnType<typeof vi.fn>;
  opts: { workerData: { datesChunks: string[][] } };
}

const fakeState = vi.hoisted(() => ({
  instances: [] as FakeWorkerInstance[],
  script: undefined as undefined | ((w: FakeWorkerInstance) => void),
}));

vi.mock('node:worker_threads', async () => {
  const { EventEmitter } = await import('node:events');
  class FakeWorker extends EventEmitter {
    terminate = vi.fn(() => Promise.resolve());
    constructor(_scriptPath: string, opts: unknown) {
      super();
      const self = this as unknown as FakeWorkerInstance;
      self.opts = opts as FakeWorkerInstance['opts'];
      fakeState.instances.push(self);
      if (fakeState.script) {
        const script = fakeState.script;
        queueMicrotask(() => script(self));
      }
    }
  }
  return {
    Worker: FakeWorker,
    isMainThread: true,
    workerData: undefined,
    parentPort: null,
  };
});

vi.mock('../src/shared/paths', async (importOriginal) => {
  const orig = await importOriginal<typeof import('../src/shared/paths')>();
  return {
    ...orig,
    // 单测注入假 Worker，无需 dist/prewarm-worker.js 真实存在
    resolveDistFile: () => path.join(os.tmpdir(), 'fake-dist', 'prewarm-worker.js'),
  };
});

const tmpDirs: string[] = [];

function makeTmpPaths(): ResolvedPaths {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'br-prewarm-test-'));
  tmpDirs.push(dir);
  return resolvePaths({ BACK_RENDER_HOME: dir });
}

afterEach(() => {
  fakeState.instances.length = 0;
  fakeState.script = undefined;
  vi.restoreAllMocks();
  while (tmpDirs.length > 0) {
    fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
  }
});

function fakeRow(date: string): MarketDailyRow {
  return { date, totalAmt: 9.8e11, mainAmt: 6.1e11, upCnt: 2500, downCnt: 2100, flatCnt: 200 };
}

function baseArgs(paths: ResolvedPaths, sourceKey: string) {
  return {
    stocksSpec: { type: 'baostock-sqlite', path: '/tmp/mock-baostock.db' },
    sourceKey,
    dates: ['2023-06-01', '2023-06-02', '2023-06-05', '2023-06-06'],
    dataEndDate: '2023-12-31',
    cacheDbPath: paths.marketCacheFile,
  };
}

describe('defaultPrewarmScheduler 无进展看门狗', () => {
  it('Worker 挂起（不发消息不退出）超过 watchdogMs 即 reject 超时错误、terminate 并关闭 wcache', async () => {
    const paths = makeTmpPaths();
    const args = baseArgs(paths, 'watchdog-hang-key');
    fakeState.script = undefined; // 永不发消息、永不 exit

    await expect(defaultPrewarmScheduler(args, { watchdogMs: 50 })).rejects.toThrow(/超时/);

    expect(fakeState.instances).toHaveLength(1);
    const w = fakeState.instances[0];
    expect(w.terminate).toHaveBeenCalledTimes(1);
    // settle 后所有事件监听已解绑
    expect(w.listenerCount('message')).toBe(0);
    expect(w.listenerCount('error')).toBe(0);
    expect(w.listenerCount('exit')).toBe(0);

    // wcache 已在 finally 关闭，可重新打开读写同一路径
    const c = openMarketCache(paths.marketCacheFile);
    c.putMany(args.sourceKey, [fakeRow(args.dates[0])]);
    expect(c.missingDates(args.sourceKey, args.dates)).toEqual(args.dates.slice(1));
    c.close();
  });

  it('收到有效 chunk 消息会重置看门狗：总耗时超过 watchdogMs 但持续有进展不被误杀，done 后正常完成', async () => {
    const paths = makeTmpPaths();
    const args = baseArgs(paths, 'watchdog-progress-key');
    fakeState.script = (w) => {
      const chunkDates = w.opts.workerData.datesChunks.flat();
      const timers = [
        setTimeout(() => w.emit('message', { type: 'chunk', rows: chunkDates.slice(0, 1).map(fakeRow) }), 25),
        setTimeout(() => w.emit('message', { type: 'chunk', rows: chunkDates.slice(1, 2).map(fakeRow) }), 50),
        setTimeout(() => w.emit('message', { type: 'chunk', rows: chunkDates.slice(2, 3).map(fakeRow) }), 75),
        setTimeout(() => w.emit('message', { type: 'chunk', rows: chunkDates.slice(3, 4).map(fakeRow) }), 100),
        setTimeout(() => w.emit('message', { type: 'done' }), 120),
      ];
      w.terminate.mockImplementation(() => {
        timers.forEach(clearTimeout);
        return Promise.resolve();
      });
    };

    // 每 25ms 一批 chunk，间隔远小于 70ms 看门狗；总耗时 ~120ms 大于 70ms
    await defaultPrewarmScheduler(args, { watchdogMs: 70 });

    expect(fakeState.instances).toHaveLength(1);
    expect(fakeState.instances[0].terminate).toHaveBeenCalledTimes(1);
    expect(fakeState.instances[0].listenerCount('message')).toBe(0);

    const c = openMarketCache(paths.marketCacheFile);
    expect(c.missingDates(args.sourceKey, args.dates)).toEqual([]);
    c.close();

    // settle 后再等超过一个看门狗周期，确认定时器已 clearTimeout 不会在后台误触发
    await new Promise((r) => setTimeout(r, 100));
    expect(fakeState.instances).toHaveLength(1);
  });

  it('Worker 返回空 rows 后 done 会补写 null 占位，再次读取 partial=false 且不再调度', async () => {
    const paths = makeTmpPaths();
    const args = baseArgs(paths, 'empty-worker-placeholder-key');
    fakeState.script = (w) => {
      w.emit('message', { type: 'chunk', rows: [] });
      w.emit('message', { type: 'done' });
    };
    await defaultPrewarmScheduler(args, { watchdogMs: 1000 });

    const cache = openMarketCache(paths.marketCacheFile);
    expect(cache.missingDates(args.sourceKey, args.dates)).toEqual([]);
    expect(cache.getMany(args.sourceKey, args.dates).get(args.dates[0])?.totalAmt).toBeNull();
    cache.close();

    const stocks: StocksDriver = {
      type: 'baostock-sqlite',
      sourceKey: args.sourceKey,
      getStockKline: async () => [],
      getMarketDailyOne: async () => null,
      getMarketDailyRange: async () => [],
      isFastFullRange: () => false,
    };
    const drivers: ResolvedDrivers = {
      stocks,
      indices: { type: 'baostock-sqlite', getIndexKline: async () => [] },
      boards: { type: 'ths-sqlite', getBoardKline: async () => null, lookupBoardMeta: () => null },
      dataSources: { stocks: args.stocksSpec },
      closeAll() {},
    };
    const scheduler = vi.fn(async () => {});
    const result = await getMarketPayload(drivers, '/tmp/run', 'main', args.dataEndDate, args.dates, {
      prewarm: true,
      paths,
      scheduler,
    });
    expect(result.partial).toBe(false);
    expect(result.totalAmt).toEqual(args.dates.map(() => null));
    expect(scheduler).not.toHaveBeenCalled();
  });

  it('getMarketPayload 后台预热超时后释放 pendingByKey（wcache 正常关闭），后续请求可重新触发并补齐', async () => {
    const paths = makeTmpPaths();
    const dates = ['2023-06-01', '2023-06-02', '2023-06-05'];
    const dataEndDate = '2023-12-31';
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    const stockBars: KBar[] = [];
    const stocks: StocksDriver = {
      type: 'baostock-sqlite',
      sourceKey: 'watchdog-pending-retry-key',
      getStockKline: async () => stockBars,
      getMarketDailyOne: async () => null,
      getMarketDailyRange: async () => [],
      isFastFullRange: () => false,
    };
    const indices: IndicesDriver = { type: 'baostock-sqlite', getIndexKline: async () => stockBars };
    const boards: BoardsDriver = {
      type: 'ths-sqlite',
      getBoardKline: async () => null,
      lookupBoardMeta: () => null,
    };
    const drivers: ResolvedDrivers = {
      stocks,
      indices,
      boards,
      dataSources: { stocks: { type: 'baostock-sqlite', path: '/tmp/mock.db' } },
      closeAll() {},
    };

    const scheduler = (sArgs: Parameters<typeof defaultPrewarmScheduler>[0]) =>
      defaultPrewarmScheduler(sArgs, { watchdogMs: 50 });

    // 第一次后台任务：Worker 挂起触发超时
    fakeState.script = undefined;
    const r1 = await getMarketPayload(drivers, '/tmp/run', 'main', dataEndDate, dates, {
      prewarm: true,
      paths,
      scheduler,
    });
    expect(r1.partial).toBe(true);
    expect(fakeState.instances).toHaveLength(1);

    await vi.waitFor(
      () => {
        const sawTimeout = errSpy.mock.calls.some(
          (c) => c[1] instanceof Error && /超时/.test((c[1] as Error).message),
        );
        expect(sawTimeout).toBe(true);
      },
      { timeout: 2000 },
    );
    expect(fakeState.instances[0].terminate).toHaveBeenCalledTimes(1);

    // 第二次后台任务：Worker 正常回传 chunk 与 done（证明 pendingByKey 已清理，会再次调用 scheduler）
    fakeState.script = (w) => {
      const t = setTimeout(() => {
        const allDates = w.opts.workerData.datesChunks.flat();
        w.emit('message', { type: 'chunk', rows: allDates.map(fakeRow) });
        w.emit('message', { type: 'done' });
      }, 10);
      w.terminate.mockImplementation(() => {
        clearTimeout(t);
        return Promise.resolve();
      });
    };

    await getMarketPayload(drivers, '/tmp/run', 'main', dataEndDate, dates, {
      prewarm: true,
      paths,
      scheduler,
    });
    await vi.waitFor(() => {
      expect(fakeState.instances.length).toBeGreaterThanOrEqual(2);
    });

    await vi.waitFor(
      async () => {
        const r = await getMarketPayload(drivers, '/tmp/run', 'main', dataEndDate, dates, {
          prewarm: false,
          paths,
          scheduler,
        });
        expect(r.partial).toBe(false);
        expect(r.totalAmt).toEqual([9800, 9800, 9800]);
      },
      { timeout: 2000 },
    );
    expect(fakeState.instances.length).toBe(2);
    expect(fakeState.instances[1].terminate).toHaveBeenCalledTimes(1);
  });
});
