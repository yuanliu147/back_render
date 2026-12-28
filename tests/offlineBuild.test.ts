import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { normalizePayload, writeNormalizedRun } from '../src/normalize/normalize';
import { buildOfflineSite } from '../src/server/offlineBuild';
import { openDrivers } from '../src/datasources/factory';
import { loadKlinePayload } from '../src/datasources/kline';
import { ensureMarketComplete } from '../src/market/service';
import { openMarketCache } from '../src/market/cache';
import { StaticDataProvider, restoreKlineFromCompact } from '../src/web/data/StaticDataProvider';
import { resolvePaths, type ResolvedPaths } from '../src/shared/paths';
import { addDays } from '../src/shared/dateCode';
import type { KBar, Manifest, MarketDailyRow } from '../src/shared/types';
import type { ResolvedDrivers } from '../src/datasources/types';
import { ensureBuilt } from './helpers/ensureBuilt';

const BAOSTOCK_DB = '/Users/admin/WorkSpace/baostock_data/data/baostock.db';
const PLAN_ID = '主策略'; // 中文 id -> fileKey 为 plan1，保证测试区分 planId 与 fileKey 不混用

let tmpRoot = '';
let paths: ResolvedPaths;
let runDir = '';
let tradeDates: string[] = [];
let fullSiteDir = '';
let fullIndexHtml = '';
let liteSiteDir = '';

function queryHs300TradeDates(): string[] {
  const db = new DatabaseSync(BAOSTOCK_DB, { readOnly: true });
  try {
    const rows = db
      .prepare(
        "SELECT DISTINCT date FROM index_kline_d WHERE code = 'sh.000300' AND date BETWEEN '2023-05-01' AND '2023-12-31' ORDER BY date ASC",
      )
      .all() as { date: string }[];
    return rows.map((r) => String(r.date));
  } finally {
    db.close();
  }
}

async function createSmallRun(
  targetRunDir: string,
  dates: string[],
  overrides: Record<string, unknown> = {},
): Promise<void> {
  const raw: Record<string, unknown> = {
    title: '离线导出小回测</script><script>window.__xss=1</script>',
    initCash: 1_000_000,
    defaultPlan: PLAN_ID,
    planId: PLAN_ID,
    dataEndDate: '2023-12-31',
    daily: dates.map((d, i) => ({
      date: d,
      equity: 1_000_000 + i * 1200,
      cash: 300_000,
      mktValue: 700_000 + i * 1200,
      posRatio: 0.7,
    })),
    positions: [
      {
        date: dates[0],
        items: [
          { type: 'stock', code: '600000', name: '浦发银行', shares: 10000, costPrice: 7.5, sectorCode: '881101', sectorName: '种植业与林业' },
          { type: 'stock', code: '000001', name: '平安银行', shares: 20000, costPrice: 11, sectorCode: '881101', sectorName: '种植业与林业' },
          { type: 'board', code: '881101', name: '种植业与林业', weight: 0.2 },
        ],
      },
    ],
    trades: [
      { code: '600000', type: 'stock', buyDate: dates[0], buyPrice: 7.5, shares: 10000 },
      { code: '000001', type: 'stock', buyDate: dates[0], buyPrice: 11, shares: 20000 },
    ],
    candidates: [
      {
        date: dates[0],
        items: [
          { type: 'stock', code: '600519', name: '贵州茅台', score: 95.5, rank: 1 },
          { type: 'stock', code: '600000', name: '浦发银行', score: 80, rank: 2 },
        ],
      },
    ],
    events: [
      { date: dates[0], side: 'buy', type: 'stock', code: '600000', name: '浦发银行', msg: '建仓浦发银行' },
    ],
    sectorScores: {
      label: '板块打分',
      dates,
      codes: ['881101'],
      values: [dates.map((_, i) => 80 + (i % 5))],
    },
    ...overrides,
  };
  const bundle = normalizePayload(raw, {
    planId: PLAN_ID,
    dataEndDate: '2023-12-31',
    initCash: 1_000_000,
  });
  await writeNormalizedRun(bundle, targetRunDir);
}

function runAllDataScriptsInVm(siteDir: string): { window: any } {
  const sandbox: { window: any } = { window: {} };
  const dataDir = path.join(siteDir, 'data');
  const topFiles = fs
    .readdirSync(dataDir)
    .filter((f) => f.endsWith('.js'))
    .sort()
    .map((f) => path.join(dataDir, f));
  const klineDir = path.join(dataDir, 'kline');
  const kFiles = fs
    .readdirSync(klineDir)
    .filter((f) => f.endsWith('.js'))
    .sort()
    .map((f) => path.join(klineDir, f));

  for (const file of [...topFiles, ...kFiles]) {
    const code = fs.readFileSync(file, 'utf8');
    try {
      // 裸 window = {}，绝不预放任何 __BR_* 变量
      vm.runInNewContext(code, sandbox, { filename: file, timeout: 15000 });
    } catch (err) {
      throw new Error(`vm 沙盒执行离线脚本失败 ${file}: ${(err as Error).message}`);
    }
  }
  return sandbox;
}

function listDiskKlineFiles(siteDir: string): string[] {
  return fs
    .readdirSync(path.join(siteDir, 'data', 'kline'))
    .filter((f) => f.endsWith('.js'))
    .map((f) => `data/kline/${f}`)
    .sort();
}

function runMetaScriptOnly(siteDir: string): Manifest {
  const sb: { window: any } = { window: {} };
  vm.runInNewContext(fs.readFileSync(path.join(siteDir, 'data', 'meta.js'), 'utf8'), sb);
  return sb.window.__BR_META__ as Manifest;
}

beforeAll(async () => {
  await ensureBuilt();
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'br-offline-build-test-'));
  paths = resolvePaths({ BACK_RENDER_HOME: path.join(tmpRoot, 'br-home') });
  expect(path.resolve(paths.marketCacheFile).startsWith(path.resolve(tmpRoot) + path.sep)).toBe(true);

  tradeDates = queryHs300TradeDates();
  expect(tradeDates.length).toBeGreaterThan(100);

  runDir = path.join(tmpRoot, 'run');
  await createSmallRun(runDir, tradeDates);

  const full = await buildOfflineSite(runDir, { paths });
  fullSiteDir = full.siteDir;
  fullIndexHtml = full.indexHtmlPath;
  expect(path.isAbsolute(full.siteDir)).toBe(true);
  expect(path.isAbsolute(full.indexHtmlPath)).toBe(true);

  const lite = await buildOfflineSite(runDir, {
    paths,
    positionsOnly: true,
    outDir: path.join(tmpRoot, 'lite-offline'),
  });
  liteSiteDir = lite.siteDir;
}, 120_000);

afterAll(() => {
  if (tmpRoot && fs.existsSync(tmpRoot)) {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

describe('buildOfflineSite 离线目录与自包含 HTML', () => {
  it('index.html 存在且自包含：含标记、无 module/crossorigin 标签属性、无外链 script/css、无 assets 依赖', () => {
    expect(fs.existsSync(fullIndexHtml)).toBe(true);
    expect(fullSiteDir).toBe(path.resolve(runDir + '-offline'));
    expect(fs.existsSync(path.join(fullSiteDir, 'assets'))).toBe(false);

    const html = fs.readFileSync(fullIndexHtml, 'utf8');
    expect(html).toContain('<meta name="back-render-site" content="1">');
    expect(html).toContain('window.__BACK_RENDER_MODE__');
    expect(html).not.toContain('type="module"');
    expect(html).not.toContain("type='module'");
    expect(html).not.toContain('src="./assets/');
    expect(html).not.toContain('src="/assets/');
    expect(html).not.toMatch(/<script\b[^>]*\bsrc=["']https?:\/\//i);
    expect(html).not.toMatch(/<link\b[^>]*\bhref=["']https?:\/\//i);

    // 标签级 crossorigin/type 检查（先剥离内联 JS 体，避免匹配 antd 代码字符串里的 "<link rel=\"stylesheet\" ...>" 示例文本）
    const markupOnly = html.replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, '<script></script>');
    const scriptOpenTags = markupOnly.match(/<script\b[^>]*>/gi) ?? [];
    expect(scriptOpenTags.length).toBeGreaterThan(0);
    for (const tag of scriptOpenTags) {
      expect(tag.toLowerCase()).not.toContain('crossorigin');
      expect(tag.toLowerCase()).not.toContain('module');
      if (/\bsrc\s*=/.test(tag)) {
        // 离线 index.html 中只允许 ./data/*.js 外链普通脚本，业务 bundle 必须内联
        expect(tag).toMatch(/^<script src="\.\/data\/[A-Za-z0-9_]+\.js">$/i);
      } else {
        expect(tag).toBe('<script>');
      }
    }
    const linkTags = markupOnly.match(/<link\b[^>]*>/gi) ?? [];
    for (const tag of linkTags) {
      expect(tag.toLowerCase()).not.toContain('crossorigin');
      expect(tag.toLowerCase()).not.toContain('stylesheet');
    }

    // 4 个注入标签均在 <head> 内且位于内联 bundle <script> 之前
    const headStart = html.search(/<head\b[^>]*>/i);
    const headEnd = html.search(/<\/head\s*>/i);
    expect(headStart).toBeGreaterThanOrEqual(0);
    expect(headEnd).toBeGreaterThan(headStart);

    const metaIdx = html.indexOf('<meta name="back-render-site" content="1">');
    const modeIdx = html.indexOf('window.__BACK_RENDER_MODE__');
    const metaJsIdx = html.indexOf('<script src="./data/meta.js"></script>');
    const datesJsIdx = html.indexOf('<script src="./data/kline_dates.js"></script>');
    const rootDivIdx = html.indexOf('<div id="root"></div>');
    const bundleIdx = html.indexOf('<script>', datesJsIdx);
    for (const idx of [metaIdx, modeIdx, metaJsIdx, datesJsIdx]) {
      expect(idx).toBeGreaterThan(headStart);
      expect(idx).toBeLessThan(headEnd);
    }
    expect(metaIdx).toBeLessThan(modeIdx);
    expect(modeIdx).toBeLessThan(metaJsIdx);
    expect(metaJsIdx).toBeLessThan(datesJsIdx);
    // bundle 放在 body 末尾 #root 之后（同步普通 script 执行时 DOM 已解析），且在注入脚本之后
    expect(rootDivIdx).toBeGreaterThan(headEnd);
    expect(bundleIdx).toBeGreaterThan(datesJsIdx);
    expect(bundleIdx).toBeGreaterThan(rootDivIdx);
  });

  it('默认完整包包含候选股 600519；klineIndex 的 key 与 file 列表和磁盘文件完全一一对应', () => {
    expect(fs.existsSync(path.join(fullSiteDir, 'data', 'kline', 'stock_600519.js'))).toBe(true);
    expect(fs.existsSync(path.join(liteSiteDir, 'data', 'kline', 'stock_600519.js'))).toBe(false);

    const fullMeta = runMetaScriptOnly(fullSiteDir);
    expect(fullMeta.klineIndex).toBeDefined();
    const fullIdx = fullMeta.klineIndex!;
    expect(Object.keys(fullIdx).sort()).toEqual(
      [
        'board:881101',
        'index:sh.000001',
        'index:sh.000300',
        'stock:000001',
        'stock:600000',
        'stock:600519',
      ].sort(),
    );
    expect(Object.values(fullIdx).map((v) => v.file).sort()).toEqual(listDiskKlineFiles(fullSiteDir));
    for (const [key, entry] of Object.entries(fullIdx)) {
      const [kind, code] = key.split(':');
      expect(entry.file).toBe(`data/kline/${kind}_${code}.js`);
      expect(entry.name).toBeTruthy();
      expect(entry.startDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(entry.endDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(entry.endDate <= '2023-12-31').toBe(true);
    }

    const liteMeta = runMetaScriptOnly(liteSiteDir);
    const liteIdx = liteMeta.klineIndex!;
    expect(liteIdx['stock:600519']).toBeUndefined();
    expect(liteIdx['stock:600000']).toBeDefined();
    expect(Object.keys(liteIdx).sort()).toEqual(
      ['board:881101', 'index:sh.000001', 'index:sh.000300', 'stock:000001', 'stock:600000'].sort(),
    );
    expect(Object.values(liteIdx).map((v) => v.file).sort()).toEqual(listDiskKlineFiles(liteSiteDir));
  });

  it('所有 data/*.js 与 data/kline/*.js 在裸 window={} 沙盒逐个执行零异常且变量自初始化齐全', () => {
    for (const siteDir of [fullSiteDir, liteSiteDir]) {
      const metaRaw = fs.readFileSync(path.join(siteDir, 'data', 'meta.js'), 'utf8');
      expect(metaRaw).not.toContain('</script><script>');
      expect(metaRaw).toContain('\\u003c');

      const sandbox = runAllDataScriptsInVm(siteDir);
      const w = sandbox.window;
      expect(w.__BR_META__.title).toBe('离线导出小回测</script><script>window.__xss=1</script>');
      expect(Array.isArray(w.__BR_KLINE_DATES__)).toBe(true);
      expect(w.__BR_KLINE_DATES__.length).toBeGreaterThan(0);

      const dataMap = w.__BR_DATA__;
      expect(dataMap).toBeTruthy();
      for (const p of w.__BR_META__.plans as { id: string; fileKey: string }[]) {
        for (const kind of ['daily', 'positions', 'candidates', 'events', 'trades'] as const) {
          const key = `${kind}:${p.fileKey}`;
          expect(dataMap[key], `${siteDir} 缺少 key ${key}`).toBeDefined();
          expect(Array.isArray(dataMap[key])).toBe(true);
        }
        expect(dataMap[`daily:${p.fileKey}`].length).toBeGreaterThan(0);

        const market = dataMap[`market:${p.id}`];
        expect(market, `market key market:${p.id} 必须存在`).toBeDefined();
        expect(Array.isArray(market.dates)).toBe(true);
        expect(market.dates.length).toBeGreaterThan(0);
        expect(market.partial).toBe(false);
        expect(market.totalAmt).toHaveLength(market.dates.length);
      }

      const klines = w.__BR_KLINES__;
      expect(klines).toBeTruthy();
      expect(Object.keys(klines).length).toBe(Object.keys(w.__BR_META__.klineIndex).length);

      const axis: string[] = w.__BR_KLINE_DATES__;
      for (const entry of Object.values<any>(klines)) {
        expect(Array.isArray(entry.rows)).toBe(true);
        expect(entry.rows.length).toBe(axis.length);
        if (entry.extra !== undefined) {
          expect(entry.extra.score.length).toBe(axis.length);
          expect(entry.extra.rank.length).toBe(axis.length);
        }
        for (const row of entry.rows) {
          if (row !== null) expect(row).toHaveLength(7);
        }
      }

      // market 文件独立用全新裸 window 沙盒执行也不依赖其他脚本
      for (const f of fs.readdirSync(path.join(siteDir, 'data')).filter((x) => x.startsWith('market_'))) {
        const sb: { window: any } = { window: {} };
        vm.runInNewContext(fs.readFileSync(path.join(siteDir, 'data', f), 'utf8'), sb);
        const keys = Object.keys(sb.window.__BR_DATA__);
        expect(keys).toHaveLength(1);
        expect(keys[0].startsWith('market:')).toBe(true);
      }
    }
  });

  it('stock_600000 7 元组顺序与还原 close/date 与在线 loadKlinePayload 完全一致，且日期不超过 2023-12-31', async () => {
    const sandbox = runAllDataScriptsInVm(fullSiteDir);
    const w = sandbox.window;
    const axis: string[] = w.__BR_KLINE_DATES__;
    const entry = w.__BR_KLINES__['stock_600000'];
    expect(entry).toBeDefined();

    const manifest = JSON.parse(fs.readFileSync(path.join(runDir, 'manifest.json'), 'utf8')) as Manifest;
    const drivers = await openDrivers(manifest, paths, manifest.dataSources);
    try {
      const online = await loadKlinePayload('stock', '600000', { manifest, runDir, drivers });
      expect('missing' in online).toBe(false);
      if ('missing' in online) return;

      const restoredDates: string[] = [];
      const restoredClose: (number | null)[] = [];
      const nonNullDates: string[] = [];
      for (let j = 0; j < axis.length; j++) {
        const row = entry.rows[j];
        if (row == null) continue;
        expect(row).toHaveLength(7);
        nonNullDates.push(axis[j]);
        restoredDates.push(axis[j]);
        // 7 元组顺序 [open, high, low, close, volume, amount, preclose] -> close 在下标 3
        restoredClose.push(row[3]);
      }
      expect(restoredDates).toEqual(online.dates);
      expect(restoredClose).toEqual(online.bars.map((b) => b.close));
      for (const d of nonNullDates) expect(d <= '2023-12-31').toBe(true);
      for (const d of online.dates) expect(d <= '2023-12-31').toBe(true);

      // 用模块纯函数还原结果同样一致
      const pure = restoreKlineFromCompact(entry, axis);
      expect(pure.dates).toEqual(online.dates);
      expect(pure.bars.map((b) => b.close)).toEqual(online.bars.map((b) => b.close));
      for (let i = 0; i < pure.bars.length; i++) {
        expect(pure.bars[i].date).toBe(pure.dates[i]);
      }

      // 板块 881101 的 extra 与 dates 等长且由 loadKlinePayload 对齐生成
      const boardEntry = w.__BR_KLINES__['board_881101'];
      expect(boardEntry).toBeDefined();
      expect(boardEntry.extra).toBeDefined();
      expect(boardEntry.extra.score).toHaveLength(axis.length);
      expect(boardEntry.extra.rank).toHaveLength(axis.length);
    } finally {
      drivers.closeAll();
    }
  });

  it('--positions-only 精简包每个 market 文件独立执行后 totalAmt 所有交易日非 null 且 partial=false', () => {
    const meta = runMetaScriptOnly(liteSiteDir);
    for (const p of meta.plans) {
      const file = path.join(liteSiteDir, 'data', `market_${p.fileKey}.js`);
      expect(fs.existsSync(file)).toBe(true);
      const sb: { window: any } = { window: {} };
      vm.runInNewContext(fs.readFileSync(file, 'utf8'), sb);
      const payload = sb.window.__BR_DATA__[`market:${p.id}`];
      expect(payload).toBeDefined();
      expect(payload.partial).toBe(false);
      expect(payload.dates.length).toBeGreaterThan(0);
      expect(payload.totalAmt).toHaveLength(payload.dates.length);
      for (const amt of payload.totalAmt) {
        expect(amt).not.toBeNull();
        expect(typeof amt).toBe('number');
      }
    }
  });
});

describe('离线导出安全红线、范围选项与还原纯函数', () => {
  it('输出目录等于 run 或其父目录时报错文案准确描述方向', async () => {
    for (const outDir of [runDir, path.dirname(runDir)]) {
      await expect(buildOfflineSite(runDir, { paths, outDir })).rejects.toThrow(
        '输出目录不能与 run 目录相同或是其父目录（避免覆盖源目录）',
      );
    }
  });

  it('目录覆盖保护：拒绝空目录与普通非空目录且不破坏原文件，允许覆盖已生成的离线目录并原子交换', async () => {
    const emptyDir = path.join(tmpRoot, 'empty-target');
    fs.mkdirSync(emptyDir, { recursive: true });
    await expect(buildOfflineSite(runDir, { paths, outDir: emptyDir })).rejects.toThrow(/拒绝覆盖/);
    expect(fs.readdirSync(emptyDir)).toEqual([]);

    const plainDir = path.join(tmpRoot, 'plain-target');
    fs.mkdirSync(plainDir, { recursive: true });
    fs.writeFileSync(path.join(plainDir, 'keep.txt'), 'important', 'utf8');
    fs.writeFileSync(path.join(plainDir, 'index.html'), '<html><body>plain</body></html>', 'utf8');
    await expect(buildOfflineSite(runDir, { paths, outDir: plainDir })).rejects.toThrow(/拒绝覆盖/);
    expect(fs.readFileSync(path.join(plainDir, 'keep.txt'), 'utf8')).toBe('important');

    // 重复导出到默认 outDir（已含 back-render-site 标记）成功且不留临时/备份目录
    const again = await buildOfflineSite(runDir, { paths });
    expect(again.siteDir).toBe(fullSiteDir);
    expect(fs.readFileSync(again.indexHtmlPath, 'utf8')).toContain(
      '<meta name="back-render-site" content="1">',
    );
    expect(fs.existsSync(path.join(again.siteDir, 'assets'))).toBe(false);
    const leftovers = fs
      .readdirSync(tmpRoot)
      .filter((name) => name.startsWith('.tmp-') || name.startsWith('.bak-'));
    expect(leftovers).toEqual([]);

    // 非 back-render runDir 拒绝导出
    const badRunDir = path.join(tmpRoot, 'not-a-run');
    fs.mkdirSync(badRunDir, { recursive: true });
    await expect(buildOfflineSite(badRunDir, { paths, outDir: path.join(tmpRoot, 'never-out') })).rejects.toThrow();
    expect(fs.existsSync(path.join(tmpRoot, 'never-out'))).toBe(false);
  });

  it('maxOfflineStocks 优先保留持仓/成交并按候选频率降序补足，includeCodes 支持数组与逗号字符串', async () => {
    const subDir = path.join(tmpRoot, 'limit-run-case');
    const caseRunDir = path.join(subDir, 'run');
    const dates = tradeDates.slice(0, 25);
    await createSmallRun(caseRunDir, dates, {
      candidates: dates.map((d, i) => ({
        date: d,
        items: [
          // 600519 出现频率最高（每个交易日都有），600036 仅首日出现一次
          { type: 'stock', code: '600519', score: 90, rank: 1 },
          ...(i === 0 ? [{ type: 'stock', code: '600036', score: 88, rank: 2 }] : []),
        ],
      })),
    });

    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const cappedDir = path.join(subDir, 'capped');
      const capped = await buildOfflineSite(caseRunDir, {
        paths,
        outDir: cappedDir,
        maxOfflineStocks: 3, // 2 只持仓/成交（000001、600000）+ 1 只高频候选（600519）
      });
      const cappedMeta = runMetaScriptOnly(capped.siteDir);
      expect(cappedMeta.klineIndex!['stock:600000']).toBeDefined();
      expect(cappedMeta.klineIndex!['stock:000001']).toBeDefined();
      expect(cappedMeta.klineIndex!['stock:600519']).toBeDefined();
      expect(cappedMeta.klineIndex!['stock:600036']).toBeUndefined();
      expect(errSpy.mock.calls.flat().join(' ')).toMatch(/截断/);

      const withIncludeDir = path.join(subDir, 'with-include');
      const inc = await buildOfflineSite(caseRunDir, {
        paths,
        outDir: withIncludeDir,
        maxOfflineStocks: 3,
        includeCodes: ['600036, 601318'] as unknown as string[], // 兼容逗号分隔字符串元素/整体字符串
      });
      const incMeta = runMetaScriptOnly(inc.siteDir);
      expect(incMeta.klineIndex!['stock:600036']).toBeDefined();
      expect(incMeta.klineIndex!['stock:601318']).toBeDefined();
    } finally {
      errSpy.mockRestore();
    }
  });

  it('restoreKlineFromCompact 在停牌 null 日过滤后 bars/dates/extra 严格同长且按原始下标取值', () => {
    const axis = ['2023-05-04', '2023-05-05', '2023-05-08', '2023-05-09', '2023-05-10'];
    const entryData = {
      kind: 'stock' as const,
      code: '600000',
      name: '浦发银行',
      rows: [
        [10, 12, 9, 11, 1000, 11000, 9.5],
        null, // 停牌
        [11, 13, 10, 12, 2000, 24000, 11],
        null, // 停牌
        [12, 14, 11, 13, 3000, 39000, 12],
      ],
      extra: {
        score: [0.1, 0.2, 0.3, 0.4, 0.5],
        rank: [10, 20, 30, 40, 50],
      },
    };
    const out = restoreKlineFromCompact(entryData, axis);
    expect(out.bars).toHaveLength(3);
    expect(out.dates).toEqual(['2023-05-04', '2023-05-08', '2023-05-10']);
    expect(out.bars[0]).toEqual({
      date: '2023-05-04',
      open: 10,
      high: 12,
      low: 9,
      close: 11,
      volume: 1000,
      amount: 11000,
      preclose: 9.5,
    });
    for (let i = 0; i < out.bars.length; i++) expect(out.bars[i].date).toBe(out.dates[i]);
    expect(out.extra?.score).toEqual([0.1, 0.3, 0.5]);
    expect(out.extra?.rank).toEqual([10, 30, 50]);
    expect(out.extra!.score).toHaveLength(out.bars.length);
    expect(out.extra!.rank).toHaveLength(out.bars.length);

    const noExtra = restoreKlineFromCompact({ ...entryData, extra: undefined }, axis);
    expect(noExtra.bars).toHaveLength(3);
    expect(noExtra.dates).toHaveLength(3);
  });

  it('StaticDataProvider 对 klineIndex 未收录标的立即返回 missing 且零 document/script 操作', async () => {
    const prevWindow = (globalThis as any).window;
    const prevDoc = (globalThis as any).document;
    try {
      (globalThis as any).window = {
        __BR_META__: {
          schemaVersion: 1,
          generator: 'back-render',
          normalized: true,
          title: 't',
          initCash: 100,
          defaultPlan: PLAN_ID,
          plans: [{ id: PLAN_ID, label: PLAN_ID, fileKey: 'plan1' }],
          dataEndDate: '2023-12-29',
          startDate: '2023-05-04',
          endDate: '2023-12-29',
          klineIndex: {},
        },
      };
      // 不提供 document，若误插 script 会立即抛 ReferenceError
      (globalThis as any).document = undefined;
      const provider = new StaticDataProvider();
      const res = await provider.loadKline('stock', '600519');
      expect('missing' in res && res.missing).toBe(true);
      if ('missing' in res) expect(res.reason).toContain('本离线包未包含该标的行情');
      await expect(provider.loadManifest()).resolves.toBe((globalThis as any).window.__BR_META__);
      const unknownPlan = await provider.loadMarket('不存在方案');
      expect(unknownPlan.partial).toBe(false);
      expect(unknownPlan.dates).toEqual([]);
    } finally {
      if (prevWindow === undefined) delete (globalThis as any).window;
      else (globalThis as any).window = prevWindow;
      if (prevDoc === undefined) delete (globalThis as any).document;
      else (globalThis as any).document = prevDoc;
    }
  });

  it('StaticDataProvider.loadDailyCloses 复用全局 K 线缓存，停牌日回退最近收盘且未收录代码不插脚本', async () => {
    const prevWindow = (globalThis as any).window;
    const prevDoc = (globalThis as any).document;
    (globalThis as any).window = {
      __BR_META__: {
        dataEndDate: '2023-01-03',
        plans: [],
        klineIndex: {
          'stock:600000': { name: '浦发银行', startDate: '2023-01-02', endDate: '2023-01-04', file: 'data/kline/stock_600000.js' },
        },
      },
      __BR_KLINE_DATES__: ['2023-01-02', '2023-01-03', '2023-01-04'],
      __BR_KLINES__: {
        stock_600000: {
          kind: 'stock', code: '600000',
          rows: [[9, 11, 8, 10, 100, 1000, 9], null, [11, 13, 10, 12, 100, 1200, 10]],
        },
      },
    };
    (globalThis as any).document = undefined;
    try {
      const provider = new StaticDataProvider();
      await expect(provider.loadDailyCloses(['600000', '600519'], '2023-01-04')).resolves.toEqual({
        '600000': 10,
        '600519': null,
      });
    } finally {
      if (prevWindow === undefined) delete (globalThis as any).window;
      else (globalThis as any).window = prevWindow;
      if (prevDoc === undefined) delete (globalThis as any).document;
      else (globalThis as any).document = prevDoc;
    }
  });
});

describe('ensureMarketComplete 缓存完整性兜底', () => {
  function buildMockDrivers(opts: {
    isFast: boolean;
    sourceKey: string;
    dates: string[];
    omitFromRange: string[];
    oneNullDates: string[];
    rangeCalls: [string, string, string][];
    oneCalls: string[];
    extraOutOfRangeRow?: MarketDailyRow;
  }): ResolvedDrivers {
    const dates = opts.dates;
    const rowsInRange = (start: string, end: string): MarketDailyRow[] => {
      const out: MarketDailyRow[] = [];
      for (const d of dates) {
        if (d < start || d > end) continue;
        if (opts.omitFromRange.includes(d)) continue;
        out.push({
          date: d,
          totalAmt: 9.8e11,
          mainAmt: 6.1e11,
          upCnt: 2500,
          downCnt: 2100,
          flatCnt: 200,
        });
      }
      if (opts.extraOutOfRangeRow) out.push(opts.extraOutOfRangeRow);
      return out;
    };

    return {
      stocks: {
        type: opts.isFast ? 'duckdb' : 'baostock-sqlite',
        sourceKey: opts.sourceKey,
        async getStockKline(): Promise<KBar[]> {
          return [];
        },
        async getMarketDailyOne(date: string): Promise<MarketDailyRow | null> {
          opts.oneCalls.push(date);
          if (opts.oneNullDates.includes(date)) return null;
          return { date, totalAmt: 5e11, mainAmt: 3e11, upCnt: 2000, downCnt: 1000, flatCnt: 100 };
        },
        async getMarketDailyRange(start: string, end: string, dataEndDate: string) {
          opts.rangeCalls.push([start, end, dataEndDate]);
          return rowsInRange(start, end);
        },
        isFastFullRange: () => opts.isFast,
      },
      indices: {
        type: 'baostock-sqlite',
        async getIndexKline(_code: string, start: string, end: string): Promise<KBar[]> {
          return dates
            .filter((d) => d >= start && d <= end)
            .map((d) => ({ date: d, open: 4000, high: 4010, low: 3990, close: 4005, preclose: 3995 }));
        },
      },
      boards: {
        type: 'ths-sqlite',
        async getBoardKline() {
          return null;
        },
        lookupBoardMeta() {
          return null;
        },
      },
      dataSources: {},
      closeAll() {},
    };
  }

  it('baostock 慢路径按 20 天分块写缓存、过滤超 dataEndDate 行，range 后缺失直接写占位且不再单日补查', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'br-ensure-mkt-slow-'));
    try {
      const p = resolvePaths({ BACK_RENDER_HOME: dir });
      const dates: string[] = [];
      let cur = '2023-05-01';
      while (dates.length < 45) {
        const dow = new Date(cur + 'T00:00:00Z').getUTCDay();
        if (dow !== 0 && dow !== 6) dates.push(cur);
        cur = addDays(cur, 1);
      }
      const dataEndDate = dates[dates.length - 1];
      const missingA = dates[2];
      const missingB = dates[25];
      const rangeCalls: [string, string, string][] = [];
      const oneCalls: string[] = [];
      const progress: [number, number][] = [];

      const drivers = buildMockDrivers({
        isFast: false,
        sourceKey: 'mock-slow-src',
        dates,
        omitFromRange: [missingA, missingB],
        oneNullDates: [missingB],
        rangeCalls,
        oneCalls,
        extraOutOfRangeRow: {
          date: addDays(dataEndDate, 30),
          totalAmt: 1,
          mainAmt: 1,
          upCnt: 1,
          downCnt: 1,
          flatCnt: 1,
        },
      });

      const res = await ensureMarketComplete(drivers, p, 'plan-x', dates, dataEndDate, (done, total) => {
        progress.push([done, total]);
      });

      expect(rangeCalls).toHaveLength(3);
      expect(rangeCalls[0]).toEqual([dates[0], dates[19], dataEndDate]);
      expect(rangeCalls[1]).toEqual([dates[20], dates[39], dataEndDate]);
      expect(rangeCalls[2]).toEqual([dates[40], dates[44], dataEndDate]);
      expect(oneCalls).toEqual([]);
      expect(progress.length).toBeGreaterThan(0);
      expect(progress[progress.length - 1]).toEqual([45, 45]);

      const c = openMarketCache(p.marketCacheFile);
      try {
        expect(c.missingDates('mock-slow-src', dates)).toEqual([]);
        const got = c.getMany('mock-slow-src', [missingA, missingB, addDays(dataEndDate, 30)]);
        expect(got.has(missingA)).toBe(true);
        expect(got.get(missingA)?.totalAmt).toBeNull();
        expect(got.has(missingB)).toBe(true);
        expect(got.get(missingB)?.totalAmt).toBeNull();
        expect(got.has(addDays(dataEndDate, 30))).toBe(false);
      } finally {
        c.close();
      }

      expect(res.partial).toBe(false);
      expect(res.dates).toEqual(dates);
      expect(res.totalAmt).toHaveLength(dates.length);
      expect(res.totalAmt[0]).toBeCloseTo(9800, 6); // 9.8e11 元 -> 9800 亿元
      expect(res.totalAmt[dates.indexOf(missingA)]).toBeNull();
      expect(res.totalAmt[dates.indexOf(missingB)]).toBeNull();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('DuckDB isFastFullRange=true 一次全段拉取写缓存并关闭句柄后返回 partial=false', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'br-ensure-mkt-fast-'));
    try {
      const p = resolvePaths({ BACK_RENDER_HOME: dir });
      const dates = ['2023-06-01', '2023-06-02', '2023-06-05'];
      const rangeCalls: [string, string, string][] = [];
      const oneCalls: string[] = [];
      const drivers = buildMockDrivers({
        isFast: true,
        sourceKey: 'mock-fast-src',
        dates,
        omitFromRange: [dates[1]],
        oneNullDates: [dates[1]],
        rangeCalls,
        oneCalls,
      });
      const res = await ensureMarketComplete(drivers, p, 'plan-fast', dates, dates[2]);
      expect(rangeCalls).toEqual([[dates[0], dates[2], dates[2]]]);
      expect(oneCalls).toEqual([]);
      expect(res.partial).toBe(false);
      expect(res.dates).toEqual(dates);
      expect(res.totalAmt[1]).toBeNull();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
