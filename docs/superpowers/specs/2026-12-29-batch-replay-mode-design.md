# 按调仓批次复盘模式（Batch Replay Mode）设计文档

- 日期：2026-12-29
- 状态：**已获主人批准（2026-12-29）**（布局已由主人确认「暂时先这样」；builder check 已完成并全部落实；第 12 节 3 个偏好问题已于 2026-12-29 按主控推荐项获主人确认）
- 前置设计：`docs/superpowers/specs/2026-12-28-back-render-cli-design.md`（下称「原 Spec」）
- 关系：本文档是原 Spec 的**前端主复盘视图增量改造**。未在本文档修改的规范（CLI 参数、数据规范化、盲测 `dataEndDate` 硬截断与跨期 7 字段清洗、驱动连接池、daemon 生命周期、离线目录与 IIFE 打包、`klineIndex` 懒加载、17 项指标白名单口径等）**全部保持不变**。

---

## 1. 意图与背景（为什么改）

当前线上版本的主复盘状态只有一个全局游标 `dayIdx`（第几个交易日）：

- 用户点击主时间轴任何位置、按左右方向键、播放，改变的都是「哪一天」；
- 整页所有组件（单日市场条、左栏持仓、K 线游标与截断）都围绕「那一天」组织；
- 一笔「周一买、周五卖」的交易被切成 5 张互不相干的单日快照，看不出这笔交易从建仓到离场的完整过程（例如周三盘中最高浮盈 `+18%` 没止盈、周五只落袋 `+8%`），也看不出同一批调仓资金的整体结果。

主人明确的新诉求：

1. **弱化天数切换，以「交易」为主**：点击时间轴不再让页面只显示「这一天的情况」。
2. **「一笔交易」的业务口径 = 同一天调仓买进的那一批（一手牌）**：不是把同天买入的每只票完全孤立地当成无关序号排列，也不是把账户整体净值当成主角，而是看**这一次调仓建立的组合**整体如何、批内各票各自怎么买卖与贡献。
3. **主时间轴采用「交易/批次区间铺在浅色日历底尺上」的形态（原型中的改法 A）**，并支持左右滑动浏览更多批次。
4. **原 K 线、指标副图、指标库、参数、板块可选与显隐三态必须完整保留**；不需要独立的「整批资金曲线」大图。
5. **整体视图布局以 v3.1 原型为准**（主人原话：「视图布局暂时先这样了」）。

## 2. 目标 / 非目标 / 反目标

### 目标

- 默认主复盘单位从「一个交易日」变为「一个调仓批次（同一建仓日的一组交易）」。
- 选中一个批次后，整页围绕「这一批」组织：顶部批次总账、左栏本批明细与板块选择、右侧完整的原 K 线与指标副图（框出批次与个股持有区间）、底部可左右滑动的批次时间轴。
- K 线支持放大、缩小、平移，原滚轮手势与 `Esc` 退出聚焦完全保留。
- 盲测安全（`dataEndDate` 硬截断 + 遮罩未来走势）在批次模式下不降级、不泄露未来批次盈亏形态。
- 不改动 run 目录文件格式、`manifest.json` 版本（仍为 `schemaVersion: 1`）、后端 API、离线包文件格式。批次数据**纯前端从已加载的规范化数据派生**，在线与离线表现完全一致。

### 非目标（本期不做）

- 不改 Python helper、不改 CSV/JSON 输入格式、不改 `colMap` 与字段别名。
- 不改 `trades` 白名单字段、不改跨期 7 字段清洗规则。
- 不做「按仓位金额精确还原账户资金利用率曲线」的独立资金曲线大图（主人明确砍掉）。
- 不做批次之间的拖拽合并/拆分编辑，不做跨日期手动归并建仓批次（只按确定规则自动分组）。
- 不重写 K 线指标计算或滚轮手势引擎。

### 反目标（明确防止做歪）

- 不得为了突出批次而删掉或弱化原 K 线副图、17 项指标库、参数弹窗、板块 K 线三态显隐。
- 不得在批次模式下点击日历标尺就回到「只显示某一天」的默认视图。
- 不得新增第二根 Y 轴；每个主图/副图各自独立 Y 轴。
- 不得把「机器学习/策略自报因子」混进 K 线指标库弹窗，指标库弹窗文案不得出现「因子」二字。

## 3. 已确认的决定（主人拍板或现场确认过的）

以下条目均来自主人本次讨论中的明确回复：

1. **单位与弱化天数**：弱化天数的切换，以交易为主；点击不应只给出「这一天的情况」。
2. **批的定义**：同一批多只股票的关系是「同一天调仓的当初一批」（同一天调仓买进的那一批算一手牌）。
3. **时间轴方向**：认可改法 A 的方向（批次/交易区间带铺在日历底尺上），并明确追问要求「批次时间轴可以左右滑动」。
4. **保留 K 线与板块**：原 K 线、指标副图需要保留，包括板块的可选（如有）。
5. **去掉整批资金曲线大图**：主人质疑后决定砍掉独立的「整批资金曲线」面板。
6. **v3.1 布局定稿**：「视图布局暂时先这样了」，即第 5 节描述的布局与组件排布。
7. **K 线缩放**：K 线应可放大缩小（原 `KlineChart` 既有缩放/平移/聚焦滚轮手势完整保留）。
8. **K 线全方向滑动**：主人补充「k 线应该也要支持所有滑动」。经核对线上源码，线上 `KlineChart.tsx`（L497–537）在聚焦态下已支持 `Ctrl/⌘+滚轮` 锚点缩放、横向 `deltaX`（或 `Shift+滚轮`）平移 `shift`、纵向 `deltaY` 平移 `yPan`；线上尚无「按住鼠标左键在 K 线上上下左右拖拽平移」。本期确定新增左键二维拖拽平移；普通滚轮经主人确认保持线上「须先聚焦」规则。
9. **批次模式去掉「播放」**：主人提出「『播放』这个功能有意义吗, 逻辑复杂的话可以去掉」，主控分析后认同并移除批次模式的播放（原按日期浏览模式播放保留）。
10. **批次偏好三选（2026-12-29「按你推荐的来吧」确认全部推荐项）**：① 顶栏保留 `[按批次复盘 | 按日期浏览]` 切换按钮，默认批次模式并记忆；② 批次模式「遮罩未来走势」默认关闭（与按日模式各自独立 state）；③ K 线普通滚轮保持先聚焦才接管（未聚焦滚网页），左键二维拖拽随时可用。

## 4. 数据口径与派生规则（纯前端计算）

### 4.1 数据来源（不改后端与存储）

在方案 `plan` 维度下，规范化数据已包含（现有类型见 `src/shared/types.ts` 与方案 JSON 分片）：

- `daily`：按交易日升序的 `date`、`equity`、`nav`、`benchmarks` 等；主时间轴交易日序列 `datesAxis` 为当前方案 `daily` 的日期数组（与现有 App 的 `dates` 一致）。
- `trades`：`Trade[]`，字段含 `id?`、`type?: 'stock' | 'board'`、`code`、`name?`、`buyDate`、`sellDate?`（可能为 `null`）、`buyPrice?`、`sellPrice?`、`shares?`、`pnlNet?`、`retNet?`、`divCash?`、`holdDays?`、`exitReason?`、`sectorCode?`、`sectorName?`。
- `sectorScores`（可选）：`{ dates, codes, values }`；`sectorUniverse`（可选）：`{ code, name }[]`。
- 行情 K 线：通过现有 `DataProvider.getKline(kind, code)` 或组件已使用的 K 线缓存机制获取（`KlinePayload` 含 `dates`、`bars` 紧凑非空序列及 `preclose` 等）。

### 4.2 哪些交易进入「个股调仓批次」

- 纳入对象：`trades` 中排除板块交易后 `buyDate` 非空且落在 `datesAxis` 范围内（含 `buyDate <= dataEndDate`）的个股交易记录。板块交易的精确判定（与 `src/normalize/normalize.ts` L682 与 `isBoardCode` 一致）：`t.type === 'board'`，或 `t.type == null` 且 `isBoardCode(t.code)` 为 `true`（`isBoardCode` 正则 `/^(881|885)\d{3}$/`，来自 `src/shared/dateCode.ts`）；显式 `type === 'stock'` 优先信任类型。被排除的板块买卖记录不混入个股批次（纯板块策略走第 8 节降级规则）。
- **分组键**：默认按 `buyDate`（归一化后的 `'YYYY-MM-DD'` 字符串）分组；同一 `buyDate` 的全部交易构成一个批次的 `legs`。
  - 保留 `trades` 原始顺序作为批内 `legs` 的稳定顺序（数组下标即 `legIndex`）。
  - 批次按 `buyDate` 在 `datesAxis` 中的下标 `buyIdx` 升序排列；`buyIdx` 相同只会有一个批次。
  - 批次编号 `no` 从 `1` 开始连续编号（`第 1 批 … 第 N 批`），在选中方案变化后按新方案重新生成。
- **批次区间**：
  - `buyIdx` = `buyDate` 在 `datesAxis` 中的下标（使用现有 `indexAtOrBefore` 或精确匹配；`buyDate` 非交易日时取 `indexAtOrBefore`，但通常规范化后 `buyDate` 为交易日）。
  - 每条 leg 的结束下标 `legEndIdx`：`sellDate` 非空时取 `sellDate` 在 `datesAxis` 中 `indexAtOrBefore` 的下标（不早于 `buyIdx`）；`sellDate` 为 `null`（未平仓）时取 `dataEndIdx = datesAxis.length - 1`。
  - 批次结束下标 `batchEndIdx` = 批内所有 leg 的 `legEndIdx` 最大值（即本批最后一只票离场的日期；若全部未平仓则为 `dataEndIdx`）。
  - 批次是否含未平仓 `isOpen` = 是否存在 `sellDate == null` 的 leg。

### 4.3 批次整体收益率与逐日净值（用于极值与贡献，不画曲线大图）

计算只用**收盘价与成交价**（能直接从 K 线 `bars` 或 `closes` 获取时本地算；组件批量加载本批个股 K 线以取每日收盘价，缺失时再回退到 `Trade` 字段）：

- **成交价基准与单腿收益（统一走价格比率，避免 `retNet` 单位歧义）**：
  - 重要核查结论：`Trade.retNet` 在 `src/normalize/normalize.ts` 中按 `toNum(m.retNet)` 原样保留输入数值，类型层与线上前端均未约定它是百分数（如 `8.0`）还是小数（如 `0.08`），且线上 `src/web/` 当前未消费该字段。**因此批次派生一律不直接消费 `retNet`**，统一用价格比值计算收益率（单位恒为 `%`，无 100 倍歧义）：
    - 买入基准价 `entryPrice`：优先 `leg.buyPrice`（非 null 且 > 0），缺失时回退买入日 `close[buyIdx]`（再缺失回退该 bar `open`），均不可得则该腿标记为「价格缺失」、不计入收益加权并在 UI 提示（不抛错白屏）。
    - 退出价 `exitPrice`：当 `sellDate != null` 且 `sellPrice` 非 null 时取 `leg.sellPrice`（若 `sellPrice` 缺失回退卖出日收盘价）；当 `sellDate == null`（未平仓）或 `sellPrice` 缺失到连收盘价也没有时，取 `dataEndDate`（或 `min(sellDate, dataEndIdx)`）对应的最近非空收盘价作为估值价 `lastClose`。
    - 单腿收益率 `legRetPct = (exitOrLastPrice / entryPrice - 1) * 100`（未平仓与已平仓统一公式，只是 `sellDate == null` 时 `exitOrLastPrice` 取截止日最近收盘价，并在 UI 标「浮（未实现）」）。若策略传入的 `buyPrice/sellPrice` 已含费则自然为含费口径，否则为成交价价差口径，UI 小字统一注明「按买卖成交价计算」。
    - 另做防御性忽略：`sellDate` 为空的腿**绝不读取** `sellPrice`、`pnlNet`、`retNet`、`divCash`、`holdDays`、`exitReason`（跨期未平仓红线，即使离线/在线文件残留非空值也直接忽略）。
- **权重 `w_i` 与贡献加总**：
  - 权重规则（默认代定，见第 11 节）：仅当批内**全部可计价腿**都有有效 `shares > 0` 且 `entryPrice > 0` 时，用建仓成交额 `amount_i = shares_i * entryPrice_i` 占比归一化作为 `w_i`；否则统一等权 `w_i = 1 / N`（N 为批内腿数；若存在「价格缺失」腿，等权分母只算可计价腿数并注明）。界面小字明确标注当前用的是「按建仓金额加权」还是「等权」，不把等权说成精确资金加权。
  - 每腿贡献百分点 `contribPctPoints[i] = w_i * legRetPct[i]`，批次整体收益率 `batchRetPct = Σ contribPctPoints[i]`（严格由同一批 legRetPct 加总，不存在两套口径对不上的小数矛盾）。大字 KPI 显示 1 位小数（`+2.8%`），贡献条显示 2 位小数（`+4.00%`），合计行用 2 位小数或显示 1 位小数均可但需与求和自洽（显示舍入允许末尾 `±0.01%` 差异）。
- **用于「区间极值」的逐日组合净值 `bnav[j]`**（`j = 0 .. (batchEndIdx - buyIdx)`，对应交易日 `d = buyIdx + j`）：
  - 每腿当日份额净值因子 `f_i(d)`：
    - 若该 leg 已卖出（`sellDate != null`）且 `d >= sellIdx`：锁定为卖出所得比例 `sellFactor_i = exitOrLastPrice / entryPrice`（即卖出后份额转为现金躺平，不再随股价涨跌）；
    - 否则：`f_i(d) = close_i(d) / entryPrice`（若当日停牌无 bar，`close_i(d)` 取该股在 `d` 当日或之前最近一个非空收盘价，即前向填充）。
  - `bnav[j] = Σ w_i * f_i(d)`；`maxGainPct = (max_j bnav[j] - 1) * 100`，`maxLossPct = (min_j bnav[j] - 1) * 100`（单位 `%`）。
- **同期市场对照**：
  - 沪深300 区间涨跌幅：优先复用现有沪深300 K 线（`indices` 中 `sh.000300` 或现有 `benchmarks` 里的沪深300 序列，优先与线上一致的沪深300 K 线收盘价）在 `buyIdx` 到 `batchEndIdx` 的区间涨跌幅 `(c[end]/c[buy] - 1)*100`；若 K 线尚未加载完成则显示 `--`，加载后补上，不闪假数字。
  - 主线板块同期涨跌幅：当主线板块存在且有板块 K 线时，取主线板块指数在 `[buyIdx, batchEndIdx]` 的区间涨跌幅；无板块数据时该格显示「无板块」或隐藏该卡（布局由 CSS grid 自适应或留「--」）。

### 4.4 主线板块与「板块选择（如有）」数据

- 当前批次的**主线板块 `mainSectorCode`**（我的代定默认规则，优先级从高到低）：
  1. 批内 `leg.sectorCode` 非空的股票中，出现次数最多的 `sectorCode`（票数并列时取在 `sectorScores` 当日分数最高或批内出现顺序最靠前者）；
  2. 若批内 legs 均无 `sectorCode` 但当前建仓日 `sectorScores` 有数据：取建仓日 `sectorScores` 排名第 1 的板块代码；
  3. 都没有则为 `null`（视为该批无主线板块）。
- 「板块选择（如有）」列表展示哪些板块：
  - 若当前方案存在板块信息（`layers.sector` 为真，或 `sectorUniverse`/`sectorScores` 非空，或 legs 带有 `sectorCode`）：
    - 依次列出：`mainSectorCode`（带「主线」标识，排第一）→ 本批 legs 涉及的其他 `sectorCode`（去重）→ 建仓日 `sectorScores` Top 5 板块（去重）；
    - 引入统一的「当前板块图代码」状态 `sectorViewCode: string | null`（进入/切换批次时默认设为该批 `mainSectorCode`）。点击板块 chip：将 `sectorViewCode` 设为该板块代码，并按对称规则调整 `kViewMode`：当前为 `'stock'`（只看个股）时切为 `'sector'`（只看板块）；当前已为 `'sector'` 时保持 `'sector'`；当前为 `'both'`（双图同屏）时保持 `'both'` 仅更新板块图代码。
  - 若方案完全无板块信息：整个「板块选择（如有）」小节不渲染（层级自适应）。

## 5. 页面布局（已定稿的 v3.1 布局映射到正式 App）

正式版只在「批次复盘」视图模式下使用本节布局。「按日期浏览」模式沿用现有布局（见第 7 节视图切换开关）。

从上到下、从左到右的结构（沿用项目现有色板：背景 `#0b1220`、卡片 `#131c2e`、文本 `#e5ecf6`/`#8fa1bd`、强调 `#38bdf8`、涨红 `#f04b5f`、跌绿 `#16b876`、指标线 `#338ced`/`#e76624`/`#00a888`/`#d28e05`；通用按钮/复选框/弹窗继续用 antd 暗色组件，图表与时间轴轨道自绘 SVG）：

### 5.1 顶部导航与模式切换行（吸收原吸顶/控制条职责）

- 左侧：模式切换控件（主人已确认保留）：`[按批次复盘]`（默认选中）｜`[按日期浏览]`（antd `Segmented` 暗色控件，紧凑不遮挡主体）。
- 批次模式下的主控制条：
  - `◀ 上一批`、当前位置文本 `第 k / N 批 · MM-DD 建仓`（未平仓加标识）、`下一批 ▶`。**批次模式不提供「播放」按钮**（原「按日期浏览」模式的播放完整保留）。
  - 原「±1 天」「调仓日跳转」按钮在批次模式下不显示在主控制条（「按日期浏览」模式完整保留原按钮）。
  - 右侧保留原有功能入口（不改动）：方案选择 `plan-select`、收益总览 `btn-overview`、成交明细 `btn-trades`、数据源 `btn-data-sources` 等。

### 5.2 批次总账 KPI 条 + 一句话主线摘要（替换批次模式下的单日 MarketStrip）

- 6 张 KPI 卡（一行 grid，窄屏自适应换行）：
  1. 本批整体收益（未平仓显示「浮 +x.x%（未实现）」）
  2. 建仓 → 批次结束日期（`MM-DD 周x → MM-DD 周x`）与 `跨 N 个交易日`
  3. 主线板块同期涨跌幅（注明板块名与主线排名/分数，若有 `sectorScores`）
  4. 同期沪深300 涨跌幅
  5. 超额收益（本批 − 沪深300）
  6. **批次前 → 批次后金额**（主人最新指定替换原「当期入选与调仓」）：标题 `批次前 → 批次后金额`，主行大字展示 `${批次前金额} → ${批次后金额}`（千分位整数、单位元），副行 `账户总权益（元）`。**批次前金额**取 `planData.daily` 中 `date < batch.buyDate` 的最后一条结算记录的 `equity`（建仓生效前的账户权益，不含建仓当天涨跌；无更早记录即建仓日在回测首日时回退 `manifest.initCash`）；**批次后金额**取最后一个 `date <= batch.batchEndDate` 记录的 `equity`（批末观察线 `F` 当天账户总权益，未平仓批即截止日最新权益；为 null/缺失时该位显示 `--`）。两端均只读取 `<= F` 的历史净值，绝不读取 `> F` 的未来权益，也不读取未平仓脏卖出字段。卡 `data-testid` 沿用 `batch-kpi-reason`。
- 一句话摘要行（可折叠/单行省略）：由真实字段模板生成：本批主线板块名 + 批内股票名列表 + 本批整体收益与超额 + 各腿收益极值。严禁虚构输入里不存在的「政策催化」「订单催化」等文字。
- 批次模式下不渲染原单日 `MarketStrip`；原 `MarketStrip` 仅在「按日期浏览」模式渲染。

### 5.3 左栏（宽 ~260–280px，自上而下三个小节）

1. **本批持仓（N 只）**
   - 每张个股卡显示：名称 + 代码、收益率（未平仓标「浮」）、`买价→卖价（或持） · 天数天`、状态标签（`提前离场`（`sellIdx < batchEndIdx` 且已卖）/`期末离场`/`未平仓`）。
   - 点击某张卡：把批内聚焦个股下标 `selectedLegIndex` 设为该股对应腿（`focusStockCode` 随之更新）。对称联动规则：若当前 `kViewMode === 'sector'`（只看板块）则自动切回 `'stock'` 确保看到刚点的个股；当前为 `'stock'` 或 `'both'` 时保持 `kViewMode` 不变（不打断双图同屏对照）。按 `↑`/`↓` 键切换批内个股时执行完全相同的规则。小节标题使用「本批交易（N 笔）」（强调是本批 legs，不是账户当日全部持仓快照）。
   - 卡内或小字行展示 `exitReason`（若非 null）。
2. **板块选择（如有）**
   - 按第 4.4 节生成板块 chips，主线带 `★主线` 标记，当前查看的板块高亮。
   - 点击行为见第 4.4 节；保留线上已有的「参考行业」对照能力（原有 `btn-ref-sector` 开关在批次模式也可放在 K 线工具栏或本小节底部，默认关闭，逻辑复用现有 `showRefSector`）。
3. **本批贡献与过程极值**
   - 每腿一行迷你水平贡献条（正红右伸、负绿左伸，文字同时带正负号，不只靠颜色区分）+ 贡献百分点数值。
   - 底部两行：合计贡献（`batchRetPct`）与权重口径说明；区间极值 `峰 +X.X% / 谷 -Y.Y%`（来自 `maxGainPct`/`maxLossPct`）。

### 5.4 右侧 K 线主区（100% 复用现有 `KlineChart` 能力）

- **外层 K 线工具栏（`kline-view-bar`）只放视图与批次专属控件，不重复放置卡内已有按钮**：
  - 外层放置的控件：
    - 显隐三态：`只看个股`（`kv-stock`）/ `只看板块`（`kv-sector`）/ `双图同屏`（`kv-both`），双图时显示排列 `左右`（`kv-arr-side`）/ `上下`（`kv-arr-vertical`）。
      - 默认值：有板块可看的两层策略默认 `只看个股`；纯个股无板块可看时固定只看个股；视图配置按批次专用记忆 key `${instanceKey}:batch` 持久化（不与按日模式的显隐偏好互串）。
      - **三态按钮显示条件**：只要当前方案存在可用的板块代码来源（`sectorScores` 非空，或 `sectorUniverse` 非空，或批内 legs/`positions` 携带 `sectorCode`）即显示三态按钮（不受 `layerSector` 硬限制，解决「`layerSector=false` 但个股有 `sectorCode`」的方案无法看板块的问题）；若方案完全没有板块代码来源，隐藏 `kv-sector`/`kv-both` 并把 `kViewMode` 强制为 `'stock'`。
    - `隐藏卖后走势` 复选框（与 `maskFuture` **完全正交独立**，永不互相改写状态，右端取交集规则见第 6 节）。
    - `复位批次视野` 按钮：把当前 K 线窗口重置为该批默认区间，并将 `shift`、`yPan` 归零（复用 `KlineChart` 视图状态更新接口或递增 `initialWindow.token` 并在 `KlineChart` 内同步清 `shift/yPan`）。
    - 「参考行业」对照开关（复用 `btn-ref-sector` 语义）：当需要查看参考行业时作为开关入口（默认关闭）。开启时把参考行业代码写入 `sectorViewCode` 并令 `kViewMode = 'both'`（若当前已是 `'both'` 且正在看参考行业，则关闭参考行业、把 `sectorViewCode` 回退为该批 `mainSectorCode`），**主图区最多同时挂载 2 张 `KlineChart`，绝不出现「个股 + 板块 + 参考行业」3 张图并列**。开启/关闭参考行业时遵循 `OverlayContext` 规则。
  - **明确不放在外层重复做的按钮**：`前复权/不复权`、副图指标库、参数 `⚙` —— 经核实源码，线上 App 的 `kline-view-bar` 本来就只有三态与排列（`App.tsx` L1177–1238），这三项都在 `KlineChart` 卡内：
    - 复权：卡内 `MainToolbar` 的 `chip-price-raw` / `chip-price-qfq`（组件内 `priceMode` 自治）；
    - 副图指标勾选：卡内 `+ 副图指标` 打开的 `IndicatorLibraryModal`（列出 `kind === 'sub'` 的副图指标白名单）；
    - 指标参数：主图指标 `⚙` 或副图行 `⚙参数` 打开的 `ParamModal`（针对单个 `paramTarget` 编辑 `paramsDef`）。
    - **主图 MA/EMA/BOLL 等主图叠加开关沿用卡内 `MainToolbar` 现有的主图指标 chip 开关，不改动 `IndicatorLibraryModal` 只列副图的既有结构。**
  - 因此 `KlineChart` 内部 `priceMode`、弹窗开关、`viewSubs`/`viewMain` 等状态全部保持组件自治、非受控；外层只通过新 props 控制区间色带、默认窗口与右端上限（见下），彻底避免「外层与卡内两套状态打架」或「双图时不知道作用于哪张图」。

- **K 线本体（直接渲染现有 `<KlineChart />`）**：
  - **放大缩小与滑动平移手势（基于线上 `KlineChart.tsx` L497–537 与 `viewState.ts` 真实实现）**：
    - 线上已有且完全保留（`mainBoxRef` 上原生 `addEventListener('wheel', handler, { passive: false })`）：
      - **未聚焦**（`props.focused === false`）或弹窗挂起（`props.shortcutsSuspended`）时：直接 `return`，不 `preventDefault`，网页正常滚动。
      - **聚焦后**（点击主图聚焦，`Esc` 退出聚焦）：
        - `Ctrl/⌘ + 滚轮`：以鼠标横向位置为锚点缩放 `span`（`zoomKline`）；
        - 横向滚动（`|deltaX| > |deltaY|` 或 `Shift + 滚轮`）：`panKlineX` 调 `shift` 左右平移；
        - 纵向滚动（其余 `deltaY`）：`panKlineY` 调 `yPan`（限幅 `[-Y_PAN_LIMIT, Y_PAN_LIMIT]`）**上下平移主图价格可视区间**（副图指标各自独立 Y 轴，不随主图 `yPan` 移动）。
    - **本期确定新增：K 线主图左键二维拖拽平移**：
      - 在主图区域按住鼠标左键拖动：左右位移按比例换算为 `shift` 根数（保留小数位移余数累加，避免四舍五入丢步），上下位移按比例换算为 `yPan`（钳制在 `[-Y_PAN_LIMIT, Y_PAN_LIMIT]` 内）；斜向拖时两个方向同时平移。
      按下左键时若未聚焦则同时置为聚焦（左键拖拽不要求预先点击一次聚焦）；**普通滚轮与 `Ctrl/⌘+滚轮` 缩放均须先聚焦**（主人已拍板保持此规则，未聚焦滚轮一律不拦截）；位移超过 `4px` 视为拖拽、松手不触发单击定位，小于阈值视为单击。
      - 拖拽与缩放后的可视窗口均受 `maxVisibleDate` 硬钳制，拉不出超过允许日期的未来 bar。
    - **指标副图规则（按线上 `KlineChart.tsx` 与 `viewState.ts` 精确源码）**：实际渲染的副图是 `view.viewSubs`（`initialKlineView` 默认 `mainIds=['ma']`、`viewSubs=['macd']`，板块带 `hasBoardScore` 时默认 `viewSubs=['brank']`）。卡内 `+ 副图指标` 弹窗的勾选回调 `handleLibToggle` 调用 `addSubId`（把 `viewSubs` 设为 `[新指标]` 单显）或 `removeSubId`；**SubTabBar 上的钉住圆点（`data-testid="pin-sub-<id>"`）调用 `togglePinSub` 实现多副图并存**，并存上限 `MAX_VIEW_SUBS = 3`（满 3 个再钉住时挤出最早的 `viewSubs` 元素）。正式版原样保留该交互，测试断言按此准确行为编写（如勾新副图后该副图单显出现，再点 `pin-sub-macd` 后两个副图并存，总数 `<= 3`）。外层状态记忆方面，线上 `kViewMode` 为 App 内存 state（非 `localStorage`），批次模式对应独立的内存 state `batchKViewMode`；`KlineChart` 内部指标/复权/舞台高度偏好继续由组件按 `instanceKey` 自行持久化（线上规则不改）。
    滚轮「须先聚焦」已由主人确认保留：未聚焦时包括 `Ctrl/⌘+滚轮` 在内的所有滚轮事件均直接 `return` 不 `preventDefault`（原型中未聚焦 Ctrl+滚轮也缩放只是草图简化，正式版严格按线上 `if (!props.focused || props.shortcutsSuspended) return;` 前置判断执行）。

  - **`KlineChart` 新增可选 props（不传时与线上行为 100% 一致）**：
    - `intervalBands?: { startDate: string; endDate: string; kind: 'batch' | 'leg' | 'idle'; label?: string }[]`：在主图区蜡烛下层画区间色带：
      - `batch`：本批寿命 `[batchBuyDate, batchEndDate]`，浅蓝填充（`rgba(56,189,248,0.06)`）+ `#38bdf8` 虚线边 + 顶部小标签 `本批 MM-DD→MM-DD`；
      - `leg`：当前个股持有期 `[buyDate, legEndDate]`，较亮蓝底（`rgba(56,189,248,0.12)`）；
      - `idle`：该股提前卖出但本批未结束段（该股卖出日与 `batchEndDate` 之间），浅灰底（`rgba(148,163,184,0.18)`）+ 段宽足够时标 `已离场`（段窄只画底色不写文字防重叠）。
    - `initialWindow?: { startDate: string; endDate: string; token: string | number } | null`：`token` 变化时重置可视窗口为覆盖 `[startDate, endDate]` 的区间并归位 `shift=0, yPan=0`；`token` 不变时用户滚轮缩放/拖拽/平移**不被打断、不弹回**。
    - `maxVisibleDate?: string | null`：可视 K 线右端允许的最大日期 `'YYYY-MM-DD'`（在 `computeKlineWindow` / 窗口计算层硬钳制，右移按钮、拖拽、缩放、平移均无法越过）。批次模式下由调用方计算传入（见第 6 节公式），`null` 表示只受 `dataEndDate` 约束。
    - `hideDayCursor?: boolean`（默认 `false`）：批次模式传 `true`，不在 K 线上画按日模式的单日游标竖线，只画区间色带与 B/S 标记；十字线读数只在用户鼠标悬停时出现。
  - **个股图与板块图传参**：
    - 个股图：`trades` 传**当前选中批次的 legs 中 `code` 匹配当前聚焦个股的交易**（使 B/S 与当前批对应；若同股在同批多次出现也能全部标出）；`positions` 传对应持仓快照（或空数组按现有兼容处理）。`intervalBands` 传 `[batch, leg, (如提前离场再加 idle)]` 三类色带。`maxVisibleDate` 按第 6 节公式传入。
    - 板块图：`code = sectorViewCode`，`kind`/`isBoard` 按板块传（复用线上板块 `KlineChart` 用法与 `bscore/brank` 支持），`trades` 传空（板块图不画个股 B/S），`intervalBands` 只传 `batch` 类型色带（标签 `本批 MM-DD→MM-DD`），`maxVisibleDate` 与个股图一致（盲测观察前沿 `F`），`hideDayCursor=true`。
    - 板块图 `instanceKey` 个股图用 `'stock-batch'`、板块图用 `'board-batch'`（内部视图状态与按日模式隔离，且在同批换股/切板块时保持用户当前指标配置）。

---

## 6. 盲测与「遮罩未来走势」红线（批次模式统一「观察前沿 F」模型）

本节取代按日模式中以 `dayIdx` 单日游标为观察线的逻辑，但在批次模式下给出唯一、无歧义的数学定义，保证**绝不泄露当前观察位置之后的未来信息**。

### 6.1 观察前沿日期 `F` 与 `maskFuture` 开关

- **`datesAxis`**：当前方案 `daily` 的交易日日期数组（已物理截断到 `dataEndDate`）。下标统一指在 `datesAxis` 中的下标。
- **观察前沿日期 `F`**：`F = datesAxis[当前选中批次的 batchEndIdx]`（即当前选中批次的批次结束日；未平仓批次 `batchEndIdx = dataEndIdx`，因此 `F = dataEndDate`）。
  - 含义：用户选中第 k 批复盘，就是站在这批结束的时点看它的完整买卖结局；当前批自身的建仓、买卖价、持有期指标与结果**完整可见**。
- **`maskFuture` 状态与开关位置（主人已拍板：批次模式默认关闭）**：
  - 本节下文中的 `maskFuture` 均指**批次模式专用的 `batchMaskFuture` 布尔 state**，其**默认初始值为 `false`**（普通复盘直接看全部批次鸟瞰与卖后走势，做盲测时手动勾选）。该 state 不持久化到 `localStorage`（页面刷新回到默认 `false`），在同次会话内切换方案与切换 `viewMode` 时保留用户当前勾选值。
  - **原「按日期浏览」模式继续使用线上原有 `maskFuture` state，默认仍为 `true`（线上现状与既有按日盲测测试完全不变）**；两个模式的遮罩 state 相互独立、互不覆盖。`BatchTimelinePanel` 组件 props 命名沿用 `maskFuture: boolean` 与 `onMaskFutureChange: (v: boolean) => void`，App 在批次分支传入 `batchMaskFuture`、在按日分支传原 `maskFuture`。
  - 开关 UI：`BatchTimelinePanel` 展开态顶部工具行内渲染与线上同款 antd `Checkbox`，**文案严格为「遮罩未来走势」**（class 为 `ant-checkbox-wrapper`）。

### 6.2 `maskFuture === true` 时的精确遮蔽矩阵（按日期 `F` 判断，不用批次序号）

所有「下标」比较均换算为 `datesAxis` 下标或日期字符串比较，结论一致。设当前观察前沿下标 `FIdx = batchEndIdx`。

1. **K 线可视右端硬上限 `maxVisibleDate`（个股图与板块图统一）**：
   - 设当前聚焦个股腿的结束日为 `legEndDate = datesAxis[legEndIdx]`。
   - 计算公式：
     - `maskLimitDate`：`maskFuture === true` 时为 `F`；为 `false` 时取 `datesAxis[datesAxis.length - 1]`（`dataEndDate`）。
     - `hidePostLimitDate`：`hidePostSell === true` 且当前 leg `sellDate != null` 时为 `datesAxis[legEndIdx]`（该股卖出日）；否则为 `dataEndDate`。
     - 最终 `maxVisibleDate = min(maskLimitDate, hidePostLimitDate)`（按 `'YYYY-MM-DD'` 字符串比较取较早者；未平仓腿 `hidePostSell` 不产生额外截断）。
   - `KlineChart` 在窗口计算层保证任何缩放、左键二维拖拽、滚轮平移、右移按钮的可视 bar 最大日期都 `<= maxVisibleDate`（即 `hidePostSell` 勾选后连「右移验证」也拉不出该股卖后 K 线）。
   - 由于个股图 K 线右端物理截在 `<= F`，落在 `F` 之后的未来 S 点标记自然不会画出；**再加一道双保险**：传给 `KlineChart` 的 `trades` 在 `maskFuture === true` 时，对其中 `sellDate` 晚于 `F`（或无卖出日）的腿，克隆副本并把该副本的 `sellDate/sellPrice/pnlNet/retNet/exitReason/divCash/holdDays` 置为 `null`（仅内存 props 派生副本，不改原始数据），确保任何情况下都不画未来 S 点与卖出信息。
2. **上层批次轨道色块与子条**：
   - **类别 C：`batchEndIdx <= FIdx`（在当前观察日 F 当天或之前已结束的批次，天然包含当前选中批次本身）**：
     - 正常显示真实收益率红绿文字（未平仓批次只有 `batchEndIdx = dataEndIdx` 时才可能属于此类，显示浮动并标「浮」），批内子条按真实 `[buyIdx, legEndIdx]` 画真实红绿颜色与跨度（块内最多直接画前 4 条，超 4 腿由收益左侧 `+N` 徽标弹出的剩余腿列表点选，见 §7.2），`<title>` tooltip 列出全部腿真实买卖日期与收益。**当前选中批次完整可见，无矛盾。**
   - **类别 B：`buyIdx <= FIdx` 且 `batchEndIdx > FIdx`（在观察日 F 之前已建仓、但到 F 还没全部卖完的批次——例如选中较短的早批次时，一只跨多周的长持批次还没走完）**：
     - 色块显示 `第 N 批`（宽度足够时），收益率位置（标题行右侧）显示「持有中…」（**不显示批次总收益率数字**，底色用中性蓝灰，不用最终盈亏红绿）。
     - **色块背景矩形右端也截到 `FIdx` 绘制**，批内子条右端统一截到 `FIdx`（即使某腿未来在 `F` 之后某天卖出也画到 `F` 截止），子条颜色统一用中性蓝（`rgba(56,189,248,0.45)`）表示「截至观察日仍占用资金/持有部分」，块内最多直接画前 4 条子条、不画 `+N` 徽标、不标注个股名称/代码，**不画超过 `F` 的未来持有跨度（含背景色块）、不标该股最终盈亏**。
     - tooltip 只展示买入日期与「截至当前观察日尚未全部平仓（后续卖出信息已遮蔽）」，不显示未来卖出日期与收益率。
   - **类别 A：`buyIdx > FIdx`（建仓日都在当前观察日 F 之后的批次——纯属未来决策）**：
     - 上层色块画统一暗灰占位样式，**只写 `未揭示批次`（或序号）**，**严禁画出批内腿数、个股名称/代码、各腿子条宽度或子条收益率**（因为未来买了哪几只票、拿几天同样是未来盲测秘密！子条区域留空或画一条通长浅灰底纹，不以腿数分行）。
     - tooltip 仅写「观察日之后建仓的批次（盲测遮罩中）」。
3. **下层缩略鸟瞰柱**：
   - 类别 C（`batchEndIdx <= FIdx`）批次画真实收益率对应的红/绿柱高度；
   - 类别 A 与类别 B（`batchEndIdx > FIdx`）批次一律画**相同固定高度的暗灰占位小柱**（相同像素高度、统一 `#475569` 灰色、不区分正负），只保留当前选中批次位置的蓝色描边框。蓝色可视视窗 brush 框仍正常跟随上层滚动移动（brush 只代表视口位置，不含盈亏信息）。

### 6.3 `maskFuture === false`（关闭遮罩）时的行为

- 观察位置不再限制未来信息：`maxVisibleDate` 只受 `hidePostSell` 与 `dataEndDate` 约束；上下层所有批次（除未平仓标「浮」外）都正常显示真实收益率与买卖子条。
- 「隐藏卖后走势」（`hidePostSell`）勾选后：个股图 `maxVisibleDate` 截到当前聚焦 leg 的 `legEndDate`（该股卖出日），窗口默认 `endDate` 也取 `legEndDate`；不勾选时个股图默认窗口右端取 `min(batchEndIdx + 5, dataEndIdx)` 对应的日期（卖后验证缓冲 5 根交易日）。
- 导航自由：用户点任意批次色块、点日历底尺定位或按 `←`/`→` 切批次，只是把当前观察位置移到那一批（更新 `F` 为该批结束日），`maskFuture` 规则随之对新前沿重算——与线上「游标可自由移动、`maskFuture` 只遮游标之后」的原则完全同构。

### 6.4 其余不可突破的既有红线与 `KlineChart` 窗口对齐实现细节

- `dataEndDate` 物理截断与跨期未平仓 7 字段清洗继续由后端与 `StaticDataProvider` 保证；前端派生层额外防御性忽略未平仓腿的脏卖出字段（第 4.3 节）。
- **经核对线上 `KlineChart.tsx` L355–410 指标 memo**：指标统一基于完整序列计算（MA/EMA/BOLL/MACD/KDJ/RSI/WR/CCI/BIAS/ATR 等全部是只依赖当前与过去 K 线的因果指标，后顾计算本身不引用未来 bar），渲染时按窗口 `[s, e]` 切片。因此批次模式防未来泄露的关键是**保证窗口右端 `e` 本身被硬封顶，且指标线与蜡烛一样只切 `s..e` 绘制**：
  - 给 `computeKlineWindow` 增加可选参数 `maxBarIdx?: number | null`（默认 `null`）：当非 null 时对返回右端 `e` 追加 `Math.min(e, maxBarIdx)`（在现有 `targetE` 计算之后统一 `Math.min`，同时约束右移按钮/拖拽回写 `shift` 的边界换算）。`maxBarIdx = indexAtOrBefore(payload.dates, maxVisibleDate)`（`maxVisibleDate` 为 null 时传 null）。
  - 批次模式调用 `KlineChart` 时把 **`curDate` 直接传当前批次的批次结束日 `datesAxis[batchEndIdx]`**（未平仓批次即为 `dataEndDate`），`maskFuture` 照旧传全局 `maskFuture`：这样线上现有的 `defaultEnd` 公式天然得到「遮罩开启时窗口右端锚在批次结束日 `F`、非遮罩时锚在批次结束日并按跨度向右留约 28% 缓冲」，无需改线上 `defaultEnd` 分支！配合 `maxVisibleDate`（按 §6.2 公式计算）进一步封顶 `maxBarIdx`，两条约束同时生效互不冲突。
  - 检查 `KlineChart` 内部 `computeTradeOverlays` 与副图渲染切片均以 `win.s..win.e`（或截断后的可视 bars）为界，确认右端不超过 `maxBarIdx` 后无超出窗口的指标折线或 S 点画出（计划任务中列明此核对步骤并配单测/E2E 断言）。原 Spec 盲测测试继续全过。

---

## 7. 底部批次时间轴（BatchTimelinePanel）

### 7.1 位置与显隐

- 占据线上原 `TimelinePanel` 的容器位置（`.br-timeline`：顶栏下方吸顶区、KPI 条与主区上方，保留线上已有的「展开 / 收起」能力与吸顶紧凑控制条逻辑）。
- 展开时显示：操作/图例行（含标准 antd 复选框「遮罩未来走势」与操作提示文字）+ **上层可滑批次轨道** + **下层缩略鸟瞰轴**（纵向紧凑排布，底部不再单独占一行控制行）。
- 收起时折叠为吸顶紧凑控制条：保留 `◀ 上一批`、当前批次标签（如 `第10批 03-11`）、`下一批 ▶`、展开按钮（**无播放按钮**）。

### 7.2 上层：可左右滑动的批次轨道

- **坐标与宽度**：横坐标按交易日日期比例定位（浅色日历底尺每个交易日一格，格宽 `pxPerDay` 像素）。默认 `pxPerDay = 22`，`[－缩窄] [＋加宽]` 在 `[18, 76]` 范围内调节。轨道总像素宽 `trackW = L + dates.length * pxPerDay + R`。底尺文字：周一在 `pxPerDay >= 34` 时标 `MM-DD`，否则标日号 `DD` 并加粗（`font-weight="600"`）区分周界；非周一标 `DD`（`pxPerDay >= 10` 时绘制），保证窄格下相邻标签不重叠。
  - 外层用原生横向滚动容器（`overflow-x: auto; overflow-y: auto; max-height: 200px`），内层为实际像素宽度 `trackW` 的 SVG（`width=trackW` 绘制，不用 `viewBox` 缩放至容器宽，保证文字 1:1 清晰）；200px 高度可完整露出前 3 条泳道，泳道更多时轨道框内可纵向滚动，切批自动把选中块纵向滚入视野。
  - **全部横向浏览方式**：
    1. 按住轨道左右拖动平移 `scrollLeft`（自绘 pointer 拖拽）；
    2. 触控板双指左右滑（原生横向滚动）；
    3. 拖底部横向滚动条；
    4. 标题栏按钮 `◀ 向左滑` / `向右滑 ▶`（每次平滑滚动约视口宽度的 1/3）。
  - **滚轮安全**：绝不把纵向 `deltaY` 劫持成横向滚动（悬停在时间轴上向下滚鼠标时网页照常上下滚动）；只响应原生横向滚动、拖拽、滚动条与按钮。
  - **拖动与点选区分**：按下移动超过 `5px` 为拖拽平移，松手抑制紧随的 `click`；不超过 `5px` 视为点击。
- **色块与子条绘制规则**：普通状态与 `maskFuture` 状态分别严格按第 6.2、6.3 节矩阵绘制（包括重叠批次时按泳道贪心分行：泳道分配按批次 `[buyIdx, batchEndIdx]` 区间不相交贪心排列；所有块固定高度 `blockH = 56`（A 类也固定 56 高、不随腿数变化），`LANE_TOP = 18`、泳道行距 `LANE_PITCH = 62`、SVG 高 `height = 18 + laneCount * 62 + 14`）。
  - **子条**：非 A 类最多直接画前 4 条腿子条（`MAX_SUB_BARS = 4`，自 `y+20` 起行距 `8.5`、高 `7`、`rx=1.5`），子条像素右端不超过实框右端，子条 DOM 上的 `data-sub-end` 同步记录**实际绘制的右端下标**（被 45 日实框限宽截断时写截断后的下标，腿的真实卖出日期与收益见 `<title>` tooltip 与左栏）；子条不内嵌小字 label，C/normal 类 `<title>` 列出全部腿的名称、买卖日与收益，选中腿以亮色描边高亮。
  - **C/normal 类 `+N` 徽标**：当批内子条数超过 4 时，在标题行收益文字左侧绘制可点击的 `+N` 徽标（`.batch-more-legs[data-more-legs]`，含透明扩大热区 rect 且带 `pointer-events="all"`）。点击徽标只弹出该批剩余腿浮层（`batch-more-legs-pop` / `batch-more-legs-item` / `batch-more-legs-close`，位于 `batch-track-scroll` 外，**不冒泡触发选批**），不选中批次；浮层计入 `OverlayContext`（仅展开态且浮层打开时计数），收起（按钮或外部 `expanded=false`）、再打开其他浮层、点轨道其它块/子条/徽标均同步关闭并归零计数。点击剩余腿项调用 `onSelectTarget(bi, legIndex, true)`（严格 3 实参）并关闭浮层。浮层仅在 `item.showLegs && item.showBatchRet` 时渲染，任何情况下不泄露 B/A 信息。B 类不画 `+N` 徽标。
  - **窄块防叠字**：按字符宽估算标题与右侧文字组宽度。C/normal 类当 `左批号宽 + 右侧组宽 + 14 > w` 时省略左侧「第 N 批」文字而保留收益与 `+N`；B 类「持有中…」在 `w >= estTextW('持有中…',11)+8` 时右对齐收益率位置，超窄块改左对齐 `x1+2`（保留文字不向左溢出相邻块）；A 类「第 N 批」在 `estTextW(batchTitle,11)+10 <= w` 时显示，「未揭示」在 `w >= estTextW('未揭示',11)+8`（约 41px）时绘制可见文本，超窄 A 块保留暗灰底色与 `<title>` 悬停提示而不跨块溢出叠字。
  - **超长色块实框限宽 + 虚线延伸尾**：设 `drawEndIdx`（B 类为 `min(batchEndIdx, FIdx)`，其余为 `batchEndIdx`），`solidEndIdx = min(drawEndIdx, buyIdx + 45 - 1)`（`MAX_SOLID_DAYS = 45`）。实色背景框只画到 `solidEndIdx`；当 `drawEndIdx > solidEndIdx` 时，从实框右端到 `drawEndIdx` 对应轨道位置画一条 `<line class="batch-blk-tail">` 细虚线（`stroke="#64748b"`、`stroke-dasharray="4 3"`、**`pointer-events="none"` 不拦截鼠标**）。业务上的 `batchEndIdx`、收益估值、持有天数与观察线 `F` 完全不变，超出的视觉部分不再以大面积实色块遮挡后续日历；泳道贪心仍按原区间不相交分配（同泳道永不重叠）。选中块自动滚入的横向右端也按 `solidEndIdx` 计算。
- **点击与键盘导航**：
  - 点色块空白/标题：选中该批次（`selectedBatchIdx`），`selectedLegIndex` 归 0，`focusStockCode` 更新为该批第一腿 `code`，`focusSectorCode` 与 `sectorViewCode` 更新为该批主线板块，`initialWindow.token` 递增使 K 线框到新默认区间。轨道滚动规则：**若选中块在轨道视口内已完全可见则保持 `scrollLeft` 不动，若不完全可见则平滑滚到使其居中**（避免点边缘可见块时画面大跳）。
  - 点子条：选中该批次 + `selectedLegIndex` 设为该腿下标、`focusStockCode` 设为该股；若 `kViewMode === 'sector'` 则切为 `'stock'`（若为 `'both'` 保持 `'both'`），`token` 递增，轨道保证该块可见。
  - 点日历底尺某天（`dayIdx`）：找 `buyIdx <= dayIdx && dayIdx <= batchEndIdx` 的批次：
    - 0 个：保持当前选中批次不变，轻提示「该日不在任何批次持有区间内」；
    - 1 个：选中该批次（`selectedLegIndex=0`）；
    - 多个：弹出小浮层列出候选批次（标注批号、建仓日、是否已遮罩——遮罩态下浮层不显示未来批次的收益率和个股名单），用户挑一批选中。浮层计入 `OverlayContext` 使 `overlayCount > 0` 时全局快捷键挂起。
    - 任何情况下都**不进入「单日情况」视图**。
  - 键盘（生效条件与线上相同：`overlayCount === 0` 且焦点不在 input/textarea/select 内，K 线未单独占用该键时）：
    - `ArrowLeft` / `ArrowRight`：上一批 / 下一批（到头停在边界；切换后若选中块不完全可见则滚入居中，`initialWindow.token` 递增）。
    - `ArrowUp` / `ArrowDown`：在当前批次内循环切换 `selectedLegIndex`，按 §5.3 对称规则更新 `kViewMode` 与聚焦个股。
    - 空格 `Space`：批次模式下不绑定导航动作（不拦截冒泡给其他页面默认行为除常规滚动外不处理）；`T` 展开/收起时间轴（沿用线上快捷键）。

### 7.3 无自动播放（已去掉批次播放功能）

- **批次模式不提供自动播放**：不设播放按钮、不设空格播放、无播放定时器。吸顶紧凑条与控制条一致，只有 `上一批 / 下一批` 与位置标签。
- 理由：① 看一批需读 K 线、多个指标副图、各腿贡献，自动切批打断阅读且 K 线硬切换观感累；② 盲测翻下一批应是用户主动决策，自动播放会替用户揭开后续批次盈亏；③ 省掉跨方案/弹窗/模式的定时器状态机与计时测试复杂度。
- 原「按日期浏览」模式的 `TimelinePanel` 播放功能属线上已有能力，原样保留不动。

### 7.4 下层：全回测批次盈亏缩略鸟瞰 + 联动视窗 brush

- 固定撑满容器宽度的自绘 SVG（`viewBox="0 0 1180 48"`、`width="100%" height="48"`、**`preserveAspectRatio="none"`** 确保内容横向铺满容器不两侧留白），颜色与高度按第 6.2、6.3 节遮罩矩阵取值（类别 C/normal 画真实红绿收益柱，类别 A/B 画统一固定高灰柱）。
- **柱 X 与柱宽**：柱中心锚定该批建仓日在轨道上的 `trackX = L + buyIdx * pxPerDay`（建仓日左边缘对应的轨道坐标），经与 brush 完全相同的线性映射 `mapTrackX(u) = 10 + (u / trackW) * 1160` 映射到 mini 坐标 `cx = mapTrackX(trackX)`，柱 `x = clamp(cx - w/2, 10, 1170 - w)`；柱宽 `w = max(1.5, min(8, (1160 / max(1, n)) * 0.45))`（窄柱形而非扁宽横条），选中批带蓝色描边，且选中批 `<rect>` 统一在循环结束后、`#batch-mini-brush` 之前绘制（置于其它柱上层，不被邻近柱身遮住蓝框）。
- 蓝色视窗 brush 框：反映上层 `scrollLeft` 与 `clientWidth` 在 `trackW` 中的比例位置（`x = 10 + 1160 * scrollLeft / trackW`、`width = 1160 * clientWidth / trackW`，由 `computeBrushRect` 精确给出；监听 `scroll` 事件只 `setAttribute` 更新 brush 的 `x/width`，不重绘 React 树，保证顺滑）。因为柱 X 与 brush 共用同一 `mapTrackX` 映射，brush 精确框住当前视口内的批次柱。
- 交互：拖动 brush 或点击缩略图空白处时，按互逆公式 `trackPos = ((frac * 1180 - 10) / 1160) * trackW`（其中 `frac` 为鼠标在 mini 容器内的横向比例）计算 `trackPos` 并反向设置 `vp.scrollLeft = clamp(trackPos - vp.clientWidth / 2, 0, maxScroll)` 使其对应居中，同时同步 brush。
- 大批次数量（如 > 258 批）时柱宽自适应缩窄（最小像素宽 `1.5px`），不因柱宽压缩导致 brush 与柱位置错位。

## 8. 与其他层级策略、边界输入的适配

1. **视图模式状态与「按批次复盘 / 按日期浏览」开关（主人已确认保留切换按钮）**：
   - 内部视图模式状态 `viewMode: 'batch' | 'date'` 始终存在。`viewMode === 'date'` 完整运行当前线上已发布的按日页面（原 `dayIdx`、`TimelinePanel`、`MarketStrip`、`SelectionPanel` 等逻辑原封保留）。
   - 初始模式：若当前方案有 ≥1 个可用批次（见本节第 3 条），初始 `viewMode` 取持久化偏好（`localStorage` key `br:viewMode:v1` 存 `'batch'` 或 `'date'`，读写 try/catch 容错）——用户从未设置过时默认为 `'batch'`；用户切换模式时写入该 key 记忆。若当前方案无可用批次，强制 `viewMode = 'date'` 且不显示切换入口。
   顶栏左侧固定渲染 `[按批次复盘]` / `[按日期浏览]` 切换按钮（antd `Segmented` 暗色控件，选中态清晰），仅在当前方案有 ≥1 个可用批次时显示；无批次方案不显示切换按钮且固定 `viewMode='date'`。`localStorage` 偏好照常读写。
2. **测试适配的统一通道（与开关 UI 是否显示无关）**：
   - 因为 `viewMode` 读取 `localStorage` key `br:viewMode:v1`，旧 Vitest / E2E 测试可以在准备阶段设置 `localStorage.setItem('br:viewMode:v1', 'date')` 后渲染页面进入按日模式。
   - 允许且要求：在 `tests/app.test.tsx` 公共渲染准备函数（`renderAppReady` 或 `beforeEach`）与 `e2e/e2eEnv.ts` 公共打开辅助中统一预置 `'date'`（**只加测试准备代码，所有旧 `it`/`test` 内部的断言与步骤原样保留不改**）。另建新测试文件专测默认 `'batch'` 模式。
3. **不启用批次模式（自动走按日期视图）的场景**：
   - 按第 4.2 节派生后批次数量为 0 时强制 `viewMode = 'date'`，不显示切换入口。典型包括：
     - `trades` 为空或没有 `type !== 'board'` 且 `buyDate` 有效的交易（纯净值策略等）；
     - 纯板块策略（只有 `type === 'board'` 的板块交易，没有个股交易批次）。
   - 因此纯板块策略自动保留线上默认 `kViewMode='sector'` 与原日期轴，纯净值策略自动保留线上沪深300 参考 K 线与说明卡，**零回归**。
   - 只要有 ≥1 个批次（哪怕仅 1 批），即支持批次模式（此时「上一批 / 下一批」按钮与 `←`/`→` 在边界禁用）。
4. **分批建仓与「本批交易」含义**：严格按 `buyDate` 分组，不跨日合并。左栏标题为「本批交易（N 笔）」即本批 legs；想看某日账户全量持仓快照可通过顶栏「按日期浏览」切换查看。
5. **盲测跨期未平仓腿**：`sellDate == null` 的腿前端派生层直接忽略 `sellPrice/pnlNet/retNet/divCash/holdDays/exitReason`，只用建仓信息与截止日最近收盘价估值并标「浮」（第 4.3 节）。
6. **「当时选股参考因子」卡（`FactorCard`）与参考行业**：
   - `FactorCard` 保留在左栏底部（「本批贡献与过程极值」卡之下），复用线上 `computeFactorCardData` 流程，参考日期 `refDate` 取「当时买入那一刻」的建仓日：
     - `targetKind === 'stock'`（`focusStockCode` 非空且属于当前批）：`refDate` = 该聚焦腿 `buyDate`；`item` 取 `positionsAtDate(positions, refDate)` 中该 code 项，`candidate` 取 `candidatesAtDate(candidates, refDate)` 中该 code 项；`barsAligned` 为该标的 K 线 `bars`，`inspectIdx = indexAtOrBefore(payload.dates, refDate)`，`rank` 个股为 `null`。
     - `targetKind === 'board'`（`focusStockCode` 不在当前批 legs 中或用户显式聚焦板块——为简单确定，批次模式下 `FactorCard` 默认跟随当前聚焦个股，若 `focusStockCode` 为 null 且 `sectorViewCode` 非空则看板块）：`refDate` = 当前批 `buyDate`，`rank` 用 `boardRanksForDate(manifest.sectorScores, refDate).get(code)` 并回退 `payload.extra.rank`（与 `App.tsx` L643–670 逻辑一致）。
   - 无自报因子时 `FactorCard` 自动走线上现有通用参考指标回退逻辑；指标库弹窗依旧只放经典技术指标白名单，文案不含「因子」。

---

## 9. 工程落点与接口契约（供写计划参考）

### 9.1 原则：复用优先、不破坏原路径

- **`KlineChart` 改动范围最小化**：只新增第 5.4 节列出的可选只读/窗口类 props（`intervalBands`、`initialWindow`、`maxVisibleDate`、`hideDayCursor`）以及主图左键二维拖拽平移（复用内部 `updateView` 更新 `shift/yPan`，不开放受控 `priceMode`/弹窗状态）。不传新 props 时所有现有 DOM、`data-*` 属性、按钮、手势保持原样。
  - `initialWindow.token` 变化时把窗口重置到覆盖 `[startDate, endDate]` 的状态：`span` 取目标区间交易日根数（建议 `span = max(目标根数, 20)` 以保留少量左右上下文），并按 `defaultEnd` 反推 `shift` 使 `win.e` 对准 `endDate` 对应下标且不超 `maxBarIdx`，同时 `yPan=0, accX=0`；`token` 不变时不触碰 `view.span/shift/yPan`（用户自由缩放平移）。
- **新增纯函数模块 `src/web/batch/batchModel.ts`**（纯 TS 无副作用，Vitest 单测直接覆盖）：
  - `deriveBatches(trades: Trade[], dates: string[], dataEndDate: string): BatchModel[]`
  - `computeBatchStats(batch, closesByCode, hs300Closes?, sectorCloses?): BatchStats`
  - `mainSectorForBatch(batch, sectorScores, allCandidates?): string | null`（或合并进 `deriveBatches` 入参，签名由 builder 统一，文档定义的输入字段不变）
  - `computeMaskViewModel(batches, selectedBatchIdx, maskFuture, focusLegEndIdx, hidePostSell)`：集中实现第 6 节的 `F`、每批所属遮蔽类别（A/B/C）、每腿子条截断右端与颜色类别、`maxVisibleDate` 计算，UI 与 SVG 渲染函数只消费该 ViewModel 结果，不在组件里散写分支判断（便于单测 100% 覆盖盲测边界）。
  - 类型 `BatchModel` / `BatchLeg` / `BatchStats` 放在 `src/web/batch/types.ts`。
- **新增组件**（`src/web/batch/` 下）：
  - `BatchTimelinePanel.tsx`（含收起吸顶细条、上下层 SVG 交互、遮罩 checkbox；无定时器）
  - `renderBatchTimeline.ts`（纯 SVG 字符串渲染，输入为 `computeMaskViewModel` 结果与视图参数）
  - `BatchSidebar.tsx`（本批交易、板块选择（如有）、本批贡献与过程极值；下方由 App 挂载 `FactorCard` 与参考行业开关）
  - `BatchSummaryBar.tsx`（6 KPI + 一句话真实数据摘要）
- **修改 `src/web/App.tsx`**：
  - 新增 `viewMode`（初始化与持久化见 §8.1）与批次模式专属状态：`selectedBatchIdx`、`selectedLegIndex`、`sectorViewCode`（`focusSectorCode` 在批次模式下与之同步或复用同一 state 驱动板块图，避免两个变量打架）、`kViewMode`（按 `:batch` key 记忆）、`hidePostSell`、`showRefSector`（沿用）。
  - `viewMode === 'date'` 分支完整渲染线上现有组件树与回调（原 `TimelinePanel`、`MarketStrip`、`SelectionPanel` 原封不动）。
  - `viewMode === 'batch'` 分支渲染 `BatchSummaryBar` + 左栏 `BatchSidebar`/`FactorCard` + 右侧 `kline-view-bar` 与最多 2 张 `KlineChart` + `BatchTimelinePanel`。两分支共享 `manifest`、`planData`、`klineMap`、`OverlayContext` 计数、`maskFuture` state 等全局数据与基础状态。

### 9.2 快捷键、`OverlayContext` 与成交抽屉跳转契约

- **快捷键**：`overlayCount > 0` 或焦点在 input/textarea/select 或 `viewMode !== 'batch'` 时，App 不响应批次模式的 `←`/`→`/`↑`/`↓`；`viewMode === 'batch'` 时 `←`/`→` 切批次（不调原 `dayIdx` 的 `setDayIdx`）、`↑`/`↓` 切批内 leg；`T` 切时间轴展开收起沿用。K 线 `Esc` 退出聚焦保持 K 线内部处理（`stopPropagation` 不触发其他导航）。
- **成交明细抽屉跳转（解决原回调只传日期无法区分来源的问题）**：
  - 给 `TradesDrawer` 增加可选回调 prop `onJumpTradeDetail?: (info: { kind: 'buy' | 'sell' | 'event'; date: string; code?: string; sectorCode?: string; trade?: Trade }) => void`（原 `onJump` prop 保留以兼容直接渲染 `TradesDrawer` 的旧测试）。三处按钮调用时：优先调用 `onJumpTradeDetail`（若传入），同时保留原 `onJump` 调用或由 App 决定只传其一（定为：**若传入 `onJumpTradeDetail` 则调它且不再重复调 `onJump`，否则回退调原 `onJump(date, code, sectorCode)`**——不破坏旧单测 mock）。
  - `TradesDrawer.tsx` L77「看买点」传 `{ kind:'buy', date: t.buyDate, code: t.code, sectorCode: t.sectorCode, trade: t }`；L85「看卖点」传 `{ kind:'sell', date: t.sellDate, code: t.code, sectorCode: t.sectorCode, trade: t }`（`sellDate` 非空才显示该按钮，沿用线上显隐条件）；L146 事件表「跳转当日」传 `{ kind:'event', date: event.date, code: ..., sectorCode: ... }`。
  - App 处理规则（**尊重用户当前 `viewMode`，绝不跨模式强拽**）：
    - 若 `viewMode === 'date'`：调原 `onJumpToTrade(date, code, sectorCode)`，与线上完全一致（旧测试断言 `kv-stock` 为真等原样通过）。
    - 若 `viewMode === 'batch'`：
      - `kind === 'buy'`：找到 `buyIdx` 匹配 `trade.buyDate`（或 `indexAtOrBefore`）的批次，选中该批、`selectedLegIndex` 定位到 `trade` 在批内的位置、`kViewMode = 'stock'`、`initialWindow` 对准该批默认窗口（保证 `buyDate` 可见）。
      - `kind === 'sell'` 且找到该 trade 所属批次：选中该批、聚焦该股、`kViewMode = 'stock'`，确保 `sellDate` 在 K 线默认可视窗口内（默认窗口含 `batchEndIdx+5` 缓冲，天然覆盖已卖日期；受 `maxVisibleDate` 截断时以截断为准）。
      - `kind === 'event'`：优先选 `buyDate === date` 当天建仓的批次，其次选 `buyIdx <= dayIdx <= batchEndIdx` 覆盖该日的批次；找到则选中该批（不强制改 `kViewMode`），找不到则保持当前批次并轻提示「该日不属于任何批次持有期」。
      - 抽屉在跳转后可保持现有线上行为（现有 `TradesDrawer` 是否自动关闭沿用原样，不额外改动）。

### 9.3 切换方案 `planId` 时的批次状态重置

- 重新 `deriveBatches` 新方案批次；`selectedBatchIdx` 优先选与新方案相同 `buyDate` 的批次，否则 `min(prevBatchIdx, newLen - 1)`；`selectedLegIndex = 0`；`sectorViewCode` 设为该批 `mainSectorCode`；`kSpan/span` 等 K 线窗口通过递增 `initialWindow.token` 重置为新批次默认区间；时间轴滚至选中块可见。无批次时 `viewMode` 自动切为 `'date'`。

---

## 10. 测试与验收标准（可验证目标）

### 10.1 单元/组件测试（Vitest）

- **旧测试适配许可（明确裁决）**：允许在 `tests/app.test.tsx` 的公共渲染辅助函数（如 `renderAppReady`）中预置 `localStorage.setItem('br:viewMode:v1', 'date')` 或在首次渲染后点「按日期浏览」，**所有既有测试用例内部的断言与操作步骤一字不改**；原 `localStorage.clear()` 放在预置之前执行。批次模式默认行为与新交互在新建测试文件（如 `tests/batchModel.test.ts`、`tests/batchTimeline.test.tsx`、`tests/batchApp.test.tsx`）中覆盖。
- `batchModel.test.ts`：
  - 按 `buyDate` 分组、排序、编号；`type === 'board'` 交易不混入；价格缺失回退与等权回退正确。
  - 单腿与批次收益统一按价格比率计算（不受输入 `retNet` 是 `0.08` 还是 `8` 的影响）；贡献百分点之和等于批次总收益（容差 `1e-9`）；权重优先建仓金额加权、部分缺 `shares` 回退等权。
  - 跨期未平仓脏数据：`sellDate=null` 但 `sellPrice/retNet` 非空时被彻底忽略，按截止日最近收盘价算浮盈。
  - 极值计算验证「提前卖出份额锁定为现金躺平」的手算样例。
  - `computeMaskViewModel` 覆盖三类批次（类别 A/B/C）：重叠持有区间下（批 A 早买晚卖、批 B 晚买早卖，选中批 B 时批 A 属于类别 B 被遮持有、选中批 A 时批 B 属于类别 C 可见）判定严格按日期 `FIdx` 而非序号；类别 A 的输出不含任何个股代码/名称/腿数信息；`maxVisibleDate` 在 `maskFuture` 与 `hidePostSell` 组合下等于两者较小值。
- `BatchTimelinePanel.test.tsx`（jsdom）：
  - 点色块、点子条、点日历（0/1/多批分支）、重叠选择浮层计入 `OverlayContext`；拖拽位移 >5px 只改滚动不触发选中。
  - `maskFuture=true` 时类别 A 块不含 leg 数据属性与收益率文本，类别 B 子条右端不超过 `F` 的像素位置；类别 C（含当前批）正常渲染收益文本；「遮罩未来走势」 checkbox 文案存在。
- `KlineChart` 新增 props 测试：
  - 不传新 props 时 `data-span/data-ypan/data-shift` 与主图结构行为跟现有测试一致；
  - 传 `intervalBands`/`hideDayCursor` 渲染对应色带且无单日游标线；传 `maxVisibleDate` 后模拟右移、缩放、左键拖拽，断言可见最后一根 bar 日期 `<= maxVisibleDate`；
  - 左键二维拖拽改变 `data-shift` 与 `data-ypan`，且未聚焦普通滚轮仍不改变 `data-span`（红线回归保护）。

### 10.2 E2E（Playwright 真实 Chrome）

- 原 E2E 适配：`e2e/e2eEnv.ts` 公共打开辅助统一在准备阶段预置 `localStorage` 的 `viewMode` 偏好为 `'date'`（或加载后点击「按日期浏览」），**原 E2E 步骤与断言不改**。经核查，除 `openReportPage` 外还有 5 处直接 `goto` 页面也会默认进入批次模式，均只在测试准备处用同一 `addInitScript` 预置（key 不存在才写 `'date'`）：`e2e/lifecycle.spec.ts`（1 处 `page.goto`）、`e2e/offlineAndModals.spec.ts`（`fp.goto` 与 `lp.goto` 共 2 处）、`tests/offlineFileUrl.test.ts`（2 处 `page.goto`）。由于按日模式的 `maskFuture` 保持线上默认 `true` 不变，原按日盲测 E2E 无需额外补勾选遮罩。
- 新增批次模式 E2E：
  1. 默认（清空 localStorage）进入「按批次复盘」，1440×900 下批次时间轴包围盒 `bottom <= 900`。
  2. 「下一批」与 `ArrowRight` 切批次：左栏本批交易、K 线色带区间、B/S 标记、批次 KPI 同步更新；切批次后手动缩放/拖拽 K 线不被弹回，再切批次则自动重置默认窗口；`Space` 不触发自动播放。
  3. K 线滑动与缩放：左键上下左右拖拽改变 `data-shift`/`data-ypan`；聚焦后 `Ctrl+wheel` 缩放 `data-span`，聚焦后上下/左右滚轮改变 `data-ypan`/`data-shift`；未聚焦普通滚轮滚网页不拦截；`Esc` 退出聚焦。
  4. K 线副图与板块保留：卡内「+ 副图指标」弹窗勾选新副图后该副图出现在图中且可见副图数 `<= 3`（已达 3 个时最早副图被挤出，符合线上 `MAX_VIEW_SUBS=3`）且弹窗文案无「因子」；卡内 `chip-price-qfq` 前复权切换可用；点板块 chip 在 `stock` 模式下切到板块图，点个股卡再切回个股图，双图同屏下点板块只更新板块图、点个股只更新个股图。
  盲测 `maskFuture`：默认进入批次模式时「遮罩未来走势」未勾选（鸟瞰全为真实红绿柱）；手动勾选「遮罩未来走势」后，类别 A 未来批次的上层色块不显示收益数字与个股子条、下层缩略柱为统一灰柱；K 线右移拉不出 `batchEndDate` 之后的 bar；当前批次自身收益与 B/S 正常可见；取消勾选后恢复。
  6. 离线包（`file://` 直开、daemon 停止）：批次模式全流程可用、0 `pageerror`、0 失败请求。
  7. 层级自适应：无板块个股策略有 `sectorCode` 时可看板块对照、无 `sectorCode` 时只看个股；纯板块（`type==='board'` trades）与纯净值策略不出现批次切换、进入原按日期视图。

---

## 11. 我的代定默认值汇总（主人未逐项拍板，可否决）

以下决定由主控（作者）在 builder check 后拍定并写入本文档，**不是主人逐项确认过的**；主人看后可推翻任一项：

1. **收益口径**：单腿与批次收益统一用 `(exitOrLastPrice / entryPrice - 1) * 100` 价格比率计算，不消费单位未约定的 `retNet`（防百分数/小数差 100 倍）；权重优先在全部腿有 `shares` 时按建仓金额加权，否则统一等权并明示；`sellDate` 为空的腿忽略一切卖出字段，按截止日最近收盘价估值标「浮」。
2. **盲测遮罩语义（观察前沿 F = 当前批次结束日）**：当前选中批次自身完整可见；晚于 `F` 才结束的批次按「已建仓未完结（B）」和「未来建仓（A）」分别遮蔽收益数字与腿数/个股名单/未来卖出跨度；上下两层与 tooltip 同一标准；K 线 `maxVisibleDate` 取 `maskFuture` 与 `hidePostSell` 两条独立开关限制的较早日期（两个 checkbox 永不互相改写勾选状态）；盲测下传给 K 线的未来卖出字段做克隆置空双保险。
3. **首次打开默认选中第 1 批**（`selectedBatchIdx = 0`，与线上 `dayIdx=0` 起点一致）；切换方案优先保留同 `buyDate` 批次否则下标钳制。
4. **K 线工具栏不重复放「前复权/指标库/参数」**：这三项完整保留在 `KlineChart` 卡内原位置、原状态自治；外层工具栏只放三态显隐、排列、`隐藏卖后走势`、`复位批次视野` 与参考行业开关。主图 MA/EMA/BOLL 开关沿用卡内现有主图指标开关。
5. **K 线滑动**：新增左键二维拖拽平移（按下即聚焦，`4px` 阈值区分单击），保留线上聚焦态全套滚轮（`Ctrl/⌘` 缩放、`deltaX` 横移、`deltaY` 纵向 `yPan`）；未聚焦普通滚轮（含 Ctrl/⌘+滚轮）仍滚网页（主人已确认保留先聚焦规则）。
6. **板块选择联动**：维护单一 `sectorViewCode`，主图区最多同时 2 张图（绝不出现第 3 张参考行业图）；三态按钮在有任意板块代码来源时即显示（不受 `layerSector` 限制）。点板块 chip：`stock→sector`、`sector` 保持、`both` 保持仅换板块代码；点个股卡/子条/`↑`↓` 换股：`sector→stock`、`stock` 保持、`both` 保持仅换个股代码。
7. **K 线视觉**：批次模式不画单日游标竖线（`hideDayCursor=true`），只画 `batch/leg/idle` 三种色带与当前批次相关个股 B/S；批次显隐配置用独立 `:batch` 记忆 key。批次模式向 `KlineChart` 传可选 `subStagePerPaneH = 100`：副图舞台总高按显示副图数自适应（`N >= 1` 时 `20 + N * 100`，单 MACD 副图总高 120px，钉住多副图自动加高，`N = 0` 时 56），按日模式不传该 prop、副图舞台仍为 `STAGE_H`（290 等）不变。主人最新拍板轨道 `max-height: 200px` 优先完整展示多条泳道（前 3 泳道可同屏全露），因此展开时间轴 200px 轨道时 1440×900 首屏完整露出主图（290px）与副图 Tab，MACD 副图自约 y=870 起向下延伸，向下滚动约 100px 即可看全副图（不再以副图底边 ≤900 为硬约束）。个股 K 线 `payload.name` 缺失时依次从方案持仓/候选/成交/事件收集的 `stockNames`、行情库 `stock_basic`（`type=1` 股票，`BaostockDriver.lookupStockName`）补齐；标题与按日「当前个股」行在 `name === code` 时只显示一次代码（不显示 `600519（600519）`）。
8. **轨道参数**：默认 `pxPerDay = 22`（范围 18–76）；拖拽位移阈值 `5px` 区分点选；点色块横向已完全可见时不滚动、否则滚入居中（纵向超出可视区时自动最小滚动至可见）；无自动播放、空格不绑导航；批次模式遮罩开关在批次时间轴展开态顶部工具行内（文案「遮罩未来走势」），绑定独立 `batchMaskFuture` state、默认 `false`（按日模式 `maskFuture` 独立且仍默认 `true`）。
9. **视图模式持久化与纯板块/纯净值兜底**：`viewMode` 存 `localStorage` key `br:viewMode:v1`（无批次方案强制 `'date'` 且不显示切换）；旧 Vitest 与 E2E 允许在公共准备 helper 预置 `'date'` 而不改旧断言。`FactorCard` 保留在左栏底部且参考日期取聚焦腿建仓日。
10. **成交明细跳转**：`TradesDrawer` 新增 `onJumpTradeDetail` 结构化回调；尊重当前 `viewMode` 不强切（按日模式走原 `onJumpToTrade` 原逻辑）；批次模式下「看买点/看卖点」定位到所属批次并聚焦该股且 `kViewMode='stock'`，「事件跳转当日」优先定位当天建仓批次再定位覆盖批次、无匹配则提示。

## 12. 主人已确认的三项选择（2026-12-29 定稿）

主人在 builder check 后收到 3 个偏好问题并回复「按你推荐的来吧」，确认如下：

1. **保留「按批次复盘 / 按日期浏览」切换按钮**：顶栏左侧显示切换控件，默认「按批次复盘」并按 `br:viewMode:v1` 记忆；纯板块/纯净值等无个股批次的策略自动走按日期视图且不显示切换。
2. **批次模式「遮罩未来走势」默认关闭**：绑定独立 `batchMaskFuture` state 默认 `false`（刷新回 `false`）；原「按日期浏览」模式的 `maskFuture` 独立保持线上默认 `true` 不变。
3. **K 线滚轮保持先聚焦才接管**：未聚焦时所有滚轮（含 `Ctrl/⌘+滚轮`）均不拦截网页滚动；聚焦后滚轮缩放/横移/纵移全部生效；鼠标左键二维拖拽平移任何时刻可用（按下即自动聚焦）。

本设计文档已于 2026-12-29 获主人批准（「批准，写计划」），对应实施计划见 `docs/superpowers/plans/2026-12-29-batch-replay-mode.md`。
