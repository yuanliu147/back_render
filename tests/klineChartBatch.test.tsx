// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import React, { useState } from 'react';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KlineChart, type KlineChartProps } from '../src/web/kline/KlineChart';
import { addDays } from '../src/shared/dateCode';
import type { KBar, KlinePayload } from '../src/shared/types';

let keySeq = 0;
const nextKey = () => `test-batch-k-${++keySeq}`;

function makePayload(n = 80): KlinePayload {
  const start = '2023-01-02';
  const bars: KBar[] = [];
  const dates: string[] = [];
  let prevClose = 10;
  for (let i = 0; i < n; i++) {
    const date = addDays(start, i);
    const open = 10 + i;
    const close = 11 + i;
    bars.push({
      date,
      open,
      high: 12 + i,
      low: 9 + i,
      close,
      volume: 10000 + i * 10,
      amount: (10000 + i * 10) * close,
      turn: 1.2,
      preclose: prevClose,
    });
    dates.push(date);
    prevClose = close;
  }
  return { kind: 'stock', code: '600000', name: '测试股', dates, bars };
}

function makeProps(payload: KlinePayload, overrides: Partial<KlineChartProps> = {}): KlineChartProps {
  return {
    instanceKey: nextKey(),
    kind: 'stock',
    code: '600000',
    payload,
    loading: false,
    maskFuture: false,
    isBoard: false,
    trades: [],
    positions: [],
    curDate: payload.dates[45],
    focused: true,
    onFocus: vi.fn(),
    onBlur: vi.fn(),
    shortcutsSuspended: false,
    ...overrides,
  };
}

function maxCandleDate(container: HTMLElement): string {
  const dates = Array.from(container.querySelectorAll('rect.candle-up, rect.candle-down'))
    .map((el) => el.getAttribute('data-date')!);
  expect(dates.length).toBeGreaterThan(0);
  return dates.reduce((m, d) => (d > m ? d : m), '');
}

beforeEach(() => {
  window.localStorage.clear();
});

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
});

describe('KlineChart 批次模式窗口与区间色带', () => {
  it('intervalBands 渲染三类色带且不叠画 hold-band hideDayCursor 隐藏非悬停十字线', () => {
    const payload = makePayload(80);
    const dates = payload.dates;
    const intervalBands = [
      { startDate: dates[5], endDate: dates[10], kind: 'batch' as const, label: '本批' },
      { startDate: dates[5], endDate: dates[8], kind: 'leg' as const },
      { startDate: dates[9], endDate: dates[10], kind: 'idle' as const, label: '已离场' },
    ];
    const trades = [
      { code: '600000', type: 'stock' as const, buyDate: dates[5], buyPrice: 15, sellDate: dates[10], sellPrice: 20 },
    ];
    const { container } = render(
      <KlineChart
        {...makeProps(payload, { hideDayCursor: true, intervalBands, trades })}
      />,
    );

    const rects = container.querySelectorAll('rect.interval-band');
    expect(rects.length).toBe(3);
    const kinds = Array.from(rects).map((el) => el.getAttribute('data-band-kind'));
    expect(kinds).toContain('batch');
    expect(kinds).toContain('leg');
    expect(kinds).toContain('idle');
    expect(container.querySelectorAll('rect.hold-band').length).toBe(0);

    expect(container.querySelectorAll('line.crosshair-v').length).toBe(0);
    const mainBox = container.querySelector('.kline-main-box')!;
    fireEvent.mouseMove(mainBox, { clientX: 100 });
    expect(container.querySelectorAll('line.crosshair-v').length).toBeGreaterThan(0);
  });

  it('maxVisibleDate 封顶后右移 缩放 左键拖拽均拉不出上限之后的 bar', () => {
    const payload = makePayload(80);
    const dates = payload.dates;
    const { container } = render(
      <KlineChart
        {...makeProps(payload, {
          maxVisibleDate: dates[30],
          initialWindow: { startDate: dates[10], endDate: dates[25], token: 1 },
        })}
      />,
    );
    const card = container.firstElementChild as HTMLElement;
    expect(Number(card.getAttribute('data-span'))).toBe(20);
    expect(maxCandleDate(container) <= dates[25]).toBe(true);

    const assertCapped = () => {
      const all = Array.from(container.querySelectorAll('rect.candle-up, rect.candle-down'))
        .map((el) => el.getAttribute('data-date')!);
      expect(all.length).toBeGreaterThan(0);
      for (const d of all) expect(d <= dates[30]).toBe(true);
    };

    const panRight = container.querySelector('[data-testid="kline-pan-right"]')!;
    for (let i = 0; i < 5; i++) {
      fireEvent.click(panRight);
      assertCapped();
    }

    const zoomOut = container.querySelector('[data-testid="kline-zoom-out"]')!;
    for (let i = 0; i < 2; i++) {
      fireEvent.click(zoomOut);
      assertCapped();
    }

    const mainBox = container.querySelector('.kline-main-box')!;
    fireEvent.mouseDown(mainBox, { button: 0, clientX: 200, clientY: 100 });
    fireEvent.mouseMove(window, { clientX: 20, clientY: 140 });
    fireEvent.mouseUp(window);

    expect(card.getAttribute('data-ypan')).not.toBe('0.000');
    assertCapped();
    expect(maxCandleDate(container) <= dates[30]).toBe(true);
  });

  it('initialWindow token 不变时手动缩放不弹回 token 变化时重置窗口', () => {
    const payload = makePayload(80);
    const dates = payload.dates;
    const baseProps = makeProps(payload, {
      initialWindow: { startDate: dates[5], endDate: dates[35], token: 't1' },
    });
    const { container, rerender } = render(<KlineChart {...baseProps} />);
    const card = container.firstElementChild as HTMLElement;

    const span1 = Number(card.getAttribute('data-span'));
    expect(span1).toBe(31);

    fireEvent.click(container.querySelector('[data-testid="kline-zoom-in"]')!);
    const span2 = Number(card.getAttribute('data-span'));
    expect(span2).toBeLessThan(span1);

    rerender(
      <KlineChart
        {...baseProps}
        initialWindow={{ startDate: dates[5], endDate: dates[35], token: 't1' }}
      />,
    );
    expect(Number(card.getAttribute('data-span'))).toBe(span2);

    rerender(
      <KlineChart
        {...baseProps}
        initialWindow={{ startDate: dates[5], endDate: dates[35], token: 't2' }}
      />,
    );
    expect(Number(card.getAttribute('data-span'))).toBe(span1);
  });

  it('左键拖拽随时可用且未聚焦普通滚轮与 Ctrl 滚轮均不拦截', () => {
    const payload = makePayload(80);
    const onFocus = vi.fn();
    const first = render(<KlineChart {...makeProps(payload, { focused: false, onFocus })} />);
    const card1 = first.container.firstElementChild as HTMLElement;
    const mainBox1 = first.container.querySelector('.kline-main-box')!;

    fireEvent.mouseDown(mainBox1, { button: 0, clientX: 200, clientY: 100 });
    expect(onFocus).toHaveBeenCalled();
    fireEvent.mouseMove(window, { clientX: 320, clientY: 120 });
    fireEvent.mouseUp(window);
    const shiftAfterRight = card1.getAttribute('data-shift');
    expect(shiftAfterRight).not.toBe('0');

    fireEvent.mouseDown(mainBox1, { button: 0, clientX: 320, clientY: 120 });
    fireEvent.mouseMove(window, { clientX: 120, clientY: 120 });
    fireEvent.mouseUp(window);
    expect(card1.getAttribute('data-shift')).not.toBe(shiftAfterRight);
    first.unmount();

    const second = render(<KlineChart {...makeProps(payload, { focused: false })} />);
    const card2 = second.container.firstElementChild as HTMLElement;
    const mainBox2 = second.container.querySelector('.kline-main-box')!;
    const spanBefore = card2.getAttribute('data-span');

    const evNormal = new WheelEvent('wheel', { deltaY: 120, bubbles: true, cancelable: true });
    act(() => {
      mainBox2.dispatchEvent(evNormal);
    });
    expect(evNormal.defaultPrevented).toBe(false);
    expect(card2.getAttribute('data-span')).toBe(spanBefore);

    const evCtrl = new WheelEvent('wheel', { deltaY: 120, ctrlKey: true, bubbles: true, cancelable: true });
    act(() => {
      mainBox2.dispatchEvent(evCtrl);
    });
    expect(evCtrl.defaultPrevented).toBe(false);
    expect(card2.getAttribute('data-span')).toBe(spanBefore);
  });

  it('未聚焦按下即同步聚焦 且按下期间 innerHTML 不重建导致 click 丢失', async () => {
    const payload = makePayload(80);
    const onBlurSpy = vi.fn();
    const instanceKey = nextKey();

    function Harness() {
      const [focused, setFocused] = useState(false);
      return (
        <KlineChart
          {...makeProps(payload, {
            instanceKey,
            focused,
            onFocus: () => setFocused(true),
            onBlur: () => {
              onBlurSpy();
              setFocused(false);
            },
          })}
        />
      );
    }

    const { container } = render(<Harness />);
    const card = container.firstElementChild as HTMLElement;
    const mainBox = container.querySelector('.kline-main-box')!;
    const ma60Text = container.querySelector('[data-line-off="MA60"] text')!;
    const firstChildBefore = mainBox.querySelector('svg')!.firstChild;

    let docTargetConnected: boolean | null = null;
    let docTargetInCard: boolean | null = null;
    const docProbe = (ev: MouseEvent) => {
      const t = ev.target as Element;
      docTargetConnected = t.isConnected;
      docTargetInCard = card.contains(t);
    };
    document.addEventListener('mousedown', docProbe);

    try {
      // 模拟真实浏览器瞬时 click：mouse.move 未单独 flush，紧接着同一拍 mouse.down 提交
      mainBox.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, cancelable: true, clientX: 100, clientY: 80 }));
      act(() => {
        ma60Text.dispatchEvent(
          new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, clientX: 100, clientY: 80 }),
        );
      });

      // 聚焦生效且未被打回
      expect(card.getAttribute('data-focused')).toBe('true');
      // 冒泡到 document 时原 target 仍连接且在卡内
      expect(docTargetConnected).toBe(true);
      expect(docTargetInCard).toBe(true);
      // 按下期间 <svg> 子树未被 innerHTML 重建
      expect(mainBox.querySelector('svg')!.firstChild).toBe(firstChildBefore);
      expect(ma60Text.isConnected).toBe(true);

      act(() => {
        ma60Text.dispatchEvent(
          new MouseEvent('mouseup', { bubbles: true, cancelable: true, button: 0, clientX: 100, clientY: 80 }),
        );
        ma60Text.dispatchEvent(
          new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, clientX: 100, clientY: 80 }),
        );
      });
      await act(async () => {
        await new Promise((r) => setTimeout(r, 5));
      });
    } finally {
      document.removeEventListener('mousedown', docProbe);
    }

    expect(onBlurSpy).not.toHaveBeenCalled();
    expect(card.getAttribute('data-focused')).toBe('true');
    // 图例 click 未被吞：MA60 关闭并在解冻后刷新 SVG
    expect(container.querySelector('[data-line-off="MA60"]')!.textContent).toContain('(隐)');
    expect(container.querySelectorAll('path.overlay-line[data-line-label="MA60"]').length).toBe(0);
  });

  it('真实拖拽超 4px 解锁后拖拽中 SVG 实时更新', async () => {
    const payload = makePayload(80);
    const { container } = render(<KlineChart {...makeProps(payload, { focused: true })} />);
    const card = container.firstElementChild as HTMLElement;
    const mainBox = container.querySelector('.kline-main-box')!;
    const firstChildBefore = mainBox.querySelector('svg')!.firstChild;
    const ypanBefore = card.getAttribute('data-ypan');

    fireEvent.mouseDown(mainBox, { button: 0, clientX: 200, clientY: 100 });
    // 累计位移 sqrt(2^2 + 3^2) ≈ 3.6px <= 4px：视图状态更新但 SVG 保持冻结
    fireEvent.mouseMove(window, { clientX: 202, clientY: 97 });
    expect(card.getAttribute('data-ypan')).not.toBe(ypanBefore);
    expect(mainBox.querySelector('svg')!.firstChild).toBe(firstChildBefore);

    // 累计位移 > 4px：立即解锁，拖拽过程 SVG 实时跟手更新
    fireEvent.mouseMove(window, { clientX: 260, clientY: 140 });
    const shift1 = card.getAttribute('data-shift');
    expect(shift1).not.toBe('0');
    fireEvent.mouseMove(window, { clientX: 320, clientY: 160 });
    expect(card.getAttribute('data-shift')).not.toBe(shift1);
    fireEvent.mouseUp(window);

    await act(async () => {
      await new Promise((r) => setTimeout(r, 5));
    });
  });
});

describe('KlineChart 标题在名称等于代码时不重复显示括号', () => {
  it('name 等于 code 时标题只显示一次代码，有中文名时显示 名称（代码）', () => {
    const basePayload = { ...makePayload(80), code: '600000', name: '600000' };
    const props = makeProps(basePayload, { code: '600000' });
    const { container, rerender } = render(<KlineChart {...props} />);

    const titleSpan = () =>
      Array.from(container.querySelectorAll('span')).find(
        (s) => s.textContent === '600000' || s.textContent === '600000（600000）' || s.textContent?.includes('浦发银行'),
      );
    expect(container.textContent).not.toContain('600000（600000）');
    expect(titleSpan()?.textContent).toBe('600000');

    const namedPayload = { ...basePayload, name: '浦发银行' };
    rerender(<KlineChart {...makeProps(namedPayload, { code: '600000', instanceKey: props.instanceKey })} />);
    expect(container.textContent).toContain('浦发银行（600000）');
  });
});

describe('KlineChart 副图舞台按显示个数自适应（可选 prop）', () => {
  it('不传 subStagePerPaneH 时默认副图舞台仍为 290px（保持按日原行为）', () => {
    const payload = makePayload(80);
    const { container } = render(<KlineChart {...makeProps(payload)} />);
    expect(container.querySelector('svg.kline-sub-svg')?.getAttribute('height')).toBe('290');
  });

  it('传 subStagePerPaneH=104 时单 MACD 副图总高 124px，钉住 VOL 后自动加高到 228px', () => {
    const payload = makePayload(80);
    const { container } = render(
      <KlineChart {...makeProps(payload, { subStagePerPaneH: 104 })} />,
    );
    expect(container.querySelector('svg.kline-sub-svg')?.getAttribute('height')).toBe('124');
    expect((container.querySelector('.kline-sub-box') as HTMLElement).style.height).toBe('124px');

    const pinBtn = container.querySelector('[data-testid="pin-sub-vol"]')!;
    expect(pinBtn).not.toBeNull();
    fireEvent.click(pinBtn);

    expect(container.querySelector('svg.kline-sub-svg')?.getAttribute('height')).toBe('228');
    expect((container.querySelector('.kline-sub-box') as HTMLElement).style.height).toBe('228px');
  });
});
