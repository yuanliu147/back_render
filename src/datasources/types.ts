// 在后续模块 import 'node:sqlite' 前移除默认 warning 监听，屏蔽 ExperimentalWarning 保持 stderr 干净
process.removeAllListeners('warning');

import fs from 'node:fs';
import { createHash } from 'node:crypto';
import type { DataSourcesMap, KBar, MarketDailyRow } from '../shared/types';

export type { MarketDailyRow };

export interface StocksDriver {
  type: string;
  sourceKey: string; // type + path + 文件 size/mtime 的哈希（用于缓存隔离）
  getStockKline(code6: string, start: string, end: string, dataEndDate: string): Promise<KBar[]>;
  /** 可选：从行情库股票基础表查询个股中文简称（不支持该表的驱动可不实现） */
  lookupStockName?(code6: string): string | undefined;
  getMarketDailyOne(date: string, dataEndDate: string): Promise<MarketDailyRow | null>;
  /** 返回的 totalAmt/mainAmt 为原始单位「元」（由 market/service.ts 统一除 1e8 转亿元），upCnt 等为家数 */
  getMarketDailyRange(start: string, end: string, dataEndDate: string): Promise<MarketDailyRow[]>;
  isFastFullRange(): boolean; // duckdb 为 true，baostock-sqlite 为 false
}

export interface IndicesDriver {
  type: string;
  /** indexCode 如 'sh.000300'（也兼容 '000300' 自动补前缀） */
  getIndexKline(indexCode: string, start: string, end: string, dataEndDate: string): Promise<KBar[]>;
}

export interface BoardsDriver {
  type: string;
  getBoardKline(boardCode: string, start: string, end: string, dataEndDate: string): Promise<{ name: string; bars: KBar[] } | null>;
  lookupBoardMeta(code: string): { code: string; name: string } | null;
  listSectorUniverse?(): { code: string; name: string }[];
}

export interface ResolvedDrivers {
  stocks: StocksDriver;
  indices: IndicesDriver;
  boards: BoardsDriver;
  dataSources: DataSourcesMap;
  closeAll(): void;
}

/** 数值字段转 JS number，null/undefined/非有限值转 null */
export function toNum(v: unknown): number | null {
  if (v == null) return null;
  const n = typeof v === 'bigint' ? Number(v) : Number(v);
  return Number.isFinite(n) ? n : null;
}

export function minDate(a: string, b: string): string {
  return a <= b ? a : b;
}

/** sourceKey：sha1(type|path|size|mtimeMs) 前 16 位 hex，用于缓存隔离 */
export function computeSourceKey(type: string, path: string): string {
  const st = fs.statSync(path);
  return createHash('sha1').update(`${type}|${path}|${st.size}|${st.mtimeMs}`).digest('hex').slice(0, 16);
}
