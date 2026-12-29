import { test, expect, type Locator } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  E2E_HOME,
  ensureFixtures,
  openReportPage,
  runCliSync,
  serverBaseUrl,
  setMaskFuture,
  waitForKlineRendered,
} from './e2eEnv';

const readPos = async (pos: Locator): Promise<string> => ((await pos.textContent()) ?? '').trim();

test('默认进入批次模式且1440x900首屏可见批次时间轴', async ({ page }) => {
  const fx = ensureFixtures();
  await page.setViewportSize({ width: 1440, height: 900 });
  await openReportPage(page, fx.runs.twoLayer.runId, { viewMode: 'batch' });

  await expect(page.getByTestId('batch-summary-bar')).toBeVisible();
  const panel = page.getByTestId('batch-timeline-panel');
  await expect(panel).toBeVisible();
  await expect(page.getByTestId('timeline-date')).toHaveCount(0);

  const box = await panel.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.y).toBeGreaterThanOrEqual(0);
  expect(box!.y + box!.height).toBeLessThanOrEqual(900);

  await expect(page.getByTestId('stock-kline-card')).toBeVisible();
  await waitForKlineRendered(page, 'stock-kline-card');
});

test('切批次联动K线区间与键盘且无自动播放', async ({ page }) => {
  const fx = ensureFixtures();
  await page.setViewportSize({ width: 1440, height: 900 });
  await openReportPage(page, fx.runs.twoLayer.runId, { viewMode: 'batch' });
  await waitForKlineRendered(page, 'stock-kline-card');

  const pos = page.getByTestId('batch-timeline-pos');
  const stockCard = page.getByTestId('stock-kline-card');

  await expect(pos).toContainText('第 1 /');
  const pos0 = await readPos(pos);
  const legs0 = (await page.getByTestId('batch-leg-card').allTextContents()).join('|');
  const title0 = (await page.getByTestId('batch-legs-title').textContent()) ?? '';
  const range0 = (await page.getByTestId('batch-kpi-range').textContent()) ?? '';
  const cursorIdx0 = await stockCard.getAttribute('data-cursor-idx');

  await page.getByTestId('batch-next').click();
  await expect.poll(() => readPos(pos)).not.toBe(pos0);
  const pos1 = await readPos(pos);

  const legs1 = (await page.getByTestId('batch-leg-card').allTextContents()).join('|');
  const title1 = (await page.getByTestId('batch-legs-title').textContent()) ?? '';
  expect(title1 + legs1).not.toBe(title0 + legs0);
  expect(((await page.getByTestId('batch-kpi-range').textContent()) ?? '')).not.toBe(range0);
  await expect.poll(() => stockCard.getAttribute('data-cursor-idx')).not.toBe(cursorIdx0);

  await page.keyboard.press('ArrowLeft');
  await expect.poll(() => readPos(pos)).toBe(pos0);

  await page.keyboard.press('ArrowRight');
  await expect.poll(() => readPos(pos)).toBe(pos1);

  const waitWindowStable = async () => {
    await expect
      .poll(
        async () => {
          const snap = async () =>
            [
              await stockCard.getAttribute('data-span'),
              await stockCard.getAttribute('data-shift'),
              await stockCard.getAttribute('data-ypan'),
              await stockCard.getAttribute('data-cursor-idx'),
            ].join(',');
          const a = await snap();
          await page.waitForTimeout(120);
          const b = await snap();
          return a === b && b !== '';
        },
        { timeout: 15_000 },
      )
      .toBe(true);
  };
  await waitWindowStable();

  // 手动放大到默认批次跨度（>=20）以下，确保后续切批重置后跨度必然不同
  const spanBeforeZoom = await stockCard.getAttribute('data-span');
  for (let i = 0; i < 40; i++) {
    if (Number(await stockCard.getAttribute('data-span')) < 20) break;
    await stockCard.getByTestId('kline-zoom-in').click();
  }
  await expect.poll(async () => Number(await stockCard.getAttribute('data-span'))).toBeLessThan(20);
  const spanAfterZoom = await stockCard.getAttribute('data-span');
  expect(spanAfterZoom).not.toBe(spanBeforeZoom);

  const mainBox = stockCard.locator('.kline-main-box');
  await mainBox.scrollIntoViewIfNeeded();
  const box = await mainBox.boundingBox();
  expect(box).not.toBeNull();
  const cx = box!.x + box!.width / 2;
  const cy = box!.y + box!.height / 2;

  const shiftBeforeDrag = await stockCard.getAttribute('data-shift');
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.move(cx - 120, cy + 20, { steps: 6 });
  await page.mouse.up();
  if ((await stockCard.getAttribute('data-shift')) === shiftBeforeDrag) {
    await page.mouse.move(cx, cy);
    await page.mouse.down();
    await page.mouse.move(cx + 120, cy - 20, { steps: 6 });
    await page.mouse.up();
  }
  await expect.poll(() => stockCard.getAttribute('data-shift')).not.toBe(shiftBeforeDrag);
  const shiftAfterDrag = await stockCard.getAttribute('data-shift');

  await page.mouse.move(cx + 45, cy + 15);
  await page.mouse.move(cx, cy);
  await page.waitForTimeout(250);
  expect(await stockCard.getAttribute('data-span')).toBe(spanAfterZoom);
  expect(await stockCard.getAttribute('data-shift')).toBe(shiftAfterDrag);

  // 再切下一批：批次位置变化且 K 线窗口重置到新批次默认跨度（>=20）
  await page.getByTestId('batch-next').click();
  await expect.poll(() => readPos(pos)).not.toBe(pos1);
  await expect.poll(async () => Number(await stockCard.getAttribute('data-span'))).toBeGreaterThanOrEqual(20);

  // Space 不触发自动播放（先点非按钮标题移走按钮焦点，避免原生 Space click）
  await page.locator('.br-title').click();
  const posBeforeSpace = (await pos.textContent()) ?? '';
  await page.keyboard.press('Space');
  await page.waitForTimeout(1500);
  expect((await pos.textContent()) ?? '').toBe(posBeforeSpace);
});

test('K线缩放与全方向滑动及未聚焦滚轮不拦截', async ({ page }) => {
  const fx = ensureFixtures();
  await page.setViewportSize({ width: 1440, height: 900 });
  await openReportPage(page, fx.runs.twoLayer.runId, { viewMode: 'batch' });
  await waitForKlineRendered(page, 'stock-kline-card');

  const stockCard = page.getByTestId('stock-kline-card');
  const mainBox = stockCard.locator('.kline-main-box');
  await mainBox.scrollIntoViewIfNeeded();
  const box = await mainBox.boundingBox();
  expect(box).not.toBeNull();
  const cx = box!.x + box!.width / 2;
  const cy = box!.y + box!.height / 2;

  // 点击主图聚焦（先移动鼠标到目标点再按下，模拟真实悬停后点击）
  await page.mouse.move(cx, cy);
  await page.waitForTimeout(100);
  await page.mouse.down();
  await page.mouse.up();
  await expect(stockCard).toHaveAttribute('data-focused', 'true');

  await page.mouse.move(cx, cy);
  const yPan0 = await stockCard.getAttribute('data-ypan');
  await page.mouse.wheel(0, 120);
  await expect.poll(() => stockCard.getAttribute('data-ypan')).not.toBe(yPan0);

  const span0 = await stockCard.getAttribute('data-span');
  await page.keyboard.down('Control');
  await page.mouse.wheel(0, 120);
  await page.keyboard.up('Control');
  await expect.poll(() => stockCard.getAttribute('data-span')).not.toBe(span0);

  const shiftD0 = await stockCard.getAttribute('data-shift');
  const yPanD0 = await stockCard.getAttribute('data-ypan');
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.move(cx + 160, cy - 60, { steps: 6 });
  await page.mouse.up();
  await expect.poll(() => stockCard.getAttribute('data-shift')).not.toBe(shiftD0);
  await expect.poll(() => stockCard.getAttribute('data-ypan')).not.toBe(yPanD0);

  await page.keyboard.press('Escape');
  await expect(stockCard).toHaveAttribute('data-focused', 'false');

  const yPanU = await stockCard.getAttribute('data-ypan');
  const spanU = await stockCard.getAttribute('data-span');
  await page.mouse.move(cx, cy);
  await page.mouse.wheel(0, 200);
  await page.keyboard.down('Control');
  await page.mouse.wheel(0, 120);
  await page.keyboard.up('Control');
  await page.waitForTimeout(200);
  expect(await stockCard.getAttribute('data-ypan')).toBe(yPanU);
  expect(await stockCard.getAttribute('data-span')).toBe(spanU);
  await expect(stockCard).toHaveAttribute('data-focused', 'false');
});

test('原指标副图指标库参数复权与板块切换完整保留', async ({ page }) => {
  const fx = ensureFixtures();
  await page.setViewportSize({ width: 1440, height: 900 });
  await openReportPage(page, fx.runs.twoLayer.runId, { viewMode: 'batch' });
  await waitForKlineRendered(page, 'stock-kline-card');

  const stockCard = page.getByTestId('stock-kline-card');
  await stockCard.getByTestId('chip-price-qfq').click();
  await expect(stockCard.getByTestId('chip-price-qfq')).toHaveAttribute('data-on', 'true');
  await stockCard.getByTestId('chip-price-raw').click();
  await expect(stockCard.getByTestId('chip-price-raw')).toHaveAttribute('data-on', 'true');

  await stockCard.getByTestId('btn-add-sub').click();
  const lib = page.getByTestId('indicator-lib-modal');
  await expect(lib).toBeVisible();
  await expect(lib).not.toContainText('因子');
  await page.getByTestId('lib-item-kdj').click();
  await page.locator('.ant-modal-close').first().click();
  await expect(lib).toBeHidden();
  await expect(stockCard.getByTestId('pin-sub-kdj')).toHaveText('●');
  await stockCard.getByTestId('pin-sub-macd').click();
  await expect(stockCard.getByTestId('pin-sub-kdj')).toHaveText('●');
  await expect(stockCard.getByTestId('pin-sub-macd')).toHaveText('●');
  const subCount = await stockCard.locator('.sub-pane').count();
  expect(subCount).toBe(2);
  expect(subCount).toBeLessThanOrEqual(3);

  const chip = page.locator('[data-testid="batch-sector-chip"][data-code="881101"]');
  await expect(chip).toBeVisible();
  await expect(page.getByTestId('kv-stock')).toHaveAttribute('data-on', 'true');

  await chip.click();
  await expect(page.getByTestId('kv-sector')).toHaveAttribute('data-on', 'true');
  await expect(page.getByTestId('board-kline-card')).toBeVisible();
  await expect(page.getByTestId('board-kline-card')).toContainText('881101');

  await page.getByTestId('batch-leg-card').first().click();
  await expect(page.getByTestId('kv-stock')).toHaveAttribute('data-on', 'true');
  await expect(stockCard).toBeVisible();

  await page.getByTestId('kv-both').click();
  await expect(page.getByTestId('kv-both')).toHaveAttribute('data-on', 'true');
  await expect(stockCard).toBeVisible();
  await expect(page.getByTestId('board-kline-card')).toBeVisible();
  await expect(page.getByTestId('ref-kline-card')).toHaveCount(0);

  await chip.click();
  await expect(page.getByTestId('board-kline-card')).toBeVisible();
  await expect(page.getByTestId('board-kline-card')).toContainText('881101');
  await expect(stockCard).toBeVisible();
  await expect(page.getByTestId('kv-both')).toHaveAttribute('data-on', 'true');
});

test('盲测遮罩默认关闭手动开启后上下层与K线严格截断', async ({ page }) => {
  const fx = ensureFixtures();
  await page.setViewportSize({ width: 1440, height: 900 });
  await openReportPage(page, fx.runs.twoLayer.runId, { viewMode: 'batch' });

  const pos = page.getByTestId('batch-timeline-pos');
  for (let i = 0; i < 50 && !((await pos.textContent()) ?? '').includes('第 1 /'); i++) {
    const prev = page.getByTestId('batch-prev');
    if (await prev.isDisabled()) break;
    await prev.click();
  }
  await expect(pos).toContainText('第 1 /');
  await expect(page.getByTestId('batch-next')).toBeEnabled();

  await setMaskFuture(page, false);
  await expect(page.locator('.batch-mini-bar[data-tone="real"]').first()).toBeVisible();
  await expect(page.locator('.batch-mini-bar[data-tone="neutral"]')).toHaveCount(0);

  await waitForKlineRendered(page, 'stock-kline-card');
  const stockCard = page.getByTestId('stock-kline-card');
  const maxDate = async (card: Locator): Promise<string> => {
    const dates = await card
      .locator('rect.candle-up, rect.candle-down')
      .evaluateAll((els) => els.map((e) => e.getAttribute('data-date') || '').filter(Boolean).sort());
    return dates[dates.length - 1] || '';
  };
  const dUnmasked = await maxDate(stockCard);
  expect(dUnmasked).not.toBe('');

  await setMaskFuture(page, true);

  const selBlk = page.locator('.batch-blk[data-selected="true"]');
  await expect(selBlk).toBeVisible();
  await expect(selBlk.locator('.batch-blk-ret')).toContainText('%');
  await expect(page.getByTestId('batch-kpi-ret')).not.toContainText('--');

  const unrevealed = page.locator('.batch-blk').filter({ hasText: '未揭示' });
  const uCount = await unrevealed.count();
  expect(uCount).toBeGreaterThan(0);
  for (let i = 0; i < uCount; i++) {
    const blk = unrevealed.nth(i);
    await expect(blk.locator('[data-leg]')).toHaveCount(0);
    expect(((await blk.textContent()) ?? '')).not.toContain('%');
  }

  const holding = page.locator('.batch-blk').filter({ hasText: '持有中…' });
  const hCount = await holding.count();
  expect(hCount).toBeGreaterThan(0);
  for (let i = 0; i < hCount; i++) {
    expect(((await holding.nth(i).textContent()) ?? '')).not.toContain('%');
  }

  const neutralBars = page.locator('.batch-mini-bar[data-tone="neutral"]');
  expect(await neutralBars.count()).toBeGreaterThan(0);
  const heights = await neutralBars.evaluateAll((els) =>
    Array.from(new Set(els.map((e) => e.getAttribute('height')))),
  );
  expect(heights).toHaveLength(1);

  await expect
    .poll(async () => {
      const d = await maxDate(stockCard);
      return d !== '' && d < dUnmasked;
    })
    .toBe(true);
  const dMasked = await maxDate(stockCard);
  expect(dMasked).not.toBe('');
  expect(dMasked < dUnmasked).toBe(true);

  const panRight = stockCard.getByTestId('kline-pan-right');
  for (let i = 0; i < 5; i++) {
    await panRight.click();
  }
  await expect.poll(() => maxDate(stockCard)).toBe(dMasked);

  await setMaskFuture(page, false);
  await expect.poll(async () => page.locator('.batch-mini-bar[data-tone="real"]').count()).toBeGreaterThan(0);
  await expect(page.locator('.batch-mini-bar[data-tone="neutral"]')).toHaveCount(0);
});

test('离线包file直开批次模式完整可用', async ({ browser }) => {
  const fx = ensureFixtures();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'br-batch-e2e-'));
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  try {
    const outDir = path.join(tmp, 'offline');
    const out = runCliSync(
      ['build', fx.runs.twoLayer.runDir, '--out', outDir, '--json'],
      { ...process.env, BACK_RENDER_HOME: E2E_HOME, BACK_RENDER_BROWSER_CMD: 'true' },
      120_000,
    );
    const info = JSON.parse(out.trim()) as { indexHtmlPath: string };

    const page = await context.newPage();
    const pageErrors: string[] = [];
    const failedRequests: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(String(err)));
    page.on('requestfailed', (req) =>
      failedRequests.push(`${req.url()} ${req.failure()?.errorText ?? ''}`),
    );

    await page.goto(pathToFileURL(info.indexHtmlPath).href);
    await expect(page.getByTestId('batch-summary-bar')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('batch-timeline-panel')).toBeVisible({ timeout: 20_000 });

    const pos = page.getByTestId('batch-timeline-pos');
    const pos0 = (await pos.textContent()) ?? '';
    await page.getByTestId('batch-next').click();
    await expect.poll(async () => (await pos.textContent()) ?? '').not.toBe(pos0);

    const stockCard = page.getByTestId('stock-kline-card');
    await expect(stockCard).toBeVisible();
    await expect
      .poll(async () => stockCard.locator('rect.candle-up, rect.candle-down').count(), { timeout: 20_000 })
      .toBeGreaterThan(0);

    await setMaskFuture(page, true);
    await setMaskFuture(page, false);

    await page.waitForTimeout(300);
    expect(pageErrors).toEqual([]);
    expect(failedRequests).toEqual([]);
  } finally {
    await context.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('层级自适应与兜底模式', async ({ page }) => {
  const fx = ensureFixtures();
  await page.setViewportSize({ width: 1440, height: 900 });

  await openReportPage(page, fx.runs.stockOnly.runId, { viewMode: 'batch' });
  await expect(page.getByTestId('batch-summary-bar')).toBeVisible();
  await expect(page.getByTestId('stock-kline-card')).toBeVisible();
  await expect(page.getByTestId('kv-sector')).toBeVisible();
  await page.getByTestId('batch-sector-chip').first().click();
  await expect(page.getByTestId('kv-sector')).toHaveAttribute('data-on', 'true');
  await expect(page.getByTestId('board-kline-card')).toBeVisible();

  for (const runId of [fx.runs.sectorOnly.runId, fx.runs.navOnly.runId]) {
    await page.addInitScript("try { window.localStorage.setItem('br:viewMode:v1', 'batch'); } catch {}");
    const base = await serverBaseUrl();
    await page.goto(`${base}/?run=${encodeURIComponent(runId)}`);
    await expect(page.getByTestId('timeline-date').first()).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('batch-summary-bar')).toHaveCount(0);
    await expect(page.getByTestId('view-mode-switch')).toHaveCount(0);
  }
});

test('批次模式1440x900轨道展开200px且主图完整可见、个股标题为中文名', async ({ page }) => {
  const fx = ensureFixtures();
  await page.setViewportSize({ width: 1440, height: 900 });
  await openReportPage(page, fx.runs.twoLayer.runId, { viewMode: 'batch' });
  await waitForKlineRendered(page, 'stock-kline-card');

  const stockCard = page.getByTestId('stock-kline-card');
  const mainBoxBox = await stockCard.locator('.kline-main-box').boundingBox();
  expect(mainBoxBox).not.toBeNull();
  expect(Math.round(mainBoxBox!.height)).toBe(290);
  expect(mainBoxBox!.y + mainBoxBox!.height).toBeLessThanOrEqual(900);

  const trackBox = await page.getByTestId('batch-track-scroll').boundingBox();
  expect(trackBox).not.toBeNull();
  expect(trackBox!.height).toBeLessThanOrEqual(201);
  const trackMaxH = await page.getByTestId('batch-track-scroll').evaluate((el) => (el as HTMLElement).style.maxHeight);
  expect(trackMaxH).toBe('200px');
  await expect(page.getByTestId('batch-kpi-reason')).toContainText('批次前');
  await expect(page.getByTestId('batch-kpi-reason')).toContainText('→');

  // 标题应为 名称（6位代码），且名称非纯代码重复
  const titleSpan = stockCard.locator('span').first();
  const titleText = ((await titleSpan.textContent()) ?? '').trim();
  const m = titleText.match(/^(.*)（(\d{6})）$/);
  expect(m, `个股标题应含名称与代码，实际为：${titleText}`).not.toBeNull();
  expect(m![1].trim()).not.toBe(m![2]);
  expect(m![1]).toMatch(/[一-龥]/);

  // 切回按日期浏览：原副图舞台固定 290px 不变
  await page.locator('label.ant-segmented-item', { hasText: '按日期浏览' }).click();
  await expect(page.getByTestId('timeline-date')).not.toHaveCount(0);
  await expect(page.locator('.kline-sub-svg').first()).toHaveAttribute('height', '290');
});
