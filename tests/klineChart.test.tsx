// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import React, { useCallback, useState } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KlineChart, type KlineChartProps } from '../src/web/kline/KlineChart';
import { renderMainKlineSvg, renderSubStageSvg } from '../src/web/kline/renderKline';
import { ParamModal } from '../src/web/components/ParamModal';
import { IndicatorLibraryModal } from '../src/web/components/IndicatorLibraryModal';
import { OverlayContext, useOverlayCounter, type AppOverlayContextValue } from '../src/web/context/AppContexts';
import { computeTradeOverlays, initialKlineView } from '../src/web/kline/viewState';
import { computeIndicator, defaultIndicatorParams } from '../src/indicators/registry';
import { getIndicatorSpec } from '../src/web/indicatorsClient';
import { addDays } from '../src/shared/dateCode';
import type { IndicatorId } from '../src/indicators/types';
import type { KBar, KlinePayload, Trade } from '../src/shared/types';

let keySeq = 0;

function makePayload(n = 200, customClose?: (i: number) => number, skipDate?: string): KlinePayload {
  const start = '2023-01-02';
  const bars: KBar[] = [];
  const dates: string[] = [];
  let prevClose = 10;
  for (let i = 0; i < n; i++) {
    const date = addDays(start, i);
    if (skipDate && date === skipDate) continue;
    const close = customClose ? customClose(i) : 10 + i * 0.08 + Math.sin(i / 5) * 1.5;
    const open = close - (i % 2 === 0 ? 0.3 : -0.25);
    const high = Math.max(open, close) + 0.6;
    const low = Math.min(open, close) - 0.6;
    bars.push({
      date,
      open,
      high,
      low,
      close,
      volume: 10000 + i * 37,
      amount: (10000 + i * 37) * close,
      turn: 1.2 + (i % 5) * 0.1,
      preclose: prevClose,
    });
    dates.push(date);
    prevClose = close;
  }
  return { kind: 'stock', code: '600000', name: '测试银行', dates, bars };
}

function makeProps(payload: KlinePayload | null, overrides: Partial<KlineChartProps> = {}): KlineChartProps {
  return {
    instanceKey: `test-kline-${++keySeq}`,
    kind: 'stock',
    code: '600000',
    payload,
    loading: false,
    maskFuture: false,
    isBoard: false,
    hasBoardScore: false,
    trades: [],
    positions: [],
    curDate: payload ? payload.dates[Math.min(100, payload.dates.length - 1)] : '2023-04-01',
    focused: true,
    onFocus: vi.fn(),
    onBlur: vi.fn(),
    shortcutsSuspended: false,
    ...overrides,
  };
}

function dispatchWheel(target: Element, init: WheelEventInit): WheelEvent {
  const ev = new WheelEvent('wheel', { bubbles: true, cancelable: true, ...init });
  act(() => {
    target.dispatchEvent(ev);
  });
  return ev;
}

function parseSvg(svg: string): HTMLElement {
  const div = document.createElement('div');
  div.innerHTML = svg;
  return div;
}

beforeEach(() => {
  window.localStorage.clear();
});

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
});

describe('KlineChart', () => {
  it('1. 默认渲染 MA 线与 MACD(12,26,9) 副图标题，开启 BOLL chip 后出现 boll-band', () => {
    const payload = makePayload(200);
    const curDate = payload.dates[120];
    const trades: Trade[] = [
      { code: '600000', type: 'stock', buyDate: payload.dates[50], buyPrice: 11, sellDate: payload.dates[70], sellPrice: 12 },
      { code: '600000', type: 'stock', buyDate: payload.dates[150], buyPrice: 15, sellDate: payload.dates[180], sellPrice: 16 },
    ];
    const props = makeProps(payload, { curDate, trades, maskFuture: true });
    const { container } = render(<KlineChart {...props} />);

    expect(container.querySelectorAll('path.overlay-line').length).toBeGreaterThan(0);
    expect(container.querySelectorAll('path.overlay-line[data-line-label="MA60"]').length).toBe(1);
    expect(container.querySelector('.kline-sub-svg')?.textContent).toContain('MACD(12,26,9)');
    expect(screen.getByText('MACD(12,26,9)')).toBeTruthy();
    expect(container.querySelector('polygon.boll-band')).toBeNull();

    const buys = Array.from(container.querySelectorAll('.mark-buy'));
    expect(buys.length).toBeGreaterThan(0);
    for (const el of [...buys, ...Array.from(container.querySelectorAll('.mark-sell'))]) {
      expect(el.getAttribute('data-date')! <= curDate).toBe(true);
    }

    const bollChip = container.querySelector('[data-testid="chip-boll"]')!;
    expect(bollChip.getAttribute('data-on')).toBe('false');
    fireEvent.click(bollChip);
    expect(container.querySelector('[data-testid="chip-boll"]')!.getAttribute('data-on')).toBe('true');
    expect(container.querySelector('polygon.boll-band')).not.toBeNull();
    expect(container.querySelectorAll('path.overlay-line[data-line-label="BOLL上轨"]').length).toBe(1);
  });

  it('2. MA60 图例单线开关：点击 (隐)，再点恢复，且同一图例只有一个 data-line-off 元素', () => {
    const payload = makePayload(200);
    const { container } = render(<KlineChart {...makeProps(payload)} />);

    expect(container.querySelectorAll('path.overlay-line[data-line-label="MA60"]').length).toBe(1);
    expect(container.querySelectorAll('[data-line-off="MA60"]').length).toBe(1);

    const legend = container.querySelector('[data-line-off="MA60"]')!;
    fireEvent.click(legend);

    expect(container.querySelectorAll('path.overlay-line[data-line-label="MA60"]').length).toBe(0);
    const legendAfter = container.querySelector('[data-line-off="MA60"]')!;
    expect(legendAfter.textContent).toContain('MA60');
    expect(legendAfter.textContent).toContain('(隐)');
    expect(container.querySelectorAll('path.overlay-line[data-line-label="MA5"]').length).toBe(1);

    fireEvent.click(legendAfter);
    expect(container.querySelectorAll('path.overlay-line[data-line-label="MA60"]').length).toBe(1);
  });

  it('3. 未聚焦滚轮不拦截；聚焦滚轮缩放/横移/纵移生效，Escape 触发 onBlur', () => {
    const payload = makePayload(200);
    const onFocus = vi.fn();
    const onBlur = vi.fn();
    const base = makeProps(payload, { focused: false, onFocus, onBlur });
    const { container, rerender } = render(<KlineChart {...base} />);
    const card = container.firstElementChild as HTMLElement;
    const span0 = card.getAttribute('data-span');
    const ypan0 = card.getAttribute('data-ypan');

    const liveSvg = () => container.querySelector('.kline-main-svg')!;
    const evUnfocused = dispatchWheel(liveSvg(), { deltaY: 120 });
    expect(evUnfocused.defaultPrevented).toBe(false);
    expect(card.getAttribute('data-span')).toBe(span0);
    expect(card.getAttribute('data-ypan')).toBe(ypan0);

    rerender(<KlineChart {...base} focused={true} />);

    const evY = dispatchWheel(liveSvg(), { deltaY: 120 });
    expect(evY.defaultPrevented).toBe(true);
    expect(card.getAttribute('data-ypan')).not.toBe(ypan0);
    expect(card.getAttribute('data-span')).toBe(span0);
    const ypanAfterY = card.getAttribute('data-ypan');

    const evX = dispatchWheel(liveSvg(), { deltaX: 120, deltaY: 0 });
    expect(evX.defaultPrevented).toBe(true);
    expect(card.getAttribute('data-shift')).not.toBe('0');
    expect(card.getAttribute('data-ypan')).toBe(ypanAfterY);
    expect(card.getAttribute('data-span')).toBe(span0);

    const spanBeforeZoom = Number(card.getAttribute('data-span'));
    const evZoom = dispatchWheel(liveSvg(), { ctrlKey: true, deltaY: -120 });
    expect(evZoom.defaultPrevented).toBe(true);
    expect(Number(card.getAttribute('data-span'))).toBeLessThan(spanBeforeZoom);

    fireEvent.click(liveSvg());
    expect(onFocus).toHaveBeenCalled();

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onBlur).toHaveBeenCalled();
  });

  it('4. 遮罩未来：不画未来 B/S 标记，多次点击 ▶ 平移后蜡烛最大日期仍 <= curDate', () => {
    const payload = makePayload(200);
    const curDate = payload.dates[100];
    const trades: Trade[] = [
      { code: '600000', type: 'stock', buyDate: payload.dates[40], buyPrice: 11, sellDate: payload.dates[60], sellPrice: 12 },
      { code: '600000', type: 'stock', buyDate: payload.dates[150], buyPrice: 15, sellDate: payload.dates[180], sellPrice: 16 },
    ];
    const { container } = render(
      <KlineChart {...makeProps(payload, { curDate, trades, maskFuture: true })} />,
    );

    const assertMasked = () => {
      for (const el of Array.from(container.querySelectorAll('.mark-buy, .mark-sell'))) {
        expect(el.getAttribute('data-date')! <= curDate).toBe(true);
      }
      const candles = Array.from(container.querySelectorAll('rect.candle-up, rect.candle-down'));
      expect(candles.length).toBeGreaterThan(0);
      const maxDate = candles.reduce((m, el) => {
        const d = el.getAttribute('data-date')!;
        return d > m ? d : m;
      }, '');
      expect(maxDate <= curDate).toBe(true);
    };

    assertMasked();
    expect(container.querySelectorAll('.mark-buy').length).toBeGreaterThan(0);

    const rightBtn = container.querySelector('[data-testid="kline-pan-right"]')!;
    for (let k = 0; k < 12; k++) {
      fireEvent.click(rightBtn);
    }
    assertMasked();
  });

  it('5. 副图钉住 VOL 保持舞台总高 290，MACD 参数弹窗改为 6/13/5 后标题更新', async () => {
    const payload = makePayload(200);
    let overlayState: AppOverlayContextValue = { overlayCount: 0, registerOverlay: () => {} };
    function Host({ children }: { children: React.ReactNode }) {
      const [overlayCount, setOverlayCount] = useState(0);
      const registerOverlay = useCallback((d: number) => {
        setOverlayCount((c) => Math.max(0, c + d));
      }, []);
      overlayState = { overlayCount, registerOverlay };
      return (
        <OverlayContext.Provider value={{ overlayCount, registerOverlay }}>
          <div data-testid="host-overlay-count">{overlayCount}</div>
          {children}
        </OverlayContext.Provider>
      );
    }

    const { container } = render(
      <Host>
        <KlineChart {...makeProps(payload)} />
      </Host>,
    );

    expect(container.querySelectorAll('.sub-pane').length).toBe(1);
    const subSvg = () => container.querySelector('svg.kline-sub-svg')!;
    expect(subSvg().getAttribute('height')).toBe('290');

    fireEvent.click(container.querySelector('[data-testid="pin-sub-vol"]')!);
    expect(container.querySelectorAll('.sub-pane').length).toBe(2);
    expect(container.querySelector('.sub-pane[data-sub-id="macd"]')).not.toBeNull();
    expect(container.querySelector('.sub-pane[data-sub-id="vol"]')).not.toBeNull();
    expect(subSvg().getAttribute('height')).toBe('290');

    const cfgBtn = container.querySelector('[data-sub-action="cfg"][data-sub-id="macd"]')!;
    fireEvent.click(cfgBtn);

    const dialog = await screen.findByRole('dialog');
    await waitFor(() => expect(overlayState.overlayCount).toBeGreaterThan(0));
    expect(screen.getByTestId('host-overlay-count').textContent).toBe('1');

    const inputs = dialog.querySelectorAll('.ant-input-number input');
    expect(inputs.length).toBe(3);
    fireEvent.change(inputs[0], { target: { value: '6' } });
    fireEvent.change(inputs[1], { target: { value: '13' } });
    fireEvent.change(inputs[2], { target: { value: '5' } });

    const okBtn = dialog.querySelector('.ant-modal-footer .ant-btn-primary')!;
    fireEvent.click(okBtn);

    await waitFor(() => {
      expect(container.querySelector('.sub-pane[data-sub-id="macd"]')?.textContent).toContain('MACD(6,13,5)');
    });
    expect(screen.getByText('MACD(6,13,5)')).toBeTruthy();
    await waitFor(() => expect(screen.getByTestId('host-overlay-count').textContent).toBe('0'));
  });

  it('6. 指标库白名单：搜索振幅出现日振幅，无 ma20_bias/因子，onToggle 可移入移出，板块可见板块排名', async () => {
    const payload = makePayload(200);
    const first = render(<KlineChart {...makeProps(payload)} />);

    fireEvent.click(first.container.querySelector('[data-testid="btn-add-sub"]')!);
    const lib = await screen.findByTestId('indicator-lib-modal');
    expect(lib.textContent).not.toContain('因子');
    expect(lib.textContent).not.toContain('ma20_bias');

    const search = screen.getByPlaceholderText('搜索指标');
    fireEvent.change(search, { target: { value: '振幅' } });
    const ampItem = screen.getByTestId('lib-item-amp');
    expect(ampItem.textContent).toContain('日振幅');
    expect(screen.queryByTestId('lib-item-macd')).toBeNull();

    fireEvent.change(search, { target: { value: 'kdj' } });
    fireEvent.click(screen.getByTestId('lib-item-kdj'));
    await waitFor(() => {
      expect(first.container.querySelector('.sub-pane[data-sub-id="kdj"]')).not.toBeNull();
      expect(first.container.querySelector('[data-testid="pin-sub-kdj"]')).not.toBeNull();
    });
    expect(screen.getByTestId('indicator-lib-modal')).toBeTruthy();

    fireEvent.click(screen.getByTestId('lib-item-kdj'));
    await waitFor(() => {
      expect(first.container.querySelector('[data-testid="pin-sub-kdj"]')).toBeNull();
    });

    fireEvent.change(search, { target: { value: '' } });
    expect(screen.getByTestId('indicator-lib-modal').textContent).not.toContain('因子');
    expect(screen.getByTestId('indicator-lib-modal').textContent).not.toContain('ma20_bias');
    expect(screen.queryByTestId('lib-item-brank')).toBeNull();

    first.unmount();

    const boardPayload: KlinePayload = { ...payload, kind: 'board', code: '881101', name: '测试板块' };
    render(
      <KlineChart
        {...makeProps(boardPayload, { isBoard: true, hasBoardScore: true, code: '881101', kind: 'board' })}
      />,
    );
    expect(screen.queryByTestId('chip-price-qfq')).toBeNull();
    fireEvent.click(screen.getByTestId('btn-add-sub'));
    const boardLib = await screen.findByTestId('indicator-lib-modal');
    expect(within(boardLib).getByTestId('lib-item-brank')).toBeTruthy();
    expect(within(boardLib).getByTestId('lib-item-bscore')).toBeTruthy();
    fireEvent.change(screen.getByPlaceholderText('搜索指标'), { target: { value: '板块排名' } });
    expect(boardLib.textContent).toContain('板块排名');
  });

  it('6b. 指数 K 线不显示前复权切换且始终使用 raw 价格', () => {
    const stock = makePayload(120);
    const indexPayload: KlinePayload = { ...stock, kind: 'index', code: 'sh.000300', name: '沪深300' };
    const { container } = render(
      <KlineChart {...makeProps(indexPayload, { kind: 'index', code: 'sh.000300', isBoard: false })} />,
    );
    expect(container.querySelector('[data-testid="chip-price-raw"]')).toBeNull();
    expect(container.querySelector('[data-testid="chip-price-qfq"]')).toBeNull();
  });

  it('6.5 停牌日游标回退到最后一个 <= curDate 的有效 bar；上市前遮罩时不画蜡烛与游标且显示 --', () => {
    const raw = makePayload(150);
    const skipDate = addDays('2023-01-02', 60);
    const payload = makePayload(150, undefined, skipDate);
    expect(payload.dates).not.toContain(skipDate);

    const { container, rerender } = render(
      <KlineChart {...makeProps(payload, { curDate: skipDate, maskFuture: false })} />,
    );
    const card = container.firstElementChild as HTMLElement;
    const expectedIdx = payload.dates.reduce((acc, d, i) => (d <= skipDate ? i : acc), -1);
    expect(expectedIdx).toBe(59);
    expect(Number(card.getAttribute('data-cursor-idx'))).toBe(expectedIdx);
    expect(Number(card.getAttribute('data-cursor-idx'))).not.toBe(payload.dates.length - 1);

    const beforeListing = addDays('2023-01-02', -5);
    rerender(
      <KlineChart {...makeProps(payload, { curDate: beforeListing, maskFuture: true, instanceKey: (container.firstElementChild as HTMLElement).getAttribute('data-instance-key')! })} />,
    );
    expect(card.getAttribute('data-cursor-idx')).toBe('-1');
    expect(container.querySelectorAll('.crosshair-v').length).toBe(0);
    expect(container.querySelectorAll('rect.candle-up, rect.candle-down').length).toBe(0);
    expect(container.querySelector('.kline-main-svg')?.textContent).toContain('--');
    expect(container.querySelector('.kline-sub-svg')?.textContent).toContain('--');
  });

  it('6.6 指标基于完整序列计算：span 缩到 15 时 MA60 图例数值仍等于完整序列第 150 根的均值', () => {
    const payload = makePayload(300, (i) => 10 + i * 0.1 + (i % 7));
    const { container } = render(
      <KlineChart {...makeProps(payload, { curDate: payload.dates[150], focused: true, maskFuture: true })} />,
    );
    const card = container.firstElementChild as HTMLElement;

    for (let k = 0; k < 60 && Number(card.getAttribute('data-span')) > 15; k++) {
      dispatchWheel(container.querySelector('.kline-main-svg')!, { ctrlKey: true, deltaY: -120 });
    }
    expect(card.getAttribute('data-span')).toBe('15');
    expect(container.querySelectorAll('rect.candle-up, rect.candle-down').length).toBe(15);

    const slice = payload.bars.slice(150 - 60 + 1, 151).map((b) => b.close!);
    const expected = slice.reduce((a, b) => a + b, 0) / slice.length;
    const legend = container.querySelector('[data-line-off="MA60"]')!;
    expect(legend.textContent).toContain(expected.toFixed(2));
    expect(legend.textContent).not.toContain('--');
  });

  it('附加：主图 MA 参数弹窗修改第 4 周期后标签动态变化且不改变 MA chip 开关', async () => {
    const payload = makePayload(200);
    const { container } = render(<KlineChart {...makeProps(payload)} />);

    fireEvent.click(container.querySelector('[data-testid="cfg-main-ma"]')!);
    const dialog = await screen.findByRole('dialog');
    const inputs = dialog.querySelectorAll('.ant-input-number input');
    expect(inputs.length).toBe(4);
    fireEvent.change(inputs[3], { target: { value: '50' } });
    fireEvent.click(dialog.querySelector('.ant-modal-footer .ant-btn-primary')!);

    await waitFor(() => {
      expect(container.querySelectorAll('path.overlay-line[data-line-label="MA50"]').length).toBe(1);
    });
    expect(container.querySelectorAll('path.overlay-line[data-line-label="MA60"]').length).toBe(0);
    expect(container.querySelectorAll('path.overlay-line[data-line-label="MA50"]').length).toBe(1);
    expect(container.querySelector('[data-testid="chip-ma"]')!.getAttribute('data-on')).toBe('true');
    expect(container.querySelector('[data-line-off="MA50"]')?.textContent).toContain('MA50');
  });

  it('附加：空态/加载态、前复权切换与视图状态按 instanceKey 记忆', () => {
    const base = makeProps(null, { loading: true, isBoard: false });
    const { container, rerender } = render(<KlineChart {...base} />);
    expect(container.querySelector('[data-testid="stock-kline-card"]')).not.toBeNull();
    expect(container.querySelector('.ant-spin')).not.toBeNull();

    rerender(<KlineChart {...base} loading={false} missingReason="本离线包未包含该标的行情" />);
    expect(container.textContent).toContain('本离线包未包含该标的行情');
    expect(container.querySelector('.ant-empty')).not.toBeNull();

    const payload = makePayload(120);
    // 构造一次除权缺口使前复权因子非 1
    payload.bars[60].preclose = payload.bars[59].close! - 2;
    const props = makeProps(payload, { instanceKey: 'persist-check-1' });
    const r = render(<KlineChart {...props} />);
    fireEvent.click(r.container.querySelector('[data-testid="chip-price-qfq"]')!);
    expect(r.container.querySelector('[data-testid="chip-price-qfq"]')!.getAttribute('data-on')).toBe('true');
    fireEvent.click(r.container.querySelector('[data-testid="chip-boll"]')!);
    expect(r.container.querySelector('[data-testid="chip-boll"]')!.getAttribute('data-on')).toBe('true');
    r.unmount();

    const r2 = render(<KlineChart {...props} />);
    expect(r2.container.querySelector('[data-testid="chip-price-qfq"]')!.getAttribute('data-on')).toBe('true');
    expect(r2.container.querySelector('[data-testid="chip-boll"]')!.getAttribute('data-on')).toBe('true');
    const rawMain = renderMainKlineSvg;
    expect(typeof rawMain).toBe('function');
    r2.unmount();
  });
});

describe('纯函数 renderMainKlineSvg / renderSubStageSvg', () => {
  it('7. y-tick-max > y-tick-min，width=525 时 viewBox 正确且字号保持 10.5/11，曲线不压标题带', () => {
    const payload = makePayload(200);
    const view = initialKlineView(false, false);
    const s = 60;
    const e = 150;
    const overlays = computeTradeOverlays({
      trades: [
        { code: '600000', type: 'stock', buyDate: payload.dates[80], buyPrice: payload.bars[80].low!, sellDate: payload.dates[95], sellPrice: payload.bars[95].high! },
      ],
      code: '600000',
      assetType: 'stock',
      positions: [],
      posAtCursor: undefined,
      cursorDate: payload.dates[150],
      maskFuture: false,
      bars: payload.bars,
      priceAt: (_d, p) => p,
    });
    const maSpec = computeIndicator('ma', payload.bars, defaultIndicatorParams('ma'));
    const mainSvg = renderMainKlineSvg({
      width: 525,
      payload,
      s,
      e,
      inspectBarIdx: 120,
      cursorBarIdx: 150,
      view: { ...view, mainIds: ['ma', 'boll'] },
      overlays,
      dispBars: payload.bars,
      specLines: [maSpec, computeIndicator('boll', payload.bars, defaultIndicatorParams('boll'))],
    });
    expect(mainSvg).toContain('class="kline-main-svg"');
    expect(mainSvg).toContain('viewBox="0 0 525 290"');
    const fontSizes = Array.from(mainSvg.matchAll(/font-size="([^"]+)"/g)).map((m) => m[1]);
    expect(fontSizes.length).toBeGreaterThan(0);
    for (const fs of fontSizes) expect(['10.5', '11']).toContain(fs);

    const mainDom = parseSvg(mainSvg);
    const maxText = mainDom.querySelector('.y-tick-max')!;
    const minText = mainDom.querySelector('.y-tick-min')!;
    expect(Number(maxText.textContent)).toBeGreaterThan(Number(minText.textContent));
    expect(Number(maxText.getAttribute('y'))).toBeLessThan(Number(minText.getAttribute('y')));
    expect(mainDom.querySelectorAll('.crosshair-v').length).toBe(1);
    expect(mainDom.querySelectorAll('.mark-buy[data-date], .mark-sell[data-date]').length).toBe(2);
    expect(mainDom.querySelectorAll('polygon.boll-band').length).toBe(1);

    const macdSpec = computeIndicator('macd', payload.bars, defaultIndicatorParams('macd'));
    const sub = renderSubStageSvg({
      width: 525,
      payload,
      s,
      e,
      inspectBarIdx: 120,
      view,
      subSpecs: [macdSpec],
    });
    expect(sub.height).toBe(290);
    expect(sub.svg).toContain('viewBox="0 0 525 290"');
    const subDom = parseSvg(sub.svg);
    expect(subDom.querySelector('svg')!.getAttribute('height')).toBe('290');
    const subMax = subDom.querySelector('.y-tick-max')!;
    const subMin = subDom.querySelector('.y-tick-min')!;
    expect(Number(subMax.textContent)).toBeGreaterThan(Number(subMin.textContent));
    expect(subDom.querySelector('.sub-header-bg')?.getAttribute('height')).toBe('22');
    expect(subDom.querySelector('.sub-pane')?.getAttribute('data-sub-id')).toBe('macd');
    expect(subDom.querySelector('[data-sub-action="solo"]')?.textContent).toBe('单显');
    expect(subDom.querySelector('[data-sub-action="cfg"]')?.textContent).toContain('参数');
    expect(subDom.querySelector('[data-sub-action="remove"]')).not.toBeNull();

    for (const p of Array.from(subDom.querySelectorAll('path.sub-line'))) {
      const nums = (p.getAttribute('d') ?? '').match(/-?\d+(?:\.\d+)?/g)?.map(Number) ?? [];
      for (let k = 1; k < nums.length; k += 2) {
        expect(nums[k]).toBeGreaterThanOrEqual(22);
        expect(nums[k]).toBeLessThanOrEqual(290);
      }
    }

    // 副图固定/零轴/排名倒置域规则与舞台档位高度
    const rsiView = { ...view, viewSubs: ['rsi' as IndicatorId] };
    const rsiSub = renderSubStageSvg({
      width: 800,
      payload,
      s,
      e,
      inspectBarIdx: -1,
      view: rsiView,
      subSpecs: [computeIndicator('rsi', payload.bars, defaultIndicatorParams('rsi'))],
    });
    const rsiDom = parseSvg(rsiSub.svg);
    expect(rsiDom.querySelector('.y-tick-max')!.textContent).toBe('100');
    expect(rsiDom.querySelector('.y-tick-min')!.textContent).toBe('0');
    expect(rsiSub.svg).toContain('--');
    expect(rsiSub.svg).not.toContain('crosshair-v');

    const rankView = { ...view, viewSubs: ['brank' as IndicatorId], stageSize: 'roomy' as const };
    const rankExtra = Array.from({ length: payload.bars.length }, (_, i) => (i % 50) + 1);
    const rankSpec = computeIndicator('brank', payload.bars, {}, { rank: rankExtra });
    const rankSub = renderSubStageSvg({
      width: 800,
      payload,
      s,
      e,
      inspectBarIdx: 100,
      view: rankView,
      subSpecs: [rankSpec],
    });
    expect(rankSub.height).toBe(420);
    const rankDom = parseSvg(rankSub.svg);
    expect(rankDom.querySelector('svg')!.getAttribute('height')).toBe('420');
    const rankMax = Number(rankDom.querySelector('.y-tick-max')!.textContent);
    const rankMin = Number(rankDom.querySelector('.y-tick-min')!.textContent);
    expect(rankMax).toBeGreaterThan(rankMin);
    expect(rankMin).toBeGreaterThanOrEqual(1);

    const compactView = { ...view, stageSize: 'compact' as const, viewSubs: ['macd' as IndicatorId, 'vol' as IndicatorId, 'kdj' as IndicatorId] };
    const multiSub = renderSubStageSvg({
      width: 800,
      payload,
      s,
      e,
      inspectBarIdx: 100,
      view: compactView,
      subSpecs: ['macd', 'vol', 'kdj'].map((id) => computeIndicator(id as IndicatorId, payload.bars, defaultIndicatorParams(id as IndicatorId))),
    });
    expect(multiSub.height).toBe(200);
    const multiDom = parseSvg(multiSub.svg);
    expect(multiDom.querySelector('svg')!.getAttribute('height')).toBe('200');
    expect(multiDom.querySelectorAll('.sub-pane').length).toBe(3);
  });

  it('停牌全空 OHLC 行不画零价蜡烛且不参与主图 Y 域极值', () => {
    const payload = makePayload(3);
    const suspendedDate = payload.dates[1];
    payload.bars[1] = { date: suspendedDate, open: null, high: null, low: null, close: null };
    const view = { ...initialKlineView(false, false), mainIds: [] };
    const overlays = computeTradeOverlays({
      trades: [],
      code: '600000',
      assetType: 'stock',
      positions: [],
      posAtCursor: undefined,
      cursorDate: payload.dates[2],
      maskFuture: false,
      bars: payload.bars,
      priceAt: (_d, p) => p,
    });
    const dom = parseSvg(renderMainKlineSvg({
      width: 525,
      payload,
      s: 0,
      e: 2,
      inspectBarIdx: 0,
      cursorBarIdx: 2,
      view,
      overlays,
      dispBars: payload.bars,
      specLines: [],
    }));
    expect(dom.querySelectorAll(`rect.candle-up[data-date="${suspendedDate}"], rect.candle-down[data-date="${suspendedDate}"]`)).toHaveLength(0);
    expect(dom.querySelectorAll(`rect.candle-up[data-date="${payload.dates[0]}"], rect.candle-down[data-date="${payload.dates[0]}"]`)).toHaveLength(1);
    expect(dom.querySelectorAll(`rect.candle-up[data-date="${payload.dates[2]}"], rect.candle-down[data-date="${payload.dates[2]}"]`)).toHaveLength(1);
    expect(Number(dom.querySelector('.y-tick-min')!.textContent)).toBeGreaterThan(5);
  });

  it('indicatorsClient 缓存按 bars 与参数键区分', () => {
    const payload = makePayload(100);
    const a = getIndicatorSpec('ma', payload.bars, { n1: 5, n2: 10, n3: 20, n4: 60 });
    const b = getIndicatorSpec('ma', payload.bars, { n4: 60, n3: 20, n2: 10, n1: 5 });
    expect(a).toBe(b);
    const c = getIndicatorSpec('ma', payload.bars, { n1: 6, n2: 10, n3: 20, n4: 60 });
    expect(c).not.toBe(a);
  });
});

describe('ParamModal / IndicatorLibraryModal / useOverlayCounter', () => {
  it('ParamModal 独立渲染时修改 InputNumber 触发 onOk 新参数，取消不触发', async () => {
    const onOk = vi.fn();
    const onCancel = vi.fn();
    const { rerender } = render(
      <ParamModal
        open={true}
        title="参数设置"
        paramsDef={[
          { k: 'fast', label: '快线周期', def: 12, min: 1, step: 1 },
          { k: 'slow', label: '慢线周期', def: 26, min: 1, step: 1 },
        ]}
        values={{ fast: 12, slow: 26 }}
        onOk={onOk}
        onCancel={onCancel}
      />,
    );
    const dialog = await screen.findByRole('dialog');
    const inputs = dialog.querySelectorAll('.ant-input-number input');
    fireEvent.change(inputs[0], { target: { value: '7' } });
    fireEvent.click(dialog.querySelector('.ant-modal-footer .ant-btn-primary')!);
    expect(onOk).toHaveBeenCalledTimes(1);
    expect(onOk.mock.calls[0][0]).toMatchObject({ fast: 7, slow: 26 });

    rerender(
      <ParamModal
        open={true}
        title="参数设置"
        paramsDef={[{ k: 'n', label: '周期', def: 14, min: 1, step: 1 }]}
        values={{ n: 14 }}
        onOk={onOk}
        onCancel={onCancel}
      />,
    );
    expect(onCancel).not.toHaveBeenCalled();
  });

  it('IndicatorLibraryModal 单独使用时 hasBoardScore=false 不显示板块排名', async () => {
    const onToggle = vi.fn();
    render(
      <IndicatorLibraryModal
        open={true}
        isBoard={true}
        hasBoardScore={false}
        subIds={['vol']}
        onToggle={onToggle}
        onClose={() => {}}
      />,
    );
    const lib = await screen.findByTestId('indicator-lib-modal');
    expect(within(lib).queryByTestId('lib-item-brank')).toBeNull();
    expect(lib.textContent).not.toContain('因子');
    fireEvent.click(within(lib).getByTestId('lib-item-vol'));
    expect(onToggle).toHaveBeenCalledWith('vol');
  });

  it('useOverlayCounter 精确配对：open 切换与卸载计数增减正确', () => {
    function Consumer({ open }: { open: boolean }) {
      useOverlayCounter(open);
      return null;
    }
    function Root() {
      const [count, setCount] = useState(0);
      const [aOpen, setAOpen] = useState(false);
      const [bOpen, setBOpen] = useState(false);
      const [showB, setShowB] = useState(true);
      const registerOverlay = useCallback((d: number) => setCount((c) => Math.max(0, c + d)), []);
      return (
        <OverlayContext.Provider value={{ overlayCount: count, registerOverlay }}>
          <span data-testid="ov-count">{count}</span>
          <Consumer open={aOpen} />
          {showB && <Consumer open={bOpen} />}
          <button data-testid="t-a" onClick={() => setAOpen((v) => !v)}>a</button>
          <button data-testid="t-b" onClick={() => setBOpen((v) => !v)}>b</button>
          <button data-testid="rm-b" onClick={() => setShowB(false)}>rm</button>
        </OverlayContext.Provider>
      );
    }
    render(<Root />);
    expect(screen.getByTestId('ov-count').textContent).toBe('0');
    fireEvent.click(screen.getByTestId('t-a'));
    expect(screen.getByTestId('ov-count').textContent).toBe('1');
    fireEvent.click(screen.getByTestId('t-b'));
    expect(screen.getByTestId('ov-count').textContent).toBe('2');
    fireEvent.click(screen.getByTestId('rm-b'));
    expect(screen.getByTestId('ov-count').textContent).toBe('1');
    fireEvent.click(screen.getByTestId('t-a'));
    expect(screen.getByTestId('ov-count').textContent).toBe('0');
  });
});
