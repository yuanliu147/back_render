// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Trade } from '../src/shared/types';
import { computeBatchReturns, deriveBatches } from '../src/web/batch/batchModel';
import type { BatchExtremes, SectorChipOption } from '../src/web/batch/types';
import { BatchSummaryBar } from '../src/web/batch/BatchSummaryBar';
import { BatchSidebar } from '../src/web/batch/BatchSidebar';

// 下标 0..4 = 03-04..03-08，5 = 03-11，6 = 03-12，7 = 03-13，8 = 03-14，9 = 03-15
const DATES = [
  '2024-03-04', '2024-03-05', '2024-03-06', '2024-03-07', '2024-03-08',
  '2024-03-11', '2024-03-12', '2024-03-13', '2024-03-14', '2024-03-15',
];
const DATA_END = '2024-03-15';

function mkTrade(partial: Partial<Trade> & { code: string; buyDate: string }): Trade {
  return { type: 'stock', sellDate: null, ...partial };
}

const TRADE_0 = mkTrade({
  code: '601127',
  name: '赛力斯',
  buyDate: '2024-03-11',
  sellDate: '2024-03-15',
  buyPrice: 100,
  sellPrice: 108,
  sectorCode: '881101',
  sectorName: '华为汽车链',
  exitReason: '轮动止盈',
});

const TRADE_1 = mkTrade({
  code: '300750',
  name: '宁德时代',
  buyDate: '2024-03-11',
  sellDate: '2024-03-13',
  buyPrice: 200,
  sellPrice: 195.2,
  sectorCode: '881155',
  sectorName: '锂电池',
  exitReason: '止损',
});

const closedBatch = deriveBatches([TRADE_0, TRADE_1], DATES, DATA_END)[0];
const closedStats = computeBatchReturns(closedBatch, {}, {});

const OPEN_DIRTY_TRADE = mkTrade({
  code: '601127',
  name: '赛力斯',
  buyDate: '2024-03-11',
  sellDate: null,
  buyPrice: 100,
  sellPrice: 888,
  exitReason: '神秘卖出原因',
  holdDays: 99,
  pnlNet: 99999,
  retNet: 88.8,
  divCash: 666,
});
const openBatch = deriveBatches([OPEN_DIRTY_TRADE], DATES, DATA_END)[0];
const openStats = computeBatchReturns(openBatch, {}, { '601127': 110 });

const SECTOR_CHIPS: SectorChipOption[] = [
  { code: '881101', name: '板块甲', isMain: true },
  { code: '881155', name: '板块乙', isMain: false },
];

const EXTREMES: BatchExtremes = { maxGainPct: 5.3, maxLossPct: -1.2 };

afterEach(() => {
  cleanup();
});

function getLegCard(legIndex: number): HTMLElement {
  const el = screen
    .getAllByTestId('batch-leg-card')
    .find((c) => c.getAttribute('data-leg-index') === String(legIndex));
  if (!el) throw new Error(`未找到 legIndex=${legIndex} 的腿卡`);
  return el;
}

function getContribRow(legIndex: number): HTMLElement {
  const el = screen
    .getAllByTestId('batch-contrib-row')
    .find((c) => c.getAttribute('data-leg-index') === String(legIndex));
  if (!el) throw new Error(`未找到 legIndex=${legIndex} 的贡献行`);
  return el;
}

describe('BatchSummaryBar 与 BatchSidebar', () => {
  it('BatchSummaryBar 六项 KPI 与真实字段摘要', () => {
    const { rerender } = render(
      <BatchSummaryBar
        batch={closedBatch}
        stats={closedStats}
        hs300RetPct={0.2}
        sectorRetPct={1.6}
        sectorName="华为汽车链"
        sectorScoreRank="主线分数第 2 名"
        nextBuyDate="2024-03-18"
        beforeEquity={1000000}
        afterEquity={1012500}
      />,
    );

    expect(closedBatch.buyIdx).toBe(5);
    expect(closedBatch.batchEndIdx).toBe(9);
    expect(closedBatch.batchEndDate).toBe('2024-03-15');

    expect(screen.getByTestId('batch-summary-bar')).toBeInTheDocument();
    expect(screen.getByTestId('batch-kpi-ret')).toHaveTextContent('+2.8%');
    expect(screen.getByTestId('batch-kpi-range')).toHaveTextContent('03-11');
    expect(screen.getByTestId('batch-kpi-range')).toHaveTextContent('03-15');
    expect(screen.getByTestId('batch-kpi-range')).toHaveTextContent('5 个交易日');
    expect(screen.getByTestId('batch-kpi-sector')).toHaveTextContent('+1.6%');
    expect(screen.getByTestId('batch-kpi-hs300')).toHaveTextContent('+0.2%');
    expect(screen.getByTestId('batch-kpi-excess')).toHaveTextContent('+2.6%');

    const reason = screen.getByTestId('batch-kpi-reason');
    expect(reason).toHaveTextContent('1,000,000');
    expect(reason).toHaveTextContent('1,012,500');

    const story = screen.getByTestId('batch-storyline');
    expect(story).toHaveTextContent('华为汽车链');
    expect(story).toHaveTextContent('赛力斯');
    expect(story).toHaveTextContent('宁德时代');
    expect(story.textContent ?? '').not.toMatch(/政策|催化|故事/);
    expect(story.textContent ?? '').not.toContain('NaN%');

    // 沪深300 未加载（null）与未传 sectorScoreRank / nextBuyDate 的回退
    rerender(
      <BatchSummaryBar
        batch={closedBatch}
        stats={closedStats}
        hs300RetPct={null}
        sectorRetPct={null}
        sectorName={null}
      />,
    );
    expect(screen.getByTestId('batch-kpi-hs300')).toHaveTextContent('--');
    expect(screen.getByTestId('batch-kpi-excess')).toHaveTextContent('--');
    expect(screen.getByTestId('batch-kpi-sector')).toHaveTextContent('--');
    expect(screen.getByTestId('batch-kpi-sector')).toHaveTextContent('无主线板块');
    for (const id of ['batch-kpi-ret', 'batch-kpi-sector', 'batch-kpi-hs300', 'batch-kpi-excess', 'batch-storyline']) {
      expect(screen.getByTestId(id).textContent ?? '').not.toContain('NaN%');
    }
    expect(screen.getByTestId('batch-kpi-reason')).toHaveTextContent('--');

    // stats 尚未算出（undefined）时不编造收益数字
    rerender(
      <BatchSummaryBar batch={closedBatch} stats={undefined} hs300RetPct={0.2} sectorRetPct={1.6} />,
    );
    expect(screen.getByTestId('batch-kpi-ret')).toHaveTextContent('--');
    expect(screen.getByTestId('batch-kpi-excess')).toHaveTextContent('--');
  });

  it('BatchSidebar 腿卡状态提前离场的识别与脏未平仓字段屏蔽', () => {
    const { rerender } = render(
      <BatchSidebar
        batch={closedBatch}
        stats={closedStats}
        extremes={EXTREMES}
        selectedLegIndex={0}
        sectorChips={SECTOR_CHIPS}
        sectorViewCode="881101"
        showSectorSection={true}
        onSelectLeg={vi.fn()}
        onSelectSectorChip={vi.fn()}
      />,
    );

    expect(screen.getByTestId('batch-sidebar')).toBeInTheDocument();
    expect(screen.getByTestId('batch-legs-title')).toHaveTextContent('本批交易（2 笔）');
    expect(screen.getAllByTestId('batch-leg-card')).toHaveLength(2);

    const card0 = getLegCard(0);
    expect(card0).toHaveAttribute('data-code', '601127');
    expect(card0).toHaveTextContent('赛力斯');
    expect(card0).toHaveTextContent('+8.0%');
    expect(card0).toHaveTextContent('100.00');
    expect(card0).toHaveTextContent('108.00');
    expect(card0).toHaveTextContent('轮动止盈');
    expect(card0).toHaveTextContent('期末离场');
    expect(card0).not.toHaveTextContent('提前离场');

    const card1 = getLegCard(1);
    expect(card1).toHaveAttribute('data-code', '300750');
    expect(card1).toHaveTextContent('宁德时代');
    expect(card1).toHaveTextContent('提前离场');
    expect(card1).toHaveTextContent('止损');
    expect(card1).toHaveTextContent('195.20');
    expect(card1).toHaveTextContent('-2.4%');
    expect(card1).not.toHaveTextContent('期末离场');

    // 未平仓脏腿：sellDate=null 时绝不渲染 sellPrice=888、exitReason=神秘卖出原因、holdDays=99、pnlNet=99999
    rerender(
      <BatchSidebar
        batch={openBatch}
        stats={openStats}
        extremes={EXTREMES}
        selectedLegIndex={0}
        sectorChips={SECTOR_CHIPS}
        sectorViewCode="881101"
        showSectorSection={true}
        onSelectLeg={vi.fn()}
        onSelectSectorChip={vi.fn()}
      />,
    );
    const openCard = getLegCard(0);
    expect(openCard).toHaveTextContent('未平仓');
    expect(openCard).toHaveTextContent('持有中');
    expect(openCard).toHaveTextContent('浮');
    expect(openCard).toHaveTextContent('浮 +10.0%');
    expect(openCard).toHaveTextContent('100.00');
    expect(openCard).not.toHaveTextContent('888');
    expect(openCard).not.toHaveTextContent('神秘卖出原因');
    expect(openCard).not.toHaveTextContent('99');
    expect(openCard.textContent ?? '').not.toContain('NaN%');

    // 未平仓且买价/估值价均缺失时显示 -- 与 浮 --
    const noPriceOpen = deriveBatches(
      [mkTrade({ code: '600999', name: '缺价股', buyDate: '2024-03-11', sellDate: null, buyPrice: null, sellPrice: 888 })],
      DATES,
      DATA_END,
    )[0];
    rerender(
      <BatchSidebar
        batch={noPriceOpen}
        stats={computeBatchReturns(noPriceOpen, {}, {})}
        extremes={{ maxGainPct: null, maxLossPct: null }}
        selectedLegIndex={0}
        sectorChips={[]}
        sectorViewCode={null}
        showSectorSection={false}
        onSelectLeg={vi.fn()}
        onSelectSectorChip={vi.fn()}
      />,
    );
    const noPriceCard = getLegCard(0);
    expect(noPriceCard).toHaveTextContent('浮 --');
    expect(noPriceCard).toHaveTextContent('--');
    expect(noPriceCard).not.toHaveTextContent('888');
    expect(noPriceCard.textContent ?? '').not.toContain('NaN%');
  });

  it('BatchSidebar 点击回调与对称高亮属性', () => {
    const onSelectLeg = vi.fn();
    const onSelectSectorChip = vi.fn();

    const { rerender } = render(
      <BatchSidebar
        batch={closedBatch}
        stats={closedStats}
        extremes={EXTREMES}
        selectedLegIndex={0}
        sectorChips={SECTOR_CHIPS}
        sectorViewCode="881101"
        showSectorSection={true}
        onSelectLeg={onSelectLeg}
        onSelectSectorChip={onSelectSectorChip}
      />,
    );

    expect(getLegCard(0)).toHaveAttribute('data-on', 'true');
    expect(getLegCard(1)).toHaveAttribute('data-on', 'false');
    fireEvent.click(getLegCard(1));
    expect(onSelectLeg).toHaveBeenCalledTimes(1);
    expect(onSelectLeg).toHaveBeenCalledWith(1);

    const sectorSection = screen.getByTestId('batch-sector-section');
    expect(sectorSection).toBeInTheDocument();
    const chips = screen.getAllByTestId('batch-sector-chip');
    expect(chips).toHaveLength(2);
    expect(chips[0]).toHaveTextContent('★主线');
    expect(chips[0]).toHaveAttribute('data-code', '881101');
    expect(chips[0]).toHaveAttribute('data-on', 'true');
    expect(chips[1]).toHaveAttribute('data-code', '881155');
    expect(chips[1]).toHaveAttribute('data-on', 'false');

    const chip155 = chips.find((c) => c.getAttribute('data-code') === '881155');
    expect(chip155).toBeDefined();
    fireEvent.click(chip155!);
    expect(onSelectSectorChip).toHaveBeenCalledTimes(1);
    expect(onSelectSectorChip).toHaveBeenCalledWith('881155');

    // 切换选中态后 data-on 对称翻转
    rerender(
      <BatchSidebar
        batch={closedBatch}
        stats={closedStats}
        extremes={EXTREMES}
        selectedLegIndex={1}
        sectorChips={SECTOR_CHIPS}
        sectorViewCode="881155"
        showSectorSection={true}
        onSelectLeg={onSelectLeg}
        onSelectSectorChip={onSelectSectorChip}
      />,
    );
    expect(getLegCard(0)).toHaveAttribute('data-on', 'false');
    expect(getLegCard(1)).toHaveAttribute('data-on', 'true');
    const chipsAfter = screen.getAllByTestId('batch-sector-chip');
    expect(chipsAfter[0]).toHaveAttribute('data-on', 'false');
    expect(chipsAfter[1]).toHaveAttribute('data-on', 'true');

    // showSectorSection=false 时整个板块选择小节不渲染
    rerender(
      <BatchSidebar
        batch={closedBatch}
        stats={closedStats}
        extremes={EXTREMES}
        selectedLegIndex={0}
        sectorChips={SECTOR_CHIPS}
        sectorViewCode="881101"
        showSectorSection={false}
        onSelectLeg={onSelectLeg}
        onSelectSectorChip={onSelectSectorChip}
      />,
    );
    expect(screen.queryByTestId('batch-sector-section')).toBeNull();
    expect(screen.queryAllByTestId('batch-sector-chip')).toHaveLength(0);
  });

  it('BatchSidebar 贡献条与极值行', () => {
    const { rerender } = render(
      <BatchSidebar
        batch={closedBatch}
        stats={closedStats}
        extremes={EXTREMES}
        selectedLegIndex={0}
        sectorChips={SECTOR_CHIPS}
        sectorViewCode={null}
        showSectorSection={false}
        onSelectLeg={vi.fn()}
        onSelectSectorChip={vi.fn()}
      />,
    );

    expect(screen.getByTestId('batch-contrib-card')).toBeInTheDocument();
    expect(screen.getAllByTestId('batch-contrib-row')).toHaveLength(closedBatch.legs.length);
    expect(getContribRow(0)).toHaveTextContent('+4.00%');
    expect(getContribRow(1)).toHaveTextContent('-1.20%');

    const total = screen.getByTestId('batch-contrib-total');
    expect(total).toHaveTextContent('+2.80%');
    expect(total).toHaveTextContent('等权');

    const extremesEl = screen.getByTestId('batch-extremes');
    expect(extremesEl).toHaveTextContent('峰 +5.3%');
    expect(extremesEl).toHaveTextContent('谷 -1.2%');
    expect(extremesEl.textContent).toBe('峰 +5.3% / 谷 -1.2%');

    // 极值为 null 时显示 --
    rerender(
      <BatchSidebar
        batch={closedBatch}
        stats={closedStats}
        extremes={{ maxGainPct: null, maxLossPct: null }}
        selectedLegIndex={0}
        sectorChips={SECTOR_CHIPS}
        sectorViewCode={null}
        showSectorSection={false}
        onSelectLeg={vi.fn()}
        onSelectSectorChip={vi.fn()}
      />,
    );
    expect(screen.getByTestId('batch-extremes')).toHaveTextContent('--');
    expect(screen.getByTestId('batch-extremes').textContent).toBe('峰 -- / 谷 --');

    // 金额加权口径与部分缺价腿（contribPct=null）不出现 NaN
    const amountTrades = [
      { ...TRADE_0, shares: 300 },
      { ...TRADE_1, shares: 100 },
    ];
    const amountBatch = deriveBatches(amountTrades, DATES, DATA_END)[0];
    rerender(
      <BatchSidebar
        batch={amountBatch}
        stats={computeBatchReturns(amountBatch, {}, {})}
        extremes={{ maxGainPct: 5.3, maxLossPct: null }}
        selectedLegIndex={0}
        sectorChips={[]}
        sectorViewCode={null}
        showSectorSection={false}
        onSelectLeg={vi.fn()}
        onSelectSectorChip={vi.fn()}
      />,
    );
    expect(screen.getByTestId('batch-contrib-total')).toHaveTextContent('按建仓金额加权');
    expect(screen.getByTestId('batch-contrib-total')).toHaveTextContent('+3.84%');
    expect(screen.getByTestId('batch-extremes').textContent).toBe('峰 +5.3% / 谷 --');

    const missingPriceBatch = deriveBatches(
      [TRADE_0, TRADE_1, mkTrade({ code: '600000', buyDate: '2024-03-11', sellDate: '2024-03-12', buyPrice: 0, sellPrice: 10 })],
      DATES,
      DATA_END,
    )[0];
    rerender(
      <BatchSidebar
        batch={missingPriceBatch}
        stats={computeBatchReturns(missingPriceBatch, {}, {})}
        extremes={{ maxGainPct: null, maxLossPct: null }}
        selectedLegIndex={0}
        sectorChips={[]}
        sectorViewCode={null}
        showSectorSection={false}
        onSelectLeg={vi.fn()}
        onSelectSectorChip={vi.fn()}
      />,
    );
    expect(screen.getAllByTestId('batch-contrib-row')).toHaveLength(missingPriceBatch.legs.length);
    expect(getContribRow(2)).toHaveTextContent('--');
    expect(screen.getByTestId('batch-contrib-card').textContent ?? '').not.toContain('NaN%');
  });

  it('未平仓腿估值加载中不误标价格缺失 仅买入基准价缺失时提示', () => {
    const baseProps = {
      extremes: { maxGainPct: null, maxLossPct: null },
      selectedLegIndex: 0,
      sectorChips: [],
      sectorViewCode: null,
      showSectorSection: false,
      onSelectLeg: vi.fn(),
      onSelectSectorChip: vi.fn(),
    };

    // 用例 A：买入价 100 已知，lastClose 尚未加载 → legRetPct/priceMissing 为 null/true 但 entryPrice=100
    const openLoading = deriveBatches(
      [mkTrade({
        code: '601127', name: '赛力斯', buyDate: '2024-03-11', sellDate: null,
        buyPrice: 100, sellPrice: 888, exitReason: '神秘卖出原因',
      })],
      DATES,
      DATA_END,
    )[0];
    const loadingStats = computeBatchReturns(openLoading, {}, {});
    expect(loadingStats.legs[0].entryPrice).toBe(100);
    expect(loadingStats.legs[0].priceMissing).toBe(true);

    const { rerender } = render(
      <BatchSidebar {...baseProps} batch={openLoading} stats={loadingStats} />,
    );
    const cardA = getLegCard(0);
    expect(cardA).toHaveTextContent('未平仓');
    expect(cardA).toHaveTextContent('买 100.00');
    expect(cardA).toHaveTextContent('浮 --');
    expect(cardA.textContent ?? '').not.toContain('价格缺失');
    expect(cardA).not.toHaveTextContent('888');
    expect(cardA).not.toHaveTextContent('神秘卖出原因');

    // 用例 B：买入价本身也缺失（buyPrice=null、entryFallback={}、lastClose={}）→ entryPrice=null
    const openNoBuyPrice = deriveBatches(
      [mkTrade({
        code: '601127', name: '赛力斯', buyDate: '2024-03-11', sellDate: null,
        buyPrice: null, sellPrice: null, exitReason: '神秘卖出原因',
      })],
      DATES,
      DATA_END,
    )[0];
    const noBuyStats = computeBatchReturns(openNoBuyPrice, {}, {});
    expect(noBuyStats.legs[0].entryPrice).toBeNull();

    rerender(
      <BatchSidebar {...baseProps} batch={openNoBuyPrice} stats={noBuyStats} />,
    );
    const cardB = getLegCard(0);
    expect(cardB).toHaveTextContent('未平仓');
    expect(cardB.textContent ?? '').toContain('价格缺失');
    expect(cardB).not.toHaveTextContent('888');
    expect(cardB).not.toHaveTextContent('神秘卖出原因');
    expect(cardB.textContent ?? '').not.toContain('NaN%');

    // 已平仓腿估值缺失但买入价存在时也不标价格缺失；买入价真缺失时才标状态标签
    const closedLoading = deriveBatches(
      [mkTrade({ code: '600001', name: '测试股', buyDate: '2024-03-11', sellDate: '2024-03-15', buyPrice: 50, sellPrice: null })],
      DATES,
      DATA_END,
    )[0];
    rerender(
      <BatchSidebar {...baseProps} batch={closedLoading} stats={computeBatchReturns(closedLoading, {}, {})} />,
    );
    const cardClosed = getLegCard(0);
    expect(cardClosed.textContent ?? '').not.toContain('价格缺失');
  });
});
