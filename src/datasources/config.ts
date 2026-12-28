import fs from 'node:fs';
import path from 'node:path';
import type { DataSourcesMap, Role, SourceSpec } from '../shared/types';
import { resolvePaths, type ResolvedPaths } from '../shared/paths';

export const DEFAULT_BAOSTOCK_DB = '/Users/admin/WorkSpace/baostock_data/data/baostock.db';
export const DEFAULT_THS_DB = '/Users/admin/WorkSpace/ths_data/同花顺K线数据.db';

const DEFAULTS: Record<Role, SourceSpec> = {
  stocks: { type: 'baostock-sqlite', path: DEFAULT_BAOSTOCK_DB },
  indices: { type: 'baostock-sqlite', path: DEFAULT_BAOSTOCK_DB },
  boards: { type: 'ths-sqlite', path: DEFAULT_THS_DB },
};

const ROLES: Role[] = ['stocks', 'indices', 'boards'];

function validSpec(v: unknown): SourceSpec | undefined {
  if (!v || typeof v !== 'object') return undefined;
  const s = v as Partial<SourceSpec>;
  if (typeof s.type !== 'string' || !s.type) return undefined;
  if (typeof s.path !== 'string' || !s.path) return undefined;
  return { type: s.type, path: s.path };
}

export function readConfigJson(configFile: string): Record<string, any> {
  const absFile = path.resolve(configFile);
  if (!fs.existsSync(absFile)) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(absFile, 'utf8'));
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(`配置文件 JSON 格式错误（${absFile}）：请检查 JSON 语法后重试（${detail}）`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`配置文件 JSON 格式错误（${absFile}）：请检查 JSON 语法后重试（顶层必须是普通对象）`);
  }
  return parsed as Record<string, any>;
}

function readConfigDataSources(configFile: string): DataSourcesMap {
  const parsed = readConfigJson(configFile);
  const raw = parsed.dataSources;
  if (!raw || typeof raw !== 'object') return {};
  const out: DataSourcesMap = {};
  const rec = raw as Record<string, unknown>;
  for (const role of ROLES) {
    const spec = validSpec(rec[role]);
    if (spec) out[role] = spec;
  }
  return out;
}

/** 逐角色合并数据源配置：CLI cliDs > manifestDs > configFile.dataSources > 内置默认；三角色均非空 */
export function resolveDataSources(
  manifestDs?: DataSourcesMap,
  cliDs?: DataSourcesMap,
  paths?: ResolvedPaths,
): DataSourcesMap {
  const p = paths ?? resolvePaths();
  const fileDs = readConfigDataSources(p.configFile);
  const out: DataSourcesMap = {};
  for (const role of ROLES) {
    out[role] =
      validSpec(cliDs?.[role]) ??
      validSpec(manifestDs?.[role]) ??
      fileDs[role] ??
      { ...DEFAULTS[role] };
  }
  return out;
}
