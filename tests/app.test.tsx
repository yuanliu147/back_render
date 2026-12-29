// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/web/App';
import { OverviewModal } from '../src/web/components/OverviewModal';
import {
  RemoteDataProvider,
  type DataProvider,
  type PlanDataKind,
} from '../src/web/data/DataProvider';
import {
  computeAccountMetrics,
  computeFactorCardData,
  mergeMarketPayload,
} from '../src/web/state/selectors';
import { candidatesAtDate, positionsAtDate } from '../src/shared/snapshots';
import { addDays } from '../src/shared/dateCode';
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

const KLINE_DATES = makeWeekdayDates('2022-10-03', 170);
const DATES = makeWeekdayDates('2023-03-01', 40);

const NAMES: Record<string, string> = {
  '600519': '贵州茅台',
  '600036': '招商银行',
  '000001': '平安银行',
  '601318': '中国平安',
  '300750': '宁德时代',
  '881101': '白酒',
  '881102': '半导体',
  '881103': '医药',
  '881104': '证券',
  '881105': '军工',
  'sh.000300': '沪深300',
};

const BOARD_CODES = ['881101', '881102', '881103', '881104', '881105'];
const BOARD_SCORES = [95, 88, 80, 72, 66];

interface PlanTable {
  daily: DailyRow[];
  positions: PositionSnapshot[];
  candidates: CandidateSnapshot[];
  events: ReplayEvent[];
  trades: Trade[];
}

function makeKlinePayload(kind: KlineKind, code: string): KlinePayload {
  const bars: KBar[] = [];
  let prev = 100 + (code.charCodeAt(0) % 7);
  KLINE_DATES.forEach((date, i) => {
    const base = 100 + (code.charCodeAt(0) % 7) + i * 0.15 + Math.sin(i / 6 + code.charCodeAt(1)) * 3;
    const close = Number(base.toFixed(2));
    bars.push({
      date,
      open: Number((prev * 0.999 + close * 0.001).toFixed(2)) || prev,
      high: Number((Math.max(prev, close) + 1.2).toFixed(2)),
      low: Number((Math.min(prev, close) - 1.2).toFixed(2)),
      close,
      volume: 100000 + i * 500,
      amount: (100000 + i * 500) * close,
      turn: kind === 'stock' ? 1.5 + (i % 5) * 0.2 : undefined,
      preclose: prev,
    });
    prev = close;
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
            score: bars.map((_, i) => 50 + Math.sin(i / 10) * 10),
            rank: bars.map((_, i) => 1 + (i % 5)),
          }
        : undefined,
  };
}

function makeDaily(scale: number): DailyRow[] {
  return DATES.map((date, i) => {
    const equity = Math.round(scale * (1000000 + i * 2500 + Math.sin(i / 3) * 8000));
    return { date, equity, cash: Math.round(equity * 0.4), posRatio: 0.6, dayReturn: 0.0025 };
  });
}

function makeTwoLayerTable(): PlanTable {
  return {
    daily: makeDaily(1),
    positions: [
      {
        date: DATES[0],
        items: [
          {
            type: 'stock',
            code: '600519',
            name: '贵州茅台',
            shares: 100,
            weight: 0.3,
            costPrice: 1000,
            sectorCode: '881101',
            sectorName: '白酒',
            factors: { score: 11.1, mom20: 0.08 },
          },
          {
            type: 'stock',
            code: '600036',
            name: '招商银行',
            shares: 1000,
            weight: 0.3,
            costPrice: 30,
            sectorCode: '881101',
          },
          { type: 'board', code: '881101', name: '白酒', weight: 0.2 },
        ],
      },
      {
        date: DATES[2],
        items: [
          {
            type: 'stock',
            code: '600519',
            name: '贵州茅台',
            shares: 100,
            weight: 0.3,
            costPrice: 1000,
            sectorCode: '881101',
            factors: { score: 12.2, mom20: 0.09 },
          },
          {
            type: 'stock',
            code: '600036',
            name: '招商银行',
            shares: 1000,
            weight: 0.3,
            costPrice: 30,
            sectorCode: '881101',
          },
          { type: 'board', code: '881101', name: '白酒', weight: 0.2 },
        ],
      },
      {
        date: DATES[5],
        items: [
          {
            type: 'stock',
            code: '600036',
            name: '招商银行',
            shares: 1000,
            weight: 0.5,
            costPrice: 30,
            sectorCode: '881101',
            factors: { score: 66.6 },
          },
          { type: 'board', code: '881101', name: '白酒', weight: 0.2 },
        ],
      },
    ],
    candidates: [
      {
        date: DATES[0],
        items: [
          { type: 'stock', code: '601318', name: '中国平安', score: 91, rank: 1, factors: { score: 91.5 } },
          { type: 'stock', code: '600519', name: '贵州茅台', score: 89, rank: 2 },
          { type: 'board', code: '881102', name: '半导体', score: 75 },
        ],
      },
    ],
    events: [
      { date: DATES[0], side: 'buy', code: '600519', name: '贵州茅台', msg: '买入贵州茅台建仓' },
      { date: DATES[5], side: 'sell', code: '600519', name: '贵州茅台', msg: '卖出贵州茅台止盈' },
    ],
    trades: [
      {
        code: '600519',
        name: '贵州茅台',
        type: 'stock',
        buyDate: DATES[0],
        buyPrice: 1000,
        sellDate: DATES[5],
        sellPrice: 1080,
        pnlNet: 8000,
        retNet: 0.08,
        exitReason: '止盈离场',
      },
      {
        code: '600036',
        name: '招商银行',
        type: 'stock',
        buyDate: DATES[3],
        buyPrice: 30,
        sellDate: null,
        sellPrice: null,
        pnlNet: null,
        retNet: null,
        exitReason: null,
        sectorCode: '881101',
      },
    ],
  };
}

function makeMainTable(): PlanTable {
  return {
    daily: makeDaily(1.2),
    positions: [
      {
        date: DATES[0],
        items: [
          {
            type: 'stock',
            code: '000001',
            name: '平安银行',
            shares: 5000,
            weight: 0.4,
            costPrice: 10,
            sectorCode: '881104',
            sectorName: '证券',
            factors: { score: 77.7, pe: 5.2 },
          },
          { type: 'board', code: '881104', name: '证券', weight: 0.3 },
        ],
      },
    ],
    candidates: [
      {
        date: DATES[0],
        items: [{ type: 'stock', code: '300750', name: '宁德时代', score: 80, rank: 1 }],
      },
    ],
    events: [{ date: DATES[0], side: 'buy', code: '000001', name: '平安银行', msg: '主方案建仓平安银行' }],
    trades: [
      {
        code: '000001',
        name: '平安银行',
        type: 'stock',
        buyDate: DATES[1],
        buyPrice: 10,
        sellDate: DATES[12],
        sellPrice: 11,
        pnlNet: 5000,
        exitReason: '主方案止盈',
      },
    ],
  };
}

function baseManifest(layers: Manifest['layers'] = { sector: true, stock: true }): Manifest {
  return {
    schemaVersion: 1,
    generator: 'back-render',
    normalized: true,
    title: '演示回测报告',
    initCash: 1000000,
    defaultPlan: 'P1',
    plans: [
      { id: 'P1', label: '方案P1', fileKey: 'fkey_alpha', metrics: [{ label: '年化收益', value: '18.5%' }], badges: ['P1徽标'] },
      { id: 'main', label: '主方案', fileKey: 'fkey_main', metrics: [{ label: '年化收益', value: '15.2%' }] },
    ],
    dataEndDate: DATES[DATES.length - 1],
    startDate: DATES[0],
    endDate: DATES[DATES.length - 1],
    badges: ['前复权', '盲测截止'],
    notes: ['全局备注：仅为历史回测结果，不构成投资建议'],
    layers,
    sectorUniverse: BOARD_CODES.map((code) => ({ code, name: NAMES[code] })),
    sectorScores: {
      label: '板块强度',
      dates: DATES,
      codes: BOARD_CODES,
      values: BOARD_CODES.map((_c, ci) => DATES.map(() => BOARD_SCORES[ci])),
    },
    dataSources: {
      stocks: { type: 'sqlite', path: '/tmp/stock.db' },
      indices: { type: 'duckdb', path: '/tmp/market.duckdb' },
    },
  };
}

class FakeDataProvider implements DataProvider {
  manifest: Manifest;
  tables: Record<string, PlanTable>;
  planDataCalls: { kind: PlanDataKind; planId: string }[] = [];
  klineCalls: { kind: KlineKind; code: string }[] = [];
  marketCalls: { planId: string; priorityDate?: string }[] = [];
  klineDelayMs = 0;
  dailyCloseOverrides: Record<string, number | null> = {};
  dailyCloseCalls: { codes: string[]; date: string }[] = [];

  constructor(manifest: Manifest, tables: Record<string, PlanTable>) {
    this.manifest = manifest;
    this.tables = tables;
  }

  async loadManifest(): Promise<Manifest> {
    return this.manifest;
  }

  async loadPlanData<T = unknown[]>(kind: PlanDataKind, planId: string): Promise<T> {
    this.planDataCalls.push({ kind, planId });
    const table = this.tables[planId];
    if (!table) {
      throw new Error(`FakeDataProvider: 未知 planId=${planId}（绝不能传 fileKey）`);
    }
    return JSON.parse(JSON.stringify(table[kind])) as T;
  }

  async loadMarket(planId: string, priorityDate?: string): Promise<MarketPayload> {
    this.marketCalls.push({ planId, priorityDate });
    const daily = this.tables[planId]?.daily ?? [];
    return {
      dates: daily.map((d) => d.date),
      hs300Close: daily.map((_d, i) => 4000 + i * 3),
      hs300Pct: daily.map((_d, i) => (i === 0 ? 0 : 0.08)),
      shIndexClose: daily.map((_d, i) => 3200 + i * 2),
      shIndexPct: daily.map(() => -0.12),
      totalAmt: daily.map((_d, i) => 9500 + i * 20),
      mainAmt: daily.map((_d, i) => 3600 + i * 8),
      upCnt: daily.map((_d, i) => 2500 + i),
      downCnt: daily.map((_d, i) => 2100 - i),
      partial: false,
    };
  }

  async loadDailyCloses(codes: string[], date: string): Promise<Record<string, number | null>> {
    this.dailyCloseCalls.push({ codes: [...codes], date });
    return Object.fromEntries(codes.map((code) => [
      code,
      Object.prototype.hasOwnProperty.call(this.dailyCloseOverrides, code) ? this.dailyCloseOverrides[code] : 100,
    ]));
  }

  async loadKline(kind: KlineKind, code: string): Promise<KlinePayload | { missing: true; reason: string }> {
    this.klineCalls.push({ kind, code });
    if (this.klineDelayMs > 0) {
      await new Promise((r) => setTimeout(r, this.klineDelayMs));
    }
    return makeKlinePayload(kind, code);
  }
}

function makeDefaultProvider(): FakeDataProvider {
  return new FakeDataProvider(baseManifest(), { P1: makeTwoLayerTable(), main: makeMainTable() });
}

function makeLayersProvider(layers: { sector: boolean; stock: boolean }): FakeDataProvider {
  const p1 = makeTwoLayerTable();
  if (!layers.sector && layers.stock) {
    // 纯个股：持仓带 sectorCode 供「参考行业」使用
  } else if (layers.sector && !layers.stock) {
    p1.positions = [
      { date: DATES[0], items: [{ type: 'board', code: '881101', name: '白酒', weight: 0.5 }] },
    ];
    p1.candidates = [
      { date: DATES[0], items: [{ type: 'board', code: '881102', name: '半导体', score: 80 }] },
    ];
    p1.trades = [
      { type: 'board', code: '881101', name: '白酒', buyDate: DATES[0], sellDate: DATES[8], exitReason: '轮动' },
    ];
  } else if (!layers.sector && !layers.stock) {
    p1.positions = [];
    p1.candidates = [];
    p1.trades = [];
  }
  const m = baseManifest(layers);
  if (!layers.sector && !layers.stock) {
    m.sectorScores = undefined;
    m.sectorUniverse = undefined;
    m.defaultPlan = 'main';
    m.plans = [m.plans[1]];
    const mainT = makeMainTable();
    mainT.positions = [];
    mainT.candidates = [];
    mainT.trades = [];
    return new FakeDataProvider(m, { main: mainT });
  }
  return new FakeDataProvider(m, { P1: p1, main: makeMainTable() });
}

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

async function expectOverlayClosed(testId: string) {
  await waitFor(
    () => {
      expect(isHiddenOrDetached(screen.queryByTestId(testId))).toBe(true);
    },
    { timeout: 3000 },
  );
}

function jumpToDateViaInput(date: string) {
  const input = screen.getByTestId('input-jump-date');
  fireEvent.change(input, { target: { value: date } });
  fireEvent.keyDown(input, { key: 'Enter', code: 'Enter' });
}

async function renderAppReady(provider: FakeDataProvider) {
  const utils = render(<App provider={provider} initialRunId="r1" />);
  await screen.findByTestId('selection-panel');
  await screen.findByTestId('timeline-date');
  return utils;
}

const origGetComputedStyle = window.getComputedStyle.bind(window);
beforeAll(() => {
  window.getComputedStyle = ((elt: Element, pseudoElt?: string | null) =>
    origGetComputedStyle(elt)) as typeof window.getComputedStyle;
});

afterAll(() => {
  window.getComputedStyle = origGetComputedStyle;
});

beforeEach(() => {
  window.localStorage.clear();
  window.localStorage.setItem('br:viewMode:v1', 'date');
});

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('App 页面组装与快捷键隔离', () => {
  it('1. 两层数据默认渲染选择卡、因子卡、市场条与只看个股 K 线', async () => {
    await renderAppReady(makeDefaultProvider());
    expect(screen.getByTestId('board-selection-card')).toBeInTheDocument();
    expect(screen.getByTestId('stock-selection-card')).toBeInTheDocument();
    expect(screen.getByTestId('factor-card')).toBeInTheDocument();
    expect(screen.getByTestId('mkt-strip')).toBeInTheDocument();
    expect(screen.getByTestId('acct-kpis')).toBeInTheDocument();
    expect(screen.getByTestId('kpi-equity')).toBeInTheDocument();
    expect(screen.getByTestId('kpi-cum-return')).toBeInTheDocument();

    expect(screen.getByTestId('kline-view-bar')).toBeInTheDocument();
    expect(screen.getByTestId('kv-stock').getAttribute('data-on')).toBe('true');
    await waitFor(() => expect(screen.getByTestId('stock-kline-card')).toBeInTheDocument());
    expect(screen.queryByTestId('board-kline-card')).toBeNull();
    await waitFor(() =>
      expect(screen.getByTestId('stock-kline-card').textContent).toContain('600519'),
    );
    expect(screen.getByTestId('factor-card').textContent).toContain('11.1');

    // 候选从未持仓的股票也有唯一 data-code 行；与持仓重复的候选股不重复渲染 data-code
    expect(document.querySelectorAll('[data-code="601318"]').length).toBe(1);
    expect(document.querySelectorAll('[data-code="600519"]').length).toBe(1);

    // 点击沪深300 chip 打开指数 K 线弹窗并渲染 K 线 SVG
    fireEvent.click(screen.getByTestId('btn-index-hs300'));
    await screen.findByText('沪深300 指数 K 线');
    await waitFor(() => {
      const modals = Array.from(document.querySelectorAll('.ant-modal'));
      const m = modals.find((el) => el.textContent?.includes('沪深300 指数 K 线'));
      expect(m?.querySelector('svg.kline-main-svg')).not.toBeNull();
    });
    const modalClose = document.querySelector('.ant-modal-close') as HTMLElement;
    fireEvent.click(modalClose);
    await expectOverlayClosed('index-hs-modal-kline');
  });

  it('2. K 线显隐切换、双图排列与 BOLL 视图记忆', async () => {
    await renderAppReady(makeDefaultProvider());
    await screen.findByTestId('stock-kline-card');

    fireEvent.click(screen.getByTestId('kv-sector'));
    expect(screen.getByTestId('kv-sector').getAttribute('data-on')).toBe('true');
    expect(screen.getByTestId('kv-stock').getAttribute('data-on')).toBe('false');
    await screen.findByTestId('board-kline-card');
    expect(screen.queryByTestId('stock-kline-card')).toBeNull();

    fireEvent.click(screen.getByTestId('kv-both'));
    expect(screen.getByTestId('kv-both').getAttribute('data-on')).toBe('true');
    await screen.findByTestId('stock-kline-card');
    await screen.findByTestId('board-kline-card');
    expect(screen.getByTestId('kv-arr-side')).toBeInTheDocument();
    expect(screen.getByTestId('kv-arr-vertical')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('kv-arr-vertical'));
    expect(screen.getByTestId('kv-arr-vertical').getAttribute('data-on')).toBe('true');
    fireEvent.click(screen.getByTestId('kv-arr-side'));
    expect(screen.getByTestId('kv-arr-side').getAttribute('data-on')).toBe('true');

    fireEvent.click(screen.getByTestId('kv-stock'));
    const stockCard = await screen.findByTestId('stock-kline-card');
    await within(stockCard).findByTestId('chip-boll');
    let boll = within(screen.getByTestId('stock-kline-card')).getByTestId('chip-boll');
    if (boll.getAttribute('data-on') !== 'true') {
      fireEvent.click(boll);
    }
    boll = within(screen.getByTestId('stock-kline-card')).getByTestId('chip-boll');
    expect(boll.getAttribute('data-on')).toBe('true');

    fireEvent.click(screen.getByTestId('kv-sector'));
    await screen.findByTestId('board-kline-card');
    expect(screen.queryByTestId('stock-kline-card')).toBeNull();
    fireEvent.click(screen.getByTestId('kv-stock'));
    await screen.findByTestId('stock-kline-card');
    await waitFor(() => {
      expect(
        within(screen.getByTestId('stock-kline-card')).getByTestId('chip-boll').getAttribute('data-on'),
      ).toBe('true');
    });
  });

  it('3. 无板块 layers（sector:false, stock:true）显示个股与可切换的参考行业卡', async () => {
    await renderAppReady(makeLayersProvider({ sector: false, stock: true }));
    expect(screen.queryByTestId('board-selection-card')).toBeNull();
    expect(screen.getByTestId('stock-selection-card')).toBeInTheDocument();
    expect(screen.queryByTestId('kline-view-bar')).toBeNull();
    await screen.findByTestId('stock-kline-card');
    expect(screen.queryByTestId('board-kline-card')).toBeNull();

    const btn = screen.getByTestId('btn-ref-sector');
    expect(screen.queryByTestId('ref-kline-card')).toBeNull();
    fireEvent.click(btn);
    const refCard = await screen.findByTestId('ref-kline-card');
    expect(refCard.textContent).toContain('参考');
    await waitFor(() => expect(refCard.textContent).toContain('881101'));
    fireEvent.click(screen.getByTestId('btn-ref-sector'));
    expect(screen.queryByTestId('ref-kline-card')).toBeNull();

    // 无 sectorCode 时按钮仍可用且展示带「参考」的说明空态，不发起空 code 请求
    cleanup();
    document.body.innerHTML = '';
    const noSec = makeLayersProvider({ sector: false, stock: true });
    for (const pos of noSec.tables.P1.positions) {
      for (const it of pos.items) delete it.sectorCode;
    }
    for (const tr of noSec.tables.P1.trades) delete tr.sectorCode;
    await renderAppReady(noSec);
    const btnNoSec = await screen.findByTestId('btn-ref-sector');
    fireEvent.click(btnNoSec);
    const refNoSec = await screen.findByTestId('ref-kline-card');
    expect(refNoSec.textContent).toContain('参考');
    expect(refNoSec.textContent).toContain('未提供所属行业映射');
    expect(noSec.klineCalls.every((c) => c.code !== '')).toBe(true);
  });

  it('4. 纯板块 layers（sector:true, stock:false）只渲染板块选择与板块 K 线', async () => {
    await renderAppReady(makeLayersProvider({ sector: true, stock: false }));
    expect(screen.getByTestId('board-selection-card')).toBeInTheDocument();
    expect(screen.queryByTestId('stock-selection-card')).toBeNull();
    expect(screen.queryByTestId('kline-view-bar')).toBeNull();
    await screen.findByTestId('board-kline-card');
    expect(screen.queryByTestId('stock-kline-card')).toBeNull();
    expect(screen.getByTestId('board-selection-card').textContent).toContain('白酒');
  });

  it('5. 双 false layers 显示数据说明与沪深300 参考卡、无空选择卡', async () => {
    await renderAppReady(makeLayersProvider({ sector: false, stock: false }));
    expect(screen.queryByTestId('board-selection-card')).toBeNull();
    expect(screen.queryByTestId('stock-selection-card')).toBeNull();
    const ref = await screen.findByTestId('ref-index-kline-card');
    expect(ref.textContent).toContain('市场参考');
    expect(ref.textContent).toContain('非持仓标的');
    expect(screen.getByTestId('selection-panel').textContent).toContain(
      '本报告仅提供净值/仓位数据，未提供持仓或成交明细',
    );
    expect(screen.getByTestId('selection-panel').textContent).toContain('当日事件');
    expect(screen.queryByTestId('kline-view-bar')).toBeNull();
  });

  it('5b. 纯板块切换为纯个股数据后 focusKind 校正，因子卡不再停留在旧板块', async () => {
    const boardProvider = makeLayersProvider({ sector: true, stock: false });
    const utils = await renderAppReady(boardProvider);
    await screen.findByTestId('board-kline-card');
    await waitFor(() => expect(screen.getByTestId('factor-card').textContent).toContain('881101'));

    const stockProvider = makeLayersProvider({ sector: false, stock: true });
    utils.rerender(<App provider={stockProvider} initialRunId="r1" />);
    await screen.findByTestId('stock-kline-card');
    await waitFor(() => {
      const text = screen.getByTestId('factor-card').textContent ?? '';
      expect(text).toContain('600519');
      expect(text).not.toContain('板块参考指标');
    });
  });

  it('6. 切日期焦点保持、当日未持仓提示与日期输入跳转', async () => {
    await renderAppReady(makeDefaultProvider());
    await waitFor(() =>
      expect(screen.getByTestId('stock-kline-card').textContent).toContain('600519'),
    );
    expect(screen.getByTestId('factor-card').textContent).toContain('11.1');
    expect(screen.queryByText('当日未持仓')).toBeNull();

    // 日期输入跳转到第 0 天与第 2 天之间验证输入跳转支持
    jumpToDateViaInput(DATES[2]);
    await waitFor(() => expect(screen.getByTestId('timeline-date').textContent).toBe(DATES[2]));
    await waitFor(() => expect(screen.getByTestId('factor-card').textContent).toContain('12.2'));
    expect(screen.queryByText('当日未持仓')).toBeNull();

    // 点击「后一天」多次跳到 A 已卖出之后（A 在 DATES[5] 快照已不在持仓）
    for (let i = 0; i < 4; i++) {
      fireEvent.click(screen.getByTestId('btn-next-day'));
    }
    await waitFor(() => expect(screen.getByTestId('timeline-date').textContent).toBe(DATES[6]));
    await waitFor(() => {
      expect(screen.getByTestId('stock-kline-card').textContent).toContain('600519');
    });
    expect(screen.getAllByText('当日未持仓').length).toBe(1);
    // 因子卡切为当日回退技术指标而非继续沿用持仓时旧自报因子
    expect(screen.getByTestId('factor-card').textContent).not.toContain('12.2');
    expect(screen.getByTestId('factor-card').textContent).toContain(
      '未提供策略自报因子，当前为按行情计算的通用技术指标参考值',
    );
  });

  it('7. 收益总览与成交明细弹层、看买点跳转并自动切回个股视图', async () => {
    await renderAppReady(makeDefaultProvider());
    fireEvent.click(screen.getByTestId('btn-overview'));
    const overview = await screen.findByTestId('overview-modal');
    expect(document.querySelector('.ant-modal')).not.toBeNull();
    expect(overview.textContent).toContain('方案对比');
    expect(overview.textContent).toContain('方案P1');
    expect(overview.textContent).toContain('主方案');
    expect(overview.textContent).toContain('全局备注');
    fireEvent.click(document.querySelector('.ant-modal-close') as HTMLElement);
    await expectOverlayClosed('overview-modal');

    // 先切到只看板块
    fireEvent.click(screen.getByTestId('kv-sector'));
    await screen.findByTestId('board-kline-card');
    expect(screen.queryByTestId('stock-kline-card')).toBeNull();

    fireEvent.click(screen.getByTestId('btn-trades'));
    const drawer = await screen.findByTestId('trades-drawer');
    expect(document.querySelector('.ant-drawer')).not.toBeNull();
    expect(drawer.textContent).toContain('持有中');

    // 找 600036（未平仓，看卖点禁用）那一行
    await waitFor(() => expect(drawer.textContent).toContain('600036'));
    const rows = Array.from(drawer.querySelectorAll('tr'));
    const row600036 = rows.find((r) => r.textContent?.includes('600036'))!;
    expect(row600036).toBeTruthy();
    const sellBtn = within(row600036 as HTMLElement).getByRole('button', { name: '看卖点' });
    expect(sellBtn).toBeDisabled();

    const row600519 = rows.find((r) => r.textContent?.includes('600519'))!;
    const buyBtn = within(row600519 as HTMLElement).getByRole('button', { name: '看买点' });
    fireEvent.click(buyBtn);

    await expectOverlayClosed('trades-drawer');
    await waitFor(() => expect(screen.getByTestId('timeline-date').textContent).toBe(DATES[0]));
    await waitFor(() =>
      expect(screen.getByTestId('stock-kline-card').textContent).toContain('600519'),
    );
    expect(screen.queryByTestId('board-kline-card')).toBeNull();

    // 再测未持仓当前日的 600036 买点跳转：先切只看板块再点它的看买点
    fireEvent.click(screen.getByTestId('kv-sector'));
    await screen.findByTestId('board-kline-card');
    fireEvent.click(screen.getByTestId('btn-trades'));
    await screen.findByTestId('trades-drawer');
    await waitFor(() => expect(screen.getByTestId('trades-drawer').textContent).toContain('600036'));
    const r2 = Array.from(screen.getByTestId('trades-drawer').querySelectorAll('tr')).find(
      (r) => r.textContent?.includes('600036') && r.textContent?.includes('看买点'),
    )!;
    fireEvent.click(within(r2).getByRole('button', { name: '看买点' }));
    await expectOverlayClosed('trades-drawer');
    await waitFor(() => expect(screen.getByTestId('timeline-date').textContent).toBe(DATES[3]));
    await waitFor(() =>
      expect(screen.getByTestId('stock-kline-card').textContent).toContain('600036'),
    );
    expect(screen.queryByTestId('board-kline-card')).toBeNull();

    // 数据源弹窗内容校验
    fireEvent.click(screen.getByTestId('btn-data-sources'));
    const dsModal = await screen.findByTestId('data-sources-modal');
    expect(dsModal.textContent).toContain('盲测截止');
    expect(dsModal.textContent).toContain('sqlite');
    fireEvent.click(document.querySelector('.ant-modal-close') as HTMLElement);
    await expectOverlayClosed('data-sources-modal');
  });

  it('7b. 焦点与非焦点持仓均通过批量收盘价显示具体浮盈百分比', async () => {
    const fake = makeDefaultProvider();
    fake.dailyCloseOverrides = { '600519': 1100, '600036': 33 };
    await renderAppReady(fake);
    await waitFor(() => {
      expect(fake.dailyCloseCalls.some((c) => c.date === DATES[0] && c.codes.includes('600519') && c.codes.includes('600036'))).toBe(true);
    });
    const card = screen.getByTestId('stock-selection-card');
    for (const code of ['600519', '600036']) {
      const row = card.querySelector(`[data-code="${code}"]`) as HTMLElement;
      expect(row).not.toBeNull();
      expect(within(row).getByText('+10.0%')).toBeInTheDocument();
      expect(row.textContent).not.toContain('--');
    }
  });

  it('7c. 成交抽屉支持代码搜索与年份筛选，表格行随条件减少', async () => {
    const fake = makeDefaultProvider();
    fake.tables.P1.trades[1] = { ...fake.tables.P1.trades[1], buyDate: '2022-12-29' };
    await renderAppReady(fake);
    fireEvent.click(screen.getByTestId('btn-trades'));
    const drawer = await screen.findByTestId('trades-drawer');

    const search = screen.getByPlaceholderText('搜索代码/名称/板块');
    fireEvent.change(search, { target: { value: '600036' } });
    await waitFor(() => {
      expect(drawer.textContent).toContain('600036');
      expect(drawer.textContent).not.toContain('600519');
    });

    fireEvent.change(search, { target: { value: '' } });
    const yearSelect = screen.getByTestId('trades-filter-year');
    fireEvent.mouseDown(yearSelect.querySelector('.ant-select-selector') ?? yearSelect);
    const option2022 = await waitFor(() => {
      const option = Array.from(document.querySelectorAll('.ant-select-item-option')).find((el) => el.textContent === '2022');
      expect(option).toBeTruthy();
      return option!;
    });
    fireEvent.click(option2022);
    await waitFor(() => {
      expect(drawer.textContent).toContain('600036');
      expect(drawer.textContent).not.toContain('600519');
    });
  });

  it('7d. 无 trades 时从买卖 events 生成调仓行，跳转当日关闭抽屉并切日期', async () => {
    const fake = makeDefaultProvider();
    fake.tables.P1.trades = [];
    fake.tables.P1.events = [
      { date: DATES[4], side: 'buy', code: '600036', msg: '事件建仓招商银行' },
    ];
    await renderAppReady(fake);
    fireEvent.click(screen.getByTestId('btn-trades'));
    const drawer = await screen.findByTestId('trades-drawer');
    expect(drawer.textContent).toContain(DATES[4]);
    expect(drawer.textContent).toContain('600036');
    fireEvent.click(within(drawer).getByRole('button', { name: '跳转当日' }));
    await expectOverlayClosed('trades-drawer');
    await waitFor(() => expect(screen.getByTestId('timeline-date').textContent).toBe(DATES[4]));
    await waitFor(() => expect(screen.getByTestId('stock-kline-card').textContent).toContain('600036'));
  });

  it('8. 弹窗打开期间全局快捷键与 K 线快捷键隔离，关闭后恢复', async () => {
    await renderAppReady(makeDefaultProvider());
    await waitFor(() =>
      expect(screen.getByTestId('stock-kline-card').textContent).toContain('600519'),
    );
    // 聚焦个股卡，确认无弹窗时 + 缩放有效
    fireEvent.click(screen.getByTestId('stock-kline-card'));
    const spanBefore = Number(screen.getByTestId('stock-kline-card').getAttribute('data-span'));
    fireEvent.keyDown(window, { key: '+' });
    const spanZoomed = Number(screen.getByTestId('stock-kline-card').getAttribute('data-span'));
    expect(spanZoomed).toBeLessThan(spanBefore);

    // 点击空白外部让卡片失焦，避免与弹窗判断混淆
    fireEvent.mouseDown(document.body);
    fireEvent.click(document.body);

    const dateBefore = screen.getByTestId('timeline-date').textContent;
    fireEvent.click(screen.getByTestId('btn-overview'));
    await screen.findByTestId('overview-modal');

    fireEvent.keyDown(document.body, { key: 'ArrowRight' });
    fireEvent.keyDown(document.body, { key: 'ArrowLeft' });
    fireEvent.keyDown(document.body, { key: 't' });
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    fireEvent.keyDown(document.body, { key: 'T' });

    expect(screen.getByTestId('timeline-date').textContent).toBe(dateBefore);
    expect(screen.getByTestId('timeline-panel')).toBeInTheDocument();
    expect(screen.getByTestId('stock-kline-card').getAttribute('data-span')).toBe(
      String(spanZoomed),
    );

    fireEvent.click(document.querySelector('.ant-modal-close') as HTMLElement);
    await expectOverlayClosed('overview-modal');

    // 弹窗关闭后方向键与 T 恢复生效
    fireEvent.keyDown(document.body, { key: 'ArrowRight' });
    await waitFor(() =>
      expect(screen.getByTestId('timeline-date').textContent).toBe(DATES[1]),
    );
    fireEvent.keyDown(document.body, { key: 't' });
    await waitFor(() => expect(screen.queryByTestId('timeline-panel')).toBeNull());
    fireEvent.keyDown(document.body, { key: 't' });
    await screen.findByTestId('timeline-panel');

    // 输入框聚焦时按 T / ArrowRight 不触发全局快捷键
    const input = screen.getByTestId('input-jump-date');
    fireEvent.keyDown(input, { key: 't' });
    fireEvent.keyDown(input, { key: 'ArrowRight' });
    expect(screen.getByTestId('timeline-date').textContent).toBe(DATES[1]);
    expect(screen.getByTestId('timeline-panel')).toBeInTheDocument();

    // Drawer 隔离验证
    fireEvent.click(screen.getByTestId('btn-trades'));
    await screen.findByTestId('trades-drawer');
    fireEvent.keyDown(document.body, { key: 'ArrowRight' });
    fireEvent.keyDown(document.body, { key: 't' });
    expect(screen.getByTestId('timeline-date').textContent).toBe(DATES[1]);
    expect(screen.getByTestId('timeline-panel')).toBeInTheDocument();
    fireEvent.click(document.querySelector('.ant-drawer-close') as HTMLElement);
    await expectOverlayClosed('trades-drawer');
  });

  it('9. 纯函数：computeAccountMetrics、computeFactorCardData 与快照边界', () => {
    const daily: DailyRow[] = [
      { date: '2023-01-02', equity: 100, cash: 40, posRatio: 0.6 },
      { date: '2023-01-03', equity: 120, cash: 60, posRatio: 0.5 },
      { date: '2023-01-04', equity: 90, cash: 45, posRatio: 0.5 },
      { date: '2023-01-05', equity: 110, cash: 55, posRatio: 0.5 },
    ];
    const m2 = computeAccountMetrics(daily, 2, 100);
    expect(m2.equity).toBe(90);
    expect(m2.cumReturn).toBeCloseTo(-0.1, 10);
    expect(m2.dayReturn).toBeCloseTo(90 / 120 - 1, 10);
    expect(m2.drawdown).toBeCloseTo(90 / 120 - 1, 10);
    expect(m2.drawdown).toBeLessThanOrEqual(0);
    expect(m2.posRatio).toBeCloseTo(0.5, 10);
    expect(m2.cashRatio).toBeCloseTo(0.5, 10);

    const m3 = computeAccountMetrics(daily, 3, 100);
    expect(m3.drawdown).toBeCloseTo(110 / 120 - 1, 10);
    expect(m3.drawdown).toBeLessThanOrEqual(0);
    expect(m3.cumReturn).toBeCloseTo(0.1, 10);

    // factors 优先于 fallback
    const item = {
      type: 'stock' as const,
      code: '600519',
      name: '贵州茅台',
      factors: { alpha: 1.25, label: '高景气' },
    };
    const withFactors = computeFactorCardData({
      item,
      candidate: { code: '600519', factors: { other: 99 } },
      barsAligned: makeKlinePayload('stock', '600519').bars,
      inspectIdx: 120,
      kind: 'stock',
    });
    expect(withFactors.isFallback).toBe(false);
    expect(withFactors.pairs).toEqual(
      expect.arrayContaining([
        { k: 'alpha', v: '1.25' },
        { k: 'label', v: '高景气' },
      ]),
    );
    expect(withFactors.pairs.some((p) => p.k === 'other')).toBe(false);

    // 不在持仓但在候选：用候选 factors
    const withCand = computeFactorCardData({
      item: undefined,
      candidate: { code: '601318', name: '中国平安', factors: { cscore: 88 } },
      barsAligned: makeKlinePayload('stock', '601318').bars,
      inspectIdx: 120,
      kind: 'stock',
    });
    expect(withCand.isFallback).toBe(false);
    expect(withCand.pairs.some((p) => p.k === 'cscore' && p.v === '88')).toBe(true);

    // 无 factors 回退通用指标；板块附排名
    const k = makeKlinePayload('board', '881101');
    const fb = computeFactorCardData({
      item: undefined,
      candidate: undefined,
      barsAligned: k.bars,
      inspectIdx: 120,
      kind: 'board',
      rank: 3,
    });
    expect(fb.isFallback).toBe(true);
    const ks = fb.pairs.map((p) => p.k).join(',');
    expect(ks).toContain('动量');
    expect(ks).toContain('RSI');
    expect(ks).toContain('乖离');
    expect(ks).toContain('量比');
    expect(ks).toContain('ATR');
    expect(ks).toContain('排名');
    for (const p of fb.pairs) {
      if (p.k !== '当日排名' || p.v !== '--') expect(p.v.length).toBeGreaterThan(0);
    }
    expect(fb.pairs.find((p) => p.k.includes('排名'))!.v).toContain('3');

    // inspectIdx < 0（早于上市首日）时数值为 '--'，绝不回退到末尾
    const beforeList = computeFactorCardData({
      item: undefined,
      candidate: undefined,
      barsAligned: k.bars,
      inspectIdx: -1,
      kind: 'board',
    });
    expect(beforeList.isFallback).toBe(true);
    for (const p of beforeList.pairs) expect(p.v).toBe('--');

    // positionsAtDate / candidatesAtDate 稀疏快照边界
    const snaps = [
      { date: '2023-01-10', items: [{ type: 'stock' as const, code: '600519' }] },
      { date: '2023-01-20', items: [{ type: 'stock' as const, code: '000001' }] },
    ];
    expect(positionsAtDate([], '2023-01-15')).toEqual([]);
    expect(positionsAtDate(snaps, '2023-01-09')).toEqual([]);
    expect(positionsAtDate(snaps, '2023-01-10')[0].code).toBe('600519');
    expect(positionsAtDate(snaps, '2023-01-19')[0].code).toBe('600519');
    expect(positionsAtDate(snaps, '2023-01-20')[0].code).toBe('000001');
    expect(positionsAtDate(snaps, '2023-02-01')[0].code).toBe('000001');

    const cands = [{ date: '2023-01-10', items: [{ code: '601318' }] }];
    expect(candidatesAtDate(cands, '2023-01-01')).toEqual([]);
    expect(candidatesAtDate(cands, '2023-01-11')[0].code).toBe('601318');

    // MarketPayload 按日期键合并非 null 字段并对齐 next.dates、partial 采用 next
    const prevM: MarketPayload = {
      dates: ['2023-01-02', '2023-01-03', '2023-01-04'],
      hs300Close: [4000, 3990, null],
      hs300Pct: [0.01, null, null],
      shIndexClose: [3200, 3210, null],
      shIndexPct: [0.01, 0.003, null],
      totalAmt: [9000, 9500, null],
      mainAmt: [3000, 3200, null],
      upCnt: [2000, 2200, null],
      downCnt: [2500, 2300, null],
      partial: true,
    };
    const nextM: MarketPayload = {
      dates: ['2023-01-02', '2023-01-03', '2023-01-04'],
      hs300Close: [4010, null, 4030],
      hs300Pct: [0.01, null, 0.005],
      shIndexClose: [3210, null, 3220],
      shIndexPct: [0.01, null, 0.003],
      totalAmt: [9100, null, 9800],
      mainAmt: [3050, null, 3300],
      upCnt: [2100, null, 2400],
      downCnt: [2400, null, 2100],
      partial: false,
    };
    const merged = mergeMarketPayload(prevM, nextM);
    expect(merged.partial).toBe(false);
    expect(merged.totalAmt).toEqual([9100, 9500, 9800]);
    expect(merged.hs300Close).toEqual([4010, 3990, 4030]);
  });

  it('10. planId 参数精确（非 fileKey）与多方案切换', async () => {
    const fake = makeDefaultProvider();
    await renderAppReady(fake);

    await waitFor(() => expect(fake.planDataCalls.length).toBeGreaterThanOrEqual(5));
    const initialKinds = fake.planDataCalls.slice(0, 5);
    expect(initialKinds.every((c) => c.planId === 'P1')).toBe(true);
    expect(fake.planDataCalls.every((c) => c.planId !== 'fkey_alpha' && c.planId !== 'fkey_main')).toBe(
      true,
    );
    expect(screen.getByTestId('stock-selection-card').textContent).toContain('600519');
    expect(screen.getByTestId('factor-card').textContent).toContain('11.1');

    // 先跳到第 3 天并切到只看板块，验证切方案保留日期、K 线显隐与焦点
    for (let i = 0; i < 3; i++) fireEvent.click(screen.getByTestId('btn-next-day'));
    await waitFor(() => expect(screen.getByTestId('timeline-date').textContent).toBe(DATES[3]));
    fireEvent.click(screen.getByTestId('kv-sector'));
    await screen.findByTestId('board-kline-card');

    const sel = screen.getByTestId('plan-select');
    expect(sel.classList.contains('ant-select')).toBe(true);
    fireEvent.mouseDown(sel);
    await waitFor(() => {
      const opts = Array.from(document.querySelectorAll('.ant-select-item-option'));
      expect(opts.some((o) => o.textContent?.includes('主方案'))).toBe(true);
    });
    const opt = Array.from(document.querySelectorAll('.ant-select-item-option')).find(
      (o) => o.textContent?.includes('主方案'),
    )!;
    fireEvent.click(opt);

    await waitFor(() => {
      const mainCalls = fake.planDataCalls.filter((c) => c.planId === 'main');
      expect(mainCalls.length).toBeGreaterThanOrEqual(5);
      const kinds = mainCalls.slice(-5).map((c) => c.kind).sort();
      expect(kinds).toEqual(['candidates', 'daily', 'events', 'positions', 'trades'].sort());
    });
    expect(screen.getByTestId('plan-select').textContent).toContain('主方案');
    await waitFor(() => {
      const card = screen.getByTestId('stock-selection-card');
      expect(card.textContent).toContain('000001');
      expect(card.textContent).toContain('平安银行');
      expect(card.textContent).not.toContain('600519');
    });
    // 日期与 K 线显隐在切方案后保持
    expect(screen.getByTestId('timeline-date').textContent).toBe(DATES[3]);
    expect(screen.getByTestId('kv-sector').getAttribute('data-on')).toBe('true');

    // 切回个股并点击 main 方案的持仓行后，因子卡显示 main 方案当日因子值
    fireEvent.click(screen.getByTestId('kv-stock'));
    const mainStockRow = await waitFor(() => {
      const row = screen.getByTestId('stock-selection-card').querySelector('[data-code="000001"]');
      expect(row).not.toBeNull();
      return row as HTMLElement;
    });
    fireEvent.click(mainStockRow);
    await waitFor(() => {
      const txt = screen.getByTestId('factor-card').textContent || '';
      expect(txt).toContain('77.7');
      expect(txt).toContain('000001');
    });
  });

  it('11. focusKind 与双图 K 线解耦：点板块只改板块焦点、点个股只改个股焦点', async () => {
    await renderAppReady(makeDefaultProvider());
    await waitFor(() =>
      expect(screen.getByTestId('stock-kline-card').textContent).toContain('600519'),
    );

    fireEvent.click(screen.getByTestId('kv-both'));
    await screen.findByTestId('stock-kline-card');
    await screen.findByTestId('board-kline-card');
    await waitFor(() =>
      expect(screen.getByTestId('board-kline-card').textContent).toContain('881101'),
    );

    const boardRow = screen.getByTestId('board-selection-card').querySelector('[data-code="881102"]');
    expect(boardRow).not.toBeNull();
    expect(document.querySelectorAll('[data-code="881102"]').length).toBe(1);
    fireEvent.click(boardRow!);

    await waitFor(() => {
      const f = screen.getByTestId('factor-card').textContent || '';
      expect(f).toContain('881102');
      expect(f).toContain('半导体');
    });
    // 个股卡仍绑定原 focusStockCode 600519，不被篡改
    expect(screen.getByTestId('stock-kline-card').textContent).toContain('600519');
    await waitFor(() =>
      expect(screen.getByTestId('board-kline-card').textContent).toContain('881102'),
    );

    // 再点击未持仓候选个股 601318（只出现在候选区，data-code 唯一）→ 个股卡更新、focusKind 回 stock
    const candRow = screen.getByTestId('stock-selection-card').querySelector('[data-code="601318"]');
    expect(candRow).not.toBeNull();
    fireEvent.click(candRow!);
    await waitFor(() => {
      const f = screen.getByTestId('factor-card').textContent || '';
      expect(f).toContain('601318');
      expect(f).toContain('91.5');
    });
    await waitFor(() =>
      expect(screen.getByTestId('stock-kline-card').textContent).toContain('601318'),
    );
  });

  it('12. 因子卡当日性：持仓 shares 不变但第 k 天 statusNote/factors 变化', async () => {
    const m = baseManifest({ sector: true, stock: true });
    const t = makeTwoLayerTable();
    // 构造第 0..10 天 A 始终持仓 shares=100，在第 4 天变化 statusNote 与 factors
    t.positions = [
      {
        date: DATES[0],
        items: [
          {
            type: 'stock',
            code: '600519',
            name: '贵州茅台',
            shares: 100,
            sectorCode: '881101',
            factors: { score: 55, trend: 1 },
            statusNote: '正常持有',
          },
        ],
      },
      {
        date: DATES[4],
        items: [
          {
            type: 'stock',
            code: '600519',
            name: '贵州茅台',
            shares: 100,
            sectorCode: '881101',
            factors: { score: 99, trend: 2 },
            statusNote: '明日拟卖',
          },
        ],
      },
    ];
    const fake = new FakeDataProvider(m, { P1: t, main: makeMainTable() });
    await renderAppReady(fake);

    // 跳到第 3 天（k-1）：旧因子 55、状态「正常持有」，不含 99/明日拟卖
    jumpToDateViaInput(DATES[3]);
    await waitFor(() => expect(screen.getByTestId('timeline-date').textContent).toBe(DATES[3]));
    await waitFor(() => {
      const txt = screen.getByTestId('factor-card').textContent || '';
      expect(txt).toContain('55');
      expect(txt).toContain('正常持有');
      expect(txt).not.toContain('99');
      expect(txt).not.toContain('明日拟卖');
    });

    // 前进 1 天到第 4 天：显示新因子 99 与新状态「明日拟卖」
    fireEvent.click(screen.getByTestId('btn-next-day'));
    await waitFor(() => expect(screen.getByTestId('timeline-date').textContent).toBe(DATES[4]));
    await waitFor(() => {
      const txt = screen.getByTestId('factor-card').textContent || '';
      expect(txt).toContain('99');
      expect(txt).toContain('明日拟卖');
      expect(txt).not.toContain('55');
      expect(txt).not.toContain('正常持有');
    });
  });

  it('13. 全局错误角标防白屏：window error 事件触发后角标出现且页面不崩', async () => {
    await renderAppReady(makeDefaultProvider());
    expect(screen.queryByTestId('error-badge')).toBeNull();

    act(() => {
      window.dispatchEvent(new ErrorEvent('error', { message: '测试运行异常', cancelable: true }));
    });

    await waitFor(() => {
      const badge = screen.getByTestId('error-badge');
      expect(badge.textContent).toContain('运行异常 (1)');
      expect(badge.textContent).toContain('测试运行异常');
    });
    expect(screen.getByTestId('selection-panel')).toBeInTheDocument();
    expect(screen.getByTestId('stock-kline-card')).toBeInTheDocument();
  });
});

describe('Final fix：账户指标与年度收益口径', () => {
  it('显式 dayReturn 优先于相邻 equity 推导，缺省时仍按 equity 推导', () => {
    const daily: DailyRow[] = [
      { date: '2023-01-02', equity: 100 },
      { date: '2023-01-03', equity: 120, dayReturn: 0.05 },
    ];
    expect(computeAccountMetrics(daily, 1, 100).dayReturn).toBe(0.05);
    expect(computeAccountMetrics([{ ...daily[0] }, { date: '2023-01-03', equity: 120 }], 1, 100).dayReturn).toBeCloseTo(0.2, 12);
    const missing = computeAccountMetrics([{ date: '2023-01-02', equity: null }], 0, 100);
    expect(missing.equity).toBeNull();
    expect(missing.cumReturn).toBeNull();
    expect(missing.drawdown).toBeNull();
  });

  it('跨年度收益用当年末除以上一年末，首年使用当年首个有效净值', async () => {
    const daily: DailyRow[] = [
      { date: '2022-12-30', equity: 100 },
      { date: '2023-01-02', equity: 110 },
      { date: '2023-01-03', equity: 121 },
    ];
    render(
      <OverviewModal
        open={true}
        manifest={baseManifest()}
        activePlanId="P1"
        daily={daily}
        onClose={() => {}}
      />,
    );
    const modal = await screen.findByTestId('overview-modal');
    expect(modal.textContent).toContain('+21.00%');
    expect(modal.textContent).toContain('首年以当年首个有效净值为基准');
  });
});

describe('RemoteDataProvider HTTP 契约', () => {
  it('按 runId/planId 拼接 URL、支持 location.search 的 run 与 /api/runs 回退、K 线 404/网络错误返回 missing', async () => {
    const origUrl = window.location.href;
    const calls: string[] = [];
    const fetchMock = vi.fn(async (url: string) => {
      calls.push(url);
      if (url === '/api/runs') {
        return { ok: true, status: 200, json: async () => ({ runs: [{ runId: 'auto-run-1' }] }) } as Response;
      }
      if (url.endsWith('/manifest')) {
        return { ok: true, status: 200, json: async () => baseManifest() } as Response;
      }
      if (url.includes('/data/')) {
        return { ok: true, status: 200, json: async () => [{ date: '2023-01-01' }] } as Response;
      }
      if (url.includes('/market?')) {
        return { ok: true, status: 200, json: async () => ({ dates: [], partial: true }) } as Response;
      }
      if (url.includes('/closes?')) {
        if (url.includes('000001')) {
          return { ok: false, status: 500, json: async () => ({ error: 'mock close failure' }) } as Response;
        }
        return { ok: true, status: 200, json: async () => ({ closes: { '600000': 12.34 } }) } as Response;
      }
      if (url.includes('/kline?')) {
        if (url.includes('missing-one')) {
          return {
            ok: false,
            status: 404,
            json: async () => ({ missing: true, reason: '本离线包未包含该标的行情' }),
          } as Response;
        }
        if (url.includes('net-fail')) {
          throw new TypeError('Failed to fetch');
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({ kind: 'stock', code: '600519', name: '茅台', dates: [], bars: [] }),
        } as Response;
      }
      throw new Error('unexpected url: ' + url);
    });
    vi.stubGlobal('fetch', fetchMock);

    try {
      window.history.replaceState(null, '', '/?run=r%20query');
      const pQuery = new RemoteDataProvider('', 'explicit-run');
      await pQuery.loadPlanData('daily', 'P1');
      await pQuery.loadMarket('P1', '2023-01-05');
      await pQuery.loadMarket('P1');
      await expect(pQuery.loadDailyCloses(['600000'], '2023-01-05')).resolves.toEqual({ '600000': 12.34 });
      await expect(pQuery.loadDailyCloses(['000001'], '2023-01-05')).resolves.toEqual({});
      const miss = await pQuery.loadKline('stock', 'missing-one');
      expect(miss).toEqual({ missing: true, reason: '本离线包未包含该标的行情' });
      const netFail = await pQuery.loadKline('stock', 'net-fail');
      expect('missing' in netFail && netFail.missing).toBe(true);
      expect('reason' in netFail && netFail.reason).toContain('行情加载失败');

      expect(calls[0]).toBe('/api/runs/explicit-run/data/daily/P1');
      expect(calls[1]).toBe('/api/runs/explicit-run/market?planId=P1&date=2023-01-05');
      expect(calls[2]).toBe('/api/runs/explicit-run/market?planId=P1');
      expect(calls[3]).toBe('/api/runs/explicit-run/closes?date=2023-01-05&codes=600000');
      expect(calls[4]).toBe('/api/runs/explicit-run/closes?date=2023-01-05&codes=000001');
      expect(calls.some((u) => u === '/api/runs')).toBe(false);

      // 未传 runId：优先 location.search 的 run
      calls.length = 0;
      const pSearch = new RemoteDataProvider('http://127.0.0.1:9999');
      await pSearch.loadManifest();
      expect(calls[0]).toBe('http://127.0.0.1:9999/api/runs/r%20query/manifest');

      // 无 search：回退 /api/runs 且并发去重
      window.history.replaceState(null, '', '/');
      calls.length = 0;
      const pAuto = new RemoteDataProvider();
      const [m1, m2] = await Promise.all([pAuto.loadManifest(), pAuto.loadPlanData('trades', 'main')]);
      expect(m1.title).toBe('演示回测报告');
      expect(m2.length).toBe(1);
      expect(calls.filter((u) => u === '/api/runs').length).toBe(1);
      expect(calls).toContain('/api/runs/auto-run-1/manifest');
      expect(calls).toContain('/api/runs/auto-run-1/data/trades/main');
    } finally {
      window.history.replaceState(null, '', origUrl);
    }
  });
});
