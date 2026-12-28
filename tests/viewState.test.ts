// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type { IndicatorId } from '../src/indicators/types';
import type { PositionSnapshot, Trade } from '../src/shared/types';
import {
  addSubId,
  computeKlineWindow,
  computeTradeOverlays,
  initialKlineView,
  panKlineX,
  panKlineY,
  removeSubId,
  setSubParams,
  soloSub,
  toggleLineOff,
  toggleMainId,
  togglePinSub,
  zoomKline,
  type KlineViewState,
} from '../src/web/kline/viewState';
import {
  clampBrushWindow,
  ensureCursorInBrush,
  findTradeStepIndex,
  idxFromClientX,
  stepBrushView,
} from '../src/web/timeAxis/timelineMath';

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

function expectBrushInvariants(w: { viewS: number; viewE: number }): void {
  expect(w.viewS).toBeGreaterThanOrEqual(0);
  expect(w.viewS).toBeLessThan(w.viewE);
  expect(w.viewE).toBeLessThanOrEqual(1);
  expect(w.viewE - w.viewS).toBeGreaterThanOrEqual(0.005 - 1e-12);
}

describe('KlineViewState 初始值与指标显隐', () => {
  it('1. initialKlineView 非板块与板块有/无排名默认值正确且互不共享引用', () => {
    const s = initialKlineView(false);
    expect(s).toEqual({
      span: 110,
      shift: 0,
      accX: 0,
      yPan: 0,
      mainIds: ['ma'],
      lineOff: {},
      params: {},
      subIds: ['vol', 'macd'],
      viewSubs: ['macd'],
      stageSize: 'normal',
      priceMode: 'raw',
    });

    const board = initialKlineView(true, true);
    expect(board.subIds).toEqual(['brank', 'vol', 'macd']);
    expect(board.viewSubs).toEqual(['brank']);

    const boardNoRank = initialKlineView(true, false);
    expect(boardNoRank.subIds).toEqual(['vol', 'macd']);
    expect(boardNoRank.viewSubs).toEqual(['macd']);

    expect(initialKlineView(false, true).subIds).toEqual(['vol', 'macd']);
    expect(initialKlineView(false).mainIds).not.toBe(s.mainIds);
  });

  it('toggleMainId 只在 ma/ema/boll 白名单内切换且不可变', () => {
    const s0 = deepFreeze(initialKlineView(false));
    const s1 = toggleMainId(s0, 'ema');
    expect(s1).not.toBe(s0);
    expect(s1.mainIds).not.toBe(s0.mainIds);
    expect(s1.mainIds).toEqual(['ma', 'ema']);

    const s2 = toggleMainId(s1, 'ma');
    expect(s2.mainIds).toEqual(['ema']);
    expect(s0.mainIds).toEqual(['ma']);

    const nonWhiteList = toggleMainId(s0, 'macd' as IndicatorId);
    expect(nonWhiteList).not.toBe(s0);
    expect(nonWhiteList.mainIds).toEqual(['ma']);
  });

  it('2. togglePinSub 钉住追加、最多 3 个挤掉最早、仅剩 1 个时取消不变', () => {
    const s0 = deepFreeze(initialKlineView(false));
    expect(s0.viewSubs).toEqual(['macd']);

    const s1 = togglePinSub(s0, 'vol');
    expect(s1).not.toBe(s0);
    expect(s1.viewSubs).toEqual(['macd', 'vol']);
    expect(s1.viewSubs).not.toBe(s0.viewSubs);

    const s2 = togglePinSub(s1, 'kdj');
    expect(s2.viewSubs).toEqual(['macd', 'vol', 'kdj']);

    const s3 = togglePinSub(s2, 'rsi');
    expect(s3.viewSubs).toHaveLength(3);
    expect(s3.viewSubs).toEqual(['vol', 'kdj', 'rsi']);
    expect(s2.viewSubs).toEqual(['macd', 'vol', 'kdj']);

    // 已在多显集合中的再点圆点 -> 移除
    const s4 = togglePinSub(s3, 'kdj');
    expect(s4.viewSubs).toEqual(['vol', 'rsi']);

    // 仅剩 1 个时再钉 -> 不变，但返回新对象/新数组
    const onlyOne = { ...s4, viewSubs: ['macd'] as IndicatorId[] };
    const pinnedOnly = togglePinSub(onlyOne, 'macd');
    expect(pinnedOnly).not.toBe(onlyOne);
    expect(pinnedOnly.viewSubs).not.toBe(onlyOne.viewSubs);
    expect(pinnedOnly.viewSubs).toEqual(['macd']);
    // 钉住不改 subIds
    expect(s3.subIds).toEqual(s0.subIds);
  });

  it('soloSub 只单显不改 subIds；removeSubId 同步移除并在需要时补 subIds[0]', () => {
    const s0 = deepFreeze({
      ...initialKlineView(false),
      subIds: ['vol', 'macd', 'kdj'] as IndicatorId[],
      viewSubs: ['vol', 'macd'] as IndicatorId[],
    });

    const solo = soloSub(s0, 'kdj');
    expect(solo).not.toBe(s0);
    expect(solo.viewSubs).toEqual(['kdj']);
    expect(solo.subIds).toEqual(['vol', 'macd', 'kdj']);

    const soloOutsideTabs = soloSub(s0, 'rsi');
    expect(soloOutsideTabs.viewSubs).toEqual(['rsi']);
    expect(soloOutsideTabs.subIds).toEqual(['vol', 'macd', 'kdj']);

    // 移除后 viewSubs 仍非空 -> 不补
    const remOne = removeSubId(s0, 'macd');
    expect(remOne.subIds).toEqual(['vol', 'kdj']);
    expect(remOne.viewSubs).toEqual(['vol']);

    // 移除后 viewSubs 变空而 subIds 非空 -> 补新 subIds[0]
    const soloVol = { ...s0, viewSubs: ['vol'] as IndicatorId[] };
    const remFallback = removeSubId(soloVol, 'vol');
    expect(remFallback.subIds).toEqual(['macd', 'kdj']);
    expect(remFallback.viewSubs).toEqual(['macd']);

    // 全部删光 -> 允许空舞台
    const oneLeft = {
      ...s0,
      subIds: ['macd'] as IndicatorId[],
      viewSubs: ['macd'] as IndicatorId[],
    };
    const remAll = removeSubId(oneLeft, 'macd');
    expect(remAll.subIds).toEqual([]);
    expect(remAll.viewSubs).toEqual([]);

    const remMissing = removeSubId(s0, 'rsi');
    expect(remMissing).not.toBe(s0);
    expect(remMissing.subIds).toEqual(['vol', 'macd', 'kdj']);
    expect(remMissing.viewSubs).toEqual(['vol', 'macd']);
  });

  it('addSubId 去重追加 subIds 并单显新选指标', () => {
    const s0 = deepFreeze(initialKlineView(false));
    const s1 = addSubId(s0, 'kdj');
    expect(s1.subIds).toEqual(['vol', 'macd', 'kdj']);
    expect(s1.viewSubs).toEqual(['kdj']);

    const already = { ...s1, viewSubs: ['vol'] as IndicatorId[] };
    const s2 = addSubId(already, 'macd');
    expect(s2.subIds).toEqual(['vol', 'macd', 'kdj']);
    expect(s2.subIds).toHaveLength(3);
    expect(s2.viewSubs).toEqual(['macd']);
  });

  it('setSubParams 合并参数且 clone 入参；toggleLineOff 翻转单线显隐', () => {
    const base = initialKlineView(false);
    const withMa = setSubParams(base, 'ma', { n1: 5, n2: 10 });
    const patch = { fast: 12, slow: 26 };
    const withMacd = setSubParams(withMa, 'macd', patch);
    patch.fast = 99;

    expect(withMa.params).toEqual({ ma: { n1: 5, n2: 10 } });
    expect(base.params).toEqual({});
    expect(withMacd.params).toEqual({ ma: { n1: 5, n2: 10 }, macd: { fast: 12, slow: 26 } });

    const updated = setSubParams(withMa, 'ma', { n1: 8 });
    expect(updated.params).toEqual({ ma: { n1: 8 } });

    const off1 = toggleLineOff(base, 'MA5');
    expect(off1.lineOff['MA5']).toBe(true);
    const off2 = toggleLineOff(off1, 'MA5');
    expect(off2.lineOff['MA5']).toBe(false);
    expect(base.lineOff).toEqual({});
  });
});

describe('K 线平移、缩放与窗口几何', () => {
  it('panKlineX 累加 shift、accX 累积小数余量且不硬切遮罩偏移', () => {
    const s0 = deepFreeze(initialKlineView(false));
    const p1 = panKlineX(s0, 50);
    expect(p1.shift).toBe(50);
    expect(p1.accX).toBe(0);
    expect(s0.shift).toBe(0);

    const f1 = panKlineX(s0, 0.6);
    expect(f1.shift).toBe(0);
    expect(f1.accX).toBeCloseTo(0.6, 12);
    const f2 = panKlineX(f1, 0.6);
    expect(f2.shift).toBe(1);
    expect(f2.accX).toBeCloseTo(0.2, 12);

    const n1 = panKlineX(s0, -0.7);
    expect(n1.shift).toBe(0);
    const n2 = panKlineX(n1, -0.7);
    expect(n2.shift).toBe(-1);
    expect(n2.accX).toBeCloseTo(-0.4, 12);
  });

  it('3. panKlineY 夹紧在 [-3, 3] 且普通滚轮步长适中', () => {
    const s0 = initialKlineView(false);
    expect(panKlineY(s0, -1000).yPan).toBeGreaterThanOrEqual(-3);
    expect(panKlineY(s0, -1000).yPan).toBe(-3);
    expect(panKlineY(s0, 100000).yPan).toBeLessThanOrEqual(3);
    expect(panKlineY(s0, 100000).yPan).toBe(3);
    expect(panKlineY(s0, 120).yPan).toBeCloseTo(0.6, 12);
    expect(panKlineY(s0, -120).yPan).toBeCloseTo(-0.6, 12);
    expect(s0.yPan).toBe(0);
  });

  it('3. zoomKline 以锚点缩放 110->88 且锚点屏幕相对位置偏差 < 0.02', () => {
    const ctx = { dayBarIdx: 100, totalBars: 200, maskFuture: false };
    const s = initialKlineView(false);
    const before = computeKlineWindow(s, ctx);
    // spanEff=110, defEnd=min(199, 100+round(109*0.28)=131)=131, sIdx=131-110+1=22
    expect(before).toEqual({ s: 22, e: 131 });

    const z = zoomKline(s, 0.8, 0.5, ctx);
    expect(z).not.toBe(s);
    expect(z.span).toBe(88);
    expect(s.span).toBe(110);

    const after = computeKlineWindow(z, ctx);
    // aIdx=22+0.5*109=76.5；newSpan=88 -> eNew=round(76.5+43.5)=120；defEndNew=100+round(87*0.28)=124 -> shift=-4
    expect(after).toEqual({ s: 33, e: 120 });
    const anchorBefore = before.s + 0.5 * (before.e - before.s);
    const posAfter = (anchorBefore - after.s) / (after.e - after.s);
    expect(Math.abs(posAfter - 0.5)).toBeLessThan(0.02);
  });

  it('3. zoomKline 极端 factor 夹紧 span 到 [15,600] 并保持常见锚点', () => {
    const ctx = { dayBarIdx: 300, totalBars: 1000, maskFuture: false };
    for (const factor of [0.01, 0.0001, 100, 1e6]) {
      const z = zoomKline(initialKlineView(false), factor, 0.35, ctx);
      expect(z.span).toBeGreaterThanOrEqual(15);
      expect(z.span).toBeLessThanOrEqual(600);
    }

    for (const anchorFrac of [0, 0.25, 0.5, 0.8]) {
      const s = { ...initialKlineView(false), span: 160, shift: -20 };
      const w0 = computeKlineWindow(s, ctx);
      const z = zoomKline(s, 1.25, anchorFrac, ctx);
      expect(z.span).toBe(200);
      const w1 = computeKlineWindow(z, ctx);
      const anchorBar = w0.s + anchorFrac * (w0.e - w0.s);
      const pos = (anchorBar - w1.s) / (w1.e - w1.s);
      expect(Math.abs(pos - anchorFrac)).toBeLessThan(0.02);
    }
  });

  it('zoomKline 在遮罩窗口与空窗口下不除零且遮罩右端不越游标', () => {
    const maskCtx = { dayBarIdx: 200, totalBars: 500, maskFuture: true };
    const s = initialKlineView(false);
    const w0 = computeKlineWindow(s, maskCtx);
    expect(w0).toEqual({ s: 91, e: 200 });

    const z = zoomKline(s, 0.8, 0.5, maskCtx);
    // 遮罩下 defEnd 恒为 dayBarIdx=200，eNew=189 -> shift=-11，同时锚点仍精确 0.5
    expect(z.span).toBe(88);
    expect(z.shift).toBe(-11);
    const w1 = computeKlineWindow(z, maskCtx);
    expect(w1).toEqual({ s: 102, e: 189 });
    expect(w1.e).toBeLessThanOrEqual(maskCtx.dayBarIdx);
    const aIdx = w0.s + 0.5 * (w0.e - w0.s);
    expect(Math.abs((aIdx - w1.s) / (w1.e - w1.s) - 0.5)).toBeLessThan(0.02);

    const emptyCtx = { dayBarIdx: -1, totalBars: 500, maskFuture: true };
    const emptyZ = zoomKline({ ...s, shift: 37 }, 100, 0.5, emptyCtx);
    expect(emptyZ.span).toBe(600);
    expect(Number.isFinite(emptyZ.shift)).toBe(true);
    expect(emptyZ.shift).toBe(37);
    const tinyTotal = zoomKline(s, 0.01, 0.5, { dayBarIdx: 0, totalBars: 0, maskFuture: false });
    expect(tinyTotal.span).toBe(15);
    expect(Number.isFinite(tinyTotal.shift)).toBe(true);
  });

  it('4. computeKlineWindow 遮罩未来铁律与边界夹紧', () => {
    const s = initialKlineView(false);
    const maskOpts = { dayBarIdx: 100, totalBars: 500, maskFuture: true };
    const w0 = computeKlineWindow(s, maskOpts);
    expect(w0.e).toBe(100);
    expect(w0.s).toBe(0);

    const rightPanned = panKlineX(s, 50);
    expect(rightPanned.shift).toBe(50);
    const wRightMask = computeKlineWindow(rightPanned, maskOpts);
    expect(wRightMask.e).toBe(100);
    expect(wRightMask.s).toBeLessThanOrEqual(wRightMask.e);
    expect(wRightMask.e).toBeLessThanOrEqual(maskOpts.dayBarIdx);

    const wRightUnmasked = computeKlineWindow(rightPanned, { ...maskOpts, maskFuture: false });
    expect(wRightUnmasked.e).toBeGreaterThan(100);
    expect(wRightUnmasked.e).toBeLessThanOrEqual(499);

    // 大幅向左平移也不能让窗口出现负下标或 e > dayBarIdx
    const wLeftMask = computeKlineWindow(panKlineX(s, -5000), maskOpts);
    expect(wLeftMask).toEqual({ s: 0, e: 0 });

    const beforeListing = computeKlineWindow(s, { dayBarIdx: -1, totalBars: 500, maskFuture: true });
    expect(beforeListing).toEqual({ s: 0, e: -1 });
    expect(beforeListing.e).toBeLessThan(beforeListing.s);

    const beforeListingUnmasked = computeKlineWindow(s, { dayBarIdx: -1, totalBars: 500, maskFuture: false });
    expect(beforeListingUnmasked.s).toBeGreaterThanOrEqual(0);
    expect(beforeListingUnmasked.s).toBeLessThan(beforeListingUnmasked.e);
    expect(beforeListingUnmasked.e).toBeLessThanOrEqual(499);

    expect(computeKlineWindow(s, { dayBarIdx: 0, totalBars: 500, maskFuture: true })).toEqual({ s: 0, e: 0 });
    expect(computeKlineWindow(s, { dayBarIdx: 10, totalBars: 0, maskFuture: false })).toEqual({ s: 0, e: -1 });
    expect(computeKlineWindow(s, { dayBarIdx: 10, totalBars: -5, maskFuture: true })).toEqual({ s: 0, e: -1 });
  });
});

describe('computeTradeOverlays 交易与持仓叠加', () => {
  const barDates = [
    '2023-01-02',
    '2023-01-10',
    '2023-01-15',
    '2023-01-20',
    '2023-01-25',
    '2023-02-01',
    '2023-12-01',
    '2023-12-29',
  ];
  const bars = barDates.map((date, i) => ({ date, low: 9 + i, high: 20 + i }));
  const priceAt = (_date: string, raw: number) => raw * 1.5;

  const trades: Trade[] = [
    {
      id: 't1',
      type: 'stock',
      code: '600000',
      buyDate: '2023-01-10',
      sellDate: '2023-01-20',
      buyPrice: 10,
      sellPrice: 12,
      shares: 100,
      pnlNet: 200,
      exitReason: '止盈',
    },
    {
      id: 't2',
      type: 'stock',
      code: '600000',
      buyDate: '2023-01-25',
      sellDate: null,
      buyPrice: 11,
      shares: 200,
    },
  ];

  it('5. maskFuture=true 时隐藏未来买卖点并把持仓区间右端截断到 cursorDate', () => {
    const posAtCursor = { type: 'stock' as const, code: '600000', costPrice: 10.5 };
    const out = computeTradeOverlays({
      trades: deepFreeze(trades),
      code: '600000',
      assetType: 'stock',
      positions: [],
      posAtCursor: deepFreeze(posAtCursor),
      cursorDate: '2023-01-15',
      maskFuture: true,
      bars,
      priceAt,
    });

    expect(out.buys).toHaveLength(1);
    expect(out.buys.map((b) => b.date)).toEqual(['2023-01-10']);
    expect(out.buys[0].price).toBe(15); // priceAt('2023-01-10', 10)
    expect(typeof out.buys[0].info).toBe('string');
    expect(out.buys[0].info.length).toBeGreaterThan(0);

    expect(out.sells).toEqual([]);
    expect(out.bands.length).toBeGreaterThanOrEqual(1);
    expect(out.bands[0]).toEqual({ startDate: '2023-01-10', endDate: '2023-01-15' });
    expect(out.bands).toEqual([{ startDate: '2023-01-10', endDate: '2023-01-15' }]);
    expect(out.costLines).toEqual([priceAt('2023-01-15', 10.5)]);

    expect(
      computeTradeOverlays({
        trades,
        code: '600000',
        assetType: 'stock',
        positions: [],
        posAtCursor: { type: 'stock', code: '600000', costPrice: null },
        cursorDate: '2023-01-15',
        maskFuture: true,
        bars,
        priceAt,
      }).costLines,
    ).toEqual([]);
    expect(
      computeTradeOverlays({
        trades,
        code: '600000',
        assetType: 'stock',
        positions: [],
        posAtCursor: undefined,
        cursorDate: '2023-01-15',
        maskFuture: true,
        bars,
        priceAt,
      }).costLines,
    ).toEqual([]);
  });

  it('5. maskFuture=false 时返回历史全量叠加但不超过 bars 自然范围（dataEndDate）', () => {
    const extra: Trade[] = [
      ...trades,
      { code: '600000', type: 'stock', buyDate: '2024-01-05', sellDate: null, buyPrice: 20 },
      { code: '600000', type: 'stock', buyDate: '2023-12-01', sellDate: '2024-01-10', buyPrice: 18, sellPrice: 21 },
    ];
    const out = computeTradeOverlays({
      trades: extra,
      code: '600000',
      assetType: 'stock',
      positions: [],
      posAtCursor: undefined,
      cursorDate: '2023-01-15',
      maskFuture: false,
      bars,
      priceAt,
    });

    expect(out.buys.map((b) => b.date)).toEqual(['2023-01-10', '2023-01-25', '2023-12-01']);
    expect(out.sells.map((s) => s.date)).toEqual(['2023-01-20']);
    expect(out.sells[0].price).toBe(18); // priceAt('2023-01-20', 12)
    for (const d of [...out.buys.map((b) => b.date), ...out.sells.map((s) => s.date)]) {
      expect(d <= '2023-12-31').toBe(true);
      expect(d <= '2023-12-29').toBe(true);
    }
    for (const band of out.bands) {
      expect(band.startDate <= '2023-12-31').toBe(true);
      expect(band.endDate <= '2023-12-31').toBe(true);
      expect(band.endDate <= '2023-12-29').toBe(true);
      expect(band.startDate <= band.endDate).toBe(true);
    }
    expect(out.bands[0]).toEqual({ startDate: '2023-01-10', endDate: '2023-01-20' });
  });

  it('computeTradeOverlays 按 code 与 assetType（t.type 缺省视为 stock）过滤并处理无 bars 边界', () => {
    const mixed: Trade[] = [
      ...trades,
      { code: '000001', type: 'stock', buyDate: '2023-01-10', sellDate: '2023-01-15', buyPrice: 7, sellPrice: 8 },
      { code: '600000', type: 'board', buyDate: '2023-01-10', sellDate: '2023-01-15', buyPrice: 3, sellPrice: 4 },
      { code: '600000', buyDate: '2023-01-02', sellDate: '2023-01-20', buyPrice: 8, sellPrice: null }, // type 缺省 -> stock，sellPrice 空回退 high
    ];
    const stockOut = computeTradeOverlays({
      trades: mixed,
      code: '600000',
      assetType: 'stock',
      positions: [],
      posAtCursor: undefined,
      cursorDate: '2023-12-31',
      maskFuture: false,
      bars,
      priceAt,
    });
    expect(stockOut.buys.map((b) => b.date)).toEqual(['2023-01-02', '2023-01-10', '2023-01-25']);
    expect(stockOut.sells.map((s) => s.date)).toEqual(['2023-01-20', '2023-01-20']);
    // 两个 01-20 卖点：未指定 type 的回退到 bars 在 01-20 的 high=23 -> 34.5，t1 为 12*1.5=18
    expect(stockOut.sells.map((s) => s.price).sort((a, b) => a - b)).toEqual([18, 34.5]);

    const boardOut = computeTradeOverlays({
      trades: mixed,
      code: '600000',
      assetType: 'board',
      positions: [],
      posAtCursor: undefined,
      cursorDate: '2023-12-31',
      maskFuture: false,
      bars,
      priceAt,
    });
    expect(boardOut.buys.map((b) => b.date)).toEqual(['2023-01-10']);
    expect(boardOut.buys[0].price).toBe(4.5);

    // 买入价缺失时回退当日 K 线 low
    const noBuyPrice = computeTradeOverlays({
      trades: [{ code: '600000', buyDate: '2023-01-10', sellDate: null, buyPrice: null }],
      code: '600000',
      assetType: 'stock',
      positions: [],
      posAtCursor: undefined,
      cursorDate: '2023-12-31',
      maskFuture: false,
      bars,
      priceAt,
    });
    expect(noBuyPrice.buys[0].price).toBe(10 * 1.5); // low(2023-01-10)=10

    // bars 为空或日期早于首根 bar：无 K 线可锚定的点与波段为空，成本线仍由 posAtCursor 决定
    const noBars = computeTradeOverlays({
      trades,
      code: '600000',
      assetType: 'stock',
      positions: [],
      posAtCursor: { type: 'stock', code: '600000', costPrice: 10 },
      cursorDate: '2023-01-15',
      maskFuture: true,
      bars: [],
      priceAt,
    });
    expect(noBars).toEqual({ buys: [], sells: [], bands: [], costLines: [15] });

    const earlyBuy = computeTradeOverlays({
      trades: [{ code: '600000', buyDate: '2022-12-01', sellDate: '2022-12-20', buyPrice: 5, sellPrice: 6 }],
      code: '600000',
      assetType: 'stock',
      positions: [],
      posAtCursor: undefined,
      cursorDate: '2023-12-31',
      maskFuture: false,
      bars,
      priceAt,
    });
    expect(earlyBuy.buys).toEqual([]);
    expect(earlyBuy.sells).toEqual([]);
    expect(earlyBuy.bands).toEqual([]);
  });

  it('computeTradeOverlays 从 positions 稀疏快照还原连续持有区间并与 trades 合并', () => {
    const positions: PositionSnapshot[] = [
      { date: '2023-01-02', items: [] },
      { date: '2023-01-10', items: [{ type: 'stock', code: '600000', costPrice: 10 }] },
      // 权重变化但仍在持仓，不能切断区间
      { date: '2023-01-15', items: [{ type: 'stock', code: '600000', costPrice: 10, weight: 0.3 }] },
      // 01-20 收盘已不再持有 -> 上一段结束于不再持有前一日 01-19
      { date: '2023-01-20', items: [] },
      { date: '2023-01-25', items: [{ type: 'stock', code: '600000', costPrice: 11 }] },
      {
        date: '2023-02-01',
        items: [
          { type: 'stock', code: '600000', costPrice: 11 },
          { type: 'board', code: '600000', costPrice: 5 },
        ],
      },
      { date: '2023-12-01', items: [{ type: 'stock', code: '600000', costPrice: 18 }] },
    ];
    const unmasked = computeTradeOverlays({
      trades: [],
      code: '600000',
      assetType: 'stock',
      positions,
      posAtCursor: undefined,
      cursorDate: '2023-12-31',
      maskFuture: false,
      bars,
      priceAt,
    });
    expect(unmasked.bands).toEqual([
      { startDate: '2023-01-10', endDate: '2023-01-19' },
      { startDate: '2023-01-25', endDate: '2023-12-29' }, // 01-25 起的个股持仓持续持有至 bars 末
    ]);

    const masked = computeTradeOverlays({
      trades: [],
      code: '600000',
      assetType: 'stock',
      positions,
      posAtCursor: undefined,
      cursorDate: '2023-01-26',
      maskFuture: true,
      bars,
      priceAt,
    });
    expect(masked.bands).toEqual([
      { startDate: '2023-01-10', endDate: '2023-01-19' },
      { startDate: '2023-01-25', endDate: '2023-01-26' },
    ]);

    // 显式 positions 晚于 buyDate 首次出现时，结合 trades 的起始 buyDate 不截断；重叠区间合并为一段
    const both = computeTradeOverlays({
      trades: [trades[0]],
      code: '600000',
      assetType: 'stock',
      positions,
      posAtCursor: undefined,
      cursorDate: '2023-12-31',
      maskFuture: false,
      bars,
      priceAt,
    });
    expect(both.bands[0]).toEqual({ startDate: '2023-01-10', endDate: '2023-01-20' });
    expect(both.bands.filter((b) => b.startDate === '2023-01-10')).toHaveLength(1);

    // 买点早于 bars 首日：波段起点夹到首根 bar 日期，bars 首日之后才出现持仓的快照也正确成段
    const earlySnap = computeTradeOverlays({
      trades: [],
      code: '600000',
      assetType: 'stock',
      positions: [
        { date: '2022-12-01', items: [{ type: 'stock', code: '600000' }] },
        { date: '2023-01-15', items: [] },
      ],
      posAtCursor: undefined,
      cursorDate: '2023-12-31',
      maskFuture: false,
      bars,
      priceAt,
    });
    expect(earlySnap.bands).toEqual([{ startDate: '2023-01-02', endDate: '2023-01-14' }]);
  });
});

describe('timelineMath 主时间轴与 brush 纯函数', () => {
  it('6. idxFromClientX 左/右边缘、中点、越界与奇数跨度整数映射正确', () => {
    const rectLeft = 0;
    const rectWidth = 1000;
    const padL = 58;
    const padR = 22;
    const w = 1000 - 58 - 22; // 920
    expect(idxFromClientX(rectLeft + padL, rectLeft, rectWidth, padL, padR, 10, 50)).toBe(10);
    expect(idxFromClientX(rectLeft + padL + w, rectLeft, rectWidth, padL, padR, 10, 50)).toBe(50);
    expect(idxFromClientX(rectLeft + padL + w * 0.5, rectLeft, rectWidth, padL, padR, 10, 50)).toBe(30);
    expect(idxFromClientX(58 + (1000 - 58 - 22) * 0.5, 0, 1000, 58, 22, 3, 14)).toBe(Math.round(3 + 11 * 0.5));

    // 鼠标在绘图区之外夹紧到 [s, e]
    expect(idxFromClientX(-999, rectLeft, rectWidth, padL, padR, 10, 50)).toBe(10);
    expect(idxFromClientX(5000, rectLeft, rectWidth, padL, padR, 10, 50)).toBe(50);
    expect(idxFromClientX(rectLeft, rectLeft, rectWidth, padL, padR, 7, 9)).toBe(7);
    expect(idxFromClientX(rectLeft + rectWidth, rectLeft, rectWidth, padL, padR, 7, 9)).toBe(9);

    // 绘图宽度非正时用最大 1px 兜底，不产生 NaN
    const narrow = idxFromClientX(100, 0, 30, 58, 22, 4, 20);
    expect(Number.isInteger(narrow)).toBe(true);
    expect(narrow).toBeGreaterThanOrEqual(4);
    expect(narrow).toBeLessThanOrEqual(20);
  });

  it('clampBrushWindow 保证 0 <= viewS < viewE <= 1 且最小跨度 0.005', () => {
    expect(clampBrushWindow(-0.2, 1.4)).toEqual({ viewS: 0, viewE: 1 });
    expect(clampBrushWindow(0, 0)).toEqual({ viewS: 0, viewE: 0.005 });

    for (const [a, b] of [
      [0.5, 0.501],
      [0.999, 1],
      [0.8, 0.2],
      [-1, -0.5],
      [1.2, 3],
      [0.4, 0.4],
    ]) {
      expectBrushInvariants(clampBrushWindow(a, b));
    }
    const rightNarrow = clampBrushWindow(0.999, 1);
    expect(rightNarrow.viewE).toBe(1);
    expect(rightNarrow.viewS).toBeCloseTo(0.995, 12);
  });

  it('stepBrushView 支持 left/right/zoomIn/zoomOut/center 并经 clampBrushWindow 夹紧', () => {
    const leftDefault = stepBrushView(0.25, 0.75, { type: 'left' });
    expect(leftDefault.viewS).toBeCloseTo(0.15, 12);
    expect(leftDefault.viewE).toBeCloseTo(0.65, 12);
    const rightDefault = stepBrushView(0.25, 0.75, { type: 'right' });
    expect(rightDefault.viewS).toBeCloseTo(0.35, 12);
    expect(rightDefault.viewE).toBeCloseTo(0.85, 12);
    // 指定步长平移撞边界时保持窗口宽度
    expect(stepBrushView(0.25, 0.75, { type: 'left', value: 0.5 })).toEqual({ viewS: 0, viewE: 0.5 });
    const rightEdge = stepBrushView(0.25, 0.75, { type: 'right', value: 0.5 });
    expect(rightEdge.viewS).toBeCloseTo(0.5, 12);
    expect(rightEdge.viewE).toBeCloseTo(1, 12);

    // zoomIn 默认乘数 0.8、zoomOut 默认 1.25，value 直接作为宽度乘数
    const zIn = stepBrushView(0.25, 0.75, { type: 'zoomIn' });
    expect(zIn.viewS).toBeCloseTo(0.3, 12);
    expect(zIn.viewE).toBeCloseTo(0.7, 12);
    expect(stepBrushView(0.25, 0.75, { type: 'zoomIn', value: 0.5 })).toEqual({ viewS: 0.375, viewE: 0.625 });
    const zOut = stepBrushView(0.25, 0.75, { type: 'zoomOut', value: 2 });
    expect(zOut).toEqual({ viewS: 0, viewE: 1 });
    expect(stepBrushView(0.4, 0.6, { type: 'zoomOut' }).viewE).toBeGreaterThan(0.6);

    // center 的 value 为目标中心比例（缺省 0.5），保持原窗口宽度
    const c1 = stepBrushView(0.2, 0.4, { type: 'center', value: 0.8 });
    expect(c1.viewS).toBeCloseTo(0.7, 12);
    expect(c1.viewE).toBeCloseTo(0.9, 12);
    const c2 = stepBrushView(0.2, 0.4, { type: 'center', value: 1 });
    expect(c2.viewS).toBeCloseTo(0.8, 12);
    expect(c2.viewE).toBeCloseTo(1, 12);
    const cDefault = stepBrushView(0.2, 0.4, { type: 'center' });
    expect(cDefault.viewS).toBeCloseTo(0.4, 12);
    expect(cDefault.viewE).toBeCloseTo(0.6, 12);

    for (const action of [
      { type: 'left', value: 99 },
      { type: 'right', value: 99 },
      { type: 'zoomIn', value: 0.00001 },
      { type: 'zoomOut', value: 100 },
      { type: 'center', value: -5 },
      { type: 'center', value: 5 },
    ] as const) {
      expectBrushInvariants(stepBrushView(-0.5, 0.001, action));
    }
  });

  it('6. findTradeStepIndex 前后跳转跳过非调仓日、不含 fromIdx 本身且到尽头停在原地', () => {
    const flags = [true, false, true, false, false, true];
    expect(findTradeStepIndex(flags, 2, 1)).toBe(5);
    expect(findTradeStepIndex(flags, 1, 1)).toBe(2);
    expect(findTradeStepIndex(flags, 2, -1)).toBe(0);
    expect(findTradeStepIndex(flags, 5, -1)).toBe(2);
    expect(findTradeStepIndex(flags, 0, -1)).toBe(0);
    expect(findTradeStepIndex(flags, 5, 1)).toBe(5);
    expect(findTradeStepIndex([false, false], 0, 1)).toBe(0);
    expect(findTradeStepIndex([], 0, 1)).toBe(0);
    // flags[fromIdx] 自身为 true 也不会原地重复返回
    expect(findTradeStepIndex([true, true], 0, 1)).toBe(1);
  });

  it('6.5 ensureCursorInBrush 游标越右/左界平移窗口保持宽度，已在窗口内原样返回', () => {
    const moved = ensureCursorInBrush(0, 0.1, 50, 101);
    expect(Math.abs(moved.viewE - moved.viewS - 0.1)).toBeLessThan(1e-9);
    expect(moved.viewS).toBeLessThanOrEqual(0.5);
    expect(moved.viewE).toBeGreaterThanOrEqual(0.5);
    expect(moved.viewS).toBeCloseTo(0.42, 12);
    expect(moved.viewE).toBeCloseTo(0.52, 12);

    expect(ensureCursorInBrush(0.2, 0.5, 30, 101)).toEqual({ viewS: 0.2, viewE: 0.5 });
    // 边界恰好等于 viewS / viewE 也算在窗口内
    expect(ensureCursorInBrush(0.2, 0.5, 20, 101)).toEqual({ viewS: 0.2, viewE: 0.5 });
    expect(ensureCursorInBrush(0.2, 0.5, 50, 101)).toEqual({ viewS: 0.2, viewE: 0.5 });

    // 越左界 -> 游标落在新窗口约 20% 处：nS = u - 0.2*w = 0.1 - 0.02 = 0.08
    const leftMoved = ensureCursorInBrush(0.5, 0.6, 10, 101);
    expect(leftMoved.viewS).toBeCloseTo(0.08, 12);
    expect(leftMoved.viewE).toBeCloseTo(0.18, 12);

    // 左右尽头夹紧到 [0, 1-w]
    const leftClamped = ensureCursorInBrush(0.5, 0.6, 0, 101);
    expect(leftClamped.viewS).toBe(0);
    expect(leftClamped.viewE).toBeCloseTo(0.1, 12);

    const rightClamped = ensureCursorInBrush(0, 0.1, 100, 101);
    expect(rightClamped.viewS).toBeCloseTo(0.9, 12);
    expect(rightClamped.viewE).toBe(1);
    expect(Math.abs(rightClamped.viewE - rightClamped.viewS - 0.1)).toBeLessThan(1e-9);

    // totalDays <= 1 时除数兜底为 1，不产生 NaN；u=0 在 [0,0.2] 内原样返回，在 [0.4,0.6] 左侧则平移到左端
    expect(ensureCursorInBrush(0, 0.2, 0, 1)).toEqual({ viewS: 0, viewE: 0.2 });
    const tinyLeft = ensureCursorInBrush(0.4, 0.6, 0, 1);
    expect(tinyLeft.viewS).toBe(0);
    expect(tinyLeft.viewE).toBeCloseTo(0.2, 12);
    expect(Number.isFinite(ensureCursorInBrush(0, 0.2, 0, 0).viewS)).toBe(true);
  });
});
