import type { KBar, KlineKind, KlinePayload, Manifest, MarketPayload } from '../../shared/types';
import { indexAtOrBefore } from '../../shared/dateCode';
import type { DataProvider, PlanDataKind } from './DataProvider';

export interface CompactKlineEntryData {
  kind: KlineKind;
  code: string;
  name?: string;
  rows: ((number | null)[] | null)[];
  extra?: {
    score?: (number | null)[];
    rank?: (number | null)[];
  };
}

function emptyMarketPayload(): MarketPayload {
  return {
    dates: [],
    hs300Close: [],
    hs300Pct: [],
    shIndexClose: [],
    shIndexPct: [],
    totalAmt: [],
    mainAmt: [],
    upCnt: [],
    downCnt: [],
    partial: false,
  };
}

/**
 * 纯函数：把共享日期轴对齐的 7 元组紧凑行还原为紧凑 KBar 列表。
 * 7 元组顺序固定 [open, high, low, close, volume, amount, preclose]；
 * 跳过整格为 null 的停牌/无行情日，extra.score/rank 同步从同一原始下标 j 取值保证严格对齐。
 */
export function restoreKlineFromCompact(
  entryData: CompactKlineEntryData,
  datesAxis: string[],
): {
  dates: string[];
  bars: KBar[];
  extra?: { score: (number | null)[]; rank: (number | null)[] };
} {
  const dates: string[] = [];
  const bars: KBar[] = [];
  const hasExtra = entryData.extra != null;
  const score: (number | null)[] = [];
  const rank: (number | null)[] = [];

  for (let j = 0; j < datesAxis.length; j++) {
    const t = entryData.rows?.[j];
    if (t == null) continue;
    dates.push(datesAxis[j]);
    bars.push({
      date: datesAxis[j],
      open: t[0] ?? null,
      high: t[1] ?? null,
      low: t[2] ?? null,
      close: t[3] ?? null,
      volume: t[4] ?? null,
      amount: t[5] ?? null,
      preclose: t[6] ?? null,
    });
    if (hasExtra) {
      score.push(entryData.extra?.score?.[j] ?? null);
      rank.push(entryData.extra?.rank?.[j] ?? null);
    }
  }

  if (hasExtra) return { dates, bars, extra: { score, rank } };
  return { dates, bars };
}

export class StaticDataProvider implements DataProvider {
  private readonly meta: Manifest;
  private readonly scriptPromises = new Map<string, Promise<void>>();

  constructor() {
    this.meta = ((window as any).__BR_META__ ?? {}) as Manifest;
  }

  private ensureScript(relPath: string): Promise<void> {
    const cached = this.scriptPromises.get(relPath);
    if (cached) return cached;
    const p = new Promise<void>((resolve, reject) => {
      const s = document.createElement('script');
      s.src = relPath;
      s.async = true;
      s.onload = () => resolve();
      s.onerror = () => reject(new Error('加载离线数据失败'));
      document.head.appendChild(s);
    });
    this.scriptPromises.set(relPath, p);
    return p;
  }

  loadManifest(): Promise<Manifest> {
    return Promise.resolve(this.meta);
  }

  async loadPlanData<T = unknown[]>(kind: PlanDataKind, planId: string): Promise<T> {
    const plan = this.meta?.plans?.find((p) => p.id === planId);
    if (!plan) return [] as unknown as T;
    const key = `${kind}:${plan.fileKey}`;
    const existing = (window as any).__BR_DATA__?.[key];
    if (existing !== undefined) return existing as T;

    await this.ensureScript(`./data/${kind}_${plan.fileKey}.js`).catch(() => {});
    return ((window as any).__BR_DATA__?.[key] ?? []) as T;
  }

  async loadMarket(planId: string, _priorityDate?: string): Promise<MarketPayload> {
    const plan = this.meta?.plans?.find((p) => p.id === planId);
    if (!plan) return emptyMarketPayload();
    const key = `market:${planId}`;
    const existing = (window as any).__BR_DATA__?.[key];
    if (existing !== undefined) return existing as MarketPayload;

    await this.ensureScript(`./data/market_${plan.fileKey}.js`).catch(() => {});
    return ((window as any).__BR_DATA__?.[key] as MarketPayload | undefined) ?? emptyMarketPayload();
  }

  async loadDailyCloses(codes: string[], date: string): Promise<Record<string, number | null>> {
    const cutoff = this.meta.dataEndDate && date > this.meta.dataEndDate ? this.meta.dataEndDate : date;
    const pairs = await Promise.all(codes.map(async (code): Promise<[string, number | null]> => {
      if (!this.meta?.klineIndex?.[`stock:${code}`]) return [code, null];
      const payload = await this.loadKline('stock', code);
      if ('missing' in payload) return [code, null];
      const idx = indexAtOrBefore(payload.dates, cutoff);
      return [code, idx >= 0 ? (payload.bars[idx]?.close ?? null) : null];
    }));
    return Object.fromEntries(pairs);
  }

  async loadKline(
    kind: KlineKind,
    code: string,
  ): Promise<KlinePayload | { missing: true; reason: string }> {
    const entry = this.meta?.klineIndex?.[`${kind}:${code}`];
    if (!entry) {
      // klineIndex 兜底防 404：未收录标的绝不插入 script、绝不发请求
      return {
        missing: true,
        reason: '本离线包未包含该标的行情（可用完整离线模式导出包含候选池的版本）',
      };
    }

    try {
      let entryData = (window as any).__BR_KLINES__?.[`${kind}_${code}`] as
        | CompactKlineEntryData
        | undefined;
      if (!entryData) {
        await this.ensureScript('./' + entry.file).catch(() => {});
        entryData = (window as any).__BR_KLINES__?.[`${kind}_${code}`] as
          | CompactKlineEntryData
          | undefined;
      }
      if (!entryData || !Array.isArray(entryData.rows)) {
        return { missing: true, reason: '离线行情文件加载失败' };
      }
      const datesAxis: string[] = Array.isArray((window as any).__BR_KLINE_DATES__)
        ? (window as any).__BR_KLINE_DATES__
        : [];
      const restored = restoreKlineFromCompact(entryData, datesAxis);
      const payload: KlinePayload = {
        kind,
        code,
        name: entryData.name || entry.name || code,
        dates: restored.dates,
        bars: restored.bars,
      };
      if (restored.extra) payload.extra = restored.extra;
      return payload;
    } catch {
      return { missing: true, reason: '离线行情文件加载失败' };
    }
  }
}
