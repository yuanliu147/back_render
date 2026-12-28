import type { KBar } from './types';

/**
 * 前复权（spec §6.4）：
 * ratio[i] = ratio[i-1] * factorStep(i)，factorNorm[i] = ratioLast / ratio[i]，
 * OHLC 与 preclose 乘 factorNorm，volume 除以 factorNorm，amount/turn/date 不变。
 */
export function computeQfqSeries(bars: KBar[]): {
  factorNorm: (number | null)[];
  qfqBars: KBar[];
} {
  const n = bars.length;
  const ratio: number[] = new Array(n).fill(1);
  let prevValidClose: number | null = null;
  let ratioLast = 1;

  for (let i = 0; i < n; i++) {
    const b = bars[i];
    const prevRatio = i > 0 ? ratio[i - 1] : 1;
    let step = 1;
    if (b.close != null && b.preclose != null && Number.isFinite(b.preclose) && b.preclose > 0 && prevValidClose != null && prevValidClose > 0) {
      const fs = b.preclose / prevValidClose;
      if (Number.isFinite(fs) && fs > 0) step = fs;
    }
    const r = prevRatio * step;
    ratio[i] = r;
    if (b.close != null) {
      prevValidClose = b.close;
      ratioLast = r;
    }
  }

  const factorNorm: (number | null)[] = new Array(n);
  const qfqBars: KBar[] = new Array(n);
  const mul = (v: number | null | undefined, fn: number): number | null => (v == null ? null : v * fn);

  for (let i = 0; i < n; i++) {
    const b = bars[i];
    const fn = ratioLast / ratio[i];
    factorNorm[i] = fn;
    if (b.close == null) {
      qfqBars[i] = {
        ...b,
        open: null,
        high: null,
        low: null,
        close: null,
        preclose: null,
        volume: b.volume ?? null,
      };
    } else {
      qfqBars[i] = {
        ...b,
        open: mul(b.open, fn),
        high: mul(b.high, fn),
        low: mul(b.low, fn),
        close: b.close * fn,
        preclose: mul(b.preclose, fn),
        volume: b.volume == null ? null : b.volume / fn,
      };
    }
  }

  return { factorNorm, qfqBars };
}
