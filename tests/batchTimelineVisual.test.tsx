// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import React, { useMemo, useState } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { addDays } from '../src/shared/dateCode';
import { OverlayContext } from '../src/web/context/AppContexts';
import { computeBatchMaskView } from '../src/web/batch/batchModel';
import type { BatchLeg, BatchModel, BatchReturnStats } from '../src/web/batch/types';
import {
  BATCH_TRACK_PAD_L,
  computeBrushRect,
  renderBatchMiniSvg,
  renderBatchTrackSvg,
} from '../src/web/batch/renderBatchTimeline';
import { BatchTimelinePanel, type BatchTimelinePanelProps } from '../src/web/batch/BatchTimelinePanel';

const DATES = Array.from({ length: 130 }, (_, i) => addDays('2024-03-01', i));

function makeLeg(
  legIndex: number,
  code: string,
  name: string,
  buyIdx: number,
  sellIdx: number | null,
): BatchLeg {
  const sellDate = sellIdx != null ? DATES[sellIdx] : null;
  return {
    legIndex,
    code,
    name,
    buyDate: DATES[buyIdx],
    sellDate,
    buyIdx,
    sellIdx,
    legEndIdx: sellIdx ?? DATES.length - 1,
    trade: {
      type: 'stock',
      code,
      name,
      buyDate: DATES[buyIdx],
      sellDate,
      buyPrice: 10,
      sellPrice: sellIdx != null ? 11 : null,
    },
  };
}

function makeBatch(
  id: string,
  no: number,
  legs: BatchLeg[],
  buyIdxOverride?: number,
): BatchModel {
  const buyIdx = buyIdxOverride ?? Math.min(...legs.map((l) => l.buyIdx));
  const batchEndIdx = Math.max(buyIdx, ...legs.map((l) => l.legEndIdx));
  return {
    id,
    no,
    buyDate: DATES[buyIdx],
    buyIdx,
    batchEndIdx,
    batchEndDate: DATES[batchEndIdx],
    isOpen: legs.some((l) => l.sellDate == null),
    legs,
    mainSectorCode: null,
  };
}

function makeStats(batchRetPct: number | null, legCount: number): BatchReturnStats {
  return {
    batchRetPct,
    weightMode: 'equal',
    legs: Array.from({ length: legCount }, (_, legIndex) => ({
      legIndex,
      entryPrice: 10,
      exitOrLastPrice: 11,
      legRetPct: legIndex % 2 === 0 ? batchRetPct : -3.3,
      weight: 1 / legCount,
      contribPct: null,
      priceMissing: false,
    })),
  };
}

function Harness(props: { children: React.ReactNode }) {
  const [count, setCount] = useState(0);
  const registerOverlay = React.useCallback((d: number) => setCount((c) => c + d), []);
  const value = useMemo(() => ({ overlayCount: count, registerOverlay }), [count, registerOverlay]);
  return (
    <OverlayContext.Provider value={value}>
      <div data-testid="overlay-count">{count}</div>
      {props.children}
    </OverlayContext.Provider>
  );
}

function blockEl(svg: string, bi: number): Element {
  const doc = new DOMParser().parseFromString(svg, 'image/svg+xml');
  const el = doc.querySelector(`g.batch-blk[data-bi="${bi}"]`);
  expect(el).not.toBeNull();
  return el!;
}

afterEach(() => {
  cleanup();
});

describe('批次轨道视觉打磨：多子条与可点 +N 剩余腿浮层', () => {
  const legs6 = [
    makeLeg(0, '600001', '股票甲', 0, 10),
    makeLeg(1, '600002', '股票乙', 0, 9),
    makeLeg(2, '600003', '股票丙', 0, 8),
    makeLeg(3, '600004', '股票丁', 0, 7),
    makeLeg(4, '600005', '股票戊', 0, 6),
    makeLeg(5, '600006', '股票己', 0, 5),
  ];
  const batch6 = makeBatch('b6', 1, legs6);
  const returns = { b6: makeStats(2.5, 6) };

  function panelProps(overrides: Partial<BatchTimelinePanelProps> = {}): BatchTimelinePanelProps {
    return {
      dates: DATES,
      batches: [batch6],
      maskView: computeBatchMaskView([batch6], 0, DATES, false),
      returns,
      selectedBatchIdx: 0,
      selectedLegIndex: 0,
      onSelectTarget: vi.fn(),
      onCalendarMiss: vi.fn(),
      maskFuture: false,
      onMaskFutureChange: vi.fn(),
      expanded: true,
      onExpandedChange: vi.fn(),
      hint: null,
      ...overrides,
    };
  }

  it('6 腿批直接画出 4 条子条，点击第 3 条子条调 3 实参 (0, 2, true)', () => {
    const props = panelProps();
    const { container } = render(
      <Harness>
        <BatchTimelinePanel {...props} />
      </Harness>,
    );
    const bars = container.querySelectorAll('g.batch-blk[data-bi="0"] rect.batch-sub-bar');
    expect(bars).toHaveLength(4);
    expect(Array.from(bars).map((b) => b.getAttribute('data-leg'))).toEqual(['0:0', '0:1', '0:2', '0:3']);

    fireEvent.click(bars[2]);
    const spy = props.onSelectTarget as ReturnType<typeof vi.fn>;
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenLastCalledWith(0, 2, true);
    expect(spy.mock.calls[0]).toHaveLength(3);
  });

  it('C 类超 4 腿显示可点 +2 徽标，弹出剩余 2 腿列表可点选且不触发选批回调，收起/外部收起时计数归零', () => {
    const props = panelProps();
    const { container, rerender } = render(
      <Harness>
        <BatchTimelinePanel {...props} />
      </Harness>,
    );
    const spy = props.onSelectTarget as ReturnType<typeof vi.fn>;

    const more = container.querySelector('[data-more-legs="0"]')!;
    expect(more).not.toBeNull();
    expect(more.textContent).toContain('+2');

    // 点徽标内的热区 rect：不冒泡成选批或选腿
    fireEvent.click(more.querySelector('rect')!);
    expect(spy).not.toHaveBeenCalled();
    expect(screen.getByTestId('batch-more-legs-pop')).toBeInTheDocument();
    expect(screen.getByTestId('overlay-count').textContent).toBe('1');

    const items = screen.getAllByTestId('batch-more-legs-item');
    expect(items).toHaveLength(2);
    expect(items.map((el) => el.getAttribute('data-leg-index'))).toEqual(['4', '5']);
    expect(items[0].textContent).toContain('股票戊');
    expect(items[0].textContent).toContain('600005');

    // 点第 2 个剩余腿项 → 3 实参 (0, 5, true)，浮层关闭且计数归零
    fireEvent.click(items[1]);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0]).toEqual([0, 5, true]);
    expect(spy.mock.calls[0]).toHaveLength(3);
    expect(screen.queryByTestId('batch-more-legs-pop')).toBeNull();
    expect(screen.getByTestId('overlay-count').textContent).toBe('0');

    // 再打开后外部令 expanded=false（如按 T 收起）→ 浮层消失、计数归零
    fireEvent.click(container.querySelector('[data-more-legs="0"] rect')!);
    expect(screen.getByTestId('overlay-count').textContent).toBe('1');
    rerender(
      <Harness>
        <BatchTimelinePanel {...props} expanded={false} />
      </Harness>,
    );
    expect(screen.queryByTestId('batch-more-legs-pop')).toBeNull();
    expect(screen.getByTestId('overlay-count').textContent).toBe('0');

    // 再展开打开后点 batch-collapse 按钮收起 → 计数同样归零
    rerender(
      <Harness>
        <BatchTimelinePanel {...props} expanded={true} />
      </Harness>,
    );
    fireEvent.click(container.querySelector('[data-more-legs="0"] rect')!);
    expect(screen.getByTestId('overlay-count').textContent).toBe('1');
    fireEvent.click(screen.getByTestId('batch-collapse'));
    expect(screen.queryByTestId('batch-more-legs-pop')).toBeNull();
    expect(screen.getByTestId('overlay-count').textContent).toBe('0');

    // 关闭按钮分支
    rerender(
      <Harness>
        <BatchTimelinePanel {...props} expanded={true} />
      </Harness>,
    );
    fireEvent.click(container.querySelector('[data-more-legs="0"] rect')!);
    fireEvent.click(screen.getByTestId('batch-more-legs-close'));
    expect(screen.queryByTestId('batch-more-legs-pop')).toBeNull();
    expect(screen.getByTestId('overlay-count').textContent).toBe('0');
  });

  it('轨道默认 pxPerDay 为 22，遮罩未来走势复选框在展开态工具行内仍可勾选切换', () => {
    const props = panelProps();
    render(
      <Harness>
        <BatchTimelinePanel {...props} />
      </Harness>,
    );
    const vp = screen.getByTestId('batch-track-scroll');
    const svgW = Number(vp.querySelector('svg')?.getAttribute('width'));
    expect(svgW).toBe(BATCH_TRACK_PAD_L + DATES.length * 22 + 30);

    const label = screen.getByText('遮罩未来走势').closest('label')!;
    fireEvent.click(label);
    expect(props.onMaskFutureChange).toHaveBeenCalledWith(true);
  });
});

describe('B 类色块不越过观察线 F、超长块虚线尾与窄块防叠字', () => {
  it('B 类背景右端与子条均不越过观察线 F，无代码/名称/%/收益 class/子条 label/+N 徽标', () => {
    const bB = makeBatch('bB', 1, [
      makeLeg(0, '600002', '乙二地产', 1, 15),
      makeLeg(1, '600005', '丙五钢铁', 1, 14),
      makeLeg(2, '600006', '庚六有色', 1, 13),
      makeLeg(3, '600007', '辛七传媒', 1, 12),
      makeLeg(4, '600008', '壬八化工', 1, 12),
      makeLeg(5, '600013', '癸九电子', 1, 11),
    ]);
    const bC = makeBatch('bC', 2, [makeLeg(0, '600003', '丁三酿酒', 2, 6)]);
    const batches = [bB, bC];
    // selectedBatchIdx=1 → FIdx=6；bB(batchEndIdx=15 > 6, buyIdx=1 <= 6) 属于 B
    const maskView = computeBatchMaskView(batches, 1, DATES, true);
    expect(maskView.FIdx).toBe(6);
    expect(maskView.items[0].category).toBe('B');

    const svg = renderBatchTrackSvg({
      dates: DATES,
      batches,
      maskView,
      returns: { bB: makeStats(12.3, 3), bC: makeStats(1.2, 1) },
      selectedBatchIdx: 1,
      selectedLegIndex: 0,
      pxPerDay: 36,
    });

    const gB = blockEl(svg, 0);
    const rect = gB.querySelector('rect.batch-blk-rect')!;
    const x = Number(rect.getAttribute('x'));
    const w = Number(rect.getAttribute('width'));
    const fx = BATCH_TRACK_PAD_L + (6 + 1) * 36 - 0.5;
    expect(x + w).toBeLessThanOrEqual(fx);
    // 且其背景宽度对应到 FIdx，而不是拉到 batchEndIdx=15
    expect(x + w).toBeLessThan(BATCH_TRACK_PAD_L + 16 * 36);

    const subEnds = Array.from(gB.querySelectorAll('rect.batch-sub-bar')).map((r) =>
      Number(r.getAttribute('data-sub-end')),
    );
    expect(subEnds.length).toBe(4); // 6 腿 B 类最多画 4 条子条
    for (const e of subEnds) expect(e).toBeLessThanOrEqual(6);

    expect(gB.textContent).toContain('持有中');
    expect(gB.textContent).not.toContain('%');
    expect(gB.textContent).not.toContain('乙二地产');
    expect(gB.textContent).not.toContain('600002');
    expect(gB.querySelector('.batch-blk-ret')).toBeNull();
    expect(gB.querySelector('.batch-sub-label')).toBeNull();
    expect(gB.querySelector('[data-more-legs]')).toBeNull();
    expect(gB.querySelectorAll('[data-more-legs]')).toHaveLength(0);
    expect(gB.querySelector('[data-leg]')?.getAttribute('data-leg')).toBe('0:0');

    // 选中批 B1 (C) 正常显示收益与子条
    const gC = blockEl(svg, 1);
    expect(gC.querySelector('.batch-blk-ret')).not.toBeNull();
  });

  it('超长未平仓批实框限宽前 45 个交易日、虚线尾延伸至真实终点且不响应鼠标，忽略脏卖出字段', () => {
    const openLeg = makeLeg(0, '600009', '长拿未平仓股', 2, null);
    openLeg.trade.sellPrice = 99999;
    openLeg.trade.pnlNet = 88888;
    const openBatch = makeBatch('bOpen', 1, [openLeg]);
    expect(openBatch.batchEndIdx).toBe(129);

    const normalBatch = makeBatch('bNorm', 2, [makeLeg(0, '600010', '普通短持股', 0, 12)]);
    const batches = [openBatch, normalBatch];
    const maskView = computeBatchMaskView(batches, 0, DATES, false);
    const pxPerDay = 20;

    const svg = renderBatchTrackSvg({
      dates: DATES,
      batches,
      maskView,
      returns: { bOpen: makeStats(8.5, 1), bNorm: makeStats(-1.5, 1) },
      selectedBatchIdx: 0,
      selectedLegIndex: 0,
      pxPerDay,
    });

    const gOpen = blockEl(svg, 0);
    const rect = gOpen.querySelector('rect.batch-blk-rect')!;
    const w = Number(rect.getAttribute('width'));
    // buyIdx=2，实框画到 buyIdx + 44 = 46：width = (47*20-2.5) - (2*20+2.5) = 895 = 45*20 - 5
    expect(w).toBeCloseTo(45 * pxPerDay - 5, 6);

    const tail = gOpen.querySelector('line.batch-blk-tail')!;
    expect(tail).not.toBeNull();
    expect(tail.getAttribute('pointer-events')).toBe('none');
    const expectedTailX2 = BATCH_TRACK_PAD_L + (129 + 1) * pxPerDay - 2.5;
    expect(Number(tail.getAttribute('x2'))).toBeCloseTo(expectedTailX2, 6);
    expect(Number(tail.getAttribute('x1'))).toBeGreaterThan(Number(rect.getAttribute('x')) + 100);

    // 未平仓腿 tooltip 不泄露脏 sellPrice/pnlNet，且标明持有中（浮动）
    expect(gOpen.querySelector('title')?.textContent ?? '').not.toContain('99999');
    expect(gOpen.querySelector('title')?.textContent ?? '').not.toContain('88888');
    expect(gOpen.textContent).not.toContain('99999');

    const gNorm = blockEl(svg, 1);
    expect(gNorm.querySelector('line.batch-blk-tail')).toBeNull();
  });

  it('宽度不足时省略左侧批号文本但保留收益率不叠字，A 类窄块（宽度可容时）仍保留未揭示且无腿信息', () => {
    // buyIdx=1, sellIdx=4, pxPerDay=20 → w = 5*20 - 5 = 75px：旧逻辑 w>=56 会同时画批号与收益导致叠字
    const bNarrowC = makeBatch('bNC', 1, [makeLeg(0, '600011', '窄块股', 1, 4)]);
    const bA = makeBatch('bNA', 2, [makeLeg(0, '600012', '未来股', 20, 22)]); // 跨 3 天：w = 55 >= 41
    const batches = [bNarrowC, bA];
    // selectedBatchIdx=0 → FIdx=4，bA buyIdx=20 > 4 属于 A
    const maskView = computeBatchMaskView(batches, 0, DATES, true);
    expect(maskView.items[1].category).toBe('A');

    const pxPerDay = 20;
    const svg = renderBatchTrackSvg({
      dates: DATES,
      batches,
      maskView,
      returns: { bNC: makeStats(2.0, 1), bNA: makeStats(9.9, 1) },
      selectedBatchIdx: 0,
      selectedLegIndex: 0,
      pxPerDay,
    });

    const gC = blockEl(svg, 0);
    const texts = Array.from(gC.querySelectorAll('text')).map((t) => t.textContent ?? '');
    expect(texts.some((t) => t.includes('第 1 批'))).toBe(false);
    expect(gC.querySelector('.batch-blk-ret')?.textContent).toContain('%');

    const gA = blockEl(svg, 1);
    expect(gA.textContent).toContain('未揭示');
    expect(gA.querySelector('[data-leg]')).toBeNull();
    expect(gA.textContent).not.toContain('%');
    expect(gA.textContent).not.toContain('未来股');
  });

  it('A 类块高固定 56 不随腿数变化且无子条 data-leg', () => {
    const a1 = makeBatch('a1', 5, [makeLeg(0, '600021', '甲', 50, 60)]);
    const a2 = makeBatch('a2', 6, [
      makeLeg(0, '600022', '乙', 52, 62),
      makeLeg(1, '600023', '丙', 52, 63),
      makeLeg(2, '600024', '丁', 52, 64),
    ]);
    const sel = makeBatch('sel', 1, [makeLeg(0, '600025', '当前', 0, 4)]);
    const batches = [sel, a1, a2];
    const maskView = computeBatchMaskView(batches, 0, DATES, true);
    const svg = renderBatchTrackSvg({
      dates: DATES,
      batches,
      maskView,
      returns: { sel: makeStats(1, 1), a1: makeStats(3, 1), a2: makeStats(4, 3) },
      selectedBatchIdx: 0,
      selectedLegIndex: 0,
      pxPerDay: 36,
    });
    const h1 = blockEl(svg, 1).querySelector('rect.batch-blk-rect')!.getAttribute('height');
    const h2 = blockEl(svg, 2).querySelector('rect.batch-blk-rect')!.getAttribute('height');
    expect(h1).toBe('56');
    expect(h2).toBe(h1);
    expect(blockEl(svg, 2).querySelectorAll('[data-leg]')).toHaveLength(0);
  });
});

describe('鸟瞰柱形收窄与日历轨道 X 轴对齐', () => {
  it('柱宽 <=8px，柱中心与 brush 共用 trackX 线性映射，SVG preserveAspectRatio=none', () => {
    const batches = Array.from({ length: 19 }, (_, i) => {
      const buyIdx = i * 5;
      return makeBatch(`m${i}`, i + 1, [makeLeg(0, `60${String(i).padStart(4, '0')}`, `股${i}`, buyIdx, buyIdx + 4)]);
    });
    const returns: Record<string, BatchReturnStats> = {};
    batches.forEach((b, i) => {
      returns[b.id] = makeStats((i % 5 - 2) * 3.5, 1);
    });
    const maskView = computeBatchMaskView(batches, 0, DATES, false);
    const trackW = 6000;
    const pxPerDay = 22;

    const svg = renderBatchMiniSvg({
      batches,
      maskView,
      returns,
      selectedBatchIdx: 2,
      trackW,
      pxPerDay,
    });
    const doc = new DOMParser().parseFromString(svg, 'image/svg+xml');
    const rootSvg = doc.querySelector('svg#batch-mini-svg')!;
    expect(rootSvg).not.toBeNull();
    expect(rootSvg.getAttribute('preserveAspectRatio')).toBe('none');
    expect(rootSvg.getAttribute('viewBox')).toBe('0 0 1180 48');

    const rects = Array.from(doc.querySelectorAll('rect.batch-mini-bar'));
    expect(rects).toHaveLength(19);
    const bars = rects.map((r) => ({
      bi: Number(r.getAttribute('data-bi')),
      x: Number(r.getAttribute('x')),
      w: Number(r.getAttribute('width')),
      cx: Number(r.getAttribute('x')) + Number(r.getAttribute('width')) / 2,
    }));
    for (const bar of bars) {
      expect(bar.w).toBeGreaterThanOrEqual(1.5);
      expect(bar.w).toBeLessThanOrEqual(8);
      // 柱中心锚定在 buyIdx 对应的轨道 trackX 映射点（内区不贴边时精确相等）
      const trackX = BATCH_TRACK_PAD_L + batches[bar.bi].buyIdx * pxPerDay;
      const expectedCx = 10 + (trackX / trackW) * 1160;
      if (expectedCx > 20 && expectedCx < 1160) {
        expect(Math.abs(bar.cx - expectedCx)).toBeLessThan(0.5);
      }
    }

    // brush 框选区间 [bx, bx+bw] 精确框住视口内批次柱，视口外较远批次不在 brush 内
    for (const [scrollLeft, clientWidth] of [[0, 1400], [1200, 1400], [3500, 1400]] as const) {
      const brush = computeBrushRect(scrollLeft, clientWidth, trackW);
      const bx = brush.x;
      const bw = brush.width;
      for (const bar of bars) {
        const trackX = BATCH_TRACK_PAD_L + batches[bar.bi].buyIdx * pxPerDay;
        if (trackX >= scrollLeft + 30 && trackX <= scrollLeft + clientWidth - 30) {
          expect(bar.cx).toBeGreaterThanOrEqual(bx - 1);
          expect(bar.cx).toBeLessThanOrEqual(bx + bw + 1);
        } else if (trackX < scrollLeft - clientWidth * 0.5 || trackX > scrollLeft + clientWidth * 1.5) {
          expect(bar.cx < bx - 1 || bar.cx > bx + bw + 1).toBe(true);
        }
      }
    }
  });

  it('点击鸟瞰图位置与轨道日历 trackX 互逆（按点击点居中定位）', () => {
    const batches = Array.from({ length: 12 }, (_, i) => {
      const buyIdx = i * 8;
      return makeBatch(`c${i}`, i + 1, [makeLeg(0, `60${String(i).padStart(4, '0')}`, `股${i}`, buyIdx, buyIdx + 5)]);
    });
    const returns: Record<string, BatchReturnStats> = {};
    batches.forEach((b) => {
      returns[b.id] = makeStats(2, 1);
    });
    const props: BatchTimelinePanelProps = {
      dates: DATES,
      batches,
      maskView: computeBatchMaskView(batches, 0, DATES, false),
      returns,
      selectedBatchIdx: 0,
      selectedLegIndex: 0,
      onSelectTarget: vi.fn(),
      onCalendarMiss: vi.fn(),
      maskFuture: false,
      onMaskFutureChange: vi.fn(),
      expanded: true,
      onExpandedChange: vi.fn(),
      hint: null,
    };
    render(
      <Harness>
        <BatchTimelinePanel {...props} />
      </Harness>,
    );
    const vp = screen.getByTestId('batch-track-scroll');
    const trackW = Number(vp.querySelector('svg')!.getAttribute('width'));
    Object.defineProperty(vp, 'clientWidth', { value: 300, configurable: true });
    vp.scrollLeft = 0;

    const miniWrap = screen.getByTestId('batch-mini-wrap');
    vi.spyOn(miniWrap, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 0,
      right: 1180,
      bottom: 48,
      width: 1180,
      height: 48,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    } as DOMRect);

    const bK = batches[1];
    const trackX = BATCH_TRACK_PAD_L + bK.buyIdx * 22;
    const clientX = 10 + (trackX / trackW) * 1160;
    fireEvent.mouseDown(miniWrap, { button: 0, clientX });
    fireEvent.mouseUp(window);

    const expectedLeft = trackX - 300 / 2;
    expect(Math.abs(vp.scrollLeft - expectedLeft)).toBeLessThan(1);
  });
});

describe('终审与截图集中修复回归', () => {
  function sixLegBatch(id: string, no: number, buyIdx: number, sellIdx: number): BatchModel {
    return makeBatch(
      id,
      no,
      Array.from({ length: 6 }, (_, i) =>
        makeLeg(i, `60${String(no * 10 + i).padStart(4, '0')}`, `腿${no}-${i}`, buyIdx, sellIdx),
      ),
      buyIdx,
    );
  }

  it('I-1a：+N 打开时切换遮罩使来源批变 A（浮层隐藏），overlayCount 必须归零且取消遮罩后不复活', () => {
    const b0 = makeBatch('m0', 1, [makeLeg(0, '600101', '当前短批', 0, 5)]);
    const b1 = sixLegBatch('m1', 2, 10, 14); // buyIdx=10 > FIdx=5：开遮罩后变 A
    const batches = [b0, b1];

    const { rerender } = render(
      <Harness>
        <BatchTimelinePanel
          dates={DATES}
          batches={batches}
          maskView={computeBatchMaskView(batches, 0, DATES, false)}
          returns={{ m0: makeStats(1, 1), m1: makeStats(3, 6) }}
          selectedBatchIdx={0}
          selectedLegIndex={0}
          onSelectTarget={vi.fn()}
          maskFuture={false}
          onMaskFutureChange={vi.fn()}
          expanded={true}
          onExpandedChange={vi.fn()}
        />
      </Harness>,
    );

    fireEvent.click(document.querySelector('[data-more-legs="1"] rect')!);
    expect(screen.getByTestId('batch-more-legs-pop')).toBeInTheDocument();
    expect(screen.getByTestId('overlay-count').textContent).toBe('1');

    // 切到遮罩 true：b1 变 A 类
    rerender(
      <Harness>
        <BatchTimelinePanel
          dates={DATES}
          batches={batches}
          maskView={computeBatchMaskView(batches, 0, DATES, true)}
          returns={{ m0: makeStats(1, 1), m1: makeStats(3, 6) }}
          selectedBatchIdx={0}
          selectedLegIndex={0}
          onSelectTarget={vi.fn()}
          maskFuture={true}
          onMaskFutureChange={vi.fn()}
          expanded={true}
          onExpandedChange={vi.fn()}
        />
      </Harness>,
    );
    expect(screen.queryByTestId('batch-more-legs-pop')).toBeNull();
    expect(screen.getByTestId('overlay-count').textContent).toBe('0');

    // 取消遮罩：b1 恢复 C 类，但浮层不应带着过期 moreLegsBi 自动复活
    rerender(
      <Harness>
        <BatchTimelinePanel
          dates={DATES}
          batches={batches}
          maskView={computeBatchMaskView(batches, 0, DATES, false)}
          returns={{ m0: makeStats(1, 1), m1: makeStats(3, 6) }}
          selectedBatchIdx={0}
          selectedLegIndex={0}
          onSelectTarget={vi.fn()}
          maskFuture={false}
          onMaskFutureChange={vi.fn()}
          expanded={true}
          onExpandedChange={vi.fn()}
        />
      </Harness>,
    );
    expect(screen.queryByTestId('batch-more-legs-pop')).toBeNull();
    expect(screen.getByTestId('overlay-count').textContent).toBe('0');
  });

  it('I-1b：打开 +N 后点 batch-next / batch-prev 或外部切批（抽屉跳转改 selectedBatchIdx）都关闭浮层且计数归零', () => {
    const b0 = makeBatch('n0', 1, [makeLeg(0, '600101', '批0', 0, 5)]);
    const b1 = sixLegBatch('n1', 2, 10, 14);
    const b2 = makeBatch('n2', 3, [makeLeg(0, '600102', '批2', 30, 36)]);
    const batches = [b0, b1, b2];

    function ControlledNav() {
      const [sel, setSel] = useState(0);
      const [ext, setExt] = useState(0);
      void ext;
      return (
        <Harness>
          <button type="button" data-testid="external-jump" onClick={() => setSel(2)}>
            外部跳转
          </button>
          <BatchTimelinePanel
            dates={DATES}
            batches={batches}
            maskView={computeBatchMaskView(batches, sel, DATES, false)}
            returns={{ n0: makeStats(1, 1), n1: makeStats(3, 6), n2: makeStats(2, 1) }}
            selectedBatchIdx={sel}
            selectedLegIndex={0}
            onSelectTarget={(bi) => setSel(bi)}
            maskFuture={false}
            onMaskFutureChange={vi.fn()}
            expanded={true}
            onExpandedChange={vi.fn()}
          />
        </Harness>
      );
    }

    render(<ControlledNav />);
    // batch-next
    fireEvent.click(document.querySelector('[data-more-legs="1"] rect')!);
    expect(screen.getByTestId('overlay-count').textContent).toBe('1');
    fireEvent.click(screen.getByTestId('batch-next'));
    expect(screen.getByTestId('batch-timeline-pos').textContent).toContain('第 2 / 3 批');
    expect(screen.queryByTestId('batch-more-legs-pop')).toBeNull();
    expect(screen.getByTestId('overlay-count').textContent).toBe('0');

    // batch-prev：b1 在新选批 b2 下是 C（sel=1, FIdx=14 >= 14）仍有徽标
    fireEvent.click(document.querySelector('[data-more-legs="1"] rect')!);
    expect(screen.getByTestId('overlay-count').textContent).toBe('1');
    fireEvent.click(screen.getByTestId('batch-prev'));
    expect(screen.getByTestId('batch-timeline-pos').textContent).toContain('第 1 / 3 批');
    expect(screen.queryByTestId('batch-more-legs-pop')).toBeNull();
    expect(screen.getByTestId('overlay-count').textContent).toBe('0');

    // 外部跳转（模拟 TradesDrawer 只改 selectedBatchIdx）
    fireEvent.click(document.querySelector('[data-more-legs="1"] rect')!);
    expect(screen.getByTestId('overlay-count').textContent).toBe('1');
    fireEvent.click(screen.getByTestId('external-jump'));
    expect(screen.queryByTestId('batch-more-legs-pop')).toBeNull();
    expect(screen.getByTestId('overlay-count').textContent).toBe('0');
  });

  it('状态机加固：同徽标再点关闭、跨批徽标切换计数恒为 1、点轨道块/子条/日历格关闭、unmount 与 StrictMode 计数准确', () => {
    const b0 = sixLegBatch('s0', 1, 0, 4); // 与 s1 buy 区间不相交需错开：s0 0..4 不够 6 腿？用 6 腿同 buy=0 sell=4 各 leg sell 不同但都 <=4，batchEnd=4
    const b1 = sixLegBatch('s1', 2, 10, 14);
    const batches = [b0, b1];
    const mkProps = (over: Partial<BatchTimelinePanelProps> = {}): BatchTimelinePanelProps => ({
      dates: DATES,
      batches,
      maskView: computeBatchMaskView(batches, 0, DATES, false),
      returns: { s0: makeStats(2, 6), s1: makeStats(3, 6) },
      selectedBatchIdx: 0,
      selectedLegIndex: 0,
      onSelectTarget: vi.fn(),
      maskFuture: false,
      onMaskFutureChange: vi.fn(),
      expanded: true,
      onExpandedChange: vi.fn(),
      ...over,
    });

    // StrictMode 挂载下验证计数准确
    const strictRender = render(
      <React.StrictMode>
        <Harness>
          <BatchTimelinePanel {...mkProps()} />
        </Harness>
      </React.StrictMode>,
    );
    const strictCount = () =>
      strictRender.container.querySelector('[data-testid="overlay-count"]')!.textContent;
    expect(strictCount()).toBe('0');

    // 同徽标 toggle 关闭
    fireEvent.click(document.querySelector('[data-more-legs="0"] rect')!);
    expect(strictCount()).toBe('1');
    fireEvent.click(document.querySelector('[data-more-legs="0"] rect')!);
    expect(strictCount()).toBe('0');
    expect(screen.queryByTestId('batch-more-legs-pop')).toBeNull();

    // 跨批徽标直接切换：仍只有 1 个浮层、计数恒 1、内容切到新批
    fireEvent.click(document.querySelector('[data-more-legs="0"] rect')!);
    expect(screen.getByTestId('batch-more-legs-pop').textContent).toContain('第 1 批');
    fireEvent.click(document.querySelector('[data-more-legs="1"] rect')!);
    expect(screen.getAllByTestId('batch-more-legs-pop')).toHaveLength(1);
    expect(strictCount()).toBe('1');
    expect(screen.getByTestId('batch-more-legs-pop').textContent).toContain('第 2 批');

    // 点轨道其它子条关闭浮层
    const spyProps = strictRender.container.querySelector('g.batch-blk[data-bi="0"] [data-leg="0:1"]')!;
    fireEvent.click(spyProps);
    expect(screen.queryByTestId('batch-more-legs-pop')).toBeNull();
    expect(strictCount()).toBe('0');

    // 点轨道其它块关闭
    fireEvent.click(document.querySelector('[data-more-legs="1"] rect')!);
    fireEvent.click(document.querySelector('g.batch-blk[data-bi="0"] rect.batch-blk-rect')!);
    expect(screen.queryByTestId('batch-more-legs-pop')).toBeNull();
    expect(strictCount()).toBe('0');

    // 点日历格（0 覆盖分支 day 100）关闭
    fireEvent.click(document.querySelector('[data-more-legs="0"] rect')!);
    fireEvent.click(document.querySelector('rect.batch-cal-cell[data-cal="100"]')!);
    expect(screen.queryByTestId('batch-more-legs-pop')).toBeNull();
    expect(strictCount()).toBe('0');

    strictRender.unmount();

    // 浮层打开时卸载面板组件本身（保留外层 OverlayContext 计数器挂载）→ 清理 effect 后计数归零
    function UnmountHost() {
      const [show, setShow] = useState(true);
      return (
        <Harness>
          <button type="button" data-testid="unmount-panel" onClick={() => setShow(false)}>
            卸载面板
          </button>
          {show ? <BatchTimelinePanel {...mkProps()} /> : null}
        </Harness>
      );
    }
    const uh = render(<UnmountHost />);
    const uhCount = () => uh.container.querySelector('[data-testid="overlay-count"]')!.textContent;
    fireEvent.click(uh.container.querySelector('[data-more-legs="0"] rect')!);
    expect(uhCount()).toBe('1');
    fireEvent.click(screen.getByTestId('unmount-panel'));
    expect(uhCount()).toBe('0');
  });

  it('A 类色块画在自身建仓日历位置且宽度正常，不坍缩到观察线；超窄 1 天 A 块不溢出「未揭示」文字', () => {
    const sel = makeBatch('sa0', 1, [makeLeg(0, '600201', '选中短批', 2, 6)]); // FIdx = 6
    const aWide = makeBatch('sa1', 2, [makeLeg(0, '600202', '未来宽批', 12, 15)]); // 跨 4 天
    const aTiny = makeBatch('sa2', 3, [makeLeg(0, '600203', '未来窄批', 20, 20)]); // 跨 1 天
    const batches = [sel, aWide, aTiny];
    const maskView = computeBatchMaskView(batches, 0, DATES, true);
    expect(maskView.FIdx).toBe(6);
    expect(maskView.items[1].category).toBe('A');
    expect(maskView.items[2].category).toBe('A');

    const pxPerDay = 18;
    const fx = BATCH_TRACK_PAD_L + (6 + 1) * pxPerDay - 0.5;
    const svg = renderBatchTrackSvg({
      dates: DATES,
      batches,
      maskView,
      returns: { sa0: makeStats(1, 1), sa1: makeStats(2, 1), sa2: makeStats(3, 1) },
      selectedBatchIdx: 0,
      selectedLegIndex: 0,
      pxPerDay,
    });

    // 跨 4 天的 A 块：画在 buyIdx=12 的日历位置，宽 67px，整体在观察线 fx 右侧（不坍缩到 F）
    const gWide = blockEl(svg, 1);
    const rectWide = gWide.querySelector('rect.batch-blk-rect')!;
    const wx = Number(rectWide.getAttribute('x'));
    const ww = Number(rectWide.getAttribute('width'));
    expect(wx).toBeCloseTo(BATCH_TRACK_PAD_L + 12 * pxPerDay + 2.5, 4);
    expect(ww).toBeCloseTo(4 * pxPerDay - 5, 4);
    expect(wx).toBeGreaterThan(fx);
    expect(gWide.textContent).toContain('未揭示');
    expect(gWide.textContent).not.toContain('%');
    expect(gWide.querySelector('[data-leg]')).toBeNull();

    // 跨 1 天的超窄 A 块：宽 13px，不画 33px 宽会溢出叠字的「未揭示」文本，但保留 <title> 与暗灰样式
    const gTiny = blockEl(svg, 2);
    const rectTiny = gTiny.querySelector('rect.batch-blk-rect')!;
    expect(Number(rectTiny.getAttribute('width'))).toBeLessThan(20);
    expect(gTiny.querySelector('title')?.textContent).toBe('观察日之后建仓的批次（盲测遮罩中）');
    expect(rectTiny.getAttribute('fill')).toBe('#182132');
    const tinyTexts = Array.from(gTiny.querySelectorAll('text')).map((t) => t.textContent);
    expect(tinyTexts).not.toContain('未揭示');
  });

  it('日历顶尺在 pxPerDay=18/22 下相邻标签不重叠，22 不画 MM-DD，36 时周一显示 MM-DD', () => {
    const sel = makeBatch('cal-sel', 1, [makeLeg(0, '600301', '甲', 0, 3)]);
    const batches = [sel];
    const maskView = computeBatchMaskView(batches, 0, DATES, false);

    const estW = (s: string, fontSize: number) => {
      let w = 0;
      for (const ch of s) w += (ch.codePointAt(0) ?? 0) > 255 ? fontSize : fontSize * 0.6;
      return w;
    };

    for (const pxPerDay of [18, 22]) {
      const svg = renderBatchTrackSvg({
        dates: DATES,
        batches,
        maskView,
        returns: { 'cal-sel': makeStats(1, 1) },
        selectedBatchIdx: 0,
        selectedLegIndex: 0,
        pxPerDay,
      });
      const doc = new DOMParser().parseFromString(svg, 'image/svg+xml');
      const labels = Array.from(doc.querySelectorAll('g.batch-cal-day text')).map((t) => {
        const x = Number(t.getAttribute('x'));
        const s = t.textContent ?? '';
        return { s, x, r: x + estW(s, 10) };
      });
      for (let i = 1; i < labels.length; i++) {
        expect(labels[i].x).toBeGreaterThanOrEqual(labels[i - 1].r + 0.5);
      }
      if (pxPerDay === 22) {
        expect(labels.every((l) => !l.s.includes('-'))).toBe(true);
      }
    }

    // pxPerDay=34（>=34）时周一恢复 MM-DD，且同样不重叠
    const wideSvg = renderBatchTrackSvg({
      dates: DATES,
      batches,
      maskView,
      returns: { 'cal-sel': makeStats(1, 1) },
      selectedBatchIdx: 0,
      selectedLegIndex: 0,
      pxPerDay: 34,
    });
    const wdoc = new DOMParser().parseFromString(wideSvg, 'image/svg+xml');
    const wlabels = Array.from(wdoc.querySelectorAll('g.batch-cal-day text')).map((t) => {
      const x = Number(t.getAttribute('x'));
      const s = t.textContent ?? '';
      return { s, x, r: x + estW(s, 10) };
    });
    expect(wlabels.some((l) => l.s.includes('-'))).toBe(true);
    for (let i = 1; i < wlabels.length; i++) {
      expect(wlabels[i].x).toBeGreaterThanOrEqual(wlabels[i - 1].r + 0.5);
    }
  });

  it('超窄 1 天 B 块「持有中…」左对齐在块内起笔，不向右/左错位溢出，长跨度 B 块虚线尾也不越过观察线 F', () => {
    const sel = makeBatch('bs0', 1, [makeLeg(0, '600401', '观察批', 0, 50)]); // FIdx=50
    const bB1 = makeBatch('bB1', 2, [makeLeg(0, '600403', 'B长持', 2, 80)]); // buy=2<=50, end=80>50 → B，跨度到 F 为 49 天 > 45
    // 构造 1 天宽 B 块：buyIdx 恰等于 FIdx(50)，batchEndIdx=60 > 50 → drawEndIdx=FIdx=50 → solidEndIdx=50 → 块跨度恰好 1 天
    const bOneDay = makeBatch('bOne', 4, [makeLeg(0, '600405', 'B一天宽', 50, 60)]);
    const batches = [sel, bB1, bOneDay];
    const maskView = computeBatchMaskView(batches, 0, DATES, true);
    expect(maskView.FIdx).toBe(50);
    expect(maskView.items[1].category).toBe('B');
    expect(maskView.items[2].category).toBe('B');

    const pxPerDay = 18;
    const fx = BATCH_TRACK_PAD_L + (50 + 1) * pxPerDay - 0.5;
    const svg = renderBatchTrackSvg({
      dates: DATES,
      batches,
      maskView,
      returns: { bs0: makeStats(1, 1), bB1: makeStats(2, 1), bOne: makeStats(3, 1) },
      selectedBatchIdx: 0,
      selectedLegIndex: 0,
      pxPerDay,
    });

    // bOneDay 的绘制区间恰好 [50, 50] → w = 18-5 = 13px
    const gOne = blockEl(svg, 2);
    const rOne = gOne.querySelector('rect.batch-blk-rect')!;
    expect(Number(rOne.getAttribute('width'))).toBeLessThan(20);
    const holdText = Array.from(gOne.querySelectorAll('text')).find((t) => t.textContent === '持有中…')!;
    expect(holdText).toBeTruthy();
    expect(holdText.getAttribute('text-anchor')).toBe('start');
    expect(Number(holdText.getAttribute('x'))).toBeGreaterThanOrEqual(Number(rOne.getAttribute('x')));

    // 长跨度 B 块（drawEndIdx=FIdx=50 距 buy=2 共 49 交易日 > 45）有虚线尾，且虚线尾终点也不越观察线 fx
    const gLongB = blockEl(svg, 1);
    const tail = gLongB.querySelector('line.batch-blk-tail');
    expect(tail).not.toBeNull();
    expect(tail!.getAttribute('pointer-events')).toBe('none');
    expect(Number(tail!.getAttribute('x2'))).toBeLessThanOrEqual(fx);
  });

  it('鸟瞰图选中批次柱绘制在其它柱之上（brush 之前），不被邻近柱身盖住', () => {
    const batches = Array.from({ length: 5 }, (_, i) =>
      makeBatch(`mp${i}`, i + 1, [makeLeg(0, `60050${i}`, `股${i}`, i * 5, i * 5 + 2)]),
    );
    const returns: Record<string, BatchReturnStats> = {};
    batches.forEach((b) => {
      returns[b.id] = makeStats(5, 1);
    });
    const svg = renderBatchMiniSvg({
      batches,
      maskView: computeBatchMaskView(batches, 1, DATES, false),
      returns,
      selectedBatchIdx: 1,
      trackW: 2000,
      pxPerDay: 22,
    });
    const positions = Array.from(svg.matchAll(/<rect class="batch-mini-bar"[^>]*data-bi="(\d+)"[^>]*>/g)).map(
      (m) => ({ bi: Number(m[1]), idx: m.index! }),
    );
    expect(positions).toHaveLength(5);
    const selPos = positions.find((p) => p.bi === 1)!;
    for (const p of positions) {
      if (p.bi !== 1) expect(selPos.idx).toBeGreaterThan(p.idx);
    }
    expect(selPos.idx).toBeLessThan(svg.indexOf('id="batch-mini-brush"'));
  });
});
