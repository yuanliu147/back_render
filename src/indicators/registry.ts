import type { KBar } from '../shared/types';
import type { IndicatorDef, IndicatorId, IndicatorLine, IndicatorRenderSpec } from './types';
import { atr, bias, boll, cci, ema, kdj, macd, rsi, rollingExtreme, sma } from './math';

export type { IndicatorDef, IndicatorId, IndicatorLine, IndicatorRenderSpec } from './types';

const LINE_COLORS = ['#338ced', '#e76624', '#00a888', '#d28e05'] as const;
const BLUE = '#338ced';
const BOLL_FILL = 'rgba(51,140,237,0.10)';

type Extra = { score?: (number | null)[]; rank?: (number | null)[] };
type Bars = (KBar | null)[];
type ComputeOut = Omit<IndicatorRenderSpec, 'id' | 'kind' | 'title'>;

function pickCol(bars: Bars, key: 'open' | 'high' | 'low' | 'close' | 'volume' | 'amount' | 'turn'): (number | null)[] {
  return bars.map((b) => {
    const v = b?.[key];
    return v != null && Number.isFinite(v) ? v : null;
  });
}

function intParam(v: number | undefined, fallback: number, min = 1): number {
  const n = v != null && Number.isFinite(v) ? v : fallback;
  return Math.max(min, Math.round(n));
}

function alignExtra(arr: (number | null)[] | undefined, len: number): (number | null)[] {
  const out: (number | null)[] = new Array(len).fill(null);
  if (!arr) return out;
  for (let i = 0; i < len && i < arr.length; i++) {
    const v = arr[i];
    out[i] = v != null && Number.isFinite(v) ? v : null;
  }
  return out;
}

function maLines(bars: Bars, p: Record<string, number>, kind: 'MA' | 'EMA'): IndicatorLine[] {
  const close = pickCol(bars, 'close');
  const defN = kind === 'MA' ? [5, 10, 20, 60] : [12, 26, 50];
  const keys = kind === 'MA' ? ['n1', 'n2', 'n3', 'n4'] : ['n1', 'n2', 'n3'];
  const lines: IndicatorLine[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < keys.length; i++) {
    const n = intParam(p[keys[i]], defN[i], 1);
    const label = `${kind}${n}`;
    if (seen.has(label)) continue;
    seen.add(label);
    lines.push({
      label,
      values: kind === 'MA' ? sma(close, n) : ema(close, n),
      color: LINE_COLORS[i],
    });
  }
  return lines;
}

export const INDICATOR_DEFS: IndicatorDef[] = [
  {
    id: 'ma',
    kind: 'main',
    name: '均线',
    short: 'MA',
    cat: 'overlay',
    desc: '简单移动平均线组合，默认 5/10/20/60 日，标签随周期参数变化',
    params: [
      { k: 'n1', label: '周期1', def: 5, min: 1, step: 1 },
      { k: 'n2', label: '周期2', def: 10, min: 1, step: 1 },
      { k: 'n3', label: '周期3', def: 20, min: 1, step: 1 },
      { k: 'n4', label: '周期4', def: 60, min: 1, step: 1 },
    ],
    compute(bars, p): ComputeOut {
      return { nd: 2, domain: 'auto', lines: maLines(bars, p, 'MA') };
    },
  },
  {
    id: 'ema',
    kind: 'main',
    name: '指数均线',
    short: 'EMA',
    cat: 'overlay',
    desc: '指数加权移动平均线组合，默认 12/26/50 日，标签随周期参数变化',
    params: [
      { k: 'n1', label: '周期1', def: 12, min: 1, step: 1 },
      { k: 'n2', label: '周期2', def: 26, min: 1, step: 1 },
      { k: 'n3', label: '周期3', def: 50, min: 1, step: 1 },
    ],
    compute(bars, p): ComputeOut {
      return { nd: 2, domain: 'auto', lines: maLines(bars, p, 'EMA') };
    },
  },
  {
    id: 'boll',
    kind: 'main',
    name: '布林带',
    short: 'BOLL',
    cat: 'overlay',
    desc: '中轨为 N 日均线，上下轨为中轨加减 K 倍样本标准差（ddof=1）',
    params: [
      { k: 'n', label: '周期 N', def: 20, min: 2, step: 1 },
      { k: 'k', label: '倍数 K', def: 2, min: 0.5, step: 0.5 },
    ],
    compute(bars, p): ComputeOut {
      const n = intParam(p.n, 20, 2);
      const k = p.k != null && Number.isFinite(p.k) ? Math.max(0, p.k) : 2;
      const b = boll(pickCol(bars, 'close'), n, k);
      return {
        nd: 2,
        domain: 'auto',
        lines: [
          { label: 'BOLL上轨', values: b.up, color: LINE_COLORS[0] },
          { label: 'BOLL中轨', values: b.mid, color: LINE_COLORS[1] },
          { label: 'BOLL下轨', values: b.dn, color: LINE_COLORS[2] },
        ],
        band: { up: b.up, dn: b.dn, fill: BOLL_FILL },
      };
    },
  },
  {
    id: 'vol',
    kind: 'sub',
    name: '成交量',
    short: 'VOL',
    cat: 'vol',
    desc: '成交量柱状图（柱色随当日阴阳）与均量线',
    params: [{ k: 'm', label: '均量周期', def: 5, min: 1, step: 1 }],
    compute(bars, p): ComputeOut {
      const m = intParam(p.m, 5, 1);
      const vols = pickCol(bars, 'volume');
      return {
        nd: 0,
        domain: 'zero',
        lines: [{ label: `MA${m}`, values: sma(vols, m), color: '#d28e05' }],
        bars: { values: vols, byCandle: true },
      };
    },
  },
  {
    id: 'amt',
    kind: 'sub',
    name: '成交额',
    short: 'AMOUNT',
    cat: 'vol',
    desc: '成交额柱状图（由元换算为亿元显示）',
    params: [],
    compute(bars): ComputeOut {
      const amts = pickCol(bars, 'amount').map((v) => (v == null ? null : v / 1e8));
      return {
        nd: 1,
        unit: '亿元',
        domain: 'zero',
        lines: [],
        bars: { values: amts, byCandle: true },
      };
    },
  },
  {
    id: 'turn',
    kind: 'sub',
    name: '换手率',
    short: 'TURN',
    cat: 'vol',
    desc: '换手率柱状图与换手率均值线',
    params: [{ k: 'm', label: '均值周期', def: 5, min: 1, step: 1 }],
    compute(bars, p): ComputeOut {
      const m = intParam(p.m, 5, 1);
      const turns = pickCol(bars, 'turn');
      return {
        nd: 2,
        unit: '%',
        domain: 'zero',
        lines: [{ label: `MA${m}`, values: sma(turns, m), color: '#d28e05' }],
        bars: { values: turns, byCandle: false, fixedColor: BLUE },
      };
    },
  },
  {
    id: 'macd',
    kind: 'sub',
    name: 'MACD',
    short: 'MACD',
    cat: 'osc',
    desc: 'DIF、DEA 双线与柱（柱值为 2*(DIF-DEA)，正红负绿）',
    params: [
      { k: 'fast', label: '快线周期', def: 12, min: 1, step: 1 },
      { k: 'slow', label: '慢线周期', def: 26, min: 1, step: 1 },
      { k: 'sig', label: '信号周期', def: 9, min: 1, step: 1 },
    ],
    compute(bars, p): ComputeOut {
      const fast = intParam(p.fast, 12, 1);
      const slow = intParam(p.slow, 26, 1);
      const sig = intParam(p.sig, 9, 1);
      const m = macd(pickCol(bars, 'close'), fast, slow, sig);
      return {
        nd: 3,
        domain: 'zeroSym',
        lines: [
          { label: 'DIF', values: m.dif, color: '#338ced' },
          { label: 'DEA', values: m.dea, color: '#e76624' },
        ],
        bars: { values: m.hist, byCandle: false },
        refs: [{ v: 0, label: '0' }],
      };
    },
  },
  {
    id: 'kdj',
    kind: 'sub',
    name: 'KDJ 随机指标',
    short: 'KDJ',
    cat: 'osc',
    desc: 'K、D、J 三线随机摆动指标，K/D 初值 50，默认平滑周期 3/3',
    params: [
      { k: 'n', label: '周期 N', def: 9, min: 1, step: 1 },
      { k: 'm1', label: 'K平滑', def: 3, min: 1, step: 1 },
      { k: 'm2', label: 'D平滑', def: 3, min: 1, step: 1 },
    ],
    compute(bars, p): ComputeOut {
      const n = intParam(p.n, 9, 1);
      const m1 = intParam(p.m1, 3, 1);
      const m2 = intParam(p.m2, 3, 1);
      const r = kdj(pickCol(bars, 'high'), pickCol(bars, 'low'), pickCol(bars, 'close'), n, m1, m2);
      return {
        nd: 2,
        domain: 'kdj',
        lines: [
          { label: 'K', values: r.k, color: '#338ced' },
          { label: 'D', values: r.d, color: '#e76624' },
          { label: 'J', values: r.j, color: '#00a888' },
        ],
        refs: [{ v: 20 }, { v: 80 }],
      };
    },
  },
  {
    id: 'rsi',
    kind: 'sub',
    name: 'RSI 相对强弱',
    short: 'RSI',
    cat: 'osc',
    desc: 'Wilder 平滑相对强弱指标，固定 0~100 区间并参考 30/70 线',
    params: [{ k: 'n', label: '周期 N', def: 14, min: 1, step: 1 }],
    compute(bars, p): ComputeOut {
      const n = intParam(p.n, 14, 1);
      return {
        nd: 2,
        domain: 'fixed',
        dMin: 0,
        dMax: 100,
        lines: [{ label: `RSI${n}`, values: rsi(pickCol(bars, 'close'), n), color: BLUE }],
        refs: [{ v: 30 }, { v: 70 }],
      };
    },
  },
  {
    id: 'wr',
    kind: 'sub',
    name: 'WR 威廉指标',
    short: 'WR',
    cat: 'osc',
    desc: '威廉超买超卖指标，区间 -100~0，固定参考 -20/-80 线',
    params: [{ k: 'n', label: '周期 N', def: 14, min: 1, step: 1 }],
    compute(bars, p): ComputeOut {
      const n = intParam(p.n, 14, 1);
      const hh = rollingExtreme(pickCol(bars, 'high'), n, 'max');
      const ll = rollingExtreme(pickCol(bars, 'low'), n, 'min');
      const close = pickCol(bars, 'close');
      const values = close.map((c, i) => {
        const h = hh[i];
        const l = ll[i];
        if (c == null || h == null || l == null) return null;
        if (h === l) return 0;
        return (-100 * (h - c)) / (h - l);
      });
      return {
        nd: 2,
        domain: 'fixed',
        dMin: -105,
        dMax: 5,
        lines: [{ label: `WR${n}`, values, color: BLUE }],
        refs: [{ v: -20 }, { v: -80 }],
      };
    },
  },
  {
    id: 'cci',
    kind: 'sub',
    name: 'CCI 顺势指标',
    short: 'CCI',
    cat: 'osc',
    desc: '典型价相对均线偏离的顺势指标，参考 ±100 线',
    params: [{ k: 'n', label: '周期 N', def: 14, min: 1, step: 1 }],
    compute(bars, p): ComputeOut {
      const n = intParam(p.n, 14, 1);
      const values = cci(pickCol(bars, 'high'), pickCol(bars, 'low'), pickCol(bars, 'close'), n);
      return {
        nd: 2,
        domain: 'zeroSym',
        lines: [{ label: `CCI${n}`, values, color: BLUE }],
        refs: [{ v: -100 }, { v: 100 }],
      };
    },
  },
  {
    id: 'bias',
    kind: 'sub',
    name: 'BIAS 乖离率',
    short: 'BIAS',
    cat: 'osc',
    desc: '收盘价相对 N 日均线偏离的百分比，含 0 轴参考线',
    params: [{ k: 'n', label: '均线周期', def: 20, min: 1, step: 1 }],
    compute(bars, p): ComputeOut {
      const n = intParam(p.n, 20, 1);
      return {
        nd: 2,
        unit: '%',
        domain: 'zeroSym',
        lines: [{ label: `BIAS${n}`, values: bias(pickCol(bars, 'close'), n), color: BLUE }],
        refs: [{ v: 0, label: '0' }],
      };
    },
  },
  {
    id: 'atr',
    kind: 'sub',
    name: 'ATR 真实波幅',
    short: 'ATR',
    cat: 'risk',
    desc: '真实波幅 TR 的 Wilder 平滑均值，Y 轴从 0 起',
    params: [{ k: 'n', label: '周期 N', def: 14, min: 1, step: 1 }],
    compute(bars, p): ComputeOut {
      const n = intParam(p.n, 14, 1);
      const values = atr(pickCol(bars, 'high'), pickCol(bars, 'low'), pickCol(bars, 'close'), n);
      return {
        nd: 3,
        domain: 'zero',
        lines: [{ label: `ATR${n}`, values, color: BLUE }],
      };
    },
  },
  {
    id: 'atrp',
    kind: 'sub',
    name: 'ATR% 波动率',
    short: 'ATR%',
    cat: 'risk',
    desc: 'ATR 占收盘价百分比，衡量相对波动幅度',
    params: [{ k: 'n', label: '周期 N', def: 14, min: 1, step: 1 }],
    compute(bars, p): ComputeOut {
      const n = intParam(p.n, 14, 1);
      const close = pickCol(bars, 'close');
      const a = atr(pickCol(bars, 'high'), pickCol(bars, 'low'), close, n);
      const values = a.map((v, i) => (v != null && close[i] != null && close[i] !== 0 ? (v / close[i]!) * 100 : null));
      return {
        nd: 2,
        unit: '%',
        domain: 'zero',
        lines: [{ label: `ATR%${n}`, values, color: BLUE }],
      };
    },
  },
  {
    id: 'amp',
    kind: 'sub',
    name: '日振幅',
    short: 'AMPLITUDE',
    cat: 'risk',
    desc: '当日最高最低价差相对前收盘的百分比，Y 轴从 0 起',
    params: [],
    compute(bars): ComputeOut {
      const values: (number | null)[] = bars.map((b, i) => {
        if (!b || b.high == null || b.low == null || !Number.isFinite(b.high) || !Number.isFinite(b.low)) return null;
        const pcRaw = b.preclose;
        const prevClose = pcRaw != null && Number.isFinite(pcRaw) && pcRaw > 0 ? pcRaw : i > 0 ? bars[i - 1]?.close ?? null : null;
        if (prevClose == null || !Number.isFinite(prevClose) || prevClose <= 0) return null;
        return ((b.high - b.low) / prevClose) * 100;
      });
      return {
        nd: 2,
        unit: '%',
        domain: 'zero',
        lines: [],
        bars: { values, byCandle: false, fixedColor: BLUE },
      };
    },
  },
  {
    id: 'bscore',
    kind: 'sub',
    name: '板块打分',
    short: '打分',
    cat: 'board',
    sectorOnly: true,
    desc: '板块综合得分曲线（读取 extra.score，按日期对齐后传入）',
    params: [],
    compute(bars, _p, extra?: Extra): ComputeOut {
      return {
        nd: 2,
        domain: 'auto',
        lines: [{ label: '打分', values: alignExtra(extra?.score, bars.length), color: BLUE }],
      };
    },
  },
  {
    id: 'brank',
    kind: 'sub',
    name: '板块排名',
    short: '排名',
    cat: 'board',
    sectorOnly: true,
    desc: '板块排名曲线（读取 extra.rank，倒置 Y 轴使第 1 名在最上方）',
    params: [],
    compute(bars, _p, extra?: Extra): ComputeOut {
      return {
        nd: 0,
        domain: 'rank',
        invertY: true,
        lines: [{ label: '排名', values: alignExtra(extra?.rank, bars.length), color: BLUE }],
        refs: [{ v: 15, label: '15' }],
      };
    },
  },
];

export const MAIN_OVERLAY_IDS: IndicatorId[] = ['ma', 'ema', 'boll'];

export function defaultIndicatorParams(id: IndicatorId): Record<string, number> {
  const def = INDICATOR_DEFS.find((d) => d.id === id);
  if (!def) throw new Error(`未知指标 id: ${id}`);
  const out: Record<string, number> = {};
  for (const p of def.params) out[p.k] = p.def;
  return out;
}

function buildTitle(id: IndicatorId, p: Record<string, number>): string {
  switch (id) {
    case 'ma':
      return 'MA';
    case 'ema':
      return 'EMA';
    case 'boll':
      return `BOLL(${p.n},${p.k})`;
    case 'vol':
      return `VOL(${p.m})`;
    case 'amt':
      return 'AMOUNT';
    case 'turn':
      return `TURN(${p.m})`;
    case 'macd':
      return `MACD(${p.fast},${p.slow},${p.sig})`;
    case 'kdj':
      return `KDJ(${p.n},${p.m1},${p.m2})`;
    case 'rsi':
      return `RSI${p.n}`;
    case 'wr':
      return `WR${p.n}`;
    case 'cci':
      return `CCI${p.n}`;
    case 'bias':
      return `BIAS${p.n}`;
    case 'atr':
      return `ATR${p.n}`;
    case 'atrp':
      return `ATR%${p.n}`;
    case 'amp':
      return 'AMPLITUDE';
    case 'bscore':
      return '板块打分';
    case 'brank':
      return '板块排名';
  }
}

export function computeIndicator(
  id: IndicatorId,
  bars: (KBar | null)[],
  params?: Record<string, number>,
  extra?: { score?: (number | null)[]; rank?: (number | null)[] },
): IndicatorRenderSpec {
  const def = INDICATOR_DEFS.find((d) => d.id === id);
  if (!def) throw new Error(`未知指标 id: ${id}`);
  const merged = defaultIndicatorParams(id);
  if (params) {
    for (const [k, v] of Object.entries(params)) {
      if (typeof v === 'number' && Number.isFinite(v)) merged[k] = v;
    }
  }
  const out = def.compute(bars, merged, extra ?? {});
  return { ...out, id: def.id, kind: def.kind, title: buildTitle(id, merged) };
}
