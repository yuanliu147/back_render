import './types.js';
import { DatabaseSync } from 'node:sqlite';
import type { KBar, MarketDailyRow, SourceSpec } from '../shared/types';
import { normalizeCode6 } from '../shared/dateCode';
import { computeSourceKey, minDate, toNum, type IndicesDriver, type StocksDriver } from './types.js';

type Row = Record<string, unknown>;

function rowToKBar(r: Row): KBar {
  return {
    date: String(r.date),
    open: toNum(r.open),
    high: toNum(r.high),
    low: toNum(r.low),
    close: toNum(r.close),
    preclose: toNum(r.preclose),
    volume: toNum(r.volume),
    amount: toNum(r.amount),
    turn: r.turn === undefined ? undefined : toNum(r.turn),
  };
}

function rowToMarket(date: string, r: Row): MarketDailyRow {
  return {
    date,
    totalAmt: toNum(r.totalAmt),
    mainAmt: toNum(r.mainAmt),
    upCnt: toNum(r.upCnt),
    downCnt: toNum(r.downCnt),
    flatCnt: toNum(r.flatCnt),
  };
}

const WIDTH_SUMS = `
  SUM(amount) AS totalAmt,
  SUM(CASE WHEN substr(code, 4, 2) IN ('60','00') THEN amount ELSE 0 END) AS mainAmt,
  SUM(CASE WHEN preclose IS NOT NULL AND preclose > 0 AND close > preclose THEN 1 ELSE 0 END) AS upCnt,
  SUM(CASE WHEN preclose IS NOT NULL AND preclose > 0 AND close < preclose THEN 1 ELSE 0 END) AS downCnt,
  SUM(CASE WHEN preclose IS NOT NULL AND preclose > 0 AND close = preclose THEN 1 ELSE 0 END) AS flatCnt
`;

/** baostock 驱动：同一 DatabaseSync 句柄同时支持 stocks 与 indices 查询，供工厂按 type:path 复用 */
export class BaostockDriver implements StocksDriver, IndicesDriver {
  readonly type = 'baostock-sqlite';
  readonly sourceKey: string;
  private db: DatabaseSync;
  private closed = false;

  constructor(readonly path: string) {
    this.db = new DatabaseSync(path, { readOnly: true });
    this.sourceKey = computeSourceKey(this.type, path);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    try {
      this.db.close();
    } catch {
      // 已关闭时忽略
    }
  }

  isFastFullRange(): boolean {
    return false;
  }

  async getStockKline(code6: string, start: string, end: string, dataEndDate: string): Promise<KBar[]> {
    const endCap = minDate(end, dataEndDate);
    if (endCap < start) return [];
    const c6 = normalizeCode6(code6);
    const code = (c6.startsWith('6') ? 'sh.' : 'sz.') + c6;
    const rows = this.db
      .prepare(
        `SELECT date, open, high, low, close, preclose, volume, amount, turn
         FROM stock_kline_d INDEXED BY sqlite_autoindex_stock_kline_d_1
         WHERE code = ? AND adjustflag = 3 AND date >= ? AND date <= ?
         ORDER BY date ASC`,
      )
      .all(code, start, endCap) as Row[];
    return rows.map(rowToKBar).filter((b) => b.date <= endCap && b.date <= dataEndDate);
  }

  lookupStockName(code6: string): string | undefined {
    if (this.closed) return undefined;
    const c6 = normalizeCode6(code6);
    if (c6.length !== 6) return undefined;
    const code = (c6.startsWith('6') ? 'sh.' : 'sz.') + c6;
    try {
      const r = this.db
        .prepare('SELECT code_name FROM stock_basic WHERE code = ? AND type = 1')
        .get(code) as { code_name?: unknown } | undefined;
      return typeof r?.code_name === 'string' && r.code_name.trim() !== '' ? r.code_name.trim() : undefined;
    } catch {
      // 外部库缺 stock_basic 表或查询异常时静默跳过名称补齐
      return undefined;
    }
  }

  async getMarketDailyOne(date: string, dataEndDate: string): Promise<MarketDailyRow | null> {
    if (date > dataEndDate) return null;
    const r = this.db
      .prepare(
        `SELECT COUNT(*) AS rowCnt, ${WIDTH_SUMS}
         FROM stock_kline_d
         WHERE adjustflag = 3 AND date = ?`,
      )
      .get(date) as Row | undefined;
    if (!r || toNum(r.rowCnt) === 0 || r.totalAmt == null) return null;
    return rowToMarket(date, r);
  }

  async getMarketDailyRange(start: string, end: string, dataEndDate: string): Promise<MarketDailyRow[]> {
    const endCap = minDate(end, dataEndDate);
    if (endCap < start) return [];
    const rows = this.db
      .prepare(
        `SELECT date AS date, ${WIDTH_SUMS}
         FROM stock_kline_d
         WHERE adjustflag = 3 AND date >= ? AND date <= ?
         GROUP BY date ORDER BY date ASC`,
      )
      .all(start, endCap) as Row[];
    return rows
      .map((r) => rowToMarket(String(r.date), r))
      .filter((r) => r.date <= endCap && r.date <= dataEndDate);
  }

  async getIndexKline(indexCode: string, start: string, end: string, dataEndDate: string): Promise<KBar[]> {
    const endCap = minDate(end, dataEndDate);
    if (endCap < start) return [];
    const raw = indexCode.trim();
    const code = raw.includes('.')
      ? raw.toLowerCase()
      : (normalizeCode6(raw).startsWith('399') ? 'sz.' : 'sh.') + normalizeCode6(raw);
    const rows = this.db
      .prepare(
        `SELECT date, open, high, low, close, preclose, volume, amount
         FROM index_kline_d
         WHERE code = ? AND date >= ? AND date <= ?
         ORDER BY date ASC`,
      )
      .all(code, start, endCap) as Row[];
    return rows.map(rowToKBar).filter((b) => b.date <= endCap && b.date <= dataEndDate);
  }
}

export function createBaostockDriver(spec: SourceSpec): BaostockDriver {
  return new BaostockDriver(spec.path);
}
