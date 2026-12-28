/** 标的业务类型：个股 / 板块 */
export type AssetKind = 'stock' | 'board';
/** K 线标的类型 */
export type KlineKind = 'stock' | 'index' | 'board';
/** 数据源角色 */
export type Role = 'stocks' | 'indices' | 'boards';

export interface SourceSpec {
  type: string;
  path: string;
}

export type DataSourcesMap = Partial<Record<Role, SourceSpec>>;

export interface MetricItem {
  label: string;
  value: string;
  tone?: 'up' | 'down' | 'neutral';
  hint?: string;
}

export interface PlanMeta {
  id: string;
  label: string;
  /** 规范化自动生成：对应数据文件名（如 'main' -> daily/main.json） */
  fileKey: string;
  metrics?: MetricItem[];
  badges?: string[];
  notes?: string[];
}

export interface Manifest {
  schemaVersion: 1;
  generator: 'back-render';
  normalized: true;
  title: string;
  initCash: number;
  defaultPlan: string;
  plans: PlanMeta[];
  /** 行情硬截止日 'YYYY-MM-DD' */
  dataEndDate: string;
  /** 截断后全部方案 daily 的最早日期 */
  startDate: string;
  /** 截断后全部方案 daily 的最晚日期（恒等于 dataEndDate） */
  endDate: string;
  dataSources?: DataSourcesMap;
  notes?: string[];
  benchmarks?: { label: string; nav: (number | null)[]; dates?: string[] }[];
  layers?: { sector?: boolean; stock?: boolean };
  sectorUniverse?: { code: string; name: string }[];
  /** 板块打分矩阵，values[codeIdx][dateIdx] */
  sectorScores?: {
    label?: string;
    dates: string[];
    codes: string[];
    values: (number | null)[][];
  };
  badges?: string[];
  /** key 为 `${kind}:${code}`，file 为 `data/kline/<kind>_<code>.js` */
  klineIndex?: Record<string, { name: string; startDate: string; endDate: string; file: string }>;
}

export interface DailyRow {
  date: string;
  equity: number | null;
  cash?: number | null;
  mktValue?: number | null;
  posRatio?: number | null;
  dayReturn?: number | null;
}

export type FactorMap = Record<string, number | string | null>;

export interface PositionItem {
  type: AssetKind;
  code: string;
  name?: string;
  shares?: number | null;
  weight?: number | null;
  costPrice?: number | null;
  statusNote?: string;
  sectorCode?: string;
  sectorName?: string;
  factors?: FactorMap;
}

/** 截至该日收盘的完整持仓快照（稀疏存储） */
export interface PositionSnapshot {
  date: string;
  items: PositionItem[];
}

export interface CandidateItem {
  type?: AssetKind;
  code: string;
  name?: string;
  score?: number | null;
  rank?: number | null;
  factors?: FactorMap;
}

export interface CandidateSnapshot {
  date: string;
  items: CandidateItem[];
}

export type EventSide = 'buy' | 'sell' | 'dividend' | 'block' | 'info';

export interface ReplayEvent {
  date: string;
  side?: EventSide;
  type?: string;
  code?: string;
  name?: string;
  msg: string;
}

/** spec §5.2 白名单字段（跨期未平仓时 sellDate/sellPrice/pnlNet/retNet/divCash/holdDays/exitReason 均为 null） */
export interface Trade {
  id?: string;
  type?: 'stock' | 'board';
  code: string;
  name?: string;
  buyDate: string;
  sellDate?: string | null;
  buyPrice?: number | null;
  sellPrice?: number | null;
  shares?: number | null;
  pnlNet?: number | null;
  retNet?: number | null;
  divCash?: number | null;
  holdDays?: number | null;
  exitReason?: string | null;
  sectorCode?: string;
  sectorName?: string;
}

export interface KBar {
  date: string;
  open: number | null;
  high: number | null;
  low: number | null;
  close: number | null;
  volume?: number | null;
  amount?: number | null;
  turn?: number | null;
  preclose?: number | null;
}

export interface KlinePayload {
  kind: KlineKind;
  code: string;
  name: string;
  dates: string[];
  /** 与 dates 严格等长且 bars[i].date === dates[i]，只含实际有行情的 bar（非 null） */
  bars: KBar[];
  extra?: {
    score?: (number | null)[];
    rank?: (number | null)[];
  };
}

/** totalAmt/mainAmt 为原始单位「元」（由 market/service 统一除以 1e8 转为亿元后给前端） */
export interface MarketDailyRow {
  date: string;
  totalAmt: number | null;
  mainAmt: number | null;
  upCnt: number | null;
  downCnt: number | null;
  flatCnt: number | null;
}

export interface MarketPayload {
  dates: string[];
  hs300Close: (number | null)[];
  hs300Pct: (number | null)[];
  shIndexClose: (number | null)[];
  shIndexPct: (number | null)[];
  /** 单位：亿元 */
  totalAmt: (number | null)[];
  /** 单位：亿元 */
  mainAmt: (number | null)[];
  upCnt: (number | null)[];
  downCnt: (number | null)[];
  partial: boolean;
}
