import { positionsAtDate, candidatesAtDate } from '../shared/snapshots';
import { normalizeDate } from '../shared/dateCode';
import type {
  AssetKind,
  CandidateItem,
  CandidateSnapshot,
  PositionItem,
  PositionSnapshot,
  Trade,
} from '../shared/types';
import {
  CANDIDATE_ITEM_FIELDS,
  POSITION_ITEM_FIELDS,
  cleanFactors,
  cleanStr,
  inferAssetType,
  normalizeSecurityCode,
  toNum,
} from './fields';

export { positionsAtDate, candidatesAtDate };

/** 递归排序对象键后稳定序列化（undefined 键忽略），用于无损业务签名 */
function stableStringify(value: unknown): string {
  if (value === null || value === undefined) return String(value);
  if (typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`).join(',')}}`;
}

function uniqueSortedDates(dailyDates: string[]): string[] {
  return Array.from(new Set((dailyDates ?? []).filter((d) => typeof d === 'string'))).sort();
}

function toAssetType(t: unknown): AssetKind | undefined {
  return t === 'board' || t === 'stock' ? t : undefined;
}

/** 只保留 PositionItem 白名单字段（排除 close/pnlPct），业务字段原值无损保留 */
function toStoredPositionItem(raw: any): PositionItem {
  const code = raw?.code;
  const codeStr = typeof code === 'string' ? code : String(code ?? '');
  const type = toAssetType(raw?.type) ?? inferAssetType(raw ?? {}, codeStr);
  const out: Record<string, unknown> = { type, code: raw?.code ?? codeStr };
  for (const k of POSITION_ITEM_FIELDS) {
    if (k === 'type' || k === 'code') continue;
    const v = raw?.[k];
    if (v === undefined) continue;
    if (k === 'factors') {
      const f = cleanFactors(v);
      if (f !== undefined) out.factors = f;
    } else if (typeof v === 'number' && !Number.isFinite(v)) {
      out[k] = null;
    } else {
      out[k] = v;
    }
  }
  return out as unknown as PositionItem;
}

function toStoredCandidateItem(raw: any): CandidateItem {
  const code = raw?.code;
  const codeStr = typeof code === 'string' ? code : String(code ?? '');
  const type = toAssetType(raw?.type) ?? inferAssetType(raw ?? {}, codeStr);
  const out: Record<string, unknown> = { type, code: raw?.code ?? codeStr };
  for (const k of CANDIDATE_ITEM_FIELDS) {
    if (k === 'type' || k === 'code') continue;
    const v = raw?.[k];
    if (v === undefined) continue;
    if (k === 'factors') {
      const f = cleanFactors(v);
      if (f !== undefined) out.factors = f;
    } else if (typeof v === 'number' && !Number.isFinite(v)) {
      out[k] = null;
    } else {
      out[k] = v;
    }
  }
  return out as unknown as CandidateItem;
}

/** 当日列表内按 (type, code) 去重（保留最后一条）并按 type:code 升序排序 */
function dedupeAndSortByCode<T extends { type?: string; code: unknown }>(items: T[]): T[] {
  const byKey = new Map<string, T>();
  for (const it of items) {
    byKey.set(`${it.type ?? 'stock'}:${String(it.code)}`, it);
  }
  return Array.from(byKey.entries())
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([, v]) => v);
}

function rowDate(r: any): string | null {
  if (r?.date == null) return null;
  return normalizeDate(r.date) ?? String(r.date);
}

/**
 * 把输入展开为 dailyDates 每天的完整列表：
 * - {date, items} 快照对象：未给快照的日子沿用最近上一快照，早于首个快照日为空仓（spec §4.2.2 规则 1）；
 * - 带 date 的逐行明细（一行一只股/一条候选）：按 date 分组即为该日完整列表，某天无该股明细则当日不持有该股。
 */
function expandToDailyLists(
  dailyDates: string[],
  input: any[] | undefined,
  stripItem: (raw: any) => any,
): { dates: string[]; dailyItems: any[][] } {
  const dates = uniqueSortedDates(dailyDates);
  if (!input || input.length === 0 || dates.length === 0) return { dates, dailyItems: dates.map(() => []) };

  const hasSnapshotObjects = input.some((el) => el && Array.isArray(el.items));
  const dailyItems: any[][] = [];

  if (hasSnapshotObjects) {
    const snapByDate = new Map<string, any[]>();
    const flatByDate = new Map<string, any[]>();
    for (const el of input) {
      const d = rowDate(el);
      if (!d) continue;
      if (el && Array.isArray(el.items)) {
        snapByDate.set(d, el.items.map(stripItem));
      } else {
        const arr = flatByDate.get(d) ?? [];
        arr.push(stripItem(el));
        flatByDate.set(d, arr);
      }
    }
    const snapDates = Array.from(snapByDate.keys()).sort();
    let idx = -1;
    for (const d of dates) {
      while (idx + 1 < snapDates.length && snapDates[idx + 1] <= d) idx++;
      const base = idx >= 0 ? snapByDate.get(snapDates[idx]) ?? [] : [];
      const extra = flatByDate.get(d);
      dailyItems.push(dedupeAndSortByCode(extra ? [...base, ...extra] : [...base]));
    }
  } else {
    const flatByDate = new Map<string, any[]>();
    for (const el of input) {
      const d = rowDate(el);
      if (!d) continue;
      const arr = flatByDate.get(d) ?? [];
      arr.push(stripItem(el));
      flatByDate.set(d, arr);
    }
    for (const d of dates) {
      dailyItems.push(dedupeAndSortByCode(flatByDate.get(d) ?? []));
    }
  }
  return { dates, dailyItems };
}

function compressLists<T extends { date: string; items: any[] }>(
  dates: string[],
  dailyItems: any[][],
  wrap: (date: string, items: any[]) => T,
): T[] {
  if (dates.length === 0) return [];
  // 全周期均为空列表时不产生冗余空快照（二分还原在任何日期都得 []，完全等价）
  if (dailyItems.every((list) => list.length === 0)) return [];
  const out: T[] = [];
  let prevSig: string | null = null;
  for (let i = 0; i < dates.length; i++) {
    const sig = stableStringify(dailyItems[i]);
    if (i === 0 || sig !== prevSig) {
      out.push(wrap(dates[i], dailyItems[i]));
      prevSig = sig;
    }
  }
  return out;
}

function stripToFields(obj: any, fields: readonly string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of fields) {
    if (obj && obj[k] !== undefined) out[k] = obj[k];
  }
  return out;
}

/**
 * 持仓稀疏压缩：先展开成按 dailyDates 对齐的每日完整持仓，再按
 * {type, code, name, shares, weight, costPrice, statusNote, sectorCode, sectorName, factors} 签名压稀疏。
 * 落盘项绝不含 close/pnlPct。
 */
export function compressPositions(
  dailyDates: string[],
  inputPositions: any[] | undefined,
): PositionSnapshot[] {
  const { dates, dailyItems } = expandToDailyLists(
    dailyDates,
    inputPositions,
    (raw) => toStoredPositionItem(raw),
  );
  return compressLists(dates, dailyItems, (date, items) => ({
    date,
    items: items as PositionItem[],
  }));
}

/** 候选稀疏压缩：签名含 {type, code, name, score, rank, factors} */
export function compressCandidates(
  dailyDates: string[],
  inputCandidates: any[] | undefined,
): CandidateSnapshot[] {
  const { dates, dailyItems } = expandToDailyLists(
    dailyDates,
    inputCandidates,
    (raw) => stripToFields(raw, CANDIDATE_ITEM_FIELDS),
  );
  const storedLists = dailyItems.map((list) => list.map(toStoredCandidateItem));
  return compressLists(dates, storedLists, (date, items) => ({
    date,
    items: items as CandidateItem[],
  }));
}

interface PosState {
  type: AssetKind;
  code: string;
  name?: string;
  shares: number;
  unknownShares: boolean;
  openCount: number;
  costPrice: number | null;
  sectorCode?: string;
  sectorName?: string;
}

interface DayDelta {
  deltaShares: number;
  hasNullShares: boolean;
  openCountDelta: number;
  buyPrice?: number | null;
  name?: string;
  sectorCode?: string;
  sectorName?: string;
}

/**
 * 从 trades 用事件差分法反推每日收盘持仓（与 dailyDates 等长、顺序对应）。
 * 持仓口径（spec §4.2.2）：buyDate <= d 且 (sellDate 为空或 d < sellDate) 当日收盘持有。
 * costPrice 规则：取最近一笔买入成交价 buyPrice（无买入价时沿用前值或 null），确定性无歧义。
 * 同一 (date, type, code) 的所有增减量先合并再应用到前一日股数上，保证 (type, code) 绝不重复、股数不为负。
 */
export function deriveDailyPositions(
  dailyDates: string[],
  trades: Trade[],
): { dailyItems: PositionItem[][]; warnings: string[] } {
  const warnings: string[] = [];
  const warnSet = new Set<string>();
  const pushWarn = (msg: string) => {
    if (!warnSet.has(msg)) {
      warnSet.add(msg);
      warnings.push(msg);
    }
  };

  // 每日 -> (type:code -> 聚合变动)
  const eventsByDate = new Map<string, Map<string, DayDelta>>();
  const getDayMap = (date: string) => {
    let m = eventsByDate.get(date);
    if (!m) {
      m = new Map();
      eventsByDate.set(date, m);
    }
    return m;
  };

  for (const t of trades ?? []) {
    if (!t) continue;
    const code = normalizeSecurityCode(t.code);
    if (!code) continue;
    const type = toAssetType(t.type) ?? inferAssetType(t, code);
    const key = `${type}:${code}`;
    const s = toNum(t.shares);
    const bp = toNum(t.buyPrice);
    const name = cleanStr(t.name);
    const sectorCode = cleanStr(t.sectorCode);
    const sectorName = cleanStr(t.sectorName);

    const buyDate = t.buyDate ? normalizeDate(t.buyDate) ?? String(t.buyDate) : null;
    const sellDate = t.sellDate ? normalizeDate(t.sellDate) ?? String(t.sellDate) : null;

    if (buyDate) {
      const m = getDayMap(buyDate);
      const agg = m.get(key) ?? { deltaShares: 0, hasNullShares: false, openCountDelta: 0 };
      if (s == null) agg.hasNullShares = true;
      else agg.deltaShares += s;
      agg.openCountDelta += 1;
      if (bp != null) agg.buyPrice = bp;
      if (name !== undefined) agg.name = name;
      if (sectorCode !== undefined) agg.sectorCode = sectorCode;
      if (sectorName !== undefined) agg.sectorName = sectorName;
      m.set(key, agg);
    }
    if (sellDate) {
      const m = getDayMap(sellDate);
      const agg = m.get(key) ?? { deltaShares: 0, hasNullShares: false, openCountDelta: 0 };
      if (s == null) agg.hasNullShares = true;
      else agg.deltaShares -= s;
      agg.openCountDelta -= 1;
      m.set(key, agg);
    }
  }

  const eventDates = Array.from(eventsByDate.keys()).sort();
  const sortedAxis = uniqueSortedDates(dailyDates);
  const state = new Map<string, PosState>();
  const byDateResult = new Map<string, PositionItem[]>();
  let eIdx = 0;

  for (const d of sortedAxis) {
    while (eIdx < eventDates.length && eventDates[eIdx] <= d) {
      const deltas = eventsByDate.get(eventDates[eIdx])!;
      for (const [key, agg] of deltas) {
        const [typeStr, codeStr] = [key.slice(0, key.indexOf(':')) as AssetKind, key.slice(key.indexOf(':') + 1)];
        const cur: PosState = state.get(key) ?? {
          type: typeStr,
          code: codeStr,
          shares: 0,
          unknownShares: false,
          openCount: 0,
          costPrice: null,
        };
        const nextShares = cur.shares + agg.deltaShares;
        if (nextShares < 0) {
          pushWarn(`持仓推导出现负股数已夹紧为 0（${d} ${typeStr}:${codeStr}）`);
          cur.shares = 0;
        } else {
          cur.shares = nextShares;
        }
        cur.unknownShares = cur.unknownShares || agg.hasNullShares;
        cur.openCount += agg.openCountDelta;
        if (agg.buyPrice != null) cur.costPrice = agg.buyPrice;
        if (agg.name !== undefined) cur.name = agg.name;
        if (agg.sectorCode !== undefined) cur.sectorCode = agg.sectorCode;
        if (agg.sectorName !== undefined) cur.sectorName = agg.sectorName;
        if (cur.openCount <= 0) {
          state.delete(key);
          cur.openCount = 0;
        } else {
          state.set(key, cur);
        }
      }
      eIdx++;
    }

    const items: PositionItem[] = [];
    const sortedKeys = Array.from(state.keys()).sort();
    for (const k of sortedKeys) {
      const cur = state.get(k)!;
      const item: PositionItem = {
        type: cur.type,
        code: cur.code,
        shares: cur.unknownShares ? null : Math.max(0, cur.shares),
        costPrice: cur.costPrice,
      };
      if (cur.name !== undefined) item.name = cur.name;
      if (cur.sectorCode !== undefined) item.sectorCode = cur.sectorCode;
      if (cur.sectorName !== undefined) item.sectorName = cur.sectorName;
      items.push(item);
    }
    byDateResult.set(d, items);
  }

  return {
    dailyItems: (dailyDates ?? []).map((d) => byDateResult.get(d) ?? []),
    warnings,
  };
}
