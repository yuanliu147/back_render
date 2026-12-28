// 与 datasources/types.ts 一致：移除默认 warning 监听，屏蔽 node:sqlite ExperimentalWarning
process.removeAllListeners('warning');

import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { MarketDailyRow } from '../shared/types';

export interface MarketCache {
  getMany(sourceKey: string, dates: string[]): Map<string, MarketDailyRow>;
  putMany(sourceKey: string, rows: MarketDailyRow[]): void;
  /** 返回在 market_daily 表中无记录行的日期（与行内字段是否为 null 无关） */
  missingDates(sourceKey: string, dates: string[]): string[];
  close(): void;
}

type RawRow = {
  date: string;
  total_amt: number | null;
  main_amt: number | null;
  up_cnt: number | null;
  down_cnt: number | null;
  flat_cnt: number | null;
};

function numOrNull(v: unknown): number | null {
  return v === null || v === undefined ? null : Number(v);
}

export function nullMarketRow(date: string): MarketDailyRow {
  return { date, totalAmt: null, mainAmt: null, upCnt: null, downCnt: null, flatCnt: null };
}

export function openMarketCache(dbPath: string): MarketCache {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA busy_timeout = 5000;');
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec(
    'CREATE TABLE IF NOT EXISTS market_daily(' +
      'source_key TEXT, date TEXT, total_amt REAL, main_amt REAL, up_cnt INTEGER, down_cnt INTEGER, flat_cnt INTEGER, ' +
      'PRIMARY KEY(source_key, date)) WITHOUT ROWID',
  );

  const getStmt = db.prepare(
    'SELECT date, total_amt, main_amt, up_cnt, down_cnt, flat_cnt FROM market_daily WHERE source_key = ? AND date = ?',
  );
  const hasStmt = db.prepare('SELECT 1 AS x FROM market_daily WHERE source_key = ? AND date = ?');
  const insStmt = db.prepare(
    'INSERT OR REPLACE INTO market_daily(source_key, date, total_amt, main_amt, up_cnt, down_cnt, flat_cnt) VALUES (?, ?, ?, ?, ?, ?, ?)',
  );

  let closed = false;

  return {
    getMany(sourceKey: string, dates: string[]): Map<string, MarketDailyRow> {
      const out = new Map<string, MarketDailyRow>();
      for (const d of dates) {
        if (out.has(d)) continue;
        const r = getStmt.get(sourceKey, d) as RawRow | undefined;
        if (!r) continue;
        out.set(d, {
          date: String(r.date),
          totalAmt: numOrNull(r.total_amt),
          mainAmt: numOrNull(r.main_amt),
          upCnt: numOrNull(r.up_cnt),
          downCnt: numOrNull(r.down_cnt),
          flatCnt: numOrNull(r.flat_cnt),
        });
      }
      return out;
    },

    putMany(sourceKey: string, rows: MarketDailyRow[]): void {
      if (rows.length === 0) return;
      db.exec('BEGIN');
      try {
        for (const r of rows) {
          insStmt.run(
            sourceKey,
            r.date,
            r.totalAmt ?? null,
            r.mainAmt ?? null,
            r.upCnt ?? null,
            r.downCnt ?? null,
            r.flatCnt ?? null,
          );
        }
        db.exec('COMMIT');
      } catch (err) {
        try {
          db.exec('ROLLBACK');
        } catch {
          // 回滚失败忽略，抛原始异常
        }
        throw err;
      }
    },

    missingDates(sourceKey: string, dates: string[]): string[] {
      const missing: string[] = [];
      for (const d of dates) {
        if (hasStmt.get(sourceKey, d) === undefined) missing.push(d);
      }
      return missing;
    },

    close(): void {
      if (closed) return;
      closed = true;
      db.close();
    },
  };
}
