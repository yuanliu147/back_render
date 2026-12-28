import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { KBar, KlinePayload, Manifest } from '../src/shared/types';
import { addDays, indexAtOrBefore } from '../src/shared/dateCode';
import type {
  BoardsDriver,
  IndicesDriver,
  ResolvedDrivers,
  StocksDriver,
} from '../src/datasources/types';
import { normalizePayload, writeNormalizedRun } from '../src/normalize/normalize';
import { loadKlinePayload, type KlineContext } from '../src/datasources/kline';
import {
  boardRankAlignedSeries,
  boardRanksForDate,
  scoreDateIndexAt,
  topBoardsAt,
} from '../src/shared/sectorScores';

const tmpDirs: string[] = [];

function makeTmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'br-kline-test-'));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  vi.restoreAllMocks();
  while (tmpDirs.length > 0) {
    fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
  }
});

function bar(date: string, close: number): KBar {
  return { date, open: close, high: close + 1, low: close - 1, close, preclose: close - 1, volume: 100, amount: 1000 };
}

function makeManifest(overrides: Partial<Manifest> = {}): Manifest {
  return {
    schemaVersion: 1,
    generator: 'back-render',
    normalized: true,
    title: '测试',
    initCash: 1000000,
    defaultPlan: 'main',
    plans: [{ id: 'main', label: '主策略', fileKey: 'main' }],
    startDate: '2023-02-01',
    endDate: '2023-02-10',
    dataEndDate: '2023-02-10',
    ...overrides,
  };
}

function makeDrivers(overrides?: {
  getStockKline?: StocksDriver['getStockKline'];
  getIndexKline?: IndicesDriver['getIndexKline'];
  getBoardKline?: BoardsDriver['getBoardKline'];
}): ResolvedDrivers {
  const stocks: StocksDriver = {
    type: 'baostock-sqlite',
    sourceKey: 'kline-mock',
    getStockKline: vi.fn(overrides?.getStockKline ?? (async () => [])),
    getMarketDailyOne: vi.fn(async () => null),
    getMarketDailyRange: vi.fn(async () => []),
    isFastFullRange: () => false,
  };
  const indices: IndicesDriver = {
    type: 'baostock-sqlite',
    getIndexKline: vi.fn(overrides?.getIndexKline ?? (async () => [])),
  };
  const boards: BoardsDriver = {
    type: 'ths-sqlite',
    getBoardKline: vi.fn(overrides?.getBoardKline ?? (async () => null)),
    lookupBoardMeta: () => null,
  };
  return {
    stocks,
    indices,
    boards,
    dataSources: {
      stocks: { type: 'baostock-sqlite', path: '/tmp/mock-s.db' },
      indices: { type: 'baostock-sqlite', path: '/tmp/mock-i.db' },
      boards: { type: 'ths-sqlite', path: '/tmp/mock-b.db' },
    },
    closeAll() {},
  };
}

function expectPayload(p: KlinePayload | { missing: true; reason: string }): KlinePayload {
  if ('missing' in p) throw new Error('期望返回 KlinePayload，实际 missing: ' + p.reason);
  return p;
}

describe('sectorScores 共享纯函数', () => {
  const scores: NonNullable<Manifest['sectorScores']> = {
    dates: ['2023-01-03', '2023-01-06'],
    codes: ['881001', '881002', '881003', '881004'],
    values: [
      [10, 40], // 01-03: 10; 01-06: 40
      [30, 20], // 01-03: 30; 01-06: 20
      [20, null], // 01-03: 20; 01-06: null
      [30, 50], // 01-03: 30（与 881002 同分，codes 顺序在后）; 01-06: 50
    ],
  };

  it('scoreDateIndexAt 用 indexAtOrBefore 找最近打分日，早于首日返回 -1', () => {
    expect(scoreDateIndexAt(scores, '2023-01-02')).toBe(-1);
    expect(scoreDateIndexAt(scores, '2023-01-03')).toBe(0);
    expect(scoreDateIndexAt(scores, '2023-01-05')).toBe(0);
    expect(scoreDateIndexAt(scores, '2023-01-06')).toBe(1);
    expect(scoreDateIndexAt(scores, '2023-01-20')).toBe(1);
  });

  it('topBoardsAt 错位日期取最近打分日 TopN（不串到未来打分日），同分按 codes 原顺序，rank 为全部非 null 中真实名次', () => {
    const top = topBoardsAt(scores, '2023-01-05', 2, (c) => '板块' + c);
    expect(top.map((t) => t.code)).toEqual(['881002', '881004']);
    expect(top.map((t) => t.score)).toEqual([30, 30]); // 30 来自 01-03，不是 01-06 的 40/50
    expect(top.map((t) => t.rank)).toEqual([1, 2]);
    expect(top[0].name).toBe('板块881002');

    // 默认 name 回退 code，且 rank 在传入更大 n 时保持 1..N
    const topAll = topBoardsAt(scores, '2023-01-06', 10);
    expect(topAll.map((t) => [t.code, t.name, t.score, t.rank])).toEqual([
      ['881004', '881004', 50, 1],
      ['881001', '881001', 40, 2],
      ['881002', '881002', 20, 3],
    ]);
    expect(topBoardsAt(scores, '2023-01-02', 3)).toEqual([]);
  });

  it('boardRanksForDate 覆盖全部非 null 板块并赋 1..N 名次，与 topBoardsAt 一致', () => {
    const m = boardRanksForDate(scores, '2023-01-03');
    expect(m.get('881002')).toBe(1);
    expect(m.get('881004')).toBe(2);
    expect(m.get('881003')).toBe(3);
    expect(m.get('881001')).toBe(4);
    expect(m.size).toBe(4);

    const m2 = boardRanksForDate(scores, '2023-01-05');
    expect(m2).toEqual(m);
    expect(boardRanksForDate(scores, '2023-01-01').size).toBe(0);

    const m3 = boardRanksForDate(scores, '2023-01-06');
    expect(m3.has('881003')).toBe(false); // 当日 null 不参与排名
    expect(m3.get('881004')).toBe(1);
  });

  it('boardRankAlignedSeries 按日期字符串对齐到目标日期，缺失日与非打分日为 null', () => {
    const target = ['2023-01-03', '2023-01-04', '2023-01-05', '2023-01-06'];
    expect(boardRankAlignedSeries(scores, '881004', target)).toEqual([2, null, null, 1]);
    expect(boardRankAlignedSeries(scores, '881003', target)).toEqual([3, null, null, null]);
    expect(boardRankAlignedSeries(scores, '999999', target)).toEqual([null, null, null, null]);
  });
});

describe('loadKlinePayload', () => {
  it('Review Focus #4：sectorScores.dates 与 K 线 dates 错位时 extra.score/extra.rank 按日期匹配对齐', async () => {
    // K 线 10 个交易日；scores.dates 少两天（8 个日期），且含 K 线首日之前的日期与不同于 K 线的日期
    const kDates = [
      '2023-01-09', '2023-01-10', '2023-01-11', '2023-01-12', '2023-01-13',
      '2023-01-16', '2023-01-17', '2023-01-18', '2023-01-19', '2023-01-20',
    ];
    const scoreDates = [
      '2023-01-06', // 比 K 线首日更早，K 线中不存在
      '2023-01-09', '2023-01-10', // 重合
      '2023-01-12', // 01-11 缺失（错位）
      '2023-01-16', '2023-01-18', '2023-01-19',
      '2023-01-21', // 周末日期，K 线中不存在（共 8 个日期，比 10 少两天）
    ];
    const codes = ['881001', '881002', '881003'];
    const values: (number | null)[][] = codes.map((_c, ci) =>
      scoreDates.map((_d, di) => (di === 3 && ci === 1 ? null : (ci + 1) * 100 + di)),
    );
    const scores: NonNullable<Manifest['sectorScores']> = { dates: scoreDates, codes, values };
    const manifest = makeManifest({
      startDate: '2023-01-09',
      endDate: '2023-01-20',
      dataEndDate: '2023-01-20',
      sectorScores: scores,
      sectorUniverse: [{ code: '881001', name: '半导体' }],
    });
    const bars = kDates.map((d, i) => bar(d, 10 + i));
    const getBoardKline = vi.fn(async () => ({ name: '半导体板块', bars }));
    const drivers = makeDrivers({ getBoardKline });
    const ctx: KlineContext = { manifest, runDir: makeTmpDir(), drivers };

    const kd = expectPayload(await loadKlinePayload('board', '881001', ctx));
    expect(getBoardKline).toHaveBeenCalledTimes(1);
    expect(kd.name).toBe('半导体板块');
    expect(kd.dates).toEqual(kDates);
    expect(kd.extra?.score?.length).toBe(kd.dates.length);
    expect(kd.extra?.rank?.length).toBe(kd.dates.length);
    expect(kd.bars.length).toBe(kd.dates.length);

    for (let i = 0; i < kd.dates.length; i++) {
      const si = scoreDates.indexOf(kd.dates[i]);
      if (si < 0) {
        expect(kd.extra!.score![i]).toBeNull();
        expect(kd.extra!.rank![i]).toBeNull();
      } else {
        expect(kd.extra!.score![i]).toBe(values[0][si]);
        // 当日全部非 null 板块中 rank 最高分为 1：codeIdx=0 在 ci=1 非 null 时值为 100+si 最小，名次为 3 或 2
        const expectedRank = values[1][si] != null ? 3 : 2;
        expect(kd.extra!.rank![i]).toBe(expectedRank);
      }
    }

    // 验证全市场最高分板块（881003）的 rank 最高分为 1
    const kd3 = expectPayload(await loadKlinePayload('board', '881003', ctx));
    const nonNullRanks = kd3.extra!.rank!.filter((v): v is number => v != null);
    expect(nonNullRanks.length).toBeGreaterThan(0);
    expect(Math.min(...nonNullRanks)).toBe(1);

    // 不在 sectorScores.codes 中的板块不挂 extra
    const kdOther = expectPayload(await loadKlinePayload('board', '889999', ctx));
    expect(kdOther.extra).toBeUndefined();
  });

  it('自带 K 线覆盖文件优先于驱动，剔除超期 bar 并写 warning 到 stderr，按日期升序对齐', async () => {
    const runDir = makeTmpDir();
    const dataEndDate = '2023-02-10';
    fs.mkdirSync(path.join(runDir, 'klines'), { recursive: true });
    const overrideBars = [
      bar('2023-02-03', 88),
      bar('2023-02-01', 66),
      bar('2023-02-02', 77),
      bar('2023-02-13', 12345), // 超过 dataEndDate，必须剔除
    ];
    fs.writeFileSync(
      path.join(runDir, 'klines', 'stock_600000.json'),
      JSON.stringify({ kind: 'stock', code: '600000', name: '覆盖浦发银行', bars: overrideBars }),
      'utf8',
    );
    const getStockKline = vi.fn(async () => [bar('2023-02-01', 1)]);
    const drivers = makeDrivers({ getStockKline });
    const stderrSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const manifest = makeManifest({ startDate: '2023-02-01', endDate: dataEndDate, dataEndDate });
    const kd = expectPayload(
      await loadKlinePayload('stock', '600000', { manifest, runDir, drivers }),
    );

    expect(getStockKline).not.toHaveBeenCalled();
    expect(kd.name).toBe('覆盖浦发银行');
    expect(kd.dates).toEqual(['2023-02-01', '2023-02-02', '2023-02-03']);
    expect(kd.bars.map((b) => b.close)).toEqual([66, 77, 88]);
    expect(kd.bars.length).toBe(kd.dates.length);
    expect(kd.bars.every((b, i) => b.date === kd.dates[i])).toBe(true);
    expect(kd.bars.every((b) => b.date <= dataEndDate)).toBe(true);
    const warned = warnSpy.mock.calls.length > 0 || stderrSpy.mock.calls.length > 0;
    expect(warned).toBe(true);
  });

  it('板块覆盖文件与 sectorScores 同时存在时也按覆盖 dates 对齐 extra', async () => {
    const runDir = makeTmpDir();
    const dataEndDate = '2023-02-10';
    fs.mkdirSync(path.join(runDir, 'klines'), { recursive: true });
    fs.writeFileSync(
      path.join(runDir, 'klines', 'board_881001.json'),
      JSON.stringify({
        kind: 'board',
        code: '881001',
        bars: [bar('2023-01-05', 5), bar('2023-01-03', 3), bar('2023-03-01', 99)],
      }),
      'utf8',
    );
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const scores: NonNullable<Manifest['sectorScores']> = {
      dates: ['2023-01-03', '2023-01-05'],
      codes: ['881001'],
      values: [[0.5, 0.9]],
    };
    const manifest = makeManifest({ dataEndDate, sectorScores: scores });
    const drivers = makeDrivers();
    const kd = expectPayload(await loadKlinePayload('board', '881001', { manifest, runDir, drivers }));
    expect(drivers.boards.getBoardKline).not.toHaveBeenCalled();
    expect(kd.dates).toEqual(['2023-01-03', '2023-01-05']);
    expect(kd.extra?.score).toEqual([0.5, 0.9]);
    expect(kd.extra?.rank).toEqual([1, 1]);
  });

  it('从磁盘重读 manifest 决定预热起点 addDays(startDate, -320)，indexAtOrBefore 停牌日回退前一交易日', async () => {
    const root = makeTmpDir();
    const runDir = path.join(root, 'run-real');
    const bundle = normalizePayload({
      title: '磁盘重读测试',
      daily: [
        { date: '2023-02-01', equity: 1000000 },
        { date: '2023-02-02', equity: 1010000 },
        { date: '2023-02-06', equity: 1020000 },
      ],
    });
    await writeNormalizedRun(bundle, runDir);
    const diskManifest = JSON.parse(
      fs.readFileSync(path.join(runDir, 'manifest.json'), 'utf8'),
    ) as Manifest;
    expect(diskManifest.startDate).toBeTruthy();

    const kBars = [
      bar('2023-01-03', 10),
      bar('2023-01-04', 11),
      // 2023-01-05 停牌无 bar
      bar('2023-01-06', 12),
      bar('2023-02-01', 13),
    ];
    const getStockKline = vi.fn(async () => kBars);
    const drivers = makeDrivers({ getStockKline });
    const kd = expectPayload(
      await loadKlinePayload('stock', '600000', { manifest: diskManifest, runDir, drivers }),
    );

    expect(getStockKline).toHaveBeenCalledTimes(1);
    const args = getStockKline.mock.calls[0] as unknown as [string, string, string, string];
    expect(args[0]).toBe('600000');
    expect(args[1]).toBe(addDays(diskManifest.startDate, -320));
    expect(args[2]).toBe(diskManifest.dataEndDate);
    expect(args[3]).toBe(diskManifest.dataEndDate);

    // 纯 UTC 日历日加减：与 Date.parse 毫秒差严格相差 320 个日历日
    // 注：brief 第 73 行规定的 UTC 公式 setUTCDate 计算 2023-01-10 - 320 天为 '2022-02-24'
    // （brief 第 93 行字面量 '2022-02-23' 为差一天的算术笔误，见任务报告说明）。
    expect(addDays('2023-01-10', -320)).toBe('2022-02-24');
    const diffDays =
      (Date.parse('2023-01-10T00:00:00Z') - Date.parse(addDays('2023-01-10', -320) + 'T00:00:00Z')) / 86400000;
    expect(diffDays).toBe(320);
    expect(addDays('2023-03-01', -1)).toBe('2023-02-28');

    // 停牌日 2023-01-05 回退到 2023-01-04（下标 1），绝不回退到数组末尾
    const idx = indexAtOrBefore(kd.dates, '2023-01-05');
    expect(idx).toBe(1);
    expect(kd.dates[idx]).toBe('2023-01-04');
    expect(idx).not.toBe(kd.dates.length - 1);
    expect(indexAtOrBefore(kd.dates, '2022-12-01')).toBe(-1);
  });

  it('index 驱动传原 code，stock/board 驱动传 normalizeCode6；name 优先级正确', async () => {
    const manifest = makeManifest({
      sectorUniverse: [{ code: '881121', name: '宇宙半导体' }],
    });
    const getStockKline = vi.fn(async () => [bar('2023-02-01', 10)]);
    const getIndexKline = vi.fn(async () => [bar('2023-02-01', 4000)]);
    const getBoardKline = vi
      .fn()
      .mockResolvedValueOnce({ name: '驱动半导体', bars: [bar('2023-02-01', 100)] })
      .mockResolvedValueOnce({ name: '', bars: [bar('2023-02-01', 101)] })
      .mockResolvedValueOnce({ name: '', bars: [bar('2023-02-01', 102)] });
    const drivers = makeDrivers({ getStockKline, getIndexKline, getBoardKline });
    const runDir = makeTmpDir();
    const ctx = { manifest, runDir, drivers };

    const ks = expectPayload(await loadKlinePayload('stock', 'sh.600000', ctx));
    expect(getStockKline).toHaveBeenCalledWith(
      '600000',
      addDays(manifest.startDate, -320),
      manifest.dataEndDate,
      manifest.dataEndDate,
    );
    expect(ks.code).toBe('sh.600000');
    expect(ks.name).toBe('sh.600000');

    const ki = expectPayload(await loadKlinePayload('index', 'sh.000300', ctx));
    expect(getIndexKline).toHaveBeenCalledWith(
      'sh.000300',
      addDays(manifest.startDate, -320),
      manifest.dataEndDate,
      manifest.dataEndDate,
    );
    expect(ki.code).toBe('sh.000300');

    const kb1 = expectPayload(await loadKlinePayload('board', '881121', ctx));
    expect(getBoardKline.mock.calls[0][0]).toBe('881121');
    expect(kb1.name).toBe('驱动半导体'); // 板块 getBoardKline name 优先于 sectorUniverse

    const kb2 = expectPayload(await loadKlinePayload('board', '881121', ctx));
    expect(kb2.name).toBe('宇宙半导体'); // 其次 sectorUniverse name

    const kb3 = expectPayload(await loadKlinePayload('board', '881999', ctx));
    expect(kb3.name).toBe('881999'); // 回退 code
  });

  it('查询为空数组或板块返回 null 时返回 { missing: true, reason } 含代码与数据源类型', async () => {
    const manifest = makeManifest();
    const runDir = makeTmpDir();
    const drivers = makeDrivers({
      getStockKline: async () => [],
      getBoardKline: async () => null,
    });
    const ctx = { manifest, runDir, drivers };

    const r1 = await loadKlinePayload('stock', '600000', ctx);
    expect(r1).toEqual({ missing: true, reason: '未找到 600000 在数据源 baostock-sqlite 的行情数据' });

    const r2 = await loadKlinePayload('board', '881121', ctx);
    expect(r2).toEqual({ missing: true, reason: '未找到 881121 在数据源 ths-sqlite 的行情数据' });
  });
});
