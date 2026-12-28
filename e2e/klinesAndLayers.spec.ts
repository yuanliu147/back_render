import { test, expect, type Locator, type Page } from '@playwright/test';
import { ensureFixtures, openReportPage, serverBaseUrl, waitForKlineRendered } from './e2eEnv';

async function closeTopModal(page: Page): Promise<void> {
  await page.keyboard.press('Escape');
}

test.describe('K 线交互、指标库与层级模式（spec #5、#6、#7、#8）', () => {
  test.beforeAll(async () => {
    await serverBaseUrl();
  });

  test('spec #5 K 线显隐与记忆：只看个股/只看板块/双图同屏并排尺寸与字号、上下排、BOLL 记忆、只看个股点板块行不改变视图', async ({
    page,
  }) => {
    const fx = ensureFixtures();
    await page.setViewportSize({ width: 1440, height: 900 });
    await openReportPage(page, fx.runs.twoLayer.runId);
    await waitForKlineRendered(page, 'stock-kline-card');

    const stockCard = page.getByTestId('stock-kline-card');
    const boardCard = page.getByTestId('board-kline-card');

    // 默认只看个股：只有 1 张个股 K 线卡
    await expect(page.getByTestId('kv-stock')).toHaveAttribute('data-on', 'true');
    await expect(stockCard).toHaveCount(1);
    await expect(boardCard).toHaveCount(0);
    await expect(stockCard.getByTestId('chip-boll')).toHaveAttribute('data-on', 'false');

    // 切只看板块：只有板块 K 线卡
    await page.getByTestId('kv-sector').click();
    await expect(stockCard).toHaveCount(0);
    await expect(boardCard).toHaveCount(1);
    await expect(page.getByTestId('kv-sector')).toHaveAttribute('data-on', 'true');
    await waitForKlineRendered(page, 'board-kline-card');

    // 切双图同屏 + 左右并排：2 张卡，SVG clientWidth 与 viewBox 宽度差 < 2，图例字号 10.5（或 11）
    await page.getByTestId('kv-both').click();
    await expect(stockCard).toHaveCount(1);
    await expect(boardCard).toHaveCount(1);
    await page.getByTestId('kv-arr-side').click();
    await expect(page.getByTestId('kv-arr-side')).toHaveAttribute('data-on', 'true');
    await waitForKlineRendered(page, 'stock-kline-card');
    await waitForKlineRendered(page, 'board-kline-card');

    const measureMain = (card: Locator) =>
      card.locator('svg.kline-main-svg').evaluate((el) => {
        const svg = el as SVGSVGElement;
        const r = svg.getBoundingClientRect();
        const col = (el.closest('[data-testid]') as HTMLElement | null)?.parentElement;
        const colY = col ? col.getBoundingClientRect().y : r.y;
        const legendText = svg.querySelector('[data-line-off] text');
        return {
          cw: svg.clientWidth,
          vbw: svg.viewBox.baseVal.width,
          x: r.x,
          y: r.y,
          colY,
          fontSize: legendText ? legendText.getAttribute('font-size') : null,
        };
      });

    const sm = await measureMain(stockCard);
    const bm = await measureMain(boardCard);
    expect(Math.abs(sm.cw - sm.vbw)).toBeLessThan(2);
    expect(Math.abs(bm.cw - bm.vbw)).toBeLessThan(2);
    expect(sm.cw).toBeGreaterThan(300);
    expect(sm.fontSize).toBe('10.5');
    expect(bm.fontSize).toBe('10.5');
    // 两张卡片各自位于同一行 flex 容器（左 stock 右 board），父列顶部 y 一致且左右 x 分离
    expect(Math.abs(sm.colY - bm.colY)).toBeLessThan(2);
    expect(sm.x).toBeLessThan(bm.x);

    // 上下排列切换正常不报错且两卡仍在
    await page.getByTestId('kv-arr-vertical').click();
    await expect(page.getByTestId('kv-arr-vertical')).toHaveAttribute('data-on', 'true');
    await expect(stockCard).toBeVisible();
    await expect(boardCard).toBeVisible();
    const verticalCheck = await measureMain(boardCard);
    expect(verticalCheck.y).toBeGreaterThan((await measureMain(stockCard)).y);

    // 个股卡开启 BOLL 后切到只看板块再切回只看个股，BOLL 仍开启
    await page.getByTestId('kv-stock').click();
    await expect(stockCard).toHaveCount(1);
    await stockCard.getByTestId('chip-boll').click();
    await expect(stockCard.getByTestId('chip-boll')).toHaveAttribute('data-on', 'true');
    await expect(stockCard.locator('polygon.boll-band')).toHaveCount(1);

    await page.getByTestId('kv-sector').click();
    await expect(stockCard).toHaveCount(0);
    await page.getByTestId('kv-stock').click();
    await expect(stockCard).toHaveCount(1);
    await expect(stockCard.getByTestId('chip-boll')).toHaveAttribute('data-on', 'true');
    await expect(stockCard.locator('polygon.boll-band')).toHaveCount(1);

    // 只看个股下点击左栏板块行，kViewMode 不变（kv-stock 仍 data-on=true）
    await page.getByTestId('board-selection-card').locator('[data-code="881157"]').click();
    await expect(page.getByTestId('kv-stock')).toHaveAttribute('data-on', 'true');
    await expect(page.getByTestId('kv-sector')).toHaveAttribute('data-on', 'false');
    await expect(stockCard).toHaveCount(1);
    await expect(boardCard).toHaveCount(0);
  });

  test('spec #6 聚焦滚轮手势：未聚焦滚页面、聚焦后 deltaY 改 yPan、deltaX 改 shift、Ctrl+滚轮改 span、Esc 后恢复滚页面', async ({
    page,
  }) => {
    const fx = ensureFixtures();
    await page.setViewportSize({ width: 1440, height: 720 });
    await openReportPage(page, fx.runs.twoLayer.runId);
    await waitForKlineRendered(page, 'stock-kline-card');

    const stockCard = page.getByTestId('stock-kline-card');
    const mainSvg = stockCard.locator('svg.kline-main-svg');
    const maxScroll = await page.evaluate(
      () => document.documentElement.scrollHeight - window.innerHeight,
    );
    expect(maxScroll).toBeGreaterThan(50);

    // 把窗口滚到中间偏上位置，使 SVG 中心在视口内且上下都有滚动余量
    const centerInScrollableViewport = async (): Promise<{ x: number; y: number }> => {
      await page.evaluate(() => {
        const svg = document.querySelector(
          '[data-testid="stock-kline-card"] svg.kline-main-svg',
        ) as SVGSVGElement | null;
        if (!svg) return;
        const ms = document.documentElement.scrollHeight - window.innerHeight;
        const r = svg.getBoundingClientRect();
        const docCenterY = window.scrollY + r.top + r.height / 2;
        const target = Math.max(10, Math.min(Math.max(10, ms - 10), Math.round(docCenterY - 300)));
        window.scrollTo(0, target);
      });
      await page.waitForTimeout(40);
      const box = await mainSvg.boundingBox();
      expect(box).toBeTruthy();
      return { x: box!.x + box!.width / 2, y: box!.y + box!.height / 2 };
    };

    // 1) 未聚焦发 deltaY=120 wheel → window.scrollY 改变，span/yPan 不变
    await expect(stockCard).toHaveAttribute('data-focused', 'false');
    let pt = await centerInScrollableViewport();
    const sy0 = await page.evaluate(() => window.scrollY);
    const span0 = await stockCard.getAttribute('data-span');
    const ypan0 = await stockCard.getAttribute('data-ypan');
    await page.mouse.move(pt.x, pt.y);
    await page.mouse.wheel(0, 120);
    await expect.poll(() => page.evaluate(() => window.scrollY)).not.toBe(sy0);
    expect(await stockCard.getAttribute('data-span')).toBe(span0);
    expect(await stockCard.getAttribute('data-ypan')).toBe(ypan0);

    // 2) 单击卡片聚焦 → 发 deltaY → scrollY 不变，yPan 改变，span 不变
    await stockCard.click({ position: { x: 8, y: 150 } });
    await expect(stockCard).toHaveAttribute('data-focused', 'true');
    pt = await centerInScrollableViewport();
    await page.mouse.move(pt.x, pt.y);
    const sy1 = await page.evaluate(() => window.scrollY);
    const span1 = await stockCard.getAttribute('data-span');
    const ypan1 = await stockCard.getAttribute('data-ypan');
    await page.mouse.wheel(0, 120);
    await expect
      .poll(async () => stockCard.getAttribute('data-ypan'))
      .not.toBe(ypan1);
    expect(await stockCard.getAttribute('data-span')).toBe(span1);
    expect(await page.evaluate(() => window.scrollY)).toBe(sy1);

    // 3) 聚焦后发 deltaX=150 → shift 改变，yPan 不变
    const shift2 = await stockCard.getAttribute('data-shift');
    const ypan2 = await stockCard.getAttribute('data-ypan');
    await page.mouse.wheel(150, 0);
    await expect
      .poll(async () => stockCard.getAttribute('data-shift'))
      .not.toBe(shift2);
    expect(await stockCard.getAttribute('data-ypan')).toBe(ypan2);

    // 4) Ctrl+wheel(0, -200) → span 变小
    const spanBeforeZoom = Number(await stockCard.getAttribute('data-span'));
    await page.keyboard.down('Control');
    await page.mouse.wheel(0, -200);
    await page.keyboard.up('Control');
    await expect
      .poll(async () => Number(await stockCard.getAttribute('data-span')))
      .toBeLessThan(spanBeforeZoom);

    // 5) 按 Escape 退出聚焦 → 再发 deltaY → 页面重新滚动且卡片视图不变
    await page.keyboard.press('Escape');
    await expect(stockCard).toHaveAttribute('data-focused', 'false');
    pt = await centerInScrollableViewport();
    const sy3 = await page.evaluate(() => window.scrollY);
    const span3 = await stockCard.getAttribute('data-span');
    const ypan3 = await stockCard.getAttribute('data-ypan');
    await page.mouse.move(pt.x, pt.y);
    await page.mouse.wheel(0, 120);
    await expect.poll(() => page.evaluate(() => window.scrollY)).not.toBe(sy3);
    expect(await stockCard.getAttribute('data-span')).toBe(span3);
    expect(await stockCard.getAttribute('data-ypan')).toBe(ypan3);
  });

  test('spec #7 经典指标与因子分离：BOLL 通道、MA60 图例开关、钉住 VOL 总高不变、指标库无因子、MACD 6,13,5、factor-card 随个股更新', async ({
    page,
  }) => {
    const fx = ensureFixtures();
    await page.setViewportSize({ width: 1440, height: 1000 });
    await openReportPage(page, fx.runs.twoLayer.runId);
    await waitForKlineRendered(page, 'stock-kline-card');

    const stockCard = page.getByTestId('stock-kline-card');

    // 1) MA60 图例点击：MA 线数减 1（MA60 为 0）再点恢复 N（默认 4 条）
    const maLines = stockCard.locator('path.overlay-line[data-line-label^="MA"]');
    await expect(maLines).toHaveCount(4);
    const totalOverlay0 = await stockCard.locator('path.overlay-line[data-line-label]').count();
    const n = await maLines.count();

    const legendMa60 = stockCard.locator('[data-line-off="MA60"] text');
    await legendMa60.click();
    await expect(stockCard.locator('path.overlay-line[data-line-label="MA60"]')).toHaveCount(0);
    await expect(maLines).toHaveCount(n - 1);
    expect(await stockCard.locator('path.overlay-line[data-line-label]').count()).toBe(totalOverlay0 - 1);

    await legendMa60.click();
    await expect(maLines).toHaveCount(n);
    await expect(stockCard.locator('path.overlay-line[data-line-label="MA60"]')).toHaveCount(1);
    expect(await stockCard.locator('path.overlay-line[data-line-label]').count()).toBe(totalOverlay0);

    // 2) 主图开 BOLL 出现通道填充 polygon
    await stockCard.getByTestId('chip-boll').click();
    await expect(stockCard.getByTestId('chip-boll')).toHaveAttribute('data-on', 'true');
    await expect(stockCard.locator('polygon.boll-band')).toHaveCount(1);

    // 3) 钉住 VOL 后副图显示 VOL 与 MACD 两格，副图舞台总高仍为 290
    await expect(stockCard.locator('.kline-sub-svg')).toHaveAttribute('height', '290');
    await expect(stockCard.locator('.sub-pane')).toHaveCount(1);
    await stockCard.getByTestId('pin-sub-vol').click();
    await expect(stockCard.locator('.sub-pane')).toHaveCount(2);
    await expect(stockCard.locator('.sub-pane[data-sub-id="macd"]')).toHaveCount(1);
    await expect(stockCard.locator('.sub-pane[data-sub-id="vol"]')).toHaveCount(1);
    await expect(stockCard.locator('.kline-sub-svg')).toHaveAttribute('height', '290');
    const subTextAfterPin = (await stockCard.locator('.kline-sub-svg').textContent()) || '';
    expect(subTextAfterPin).toContain('VOL');
    expect(subTextAfterPin).toContain('MACD');

    // 4) 指标库弹窗：搜「振幅」出现「日振幅」，清空后不含「因子」与「ma20_bias」
    await stockCard.getByTestId('btn-add-sub').click();
    const libModal = page.getByTestId('indicator-lib-modal');
    await expect(libModal).toBeVisible();
    await expect(page.locator('.ant-modal', { hasText: '添加副图技术指标' })).toBeVisible();
    const searchInput = libModal.locator('input').first();
    await searchInput.fill('振幅');
    await expect(page.getByTestId('lib-item-amp')).toBeVisible();
    await expect(page.getByTestId('lib-item-amp')).toContainText('日振幅');
    await searchInput.fill('');
    const libText = (await libModal.textContent()) || '';
    expect(libText.length).toBeGreaterThan(0);
    expect(libText).not.toContain('因子');
    expect(libText).not.toContain('ma20_bias');
    await expect(page.getByTestId('lib-item-ma')).toHaveCount(0);

    await closeTopModal(page);
    await expect(libModal).toBeHidden();

    // 5) 点 MACD 窗格「⚙参数」把参数改为 6,13,5 → 副图标题变为 MACD(6,13,5)
    await stockCard.locator('[data-sub-action="cfg"][data-sub-id="macd"]').click();
    const paramModal = page.locator('.ant-modal', { hasText: '参数设置' });
    await expect(paramModal).toBeVisible();
    const numInputs = paramModal.locator('.ant-input-number input');
    await expect(numInputs).toHaveCount(3);
    await numInputs.nth(0).fill('6');
    await numInputs.nth(0).press('Tab');
    await numInputs.nth(1).fill('13');
    await numInputs.nth(1).press('Tab');
    await numInputs.nth(2).fill('5');
    await numInputs.nth(2).press('Tab');
    await paramModal.locator('.ant-modal-footer .ant-btn-primary').click();
    await expect(paramModal).toBeHidden();
    await expect
      .poll(async () => (await stockCard.locator('.kline-sub-svg').textContent()) || '')
      .toContain('MACD(6,13,5)');

    // 6) 左侧存在「当时选股参考因子」卡片（不在 K 线卡内），切换个股后数值/标题更新
    const factorCard = page.getByTestId('factor-card');
    await expect(factorCard).toBeVisible();
    await expect(factorCard).toContainText('当时选股参考因子');
    expect(await stockCard.getByTestId('factor-card').count()).toBe(0);
    const beforeText = (await factorCard.textContent()) || '';
    expect(beforeText).toContain('600000');
    const beforeVals = await factorCard.locator('.br-factor-v').allTextContents();
    expect(beforeVals.length).toBeGreaterThan(0);

    await page.getByTestId('stock-selection-card').locator('[data-code="601318"]').click();
    await expect(factorCard).not.toHaveText(beforeText);
    const afterText = (await factorCard.textContent()) || '';
    expect(afterText).not.toBe(beforeText);
    expect(afterText).toContain('601318');
    const afterVals = await factorCard.locator('.br-factor-v').allTextContents();
    expect(afterVals).not.toEqual(beforeVals);
  });

  test('spec #8 无板块、纯板块与纯净值模式：样例 2/3/4 卡片层级、参考行业、brank 排名副图与沪深300 参考卡', async ({
    page,
  }) => {
    const fx = ensureFixtures();
    await page.setViewportSize({ width: 1440, height: 1000 });

    // 样例 2：纯个股、无板块层
    await openReportPage(page, fx.runs.stockOnly.runId);
    await waitForKlineRendered(page, 'stock-kline-card');
    await expect(page.getByTestId('board-selection-card')).toHaveCount(0);
    await expect(page.getByTestId('stock-selection-card')).toHaveCount(1);
    await expect(page.getByTestId('stock-selection-card')).toContainText('个股选择');
    await expect(page.getByTestId('stock-selection-card').locator('[data-code="000001"]')).toBeVisible();
    await expect(page.getByTestId('ref-kline-card')).toHaveCount(0);

    await page.getByTestId('btn-ref-sector').click();
    await expect(page.getByTestId('btn-ref-sector')).toHaveAttribute('data-on', 'true');
    const refCard = page.getByTestId('ref-kline-card');
    await expect(refCard).toBeVisible();
    await expect(refCard).toContainText('参考');

    // 样例 3：纯板块轮动（sector_only.json，含 sectorScores）
    await openReportPage(page, fx.runs.sectorOnly.runId);
    await expect(page.getByTestId('board-selection-card')).toBeVisible();
    await expect(page.getByTestId('stock-selection-card')).toHaveCount(0);
    await expect(page.getByTestId('board-kline-card')).toHaveCount(1);
    await expect(page.getByTestId('stock-kline-card')).toHaveCount(0);
    await expect(page.getByTestId('ref-kline-card')).toHaveCount(0);
    await expect(page.getByTestId('ref-index-kline-card')).toHaveCount(0);
    await waitForKlineRendered(page, 'board-kline-card');

    const boardRows = page.getByTestId('board-selection-card').locator('.br-select-row');
    expect(await boardRows.count()).toBeGreaterThanOrEqual(3);

    // sectorScores 驱动排名副图：验证 brank 开启后副图出现「板块排名」文本，且指标库含板块专属 brank
    const boardCard = page.getByTestId('board-kline-card');
    const brankTab = boardCard.locator('[data-sub-tab="brank"]');
    await expect(brankTab).toBeVisible();
    if ((await brankTab.getAttribute('data-on')) !== 'true') {
      await brankTab.locator('span').nth(1).click();
    }
    await expect(brankTab).toHaveAttribute('data-on', 'true');
    await expect(boardCard.locator('.sub-pane[data-sub-id="brank"]')).toHaveCount(1);
    await expect
      .poll(async () => (await boardCard.locator('.kline-sub-svg').textContent()) || '')
      .toContain('板块排名');

    await boardCard.getByTestId('btn-add-sub').click();
    await expect(page.getByTestId('indicator-lib-modal')).toBeVisible();
    await expect(page.getByTestId('lib-item-brank')).toBeVisible();
    await closeTopModal(page);
    await expect(page.getByTestId('indicator-lib-modal')).toBeHidden();

    // 样例 4：仅 --nav 净值输入
    await openReportPage(page, fx.runs.navOnly.runId);
    await waitForKlineRendered(page, 'ref-index-kline-card');
    const refIdx = page.getByTestId('ref-index-kline-card');
    await expect(refIdx).toBeVisible();
    await expect(refIdx).toContainText('沪深300');
    await expect(refIdx.locator('rect.candle-up, rect.candle-down').first()).toBeVisible();
    await expect(page.locator('body')).toContainText('未提供持仓或成交明细');
    await expect(page.getByTestId('board-selection-card')).toHaveCount(0);
    await expect(page.getByTestId('stock-selection-card')).toHaveCount(0);
  });
});
