import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { KBar, KlinePayload, Manifest } from '../src/shared/types';
import type {
  BoardsDriver,
  IndicesDriver,
  ResolvedDrivers,
  StocksDriver,
} from '../src/datasources/types';
import {
  collectStockNames,
  loadKlinePayload,
  type KlineContext,
} from '../src/datasources/kline';
import { BaostockDriver } from '../src/datasources/baostock';

const tmpDirs: string[] = [];
const closers: (() => void)[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  while (closers.length > 0) {
    try {
      closers.pop()!();
    } catch {
      // 忽略关闭异常
    }
  }
  while (tmpDirs.length > 0) {
    fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
  }
});

function makeTmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'br-stock-name-'));
  tmpDirs.push(dir);
  return dir;
}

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
  getBoardKline?: BoardsDriver['getBoardKline'];
  lookupStockName?: StocksDriver['lookupStockName'];
}): ResolvedDrivers {
  const stocks: StocksDriver = {
    type: 'baostock-sqlite',
    sourceKey: 'stock-name-mock',
    getStockKline: vi.fn(overrides?.getStockKline ?? (async () => [bar('2023-02-01', 10)])),
    getMarketDailyOne: vi.fn(async () => null),
    getMarketDailyRange: vi.fn(async () => []),
    isFastFullRange: () => false,
  };
  if (overrides && 'lookupStockName' in overrides && overrides.lookupStockName) {
    stocks.lookupStockName = overrides.lookupStockName;
  }
  const indices: IndicesDriver = {
    type: 'baostock-sqlite',
    getIndexKline: vi.fn(async () => []),
  };
  const boards: BoardsDriver = {
    type: 'ths-sqlite',
    getBoardKline: vi.fn(overrides?.getBoardKline ?? (async () => ({ name: '驱动半导体', bars: [bar('2023-02-01', 100)] }))),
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
  expect('missing' in p).toBe(false);
  return p as KlinePayload;
}

describe('collectStockNames 从方案四类数据收集个股中文名', () => {
  it('兼容扁平成交/事件与快照持仓/候选，跳过板块与名字等于代码的脏项', () => {
    const trades: unknown[] = [
      { code: '600519', buyDate: '2023-02-01' }, // 无 name
      { code: '000001', name: '平安银行', buyDate: '2023-02-01' },
    ];
    const positions: unknown[] = [
      {
        date: '2023-02-01',
        items: [
          { type: 'stock', code: '600000', name: '浦发银行' },
          { type: 'board', code: '881101', name: '种植业与林业' },
          { type: 'stock', code: '600111', name: '600111' }, // name 等于代码，非有效中文名
        ],
      },
    ];
    const candidates: unknown[] = [
      { date: '2023-02-01', items: [{ type: 'stock', code: 'sh.600519', name: '后出现的名字不应覆盖先到' }] },
    ];
    const events: unknown[] = [
      { date: '2023-02-01', side: 'buy', type: 'stock', code: '000858', name: '五粮液' },
    ];

    const out = collectStockNames([trades, positions, candidates, events]);
    expect(out['600000']).toBe('浦发银行');
    expect(out['000001']).toBe('平安银行');
    expect(out['000858']).toBe('五粮液');
    expect(out['600519']).toBe('后出现的名字不应覆盖先到'); // trades 无 name 时由后续来源补齐，先到先得
    expect('881101' in out).toBe(false);
    expect('600111' in out).toBe(false);

    // trades 在前且有中文名时不被后出现的快照名覆盖
    const firstWins = collectStockNames([
      [{ code: '600519', name: '贵州茅台' }],
      [{ date: '2023-02-01', items: [{ code: '600519', name: '另一个名字' }] }],
    ]);
    expect(firstWins['600519']).toBe('贵州茅台');
  });
});

describe('loadKlinePayload 个股名称优先级与向后兼容', () => {
  it('优先用 stockNames，未命中时回退 drivers.stocks.lookupStockName，支持 sh. 前缀规范化', async () => {
    const runDir = makeTmpDir();
    const drivers = makeDrivers({ lookupStockName: vi.fn(() => '库内兜底名') });
    const ctx: KlineContext = {
      manifest: makeManifest(),
      runDir,
      drivers,
      stockNames: { '600519': '回测里的茅台' },
    };

    const a = expectPayload(await loadKlinePayload('stock', '600519', ctx));
    expect(a.name).toBe('回测里的茅台');

    // stockNames 未命中该 code 时走 stock_basic 兜底
    const b = expectPayload(await loadKlinePayload('stock', '000001', ctx));
    expect(b.name).toBe('库内兜底名');

    // stockNames 支持规范化后的 6 位代码匹配带 sh. 前缀的查询 code
    const c = expectPayload(
      await loadKlinePayload('stock', 'sh.600519', {
        ...ctx,
        stockNames: { '600519': '茅台规范名' },
      }),
    );
    expect(c.code).toBe('sh.600519');
    expect(c.name).toBe('茅台规范名');
  });

  it('override 文件 parsed.name 最优先，为空字符串时回退 stockNames 而非代码', async () => {
    const runDir = makeTmpDir();
    fs.mkdirSync(path.join(runDir, 'klines'), { recursive: true });
    const file = path.join(runDir, 'klines', 'stock_600000.json');
    fs.writeFileSync(
      file,
      JSON.stringify({ kind: 'stock', code: '600000', name: '覆盖浦发银行', bars: [bar('2023-02-01', 7)] }),
    );
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    void warnSpy;

    const getStockKline = vi.fn(async () => [bar('2023-02-01', 10)]);
    const drivers = makeDrivers({ getStockKline });
    const base: KlineContext = {
      manifest: makeManifest(),
      runDir,
      drivers,
      stockNames: { '600000': '浦发银行' },
    };
    const kd1 = expectPayload(await loadKlinePayload('stock', '600000', base));
    expect(kd1.name).toBe('覆盖浦发银行');
    expect(getStockKline).not.toHaveBeenCalled();

    fs.writeFileSync(
      file,
      JSON.stringify({ kind: 'stock', code: '600000', name: '', bars: [bar('2023-02-01', 7)] }),
    );
    const kd2 = expectPayload(await loadKlinePayload('stock', '600000', base));
    expect(kd2.name).toBe('浦发银行');
  });

  it('不传 stockNames 且驱动无 lookupStockName 时保持原行为 name=code，board 不受影响', async () => {
    const runDir = makeTmpDir();
    const drivers = makeDrivers();
    expect(drivers.stocks.lookupStockName).toBeUndefined();
    const ctx: KlineContext = { manifest: makeManifest(), runDir, drivers };

    const ks = expectPayload(await loadKlinePayload('stock', 'sh.600000', ctx));
    expect(ks.name).toBe('sh.600000');

    const kb = expectPayload(
      await loadKlinePayload('board', '881121', {
        ...ctx,
        stockNames: { '881121': '不应覆盖板块名' },
      }),
    );
    expect(kb.name).toBe('驱动半导体');
  });
});

describe('BaostockDriver.lookupStockName 读取 stock_basic 且只取股票', () => {
  it('按 sh./sz. 前缀匹配 type=1 股票并排除指数，兼容带前缀入参，关闭后返回 undefined', () => {
    const dir = makeTmpDir();
    const dbPath = path.join(dir, 'mock-baostock.db');
    const w = new DatabaseSync(dbPath);
    w.exec(
      'CREATE TABLE stock_basic (code TEXT PRIMARY KEY, code_name TEXT, type INTEGER, status INTEGER)',
    );
    w.exec("INSERT INTO stock_basic VALUES ('sh.600519','贵州茅台',1,1),('sz.000001','平安银行',1,1),('sh.000300','沪深300指数',2,1)");
    w.close();

    const driver = new BaostockDriver(dbPath);
    closers.push(() => driver.close());
    expect(typeof driver.lookupStockName).toBe('function');
    expect(driver.lookupStockName!('600519')).toBe('贵州茅台');
    expect(driver.lookupStockName!('sh.600519')).toBe('贵州茅台');
    expect(driver.lookupStockName!('000001')).toBe('平安银行');
    expect(driver.lookupStockName!('000300')).toBeUndefined(); // 指数 type=2 排除
    expect(driver.lookupStockName!('999999')).toBeUndefined();

    driver.close();
    expect(driver.lookupStockName!('600519')).toBeUndefined();
  });

  it('外部 sqlite 缺少 stock_basic 表时静默返回 undefined 不抛错', () => {
    const dir = makeTmpDir();
    const dbPath = path.join(dir, 'no-basic.db');
    const w = new DatabaseSync(dbPath);
    w.exec('CREATE TABLE other_table (x INTEGER)');
    w.close();

    const driver = new BaostockDriver(dbPath);
    closers.push(() => driver.close());
    expect(driver.lookupStockName!('600519')).toBeUndefined();
  });
});
