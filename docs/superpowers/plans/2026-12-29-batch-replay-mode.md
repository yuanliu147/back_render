# 按调仓批次复盘模式（Batch Replay Mode）Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把回测复盘默认主视图从「按单日游标」升级为「按同一建仓日的调仓批次（一手牌）复盘」，完整保留原 K 线、指标副图、指标库/参数与板块可选，提供可左右滑动的批次时间轴、K 线左键二维拖拽与严格盲测遮罩，同时保留完整「按日期浏览」模式且不改动后端与存储格式。

**Architecture:** 批次与盲测遮蔽视图模型全部在前端纯函数模块 `src/web/batch/batchModel.ts` 中从已有 `Trade[]` 与 `daily` 日期轴同步派生（色块/鸟瞰收益只依赖买卖成交价与少量截止日收盘价，首屏零全市场 K 线依赖；区间极值按需取当前批腿的 K 线收盘价）。`KlineChart` 只新增 4 个只读/窗口类可选 props 与主图左键二维拖拽，复用其内部指标、复权、滚轮、卡内弹窗与状态自治。`App.tsx` 完整保留 `viewMode='date'` 分支原组件树，新增 `viewMode='batch'` 分支，两个模式的遮罩 state 相互独立（批次默认 `false`、按日默认 `true`）。

**Tech Stack:** TypeScript 5.9（strict、ESM）、React 19、antd 6（暗色）、自绘 SVG（K 线/批次轨道，不用 ECharts）、Vitest 4（node 默认，组件测试首行 `// @vitest-environment jsdom`）、Playwright（本机 Chrome，不下载浏览器）、pnpm 10、Node 22。

**Spec:** `docs/superpowers/specs/2026-12-29-batch-replay-mode-design.md`（已获主人批准；前置原 Spec `docs/superpowers/specs/2026-12-28-back-render-cli-design.md` 中未在本文修改的约束继续有效）

## Global Constraints

- **Spec 为最高权威**：本计划与 Spec 冲突时以 Spec 为准并在 ledger 记 Ruling；下列精确数值与签名不得擅改。
- **后端与存储零改动**：不改 `manifest.json`（仍 `schemaVersion: 1`）、不改 run 目录文件格式、不改后端 API、不改数据库读取、不改离线包文件结构与 `klineIndex` 懒加载机制、不改 Python helper、不改 `normalize.ts` 的 `dataEndDate` 物理截断与跨期未平仓 7 字段清洗。
- **未平仓安全红线**：`sellDate == null` 的腿一律忽略 `sellPrice/pnlNet/retNet/exitReason/divCash/holdDays`（派生层直接不读，盲测清洗层再置 null）。
- **收益口径**：收益统一按 `(exitOrLastPrice / entryPrice - 1) * 100` 价格比率计算，**严禁**直接消费单位未约定的 `Trade.retNet`。
- **个股批次过滤**：排除 `t.type === 'board'` 的交易，以及 `t.type == null` 且 `isBoardCode(t.code)` 为真的交易（`isBoardCode` 定义在 `src/shared/dateCode.ts`，正则 `/^(881|885)\d{3}$/`；显式 `type === 'stock'` 优先信任类型）。
- **两套视图与遮罩独立**：`viewMode` 存 `localStorage` key `br:viewMode:v1`（值 `'batch'` 或 `'date'`，读写必须 `try/catch` 容错；仅在用户显式点切换控件时写入，无批次自动回落不写回）；批次遮罩 state 名 `batchMaskFuture` 默认 `false`、不写 `localStorage`；按日 `maskFuture` 保持 `useState(true)` 不变。
- **K 线复用与滚轮红线**：`KlineChart` 卡内的 `chip-price-raw/chip-price-qfq`、`chip-ma/chip-ema/chip-boll`、`cfg-main-*`、`btn-add-sub`（`IndicatorLibraryModal`）、`ParamModal`、聚焦 `Esc` 全部保留自治；外层批次工具栏**不得**重复放前复权/指标库/参数按钮。普通滚轮与 `Ctrl/⌘+滚轮` 均须 `props.focused === true` 且 `!props.shortcutsSuspended` 才接管（原生非 passive `addEventListener('wheel', fn, { passive: false })` 保留）；左键二维拖拽按下即自动聚焦、随时可用。
- **指标与指标库文案**：K 线指标库只列经典技术指标白名单，弹窗文案不得出现「因子」二字；策略自报参考因子只出现在 `FactorCard`（「当时选股参考因子」）。副图真实规则：`viewSubs` 决定渲染，`addSubId` 单显为 `[id]`，`togglePinSub`（`data-testid="pin-sub-<id>"`）多图并存上限 `MAX_VIEW_SUBS = 3`（满 3 挤出最早）。
- **批次无自动播放**：批次模式不提供播放按钮、不绑 `Space`、不用 `setInterval` 定时器；按日模式播放原样保留。
- **色板（严格沿用）**：背景 `#0b1220`、卡片 `#131c2e`、文本 `#e5ecf6` / `#8fa1bd`、强调 `#38bdf8`、涨红 `#f04b5f`、跌绿 `#16b876`、指标线 `#338ced` / `#e76624` / `#00a888` / `#d28e05`、遮罩灰柱 `#475569`。禁双 Y 轴。
- **Git 约束（重要）**：主人本次只授权「写计划」，尚未授权实现阶段的 git 写操作。**所有任务的检查点步骤只运行 `git status --short` 核对改动文件范围，禁止执行 `git add` / `git commit` / `git push`**（若主人在执行前另行明确授权按任务提交，才可恢复 commit 步骤）。工作树当前已有未跟踪文件 `docs/superpowers/specs/2026-12-29-batch-replay-mode-design.md` 与本计划文件，属预期文件。
- **外部仓库红线**：绝不修改 `/Users/admin/WorkSpace/quant-trading` 任何文件（只读访问须带 `-B` 或 `PYTHONDONTWRITEBYTECODE=1`）。

## Review Focus

以下 5 类输入/失败模式最容易在实现中咬人，均已在指定 Task 内安排精确测试钉住：

1. **重叠持有区间 + 同股同天多笔腿**：早买晚卖的批 A 与晚买早卖的批 B 互相重叠时，选中短批次不能让长持批次把未来卖出结果漏出来；成交抽屉点同 `code` 同 `buyDate` 的第二笔交易「看买点」必须聚焦到正确的腿。→ **Task 1**（`tests/batchModel.test.ts` 中 `computeBatchMaskView 重叠区间按日期前沿 FIdx 而非序号分类` 与 `findBatchForLeg 引用优先精确定位同股同日多笔腿`）。
2. **右端硬截断后的平移「死区」**：`maxVisibleDate` 把右端封住后，连点 10 次 `kline-pan-right` 若让 `shift` 无限累积，用户再点左移会空按很多次没反应；`hidePostSell` 与遮罩同时开启时右端必须是两者中更早的一天。→ **Task 2**（`tests/klineBatchWindow.test.ts` 中 `maxBarIdx 截断下 panKlineX 回夹 shift 无右移死区` 与 `左移回拉立即生效`）与 **Task 1**（`maxVisibleDate 取 mask 与 hidePostSell 两约束较早日期`）。
3. **非交易日 / 越界日期脏输入**：`buyDate` 落在周末而 `dates` 只有交易日、`sellDate` 早于 `dates[0]` 或晚于 `dataEndDate`、`dates` 为空数组——派生层必须钳制或跳过而不是崩溃或产出 `undefined` 日期。→ **Task 1**（`tests/batchModel.test.ts` 中 `非交易日与越界买卖日期安全钳制或跳过`）。
4. **边界层级与单批次场景**：方案只有 1 个批次时连按 `ArrowRight` 不越界、按钮禁用；完全无板块代码（无 `sectorScores`/`sectorUniverse`/`sectorCode` 且 `layerSector` 假）时隐藏板块三态按钮且 `batchKViewMode` 强制 `'stock'`；浏览一个无批次的纯净值方案后回到有批次方案仍能按用户原偏好恢复批次模式（自动回落不污染 localStorage）。→ **Task 5**（`tests/batchApp.test.tsx` 对应三个 `it`）。
5. **`file://` 离线环境下 `localStorage` 抛错或个股不在 `klineIndex`**：Safari/受限 Chrome 策略下读写 `localStorage` 可能抛 `SecurityError`；精简离线包只打包持仓股，切到缺行情腿或个股不能因 `loadKline` 报错导致整页白屏或插 `<script>` 404。→ **Task 5**（`tests/batchModel.test.ts`/`batchApp.test.tsx` 预置 `localStorage.getItem` 抛错的容错测试，使用 App 内 try/catch 包装函数）与 **Task 6**（离线 `file://` E2E 在默认批次模式与按日模式下 0 `pageerror`、0 失败请求）。

---

### Task 1: 批次派生纯函数与盲测遮罩 ViewModel

**Files:**
- Create: `src/web/batch/types.ts`
- Create: `src/web/batch/batchModel.ts`
- Test: `tests/batchModel.test.ts`

**Interfaces:**
- Consumes: `Trade`、`Manifest`（`src/shared/types.ts`）；`indexAtOrBefore`、`isBoardCode`（`src/shared/dateCode.ts`）；`topBoardsAt`（`src/shared/sectorScores.ts`，返回 `{ code, name, score, rank }[]`）。**不得 import React**（纯 TS 模块）。
- Produces（后续 Task 3/4/5 全部按此签名 import）：
  - 类型（`src/web/batch/types.ts`）：`BatchLeg`、`BatchModel`、`SectorChipOption`、`LegReturnInfo`、`BatchReturnStats`、`BatchExtremes`、`BatchMaskCategory`、`BatchLegMaskView`、`BatchMaskItem`、`BatchMaskView`（字段见 Step 3 代码块）。
  - 函数（`src/web/batch/batchModel.ts`）：
    - `deriveBatches(trades: Trade[], dates: string[], dataEndDate: string, sectorScores?: Manifest['sectorScores']): BatchModel[]`
    - `mainSectorForBatch(legs: BatchLeg[], buyDate: string, sectorScores?: Manifest['sectorScores']): string | null`
    - `buildSectorChips(batch: BatchModel, sectorScores?: Manifest['sectorScores'], sectorUniverse?: { code: string; name: string }[]): SectorChipOption[]`
    - `computeBatchReturns(batch: BatchModel, entryFallback: Record<string, number | null>, lastClose: Record<string, number | null>): BatchReturnStats`
    - `computeBatchExtremes(batch: BatchModel, stats: BatchReturnStats, closesByCode: Record<string, Record<string, number | null>>): BatchExtremes`
    - `computeBatchMaxVisibleDate(args: { maskFuture: boolean; FDate: string; dataEndDate: string; hidePostSell: boolean; focusLeg: BatchLeg | null }): string`
    - `computeBatchWindowDates(batch: BatchModel, dates: string[], focusLeg: BatchLeg | null, maxVisibleDate: string, hidePostSell: boolean): { startDate: string; endDate: string }`
    - `computeBatchMaskView(batches: BatchModel[], selectedBatchIdx: number, dates: string[], maskFuture: boolean): BatchMaskView`
    - `sanitizeTradesForMask(trades: Trade[], maskFuture: boolean, FDate: string): Trade[]`
    - `hasBoardSources(batches: BatchModel[], manifest: Pick<Manifest, 'sectorScores' | 'sectorUniverse' | 'layers'>, positions?: { sectorCode?: string }[]): boolean`
    - `findBatchForLeg(batches: BatchModel[], trade: Trade): { batchIdx: number; legIndex: number } | null`
    - `findBatchesCoveringDay(batches: BatchModel[], dayIdx: number): { exact: number[]; covering: number[] }`

- [ ] **Step 1: 写失败测试 `tests/batchModel.test.ts`**

在测试文件里先定义精确测试夹具（后续断言全部基于这组已知手算值）：

```ts
import { describe, expect, it } from 'vitest';
import type { Trade } from '../src/shared/types';
import {
  buildSectorChips, computeBatchExtremes, computeBatchMaskView,
  computeBatchMaxVisibleDate, computeBatchReturns, computeBatchWindowDates,
  deriveBatches, findBatchForLeg, findBatchesCoveringDay, hasBoardSources,
  sanitizeTradesForMask,
} from '../src/web/batch/batchModel';

// dates 下标: 0=2024-03-04(一) 1=03-05 2=03-06 3=03-07 4=03-08(五) 5=03-11(一) 6=03-12 7=03-13(三) 8=03-14 9=03-15(五) 10=03-18 11=03-19
const DATES = [
  '2024-03-04','2024-03-05','2024-03-06','2024-03-07','2024-03-08',
  '2024-03-11','2024-03-12','2024-03-13','2024-03-14','2024-03-15','2024-03-18','2024-03-19',
];
const DATA_END = '2024-03-15';
```

至少编写以下用例与精确断言：

1. `describe('deriveBatches')`：
   - `按 buyDate 分组排序编号且排除板块交易与 dataEndDate 之后交易`：传 6 笔 `trades`：`A`（`code:'600001', buyDate:'2024-03-04'`）、`B`（`code:'600002', buyDate:'2024-03-11'`）、`C`（`code:'600003', buyDate:'2024-03-11'`）顺序打乱为 `[B, A, C]`，外加 `tBoardTyped = { type:'board', code:'881101', buyDate:'2024-03-04', ... }`、`tBoardCodeOnly = { code:'881102', buyDate:'2024-03-04' }`（故意不传 `type` 的板块代码交易）、`tAfterEnd = { type:'stock', code:'600004', buyDate:'2024-03-18', ... }`（晚于 `DATA_END='2024-03-15'`）。断言返回恰好 **2 批**：`batches[0].no === 1`、`batches[0].buyIdx === 0`、腿为 `[A]`；`batches[1].no === 2`、`buyIdx === 5`、腿 `code` 数组为 `['600002', '600003']`。
   - `非交易日与越界买卖日期安全钳制或跳过`（Review Focus #3）：`buyDate='2024-03-09'`（周六，`indexAtOrBefore` 映射到 03-08 下标 4）不抛错且 `buyIdx === 4`；某腿 `sellDate='2024-03-01'`（早于首日期）钳到 `legEndIdx >= buyIdx`；`sellDate='2024-04-01'`（晚于 `dataEndDate`）钳到 `dataEndIdx = indexAtOrBefore(DATES, DATA_END) = 9`；`buyDate='2024-01-01'`（早于 dates 起点导致 `indexAtOrBefore < 0`）被跳过；`dates=[]` 时返回 `[]`。
2. `describe('computeBatchReturns 与极值')`：
   - `收益用价格比率不受 retNet 小数/百分数歧义影响且贡献加总严格相等`：腿 1 `buyPrice:100, sellPrice:108, retNet:0.08`（小数陷阱），腿 2 `buyPrice:200, sellPrice:195.2, retNet:8`（百分数陷阱），两只都无 `shares` → `legs[0].legRetPct` 约等于 `8`、`legs[1].legRetPct` 约等于 `-2.4`（容差 `1e-9`），`batchRetPct` 约等于 `2.8`、`weightMode === 'equal'`、`|legs[0].contribPct! + legs[1].contribPct! - stats.batchRetPct!| < 1e-9`。
   - `全腿有效 shares 按建仓金额加权 部分缺失回退等权`：腿 1 `shares:300, buyPrice:100`（金额 30000）、腿 2 `shares:100, buyPrice:200`（金额 20000），收益率同上（8% 与 -2.4%）→ `weightMode === 'amount'`，`batchRetPct` 接近 `0.6*8 + 0.4*(-2.4) = 3.84`；把腿 2 `shares` 改为 `undefined` → `weightMode === 'equal'`、`batchRetPct` 约 `2.8`。
   - `未平仓腿忽略一切脏卖出字段按截止日估值并标浮`：腿 `sellDate:null` 但脏数据 `sellPrice:999, pnlNet:50000, retNet:0.5, holdDays:99, exitReason:'脏值'`；传 `lastClose = { [code]: 110 }`、`entryFallback = {}`，`buyPrice=100` → `exitOrLastPrice === 110`、`legRetPct === 10`、`batchRetPct === 10`；`sanitizeTradesForMask([t], false, F)` 原样透传已规范化输入即可，但 `deriveBatches` 对该腿产出的 `sellPrice`（从 leg.trade 之外读）无泄漏路径——额外断言 `computeBatchMaxVisibleDate` 与 `computeBatchMaskView` 正常。再断言 `sanitizeTradesForMask` 在 `maskFuture=true` 时对该未平仓腿返回的 `sellPrice/pnlNet/retNet/exitReason/divCash/holdDays` 全为 `null`。
   - `提前卖出份额锁定为现金 极值精确等于手算值`：两腿等权（无 `shares`），批次 `buyIdx=5, batchEndIdx=9`：
     - 腿 0：`code:'600001', buyPrice:100, sellDate:DATES[7], sellPrice:110`（`sellIdx=7`）；腿 1：`code:'600002', buyPrice:100, sellDate:DATES[9], sellPrice:100`（`sellIdx=9`）。
     - `closesByCode` 测试输入：`{ '600001': { [DATES[5]]:100, [DATES[6]]:100, [DATES[7]]:110, [DATES[8]]:50 }, '600002': { [DATES[5]]:100, [DATES[6]]:110, [DATES[7]]:130, [DATES[8]]:80, [DATES[9]]:80 } }`。
     - 组合净值 `bnav`（`w=0.5`）：`d5 = 0.5*1 + 0.5*1 = 1.00`；`d6 = 0.5*1 + 0.5*1.1 = 1.05`；`d7 = 0.5*1.1 + 0.5*1.3 = 1.20`（腿 0 从 `d>=sellIdx=7` 起锁定卖出因子 1.1）；`d8 = 0.5*1.1 + 0.5*0.8 = 0.95`（腿 0 的 `d8` 收盘 50 被锁定忽略）；`d9 = 0.5*1.1 + 0.5*1.0 = 1.05`（腿 1 卖出日锁定卖出价因子 `100/100=1.0` 而非收盘 80）。
     - 断言 `Math.abs(ex.maxGainPct! - 20) < 1e-9` 且 `Math.abs(ex.maxLossPct! - (-5)) < 1e-9`。
   - `maxVisibleDate 取 mask 与 hidePostSell 两约束较早日期`（Review Focus #2）：`maskFuture:true, FDate:'2024-03-15', dataEndDate:'2024-03-15', hidePostSell:true, focusLeg`（卖出日 03-13 即 `legEndIdx:7`）→ `'2024-03-13'`；`maskFuture:false, hidePostSell:true` 同一 leg → `'2024-03-13'`；`hidePostSell:false, maskFuture:true` → `'2024-03-15'`；`focusLeg.sellDate` 为 null 且 `hidePostSell:true` → 返回 `FDate`（遮罩时）或 `dataEndDate`（非遮罩时）。
3. `describe('computeBatchWindowDates / computeBatchMaskView / 查询函数')`：
   - `窗口日期起止默认含买前6根与批末5根且受maxVisibleDate封顶`：
     - `b = mkBatch(1, 5, 9)`（`buyIdx=5, batchEndIdx=9`），`focusLeg = b.legs[0]`（`sellDate` 对应 `legEndIdx:9`）：传 `maxVisibleDate='2024-03-15'`（idx 9）、`hidePostSell=false` → 返回 `{ startDate: '2024-03-04', endDate: '2024-03-15' }`（`startIdx = max(0, 5-6) = 0`）。
     - 同 `b` 传 `maxVisibleDate='2024-03-19'`（idx 11）、`hidePostSell=false` → `startDate` 为 `DATES[0]`、`endDate` 为 `'2024-03-19'`（`min(9+5, 11) = 11`）。
     - 同 `b` 传 `hidePostSell=true` 且 `maxVisibleDate='2024-03-15'` → `endDate` 为 `dates[focusLeg.legEndIdx]`（`'2024-03-15'`）。另造 `legEndIdx=7` 的 `focusLeg` 且 `hidePostSell=true, maxVisibleDate='2024-03-15'` → `endDate` 为 `DATES[7]`（`'2024-03-13'`）。
   - `重叠区间按日期前沿 FIdx 而非序号分类 A B C`（Review Focus #1）：
     在测试文件顶部写测试桩构造器 `function mkBatch(no: number, buyIdx: number, batchEndIdx: number, legCode = '600001'): BatchModel`（构造含 1 条腿 `legIndex:0, buyIdx, legEndIdx:batchEndIdx` 的合法 `BatchModel` 对象，`buyDate: DATES[buyIdx]`、`batchEndDate: DATES[batchEndIdx]`、`id: 'batch-' + buyIdx`、`mainSectorCode: null`）。令 `batches = [mkBatch(1, 0, 10), mkBatch(2, 5, 7, '600002'), mkBatch(3, 9, 11, '600003'), mkBatch(4, 1, 6, '600004')]`：
     - 选中 `selectedBatchIdx = 1`（批 `no:2`，`FIdx = 7`）且 `maskFuture=true`：
       - `items[0]`（`buyIdx=0, batchEndIdx=10`）→ `category === 'B'`、`showBatchRet === false`、`showLegs === true`、`subBars.every(sb => sb.subEndIdx <= 7 && sb.tone === 'neutral') === true`、`barKind === 'neutral'`；
       - `items[1]`（当前选中批自身）→ `category === 'C'`、`showBatchRet === true`、`barKind === 'real'`；
       - `items[2]`（`buyIdx=9 > 7`）→ `category === 'A'`、`showBatchRet === false`、`showLegs === false`、`subBars` 长度为 `0`、`barKind === 'neutral'`；
       - `items[3]`（`batchEndIdx=6 <= 7`）→ `category === 'C'`、`showBatchRet === true`（不因序号排在选中批之后而被遮）。
     - 选中 `selectedBatchIdx = 0`（`FIdx = 10`）且 `maskFuture=true`：`items[1]`（`batchEndIdx=7 <= 10`）→ `category === 'C'`、`showBatchRet === true`。
     - `maskFuture=false` 时：`items.every(it => it.category === 'normal' && it.showBatchRet && it.showLegs && it.barKind === 'real')` 为 true。
   - `sanitizeTradesForMask 清洗观察线之后的卖出与未平仓`：一笔 `sellDate='2024-03-15'` 在 `FDate='2024-03-13'` 时被置 7 字段全 `null`；`sellDate='2024-03-12'` 保留不动；不修改原 `trades` 数组对象引用（原对象 `sellDate` 仍为 `'2024-03-15'`）。
   - `findBatchForLeg 引用优先精确定位同股同日多笔腿`（Review Focus #1）：同一批内放两个 `t1`、`t2`，`code` 都是 `'600000'`、`buyDate` 都是 `DATES[0]`（两腿 `legIndex` 为 0 和 1），断言 `findBatchForLeg(batches, t2)` 返回 `{ batchIdx: 0, legIndex: 1 }`（不是 0）；克隆体 `{...t1}` 引用不等时回退 `code + buyDate` 匹配首腿返回 `legIndex: 0`。
   - `findBatchesCoveringDay / buildSectorChips / hasBoardSources`：`findBatchesCoveringDay(batches, 5)` 对 `buyIdx=5` 返回 `exact` 含该批、`covering` 含 `buyIdx<=5<=batchEndIdx` 的全部批次；`mainSectorForBatch` 当两腿 `sectorCode` 为 `['881101','881102']` 并列时取 `sectorScores` 在 `buyDate` 分高者（用 `sectorScores = { dates: DATES, codes: ['881101','881102'], values: [[...],[...]] }` 或 `undefined` 时取先出现者 `'881101'`）；`sectorScores` 无腿 sectorCode 时 `mainSectorCode` 取 `topBoardsAt` 第 1 名 `code`；`buildSectorChips` 首项 `isMain === true` 且 `code` 为主线、其余去重；`hasBoardSources` 在 `layers:{sector:false}` 但腿带 `sectorCode` 时返回 `true`、在完全无板块来源时返回 `false`。

- [ ] **Step 2: 运行确认失败**

Run: `pnpm exec vitest run tests/batchModel.test.ts`
Expected: FAIL（模块 `../src/web/batch/batchModel` 不存在，`Cannot find module` / `Failed to resolve import`）。

- [ ] **Step 3: 实现 `src/web/batch/types.ts` 与 `src/web/batch/batchModel.ts`**

`types.ts` 精确定义以下导出类型（字段名一字不差）：

```ts
import type { Trade } from '../../shared/types';

export interface BatchLeg {
  trade: Trade; legIndex: number; code: string; name?: string;
  sectorCode?: string; sectorName?: string; buyDate: string; sellDate: string | null;
  buyIdx: number; sellIdx: number | null; legEndIdx: number;
}
export interface BatchModel {
  id: string; no: number; buyDate: string; buyIdx: number; batchEndIdx: number;
  batchEndDate: string; isOpen: boolean; legs: BatchLeg[]; mainSectorCode: string | null;
}
export interface SectorChipOption { code: string; name: string; isMain: boolean; }
export interface LegReturnInfo {
  legIndex: number; entryPrice: number | null; exitOrLastPrice: number | null;
  legRetPct: number | null; weight: number; contribPct: number | null; priceMissing: boolean;
}
export interface BatchReturnStats { legs: LegReturnInfo[]; batchRetPct: number | null; weightMode: 'amount' | 'equal'; }
export interface BatchExtremes { maxGainPct: number | null; maxLossPct: number | null; }
export type BatchMaskCategory = 'normal' | 'A' | 'B' | 'C';
export interface BatchLegMaskView { legIndex: number; subStartIdx: number; subEndIdx: number; tone: 'real' | 'neutral'; }
export interface BatchMaskItem {
  category: BatchMaskCategory; showBatchRet: boolean; showLegs: boolean;
  subBars: BatchLegMaskView[]; barKind: 'real' | 'neutral';
}
export interface BatchMaskView { maskFuture: boolean; FIdx: number; FDate: string; items: BatchMaskItem[]; }
```

`batchModel.ts` 核心规则（实现者按此写函数体）：
- `indexAtOrBefore` 语义注意：它返回「`<= date` 的最后下标」，若 `date` 早于 `dates[0]` 返回 `-1`。`buyIdx = indexAtOrBefore(dates, t.buyDate)`；跳过条件：`!t.buyDate || t.buyDate > dataEndDate || buyIdx < 0 || dates.length === 0 || t.type === 'board' || (t.type == null && isBoardCode(t.code))`。
- 已平仓腿（`t.sellDate != null`）：`sellIdx = Math.max(buyIdx, Math.min(dataEndIdx, indexAtOrBefore(dates, t.sellDate)))`（若 `indexAtOrBefore` 返回负，则 `Math.max(buyIdx, ...)` 已钳到 `buyIdx`），`legEndIdx = sellIdx`。未平仓（`t.sellDate == null`）：`sellIdx = null, legEndIdx = dataEndIdx`。`buyDate` 存 `t.buyDate`（或 `dates[buyIdx]` 均可，Spec 建议存规范化原始 `t.buyDate`；色带用 `dates[buyIdx]` 对齐轴更稳，规定 `BatchModel.buyDate = dates[buyIdx]`、`BatchLeg.buyDate = t.buyDate`）。`BatchModel.batchEndIdx = max(legs.map(legEndIdx), buyIdx)`，`batchEndDate = dates[batchEndIdx]`，`id = 'batch-' + buyIdx`，`isOpen = legs.some(l => l.sellDate == null)`。
- `mainSectorForBatch`：统计各腿非空 `sectorCode` 次数；次数最高者若有并列，用建仓日各 code 在 `sectorScores` 的分数（用 `indexAtOrBefore(sectorScores.dates, buyDate)` 找行再读 `values`）高者优先，仍并列取 legs 中先出现者；若全腿无 `sectorCode`，用 `topBoardsAt(sectorScores, buyDate, 1)[0]?.code ?? null`。
- `computeBatchReturns` 权重与收益公式严格按 Spec §4.3 与测试数值：`priced` = `legRetPct != null` 的腿；`weight` 只对 `priced` 分配且总和为 1（`amount` 模式 `amount_i = shares_i * entryPrice_i`，分母 `Σ amount` 若 `<=0` 回退等权）；不可计价腿 `weight=0, contribPct=null, priceMissing=true`；`batchRetPct` = `Σ contribPct`（无 priced 时 `null`）。
- `computeBatchExtremes`：`entryPrice` 取 `stats.legs[i].entryPrice`；锁定因子 `lockedFactor = stats.legs[i].exitOrLastPrice / entryPrice`（仅当 `leg.sellDate != null && d >= leg.sellIdx` 使用）；其余用收盘价前向填充 `closeAtOrBefore`（在 `closesByCode[code]` 中找 `<= dates[d]` 的最大日期键，缺失回退 `entryPrice` 使 `f=1`）；`bnav` 累加 `w_i * f_i` 后取最大最小映射为 `(v - 1) * 100`。无 priced 腿时返回 `{ maxGainPct: null, maxLossPct: null }`。
- `computeBatchMaskView`：按 Spec §6.2 的 A/B/C/normal 精确实现（空 `batches` 返回 `FIdx:0, FDate: dates[0] ?? '', items: []`）。
- `sanitizeTradesForMask`：仅 `maskFuture === true` 时新建数组；对 `t.sellDate == null || t.sellDate > FDate` 克隆置 `sellDate/sellPrice/pnlNet/retNet/exitReason/divCash/holdDays` 为 `null`，其余项原引用保留；`maskFuture === false` 直接返回原数组。

- [ ] **Step 4: 运行测试确认通过并跑类型检查**

Run: `pnpm exec vitest run tests/batchModel.test.ts && pnpm typecheck`
Expected: PASS（全部用例通过），`tsc` exit 0。

- [ ] **Step 5: 检查点（不执行 git 写操作）**

Run: `git status --short`
Expected: 新增 `src/web/batch/` 与 `tests/batchModel.test.ts`（及两份 docs 未跟踪文件），无 `dist/`、`.superpowers/` 变更，未执行任何 git 提交。

---

### Task 2: K 线窗口右端封顶、初始窗口与左键二维拖拽

**Files:**
- Modify: `src/web/kline/viewState.ts`（`WindowContext` 与 `computeKlineWindow` L135–150、`panKlineX` L124–128、`zoomKline` L152–166）
- Modify: `src/web/kline/renderKline.ts`（`RenderMainKlineArgs` L18–31、`renderMainKlineSvg` 持仓色带循环 L320–341）
- Modify: `src/web/kline/KlineChart.tsx`（props L39–60、`win` memo L366–376、`readIdx` L377–383、`mainSvg` memo L447–463、wheel handler L497–545、键盘与按钮回调 L555–725、主图 `div.kline-main-box` L730–735）
- Test: `tests/klineBatchWindow.test.ts`
- Test: `tests/klineChartBatch.test.tsx`（首行 `// @vitest-environment jsdom`）

**Interfaces:**
- Consumes: 线上现有 `KlineViewState`、`panKlineX`、`panKlineY`、`computeKlineWindow`、`zoomKline`、`renderMainKlineSvg`。
- Produces（Task 5 App 与测试直接依赖）：
  - `WindowContext` 导出并新增可选 `maxBarIdx?: number | null`。
  - `computeKlineWindow(s: KlineViewState, opts: { dayBarIdx: number; totalBars: number; maskFuture: boolean; maxBarIdx?: number | null }): { s: number; e: number }`（`maxBarIdx` 非 null 时右端 `e` 硬不超 `maxBarIdx`）。
  - `panKlineX(s: KlineViewState, dBars: number, ctx?: WindowContext): KlineViewState`：仅在传入 `ctx` 且 `ctx.maxBarIdx != null` 时回夹 `shift` 防死区；否则行为与旧代码完全一致。
  - `zoomKline(s: KlineViewState, factor: number, anchorFrac: number, ctx: WindowContext): KlineViewState`：`ctx` 含 `maxBarIdx` 且非 null 时钳制返回 `shift` 不越界；否则行为完全不变。
  - 新函数 `applyInitialWindow(s: KlineViewState, range: { startIdx: number; endIdx: number }, totalBars: number, ctx: { dayBarIdx: number; maskFuture: boolean; maxBarIdx?: number | null }): KlineViewState`：返回 `span` 在 `[15, 600]`、`yPan:0, accX:0`，使 `computeKlineWindow(res, { ...ctx, totalBars }).e === targetEnd`（`targetEnd = max(0, min(maxEnd, range.endIdx))`）。
  - 新函数 `dragPanKline(s: KlineViewState, start: { shift: number; yPan: number; accX: number }, dXBars: number, dYPan: number, ctx?: WindowContext): KlineViewState`：从 `start` 基准算横向（走 `panKlineX` 的 `accX` 余数逻辑）与纵向 `yPan = clamp(start.yPan + dYPan, -3, 3)`。
  - `IntervalBand`（`renderKline.ts` 导出）：`{ startDate: string; endDate: string; kind: 'batch' | 'leg' | 'idle'; label?: string }`。
  - `KlineChartProps` 新增可选 props（均可选，不传行为 100% 同线上）：
    - `intervalBands?: IntervalBand[]`
    - `initialWindow?: { startDate: string; endDate: string; token: string | number } | null`
    - `maxVisibleDate?: string | null`
    - `hideDayCursor?: boolean`

- [ ] **Step 1: 写纯函数失败测试 `tests/klineBatchWindow.test.ts`**

测试用 `initialKlineView(false)` 为基础状态。至少包含：

1. `computeKlineWindow 支持 maxBarIdx 封顶且 sIdx 基于封顶后 e 计算`：
   ```ts
   const base = { ...initialKlineView(false), span: 20, shift: 50 };
   expect(computeKlineWindow(base, { dayBarIdx: 100, totalBars: 120, maskFuture: false, maxBarIdx: 30 }))
     .toEqual({ s: 11, e: 30 });
   expect(computeKlineWindow(base, { dayBarIdx: 100, totalBars: 120, maskFuture: false }))
     .toEqual({ s: 100, e: 119 });
   expect(computeKlineWindow(base, { dayBarIdx: 100, totalBars: 120, maskFuture: false, maxBarIdx: 0 }))
     .toEqual({ s: 0, e: 0 });
   expect(computeKlineWindow(base, { dayBarIdx: 100, totalBars: 120, maskFuture: false, maxBarIdx: -1 }))
     .toEqual({ s: 0, e: -1 });
   ```
2. `maxBarIdx 截断下 panKlineX 回夹 shift 无右移死区 左移回拉立即生效`（Review Focus #2）：
   手算基准（`span=20, dayBarIdx=100, totalBars=200, maskFuture=false`）：`defEnd = 100 + Math.round(19 * 0.28) = 105`；当 `maxBarIdx = 50` 时 `maxShift = 50 - 105 = -55`、`minShift = 19 - 105 = -86`。
   ```ts
   const ctx = { dayBarIdx: 100, totalBars: 200, maskFuture: false, maxBarIdx: 50 };
   let s = { ...initialKlineView(false), span: 20, shift: 0 };
   for (let i = 0; i < 20; i++) s = panKlineX(s, 10, ctx);
   expect(s.shift).toBe(-55);
   expect(computeKlineWindow(s, ctx).e).toBe(50);
   s = panKlineX(s, -1, ctx);
   expect(s.shift).toBe(-56);
   expect(computeKlineWindow(s, ctx).e).toBe(49);
   const ctx2 = { dayBarIdx: 100, totalBars: 200, maskFuture: false, maxBarIdx: 200 };
   let sl = { ...initialKlineView(false), span: 20, shift: 0 };
   for (let i = 0; i < 30; i++) sl = panKlineX(sl, -10, ctx2);
   expect(sl.shift).toBe(-86);
   expect(computeKlineWindow(sl, ctx2)).toEqual({ s: 0, e: 19 });
   sl = panKlineX(sl, 1, ctx2);
   expect(sl.shift).toBe(-85);
   expect(panKlineX({ ...initialKlineView(false), shift: 3 }, 10).shift).toBe(13);
   ```
3. `applyInitialWindow 覆盖目标区间且重置 shift yPan`：
   - `s = { ...initialKlineView(false), span: 110, shift: 40, yPan: 2.5, accX: 3 }`，`range = { startIdx: 10, endIdx: 30 }`，`ctx = { dayBarIdx: 30, maskFuture: false, maxBarIdx: 35 }`：
     - `res.yPan === 0`、`res.accX === 0`、`res.span >= 20`（目标宽 21 根）；
     - `const w = computeKlineWindow(res, { ...ctx, totalBars: 100 })` → 断言 `w.e === 30`（目标右端精确命中）且 `w.s <= 10`（左端覆盖起点，因 `span=21` 时 `s = 30 - 21 + 1 = 10` 精确等于 10）；
     - 带 `maskFuture: true, maxBarIdx: 22` 时（右端被压到 22）：`computeKlineWindow(res2, {...ctx2, totalBars:100}).e <= 22`。
4. `zoomKline 带 maxBarIdx 时结果窗口右端不超上限`：大 `span` 下对任意 `factor` 缩放后 `computeKlineWindow(z, ctx).e <= 30`。
5. `dragPanKline 从起点累计位移 横纵同时平移并限幅`：
   - `start = { shift: 0, yPan: 0, accX: 0 }`，向右拖 2 根对应 `dXBars = -2`（往右拖看更早历史，窗口左移 `shift` 减小）：`res.shift === -2`；`dYPan = -0.5`（往下拖对应 `dYPan` 负）→ `res.yPan === -0.5`；连续两次基于同一 `start` 不同位移调用互不叠加残留（纯函数）；`dYPan = -100` 时 `res.yPan === -3`（限幅）。

- [ ] **Step 2: 写 jsdom 组件失败测试 `tests/klineChartBatch.test.tsx`**

首行写 `// @vitest-environment jsdom`。复用 `tests/klineChart.test.tsx` 的夹具构造思路（自己写一个小 `makePayload(n=80)`：`dates` 从 `'2023-01-02'` 起连续 80 个工作日，`bars` 非空 `open/high/low/close` 递增 1 且带 `preclose`，`payload.kind='stock', code='600000', name='测试股'`）。`render` `<KlineChart instanceKey="test-batch-k" kind="stock" code="600000" payload={p} loading={false} maskFuture={false} isBoard={false} trades={[]} positions={[]} curDate="2023-03-03" focused={...} onFocus={...} onBlur={...} shortcutsSuspended={false} {...extra} />`（`window.ResizeObserver` 不存在时线上代码已判 `typeof ResizeObserver !== 'undefined'`，jsdom 下 `clientWidth=0` 会回退 `getBoundingClientRect().width=0` 保持 `width=1000` 正常出 SVG，参照 `tests/klineChart.test.tsx` 写法）。

至少测试：
1. `intervalBands 渲染三类色带且不叠画 hold-band hideDayCursor 隐藏非悬停十字线`：
   - 传 `intervalBands=[{startDate:d5,endDate:d10,kind:'batch',label:'本批'},{startDate:d5,endDate:d8,kind:'leg'},{startDate:d9,endDate:d10,kind:'idle'}]`、`hideDayCursor: true`：
     - `container.querySelectorAll('rect.interval-band').length === 3`（或 ≥3，按实际区间裁剪）；各 `rect.interval-band` 的 `data-band-kind` 包含 `'batch'/'leg'/'idle'`；
     - `container.querySelectorAll('rect.hold-band').length === 0`（intervalBands 存在时不叠画 hold-band）；
     - 初始未悬停时 `container.querySelectorAll('line.crosshair-v').length === 0`；`fireEvent.mouseMove` 主图容器 `.kline-main-box`（带 `clientX: 100`）后出现十字线或读数不报错。
2. `maxVisibleDate 封顶后右移 缩放 左键拖拽均拉不出上限之后的 bar`：
   - 传 `maxVisibleDate={dates[30]}`、`initialWindow={{ startDate: dates[10], endDate: dates[25], token: 1 }}`：等待渲染后检查卡片 `data-span` 已变为区间宽度，再循环点击 `kline-pan-right` 5 次、点击 `kline-zoom-out` 2 次，每次用已核实选择器 `Array.from(container.querySelectorAll('rect.candle-up, rect.candle-down')).map(el => el.getAttribute('data-date')!)` 断言所有返回日期均 `<= dates[30]`（线上 `renderKline.ts` L374 蜡烛 rect 固定带 `candle-up/candle-down` class 与 `data-date`）；
   - 在 `.kline-main-box` 上模拟 `fireEvent.mouseDown(el, { button: 0, clientX: 200, clientY: 100 })`，再 `fireEvent.mouseMove(window, { clientX: 20, clientY: 140 })`（往左拖试图拉未来 + 往下拖），`fireEvent.mouseUp(window)`：断言卡片 `data-ypan` 发生变化（非 `'0.000'`），且所有 `rect.candle-up, rect.candle-down` 的最大日期仍 `<= dates[30]`。
3. `initialWindow token 不变时手动缩放不弹回 token 变化时重置窗口`：
   - 渲染 `token: 't1'`，记录 `span1 = Number(card.getAttribute('data-span'))`；点击 `kline-zoom-in` 一次 → `span2 < span1`；以相同 `token: 't1'` 重渲染（`rerender`）→ `data-span` 仍为 `span2`；改为 `token: 't2'` 重渲染 → `data-span` 恢复为与 `span1` 相同的初始目标跨度。
4. `左键拖拽随时可用且未聚焦普通滚轮与 Ctrl 滚轮均不拦截`（红线）：
   - 传 `focused: false` 且 `onFocus` spy：直接在 `.kline-main-box` `mouseDown` → 断言 `onFocus` 被调用（按下自动聚焦）；拖拽左右后 `data-shift` 改变。
   - 另起一个 `focused: false` 的渲染，`fireEvent.wheel`（或原生 `dispatchEvent(new WheelEvent('wheel', { deltaY: 120, ctrlKey: true, bubbles: true, cancelable: true }))`）在主图上：断言 `ev.defaultPrevented === false` 且 `data-span` 不变。

- [ ] **Step 3: 运行测试确认失败**

Run: `pnpm exec vitest run tests/klineBatchWindow.test.ts tests/klineChartBatch.test.tsx`
Expected: FAIL（`applyInitialWindow`/`dragPanKline` 未导出、`intervalBands` 不生效等）。

- [ ] **Step 4: 实现 `viewState.ts`、`renderKline.ts`、`KlineChart.tsx` 改动**

1. `src/web/kline/viewState.ts`：
   - `WindowContext` 加 `export` 并加 `maxBarIdx?: number | null`；新增内部辅助 `allowedEnd(spanEff: number, ctx: WindowContext): { minEnd: number; maxEnd: number; defEnd: number }`：`defEnd = defaultEnd(spanEff, ctx)`；`maxEnd = Math.min(ctx.totalBars - 1, ctx.maskFuture ? Math.max(0, ctx.dayBarIdx) : ctx.totalBars - 1, ctx.maxBarIdx != null ? ctx.maxBarIdx : ctx.totalBars - 1)`；`minEnd = Math.min(maxEnd, spanEff - 1)`（均 `Math.max(0, ...)` 保护非负）。
   - `computeKlineWindow`：保留原有 `if (totalBars <= 0) ...` 判断后，用 `allowedEnd` 计算 `e = clamp(defaultEnd(spanEff, opts) + s.shift, minEnd, Math.max(minEnd, maxEnd))`（当 `maxEnd < 0` 返回 `{s:0, e:-1}`），`sIdx = Math.min(e, Math.max(0, e - spanEff + 1))`。**验证与线上旧逻辑在 `maxBarIdx == null` 时完全等价**：旧逻辑 `e = max(0, min(totalBars-1, maskFuture ? min(dayBarIdx, rawEnd) : rawEnd))` 与 `minEnd = min(maxEnd, spanEff-1)` 的差异仅在「`rawEnd` 远小于 `spanEff-1` 导致 `sIdx` 为 0 后 `e` 比 `spanEff-1` 小」的极左边界——为保证**线上旧测试 100% 不动通过**，`computeKlineWindow` 内部写法规定为：**先按线上原公式算出 `e` 与 `sIdx`（原代码一行不改），最后仅当 `opts.maxBarIdx != null` 时追加一段封顶修正**（`const capE = Math.max(0, Math.min(e, opts.maxBarIdx)); const capS = Math.max(0, capE - spanEff + 1); return { s: Math.min(capS, capE), e: capE };`，`maxBarIdx < 0` 返回 `{s:0,e:-1}`）。这样默认路径逐字节走原代码，最稳妥！
   - `panKlineX(s, dBars, ctx?)`：原计算得 `next = { ...s, shift: s.shift + whole, accX: acc - whole }`；若 `ctx && ctx.maxBarIdx != null` 则用 `allowedEnd` 的 `minShift = minEnd - defEnd`、`maxShift = maxEnd - defEnd`，对 `next.shift` 做 `clamp` 并在被夹住时清 `accX = 0`，返回。不传 `ctx` 原样返回 `next`。
   - `zoomKline`：原公式算完结果 `z` 后，同样仅当 `ctx.maxBarIdx != null` 时对 `z.shift` 做 `minShift..maxShift` 钳制。
   - 新增 `applyInitialWindow` 与 `dragPanKline`（签名见 Interfaces；`applyInitialWindow` 内部 `span = clamp(range.endIdx - range.startIdx + 1, MIN_SPAN, MAX_SPAN)`，`maxEnd = allowedEnd(span, {...ctx, totalBars}).maxEnd`，`targetEnd = Math.max(0, Math.min(maxEnd, range.endIdx))`，`shift = targetEnd - defaultEnd(effectiveSpan(span, totalBars), { ...ctx, totalBars })`，返回 `{ ...s, span, shift, yPan: 0, accX: 0 }`；`dragPanKline` 以 `{ ...s, shift: start.shift, yPan: start.yPan, accX: start.accX }` 调 `panKlineX(base, dXBars, ctx)` 再覆盖 `yPan: clamp(start.yPan + dYPan, -Y_PAN_LIMIT, Y_PAN_LIMIT)`）。

2. `src/web/kline/renderKline.ts`：
   - 导出 `IntervalBand` 接口并加到 `RenderMainKlineArgs`。
   - 在 `overlays.bands` 循环（L326–340）外包一层：`if (args.intervalBands && args.intervalBands.length > 0) { ...画 intervalBands... } else { ...原有 overlays.bands 循环原样... }`。区间索引映射复用该段已有的 `idxByDate`/`indexAtOrBefore`；颜色常量：`batch`（`fill="rgba(56,189,248,0.06)" stroke="#38bdf8" stroke-dasharray="4 3"`）、`leg`（`fill="rgba(56,189,248,0.12)" stroke="none"`）、`idle`（`fill="rgba(148,163,184,0.18)" stroke="none"`），`<rect class="interval-band" data-band-kind="..." data-start="..." data-end="..." ...>`。label 只在色带宽 `>= 40` 且与已画 label 的 x 区间不重叠时画 `<text class="interval-band-label" data-band-kind="..." ...>`（位置 `y = plotTop + 12`，避开左上角 `main-info` 的 `y=14` 与 B/S 标记）。

3. `src/web/kline/KlineChart.tsx`：
   - 新增 4 个 props 与 `maxBarIdx` memo（见 Step 4 前说明），把 `maxBarIdx` 接入 `win` memo 的 `computeKlineWindow` opts 与 deps、wheel `ctx`、键盘 `+/-` `ctx`、`onZoom` `ctx` 及相关 effect deps；`MainToolbar` `onPanBars` 调 `panKlineX(v, dBars, maxBarIdx != null ? ctxWithMax : undefined)`。
   - `readIdx`：非悬停回退分支加 `!props.hideDayCursor` 条件（悬停分支不变）。
   - `mainSvg` 传 `intervalBands: props.intervalBands` 并加 deps。
   - `initialWindow` effect：用 `lastInitTokenRef` 记录已消费 token，`token` 变化或挂载首次非 null 时按 `payload.dates` 用 `indexAtOrBefore` 求 `startIdx`（`Math.max(0, ...)`）与 `endIdx`（`Math.max(startIdx, ...)`，截到 `maxBarIdx ?? total-1` 之前由 `applyInitialWindow` 处理）调 `updateView(v => applyInitialWindow(v, { startIdx, endIdx }, total, ctx))`。`instanceKey` 切换的既有 effect 中同步把 `lastInitTokenRef.current = null`（使新标的立即吃 `initialWindow`）。
   - `MainToolbar` 的 `onReset` 与键盘 `'0'` 分支：若 `props.initialWindow` 非空，调同一个 `resetToInitialWindow()`（按当前 `props.initialWindow` 区间调 `applyInitialWindow`），否则执行原 `span:110, shift:0, yPan:0, accX:0`（保证按日模式 `'0'` 键行为完全不变）。
   - 左键二维拖拽：`mainBoxRef` div 加 `onMouseDown`：
     - `ev.button !== 0 || !props.payload || props.shortcutsSuspended` 直接 return；`ev.preventDefault()`；若 `!props.focused` 调 `props.onFocus()`；记录 `startX/startY/startView = { shift: viewRef.current.shift, yPan: viewRef.current.yPan, accX: viewRef.current.accX }`、`pxPerBar = (rect.width * 0.88 || width) / Math.max(1, e - s + 1)`（jsdom 下 `rect.width===0` 时回退 `width` 即 1000）；
     - 在 `window` 上挂 `mousemove`（计算 `dXBars = -(ev.clientX - startX) / pxPerBar`、`dYPan = -(ev.clientY - startY) * 0.005`，调 `updateView(v => dragPanKline(v, startView, dXBars, dYPan, ctxWithMax))`）与 `mouseup`（移除两个 window 监听并清空清理函数 ref）；组件卸载 `useEffect` cleanup 移除未完成的 window 监听。
     - 既有 `handleChartMouseMove` 与 `handleChartMouseLeave` 保持不动（悬停十字线与拖拽可同时工作）。

- [ ] **Step 5: 运行新测试与全部既有 K 线测试确认零回归**

Run: `pnpm exec vitest run tests/klineBatchWindow.test.ts tests/klineChartBatch.test.tsx tests/viewState.test.ts tests/klineChart.test.tsx && pnpm typecheck`
Expected: 全部 PASS，`tsc` exit 0（既有 `viewState.test.ts` 与 `klineChart.test.tsx` 0 改动通过）。

- [ ] **Step 6: 检查点（不执行 git 写操作）**

Run: `git status --short`
Expected: 仅白名单文件变更（`viewState.ts`、`renderKline.ts`、`KlineChart.tsx`、两个新测试文件及之前任务产物），未执行 git 提交。

---

### Task 3: 批次时间轴 SVG 渲染器与可滑动面板组件

**Files:**
- Create: `src/web/batch/renderBatchTimeline.ts`
- Create: `src/web/batch/BatchTimelinePanel.tsx`
- Test: `tests/batchTimeline.test.tsx`（首行 `// @vitest-environment jsdom`）

**Interfaces:**
- Consumes: Task 1 的 `BatchModel`、`BatchMaskView`、`BatchMaskItem`、`BatchReturnStats`、`findBatchesCoveringDay`（`src/web/batch/batchModel.ts`）；`src/web/context/AppContexts` 的 `useOverlayCounter(open: boolean)` 与 `OverlayContext`（测试包 Provider 用）；antd `Checkbox`（`import { Checkbox } from 'antd'`）。
- Produces（Task 5 App 直接 import）：
  - 纯渲染与几何（`src/web/batch/renderBatchTimeline.ts`）：
    - `BATCH_TRACK_PAD_L = 16`、`BATCH_TRACK_PAD_R = 30`
    - `computeBatchTrackGeometry(datesLength: number, batches: BatchModel[], pxPerDay: number): { trackW: number; height: number; laneOf: number[]; laneCount: number; blockH: number }`
    - `renderBatchTrackSvg(args: { dates: string[]; batches: BatchModel[]; maskView: BatchMaskView; returns: Record<string, BatchReturnStats | undefined>; selectedBatchIdx: number; selectedLegIndex: number; pxPerDay: number }): string`
    - `renderBatchMiniSvg(args: { batches: BatchModel[]; maskView: BatchMaskView; returns: Record<string, BatchReturnStats | undefined>; selectedBatchIdx: number }): string`
    - `computeBrushRect(scrollLeft: number, clientWidth: number, trackW: number): { x: number; width: number }`（返回 1180 viewBox 下的 `{x, width}`，左边距 10、可用宽 1160）
  - 组件（`src/web/batch/BatchTimelinePanel.tsx`）：
    - `export interface BatchTimelinePanelProps`（字段精确如下）与 `export function BatchTimelinePanel(props: BatchTimelinePanelProps): JSX.Element`

```ts
export interface BatchTimelinePanelProps {
  dates: string[];
  batches: BatchModel[];
  maskView: BatchMaskView;
  returns: Record<string, BatchReturnStats>;
  selectedBatchIdx: number;
  selectedLegIndex: number;
  onSelectTarget: (batchIdx: number, legIndex: number, isLegClick?: boolean) => void;
  onCalendarMiss?: (dayIdx: number) => void;
  maskFuture: boolean;
  onMaskFutureChange: (v: boolean) => void;
  expanded: boolean;
  onExpandedChange: (v: boolean) => void;
  hint?: string | null;
}
```

**固定 testid / data 契约（Task 5/6 与测试依赖，必须一字不差）**：
- 回调实参约定（严格保证 Vitest `toHaveBeenCalledWith` 匹配）：点批次色块空白、上一批/下一批按钮、日历唯一匹配或重叠浮层项时调 **2 个实参** `onSelectTarget(bi, 0)`；点个股子条（`data-leg`）时调 **3 个实参** `onSelectTarget(bi, li, true)`（第 3 参 `isLegClick = true`）。
- 展开根 `data-testid="batch-timeline-panel"`；收起根 `data-testid="batch-timeline-compact"`。
- 按钮：`batch-prev`（`◀ 上一批`）、`batch-next`（`下一批 ▶`）、`batch-timeline-pos`（当前位置文字）、`batch-scroll-left`（`◀ 向左滑`）、`batch-scroll-right`（`向右滑 ▶`）、`batch-zoom-out`（`－缩窄`）、`batch-zoom-in`（`＋加宽`）、`batch-collapse`（收起）、`batch-expand`（展开）。
- 轨道与元素：`batch-track-scroll`（横向滚动容器 div）、内层 SVG `id="batch-track-svg"`（`width` 属性 = 像素宽 `trackW`，非百分比）、日历格 `<rect class="batch-cal-cell" data-cal="${i}">`、批次块 `<g class="batch-blk" data-bi="${bi}">`、块外框 `rect.batch-blk-rect`、块收益 `<text class="batch-blk-ret">`、子条 `<rect class="batch-sub-bar" data-leg="${bi}:${li}" data-sub-end="${subEndIdx}">`、子条文字 `text.batch-sub-label`。
- 缩略图容器 `data-testid="batch-mini-wrap"`、内层 SVG `id="batch-mini-svg" data-testid="batch-mini-svg"`（`viewBox="0 0 1180 48"`）、柱 `<rect class="batch-mini-bar" data-tone="${'real'|'neutral'}" data-bi="${bi}">`、视窗框 `<rect id="batch-mini-brush">`。
- 重叠浮层 `data-testid="batch-overlap-pop"`、候选项按钮 `data-testid="batch-overlap-item"`（`data-bi` 属性）、关闭按钮 `data-testid="batch-overlap-close"`。
- 遮罩复选框：antd `<Checkbox>`，子文本严格为 `遮罩未来走势`（渲染出 `label.ant-checkbox-wrapper`）。

- [ ] **Step 1: 写失败测试 `tests/batchTimeline.test.tsx`**

夹具构造 4 个重叠批次：`B1`（`no:1, buyIdx:0, batchEndIdx:4`）、`B2`（`no:2, buyIdx:2, batchEndIdx:9`，两腿 `L0, L1` 其中 `L1` 在 `sellDate` idx 7 已卖）、`B3`（`no:3, buyIdx:8, batchEndIdx:11`，`buyIdx:8` 用于演示 A 类）、`B4`（`no:4, buyIdx:5, batchEndIdx:6`，单腿 1 条）。`dates` 用 20 个连续日期 `'2024-03-01'` 起（用简单 UTC 工作日生成器或直接 20 个递增字符串常量）。

用例：
1. `computeBatchTrackGeometry 泳道贪心分行与像素总宽`：`pxPerDay = 20`、`dates.length = 20` → `trackW = 16 + 20*20 + 30 = 446`；重叠的 `B1`（0..4）与 `B2`（2..9）`laneOf` 不同（不同泳道），不重叠的 `B3`（起点 8？若 B2 end=9 重叠则 B3 也分行——把测试断言写成通用性质而非固定数字：对任意同泳道两批 `a, b`，断言它们的区间 `[buyIdx, batchEndIdx]` 不相交（即 `a.end < b.buy` 或 `b.end < a.buy`））。
2. `renderBatchTrackSvg 盲测下类别 A 不画子条不泄露代码与收益 B 截子条 C 与当前批完整显示`：
   - 用 `computeBatchMaskView(batches, selectedBatchIdx=3 /* B4: buyIdx5 end6 => FIdx6 */, dates, true)`：
     - `B4` 自身（`bi=3`）属于 C：SVG 中含 `data-leg="3:0"`；
     - `B1`（`endIdx 4 <= 6`）属于 C：含 `data-leg="0:0"` 且其 `data-sub-end` = `"4"`；
     - `B2`（`buyIdx 2 <= 6` 且 `endIdx 9 > 6`）属于 B：含 `data-leg="1:0"` 但所有 `data-bi="1"` 内的 `.batch-sub-bar` 的 `data-sub-end` 都 `<= 6`（用 `DOMParser` 或字符串切 `<g class="batch-blk" data-bi="1"` 到下一个 `<g class="batch-blk"` 之间解析 rect 属性断言），且块内不含 B2 腿的 `code`（子条文字只写名称简称且 B 类中性子条**只画色条不写收益 %**——规定 `tone === 'neutral'` 的子条不画 `.batch-sub-label` 文本，只画 rect，测试断言 B 类片段不含 `'%'`）；
     - `B3`（`buyIdx 8 > 6`）属于 A：B3 片段**不含 `data-leg=`**、不含 B3 腿的 `code`、不含 `'%'`、不含 `class="batch-blk-ret"` 数字（检查片段不含 `%`），含 `未揭示` 文案。
   - 非遮罩 `maskFuture=false`：4 批片段均含真实 `.batch-blk-ret`（带 `%`）且 `barKind` 相关缩略柱全为 `data-tone="real"`。
3. `renderBatchMiniSvg 中性灰柱高度与颜色完全一致 真实柱有正负区分`：
   - 遮罩 `true` 时解析 `svg.match(/<rect class="batch-mini-bar"[^>]*>/g)`：所有 `data-tone="neutral"` 的 tag 中 `height="..."` 值去重后数组长度 `=== 1` 且 `fill` 全为 `#475569`；存在至少一个 `data-tone="real"` 柱（若选中批之前已有 C 类真实收益）。
   - `computeBrushRect`：`trackW=2000, clientWidth=500, scrollLeft=0` → `x === 10`；`scrollLeft=1500`（最大滚动）→ `x + width` 接近 `10 + 1160 = 1170`（右边缘对齐右端，`Math.abs(x + width - 1170) < 1`）。
4. 组件交互（`render(<BatchTimelinePanel ... />)`，外层包 `OverlayContext` harness 显示实时 `overlayCount`）：
   - 默认渲染 `batch-timeline-panel`，无「播放」字样；点 `batch-next` 回调 `onSelectTarget(selectedBatchIdx + 1, 0)`；最后一项时 `batch-next` `disabled` 为 true。
   - 点子条 `[data-leg="0:0"]` 回调 `expect(onSelectTarget).toHaveBeenCalledWith(0, 0, true)`；点某块空白处（外层 `g[data-bi]` 触发）回调 `expect(onSelectTarget).toHaveBeenCalledWith(bi, 0)`。
   - 日历点击 0/1/多分支：给一个 `dayIdx` 不属于任何批次覆盖（如末尾 idx 19 不在 0..11 覆盖内）点 `data-cal="19"` → `onCalendarMiss(19)` 被调且 `onSelectTarget` 未调；点只覆盖 1 批的 `data-cal` → `onSelectTarget(bi, 0)`；点同时覆盖多批的 `data-cal`（如 `data-cal="3"` 落在 B1 与 B2 重叠区）→ 出现 `batch-overlap-pop` 且 harness 中 `overlayCount` 变为 `1`，点其中 `batch-overlap-item` 后 `onSelectTarget` 被调且浮层消失、`overlayCount` 回到 `0`。
   - 拖拽与点选区分：在 `batch-track-scroll` 上 `fireEvent.mouseDown(el, { clientX: 200 })` → `fireEvent.mouseMove(window, { clientX: 120 })` → `fireEvent.mouseUp(window)`（位移 80 > 5），紧接着 `fireEvent.click(el.querySelector('[data-bi="0"]')!)` → `onSelectTarget` **未被调用**（拖拽后的第一次 click 被吞掉）；随后再 `fireEvent.click` 同一色块 → `onSelectTarget` **正常调用且参数为 `(0, 0)`（共 2 个实参）**。另测小位移（`clientX: 200 → 202`）不抑制点击。
   - `Space` 键 `fireEvent.keyDown(window, { key: ' ' })` 不触发 `onSelectTarget`；点击 `batch-collapse` 后若受控 `expanded=false` 渲染 `batch-timeline-compact` 且无「播放」字样。
   - 遮罩 checkbox：`screen.getByText('遮罩未来走势')` 存在；其所在 `label` 上 `fireEvent.click` 触发 `onMaskFutureChange`（当传入 `maskFuture={false}` 时参数为 `true`）。
   - 选中块滚入视野但不打断浏览：jsdom 下给 `batch-track-scroll` 元素 mock `clientWidth = 300`（`Object.defineProperty(el, 'clientWidth', { value: 300, configurable: true })`）并预置 `scrollLeft = 0`；选中块在很右侧（`buyIdx=15, pxPerDay=36` 远超 300px）→ `rerender` 改 `selectedBatchIdx` 到该远批次后 `el.scrollLeft` 变为 `> 0`（滚动发生）。

- [ ] **Step 2: 运行测试确认失败**

Run: `pnpm exec vitest run tests/batchTimeline.test.tsx`
Expected: FAIL（模块不存在）。

- [ ] **Step 3: 实现 `renderBatchTimeline.ts` 与 `BatchTimelinePanel.tsx`**

实现要点：
1. `computeBatchTrackGeometry`：泳道贪心分配 `laneOf`（按 `batches` 顺序遍历，找第一条泳道满足该泳道最后一批的 `batchEndIdx < b.buyIdx`，没有则新开泳道）。`laneCount = max(1, lanes.length)`；`blockH = 64`；行距 `lanePitch = 72`；`height = 22 + laneCount * lanePitch + 20`；`trackW = 16 + datesLength * pxPerDay + 30`。
2. `renderBatchTrackSvg`：
   - 固定输出 `<svg id="batch-track-svg" width="${trackW}" height="${height}" viewBox="0 0 ${trackW} ${height}" xmlns="http://www.w3.org/2000/svg">...</svg>`。
   - 每天画 `<rect class="batch-cal-cell" data-cal="${i}" x="${x}" y="0" width="${pxPerDay}" height="${height - 18}" fill="${周一?'rgba(255,255,255,0.03)':'transparent'}" stroke="#18243a" stroke-width="0.6"/>` 与日期文字（周一 `MM-DD` 其余 `DD`，`y=14`）；**注意所有 `<text>` 设 `pointer-events:none` 或在 `<g>` 上委托时用 `closest('[data-cal]')` 也能命中父级 `<rect>` 兄弟节点问题——若 text 在 rect 之后绘制且无 pointer-events:none，点击会落在 `<text>` 上而 `closest('[data-cal]')` 为 null！** 因此：把日期文字包在 `<g data-cal="${i}" style="pointer-events:none">` 内，或统一将 `data-cal` 放在包含该日所有背景与文字元素的 `<g data-cal="${i}">` 外层容器上。统一采用：**每天用一个 `<g class="batch-cal-day" data-cal="${i}">` 包住背景 rect 与文字**（`style="cursor:pointer"`），这样无论点文字还是背景 `closest('[data-cal]')` 都命中该 `<g>`！批次块同理：外层 `<g class="batch-blk" data-bi="${bi}">` 包全部内容，内部子条用 `<g class="batch-sub-item" data-leg="${bi}:${li}"><rect class="batch-sub-bar" .../><text .../></g>`（`data-leg` 放在 `<g>` 上，内部 rect/text 的点击经 `closest('[data-leg]')` 都会先命中子条而不是外层批次块——测试 `el.querySelector('[data-leg="0:0"]')` 取 `<g>` 触发 click 也能正确冒泡到容器委托）。
   - 色块宽度 `x1 = L + b.buyIdx * pxPerDay + 2.5`、`x2 = L + (b.endIdx+1) * pxPerDay - 2.5`（用 `batchEndIdx`），宽 `< 40` 时也保底画窄色条但省略文字；文字位置限制在块内（宽度不足时只画短文本 `+x%` 或不画）。
   - 按 `maskItems[bi]` 分支输出（严格按 Spec §6.2 与上列契约）：
     - `category === 'A'`（`showLegs === false`）：`<title>观察日之后建仓的批次（盲测遮罩中）</title>`，暗灰填充 `#182132`、灰边 `#334155`，只写 `第 ${b.no} 批`（宽够时）与 `未揭示`（class `batch-blk-muted`），**绝不渲染任何 `data-leg` 元素、`+N` 或 `%` 文本**。
     - `category === 'B'`（`showBatchRet === false, showLegs === true`）：底色 `#132233`，标题 `第 ${b.no} 批`、状态字 `持有中…`（class `batch-blk-muted`，无 `%`），子条按 `subBars.slice(0, 2)` 画（`data-sub-end="${sb.subEndIdx}"`、`data-sub-start="${sb.subStartIdx}"`，`fill="rgba(56,189,248,0.45)"`，**不画 `.batch-sub-label`**）；`b.legs.length > 2` 时画 `+${b.legs.length - 2}`。`<title>` 写 `第 ${b.no} 批 · ${b.buyDate} 建仓 · 截至观察日尚未全部平仓（后续卖出信息已遮蔽）`。
     - `normal` / `C`（`showBatchRet === true`）：标题 `第 ${b.no} 批`，右侧 `<text class="batch-blk-ret">` 写收益（`stats = returns[b.id]`，`stats?.batchRetPct != null` 时 `${isOpen ? '浮' : ''}${v >= 0 ? '+' : ''}${v.toFixed(1)}%`，颜色正红 `#f04b5f` 负绿 `#16b876`；为 null 写 `--`）。子条前 2 条画 `<rect class="batch-sub-bar">`（`tone === 'real'` 时按该腿 `stats.legs[legIndex]?.legRetPct` 正负定红/绿、null 用 `#38bdf8`）与 `.batch-sub-label`（宽度 > 75 时写简称 `${name前2~3字} ${pct}` 或仅简称，避免出框）；`b.legs.length > 2` 写 `+N`。`<title>` 拼接真实腿信息（买入日、卖出日或「持有中」、收益率）。
   - 选中批次外框加粗蓝边 `#38bdf8`（`data-selected="true"` 属性方便测试），选中腿子条描边 `#e5ecf6`。
3. `renderBatchMiniSvg` 与 `computeBrushRect`：按契约输出，`barKind === 'neutral'` 固定 `y="22" height="8" fill="#475569"`，`barKind === 'real'` 按收益算 `y/height/fill`（柱宽 `w = Math.max(1.5, (1140 / batches.length) - 2)`，均匀排在 `[20, 1160]` 内）；末尾输出 `<rect id="batch-mini-brush" .../>`。
4. `BatchTimelinePanel.tsx`：
   - 组件开头调用 `useOverlayCounter(overlapState !== null)`（`overlapState` 形如 `{ dayIdx: number; cands: number[] } | null`）。
   - 用 `scrollRef`（轨道滚动 div）与 `miniWrapRef`（缩略容器 div）管理 DOM：滚动事件 `onScroll` 中直接更新 `miniWrapRef.current?.querySelector('#batch-mini-brush')` 的 `x`/`width`（调 `computeBrushRect`）。当 `pxPerDay` 变化导致 SVG 重渲染时（`dangerouslySetInnerHTML` 会重建 brush 节点），在 `useLayoutEffect` 中也同步一次 brush 位置。
   - 轨道拖拽：`onMouseDown`（仅左键 `ev.button === 0`）记录 `startX = ev.clientX, startSL = vp.scrollLeft, moved = false`，挂 `window` 的 `mousemove`/`mouseup`（`useEffect` cleanup 保证卸载清理）；`Math.abs(dx) > 5` 时 `moved = true` 并设 `vp.scrollLeft = startSL - dx`；`mouseup` 移除 window 监听，若 `moved` 设 `suppressClickRef.current = true`（并安排兜底 `setTimeout(() => { suppressClickRef.current = false; }, 0)` 防止无 click 派发时标志滞留影响下一次真实点击——**注意顺序**：`click` 在 `mouseup` 后同步派发先于 `setTimeout(0)`，所以同步 click 能读到 `true` 并被消费清 false，`setTimeout` 只是清残留保险，安全）。
   - 轨道横向滚动容器 `style` 设 `{ overflowX: 'auto', overflowY: 'auto', maxHeight: 230 }`（限制重叠泳道特别多时整块高度不超过 230px，防止把下方 KPI 与 K 线挤出屏幕；原生横向滚动与拖拽不受影响）。
   - 容器 `onClickCapture` 或 `onClick` 最前检查 `suppressClickRef.current`：为 true 则置 false 并 `ev.stopPropagation()` + `return`。随后依次查 `closest('[data-leg]')`、`closest('[data-bi]')`、`closest('[data-cal]')` 处理点击。
   - 上一批/下一批按钮：`onClick={() => onSelectTarget(Math.max(0, selectedBatchIdx - 1), 0)}` / `Math.min(batches.length - 1, selectedBatchIdx + 1)`，边界 `disabled`。
   - 向左/向右滑按钮：`scrollRef.current` 平滑滚动 `±vp.clientWidth / 3`（`vp.clientWidth || 400` 兜底，`typeof vp.scrollBy === 'function' ? vp.scrollBy({ left: dx, behavior: 'smooth' }) : (vp.scrollLeft += dx)`，jsdom 兼容）。
   - 选中块可见性 effect：`useEffect` 依赖 `[selectedBatchIdx, pxPerDay]`：读 `scrollRef.current`，若 `vp.clientWidth <= 0` 跳过（jsdom 未 mock 时不乱动）；计算选中块像素 `[x1, x2]`，`x1 < vp.scrollLeft || x2 > vp.scrollLeft + vp.clientWidth` 时滚到 `x1 - (vp.clientWidth - (x2 - x1)) / 2`（夹在 `[0, trackW - vp.clientWidth]` 内）。
   - 缩略图交互：`miniWrapRef` 上 `onMouseDown` 与按住拖动（`window` mousemove/mouseup）把鼠标 x 相对容器宽的比例换算为 `targetLeft = frac * trackW - vp.clientWidth / 2` 赋给 `vp.scrollLeft` 并立即手动同步 brush（jsdom 宽为 0 时 return）。
   - 底部 antd `<Checkbox checked={maskFuture} onChange={(e) => onMaskFutureChange(e.target.checked)}>遮罩未来走势</Checkbox>`。收起态只渲染紧凑条与展开按钮，无播放控件。

- [ ] **Step 4: 运行测试与类型检查**

Run: `pnpm exec vitest run tests/batchTimeline.test.tsx && pnpm typecheck`
Expected: PASS，`tsc` exit 0。

- [ ] **Step 5: 检查点（不执行 git 写操作）**

Run: `git status --short`
Expected: 仅新增 `src/web/batch/renderBatchTimeline.ts`、`BatchTimelinePanel.tsx`、`tests/batchTimeline.test.tsx` 等本任务白名单文件，未执行 git 提交。

---

### Task 4: 批次总账 `BatchSummaryBar` 与左栏 `BatchSidebar`

**Files:**
- Create: `src/web/batch/BatchSummaryBar.tsx`
- Create: `src/web/batch/BatchSidebar.tsx`
- Test: `tests/batchSidebarSummary.test.tsx`（首行 `// @vitest-environment jsdom`）

**Interfaces:**
- Consumes: Task 1 的 `BatchModel`、`BatchReturnStats`、`BatchExtremes`、`SectorChipOption`；antd 可选 `Tag` 或纯 div/span（与项目现有卡片暗色 inline style 风格一致，不引新依赖）。
- Produces（Task 5 App 直接 import）：
  - `export interface BatchSummaryBarProps` 与 `export function BatchSummaryBar(props: BatchSummaryBarProps)`：
    ```ts
    export interface BatchSummaryBarProps {
      batch: BatchModel;
      stats: BatchReturnStats | undefined;
      hs300RetPct: number | null;
      sectorRetPct: number | null;
      sectorName?: string | null;
      sectorScoreRank?: string | null;
      nextBuyDate?: string | null;
    }
    ```
  - `export interface BatchSidebarProps` 与 `export function BatchSidebar(props: BatchSidebarProps)`：
    ```ts
    export interface BatchSidebarProps {
      batch: BatchModel;
      stats: BatchReturnStats | undefined;
      extremes: BatchExtremes;
      selectedLegIndex: number;
      sectorChips: SectorChipOption[];
      sectorViewCode: string | null;
      showSectorSection: boolean;
      onSelectLeg: (legIndex: number) => void;
      onSelectSectorChip: (code: string) => void;
    }
    ```

**testid 契约**：
- `BatchSummaryBar`：根 `batch-summary-bar`；6 卡 `batch-kpi-ret`、`batch-kpi-range`、`batch-kpi-sector`、`batch-kpi-hs300`、`batch-kpi-excess`、`batch-kpi-reason`；摘要行 `batch-storyline`。
- `BatchSidebar`：根 `batch-sidebar`；`batch-legs-title`、`batch-leg-card`（`data-leg-index`、`data-code`、`data-on`）；`batch-sector-section`（`data-testid`）与 `batch-sector-chip`（`data-code`、`data-on`）；贡献卡 `batch-contrib-card`、`batch-contrib-row`（每腿 `data-leg-index`）、`batch-contrib-total`、`batch-extremes`。

- [ ] **Step 1: 写失败测试 `tests/batchSidebarSummary.test.tsx`**

夹具：构造批次 `buyIdx=5`（`buyDate='2024-03-11'`）、`batchEndIdx=9`（`batchEndDate='2024-03-15'`），3 条腿：
- 腿 0：`601127 赛力斯` `buyPrice:100 sellPrice:108 sellDate:'2024-03-15' sectorCode:'881101' exitReason:'轮动止盈'`（`legEndIdx:9`，期末离场），`legRetPct = 8, contribPct = 4`；
- 腿 1：`300750 宁德时代` `buyPrice:200 sellPrice:195.2 sellDate:'2024-03-13' sectorCode:'881155' exitReason:'止损'`（`legEndIdx:7 < 9`，提前离场），`legRetPct = -2.4, contribPct = -1.2`；
- 腿 2（放在另一个 `openBatch` 测试夹具里）：`sellDate:null`，故意给脏 `sellPrice:888` 和脏 `exitReason:'神秘卖出原因'`。

`stats` 用 `computeBatchReturns`（Task 1 真实函数）生成以测端到端纯函数配合。断言：
1. `BatchSummaryBar 六项 KPI 与真实字段摘要`:
   - 已平仓批（用腿 0、腿 1 组成）：`batch-kpi-ret` 文本为 `+2.8%`（1 位小数带 `+`）；`batch-kpi-range` 含 `03-11` 与 `03-15` 与 `5 个交易日`；传 `sectorRetPct={1.6}` 时 `batch-kpi-sector` 含 `+1.6%`；传 `hs300RetPct={0.2}` 时 `batch-kpi-excess` 含 `+2.6%`；`batch-kpi-reason` 含传入的 `sectorScoreRank` 或下一批建仓日；`batch-storyline` 含 `华为汽车链`（传入 `sectorName`）、`赛力斯` 与 `宁德时代`，且**不含**「政策」「催化」「故事」等虚构词。
   - `hs300RetPct` 为 `null` 时 `batch-kpi-hs300` 与 `batch-kpi-excess` 显示 `--`（不显示 `NaN%`）。
2. `BatchSidebar 腿卡状态提前离场的识别与脏未平仓字段屏蔽`:
   - 腿 0 卡（`data-leg-index="0"`）含 `+8.0%`、`100.00` / `108.00`、`轮动止盈` 和 `期末离场`；腿 1 卡（`data-leg-index="1"`）含 `提前离场`、`195.20`、`-2.4%`；
   - 用含未平仓脏腿（`sellDate:null, sellPrice:888, exitReason:'神秘卖出原因'`）的批次渲染：未平仓卡文本含 `持有中` 或 `浮` 标识，且**不含 `888` 也不含 `神秘卖出原因`**。
3. `BatchSidebar 点击回调与对称高亮属性`:
   - 点击 `data-leg-index="1"` 卡调 `onSelectLeg(1)`；`selectedLegIndex={0}` 时 `data-leg-index="0"` 的 `data-on` 为 `"true"`、`1` 为 `"false"`。
   - `showSectorSection={true}` 时 `batch-sector-section` 存在，首 chip 文案含 `★主线`；点击 `data-code="881155"` 的 chip 调 `onSelectSectorChip('881155')`。
   - `showSectorSection={false}` 时 `queryByTestId('batch-sector-section')` 为 null。
4. `BatchSidebar 贡献条与极值行`:
   - `batch-contrib-row` 数量为腿数；`batch-contrib-total` 文本含 `+4.00%` 与 `+4.00% + (-1.20%) = +2.80%` 对应的合计（若传 2 腿 `contrib = +4.00%` 与 `-1.20%`，合计文本含 `+2.80%`）以及权重口径文字；`batch-extremes` 传入 `{ maxGainPct: 5.3, maxLossPct: -1.2 }` 时含 `+5.3%` 和 `-1.2%`（或 `-1.20%` 与测试固定格式一致——组件统一极值用 1 位小数，断言 `峰 +5.3%` 与 `谷 -1.2%`）。极值为 null 时显示 `--`。

- [ ] **Step 2: 运行测试确认失败**

Run: `pnpm exec vitest run tests/batchSidebarSummary.test.tsx`
Expected: FAIL（组件文件不存在）。

- [ ] **Step 3: 实现 `BatchSummaryBar.tsx` 与 `BatchSidebar.tsx`**

实现要点：
- 样式用项目暗色 inline style（背景 `#131c2e`、边框 `1px solid #24324a`、`borderRadius: 8`、文字 `#e5ecf6` / 次级 `#8fa1bd`、强调 `#38bdf8`、正 `#f04b5f`、负 `#16b876`），与现有 `MarketStrip`/`SelectionPanel` 风格一致。格式化辅助函数本地写小工具（`fmtSigned(v, digits)`：`v == null || !Number.isFinite(v)` 返回 `'--'`，否则 `(v > 0 ? '+' : '') + v.toFixed(digits) + '%'`）。
- `BatchSummaryBar`：
  - 容器 grid：`display: 'grid', gridTemplateColumns: 'repeat(6, minmax(0, 1fr))', gap: 8`（外层宽度窄时由 App CSS 或 flexWrap 处理，可用 `repeat(auto-fit, minmax(150px, 1fr))` 自适应防止窄屏溢出）。
  - 各 KPI 主值字号 16–18、副值 11px 灰色（具体文案规则按 Task 4 测试断言逐条对应）：
    - `batch-kpi-ret` 主值：`stats?.batchRetPct != null ? `${batch.isOpen ? '浮 ' : ''}${fmtSigned(stats.batchRetPct, 1)}` : '--'`，副值：`batch.isOpen ? '含未平仓（浮动未实现）' : '按买卖成交价计算'`；
    - `batch-kpi-range` 主值 `${batch.buyDate.slice(5)} → ${batch.isOpen ? '至今' : batch.batchEndDate.slice(5)}`，副值 `跨 ${batch.batchEndIdx - batch.buyIdx + 1} 个交易日`；
    - `batch-kpi-sector` 主值 `fmtSigned(sectorRetPct, 1)`，副值 `sectorName ? \`主线：${sectorName}\` : '无主线板块'`；
    - `batch-kpi-hs300` 主值 `fmtSigned(hs300RetPct, 1)`，副值 `同期沪深300`；
    - `batch-kpi-excess` 主值 `stats?.batchRetPct != null && hs300RetPct != null ? fmtSigned(stats.batchRetPct - hs300RetPct, 1) : '--'`，副值 `本批 − 沪深300`；
    - `batch-kpi-reason` 主值小字（字号 12）：`sectorScoreRank ?? '按建仓日分组'`，副值 `nextBuyDate ? \`下一批建仓 ${nextBuyDate.slice(5)}\` : (batch.isOpen ? '持有中（未触发下一批调仓）' : \`批末 ${batch.batchEndDate.slice(5)}\`)`。
  - `batch-storyline` 单行省略（`whiteSpace:'nowrap', overflow:'hidden', textOverflow:'ellipsis'`）：由真实字段拼：`` `本批${sectorName ? `主线 ${sectorName}` : '组合'}（${batch.legs.map(l => l.name || l.code).join('、')}），整批${batch.isOpen ? '浮动' : '收益'} ${retText}${hsText}。` `` 加最好/最弱腿（从 `stats.legs` 中 `legRetPct != null` 的腿选最大/最小，没有则不拼这句）。
- `BatchSidebar`：
  - 三块卡纵向 `flexDirection: 'column', gap: 8`。
  - 腿卡点击 `onSelectLeg(leg.legIndex)`（**传腿在批内的 `legIndex` 不是 map 下标**，虽然默认相等，用 `leg.legIndex` 最稳）。未平仓腿（`leg.sellDate == null`）状态标签只显示 `未平仓`，绝不读 `leg.trade.exitReason` 或 `sellPrice`；已平仓腿读 `leg.trade.exitReason` 非空则显示。
  - 贡献条行用纯 div：左名称（宽 56px 省略）、中间一个 72px 宽相对定位轨道（中心 0 线在 `left: 36px`，正贡献红条向右、负贡献绿条向左，宽按 `|contribPct| / maxAbsContrib * 34px`，同时右侧永远显示带正负号的文字数值，不只靠颜色区分）、右贡献值（`fmtSigned(contribPct, 2)`）。

- [ ] **Step 4: 运行测试与类型检查**

Run: `pnpm exec vitest run tests/batchSidebarSummary.test.tsx tests/batchModel.test.ts && pnpm typecheck`
Expected: PASS，`tsc` exit 0。

- [ ] **Step 5: 检查点（不执行 git 写操作）**

Run: `git status --short`
Expected: 仅新增 Task 4 白名单文件，无 git 提交。

---

### Task 5: `TradesDrawer` 结构化回调与 `App` 双模式集成

**Files:**
- Modify: `src/web/components/TradesDrawer.tsx`（props L7–13、L77、L84–86、L146）
- Modify: `src/web/App.tsx`（imports L1–45、state L340–360、`klineTargets` useMemo L545–562、全局快捷键 effect L595–622、`factorCard` 附近派生 L643–685、header L1035–1068、JSX `.br-timeline`/`.br-strip-section`/`main.br-columns` L1086–1250、`TradesDrawer` 传参 L1256–1263）
- Modify: `tests/app.test.tsx`（仅 L456–458 `beforeEach` 公共准备代码加一行预置 `'date'`，其余所有 `it` 内部断言与步骤**一字不动**）
- Test: `tests/batchApp.test.tsx`（新建，首行 `// @vitest-environment jsdom`）

**Interfaces:**
- Consumes: Task 1 `batchModel` 全部函数与 `BatchModel` 类型；Task 3 `BatchTimelinePanel`；Task 4 `BatchSummaryBar`、`BatchSidebar`；Task 2 `KlineChart` 新 props；线上 `App.tsx` 内已有 `klinePayloadOf`、`klineLoadingOf`、`missingReasonOf`、`stockEntryKey`（实际名为 `stockEntryKey`，在 `stockCardNode` 中使用）、`klineMap`/`setKlineMap`、`klineMapRef`、`inflightKlineRef`、`mountedRef`、`activePlanRef`、`provider`、`positionsAtDate`、`candidatesAtDate`、`indexAtOrBefore`、`computeFactorCardData`、`boardRanksForDate`、`useOverlayCounter`/`OverlayContext`（App 顶部 Provider）、`factorCard` 现有 `statusNote` 取值方式（照线上 L682–685 写法）。
- Produces:
  - `TradesDrawerProps` 新增可选 `onJumpTradeDetail?: (info: TradeJumpInfo) => void`；`onJumpToTrade` 改为可选（`onJumpToTrade?: (date: string, code?: string, sectorCode?: string) => void`）并默认空函数；导出类型 `export interface TradeJumpInfo { kind: 'buy' | 'sell' | 'event'; date: string; code?: string; sectorCode?: string; trade?: Trade }`。
  - `App` 对外行为：顶栏有批次方案时渲染 `[按批次复盘 | 按日期浏览]`（`data-testid="view-mode-switch"`）；localStorage 偏好 key `br:viewMode:v1`；批次分支所有 testid 沿用 Task 3/4 与线上 `stock-kline-card`/`board-kline-card`/`kline-view-bar`/`kv-stock`/`kv-sector`/`kv-both`/`kv-arr-side`/`kv-arr-vertical`。

**App 内部命名约定（测试与本计划统一引用）**：
- state 名（本任务新建）：
  - `viewMode`（`useState<'batch'|'date'>(readStoredViewMode)`，用户显式切换时才写 `localStorage`）
  - `batchMaskFuture`（`useState(false)`，仅会话内 state）
  - `batchIdx`、`batchLegIdx`、`batchKViewMode`（`KViewMode` 默认 `'stock'`）、`hidePostSell`（`false`）、`batchWinToken`（`useState(1)`）、`batchHint`（`string | null`）、`batchRefSectorOn`（`boolean` 默认 `false`）
  - `batchFocusStock`（`string | null`）与 `batchSectorView`（`string | null`）：**批次专属焦点代码 state，绝不复用或改写按日模式的 `focusStockCode`/`focusSectorCode` state**（避免切换模式时互相覆盖按日游标焦点）。
- `effectiveViewMode`：`batches.length === 0 ? 'date' : viewMode`（派生值；无批次自动回落不写 `viewMode` state 也不写 localStorage）。
- `effBatchKViewMode`：`showBatchSectors ? batchKViewMode : 'stock'`（`showBatchSectors = hasBoardSources(batches, manifest, planData.positions)`；无板块代码来源时派生强制 `'stock'` 且不显示 `kv-sector`/`kv-both`）。

- [ ] **Step 1: 写失败测试 `tests/batchApp.test.tsx`**

复用 `tests/app.test.tsx` 的夹具模式自建轻量 `FakeProvider`（实现 `DataProvider` 全部 5 方法：`loadManifest`、`loadPlanData`、`loadMarket`、`loadDailyCloses`、`loadKline`）。夹具参数可配置 `layers`、`trades`、`sectorCodesPresent`：
- 标准两层夹具：`dates` 用 30 个工作日 `'2023-03-01'` 起（`makeWeekdayDates` 同款算法），`KlinePayload` 提供 `stock:600001`（`name:'测试股一'`）、`stock:600002`（`name:'测试股二'`）、`stock:600003`（`name:'测试股三'`）、`board:881101`（`name:'板块甲'`）、`board:881102`（`name:'板块乙'`）与 `'index:sh.000300'`（`provider.loadKline` 按 `kind:code` 返回对应 payload，记录调用次数数组 `calls.loadKline` 供断言）。
- `trades` 至少 4 笔（保证多批次）：
  - `t1`：`code:'600001', buyDate: dates[0], buyPrice:100, sellDate: dates[4], sellPrice:108, retNet: 0.08`（小数 `retNet` 陷阱：真实涨幅 `8%`），`sectorCode:'881101'`
  - `t2`：同批另一只 `code:'600002', buyDate: dates[0], buyPrice:50, sellDate: dates[2], sellPrice:48`（提前在 `dates[2]` 卖出），`sectorCode:'881102'`（使第 1 批内就有两个不同板块代码，chips 至少含 `881101` 与 `881102`）
  - `t3`：第二批 `code:'600003', buyDate: dates[5], buyPrice:20, sellDate: dates[10], sellPrice:21`，`sectorCode:'881101'`
  - `t4`：第三批 `code:'600001', buyDate: dates[12], buyPrice:110, sellDate:null, sellPrice:null`（未平仓，故意夹带脏 `exitReason:'脏退出原因'`），`sectorCode:'881101'`

编写 `it`（用 `@testing-library/react` 的 `render, screen, fireEvent, waitFor, cleanup, within, act` 与项目现有测试一致）。先在测试文件顶部定义三个 helper（全部用容器限定保证唯一）：
```ts
const maskLabel = () => within(screen.getByTestId('batch-timeline-panel')).getByText('遮罩未来走势').closest('label') as HTMLElement;
const maskCheckbox = () => maskLabel().querySelector('input[type="checkbox"]') as HTMLInputElement;
const hidePostBox = () => screen.getByTestId('batch-hide-post');
const hidePostLabel = () => hidePostBox().querySelector('label') as HTMLElement;
const hidePostCheckbox = () => hidePostLabel().querySelector('input[type="checkbox"]') as HTMLInputElement;
const maxCandleDate = (card: HTMLElement) => Array.from(card.querySelectorAll('rect.candle-up, rect.candle-down')).map(el => el.getAttribute('data-date') || '').filter(Boolean).sort().pop() || '';
```

1. `默认进入按批次复盘并记忆切换 按日期浏览还原线上页面`：
   - 清空 `localStorage` 后渲染 `<App provider={fake} initialRunId="r1" />`：用 `await screen.findByTestId('batch-summary-bar')` 等待出现；断言存在 `view-mode-switch`、`batch-timeline-panel`、`batch-sidebar`，`kv-stock` 的 `data-on` 为 `'true'`；KPI `batch-kpi-ret` 断言 `expect(screen.getByTestId('batch-kpi-ret')).toHaveTextContent('+2.0%')`（t1 涨 `8%` 与 t2 跌 `4%` 等权得 `+2.0%`）。
   - 左栏 `batch-legs-title` 含「本批交易（2 笔）」；K 线卡 `stock-kline-card` 存在（默认只看个股），卡片内 `chip-price-qfq` 与 `btn-add-sub` 存在（卡内复权与副图库保留），外层 `kline-view-bar` 内**没有** `chip-price-qfq`（用 `within(screen.getByTestId('kline-view-bar')).queryByTestId('chip-price-qfq')` 断言为 null）。
   - 点 `getByRole('radio', { name: '按日期浏览' })` → `localStorage.getItem('br:viewMode:v1') === 'date'`，`mkt-strip` 与 `selection-panel` 出现、`batch-summary-bar` 消失；再点 `按批次复盘` radio → 回到批次模式且 `localStorage` 为 `'batch'`。
2. `切批次与键盘切批切腿及K线窗口自动框定与不弹回`:
   - 初始第 1 批选中（`batch-timeline-pos` 含 `第 1 / 3 批`）；点 `batch-next` → 变 `第 2 / 3 批`，KPI 腿数变 `本批交易（1 笔）`；`ArrowRight` 键盘再切到 `第 3 / 3 批`（此时选中腿为未平仓腿 t4，KPI `batch-kpi-ret` 含 `浮` 且**页面不显示 `脏退出原因`**）；再按 `ArrowRight` 停在 `第 3 / 3 批` 不越界；`ArrowLeft` 回到 `第 2 / 3 批`。
   - 回到第 1 批（按 `ArrowLeft` 两次），在 `stock-kline-card` 内点击卡内 `kline-zoom-in` 一次，断言 `data-span` 变小为 `spanZ`；在 `.kline-main-box` 上模拟左键水平拖拽（`mouseDown` → `mouseMove` → `mouseUp`）使 `data-shift` 变为 `shiftP`；随后触发一次页面普通重渲染（`fireEvent.mouseMove` K 线主图容器改变十字线 hover）后断言 `data-span` 仍为 `spanZ`、`data-shift` 仍为 `shiftP`（`token` 未变不弹回）。再点 `batch-next` 切到第 2 批，断言 `batch-timeline-pos` 变为 `第 2 / 3 批` 且 `data-span` 不等于 `spanZ`（已重置回该批默认窗口跨度）。
   - 在 `act(async () => { fireEvent.keyDown(window, { key: ' ' }); await new Promise(r => setTimeout(r, 250)); })` 后断言 `batch-timeline-pos` 文本不变（无自动播放）。
3. `板块选择对称联动与无板块降级`:
   - 标准两层夹具：
     a) 初始 `kv-stock` `data-on` 为 `'true'`；点击 `data-code="881102"` 的 chip → 断言 `kv-sector` `data-on === 'true'`，且 `board-kline-card` 文本含 `'板块乙'`（`sectorViewCode` 已被设为 `'881102'`，与主线是谁无关）。
     b) 在只看板块状态下点击腿 1 卡（`data-code="600002"`）→ 自动切回 `kv-stock` `data-on === 'true'`，且 `stock-kline-card` 文本含 `'测试股二'`。
     c) 点击 `kv-both` → `stock-kline-card` 与 `board-kline-card` 各 1 个且 `queryByTestId('ref-kline-card')` 为 null；点击 `data-code="881101"` 的 chip → `board-kline-card` 文本含 `'板块甲'`，且 `kv-both` `data-on` 仍为 `'true'`（双图模式切板块只换板块图）。
     d) 在双图下点击第 1 批内的另一腿卡 `data-code="600002"` → `stock-kline-card` 文本含 `'测试股二'`，且 `kv-both` `data-on` 仍为 `'true'`（双图模式切个股只换个股图）。
   - 无板块夹具（`layers={ sector:false, stock:true }`、所有 trades 无 `sectorCode`、`sectorScores` 与 `sectorUniverse` 均无）：`batch-summary-bar` 正常出现，但 `kv-sector`、`kv-both`、`batch-sector-section` 都不存在，只显示 `stock-kline-card`。
   - 纯板块夹具（`trades` 只有 `type:'board'`）与纯净值无 trades 夹具：均不出现 `view-mode-switch`，自动走按日页面（`timeline-date` 与 `mkt-strip` 存在、`batch-summary-bar` 不存在）。
   - 单批次夹具（只保留 t1 一笔）：进入批次模式，`batch-prev` 与 `batch-next` 的 `disabled` 均为 true；按 `ArrowRight` 后 `batch-timeline-pos` 仍为 `第 1 / 1 批`。

4. `盲测遮罩默认关闭 勾选后K线与轨道遮蔽且不泄露`:
   - 默认进入批次模式：`maskCheckbox().checked` 为 `false`（默认关闭）；
   - 确认当前在第 1 批（`buyIdx=0, batchEndIdx=4`，`FDate = dates[4]`），`fireEvent.click(maskLabel())` 勾选「遮罩未来走势」→ 断言 `maskCheckbox().checked` 为 `true`；断言 `container.querySelectorAll('g.batch-blk [data-leg]')` 中所有 `data-leg` 的批次下标 `bi` 均不属于未来批次（第 2 批为 `data-bi="1"`、第 3 批为 `data-bi="2"`，断言 `container.querySelectorAll('[data-bi="1"] [data-leg], [data-bi="2"] [data-leg]')` 长度为 `0`）；第 1 批 KPI `batch-kpi-ret` 仍含 `+2.0%`；
   - 断言 `maxCandleDate(screen.getByTestId('stock-kline-card')) <= dates[4]`；连续点击卡内 `kline-pan-right` 5 次后再断言 `maxCandleDate(screen.getByTestId('stock-kline-card')) <= dates[4]`；
   - 取消勾选「遮罩未来走势」→ 鸟瞰恢复真实柱；切到「按日期浏览」验证按日的「遮罩未来走势」checkbox 默认仍是勾选状态（证明两套遮罩 state 独立互不干扰）。
5. `隐藏卖后走势与遮罩正交独立`:
   - 默认非遮罩（`maskCheckbox().checked === false`）下先断言未勾 `hidePostSell` 时 `maxCandleDate(...)` 大于 `dates[4]`；`fireEvent.click(hidePostLabel())` 勾选「隐藏卖后走势」→ 断言 `hidePostCheckbox().checked === true` 且 `maxCandleDate(...) <= dates[4]`；再次 `fireEvent.click(hidePostLabel())` 取消勾选后 `maxCandleDate(...) > dates[4]`；最后分别 `fireEvent.click` 两者 label 同时勾选「隐藏卖后走势」和「遮罩未来走势」→ 两个 input 的 `checked` 都为 `true`。
6. `看买点 看卖点与事件跳转尊重当前模式`:
   - 按日模式（先点「按日期浏览」）：打开 `btn-trades`，点第一行「看买点」→ 跳日期模式原有行为：`timeline-date` 变为 `dates[0]`、`kv-stock` `data-on="true"`（与线上完全一致）。
   - 批次模式：打开 `btn-trades`，点 t2（第 2 条交易，`code:'600002'`，`buyDate:dates[0]`）所在行的「看买点」→ 抽屉关闭、仍在批次模式（`batch-summary-bar` 存在、`timeline-date` 不存在）、选中第 1 批且聚焦个股为 `600002`（个股 K 线标题含 `600002`），`kv-stock` `data-on === 'true'`（即使之前处于 `'sector'` 也切回 `'stock'`）。
   - 批次模式点 t3（`buyDate:dates[5]`）「看买点」→ 跳到第 2 批（`batch-timeline-pos` 含 `第 2 / 3 批`）并聚焦 `600003`。
7. `无批次自动回落不污染 localStorage 记忆 与 localStorage 抛错容错`（Review Focus #4、#5）:
   - 先默认进批次模式，切到「按日期浏览」使 localStorage 为 `'date'`；模拟切换到无 trades 的方案（或用两个方案 `P1` 有交易、`P2` 纯净值，`plan-select` 切到 `P2`）：出现 `mkt-strip` 且 `localStorage` **仍为 `'date'`**（不被自动改写；反向场景再测：用户未手动切日期、默认 `'batch'` 时切到无批次方案 `P2` 自动按日但 `localStorage.getItem('br:viewMode:v1')` 仍为 `null`（未写入 `'date'`），再切回 `P1` 自动恢复批次模式）！采用后者断言最精准。
   - 容错测试：`vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('denied'); })` 与 `setItem` 同样 mock 抛错 → 渲染 `<App>` 不抛错且正常进入批次模式（显示 `batch-summary-bar`）；测试后 `vi.restoreAllMocks()`。
8. `FactorCard 在批次模式取买入建仓日因子`：
   - 夹具 `positions` 给两个快照（`PositionSnapshot` 结构 `{ date, items }`）：`{ date: dates[0], items: [{ type:'stock', code:'600001', costPrice:100, statusNote:'建仓信号' }] }` 与 `{ date: dates[4], items: [{ type:'stock', code:'600001', costPrice:100, statusNote:'非建仓日状态' }] }`；初始选中第 1 批腿 0（`buyDate = dates[0]`）时断言 `expect(screen.getByTestId('factor-card')).toHaveTextContent('建仓信号')` 且 `expect(screen.getByTestId('factor-card')).not.toHaveTextContent('非建仓日状态')`（证明参考日期是买入日 `dates[0]` 而非当前批末）。
9. `K线左键拖拽全方向与聚焦滚轮协同`：
   - 在 `stock-kline-card` 的 `.kline-main-box` 上模拟左键斜向拖拽（未聚焦状态下直接 `mouseDown` → 卡片变 `data-focused="true"`，`data-shift` 与 `data-ypan` 同时变化）；随后聚焦状态下点击卡内缩放按钮缩放生效；`Esc` 键 `fireEvent.keyDown(window, { key: 'Escape' })` → `data-focused="false"`。

- [ ] **Step 2: 修改 `tests/app.test.tsx` 公共准备（唯一允许改的一行）**

在 `tests/app.test.tsx` L456–458：

```ts
beforeEach(() => {
  window.localStorage.clear();
  window.localStorage.setItem('br:viewMode:v1', 'date'); // 既有按日断言统一在按日视图运行，原断言不改
});
```

除这一行新增外，**不得改动 `tests/app.test.tsx` 的任何其他行**。

- [ ] **Step 3: 运行新测试与 `app.test.tsx` 确认失败**

Run: `pnpm exec vitest run tests/batchApp.test.tsx tests/app.test.tsx`
Expected: `batchApp.test.tsx` FAIL（App 尚未实现批次模式），`app.test.tsx` 此时仍 PASS（仅预置 key，线上 App 暂未读它所以按日断言不受影响）。

- [ ] **Step 4: 实现 `TradesDrawer.tsx` 改动**

- 导出 `TradeJumpInfo` 接口并给 `TradesDrawerProps` 加 `onJumpTradeDetail?: (info: TradeJumpInfo) => void`，`onJumpToTrade?: ...` 改为可选并默认 `= () => {}`。
- 内部小函数 `emit(info: TradeJumpInfo, d: string, c?: string, s?: string)`：`if (onJumpTradeDetail) onJumpTradeDetail(info); else onJumpToTrade(d, c, s);`。
- L77 `看买点`：`emit({ kind: 'buy', date: t.buyDate, code: t.code, sectorCode: t.sectorCode, trade: t }, t.buyDate, t.code, t.sectorCode)`；L85 `看卖点`（`t.sellDate` 非空时）：`kind:'sell'` 同理；L146 `跳转当日`：`emit({ kind: 'event', date: row.date, code: row.code || undefined }, row.date, row.code || undefined)`。
- **不改 L157 说明文案与其他列定义**（防旧文本断言失败）。

- [ ] **Step 5: 实现 `App.tsx` 双模式集成**

严格按本任务「Interfaces / App 内部命名约定」与下列细则写（代码只动本任务需要的位置，按日模式 JSX 与回调原样搬入 `effectiveViewMode === 'date'` 分支不改其内部逻辑）：

1. **安全 localStorage 读写**（模块级纯函数）：`readStoredViewMode` 读 `br:viewMode:v1`（仅 `'date'` 返回 `'date'`，其余及 catch 一律返回 `'batch'`）；`writeStoredViewMode(v)` try 写入 catch 忽略。
2. **`klineTargets` 预加载合并**：在现有 `push('stock', focusStockCode)` 与 `push('board', focusSectorCode)` 后追加两行（仍走同一 `push` 去重）：
   - `if (effectiveViewMode === 'batch') { push('stock', batchFocusStock); push('board', batchSectorView); push('board', curBatch?.mainSectorCode ?? null); if (batchRefSectorOn && refSectorCode) push('board', refSectorCode); }`
   - 并把 `effectiveViewMode`、`batchFocusStock`、`batchSectorView`、`curBatch?.mainSectorCode`、`batchRefSectorOn` 加进该 `useMemo` 的依赖数组。
3. **批次派生 `useMemo`**：
   - `batches`：`manifest && dates.length ? deriveBatches(planData.trades, dates, manifest.dataEndDate, manifest.sectorScores) : []`（deps 用 `[planData.trades, dates, manifest]`）。
   - `curBatch`、`safeBatchIdx`、`focusLeg`（按 `batchLegIdx` 在 `curBatch.legs` 内 clamp 取值）、`maskView = computeBatchMaskView(batches, safeBatchIdx, dates, batchMaskFuture)`。
   - 统一动作 `selectBatchTarget(bIdx: number, legIdx: number, mode: 'batch' | 'leg')`（`useCallback`）：
     - `const b = batches[bIdx]; if (!b) return;`；`const leg = b.legs[Math.max(0, Math.min(b.legs.length - 1, legIdx))];`
     - `setBatchIdx(bIdx); setBatchLegIdx(leg ? leg.legIndex : 0); if (leg) setBatchFocusStock(leg.code);`
     - `setBatchSectorView(b.mainSectorCode); setBatchRefSectorOn(false);`
     - 当 `mode === 'leg'` 时：若 `batchKViewMode === 'sector'` 则 `setBatchKViewMode('stock')`；当 `mode === 'batch'` 时：`batchKViewMode` 保持不变。
     - `setBatchWinToken(t => t + 1); setBatchHint(null);`
     - `BatchTimelinePanel` 的 `onSelectTarget` prop 传 `(bi, li, isLegClick) => selectBatchTarget(bi, li, isLegClick ? 'leg' : 'batch')`；`batch-prev/next`、方向键 `←`/`→`、日历定位内部直接调 `selectBatchTarget(..., 'batch')`；左栏腿卡与 `↑`/`↓` 键调 `handleSelectBatchLeg`（内部调 `selectBatchTarget(safeBatchIdx, legIdx, 'leg')`）。
   - 初始化/切方案对齐 effect（用 `lastBatchInitPlanRef` 记录已初始化的 `activePlanId`、`prevBatchIdx` 与上次选中批 `buyDate`）：仅在 `activePlanId` 变化或首次 `batches` 非空时执行一次（不每次 render 覆盖用户手动换股）。当 `batches.length > 0`：首次（无历史记录）`targetIdx = 0`；同一会话内切换到新方案时优先找 `buyDate` 与上次记录 `buyDate` 相同的批次，找不到则 `targetIdx = Math.min(prevBatchIdx, batches.length - 1)`。随后 `setBatchIdx(targetIdx); setBatchLegIdx(0); setBatchFocusStock(batches[targetIdx].legs[0]?.code ?? null); setBatchSectorView(batches[targetIdx].mainSectorCode); setBatchWinToken(t => t + 1);` 并更新 ref。若 `batches.length === 0` 不修改批次 state。
4. **当前批腿 K 线收盘价与估值价补充加载**（算极值与缺价腿回退）：
   - 构建 `batchClosesState`：`{ key: string; closesByCode: Record<string, Record<string, number | null>>; lastClose: Record<string, number | null> }`。
   - `useEffect` 依赖 `[provider, activePlanId, curBatch?.id, batchLegCodesSig, effectiveViewMode]`（`batchLegCodesSig` 为去重排序后的腿 code 逗号串）：仅当 `effectiveViewMode === 'batch' && curBatch` 时启动 `cancelled = false`：
     - 对每个腿 `code` 优先复用 `klineMapRef.current['stock:' + code]`（若为 `KlinePayload` 直接转成 `{ [date]: close }`），未命中调 `provider.loadKline('stock', code)`（`Promise.all` 并发，失败项 catch 返回 `{}` 空对象不抛错）；
     - `lastClose`：优先用 `provider.loadDailyCloses(codes, curBatch.batchEndDate)` 的结果（非 null 者）合并，缺失 code 回退 `closesByCode[code]` 中最后一个 `<= batchEndDate` 的非空收盘价；`provider.loadDailyCloses` 若 reject 也 catch 回退到从 K 线 map 提取，绝不 throw；
     - `if (!cancelled)` 写入 `batchClosesState`（`key` 设为 `${activePlanId}|${curBatch.id}|${batchLegCodesSig}`）。cleanup 置 `cancelled = true`。
   - 派生 `stats` 与 `extremes`（`useMemo`）：
     - `entryFallback`：遍历 `curBatch.legs`，从 `closesMapCur.closesByCode[leg.code]` 中取 `<= leg.buyDate` 的最大日期键对应的收盘价填入 `entryFallback[leg.code]`（同批同 buyDate 无冲突）；
     - `stats = curBatch ? computeBatchReturns(curBatch, entryFallback, lastCloseMerged) : undefined`（`lastCloseMerged` 合并 `batchClosesState.lastClose` 与 `closesByCode` 截止日最近收盘价，**且当未平仓腿截止日收盘价未加载完成前 `legRetPct` 为 null 显示 `--`，不闪错误假数**——色块/鸟瞰中未平仓批收益在加载完成后补上）；
     - 传给下层色块/鸟瞰的 `returns` map：`{ [b.id]: computeBatchReturns(b, {}, lastCloseForMap) }` 用 `useMemo` 按 `batches` 与 `batchClosesState` 批量算出——**注意其他非当前批的已平仓批 `buyPrice/sellPrice` 齐全所以 `computeBatchReturns(b, {}, {})` 同步立即可算（`priced` 腿全有买卖价）**，不需要任何 K 线数据；只有未平仓批或缺价腿才用到 `lastClose`（非当前批未平仓腿若缺 `lastClose` 则 `batchRetPct` 暂为 null 显示 `--`，而它们的收益在 `maskFuture=true` 下被遮蔽矩阵隐藏，零泄露）。此设计保证所有已平仓批次色块与缩略柱首屏同步精确出数！
     - `extremes = curBatch && stats ? computeBatchExtremes(curBatch, stats, currentClosesByCode) : { maxGainPct: null, maxLossPct: null }`。
5. **基准区间收益与文案派生**：
   - `hs300RetPct`：用 `alignMarketField(market, 'hs300Close', dates)` 得数组 `hsClose`（可从现有 `timelineSeries` 内部把 `hsClose` 抽成外层 `const hs300Closes = useMemo(() => alignMarketField(market, 'hs300Close', dates), [market, dates])` 共用，`timelineSeries` 内引用它保持原逻辑等价）：取 `i0 = indexAtOrBefore(dates, curBatch.buyDate)`、`i1 = indexAtOrBefore(dates, curBatch.batchEndDate)`，两者收盘价均非 null 且 `>0` 时 `(c[i1]/c[i0] - 1)*100`，否则 `null`。
   - 主线板块 `sectorRetPct` 与 `sectorName`（第 3 张 KPI 卡，严格对齐 Spec「主线板块同期涨跌幅」）：主线代码取 `curBatch.mainSectorCode`，从 `klineMap['board:' + code]`（已由上面 `klineTargets` 预加载）取 `KlinePayload`，用 `indexAtOrBefore(payload.dates, curBatch.buyDate)` 与 `indexAtOrBefore(payload.dates, curBatch.batchEndDate)` 两处收盘价计算 `(c[i1]/c[i0] - 1) * 100`（未加载或非正返回 `null` 显示 `--`）；`sectorName` 取 `sectorUniverse` 中匹配名或 `payload.name` 或 code；`sectorScoreRank` 在有 `manifest.sectorScores` 且主线代码非 null 时用 `boardRanksForDate(manifest.sectorScores, curBatch.buyDate).get(code)` 拼 `第 ${rank} 名`（取不到传 `null`）。

6. **`initialWindow`、`intervalBands`、`trades` 组装**：
   - `FDate = dates[maskView.FIdx] ?? manifest.dataEndDate`。
   - `maxVisibleDate = computeBatchMaxVisibleDate({ maskFuture: batchMaskFuture, FDate, dataEndDate: manifest.dataEndDate, hidePostSell, focusLeg })`（注意个股图用上述 `maxVisibleDate`；板块图用 `computeBatchMaxVisibleDate` 传 `hidePostSell: false` 或同样值？板块不存在个股卖后概念，`hidePostSell` 作用于个股图，板块图上限用 `maskFuture ? FDate : dataEndDate`——统一都传 `maxVisibleDate` 在大多数情况一致，但勾 `hidePostSell` 切到「只看板块」时板块被个股腿截短不合适。**规定：个股图 `maxVisibleDate` 用完整公式，板块图 `maxVisibleDate` 只取 `batchMaskFuture ? FDate : manifest.dataEndDate`**，清晰合理）。
   - `winDates = curBatch ? computeBatchWindowDates(curBatch, dates, focusLeg, stockMaxVisibleDate, hidePostSell) : { startDate: FDate, endDate: FDate }`；`initialWindow = { startDate: winDates.startDate, endDate: winDates.endDate, token: `${batchWinToken}:${stockMaxVisibleDate}` }`（板块图 `initialWindow` token 用 `${batchWinToken}:${boardMaxVisibleDate}`，区间同样用 `winDates` 或按板块上限算，统一用 `computeBatchWindowDates` 分别传入各自 `maxVisibleDate` 计算）。
   - 个股图 `intervalBands`：`[{ startDate: curBatch.buyDate, endDate: curBatch.batchEndDate, kind:'batch', label:'本批' }, { startDate: focusLeg.buyDate, endDate: dates[focusLeg.legEndIdx] ?? curBatch.batchEndDate, kind:'leg' }]`，若 `focusLeg.sellDate != null && focusLeg.legEndIdx < curBatch.batchEndIdx` 追加 `{ startDate: dates[focusLeg.legEndIdx] ?? '', endDate: curBatch.batchEndDate, kind:'idle', label: curBatch.batchEndIdx - focusLeg.legEndIdx >= 2 ? '已离场' : undefined }`（`renderKline` 画时左端会按 rect 宽度自然衔接，测试只断言色带类型存在与区间起止 `data-start/data-end` 属性合理，不断言文字在窄段必出现）。板块图 `intervalBands` 只传 `batch` 色带。
   - 个股图 `trades`：`sanitizeTradesForMask(curBatch.legs.filter(l => l.code === batchFocusStock).map(l => l.trade), batchMaskFuture, FDate)`；`positions` 传 `EMPTY_POSITIONS`（模块常量空数组，避免行引用变化导致 memo 重算）；`curDate` 个股图与板块图都传 `FDate`；`maskFuture` prop 传 `batchMaskFuture`；`hideDayCursor` 传 `true`；`instanceKey` 分别 `'stock-batch'`、`'board-batch'`；`testId` 分别 `'stock-kline-card'`、`'board-kline-card'`；`kind` 分别 `'stock'`、`'board'`（`isBoard` 对应 `false`/`true`，`hasBoardScore` 板块图传 `Boolean(manifest.sectorScores)`）；`focused`/`onFocus`/`onBlur` 复用 `focusedTarget` 的 `'stock'`/`'board'` 分支（与按日相同写法）。
7. **外层工具栏与 `batchKlineBody`**：
   - 批次分支 `kline-view-bar`：当 `showBatchSectors` 时渲染三态按钮（`kv-stock/kv-sector/kv-both` 带 `data-on={effBatchKViewMode === ...}` 与原 className 风格一致，文案「只看个股/只看板块/双图同屏」，点击 `setBatchKViewMode(...)`）与 `effBatchKViewMode === 'both'` 时的 `kv-arr-side/kv-arr-vertical`（复用 `kArrange`/`setKArrange`，值为 `'side'/'vertical'`，文案同线上「左右并排」「上下排列」）。随后总是渲染批次专属控件：
     - antd `<Checkbox data-testid="batch-hide-post" checked={hidePostSell} onChange={(e) => setHidePostSell(e.target.checked)}>隐藏卖后走势</Checkbox>`（**注意 antd Checkbox 上放 `data-testid` 会落在 wrapper label 或 input 上**：为测试稳定，外层包 `<span data-testid="batch-hide-post">` 包住 `<Checkbox>`，测试用 `screen.getByTestId('batch-hide-post').querySelector('input')` 读 checked 与点击 label；Task 5 测试里统一定义小 helper `const hidePostCheckbox = () => screen.getByTestId('batch-hide-post').querySelector('input') as HTMLInputElement;` 读写，避免点 wrapper/input 不一致）；
     - `<button type="button" data-testid="batch-reset-window" className="br-seg" onClick={() => setBatchWinToken(t => t + 1)}>复位批次视野</button>`；
     - 参考行业按钮（`refSectorCode` 非空时显示）：`<button type="button" data-testid="btn-ref-sector" className={...} data-on={batchRefSectorOn} onClick={toggleBatchRefSector}>参考行业</button>`，点击切换按 Interfaces 约定（开启：`batchRefSectorOn=true`、`batchSectorView=refSectorCode`、`batchKViewMode='both'`；关闭：`batchRefSectorOn=false`、`batchSectorView=curBatch.mainSectorCode`、`batchKViewMode='stock'`）。
   - `batchKlineBody`：`effBatchKViewMode === 'stock'` 渲染个股卡；`'sector'` 渲染板块卡（若 `batchSectorView` 为 null 则渲染 `<Empty description="请选择板块查看板块 K 线" />`）；`'both'` 用 `display:'flex', flexDirection: kArrange === 'side' ? 'row' : 'column', gap: 10, width: '100%'` 并排两张卡（并排时给两张卡各自包一层 `style={{ flex: 1, minWidth: 0 }}` 的 div 与线上按日 `both` 分支一致）。**绝不渲染 `ref-kline-card`**。
8. **左栏 `FactorCard` 与整体 JSX 分流**：按「Interfaces」中 `effectiveViewMode` 分支将原 `TimelinePanel`、`MarketStrip`、`SelectionPanel`+`factorCard`、`kline-view-bar`+`klineBody` 原封保留在 `'date'` 分支；批次分支按第 5–7 步渲染。`BatchTimelinePanel` 传 props：
   - `dates`、`batches`、`maskView`、`returns`（所有批次 `BatchReturnStats` 的 map）、`selectedBatchIdx={safeBatchIdx}`、`selectedLegIndex={safeBatchLegIdx}`、
   - `onSelectTarget={(bi, li, isLegClick) => selectBatchTarget(bi, li, isLegClick ? 'leg' : 'batch')}`、
   - `onCalendarMiss={(dayIdx) => setBatchHint(\`${dates[dayIdx] ?? ''} 不在任何批次持有区间内\`)}`、
   - `maskFuture={batchMaskFuture}`、`onMaskFutureChange={setBatchMaskFuture}`、`expanded={expanded}`、`onExpandedChange={setExpanded}`、`hint={batchHint}`。
   - `TradesDrawer` 传 `onJumpToTrade={onJumpToTrade}` 与 `onJumpTradeDetail={onJumpTradeDetailHandler}`；`onJumpTradeDetailHandler` 严格按 Spec §9.2 分流（`effectiveViewMode === 'date'` 调原 `onJumpToTrade`；批次模式下按 `kind` 定位批次与腿、关抽屉 `setActiveModal(null)`，「看买点/看卖点」强制 `setBatchKViewMode('stock')` 并聚焦对应腿，`event` 优先 `exact` 其次 `covering` 选中首候选不强制改 `kViewMode`）。
9. **全局键盘 effect**：保留 `T` 键共用；`ArrowLeft/Right` 按 `effectiveViewMode` 分流（批次调 `selectBatchTarget(clampBatchIdx, 0, 'batch')` 不改 `dayIdx`；按日原代码不变）；新增 `ArrowUp/Down`（仅 `effectiveViewMode === 'batch'` 且 `curBatch` 时 `e.preventDefault()` 并循环调 `handleSelectBatchLeg`）；保持原有 `overlayCount > 0` 与输入框聚焦忽略前置判断不动。

- [ ] **Step 6: 运行 Vitest 新测试与全量回归**

Run: `pnpm exec vitest run tests/batchApp.test.tsx tests/app.test.tsx tests/batchModel.test.ts tests/klineBatchWindow.test.ts tests/klineChartBatch.test.tsx tests/batchTimeline.test.tsx tests/batchSidebarSummary.test.tsx tests/klineChart.test.tsx tests/viewState.test.ts && pnpm typecheck`
Expected: 全部 PASS（尤其旧 `app.test.tsx` 未改任何断言全过），`tsc` exit 0。

- [ ] **Step 7: 检查点（不执行 git 写操作）**

Run: `git status --short && git diff --stat tests/app.test.tsx`
Expected: `tests/app.test.tsx` diff 仅显示 `beforeEach` 中新增的 1 行（及必要的缩进上下文），无任何断言改动；其余只改本任务白名单文件，无 git 提交。

---

### Task 6: E2E 公共准备预置按日偏好与新增批次模式 E2E

**Files:**
- Modify: `e2e/e2eEnv.ts`（`openReportPage` L158–170）
- Modify: `e2e/lifecycle.spec.ts`（仅 L40 `page.goto(url)` 前插入准备 `addInitScript`，不改后续断言）
- Modify: `e2e/offlineAndModals.spec.ts`（仅 L373 `fp.goto(...)` 前与 L505 `lp.goto(...)` 前插入准备 `addInitScript`）
- Modify: `tests/offlineFileUrl.test.ts`（仅 L147 与 L280 `page.goto(...)` 前插入准备 `addInitScript`；若测试内多次对同一 page `goto` 则确保每次 `goto` 前都调或首次调一次即可——`addInitScript` 对同 page 后续所有导航自动生效，在每次 page 创建后首次 `goto` 前调一次即可；先读该文件上下文按实际 page 创建处放置）
- Test: `e2e/batchMode.spec.ts`（新建）

**Interfaces:**
- Consumes: 线上 `e2eEnv.ts` 的 `ensureFixtures()`（返回 `fx.runs.twoLayer.runId`、`fx.runs.stockOnly.runId`、`fx.runs.sectorOnly.runId`、`fx.runs.navOnly.runId`）、`openReportPage`、`waitForKlineRendered`、`serverBaseUrl`；`runCliSync` 构建离线包的方法参照 `e2e/offlineAndModals.spec.ts` L330–375 现有离线构建辅助代码（实现前读该段复用其离线打包方式与隔离目录）。
- Produces: 新 E2E 文件含 Spec §10.2 的 7 组场景用例，全部真实 Chrome 运行通过。

**统一预置片段（`PRESET_DAY_MODE_SCRIPT` 在 `e2e/e2eEnv.ts` 导出为字符串；`e2e/` 文件 import 后对 page 首次 `goto` 前调用 `page.addInitScript(PRESET_DAY_MODE_SCRIPT)`；脚本仅在 key 不存在时写 `'date'` 并 try/catch 容错）：**

```ts
const PRESET_DAY_MODE_SCRIPT = `try { if (!window.localStorage.getItem('br:viewMode:v1')) window.localStorage.setItem('br:viewMode:v1', 'date'); } catch {}`;
// 使用：await page.addInitScript(PRESET_DAY_MODE_SCRIPT); （传字符串形式的 init script，Playwright 支持）
```

`openReportPage` 内增加可选第 3 参 `opts?: { viewMode?: 'batch' | 'date' }`：默认 `'date'` 时注入上述预置脚本；显式传 `{ viewMode: 'batch' }` 时改为注入 `localStorage.setItem('br:viewMode:v1', 'batch')`（每次导航强制 `'batch'`），且等待的 selector 与末尾断言按模式区分：
- 默认 `'date'`：保持现有等待 selector 与 `timeline-date` 断言**完全不变**（旧调用 0 差异）；
- `{ viewMode: 'batch' }`：等待 `[data-testid="batch-summary-bar"]` 可见，且等待 `[data-testid="batch-timeline-panel"], [data-testid="batch-timeline-compact"]` 至少一个挂载（不做 `timeline-date` 断言）。

- [ ] **Step 1: 先改测试准备代码并跑旧 E2E 确认零回归（在 App 已默认批次的前提下验证预置生效）**

插入预置的具体位置（全部只加 `addInitScript` 准备行，不动任何断言行）：
- `e2e/e2eEnv.ts`：`openReportPage` 内按上面 `opts` 逻辑注入脚本。
- `e2e/lifecycle.spec.ts`：原 L40 `await page.goto(url);` 前一行加 `await page.addInitScript(PRESET_DAY_MODE_SCRIPT);`（并从 `./e2eEnv` 同步 import）。
- `e2e/offlineAndModals.spec.ts`：原 L373 `fp.goto(...)` 前加 `await fp.addInitScript(PRESET_DAY_MODE_SCRIPT);`、原 L505 `lp.goto(...)` 前加 `await lp.addInitScript(PRESET_DAY_MODE_SCRIPT);`（从 `./e2eEnv` import）。
- `tests/offlineFileUrl.test.ts`：文件内本地定义 `const PRESET_DAY_MODE_SCRIPT = "try { if (!window.localStorage.getItem('br:viewMode:v1')) window.localStorage.setItem('br:viewMode:v1', 'date'); } catch {}";`（不能 import `e2e/e2eEnv`，因其顶层依赖 `@playwright/test`）；L147 `page.goto` 前加 `await page.addInitScript(PRESET_DAY_MODE_SCRIPT);`；若 L280 使用新 page 实例也在它前面加一行，同一 page 实例复用则已被首次注入自动覆盖。
Run: `pnpm build && pnpm exec playwright test e2e/timelineAndBlind.spec.ts e2e/lifecycle.spec.ts`
Expected: 这些旧按日 E2E 全部 PASS（即使 App 已默认批次，预置 `'date'` 使它们仍跑按日视图；`globalSetup` 会自动 `pnpm build` 一次，单独命令前手动 `pnpm build` 是为同批跑 `tests/offlineFileUrl.test.ts` 时 dist 最新）。再跑 `pnpm exec vitest run tests/offlineFileUrl.test.ts` 确认 0 失败（若该文件原有慢测试耗时长属正常）。

- [ ] **Step 2: 写批次模式 E2E `e2e/batchMode.spec.ts`（此时先跑新用例看真实交互断言细节）**

新建 `e2e/batchMode.spec.ts`：顶部 `import { test, expect } from '@playwright/test'`、`import fs from 'node:fs'`、`import os from 'node:os'`、`import path from 'node:path'`、`import { pathToFileURL } from 'node:url'`、`import { ensureFixtures, openReportPage, setMaskFuture, runCliSync } from './e2eEnv'`。离线构建在测试体内用以下精确代码：
```ts
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'br-batch-e2e-'));
const outDir = path.join(tmp, 'offline');
const out = runCliSync(['build', fx.runs.twoLayer.runDir, '--out', outDir, '--json'], process.env, 120_000);
const info = JSON.parse(out.trim()) as { indexHtmlPath: string };
// 用 browser.newContext({ viewport: { width: 1440, height: 900 } }) 新开独立 page 打开 pathToFileURL(info.indexHtmlPath).href
```
包含以下 7 个 `test(...)`（对应 Spec §10.2 的 1–7）：

1. `默认进入批次模式且1440x900首屏可见批次时间轴`:
   - `await page.setViewportSize({ width: 1440, height: 900 })`；`openReportPage(page, fx.runs.twoLayer.runId, { viewMode: 'batch' })`；断言 `batch-summary-bar` 与 `batch-timeline-panel` 可见，`timeline-date` 数量为 `0`（不存在按日游标输入）；`batch-timeline-panel` 的 `boundingBox()` 满足 `box.y >= 0 && box.y + box.height <= 900`（**在时间轴面板位于顶栏下方吸顶区的情况下该断言自然满足**；同时校验下方 `stock-kline-card` 已可见）。
2. `切批次联动K线区间与键盘且无自动播放`:
   - 记录初始 `batch-timeline-pos` 与 `batch-kpi-ret`；点击 `batch-next` → `batch-timeline-pos` 文本变化、左栏 `batch-legs-title` 或腿卡变化；按 `ArrowLeft` 回到初始批次位置；按 `ArrowRight` 前进到第 2 批。
   - 在 `stock-kline-card` 上手动点击卡内 `kline-zoom-in` 改变 `data-span`（记录新 `span`），再手动左键拖拽 K 线改变 `data-shift`（记录新 `shift`），触发普通 DOM 交互（如鼠标悬停/移开）后再等 250ms：断言 `data-span` 仍保持缩放后的值（不弹回）；再点 `batch-next` 切下一批（或 `batch-prev` 切上一批）断言批次位置变化且 K 线窗口重置到新批次默认跨度；按 `Space` 后再等 1.5s 断言 `batch-timeline-pos` 完全未变（无自动播放）。
3. `K线缩放与全方向滑动及未聚焦滚轮不拦截`:
   - 聚焦 `stock-kline-card`（点击卡片）断言 `data-focused="true"`；
   - 在 `.kline-main-box` 中心 `page.mouse.wheel(0, 120)` 断言 `data-ypan` 变化（纵向滑动）；`page.keyboard.down('Control'); await page.mouse.wheel(0, 120); await page.keyboard.up('Control');` 断言 `data-span` 变化；
   - 左键二维拖拽：`mouse.move` → `mouse.down` → `mouse.move(+dx, +dy)` → `mouse.up` 断言 `data-shift` 与 `data-ypan` 改变；按 `Escape` 断言 `data-focused="false"`；
   - 未聚焦普通滚轮不拦截：退出聚焦后记录 `data-ypan` 与 `data-span`，在 K 线上 `mouse.wheel(0, 200)` 与按住 Control `wheel` 均断言两个值不变。
4. `原指标副图指标库参数复权与板块切换完整保留`:
   - 在 `stock-kline-card` 内点击 `chip-price-qfq` → `data-on="true"`（前复权卡内开关可用）；再点回 `chip-price-raw`。
   - 点击卡内 `btn-add-sub` 打开指标库弹窗：`const lib = page.getByTestId('indicator-lib-modal'); await expect(lib).toBeVisible(); await expect(lib).not.toContainText('因子');` 执行 `await page.getByTestId('lib-item-kdj').click();` 后 `await page.locator('.ant-modal-close').first().click();` 关闭弹窗；断言 `stock-kline-card` 内 `pin-sub-kdj` 文本为 `●`（`viewSubs` 单显为 kdj）；再点击卡内 `pin-sub-macd` → 断言 `pin-sub-kdj` 与 `pin-sub-macd` 文本都为 `●`（两个副图同屏并存，总副图数 `<= 3`）。
   - 板块切换：点击 `batch-sector-chip[data-code="881101"]`（`twoLayer` 夹具 legs 含 `sectorCode:'881101'`，chips 必含此代码）→ 从默认 `stock` 切到 `kv-sector` 显示 `board-kline-card`；点击第一个 `batch-leg-card` → 切回 `kv-stock` 显示 `stock-kline-card`；点击 `kv-both` → `stock-kline-card` 与 `board-kline-card` 同时可见且 `ref-kline-card` 数量为 `0`；双图下再点一次该 chip → `board-kline-card` 仍可见且 `kv-both` 的 `data-on` 仍为 `'true'`。
5. `盲测遮罩默认关闭手动开启后上下层与K线严格截断`（自包含 DOM 断言）:
   - 进入 `twoLayer` 批次模式（`viewMode:'batch'`），点 `batch-prev` 到第 1 批（断言 `batch-next` 未 disabled，即后面确有批次）。先用 `setMaskFuture(page, false)` 确保遮罩关闭（默认即为 false），记录未遮罩默认窗口下 K 线最大可见日期 `dUnmasked`（`const maxDate = async (card) => (await card.locator('rect.candle-up, rect.candle-down').evaluateAll(els => els.map(e => e.getAttribute('data-date') || '').filter(Boolean).sort())).pop() || '';`）。
   - 用 `setMaskFuture(page, true)` 勾选遮罩后：
     - 当前选中色块 `.batch-blk[data-selected="true"]` 内收益可读，且 `batch-kpi-ret` 文本非 `--`；
     - 遍历 `.batch-blk` 中 `textContent` 含「未揭示」的元素：每个元素内 `[data-leg]` 数量为 `0` 且 `textContent` 不含 `%`；
     - `.batch-mini-bar[data-tone="neutral"]` 数量 `> 0`，且其 `height` 属性值集合大小为 `1`；
     - 当前聚焦个股 `stock-kline-card` 的最大日期 `dMasked` 满足 `dMasked < dUnmasked`；连点 5 次卡内 `kline-pan-right` 后最大日期仍等于 `dMasked`（拉不出去）；
     - 用 `setMaskFuture(page, false)` 取消勾选后，`.batch-mini-bar[data-tone="real"]` 恢复出现。

6. `离线包file直开批次模式完整可用`:
   - 用上面给定代码块构建离线包并用 `browser.newContext({ viewport: { width: 1440, height: 900 } })` 新开独立 context 的 page 打开 `pathToFileURL(info.indexHtmlPath).href`（**不注入任何预置脚本**，直接验证离线包默认就是批次模式，无需停共享 daemon 因为 `file://` 不连它）；
   - 收集 `pageerror` 数组与 `page.on('requestfailed')` 数组；
   - 断言默认出现 `batch-summary-bar` 与 `batch-timeline-panel`，点 `batch-next` 切批正常，K 线 `stock-kline-card` 蜡烛数 `> 0`；
   - 勾选「遮罩未来走势」后无报错，取消勾选；断言 `pageErrors.length === 0` 且 `failedRequests.length === 0`（`file://` 下 `<script src="data/...">` 本地文件读取成功不会触发 `requestfailed`）。
7. `层级自适应与兜底模式`（夹具口径已核实 `examples/generate_fixtures.py`）:
   - `stockOnly`（`stock_only_trades.csv` 列含 `ind_code`，规范化后 legs 带 `sectorCode` 但 `layers.sector` 为假）：`openReportPage(page, fx.runs.stockOnly.runId, { viewMode: 'batch' })` → 断言 `batch-summary-bar` 与 `stock-kline-card` 可见；因存在 `leg.sectorCode` 板块来源 `kv-sector` 存在，点击一个 `batch-sector-chip` 能切出 `board-kline-card`（验证「`layerSector=false` 但有 `sectorCode`」可看板块对照；完全无 `sectorCode` 降级已由 Task 5 Vitest 覆盖）。
   - `sectorOnly`（`normalize.ts` 已将 `881xxx` 交易 `type` 归为 `'board'`）与 `navOnly`（纯净值无个股交易）：分别调用 `openReportPage(page, runId, { viewMode: 'batch' })`（已预置偏好 `'batch'`）→ 断言自动回落按日模式：`timeline-date` 可见、`batch-summary-bar` 数量为 `0`、`view-mode-switch` 数量为 `0`。

- [ ] **Step 3: 运行全部 E2E 与受影响离线 Vitest**

Run: `pnpm test:e2e`（`globalSetup` 自动 `pnpm build`）以及 `pnpm exec vitest run tests/offlineFileUrl.test.ts tests/offlineBuild.test.ts`
Expected: 全部 E2E（旧 12 条 + 新 7 条）通过，离线 Vitest 通过；跑后 `ps` 检查无残留 daemon/Chrome 测试进程。

- [ ] **Step 4: 检查点（不执行 git 写操作）**

Run: `git status --short && git diff --stat e2e/ tests/offlineFileUrl.test.ts`
Expected: E2E 旧文件 diff 仅为 `addInitScript` 准备代码行与 `openReportPage` 可选参数扩展，无断言行改动；无 git 提交。

---

### Task 7: README 交互说明更新与全量验证收口

**Files:**
- Modify: `README.md`（仅 `## 6. 盲测与遮罩说明` 与 `## 7. 页面操作指南` 两节；**不碰** `## 3.` 内嵌 Python helper 代码块、安装命令、CLI 参数表与其它章节）
- Test: 无新增测试文件，执行全量验证命令

**Interfaces:**
- Consumes: Task 1–6 已落地的真实交互行为（文案必须与实现完全一致）。
- Produces: README 中关于「按批次复盘 / 按日期浏览」的用户文档与全量绿测试证据。

- [ ] **Step 1: 定位并精准更新 README 页面交互章节**

先读 `## 6. 盲测与遮罩说明` 与 `## 7. 页面操作指南` 两节原文（约 L690 与 L726），再新增或改写「按批次复盘（默认）与按日期浏览」小节，覆盖以下准确事实（简洁清晰、不夸大）：
- 顶栏 `[按批次复盘 | 按日期浏览]` 切换（有 ≥1 个个股交易批次时显示，选择记忆在浏览器 `localStorage`）；
- 批次 = 同一建仓日 `buyDate` 买进的一批个股交易；按 `buyDate` 归组；批次模式无自动播放，用 `上一批/下一批`、键盘 `←` `→` 切批、`↑` `↓` 批内换股；
- 底部（顶栏下方吸顶区）批次时间轴：上层批次块与个股子条（点块选批、点子条选批并聚焦该股）、支持按住左右拖/触控板横滑/滚动条/按钮滑动与 `缩窄/加宽`，下层批次盈亏鸟瞰与联动视窗框；点日历标尺定位批次不进单日模式；
- K 线完整保留卡内复权、MA/EMA/BOLL、副图指标库与 `⚙` 参数；左键按住上下左右拖拽平移随时可用；滚轮须先点击聚焦（未聚焦滚网页）：`Ctrl/⌘+滚轮` 缩放、左右滚横移、上下滚纵移，`Esc` 退聚焦；
- 盲测「遮罩未来走势」：批次模式默认关闭、按日期浏览模式默认开启（两者独立）；批次模式遮罩开启时以当前批结束日为观察线，当前批完整可见，观察线之后才结束的批次遮蔽收益与卖出跨度、之后才建仓的批次连持仓名单一起遮蔽；「隐藏卖后走势」独立勾选；
- 纯板块、纯净值等无个股交易批次的策略自动使用按日期视图。

Run 校验内嵌 helper 未受影响：`python3 -B -c "import pathlib,re; r=pathlib.Path('README.md').read_text(); h=pathlib.Path('python/replay_helper.py').read_text(); assert h.strip() in r, 'README helper block changed!'; print('helper block identical')"`
Expected: 输出 `helper block identical`。

- [ ] **Step 2: 全量类型检查与构建**

Run: `pnpm typecheck && pnpm build`
Expected: `tsc --noEmit` 0 错误；`tsup` 与 `scripts/build-web.mjs` 构建成功生成 `dist/` 与 `dist/web`（IIFE 内联包含新批次代码）。

- [ ] **Step 3: 全量 Vitest 与全量 Playwright**

Run: `pnpm test`
Expected: 全部测试文件与用例通过（0 failed；允许原有 Node SQLite ExperimentalWarning 与业务 warning 日志）。

Run: `pnpm test:e2e`
Expected: 全部 Playwright 用例通过（12 条原有 + 7 条新增 = 19 条，若原有数量因适配保持 12 不变则总计 19 passed）。

- [ ] **Step 4: 外部边界与残留进程核验**

Run:
```bash
ps aux | grep -E "back-render|daemon-child|Google Chrome.*playwright" | grep -v grep || true
find /Users/admin/WorkSpace/quant-trading -mmin -120 -not -path "*/.git/*" -type f | head
git status --short
```
Expected:
- 无 `dist/cli.js --daemon-child` 残留进程（若有本项目测试拉起的隔离 daemon 残留，用对应测试隔离 `BACK_RENDER_HOME` 执行 `node bin/back-render.mjs stop` 清理；不可乱杀用户其他进程）；
- `quant-trading` 最近 120 分钟文件改动输出为空；
- `git status --short` 只包含本计划白名单修改与新增文件，**未执行任何 `git commit` / `git push`**，产物 `dist/` 与 `.superpowers/` 均被 gitignore 忽略。
