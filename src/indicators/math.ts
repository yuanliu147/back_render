/** 纯函数技术指标公式库：零 Node 依赖、不修改入参、严格因果。 */

const isNum = (v: number | null | undefined): v is number => v != null && Number.isFinite(v);

/** 简单移动平均：窗口内非 null 数达到 n 才输出均值，否则 null。 */
export function sma(arr: (number | null)[], n: number): (number | null)[] {
  const len = arr.length;
  const out: (number | null)[] = new Array(len).fill(null);
  const period = Math.max(1, Math.round(n));
  let sum = 0;
  let count = 0;
  for (let i = 0; i < len; i++) {
    const v = arr[i];
    if (isNum(v)) {
      sum += v;
      count++;
    }
    if (i >= period) {
      const old = arr[i - period];
      if (isNum(old)) {
        sum -= old;
        count--;
      }
    }
    if (i >= period - 1 && count === period) {
      out[i] = sum / period;
    }
  }
  return out;
}

/** 指数移动平均：首个非 null 值为种子，null 位置延续前值，首个有效值前为 null。 */
export function ema(arr: (number | null)[], n: number): (number | null)[] {
  const len = arr.length;
  const out: (number | null)[] = new Array(len).fill(null);
  const period = Math.max(1, n);
  const a = 2 / (period + 1);
  let prev: number | null = null;
  for (let i = 0; i < len; i++) {
    const v = arr[i];
    if (isNum(v)) {
      prev = prev == null ? v : a * v + (1 - a) * prev;
      out[i] = prev;
    } else if (prev != null) {
      out[i] = prev;
    }
  }
  return out;
}

/** Wilder 平滑：第 n 个非 null 值的简单均值为种子（输出在种子下标），之前为 null；之后非 null 递推、null 延续 prev 并输出 prev。 */
export function wilder(arr: (number | null)[], n: number): (number | null)[] {
  const len = arr.length;
  const out: (number | null)[] = new Array(len).fill(null);
  const period = Math.max(1, Math.round(n));
  const seedVals: number[] = [];
  let prev: number | null = null;
  let started = false;
  for (let i = 0; i < len; i++) {
    const v = arr[i];
    if (!started) {
      if (isNum(v)) {
        seedVals.push(v);
        if (seedVals.length === period) {
          prev = seedVals.reduce((a, b) => a + b, 0) / period;
          out[i] = prev;
          started = true;
        }
      }
      continue;
    }
    if (isNum(v) && prev != null) {
      prev = (prev * (period - 1) + v) / period;
    }
    out[i] = prev;
  }
  return out;
}

/** 滚动极值（HHV/LLV）：窗口 [max(0, i-n+1), i] 内非 null 值数 >0 即可，否则 null。 */
export function rollingExtreme(arr: (number | null)[], n: number, mode: 'max' | 'min'): (number | null)[] {
  const len = arr.length;
  const out: (number | null)[] = new Array(len).fill(null);
  const period = Math.max(1, Math.round(n));
  for (let i = 0; i < len; i++) {
    let best: number | null = null;
    for (let j = Math.max(0, i - period + 1); j <= i; j++) {
      const v = arr[j];
      if (!isNum(v)) continue;
      if (best == null || (mode === 'max' ? v > best : v < best)) best = v;
    }
    out[i] = best;
  }
  return out;
}

export function boll(close: (number | null)[], n: number, k: number): {
  mid: (number | null)[];
  up: (number | null)[];
  dn: (number | null)[];
} {
  const len = close.length;
  const period = Math.max(1, Math.round(n));
  const mid = sma(close, period);
  const up: (number | null)[] = new Array(len).fill(null);
  const dn: (number | null)[] = new Array(len).fill(null);
  for (let i = period - 1; i < len; i++) {
    const m = mid[i];
    if (m == null) continue;
    let sq = 0;
    for (let j = i - period + 1; j <= i; j++) {
      const c = close[j];
      if (isNum(c)) sq += (c - m) * (c - m);
    }
    const sd = period > 1 ? Math.sqrt(sq / (period - 1)) : 0;
    up[i] = m + k * sd;
    dn[i] = m - k * sd;
  }
  return { mid, up, dn };
}

export function macd(close: (number | null)[], fast: number, slow: number, sig: number): {
  dif: (number | null)[];
  dea: (number | null)[];
  hist: (number | null)[];
} {
  const ef = ema(close, fast);
  const es = ema(close, slow);
  const dif: (number | null)[] = ef.map((v, i) => (v != null && es[i] != null ? v - es[i]! : null));
  const dea = ema(dif, sig);
  const hist = dif.map((v, i) => (v != null && dea[i] != null ? 2 * (v - dea[i]!) : null));
  return { dif, dea, hist };
}

export function kdj(
  high: (number | null)[],
  low: (number | null)[],
  close: (number | null)[],
  n: number,
  m1: number,
  m2: number,
): { k: (number | null)[]; d: (number | null)[]; j: (number | null)[] } {
  const len = close.length;
  const hh = rollingExtreme(high, n, 'max');
  const ll = rollingExtreme(low, n, 'min');
  const p1 = Math.max(1, m1);
  const p2 = Math.max(1, m2);
  const k: (number | null)[] = new Array(len).fill(null);
  const d: (number | null)[] = new Array(len).fill(null);
  const j: (number | null)[] = new Array(len).fill(null);
  let prevK = 50;
  let prevD = 50;
  for (let i = 0; i < len; i++) {
    const c = close[i];
    const h = hh[i];
    const l = ll[i];
    if (isNum(c) && h != null && l != null) {
      const rsv = h === l ? 50 : ((c - l) / (h - l)) * 100;
      const curK = ((p1 - 1) * prevK + rsv) / p1;
      const curD = ((p2 - 1) * prevD + curK) / p2;
      prevK = curK;
      prevD = curD;
    }
    k[i] = prevK;
    d[i] = prevD;
    j[i] = 3 * prevK - 2 * prevD;
  }
  return { k, d, j };
}

export function rsi(close: (number | null)[], n: number): (number | null)[] {
  const len = close.length;
  const gain: (number | null)[] = new Array(len).fill(null);
  const loss: (number | null)[] = new Array(len).fill(null);
  for (let i = 1; i < len; i++) {
    const c = close[i];
    const pc = close[i - 1];
    if (isNum(c) && isNum(pc)) {
      const diff = c - pc;
      gain[i] = Math.max(0, diff);
      loss[i] = Math.max(0, -diff);
    }
  }
  const ag = wilder(gain, n);
  const al = wilder(loss, n);
  const out: (number | null)[] = new Array(len).fill(null);
  for (let i = 0; i < len; i++) {
    const g = ag[i];
    const l = al[i];
    if (g == null) {
      out[i] = null;
    } else if (l == null || l <= 1e-12) {
      out[i] = 100;
    } else {
      out[i] = 100 - 100 / (1 + g / l);
    }
  }
  return out;
}

/** 真实波幅 TR：首行 H-L，之后 max(H-L, |H-prevC|, |L-prevC|)；当日或前日 H/L/C 含 null 时为 null。 */
export function trueRange(high: (number | null)[], low: (number | null)[], close: (number | null)[]): (number | null)[] {
  const len = high.length;
  const tr: (number | null)[] = new Array(len).fill(null);
  for (let i = 0; i < len; i++) {
    const h = high[i];
    const l = low[i];
    if (!isNum(h) || !isNum(l)) continue;
    if (i === 0) {
      tr[i] = h - l;
      continue;
    }
    const pc = close[i - 1];
    const ph = high[i - 1];
    const pl = low[i - 1];
    const c = close[i];
    if (!isNum(pc) || !isNum(ph) || !isNum(pl) || !isNum(c)) continue;
    tr[i] = Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc));
  }
  return tr;
}

export function atr(high: (number | null)[], low: (number | null)[], close: (number | null)[], n: number): (number | null)[] {
  return wilder(trueRange(high, low, close), n);
}

export function cci(high: (number | null)[], low: (number | null)[], close: (number | null)[], n: number): (number | null)[] {
  const len = close.length;
  const period = Math.max(1, Math.round(n));
  const tp: (number | null)[] = new Array(len).fill(null);
  for (let i = 0; i < len; i++) {
    const h = high[i];
    const l = low[i];
    const c = close[i];
    if (isNum(h) && isNum(l) && isNum(c)) tp[i] = (h + l + c) / 3;
  }
  const ma = sma(tp, period);
  const dev: (number | null)[] = tp.map((v, i) => (v != null && ma[i] != null ? Math.abs(v - ma[i]!) : null));
  const md = sma(dev, period);
  return tp.map((v, i) => {
    const m = ma[i];
    const d = md[i];
    if (v == null || m == null || d == null || d === 0) return null;
    return (v - m) / (0.015 * d);
  });
}

export function bias(close: (number | null)[], n: number): (number | null)[] {
  const ma = sma(close, n);
  return close.map((c, i) => {
    const m = ma[i];
    if (c == null || m == null || m === 0) return null;
    return ((c - m) / m) * 100;
  });
}
