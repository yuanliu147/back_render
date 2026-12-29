// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import React from 'react';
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
});
