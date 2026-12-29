import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { chromium, type Browser } from '@playwright/test';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { normalizePayload, writeNormalizedRun } from '../src/normalize/normalize';
import { buildOfflineSite } from '../src/server/offlineBuild';
import { resolvePaths, type ResolvedPaths } from '../src/shared/paths';
import { ensureBuilt } from './helpers/ensureBuilt';

const BAOSTOCK_DB = '/Users/admin/WorkSpace/baostock_data/data/baostock.db';
const CHROME_PATH =
  process.env.BACK_RENDER_CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PRESET_DAY_MODE_SCRIPT =
  "try { if (!window.localStorage.getItem('br:viewMode:v1')) window.localStorage.setItem('br:viewMode:v1', 'date'); } catch {}";

let tmpRoot = '';
let browser: Browser | null = null;
let fullIndexHtmlPath = '';
let liteIndexHtmlPath = '';

function queryTradeDates(): string[] {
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

async function buildRunAndSites(): Promise<void> {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'br-offline-file-url-'));
  const paths: ResolvedPaths = resolvePaths({ BACK_RENDER_HOME: path.join(tmpRoot, 'br-home') });
  expect(path.resolve(paths.marketCacheFile).startsWith(path.resolve(tmpRoot) + path.sep)).toBe(true);

  const dates = queryTradeDates();
  expect(dates.length).toBeGreaterThan(50);
  const runDir = path.join(tmpRoot, 'run');
  const bundle = normalizePayload(
    {
      title: 'file:// 离线实测小回测',
      initCash: 1_000_000,
      defaultPlan: 'main',
      planId: 'main',
      dataEndDate: '2023-12-31',
      daily: dates.map((d, i) => ({
        date: d,
        equity: 1_000_000 + i * 1000,
        cash: 300_000,
        mktValue: 700_000 + i * 1000,
        posRatio: 0.7,
      })),
      positions: [
        {
          date: dates[0],
          items: [
            { type: 'stock', code: '600000', name: '浦发银行', shares: 10000, costPrice: 7.5, sectorCode: '881101', sectorName: '种植业与林业' },
            { type: 'stock', code: '000001', name: '平安银行', shares: 20000, costPrice: 11, sectorCode: '881101' },
            { type: 'board', code: '881101', name: '种植业与林业', weight: 0.2 },
          ],
        },
      ],
      trades: [
        { code: '600000', type: 'stock', buyDate: dates[0], buyPrice: 7.5, shares: 10000 },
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
      events: [{ date: dates[0], side: 'buy', code: '600000', name: '浦发银行', msg: '建仓' }],
      sectorScores: {
        label: '板块打分',
        dates,
        codes: ['881101'],
        values: [dates.map((_, i) => 80 + (i % 5))],
      },
    },
    { dataEndDate: '2023-12-31', initCash: 1_000_000 },
  );
  await writeNormalizedRun(bundle, runDir);

  const full = await buildOfflineSite(runDir, {
    paths,
    outDir: path.join(tmpRoot, 'full-site'),
  });
  fullIndexHtmlPath = full.indexHtmlPath;

  const lite = await buildOfflineSite(runDir, {
    paths,
    positionsOnly: true,
    outDir: path.join(tmpRoot, 'lite-site'),
  });
  liteIndexHtmlPath = lite.indexHtmlPath;
}

beforeAll(async () => {
  await ensureBuilt();
  await buildRunAndSites();
  browser = await chromium.launch({
    executablePath: CHROME_PATH,
    headless: true,
  });
}, 120_000);

afterAll(async () => {
  try {
    if (browser) await browser.close();
  } finally {
    browser = null;
    if (tmpRoot && fs.existsSync(tmpRoot)) {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  }
});

function attachCollectors(page: import('@playwright/test').Page) {
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];
  const failedRequests: string[] = [];
  page.on('pageerror', (err) => pageErrors.push(String(err?.stack || err)));
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  page.on('requestfailed', (req) => {
    failedRequests.push(`${req.url()} (${req.failure()?.errorText ?? 'unknown'})`);
  });
  return { pageErrors, consoleErrors, failedRequests };
}

describe('离线目录 file:// 直开无头 Chrome 实测（全程无本地 HTTP 服务）', () => {
  it('完整包：懒加载 script 生效、时间轴步进、双图同屏、候选股与沪深300弹窗正常且零报错', async () => {
    expect(browser).not.toBeNull();
    const page = await browser!.newPage({ viewport: { width: 1600, height: 1000 } });
    const { pageErrors, consoleErrors, failedRequests } = attachCollectors(page);

    try {
      await page.addInitScript(PRESET_DAY_MODE_SCRIPT);
      await page.goto(pathToFileURL(fullIndexHtmlPath).href, { waitUntil: 'load' });
      await page.waitForSelector('[data-testid="stock-kline-card"]', { timeout: 15_000 });
      await page.waitForFunction(
        () => /\d{4}-\d{2}-\d{2}/.test(document.querySelector('[data-testid="timeline-date"]')?.textContent ?? ''),
        null,
        { timeout: 15_000 },
      );
      // 首屏个股 K 线与指数 K 线脚本均异步加载完成并画出主 SVG
      await page.waitForSelector('[data-testid="stock-kline-card"] svg.kline-main-svg', { timeout: 15_000 });

      // 验证 loadPlanData 与 loadMarket 确实通过插入 <script> 加载了离线数据（非空壳假通过）
      await page.waitForFunction(
        () => {
          const d = (window as any).__BR_DATA__;
          if (!d) return false;
          const dailyOk = Object.keys(d).some((k) => k.startsWith('daily:') && Array.isArray(d[k]) && d[k].length > 0);
          const mktOk = Object.keys(d).some(
            (k) => k.startsWith('market:') && d[k] && Array.isArray(d[k].dates) && d[k].dates.length > 0,
          );
          return dailyOk && mktOk;
        },
        null,
        { timeout: 15_000 },
      );

      const dataScriptInfo = await page.evaluate(() => {
        const scripts = Array.from(document.scripts);
        const srcScripts = scripts.filter((s) => s.getAttribute('src'));
        const d = (window as any).__BR_DATA__ ?? {};
        const dailyKeys = Object.keys(d).filter((k) => k.startsWith('daily:'));
        const marketKeys = Object.keys(d).filter((k) => k.startsWith('market:'));
        return {
          srcAttrs: srcScripts.map((s) => s.getAttribute('src') || ''),
          hasTypeModule: scripts.some((s) => s.getAttribute('type') === 'module'),
          hasCrossoriginAttr: scripts.some((s) => s.hasAttribute('crossorigin')),
          dailyLengths: dailyKeys.map((k) => (Array.isArray(d[k]) ? d[k].length : -1)),
          marketDatesLengths: marketKeys.map((k) => (Array.isArray(d[k]?.dates) ? d[k].dates.length : -1)),
        };
      });
      expect(dataScriptInfo.srcAttrs).toContain('./data/meta.js');
      expect(dataScriptInfo.srcAttrs).toContain('./data/kline_dates.js');
      expect(dataScriptInfo.srcAttrs.some((s) => /data\/daily_.+\.js$/.test(s))).toBe(true);
      expect(dataScriptInfo.srcAttrs.some((s) => /data\/market_.+\.js$/.test(s))).toBe(true);
      expect(dataScriptInfo.srcAttrs.some((s) => /data\/kline\/stock_.+\.js$/.test(s))).toBe(true);
      expect(dataScriptInfo.hasTypeModule).toBe(false);
      expect(dataScriptInfo.hasCrossoriginAttr).toBe(false);
      expect(dataScriptInfo.dailyLengths.length).toBeGreaterThan(0);
      expect(dataScriptInfo.dailyLengths.every((n) => n > 0)).toBe(true);
      expect(dataScriptInfo.marketDatesLengths.length).toBeGreaterThan(0);
      expect(dataScriptInfo.marketDatesLengths.every((n) => n > 0)).toBe(true);

      const equityVal = await page.locator('[data-testid="kpi-equity"] .br-kpi-val').innerText();
      expect(equityVal.trim()).not.toBe('');
      expect(equityVal.trim()).not.toBe('--');
      expect(equityVal).toMatch(/\d/);

      // 主时间轴后一天点击两次，日期连续变化
      const d0 = (await page.locator('[data-testid="timeline-date"]').first().innerText()).trim();
      await page.locator('[data-testid="btn-next-day"]').first().click();
      await page.waitForFunction(
        (prev) => (document.querySelector('[data-testid="timeline-date"]')?.textContent ?? '').trim() !== prev,
        d0,
        { timeout: 5000 },
      );
      const d1 = (await page.locator('[data-testid="timeline-date"]').first().innerText()).trim();
      await page.locator('[data-testid="btn-next-day"]').first().click();
      await page.waitForFunction(
        (prev) => (document.querySelector('[data-testid="timeline-date"]')?.textContent ?? '').trim() !== prev,
        d1,
        { timeout: 5000 },
      );
      const d2 = (await page.locator('[data-testid="timeline-date"]').first().innerText()).trim();
      expect(d1).not.toBe(d0);
      expect(d2).not.toBe(d1);
      expect(d2).toMatch(/\d{4}-\d{2}-\d{2}/);

      // 双图同屏出现板块卡
      await page.locator('[data-testid="kv-both"]').click();
      await page.waitForSelector('[data-testid="board-kline-card"]', { timeout: 15_000 });
      await page.waitForSelector('[data-testid="board-kline-card"] svg.kline-main-svg', { timeout: 15_000 });

      // 钉住/切换副图无报错
      await page.locator('[data-testid="stock-kline-card"] [data-testid="pin-sub-macd"]').first().click();
      await page.locator('[data-testid="stock-kline-card"] [data-sub-tab="macd"] span').nth(1).click();

      // 点击左栏未持仓候选股 600519 渲染其 K 线
      const candRow = page.locator('[data-code="600519"]');
      expect(await candRow.count()).toBe(1);
      await candRow.click();
      await page.waitForFunction(
        () => {
          const card = document.querySelector('[data-testid="stock-kline-card"]');
          return !!card && (card.textContent ?? '').includes('600519') && !!card.querySelector('svg.kline-main-svg');
        },
        null,
        { timeout: 10_000 },
      );
      const stockCardText = await page.locator('[data-testid="stock-kline-card"]').innerText();
      expect(stockCardText).toContain('600519');

      // 打开沪深300指数 K 线弹窗并关闭
      await page.locator('[data-testid="btn-index-hs300"]').click();
      await page.waitForSelector('.ant-modal [data-testid="index-hs-modal-kline"] svg.kline-main-svg', {
        timeout: 10_000,
      });
      const modalText = await page.locator('.ant-modal:visible').first().innerText();
      expect(modalText).toContain('沪深300');
      await page.locator('.ant-modal:visible .ant-modal-close').first().click();
      await page.waitForFunction(
        () =>
          Array.from(document.querySelectorAll('.ant-modal-wrap')).every(
            (el) => getComputedStyle(el as HTMLElement).display === 'none',
          ),
        null,
        { timeout: 5000 },
      );

      // 留一小段窗口捕获迟到的异步报错
      await page.waitForTimeout(300);
      expect(pageErrors).toEqual([]);
      expect(consoleErrors).toEqual([]);
      expect(failedRequests).toEqual([]);
    } finally {
      await page.close();
    }
  }, 120_000);

  it('--positions-only 精简包点击未打包候选股 600519 显示未包含提示且 failedRequests 为 0', async () => {
    expect(browser).not.toBeNull();
    const page = await browser!.newPage({ viewport: { width: 1600, height: 1000 } });
    const { pageErrors, failedRequests } = attachCollectors(page);

    try {
      await page.addInitScript(PRESET_DAY_MODE_SCRIPT);
      await page.goto(pathToFileURL(liteIndexHtmlPath).href, { waitUntil: 'load' });
      await page.waitForSelector('[data-testid="stock-kline-card"]', { timeout: 15_000 });
      await page.waitForSelector('[data-testid="stock-kline-card"] svg.kline-main-svg', { timeout: 15_000 });
      await page.waitForSelector('[data-code="600519"]', { timeout: 15_000 });

      const candRow = page.locator('[data-code="600519"]');
      expect(await candRow.count()).toBe(1);
      await candRow.click();

      await page.waitForFunction(
        () => {
          const card = document.querySelector('[data-testid="stock-kline-card"]');
          return (card?.textContent ?? '').includes('本离线包未包含该标的行情');
        },
        null,
        { timeout: 10_000 },
      );
      await page.waitForTimeout(300);

      expect(failedRequests).toEqual([]);
      expect(pageErrors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 120_000);
});
