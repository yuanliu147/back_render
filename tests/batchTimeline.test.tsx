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
  BATCH_TRACK_PAD_R,
  computeBatchTrackGeometry,
  computeBrushRect,
  renderBatchMiniSvg,
  renderBatchTrackSvg,
} from '../src/web/batch/renderBatchTimeline';
import { BatchTimelinePanel, type BatchTimelinePanelProps } from '../src/web/batch/BatchTimelinePanel';

const DATES = Array.from({ length: 20 }, (_, i) => addDays('2024-03-01', i));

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
    legEndIdx: sellIdx ?? buyIdx,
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
  buyIdx: number,
  batchEndIdx: number,
  legs: BatchLeg[],
): BatchModel {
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

// 注意：数组故意不按 buyIdx 升序（B3 buy=8 排在 B4 buy=5 前），验证几何对乱序输入也保证同泳道不相交
const B1 = makeBatch('batch-b1', 1, 0, 4, [
  makeLeg(0, '600001', '甲一银行', 0, 4),
]);
const B2 = makeBatch('batch-b2', 2, 2, 9, [
  makeLeg(0, '600002', '乙二地产', 2, 9),
  makeLeg(1, '600005', '丙五钢铁', 2, 7), // L1 在 idx 7 已卖出，B 类不得泄露卖出日与收益
]);
const B3 = makeBatch('batch-b3', 3, 8, 11, [
  makeLeg(0, '600003', '丁三酿酒', 8, 11),
]);
const B4 = makeBatch('batch-b4', 4, 5, 6, [
  makeLeg(0, '600004', '戊四机械', 5, 6),
]);
const BATCHES: BatchModel[] = [B1, B2, B3, B4];

function makeStats(batchRetPct: number | null, legRets: (number | null)[]): BatchReturnStats {
  return {
    batchRetPct,
    weightMode: 'equal',
    legs: legRets.map((legRetPct, legIndex) => ({
      legIndex,
      entryPrice: 10,
      exitOrLastPrice: 11,
      legRetPct,
      weight: 1 / legRets.length,
      contribPct: null,
      priceMissing: legRetPct == null,
    })),
  };
}

const RETURNS: Record<string, BatchReturnStats> = {
  'batch-b1': makeStats(-5.25, [-5.25]),
  'batch-b2': makeStats(-3.42, [-4.1, 2.2]),
  'batch-b3': makeStats(8.8, [8.8]),
  'batch-b4': makeStats(2.4, [2.4]),
};

function blockFragment(svg: string, bi: number): string {
  const startMarker = `<g class="batch-blk" data-bi="${bi}"`;
  const start = svg.indexOf(startMarker);
  expect(start).toBeGreaterThanOrEqual(0);
  const next = svg.indexOf('<g class="batch-blk"', start + startMarker.length);
  return svg.slice(start, next === -1 ? svg.length : next);
}

function parseSvg(svg: string): Document {
  const doc = new DOMParser().parseFromString(svg, 'image/svg+xml');
  expect(doc.querySelector('parsererror')).toBeNull();
  return doc;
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

function makePanelProps(overrides: Partial<BatchTimelinePanelProps> = {}): BatchTimelinePanelProps {
  const selectedBatchIdx = overrides.selectedBatchIdx ?? 0;
  const maskFuture = overrides.maskFuture ?? true;
  return {
    dates: DATES,
    batches: BATCHES,
    maskView: computeBatchMaskView(BATCHES, selectedBatchIdx, DATES, maskFuture),
    returns: RETURNS,
    selectedBatchIdx,
    selectedLegIndex: 0,
    onSelectTarget: vi.fn(),
    onCalendarMiss: vi.fn(),
    maskFuture,
    onMaskFutureChange: vi.fn(),
    expanded: true,
    onExpandedChange: vi.fn(),
    hint: null,
    ...overrides,
  };
}

function renderPanel(props: BatchTimelinePanelProps) {
  return render(
    <Harness>
      <BatchTimelinePanel {...props} />
    </Harness>,
  );
}

afterEach(() => {
  cleanup();
});

describe('computeBatchTrackGeometry', () => {
  it('像素总宽、行高公式正确，重叠批次分行', () => {
    const g = computeBatchTrackGeometry(20, BATCHES, 20);
    expect(BATCH_TRACK_PAD_L).toBe(16);
    expect(BATCH_TRACK_PAD_R).toBe(30);
    expect(g.trackW).toBe(446);
    expect(g.blockH).toBe(56);
    expect(g.laneCount).toBeGreaterThanOrEqual(2);
    expect(g.height).toBe(18 + g.laneCount * 62 + 14);
    expect(g.laneOf).toHaveLength(BATCHES.length);
    // B1(0..4) 与 B2(2..9) 区间重叠，必须不同泳道
    expect(g.laneOf[0]).not.toBe(g.laneOf[1]);
  });

  it('泳道通用性质：对原序与乱序输入，任意同泳道两批区间 [buyIdx, batchEndIdx] 均不相交', () => {
    const inputs = [BATCHES, [...BATCHES].reverse(), [B3, B1, B4, B2]];
    for (const list of inputs) {
      const g = computeBatchTrackGeometry(20, list, 36);
      expect(g.laneCount).toBe(Math.max(1, ...g.laneOf) + 1);
      for (let i = 0; i < list.length; i++) {
        for (let j = i + 1; j < list.length; j++) {
          if (g.laneOf[i] !== g.laneOf[j]) continue;
          const a = list[i];
          const b = list[j];
          const disjoint = a.batchEndIdx < b.buyIdx || b.batchEndIdx < a.buyIdx;
          expect(disjoint).toBe(true);
        }
      }
    }
  });
});

describe('renderBatchTrackSvg 盲测遮蔽矩阵', () => {
  // selectedBatchIdx = 3 (B4 buyIdx 5, batchEndIdx 6 => FIdx = 6)
  const maskView = computeBatchMaskView(BATCHES, 3, DATES, true);

  it('C 与当前批完整显示真实子条与收益，B 截子条且不泄露收益/代码/卖出日，A 不画子条只写未揭示', () => {
    const svg = renderBatchTrackSvg({
      dates: DATES,
      batches: BATCHES,
      maskView,
      returns: RETURNS,
      selectedBatchIdx: 3,
      selectedLegIndex: 0,
      pxPerDay: 36,
    });
    expect(svg.startsWith('<svg id="batch-track-svg" ')).toBe(true);
    expect(svg).not.toContain('width="100%"');
    const doc = parseSvg(svg);
    expect(doc.querySelectorAll('g.batch-cal-day')).toHaveLength(20);
    expect(doc.querySelectorAll('rect.batch-cal-cell')).toHaveLength(20);

    // B4 自身属于 C
    const fB4 = blockFragment(svg, 3);
    expect(fB4).toContain('data-selected="true"');
    expect(fB4).toContain('data-leg="3:0"');
    expect(fB4).toContain('class="batch-blk-ret"');
    expect(fB4).toContain('%');

    // B1 (endIdx 4 <= 6) 属于 C，子条右端为真实 legEndIdx=4，收益为负绿
    const fB1 = blockFragment(svg, 0);
    expect(fB1).toContain('data-leg="0:0"');
    expect(fB1).toContain('data-sub-end="4"');
    expect(fB1).toContain('class="batch-blk-ret"');
    expect(fB1).toContain('#16b876');
    const docB1 = parseSvg(fB1.replace(/^<g /, '<g xmlns="http://www.w3.org/2000/svg" '));
    expect(docB1.querySelector('rect.batch-sub-bar')?.getAttribute('data-sub-end')).toBe('4');

    // B2 (buyIdx 2 <= 6 < endIdx 9) 属于 B
    const fB2 = blockFragment(svg, 1);
    expect(fB2).toContain('data-leg="1:0"');
    const barTags = fB2.match(/<rect class="batch-sub-bar"[^>]*>/g) ?? [];
    expect(barTags.length).toBeGreaterThan(0);
    for (const tag of barTags) {
      const m = tag.match(/data-sub-end="(\d+)"/);
      expect(m).not.toBeNull();
      expect(Number(m![1])).toBeLessThanOrEqual(6);
    }
    expect(fB2).toContain('持有中');
    expect(fB2).not.toContain('%');
    expect(fB2).not.toContain('class="batch-blk-ret"');
    expect(fB2).not.toContain('batch-sub-label');
    expect(fB2).not.toContain('600002');
    expect(fB2).not.toContain('600005');
    expect(fB2).not.toContain('乙二地产');
    expect(fB2).not.toContain('丙五钢铁');
    expect(fB2).not.toContain(DATES[7]); // L1 的未来卖出日 (idx 7 > FIdx 6) 绝不泄露

    // B3 (buyIdx 8 > 6) 属于 A
    const fB3 = blockFragment(svg, 2);
    expect(fB3).toContain('未揭示');
    expect(fB3).toContain('观察日之后建仓的批次（盲测遮罩中）');
    expect(fB3).toContain('#182132');
    expect(fB3).toContain('#334155');
    expect(fB3).not.toContain('data-leg=');
    expect(fB3).not.toContain('600003');
    expect(fB3).not.toContain('丁三酿酒');
    expect(fB3).not.toContain('%');
    expect(fB3).not.toContain('class="batch-blk-ret"');
  });

  it('A 类在极窄像素宽度下仍保留「未揭示」文本且不泄露腿信息', () => {
    const narrowSvg = renderBatchTrackSvg({
      dates: DATES,
      batches: BATCHES,
      maskView,
      returns: RETURNS,
      selectedBatchIdx: 3,
      selectedLegIndex: 0,
      pxPerDay: 18,
    });
    const fB3 = blockFragment(narrowSvg, 2);
    expect(fB3).toContain('未揭示');
    expect(fB3).not.toContain('%');
    expect(fB3).not.toContain('data-leg=');
    expect(fB3).not.toContain('600003');
  });

  it('maskFuture=false 时 4 批均显示真实收益与真实子条，未平仓腿 tooltip 不读卖出字段', () => {
    const openLegBatch = makeBatch('batch-open', 5, 12, 15, [
      makeLeg(0, '600009', '未平测试股', 12, null),
    ]);
    // 脏卖出字段防御：即便 trade 里残留 sellPrice/pnlNet 也不影响（未平仓只读买卖日+浮动收益）
    openLegBatch.legs[0].trade.pnlNet = 99999;
    const list = [...BATCHES, openLegBatch];
    const returns = { ...RETURNS, 'batch-open': makeStats(1.5, [1.5]) };
    const maskView = computeBatchMaskView(list, 0, DATES, false);
    const svg = renderBatchTrackSvg({
      dates: DATES,
      batches: list,
      maskView,
      returns,
      selectedBatchIdx: 0,
      selectedLegIndex: 0,
      pxPerDay: 20,
    });
    for (let bi = 0; bi < list.length; bi++) {
      const frag = blockFragment(svg, bi);
      expect(frag).toContain('class="batch-blk-ret"');
      expect(frag).toContain('%');
      expect(frag).not.toContain('99999');
    }
    expect(blockFragment(svg, 2)).toContain('data-leg="2:0"');
    const mini = renderBatchMiniSvg({
      batches: list,
      maskView,
      returns,
      selectedBatchIdx: 0,
    });
    const tags = mini.match(/<rect class="batch-mini-bar"[^>]*>/g) ?? [];
    expect(tags).toHaveLength(list.length);
    for (const t of tags) expect(t).toContain('data-tone="real"');
  });
});

describe('renderBatchMiniSvg 与 computeBrushRect', () => {
  it('neutral 柱高度完全统一且为 #475569，real 柱有红绿正负区分，brush 存在', () => {
    const maskView = computeBatchMaskView(BATCHES, 3, DATES, true);
    const svg = renderBatchMiniSvg({
      batches: BATCHES,
      maskView,
      returns: RETURNS,
      selectedBatchIdx: 3,
    });
    const doc = parseSvg(svg);
    expect(doc.querySelector('#batch-mini-svg')?.getAttribute('viewBox')).toBe('0 0 1180 48');
    expect(doc.querySelector('#batch-mini-svg')?.getAttribute('data-testid')).toBe('batch-mini-svg');
    expect(doc.querySelector('#batch-mini-brush')).not.toBeNull();

    const tags = svg.match(/<rect class="batch-mini-bar"[^>]*>/g) ?? [];
    expect(tags).toHaveLength(4);
    const neutral = tags.filter((t) => t.includes('data-tone="neutral"'));
    expect(neutral.length).toBe(2); // B2(B) 与 B3(A)
    const heights = new Set(neutral.map((t) => t.match(/height="([^"]+)"/)?.[1]));
    expect(heights.size).toBe(1);
    for (const t of neutral) {
      expect(t).toContain('height="8"');
      expect(t).toContain('y="22"');
      expect(t).toContain('fill="#475569"');
    }
    const real = tags.filter((t) => t.includes('data-tone="real"'));
    expect(real.length).toBeGreaterThanOrEqual(1);
    const realFills = new Set(real.map((t) => t.match(/fill="([^"]+)"/)?.[1]));
    expect(realFills.has('#f04b5f')).toBe(true);
    expect(realFills.has('#16b876')).toBe(true);
  });

  it('renderBatchMiniSvg 鸟瞰真实柱归一化分母不受遮罩 A B 批次收益影响', () => {
    const maskView = computeBatchMaskView(BATCHES, 3, DATES, true);
    expect(maskView.items.some((i) => i.barKind === 'real')).toBe(true);
    expect(maskView.items.some((i) => i.barKind === 'neutral')).toBe(true);

    const buildReturns = (neutralRet: number): Record<string, BatchReturnStats> => ({
      'batch-b1': makeStats(10, [10]),
      'batch-b2': makeStats(neutralRet, [neutralRet]),
      'batch-b3': makeStats(neutralRet, [neutralRet]),
      'batch-b4': makeStats(-4, [-4]),
    });

    const svgA = renderBatchMiniSvg({
      batches: BATCHES,
      maskView,
      returns: buildReturns(50),
      selectedBatchIdx: 3,
    });
    const svgB = renderBatchMiniSvg({
      batches: BATCHES,
      maskView,
      returns: buildReturns(8),
      selectedBatchIdx: 3,
    });

    const realTags = (svg: string) =>
      (svg.match(/<rect class="batch-mini-bar"[^>]*>/g) ?? []).filter((t) =>
        t.includes('data-tone="real"'),
      );
    const neutralTags = (svg: string) =>
      (svg.match(/<rect class="batch-mini-bar"[^>]*>/g) ?? []).filter((t) =>
        t.includes('data-tone="neutral"'),
      );

    const realTagsA = realTags(svgA);
    const realTagsB = realTags(svgB);
    expect(realTagsA.length).toBeGreaterThan(0);
    expect(realTagsB).toEqual(realTagsA);

    const neutralA = neutralTags(svgA);
    expect(neutralA.length).toBeGreaterThan(0);
    for (const tag of neutralTags(svgB)) {
      expect(tag).toContain('height="8"');
      expect(tag).toContain('fill="#475569"');
    }
    for (const tag of neutralA) {
      expect(tag).toContain('height="8"');
      expect(tag).toContain('fill="#475569"');
    }
  });

  it('computeBrushRect 左边距 10、可用宽 1160，首尾与越界钳制正确', () => {
    expect(computeBrushRect(0, 500, 2000).x).toBe(10);
    const end = computeBrushRect(1500, 500, 2000);
    expect(end.width).toBeCloseTo(290, 6);
    expect(Math.abs(end.x + end.width - 1170)).toBeLessThan(1);

    const over = computeBrushRect(99999, 500, 2000);
    expect(over.x + over.width).toBeCloseTo(1170, 6);
    const neg = computeBrushRect(-50, 500, 2000);
    expect(neg.x).toBe(10);
    const zeroTrack = computeBrushRect(0, 0, 0);
    expect(Number.isFinite(zeroTrack.x)).toBe(true);
    expect(Number.isFinite(zeroTrack.width)).toBe(true);
    expect(zeroTrack.width).toBeLessThanOrEqual(1160);
  });
});

describe('BatchTimelinePanel 交互', () => {
  it('默认展开、无「播放」字样、位置文本含 第 k / N 批，prev/next 实参为 2 个且边界 disabled', () => {
    const props = makePanelProps({ selectedBatchIdx: 0 });
    const { rerender } = renderPanel(props);

    expect(screen.getByTestId('batch-timeline-panel')).toBeInTheDocument();
    expect(screen.getByTestId('batch-timeline-panel')).not.toHaveTextContent('播放');
    expect(document.body.textContent).not.toContain('播放');
    expect(screen.getByTestId('batch-timeline-pos').textContent).toContain('第 1 / 4 批');
    expect(screen.getByTestId('batch-prev')).toBeDisabled();
    expect(screen.getByTestId('batch-next')).not.toBeDisabled();

    expect(screen.getByTestId('batch-scroll-left').textContent).toBe('◀ 向左滑');
    expect(screen.getByTestId('batch-scroll-right').textContent).toBe('向右滑 ▶');
    expect(screen.getByTestId('batch-zoom-out').textContent).toBe('－缩窄');
    expect(screen.getByTestId('batch-zoom-in').textContent).toBe('＋加宽');
    expect(screen.getByTestId('batch-prev').textContent).toBe('◀ 上一批');
    expect(screen.getByTestId('batch-next').textContent).toBe('下一批 ▶');

    fireEvent.click(screen.getByTestId('batch-next'));
    expect(props.onSelectTarget).toHaveBeenCalledTimes(1);
    expect(props.onSelectTarget).toHaveBeenCalledWith(1, 0);
    expect((props.onSelectTarget as ReturnType<typeof vi.fn>).mock.calls[0]).toHaveLength(2);

    // 缩放与左右滑按钮点击不触发选批也不报错
    const widthBefore = screen.getByTestId('batch-track-scroll').querySelector('svg')?.getAttribute('width');
    fireEvent.click(screen.getByTestId('batch-zoom-in'));
    const widthZoomIn = screen.getByTestId('batch-track-scroll').querySelector('svg')?.getAttribute('width');
    expect(Number(widthZoomIn)).toBeGreaterThan(Number(widthBefore));
    fireEvent.click(screen.getByTestId('batch-zoom-out'));
    expect(Number(screen.getByTestId('batch-track-scroll').querySelector('svg')?.getAttribute('width'))).toBe(
      Number(widthBefore),
    );
    fireEvent.click(screen.getByTestId('batch-scroll-left'));
    fireEvent.click(screen.getByTestId('batch-scroll-right'));
    expect(props.onSelectTarget).toHaveBeenCalledTimes(1);

    // 最后一批时 batch-next disabled，batch-prev 可用
    const lastProps = makePanelProps({ selectedBatchIdx: 3, onSelectTarget: vi.fn() });
    rerender(
      <Harness>
        <BatchTimelinePanel {...lastProps} />
      </Harness>,
    );
    expect(screen.getByTestId('batch-next')).toBeDisabled();
    expect(screen.getByTestId('batch-prev')).not.toBeDisabled();
    fireEvent.click(screen.getByTestId('batch-prev'));
    expect(lastProps.onSelectTarget).toHaveBeenCalledWith(2, 0);
    expect((lastProps.onSelectTarget as ReturnType<typeof vi.fn>).mock.calls[0]).toHaveLength(2);
  });

  it('点个股子条调 3 实参 (bi, li, true)，点块空白/标题调 2 实参 (bi, 0)，选中态在外层 g 上', () => {
    const props = makePanelProps({
      selectedBatchIdx: 1,
      selectedLegIndex: 1,
      maskFuture: false,
    });
    const { container } = renderPanel(props);
    const vp = screen.getByTestId('batch-track-scroll');
    expect(vp.style.overflowX).toBe('auto');
    expect(vp.style.overflowY).toBe('auto');
    expect(vp.style.maxHeight).toBe('230px');
    expect(vp.querySelector('#batch-track-svg')).not.toBeNull();

    const sel = container.querySelector('.batch-blk[data-selected="true"]');
    expect(sel?.getAttribute('data-bi')).toBe('1');
    expect(container.querySelectorAll('.batch-blk[data-selected="true"]')).toHaveLength(1);

    // 点外层 data-leg <g>
    fireEvent.click(vp.querySelector('[data-leg="0:0"]')!);
    expect(props.onSelectTarget).toHaveBeenLastCalledWith(0, 0, true);
    expect((props.onSelectTarget as ReturnType<typeof vi.fn>).mock.calls.at(-1)).toHaveLength(3);

    // 点子条内部 rect（冒泡委托仍识别为腿点击）
    fireEvent.click(vp.querySelector('rect.batch-sub-bar[data-leg="1:1"]')!);
    expect(props.onSelectTarget).toHaveBeenLastCalledWith(1, 1, true);
    expect((props.onSelectTarget as ReturnType<typeof vi.fn>).mock.calls.at(-1)).toHaveLength(3);

    // 点块外框 rect 与外层 <g> 都调 2 实参
    (props.onSelectTarget as ReturnType<typeof vi.fn>).mockClear();
    fireEvent.click(vp.querySelector('[data-bi="2"] rect.batch-blk-rect')!);
    expect(props.onSelectTarget).toHaveBeenCalledTimes(1);
    expect(props.onSelectTarget).toHaveBeenCalledWith(2, 0);
    expect((props.onSelectTarget as ReturnType<typeof vi.fn>).mock.calls[0]).toHaveLength(2);

    fireEvent.click(vp.querySelector('g.batch-blk[data-bi="0"]')!);
    expect(props.onSelectTarget).toHaveBeenCalledTimes(2);
    expect(props.onSelectTarget).toHaveBeenLastCalledWith(0, 0);
    expect((props.onSelectTarget as ReturnType<typeof vi.fn>).mock.calls[1]).toHaveLength(2);
  });

  it('日历点击 0 / 1 / 多批分支正确，重叠浮层计入并释放 OverlayContext，浮层不泄露 B/A 未来信息', () => {
    // selectedBatchIdx = 0 → FIdx = 4：B1 是 C（0..4），B2 是 B（buy 2 <= 4 < end 9），day 3 同时被 B1、B2 覆盖
    const props = makePanelProps({ selectedBatchIdx: 0, maskFuture: true });
    renderPanel(props);
    const vp = screen.getByTestId('batch-track-scroll');

    expect(screen.getByTestId('overlay-count').textContent).toBe('0');
    expect(screen.queryByTestId('batch-overlap-pop')).toBeNull();

    // 0 个批次覆盖：day 19 不属于任何批次
    fireEvent.click(vp.querySelector('rect.batch-cal-cell[data-cal="19"]')!);
    expect(props.onCalendarMiss).toHaveBeenCalledTimes(1);
    expect(props.onCalendarMiss).toHaveBeenCalledWith(19);
    expect(props.onSelectTarget).not.toHaveBeenCalled();
    expect(screen.queryByTestId('batch-overlap-pop')).toBeNull();

    // 1 个批次覆盖：day 1 仅 B1 覆盖
    fireEvent.click(vp.querySelector('[data-cal="1"]')!);
    expect(props.onSelectTarget).toHaveBeenCalledTimes(1);
    expect(props.onSelectTarget).toHaveBeenCalledWith(0, 0);
    expect((props.onSelectTarget as ReturnType<typeof vi.fn>).mock.calls[0]).toHaveLength(2);
    expect(props.onCalendarMiss).toHaveBeenCalledTimes(1);

    // 多批覆盖：day 3 被 B1(0) 与 B2(1) 同时覆盖
    (props.onSelectTarget as ReturnType<typeof vi.fn>).mockClear();
    fireEvent.click(vp.querySelector('[data-cal="3"]')!);
    expect(props.onSelectTarget).not.toHaveBeenCalled();
    expect(screen.getByTestId('batch-overlap-pop')).toBeInTheDocument();
    expect(screen.getByTestId('overlay-count').textContent).toBe('1');

    const items = screen.getAllByTestId('batch-overlap-item');
    expect(items.map((el) => el.getAttribute('data-bi'))).toEqual(['0', '1']);
    // B2 是 B 类：候选项不得带 % 或腿代码
    const itemB2 = items.find((el) => el.getAttribute('data-bi') === '1')!;
    expect(itemB2.textContent).not.toContain('%');
    expect(itemB2.textContent).not.toContain('600002');
    expect(itemB2.textContent).not.toContain('乙二地产');

    // 浮层在 batch-track-scroll 外，避免轨道点击委托干扰
    expect(vp.contains(screen.getByTestId('batch-overlap-pop'))).toBe(false);

    fireEvent.click(itemB2);
    expect(props.onSelectTarget).toHaveBeenCalledTimes(1);
    expect(props.onSelectTarget).toHaveBeenCalledWith(1, 0);
    expect((props.onSelectTarget as ReturnType<typeof vi.fn>).mock.calls[0]).toHaveLength(2);
    expect(screen.queryByTestId('batch-overlap-pop')).toBeNull();
    expect(screen.getByTestId('overlay-count').textContent).toBe('0');

    // 关闭按钮分支
    (props.onSelectTarget as ReturnType<typeof vi.fn>).mockClear();
    fireEvent.click(vp.querySelector('[data-cal="3"]')!);
    expect(screen.getByTestId('overlay-count').textContent).toBe('1');
    fireEvent.click(screen.getByTestId('batch-overlap-close'));
    expect(screen.queryByTestId('batch-overlap-pop')).toBeNull();
    expect(screen.getByTestId('overlay-count').textContent).toBe('0');
    expect(props.onSelectTarget).not.toHaveBeenCalled();
  });

  it('拖拽 80px 后紧随 click 被吞掉且下一次 click 正常 (0, 0) 两实参；小位移 2px 不抑制', () => {
    const props = makePanelProps({ selectedBatchIdx: 1, maskFuture: false });
    renderPanel(props);
    const vp = screen.getByTestId('batch-track-scroll');
    const blk0 = vp.querySelector('g.batch-blk[data-bi="0"]')!;
    const spy = props.onSelectTarget as ReturnType<typeof vi.fn>;

    fireEvent.mouseDown(vp, { clientX: 200 });
    fireEvent.mouseMove(window, { clientX: 120 });
    fireEvent.mouseUp(window);
    expect(vp.scrollLeft).toBe(80); // startSL 0 - dx(-80)

    // 同一同步块内立即派发紧随的 click，应被吞掉
    fireEvent.click(blk0);
    expect(spy).not.toHaveBeenCalled();

    // 再点一次同一色块：恢复正常且只有 2 个实参
    fireEvent.click(blk0);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith(0, 0);
    expect(spy.mock.calls[0]).toHaveLength(2);

    // 小位移 2px 视为点击，不抑制
    spy.mockClear();
    fireEvent.mouseDown(vp, { clientX: 200 });
    fireEvent.mouseMove(window, { clientX: 202 });
    fireEvent.mouseUp(window);
    fireEvent.click(blk0);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith(0, 0);
    expect(spy.mock.calls[0]).toHaveLength(2);
  });

  it('Space 不切批；受控 expanded=false 渲染紧凑态且无「播放」；遮罩 checkbox 触发回调', () => {
    const props = makePanelProps({ selectedBatchIdx: 0, expanded: true, maskFuture: false });
    const { rerender } = renderPanel(props);
    const spy = props.onSelectTarget as ReturnType<typeof vi.fn>;

    fireEvent.keyDown(window, { key: ' ' });
    fireEvent.keyDown(window, { key: 'Space', code: 'Space' });
    expect(spy).not.toHaveBeenCalled();

    // checkbox：maskFuture=false 点击 label 回调 true
    expect(screen.getByText('遮罩未来走势')).toBeInTheDocument();
    const label = screen.getByText('遮罩未来走势').closest('label')!;
    expect(label).not.toBeNull();
    fireEvent.click(label);
    expect(props.onMaskFutureChange).toHaveBeenCalledWith(true);

    // 收起回调
    fireEvent.click(screen.getByTestId('batch-collapse'));
    expect(props.onExpandedChange).toHaveBeenCalledWith(false);

    // 受控 expanded=false → 紧凑态
    rerender(
      <Harness>
        <BatchTimelinePanel {...props} expanded={false} />
      </Harness>,
    );
    const compact = screen.getByTestId('batch-timeline-compact');
    expect(compact).toBeInTheDocument();
    expect(screen.queryByTestId('batch-timeline-panel')).toBeNull();
    expect(compact).not.toHaveTextContent('播放');
    expect(compact.textContent).not.toContain('遮罩未来走势');
    fireEvent.click(screen.getByTestId('batch-expand'));
    expect(props.onExpandedChange).toHaveBeenCalledWith(true);

    // 紧凑态 prev/next 同样可用且 disabled 规则一致
    expect(screen.getByTestId('batch-prev')).toBeDisabled();
    fireEvent.click(screen.getByTestId('batch-next'));
    expect(spy).toHaveBeenCalledWith(1, 0);
  });

  it('clientWidth=300 mock 下切到远批次自动滚入视野（scrollLeft > 0），滚动同步 brush 且不泄露纵向劫持', () => {
    const farBatch = makeBatch('batch-far', 9, 15, 17, [makeLeg(0, '600099', '远端批次股', 15, 17)]);
    const list = [...BATCHES, farBatch];
    const baseProps = makePanelProps({
      batches: list,
      returns: { ...RETURNS, 'batch-far': makeStats(4.2, [4.2]) },
      selectedBatchIdx: 0,
    });
    const { rerender } = render(
      <Harness>
        <BatchTimelinePanel {...baseProps} />
      </Harness>,
    );
    const vp = screen.getByTestId('batch-track-scroll') as HTMLDivElement;
    Object.defineProperty(vp, 'clientWidth', { value: 300, configurable: true });
    vp.scrollLeft = 0;

    // 可见性变化前 brush 位置
    rerender(
      <Harness>
        <BatchTimelinePanel {...baseProps} selectedBatchIdx={list.length - 1} maskView={computeBatchMaskView(list, list.length - 1, DATES, true)} />
      </Harness>,
    );
    expect(vp.scrollLeft).toBeGreaterThan(0);

    const miniWrap = screen.getByTestId('batch-mini-wrap');
    const brush = miniWrap.querySelector('#batch-mini-brush');
    expect(brush).not.toBeNull();
    expect(miniWrap.querySelector('svg')?.id).toBe('batch-mini-svg');
    expect(miniWrap.querySelectorAll('#batch-mini-brush')).toHaveLength(1);
    const brushX = brush!.getAttribute('x');
    fireEvent.scroll(vp);
    expect(brush!.getAttribute('x')).toBe(brushX);
  });

  it('打开重叠浮层后点击 batch-collapse 收起：overlayCount 归零且重展开不出现过期浮层', () => {
    const props = makePanelProps({ selectedBatchIdx: 0, maskFuture: true });

    function ControlledExpanded() {
      const [expanded, setExpanded] = useState(true);
      return (
        <BatchTimelinePanel
          {...props}
          expanded={expanded}
          onExpandedChange={(v) => setExpanded(v)}
        />
      );
    }

    render(
      <Harness>
        <ControlledExpanded />
      </Harness>,
    );
    const vp = screen.getByTestId('batch-track-scroll');
    fireEvent.click(vp.querySelector('[data-cal="3"]')!);
    expect(screen.getByTestId('batch-overlap-pop')).toBeInTheDocument();
    expect(screen.getByTestId('overlay-count').textContent).toBe('1');

    fireEvent.click(screen.getByTestId('batch-collapse'));
    expect(screen.getByTestId('batch-timeline-compact')).toBeInTheDocument();
    expect(screen.queryByTestId('batch-overlap-pop')).toBeNull();
    expect(screen.getByTestId('overlay-count').textContent).toBe('0');

    fireEvent.click(screen.getByTestId('batch-expand'));
    expect(screen.getByTestId('batch-timeline-panel')).toBeInTheDocument();
    expect(screen.queryByTestId('batch-overlap-pop')).toBeNull();
    expect(screen.getByTestId('overlay-count').textContent).toBe('0');
  });

  it('打开重叠浮层后外部令 expanded=false（模拟 T 键）：overlayCount 归零且重展开不复活过期浮层', () => {
    const props = makePanelProps({ selectedBatchIdx: 0, maskFuture: true, expanded: true });
    const { rerender } = render(
      <Harness>
        <BatchTimelinePanel {...props} />
      </Harness>,
    );
    const vp = screen.getByTestId('batch-track-scroll');
    fireEvent.click(vp.querySelector('[data-cal="3"]')!);
    expect(screen.getByTestId('batch-overlap-pop')).toBeInTheDocument();
    expect(screen.getByTestId('overlay-count').textContent).toBe('1');

    rerender(
      <Harness>
        <BatchTimelinePanel {...props} expanded={false} />
      </Harness>,
    );
    expect(screen.getByTestId('batch-timeline-compact')).toBeInTheDocument();
    expect(screen.queryByTestId('batch-overlap-pop')).toBeNull();
    expect(screen.getByTestId('overlay-count').textContent).toBe('0');

    rerender(
      <Harness>
        <BatchTimelinePanel {...props} expanded={true} />
      </Harness>,
    );
    expect(screen.getByTestId('batch-timeline-panel')).toBeInTheDocument();
    expect(screen.queryByTestId('batch-overlap-pop')).toBeNull();
    expect(screen.getByTestId('overlay-count').textContent).toBe('0');
  });
});
