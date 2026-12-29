import { describe, expect, it } from 'vitest';
import type { Trade } from '../src/shared/types';
import { indexAtOrBefore } from '../src/shared/dateCode';
import {
  buildSectorChips, computeBatchExtremes, computeBatchMaskView,
  computeBatchMaxVisibleDate, computeBatchReturns, computeBatchWindowDates,
  deriveBatches, findBatchForLeg, findBatchesCoveringDay, hasBoardSources,
  mainSectorForBatch, sanitizeTradesForMask,
} from '../src/web/batch/batchModel';
import type { BatchModel } from '../src/web/batch/types';

// dates 下标: 0=2024-03-04(一) 1=03-05 2=03-06 3=03-07 4=03-08(五) 5=03-11(一) 6=03-12 7=03-13(三) 8=03-14 9=03-15(五) 10=03-18 11=03-19
const DATES = [
  '2024-03-04','2024-03-05','2024-03-06','2024-03-07','2024-03-08',
  '2024-03-11','2024-03-12','2024-03-13','2024-03-14','2024-03-15','2024-03-18','2024-03-19',
];
const DATA_END = '2024-03-15';

function mkTrade(partial: Partial<Trade> & { code: string; buyDate: string }): Trade {
  return { type: 'stock', sellDate: null, ...partial };
}

function mkBatch(no: number, buyIdx: number, batchEndIdx: number, legCode = '600001'): BatchModel {
  const trade: Trade = {
    type: 'stock',
    code: legCode,
    buyDate: DATES[buyIdx],
    sellDate: DATES[batchEndIdx],
    buyPrice: 100,
    sellPrice: 100,
  };
  return {
    id: 'batch-' + buyIdx,
    no,
    buyDate: DATES[buyIdx],
    buyIdx,
    batchEndIdx,
    batchEndDate: DATES[batchEndIdx],
    isOpen: false,
    legs: [
      {
        trade,
        legIndex: 0,
        code: legCode,
        buyDate: DATES[buyIdx],
        sellDate: DATES[batchEndIdx],
        buyIdx,
        sellIdx: batchEndIdx,
        legEndIdx: batchEndIdx,
      },
    ],
    mainSectorCode: null,
  };
}

describe('deriveBatches', () => {
  it('按 buyDate 分组排序编号且排除板块交易与 dataEndDate 之后交易', () => {
    const A = mkTrade({ code: '600001', buyDate: '2024-03-04', sellDate: '2024-03-08' });
    const B = mkTrade({ code: '600002', buyDate: '2024-03-11', sellDate: '2024-03-13' });
    const C = mkTrade({ code: '600003', buyDate: '2024-03-11', sellDate: null });
    const tBoardTyped = mkTrade({ type: 'board', code: '881101', buyDate: '2024-03-04' });
    const tBoardCodeOnly: Trade = { code: '881102', buyDate: '2024-03-04', sellDate: '2024-03-08' };
    const tAfterEnd = mkTrade({ type: 'stock', code: '600004', buyDate: '2024-03-18' });

    const batches = deriveBatches([B, A, C, tBoardTyped, tBoardCodeOnly, tAfterEnd], DATES, DATA_END);
    expect(batches).toHaveLength(2);

    expect(batches[0].no).toBe(1);
    expect(batches[0].buyIdx).toBe(0);
    expect(batches[0].id).toBe('batch-0');
    expect(batches[0].buyDate).toBe('2024-03-04');
    expect(batches[0].legs.map((l) => l.code)).toEqual(['600001']);
    expect(batches[0].legs[0].trade).toBe(A);
    expect(batches[0].legs[0].legIndex).toBe(0);
    expect(batches[0].batchEndIdx).toBe(4);
    expect(batches[0].batchEndDate).toBe(DATES[4]);
    expect(batches[0].isOpen).toBe(false);

    expect(batches[1].no).toBe(2);
    expect(batches[1].buyIdx).toBe(5);
    expect(batches[1].buyDate).toBe('2024-03-11');
    expect(batches[1].legs.map((l) => l.code)).toEqual(['600002', '600003']);
    expect(batches[1].legs.map((l) => l.legIndex)).toEqual([0, 1]);
    expect(batches[1].batchEndIdx).toBe(9);
    expect(batches[1].isOpen).toBe(true);

    // 显式 type === 'stock' 优先信任类型，即便代码形似 881 板块也保留
    const explicitStock = mkTrade({ type: 'stock', code: '881103', buyDate: '2024-03-04' });
    const withExplicit = deriveBatches([A, explicitStock], DATES, DATA_END);
    expect(withExplicit).toHaveLength(1);
    expect(withExplicit[0].legs.map((l) => l.code)).toEqual(['600001', '881103']);
  });

  it('非交易日与越界买卖日期安全钳制或跳过', () => {
    const tWeekend = mkTrade({ code: '600010', buyDate: '2024-03-09', sellDate: '2024-03-12' });
    const tEarlySell = mkTrade({ code: '600011', buyDate: '2024-03-11', sellDate: '2024-03-01' });
    const tLateSell = mkTrade({ code: '600012', buyDate: '2024-03-11', sellDate: '2024-04-01' });
    const tTooEarlyBuy = mkTrade({ code: '600013', buyDate: '2024-01-01', sellDate: '2024-03-12' });

    const batches = deriveBatches([tWeekend, tEarlySell, tLateSell, tTooEarlyBuy], DATES, DATA_END);
    expect(batches).toHaveLength(2);
    expect(batches[0].buyIdx).toBe(4);
    expect(batches[0].buyDate).toBe('2024-03-08');
    expect(batches[0].legs).toHaveLength(1);
    expect(batches[0].legs[0].buyIdx).toBe(4);
    expect(batches[0].legs[0].buyDate).toBe('2024-03-09');
    expect(batches[0].legs[0].sellIdx).toBe(6);

    const dataEndIdx = indexAtOrBefore(DATES, DATA_END);
    expect(dataEndIdx).toBe(9);

    const batch2 = batches[1];
    expect(batch2.buyIdx).toBe(5);
    expect(batch2.batchEndIdx).toBe(9);
    expect(batch2.batchEndDate).toBe(DATES[9]);
    expect(batch2.legs.map((l) => l.code)).toEqual(['600011', '600012']);

    const earlyLeg = batch2.legs[0];
    expect(earlyLeg.sellIdx).toBe(5);
    expect(earlyLeg.legEndIdx).toBe(5);
    expect(earlyLeg.legEndIdx).toBeGreaterThanOrEqual(earlyLeg.buyIdx);

    const lateLeg = batch2.legs[1];
    expect(lateLeg.sellIdx).toBe(dataEndIdx);
    expect(lateLeg.legEndIdx).toBe(dataEndIdx);

    for (const b of batches) {
      for (const l of b.legs) {
        expect(l.code).not.toBe('600013');
        expect(l.legEndIdx).toBeGreaterThanOrEqual(l.buyIdx);
        expect(l.legEndIdx).toBeLessThanOrEqual(dataEndIdx);
        expect(b.batchEndIdx).toBeGreaterThanOrEqual(l.legEndIdx);
      }
    }

    expect(deriveBatches([tWeekend], [], DATA_END)).toEqual([]);
    expect(deriveBatches([], DATES, DATA_END)).toEqual([]);
  });
});

describe('computeBatchReturns 与极值', () => {
  it('收益用价格比率不受 retNet 小数/百分数歧义影响且贡献加总严格相等', () => {
    const t1 = mkTrade({
      code: '600101', buyDate: '2024-03-11', sellDate: '2024-03-12',
      buyPrice: 100, sellPrice: 108, retNet: 0.08,
    });
    const t2 = mkTrade({
      code: '600102', buyDate: '2024-03-11', sellDate: '2024-03-13',
      buyPrice: 200, sellPrice: 195.2, retNet: 8,
    });
    const batch = deriveBatches([t1, t2], DATES, DATA_END)[0];
    const stats = computeBatchReturns(batch, {}, {});

    expect(stats.legs).toHaveLength(2);
    expect(stats.weightMode).toBe('equal');
    expect(stats.legs[0].legIndex).toBe(0);
    expect(stats.legs[1].legIndex).toBe(1);
    expect(stats.legs[0].priceMissing).toBe(false);
    expect(stats.legs[1].priceMissing).toBe(false);
    expect(stats.legs[0].weight).toBeCloseTo(0.5, 12);
    expect(stats.legs[1].weight).toBeCloseTo(0.5, 12);

    expect(Math.abs(stats.legs[0].legRetPct! - 8)).toBeLessThan(1e-9);
    expect(Math.abs(stats.legs[1].legRetPct! - -2.4)).toBeLessThan(1e-9);
    expect(Math.abs(stats.batchRetPct! - 2.8)).toBeLessThan(1e-9);
    expect(Math.abs(stats.legs[0].contribPct! + stats.legs[1].contribPct! - stats.batchRetPct!)).toBeLessThan(1e-9);
  });

  it('全腿有效 shares 按建仓金额加权 部分缺失回退等权', () => {
    const t1 = mkTrade({
      code: '600101', buyDate: '2024-03-11', sellDate: '2024-03-12',
      shares: 300, buyPrice: 100, sellPrice: 108,
    });
    const t2 = mkTrade({
      code: '600102', buyDate: '2024-03-11', sellDate: '2024-03-13',
      shares: 100, buyPrice: 200, sellPrice: 195.2,
    });

    const amountStats = computeBatchReturns(deriveBatches([t1, t2], DATES, DATA_END)[0], {}, {});
    expect(amountStats.weightMode).toBe('amount');
    expect(Math.abs(amountStats.legs[0].weight - 0.6)).toBeLessThan(1e-12);
    expect(Math.abs(amountStats.legs[1].weight - 0.4)).toBeLessThan(1e-12);
    expect(Math.abs(amountStats.batchRetPct! - 3.84)).toBeLessThan(1e-9);
    expect(Math.abs(amountStats.legs[0].contribPct! + amountStats.legs[1].contribPct! - amountStats.batchRetPct!)).toBeLessThan(1e-9);

    const t2MissingShares = { ...t2, shares: undefined };
    const equalStats = computeBatchReturns(deriveBatches([t1, t2MissingShares], DATES, DATA_END)[0], {}, {});
    expect(equalStats.weightMode).toBe('equal');
    expect(Math.abs(equalStats.batchRetPct! - 2.8)).toBeLessThan(1e-9);

    // 价格缺失腿不计权重、分母只算可计价腿
    const tMissingPrice = mkTrade({ code: '600103', buyDate: '2024-03-11', buyPrice: 0, sellPrice: 10, sellDate: '2024-03-12' });
    const partialStats = computeBatchReturns(deriveBatches([t1, tMissingPrice], DATES, DATA_END)[0], {}, {});
    expect(partialStats.legs[1].priceMissing).toBe(true);
    expect(partialStats.legs[1].legRetPct).toBeNull();
    expect(partialStats.legs[1].weight).toBe(0);
    expect(partialStats.legs[1].contribPct).toBeNull();
    expect(partialStats.batchRetPct).toBeCloseTo(partialStats.legs[0].contribPct!, 12);
  });

  it('未平仓腿忽略一切脏卖出字段按截止日估值并标浮', () => {
    const F = '2024-03-13';
    const t = mkTrade({
      code: '600020', buyDate: '2024-03-11', buyPrice: 100, sellDate: null,
      sellPrice: 999, pnlNet: 50000, retNet: 0.5, holdDays: 99, exitReason: '脏值', divCash: 777,
    });
    const batch = deriveBatches([t], DATES, DATA_END)[0];
    expect(batch.isOpen).toBe(true);
    expect(batch.legs[0].sellDate).toBeNull();
    expect(batch.legs[0].sellIdx).toBeNull();
    expect(batch.legs[0].legEndIdx).toBe(9);

    const stats = computeBatchReturns(batch, {}, { '600020': 110 });
    expect(stats.legs[0].entryPrice).toBe(100);
    expect(stats.legs[0].exitOrLastPrice).toBe(110);
    expect(Math.abs(stats.legs[0].legRetPct! - 10)).toBeLessThan(1e-9);
    expect(Math.abs(stats.batchRetPct! - 10)).toBeLessThan(1e-9);

    // entryFallback 仅在 buyPrice 无效时兜底
    const tNoBuyPrice = mkTrade({ ...t, buyPrice: null });
    const batchFallback = deriveBatches([tNoBuyPrice], DATES, DATA_END)[0];
    const statsFallback = computeBatchReturns(batchFallback, { '600020': 50 }, { '600020': 55 });
    expect(statsFallback.legs[0].entryPrice).toBe(50);
    expect(Math.abs(statsFallback.legs[0].legRetPct! - 10)).toBeLessThan(1e-9);

    const passthrough = sanitizeTradesForMask([t], false, F);
    expect(passthrough[0]).toBe(t);
    expect(passthrough[0].sellPrice).toBe(999);

    expect(computeBatchMaxVisibleDate({
      maskFuture: false, FDate: DATA_END, dataEndDate: DATA_END, hidePostSell: true, focusLeg: batch.legs[0],
    })).toBe(DATA_END);

    const maskView = computeBatchMaskView([batch], 0, DATES, false);
    expect(maskView.items[0].category).toBe('normal');
    expect(maskView.items[0].showBatchRet).toBe(true);
    expect(maskView.items[0].showLegs).toBe(true);

    const cleaned = sanitizeTradesForMask([t], true, F)[0];
    expect(cleaned.sellDate).toBeNull();
    expect(cleaned.sellPrice).toBeNull();
    expect(cleaned.pnlNet).toBeNull();
    expect(cleaned.retNet).toBeNull();
    expect(cleaned.exitReason).toBeNull();
    expect(cleaned.divCash).toBeNull();
    expect(cleaned.holdDays).toBeNull();
    // 绝不污染原始对象
    expect(t.sellPrice).toBe(999);
    expect(t.pnlNet).toBe(50000);
    expect(t.exitReason).toBe('脏值');
  });

  it('提前卖出份额锁定为现金 极值精确等于手算值', () => {
    const t0 = mkTrade({
      code: '600001', buyDate: DATES[5], buyPrice: 100, sellDate: DATES[7], sellPrice: 110,
    });
    const t1 = mkTrade({
      code: '600002', buyDate: DATES[5], buyPrice: 100, sellDate: DATES[9], sellPrice: 100,
    });
    const batch = deriveBatches([t0, t1], DATES, DATA_END)[0];
    expect(batch.buyIdx).toBe(5);
    expect(batch.batchEndIdx).toBe(9);

    const stats = computeBatchReturns(batch, {}, {});
    expect(stats.weightMode).toBe('equal');
    expect(stats.legs[0].exitOrLastPrice).toBe(110);
    expect(stats.legs[1].exitOrLastPrice).toBe(100);

    const closesByCode: Record<string, Record<string, number | null>> = {
      '600001': { [DATES[5]]: 100, [DATES[6]]: 100, [DATES[7]]: 110, [DATES[8]]: 50 },
      '600002': { [DATES[5]]: 100, [DATES[6]]: 110, [DATES[7]]: 130, [DATES[8]]: 80, [DATES[9]]: 80 },
    };
    const ex = computeBatchExtremes(batch, stats, closesByCode);
    expect(ex.maxGainPct).not.toBeNull();
    expect(ex.maxLossPct).not.toBeNull();
    expect(Math.abs(ex.maxGainPct! - 20)).toBeLessThan(1e-9);
    expect(Math.abs(ex.maxLossPct! - (-5))).toBeLessThan(1e-9);
  });

  it('停牌缺日不按位置错位读取未来收盘价 且 4 参 dates 与 3 参结果一致', () => {
    const t = mkTrade({
      code: '600001', buyDate: DATES[5], buyPrice: 100, sellDate: '2024-03-14', sellPrice: 110,
    });
    const base = mkBatch(1, 5, 9, '600001');
    const batch: BatchModel = {
      ...base,
      buyIdx: 5,
      buyDate: DATES[5],
      batchEndIdx: 9,
      batchEndDate: DATES[9],
      legs: [{
        ...base.legs[0],
        trade: t,
        legIndex: 0,
        code: '600001',
        buyDate: DATES[5],
        sellDate: '2024-03-14',
        buyIdx: 5,
        sellIdx: 8,
        legEndIdx: 8,
      }],
    };
    expect(batch.buyIdx).toBe(5);
    expect(batch.batchEndIdx).toBe(9);
    expect(batch.legs[0].legEndIdx).toBe(8);
    expect(batch.legs[0].sellIdx).toBe(8);

    const stats = computeBatchReturns(batch, {}, {});
    expect(stats.legs[0].weight).toBe(1);
    expect(stats.legs[0].exitOrLastPrice).toBe(110);

    // 03-13（DATES[7]）停牌缺 bar：d7 必须前向填充 03-12 的 90（f=0.9），绝不能拿到 03-14 的 130
    const closesByCode: Record<string, Record<string, number | null>> = {
      '600001': { [DATES[5]]: 100, [DATES[6]]: 90, [DATES[8]]: 130, [DATES[9]]: 130 },
    };

    const ex3 = computeBatchExtremes(batch, stats, closesByCode);
    expect(ex3.maxGainPct).not.toBeNull();
    expect(ex3.maxLossPct).not.toBeNull();
    expect(Math.abs(ex3.maxGainPct! - 10)).toBeLessThan(1e-9);
    expect(Math.abs(ex3.maxLossPct! - (-10))).toBeLessThan(1e-9);

    const ex4 = computeBatchExtremes(batch, stats, closesByCode, DATES);
    expect(ex4.maxGainPct).not.toBeNull();
    expect(ex4.maxLossPct).not.toBeNull();
    expect(Math.abs(ex4.maxGainPct! - 10)).toBeLessThan(1e-9);
    expect(Math.abs(ex4.maxLossPct! - (-10))).toBeLessThan(1e-9);
    expect(Math.abs(ex4.maxGainPct! - ex3.maxGainPct!)).toBeLessThan(1e-9);
    expect(Math.abs(ex4.maxLossPct! - ex3.maxLossPct!)).toBeLessThan(1e-9);
  });

  it('收盘价尚未加载 closesByCode 为空时极值返回 null 不闪假数', () => {
    const t = mkTrade({
      code: '600001', buyDate: DATES[5], buyPrice: 100, sellDate: '2024-03-14', sellPrice: 110,
    });
    const base = mkBatch(1, 5, 9, '600001');
    const batch: BatchModel = {
      ...base,
      buyIdx: 5,
      buyDate: DATES[5],
      batchEndIdx: 9,
      batchEndDate: DATES[9],
      legs: [{
        ...base.legs[0],
        trade: t,
        legIndex: 0,
        code: '600001',
        buyDate: DATES[5],
        sellDate: '2024-03-14',
        buyIdx: 5,
        sellIdx: 8,
        legEndIdx: 8,
      }],
    };
    const stats = computeBatchReturns(batch, {}, {});
    const expected = { maxGainPct: null, maxLossPct: null };

    expect(computeBatchExtremes(batch, stats, {})).toEqual(expected);
    expect(computeBatchExtremes(batch, stats, {}, DATES)).toEqual(expected);
    expect(computeBatchExtremes(batch, stats, { '600001': {} })).toEqual(expected);
    expect(computeBatchExtremes(batch, stats, { '600001': {} }, DATES)).toEqual(expected);
  });

  it('maxVisibleDate 取 mask 与 hidePostSell 两约束较早日期', () => {
    const baseLeg = mkBatch(1, 5, 7).legs[0];
    const focusLeg = { ...baseLeg, sellDate: '2024-03-13', sellIdx: 7, legEndIdx: 7 };

    expect(computeBatchMaxVisibleDate({
      maskFuture: true, FDate: '2024-03-15', dataEndDate: '2024-03-15', hidePostSell: true, focusLeg,
    })).toBe('2024-03-13');

    expect(computeBatchMaxVisibleDate({
      maskFuture: false, FDate: '2024-03-15', dataEndDate: '2024-03-15', hidePostSell: true, focusLeg,
    })).toBe('2024-03-13');

    expect(computeBatchMaxVisibleDate({
      maskFuture: true, FDate: '2024-03-15', dataEndDate: '2024-03-15', hidePostSell: false, focusLeg,
    })).toBe('2024-03-15');

    const openFocusLeg = { ...focusLeg, sellDate: null, sellIdx: null };
    expect(computeBatchMaxVisibleDate({
      maskFuture: true, FDate: '2024-03-15', dataEndDate: '2024-03-15', hidePostSell: true, focusLeg: openFocusLeg,
    })).toBe('2024-03-15');
    expect(computeBatchMaxVisibleDate({
      maskFuture: false, FDate: '2024-03-15', dataEndDate: '2024-03-15', hidePostSell: true, focusLeg: openFocusLeg,
    })).toBe('2024-03-15');
    expect(computeBatchMaxVisibleDate({
      maskFuture: true, FDate: '2024-03-12', dataEndDate: '2024-03-15', hidePostSell: true, focusLeg: openFocusLeg,
    })).toBe('2024-03-12');
    expect(computeBatchMaxVisibleDate({
      maskFuture: true, FDate: '2024-03-12', dataEndDate: '2024-03-15', hidePostSell: true, focusLeg: null,
    })).toBe('2024-03-12');
  });
});

describe('computeBatchWindowDates / computeBatchMaskView / 查询函数', () => {
  it('窗口日期起止默认含买前6根与批末5根且受maxVisibleDate封顶', () => {
    const b = mkBatch(1, 5, 9);
    const focusLeg = b.legs[0];

    expect(computeBatchWindowDates(b, DATES, focusLeg, '2024-03-15', false)).toEqual({
      startDate: '2024-03-04', endDate: '2024-03-15',
    });

    const w2 = computeBatchWindowDates(b, DATES, focusLeg, '2024-03-19', false);
    expect(w2.startDate).toBe(DATES[0]);
    expect(w2.endDate).toBe('2024-03-19');

    const w3 = computeBatchWindowDates(b, DATES, focusLeg, '2024-03-15', true);
    expect(w3.endDate).toBe(DATES[focusLeg.legEndIdx]);
    expect(w3.endDate).toBe('2024-03-15');

    const b7 = mkBatch(1, 5, 7);
    const focus7 = b7.legs[0];
    expect(focus7.legEndIdx).toBe(7);
    expect(computeBatchWindowDates(b, DATES, focus7, '2024-03-15', true).endDate).toBe(DATES[7]);
    expect(DATES[7]).toBe('2024-03-13');

    // buyIdx 足够大时左端保留买前 6 根
    const b8 = mkBatch(1, 8, 9);
    expect(computeBatchWindowDates(b8, DATES, b8.legs[0], '2024-03-19', false).startDate).toBe(DATES[2]);
  });

  it('重叠区间按日期前沿 FIdx 而非序号分类 A B C', () => {
    const batches = [
      mkBatch(1, 0, 10),
      mkBatch(2, 5, 7, '600002'),
      mkBatch(3, 9, 11, '600003'),
      mkBatch(4, 1, 6, '600004'),
    ];

    const v1 = computeBatchMaskView(batches, 1, DATES, true);
    expect(v1.maskFuture).toBe(true);
    expect(v1.FIdx).toBe(7);
    expect(v1.FDate).toBe(DATES[7]);

    expect(v1.items[0].category).toBe('B');
    expect(v1.items[0].showBatchRet).toBe(false);
    expect(v1.items[0].showLegs).toBe(true);
    expect(v1.items[0].subBars.every((sb) => sb.subEndIdx <= 7 && sb.tone === 'neutral')).toBe(true);
    expect(v1.items[0].subBars[0].subEndIdx).toBe(7);
    expect(v1.items[0].subBars[0].subStartIdx).toBe(0);
    expect(v1.items[0].barKind).toBe('neutral');

    expect(v1.items[1].category).toBe('C');
    expect(v1.items[1].showBatchRet).toBe(true);
    expect(v1.items[1].barKind).toBe('real');
    expect(v1.items[1].subBars.every((sb) => sb.tone === 'real' && sb.subEndIdx === batches[1].legs[0].legEndIdx)).toBe(true);

    expect(v1.items[2].category).toBe('A');
    expect(v1.items[2].showBatchRet).toBe(false);
    expect(v1.items[2].showLegs).toBe(false);
    expect(v1.items[2].subBars).toHaveLength(0);
    expect(v1.items[2].barKind).toBe('neutral');

    expect(v1.items[3].category).toBe('C');
    expect(v1.items[3].showBatchRet).toBe(true);
    expect(v1.items[3].barKind).toBe('real');

    const v0 = computeBatchMaskView(batches, 0, DATES, true);
    expect(v0.FIdx).toBe(10);
    expect(v0.items[1].category).toBe('C');
    expect(v0.items[1].showBatchRet).toBe(true);

    const vn = computeBatchMaskView(batches, 1, DATES, false);
    expect(vn.maskFuture).toBe(false);
    expect(vn.items.every((it) => it.category === 'normal' && it.showBatchRet && it.showLegs && it.barKind === 'real')).toBe(true);

    const empty = computeBatchMaskView([], 0, DATES, true);
    expect(empty).toEqual({ maskFuture: true, FIdx: 0, FDate: DATES[0], items: [] });
  });

  it('sanitizeTradesForMask 清洗观察线之后的卖出与未平仓', () => {
    const t1 = mkTrade({
      code: '600001', buyDate: '2024-03-11', buyPrice: 100,
      sellDate: '2024-03-15', sellPrice: 120, pnlNet: 2000, retNet: 20,
      exitReason: '止盈', divCash: 50, holdDays: 4,
    });
    const t2 = mkTrade({
      code: '600002', buyDate: '2024-03-05', buyPrice: 100,
      sellDate: '2024-03-12', sellPrice: 105, pnlNet: 500,
    });
    const trades = [t1, t2];
    const out = sanitizeTradesForMask(trades, true, '2024-03-13');

    expect(out).not.toBe(trades);
    expect(out[0]).not.toBe(t1);
    expect(out[0].sellDate).toBeNull();
    expect(out[0].sellPrice).toBeNull();
    expect(out[0].pnlNet).toBeNull();
    expect(out[0].retNet).toBeNull();
    expect(out[0].exitReason).toBeNull();
    expect(out[0].divCash).toBeNull();
    expect(out[0].holdDays).toBeNull();
    expect(out[0].code).toBe('600001');
    expect(out[0].buyPrice).toBe(100);

    expect(out[1]).toBe(t2);
    expect(out[1].sellDate).toBe('2024-03-12');

    expect(t1.sellDate).toBe('2024-03-15');
    expect(t1.sellPrice).toBe(120);
    expect(trades[0]).toBe(t1);

    expect(sanitizeTradesForMask(trades, false, '2024-03-13')).toBe(trades);
  });

  it('findBatchForLeg 引用优先精确定位同股同日多笔腿', () => {
    const t1 = mkTrade({ code: '600000', buyDate: DATES[0], buyPrice: 10 });
    const t2 = mkTrade({ code: '600000', buyDate: DATES[0], buyPrice: 11 });
    const batches = deriveBatches([t1, t2], DATES, DATA_END);
    expect(batches).toHaveLength(1);
    expect(batches[0].legs.map((l) => l.legIndex)).toEqual([0, 1]);

    expect(findBatchForLeg(batches, t2)).toEqual({ batchIdx: 0, legIndex: 1 });
    expect(findBatchForLeg(batches, t1)).toEqual({ batchIdx: 0, legIndex: 0 });
    expect(findBatchForLeg(batches, { ...t1 })).toEqual({ batchIdx: 0, legIndex: 0 });
    expect(findBatchForLeg(batches, { ...t2 })).toEqual({ batchIdx: 0, legIndex: 0 });
    expect(findBatchForLeg(batches, mkTrade({ code: '600999', buyDate: DATES[0] }))).toBeNull();
  });

  it('findBatchesCoveringDay / buildSectorChips / hasBoardSources', () => {
    const coverBatches = [
      mkBatch(1, 5, 8, '600001'),
      mkBatch(2, 5, 6, '600002'),
      mkBatch(3, 2, 5, '600003'),
      mkBatch(4, 9, 11, '600004'),
    ];
    const cover5 = findBatchesCoveringDay(coverBatches, 5);
    expect(cover5.exact).toContain(0);
    expect(cover5.exact).toContain(1);
    expect(cover5.exact).toEqual([0, 1]);
    expect(cover5.covering).toEqual([0, 1, 2]);
    expect(cover5.covering).not.toContain(3);

    // 主线并列时按 sectorScores 建仓日分数高者优先（values 布局为 [codeIdx][dateIdx]）
    const scores: NonNullable<Parameters<typeof deriveBatches>[3]> = {
      dates: DATES,
      codes: ['881101', '881102', '881103', '881104', '881105', '881106'],
      values: [
        DATES.map((_d, i) => (i === 5 ? 50 : 5)),  // 881101：buyDate(下标5) 分数 50
        DATES.map((_d, i) => (i === 5 ? 90 : 4)),  // 881102：buyDate(下标5) 分数 90（Top1）
        DATES.map((_d, i) => (i === 5 ? 70 : 3)),  // 881103：70
        DATES.map((_d, i) => (i === 5 ? 60 : 2)),  // 881104：60
        DATES.map((_d, i) => (i === 5 ? 80 : 1)),  // 881105：80
        DATES.map((_d, i) => (i === 5 ? 10 : 0)),  // 881106：10（第 6 名，不入 Top5）
      ],
    };
    const legX = mkTrade({ code: '600201', buyDate: DATES[5], sectorCode: '881101' });
    const legY = mkTrade({ code: '600202', buyDate: DATES[5], sectorCode: '881102', sectorName: '半导体' });
    const legZ = mkTrade({ code: '600203', buyDate: DATES[5], sectorCode: '881101', sectorName: '芯片概念' });
    const batchMain = deriveBatches([legX, legY], DATES, DATA_END, scores)[0];

    expect(mainSectorForBatch(batchMain.legs, DATES[5], scores)).toBe('881102');
    expect(mainSectorForBatch(batchMain.legs, DATES[5], undefined)).toBe('881101');
    expect(batchMain.mainSectorCode).toBe('881102');

    // 票数不相同时票数优先于分数
    const batchMajority = deriveBatches([legX, legZ, legY], DATES, DATA_END, scores)[0];
    expect(batchMajority.mainSectorCode).toBe('881101');

    // 全腿无 sectorCode 时回退 sectorScores Top1，无 sectorScores 回退 null
    const plainLeg = mkTrade({ code: '600204', buyDate: DATES[5] });
    const batchNoSector = deriveBatches([plainLeg], DATES, DATA_END, scores)[0];
    expect(batchNoSector.mainSectorCode).toBe('881102');
    expect(deriveBatches([plainLeg], DATES, DATA_END)[0].mainSectorCode).toBeNull();

    const universe = [
      { code: '881102', name: '半导体设备' },
      { code: '881101', name: '芯片' },
    ];
    const chips = buildSectorChips(batchMain, scores, universe);
    expect(chips[0]).toEqual({ code: '881102', name: '半导体设备', isMain: true });
    expect(chips[1].code).toBe('881101');
    expect(chips[1].isMain).toBe(false);
    expect(chips[1].name).toBe('芯片'); // sectorUniverse 优先于 legs 的 sectorName
    expect(chips.map((c) => c.code)).toEqual(['881102', '881101', '881105', '881103', '881104']);
    expect(new Set(chips.map((c) => c.code)).size).toBe(chips.length);
    expect(chips.some((c) => c.code === '881106')).toBe(false);
    expect(chips.slice(1).every((c) => !c.isMain)).toBe(true);

    // legs 的 sectorName 作为次优先级名称来源；mainSectorCode 为 null 时首项 isMain=false
    const legOnlySector = mkTrade({ code: '600205', buyDate: DATES[5], sectorCode: '885999', sectorName: '自定义概念' });
    const batchNullMain = { ...deriveBatches([legOnlySector, legX], DATES, DATA_END)[0], mainSectorCode: null };
    const chipsNullMain = buildSectorChips(batchNullMain, scores, undefined);
    expect(chipsNullMain[0]).toEqual({ code: '885999', name: '自定义概念', isMain: false });
    expect(chipsNullMain[1]).toEqual({ code: '881101', name: '881101', isMain: false });
    expect(chipsNullMain.some((c) => c.code === '881102')).toBe(true);

    // hasBoardSources 各来源判定（含 positions 扁平与快照两种结构、无 any 窄化）
    expect(hasBoardSources([batchMain], { layers: { sector: false } })).toBe(true);
    expect(hasBoardSources([mkBatch(1, 0, 2)], { layers: { sector: false } })).toBe(false);
    expect(hasBoardSources([], { layers: { sector: true } })).toBe(true);
    expect(hasBoardSources([], { layers: { sector: false }, sectorUniverse: [{ code: '881101', name: '芯片' }] })).toBe(true);
    expect(hasBoardSources([], { layers: { sector: false }, sectorScores: { dates: [], codes: ['881101'], values: [[]] } })).toBe(true);
    expect(hasBoardSources([], { layers: { sector: false } }, [{ sectorCode: '881101' }])).toBe(true);
    expect(hasBoardSources([], { layers: { sector: false } }, [{ date: '2024-03-04', items: [{ code: '600001', sectorCode: '881101' }] }])).toBe(true);
    expect(hasBoardSources([], { layers: { sector: false } }, [null, 1, 'x', { items: [{ code: '600001' }] }])).toBe(false);
  });
});
