import './types.js';
import { DatabaseSync } from 'node:sqlite';
import type { KBar, SourceSpec } from '../shared/types';
import { minDate, toNum, type BoardsDriver } from './types.js';

type Row = Record<string, unknown>;

interface BoardInternal {
  tid: string;
  name: string;
}

export class ThsBoardsDriver implements BoardsDriver {
  readonly type = 'ths-sqlite';
  private db: DatabaseSync;
  private metaCache = new Map<string, BoardInternal | null>();
  private closed = false;

  constructor(readonly path: string) {
    this.db = new DatabaseSync(path, { readOnly: true });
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

  private lookupInternal(code: string): BoardInternal | null {
    if (this.metaCache.has(code)) return this.metaCache.get(code) ?? null;
    const c = String(code ?? '').trim();
    let found: Row | undefined;
    if (c) {
      found = this.db
        .prepare("SELECT 标的ID AS tid, 名称 AS name FROM 标的维表 WHERE 代码 = ? AND 标的类别 IN ('行业指数','概念指数') LIMIT 1")
        .get(c) as Row | undefined;
      if (!found) {
        found = this.db
          .prepare('SELECT 标的ID AS tid, 名称 AS name FROM 标的维表 WHERE 标的ID = ? LIMIT 1')
          .get(`行业指数_${c}`) as Row | undefined;
      }
    }
    const val: BoardInternal | null =
      found && found.tid != null ? { tid: String(found.tid), name: String(found.name ?? c) } : null;
    this.metaCache.set(code, val);
    return val;
  }

  lookupBoardMeta(code: string): { code: string; name: string } | null {
    const m = this.lookupInternal(code);
    return m ? { code, name: m.name } : null;
  }

  async getBoardKline(
    boardCode: string,
    start: string,
    end: string,
    dataEndDate: string,
  ): Promise<{ name: string; bars: KBar[] } | null> {
    const m = this.lookupInternal(boardCode);
    if (!m) return null;
    const endCap = minDate(end, dataEndDate);
    if (endCap < start) return { name: m.name, bars: [] };
    const rows = this.db
      .prepare(
        `SELECT "时间" AS date, "开盘" AS open, "最高" AS high, "最低" AS low,
                "收盘" AS close, "成交量" AS volume, "成交额" AS amount, "换手率" AS turn
         FROM "日K线"
         WHERE "标的ID" = ? AND "复权方式" = ? AND "是否已收盘" = 1
           AND "时间" >= ? AND "时间" <= ?
         ORDER BY "时间" ASC`,
      )
      .all(m.tid, '不复权', start, endCap) as Row[];
    const bars: KBar[] = rows
      .map((r) => ({
        date: String(r.date).slice(0, 10),
        open: toNum(r.open),
        high: toNum(r.high),
        low: toNum(r.low),
        close: toNum(r.close),
        volume: toNum(r.volume),
        amount: toNum(r.amount),
        turn: toNum(r.turn),
      }))
      .filter((b) => b.date <= endCap && b.date <= dataEndDate);
    return { name: m.name, bars };
  }

  listSectorUniverse(): { code: string; name: string }[] {
    const rows = this.db
      .prepare("SELECT 代码 AS code, 名称 AS name FROM 标的维表 WHERE 标的类别 IN ('行业指数','概念指数') ORDER BY 代码 ASC")
      .all() as Row[];
    return rows.map((r) => ({ code: String(r.code), name: String(r.name ?? '') }));
  }
}

export function createThsBoardsDriver(spec: SourceSpec): ThsBoardsDriver {
  return new ThsBoardsDriver(spec.path);
}
