import fs from 'node:fs';
import type { KBar, MarketDailyRow } from '../shared/types';
import { normalizeCode6 } from '../shared/dateCode';
import { computeSourceKey, minDate, toNum, type StocksDriver } from './types.js';

interface PoolEntry {
  inst: any;
  conn: any;
  queue: Promise<unknown>;
  refs: number;
  closed: boolean;
}

/** DuckDB 实例/连接池：按 `${path}::${sourceKey}`（含文件 size/mtimeMs 指纹）复用单实例单连接 */
const pool = new Map<string, PoolEntry>();
const openingPool = new Map<string, Promise<PoolEntry>>();
const liveWrappers = new Set<DuckDbStocksDriver>();
let poolGeneration = 0;
const RETRY_DELAYS = [200, 500, 1000];

function isLockError(msg: string): boolean {
  return /lock|conflict|in use|held|being used|locked/i.test(msg);
}

async function openPoolEntry(path: string): Promise<PoolEntry> {
  if (!fs.existsSync(path)) {
    throw new Error(`DuckDB 数据源文件不存在：${path}，请在配置文件 dataSources 中修改路径或改回 baostock-sqlite`);
  }
  const pkg = '@duckdb/node-api';
  let mod: any;
  try {
    mod = await import(pkg);
  } catch {
    throw new Error('未安装可选依赖 @duckdb/node-api，请 pnpm add @duckdb/node-api 或把数据源改回 baostock-sqlite');
  }
  const DuckDBInstance = mod.DuckDBInstance ?? mod.default?.DuckDBInstance;
  if (!DuckDBInstance) {
    throw new Error('未安装可选依赖 @duckdb/node-api，请 pnpm add @duckdb/node-api 或把数据源改回 baostock-sqlite');
  }

  let lastErr: unknown;
  for (let attempt = 0; attempt <= RETRY_DELAYS.length; attempt++) {
    let inst: any;
    try {
      inst = await DuckDBInstance.create(path, { access_mode: 'READ_ONLY' });
      const conn = await inst.connect();
      return { inst, conn, queue: Promise.resolve(), refs: 0, closed: false };
    } catch (err) {
      lastErr = err;
      try {
        inst?.closeSync?.();
      } catch {
        // 忽略失败句柄清理异常
      }
      const msg = String((err as Error)?.message ?? err);
      if (!isLockError(msg)) {
        throw new Error(`只读打开 DuckDB 数据库失败（${path}）：${msg}`);
      }
      if (attempt < RETRY_DELAYS.length) {
        await new Promise((r) => setTimeout(r, RETRY_DELAYS[attempt]));
      }
    }
  }
  throw new Error(
    `DuckDB 正在被 hithink-finance 同步写入占用，请稍后重试，或在配置中切回 baostock-sqlite（${path}；原因：${String((lastErr as Error)?.message ?? lastErr)}）`,
  );
}

function closePoolEntry(entry: PoolEntry): void {
  if (entry.closed) return;
  entry.closed = true;
  const doCloseSync = () => {
    try {
      entry.conn.closeSync();
    } catch {
      // 忽略
    }
    try {
      entry.inst.closeSync();
    } catch {
      // 忽略
    }
  };
  // 等已入队查询全部 settle 后再关闭；closed 标记阻止后续查询入队
  entry.queue = entry.queue.then(doCloseSync, doCloseSync);
}

async function acquirePoolEntry(
  path: string,
): Promise<{ entry: PoolEntry; poolKey: string; sourceKey: string }> {
  if (!fs.existsSync(path)) {
    throw new Error(`DuckDB 数据源文件不存在：${path}，请在配置文件 dataSources 中修改路径或改回 baostock-sqlite`);
  }
  const sourceKey = computeSourceKey('duckdb', path);
  const poolKey = `${path}::${sourceKey}`;
  const cached = pool.get(poolKey);
  if (cached && !cached.closed) {
    cached.refs += 1;
    return { entry: cached, poolKey, sourceKey };
  }

  let pending = openingPool.get(poolKey);
  if (!pending) {
    const generation = poolGeneration;
    pending = openPoolEntry(path)
      .then((entry) => {
        if (generation !== poolGeneration) {
          closePoolEntry(entry);
          throw new Error('DuckDB 数据源连接已关闭');
        }
        pool.set(poolKey, entry);
        return entry;
      })
      .finally(() => {
        if (openingPool.get(poolKey) === pending) openingPool.delete(poolKey);
      });
    openingPool.set(poolKey, pending);
  }

  const entry = await pending;
  if (entry.closed || pool.get(poolKey) !== entry) {
    throw new Error('DuckDB 数据源连接已关闭');
  }
  entry.refs += 1;
  return { entry, poolKey, sourceKey };
}

/** 清空整个 DuckDB 连接池（worker 退出/停机兜底）：所有现存包装驱动标记关闭，连接随各自队列排空后关闭 */
export function closeAllDuckDbPools(): void {
  poolGeneration++;
  const wrappers = Array.from(liveWrappers);
  liveWrappers.clear();
  for (const w of wrappers) w.markPoolClosed();
  const entries = Array.from(pool.values());
  pool.clear();
  openingPool.clear();
  for (const entry of entries) closePoolEntry(entry);
}

/** 递归把 DuckDB 值转成纯 JS 值（BigInt -> Number，DuckDBDate -> 'YYYY-MM-DD'） */
export function toPlainValue(v: unknown): any {
  if (v == null) return v;
  if (typeof v === 'bigint') return Number(v);
  if (Array.isArray(v)) return v.map(toPlainValue);
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === 'object') {
    const ctorName = (v as object).constructor?.name ?? '';
    const days = (v as { days?: unknown }).days;
    if (ctorName.includes('DuckDBDate') || typeof days === 'number') {
      return new Date(Number(days) * 86400000).toISOString().slice(0, 10);
    }
    const out: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(v)) out[k] = toPlainValue(val);
    return out;
  }
  return v;
}

function runRows(entry: PoolEntry, sql: string, params: string[]): Promise<Record<string, unknown>[]> {
  if (entry.closed) return Promise.reject(new Error('DuckDB 数据源连接已关闭'));
  const run = async () => {
    const res = await entry.conn.run(sql, params);
    const raw = await res.getRowObjects();
    return toPlainValue(raw) as Record<string, unknown>[];
  };
  // Promise 链互斥串行执行；前一条失败不阻塞后续查询
  const p = entry.queue.then(run, run);
  entry.queue = p.then(() => undefined, () => undefined);
  return p;
}

const STOCK_KLINE_SQL = `
SELECT CAST(date AS VARCHAR) AS date, open, high, low, close,
       COALESCE(prev_close, lag_c) AS preclose, volume, amount
FROM (
  SELECT thscode, date, open, high, low, close, prev_close, volume, amount,
         LAG(close) OVER (PARTITION BY thscode ORDER BY date) AS lag_c
  FROM v_daily
  WHERE thscode = ? AND date <= CAST(? AS DATE)
)
WHERE date >= CAST(? AS DATE) AND date <= CAST(? AS DATE)
ORDER BY date ASC
`;

const MARKET_ONE_SQL = `
WITH px AS (
  SELECT v.thscode, v.date, v.close, v.amount,
         COALESCE(v.prev_close, LAG(v.close) OVER (PARTITION BY v.thscode ORDER BY v.date)) AS pc
  FROM v_daily v WHERE v.date <= CAST(? AS DATE)
)
SELECT CAST(date AS VARCHAR) AS date, SUM(amount) AS totalAmt,
  SUM(CASE WHEN substr(thscode,1,2) IN ('60','00') THEN amount ELSE 0 END) AS mainAmt,
  SUM(CASE WHEN pc > 0 AND close > pc THEN 1 ELSE 0 END) AS upCnt,
  SUM(CASE WHEN pc > 0 AND close < pc THEN 1 ELSE 0 END) AS downCnt,
  SUM(CASE WHEN pc > 0 AND close = pc THEN 1 ELSE 0 END) AS flatCnt
FROM px WHERE date = CAST(? AS DATE) GROUP BY date
`;

const MARKET_RANGE_SQL = `
WITH prev_day AS (SELECT MAX(date) AS d FROM v_daily WHERE date < CAST(? AS DATE)),
px AS (
  SELECT v.thscode, v.date, v.close, v.amount,
         COALESCE(v.prev_close, LAG(v.close) OVER (PARTITION BY v.thscode ORDER BY v.date)) AS pc
  FROM v_daily v
  WHERE v.date >= COALESCE((SELECT d FROM prev_day), DATE '1900-01-01') AND v.date <= CAST(? AS DATE)
)
SELECT CAST(date AS VARCHAR) AS date, SUM(amount) AS totalAmt,
  SUM(CASE WHEN substr(thscode,1,2) IN ('60','00') THEN amount ELSE 0 END) AS mainAmt,
  SUM(CASE WHEN pc > 0 AND close > pc THEN 1 ELSE 0 END) AS upCnt,
  SUM(CASE WHEN pc > 0 AND close < pc THEN 1 ELSE 0 END) AS downCnt,
  SUM(CASE WHEN pc > 0 AND close = pc THEN 1 ELSE 0 END) AS flatCnt
FROM px WHERE date >= CAST(? AS DATE) AND date <= CAST(? AS DATE)
GROUP BY date ORDER BY date ASC
`;

export class DuckDbStocksDriver implements StocksDriver {
  readonly type = 'duckdb';
  readonly sourceKey: string;
  private closed = false;

  constructor(
    readonly path: string,
    private readonly poolKey: string,
    sourceKey: string,
    private readonly entry: PoolEntry,
  ) {
    this.sourceKey = sourceKey;
    liveWrappers.add(this);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    liveWrappers.delete(this);
    const entry = this.entry;
    entry.refs -= 1;
    if (entry.refs > 0) return;
    if (pool.get(this.poolKey) === entry) pool.delete(this.poolKey);
    closePoolEntry(entry);
  }

  /** 仅供 closeAllDuckDbPools 清场时标记，不再重复递减引用 */
  markPoolClosed(): void {
    this.closed = true;
  }

  private assertOpen(): void {
    if (this.closed || this.entry.closed) {
      throw new Error('DuckDB 数据源连接已关闭');
    }
  }

  isFastFullRange(): boolean {
    return true;
  }

  async getStockKline(code6: string, start: string, end: string, dataEndDate: string): Promise<KBar[]> {
    this.assertOpen();
    const endCap = minDate(end, dataEndDate);
    if (endCap < start) return [];
    const c6 = normalizeCode6(code6);
    const thscode = c6.startsWith('6') ? `${c6}.SH` : `${c6}.SZ`;
    const rows = await runRows(this.entry, STOCK_KLINE_SQL, [thscode, endCap, start, endCap]);
    return rows
      .map((r) => ({
        date: String(r.date),
        open: toNum(r.open),
        high: toNum(r.high),
        low: toNum(r.low),
        close: toNum(r.close),
        preclose: toNum(r.preclose),
        volume: toNum(r.volume),
        amount: toNum(r.amount),
      }))
      .filter((b) => b.date <= endCap && b.date <= dataEndDate);
  }

  async getMarketDailyOne(date: string, dataEndDate: string): Promise<MarketDailyRow | null> {
    this.assertOpen();
    if (date > dataEndDate) return null;
    const rows = await runRows(this.entry, MARKET_ONE_SQL, [date, date]);
    const r = rows.find((x) => x.date != null && String(x.date) === date);
    if (!r || r.totalAmt == null) return null;
    return {
      date: String(r.date),
      totalAmt: toNum(r.totalAmt),
      mainAmt: toNum(r.mainAmt),
      upCnt: toNum(r.upCnt),
      downCnt: toNum(r.downCnt),
      flatCnt: toNum(r.flatCnt),
    };
  }

  async getMarketDailyRange(start: string, end: string, dataEndDate: string): Promise<MarketDailyRow[]> {
    this.assertOpen();
    const endCap = minDate(end, dataEndDate);
    if (endCap < start) return [];
    const rows = await runRows(this.entry, MARKET_RANGE_SQL, [start, endCap, start, endCap]);
    return rows
      .filter((r) => r.date != null)
      .map((r) => ({
        date: String(r.date),
        totalAmt: toNum(r.totalAmt),
        mainAmt: toNum(r.mainAmt),
        upCnt: toNum(r.upCnt),
        downCnt: toNum(r.downCnt),
        flatCnt: toNum(r.flatCnt),
      }))
      .filter((r) => r.date >= start && r.date <= endCap && r.date <= dataEndDate);
  }
}

export async function createDuckDbStocksDriver(path: string): Promise<DuckDbStocksDriver> {
  const { entry, poolKey, sourceKey } = await acquirePoolEntry(path);
  return new DuckDbStocksDriver(path, poolKey, sourceKey, entry);
}
