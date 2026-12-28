import type { KlineKind, KlinePayload, Manifest, MarketPayload } from '../../shared/types';

export type PlanDataKind = 'daily' | 'positions' | 'candidates' | 'events' | 'trades';

export interface DataProvider {
  loadManifest(): Promise<Manifest>;
  /** 参数统一为方案 id（planId），绝不传 fileKey */
  loadPlanData<T = unknown[]>(kind: PlanDataKind, planId: string): Promise<T>;
  loadMarket(planId: string, priorityDate?: string): Promise<MarketPayload>;
  loadDailyCloses(codes: string[], date: string): Promise<Record<string, number | null>>;
  loadKline(kind: KlineKind, code: string): Promise<KlinePayload | { missing: true; reason: string }>;
}

export class RemoteDataProvider implements DataProvider {
  private readonly baseUrl: string;
  private runId?: string;
  private runIdPromise: Promise<string> | null = null;

  constructor(baseUrl?: string, runId?: string) {
    this.baseUrl = (baseUrl ?? '').replace(/\/+$/, '');
    this.runId = runId && runId.trim() ? runId : undefined;
  }

  private ensureRunId(): Promise<string> {
    if (this.runId) return Promise.resolve(this.runId);
    if (this.runIdPromise) return this.runIdPromise;
    this.runIdPromise = (async () => {
      let fromQuery: string | null = null;
      try {
        if (typeof window !== 'undefined' && window.location) {
          fromQuery = new URLSearchParams(window.location.search).get('run');
        }
      } catch {
        fromQuery = null;
      }
      if (fromQuery && fromQuery.trim()) {
        this.runId = fromQuery;
        return fromQuery;
      }
      const res = await fetch(`${this.baseUrl}/api/runs`);
      if (!res.ok) {
        throw new Error(`获取回测记录列表失败（HTTP ${res.status}）`);
      }
      const body = (await res.json()) as { runs?: { runId?: string }[] } | null;
      const first = Array.isArray(body?.runs) ? body!.runs[0] : undefined;
      const id = first && typeof first.runId === 'string' ? first.runId : '';
      if (!id) {
        throw new Error('未指定 run 参数，且服务端暂无可用回测记录');
      }
      this.runId = id;
      return id;
    })().catch((err) => {
      this.runIdPromise = null;
      throw err;
    });
    return this.runIdPromise;
  }

  private async fetchJson<T>(url: string): Promise<T> {
    const res = await fetch(url);
    if (!res.ok) {
      let detail = '';
      try {
        const body = (await res.json()) as { error?: string; reason?: string } | null;
        detail = body?.reason || body?.error || '';
      } catch {
        detail = '';
      }
      throw new Error(detail || `请求失败（HTTP ${res.status}）`);
    }
    return (await res.json()) as T;
  }

  async loadManifest(): Promise<Manifest> {
    const rid = await this.ensureRunId();
    return this.fetchJson<Manifest>(`${this.baseUrl}/api/runs/${encodeURIComponent(rid)}/manifest`);
  }

  async loadPlanData<T = unknown[]>(kind: PlanDataKind, planId: string): Promise<T> {
    const rid = await this.ensureRunId();
    return this.fetchJson<T>(
      `${this.baseUrl}/api/runs/${encodeURIComponent(rid)}/data/${kind}/${encodeURIComponent(planId)}`,
    );
  }

  async loadMarket(planId: string, priorityDate?: string): Promise<MarketPayload> {
    const rid = await this.ensureRunId();
    const query = `planId=${encodeURIComponent(planId)}${
      priorityDate ? '&date=' + encodeURIComponent(priorityDate) : ''
    }`;
    return this.fetchJson<MarketPayload>(
      `${this.baseUrl}/api/runs/${encodeURIComponent(rid)}/market?${query}`,
    );
  }

  async loadDailyCloses(codes: string[], date: string): Promise<Record<string, number | null>> {
    try {
      const rid = await this.ensureRunId();
      const query = `date=${encodeURIComponent(date)}&codes=${encodeURIComponent(codes.join(','))}`;
      const body = await this.fetchJson<{ closes?: Record<string, number | null> }>(
        `${this.baseUrl}/api/runs/${encodeURIComponent(rid)}/closes?${query}`,
      );
      return body.closes ?? {};
    } catch {
      return {};
    }
  }

  async loadKline(
    kind: KlineKind,
    code: string,
  ): Promise<KlinePayload | { missing: true; reason: string }> {
    try {
      const rid = await this.ensureRunId();
      const url = `${this.baseUrl}/api/runs/${encodeURIComponent(rid)}/kline?kind=${kind}&code=${encodeURIComponent(code)}`;
      const res = await fetch(url);
      let body: Record<string, unknown> | null = null;
      try {
        const parsed: unknown = await res.json();
        if (parsed && typeof parsed === 'object') body = parsed as Record<string, unknown>;
      } catch {
        body = null;
      }

      if (body && body.missing === true) {
        const reason =
          typeof body.reason === 'string' && body.reason ? body.reason : '暂无该标的行情数据';
        return { missing: true, reason };
      }
      if (!res.ok) {
        const detail = body
          ? String(body.reason || body.error || `HTTP ${res.status}`)
          : `HTTP ${res.status}`;
        return { missing: true, reason: `行情加载失败：${detail}` };
      }
      if (body && Array.isArray(body.bars) && Array.isArray(body.dates)) {
        return body as unknown as KlinePayload;
      }
      return { missing: true, reason: '行情加载失败：返回数据格式异常' };
    } catch (err) {
      return {
        missing: true,
        reason: `行情加载失败：${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }
}
