import { computeIndicator, defaultIndicatorParams } from '../indicators/registry';
import type { IndicatorId, IndicatorRenderSpec } from '../indicators/types';
import type { KBar } from '../shared/types';

type IndicatorExtra = { score?: (number | null)[]; rank?: (number | null)[] };

/** 按 bars 引用索引的 WeakMap 缓存（key = id|JSON.stringify(规范化参数)），序列不可变时安全复用。 */
const specCache = new WeakMap<KBar[], Map<string, IndicatorRenderSpec>>();

function normalizeParams(id: IndicatorId, params: Record<string, number> | undefined): Record<string, number> {
  const merged = defaultIndicatorParams(id);
  if (params) {
    for (const k of Object.keys(merged)) {
      const v = params[k];
      if (typeof v === 'number' && Number.isFinite(v)) merged[k] = v;
    }
    for (const [k, v] of Object.entries(params)) {
      if (!(k in merged) && typeof v === 'number' && Number.isFinite(v)) merged[k] = v;
    }
  }
  return merged;
}

export function getIndicatorSpec(
  id: IndicatorId,
  bars: KBar[],
  params: Record<string, number>,
  extra?: IndicatorExtra,
): IndicatorRenderSpec {
  const merged = normalizeParams(id, params);
  // 板块打分/排名依赖外部 extra 序列，开销小且 extra 引用易变，直接实时计算避免脏缓存。
  if (id === 'bscore' || id === 'brank') {
    return computeIndicator(id, bars, merged, extra);
  }

  const key = `${id}|${JSON.stringify(merged)}`;
  let byParams = specCache.get(bars);
  if (!byParams) {
    byParams = new Map();
    specCache.set(bars, byParams);
  }
  const hit = byParams.get(key);
  if (hit) return hit;

  const spec = computeIndicator(id, bars, merged, extra);
  byParams.set(key, spec);
  return spec;
}
