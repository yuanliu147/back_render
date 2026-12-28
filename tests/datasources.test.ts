process.removeAllListeners('warning');

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { resolvePaths, type ResolvedPaths } from '../src/shared/paths';
import type { DataSourcesMap, KBar, Manifest } from '../src/shared/types';
import { resolveDataSources } from '../src/datasources/config';
import { openDrivers, createStocksDriverBySpec, closeAllDrivers } from '../src/datasources/factory';
import { createDuckDbStocksDriver } from '../src/datasources/duckdb';
import { createThsBoardsDriver } from '../src/datasources/ths';
import type { BoardsDriver, ResolvedDrivers } from '../src/datasources/types';

const BAOSTOCK_DB = '/Users/admin/WorkSpace/baostock_data/data/baostock.db';
const THS_DB = '/Users/admin/WorkSpace/ths_data/同花顺K线数据.db';
const DUCKDB_PATH = '/Users/admin/Library/Application Support/hithink-finance/data/market.duckdb';

const HAS_BS = fs.existsSync(BAOSTOCK_DB);
const HAS_THS = fs.existsSync(THS_DB);
const duckPkg = '@duckdb/node-api';
const HAS_DUCK_PKG = await import(duckPkg).then(() => true).catch(() => false);
const HAS_DUCK = fs.existsSync(DUCKDB_PATH) && HAS_DUCK_PKG;

const itBs = HAS_BS ? it : it.skip;
const itThs = HAS_THS ? it : it.skip;
const itDuck = HAS_DUCK ? it : it.skip;
const itDuckPkg = HAS_DUCK_PKG ? it : it.skip;

function makeManifest(dataSources?: DataSourcesMap): Manifest {
  return {
    schemaVersion: 1,
    generator: 'back-render',
    normalized: true,
    title: 'datasources-test',
    initCash: 100000,
    defaultPlan: 'main',
    plans: [],
    dataEndDate: '2023-12-31',
    startDate: '2023-01-01',
    endDate: '2023-12-31',
    ...(dataSources ? { dataSources } : {}),
  };
}

function createMiniSourceDbs(dir: string): { stocksDb: string; boardsDb: string } {
  const stocksDb = path.join(dir, 'mini-baostock.db');
  const boardsDb = path.join(dir, 'mini-ths.db');
  const db = new DatabaseSync(stocksDb);
  db.exec(`
    CREATE TABLE stock_kline_d(
      code TEXT, date TEXT, open REAL, high REAL, low REAL, close REAL,
      preclose REAL, volume REAL, amount REAL, turn REAL, adjustflag TEXT,
      PRIMARY KEY(code, date, adjustflag)
    );
    CREATE TABLE index_kline_d(
      code TEXT, date TEXT, open REAL, high REAL, low REAL, close REAL,
      preclose REAL, volume REAL, amount REAL, turn REAL
    );
    INSERT INTO stock_kline_d VALUES
      ('sh.600000', '2023-01-03', 9, 11, 8, 10, 9, 100, 1000, 1, '3');
  `);
  db.close();
  const ths = new DatabaseSync(boardsDb);
  ths.exec('CREATE TABLE 标的维表(标的ID TEXT, 代码 TEXT, 名称 TEXT, 标的类别 TEXT)');
  ths.close();
  return { stocksDb, boardsDb };
}

function miniManifest(stocksDb: string, boardsDb: string, boardsPath = boardsDb): Manifest {
  return makeManifest({
    stocks: { type: 'baostock-sqlite', path: stocksDb },
    indices: { type: 'baostock-sqlite', path: stocksDb },
    boards: { type: 'ths-sqlite', path: boardsPath },
  });
}

function walShmFiles(dir: string): string[] {
  return fs.readdirSync(dir).filter((f) => f.endsWith('-wal') || f.endsWith('-shm')).sort();
}

function expectNoNewFiles(before: string[], dir: string): void {
  const after = walShmFiles(dir);
  expect(after.filter((f) => !before.includes(f))).toEqual([]);
}

function expectAscending(bars: { date: string }[]): void {
  for (let i = 1; i < bars.length; i++) {
    expect(bars[i].date > bars[i - 1].date).toBe(true);
  }
}

let tmpHome: string;
let origBrHome: string | undefined;
let paths: ResolvedPaths;

beforeAll(() => {
  process.removeAllListeners('warning');
  origBrHome = process.env.BACK_RENDER_HOME;
  tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'br-ds-test-'));
  process.env.BACK_RENDER_HOME = tmpHome;
  paths = resolvePaths();
});

afterAll(() => {
  closeAllDrivers();
  if (origBrHome === undefined) delete process.env.BACK_RENDER_HOME;
  else process.env.BACK_RENDER_HOME = origBrHome;
  if (tmpHome) fs.rmSync(tmpHome, { recursive: true, force: true });
});

describe('resolveDataSources 配置优先级', () => {
  it('manifest 指定 stocks 为 duckdb 时覆盖 stocks，indices/boards 保持默认', async () => {
    const cfgFile = paths.configFile;
    if (fs.existsSync(cfgFile)) fs.rmSync(cfgFile);
    const ds = resolveDataSources({ stocks: { type: 'duckdb', path: '/tmp/x.duckdb' } }, undefined, paths);
    expect(ds.stocks).toEqual({ type: 'duckdb', path: '/tmp/x.duckdb' });
    expect(ds.indices).toEqual({ type: 'baostock-sqlite', path: BAOSTOCK_DB });
    expect(ds.boards).toEqual({ type: 'ths-sqlite', path: THS_DB });
    expect(ds.stocks && ds.indices && ds.boards).toBeTruthy();
  });

  it('优先级 cliDs > manifestDs > configFile.dataSources > 默认（逐角色独立合并）', async () => {
    fs.mkdirSync(path.dirname(paths.configFile), { recursive: true });
    fs.writeFileSync(
      paths.configFile,
      JSON.stringify({
        dataSources: {
          stocks: { type: 'duckdb', path: '/cfg/stocks.duckdb' },
          indices: { type: 'baostock-sqlite', path: '/cfg/indices.db' },
          boards: { type: 'ths-sqlite', path: '/cfg/boards.db' },
        },
      }),
      'utf8',
    );
    try {
      // 仅 configFile 覆盖全部三角色
      const onlyCfg = resolveDataSources(undefined, undefined, paths);
      expect(onlyCfg.stocks).toEqual({ type: 'duckdb', path: '/cfg/stocks.duckdb' });
      expect(onlyCfg.indices).toEqual({ type: 'baostock-sqlite', path: '/cfg/indices.db' });
      expect(onlyCfg.boards).toEqual({ type: 'ths-sqlite', path: '/cfg/boards.db' });

      // 不传 paths 时走 BACK_RENDER_HOME 解析 configFile
      const viaEnv = resolveDataSources();
      expect(viaEnv).toEqual(onlyCfg);

      // manifest 覆盖 configFile 的部分角色，其余回落 configFile
      const manifestDs: DataSourcesMap = {
        stocks: { type: 'baostock-sqlite', path: '/m/stocks.db' },
        boards: { type: 'ths-sqlite', path: '/m/boards.db' },
      };
      const withManifest = resolveDataSources(manifestDs, undefined, paths);
      expect(withManifest.stocks).toEqual(manifestDs.stocks);
      expect(withManifest.boards).toEqual(manifestDs.boards);
      expect(withManifest.indices).toEqual({ type: 'baostock-sqlite', path: '/cfg/indices.db' });

      // cliDs 覆盖 manifest 与 configFile
      const cliDs: DataSourcesMap = { stocks: { type: 'duckdb', path: '/cli/stocks.duckdb' } };
      const withCli = resolveDataSources(manifestDs, cliDs, paths);
      expect(withCli.stocks).toEqual(cliDs.stocks);
      expect(withCli.boards).toEqual(manifestDs.boards);
      expect(withCli.indices).toEqual({ type: 'baostock-sqlite', path: '/cfg/indices.db' });
    } finally {
      fs.rmSync(paths.configFile, { force: true });
    }
  });

  it('配置文件存在但 JSON 损坏时抛含绝对路径的中文错误，不静默使用默认数据源', () => {
    fs.mkdirSync(path.dirname(paths.configFile), { recursive: true });
    fs.writeFileSync(paths.configFile, '{"serverPort": 18871,}', 'utf8');
    try {
      expect(() => resolveDataSources(undefined, undefined, paths)).toThrow(/配置文件 JSON 格式错误/);
      expect(() => resolveDataSources(undefined, undefined, paths)).toThrow(paths.configFile);
    } finally {
      fs.rmSync(paths.configFile, { force: true });
    }
  });
});

describe('Baostock 驱动冒烟', () => {
  let drivers: ResolvedDrivers | null = null;

  afterAll(() => {
    drivers?.closeAll();
    drivers = null;
  });

  itBs('openDrivers 返回三角色驱动且 closeAll 幂等', async () => {
    drivers = await openDrivers(makeManifest(), paths);
    expect(drivers.stocks).toBeTruthy();
    expect(drivers.indices).toBeTruthy();
    expect(drivers.boards).toBeTruthy();
    expect(drivers.dataSources.stocks).toBeTruthy();
    drivers.closeAll();
    drivers.closeAll();
    drivers = null;
  }, 30000);

  itBs('getStockKline 不复权、截断到 min(end, dataEndDate) 且升序、preclose 有效', async () => {
    const d = await openDrivers(makeManifest(), paths);
    try {
      const stocks = d.stocks;
      expect(stocks.type).toBe('baostock-sqlite');
      expect(stocks.isFastFullRange()).toBe(false);
      expect(stocks.sourceKey).toMatch(/^[0-9a-f]{16}$/);

      const bars: KBar[] = await stocks.getStockKline('600000', '2015-01-01', '2016-12-31', '2016-06-30');
      expect(bars.length).toBeGreaterThan(0);
      for (const b of bars) {
        expect(b.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
        expect(b.date <= '2016-06-30').toBe(true);
        expect(b.close).toBeGreaterThan(0);
        expect(b.preclose).toBeGreaterThan(0);
      }
      expectAscending(bars);

      const endCapped = await stocks.getStockKline('600000', '2016-06-01', '2016-06-10', '2016-12-31');
      expect(endCapped.length).toBeGreaterThan(0);
      for (const b of endCapped) expect(b.date <= '2016-06-10').toBe(true);
      // 支持带市场前缀输入
      const prefixed = await stocks.getStockKline('sh.600000', '2016-06-01', '2016-06-10', '2016-12-31');
      expect(prefixed).toEqual(endCapped);
    } finally {
      d.closeAll();
    }
  }, 30000);

  itBs('市场宽度单日/区间一致、非交易日与超期返回 null，指数 K 线正确', async () => {
    const beforeBs = walShmFiles(path.dirname(BAOSTOCK_DB));
    const beforeThs = walShmFiles(path.dirname(THS_DB));
    const d = await openDrivers(makeManifest(), paths);
    try {
      const stocks = d.stocks;
      const one = await stocks.getMarketDailyOne('2023-06-01', '2023-12-31');
      expect(one).not.toBeNull();
      expect(one!.date).toBe('2023-06-01');
      expect(one!.totalAmt).toBeGreaterThan(one!.mainAmt!);
      expect(one!.mainAmt!).toBeGreaterThan(0);
      expect(one!.upCnt! + one!.downCnt! + one!.flatCnt!).toBeGreaterThan(4000);
      expect(one!.upCnt!).toBeGreaterThan(1000);

      expect(await stocks.getMarketDailyOne('2024-05-10', '2023-12-31')).toBeNull();
      // 2023-06-04 为周日非交易日，返回 null 而不是全 null 聚合行
      expect(await stocks.getMarketDailyOne('2023-06-04', '2023-12-31')).toBeNull();

      const range = await stocks.getMarketDailyRange('2023-05-29', '2023-06-02', '2023-12-31');
      expect(range.length).toBe(5);
      const fromRange = range.find((r) => r.date === '2023-06-01');
      expect(fromRange).toBeDefined();
      expect(fromRange!.totalAmt).toBeCloseTo(one!.totalAmt!, 2);
      expect(fromRange!.mainAmt).toBeCloseTo(one!.mainAmt!, 2);
      expect(fromRange!.upCnt).toBe(one!.upCnt);
      expect(fromRange!.downCnt).toBe(one!.downCnt);
      expect(fromRange!.flatCnt).toBe(one!.flatCnt);
      for (const r of range) expect(r.date <= '2023-12-31').toBe(true);
      // end > dataEndDate 时区间同样被 dataEndDate 截断
      const cappedRange = await stocks.getMarketDailyRange('2023-12-25', '2024-01-10', '2023-12-29');
      expect(cappedRange.length).toBe(5);
      expect(cappedRange[cappedRange.length - 1].date).toBe('2023-12-29');

      const idx = await d.indices.getIndexKline('sh.000300', '2023-12-01', '2023-12-31', '2023-12-31');
      expect(idx.length).toBeGreaterThan(0);
      expectAscending(idx);
      expect(idx[idx.length - 1].date).toBe('2023-12-29');

      const idxCapped = await d.indices.getIndexKline('sh.000300', '2023-12-01', '2023-12-31', '2023-12-15');
      expect(idxCapped.length).toBeGreaterThan(0);
      expect(idxCapped[idxCapped.length - 1].date <= '2023-12-15').toBe(true);
      expect(await d.indices.getIndexKline('sh.000300', '2023-12-01', '2023-12-31', '2023-11-30')).toEqual([]);
    } finally {
      d.closeAll();
    }
    expectNoNewFiles(beforeBs, path.dirname(BAOSTOCK_DB));
    expectNoNewFiles(beforeThs, path.dirname(THS_DB));
  }, 30000);
});

describe('THS 驱动冒烟', () => {
  itThs('lookupBoardMeta 元数据、不存在代码、getBoardKline 截断与无新增 wal/shm', async () => {
    const beforeThs = walShmFiles(path.dirname(THS_DB));
    const boards: BoardsDriver & { close(): void } = createThsBoardsDriver({ type: 'ths-sqlite', path: THS_DB });
    try {
      expect(boards.lookupBoardMeta('881101')).toEqual({ code: '881101', name: '种植业与林业' });
      expect(boards.lookupBoardMeta('885999')).toEqual({ code: '885999', name: '汽车热管理' });
      expect(boards.lookupBoardMeta('000001')).toBeNull();
      expect(boards.lookupBoardMeta('999999')).toBeNull();
      expect(boards.lookupBoardMeta('999999')).toBeNull(); // 命中缓存也不抛错

      const res = await boards.getBoardKline('881101', '2023-01-01', '2023-12-31', '2023-06-30');
      expect(res).not.toBeNull();
      expect(res!.name).toBe('种植业与林业');
      expect(res!.bars.length).toBeGreaterThan(0);
      expectAscending(res!.bars);
      for (const b of res!.bars) {
        expect(b.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
        expect(b.date <= '2023-06-30').toBe(true);
        expect(b.close).toBeGreaterThan(0);
      }

      expect(await boards.getBoardKline('999999', '2023-01-01', '2023-12-31', '2023-06-30')).toBeNull();
      const concept = await boards.getBoardKline('885999', '2023-01-01', '2023-12-31', '2023-06-30');
      expect(concept).not.toBeNull();
      expect(concept!.bars.length).toBeGreaterThan(0);
      expect(concept!.bars.every((b) => b.date <= '2023-06-30')).toBe(true);
    } finally {
      boards.close();
      boards.close();
    }
    expectNoNewFiles(beforeThs, path.dirname(THS_DB));
  }, 30000);
});

describe('Final fix：驱动共享引用与源文件 freshness', () => {
  it('失败回滚与单方 closeAll 只释放本次引用，不误关另一方的共享连接', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'br-driver-refs-'));
    const { stocksDb, boardsDb } = createMiniSourceDbs(dir);
    const manifest = miniManifest(stocksDb, boardsDb);
    let first: ResolvedDrivers | null = null;
    let second: ResolvedDrivers | null = null;
    try {
      first = await openDrivers(manifest, paths);
      second = await openDrivers(manifest, paths);
      expect(second.stocks).toBe(first.stocks);

      const bad = miniManifest(stocksDb, boardsDb, path.join(dir, 'missing-boards.db'));
      await expect(openDrivers(bad, paths)).rejects.toThrow(/数据源文件不存在/);
      expect((await first.stocks.getStockKline('600000', '2023-01-01', '2023-01-31', '2023-12-31'))[0].close).toBe(10);

      second.closeAll();
      expect((await first.stocks.getStockKline('600000', '2023-01-01', '2023-01-31', '2023-12-31'))[0].close).toBe(10);
      first.closeAll();
      await expect(first.stocks.getStockKline('600000', '2023-01-01', '2023-01-31', '2023-12-31')).rejects.toThrow();
      first = null;
      second = null;
    } finally {
      first?.closeAll();
      second?.closeAll();
      closeAllDrivers();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('源 SQLite 文件更新后再次 openDrivers 获得新 sourceKey 与新 K 线，旧引用独立关闭', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'br-driver-fresh-'));
    const { stocksDb, boardsDb } = createMiniSourceDbs(dir);
    const manifest = miniManifest(stocksDb, boardsDb);
    let oldDrivers: ResolvedDrivers | null = null;
    let freshDrivers: ResolvedDrivers | null = null;
    try {
      oldDrivers = await openDrivers(manifest, paths);
      const oldKey = oldDrivers.stocks.sourceKey;
      const db = new DatabaseSync(stocksDb);
      db.prepare(`INSERT INTO stock_kline_d VALUES
        ('sh.600000', '2023-01-04', 11, 13, 10, 12, 10, 120, 1440, 1.2, '3')`).run();
      db.close();
      const future = new Date(Date.now() + 3000);
      fs.utimesSync(stocksDb, future, future);

      freshDrivers = await openDrivers(manifest, paths);
      expect(freshDrivers.stocks.sourceKey).not.toBe(oldKey);
      expect(freshDrivers.stocks).not.toBe(oldDrivers.stocks);
      const bars = await freshDrivers.stocks.getStockKline('600000', '2023-01-01', '2023-01-31', '2023-12-31');
      expect(bars.map((b) => b.close)).toEqual([10, 12]);

      oldDrivers.closeAll();
      oldDrivers = null;
      expect((await freshDrivers.stocks.getStockKline('600000', '2023-01-04', '2023-01-04', '2023-12-31'))[0].close).toBe(12);
    } finally {
      oldDrivers?.closeAll();
      freshDrivers?.closeAll();
      closeAllDrivers();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('DuckDB 驱动', () => {
  afterAll(() => {
    closeAllDrivers();
  });

  itDuck('getStockKline date 字符串、无 BigInt、preclose 非空且与前收衔接', async () => {
    const duckStocks = await createStocksDriverBySpec({ type: 'duckdb', path: DUCKDB_PATH });
    try {
      expect(duckStocks.isFastFullRange()).toBe(true);
      expect(duckStocks.sourceKey).toMatch(/^[0-9a-f]{16}$/);

      const szBars = await duckStocks.getStockKline('000001', '2023-12-01', '2023-12-31', '2023-12-31');
      expect(szBars.length).toBeGreaterThan(0);
      for (const b of szBars) {
        expect(b.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
        for (const k of ['open', 'high', 'low', 'close', 'volume', 'amount', 'preclose'] as const) {
          expect(typeof b[k]).toBe('number');
        }
        for (const v of Object.values(b)) expect(typeof v).not.toBe('bigint');
      }

      const bars = await duckStocks.getStockKline('600000', '2023-12-20', '2023-12-29', '2023-12-31');
      expect(bars.length).toBeGreaterThan(1);
      for (const b of bars) {
        expect(b.preclose).not.toBeNull();
        expect(b.preclose!).toBeGreaterThan(0);
      }
      for (let i = 1; i < bars.length; i++) {
        expect(Math.abs(bars[i].preclose! - bars[i - 1].close!)).toBeLessThan(1e-4);
      }
      // dataEndDate 截断优先于 end
      const capped = await duckStocks.getStockKline('600000', '2023-12-20', '2023-12-29', '2023-12-22');
      expect(capped.length).toBeGreaterThan(0);
      expect(capped.every((b) => b.date <= '2023-12-22')).toBe(true);
    } finally {
      closeAllDrivers();
    }
  }, 60000);

  itDuck('全段市场宽度 <2s 且 >1500 天，单日与区间数值一致，超期返回 null', async () => {
    const duckStocks = await createStocksDriverBySpec({ type: 'duckdb', path: DUCKDB_PATH });
    try {
      const t0 = Date.now();
      const rangeRows = await duckStocks.getMarketDailyRange('2015-01-01', '2023-12-31', '2023-12-31');
      const elapsed = Date.now() - t0;
      expect(elapsed).toBeLessThan(2000);
      expect(rangeRows.length).toBeGreaterThan(1500);
      for (const r of rangeRows) {
        expect(typeof r.date).toBe('string');
        expect(r.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
        expect(r.date <= '2023-12-31').toBe(true);
        expect(Number.isFinite(r.totalAmt)).toBe(true);
        expect(typeof r.upCnt).toBe('number');
        expect(typeof r.downCnt).toBe('number');
      }

      const oneRow = await duckStocks.getMarketDailyOne('2023-06-01', '2023-12-31');
      expect(oneRow).not.toBeNull();
      const match = rangeRows.find((r) => r.date === '2023-06-01');
      expect(match).toBeDefined();
      expect(Math.abs(oneRow!.totalAmt! - match!.totalAmt!)).toBeLessThan(1e-2);
      expect(Math.abs(oneRow!.mainAmt! - match!.mainAmt!)).toBeLessThan(1e-2);
      expect(oneRow!.upCnt).toBe(match!.upCnt);
      expect(oneRow!.downCnt).toBe(match!.downCnt);
      expect(oneRow!.flatCnt).toBe(match!.flatCnt);
      expect(oneRow!.upCnt!).toBeGreaterThan(1000);
      expect(oneRow!.downCnt!).toBeGreaterThan(1000);

      expect(await duckStocks.getMarketDailyOne('2024-05-10', '2023-12-31')).toBeNull();
      expect(await duckStocks.getMarketDailyOne('2023-06-04', '2023-12-31')).toBeNull();
      const cappedRange = await duckStocks.getMarketDailyRange('2023-06-01', '2023-06-30', '2023-06-05');
      expect(cappedRange.length).toBeGreaterThan(0);
      expect(cappedRange.every((r) => r.date <= '2023-06-05')).toBe(true);
    } finally {
      closeAllDrivers();
    }
  }, 60000);

  itDuck('closeAllDrivers 将 DuckDB 关闭排在在途查询之后，关闭后的新查询直接拒绝', async () => {
    const stocks = await createStocksDriverBySpec({ type: 'duckdb', path: DUCKDB_PATH });
    const pending = stocks.getStockKline('600000', '2023-12-20', '2023-12-29', '2023-12-31');
    closeAllDrivers();
    await expect(pending).resolves.toEqual(expect.any(Array));
    await expect(stocks.getStockKline('600000', '2023-12-20', '2023-12-29', '2023-12-31')).rejects.toThrow(/关闭/);
  }, 60000);

  itDuck('closeAll() 后缓存清理，重新创建驱动可正常查询且重复 closeAll 安全', async () => {
    const ds = await openDrivers(
      makeManifest({ stocks: { type: 'duckdb', path: DUCKDB_PATH } }),
      paths,
    );
    const first = await ds.stocks.getStockKline('000001', '2023-12-01', '2023-12-31', '2023-12-31');
    expect(first.length).toBeGreaterThan(0);
    ds.closeAll();
    ds.closeAll(); // 幂等

    const reopened = await createStocksDriverBySpec({ type: 'duckdb', path: DUCKDB_PATH });
    const bars = await reopened.getStockKline('000001', '2023-12-01', '2023-12-31', '2023-12-31');
    expect(bars.length).toBe(first.length);
    closeAllDrivers();
    closeAllDrivers();
  }, 60000);
});

describe('DuckDB 连接池文件指纹隔离与引用计数', () => {
  afterAll(() => {
    closeAllDrivers();
  });

  async function writeTestDuckDb(filePath: string, lastClose: number): Promise<void> {
    const mod: any = await import(duckPkg);
    const DuckDBInstance = mod.DuckDBInstance ?? mod.default?.DuckDBInstance;
    const inst = await DuckDBInstance.create(filePath);
    const conn = await inst.connect();
    try {
      await conn.run(`
        CREATE TABLE v_daily(
          thscode VARCHAR, date DATE, open DOUBLE, high DOUBLE, low DOUBLE,
          close DOUBLE, prev_close DOUBLE, volume DOUBLE, amount DOUBLE
        )
      `);
      await conn.run(`
        INSERT INTO v_daily VALUES
          ('600000.SH', DATE '2023-12-28', 9.0, 9.8, 8.8, 9.0, 8.5, 1000, 9000),
          ('600000.SH', DATE '2023-12-29', 9.5, ${lastClose + 0.5}, 9.2, ${lastClose}, 9.0, 2000, 20000)
      `);
    } finally {
      conn.closeSync();
      inst.closeSync();
    }
  }

  itDuckPkg('DuckDB 文件原子替换后 fresh openDrivers 读到新数据，旧驱动 closeAll 不影响新驱动', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'br-duck-replace-'));
    const duckPath = path.join(dir, 'market_test.duckdb');
    const nextPath = path.join(dir, 'market_test_v2.duckdb');
    const manifest = makeManifest({ stocks: { type: 'duckdb', path: duckPath } });
    let d1: ResolvedDrivers | null = null;
    let d2: ResolvedDrivers | null = null;
    try {
      await writeTestDuckDb(duckPath, 10);
      d1 = await openDrivers(manifest, paths);
      const bars1 = await d1.stocks.getStockKline('600000', '2023-12-01', '2023-12-31', '2023-12-31');
      expect(bars1.length).toBeGreaterThan(0);
      expect(bars1[bars1.length - 1].date).toBe('2023-12-29');
      expect(bars1[bars1.length - 1].close).toBe(10);

      await writeTestDuckDb(nextPath, 12);
      const beforeStat = fs.statSync(duckPath);
      fs.renameSync(nextPath, duckPath);
      const afterStat = fs.statSync(duckPath);
      if (afterStat.size === beforeStat.size && afterStat.mtimeMs === beforeStat.mtimeMs) {
        fs.utimesSync(duckPath, new Date(), new Date(Date.now() + 5000));
      }

      // 与 httpServer.getDrivers 相同的 fresh 获取入口：openDrivers(manifest, paths)
      d2 = await openDrivers(manifest, paths);
      expect(d2.stocks.sourceKey).not.toBe(d1.stocks.sourceKey);
      expect(d2.stocks).not.toBe(d1.stocks);

      const bars2 = await d2.stocks.getStockKline('600000', '2023-12-01', '2023-12-31', '2023-12-31');
      expect(bars2.length).toBeGreaterThan(0);
      expect(bars2[bars2.length - 1].date).toBe('2023-12-29');
      expect(bars2[bars2.length - 1].close).toBe(12);

      // 模拟 server 延迟 60s 关闭旧引用：不得关闭新驱动底层连接，新驱动仍查到新值 12
      d1.closeAll();
      d1 = null;
      const barsAfterOldClose = await d2.stocks.getStockKline('600000', '2023-12-01', '2023-12-31', '2023-12-31');
      expect(barsAfterOldClose.length).toBeGreaterThan(0);
      expect(barsAfterOldClose[barsAfterOldClose.length - 1].close).toBe(12);
    } finally {
      d1?.closeAll();
      d2?.closeAll();
      closeAllDrivers();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 60000);

  itDuckPkg('同一 DuckDB sourceKey 下多组驱动共享池连接，单方关闭不影响其它仍持有的引用', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'br-duck-share-'));
    const duckPath = path.join(dir, 'market_test.duckdb');
    const manifest = makeManifest({ stocks: { type: 'duckdb', path: duckPath } });
    let first: ResolvedDrivers | null = null;
    let second: ResolvedDrivers | null = null;
    try {
      await writeTestDuckDb(duckPath, 10);
      first = await openDrivers(manifest, paths);
      second = await openDrivers(manifest, paths);
      expect(second.stocks.sourceKey).toBe(first.stocks.sourceKey);
      expect(second.stocks).toBe(first.stocks);

      first.closeAll();
      first = null;
      const bars = await second.stocks.getStockKline('600000', '2023-12-01', '2023-12-31', '2023-12-31');
      expect(bars[bars.length - 1].close).toBe(10);
      second.closeAll();
      second = null;

      // DuckDB 池层共享：两个独立包装实例共享同一 PoolEntry（refs=2），关闭一个后另一个仍可查询
      const w1 = await createDuckDbStocksDriver(duckPath);
      const w2 = await createDuckDbStocksDriver(duckPath);
      try {
        expect(w1).not.toBe(w2);
        expect(w1.sourceKey).toBe(w2.sourceKey);
        w1.close();
        w1.close(); // 幂等
        await expect(w1.getStockKline('600000', '2023-12-01', '2023-12-31', '2023-12-31')).rejects.toThrow(/关闭/);
        const sharedBars = await w2.getStockKline('600000', '2023-12-01', '2023-12-31', '2023-12-31');
        expect(sharedBars[sharedBars.length - 1].close).toBe(10);
      } finally {
        w1.close();
        w2.close();
      }
    } finally {
      first?.closeAll();
      second?.closeAll();
      closeAllDrivers();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 60000);
});

describe('数据源角色与路径错误校验', () => {
  it('indices/boards 配 duckdb 时 openDrivers rejects 且错误含角色名与中文提示', async () => {
    const badIdx = makeManifest({ indices: { type: 'duckdb', path: '/tmp/nonexistent.duckdb' } });
    await expect(openDrivers(badIdx, paths)).rejects.toThrow(/indices/);
    await openDrivers(badIdx, paths).catch((e: unknown) => {
      const msg = (e as Error).message;
      expect(msg).toContain('indices');
      expect(msg).toMatch(/[一-龥]/);
    });

    const badBoards = makeManifest({ boards: { type: 'duckdb', path: '/tmp/nonexistent.duckdb' } });
    await expect(openDrivers(badBoards, paths)).rejects.toThrow(/boards/);
    await openDrivers(badBoards, paths).catch((e: unknown) => {
      const msg = (e as Error).message;
      expect(msg).toContain('boards');
      expect(msg).toMatch(/[一-龥]/);
    });
    closeAllDrivers();
  });

  it('stocks 配未知 type 或默认库文件不存在时抛清晰中文错', async () => {
    await expect(
      openDrivers(makeManifest({ stocks: { type: 'unknown-x', path: '/tmp/a.db' } }), paths),
    ).rejects.toThrow(/stocks/);
    await expect(
      openDrivers(
        makeManifest({ stocks: { type: 'baostock-sqlite', path: path.join(tmpHome, 'missing.db') } }),
        paths,
      ),
    ).rejects.toThrow(/[一-龥]/);
    closeAllDrivers();
  });
});
