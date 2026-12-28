import { Worker } from 'node:worker_threads';
import type { MarketDailyRow, SourceSpec } from '../shared/types';
import { resolveDistFile } from '../shared/paths';
import { nullMarketRow, openMarketCache } from './cache';

export type PrewarmScheduler = (args: {
  stocksSpec: SourceSpec;
  sourceKey: string;
  dates: string[];
  dataEndDate: string;
  cacheDbPath: string;
}) => Promise<void>;

export const PREWARM_CHUNK_SIZE = 20;
export const PREWARM_WATCHDOG_MS = 120_000;

/** 将待预热日期按每 chunkSize 个切分为连续小块（供 worker 分段 getMarketDailyRange 渐进回传） */
export function chunkDates(dates: string[], chunkSize: number = PREWARM_CHUNK_SIZE): string[][] {
  const out: string[][] = [];
  const size = chunkSize > 0 ? chunkSize : PREWARM_CHUNK_SIZE;
  for (let i = 0; i < dates.length; i += size) {
    out.push(dates.slice(i, i + size));
  }
  return out;
}

/**
 * 生产默认预热调度：主进程只持有自己的缓存写句柄 wcache，行情查询全部放到 Worker 线程执行，
 * 收到 chunk 立即写库供前端轮询渐进读取，done/error/非 0 退出后 terminate 并 settle，finally 关闭 wcache。
 */
export const defaultPrewarmScheduler = async (
  args: {
    stocksSpec: SourceSpec;
    sourceKey: string;
    dates: string[];
    dataEndDate: string;
    cacheDbPath: string;
  },
  opts?: { watchdogMs?: number },
): Promise<void> => {
  const wcache = openMarketCache(args.cacheDbPath);
  try {
    const datesChunks = chunkDates(args.dates, PREWARM_CHUNK_SIZE);
    if (datesChunks.length === 0) return;

    const watchdogMs = opts?.watchdogMs ?? PREWARM_WATCHDOG_MS;
    const workerPath = resolveDistFile('prewarm-worker.js');
    await new Promise<void>((resolve, reject) => {
      const worker = new Worker(workerPath, {
        workerData: {
          stocksSpec: args.stocksSpec,
          datesChunks,
          dataEndDate: args.dataEndDate,
        },
        // 子线程 node:sqlite 的 ExperimentalWarning 会转发到主线程，直接在 Worker 源头关闭警告输出
        execArgv: ['--no-warnings'],
      });
      let settled = false;
      let watchdog: ReturnType<typeof setTimeout> | undefined;

      const clearWatchdog = () => {
        if (watchdog !== undefined) {
          clearTimeout(watchdog);
          watchdog = undefined;
        }
      };
      const detach = () => {
        clearWatchdog();
        worker.off('message', onMessage);
        worker.off('error', onError);
        worker.off('exit', onExit);
      };
      const succeed = () => {
        if (settled) return;
        settled = true;
        detach();
        void worker.terminate().then(
          () => resolve(),
          () => resolve(),
        );
      };
      const fail = (err: unknown) => {
        if (settled) return;
        settled = true;
        detach();
        const e = err instanceof Error ? err : new Error(String(err));
        void worker.terminate().then(
          () => reject(e),
          () => reject(e),
        );
      };
      const resetWatchdog = () => {
        if (settled) return;
        clearWatchdog();
        watchdog = setTimeout(() => {
          fail(
            new Error(
              watchdogMs === PREWARM_WATCHDOG_MS
                ? '市场宽度预热超时（120 秒无进展），已终止后台预热进程'
                : `市场宽度预热超时（${watchdogMs}ms 无进展），已终止后台预热进程`,
            ),
          );
        }, watchdogMs);
        watchdog.unref?.();
      };

      function onMessage(msg: { type?: string; rows?: MarketDailyRow[]; message?: string }) {
        try {
          if (msg && msg.type === 'chunk' && Array.isArray(msg.rows)) {
            wcache.putMany(args.sourceKey, msg.rows);
            resetWatchdog();
          } else if (msg && msg.type === 'done') {
            succeed();
          } else if (msg && msg.type === 'error') {
            fail(new Error('市场宽度预热 worker 报错：' + (msg.message || '未知错误')));
          } else if (msg) {
            resetWatchdog();
          }
        } catch (err) {
          fail(err);
        }
      }
      function onError(err: Error) {
        fail(new Error('市场宽度预热 worker 异常：' + (err?.message || String(err))));
      }
      function onExit(code: number) {
        if (settled) return;
        if (code !== 0) fail(new Error('市场宽度预热 worker 异常退出（退出码 ' + code + '）'));
        else fail(new Error('市场宽度预热 worker 未返回完成消息即退出'));
      }

      worker.on('message', onMessage);
      worker.on('error', onError);
      worker.on('exit', onExit);
      resetWatchdog();
    });
    const missing = wcache.missingDates(args.sourceKey, args.dates);
    if (missing.length > 0) wcache.putMany(args.sourceKey, missing.map(nullMarketRow));
  } finally {
    wcache.close();
  }
};
