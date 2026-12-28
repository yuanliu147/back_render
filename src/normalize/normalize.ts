import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { normalizeDate, isBoardCode } from '../shared/dateCode';
import type {
  AssetKind,
  CandidateItem,
  CandidateSnapshot,
  DailyRow,
  DataSourcesMap,
  EventSide,
  Manifest,
  MetricItem,
  PlanMeta,
  PositionItem,
  PositionSnapshot,
  ReplayEvent,
  Trade,
} from '../shared/types';
import {
  applyColMap,
  cleanFactors,
  cleanStr,
  hasExplicitAssetType,
  inferAssetType,
  mapRowFields,
  normalizeSecurityCode,
  toNum,
} from './fields';
import {
  compressCandidates,
  compressPositions,
  deriveDailyPositions,
  positionsAtDate,
} from './positions';

export { compressCandidates, compressPositions, deriveDailyPositions, positionsAtDate };

export interface NormalizeOptions {
  runId?: string;
  planId?: string;
  planLabel?: string;
  title?: string;
  initCash?: number;
  dataEndDate?: string;
  dataSources?: DataSourcesMap;
  colMap?: Record<string, string>;
  runDir?: string;
}

export interface NormalizedBundle {
  manifest: Manifest;
  files: Record<string, unknown>;
  warnings: string[];
  startDate: string;
  endDate: string;
}

interface PlanBucket {
  id: string;
  label?: string;
  metrics?: MetricItem[];
  badges?: string[];
  notes?: string[];
  dailyRaw: any[];
  explicitPositions?: any[];
  explicitEvents?: any[];
  explicitCandidates?: any[];
  embeddedPositions: any[];
  embeddedEvents: any[];
  embeddedCandidates: any[];
  hasEmbeddedPositions: boolean;
  hasEmbeddedEvents: boolean;
  hasEmbeddedCandidates: boolean;
  tradesRaw: any[];
}

interface ParsedDailyPoint {
  date: string;
  equity?: number | null; // 原始金额 equity 数值
  nav?: number | null; // 原始 nav 数值
  hasNavField: boolean;
  hasEquityField: boolean;
  cash?: number | null;
  mktValue?: number | null;
  posRatio?: number | null;
  dayReturn?: number | null;
}

function toStringId(v: unknown): string | undefined {
  if (v == null) return undefined;
  const s = String(v).trim();
  return s === '' ? undefined : s;
}

function rowPlanId(r: any): string | undefined {
  if (!r || typeof r !== 'object') return undefined;
  return toStringId(r.plan ?? r.planId ?? r.plan_id);
}

function cleanMetricArray(v: unknown): MetricItem[] | undefined {
  if (!Array.isArray(v)) return undefined;
  return v
    .filter((m) => m && typeof m === 'object' && m.label != null)
    .map((m) => {
      const item: MetricItem = { label: String(m.label), value: m.value == null ? '' : String(m.value) };
      if (m.tone === 'up' || m.tone === 'down' || m.tone === 'neutral') item.tone = m.tone;
      if (m.hint != null) item.hint = String(m.hint);
      return item;
    });
}

function stringArrayOrUndefined(v: unknown): string[] | undefined {
  if (!Array.isArray(v)) return undefined;
  return v.filter((x) => x != null).map((x) => String(x));
}

function toTopLevelNavRows(raw: any): any[] {
  const nav = raw.nav;
  if (!Array.isArray(nav)) return [];
  if (nav.length === 0 || typeof nav[0] !== 'number') return nav;
  if (!Array.isArray(raw.dates)) return [];
  return nav.map((v, i) => ({ date: raw.dates[i], nav: v }));
}

function applyMeta(b: PlanBucket, meta: any): void {
  if (!meta || typeof meta !== 'object') return;
  if (meta.label != null) b.label = String(meta.label);
  const metrics = cleanMetricArray(meta.metrics);
  if (metrics) b.metrics = metrics;
  const badges = stringArrayOrUndefined(meta.badges);
  if (badges) b.badges = badges;
  const notes = stringArrayOrUndefined(meta.notes);
  if (notes) b.notes = notes;
}

function collectPlanBuckets(raw: Record<string, any>, opts: NormalizeOptions, colMap?: Record<string, string>): {
  buckets: PlanBucket[];
  defaultPlanId: string;
} {
  const map = new Map<string, PlanBucket>();
  const getBucket = (id: string, meta?: any): PlanBucket => {
    let b = map.get(id);
    if (!b) {
      b = {
        id,
        dailyRaw: [],
        embeddedPositions: [],
        embeddedEvents: [],
        embeddedCandidates: [],
        hasEmbeddedPositions: false,
        hasEmbeddedEvents: false,
        hasEmbeddedCandidates: false,
        tradesRaw: [],
      };
      map.set(id, b);
    }
    if (meta) applyMeta(b, meta);
    return b;
  };

  if (Array.isArray(raw.plans)) {
    for (const p of raw.plans) {
      const pid = toStringId(p?.id);
      if (pid) getBucket(pid, p);
    }
  }

  const explicitDefaultPlan = toStringId(
    opts.planId ?? (opts as any).plan ?? raw.planId ?? raw.plan ?? raw.defaultPlan,
  );
  const defaultPlanId = explicitDefaultPlan ?? 'main';

  const hasByPlan = raw.byPlan && typeof raw.byPlan === 'object' && !Array.isArray(raw.byPlan)
    && Object.keys(raw.byPlan).length > 0;

  const pushDailyRows = (
    rows: any[],
    optsIn: { forcedPlanId?: string; byRowPlan: boolean; allowDefault: boolean },
  ) => {
    for (const r of rows) {
      if (!r || typeof r !== 'object' || Array.isArray(r)) continue;
      const pid = optsIn.forcedPlanId
        ?? (optsIn.byRowPlan ? rowPlanId(r) : undefined)
        ?? (optsIn.allowDefault ? defaultPlanId : undefined);
      if (!pid) continue;
      const b = getBucket(pid);
      b.dailyRaw.push(r);

      const hasPos = Array.isArray(r.positions);
      const hasEv = Array.isArray(r.events);
      const hasTop = Array.isArray(r.top_ind);
      if (!hasPos && !hasEv && !hasTop) continue;

      const rawDateVal = mapRowFields(r, 'daily', colMap).date;
      const d = normalizeDate(rawDateVal);
      if (hasPos) {
        b.hasEmbeddedPositions = true;
        for (const p of r.positions) {
          if (p && typeof p === 'object') {
            b.embeddedPositions.push({ ...p, date: p.date ?? d ?? rawDateVal });
          }
        }
      }
      if (hasEv) {
        b.hasEmbeddedEvents = true;
        for (const e of r.events) {
          if (e && typeof e === 'object') {
            b.embeddedEvents.push({ ...e, date: e.date ?? d ?? rawDateVal });
          }
        }
      }
      if (hasTop) {
        b.hasEmbeddedCandidates = true;
        for (const t of r.top_ind) {
          if (!t || typeof t !== 'object') continue;
          const cand: Record<string, any> = {
            ...t,
            date: d ?? rawDateVal,
            type: t.type ?? 'board',
            code: t.ind_code ?? t.board_code ?? t.code,
            name: t.ind_name ?? t.board_name ?? t.name,
          };
          b.embeddedCandidates.push(cand);
        }
      }
    }
  };

  if (hasByPlan) {
    for (const [pidRaw, pdataRaw] of Object.entries(raw.byPlan)) {
      const pid = toStringId(pidRaw);
      if (!pid) continue;
      const pdata = (pdataRaw ?? {}) as Record<string, any>;
      const b = getBucket(pid, pdata);
      const dailyRows = Array.isArray(pdata.daily)
        ? pdata.daily
        : toTopLevelNavRows(pdata);
      pushDailyRows(dailyRows, { forcedPlanId: pid, byRowPlan: false, allowDefault: false });
      if (Array.isArray(pdata.trades)) b.tradesRaw.push(...pdata.trades);
      if (pdata.positions !== undefined && Array.isArray(pdata.positions)) b.explicitPositions = pdata.positions;
      if (pdata.events !== undefined && Array.isArray(pdata.events)) b.explicitEvents = pdata.events;
      if (pdata.candidates !== undefined && Array.isArray(pdata.candidates)) b.explicitCandidates = pdata.candidates;
    }
  } else {
    const dailyRows = Array.isArray(raw.daily) ? raw.daily : toTopLevelNavRows(raw);
    pushDailyRows(dailyRows, { byRowPlan: true, allowDefault: true });

    const pushFlatArray = (arr: any[], kind: 'positions' | 'trades' | 'events' | 'candidates') => {
      if (!Array.isArray(arr)) return;
      if (arr.length === 0 && kind !== 'trades') {
        // 空数组只附着到已存在的桶，绝不凭空创建无 daily 数据的默认方案
        const b = map.get(defaultPlanId);
        if (!b) return;
        if (kind === 'positions' && b.explicitPositions === undefined) b.explicitPositions = [];
        if (kind === 'events' && b.explicitEvents === undefined) b.explicitEvents = [];
        if (kind === 'candidates' && b.explicitCandidates === undefined) b.explicitCandidates = [];
        return;
      }
      for (const item of arr) {
        const pid = rowPlanId(item) ?? defaultPlanId;
        const b = getBucket(pid);
        if (kind === 'positions') {
          if (!b.explicitPositions) b.explicitPositions = [];
          b.explicitPositions.push(item);
        } else if (kind === 'trades') {
          b.tradesRaw.push(item);
        } else if (kind === 'events') {
          if (!b.explicitEvents) b.explicitEvents = [];
          b.explicitEvents.push(item);
        } else {
          if (!b.explicitCandidates) b.explicitCandidates = [];
          b.explicitCandidates.push(item);
        }
      }
    };
    pushFlatArray(raw.positions, 'positions');
    pushFlatArray(raw.trades, 'trades');
    pushFlatArray(raw.events, 'events');
    pushFlatArray(raw.candidates, 'candidates');
  }

  // byPlan 场景顶层补充数组若明确带 plan/planId 也合并进对应方案（不带的不凭空建 main）
  if (hasByPlan) {
    const mergeTagged = (arr: any, kind: 'positions' | 'trades' | 'events' | 'candidates') => {
      if (!Array.isArray(arr)) return;
      for (const item of arr) {
        const pid = rowPlanId(item);
        if (!pid) continue;
        const b = getBucket(pid);
        if (kind === 'positions') (b.explicitPositions ??= []).push(item);
        else if (kind === 'trades') b.tradesRaw.push(item);
        else if (kind === 'events') (b.explicitEvents ??= []).push(item);
        else (b.explicitCandidates ??= []).push(item);
      }
    };
    mergeTagged(raw.positions, 'positions');
    mergeTagged(raw.trades, 'trades');
    mergeTagged(raw.events, 'events');
    mergeTagged(raw.candidates, 'candidates');
  }

  return { buckets: Array.from(map.values()), defaultPlanId };
}

function parseDailyPoint(rawRow: any, colMap?: Record<string, string>): ParsedDailyPoint | null {
  const m = mapRowFields(rawRow, 'daily', colMap);
  const date = normalizeDate(m.date);
  if (!date) return null;
  const colBase = colMap ? applyColMap(rawRow ?? {}, colMap) : (rawRow ?? {});
  const navRaw = colBase.nav ?? colBase['净值'] ?? colBase.unit_nav;
  const nav = navRaw !== undefined ? toNum(navRaw) : undefined;
  const equity = m.equity !== undefined ? toNum(m.equity) : undefined;
  const pt: ParsedDailyPoint = {
    date,
    hasNavField: navRaw !== undefined && navRaw !== '',
    hasEquityField: m.equity !== undefined,
  };
  if (nav !== undefined) pt.nav = nav;
  if (equity !== undefined) pt.equity = equity;
  if (m.cash !== undefined) pt.cash = toNum(m.cash);
  if (m.mktValue !== undefined) pt.mktValue = toNum(m.mktValue);
  if (m.posRatio !== undefined) pt.posRatio = toNum(m.posRatio);
  if (m.dayReturn !== undefined) pt.dayReturn = toNum(m.dayReturn);
  return pt;
}

/** 排序 + 同日去重保留输入顺序中的最后一条（稳定排序保证同日期相对顺序不变） */
function sortAndDedupeDaily(points: ParsedDailyPoint[]): {
  points: ParsedDailyPoint[];
  duplicateDates: string[];
} {
  const sorted = [...points].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  const dupSet = new Set<string>();
  const byDate = new Map<string, ParsedDailyPoint>();
  for (const p of sorted) {
    if (byDate.has(p.date)) dupSet.add(p.date);
    byDate.set(p.date, p);
  }
  return { points: Array.from(byDate.values()), duplicateDates: Array.from(dupSet).sort() };
}

function buildPositionItem(
  m: Record<string, any>,
  sectorUniverseCodes: ReadonlySet<string>,
  warnings: string[],
  autoBoardCodes: Set<string>,
): PositionItem | null {
  const code = normalizeSecurityCode(m.code, warnings);
  if (!code) return null;
  const type = inferAssetType({ type: m.type }, code, sectorUniverseCodes);
  if (!hasExplicitAssetType(m.type) && type === 'board' && isBoardCode(code)) autoBoardCodes.add(code);
  const item: PositionItem = { type, code };
  const name = cleanStr(m.name);
  if (name !== undefined) item.name = name;
  if (m.shares !== undefined) item.shares = toNum(m.shares);
  if (m.weight !== undefined) item.weight = toNum(m.weight);
  if (m.costPrice !== undefined) item.costPrice = toNum(m.costPrice);
  const statusNote = cleanStr(m.statusNote);
  if (statusNote !== undefined) item.statusNote = statusNote;
  if (m.sectorCode !== undefined && m.sectorCode !== null && m.sectorCode !== '') {
    item.sectorCode = normalizeSecurityCode(m.sectorCode);
  }
  const sectorName = cleanStr(m.sectorName);
  if (sectorName !== undefined) item.sectorName = sectorName;
  const factors = cleanFactors(m.factors);
  if (factors !== undefined) item.factors = factors;
  return item;
}

function mapPositionInputs(
  input: any[],
  colMap: Record<string, string> | undefined,
  sectorUniverseCodes: ReadonlySet<string>,
  warnings: string[],
  autoBoardCodes: Set<string>,
): any[] {
  const out: any[] = [];
  let invalid = 0;
  for (const el of input ?? []) {
    if (!el || typeof el !== 'object') {
      invalid++;
      continue;
    }
    if (Array.isArray(el.items)) {
      const d = normalizeDate(el.date) ?? (typeof el.date === 'string' ? el.date : null);
      if (!d) {
        invalid++;
        continue;
      }
      const items: PositionItem[] = [];
      for (const sub of el.items) {
        const it = buildPositionItem(mapRowFields(sub, 'positions', colMap), sectorUniverseCodes, warnings, autoBoardCodes);
        if (it) items.push(it);
      }
      out.push({ date: d, items });
    } else {
      const m = mapRowFields(el, 'positions', colMap);
      const d = normalizeDate(m.date);
      if (!d) {
        invalid++;
        continue;
      }
      const it = buildPositionItem(m, sectorUniverseCodes, warnings, autoBoardCodes);
      if (it) out.push({ date: d, ...it });
      else invalid++;
    }
  }
  if (invalid > 0) warnings.push(`持仓输入中有 ${invalid} 条记录因缺少有效日期或代码被忽略`);
  return out;
}

function buildCandidateItem(
  m: Record<string, any>,
  sectorUniverseCodes: ReadonlySet<string>,
  warnings: string[],
  autoBoardCodes: Set<string>,
): CandidateItem | null {
  const code = normalizeSecurityCode(m.code, warnings);
  if (!code) return null;
  const type = inferAssetType({ type: m.type }, code, sectorUniverseCodes);
  if (!hasExplicitAssetType(m.type) && type === 'board' && isBoardCode(code)) autoBoardCodes.add(code);
  const item: CandidateItem = { type, code };
  const name = cleanStr(m.name);
  if (name !== undefined) item.name = name;
  if (m.score !== undefined) item.score = toNum(m.score);
  if (m.rank !== undefined) item.rank = toNum(m.rank);
  const factors = cleanFactors(m.factors);
  if (factors !== undefined) item.factors = factors;
  return item;
}

function mapCandidateInputs(
  input: any[],
  colMap: Record<string, string> | undefined,
  sectorUniverseCodes: ReadonlySet<string>,
  warnings: string[],
  autoBoardCodes: Set<string>,
): any[] {
  const out: any[] = [];
  for (const el of input ?? []) {
    if (!el || typeof el !== 'object') continue;
    if (Array.isArray(el.items)) {
      const d = normalizeDate(el.date) ?? (typeof el.date === 'string' ? el.date : null);
      if (!d) continue;
      const items: CandidateItem[] = [];
      for (const sub of el.items) {
        const it = buildCandidateItem(mapRowFields(sub, 'candidates', colMap), sectorUniverseCodes, warnings, autoBoardCodes);
        if (it) items.push(it);
      }
      out.push({ date: d, items });
    } else {
      const m = mapRowFields(el, 'candidates', colMap);
      const d = normalizeDate(m.date);
      if (!d) continue;
      const it = buildCandidateItem(m, sectorUniverseCodes, warnings, autoBoardCodes);
      if (it) out.push({ date: d, ...it });
    }
  }
  return out;
}

const TRADE_STR_OR_NUM_OPTIONAL = ['buyPrice', 'shares'] as const;

function normalizeAndTruncateTrades(
  rawTrades: any[],
  dataEndDate: string,
  colMap: Record<string, string> | undefined,
  sectorUniverseCodes: ReadonlySet<string>,
  warnings: string[],
  autoBoardCodes: Set<string>,
): Trade[] {
  const out: Trade[] = [];
  let invalid = 0;
  for (const raw of rawTrades ?? []) {
    if (!raw || typeof raw !== 'object') {
      invalid++;
      continue;
    }
    const m = mapRowFields(raw, 'trades', colMap);
    const buyDate = normalizeDate(m.buyDate);
    if (!buyDate) {
      invalid++;
      continue;
    }
    if (buyDate > dataEndDate) continue; // 截止日后才买入的交易不落盘
    const code = normalizeSecurityCode(m.code, warnings);
    if (!code) {
      invalid++;
      continue;
    }
    const type = inferAssetType({ type: m.type }, code, sectorUniverseCodes);
    if (!hasExplicitAssetType(m.type) && type === 'board' && isBoardCode(code)) autoBoardCodes.add(code);

    // 严格按 §5.2 白名单逐键构造（sell_amount/stamp_tax 等原始列绝不进入）
    const sellDateRaw = normalizeDate(m.sellDate); // 空串/null 均归一为 null
    const t: Trade = { type, code, buyDate };

    const id = cleanStr(m.id);
    if (id !== undefined) t.id = id;
    const name = cleanStr(m.name);
    if (name !== undefined) t.name = name;
    for (const k of TRADE_STR_OR_NUM_OPTIONAL) {
      if (m[k] !== undefined) (t as any)[k] = toNum(m[k]);
    }

    if (sellDateRaw == null || sellDateRaw > dataEndDate) {
      // 截至截止日未平仓（含 sellDate 为 null 但带脏卖出字段）：7 个字段全部置 null
      t.sellDate = null;
      t.sellPrice = null;
      t.pnlNet = null;
      t.retNet = null;
      t.exitReason = null;
      t.divCash = null;
      t.holdDays = null;
    } else {
      t.sellDate = sellDateRaw;
      t.sellPrice = m.sellPrice !== undefined ? toNum(m.sellPrice) : null;
      t.pnlNet = m.pnlNet !== undefined ? toNum(m.pnlNet) : null;
      t.retNet = m.retNet !== undefined ? toNum(m.retNet) : null;
      t.divCash = m.divCash !== undefined ? toNum(m.divCash) : null;
      t.holdDays = m.holdDays !== undefined ? toNum(m.holdDays) : null;
      t.exitReason = m.exitReason != null && m.exitReason !== '' ? String(m.exitReason) : null;
    }
    if (m.sectorCode != null && m.sectorCode !== '') t.sectorCode = normalizeSecurityCode(m.sectorCode);
    const sectorName = cleanStr(m.sectorName);
    if (sectorName !== undefined) t.sectorName = sectorName;
    out.push(t);
  }
  if (invalid > 0) warnings.push(`成交记录中有 ${invalid} 条因缺少有效买入日期或代码被忽略`);
  return out;
}

const EVENT_SIDES = new Set<EventSide>(['buy', 'sell', 'dividend', 'block', 'info']);

function mapSide(v: unknown): EventSide | undefined {
  if (v == null) return undefined;
  const s = String(v).trim().toLowerCase();
  if (EVENT_SIDES.has(s as EventSide)) return s as EventSide;
  if (s === '买' || s === '买入' || s === '建仓') return 'buy';
  if (s === '卖' || s === '卖出' || s === '平仓') return 'sell';
  if (s === '分红' || s === '股息') return 'dividend';
  return undefined;
}

function normalizeEvents(
  rawEvents: any[],
  dataEndDate: string,
  colMap?: Record<string, string>,
): ReplayEvent[] {
  const out: ReplayEvent[] = [];
  for (const raw of rawEvents ?? []) {
    if (!raw || typeof raw !== 'object') continue;
    const m = mapRowFields(raw, 'events', colMap);
    const date = normalizeDate(m.date);
    if (!date || date > dataEndDate) continue;
    const e: ReplayEvent = { date, msg: m.msg != null ? String(m.msg) : '' };
    const side = mapSide(m.side);
    if (side) e.side = side;
    const type = cleanStr(m.type);
    if (type !== undefined) e.type = type;
    const codeStr = m.code != null && m.code !== '' ? normalizeSecurityCode(m.code) : undefined;
    if (codeStr) e.code = codeStr;
    const name = cleanStr(m.name);
    if (name !== undefined) e.name = name;
    out.push(e);
  }
  return out.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}

function truncateSectorScores(rawSs: any, dataEndDate: string): Manifest['sectorScores'] | undefined {
  if (!rawSs || typeof rawSs !== 'object' || !Array.isArray(rawSs.dates) || !Array.isArray(rawSs.codes)) {
    return undefined;
  }
  const rawDates: any[] = rawSs.dates;
  const keepIdx: number[] = [];
  const newDates: string[] = [];
  for (let i = 0; i < rawDates.length; i++) {
    const d = normalizeDate(rawDates[i]);
    if (d && d <= dataEndDate) {
      keepIdx.push(i);
      newDates.push(d);
    }
  }
  const rawValues: any[] = Array.isArray(rawSs.values) ? rawSs.values : [];
  // values[codeIdx][dateIdx]：对每行按 dateIdx 掩码同步切片
  const newValues: (number | null)[][] = rawSs.codes.map((_c: unknown, codeIdx: number) => {
    const row = Array.isArray(rawValues[codeIdx]) ? rawValues[codeIdx] : [];
    return keepIdx.map((di) => toNum(row[di]));
  });
  const codes = rawSs.codes.map((c: unknown) => normalizeSecurityCode(c));
  const out: NonNullable<Manifest['sectorScores']> = { dates: newDates, codes, values: newValues };
  if (rawSs.label != null) out.label = String(rawSs.label);
  return out;
}

function truncateBenchmarks(rawBench: any, dataEndDate: string, defaultDailyLen: number): NonNullable<Manifest['benchmarks']> {
  if (!Array.isArray(rawBench)) return [];
  const out: NonNullable<Manifest['benchmarks']> = [];
  for (const b of rawBench) {
    if (!b || typeof b !== 'object' || !Array.isArray(b.nav)) continue;
    const label = b.label != null ? String(b.label) : '基准';
    if (Array.isArray(b.dates)) {
      const nav: (number | null)[] = [];
      const dates: string[] = [];
      for (let i = 0; i < b.dates.length; i++) {
        const d = normalizeDate(b.dates[i]);
        if (d && d <= dataEndDate) {
          dates.push(d);
          nav.push(toNum(b.nav[i]));
        }
      }
      out.push({ label, nav, dates });
    } else {
      out.push({ label, nav: b.nav.slice(0, defaultDailyLen).map((v: unknown) => toNum(v)) });
    }
  }
  return out;
}

function cleanKBar(b: any): Record<string, any> | null {
  if (!b || typeof b !== 'object') return null;
  const date = normalizeDate(b.date);
  if (!date) return null;
  const out: Record<string, any> = {
    date,
    open: toNum(b.open),
    high: toNum(b.high),
    low: toNum(b.low),
    close: toNum(b.close),
  };
  for (const k of ['volume', 'amount', 'turn', 'preclose']) {
    if (b[k] !== undefined) out[k] = toNum(b[k]);
  }
  return out;
}

function normalizeKlines(
  rawKlines: any,
  dataEndDate: string,
  warnings: string[],
  notes: string[],
): Record<string, unknown> {
  const files: Record<string, unknown> = {};
  if (rawKlines == null) return files;

  const entries: { kind: string; code: string; name?: string; bars: any[] }[] = [];
  if (Array.isArray(rawKlines)) {
    for (const item of rawKlines) {
      if (!item || typeof item !== 'object' || !Array.isArray(item.bars)) continue;
      entries.push({
        kind: String(item.kind ?? 'stock'),
        code: String(item.code ?? ''),
        name: item.name != null ? String(item.name) : undefined,
        bars: item.bars,
      });
    }
  } else if (typeof rawKlines === 'object') {
    for (const [k, v] of Object.entries(rawKlines)) {
      const sep = k.indexOf('_');
      const keyKind = sep > 0 ? k.slice(0, sep) : 'stock';
      const keyCode = sep > 0 ? k.slice(sep + 1) : k;
      if (Array.isArray(v)) {
        entries.push({ kind: keyKind, code: keyCode, bars: v });
      } else if (v && typeof v === 'object' && Array.isArray((v as any).bars)) {
        const vo = v as any;
        entries.push({
          kind: String(vo.kind ?? keyKind),
          code: String(vo.code ?? keyCode),
          name: vo.name != null ? String(vo.name) : undefined,
          bars: vo.bars,
        });
      }
    }
  }

  for (const e of entries) {
    const code = normalizeSecurityCode(e.code);
    if (!code) continue;
    const kind = e.kind === 'stock' || e.kind === 'board' || e.kind === 'index'
      ? e.kind
      : (isBoardCode(code) ? 'board' : 'stock');
    let droppedFuture = 0;
    const byDate = new Map<string, Record<string, any>>();
    for (const bar of e.bars) {
      const cleaned = cleanKBar(bar);
      if (!cleaned) continue;
      if (cleaned.date > dataEndDate) {
        droppedFuture++;
        continue;
      }
      byDate.set(cleaned.date, cleaned);
    }
    const bars = Array.from(byDate.entries())
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([, v]) => v);
    const payload: Record<string, unknown> = { kind, code };
    if (e.name !== undefined) payload.name = e.name;
    payload.bars = bars;
    files[`klines/${kind}_${code}.json`] = payload;
    if (droppedFuture > 0) {
      const msg = `自带 K 线 ${kind}:${code} 有 ${droppedFuture} 根超过 dataEndDate(${dataEndDate}) 的 bar，已截断剔除`;
      warnings.push(msg);
      notes.push(msg);
    }
  }
  return files;
}

function allocateFileKeys(ids: string[]): Map<string, string> {
  const fileKeyRe = /^[A-Za-z0-9_-]+$/;
  const reserved = new Set(ids.filter((id) => fileKeyRe.test(id)));
  const used = new Set<string>();
  const out = new Map<string, string>();
  let counter = 1;
  for (const id of ids) {
    if (fileKeyRe.test(id) && !used.has(id)) {
      out.set(id, id);
      used.add(id);
    } else {
      while (used.has(`plan${counter}`) || reserved.has(`plan${counter}`)) counter++;
      const fk = `plan${counter}`;
      counter++;
      out.set(id, fk);
      used.add(fk);
    }
  }
  return out;
}

export function normalizePayload(
  raw: Record<string, any>,
  opts: NormalizeOptions = {},
): NormalizedBundle {
  const input = raw ?? {};
  const colMap = opts.colMap;
  const warnings: string[] = [];
  const notes: string[] = Array.isArray(input.notes) ? input.notes.map((n) => String(n)) : [];
  const title = opts.title ?? (input.title != null ? String(input.title) : '策略复盘');

  // 提前确定板块代码集合（type 推断第 3 优先级 sectorUniverse 与 sectorScores 板块代码）
  const sectorUniverseCodes = new Set<string>();
  if (Array.isArray(input.sectorUniverse)) {
    for (const u of input.sectorUniverse) {
      const c = normalizeSecurityCode(u?.code ?? u);
      if (c) sectorUniverseCodes.add(c);
    }
  }
  if (input.sectorScores && Array.isArray(input.sectorScores.codes)) {
    for (const c of input.sectorScores.codes) {
      const cc = normalizeSecurityCode(c);
      if (cc) sectorUniverseCodes.add(cc);
    }
  }

  const { buckets, defaultPlanId } = collectPlanBuckets(input, opts, colMap);
  if (buckets.length === 0) {
    throw new Error('输入缺少有效的 daily 净值数据，无法生成回测报告');
  }

  // 每方案解析 daily（排序 + 同日去重保留最后一条），并求全局最大日期
  const parsedByPlan = new Map<string, { points: ParsedDailyPoint[]; allCount: number }>();
  let globalMaxDailyDate: string | null = null;
  for (const b of buckets) {
    const parsed: ParsedDailyPoint[] = [];
    let skippedCount = 0;
    let firstSkippedSample = '';
    for (const r of b.dailyRaw) {
      const p = parseDailyPoint(r, colMap);
      if (p) {
        parsed.push(p);
      } else {
        skippedCount++;
        if (!firstSkippedSample) {
          const rawDate = r?.date ?? r?.trade_date ?? r?.['日期'];
          firstSkippedSample = rawDate != null && String(rawDate) !== '' ? String(rawDate) : JSON.stringify(r ?? null)?.slice(0, 80) ?? '';
        }
      }
    }
    if (skippedCount > 0) {
      warnings.push(`方案 ${b.id} 有 ${skippedCount} 行 daily 因日期无效被跳过（首条原始记录示例: ${firstSkippedSample}）`);
    }
    const { points, duplicateDates } = sortAndDedupeDaily(parsed);
    if (duplicateDates.length > 0) {
      warnings.push(
        `方案 ${b.id} 存在 ${duplicateDates.length} 个重复日期（如 ${duplicateDates[0]}）的 daily 记录，已去重保留最后一条`,
      );
    }
    if (points.length > 0) {
      const lastDate = points[points.length - 1].date;
      if (!globalMaxDailyDate || lastDate > globalMaxDailyDate) globalMaxDailyDate = lastDate;
    }
    parsedByPlan.set(b.id, { points, allCount: b.dailyRaw.length });
  }

  if (!globalMaxDailyDate) {
    throw new Error('输入缺少有效的 daily 净值数据（日期均无法解析），无法确定回测日期轴');
  }

  const explicitCutRaw = opts.dataEndDate ?? input.dataEndDate;
  let dataEndDate = globalMaxDailyDate;
  if (explicitCutRaw != null && String(explicitCutRaw).trim() !== '') {
    const normCut = normalizeDate(explicitCutRaw);
    if (!normCut) {
      throw new Error(`无效的 dataEndDate（无法解析为日期）: ${String(explicitCutRaw)}`);
    }
    dataEndDate = normCut < globalMaxDailyDate ? normCut : globalMaxDailyDate;
  }

  // 先截断各方案 daily 并校验非空（盲测红线：任一方案截断后为空必须报错终止）
  const dailyPointsByPlan = new Map<string, ParsedDailyPoint[]>();
  for (const b of buckets) {
    const allPts = parsedByPlan.get(b.id)!.points;
    const kept = allPts.filter((p) => p.date <= dataEndDate);
    if (kept.length === 0) {
      throw new Error(
        `按 dataEndDate=${dataEndDate} 截断后方案 ${b.id} 的 daily 数据为空（起始日期晚于截止日），拒绝生成空报告`,
      );
    }
    dailyPointsByPlan.set(b.id, kept);
  }

  // 默认方案与日期范围（startDate 取全部方案最早首日，endDate 取截断后最晚日期）
  const resolvedDefaultPlanId = buckets.some((b) => b.id === input.defaultPlan)
    ? String(input.defaultPlan)
    : buckets.some((b) => b.id === defaultPlanId)
      ? defaultPlanId
      : buckets[0].id;

  let minFirstDate = '';
  let maxLastDate = '';
  for (const b of buckets) {
    const pts = dailyPointsByPlan.get(b.id)!;
    const first = pts[0].date;
    const last = pts[pts.length - 1].date;
    if (!minFirstDate || first < minFirstDate) minFirstDate = first;
    if (!maxLastDate || last > maxLastDate) maxLastDate = last;
  }
  const startDate = minFirstDate;
  const endDate = maxLastDate;
  const defaultDailyPoints = dailyPointsByPlan.get(resolvedDefaultPlanId)!;

  // 单位净值 vs 金额模式判定 + 单向确定 initCash（无循环依赖）
  const explicitNavIsUnit = (opts as any).navIsUnit ?? input.navIsUnit;
  let anyNavField = false;
  let anyExplicitEquityField = false;
  for (const pts of dailyPointsByPlan.values()) {
    for (const p of pts) {
      if (p.hasNavField) anyNavField = true;
      if (p.hasEquityField) anyExplicitEquityField = true;
    }
  }
  const isUnitNav = explicitNavIsUnit === true
    || (explicitNavIsUnit !== false && !anyExplicitEquityField && anyNavField);

  for (const b of buckets) {
    const pts = dailyPointsByPlan.get(b.id)!;
    let validCount = 0;
    for (const p of pts) {
      const value = isUnitNav ? (p.nav ?? p.equity) : p.equity;
      if (typeof value === 'number' && Number.isFinite(value)) validCount++;
    }
    if (validCount === 0) {
      throw new Error(`方案 ${b.id} 缺少有效净值/权益数据（请检查 equity/nav 列名或 --col-map 映射）`);
    }
    const missingCount = pts.length - validCount;
    if (missingCount > 0) {
      warnings.push(`方案 ${b.id} 有 ${missingCount} 行权益缺失，已保留为 null；初始资金取首个有效净值`);
    }
  }

  const rawInitCash = opts.initCash ?? input.initCash;
  const explicitCash = toNum(rawInitCash);
  let initCash: number;
  if (explicitCash != null && explicitCash > 0) {
    initCash = explicitCash;
  } else if (isUnitNav) {
    initCash = 1_000_000;
    const note = '输入为单位净值，展示金额按 100 万元虚拟本金折算，收益率与回撤按净值计算';
    if (!notes.includes(note)) notes.push(note);
  } else {
    const firstEquity = defaultDailyPoints.find((p) => p.equity != null && Number.isFinite(p.equity))?.equity;
    initCash = firstEquity ?? 1;
  }

  // sectorScores 截断
  const sectorScores = truncateSectorScores(input.sectorScores, dataEndDate);

  // fileKey 分配（纯 ASCII 合法 id 直接用，否则 plan1/plan2... 保证互不重复）
  const fileKeyMap = allocateFileKeys(buckets.map((b) => b.id));

  const files: Record<string, unknown> = {};
  const planMetas: PlanMeta[] = [];
  const autoBoardCodes = new Set<string>();
  const boardNameMap = new Map<string, string>();

  let anyBoardPos = false;
  let anyStockPos = false;
  let anyBoardCand = false;
  let anyStockCand = false;
  let anyBoardTrade = false;
  let anyStockTrade = false;

  for (const b of buckets) {
    const dailyDates = dailyPointsByPlan.get(b.id)!.map((p) => p.date);
    const dailyRows: DailyRow[] = dailyPointsByPlan.get(b.id)!.map((p) => {
      const eqVal = isUnitNav ? ((p.nav ?? p.equity) != null ? (p.nav ?? p.equity)! * initCash : null) : (p.equity ?? null);
      const row: DailyRow = { date: p.date, equity: toNum(eqVal) };
      if (p.cash !== undefined) row.cash = p.cash;
      if (p.mktValue !== undefined) row.mktValue = p.mktValue;
      if (p.posRatio !== undefined) row.posRatio = p.posRatio;
      if (p.dayReturn !== undefined) row.dayReturn = p.dayReturn;
      return row;
    });

    const cleanTrades = normalizeAndTruncateTrades(
      b.tradesRaw, dataEndDate, colMap, sectorUniverseCodes, warnings, autoBoardCodes,
    );
    for (const t of cleanTrades) {
      if (t.type === 'board') anyBoardTrade = true;
      else anyStockTrade = true;
      if (t.type === 'board') {
        if (t.sectorName) boardNameMap.set(t.code, t.sectorName);
        if (t.sectorCode && t.sectorName) boardNameMap.set(t.sectorCode, t.sectorName);
      } else if (t.sectorCode && t.sectorName) {
        boardNameMap.set(t.sectorCode, t.sectorName);
      }
    }

    let posSnaps: PositionSnapshot[];
    const explicitPosInput = b.explicitPositions !== undefined
      ? b.explicitPositions
      : b.hasEmbeddedPositions
        ? b.embeddedPositions
        : undefined;
    if (explicitPosInput !== undefined) {
      const mappedPos = mapPositionInputs(explicitPosInput, colMap, sectorUniverseCodes, warnings, autoBoardCodes);
      posSnaps = compressPositions(dailyDates, mappedPos);
    } else if (cleanTrades.length > 0) {
      const derived = deriveDailyPositions(dailyDates, cleanTrades);
      for (const w of derived.warnings) warnings.push(w);
      const flatDerived: any[] = [];
      derived.dailyItems.forEach((items, idx) => {
        for (const it of items) flatDerived.push({ date: dailyDates[idx], ...it });
      });
      posSnaps = compressPositions(dailyDates, flatDerived);
    } else {
      posSnaps = [];
    }
    for (const s of posSnaps) {
      for (const it of s.items) {
        if (it.type === 'board') {
          anyBoardPos = true;
          if (it.name) boardNameMap.set(it.code, it.name);
        } else {
          anyStockPos = true;
        }
        if (it.sectorCode && it.sectorName) boardNameMap.set(it.sectorCode, it.sectorName);
      }
    }

    const explicitCandInput = b.explicitCandidates !== undefined
      ? b.explicitCandidates
      : b.hasEmbeddedCandidates
        ? b.embeddedCandidates
        : undefined;
    const candSnaps: CandidateSnapshot[] = explicitCandInput !== undefined
      ? compressCandidates(dailyDates, mapCandidateInputs(explicitCandInput, colMap, sectorUniverseCodes, warnings, autoBoardCodes))
      : [];
    for (const s of candSnaps) {
      if (s.items.length > 500) {
        warnings.push(`方案 ${b.id} 在 ${s.date} 的候选数量达 ${s.items.length}（>500），建议只传 Top 30–50`);
      }
      for (const it of s.items) {
        if (it.type === 'board') {
          anyBoardCand = true;
          if (it.name) boardNameMap.set(it.code, it.name);
        } else {
          anyStockCand = true;
        }
      }
    }

    const eventsInput = b.explicitEvents !== undefined
      ? b.explicitEvents
      : b.hasEmbeddedEvents
        ? b.embeddedEvents
        : [];
    const events = normalizeEvents(eventsInput, dataEndDate, colMap);

    const fileKey = fileKeyMap.get(b.id)!;
    files[`daily/${fileKey}.json`] = dailyRows;
    files[`positions/${fileKey}.json`] = posSnaps;
    files[`candidates/${fileKey}.json`] = candSnaps;
    files[`events/${fileKey}.json`] = events;
    files[`trades/${fileKey}.json`] = cleanTrades;

    const planMeta: PlanMeta = {
      id: b.id,
      label: b.label
        ?? (buckets.length === 1 && opts.planLabel ? opts.planLabel : undefined)
        ?? (buckets.length === 1 && b.id === 'main' ? title : b.id),
      fileKey,
    };
    if (b.metrics) planMeta.metrics = b.metrics;
    if (b.badges) planMeta.badges = b.badges;
    if (b.notes) planMeta.notes = b.notes;
    planMetas.push(planMeta);
  }

  if (autoBoardCodes.size > 0) {
    warnings.push(`自动识别 ${autoBoardCodes.size} 个 881/885 号段板块代码（未显式指定 type），已推断 type='board'`);
  }

  // sectorUniverse：输入有则保留；无且 sectorScores 有则 {code, name: 输入名称或 code}
  let sectorUniverse: { code: string; name: string }[] | undefined;
  if (Array.isArray(input.sectorUniverse) && input.sectorUniverse.length > 0) {
    sectorUniverse = input.sectorUniverse
      .map((u: any) => {
        const code = normalizeSecurityCode(u?.code ?? u);
        return { code, name: cleanStr(u?.name) ?? boardNameMap.get(code) ?? code };
      })
      .filter((u) => u.code !== '');
  } else if (sectorScores && sectorScores.codes.length > 0) {
    sectorUniverse = sectorScores.codes.map((code) => ({ code, name: boardNameMap.get(code) ?? code }));
  }

  // 自带 K 线截断
  Object.assign(files, normalizeKlines(input.klines, dataEndDate, warnings, notes));

  const layersRaw = input.layers && typeof input.layers === 'object' ? input.layers : {};
  const layers = {
    sector: typeof layersRaw.sector === 'boolean'
      ? layersRaw.sector
      : anyBoardPos || anyBoardCand || anyBoardTrade || !!(sectorScores && sectorScores.codes.length > 0),
    stock: typeof layersRaw.stock === 'boolean'
      ? layersRaw.stock
      : anyStockPos || anyStockCand || anyStockTrade,
  };

  const dataSources = opts.dataSources ?? input.dataSources;
  const manifest: Manifest = {
    schemaVersion: 1,
    generator: 'back-render',
    normalized: true,
    title,
    initCash,
    defaultPlan: resolvedDefaultPlanId,
    plans: planMetas,
    dataEndDate,
    startDate,
    endDate,
    notes,
    benchmarks: truncateBenchmarks(input.benchmarks, dataEndDate, defaultDailyPoints.length),
    layers,
  };
  if (dataSources !== undefined) manifest.dataSources = dataSources;
  const badges = stringArrayOrUndefined(input.badges);
  if (badges) manifest.badges = badges;
  if (sectorUniverse && sectorUniverse.length > 0) manifest.sectorUniverse = sectorUniverse;
  if (sectorScores) manifest.sectorScores = sectorScores;

  return { manifest, files, warnings, startDate, endDate };
}

function isValidBackRenderRunDir(targetDir: string): boolean {
  try {
    if (!fs.statSync(targetDir).isDirectory()) return false;
    const text = fs.readFileSync(path.join(targetDir, 'manifest.json'), 'utf8');
    const parsed = JSON.parse(text);
    return !!parsed && typeof parsed === 'object' && parsed.generator === 'back-render' && parsed.schemaVersion === 1;
  } catch {
    return false;
  }
}

/**
 * 执行 spec §5.3 目录安全红线 + 同级临时目录原子交换。
 * 只要 targetDir 已存在但不是本工具生成的 run 目录（包括空目录），一律拒绝并抛中文错，不动原目录。
 */
export async function writeNormalizedRun(bundle: NormalizedBundle, targetDir: string): Promise<string> {
  const target = path.resolve(targetDir);
  // 安全检查必须在写任何临时目录之前完成，避免半途污染
  if (fs.existsSync(target) && !isValidBackRenderRunDir(target)) {
    throw new Error(`拒绝覆盖非 back-render 目录: ${target}`);
  }

  const parent = path.dirname(target);
  const base = path.basename(target);
  await fs.promises.mkdir(parent, { recursive: true });

  const rand = randomBytes(6).toString('hex');
  const tmpDir = path.join(parent, `.tmp-${base}-${rand}`);
  const bakDir = path.join(parent, `.bak-${base}-${rand}`);

  let backedUp = false;
  try {
    await fs.promises.mkdir(tmpDir, { recursive: true });
    await fs.promises.writeFile(path.join(tmpDir, 'manifest.json'), JSON.stringify(bundle.manifest, null, 2), 'utf8');

    for (const [rel, content] of Object.entries(bundle.files ?? {})) {
      const absFile = path.resolve(tmpDir, rel);
      if (!absFile.startsWith(tmpDir + path.sep)) {
        throw new Error(`非法文件相对路径（越界）: ${rel}`);
      }
      await fs.promises.mkdir(path.dirname(absFile), { recursive: true });
      await fs.promises.writeFile(absFile, JSON.stringify(content), 'utf8');
    }

    if (!fs.existsSync(path.join(tmpDir, 'manifest.json'))) {
      throw new Error(`临时目录写入不完整，缺少 manifest.json: ${tmpDir}`);
    }

    if (fs.existsSync(target)) {
      await fs.promises.rename(target, bakDir);
      backedUp = true;
    }
    await fs.promises.rename(tmpDir, target);
    if (backedUp) {
      await fs.promises.rm(bakDir, { recursive: true, force: true });
    }
  } catch (err) {
    if (backedUp && !fs.existsSync(target)) {
      try {
        await fs.promises.rename(bakDir, target);
      } catch {
        // 回滚失败时保留备份目录以便人工恢复
      }
    }
    await fs.promises.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    throw err;
  }

  return target;
}

