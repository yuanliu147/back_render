import fs from 'node:fs';
import type { Manifest, SourceSpec } from '../shared/types';
import type { ResolvedPaths } from '../shared/paths';
import { resolveDataSources } from './config.js';
import { BaostockDriver } from './baostock.js';
import { ThsBoardsDriver } from './ths.js';
import { createDuckDbStocksDriver, closeAllDuckDbPools } from './duckdb.js';
import { computeSourceKey } from './types.js';
import type { BoardsDriver, IndicesDriver, ResolvedDrivers, StocksDriver } from './types.js';

interface CacheEntry {
  value: unknown;
  close: () => void;
  refs: number;
  sourceKey: string;
  closed: boolean;
}

interface HeldEntry {
  key: string;
  entry: CacheEntry;
}

/** 缓存 key 包含最新文件指纹；文件更新后新旧条目各自按引用计数关闭，互不影响。 */
const driverCache = new Map<string, CacheEntry>();
const openingCache = new Map<string, Promise<CacheEntry>>();
let cacheGeneration = 0;

function assertFileExists(spec: SourceSpec, roleLabel: string): void {
  if (!fs.existsSync(spec.path)) {
    throw new Error(`数据源文件不存在（${roleLabel}）：${spec.path}，请在配置文件 dataSources 中修改路径`);
  }
}

async function getOrCreate<T>(
  type: string,
  dbPath: string,
  create: () => Promise<{ value: T; close: () => void }>,
): Promise<HeldEntry> {
  const sourceKey = computeSourceKey(type, dbPath);
  const key = `${type}:${dbPath}#${sourceKey}`;
  const hit = driverCache.get(key);
  if (hit && !hit.closed) {
    hit.refs++;
    return { key, entry: hit };
  }

  const generation = cacheGeneration;
  let p = openingCache.get(key);
  if (!p) {
    p = create()
      .then(({ value, close }) => {
        const entry: CacheEntry = { value, close, refs: 0, sourceKey, closed: false };
        if (generation !== cacheGeneration) {
          entry.closed = true;
          try {
            close();
          } catch {
            // 作废句柄关闭失败时仍不放入缓存
          }
          throw new Error('数据源驱动在打开过程中被关闭，请重试');
        }
        driverCache.set(key, entry);
        return entry;
      })
      .finally(() => {
        if (openingCache.get(key) === p) openingCache.delete(key);
      });
    openingCache.set(key, p);
  }

  const entry = await p;
  if (entry.closed || generation !== cacheGeneration) {
    throw new Error('数据源驱动在打开过程中被关闭，请重试');
  }
  entry.refs++;
  return { key, entry };
}

function releaseEntry(held: HeldEntry): void {
  const entry = held.entry;
  if (entry.closed) return;
  entry.refs--;
  if (entry.refs > 0) return;
  entry.closed = true;
  if (driverCache.get(held.key) === entry) driverCache.delete(held.key);
  try {
    entry.close();
  } catch {
    // 幂等忽略
  }
}

function openBaostockHeld(dbPath: string): Promise<HeldEntry> {
  const spec: SourceSpec = { type: 'baostock-sqlite', path: dbPath };
  assertFileExists(spec, 'baostock-sqlite');
  return getOrCreate<BaostockDriver>(spec.type, dbPath, async () => {
    const d = new BaostockDriver(dbPath);
    return { value: d, close: () => d.close() };
  });
}

function openThsHeld(dbPath: string): Promise<HeldEntry> {
  const spec: SourceSpec = { type: 'ths-sqlite', path: dbPath };
  assertFileExists(spec, 'ths-sqlite');
  return getOrCreate<ThsBoardsDriver>(spec.type, dbPath, async () => {
    const d = new ThsBoardsDriver(dbPath);
    return { value: d, close: () => d.close() };
  });
}

function openStocksHeld(spec: SourceSpec): Promise<HeldEntry> {
  if (!spec || typeof spec.type !== 'string') {
    throw new Error('stocks 数据源配置无效：缺少 type');
  }
  if (spec.type === 'baostock-sqlite') return openBaostockHeld(spec.path);
  if (spec.type === 'duckdb') {
    assertFileExists(spec, 'stocks(duckdb)');
    return getOrCreate<StocksDriver>(spec.type, spec.path, async () => {
      const d = await createDuckDbStocksDriver(spec.path);
      return { value: d, close: () => d.close() };
    });
  }
  throw new Error(`不支持的 stocks 数据源类型：${spec.type}（stocks 仅支持 baostock-sqlite 或 duckdb）`);
}

/** 按 spec 创建（或复用）个股数据源驱动；duckdb 时内部动态加载 @duckdb/node-api */
export async function createStocksDriverBySpec(spec: SourceSpec): Promise<StocksDriver> {
  const held = await openStocksHeld(spec);
  return held.entry.value as StocksDriver;
}

/** 关闭并清空进程内所有缓存驱动（仅供 worker 结束、停机与测试兜底使用；幂等） */
export function closeAllDrivers(): void {
  cacheGeneration++;
  const entries = Array.from(new Set(driverCache.values()));
  driverCache.clear();
  openingCache.clear();
  for (const e of entries) {
    e.closed = true;
    try {
      e.close();
    } catch {
      // 幂等忽略
    }
  }
  closeAllDuckDbPools();
}

export async function openDrivers(
  manifest: Manifest,
  paths: ResolvedPaths,
  cliDs?: Parameters<typeof resolveDataSources>[1],
): Promise<ResolvedDrivers> {
  const ds = resolveDataSources(manifest.dataSources, cliDs, paths);
  const stocksSpec = ds.stocks!;
  const indicesSpec = ds.indices!;
  const boardsSpec = ds.boards!;

  // 先校验角色支持的数据源类型（在文件存在性检查之前，确保配置错误优先报角色问题）
  if (indicesSpec.type === 'duckdb') {
    throw new Error('数据源配置错误：indices 角色不支持 duckdb（本地 DuckDB 库内无指数数据），请将 indices 改回 baostock-sqlite');
  }
  if (indicesSpec.type !== 'baostock-sqlite') {
    throw new Error(`数据源配置错误：不支持的 indices 数据源类型 ${indicesSpec.type}（indices 仅支持 baostock-sqlite）`);
  }
  if (boardsSpec.type === 'duckdb') {
    throw new Error('数据源配置错误：boards 角色不支持 duckdb（本地 DuckDB 库内无板块数据），请将 boards 改回 ths-sqlite');
  }
  if (boardsSpec.type !== 'ths-sqlite') {
    throw new Error(`数据源配置错误：不支持的 boards 数据源类型 ${boardsSpec.type}（boards 仅支持 ths-sqlite）`);
  }

  const held: HeldEntry[] = [];
  const local = new Map<string, Promise<HeldEntry>>();
  const acquire = (baseKey: string, open: () => Promise<HeldEntry>): Promise<unknown> => {
    let p = local.get(baseKey);
    if (!p) {
      p = open();
      local.set(baseKey, p);
    }
    return p.then((h) => {
      if (!held.some((x) => x.entry === h.entry)) held.push(h);
      return h.entry.value;
    });
  };

  let closed = false;
  const closeOpened = () => {
    if (closed) return;
    closed = true;
    for (const h of held) releaseEntry(h);
    held.length = 0;
  };

  try {
    const stocks = (await acquire(`${stocksSpec.type}:${stocksSpec.path}`, () => openStocksHeld(stocksSpec))) as StocksDriver;
    const indices = (await acquire(`${indicesSpec.type}:${indicesSpec.path}`, () => openBaostockHeld(indicesSpec.path))) as IndicesDriver;
    const boards = (await acquire(`${boardsSpec.type}:${boardsSpec.path}`, () => openThsHeld(boardsSpec.path))) as BoardsDriver;

    return {
      stocks,
      indices,
      boards,
      dataSources: ds,
      closeAll(): void {
        closeOpened();
      },
    };
  } catch (err) {
    closeOpened();
    throw err;
  }
}
