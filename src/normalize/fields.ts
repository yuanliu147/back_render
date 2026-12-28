import { isBoardCode, normalizeCode6 } from '../shared/dateCode';
import type { AssetKind, FactorMap } from '../shared/types';

export type EntityKind = 'daily' | 'positions' | 'candidates' | 'events' | 'trades';

const BUY_PRICE_ALIASES = ['buyPrice', 'buy_price', 'buy_fill_price', '买价', '买入价'];
const DATE_ALIASES = ['date', '日期', 'trade_date', 'time'];
const CODE_ALIASES = ['code', 'symbol', 'thscode', '股票代码', '证券代码'];
const NAME_ALIASES = ['name', 'stock_name', 'disp_name', '名称', '股票名称'];
const ASSET_TYPE_ALIASES = ['type', 'assetType', 'asset_type'];
const SECTOR_CODE_ALIASES = ['sectorCode', 'ind_code', 'board_code'];
const SECTOR_NAME_ALIASES = ['sectorName', 'ind_name', 'board_name'];
const SHARES_ALIASES = ['shares', '股数', '持股数'];
const FACTORS_ALIASES = ['factors'];

/**
 * spec §4.2.1 字段别名表（按优先级从左到右）+ §5.2 各实体目标字段白名单。
 * trades 的目标键严格等于 §5.2 的 16 个白名单字段，绝不含 sell_amount/stamp_tax 等派生列。
 */
export const FIELD_ALIASES: Record<EntityKind, Record<string, string[]>> = {
  daily: {
    date: DATE_ALIASES,
    equity: ['equity', 'total_equity', 'total_value', 'mkt_value_plus_cash', '总权益', '总资产'],
    cash: ['cash', '可用现金', '现金'],
    mktValue: ['mktValue', 'mkt_value', 'market_value', '市值', '持仓市值'],
    posRatio: ['posRatio', 'pos_ratio', 'position_ratio', '仓位比例', '仓位'],
    dayReturn: ['dayReturn', 'day_return', 'daily_return', '日收益率', '日收益'],
  },
  positions: {
    date: DATE_ALIASES,
    type: ASSET_TYPE_ALIASES,
    code: CODE_ALIASES,
    name: NAME_ALIASES,
    shares: SHARES_ALIASES,
    weight: ['weight', 'pos_weight', '持仓权重', '权重'],
    costPrice: ['costPrice', 'cost_price'], // 未显式给时由 mapRowFields 回退 buyPrice
    statusNote: ['statusNote', 'status_note', '状态说明', '状态', '备注'],
    sectorCode: SECTOR_CODE_ALIASES,
    sectorName: SECTOR_NAME_ALIASES,
    factors: FACTORS_ALIASES,
  },
  candidates: {
    date: DATE_ALIASES,
    type: ASSET_TYPE_ALIASES,
    code: CODE_ALIASES,
    name: NAME_ALIASES,
    score: ['score', '得分', '打分', '评分'],
    rank: ['rank', '排名', '名次'],
    factors: FACTORS_ALIASES,
  },
  events: {
    date: DATE_ALIASES,
    side: ['side', '方向', '买卖方向'],
    type: ['type', 'event_type', '事件类型'],
    code: CODE_ALIASES,
    name: NAME_ALIASES,
    msg: ['msg', 'message', 'note', '原因', '说明'],
  },
  trades: {
    id: ['id', 'trade_id', '成交编号'],
    type: ASSET_TYPE_ALIASES,
    code: CODE_ALIASES,
    name: NAME_ALIASES,
    buyDate: ['buyDate', 'buy_date', 'buy_fill_date', 'signal_buy_date', '买入日期', '建仓日期'],
    sellDate: ['sellDate', 'sell_date', 'sell_fill_date', '卖出日期', '平仓日期'],
    buyPrice: BUY_PRICE_ALIASES,
    sellPrice: ['sellPrice', 'sell_price', 'sell_fill_price', '卖价', '卖出价'],
    shares: SHARES_ALIASES,
    pnlNet: ['pnlNet', 'pnl_net', 'net_pnl', '净盈亏', '盈亏'],
    retNet: ['retNet', 'ret_net', 'net_ret', '净收益率', '收益率'],
    divCash: ['divCash', 'div_cash', 'dividend', '现金分红', '分红'],
    holdDays: ['holdDays', 'hold_days', '持有天数'],
    exitReason: ['exitReason', 'exit_reason', 'sell_reason', '卖出原因'],
    sectorCode: SECTOR_CODE_ALIASES,
    sectorName: SECTOR_NAME_ALIASES,
  },
};

export const POSITION_ITEM_FIELDS = [
  'type',
  'code',
  'name',
  'shares',
  'weight',
  'costPrice',
  'statusNote',
  'sectorCode',
  'sectorName',
  'factors',
] as const;

export const CANDIDATE_ITEM_FIELDS = [
  'type',
  'code',
  'name',
  'score',
  'rank',
  'factors',
] as const;

/** 匹配不区分大小写、空格与下划线（spec §5.3） */
function normKey(k: string): string {
  return k.replace(/[\s_]/g, '').toLowerCase();
}

function buildNormIndex(row: Record<string, any>): Map<string, string> {
  const idx = new Map<string, string>();
  for (const k of Object.keys(row)) {
    if (row[k] === undefined) continue;
    const nk = normKey(k);
    if (!idx.has(nk)) idx.set(nk, k);
  }
  return idx;
}

/** 空值占位：null / undefined / 空串（含纯空白字符）视为未提供；0 / false 是有效值 */
function isEmptyPlaceholder(v: unknown): boolean {
  return v == null || (typeof v === 'string' && v.trim() === '');
}

function lookupByAliases(
  row: Record<string, any>,
  normIndex: Map<string, string>,
  aliases: string[],
  keepNull = false,
): unknown {
  const usable = (v: unknown) => (keepNull ? v !== undefined : !isEmptyPlaceholder(v));
  // 第一轮：精确键优先（保证显式规范字段优先于大小写/下划线近似键）
  for (const a of aliases) {
    if (Object.prototype.hasOwnProperty.call(row, a) && usable(row[a])) return row[a];
  }
  for (const a of aliases) {
    const k = normIndex.get(normKey(a));
    if (k !== undefined && usable(row[k])) return row[k];
  }
  return undefined;
}

/**
 * 按 colMap 重命名原始列名（spec §5.3 约定 colMap 为 { 规范字段名: CSV原始列名 }）。
 * 同时兼容极少数反向写法 { CSV原始列名: 规范字段名 }；幂等，可重复执行。
 */
export function applyColMap(
  row: Record<string, any>,
  colMap?: Record<string, string>,
): Record<string, any> {
  if (!colMap || Object.keys(colMap).length === 0) return { ...row };
  const base: Record<string, any> = { ...row };
  const normIndex = buildNormIndex(base);
  for (const [k, v] of Object.entries(colMap)) {
    if (!v) continue;
    const directKey = Object.prototype.hasOwnProperty.call(base, v) ? v : normIndex.get(normKey(v));
    if (directKey !== undefined && base[directKey] !== undefined) {
      base[k] = base[directKey];
      continue;
    }
    const reverseKey = Object.prototype.hasOwnProperty.call(base, k) ? k : normIndex.get(normKey(k));
    if (reverseKey !== undefined && base[reverseKey] !== undefined && base[v] === undefined) {
      base[v] = base[reverseKey];
    }
  }
  return base;
}

/** 把一行原始数据按别名映射到目标规范字段（costPrice 对持仓行回退 buyPrice，不含 buyPrice 之外的推导） */
export function mapRowFields(
  row: Record<string, any>,
  kind: EntityKind,
  colMap?: Record<string, string>,
): Record<string, any> {
  const base = applyColMap(row ?? {}, colMap);
  const normIndex = buildNormIndex(base);
  const out: Record<string, any> = {};
  for (const [target, aliases] of Object.entries(FIELD_ALIASES[kind])) {
    // sellDate 例外：显式 null/'' 表示未平仓，不回退去查其它卖出日期别名
    const val = lookupByAliases(base, normIndex, aliases, target === 'sellDate');
    if (val !== undefined) out[target] = val;
  }
  if (kind === 'positions' && isEmptyPlaceholder(out.costPrice)) {
    const fallback = lookupByAliases(base, normIndex, BUY_PRICE_ALIASES);
    if (fallback !== undefined) out.costPrice = fallback;
  }
  return out;
}

/** 数值清洗：NaN / Infinity / -Infinity / 'NaN' / 空串 / 非数字 → null */
export function toNum(v: unknown): number | null {
  if (v == null) return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string') {
    const s = v.trim();
    if (s === '') return null;
    const n = Number(s);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/** 可选字符串字段清洗：null/undefined/空串返回 undefined */
export function cleanStr(v: unknown): string | undefined {
  if (v == null) return undefined;
  const s = typeof v === 'string' ? v.trim() : String(v);
  return s === '' ? undefined : s;
}

/** factors 值清洗：非有限数与 'NaN'/'Infinity' 字符串转 null */
export function cleanFactors(v: unknown): FactorMap | undefined {
  if (v == null || typeof v !== 'object' || Array.isArray(v)) return undefined;
  const out: FactorMap = {};
  for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
    if (val == null) out[k] = null;
    else if (typeof val === 'number') out[k] = Number.isFinite(val) ? val : null;
    else if (typeof val === 'string') {
      const s = val.trim();
      out[k] = s === '' || s === 'NaN' || s === 'Infinity' || s === '-Infinity' ? null : val;
    } else out[k] = String(val);
  }
  return out;
}

/**
 * 股票/板块代码归一：'sh.600000'、'600000.SH'、600000、1 -> '600000' / '000001'。
 * 去掉市场前缀/后缀后为纯数字则用 dateCode.normalizeCode6 补零；否则保留原字符串并给 warning。
 */
export function normalizeSecurityCode(v: unknown, warnings?: string[]): string {
  if (v == null) return '';
  const raw = String(v).trim();
  if (raw === '') return '';
  const stripped = raw
    .replace(/^(sh|sz|bj)\.?/i, '')
    .replace(/\.?(sh|sz|bj)$/i, '')
    .trim();
  if (/^\d+$/.test(stripped)) return normalizeCode6(stripped);
  warnings?.push(`代码含非标准字符，已保留原样: ${raw}`);
  return raw;
}

function normalizeAssetTypeValue(v: unknown): AssetKind | null {
  if (v == null) return null;
  const s = String(v).trim().toLowerCase();
  if (s === 'board' || s === 'sector' || s === '板块') return 'board';
  if (s === 'stock' || s === '个股') return 'stock';
  return null;
}

/** 是否显式给出了可识别的 type/assetType */
export function hasExplicitAssetType(v: unknown): boolean {
  return normalizeAssetTypeValue(v) !== null;
}

/** spec §4.2.1 type 推断优先级：显式 type/assetType -> 881/885 号段 -> sectorUniverse -> stock */
export function inferAssetType(
  row: { type?: unknown; assetType?: unknown; asset_type?: unknown },
  code: string,
  sectorUniverseCodes?: ReadonlySet<string>,
): AssetKind {
  const explicit =
    normalizeAssetTypeValue(row.type) ??
    normalizeAssetTypeValue(row.assetType) ??
    normalizeAssetTypeValue(row.asset_type);
  if (explicit) return explicit;
  const c6 = /^\d+$/.test(code) ? code.padStart(6, '0') : code;
  if (isBoardCode(c6)) return 'board';
  if (sectorUniverseCodes && sectorUniverseCodes.has(c6)) return 'board';
  return 'stock';
}
