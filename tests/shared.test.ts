import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import { resolvePaths, resolveDistFile } from '../src/shared/paths';
import {
  normalizeDate,
  normalizeCode6,
  isBoardCode,
  indexAtOrBefore,
  alignSeriesByDate,
} from '../src/shared/dateCode';
import { computeQfqSeries } from '../src/shared/qfq';
import type {
  AssetKind,
  KlineKind,
  Role,
  SourceSpec,
  DataSourcesMap,
  MetricItem,
  PlanMeta,
  Manifest,
  DailyRow,
  FactorMap,
  PositionItem,
  PositionSnapshot,
  CandidateItem,
  CandidateSnapshot,
  EventSide,
  ReplayEvent,
  Trade,
  KBar,
  KlinePayload,
  MarketDailyRow,
  MarketPayload,
} from '../src/shared/types';

it('resolvePaths respects BACK_RENDER_HOME and defaults', () => {
  const p = resolvePaths({ BACK_RENDER_HOME: '/tmp/brh' } as any);
  expect(p.runsDir).toBe('/tmp/brh/runs');
  expect(p.cacheDir).toBe('/tmp/brh/cache');
  expect(p.configFile).toBe('/tmp/brh/config.json');
});
it('normalizeCode6 preserves leading zeros and normalizeDate handles timestamps', () => {
  expect(normalizeCode6(1)).toBe('000001');
  expect(normalizeCode6('sz.000001')).toBe('000001');
  expect(normalizeCode6('600000.SH')).toBe('600000');
  expect(normalizeDate('2023-01-05 00:00:00')).toBe('2023-01-05');
  expect(normalizeDate('20230105')).toBe('2023-01-05');
});
it('indexAtOrBefore never falls back to last bar on suspension or pre-listing', () => {
  const ds = ['2023-01-03', '2023-01-04', '2023-01-06'];
  expect(indexAtOrBefore(ds, '2023-01-04')).toBe(1);
  expect(indexAtOrBefore(ds, '2023-01-05')).toBe(1); // 停牌日回退 01-04，绝不返回 2
  expect(indexAtOrBefore(ds, '2023-01-01')).toBe(-1);  // 上市前返回 -1
  expect(alignSeriesByDate(['2023-01-04', '2023-01-05'], ['2023-01-05'], [9])).toEqual([null, 9]);
});
it('computeQfqSeries gives true ex-dividend return (+5.56%) not inverted crash', () => {
  const bars = [
    { date: '2023-07-20', open: 9.8, high: 10.2, low: 9.7, close: 10, volume: 1000, amount: 1e7, preclose: 9.9 },
    { date: '2023-07-21', open: 9.1, high: 9.6, low: 9.0, close: 9.5, volume: 2000, amount: 1.9e7, preclose: 9 },
  ];
  const { factorNorm, qfqBars } = computeQfqSeries(bars);
  expect(factorNorm[0]).toBeCloseTo(0.9, 8);
  expect(factorNorm[1]).toBeCloseTo(1, 8);
  expect(qfqBars[0].close!).toBeCloseTo(9.0, 8);
  expect(qfqBars[1].close!).toBeCloseTo(9.5, 8);
  expect(qfqBars[1].close! / qfqBars[0].close! - 1).toBeCloseTo(9.5 / 9 - 1, 8);
  expect(qfqBars[0].volume).toBeCloseTo(1000 / 0.9, 4);
  expect(qfqBars[0].preclose!).toBeCloseTo(9.9 * 0.9, 10);
  expect(qfqBars[1].preclose!).toBeCloseTo(qfqBars[0].close!, 10); // 恒等：除息日 qfqPreclose == 前一日 qfqClose
  const rawAmp0 = (bars[0].high - bars[0].low) / bars[0].preclose;
  const qfqAmp0 = (qfqBars[0].high! - qfqBars[0].low!) / qfqBars[0].preclose!;
  expect(qfqAmp0).toBeCloseTo(rawAmp0, 10); // 前复权下振幅不失真
});

describe('resolvePaths / resolveDistFile', () => {
  it('resolvePaths fills all fields with BACK_RENDER_HOME', () => {
    const p = resolvePaths({ BACK_RENDER_HOME: '/tmp/brh' } as NodeJS.ProcessEnv);
    expect(p).toEqual({
      home: '/tmp/brh',
      runsDir: '/tmp/brh/runs',
      cacheDir: '/tmp/brh/cache',
      configDir: '/tmp/brh',
      configFile: '/tmp/brh/config.json',
      runsIndexFile: '/tmp/brh/cache/runs-index.json',
      marketCacheFile: '/tmp/brh/cache/market_cache.sqlite',
      serverJson: '/tmp/brh/cache/server.json',
      serverLog: '/tmp/brh/cache/server.log',
    });
  });

  it('resolvePaths falls back to spec defaults when BACK_RENDER_HOME unset (pure computation, no disk access)', () => {
    const h = os.homedir();
    const p = resolvePaths({} as NodeJS.ProcessEnv);
    expect(p.runsDir).toBe(path.join(h, '.back-render', 'runs'));
    expect(p.cacheDir).toBe(path.join(h, '.cache', 'back-render'));
    expect(p.configDir).toBe(path.join(h, '.config', 'back-render'));
    expect(p.configFile).toBe(path.join(h, '.config', 'back-render', 'config.json'));
    expect(p.home).toBe(path.join(h, '.back-render'));
    expect(p.runsIndexFile).toBe(path.join(h, '.cache', 'back-render', 'runs-index.json'));
    expect(p.marketCacheFile).toBe(path.join(h, '.cache', 'back-render', 'market_cache.sqlite'));
    expect(p.serverJson).toBe(path.join(h, '.cache', 'back-render', 'server.json'));
    expect(p.serverLog).toBe(path.join(h, '.cache', 'back-render', 'server.log'));
  });

  it('resolveDistFile searches upward from cwd and throws Chinese error when missing', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'br-paths-'));
    const cwd0 = process.cwd();
    try {
      fs.writeFileSync(path.join(tmp, 'package.json'), '{}');
      fs.mkdirSync(path.join(tmp, 'dist'), { recursive: true });
      fs.writeFileSync(path.join(tmp, 'dist', 'probe.js'), '');
      const nested = path.join(tmp, 'a', 'b');
      fs.mkdirSync(nested, { recursive: true });
      process.chdir(nested);
      const found = resolveDistFile('probe.js');
      expect(fs.realpathSync(found)).toBe(fs.realpathSync(path.join(tmp, 'dist', 'probe.js')));
      expect(path.isAbsolute(found)).toBe(true);

      const missingRel = 'definitely-missing-task1-probe.js';
      expect(() => resolveDistFile(missingRel)).toThrow(
        `未找到构建产物 dist/${missingRel}，请先运行 pnpm build`,
      );
    } finally {
      process.chdir(cwd0);
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('normalizeDate / normalizeCode6 / isBoardCode', () => {
  it('normalizeDate handles separators, ISO strings, Date, numbers and rejects invalid dates', () => {
    expect(normalizeDate('2023/01/05')).toBe('2023-01-05');
    expect(normalizeDate('2023-01-05 12:34:56')).toBe('2023-01-05');
    expect(normalizeDate('2023-01-05T00:00:00.000Z')).toBe('2023-01-05');
    expect(normalizeDate(new Date(Date.UTC(2023, 0, 5)))).toBe('2023-01-05');
    expect(normalizeDate(20230105)).toBe('2023-01-05');
    expect(normalizeDate(' 2023-1-5 ')).toBe('2023-01-05');
    for (const bad of [null, undefined, '', 'abc', '2023-02-30', '2023-13-01', '2023-00-10', NaN, new Date('invalid')]) {
      expect(normalizeDate(bad)).toBeNull();
    }
  });

  it('normalizeCode6 extracts digits and pads, isBoardCode checks 881/885 prefix', () => {
    expect(normalizeCode6('000001')).toBe('000001');
    expect(normalizeCode6('1')).toBe('000001');
    expect(normalizeCode6(600000)).toBe('600000');
    expect(normalizeCode6('881101')).toBe('881101');
    expect(normalizeCode6('sh.600519')).toBe('600519');
    expect(isBoardCode('881101')).toBe(true);
    expect(isBoardCode('885999')).toBe(true);
    expect(isBoardCode('600000')).toBe(false);
    expect(isBoardCode('000001')).toBe(false);
    expect(isBoardCode('88110')).toBe(false);
    expect(isBoardCode('1881101')).toBe(false);
  });
});

describe('indexAtOrBefore / alignSeriesByDate edge cases', () => {
  it('indexAtOrBefore binary search edge cases', () => {
    expect(indexAtOrBefore([], '2023-01-01')).toBe(-1);
    expect(indexAtOrBefore(['2023-01-05'], '2023-01-04')).toBe(-1);
    expect(indexAtOrBefore(['2023-01-05'], '2023-01-05')).toBe(0);
    expect(indexAtOrBefore(['2023-01-05'], '2023-01-06')).toBe(0);
    const ds = ['2023-01-03', '2023-01-04', '2023-01-06'];
    expect(indexAtOrBefore(ds, '2023-01-03')).toBe(0);
    expect(indexAtOrBefore(ds, '2023-01-07')).toBe(2);
  });

  it('alignSeriesByDate keeps 0 values and fills missing with null', () => {
    expect(alignSeriesByDate(['a', 'b', 'c'], ['b', 'a'], [0, 5])).toEqual([5, 0, null]);
    expect(alignSeriesByDate([], ['a'], [1])).toEqual([]);
    expect(alignSeriesByDate(['x'], [], [])).toEqual([null]);
  });
});

describe('computeQfqSeries edge cases', () => {
  it('handles suspension null-close rows without breaking factor chain and does not mutate input', () => {
    const bars: KBar[] = [
      { date: '2023-07-20', open: 9.8, high: 10.2, low: 9.7, close: 10, volume: 1000, amount: 1e7, turn: 1.5, preclose: 9.9 },
      { date: '2023-07-21', open: null, high: null, low: null, close: null, volume: null, amount: null, preclose: null },
      { date: '2023-07-24', open: 9.1, high: 9.6, low: 9.0, close: 9.5, volume: 2000, amount: 1.9e7, turn: 2.5, preclose: 9 },
    ];
    const snapshot = JSON.parse(JSON.stringify(bars));
    const { factorNorm, qfqBars } = computeQfqSeries(bars);
    expect(factorNorm).toHaveLength(3);
    expect(qfqBars).toHaveLength(3);
    expect(factorNorm[0]).toBeCloseTo(0.9, 10);
    expect(factorNorm[1]).toBeCloseTo(0.9, 10); // 停牌行 ratio 沿用前值
    expect(factorNorm[2]).toBeCloseTo(1, 10);
    expect(qfqBars[1].open).toBeNull();
    expect(qfqBars[1].high).toBeNull();
    expect(qfqBars[1].low).toBeNull();
    expect(qfqBars[1].close).toBeNull();
    expect(qfqBars[1].preclose).toBeNull();
    expect(qfqBars[1].volume ?? null).toBeNull();
    expect(qfqBars[2].preclose!).toBeCloseTo(qfqBars[0].close!, 10);
    expect(qfqBars[0].amount).toBe(1e7);
    expect(qfqBars[0].turn).toBe(1.5);
    expect(qfqBars[2].amount).toBe(1.9e7);
    expect(bars).toEqual(snapshot); // 纯函数不修改入参
  });

  it('handles empty array and all-null close series with ratioLast = 1', () => {
    expect(computeQfqSeries([])).toEqual({ factorNorm: [], qfqBars: [] });
    const nullBars: KBar[] = [
      { date: '2023-07-20', open: null, high: null, low: null, close: null, volume: null, preclose: null },
      { date: '2023-07-21', open: null, high: null, low: null, close: null, preclose: 9 },
    ];
    const { factorNorm, qfqBars } = computeQfqSeries(nullBars);
    expect(factorNorm).toEqual([1, 1]);
    expect(qfqBars.map((b) => b.close)).toEqual([null, null]);
    expect(qfqBars.map((b) => b.preclose)).toEqual([null, null]);
    expect(qfqBars.map((b) => b.date)).toEqual(['2023-07-20', '2023-07-21']);
  });
});

describe('shared types contract smoke', () => {
  it('all 21 exported types are usable with spec fields', () => {
    const ak: AssetKind = 'stock';
    const kk: KlineKind = 'board';
    const role: Role = 'stocks';
    const ss: SourceSpec = { type: 'baostock-sqlite', path: '/tmp/a.db' };
    const ds: DataSourcesMap = { stocks: ss };
    const metric: MetricItem = { label: '年化', value: '+10%', tone: 'up' };
    const plan: PlanMeta = { id: 'main', label: '主方案', fileKey: 'main', metrics: [metric] };
    const manifest: Manifest = {
      schemaVersion: 1,
      generator: 'back-render',
      normalized: true,
      title: '策略复盘',
      initCash: 1000000,
      defaultPlan: 'main',
      plans: [plan],
      dataEndDate: '2023-12-29',
      startDate: '2023-01-03',
      endDate: '2023-12-29',
      dataSources: ds,
      badges: ['T+1'],
      klineIndex: {
        [`${kk}:881101`]: {
          name: '种植业与林业',
          startDate: '2023-01-03',
          endDate: '2023-12-29',
          file: 'data/kline/board_881101.js',
        },
      },
    };
    const daily: DailyRow = { date: '2023-01-03', equity: 1000000, cash: 500000, posRatio: 0.5 };
    const factors: FactorMap = { 强度: 99, 标签: '强', 缺失: null };
    const item: PositionItem = { type: ak, code: '600000', factors, costPrice: 10 };
    const posSnap: PositionSnapshot = { date: daily.date, items: [item] };
    const cand: CandidateItem = { code: '881101', type: 'board', score: 1.2, rank: 1, factors };
    const candSnap: CandidateSnapshot = { date: daily.date, items: [cand] };
    const side: EventSide = 'dividend';
    const ev: ReplayEvent = { date: daily.date, side, msg: '除息', code: '600000' };
    const trade: Trade = { code: '600000', buyDate: '2023-01-03', sellDate: null, divCash: null, exitReason: null };
    const kbar: KBar = { date: daily.date, open: 10, high: 11, low: 9, close: 10.5, volume: 100, amount: 1000, preclose: 9.9 };
    const kp: KlinePayload = {
      kind: kk,
      code: '881101',
      name: '板块',
      dates: [daily.date],
      bars: [kbar],
      extra: { score: [1.2], rank: [1] },
    };
    const mdr: MarketDailyRow = { date: daily.date, totalAmt: 9.8e11, mainAmt: 6.1e11, upCnt: 2500, downCnt: 2100, flatCnt: 200 };
    const mp: MarketPayload = {
      dates: [daily.date],
      hs300Close: [4000],
      hs300Pct: [0.01],
      shIndexClose: [3000],
      shIndexPct: [0.01],
      totalAmt: [9800],
      mainAmt: [6100],
      upCnt: [2500],
      downCnt: [2100],
      partial: false,
    };
    expect([
      manifest.schemaVersion,
      posSnap.items.length,
      candSnap.items[0].code,
      trade.exitReason,
      ev.msg,
      kp.bars[0].date === kp.dates[0],
      mdr.totalAmt,
      mp.totalAmt[0],
    ]).toEqual([1, 1, '881101', null, '除息', true, 9.8e11, 9800]);
  });
});
