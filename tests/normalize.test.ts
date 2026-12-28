import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  compressPositions,
  compressCandidates,
  deriveDailyPositions,
  positionsAtDate,
} from '../src/normalize/positions';
import { positionsAtDate as sharedPositionsAtDate, candidatesAtDate } from '../src/shared/snapshots';
import { normalizePayload, writeNormalizedRun } from '../src/normalize/normalize';
import { loadCsvRows, payloadFromCsvFiles } from '../src/normalize/csv';
import { FIELD_ALIASES, mapRowFields } from '../src/normalize/fields';
import type { Trade } from '../src/shared/types';

const tmpDirs: string[] = [];
function makeTmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'br-test-'));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function readJsonFile<T = any>(file: string): T {
  return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
}

const OPEN_TRADE_NULL_KEYS = [
  'sellDate',
  'sellPrice',
  'pnlNet',
  'retNet',
  'exitReason',
  'divCash',
  'holdDays',
] as const;

const SELL_AMOUNT_LEAK_KEYS = ['sell_amount', 'sell_comm', 'stamp_tax', 'sell_signal_date'];

it('factors changing every day produces one snapshot per distinct day and restores losslessly', () => {
  const pos: any[] = [];
  for (let i = 0; i < 10; i++) {
    pos.push({ date: `2023-01-${String(i + 2).padStart(2, '0')}`, code: 1, shares: 100,
      statusNote: i >= 4 ? '明日拟卖' : '持有', factors: { 得分: i }, close: 10 + i, pnlPct: i / 100 });
  }
  const dates = pos.map(p => p.date);
  const snaps = compressPositions(dates, pos);
  expect(snaps.length).toBe(10); // factors 每天变 -> 每天都是新签名
  for (const d of dates) {
    const got = positionsAtDate(snaps, d);
    const rawRow = pos.find(p => p.date === d)!;
    expect(got).toHaveLength(1);
    expect(got[0].statusNote).toBe(rawRow.statusNote);
    expect(got[0].factors).toEqual(rawRow.factors);
    expect((got[0] as any).close).toBeUndefined();
    expect((got[0] as any).pnlPct).toBeUndefined();
  }
});

it('constant factors with statusNote change on day 5 compresses to 2 snapshots', () => {
  const dates = Array.from({ length: 10 }, (_, i) => `2023-02-${String(i + 1).padStart(2, '0')}`);
  const pos = dates.map((date, i) => ({ date, code: 600000, shares: 100,
    statusNote: i >= 4 ? '明日拟卖' : '持有', factors: { 得分: 7 } }));
  const snaps = compressPositions(dates, pos);
  expect(snaps.length).toBe(2);
  expect(positionsAtDate(snaps, dates[3])[0].statusNote).toBe('持有');
  expect(positionsAtDate(snaps, dates[4])[0].statusNote).toBe('明日拟卖');
  expect(positionsAtDate(snaps, '2023-01-31')).toEqual([]); // 早于首个快照日
});

describe('快照还原纯函数与稀疏压缩边界', () => {
  it('positionsAtDate/candidatesAtDate 二分语义：空数组、早于首日、区间命中、晚于末日', () => {
    expect(sharedPositionsAtDate([], '2023-01-01')).toEqual([]);
    expect(positionsAtDate([], '2023-01-01')).toEqual([]);
    expect(candidatesAtDate([], '2023-01-01')).toEqual([]);
    const posSnaps = [
      { date: '2023-02-01', items: [{ type: 'stock' as const, code: '600000', shares: 10 }] },
      { date: '2023-02-05', items: [{ type: 'stock' as const, code: '000001', shares: 20 }] },
    ];
    expect(positionsAtDate(posSnaps, '2023-01-31')).toEqual([]);
    expect(positionsAtDate(posSnaps, '2023-02-01')).toHaveLength(1);
    expect(positionsAtDate(posSnaps, '2023-02-03')[0].code).toBe('600000');
    expect(positionsAtDate(posSnaps, '2023-02-05')[0].code).toBe('000001');
    expect(positionsAtDate(posSnaps, '2023-02-28')[0].code).toBe('000001');

    const candSnaps = [
      { date: '2023-02-01', items: [{ type: 'board' as const, code: '881140', score: 1 }] },
      { date: '2023-02-06', items: [{ type: 'board' as const, code: '881101', score: 9 }] },
    ];
    expect(candidatesAtDate(candSnaps, '2023-02-01')[0].score).toBe(1);
    expect(candidatesAtDate(candSnaps, '2023-02-05')[0].code).toBe('881140');
    expect(candidatesAtDate(candSnaps, '2023-02-06')[0].score).toBe(9);
    expect(candidatesAtDate(candSnaps, '2023-01-01')).toEqual([]);
  });

  it('兼容 PositionSnapshot[]（{date, items}）输入：沿用最近快照、早于首快照为空仓、逐股明细不跨日沿用', () => {
    const dates = ['2023-03-01', '2023-03-02', '2023-03-03', '2023-03-06', '2023-03-07'];
    const sparse = [
      { date: '2023-03-02', items: [{ type: 'stock' as const, code: '600000', shares: 100 }] },
    ];
    const snaps = compressPositions(dates, sparse);
    expect(positionsAtDate(snaps, '2023-03-01')).toEqual([]); // 早于首个快照
    expect(positionsAtDate(snaps, '2023-03-02')[0].code).toBe('600000');
    expect(positionsAtDate(snaps, '2023-03-03')[0].code).toBe('600000'); // 未给快照日沿用上一快照（停牌日场景）
    expect(positionsAtDate(snaps, '2023-03-07')[0].code).toBe('600000');

    // 逐股明细：某天无该股明细即当日不持有该股（不跨日沿用）
    const flat = [{ date: '2023-03-01', code: '600000', shares: 100 }];
    const flatSnaps = compressPositions(dates, flat);
    expect(positionsAtDate(flatSnaps, '2023-03-01')).toHaveLength(1);
    expect(positionsAtDate(flatSnaps, '2023-03-02')).toEqual([]);
  });

  it('随机多股票多字段无损属性测试（保留字段 100% 还原，(type,code) 唯一，close/pnlPct 不落盘）', () => {
    const base = Date.UTC(2022, 3, 1);
    const dates = Array.from({ length: 60 }, (_, i) => new Date(base + i * 86400000).toISOString().slice(0, 10));
    const codes = ['600000', '000001', '300750', '881140'];
    const pos: any[] = [];
    // 用确定性伪随机（LCG），避免测试不可复现
    let seed = 42;
    const rand = () => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed / 2147483648;
    };
    for (const d of dates) {
      for (const code of codes) {
        if (rand() < 0.25) continue; // 当日未持有
        pos.push({
          date: d,
          type: code.startsWith('881') ? 'board' : 'stock',
          code,
          name: `N_${code}`,
          shares: rand() < 0.1 ? null : Math.floor(rand() * 1000),
          weight: Number(rand().toFixed(4)),
          costPrice: Number((5 + rand() * 50).toFixed(2)),
          statusNote: rand() < 0.2 ? '明日拟卖' : '持有',
          sectorCode: '881140',
          sectorName: '银行',
          factors: { 动量: Number(rand().toFixed(3)), 标签: rand() < 0.5 ? 'A' : 'B' },
          close: 12.3,
          pnlPct: 0.05,
        });
      }
    }
    const snaps = compressPositions(dates, pos);
    expect(snaps.length).toBeGreaterThan(1);
    expect(snaps.length).toBeLessThanOrEqual(dates.length);
    for (const s of snaps) {
      expect(s.date <= dates[dates.length - 1]).toBe(true);
      const keys = new Set(s.items.map((it) => `${it.type}:${it.code}`));
      expect(keys.size).toBe(s.items.length);
      for (const item of s.items) {
        expect((item as any).close).toBeUndefined();
        expect((item as any).pnlPct).toBeUndefined();
      }
    }
    for (const d of dates) {
      const got = positionsAtDate(snaps, d);
      const expected = pos.filter((p) => p.date === d);
      expect(got).toHaveLength(expected.length);
      for (const raw of expected) {
        const r = got.find((it) => it.code === raw.code)!;
        expect(r).toBeDefined();
        for (const k of ['type', 'code', 'name', 'shares', 'weight', 'costPrice', 'statusNote', 'sectorCode', 'sectorName', 'factors']) {
          expect((r as any)[k], `${d} ${raw.code} ${k}`).toEqual(raw[k]);
        }
      }
    }
    // candidates 的 score/rank 变化也触发新快照
    const candDates = dates.slice(0, 10);
    const candInput = candDates.map((date, i) => ({
      date, code: '600000', type: 'stock', score: i < 5 ? 10 : 20, rank: 1, factors: { a: 1 },
    }));
    const candSnaps = compressCandidates(candDates, candInput);
    expect(candSnaps.length).toBe(2);
    expect(candidatesAtDate(candSnaps, candDates[4])[0].score).toBe(10);
    expect(candidatesAtDate(candSnaps, candDates[5])[0].score).toBe(20);
  });
});

describe('deriveDailyPositions（Review Focus #5）与 trades 反推持仓', () => {
  it('同日同代码两笔买入各 100 股合并为 1 项且股数非负，同日先卖后买也不重复', () => {
    const dates = ['2023-05-01', '2023-05-02', '2023-05-03', '2023-05-04'];
    const trades: Trade[] = [
      { code: '600000', buyDate: '2023-05-01', buyPrice: 10, shares: 100 },
      { code: '600000', buyDate: '2023-05-01', buyPrice: 11, shares: 100 },
    ];
    const r1 = deriveDailyPositions(dates, trades);
    expect(r1.dailyItems).toHaveLength(dates.length);
    const d0 = r1.dailyItems[0].filter((it) => it.code === '600000');
    expect(d0).toHaveLength(1);
    expect(d0[0].shares).toBe(200);
    expect(d0[0].shares!).toBeGreaterThanOrEqual(0);
    expect(r1.dailyItems[1].filter((it) => it.code === '600000')).toHaveLength(1);

    const sellFirstTrades: Trade[] = [
      { code: '600000', buyDate: '2023-05-01', buyPrice: 10, shares: 100, sellDate: '2023-05-02' },
      { code: '600000', buyDate: '2023-05-02', buyPrice: 12, shares: 200 },
    ];
    const r2 = deriveDailyPositions(dates, sellFirstTrades);
    const d2 = r2.dailyItems[1].filter((it) => it.code === '600000');
    expect(d2).toHaveLength(1);
    expect(d2[0].shares!).toBeGreaterThanOrEqual(0);
    expect(d2[0].shares).toBe(200);
  });

  it('持仓口径 buyDate 当日收盘持有、sellDate 当日收盘不持有、sellDate null 一直持有；卖超夹紧为 0 并写 warning', () => {
    const dates = ['2023-06-01', '2023-06-02', '2023-06-05', '2023-06-06'];
    const trades: Trade[] = [
      { code: '000001', buyDate: '2023-06-01', buyPrice: 8, shares: 300, sellDate: '2023-06-05' },
      { code: '881140', buyDate: '2023-06-02', buyPrice: 100, shares: 50 },
    ];
    const r = deriveDailyPositions(dates, trades);
    // 06-01 收盘持有 000001
    expect(r.dailyItems[0].map((it) => it.code)).toContain('000001');
    // 06-02 收盘两只都持有；881140 未给 type 推断 board
    const d1Board = r.dailyItems[1].find((it) => it.code === '881140');
    expect(d1Board?.type).toBe('board');
    // 06-05 sellDate 当日收盘不持有 000001，但仍持有 881140
    expect(r.dailyItems[2].map((it) => it.code)).toEqual(['881140']);
    // 06-06 仍持有未平仓 881140
    expect(r.dailyItems[3].map((it) => it.code)).toEqual(['881140']);

    const overSell: Trade[] = [
      { code: '600000', buyDate: '2023-06-01', sellDate: '2023-06-02', shares: 100 },
      { code: '600000', buyDate: '2023-06-05', sellDate: '2023-06-02', shares: 100 }, // 脏数据区间倒挂触发负股数
    ];
    const rOver = deriveDailyPositions(dates, overSell);
    for (const items of rOver.dailyItems) {
      for (const it of items) expect(it.shares ?? 0).toBeGreaterThanOrEqual(0);
    }
    expect(rOver.warnings.length).toBeGreaterThan(0);
  });
});

describe('Final fix：有效净值校验与持仓类型归一去重', () => {
  it('所有 equity/nav 均无效时按方案抛中文错，不生成假报告', () => {
    expect(() => normalizePayload({
      byPlan: {
        broken: { daily: [{ date: '2023-01-03', equity: null }, { date: '2023-01-04', equity: 'not-a-number' }] },
      },
    })).toThrow(/broken.*缺少有效净值\/权益数据.*equity\/nav.*--col-map/);
  });

  it('首日 equity 无效而次日有效时 initCash 取首个有效值、保留 null 并写 warning', () => {
    const bundle = normalizePayload({
      daily: [{ date: '2023-01-03', equity: null }, { date: '2023-01-04', equity: 120000 }],
    });
    expect(bundle.manifest.initCash).toBe(120000);
    expect((bundle.files['daily/main.json'] as any[]).map((r) => r.equity)).toEqual([null, 120000]);
    expect(bundle.warnings.some((w) => w.includes('main') && w.includes('1') && w.includes('权益缺失'))).toBe(true);
  });

  it('同日板块持仓一条显式 type、一条省略 type 时先归一再去重', () => {
    const snaps = compressPositions(['2023-01-03'], [
      { date: '2023-01-03', code: '881140', type: 'board', shares: 100 },
      { date: '2023-01-03', code: '881140', shares: 200 },
    ]);
    expect(snaps).toHaveLength(1);
    expect(snaps[0].items).toHaveLength(1);
    expect(snaps[0].items[0]).toMatchObject({ type: 'board', code: '881140', shares: 200 });
  });
});

describe('normalizePayload：类型推断、脏数据清洗与字段别名', () => {
  it('code 为 881140 无 type 推断为 board 且 layers.sector=true；000001 推断为 stock', () => {
    const boardOnly = normalizePayload({
      daily: [
        { date: '2023-01-03', equity: 100000 },
        { date: '2023-01-04', equity: 101000 },
      ],
      trades: [{ code: '881140', buy_date: '2023-01-03', buy_fill_price: 1000, shares: 10, ind_code: '881140', ind_name: '半导体' }],
    });
    expect(boardOnly.manifest.layers?.sector).toBe(true);
    expect(boardOnly.manifest.layers?.stock).toBe(false);
    const boardPositions = boardOnly.files['positions/main.json'] as any[];
    expect(boardPositions.length).toBeGreaterThan(0);
    expect(boardPositions[0].items[0].type).toBe('board');
    expect(boardPositions[0].items[0].sectorName).toBe('半导体');
    const boardTrades = boardOnly.files['trades/main.json'] as any[];
    expect(boardTrades[0].type).toBe('board');
    expect(boardTrades[0].sectorCode).toBe('881140');
    expect(boardOnly.warnings.some((w) => w.includes('板块'))).toBe(true);

    const stockOnly = normalizePayload({
      daily: [{ date: '2023-01-03', equity: 100000 }],
      trades: [{ code: '000001', buyDate: '2023-01-03', buy_price: 9.8, shares: 100 }],
    });
    expect(stockOnly.manifest.layers?.stock).toBe(true);
    expect(stockOnly.manifest.layers?.sector).toBe(false);
    const st = (stockOnly.files['trades/main.json'] as any[])[0];
    expect(st.type).toBe('stock');
    expect(st.code).toBe('000001');
    // costPrice 默认取 buyPrice 而非含佣总成本
    const stPos = (stockOnly.files['positions/main.json'] as any[])[0].items[0];
    expect(stPos.costPrice).toBe(9.8);
  });

  it('脏输入清洗 NaN/Infinity/字符串 NaN → null、日期与代码多形态归一、乱序排序与重复去重 warning', () => {
    const bundle = normalizePayload({
      planId: 'main',
      daily: [
        { date: '2023/01/05', equity: 105000, cash: NaN, posRatio: 'NaN' },
        { date: 20230103, equity: 100000, cash: 5000, pos_ratio: 0.5 },
        { date: '2023-01-04 00:00:00', equity: 101000, cash: Infinity },
        { date: '2023-01-05', equity: 106000, mktValue: -Infinity, dayReturn: 0.01 }, // 同日重复保留最后一条
        { date: '2023-01-06', equity: 107000 },
      ],
      positions: [
        { date: '2023-01-03', code: 1, shares: 100, buy_price: 10 },
        { date: '2023-01-03', code: '1', shares: 100, cost_price: 10.5 }, // 同日同标的归一后去重（不重复出现 000001）
        { date: '2023-01-04', code: 'sz.000001', shares: 100, status_note: '正常' },
        { date: '2023-01-04', code: 'sh.600000', shares: 200, weight: NaN },
      ],
    });
    const daily = bundle.files['daily/main.json'] as any[];
    expect(daily.map((d) => d.date)).toEqual(['2023-01-03', '2023-01-04', '2023-01-05', '2023-01-06']);
    expect(daily[0].cash).toBe(5000);
    expect(daily[0].posRatio).toBe(0.5);
    expect(daily[1].cash).toBeNull();
    expect(daily[2].equity).toBe(106000); // 同日保留最后一条
    expect(daily[2].mktValue).toBeNull();
    expect(daily[0].cash).not.toBeNaN();
    expect(bundle.warnings.some((w) => w.includes('重复') || w.includes('去重'))).toBe(true);

    const posSnaps = bundle.files['positions/main.json'] as any[];
    expect(posSnaps[0].items).toHaveLength(1); // code 1 与 '1' 归一后同日不重复
    expect(posSnaps[0].items[0].code).toBe('000001'); // 严禁变成 '1'
    expect(posSnaps[0].items[0].costPrice).toBe(10.5); // 显式 cost_price 优先于 buy_price
    expect(posSnaps[1].items.map((it: any) => it.code).sort()).toEqual(['000001', '600000']);
    const buyFallbackPos = normalizePayload({
      daily: [{ date: '2023-01-03', equity: 100 }],
      positions: [{ date: '2023-01-03', code: '600000', shares: 10, buy_price: 9.8, cost_total: 1050 }],
    });
    expect((buyFallbackPos.files['positions/main.json'] as any[])[0].items[0].costPrice).toBe(9.8);
    for (const s of posSnaps) {
      for (const it of s.items) {
        expect(it.close).toBeUndefined();
        expect(it.pnlPct).toBeUndefined();
      }
    }
    // code 为 '1' 时不会出现未补零代码
    const codes = posSnaps.flatMap((s: any) => s.items.map((it: any) => it.code));
    expect(codes).not.toContain('1');
  });

  it('snake_case 字段别名 buy_date、buy_fill_price、ind_code、pos_ratio 及 colMap 正确映射', () => {
    expect(Array.isArray(FIELD_ALIASES.trades.buyDate)).toBe(true);
    expect(FIELD_ALIASES.trades.sell_amount).toBeUndefined();
    expect(Object.keys(FIELD_ALIASES.trades).sort()).toEqual([
      'buyDate', 'buyPrice', 'code', 'divCash', 'exitReason', 'holdDays', 'id', 'name',
      'pnlNet', 'retNet', 'sectorCode', 'sectorName', 'sellDate', 'sellPrice', 'shares', 'type',
    ]);

    const bundle = normalizePayload({
      daily: [{ date: '2023-01-03', equity: 100000, pos_ratio: 0.8 }, { date: '2023-01-05', equity: 101000 }],
      trades: [{
        证券代码: '600000', 名称: '浦发银行', buy_date: '2023/01/03', buy_fill_price: '9.5',
        sell_date: '2023-01-05', sell_fill_price: 10, shares: 200, ind_code: '881140', ind_name: '银行',
        exit_reason: '止盈', pnl_net: 100, hold_days: 2,
      }],
    });
    expect((bundle.files['daily/main.json'] as any[])[0].posRatio).toBe(0.8);
    const t = (bundle.files['trades/main.json'] as any[])[0];
    expect(t.code).toBe('600000');
    expect(t.name).toBe('浦发银行');
    expect(t.buyDate).toBe('2023-01-03');
    expect(t.buyPrice).toBe(9.5);
    expect(t.sellDate).toBe('2023-01-05');
    expect(t.sellPrice).toBe(10);
    expect(t.sectorCode).toBe('881140');
    expect(t.sectorName).toBe('银行');
    expect(t.exitReason).toBe('止盈');
    expect(t.pnlNet).toBe(100);
    expect(t.holdDays).toBe(2);

    const cm = mapRowFields({ 交易日期: '2023-01-03', 自定义净值: 123456 }, 'daily', { date: '交易日期', equity: '自定义净值' });
    expect(cm.date).toBe('2023-01-03');
    expect(cm.equity).toBe(123456);
    // spec §5.3：列名匹配不区分大小写、空格与下划线
    const cm2 = mapRowFields({ BUY_DATE: '2023-01-03', 'Buy Price': '12.3', 'IND CODE': '881140' }, 'trades');
    expect(cm2.buyDate).toBe('2023-01-03');
    expect(cm2.buyPrice).toBe('12.3');
    expect(cm2.sectorCode).toBe('881140');
  });

  it('多方案平铺带 plan 字段 + 空 positions 数组不会凭空多出 main 方案', () => {
    const b = normalizePayload({
      daily: [
        { date: '2023-01-03', plan: 'P1', equity: 100 },
        { date: '2023-01-03', plan: 'P3', equity: 200 },
      ],
      positions: [],
      candidates: [],
      events: [],
    });
    expect(b.manifest.plans.map((p) => p.id).sort()).toEqual(['P1', 'P3']);
  });

  it('sectorUniverse 与 layers 显式覆盖、默认 planId/title/defaultPlan', () => {
    const b = normalizePayload({
      title: '我的回测',
      plan: 'P_CUSTOM',
      layers: { sector: false, stock: true },
      sectorUniverse: [{ code: '881140', name: '半导体' }],
      daily: [{ date: '2023-01-03', equity: 100 }],
      trades: [{ code: '600519', buyDate: '2023-01-03' }], // 在 sectorUniverse 中但代码不属 881/885 -> stock
    });
    expect(b.manifest.title).toBe('我的回测');
    expect(b.manifest.defaultPlan).toBe('P_CUSTOM');
    expect(b.manifest.plans).toHaveLength(1);
    expect(b.manifest.plans[0].id).toBe('P_CUSTOM');
    expect(b.manifest.layers).toEqual({ sector: false, stock: true });

    const b2 = normalizePayload({
      sectorUniverse: [{ code: '880001', name: '自定义板块' }],
      daily: [{ date: '2023-01-03', equity: 100 }],
      positions: [{ date: '2023-01-03', code: '880001', shares: 10 }],
    });
    expect(b2.manifest.layers?.sector).toBe(true);
    const it0 = (b2.files['positions/main.json'] as any[])[0].items[0];
    expect(it0.type).toBe('board');
  });
});

describe('normalizePayload：多方案与三种输入组织形式、fileKey 规则', () => {
  it('byPlan 字典生成每个方案固定 5 个文件，manifest.plans 长度与 fileKey 正确', () => {
    const bundle = normalizePayload({
      byPlan: {
        P1: { label: '方案一', daily: [{ date: '2023-01-03', equity: 100 }, { date: '2023-01-04', equity: 102 }] },
        P3: { label: '方案三', daily: [{ date: '2023-01-03', equity: 200 }, { date: '2023-01-04', equity: 204 }] },
      },
    });
    expect(bundle.manifest.plans).toHaveLength(2);
    expect(bundle.manifest.plans.map((p) => p.id).sort()).toEqual(['P1', 'P3']);
    for (const p of bundle.manifest.plans) {
      expect(p.fileKey).toBeTruthy();
      expect(p.label).toBeTruthy();
      for (const prefix of ['daily', 'positions', 'candidates', 'events', 'trades']) {
        const key = `${prefix}/${p.fileKey}.json`;
        expect(bundle.files).toHaveProperty(key);
        expect(Array.isArray(bundle.files[key])).toBe(true);
      }
    }
    expect(bundle.manifest.defaultPlan).toBe('P1');
    expect(bundle.manifest.startDate).toBe('2023-01-03');
    expect(bundle.manifest.endDate).toBe('2023-01-04');
    expect(bundle.manifest.dataEndDate).toBe('2023-01-04');
  });

  it('daily 行内嵌 positions/events/top_ind（带 plan 字段的多方案 daily_snapshots 风格）自动拆分', () => {
    const raw = {
      daily: [
        {
          date: '2023-02-01', plan: 'P1', equity: 100000,
          positions: [{ code: '600000', name: '浦发银行', shares: 1000, close: 10.5, pnlPct: 0.02 }],
          events: [{ side: 'buy', code: '600000', msg: '买入浦发银行' }],
          top_ind: [{ ind_code: '881140', ind_name: '半导体', score: 88.5, rank: 1 }],
        },
        {
          date: '2023-02-01', plan: 'P3', equity: 200000,
          positions: [{ code: '881101', name: '种植业', shares: 500 }],
          events: [{ side: 'info', msg: 'P3 调仓说明' }],
          top_ind: [{ ind_code: '881102', ind_name: '养殖业', score: 70, rank: 2 }],
        },
        {
          date: '2023-02-02', plan: 'P1', equity: 101000,
          positions: [{ code: '600000', name: '浦发银行', shares: 1000 }],
          events: [{ side: 'sell', code: '600000', msg: '减仓' }],
          top_ind: [{ ind_code: '881140', ind_name: '半导体', score: 80, rank: 3 }],
        },
      ],
    };
    const bundle = normalizePayload(raw);
    expect(bundle.manifest.plans).toHaveLength(2);
    expect(bundle.manifest.plans.map((p) => p.id).sort()).toEqual(['P1', 'P3']);
    for (const p of bundle.manifest.plans) {
      for (const prefix of ['daily', 'positions', 'candidates', 'events', 'trades']) {
        expect(Array.isArray(bundle.files[`${prefix}/${p.fileKey}.json`])).toBe(true);
      }
    }
    const p1 = bundle.manifest.plans.find((p) => p.id === 'P1')!;
    const c1 = bundle.files[`candidates/${p1.fileKey}.json`] as any[];
    expect(c1.length).toBeGreaterThan(0);
    expect(c1[0].date).toBe('2023-02-01');
    const boardCand = c1[0].items.find((it: any) => it.code === '881140');
    expect(boardCand).toBeDefined();
    expect(boardCand.type).toBe('board');
    expect(boardCand.name).toBe('半导体');
    expect(boardCand.score).toBe(88.5);
    expect(boardCand.rank).toBe(1);

    const ev1 = bundle.files[`events/${p1.fileKey}.json`] as any[];
    expect(ev1.map((e) => e.msg)).toEqual(['买入浦发银行', '减仓']);
    expect(ev1[0].date).toBe('2023-02-01');

    const pos1 = bundle.files[`positions/${p1.fileKey}.json`] as any[];
    expect(pos1[0].items[0].code).toBe('600000');
    expect(pos1[0].items[0].close).toBeUndefined();
    expect(pos1[0].items[0].pnlPct).toBeUndefined();

    // 显式 positions 字段优先于内嵌 positions
    const explicitFirst = normalizePayload({
      positions: [{ date: '2023-02-01', code: '000002', shares: 10 }],
      daily: [{
        date: '2023-02-01', equity: 100,
        positions: [{ code: '600000', shares: 999 }],
        top_ind: [{ ind_code: '881140', name: 'x', score: 1 }],
      }],
    });
    const pExp = (explicitFirst.files['positions/main.json'] as any[])[0].items;
    expect(pExp).toHaveLength(1);
    expect(pExp[0].code).toBe('000002');
  });

  it('plans 元数据并集与平铺 plan 分组不丢方案；非 ASCII planId 的 fileKey 映射唯一', () => {
    const bundle = normalizePayload({
      title: '多方案标题',
      plans: [{ id: 'P_ALPHA', label: 'Alpha', badges: ['盲测'], fileKey: 'ignored_old' } as any],
      daily: [
        { date: '2023-01-03', plan: 'P_ALPHA', equity: 100 },
        { date: '2023-01-03', plan: '方案甲', equity: 200 },
        { date: '2023-01-04', plan: '方案甲', equity: 210 },
        { date: '2023-01-03', plan: 'plan1', equity: 300 }, // 与自动生成 plan1 潜在冲突
      ],
      trades: [{ plan: '方案甲', code: '600000', buy_date: '2023-01-03' }],
    });
    const ids = bundle.manifest.plans.map((p) => p.id);
    expect(ids).toHaveLength(3);
    expect(ids).toContain('P_ALPHA');
    expect(ids).toContain('方案甲');
    expect(ids).toContain('plan1');
    const fks = bundle.manifest.plans.map((p) => p.fileKey);
    expect(new Set(fks).size).toBe(3);
    for (const fk of fks) expect(fk).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(bundle.manifest.plans.find((p) => p.id === 'P_ALPHA')!.fileKey).toBe('P_ALPHA');
    expect(bundle.manifest.plans.find((p) => p.id === 'P_ALPHA')!.label).toBe('Alpha');
    expect(bundle.manifest.plans.find((p) => p.id === 'P_ALPHA')!.badges).toEqual(['盲测']);
    expect((bundle.files[`trades/${bundle.manifest.plans.find((p) => p.id === '方案甲')!.fileKey}.json`] as any[])).toHaveLength(1);
    for (const p of bundle.manifest.plans) {
      expect(Array.isArray(bundle.files[`trades/${p.fileKey}.json`])).toBe(true);
      expect(Array.isArray(bundle.files[`events/${p.fileKey}.json`])).toBe(true);
    }
  });
});

describe('dataEndDate 全量物理截断（盲测安全底线）', () => {
  const fullDailyDates = [
    '2022-06-27', '2022-06-28', '2022-06-29', '2022-06-30',
    '2022-07-01', '2022-07-04', '2022-07-05', '2022-07-06', '2022-07-07', '2022-07-08',
    '2022-07-11', '2022-07-12', '2022-07-13', '2022-07-14', '2022-07-15',
  ];

  function buildRaw() {
    return {
      dataEndDate: '2022-06-30',
      daily: fullDailyDates.map((date, i) => ({ date, equity: 100000 + i * 100 })),
      positions: fullDailyDates.map((date) => ({ date, code: '600000', shares: 100, statusNote: `持有@${date}` })),
      events: fullDailyDates.map((date, i) => ({ date, msg: `事件${i}`, side: 'info' })),
      candidates: fullDailyDates.map((date) => ({ date, code: '000001', score: 5 })),
      trades: [
        {
          id: 't1', code: '600000', buyDate: '2022-06-20', buyPrice: 10, shares: 100,
          sellDate: '2022-07-05', sellPrice: 12.3, pnlNet: 500, retNet: 0.05,
          exitReason: '未来止损', divCash: 88, holdDays: 99,
          sell_amount: 12345, sell_comm: 5, stamp_tax: 12, sell_signal_date: '2022-07-04',
        },
        {
          id: 't2', code: '000001', buyDate: '2022-06-21', buyPrice: 9,
          sellDate: null, sellPrice: 9.9, exitReason: '脏值', pnlNet: 12, retNet: 0.1, divCash: 3, holdDays: 8,
          stamp_tax: 1,
        },
        {
          id: 't3', code: '300750', buyDate: '2022-06-22', buyPrice: 100, shares: 10,
          sellDate: '2022-06-29', sellPrice: 110, pnlNet: 100, retNet: 0.1,
          exitReason: '正常止盈', divCash: 5, holdDays: 7,
        },
        { id: 't4_future_buy', code: '600519', buyDate: '2022-07-06', sellDate: '2022-07-08', buyPrice: 1800, sellPrice: 1900 },
      ],
      sectorScores: {
        label: '行业分',
        dates: ['2022-06-29', '2022-06-30', '2022-07-01', '2022-07-05'],
        codes: ['881140', '881101'],
        values: [
          [11, 12, 13, 14],
          [21, 22, 23, 24],
        ],
      },
      benchmarks: [
        { label: '自带日期基准', dates: ['2022-06-29', '2022-06-30', '2022-07-01'], nav: [1, 1.1, 1.2] },
        { label: '无日期基准', nav: [1, 1.01, 1.02, 1.03, 1.04, 1.05, 1.06, 1.07, 1.08, 1.09, 1.1, 1.11, 1.12, 1.13, 1.14, 1.15] },
      ],
      klines: [
        {
          kind: 'stock', code: '600000', name: '浦发银行',
          bars: [
            { date: '2022-06-30', open: 10, high: 11, low: 9, close: 10.5 },
            { date: '2022-07-05', open: 11, high: 12, low: 10, close: 12.3 },
          ],
        },
      ],
    };
  }

  it('daily/positions/events/candidates/sectorScores/benchmarks/trades/klines 全部截断且无未来信息泄露', () => {
    const bundle = normalizePayload(buildRaw());
    const m = bundle.manifest;
    expect(m.dataEndDate).toBe('2022-06-30');
    expect(m.startDate).toBe('2022-06-27');
    expect(m.endDate).toBe('2022-06-30');
    expect(bundle.startDate).toBe('2022-06-27');
    expect(bundle.endDate).toBe('2022-06-30');

    const daily = bundle.files['daily/main.json'] as any[];
    expect(daily).toHaveLength(4);
    expect(daily[daily.length - 1].date).toBe('2022-06-30');
    for (const d of daily) expect(d.date <= '2022-06-30').toBe(true);

    for (const prefix of ['positions', 'events', 'candidates']) {
      const arr = bundle.files[`${prefix}/main.json`] as any[];
      expect(arr.length).toBeGreaterThan(0);
      for (const row of arr) expect(row.date <= '2022-06-30').toBe(true);
    }
    // positions 稀疏快照里没有 6/30 当日的 statusNote 丢失：验证还原 6/30 仍是截断前最后状态
    const snaps = bundle.files['positions/main.json'] as any[];
    expect(positionsAtDate(snaps, '2022-06-30')[0].statusNote).toBe('持有@2022-06-30');
    // 未平仓交易推导出的持仓包含两笔持有中交易
    const openPosCodes = positionsAtDate(snaps, '2022-06-30').map((it) => it.code).sort();
    // 显式 positions 给了 600000，显式优先；此处确认显式持仓在截断日存在
    expect(openPosCodes).toEqual(['600000']);

    expect(m.sectorScores!.dates).toEqual(['2022-06-29', '2022-06-30']);
    expect(m.sectorScores!.values).toEqual([
      [11, 12],
      [21, 22],
    ]);
    expect(m.sectorScores!.dates.every((d) => d <= '2022-06-30')).toBe(true);

    expect(m.benchmarks).toHaveLength(2);
    expect(m.benchmarks![0].dates).toEqual(['2022-06-29', '2022-06-30']);
    expect(m.benchmarks![0].nav).toEqual([1, 1.1]);
    expect(m.benchmarks![1].nav).toEqual([1, 1.01, 1.02, 1.03]); // 与默认方案截断后长度一致

    const trades = bundle.files['trades/main.json'] as any[];
    expect(trades.map((t) => t.id)).toEqual(['t1', 't2', 't3']); // buyDate > 截止日剔除

    const t1 = trades[0];
    for (const k of OPEN_TRADE_NULL_KEYS) expect(t1[k]).toBeNull();
    const t2 = trades[1];
    for (const k of OPEN_TRADE_NULL_KEYS) expect(t2[k]).toBeNull();

    const t3 = trades[2];
    expect(t3.sellDate).toBe('2022-06-29');
    expect(t3.sellPrice).toBe(110);
    expect(t3.pnlNet).toBe(100);
    expect(t3.retNet).toBe(0.1);
    expect(t3.exitReason).toBe('正常止盈');
    expect(t3.divCash).toBe(5);
    expect(t3.holdDays).toBe(7);

    for (const t of trades) {
      for (const k of SELL_AMOUNT_LEAK_KEYS) expect(t[k]).toBeUndefined();
      const allowed = new Set([
        'id', 'type', 'code', 'name', 'buyDate', 'sellDate', 'buyPrice', 'sellPrice',
        'shares', 'pnlNet', 'retNet', 'divCash', 'holdDays', 'exitReason', 'sectorCode', 'sectorName',
      ]);
      for (const k of Object.keys(t)) expect(allowed.has(k), `多余字段泄露: ${k}`).toBe(true);
    }

    const k = bundle.files['klines/stock_600000.json'] as any;
    expect(k.bars).toHaveLength(1);
    expect(k.bars[0].date).toBe('2022-06-30');
    expect(bundle.warnings.some((w) => w.includes('K 线') || w.includes('kline') || w.includes('超'))).toBe(true);
  });

  it('trades 反推持仓跨期交易：截断后视为持有中，不会在未来 sellDate 消失', () => {
    const bundle = normalizePayload({
      dataEndDate: '2022-06-30',
      daily: fullDailyDates.map((date) => ({ date, equity: 100 })),
      trades: [
        { code: '600000', buyDate: '2022-06-27', buyPrice: 10, shares: 100, sellDate: '2022-07-05', sellPrice: 12 },
        { code: '881140', buyDate: '2022-06-28', buyPrice: 1000, shares: 10, sellDate: null },
      ],
    });
    const snaps = bundle.files['positions/main.json'] as any[];
    for (const d of ['2022-06-28', '2022-06-29', '2022-06-30']) {
      const codes = positionsAtDate(snaps, d).map((it) => it.code).sort();
      expect(codes).toEqual(['600000', '881140']);
    }
    // 默认 dataEndDate = max(daily.date) 时不截断：sellDate 在卖出前持有、卖出日不持有
    const noCut = normalizePayload({
      daily: fullDailyDates.map((date) => ({ date, equity: 100 })),
      trades: [{ code: '600000', buyDate: '2022-06-27', buyPrice: 10, shares: 100, sellDate: '2022-07-05', sellPrice: 12 }],
    });
    expect(noCut.manifest.dataEndDate).toBe('2022-07-15');
    const s2 = noCut.files['positions/main.json'] as any[];
    expect(positionsAtDate(s2, '2022-07-04')).toHaveLength(1);
    expect(positionsAtDate(s2, '2022-07-05')).toEqual([]);
  });

  it('显式 dataEndDate 晚于 max(daily.date) 取 min；早于起始日或某方案 daily 被清空时抛中文错', () => {
    const later = normalizePayload({
      dataEndDate: '2023-12-31',
      daily: [{ date: '2023-01-03', equity: 100 }, { date: '2023-01-04', equity: 101 }],
    });
    expect(later.manifest.dataEndDate).toBe('2023-01-04');

    expect(() =>
      normalizePayload({
        dataEndDate: '2022-01-01',
        daily: [{ date: '2023-01-03', equity: 100 }],
      }),
    ).toThrow(/[\u4e00-\u9fa5]/);

    // 单方案在 dataEndDate 前无 daily（多方案中某个方案为空）同样报错
    expect(() =>
      normalizePayload({
        dataEndDate: '2022-06-30',
        byPlan: {
          P1: { daily: [{ date: '2022-06-29', equity: 100 }] },
          P3: { daily: [{ date: '2022-07-05', equity: 100 }] },
        },
      }),
    ).toThrow(/[\u4e00-\u9fa5]/);
  });
});

describe('单位净值与金额模式、自带 klines 多形态', () => {
  it('单位净值未给 initCash 默认 1_000_000 并写 notes；显式 initCash 优先；金额模式取排序后首日 equity', () => {
    const unit = normalizePayload({
      daily: [
        { date: '2023-01-04', nav: 1.05 },
        { date: '2023-01-03', nav: 1.0 },
        { date: '2023-01-05', nav: 1.1 },
      ],
    });
    expect(unit.manifest.initCash).toBe(1_000_000);
    const ud = unit.files['daily/main.json'] as any[];
    expect(ud[0].equity).toBe(1.0 * 1_000_000);
    expect(ud[1].equity).toBe(1.05 * 1_000_000);
    expect(unit.manifest.notes?.some((n) => n.includes('净值') && n.includes('100 万'))).toBe(true);

    const unitExplicitCash = normalizePayload({
      initCash: 200000,
      daily: [{ date: '2023-01-03', nav: 1.25 }],
    });
    expect(unitExplicitCash.manifest.initCash).toBe(200000);
    expect((unitExplicitCash.files['daily/main.json'] as any[])[0].equity).toBe(250000);

    // 显式 navIsUnit 标记（即使列名是 equity 但值为单位净值）
    const flagged = normalizePayload({
      navIsUnit: true,
      daily: [{ date: '2023-01-03', equity: 1.2 }],
    });
    expect(flagged.manifest.initCash).toBe(1_000_000);
    expect((flagged.files['daily/main.json'] as any[])[0].equity).toBe(1.2 * 1_000_000);

    const amount = normalizePayload({
      daily: [{ date: '2023-01-04', equity: 51000 }, { date: '2023-01-03', equity: 50000 }],
    });
    expect(amount.manifest.initCash).toBe(50000);
    expect((amount.files['daily/main.json'] as any[])[0].equity).toBe(50000);
  });

  it('klines 映射形式写入 klines/<kind>_<code>.json 并截断超期 bar', () => {
    const bundle = normalizePayload({
      dataEndDate: '2023-01-04',
      daily: [{ date: '2023-01-03', equity: 100 }, { date: '2023-01-04', equity: 101 }],
      klines: {
        stock_600000: {
          name: '浦发银行',
          bars: [
            { date: '2023-01-04', open: 10, high: 11, low: 9, close: 10.5, volume: 100 },
            { date: '2023-01-05', open: 11, high: 12, low: 10, close: 11.5, volume: 200 },
          ],
        },
        board_881140: [
          { date: '2023-01-03', open: 1000, high: 1010, low: 990, close: 1005 },
        ],
      },
    });
    const s = bundle.files['klines/stock_600000.json'] as any;
    expect(s.kind).toBe('stock');
    expect(s.code).toBe('600000');
    expect(s.name).toBe('浦发银行');
    expect(s.bars).toHaveLength(1);
    expect(s.bars[0].date).toBe('2023-01-04');
    const b = bundle.files['klines/board_881140.json'] as any;
    expect(b.kind).toBe('board');
    expect(b.bars).toHaveLength(1);
  });
});

describe('CSV 导入 loadCsvRows 与 payloadFromCsvFiles', () => {
  it('读取 CSV（含引号与空行、BOM、colMap）并走单位净值/金额规范化', () => {
    const dir = makeTmpDir();
    const navFile = path.join(dir, 'nav.csv');
    fs.writeFileSync(
      navFile,
      '﻿日期,单位净值,可用现金\n\n2023/01/03,"1.0",500\n2023-01-04,1.02,600\n',
      'utf8',
    );
    const rows = loadCsvRows(navFile);
    expect(rows).toHaveLength(2);
    expect(rows[0]['单位净值']).toBe('1.0');
    expect(rows[1]['日期']).toBe('2023-01-04');

    const tradesFile = path.join(dir, 'trades.csv');
    fs.writeFileSync(
      tradesFile,
      '证券代码,买入日期,买价,股数,卖出日期,卖价,sell_amount\n1,2023-01-03,10,100,,,0\n600000,2023-01-03,10,100,2023-07-01,12,1200\n',
      'utf8',
    );
    const payload = payloadFromCsvFiles({
      nav: navFile,
      trades: tradesFile,
      colMap: { date: '日期', nav: '单位净值', code: '证券代码', buyDate: '买入日期', buyPrice: '买价', sellDate: '卖出日期', sellPrice: '卖价' },
    });
    expect(payload.navIsUnit ?? true).toBeTruthy();
    const bundle = normalizePayload(payload, { dataEndDate: '2023-06-30' });
    expect(bundle.manifest.initCash).toBe(1_000_000);
    const daily = bundle.files['daily/main.json'] as any[];
    expect(daily[0].date).toBe('2023-01-03');
    expect(daily[0].equity).toBe(1_000_000);
    expect(daily[1].equity).toBeCloseTo(1_020_000, 6);
    const trades = bundle.files['trades/main.json'] as any[];
    expect(trades).toHaveLength(2);
    expect(trades[0].code).toBe('000001');
    expect(trades[0].sellDate).toBeNull(); // CSV 空字符串 -> 未平仓 -> 全 null
    expect(trades[0].sellPrice).toBeNull();
    for (const t of trades) {
      expect(t.sell_amount).toBeUndefined();
      for (const k of OPEN_TRADE_NULL_KEYS) expect(t[k]).toBeNull();
    }

    // 金额列 equity CSV 未给 initCash
    const eqCsv = path.join(dir, 'eq.csv');
    fs.writeFileSync(eqCsv, 'date,equity\n2023-01-03,88000\n2023-01-04,89000\n', 'utf8');
    const eqBundle = normalizePayload(payloadFromCsvFiles({ nav: eqCsv }));
    expect(eqBundle.manifest.initCash).toBe(88000);

    // navIsUnit: true 显式传入
    const unitBundle = normalizePayload(payloadFromCsvFiles({ nav: eqCsv, navIsUnit: true }));
    expect(unitBundle.manifest.initCash).toBe(1_000_000);
    expect((unitBundle.files['daily/main.json'] as any[])[0].equity).toBe(88000 * 1_000_000);
  });
});

describe('writeNormalizedRun 目录安全红线与原子替换', () => {
  it('拒绝覆盖已存在的普通非空目录、空目录、伪造 manifest 目录与普通文件，且原内容零改动', async () => {
    const root = makeTmpDir();

    const nonEmpty = path.join(root, 'biz-out');
    fs.mkdirSync(nonEmpty);
    fs.writeFileSync(path.join(nonEmpty, 'keep.txt'), '主人业务数据', 'utf8');
    const b1 = normalizePayload({ daily: [{ date: '2023-01-03', equity: 100 }] });
    await expect(writeNormalizedRun(b1, nonEmpty)).rejects.toThrow(`拒绝覆盖非 back-render 目录: ${nonEmpty}`);
    expect(fs.readdirSync(nonEmpty)).toEqual(['keep.txt']);
    expect(fs.readFileSync(path.join(nonEmpty, 'keep.txt'), 'utf8')).toBe('主人业务数据');

    const emptyDir = path.join(root, 'empty-dir');
    fs.mkdirSync(emptyDir);
    await expect(writeNormalizedRun(b1, emptyDir)).rejects.toThrow(/拒绝覆盖非 back-render 目录/);
    expect(fs.existsSync(emptyDir)).toBe(true);
    expect(fs.readdirSync(emptyDir)).toEqual([]); // 仍为空目录，未被删改或写入

    const fakeDir = path.join(root, 'fake-manifest');
    fs.mkdirSync(fakeDir);
    fs.writeFileSync(path.join(fakeDir, 'manifest.json'), JSON.stringify({ generator: 'other-tool', schemaVersion: 1 }), 'utf8');
    fs.writeFileSync(path.join(fakeDir, 'data.bin'), 'xyz', 'utf8');
    await expect(writeNormalizedRun(b1, fakeDir)).rejects.toThrow(/拒绝覆盖非 back-render 目录/);
    expect(fs.readFileSync(path.join(fakeDir, 'data.bin'), 'utf8')).toBe('xyz');

    const badJsonDir = path.join(root, 'bad-json');
    fs.mkdirSync(badJsonDir);
    fs.writeFileSync(path.join(badJsonDir, 'manifest.json'), '{broken json', 'utf8');
    await expect(writeNormalizedRun(b1, badJsonDir)).rejects.toThrow(/拒绝覆盖非 back-render 目录/);

    const filePath = path.join(root, 'plain-file');
    fs.writeFileSync(filePath, 'not a dir', 'utf8');
    await expect(writeNormalizedRun(b1, filePath)).rejects.toThrow(/拒绝覆盖非 back-render 目录/);
    expect(fs.readFileSync(filePath, 'utf8')).toBe('not a dir');

    // 安全检查失败时也不应产生临时目录残留
    expect(fs.readdirSync(root).sort()).toEqual(['bad-json', 'biz-out', 'empty-dir', 'fake-manifest', 'plain-file']);
  });

  it('不存在目标直接创建成功；本工具目录重复写入原子替换；文件齐全且无临时残留', async () => {
    const root = makeTmpDir();
    const target = path.join(root, 'nested', 'run-1');
    const b1 = normalizePayload({
      title: '第一版',
      daily: [{ date: '2023-01-03', equity: 100000 }, { date: '2023-01-04', equity: 101000 }],
      trades: [{ code: '600000', buyDate: '2023-01-03', buyPrice: 10, shares: 100 }],
    });
    const abs = path.resolve(target);
    const ret1 = await writeNormalizedRun(b1, target);
    expect(ret1).toBe(abs);
    const m1 = readJsonFile(path.join(target, 'manifest.json'));
    expect(m1.generator).toBe('back-render');
    expect(m1.schemaVersion).toBe(1);
    expect(m1.normalized).toBe(true);
    expect(m1.title).toBe('第一版');
    for (const p of m1.plans) {
      for (const kind of ['daily', 'positions', 'candidates', 'events', 'trades']) {
        expect(fs.existsSync(path.join(target, kind, `${p.fileKey}.json`))).toBe(true);
      }
    }

    const b2 = normalizePayload({
      title: '第二版原子覆盖',
      daily: [{ date: '2023-01-03', equity: 999999 }],
    });
    const ret2 = await writeNormalizedRun(b2, target);
    expect(ret2).toBe(abs);
    expect(readJsonFile(path.join(target, 'manifest.json')).title).toBe('第二版原子覆盖');
    expect(readJsonFile(path.join(target, 'daily', `${m1.plans[0].fileKey}.json`))[0].equity).toBe(999999);

    // 同父目录下无 .tmp-* / .bak-* 残留
    const entries = fs.readdirSync(path.join(root, 'nested'));
    expect(entries).toEqual(['run-1']);
  });
});

describe('Fix Round 1：空值别名回退与 daily 丢行 warning', () => {
  it('costPrice 为空值（空串/null）时回退 buyPrice/buy_price，不被空占位阻断', () => {
    expect(mapRowFields({ cost_price: '', buy_price: '10.5' }, 'positions').costPrice).toBe('10.5');
    expect(mapRowFields({ costPrice: null, buy_price: 10.5 }, 'positions').costPrice).toBe(10.5);

    const b = normalizePayload({
      daily: [{ date: '2023-01-03', equity: 100000 }],
      positions: [
        { date: '2023-01-03', code: '600000', cost_price: '', buy_price: 10.5, shares: 100 },
        { date: '2023-01-03', code: '000001', costPrice: null, buy_price: 9.2, shares: 100 },
      ],
    });
    const items = positionsAtDate(b.files['positions/main.json'] as any[], '2023-01-03');
    expect(items.find((it) => it.code === '600000')?.costPrice).toBe(10.5);
    expect(items.find((it) => it.code === '000001')?.costPrice).toBe(9.2);
  });

  it('sellDate 显式为 null 或空串时保持未平仓 null 语义，不被后续卖出日期别名覆盖', () => {
    expect(mapRowFields({ sellDate: null, sell_date: '2023-01-05' }, 'trades').sellDate).toBeNull();
    expect(mapRowFields({ sellDate: '', sell_fill_date: '2023-01-06' }, 'trades').sellDate).toBe('');

    const b = normalizePayload({
      daily: [
        { date: '2023-01-03', equity: 100 },
        { date: '2023-01-10', equity: 101 },
      ],
      trades: [
        { code: '600000', buy_date: '2023-01-03', sellDate: null, sell_date: '2023-01-05', sellPrice: 11, exitReason: '脏' },
        { code: '000001', buy_date: '2023-01-03', sellDate: '', sell_fill_date: '2023-01-06', sell_price: 12 },
      ],
    });
    const trades = b.files['trades/main.json'] as any[];
    expect(trades).toHaveLength(2);
    for (const t of trades) {
      for (const k of OPEN_TRADE_NULL_KEYS) expect(t[k]).toBeNull();
    }
  });

  it('daily 的 date 为 null 但 trade_date 有效时保留该行；日期全无效被跳过并写 warnings', () => {
    const b = normalizePayload({
      daily: [
        { date: null, trade_date: '2023-01-03', equity: 100 },
        { date: null, trade_date: null, equity: 999 },
        { date: '', equity: 888 },
        { date: '2023-01-04', equity: 101 },
      ],
    });
    const daily = b.files['daily/main.json'] as any[];
    expect(daily.map((d) => d.date)).toEqual(['2023-01-03', '2023-01-04']);
    expect(b.manifest.dataEndDate).toBe('2023-01-04');
    expect(b.warnings.some((w) => w.includes('daily') && w.includes('跳过') && w.includes('2'))).toBe(true);
  });
});
