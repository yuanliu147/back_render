process.removeAllListeners('warning');

import { isMainThread, parentPort, workerData } from 'node:worker_threads';
import type { SourceSpec } from '../shared/types';
import { closeAllDrivers, createStocksDriverBySpec } from '../datasources/factory';

interface PrewarmWorkerData {
  stocksSpec: SourceSpec;
  datesChunks: string[][];
  dataEndDate: string;
}

// 仅在 Worker 线程内执行；驱动句柄只属于本 Worker，结束时统一 closeAllDrivers 关闭
if (!isMainThread && workerData) {
  const data = workerData as PrewarmWorkerData;
  void (async () => {
    try {
      const stocks = await createStocksDriverBySpec(data.stocksSpec);
      try {
        for (const chunk of data.datesChunks) {
          if (!chunk || chunk.length === 0) continue;
          const rows = await stocks.getMarketDailyRange(
            chunk[0],
            chunk[chunk.length - 1],
            data.dataEndDate,
          );
          parentPort!.postMessage({ type: 'chunk', rows });
        }
      } finally {
        closeAllDrivers();
      }
      parentPort!.postMessage({ type: 'done' });
    } catch (err) {
      try {
        closeAllDrivers();
      } catch {
        // 兜底关闭失败忽略
      }
      process.exitCode = 1;
      parentPort?.postMessage({
        type: 'error',
        message: err instanceof Error ? err.message : String(err),
      });
    }
  })();
}
