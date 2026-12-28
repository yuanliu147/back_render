import fs from 'node:fs';
import { parse } from 'csv-parse/sync';
import { applyColMap } from './fields';

export interface CsvPayloadArgs {
  nav: string;
  trades?: string;
  positions?: string;
  events?: string;
  candidates?: string;
  colMap?: Record<string, string>;
  planId?: string;
  navIsUnit?: boolean;
}

/** 读取 CSV 为对象数组，并用 colMap（{规范字段: 原始列名}）重命名原始列（幂等） */
export function loadCsvRows(file: string, colMap?: Record<string, string>): Record<string, any>[] {
  const text = fs.readFileSync(file, 'utf8');
  const rows = parse(text, {
    columns: true,
    skip_empty_lines: true,
    trim: true,
    bom: true,
  }) as Record<string, any>[];
  if (!colMap) return rows;
  return rows.map((r) => applyColMap(r, colMap));
}

/** 把多份 CSV 文件读成标准 RawInputPayload（nav 文件可为净值或金额 equity 列，由 normalizer 判定） */
export function payloadFromCsvFiles(args: CsvPayloadArgs): Record<string, any> {
  const { colMap } = args;
  const payload: Record<string, any> = {
    daily: loadCsvRows(args.nav, colMap),
  };
  if (args.trades) payload.trades = loadCsvRows(args.trades, colMap);
  if (args.positions) payload.positions = loadCsvRows(args.positions, colMap);
  if (args.events) payload.events = loadCsvRows(args.events, colMap);
  if (args.candidates) payload.candidates = loadCsvRows(args.candidates, colMap);
  if (args.planId) payload.planId = args.planId;
  if (args.navIsUnit) payload.navIsUnit = true;
  return payload;
}
