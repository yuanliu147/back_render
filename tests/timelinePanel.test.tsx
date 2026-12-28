// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import React, { useState } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TimelinePanel, type TimelinePanelProps } from '../src/web/timeAxis/TimelinePanel';
import { TIMELINE_PAD_L, TIMELINE_PAD_R, renderTimelineSvg } from '../src/web/timeAxis/renderTimeline';
import { addDays } from '../src/shared/dateCode';

// jsdom 26 未内置 PointerEvent：用 MouseEvent 构造使 fireEvent.pointerDown 携带 clientX
if (typeof window !== 'undefined' && !window.PointerEvent) {
  (window as unknown as { PointerEvent: typeof MouseEvent }).PointerEvent = window.MouseEvent;
}

const DATES = Array.from({ length: 30 }, (_, i) => addDays('2024-01-01', i));

const TRADE_MARKERS: { dayIdx: number; side: 'buy' | 'sell' }[] = [
  { dayIdx: 2, side: 'buy' },
  { dayIdx: 8, side: 'sell' },
  { dayIdx: 15, side: 'buy' },
];

function makeProps(overrides: Partial<TimelinePanelProps> = {}): TimelinePanelProps {
  return {
    dates: DATES,
    equityNavs: DATES.map((_, i) => 1 + i * 0.01),
    hs300Navs: DATES.map((_, i) => 1 + i * 0.004),
    posRatios: DATES.map((_, i) => ((i % 5) * 0.15)),
    drawdowns: DATES.map((_, i) => -0.02 * (i % 4)),
    marketAmtYi: DATES.map((_, i) => 8000 + i * 50),
    tradeMarkers: TRADE_MARKERS,
    dayIdx: 0,
    onJump: vi.fn(),
    expanded: true,
    onExpandedChange: vi.fn(),
    playing: false,
    onPlayingChange: vi.fn(),
    speedMs: 150,
    onSpeedMsChange: vi.fn(),
    maskFuture: false,
    onMaskFutureChange: vi.fn(),
    focused: false,
    onFocus: vi.fn(),
    onBlur: vi.fn(),
    shortcutsSuspended: false,
    ...overrides,
  };
}

function mockRect(el: Element, width = 1000, height = 240): void {
  (el as HTMLElement).getBoundingClientRect = () =>
    ({ left: 0, top: 0, width, height, right: width, bottom: height, x: 0, y: 0, toJSON() {} }) as DOMRect;
}

function parseSvgXml(svg: string): Document {
  return new DOMParser().parseFromString(svg, 'image/svg+xml');
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  document.body.innerHTML = '';
});

describe('TimelinePanel', () => {
  it('1. 默认展开；点击收起后 timeline-panel 消失、吸顶条与 mini-ribbon 出现，吸顶开关控制 position', () => {
    const onExpandedChange = vi.fn();
    function Wrapper() {
      const [expanded, setExpanded] = useState(true);
      return (
        <TimelinePanel
          {...makeProps()}
          expanded={expanded}
          onExpandedChange={(v) => {
            onExpandedChange(v);
            setExpanded(v);
          }}
        />
      );
    }
    render(<Wrapper />);

    expect(screen.getByTestId('timeline-panel')).toBeTruthy();
    expect(screen.getByTestId('timeline-date').textContent).toBe(DATES[0]);
    expect(screen.queryByTestId('sticky-timeline-bar')).toBeNull();

    fireEvent.click(screen.getByTestId('btn-toggle-timeline'));
    expect(onExpandedChange).toHaveBeenCalledWith(false);
    expect(screen.queryByTestId('timeline-panel')).toBeNull();
    const bar = screen.getByTestId('sticky-timeline-bar') as HTMLElement;
    expect(bar).toBeTruthy();
    expect(screen.getByTestId('mini-ribbon')).toBeTruthy();
    expect(bar.style.position).toBe('sticky');
    expect(screen.getAllByTestId('timeline-date')).toHaveLength(1);
    expect(bar.querySelectorAll('[data-testid="btn-prev-day"]')).toHaveLength(1);
    expect(bar.querySelectorAll('[data-testid="btn-toggle-play"]')).toHaveLength(1);
    expect(bar.querySelectorAll('[data-testid="btn-next-day"]')).toHaveLength(1);

    fireEvent.click(screen.getByTestId('checkbox-sticky'));
    expect(bar.style.position).toBe('relative');

    fireEvent.click(screen.getByTestId('checkbox-sticky'));
    expect(bar.style.position).toBe('sticky');

    fireEvent.click(screen.getByTestId('btn-toggle-timeline'));
    expect(onExpandedChange).toHaveBeenLastCalledWith(true);
    expect(screen.getByTestId('timeline-panel')).toBeTruthy();
    expect(screen.queryByTestId('sticky-timeline-bar')).toBeNull();
  });

  it('2. 点击 timeline-main-svg 按 mock rect 跳到中点索引并停止播放', () => {
    const props = makeProps({ dayIdx: 3, playing: true, focused: false });
    render(<TimelinePanel {...props} />);
    const svg = screen.getByTestId('timeline-main-svg');
    mockRect(svg, 1000, 240);

    const clientX = TIMELINE_PAD_L + (1000 - TIMELINE_PAD_L - TIMELINE_PAD_R) * 0.5;
    fireEvent.pointerDown(svg, { clientX, pointerId: 1 });

    expect(props.onJump).toHaveBeenCalled();
    const jumped = (props.onJump as ReturnType<typeof vi.fn>).mock.calls[0][0] as number;
    expect(Math.abs(jumped - (DATES.length - 1) * 0.5)).toBeLessThanOrEqual(2);
    expect(Number.isInteger(jumped)).toBe(true);
    expect(props.onPlayingChange).toHaveBeenCalledWith(false);
    expect(props.onFocus).toHaveBeenCalled();

    fireEvent.pointerMove(svg, { clientX: clientX + 60, pointerId: 1 });
    expect((props.onJump as ReturnType<typeof vi.fn>).mock.calls.length).toBeGreaterThanOrEqual(2);
    fireEvent.pointerUp(svg, { pointerId: 1 });
  });

  it('3. 下一调仓跳到下一条 tradeMarker（0→2），上一调仓从 8→2', () => {
    const onJump = vi.fn();
    const props = makeProps({ dayIdx: 0, onJump });
    const { rerender } = render(<TimelinePanel {...props} />);

    fireEvent.click(screen.getByTestId('btn-next-trade'));
    expect(onJump).toHaveBeenLastCalledWith(2);
    expect(screen.getByTestId('btn-next-trade').textContent).toContain('下一调仓');

    onJump.mockClear();
    rerender(<TimelinePanel {...props} dayIdx={8} onJump={onJump} />);
    fireEvent.click(screen.getByTestId('btn-prev-trade'));
    expect(onJump).toHaveBeenLastCalledWith(2);
    expect(screen.getByTestId('btn-prev-trade').textContent).toContain('上一调仓');
  });

  it('4. 受控 wrapper 播放：点击播放后 advanceTimersByTime(speedMs) 精确步进 1 次到 dayIdx+1', () => {
    vi.useFakeTimers();
    const speedMs = 150;
    const onJump = vi.fn();
    function Wrapper() {
      const [playing, setPlaying] = useState(false);
      return (
        <TimelinePanel
          {...makeProps({ dayIdx: 5, speedMs })}
          playing={playing}
          onPlayingChange={setPlaying}
          onJump={onJump}
        />
      );
    }
    render(<Wrapper />);
    const root = screen.getByTestId('timeline-root');
    expect(root.getAttribute('data-playing')).toBe('false');
    expect(root.getAttribute('data-speed-ms')).toBe(String(speedMs));

    fireEvent.click(screen.getByTestId('btn-toggle-play'));
    expect(screen.getByTestId('timeline-root').getAttribute('data-playing')).toBe('true');

    act(() => {
      vi.advanceTimersByTime(speedMs);
    });
    expect(onJump).toHaveBeenCalledTimes(1);
    expect(onJump).toHaveBeenCalledWith(6);
  });

  it('5. 播放一次推进 3 个间隔精确走 3 步（受控 dayIdx state），到末尾自动停止播放', () => {
    vi.useFakeTimers();
    const speedMs = 100;
    const onJump = vi.fn();
    const onPlayingChange = vi.fn();
    function Wrapper({ startIdx }: { startIdx: number }) {
      const [dayIdx, setDayIdx] = useState(startIdx);
      const [playing, setPlaying] = useState(false);
      return (
        <TimelinePanel
          {...makeProps({ speedMs })}
          dayIdx={dayIdx}
          onJump={(i) => {
            onJump(i);
            setDayIdx(i);
          }}
          playing={playing}
          onPlayingChange={(p) => {
            onPlayingChange(p);
            setPlaying(p);
          }}
        />
      );
    }
    const { rerender } = render(<Wrapper startIdx={10} />);
    fireEvent.click(screen.getByTestId('btn-toggle-play'));
    act(() => {
      vi.advanceTimersByTime(speedMs * 3);
    });
    expect(screen.getByTestId('timeline-root').getAttribute('data-day-idx')).toBe('13');
    expect(onJump.mock.calls.map((c) => c[0])).toEqual([11, 12, 13]);

    fireEvent.click(screen.getByTestId('btn-toggle-play'));
    expect(screen.getByTestId('timeline-root').getAttribute('data-playing')).toBe('false');

    rerender(<Wrapper key="end" startIdx={DATES.length - 2} />);
    fireEvent.click(screen.getByTestId('btn-toggle-play'));
    act(() => {
      vi.advanceTimersByTime(speedMs * 5);
    });
    expect(screen.getByTestId('timeline-root').getAttribute('data-day-idx')).toBe(String(DATES.length - 1));
    expect(screen.getByTestId('timeline-root').getAttribute('data-playing')).toBe('false');
    expect(onPlayingChange).toHaveBeenLastCalledWith(false);
  });

  it('6. 纯函数 renderTimelineSvg：买卖标记、遮罩过滤未来标记、主副图与 brush 结构', () => {
    const svg = renderTimelineSvg({
      width: 1000,
      dates: DATES,
      equityNavs: makeProps().equityNavs,
      hs300Navs: makeProps().hs300Navs,
      subValues: makeProps().posRatios,
      subKind: 'pos',
      viewS: 0,
      viewE: 1,
      dayIdx: 8,
      maskFuture: true,
      tradeMarkers: TRADE_MARKERS,
    });

    expect(svg.startsWith('<svg class="timeline-svg"')).toBe(true);
    expect((svg.match(/<svg\b/g) ?? [])).toHaveLength(1);
    expect(svg).toContain('viewBox="0 0 1000 240"');
    expect(svg).toContain('class="tl-buy-mark"');
    expect(svg).toContain('class="tl-sell-mark"');
    expect(svg).toContain('data-day-idx="2"');
    expect(svg).toContain('data-day-idx="8"');
    expect(svg).not.toContain('data-day-idx="15"');
    expect(svg).toContain('class="future-mask"');
    expect(svg).toContain('class="tl-cursor"');
    expect(svg).toContain('data-brush-part="l"');
    expect(svg).toContain('data-brush-part="mid"');
    expect(svg).toContain('data-brush-part="r"');
    expect(svg).toContain('#38bdf8');
    expect(svg).toContain('#f59e0b');
    expect(svg).toContain('stroke-dasharray');

    const doc = parseSvgXml(svg);
    expect(doc.querySelector('parsererror')).toBeNull();

    const unmasked = renderTimelineSvg({
      width: 1000,
      height: 300,
      dates: DATES,
      equityNavs: makeProps().equityNavs,
      hs300Navs: makeProps().hs300Navs,
      subValues: makeProps().drawdowns,
      subKind: 'dd',
      viewS: 0,
      viewE: 1,
      dayIdx: 8,
      maskFuture: false,
      tradeMarkers: TRADE_MARKERS,
    });
    expect(unmasked).toContain('viewBox="0 0 1000 300"');
    expect(unmasked).toContain('data-day-idx="15"');
    expect(unmasked).not.toContain('class="future-mask"');
    expect(parseSvgXml(unmasked).querySelector('parsererror')).toBeNull();

    const amtSvg = renderTimelineSvg({
      width: 800,
      dates: DATES,
      equityNavs: makeProps().equityNavs,
      hs300Navs: makeProps().hs300Navs,
      subValues: makeProps().marketAmtYi,
      subKind: 'amt',
      viewS: 0,
      viewE: 1,
      dayIdx: 0,
      maskFuture: false,
      tradeMarkers: [],
    });
    expect(amtSvg).toContain('data-brush-part="mid"');
    expect(parseSvgXml(amtSvg).querySelector('parsererror')).toBeNull();
  });

  it('7. 纯函数标记抽稀（横向间隔 < 10px 跳过）与可见窗口过滤', () => {
    const n = 500;
    const dates = Array.from({ length: n }, (_, i) => addDays('2024-01-01', i));
    const dense = Array.from({ length: 60 }, (_, i) => ({ dayIdx: i, side: 'buy' as const }));
    const denseSvg = renderTimelineSvg({
      width: 1000,
      dates,
      equityNavs: dates.map(() => 1),
      hs300Navs: dates.map(() => 1),
      subValues: dates.map(() => 0.5),
      subKind: 'pos',
      viewS: 0,
      viewE: 1,
      dayIdx: 0,
      maskFuture: false,
      tradeMarkers: dense,
    });
    const buyCount = (denseSvg.match(/class="tl-buy-mark"/g) ?? []).length;
    expect(buyCount).toBeGreaterThan(0);
    expect(buyCount).toBeLessThan(dense.length / 2);

    const winSvg = renderTimelineSvg({
      width: 1000,
      dates: DATES,
      equityNavs: makeProps().equityNavs,
      hs300Navs: makeProps().hs300Navs,
      subValues: makeProps().posRatios,
      subKind: 'pos',
      viewS: 0,
      viewE: 0.2,
      dayIdx: 2,
      maskFuture: false,
      tradeMarkers: TRADE_MARKERS,
    });
    expect(winSvg).toContain('data-day-idx="2"');
    expect(winSvg).not.toContain('data-day-idx="8"');
    expect(winSvg).not.toContain('data-day-idx="15"');
  });

  it('8. 遮罩勾选框切换调用 onMaskFutureChange', () => {
    const onMaskFutureChange = vi.fn();
    const props = makeProps({ maskFuture: false, onMaskFutureChange });
    const { rerender } = render(<TimelinePanel {...props} />);

    const cb = screen.getByRole('checkbox', { name: /遮罩未来/ });
    expect(cb).not.toBeChecked();
    fireEvent.click(cb);
    expect(onMaskFutureChange).toHaveBeenCalledWith(true);

    onMaskFutureChange.mockClear();
    rerender(<TimelinePanel {...props} maskFuture={true} onMaskFutureChange={onMaskFutureChange} />);
    fireEvent.click(screen.getByRole('checkbox', { name: /遮罩未来/ }));
    expect(onMaskFutureChange).toHaveBeenCalledWith(false);
  });

  it('9. 前后一天按钮与跳日期输入（含非交易日回退与非法输入忽略）', () => {
    const props = makeProps({ dayIdx: 5, playing: true });
    const { rerender } = render(<TimelinePanel {...props} />);

    fireEvent.click(screen.getByTestId('btn-prev-day'));
    expect(props.onJump).toHaveBeenLastCalledWith(4);
    expect(props.onPlayingChange).toHaveBeenCalledWith(false);

    fireEvent.click(screen.getByTestId('btn-next-day'));
    expect(props.onJump).toHaveBeenLastCalledWith(6);

    (props.onJump as ReturnType<typeof vi.fn>).mockClear();
    const input = screen.getByTestId('input-jump-date');
    fireEvent.change(input, { target: { value: DATES[12] } });
    fireEvent.keyDown(input, { key: 'Enter', code: 'Enter', keyCode: 13 });
    expect(props.onJump).toHaveBeenCalledWith(12);

    (props.onJump as ReturnType<typeof vi.fn>).mockClear();
    fireEvent.change(input, { target: { value: '1990-01-01' } });
    fireEvent.click(screen.getByRole('button', { name: '跳转' }));
    expect(props.onJump).toHaveBeenCalledWith(0);

    (props.onJump as ReturnType<typeof vi.fn>).mockClear();
    fireEvent.change(input, { target: { value: 'not-a-date' } });
    fireEvent.click(screen.getByRole('button', { name: '跳转' }));
    expect(props.onJump).not.toHaveBeenCalled();

    const sparseDates = DATES.filter((_, i) => i !== 10);
    rerender(<TimelinePanel {...props} dates={sparseDates} onJump={props.onJump} />);
    fireEvent.change(screen.getByTestId('input-jump-date'), { target: { value: DATES[10] } });
    fireEvent.click(screen.getByRole('button', { name: '跳转' }));
    expect(props.onJump).toHaveBeenCalledWith(9);
  });

  it('10. 键盘 t / 方向键不在本组件绑定', () => {
    const props = makeProps();
    render(<TimelinePanel {...props} />);
    fireEvent.keyDown(window, { key: 't' });
    fireEvent.keyDown(window, { key: 'T' });
    fireEvent.keyDown(window, { key: 'ArrowLeft' });
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    expect(props.onJump).not.toHaveBeenCalled();
    expect(props.onExpandedChange).not.toHaveBeenCalled();
  });

  it('11. brush 手柄拖拽只改窗口不跳日期；区间快捷按钮可用', () => {
    const props = makeProps();
    render(<TimelinePanel {...props} />);
    const svg = screen.getByTestId('timeline-main-svg');
    mockRect(svg, 1000, 240);

    const rHandleBefore = document.querySelector('[data-brush-part="r"]')!.getAttribute('x');
    const rHandle = screen.getByTestId('timeline-panel').querySelector('[data-brush-part="r"]')!;
    fireEvent.pointerDown(rHandle, { clientX: 978, pointerId: 2 });
    fireEvent.pointerMove(svg, { clientX: 778, pointerId: 2 });
    fireEvent.pointerUp(svg, { pointerId: 2 });

    const rHandleAfter = document.querySelector('[data-brush-part="r"]')!.getAttribute('x');
    expect(rHandleAfter).not.toBe(rHandleBefore);
    expect(props.onJump).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: '近1/3段' }));
    const xAfterThird = document.querySelector('[data-brush-part="l"]')!.getAttribute('x');
    expect(Number(xAfterThird)).toBeGreaterThan(TIMELINE_PAD_L + 100);

    fireEvent.click(screen.getByRole('button', { name: '全段' }));
    expect(Number(document.querySelector('[data-brush-part="l"]')!.getAttribute('x'))).toBeLessThan(TIMELINE_PAD_L + 10);

    fireEvent.click(screen.getByRole('button', { name: '近1/9段' }));
    fireEvent.click(screen.getByRole('button', { name: '定位当前' }));
    expect(screen.getByTestId('timeline-main-svg')).toBeTruthy();
  });

  it('12. 收起态 mini-ribbon 点击/拖动跳转；副图下拉切换；未聚焦滚轮不拦截页面滚动', () => {
    const props = makeProps({ expanded: false, focused: false });
    const { rerender } = render(<TimelinePanel {...props} />);

    const ribbon = screen.getByTestId('mini-ribbon');
    const miniSvg = ribbon.querySelector('svg')!;
    mockRect(miniSvg, 600, 34);

    fireEvent.pointerDown(miniSvg, { clientX: 150, pointerId: 1 });
    expect(props.onJump).toHaveBeenCalled();
    const firstJump = (props.onJump as ReturnType<typeof vi.fn>).mock.calls.at(-1)![0] as number;
    expect(props.onPlayingChange).toHaveBeenCalledWith(false);
    fireEvent.pointerUp(miniSvg, { pointerId: 1 });

    fireEvent.pointerDown(miniSvg, { clientX: 450, pointerId: 1 });
    const secondJump = (props.onJump as ReturnType<typeof vi.fn>).mock.calls.at(-1)![0] as number;
    expect(secondJump).not.toBe(firstJump);
    fireEvent.pointerUp(miniSvg, { pointerId: 1 });

    rerender(<TimelinePanel {...props} expanded={true} focused={false} />);
    const mainSvg = screen.getByTestId('timeline-main-svg');
    mockRect(mainSvg, 1000, 240);
    const unfocusedWheel = new WheelEvent('wheel', { bubbles: true, cancelable: true, ctrlKey: true, deltaY: -120 });
    act(() => {
      mainSvg.dispatchEvent(unfocusedWheel);
    });
    expect(unfocusedWheel.defaultPrevented).toBe(false);

    rerender(<TimelinePanel {...props} expanded={true} focused={true} />);
    const lBefore = mainSvg.querySelector('[data-brush-part="l"]')!.getAttribute('x');
    const rBefore = mainSvg.querySelector('[data-brush-part="r"]')!.getAttribute('x');
    const focusedWheel = new WheelEvent('wheel', { bubbles: true, cancelable: true, clientX: 518, ctrlKey: true, deltaY: -120 });
    act(() => {
      screen.getByTestId('timeline-main-svg').dispatchEvent(focusedWheel);
    });
    expect(focusedWheel.defaultPrevented).toBe(true);
    const curMainSvg = screen.getByTestId('timeline-main-svg');
    expect(curMainSvg.querySelector('[data-brush-part="l"]')!.getAttribute('x')).not.toBe(lBefore);
    expect(curMainSvg.querySelector('[data-brush-part="r"]')!.getAttribute('x')).not.toBe(rBefore);

    const subSelect = screen.getByTestId('select-sub-kind');
    const selector = subSelect.querySelector('.ant-select-selector') ?? subSelect;
    fireEvent.mouseDown(selector);
    const ddOption = Array.from(document.querySelectorAll('.ant-select-item-option')).find((el) =>
      el.textContent?.includes('回撤'),
    );
    expect(ddOption).toBeTruthy();
    fireEvent.click(ddOption!);
    expect(screen.getByTestId('timeline-main-svg')).toBeTruthy();
  });

  it('13. extraBenchmarks 传入主时间轴绘制额外基准线与标签，空数组不渲染', () => {
    const props = makeProps({
      extraBenchmarks: [{ label: '中证500', nav: DATES.map((_, i) => 1 + i * 0.02) }],
    });
    const { rerender } = render(<TimelinePanel {...props} />);
    expect(document.querySelectorAll('.tl-benchmark-line')).toHaveLength(1);
    expect(document.querySelector('.tl-benchmark-label')?.textContent).toBe('中证500');

    rerender(<TimelinePanel {...props} extraBenchmarks={[]} />);
    expect(document.querySelectorAll('.tl-benchmark-line')).toHaveLength(0);
    expect(document.querySelectorAll('.tl-benchmark-label')).toHaveLength(0);
  });

  it('14. 遮罩未来时 brush/mini 曲线只画到游标、mini 隐藏未来刻度且 75% 点击仍跳转', () => {
    const mainDoc = parseSvgXml(renderTimelineSvg({
      width: 1000,
      dates: DATES,
      equityNavs: makeProps().equityNavs,
      hs300Navs: makeProps().hs300Navs,
      subValues: makeProps().posRatios,
      subKind: 'pos',
      viewS: 0,
      viewE: 1,
      dayIdx: 10,
      maskFuture: true,
      tradeMarkers: TRADE_MARKERS,
    }));
    const brushD = mainDoc.querySelector('.tl-brush-overview')!.getAttribute('d')!;
    const brushXs = Array.from(brushD.matchAll(/[ML]([\d.]+)\s+[\d.]+/g)).map((m) => Number(m[1]));
    const cursorX = TIMELINE_PAD_L + (10 / (DATES.length - 1)) * (1000 - TIMELINE_PAD_L - TIMELINE_PAD_R);
    expect(Math.max(...brushXs)).toBeLessThanOrEqual(cursorX + 0.02);

    const props = makeProps({ expanded: false, maskFuture: true, dayIdx: 10 });
    render(<TimelinePanel {...props} />);
    const ribbon = screen.getByTestId('mini-ribbon');
    const miniSvg = ribbon.querySelector('svg')!;
    const miniD = miniSvg.querySelector('path')!.getAttribute('d')!;
    const miniXs = Array.from(miniD.matchAll(/[ML]([\d.]+)\s+[\d.]+/g)).map((m) => Number(m[1]));
    const miniW = Number(miniSvg.getAttribute('width'));
    const miniCursorX = (10 / (DATES.length - 1)) * miniW;
    expect(Math.max(...miniXs)).toBeLessThanOrEqual(miniCursorX + 0.11);
    const lines = Array.from(miniSvg.querySelectorAll('line'));
    expect(lines).toHaveLength(3); // 游标 + 2 个非未来调仓刻度
    for (const line of lines) expect(Number(line.getAttribute('x1'))).toBeLessThanOrEqual(miniCursorX + 0.02);

    mockRect(miniSvg, 600, 34);
    fireEvent.pointerDown(miniSvg, { clientX: 450, pointerId: 1 });
    expect(props.onJump).toHaveBeenLastCalledWith(Math.round((DATES.length - 1) * 0.75));
    fireEvent.pointerUp(miniSvg, { pointerId: 1 });
  });
});
