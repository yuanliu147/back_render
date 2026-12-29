import { describe, expect, it } from 'vitest';
import {
  applyInitialWindow,
  computeKlineWindow,
  dragPanKline,
  initialKlineView,
  panKlineX,
  zoomKline,
} from '../src/web/kline/viewState';

describe('批次模式 K 线窗口纯函数', () => {
  it('computeKlineWindow 支持 maxBarIdx 封顶且 sIdx 基于封顶后 e 计算', () => {
    const base = { ...initialKlineView(false), span: 20, shift: 50 };
    expect(computeKlineWindow(base, { dayBarIdx: 100, totalBars: 120, maskFuture: false, maxBarIdx: 30 }))
      .toEqual({ s: 11, e: 30 });
    expect(computeKlineWindow(base, { dayBarIdx: 100, totalBars: 120, maskFuture: false }))
      .toEqual({ s: 100, e: 119 });
    expect(computeKlineWindow(base, { dayBarIdx: 100, totalBars: 120, maskFuture: false, maxBarIdx: 0 }))
      .toEqual({ s: 0, e: 0 });
    expect(computeKlineWindow(base, { dayBarIdx: 100, totalBars: 120, maskFuture: false, maxBarIdx: -1 }))
      .toEqual({ s: 0, e: -1 });
  });

  it('maxBarIdx 截断下 panKlineX 回夹 shift 无右移死区 左移回拉立即生效', () => {
    const ctx = { dayBarIdx: 100, totalBars: 200, maskFuture: false, maxBarIdx: 50 };
    let s = { ...initialKlineView(false), span: 20, shift: 0 };
    for (let i = 0; i < 20; i++) s = panKlineX(s, 10, ctx);
    expect(s.shift).toBe(-55);
    expect(computeKlineWindow(s, ctx).e).toBe(50);
    s = panKlineX(s, -1, ctx);
    expect(s.shift).toBe(-56);
    expect(computeKlineWindow(s, ctx).e).toBe(49);
    const ctx2 = { dayBarIdx: 100, totalBars: 200, maskFuture: false, maxBarIdx: 200 };
    let sl = { ...initialKlineView(false), span: 20, shift: 0 };
    for (let i = 0; i < 30; i++) sl = panKlineX(sl, -10, ctx2);
    expect(sl.shift).toBe(-86);
    expect(computeKlineWindow(sl, ctx2)).toEqual({ s: 0, e: 19 });
    sl = panKlineX(sl, 1, ctx2);
    expect(sl.shift).toBe(-85);
    expect(panKlineX({ ...initialKlineView(false), shift: 3 }, 10).shift).toBe(13);
  });

  it('applyInitialWindow 覆盖目标区间且重置 shift yPan', () => {
    const s = { ...initialKlineView(false), span: 110, shift: 40, yPan: 2.5, accX: 3 };
    const range = { startIdx: 10, endIdx: 30 };
    const ctx = { dayBarIdx: 30, maskFuture: false, maxBarIdx: 35 };
    const res = applyInitialWindow(s, range, 100, ctx);
    expect(res.yPan).toBe(0);
    expect(res.accX).toBe(0);
    expect(res.span).toBe(21);
    expect(res.span).toBeGreaterThanOrEqual(20);
    const w = computeKlineWindow(res, { ...ctx, totalBars: 100 });
    expect(w.e).toBe(30);
    expect(w.s).toBeLessThanOrEqual(10);

    // P3 裁决：窄区间（宽 10 根）span 下限为 20，且 zoom-in 能继续缩小
    const narrow = applyInitialWindow(s, { startIdx: 20, endIdx: 29 }, 100, { dayBarIdx: 30, maskFuture: false });
    expect(narrow.span).toBe(20);
    const zoomed = zoomKline(narrow, 0.8, 0.5, { dayBarIdx: 30, totalBars: 100, maskFuture: false });
    expect(zoomed.span).toBeLessThan(narrow.span);

    const ctx2 = { dayBarIdx: 30, maskFuture: true, maxBarIdx: 22 };
    const res2 = applyInitialWindow(s, range, 100, ctx2);
    expect(computeKlineWindow(res2, { ...ctx2, totalBars: 100 }).e).toBeLessThanOrEqual(22);
  });

  it('zoomKline 带 maxBarIdx 时结果窗口右端不超上限', () => {
    const ctx = { dayBarIdx: 100, totalBars: 200, maskFuture: false, maxBarIdx: 30 };
    const s = { ...initialKlineView(false), span: 150, shift: -20 };
    for (const factor of [0.3, 0.8, 1, 1.25, 3]) {
      for (const anchorFrac of [0, 0.5, 1]) {
        const z = zoomKline(s, factor, anchorFrac, ctx);
        expect(computeKlineWindow(z, ctx).e).toBeLessThanOrEqual(30);
      }
    }
    // 不传 maxBarIdx 时行为保持原样
    const plainCtx = { dayBarIdx: 100, totalBars: 200, maskFuture: false };
    expect(zoomKline(s, 0.8, 0.5, plainCtx)).toEqual(zoomKline(s, 0.8, 0.5, { ...plainCtx, maxBarIdx: null }));
  });

  it('dragPanKline 从起点累计位移 横纵同时平移并限幅', () => {
    const s = { ...initialKlineView(false), shift: 7, yPan: 1.2, accX: 0.3 };
    const start = { shift: 0, yPan: 0, accX: 0 };
    const res = dragPanKline(s, start, -2, -0.5);
    expect(res.shift).toBe(-2);
    expect(res.yPan).toBe(-0.5);

    const again = dragPanKline(res, start, -5, 1);
    expect(again.shift).toBe(-5);
    expect(again.yPan).toBe(1);
    expect(s.shift).toBe(7);

    expect(dragPanKline(s, start, 0, -100).yPan).toBe(-3);
    expect(dragPanKline(s, start, 0, 100).yPan).toBe(3);

    const frac = dragPanKline(s, start, -0.6, 0);
    expect(frac.shift).toBe(0);
    expect(frac.accX).toBeCloseTo(-0.6, 12);

    const capped = dragPanKline(s, start, 500, 0, { dayBarIdx: 100, totalBars: 200, maskFuture: false, maxBarIdx: 30 });
    expect(computeKlineWindow(capped, { dayBarIdx: 100, totalBars: 200, maskFuture: false, maxBarIdx: 30 }).e)
      .toBeLessThanOrEqual(30);
  });
});
