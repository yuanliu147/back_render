// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/web/App';
import { addDays, indexAtOrBefore } from '../src/shared/dateCode';
import type {
  CandidateSnapshot,
  DailyRow,
  KBar,
  KlineKind,
  KlinePayload,
  Manifest,
  MarketPayload,
  PositionSnapshot,
  ReplayEvent,
  Trade,
} from '../src/shared/types';
import type { DataProvider, PlanDataKind } from '../src/web/data/DataProvider';

function makeWeekdayDates(start: string, n: number): string[] {
  const out: string[] = [];
  let cur = start;
  while (out.length < n) {
    const dow = new Date(cur + 'T00:00:00Z').getUTCDay();
    if (dow !== 0 && dow !== 6) out.push(cur);
    cur = addDays(cur, 1);
  }
  return out;
}

const DATES = makeWeekdayDates('2023-03-01', 40);
const KLINE_DATES = DATES;

const NAMES: Record<string, string> = {
  '600001': '测试股一',
  '600002': '测试股二',
  '600003': '测试股三',
  '881101': '板块甲',
  '881102': '板块乙',
  'sh.000300': '沪深300',
};

function basePriceFor(code: string): number {
  if (code === '600002') return 50;
  if (code === '600003') return 20;
  if (code === '881101') return 1000;
  if (code === '881102') return 2000;
  if (code === 'sh.000300') return 4000;
  return 100;
}

function closeForIndex(code: string, i: number): number {
  return Number((basePriceFor(code) + i * 1.2).toFixed(2));
}

function makeKlinePayload(kind: KlineKind, code: string): KlinePayload {
  const bars: KBar[] = KLINE_DATES.map((date, i) => {
    const close = closeForIndex(code, i);
    const prev = i > 0 ? closeForIndex(code, i - 1) : close;
    return {
      date,
      open: prev,
      high: Number((Math.max(prev, close) + 1).toFixed(2)),
      low: Number((Math.min(prev, close) - 1).toFixed(2)),
      close,
      volume: 100000 + i * 100,
      amount: (100000 + i * 100) * close,
      turn: kind === 'stock' ? 1.5 : undefined,
      preclose: prev,
    };
  });
  return {
    kind,
    code,
    name: NAMES[code] ?? code,
    dates: KLINE_DATES,
    bars,
    extra:
      kind === 'board'
        ? {
            score: bars.map((_b, i) => 80 + (i % 5)),
            rank: bars.map((_b, i) => 1 + (i % 5)),
          }
        : undefined,
  };
}

function makeDaily(): DailyRow[] {
  return DATES.map((date, i) => ({
    date,
    equity: 1000000 + i * 2000,
    cash: 400000,
    posRatio: 0.6,
    dayReturn: 0.001,
  }));
}

function standardTrades(): Trade[] {
  return [
    {
      id: 't1',
      type: 'stock',
      code: '600001',
      name: '测试股一',
      buyDate: DATES[0],
      buyPrice: 100,
      sellDate: DATES[4],
      sellPrice: 108,
      retNet: 0.08,
      sectorCode: '881101',
    },
    {
      id: 't2',
      type: 'stock',
      code: '600002',
      name: '测试股二',
      buyDate: DATES[0],
      buyPrice: 50,
      sellDate: DATES[2],
      sellPrice: 48,
      sectorCode: '881102',
    },
    {
      id: 't3',
      type: 'stock',
      code: '600003',
      name: '测试股三',
      buyDate: DATES[5],
      buyPrice: 20,
      sellDate: DATES[10],
      sellPrice: 21,
      sectorCode: '881101',
    },
    {
      id: 't4',
      type: 'stock',
      code: '600001',
      name: '测试股一',
      buyDate: DATES[12],
      buyPrice: 110,
      sellDate: null,
      sellPrice: null,
      exitReason: '脏退出原因',
      sectorCode: '881101',
    },
  ];
}

interface PlanTable {
  daily: DailyRow[];
  positions: PositionSnapshot[];
  candidates: CandidateSnapshot[];
  events: ReplayEvent[];
  trades: Trade[];
}

interface FixtureOptions {
  layers?: { sector: boolean; stock: boolean };
  trades?: Trade[];
  positions?: PositionSnapshot[];
  sectorCodesPresent?: boolean;
  withPlanP2?: boolean;
}

class FakeProvider implements DataProvider {
  calls = { loadKline: [] as string[] };

  constructor(
    private readonly manifest: Manifest,
    private readonly tables: Record<string, PlanTable>,
  ) {}

  async loadManifest(): Promise<Manifest> {
    return this.manifest;
  }

  async loadPlanData<T = unknown[]>(kind: PlanDataKind, planId: string): Promise<T> {
    const table = this.tables[planId];
    if (!table) throw new Error(`未知方案 ${planId}`);
    return JSON.parse(JSON.stringify(table[kind])) as T;
  }

  async loadMarket(_planId: string, _priorityDate?: string): Promise<MarketPayload> {
    return {
      dates: DATES,
      hs300Close: DATES.map((_d, i) => 4000 + i * 4),
      hs300Pct: DATES.map(() => 0.001),
      shIndexClose: DATES.map((_d, i) => 3200 + i * 2),
      shIndexPct: DATES.map(() => 0.001),
      totalAmt: DATES.map(() => 9000),
      mainAmt: DATES.map(() => 3500),
      upCnt: DATES.map(() => 2500),
      downCnt: DATES.map(() => 2100),
      partial: false,
    };
  }

  async loadDailyCloses(codes: string[], date: string): Promise<Record<string, number | null>> {
    const idx = Math.max(0, indexAtOrBefore(KLINE_DATES, date));
    return Object.fromEntries(codes.map((c) => [c, closeForIndex(c, idx)]));
  }

  async loadKline(
    kind: KlineKind,
    code: string,
  ): Promise<KlinePayload | { missing: true; reason: string }> {
    this.calls.loadKline.push(`${kind}:${code}`);
    return makeKlinePayload(kind, code);
  }
}

function makeFixtureProvider(opts: FixtureOptions = {}): FakeProvider {
  const sectorCodesPresent = opts.sectorCodesPresent ?? true;
  const layers = opts.layers ?? { sector: sectorCodesPresent, stock: true };
  const rawTrades = (opts.trades ?? standardTrades()).map((t) => ({ ...t }));
  if (!sectorCodesPresent) {
    for (const t of rawTrades) {
      delete t.sectorCode;
      delete t.sectorName;
    }
  }
  const p1: PlanTable = {
    daily: makeDaily(),
    positions: opts.positions ? opts.positions.map((p) => ({ ...p })) : [],
    candidates: [],
    events: [],
    trades: rawTrades,
  };
  const p2: PlanTable = {
    daily: makeDaily().map((r) => ({ ...r, equity: (r.equity ?? 0) + 50000 })),
    positions: [],
    candidates: [],
    events: [],
    trades: [],
  };
  const sectorCodes = ['881101', '881102'];
  const manifest: Manifest = {
    schemaVersion: 1,
    generator: 'back-render',
    normalized: true,
    title: '批次复盘测试',
    initCash: 1000000,
    defaultPlan: 'P1',
    plans: opts.withPlanP2
      ? [
          { id: 'P1', label: '方案P1', fileKey: 'f1' },
          { id: 'P2', label: '方案P2', fileKey: 'f2' },
        ]
      : [{ id: 'P1', label: '方案P1', fileKey: 'f1' }],
    dataEndDate: DATES[DATES.length - 1],
    startDate: DATES[0],
    endDate: DATES[DATES.length - 1],
    layers,
    sectorUniverse: sectorCodesPresent
      ? [
          { code: '881101', name: '板块甲' },
          { code: '881102', name: '板块乙' },
        ]
      : undefined,
    sectorScores: sectorCodesPresent
      ? {
          label: '板块强度',
          dates: DATES,
          codes: sectorCodes,
          values: sectorCodes.map((_c, ci) => DATES.map(() => (ci === 0 ? 95 : 88))),
        }
      : undefined,
  };
  return new FakeProvider(manifest, opts.withPlanP2 ? { P1: p1, P2: p2 } : { P1: p1 });
}

const maskLabel = () =>
  within(screen.getByTestId('batch-timeline-panel'))
    .getByText('遮罩未来走势')
    .closest('label') as HTMLElement;
const maskCheckbox = () => maskLabel().querySelector('input[type="checkbox"]') as HTMLInputElement;
const hidePostBox = () => screen.getByTestId('batch-hide-post');
const hidePostLabel = () => hidePostBox().querySelector('label') as HTMLElement;
const hidePostCheckbox = () =>
  hidePostLabel().querySelector('input[type="checkbox"]') as HTMLInputElement;
const maxCandleDate = (card: HTMLElement) =>
  Array.from(card.querySelectorAll('rect.candle-up, rect.candle-down'))
    .map((el) => el.getAttribute('data-date') || '')
    .filter(Boolean)
    .sort()
    .pop() || '';

function isHiddenOrDetached(el: HTMLElement | null): boolean {
  if (!el) return true;
  let cur: HTMLElement | null = el;
  while (cur) {
    if (cur.style.display === 'none' || cur.style.visibility === 'hidden') return true;
    if (
      cur.classList.contains('ant-modal-hidden') ||
      cur.classList.contains('ant-drawer-hidden') ||
      cur.classList.contains('ant-drawer-content-wrapper-hidden')
    ) {
      return true;
    }
    cur = cur.parentElement;
  }
  return false;
}

async function expectDrawerClosed() {
  await waitFor(() => {
    expect(isHiddenOrDetached(screen.queryByTestId('trades-drawer'))).toBe(true);
  });
}

async function selectPlanOption(labelPart: string) {
  const sel = screen.getByTestId('plan-select');
  expect(sel.classList.contains('ant-select')).toBe(true);
  fireEvent.mouseDown(sel);
  await waitFor(() => {
    const opts = Array.from(document.querySelectorAll('.ant-select-item-option'));
    expect(opts.some((o) => o.textContent?.includes(labelPart))).toBe(true);
  });
  const opt = Array.from(document.querySelectorAll('.ant-select-item-option')).find((o) =>
    o.textContent?.includes(labelPart),
  )!;
  fireEvent.click(opt);
}

function legCard(code: string): HTMLElement {
  const card = screen
    .getAllByTestId('batch-leg-card')
    .find((el) => el.getAttribute('data-code') === code);
  expect(card).toBeTruthy();
  return card!;
}

function sectorChip(code: string): HTMLElement {
  const chip = screen
    .getAllByTestId('batch-sector-chip')
    .find((el) => el.getAttribute('data-code') === code);
  expect(chip).toBeTruthy();
  return chip!;
}

function makeSwitchTrade(id: string, code: string, buyIdx: number, sellIdx: number | null): Trade {
  return {
    id,
    type: 'stock',
    code,
    name: NAMES[code] ?? code,
    buyDate: DATES[buyIdx],
    buyPrice: 100,
    sellDate: sellIdx != null ? DATES[sellIdx] : null,
    sellPrice: sellIdx != null ? 105 : null,
    sectorCode: code === '600002' ? '881102' : '881101',
  };
}

function makeMultiPlanProvider(
  plans: { id: string; label: string; trades: Trade[] }[],
): FakeProvider {
  const tables: Record<string, PlanTable> = {};
  for (const p of plans) {
    tables[p.id] = {
      daily: makeDaily(),
      positions: [],
      candidates: [],
      events: [],
      trades: p.trades.map((t) => ({ ...t })),
    };
  }
  const sectorCodes = ['881101', '881102'];
  const manifest: Manifest = {
    schemaVersion: 1,
    generator: 'back-render',
    normalized: true,
    title: '切方案对齐测试',
    initCash: 1000000,
    defaultPlan: plans[0].id,
    plans: plans.map((p, i) => ({ id: p.id, label: p.label, fileKey: `plan-${i}` })),
    dataEndDate: DATES[DATES.length - 1],
    startDate: DATES[0],
    endDate: DATES[DATES.length - 1],
    layers: { sector: true, stock: true },
    sectorUniverse: [
      { code: '881101', name: '板块甲' },
      { code: '881102', name: '板块乙' },
    ],
    sectorScores: {
      label: '板块强度',
      dates: DATES,
      codes: sectorCodes,
      values: sectorCodes.map((_c, ci) => DATES.map(() => (ci === 0 ? 95 : 88))),
    },
  };
  return new FakeProvider(manifest, tables);
}

async function waitStockInitialWindow() {
  const card = await screen.findByTestId('stock-kline-card');
  await waitFor(() => {
    expect(card.querySelectorAll('rect.candle-up, rect.candle-down').length).toBeGreaterThan(0);
    expect(card.getAttribute('data-span')).toBe('20');
  });
  return card;
}

const origGetComputedStyle = window.getComputedStyle.bind(window);
beforeAll(() => {
  window.getComputedStyle = ((elt: Element, _pseudoElt?: string | null) =>
    origGetComputedStyle(elt)) as typeof window.getComputedStyle;
});

afterAll(() => {
  window.getComputedStyle = origGetComputedStyle;
});

beforeEach(() => {
  window.localStorage.clear();
});

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

describe('App 按批次复盘双模式集成', () => {
  it('1. 默认进入按批次复盘并记忆切换 按日期浏览还原线上页面', async () => {
    render(<App provider={makeFixtureProvider()} initialRunId="r1" />);
    await screen.findByTestId('batch-summary-bar');

    expect(screen.getByTestId('view-mode-switch')).toBeInTheDocument();
    expect(screen.getByTestId('batch-timeline-panel')).toBeInTheDocument();
    expect(screen.getByTestId('batch-sidebar')).toBeInTheDocument();
    expect(screen.getByTestId('kv-stock').getAttribute('data-on')).toBe('true');
    expect(screen.getByTestId('batch-kpi-ret')).toHaveTextContent('+2.0%');
    expect(screen.getByTestId('batch-legs-title')).toHaveTextContent('本批交易（2 笔）');

    const stockCard = await waitStockInitialWindow();
    expect(stockCard).toBeInTheDocument();
    expect(within(stockCard).queryByTestId('chip-price-qfq')).not.toBeNull();
    expect(within(stockCard).queryByTestId('btn-add-sub')).not.toBeNull();
    expect(within(screen.getByTestId('kline-view-bar')).queryByTestId('chip-price-qfq')).toBeNull();
    expect(screen.queryByTestId('mkt-strip')).toBeNull();

    fireEvent.click(screen.getByRole('radio', { name: '按日期浏览' }));
    expect(window.localStorage.getItem('br:viewMode:v1')).toBe('date');
    await screen.findByTestId('mkt-strip');
    expect(screen.getByTestId('selection-panel')).toBeInTheDocument();
    expect(screen.getByTestId('timeline-date')).toBeInTheDocument();
    expect(screen.queryByTestId('batch-summary-bar')).toBeNull();

    fireEvent.click(screen.getByRole('radio', { name: '按批次复盘' }));
    expect(window.localStorage.getItem('br:viewMode:v1')).toBe('batch');
    await screen.findByTestId('batch-summary-bar');
    expect(screen.queryByTestId('mkt-strip')).toBeNull();
  });

  it('2. 切批次与键盘切批切腿及K线窗口自动框定与不弹回', async () => {
    render(<App provider={makeFixtureProvider()} initialRunId="r1" />);
    await screen.findByTestId('batch-summary-bar');
    const stockCard = await waitStockInitialWindow();

    expect(screen.getByTestId('batch-timeline-pos')).toHaveTextContent('第 1 / 3 批');
    fireEvent.click(screen.getByTestId('batch-next'));
    expect(screen.getByTestId('batch-timeline-pos')).toHaveTextContent('第 2 / 3 批');
    expect(screen.getByTestId('batch-legs-title')).toHaveTextContent('本批交易（1 笔）');

    fireEvent.keyDown(window, { key: 'ArrowRight' });
    expect(screen.getByTestId('batch-timeline-pos')).toHaveTextContent('第 3 / 3 批');
    await waitFor(() => expect(screen.getByTestId('batch-kpi-ret')).toHaveTextContent('浮'));
    expect(document.body.textContent).not.toContain('脏退出原因');

    fireEvent.keyDown(window, { key: 'ArrowRight' });
    expect(screen.getByTestId('batch-timeline-pos')).toHaveTextContent('第 3 / 3 批');

    fireEvent.keyDown(window, { key: 'ArrowLeft' });
    expect(screen.getByTestId('batch-timeline-pos')).toHaveTextContent('第 2 / 3 批');
    fireEvent.keyDown(window, { key: 'ArrowLeft' });
    expect(screen.getByTestId('batch-timeline-pos')).toHaveTextContent('第 1 / 3 批');

    await waitFor(() => {
      expect(screen.getByTestId('stock-kline-card').getAttribute('data-span')).toBe('20');
    });
    fireEvent.click(within(screen.getByTestId('stock-kline-card')).getByTestId('kline-zoom-in'));
    const spanZ = stockCard.getAttribute('data-span')!;
    expect(Number(spanZ)).toBeLessThan(20);

    const shift0 = stockCard.getAttribute('data-shift')!;
    const mainBox = stockCard.querySelector('.kline-main-box') as HTMLElement;
    fireEvent.mouseDown(mainBox, { button: 0, clientX: 200, clientY: 100 });
    fireEvent.mouseMove(window, { clientX: 120, clientY: 100 });
    fireEvent.mouseUp(window);
    const shiftP = stockCard.getAttribute('data-shift')!;
    expect(shiftP).not.toBe(shift0);

    fireEvent.mouseMove(mainBox, { clientX: 260, clientY: 90 });
    expect(stockCard.getAttribute('data-span')).toBe(spanZ);
    expect(stockCard.getAttribute('data-shift')).toBe(shiftP);

    fireEvent.click(screen.getByTestId('batch-next'));
    expect(screen.getByTestId('batch-timeline-pos')).toHaveTextContent('第 2 / 3 批');
    await waitFor(() => {
      expect(screen.getByTestId('stock-kline-card').getAttribute('data-span')).not.toBe(spanZ);
    });

    const posBeforeSpace = screen.getByTestId('batch-timeline-pos').textContent;
    await act(async () => {
      fireEvent.keyDown(window, { key: ' ' });
      await new Promise((r) => setTimeout(r, 250));
    });
    expect(screen.getByTestId('batch-timeline-pos').textContent).toBe(posBeforeSpace);
  });

  it('3. 板块选择对称联动与无板块降级', async () => {
    // a–d 标准两层夹具对称联动
    render(<App provider={makeFixtureProvider()} initialRunId="r1" />);
    await screen.findByTestId('batch-summary-bar');
    await waitStockInitialWindow();
    expect(screen.getByTestId('kv-stock').getAttribute('data-on')).toBe('true');

    fireEvent.click(sectorChip('881102'));
    expect(screen.getByTestId('kv-sector').getAttribute('data-on')).toBe('true');
    await waitFor(() => expect(screen.getByTestId('board-kline-card')).toHaveTextContent('板块乙'));

    fireEvent.click(legCard('600002'));
    expect(screen.getByTestId('kv-stock').getAttribute('data-on')).toBe('true');
    await waitFor(() => expect(screen.getByTestId('stock-kline-card')).toHaveTextContent('测试股二'));

    fireEvent.click(screen.getByTestId('kv-both'));
    expect(screen.getByTestId('kv-both').getAttribute('data-on')).toBe('true');
    expect(screen.getAllByTestId('stock-kline-card')).toHaveLength(1);
    expect(screen.getAllByTestId('board-kline-card')).toHaveLength(1);
    expect(screen.queryByTestId('ref-kline-card')).toBeNull();

    fireEvent.click(sectorChip('881101'));
    expect(screen.getByTestId('kv-both').getAttribute('data-on')).toBe('true');
    await waitFor(() => expect(screen.getByTestId('board-kline-card')).toHaveTextContent('板块甲'));
    expect(screen.getByTestId('stock-kline-card')).toHaveTextContent('测试股二');

    fireEvent.click(legCard('600002'));
    expect(screen.getByTestId('kv-both').getAttribute('data-on')).toBe('true');
    await waitFor(() => expect(screen.getByTestId('stock-kline-card')).toHaveTextContent('测试股二'));
    expect(screen.queryByTestId('ref-kline-card')).toBeNull();

    cleanup();
    document.body.innerHTML = '';
    window.localStorage.clear();

    // 无板块夹具：只看个股，无三态与板块小节
    render(
      <App
        provider={makeFixtureProvider({
          layers: { sector: false, stock: true },
          sectorCodesPresent: false,
        })}
        initialRunId="r1"
      />,
    );
    await screen.findByTestId('batch-summary-bar');
    await screen.findByTestId('stock-kline-card');
    expect(screen.queryByTestId('kv-sector')).toBeNull();
    expect(screen.queryByTestId('kv-both')).toBeNull();
    expect(screen.queryByTestId('batch-sector-section')).toBeNull();
    expect(screen.getByTestId('kline-view-bar')).toBeInTheDocument();
    expect(screen.queryByTestId('board-kline-card')).toBeNull();

    cleanup();
    document.body.innerHTML = '';
    window.localStorage.clear();

    // 纯板块夹具：自动按日且无切换开关
    render(
      <App
        provider={makeFixtureProvider({
          layers: { sector: true, stock: false },
          trades: [
            {
              id: 'b1',
              type: 'board',
              code: '881101',
              name: '板块甲',
              buyDate: DATES[0],
              buyPrice: 100,
              sellDate: DATES[5],
              sellPrice: 110,
            },
          ],
        })}
        initialRunId="r1"
      />,
    );
    await screen.findByTestId('timeline-date');
    expect(screen.getByTestId('mkt-strip')).toBeInTheDocument();
    expect(screen.queryByTestId('view-mode-switch')).toBeNull();
    expect(screen.queryByTestId('batch-summary-bar')).toBeNull();

    cleanup();
    document.body.innerHTML = '';
    window.localStorage.clear();

    // 纯净值无 trades 夹具：自动按日且无切换开关
    render(
      <App
        provider={makeFixtureProvider({
          layers: { sector: false, stock: false },
          trades: [],
          sectorCodesPresent: false,
        })}
        initialRunId="r1"
      />,
    );
    await screen.findByTestId('timeline-date');
    expect(screen.getByTestId('mkt-strip')).toBeInTheDocument();
    expect(screen.queryByTestId('view-mode-switch')).toBeNull();
    expect(screen.queryByTestId('batch-summary-bar')).toBeNull();

    cleanup();
    document.body.innerHTML = '';
    window.localStorage.clear();

    // 单批次夹具：边界按钮禁用且方向键不越界
    render(<App provider={makeFixtureProvider({ trades: [standardTrades()[0]] })} initialRunId="r1" />);
    await screen.findByTestId('batch-summary-bar');
    expect(screen.getByTestId('batch-prev')).toBeDisabled();
    expect(screen.getByTestId('batch-next')).toBeDisabled();
    expect(screen.getByTestId('batch-timeline-pos')).toHaveTextContent('第 1 / 1 批');
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    fireEvent.keyDown(window, { key: 'ArrowLeft' });
    expect(screen.getByTestId('batch-timeline-pos')).toHaveTextContent('第 1 / 1 批');
  });

  it('4. 盲测遮罩默认关闭 勾选后K线与轨道遮蔽且不泄露', async () => {
    const { container } = render(<App provider={makeFixtureProvider()} initialRunId="r1" />);
    await screen.findByTestId('batch-summary-bar');
    await waitStockInitialWindow();

    expect(maskCheckbox().checked).toBe(false);
    expect(screen.getByTestId('batch-timeline-pos')).toHaveTextContent('第 1 / 3 批');
    expect(
      container.querySelectorAll('[data-bi="1"] [data-leg], [data-bi="2"] [data-leg]').length,
    ).toBeGreaterThan(0);

    fireEvent.click(maskLabel());
    expect(maskCheckbox().checked).toBe(true);
    expect(
      container.querySelectorAll('[data-bi="1"] [data-leg], [data-bi="2"] [data-leg]').length,
    ).toBe(0);
    const visibleLegs = Array.from(container.querySelectorAll('g.batch-blk [data-leg]'));
    expect(visibleLegs.length).toBeGreaterThan(0);
    for (const el of visibleLegs) {
      expect((el.getAttribute('data-leg') || '').split(':')[0]).toBe('0');
    }
    const futureBlk = container.querySelector('g.batch-blk[data-bi="1"]');
    expect(futureBlk?.textContent).not.toContain('测试股三');
    expect(container.querySelectorAll('rect.batch-mini-bar[data-tone="neutral"]').length).toBe(2);

    expect(screen.getByTestId('batch-kpi-ret')).toHaveTextContent('+2.0%');

    const stockCard = screen.getByTestId('stock-kline-card');
    expect(maxCandleDate(stockCard)).not.toBe('');
    expect(maxCandleDate(stockCard) <= DATES[4]).toBe(true);

    const panRight = within(stockCard).getByTestId('kline-pan-right');
    for (let i = 0; i < 5; i++) fireEvent.click(panRight);
    expect(maxCandleDate(stockCard)).not.toBe('');
    expect(maxCandleDate(stockCard) <= DATES[4]).toBe(true);

    fireEvent.click(maskLabel());
    expect(maskCheckbox().checked).toBe(false);
    await waitFor(() => {
      expect(container.querySelectorAll('rect.batch-mini-bar[data-tone="real"]').length).toBe(3);
    });
    expect(
      container.querySelectorAll('[data-bi="1"] [data-leg], [data-bi="2"] [data-leg]').length,
    ).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole('radio', { name: '按日期浏览' }));
    const tlPanel = await screen.findByTestId('timeline-panel');
    const dateMaskLabel = within(tlPanel).getByText('遮罩未来走势').closest('label') as HTMLElement;
    const dateMaskCheckbox = dateMaskLabel.querySelector('input[type="checkbox"]') as HTMLInputElement;
    expect(dateMaskCheckbox.checked).toBe(true);
  });

  it('5. 隐藏卖后走势与遮罩正交独立', async () => {
    render(<App provider={makeFixtureProvider()} initialRunId="r1" />);
    await screen.findByTestId('batch-summary-bar');
    await waitStockInitialWindow();

    expect(maskCheckbox().checked).toBe(false);
    expect(hidePostCheckbox().checked).toBe(false);
    const stockCard = screen.getByTestId('stock-kline-card');
    expect(maxCandleDate(stockCard)).not.toBe('');
    expect(maxCandleDate(stockCard) > DATES[4]).toBe(true);

    fireEvent.click(hidePostLabel());
    expect(hidePostCheckbox().checked).toBe(true);
    expect(maskCheckbox().checked).toBe(false);
    expect(maxCandleDate(stockCard)).not.toBe('');
    expect(maxCandleDate(stockCard) <= DATES[4]).toBe(true);

    fireEvent.click(hidePostLabel());
    expect(hidePostCheckbox().checked).toBe(false);
    expect(maxCandleDate(stockCard)).not.toBe('');
    expect(maxCandleDate(stockCard) > DATES[4]).toBe(true);

    fireEvent.click(hidePostLabel());
    fireEvent.click(maskLabel());
    expect(hidePostCheckbox().checked).toBe(true);
    expect(maskCheckbox().checked).toBe(true);
    expect(maxCandleDate(stockCard)).not.toBe('');
    expect(maxCandleDate(stockCard) <= DATES[4]).toBe(true);
  });

  it('6. 看买点 看卖点与事件跳转尊重当前模式', async () => {
    render(<App provider={makeFixtureProvider()} initialRunId="r1" />);
    await screen.findByTestId('batch-summary-bar');

    // 按日模式：走线上原有按日跳转
    fireEvent.click(screen.getByRole('radio', { name: '按日期浏览' }));
    await screen.findByTestId('timeline-date');
    fireEvent.click(screen.getByTestId('kv-sector'));
    await screen.findByTestId('board-kline-card');

    fireEvent.click(screen.getByTestId('btn-trades'));
    const drawer1 = await screen.findByTestId('trades-drawer');
    await waitFor(() => expect(drawer1.textContent).toContain('600001'));
    const firstRow = drawer1.querySelector('tbody tr') as HTMLElement;
    expect(firstRow).toBeTruthy();
    fireEvent.click(within(firstRow).getByRole('button', { name: '看买点' }));
    await expectDrawerClosed();
    await waitFor(() => expect(screen.getByTestId('timeline-date').textContent).toBe(DATES[0]));
    expect(screen.getByTestId('kv-stock').getAttribute('data-on')).toBe('true');

    // 切回批次模式：先在「只看板块」下点 t2 买点 → 切回个股、聚焦 600002、仍第 1 批
    fireEvent.click(screen.getByRole('radio', { name: '按批次复盘' }));
    await screen.findByTestId('batch-summary-bar');
    fireEvent.click(screen.getByTestId('kv-sector'));
    await screen.findByTestId('board-kline-card');

    fireEvent.click(screen.getByTestId('btn-trades'));
    const drawer2 = await screen.findByTestId('trades-drawer');
    await waitFor(() => expect(drawer2.textContent).toContain('600002'));
    const rows2 = Array.from(drawer2.querySelectorAll('tbody tr')) as HTMLElement[];
    const rowT2 = rows2.find((r) => r.textContent?.includes('600002'))!;
    fireEvent.click(within(rowT2).getByRole('button', { name: '看买点' }));
    await expectDrawerClosed();

    expect(screen.getByTestId('batch-summary-bar')).toBeInTheDocument();
    expect(screen.queryByTestId('timeline-date')).toBeNull();
    expect(screen.getByTestId('batch-timeline-pos')).toHaveTextContent('第 1 / 3 批');
    expect(screen.getByTestId('kv-stock').getAttribute('data-on')).toBe('true');
    await waitFor(() =>
      expect(screen.getByTestId('stock-kline-card')).toHaveTextContent('600002'),
    );
    expect(screen.getByTestId('stock-kline-card')).toHaveTextContent('测试股二');
    expect(legCard('600002').getAttribute('data-on')).toBe('true');

    // 点 t3 买点 → 跳到第 2 批并聚焦 600003
    fireEvent.click(screen.getByTestId('btn-trades'));
    const drawer3 = await screen.findByTestId('trades-drawer');
    await waitFor(() => expect(drawer3.textContent).toContain('600003'));
    const rows3 = Array.from(drawer3.querySelectorAll('tbody tr')) as HTMLElement[];
    const rowT3 = rows3.find((r) => r.textContent?.includes('600003'))!;
    fireEvent.click(within(rowT3).getByRole('button', { name: '看买点' }));
    await expectDrawerClosed();

    expect(screen.getByTestId('batch-timeline-pos')).toHaveTextContent('第 2 / 3 批');
    expect(screen.getByTestId('kv-stock').getAttribute('data-on')).toBe('true');
    await waitFor(() =>
      expect(screen.getByTestId('stock-kline-card')).toHaveTextContent('600003'),
    );

    // 看卖点 kind='sell'：点 t1 卖点 → 回到第 1 批聚焦 600001
    fireEvent.click(screen.getByTestId('btn-trades'));
    const drawer4 = await screen.findByTestId('trades-drawer');
    await waitFor(() => expect(drawer4.textContent).toContain('600001'));
    const rows4 = Array.from(drawer4.querySelectorAll('tbody tr')) as HTMLElement[];
    const rowT1 = rows4.find(
      (r) => r.textContent?.includes('600001') && r.textContent?.includes(DATES[4]),
    )!;
    fireEvent.click(within(rowT1).getByRole('button', { name: '看卖点' }));
    await expectDrawerClosed();
    expect(screen.getByTestId('batch-timeline-pos')).toHaveTextContent('第 1 / 3 批');
    expect(screen.getByTestId('kv-stock').getAttribute('data-on')).toBe('true');
    await waitFor(() =>
      expect(screen.getByTestId('stock-kline-card')).toHaveTextContent('600001'),
    );
  });

  it('7. 无批次自动回落不污染 localStorage 记忆 与 localStorage 抛错容错', async () => {
    // 场景一：默认 'batch' 未写入 localStorage，切到无批次 P2 自动按日且不写 localStorage，切回 P1 恢复批次
    render(<App provider={makeFixtureProvider({ withPlanP2: true })} initialRunId="r1" />);
    await screen.findByTestId('batch-summary-bar');
    expect(screen.getByTestId('batch-timeline-pos')).toHaveTextContent('第 1 / 3 批');
    expect(window.localStorage.getItem('br:viewMode:v1')).toBeNull();

    await selectPlanOption('方案P2');
    await screen.findByTestId('timeline-date');
    await waitFor(() => expect(screen.queryByTestId('batch-summary-bar')).toBeNull());
    expect(screen.getByTestId('mkt-strip')).toBeInTheDocument();
    expect(screen.queryByTestId('view-mode-switch')).toBeNull();
    expect(window.localStorage.getItem('br:viewMode:v1')).toBeNull();

    await selectPlanOption('方案P1');
    await screen.findByTestId('batch-summary-bar');
    expect(screen.getByTestId('view-mode-switch')).toBeInTheDocument();
    expect(screen.getByTestId('batch-timeline-pos')).toHaveTextContent('第 1 / 3 批');
    expect(window.localStorage.getItem('br:viewMode:v1')).toBeNull();

    cleanup();
    document.body.innerHTML = '';
    window.localStorage.clear();

    // 场景二：localStorage getItem / setItem 均抛错时不白屏且可正常切换视图
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('denied');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('denied');
    });
    render(<App provider={makeFixtureProvider()} initialRunId="r1" />);
    await screen.findByTestId('batch-summary-bar');
    expect(screen.queryByTestId('error-badge')).toBeNull();

    fireEvent.click(screen.getByRole('radio', { name: '按日期浏览' }));
    await screen.findByTestId('mkt-strip');
    expect(screen.queryByTestId('error-badge')).toBeNull();
  });

  it('8. FactorCard 在批次模式取买入建仓日因子', async () => {
    const positions: PositionSnapshot[] = [
      {
        date: DATES[0],
        items: [{ type: 'stock', code: '600001', costPrice: 100, statusNote: '建仓信号' }],
      },
      {
        date: DATES[4],
        items: [{ type: 'stock', code: '600001', costPrice: 100, statusNote: '非建仓日状态' }],
      },
    ];
    render(<App provider={makeFixtureProvider({ positions })} initialRunId="r1" />);
    await screen.findByTestId('batch-summary-bar');

    await waitFor(() => expect(screen.getByTestId('factor-card')).toHaveTextContent('建仓信号'));
    expect(screen.getByTestId('factor-card')).not.toHaveTextContent('非建仓日状态');

    // 把按日游标挪到 dates[4]（批末日）后再切回批次：批次参考日仍须锚在买入日 dates[0]
    fireEvent.click(screen.getByRole('radio', { name: '按日期浏览' }));
    await screen.findByTestId('timeline-panel');
    const input = screen.getByTestId('input-jump-date');
    fireEvent.change(input, { target: { value: DATES[4] } });
    fireEvent.keyDown(input, { key: 'Enter', code: 'Enter' });
    await waitFor(() => expect(screen.getByTestId('timeline-date').textContent).toBe(DATES[4]));
    await waitFor(() => expect(screen.getByTestId('factor-card')).toHaveTextContent('非建仓日状态'));

    fireEvent.click(screen.getByRole('radio', { name: '按批次复盘' }));
    await screen.findByTestId('batch-summary-bar');
    await waitStockInitialWindow();
    await waitFor(() => expect(screen.getByTestId('factor-card')).toHaveTextContent('建仓信号'));
    expect(screen.getByTestId('factor-card')).not.toHaveTextContent('非建仓日状态');
  });

  it('9. K线左键拖拽全方向与聚焦滚轮协同', async () => {
    render(<App provider={makeFixtureProvider()} initialRunId="r1" />);
    await screen.findByTestId('batch-summary-bar');
    const card = await waitStockInitialWindow();
    expect(card.getAttribute('data-focused')).toBe('false');

    const shiftBefore = card.getAttribute('data-shift');
    const ypanBefore = card.getAttribute('data-ypan');
    const mainBox = card.querySelector('.kline-main-box') as HTMLElement;

    fireEvent.mouseDown(mainBox, { button: 0, clientX: 200, clientY: 100 });
    expect(card.getAttribute('data-focused')).toBe('true');
    fireEvent.mouseMove(window, { clientX: 120, clientY: 60 });
    fireEvent.mouseUp(window);

    expect(card.getAttribute('data-shift')).not.toBe(shiftBefore);
    expect(card.getAttribute('data-ypan')).not.toBe(ypanBefore);

    const spanBeforeZoom = card.getAttribute('data-span')!;
    fireEvent.click(within(card).getByTestId('kline-zoom-in'));
    expect(Number(card.getAttribute('data-span'))).toBeLessThan(Number(spanBeforeZoom));
    expect(card.getAttribute('data-focused')).toBe('true');

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(card.getAttribute('data-focused')).toBe('false');
  });

  it('10. 切方案按用户当前所选批 buyDate 匹配 P2 不同下标的同日期批次', async () => {
    const provider = makeMultiPlanProvider([
      {
        id: 'P1',
        label: '方案P1',
        trades: [
          makeSwitchTrade('p1-t1', '600001', 0, 4),
          makeSwitchTrade('p1-t2', '600002', 5, 9),
          makeSwitchTrade('p1-t3', '600003', 12, 16),
        ],
      },
      {
        id: 'P2',
        label: '方案P2',
        trades: [
          makeSwitchTrade('p2-t1', '600003', 0, 4),
          makeSwitchTrade('p2-t2', '600001', 2, 6),
          makeSwitchTrade('p2-t3', '600002', 5, 10),
        ],
      },
    ]);
    render(<App provider={provider} initialRunId="r1" />);
    await screen.findByTestId('batch-summary-bar');
    await waitFor(() => {
      expect(screen.getByTestId('batch-timeline-pos')).toHaveTextContent('第 1 / 3 批');
    });

    fireEvent.click(screen.getByTestId('batch-next'));
    await waitFor(() => {
      expect(screen.getByTestId('batch-timeline-pos')).toHaveTextContent('第 2 / 3 批');
    });

    await selectPlanOption('方案P2');
    await waitFor(() => {
      expect(screen.getByTestId('batch-timeline-pos')).toHaveTextContent('第 3 / 3 批');
    });
  });

  it('11. 切方案无同 buyDate 批次时按当前批次下标 clamp 而非回第 1 批', async () => {
    const provider = makeMultiPlanProvider([
      {
        id: 'P1',
        label: '方案P1',
        trades: [
          makeSwitchTrade('p1-t1', '600001', 0, 4),
          makeSwitchTrade('p1-t2', '600002', 5, 9),
          makeSwitchTrade('p1-t3', '600003', 12, 16),
        ],
      },
      {
        id: 'P3',
        label: '方案P3',
        trades: [
          makeSwitchTrade('p3-t1', '600001', 0, 3),
          makeSwitchTrade('p3-t2', '600002', 5, 8),
        ],
      },
    ]);
    render(<App provider={provider} initialRunId="r1" />);
    await screen.findByTestId('batch-summary-bar');
    await waitFor(() => {
      expect(screen.getByTestId('batch-timeline-pos')).toHaveTextContent('第 1 / 3 批');
    });

    fireEvent.click(screen.getByTestId('batch-next'));
    await waitFor(() => {
      expect(screen.getByTestId('batch-timeline-pos')).toHaveTextContent('第 2 / 3 批');
    });
    fireEvent.click(screen.getByTestId('batch-next'));
    await waitFor(() => {
      expect(screen.getByTestId('batch-timeline-pos')).toHaveTextContent('第 3 / 3 批');
    });

    await selectPlanOption('方案P3');
    await waitFor(() => {
      expect(screen.getByTestId('batch-timeline-pos')).toHaveTextContent('第 2 / 2 批');
    });
  });

  it('12. 双图下点腿卡与 ArrowUp ArrowDown 批内换股保留板块图代码与手动缩放窗口', async () => {
    render(<App provider={makeFixtureProvider()} initialRunId="r1" />);
    await screen.findByTestId('batch-summary-bar');
    await waitStockInitialWindow();
    expect(screen.getByTestId('stock-kline-card')).toHaveTextContent('测试股一');

    fireEvent.click(screen.getByTestId('kv-both'));
    await waitFor(() => expect(screen.getByTestId('kv-both')).toHaveAttribute('data-on', 'true'));
    await screen.findByTestId('board-kline-card');

    fireEvent.click(sectorChip('881102'));
    await waitFor(() => {
      expect(screen.getByTestId('board-kline-card')).toHaveTextContent('板块乙');
    });
    expect(screen.getByTestId('kv-both')).toHaveAttribute('data-on', 'true');

    const stockCard = screen.getByTestId('stock-kline-card');
    const spanBeforeZoom = stockCard.getAttribute('data-span')!;
    fireEvent.click(within(stockCard).getByTestId('kline-zoom-in'));
    const spanAfterZoom = screen.getByTestId('stock-kline-card').getAttribute('data-span')!;
    expect(spanAfterZoom).not.toBe(spanBeforeZoom);

    fireEvent.click(legCard('600002'));
    await waitFor(() => {
      expect(screen.getByTestId('stock-kline-card')).toHaveTextContent('测试股二');
    });
    expect(screen.getByTestId('kv-both')).toHaveAttribute('data-on', 'true');
    expect(screen.getByTestId('board-kline-card')).toHaveTextContent('板块乙');
    expect(screen.getByTestId('stock-kline-card').getAttribute('data-span')).toBe(spanAfterZoom);

    fireEvent.keyDown(window, { key: 'ArrowUp' });
    await waitFor(() => {
      expect(screen.getByTestId('stock-kline-card')).toHaveTextContent('测试股一');
    });
    expect(screen.getByTestId('kv-both')).toHaveAttribute('data-on', 'true');
    expect(screen.getByTestId('board-kline-card')).toHaveTextContent('板块乙');
    expect(screen.getByTestId('stock-kline-card').getAttribute('data-span')).toBe(spanAfterZoom);

    fireEvent.keyDown(window, { key: 'ArrowDown' });
    await waitFor(() => {
      expect(screen.getByTestId('stock-kline-card')).toHaveTextContent('测试股二');
    });
    expect(screen.getByTestId('kv-both')).toHaveAttribute('data-on', 'true');
    expect(screen.getByTestId('board-kline-card')).toHaveTextContent('板块乙');
    expect(screen.getByTestId('stock-kline-card').getAttribute('data-span')).toBe(spanAfterZoom);

    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });
    expect(screen.getByTestId('kv-both')).toHaveAttribute('data-on', 'true');
    expect(screen.getByTestId('board-kline-card')).toHaveTextContent('板块乙');
    expect(screen.getByTestId('board-kline-card')).not.toHaveTextContent('板块甲');
    expect(screen.getByTestId('stock-kline-card').getAttribute('data-span')).toBe(spanAfterZoom);
  });
});

describe('第 6 张 KPI 卡展示批次前金额到批次后金额', () => {
  it('显示批次前一日权益到批末权益，不读未来净值，切批后两端金额跟随更新', async () => {
    render(<App provider={makeFixtureProvider()} initialRunId="r1" />);
    await screen.findByTestId('batch-summary-bar');

    const card0 = screen.getByTestId('batch-kpi-reason');
    // 第 1 批 buyDate=DATES[0]（之前无 daily 行 → 回退 initCash 1,000,000），批末 sellIdx=4 → equity=1,008,000
    expect(card0.textContent ?? '').toContain('1,000,000');
    expect(card0.textContent ?? '').toContain('1,008,000');
    expect(card0.textContent ?? '').toContain('→');
    // 不泄露后续批/截止日权益
    expect(card0.textContent ?? '').not.toContain('1,020,000');
    expect(card0.textContent ?? '').not.toContain('1,078,000');
    expect(card0.textContent ?? '').not.toContain('当期入选与调仓');

    fireEvent.click(screen.getByTestId('batch-next'));
    await waitFor(() =>
      expect(screen.getByTestId('batch-timeline-pos').textContent ?? '').toContain('第 2 / 3 批'),
    );
    const card1 = screen.getByTestId('batch-kpi-reason');
    // 第 2 批 buyDate=DATES[5] → 批次前最后一条 daily 是 DATES[4]（equity 1,008,000），批末 sellIdx=10 → equity 1,020,000
    expect(card1.textContent ?? '').toContain('1,008,000');
    expect(card1.textContent ?? '').toContain('1,020,000');
    expect(card1.textContent ?? '').not.toContain('1,078,000');
  });
});
