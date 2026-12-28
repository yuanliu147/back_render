import { test, expect, type Response } from '@playwright/test';
import {
  ensureFixtures,
  jumpToDate,
  openReportPage,
  serverBaseUrl,
  setMaskFuture,
  uninstallClock,
  waitForKlineRendered,
} from './e2eEnv';

const SELL_7_FIELDS = [
  'sellDate',
  'sellPrice',
  'pnlNet',
  'retNet',
  'exitReason',
  'divCash',
  'holdDays',
] as const;
const BANNED_TRADE_KEYS = ['sell_amount', 'sell_comm', 'stamp_tax', 'sell_signal_date'] as const;

test.describe('主时间轴与盲测硬防线（spec #3、#4）', () => {
  test.beforeAll(async () => {
    await serverBaseUrl();
  });

  test('spec #3 盲测硬防线：两组 dataEndDate 下页面加载与截断数据全部 <= 截止日，遮罩开启后右移拉不出未来 K 线与未来买卖点', async ({
    page,
  }) => {
    const fx = ensureFixtures();
    const groups = [
      { runId: fx.runs.blindCut.runId, endDate: '2022-12-30', expectCut: true },
      { runId: fx.runs.twoLayer.runId, endDate: '2023-12-31', expectCut: false },
    ];

    await page.setViewportSize({ width: 1440, height: 900 });

    for (const group of groups) {
      const { runId, endDate } = group;
      const klineBodies: any[] = [];
      const marketBodies: any[] = [];
      const pagePlanBodies: { kind: string; body: any[] }[] = [];
      const pending: Promise<void>[] = [];

      const onResponse = (res: Response) => {
        try {
          const u = new URL(res.url());
          if (!u.pathname.startsWith('/api/runs/')) return;
          if (u.pathname.endsWith('/kline') && res.status() === 200) {
            pending.push(
              res
                .json()
                .then((b) => {
                  klineBodies.push(b);
                })
                .catch(() => {}),
            );
          } else if (u.pathname.endsWith('/market') && res.status() === 200) {
            pending.push(
              res
                .json()
                .then((b) => {
                  marketBodies.push(b);
                })
                .catch(() => {}),
            );
          } else if (u.pathname.includes('/data/') && res.status() === 200) {
            const kind = u.pathname.split('/data/')[1].split('/')[0];
            pending.push(
              res
                .json()
                .then((b) => {
                  if (Array.isArray(b)) pagePlanBodies.push({ kind, body: b });
                })
                .catch(() => {}),
            );
          }
        } catch {
          // 非 URL 忽略
        }
      };

      page.on('response', onResponse);
      try {
        await openReportPage(page, runId);
        await waitForKlineRendered(page, 'stock-kline-card');

        // 取消勾选「遮罩未来走势」
        await setMaskFuture(page, false);

        // 游标拖到最后一天（2099-12-31 触发 indexAtOrBefore 到最后交易日）
        await jumpToDate(page, '2099-12-31');
        await expect
          .poll(async () => ((await page.getByTestId('timeline-date').textContent()) ?? '').trim())
          .not.toBe(fx.meta.dates[0]);
        await page.waitForTimeout(400);
        await Promise.all(pending.splice(0));
        await page.waitForTimeout(100);
        await Promise.all(pending.splice(0));

        const timelineLast = ((await page.getByTestId('timeline-date').textContent()) ?? '').trim();
        expect(timelineLast <= endDate).toBe(true);

        // manifest 与 sectorScores 截断
        const manifest = await page.evaluate(async (rid) => {
          const r = await fetch(`/api/runs/${encodeURIComponent(rid)}/manifest`);
          if (!r.ok) throw new Error('manifest HTTP ' + r.status);
          return r.json();
        }, runId);
        expect(manifest.dataEndDate <= endDate).toBe(true);
        if (group.expectCut) expect(manifest.dataEndDate).toBe('2022-12-30');
        expect(manifest.sectorScores && Array.isArray(manifest.sectorScores.dates)).toBe(true);
        expect(manifest.sectorScores.dates.length).toBeGreaterThan(0);
        for (const d of manifest.sectorScores.dates as string[]) {
          expect(d <= manifest.dataEndDate && d <= endDate).toBe(true);
        }

        // 逐方案拉取并核验 trades / positions / candidates / events / daily
        for (const plan of manifest.plans as { id: string }[]) {
          const data = await page.evaluate(
            async ({ rid, pid }) => {
              const kinds = ['daily', 'positions', 'candidates', 'events', 'trades'];
              const out: Record<string, any[]> = {};
              for (const k of kinds) {
                const r = await fetch(
                  `/api/runs/${encodeURIComponent(rid)}/data/${k}/${encodeURIComponent(pid)}`,
                );
                if (!r.ok) throw new Error(`${k} HTTP ${r.status}`);
                out[k] = await r.json();
              }
              return out;
            },
            { rid: runId, pid: plan.id },
          );

          expect(data.daily.length, `${plan.id} daily 非空`).toBeGreaterThan(0);
          expect(timelineLast).toBe(data.daily[data.daily.length - 1].date);
          for (const d of data.daily) {
            expect(d.date <= endDate && d.date <= manifest.dataEndDate).toBe(true);
          }

          expect(data.positions.length).toBeGreaterThan(0);
          for (const s of data.positions) {
            expect(s.date <= endDate && s.date <= manifest.dataEndDate).toBe(true);
            expect(Array.isArray(s.items)).toBe(true);
          }

          expect(data.candidates.length).toBeGreaterThan(0);
          for (const c of data.candidates) expect(c.date <= endDate).toBe(true);

          expect(data.events.length).toBeGreaterThan(0);
          for (const e of data.events) expect(e.date <= endDate).toBe(true);

          expect(data.trades.length).toBeGreaterThan(0);
          for (const t of data.trades) {
            expect(t.buyDate <= endDate).toBe(true);
            for (const bk of BANNED_TRADE_KEYS) {
              expect(Object.prototype.hasOwnProperty.call(t, bk), `trades 不应含字段 ${bk}`).toBe(false);
            }
            if (t.sellDate !== null) {
              expect(t.sellDate <= endDate && t.sellDate <= manifest.dataEndDate).toBe(true);
            } else {
              for (const f of SELL_7_FIELDS) {
                expect(t[f], `未平仓交易 ${t.code} 字段 ${f} 必须为 null`).toBeNull();
              }
            }
          }

          const nullSell = data.trades.filter((t: any) => t.sellDate === null);
          expect(nullSell.length).toBeGreaterThan(0);

          if (group.expectCut) {
            // fixture 故意跨 2022-12-30 平仓的交易：7 个卖出字段洗成 null，卖价 38.5 与盈亏 350 绝不落盘
            const cross = data.trades.find(
              (t: any) => t.buyDate === '2022-12-15' && t.code === '600036',
            );
            expect(cross, `${plan.id} 应保留 buyDate<=截止日的跨期交易`).toBeTruthy();
            expect(cross.sellDate).toBeNull();
            expect(cross.sellPrice).toBeNull();
            expect(cross.pnlNet).toBeNull();
            expect(data.trades.some((t: any) => t.sellPrice === 38.5 || t.pnlNet === 350)).toBe(false);
          }
        }

        // 页面自己加载到的 /data/* 响应也全部 <= endDate
        for (const kind of ['daily', 'positions', 'trades', 'candidates', 'events']) {
          const list = pagePlanBodies.filter((x) => x.kind === kind);
          expect(list.length, `页面应实际请求过 ${kind}`).toBeGreaterThan(0);
          for (const { body } of list) {
            for (const row of body) {
              if (row && typeof row.date === 'string') expect(row.date <= endDate).toBe(true);
            }
          }
        }

        // 页面所有 /kline 响应：bars/dates 全部 <= endDate 且紧凑对齐
        const validKlines = klineBodies.filter((b) => b && Array.isArray(b.bars));
        expect(validKlines.length).toBeGreaterThan(0);
        for (const b of validKlines) {
          expect(b.bars.length).toBe(b.dates.length);
          expect(b.dates.length).toBeGreaterThan(0);
          for (let i = 0; i < b.dates.length; i++) {
            expect(b.dates[i] <= endDate && b.dates[i] <= manifest.dataEndDate).toBe(true);
            expect(b.bars[i].date).toBe(b.dates[i]);
            expect(b.bars[i].date <= endDate).toBe(true);
          }
        }

        // 页面所有市场环境 /market 响应：dates 全部 <= endDate
        expect(marketBodies.length).toBeGreaterThan(0);
        for (const m of marketBodies) {
          expect(Array.isArray(m.dates)).toBe(true);
          expect(m.dates.length).toBeGreaterThan(0);
          for (const d of m.dates as string[]) expect(d <= endDate).toBe(true);
          const maxD = (m.dates as string[]).reduce((a, b) => (a > b ? a : b), m.dates[0]);
          expect(maxD <= endDate).toBe(true);
        }

        // 重新勾选「遮罩未来走势」，点回放后移并右移 K 线窗口 10 次，验证拉不出未来 K 线/未来 B/S 标记
        await setMaskFuture(page, true);
        await jumpToDate(page, fx.meta.dates[50]);
        await expect(page.getByTestId('timeline-date')).toHaveText(fx.meta.dates[50]);
        await page.getByTestId('btn-next-day').click();
        await page.getByTestId('btn-next-day').click();
        await expect(page.getByTestId('timeline-date')).toHaveText(fx.meta.dates[52]);
        const cur = ((await page.getByTestId('timeline-date').textContent()) ?? '').trim();
        expect(cur <= endDate).toBe(true);

        const stockCard = page.getByTestId('stock-kline-card');
        const panRight = stockCard.getByTestId('kline-pan-right');
        for (let i = 0; i < 10; i++) await panRight.click();
        expect(Number(await stockCard.getAttribute('data-shift'))).toBeGreaterThan(0);

        const candleDates = await stockCard
          .locator('rect.candle-up, rect.candle-down')
          .evaluateAll((els) => els.map((el) => el.getAttribute('data-date') || ''));
        expect(candleDates.length).toBeGreaterThan(0);
        for (const d of candleDates) expect(d <= cur).toBe(true);
        const maxCandleDate = candleDates.reduce((a, b) => (a > b ? a : b), candleDates[0]);
        expect(maxCandleDate <= cur).toBe(true);

        const buyDates = await stockCard
          .locator('.mark-buy')
          .evaluateAll((els) => els.map((el) => el.getAttribute('data-date') || ''));
        const sellDates = await stockCard
          .locator('.mark-sell')
          .evaluateAll((els) => els.map((el) => el.getAttribute('data-date') || ''));
        expect(buyDates.length + sellDates.length).toBeGreaterThan(0);
        for (const d of [...buyDates, ...sellDates]) expect(d <= cur).toBe(true);
      } finally {
        page.off('response', onResponse);
      }
    }
  });

  test('spec #4 主时间轴交互与精确播放 3 步：60% 点击同步大日期与 KPI 日期、收起迷你曲线跳转、T 恢复、播放前进恰好 3 个交易日', async ({
    page,
  }) => {
    const fx = ensureFixtures();
    await page.setViewportSize({ width: 1440, height: 900 });
    await openReportPage(page, fx.runs.twoLayer.runId);
    await waitForKlineRendered(page, 'stock-kline-card');

    const timelineDate = page.getByTestId('timeline-date');
    const timelineRoot = page.getByTestId('timeline-root');
    const date0 = ((await timelineDate.textContent()) ?? '').trim();
    expect(date0).toBe(fx.meta.dates[0]);

    // 1) 点击展开态主图 60% 位置
    const mainSvg = page.getByTestId('timeline-main-svg');
    const box = await mainSvg.boundingBox();
    expect(box).toBeTruthy();
    await page.mouse.click(box!.x + 58 + (box!.width - 58 - 22) * 0.6, box!.y + 40);
    await expect
      .poll(async () => ((await timelineDate.textContent()) ?? '').trim())
      .not.toBe(date0);
    const dateClick = ((await timelineDate.textContent()) ?? '').trim();
    expect(fx.meta.dates).toContain(dateClick);
    const expectedIdx = Math.round(0.6 * (fx.meta.dates.length - 1));
    expect(Math.abs(fx.meta.dates.indexOf(dateClick) - expectedIdx)).toBeLessThanOrEqual(2);
    await expect(page.locator('.br-kpi-date')).toHaveText(`账户回放日期：${dateClick}`);

    // 2) 收起 → 主面板隐藏、吸顶迷你曲线出现；点击迷你曲线不同位置日期再次跳转
    await page.getByTestId('btn-toggle-timeline').click();
    await expect(page.getByTestId('timeline-panel')).toHaveCount(0);
    await expect(page.getByTestId('sticky-timeline-bar')).toBeVisible();
    const ribbon = page.getByTestId('mini-ribbon');
    await expect(ribbon).toBeVisible();

    const rb = await ribbon.boundingBox();
    expect(rb).toBeTruthy();
    await page.mouse.click(rb!.x + rb!.width * 0.25, rb!.y + rb!.height / 2);
    await expect
      .poll(async () => ((await timelineDate.textContent()) ?? '').trim())
      .not.toBe(dateClick);
    const dateMini25 = ((await timelineDate.textContent()) ?? '').trim();
    expect(dateMini25).toMatch(/^\d{4}-\d{2}-\d{2}$/);

    await page.mouse.click(rb!.x + rb!.width * 0.75, rb!.y + rb!.height / 2);
    await expect
      .poll(async () => ((await timelineDate.textContent()) ?? '').trim())
      .not.toBe(dateMini25);
    const dateMini75 = ((await timelineDate.textContent()) ?? '').trim();
    expect(dateMini75 > dateMini25).toBe(true);
    await expect(page.locator('.br-kpi-date')).toHaveText(`账户回放日期：${dateMini75}`);

    // 3) 按 T 恢复展开
    await page.mouse.click(8, 8);
    await page.keyboard.press('t');
    await expect(page.getByTestId('timeline-panel')).toBeVisible();
    await expect(page.getByTestId('sticky-timeline-bar')).toHaveCount(0);

    // 4) 精确播放 3 步：先跳到非末尾日期，再点一次 btn-prev-day，播放 speedMs*3
    await jumpToDate(page, fx.meta.dates[10]);
    await expect(timelineDate).toHaveText(fx.meta.dates[10]);
    await page.getByTestId('btn-prev-day').click();
    await expect(timelineRoot).toHaveAttribute('data-day-idx', '9');
    await expect(timelineDate).toHaveText(fx.meta.dates[9]);

    let i0 = 0;
    let speedMs = 0;
    let dayIdxAfter = '';
    let dateAfter = '';
    await page.clock.install();
    try {
      i0 = Number(await timelineRoot.getAttribute('data-day-idx'));
      speedMs = Number(await timelineRoot.getAttribute('data-speed-ms'));
      expect(i0).toBe(9);
      expect(speedMs).toBeGreaterThan(0);
      await page.getByTestId('btn-toggle-play').click();
      await expect(timelineRoot).toHaveAttribute('data-playing', 'true');
      await page.clock.runFor(speedMs * 3);
      dayIdxAfter = (await timelineRoot.getAttribute('data-day-idx')) ?? '';
      dateAfter = ((await timelineDate.textContent()) ?? '').trim();
    } finally {
      await uninstallClock(page);
    }

    expect(dayIdxAfter).toBe(String(i0 + 3));
    expect(dateAfter).toBe(fx.meta.dates[i0 + 3]);

    if ((await timelineRoot.getAttribute('data-playing')) === 'true') {
      await page.getByTestId('btn-toggle-play').click();
    }
    await expect(timelineRoot).toHaveAttribute('data-playing', 'false');
  });
});
