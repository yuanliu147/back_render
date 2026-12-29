import fs from 'node:fs';
import path from 'node:path';
import type { KBar, KlineKind, KlinePayload, Manifest } from '../shared/types';
import { addDays, alignSeriesByDate, isBoardCode, normalizeCode6 } from '../shared/dateCode';
import { boardRankAlignedSeries } from '../shared/sectorScores';
import type { ResolvedDrivers } from './types';

export interface KlineContext {
  manifest: Manifest;
  runDir: string;
  drivers: ResolvedDrivers;
  /** 可选：回测持仓/候选/成交/事件中收集到的 6 位股票代码 -> 中文名映射 */
  stockNames?: Record<string, string>;
}

/** 从扁平记录（trades/events）或快照（positions/candidates 的 items）提取个股中文名，先到先得，跳过板块项 */
export function collectStockNames(lists: Iterable<unknown[]>): Record<string, string> {
  const out: Record<string, string> = {};
  const addItem = (item: unknown) => {
    if (!item || typeof item !== 'object') return;
    const rec = item as Record<string, unknown>;
    if (rec.type === 'board') return;
    const rawCode = rec.code == null ? '' : String(rec.code).trim();
    if (!rawCode) return;
    const c6 = normalizeCode6(rawCode);
    if (!c6 || isBoardCode(c6)) return;
    const rawName = typeof rec.name === 'string' ? rec.name.trim() : '';
    if (!rawName || rawName === rawCode || rawName === c6) return;
    if (out[c6] === undefined) out[c6] = rawName;
  };
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const row of list) {
      if (row && typeof row === 'object' && Array.isArray((row as { items?: unknown }).items)) {
        for (const it of (row as { items: unknown[] }).items) addItem(it);
      } else {
        addItem(row);
      }
    }
  }
  return out;
}

interface KlineOverrideFile {
  kind?: KlineKind;
  code?: string;
  name?: string;
  bars?: KBar[];
}

export async function loadKlinePayload(
  kind: KlineKind,
  code: string,
  ctx: KlineContext,
): Promise<KlinePayload | { missing: true; reason: string }> {
  const dataEndDate = ctx.manifest.dataEndDate;
  const start = addDays(ctx.manifest.startDate, -320);
  const drivers = ctx.drivers;

  const roleType =
    kind === 'stock' ? drivers.stocks.type : kind === 'index' ? drivers.indices.type : drivers.boards.type;
  const missingReason = '未找到 ' + code + ' 在数据源 ' + roleType + ' 的行情数据';

  let rawBars: KBar[];
  let name: string;
  const sectorName = ctx.manifest.sectorUniverse?.find(
    (u) => u.code === code || u.code === normalizeCode6(code),
  )?.name;
  const stockName =
    kind === 'stock'
      ? ctx.stockNames?.[normalizeCode6(code)] ||
        ctx.stockNames?.[code] ||
        drivers.stocks.lookupStockName?.(normalizeCode6(code))
      : undefined;

  const overrideFile = path.join(ctx.runDir, 'klines', `${kind}_${code}.json`);
  if (fs.existsSync(overrideFile)) {
    const parsed = JSON.parse(fs.readFileSync(overrideFile, 'utf8')) as KlineOverrideFile;
    const allBars = Array.isArray(parsed.bars) ? parsed.bars : [];
    rawBars = allBars.filter((b) => b && typeof b.date === 'string' && b.date <= dataEndDate);
    const dropped = allBars.length - rawBars.length;
    if (dropped > 0) {
      console.warn(
        `[back-render] warning: 覆盖 K 线文件 klines/${kind}_${code}.json 剔除 ${dropped} 根超过 dataEndDate(${dataEndDate}) 的 bar`,
      );
    }
    name = (parsed.name && parsed.name.trim()) || stockName || sectorName || code;
  } else if (kind === 'stock') {
    rawBars = await drivers.stocks.getStockKline(normalizeCode6(code), start, dataEndDate, dataEndDate);
    rawBars = (rawBars ?? []).filter((b) => b && b.date <= dataEndDate);
    name = stockName || sectorName || code;
  } else if (kind === 'index') {
    rawBars = await drivers.indices.getIndexKline(code, start, dataEndDate, dataEndDate);
    rawBars = (rawBars ?? []).filter((b) => b && b.date <= dataEndDate);
    name = sectorName || code;
  } else {
    const res = await drivers.boards.getBoardKline(normalizeCode6(code), start, dataEndDate, dataEndDate);
    if (!res) return { missing: true, reason: missingReason };
    rawBars = (res.bars ?? []).filter((b) => b && b.date <= dataEndDate);
    name = (res.name && res.name.trim()) || sectorName || code;
  }

  // 按日期升序去重，紧凑且 bars[i].date === dates[i]
  const byDate = new Map<string, KBar>();
  for (const b of rawBars) {
    if (b && typeof b.date === 'string' && b.date <= dataEndDate) byDate.set(b.date, b);
  }
  const dates = Array.from(byDate.keys()).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const bars = dates.map((d) => byDate.get(d)!);

  if (bars.length === 0) return { missing: true, reason: missingReason };

  const payload: KlinePayload = { kind, code, name, dates, bars };

  if (kind === 'board') {
    const scores = ctx.manifest.sectorScores;
    if (scores) {
      const boardCode = scores.codes.includes(code) ? code : normalizeCode6(code);
      const codeIdx = scores.codes.indexOf(boardCode);
      if (codeIdx >= 0) {
        payload.extra = {
          score: alignSeriesByDate(dates, scores.dates, scores.values[codeIdx] ?? []),
          rank: boardRankAlignedSeries(scores, boardCode, dates),
        };
      }
    }
  }

  return payload;
}
