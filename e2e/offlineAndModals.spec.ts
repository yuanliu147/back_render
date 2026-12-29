import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { test, expect, type Locator, type Page } from '@playwright/test';
import {
  E2E_HOME,
  PRESET_DAY_MODE_SCRIPT,
  ensureFixtures,
  jumpToDate,
  openReportPage,
  runCliSync,
  serverBaseUrl,
  uninstallClock,
  waitForKlineRendered,
} from './e2eEnv';

interface KlineSnapshotPaths {
  mainD: string[];
  subD: string[];
  candles: string[];
}

async function readStockPaths(card: Locator): Promise<KlineSnapshotPaths> {
  const mainD = await card
    .locator('path.overlay-line')
    .evaluateAll((els) => els.map((e) => e.getAttribute('d') || ''));
  const subD = await card
    .locator('path.sub-line')
    .evaluateAll((els) => els.map((e) => e.getAttribute('d') || ''));
  const candles = await card
    .locator('rect.candle-up, rect.candle-down')
    .evaluateAll((els) => els.map((e) => e.getAttribute('data-date') || ''));
  return { mainD, subD, candles };
}

async function selectStockAndWaitKline(page: Page, card: Locator, code: string): Promise<void> {
  await expect(page.locator(`[data-code="${code}"]`)).toHaveCount(1);
  await page.locator(`[data-code="${code}"]`).click();
  await expect(card.getByText(new RegExp(`（${code}）`))).toBeVisible();
  await waitForKlineRendered(page, (await card.getAttribute('data-testid')) || 'stock-kline-card');
  await expect.poll(async () => card.locator('path.overlay-line').count()).toBeGreaterThan(0);
  await expect.poll(async () => card.locator('path.sub-line').count()).toBeGreaterThan(0);
}

test.describe.serial('离线一致性与弹窗/因子综合验收（spec #10 后半、#11、#9）', () => {
  test.beforeAll(async () => {
    await serverBaseUrl();
  });

  test.afterAll(async () => {
    // 离线用例最后会停掉共享 daemon，这里主动恢复，保证套件顺序变化也稳定
    try {
      await serverBaseUrl();
    } catch {
      // 其他在线 spec 的 beforeAll 也会自行拉起
    }
  });

  test('spec #10（后半）多方案切换正确更新持仓/净值/因子卡；Drawer 与 Modal 打开期间快捷键隔离，Esc 只关弹窗后快捷键恢复；成交明细看买点跳转并切回个股视图', async ({
    page,
  }) => {
    const fx = ensureFixtures();
    await page.setViewportSize({ width: 1440, height: 1000 });
    await openReportPage(page, fx.runs.twoLayer.runId);
    await waitForKlineRendered(page, 'stock-kline-card');

    const stockCard = page.getByTestId('stock-kline-card');
    const factorCard = page.getByTestId('factor-card');
    const stockPanel = page.getByTestId('stock-selection-card');
    const timelineDate = page.getByTestId('timeline-date');
    const timelineRoot = page.getByTestId('timeline-root');

    const heldCodes = async () =>
      stockPanel
        .locator('.br-rows')
        .first()
        .locator('.br-select-row')
        .evaluateAll((els) => els.map((el) => el.getAttribute('data-code') || ''));

    // 跳回首日第 0 天，记录 P1 持仓、净值与因子卡
    await jumpToDate(page, fx.meta.dates[0]);
    await expect(timelineDate).toHaveText(fx.meta.dates[0]);
    const p1Held = await heldCodes();
    expect(p1Held).toContain('600000');
    expect(p1Held).not.toContain('000001');
    const p1Equity = ((await page.getByTestId('kpi-equity').locator('.br-kpi-val').textContent()) ?? '').trim();
    expect(p1Equity).not.toBe('');

    // antd plan-select 切到 P3
    await page.getByTestId('plan-select').click();
    await page.locator('.ant-select-item-option', { hasText: 'P3' }).first().click();

    await expect(stockPanel.locator('[data-code="000001"]')).toBeVisible();
    const p3Held = await heldCodes();
    expect(p3Held).toContain('000001');
    expect(p3Held).not.toContain('600000');
    expect(p3Held).not.toEqual(p1Held);
    expect(((await page.getByTestId('timeline-date').textContent()) ?? '').trim()).toBe(fx.meta.dates[0]);

    const p3Equity = ((await page.getByTestId('kpi-equity').locator('.br-kpi-val').textContent()) ?? '').trim();
    expect(p3Equity).not.toBe(p1Equity);

    // 点新方案个股 000001：个股卡、focus 行与因子卡随之切换
    await selectStockAndWaitKline(page, stockCard, '000001');
    await expect(page.locator('.br-kline-info')).toContainText('000001');
    await expect(page.locator('.br-kline-info')).toContainText('持仓中');
    await expect(factorCard).toContainText('000001');
    await expect(factorCard).toContainText('平安银行');
    await expect(factorCard.locator('.br-factor-v')).toHaveText(['30']);

    // 先让个股卡处于聚焦态（证明 + / - 在底层真会改 span），再打开成交明细 Drawer 测试隔离
    await stockCard.click({ position: { x: 8, y: 150 } });
    await expect(stockCard).toHaveAttribute('data-focused', 'true');
    const spanBeforeDrawer = await stockCard.getAttribute('data-span');
    const dayIdxBeforeDrawer = await timelineRoot.getAttribute('data-day-idx');
    const dateBeforeDrawer = ((await timelineDate.textContent()) ?? '').trim();

    await page.getByTestId('btn-trades').click();
    const drawer = page.getByTestId('trades-drawer');
    await expect(drawer).toBeVisible();
    await expect(drawer.locator('tbody tr.ant-table-row').first()).toBeVisible();

    for (const key of ['T', 'ArrowRight', 'ArrowLeft', '+', '-']) {
      await page.keyboard.press(key);
    }
    expect(await timelineRoot.getAttribute('data-day-idx')).toBe(dayIdxBeforeDrawer);
    expect(((await timelineDate.textContent()) ?? '').trim()).toBe(dateBeforeDrawer);
    expect(await stockCard.getAttribute('data-span')).toBe(spanBeforeDrawer);
    await expect(page.getByTestId('timeline-panel')).toBeVisible();

    await page.keyboard.press('Escape');
    await expect(drawer).toBeHidden();
    await expect(page.locator('.ant-drawer-open')).toHaveCount(0);
    expect(((await timelineDate.textContent()) ?? '').trim()).toBe(dateBeforeDrawer);
    expect(await timelineRoot.getAttribute('data-day-idx')).toBe(dayIdxBeforeDrawer);

    // 弹窗关闭后再按一次 ArrowRight，日期恢复前进 1 天
    const beforeIdxNum = Number(dayIdxBeforeDrawer);
    await page.keyboard.press('ArrowRight');
    await expect(timelineRoot).toHaveAttribute('data-day-idx', String(beforeIdxNum + 1));
    await expect(timelineDate).toHaveText(fx.meta.dates[beforeIdxNum + 1]);

    // 指标库 Modal 同样隔离 T / 方向键 / + / -
    await stockCard.click({ position: { x: 8, y: 150 } });
    await expect(stockCard).toHaveAttribute('data-focused', 'true');
    const spanBeforeLib = await stockCard.getAttribute('data-span');
    const dayIdxBeforeLib = await timelineRoot.getAttribute('data-day-idx');
    const dateBeforeLib = ((await timelineDate.textContent()) ?? '').trim();

    await stockCard.getByTestId('btn-add-sub').click();
    const libModal = page.getByTestId('indicator-lib-modal');
    await expect(libModal).toBeVisible();
    for (const key of ['T', 'ArrowRight', 'ArrowLeft', '+', '-']) {
      await page.keyboard.press(key);
    }
    expect(await timelineRoot.getAttribute('data-day-idx')).toBe(dayIdxBeforeLib);
    expect(((await timelineDate.textContent()) ?? '').trim()).toBe(dateBeforeLib);
    expect(await stockCard.getAttribute('data-span')).toBe(spanBeforeLib);
    await page.keyboard.press('Escape');
    await expect(libModal).toBeHidden();
    expect(await timelineRoot.getAttribute('data-day-idx')).toBe(dayIdxBeforeLib);

    // 在「只看板块」模式下打开成交明细，点「看买点」应跳回 buyDate、显示对应个股 K 线并自动切回只看个股
    await page.getByTestId('kv-sector').click();
    await expect(page.getByTestId('kv-sector')).toHaveAttribute('data-on', 'true');
    await expect(stockCard).toHaveCount(0);
    await page.getByTestId('btn-trades').click();
    await expect(drawer).toBeVisible();

    const row = drawer
      .locator('tbody tr.ant-table-row')
      .filter({ hasText: '002371' })
      .filter({ hasText: fx.meta.dates[50] })
      .first();
    await expect(row).toBeVisible();
    await row.getByRole('button', { name: '看买点' }).click();

    await expect(drawer).toBeHidden();
    await expect(page.getByTestId('kv-stock')).toHaveAttribute('data-on', 'true');
    await expect(timelineDate).toHaveText(fx.meta.dates[50]);
    await expect(stockCard).toBeVisible();
    await expect(stockCard).toContainText('002371');
    await expect(page.locator('.br-kline-info')).toContainText('002371');
    await expect(page.locator('.br-kline-info')).toContainText('持仓中');
  });

  test('spec #11 焦点保持与因子卡当日性：A 卖出后仍显示 A 并提示当日未持仓；持仓不变日播到变化日 statusNote/强度因子更新为新值', async ({
    page,
  }) => {
    const fx = ensureFixtures();
    await page.setViewportSize({ width: 1440, height: 1000 });
    await openReportPage(page, fx.runs.twoLayer.runId);
    await waitForKlineRendered(page, 'stock-kline-card');

    const stockCard = page.getByTestId('stock-kline-card');
    const factorCard = page.getByTestId('factor-card');
    const timelineRoot = page.getByTestId('timeline-root');
    const timelineDate = page.getByTestId('timeline-date');
    const strengthCell = factorCard
      .locator('.br-factor-cell', { hasText: String(fx.meta.newFactorKey) })
      .locator('.br-factor-v');

    const heldCodes = async () =>
      page
        .getByTestId('stock-selection-card')
        .locator('.br-rows')
        .first()
        .locator('.br-select-row')
        .evaluateAll((els) => els.map((el) => el.getAttribute('data-code') || ''));

    // 1) 选中个股 A=600000，跳转到它已卖出的日期 dates[31] → 个股 K 线仍显示 600000 且提示「当日未持仓」
    await expect(page.locator('[data-code="600000"]')).toHaveCount(1);
    await page.locator('[data-code="600000"]').click();
    await jumpToDate(page, fx.meta.dates[31]);
    await expect(timelineDate).toHaveText(fx.meta.dates[31]);
    await expect(stockCard).toContainText('600000');
    await expect(stockCard.locator('rect.candle-up, rect.candle-down').first()).toBeVisible();
    await expect(page.locator('.br-kline-info')).toContainText('当日未持仓');
    await expect(
      page.locator('.br-kline-info .ant-tag', { hasText: '当日未持仓' }),
    ).toBeVisible();
    expect(await heldCodes()).not.toContain('600000');

    // 2) 焦点已保留在 600000 上（无需也无法在已卖出日重选它），跳回 dates[23]（prevDate）→ 因子卡显示旧值（强度 10），不含「明日拟卖」
    await expect(factorCard).toContainText('600000');
    await jumpToDate(page, fx.meta.prevDate);
    await expect(timelineDate).toHaveText(fx.meta.prevDate);
    expect(fx.meta.dates.indexOf(fx.meta.prevDate) + 1).toBe(fx.meta.dates.indexOf(fx.meta.changeDate));
    await expect(strengthCell).toHaveText('10');
    const fcBefore = (await factorCard.textContent()) || '';
    expect(fcBefore).not.toContain(fx.meta.newStatusNote);
    expect(fcBefore).not.toContain('明日拟卖');
    const heldBefore = await heldCodes();
    expect(heldBefore).toContain('600000');
    const stockRow600000 = page.getByTestId('stock-selection-card').locator('[data-code="600000"]');
    await expect(stockRow600000).toBeVisible();
    await expect(stockRow600000).not.toContainText('明日拟卖');

    // 3) 播放精确 1 步到 changeDate：日期变为 changeDate，状态标签与因子变为「明日拟卖」/ 99，而当日持仓列表不变
    let i0 = 0;
    let dayIdxAfter = '';
    let dateAfter = '';
    await page.clock.install();
    try {
      const speedMs = Number(await timelineRoot.getAttribute('data-speed-ms'));
      i0 = Number(await timelineRoot.getAttribute('data-day-idx'));
      expect(i0).toBe(fx.meta.dates.indexOf(fx.meta.prevDate));
      expect(speedMs).toBeGreaterThan(0);
      await page.getByTestId('btn-toggle-play').click();
      await expect(timelineRoot).toHaveAttribute('data-playing', 'true');
      await page.clock.runFor(speedMs);
      dayIdxAfter = (await timelineRoot.getAttribute('data-day-idx')) ?? '';
      dateAfter = ((await timelineDate.textContent()) ?? '').trim();
    } finally {
      await uninstallClock(page);
    }

    expect(dayIdxAfter).toBe(String(i0 + 1));
    expect(dateAfter).toBe(fx.meta.changeDate);
    await expect(timelineDate).toHaveText(fx.meta.changeDate);
    await expect(factorCard).toContainText(fx.meta.newStatusNote);
    await expect(factorCard).toContainText('明日拟卖');
    await expect(strengthCell).toHaveText(String(fx.meta.newFactorValue));
    await expect(stockRow600000).toContainText('明日拟卖');

    const heldAfter = await heldCodes();
    expect(heldAfter).toEqual(heldBefore);

    if ((await timelineRoot.getAttribute('data-playing')) === 'true') {
      await page.getByTestId('btn-toggle-play').click();
    }
  });

  test('spec #9 离线 file:// 直开与分享完整性：无 HTTP 服务下完整包在线一致、候选股/指数弹窗/MACD-RSI-换手可用、0 报错 0 失败请求、无 CDN；轻量包候选股友好空态零请求', async ({
    browser,
    page,
  }) => {
    const fx = ensureFixtures();
    const base = await serverBaseUrl();
    await page.setViewportSize({ width: 1440, height: 900 });
    await openReportPage(page, fx.runs.twoLayer.runId);
    await waitForKlineRendered(page, 'stock-kline-card');

    const onlineCard = page.getByTestId('stock-kline-card');
    const timelineDate = page.getByTestId('timeline-date');
    const onlineDate0 = ((await timelineDate.textContent()) ?? '').trim();
    expect(onlineDate0).toBe(fx.meta.dates[0]);

    await expect.poll(async () => onlineCard.locator('path.overlay-line').count()).toBeGreaterThanOrEqual(4);
    await expect.poll(async () => onlineCard.locator('path.sub-line').count()).toBeGreaterThanOrEqual(2);
    await page.waitForTimeout(200);

    const onlineInitial = await readStockPaths(onlineCard);
    expect(onlineInitial.mainD.length).toBeGreaterThanOrEqual(4);
    expect(onlineInitial.subD.length).toBeGreaterThanOrEqual(2);
    expect(onlineInitial.candles.length).toBeGreaterThan(0);

    // 在线点开只在 candidates 出现的 600519 记录其 K 线路径用于离线一致性比对
    await selectStockAndWaitKline(page, onlineCard, '600519');
    await page.waitForTimeout(200);
    const online519 = await readStockPaths(onlineCard);
    expect(online519.mainD.length).toBeGreaterThanOrEqual(4);
    expect(online519.subD.length).toBeGreaterThanOrEqual(2);
    expect(online519.candles.length).toBeGreaterThan(0);

    // 构建完整离线包与 --positions-only 轻量包
    const fullDir = path.join(E2E_HOME, 'offline-site');
    const liteDir = path.join(E2E_HOME, 'offline-lite');
    const b1 = runCliSync(
      ['build', fx.runs.twoLayer.runDir, '--out', fullDir, '--json'],
      { BACK_RENDER_HOME: E2E_HOME, BACK_RENDER_BROWSER_CMD: 'true' },
      120_000,
    );
    const fullInfo = JSON.parse(b1.trim()) as { indexHtmlPath: string };
    const b2 = runCliSync(
      ['build', fx.runs.twoLayer.runDir, '--positions-only', '--out', liteDir, '--json'],
      { BACK_RENDER_HOME: E2E_HOME, BACK_RENDER_BROWSER_CMD: 'true' },
      120_000,
    );
    const liteInfo = JSON.parse(b2.trim()) as { indexHtmlPath: string };

    expect(fs.existsSync(fullInfo.indexHtmlPath)).toBe(true);
    expect(fs.existsSync(liteInfo.indexHtmlPath)).toBe(true);
    expect(fullInfo.indexHtmlPath).not.toBe(liteInfo.indexHtmlPath);
    expect(fs.readFileSync(fullInfo.indexHtmlPath, 'utf8')).toContain('back-render-site');
    // 完整包含候选股 600519 的 K 线文件；positions-only 不含 600519 但含持仓股 600000
    expect(fs.existsSync(path.join(fullDir, 'data', 'kline', 'stock_600519.js'))).toBe(true);
    expect(fs.existsSync(path.join(liteDir, 'data', 'kline', 'stock_600519.js'))).toBe(false);
    expect(fs.existsSync(path.join(liteDir, 'data', 'kline', 'stock_600000.js'))).toBe(true);

    // 停掉共享 daemon 并验证 HTTP 端口确实不再监听
    runCliSync(['stop'], { BACK_RENDER_HOME: E2E_HOME, BACK_RENDER_BROWSER_CMD: 'true' });
    await expect
      .poll(
        async () => {
          try {
            const r = await fetch(base, { signal: AbortSignal.timeout(1000) });
            return r.ok || r.status > 0;
          } catch {
            return false;
          }
        },
        { timeout: 10_000 },
      )
      .toBe(false);
    const downProbe = await fetch(base).then(
      () => 'up',
      () => 'down',
    );
    expect(downProbe).toBe('down');

    // 打开完整离线包（独立 context，1440x900 与在线一致）
    const ctxFull = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    try {
      const fp = await ctxFull.newPage();
      const pageErrors: string[] = [];
      const consoleErrors: string[] = [];
      const failedRequests: string[] = [];
      const httpErrors: string[] = [];
      const nonFileRequests: string[] = [];
      fp.on('request', (req) => {
        const u = req.url();
        if (!u.startsWith('file:') && !u.startsWith('data:') && !u.startsWith('blob:')) nonFileRequests.push(u);
      });
      fp.on('pageerror', (err) => pageErrors.push(String(err)));
      fp.on('console', (msg) => {
        if (msg.type() === 'error') consoleErrors.push(msg.text());
      });
      fp.on('requestfailed', (req) => failedRequests.push(`${req.url()} ${req.failure()?.errorText ?? ''}`));
      fp.on('response', (res) => {
        if (res.status() >= 400) httpErrors.push(`${res.status()} ${res.url()}`);
      });

      await fp.addInitScript(PRESET_DAY_MODE_SCRIPT);
      await fp.goto(pathToFileURL(fullInfo.indexHtmlPath).href);
      await expect(fp.getByTestId('stock-kline-card')).toBeVisible({ timeout: 20_000 });
      await waitForKlineRendered(fp, 'stock-kline-card');
      await expect.poll(async () => ((await fp.getByTestId('timeline-date').textContent()) ?? '').trim()).toBe(onlineDate0);
      await expect.poll(async () => (await readStockPaths(fp.getByTestId('stock-kline-card'))).mainD.length).toBe(
        onlineInitial.mainD.length,
      );
      await expect.poll(async () => (await readStockPaths(fp.getByTestId('stock-kline-card'))).subD.length).toBe(
        onlineInitial.subD.length,
      );
      await fp.waitForTimeout(150);

      const offInitial = await readStockPaths(fp.getByTestId('stock-kline-card'));
      expect(offInitial.mainD).toEqual(onlineInitial.mainD);
      expect(offInitial.subD).toEqual(onlineInitial.subD);
      expect(offInitial.candles).toEqual(onlineInitial.candles);

      // 候选股 600519 离线 K 线与在线完全一致
      const fullStockCard = fp.getByTestId('stock-kline-card');
      await selectStockAndWaitKline(fp, fullStockCard, '600519');
      await fp.waitForTimeout(150);
      const off519 = await readStockPaths(fullStockCard);
      expect(off519.mainD).toEqual(online519.mainD);
      expect(off519.subD).toEqual(online519.subD);
      expect(off519.candles).toEqual(online519.candles);
      expect(off519.candles.length).toBeGreaterThan(0);

      // 点击主时间轴切换日期（先滚回视口内再取坐标点击，防止前序点击候选股后时间轴在视口外）
      await fp.getByTestId('timeline-panel').scrollIntoViewIfNeeded();
      const tsvg = fp.getByTestId('timeline-main-svg');
      await tsvg.scrollIntoViewIfNeeded();
      const tb = await tsvg.boundingBox();
      expect(tb).toBeTruthy();
      expect(tb!.y).toBeGreaterThanOrEqual(0);
      await fp.mouse.click(tb!.x + 58 + (tb!.width - 58 - 22) * 0.3, tb!.y + 40);
      await expect
        .poll(async () => ((await fp.getByTestId('timeline-date').textContent()) ?? '').trim())
        .not.toBe(onlineDate0);
      const offDateAfterClick = ((await fp.getByTestId('timeline-date').textContent()) ?? '').trim();
      expect(fx.meta.dates).toContain(offDateAfterClick);
      await expect(fp.locator('.br-kpi-date')).toHaveText(`账户回放日期：${offDateAfterClick}`);

      // 钉住 VOL（副图 2 格），再切换 RSI、换手(TURN)、切回 MACD
      await fullStockCard.getByTestId('pin-sub-vol').click();
      await expect(fullStockCard.locator('.sub-pane')).toHaveCount(2);

      const toggleLib = async (itemTestId: string) => {
        await fullStockCard.getByTestId('btn-add-sub').click();
        await expect(fp.getByTestId('indicator-lib-modal')).toBeVisible();
        await fp.getByTestId(itemTestId).click();
        await fp.keyboard.press('Escape');
        await expect(fp.getByTestId('indicator-lib-modal')).toBeHidden();
      };

      await toggleLib('lib-item-rsi');
      await expect(fullStockCard.locator('.sub-pane')).toHaveCount(1);
      await expect(fullStockCard.locator('.sub-pane[data-sub-id="rsi"]')).toHaveCount(1);
      expect((await fullStockCard.locator('.kline-sub-svg').textContent()) || '').toContain('RSI');

      await toggleLib('lib-item-turn');
      await expect(fullStockCard.locator('.sub-pane')).toHaveCount(1);
      await expect(fullStockCard.locator('.sub-pane[data-sub-id="turn"]')).toHaveCount(1);
      expect((await fullStockCard.locator('.kline-sub-svg').textContent()) || '').toContain('TURN');

      // 点副图 Tab 的 MACD 标签切回 MACD 单显（指标库列表项是添加/移除开关，Tab 标签才是单显）
      await fullStockCard.locator('[data-sub-tab="macd"] span').nth(1).click();
      await expect(fullStockCard.locator('.sub-pane[data-sub-id="macd"]')).toHaveCount(1);
      await expect(fullStockCard.locator('.sub-pane')).toHaveCount(1);
      expect((await fullStockCard.locator('.kline-sub-svg').textContent()) || '').toContain('MACD(');

      // 点市场环境沪深300 chip 打开指数 K 线弹窗
      await fp.getByTestId('btn-index-hs300').click();
      const hsModal = fp.locator('.ant-modal', { hasText: '沪深300 指数 K 线' });
      await expect(hsModal).toBeVisible();
      const modalKline = fp.getByTestId('index-hs-modal-kline');
      await expect(modalKline).toBeVisible();
      await expect
        .poll(async () => modalKline.locator('rect.candle-up, rect.candle-down').count(), { timeout: 15_000 })
        .toBeGreaterThan(0);
      await fp.keyboard.press('Escape');
      await expect(hsModal).toBeHidden();

      // <head> 无外部 CDN 链接；应用自身 error-badge 未出现
      const headCheck = await fp.evaluate(() => {
        const nodes = Array.from(document.head.querySelectorAll('script[src], link[href]'));
        const raw = nodes.map((el) => el.getAttribute('src') || el.getAttribute('href') || '');
        const resolved = nodes.map((el) =>
          el instanceof HTMLScriptElement ? el.src : (el as HTMLLinkElement).href,
        );
        const inner = document.head.innerHTML;
        return {
          raw,
          resolved,
          externalScript: /<script[^>]+https?:\/\//i.test(inner),
          externalLink: /<link[^>]+https?:\/\//i.test(inner),
          count: nodes.length,
        };
      });
      expect(headCheck.count).toBeGreaterThan(0);
      expect(headCheck.externalScript).toBe(false);
      expect(headCheck.externalLink).toBe(false);
      for (const r of headCheck.raw) expect(r.startsWith('file:') || r.startsWith('./')).toBe(true);
      for (const r of headCheck.resolved) expect(r.startsWith('file:')).toBe(true);

      await fp.waitForTimeout(300);
      expect(await fp.getByTestId('error-badge').count()).toBe(0);
      expect(pageErrors, `离线完整包 pageerror: ${pageErrors.join('\n')}`).toEqual([]);
      expect(consoleErrors, `离线完整包 console.error: ${consoleErrors.join('\n')}`).toEqual([]);
      expect(failedRequests, `离线完整包 requestfailed: ${failedRequests.join('\n')}`).toEqual([]);
      expect(httpErrors, `离线完整包 HTTP>=400: ${httpErrors.join('\n')}`).toEqual([]);
      expect(nonFileRequests, `离线完整包非 file 协议外部请求: ${nonFileRequests.join('\n')}`).toEqual([]);
    } finally {
      await ctxFull.close();
    }

    // 打开轻量包：点未持仓候选股 600519 → 友好空态、0 K 线请求、0 requestfailed、0 console error
    const ctxLite = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    try {
      const lp = await ctxLite.newPage();
      const litePageErrors: string[] = [];
      const liteConsoleErrors: string[] = [];
      const liteFailedReqs: string[] = [];
      const allRequests: string[] = [];
      lp.on('pageerror', (err) => litePageErrors.push(String(err)));
      lp.on('console', (msg) => {
        if (msg.type() === 'error') liteConsoleErrors.push(msg.text());
      });
      lp.on('requestfailed', (req) =>
        liteFailedReqs.push(`${req.url()} ${req.failure()?.errorText ?? ''}`),
      );
      lp.on('request', (req) => allRequests.push(req.url()));

      await lp.addInitScript(PRESET_DAY_MODE_SCRIPT);
      await lp.goto(pathToFileURL(liteInfo.indexHtmlPath).href);
      await expect(lp.getByTestId('stock-kline-card')).toBeVisible({ timeout: 20_000 });
      await waitForKlineRendered(lp, 'stock-kline-card');
      await lp.waitForTimeout(300);
      expect(liteFailedReqs).toEqual([]);

      // 清空首屏请求记录，仅观察点击 600519 之后发出的请求
      allRequests.length = 0;
      await expect(lp.locator('[data-code="600519"]')).toHaveCount(1);
      await lp.locator('[data-code="600519"]').click();

      const liteStockCard = lp.getByTestId('stock-kline-card');
      await expect(liteStockCard).toContainText('本离线包未包含该标的行情', { timeout: 15_000 });
      await lp.waitForTimeout(300);

      const klineReqs = allRequests.filter((u) => u.includes('/data/kline/') || u.includes('600519'));
      expect(klineReqs).toEqual([]);
      expect(allRequests).toEqual([]);
      expect(liteFailedReqs).toEqual([]);
      expect(liteConsoleErrors.join('\n')).not.toContain('ERR_FILE_NOT_FOUND');
      expect(liteConsoleErrors, `轻量包 console.error: ${liteConsoleErrors.join('\n')}`).toEqual([]);
      expect(litePageErrors, `轻量包 pageerror: ${litePageErrors.join('\n')}`).toEqual([]);
      expect(await lp.getByTestId('error-badge').count()).toBe(0);
    } finally {
      await ctxLite.close();
    }

    // 测试末尾恢复共享 daemon 供后续在线测试使用
    await serverBaseUrl();
  });
});
