// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type { KBar } from '../src/shared/types';
import { sma, wilder } from '../src/indicators/math';
import {
  INDICATOR_DEFS,
  MAIN_OVERLAY_IDS,
  computeIndicator,
  defaultIndicatorParams,
} from '../src/indicators/registry';

function makeBars(n: number): KBar[] {
  const out: KBar[] = [];
  let prevClose: number | null = null;
  for (let i = 0; i < n; i++) {
    const close = 10 + 0.18 * i + Math.sin(i * 0.7) * 0.6;
    out.push({
      date: `2025-01-${String((i % 28) + 1).padStart(2, '0')}`,
      open: close,
      high: close + 0.3,
      low: close - 0.3,
      close,
      preclose: i === 0 ? close : prevClose,
      volume: 1000 + i * 10,
      amount: (1000 + i * 10) * close,
      turn: 1.5 + (i % 5) * 0.2,
    });
    prevClose = close;
  }
  return out;
}

function makeNonlinearBars(n: number): KBar[] {
  const out: KBar[] = [];
  let prevClose: number | null = null;
  for (let i = 0; i < n; i++) {
    const close = 20 + i * 0.11 + Math.sin(i * 0.23) * 2.5 + (i % 7) * 0.4;
    out.push({
      date: `2024-${String(Math.floor(i / 28) + 1).padStart(2, '0')}-${String((i % 28) + 1).padStart(2, '0')}`,
      open: close - 0.1,
      high: close + 0.8,
      low: close - 0.7,
      close,
      preclose: i === 0 ? close : prevClose,
      volume: 5000 + ((i * 137) % 900),
      amount: (5000 + ((i * 137) % 900)) * close,
      turn: 0.8 + (i % 11) * 0.15,
    });
    prevClose = close;
  }
  return out;
}

describe('math.ts 基础函数', () => {
  it('sma 基本序列与窗口 null 语义', () => {
    expect(sma([1, 2, 3, 4, 5], 3)).toEqual([null, null, 2, 3, 4]);
    // 窗口内非 null 数 < n 时输出 null
    expect(sma([1, null, 3, 4, 5], 3)).toEqual([null, null, null, null, 4]);
  });

  it('wilder null 语义：种子前 null，种子后 null 延续前值', () => {
    const arr = Array.from({ length: 35 }, (_, i) =>
      i === 0 || i === 15 || i === 22 ? null : 10 + i * 0.3,
    );
    const w = wilder(arr, 5);
    expect(w).toHaveLength(35);
    expect(w.slice(0, 5).every((v) => v === null)).toBe(true);
    expect(w[5]).toBeCloseTo(10.9, 5);
    expect(w[14]).toBeCloseTo(13.080531, 5);
    expect(w[15]).toBeCloseTo(13.080531, 5);
    expect(w[16]).toBeCloseTo(13.424425, 5);
    expect(w[22]).toBeCloseTo(15.042467, 5);
    expect(w[23]).toBeCloseTo(15.413974, 5);
    expect(w[34]).toBeCloseTo(18.975431, 5);
  });
});

describe('computeIndicator 公式与黄金值', () => {
  it('BOLL 中轨等于 SMA20，上下轨间距为 4*std(ddof=1)', () => {
    const bars: KBar[] = Array.from({ length: 30 }, (_, i) => {
      const c = i + 1;
      return { date: `2025-02-${String(i + 1).padStart(2, '0')}`, open: c, high: c, low: c, close: c };
    });
    const spec = computeIndicator('boll', bars, { n: 20, k: 2 });
    expect(spec.kind).toBe('main');
    const mid = spec.lines.find((l) => l.label === 'BOLL中轨' || l.label === 'BOLL中');
    const up = spec.lines.find((l) => l.label === 'BOLL上轨' || l.label === 'BOLL上');
    const dn = spec.lines.find((l) => l.label === 'BOLL下轨' || l.label === 'BOLL下');
    expect(mid).toBeDefined();
    expect(up).toBeDefined();
    expect(dn).toBeDefined();

    const ma20 = sma(bars.map((b) => b.close), 20);
    for (let i = 19; i < 30; i++) {
      expect(mid!.values[i]).toBeCloseTo(ma20[i]!, 12);
      const spacing = up!.values[i]! - dn!.values[i]!;
      expect(Math.abs(spacing - 4 * Math.sqrt(35))).toBeLessThan(1e-8);
      if (spec.band) {
        expect(spec.band.up[i]).toBe(up!.values[i]);
        expect(spec.band.dn[i]).toBe(dn!.values[i]);
      }
    }
    expect(spec.band?.fill).toBeTruthy();
  });

  it('MACD 标题参数、DIF/DEA 线与柱 2*(DIF-DEA)', () => {
    const bars = makeBars(40);
    const custom = computeIndicator('macd', bars, { fast: 6, slow: 13, sig: 5 });
    expect(custom.title).toBe('MACD(6,13,5)');
    const def = computeIndicator('macd', bars);
    expect(def.title).toBe('MACD(12,26,9)');
    expect(def.id).toBe('macd');
    expect(def.kind).toBe('sub');
    expect(def.lines.length).toBeGreaterThanOrEqual(2);
    const dif = def.lines[0].values;
    const dea = def.lines[1].values;
    expect(def.bars).toBeDefined();
    expect(def.bars!.byCandle).toBe(false);
    let nonNullCount = 0;
    for (let i = 0; i < bars.length; i++) {
      if (dif[i] != null && dea[i] != null) {
        nonNullCount++;
        expect(def.bars!.values[i]).toBeCloseTo(2 * (dif[i]! - dea[i]!), 12);
      } else {
        expect(def.bars!.values[i]).toBeNull();
      }
    }
    expect(nonNullCount).toBeGreaterThan(30);
  });

  it('RSI14 对拍 Python 黄金值与固定 Y 域', () => {
    const bars = makeBars(40);
    const spec = computeIndicator('rsi', bars);
    const v = spec.lines[0].values;
    const idx = [14, 15, 25, 39];
    const expected = [78.4165, 75.8349, 76.3815, 85.6071];
    idx.forEach((i, k) => expect(v[i]).toBeCloseTo(expected[k], 3));
    for (let i = 0; i < 14; i++) expect(v[i]).toBeNull();
    expect(spec.domain).toBe('fixed');
    expect(spec.dMin).toBe(0);
    expect(spec.dMax).toBe(100);
    expect(spec.refs?.map((r) => r.v)).toEqual([30, 70]);
  });

  it('ATR14 对拍 Python 黄金值与 0 起 Y 域', () => {
    const bars = makeBars(40);
    const spec = computeIndicator('atr', bars);
    const v = spec.lines[0].values;
    const idx = [13, 14, 25, 39];
    const expected = [0.6753, 0.6699, 0.6618, 0.6844];
    idx.forEach((i, k) => expect(v[i]).toBeCloseTo(expected[k], 3));
    for (let i = 0; i < 13; i++) expect(v[i]).toBeNull();
    expect(spec.domain).toBe('zero');
  });

  it('CCI14 首值在下标 2n-2=26 且对拍 Python 黄金值', () => {
    const bars = makeBars(40);
    const spec = computeIndicator('cci', bars);
    const v = spec.lines[0].values;
    for (let i = 0; i <= 25; i++) expect(v[i]).toBeNull();
    expect(v[13]).toBeNull();
    expect(v[14]).toBeNull();
    expect(v[25]).toBeNull();
    expect(v[26]).toBeCloseTo(57.9421, 3);
    expect(v[27]).toBeCloseTo(83.0998, 3);
    expect(v[39]).toBeCloseTo(83.0598, 3);
    expect(spec.refs?.map((r) => r.v)).toEqual([-100, 100]);
  });

  it('KDJ 默认参数标题与 K/D/J 递推、brank 倒置与 domain', () => {
    const bars = makeBars(40);
    const kdj = computeIndicator('kdj', bars);
    expect(kdj.title).toBe('KDJ(9,3,3)');
    expect(kdj.lines.map((l) => l.label)).toEqual(['K', 'D', 'J']);
    expect(kdj.domain).toBe('kdj');

    const brank = computeIndicator('brank', bars, undefined, {
      rank: bars.map((_, i) => i + 1),
    });
    expect(brank.invertY).toBe(true);
    expect(brank.domain).toBe('rank');
    expect(brank.lines[0].values[0]).toBe(1);
    expect(brank.lines[0].values[39]).toBe(40);

    const noExtra = computeIndicator('bscore', bars);
    expect(noExtra.lines[0].values).toEqual(new Array(bars.length).fill(null));
  });
});

describe('因果性与 warmup 不变性', () => {
  it('MACD 与 MA 在 [120,200) 不受右侧 100 根未来 bar 影响', () => {
    const bars = makeNonlinearBars(300);
    const fullMacd = computeIndicator('macd', bars);
    const partMacd = computeIndicator('macd', bars.slice(0, 200));
    for (let l = 0; l < fullMacd.lines.length; l++) {
      for (let i = 120; i < 200; i++) {
        const pv = partMacd.lines[l].values[i];
        expect(pv).not.toBeNull();
        expect(fullMacd.lines[l].values[i]).toBeCloseTo(pv!, 8);
      }
    }

    const fullMa = computeIndicator('ma', bars);
    const partMa = computeIndicator('ma', bars.slice(0, 200));
    expect(fullMa.lines.map((l) => l.label)).toEqual(['MA5', 'MA10', 'MA20', 'MA60']);
    for (let l = 0; l < fullMa.lines.length; l++) {
      for (let i = 120; i < 200; i++) {
        const pv = partMa.lines[l].values[i];
        expect(pv).not.toBeNull();
        expect(fullMa.lines[l].values[i]).toBeCloseTo(pv!, 12);
      }
    }
  });
});

describe('严格白名单、文案与 null bar 健壮性', () => {
  it('严格 17 项白名单、顺序、sectorOnly 分布与文案不含「因子」', () => {
    const ids = INDICATOR_DEFS.map((d) => d.id);
    expect(ids).toEqual([
      'ma', 'ema', 'boll', 'vol', 'amt', 'turn', 'macd', 'kdj', 'rsi',
      'wr', 'cci', 'bias', 'atr', 'atrp', 'amp', 'bscore', 'brank',
    ]);
    expect(INDICATOR_DEFS).toHaveLength(17);
    INDICATOR_DEFS.slice(0, 15).forEach((d) => expect(d.sectorOnly).not.toBe(true));
    INDICATOR_DEFS.slice(15).forEach((d) => expect(d.sectorOnly).toBe(true));
    for (const d of INDICATOR_DEFS) {
      expect(d.name + d.short + d.desc).not.toContain('因子');
      expect(defaultIndicatorParams(d.id)).toEqual(
        Object.fromEntries(d.params.map((p) => [p.k, p.def])),
      );
    }
    expect(MAIN_OVERLAY_IDS).toEqual(['ma', 'ema', 'boll']);
  });

  it('主图/副图 kind 分类与 MA/EMA 动态线标签', () => {
    const bars = makeBars(80);
    for (const def of INDICATOR_DEFS) {
      const spec = computeIndicator(def.id, bars);
      expect(spec.kind).toBe(def.id === 'ma' || def.id === 'ema' || def.id === 'boll' ? 'main' : 'sub');
    }
    expect(computeIndicator('ma', bars).lines.map((l) => l.label)).toEqual([
      'MA5', 'MA10', 'MA20', 'MA60',
    ]);
    expect(
      computeIndicator('ma', bars, { n1: 3, n2: 8, n3: 21, n4: 55 }).lines.map((l) => l.label),
    ).toEqual(['MA3', 'MA8', 'MA21', 'MA55']);
    expect(computeIndicator('ema', bars).lines.map((l) => l.label)).toEqual([
      'EMA12', 'EMA26', 'EMA50',
    ]);
    expect(defaultIndicatorParams('ema')).toEqual({ n1: 12, n2: 26, n3: 50 });
    expect(
      computeIndicator('ema', bars, { n1: 10, n2: 30, n3: 60 }).lines.map((l) => l.label),
    ).toEqual(['EMA10', 'EMA30', 'EMA60']);
  });

  it('含 null bar 与缺字段 bar 时 17 项指标不抛错、不改入参且数组长度一致', () => {
    const clean = makeBars(60);
    const mixed: (KBar | null)[] = clean.map((b, i) => {
      if (i % 11 === 0) return null;
      if (i % 13 === 0) {
        return { ...b, open: null, high: null, low: null, close: null, volume: null, amount: null, turn: null, preclose: null };
      }
      return { ...b };
    });
    const snapshotBefore = JSON.stringify(mixed);
    for (const def of INDICATOR_DEFS) {
      const spec = computeIndicator(def.id, mixed, undefined, {
        score: [0.5, null, 0.8],
        rank: [1, 2],
      });
      expect(spec.title.length).toBeGreaterThan(0);
      for (const line of spec.lines) {
        expect(line.values).toHaveLength(mixed.length);
        for (const v of line.values) {
          expect(v === null || Number.isFinite(v)).toBe(true);
        }
      }
      if (spec.bars) {
        expect(spec.bars.values).toHaveLength(mixed.length);
        for (const v of spec.bars.values) {
          expect(v === null || Number.isFinite(v)).toBe(true);
        }
      }
      if (spec.band) {
        expect(spec.band.up).toHaveLength(mixed.length);
        expect(spec.band.dn).toHaveLength(mixed.length);
      }
    }
    expect(JSON.stringify(mixed)).toBe(snapshotBefore);
  });
});
