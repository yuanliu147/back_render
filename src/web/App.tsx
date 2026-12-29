import React, { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Button, Checkbox, ConfigProvider, Empty, Modal, Segmented, Select, Spin, Tag, Tooltip, theme } from 'antd';
import { boardRanksForDate, topBoardsAt } from '../shared/sectorScores';
import { indexAtOrBefore, isBoardCode } from '../shared/dateCode';
import { candidatesAtDate, positionsAtDate } from '../shared/snapshots';
import type {
  CandidateItem,
  CandidateSnapshot,
  DailyRow,
  KBar,
  KlineKind,
  KlinePayload,
  Manifest,
  MarketPayload,
  PositionItem,
  PositionSnapshot,
  ReplayEvent,
  Trade,
} from '../shared/types';
import { KlineChart } from './kline/KlineChart';
import { TimelinePanel } from './timeAxis/TimelinePanel';
import { OverlayContext, useOverlayCounter } from './context/AppContexts';
import type { DataProvider } from './data/DataProvider';
import { MarketStrip } from './components/MarketStrip';
import { SelectionPanel } from './components/SelectionPanel';
import { FactorCard } from './components/FactorCard';
import { OverviewModal } from './components/OverviewModal';
import { TradesDrawer, type TradeJumpInfo } from './components/TradesDrawer';
import {
  alignMarketField,
  computeAccountMetrics,
  computeFactorCardData,
  findSectorCodeForStock,
  mergeMarketPayload,
} from './state/selectors';
import {
  buildSectorChips,
  computeBatchExtremes,
  computeBatchMaskView,
  computeBatchMaxVisibleDate,
  computeBatchReturns,
  computeBatchWindowDates,
  deriveBatches,
  findBatchForLeg,
  findBatchesCoveringDay,
  hasBoardSources,
  sanitizeTradesForMask,
} from './batch/batchModel';
import type { BatchReturnStats } from './batch/types';
import { BatchTimelinePanel } from './batch/BatchTimelinePanel';
import { BatchSummaryBar } from './batch/BatchSummaryBar';
import { BatchSidebar } from './batch/BatchSidebar';
import type { IntervalBand } from './kline/renderKline';

export interface AppProps {
  provider: DataProvider;
  initialRunId?: string;
}

type KViewMode = 'stock' | 'sector' | 'both';
type KArrange = 'side' | 'vertical';
type FocusKind = 'stock' | 'board';
type FocusedTarget = 'tl' | 'stock' | 'board' | 'ref' | 'refIdx' | null;
type ActiveModal = 'overview' | 'trades' | 'ds' | 'indexHs' | null;
type KlineEntry = KlinePayload | { missing: true; reason: string };

interface PlanDataState {
  daily: DailyRow[];
  positions: PositionSnapshot[];
  candidates: CandidateSnapshot[];
  events: ReplayEvent[];
  trades: Trade[];
}

const EMPTY_PLAN_DATA: PlanDataState = {
  daily: [],
  positions: [],
  candidates: [],
  events: [],
  trades: [],
};
const EMPTY_TRADES: Trade[] = [];
const EMPTY_POSITIONS: PositionSnapshot[] = [];

function resolveLayers(m: Manifest | null): { layerSector: boolean; layerStock: boolean } {
  if (!m || !m.layers) return { layerSector: true, layerStock: true };
  return { layerSector: m.layers.sector === true, layerStock: m.layers.stock === true };
}

function computeFallbackStock(
  pos: PositionItem[],
  cand: CandidateItem[],
  trades: Trade[],
): string | null {
  const pStock = pos.find((p) => p.type === 'stock');
  if (pStock) return pStock.code;
  const cStock = cand.find(
    (c) => (c.type === 'stock' || (!c.type && !isBoardCode(c.code))) && !isBoardCode(c.code),
  );
  if (cStock) return cStock.code;
  return trades.find((t) => t.type !== 'board')?.code ?? null;
}

function computeFallbackSector(
  m: Manifest,
  firstDate: string,
  pos: PositionItem[],
  cand: CandidateItem[],
): string | null {
  if (m.sectorScores) {
    const top1 = topBoardsAt(m.sectorScores, firstDate, 1)[0];
    if (top1?.code) return top1.code;
  }
  const pBoard = pos.find((p) => p.type === 'board');
  if (pBoard) return pBoard.code;
  const withSector = pos.find((p) => p.sectorCode);
  if (withSector?.sectorCode) return withSector.sectorCode;
  const cBoard = cand.find((c) => c.type === 'board');
  return cBoard?.code ?? null;
}

function isKlinePayload(v: KlineEntry | undefined): v is KlinePayload {
  return !!v && 'bars' in v && Array.isArray(v.bars);
}

function missingReasonOf(v: KlineEntry | undefined): string | null {
  return v && 'missing' in v ? v.reason : null;
}

const VIEW_MODE_STORAGE_KEY = 'br:viewMode:v1';

function readStoredViewMode(): 'batch' | 'date' {
  try {
    const v = window.localStorage.getItem(VIEW_MODE_STORAGE_KEY);
    return v === 'date' ? 'date' : 'batch';
  } catch {
    return 'batch';
  }
}

function writeStoredViewMode(v: 'batch' | 'date'): void {
  try {
    window.localStorage.setItem(VIEW_MODE_STORAGE_KEY, v);
  } catch {
    // localStorage 不可用时忽略持久化失败
  }
}

function closeAtOrBeforeDate(
  map: Record<string, number | null> | undefined,
  date: string,
): number | null {
  if (!map) return null;
  let bestDate: string | null = null;
  let bestVal: number | null = null;
  for (const [d, v] of Object.entries(map)) {
    if (d <= date && v != null && v > 0 && (bestDate == null || d > bestDate)) {
      bestDate = d;
      bestVal = v;
    }
  }
  return bestVal;
}

interface ErrorBoundaryProps {
  onError: (msg: string) => void;
  children: React.ReactNode;
}

class AppErrorBoundary extends React.Component<
  ErrorBoundaryProps,
  { hasError: boolean; message: string }
> {
  state = { hasError: false, message: '' };

  static getDerivedStateFromError(err: unknown) {
    return { hasError: true, message: err instanceof Error ? err.message : String(err) };
  }

  componentDidCatch(err: unknown): void {
    this.props.onError(err instanceof Error ? err.message : String(err));
  }

  render(): React.ReactNode {
    if (this.state.hasError) {
      return (
        <div
          style={{
            margin: 40,
            padding: 24,
            background: '#131c2e',
            border: '1px solid #f04b5f',
            borderRadius: 8,
            color: '#e5ecf6',
          }}
        >
          <h3 style={{ marginTop: 0 }}>页面渲染出现异常（已拦截，避免白屏）</h3>
          <p style={{ color: '#8fa1bd' }}>{this.state.message}</p>
          <Button
            type="primary"
            onClick={() => this.setState({ hasError: false, message: '' })}
          >
            重试
          </Button>
        </div>
      );
    }
    return this.props.children;
  }
}

function DataSourcesModal({
  open,
  manifest,
  onClose,
}: {
  open: boolean;
  manifest: Manifest;
  onClose: () => void;
}) {
  useOverlayCounter(open);
  const sources = Object.entries(manifest.dataSources ?? {});
  return (
    <Modal open={open} title="数据与数据源" onCancel={onClose} footer={null} width={720}>
      <div data-testid="data-sources-modal">
        <div style={{ marginBottom: 12 }}>
          <Tag color="blue">盲测截止 {manifest.dataEndDate}</Tag>
          <span className="br-muted">全部策略数据与行情均不超过该截止日</span>
        </div>
        {sources.length === 0 ? (
          <p className="br-muted">未提供数据源角色配置摘要</p>
        ) : (
          <ul style={{ paddingLeft: 18, lineHeight: 2.1, margin: 0 }}>
            {sources.map(([role, spec]) => (
              <li key={role}>
                <Tag>{role}</Tag>类型（type）：<code>{spec?.type ?? '--'}</code>；路径（path）：
                <code>{spec?.path ?? '--'}</code>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Modal>
  );
}

function IndexKlineModal(props: {
  open: boolean;
  curDate: string;
  payload: KlinePayload | null;
  missingReason: string | null;
  loading: boolean;
  maskFuture: boolean;
  focused: boolean;
  onFocus: () => void;
  onBlur: () => void;
  onClose: () => void;
}) {
  useOverlayCounter(props.open);
  const { overlayCount } = useContext(OverlayContext);
  return (
    <Modal
      open={props.open}
      title="沪深300 指数 K 线"
      onCancel={props.onClose}
      footer={null}
      width={960}
    >
      <div>
        <KlineChart
          instanceKey="modal-index-hs300"
          kind="index"
          code="sh.000300"
          payload={props.payload}
          loading={props.loading}
          missingReason={props.missingReason}
          maskFuture={props.maskFuture}
          isBoard={false}
          trades={EMPTY_TRADES}
          positions={EMPTY_POSITIONS}
          curDate={props.curDate}
          focused={props.focused}
          onFocus={props.onFocus}
          onBlur={props.onBlur}
          shortcutsSuspended={overlayCount > 0}
          testId="index-hs-modal-kline"
        />
      </div>
    </Modal>
  );
}

export function App(props: AppProps) {
  const [overlayCount, setOverlayCount] = useState(0);
  const [errors, setErrors] = useState<string[]>([]);
  const registerOverlay = useCallback(
    (d: number) => setOverlayCount((c) => Math.max(0, c + d)),
    [],
  );
  const pushError = useCallback((msg: string) => {
    setErrors((prev) => [...prev.slice(-49), msg]);
  }, []);

  useEffect(() => {
    const onErr = (e: ErrorEvent) => {
      e.preventDefault?.();
      pushError(e.message || String(e.error || '未知运行错误'));
    };
    const onRej = (e: PromiseRejectionEvent) => {
      e.preventDefault?.();
      pushError(
        e.reason instanceof Error ? e.reason.message : String(e.reason ?? '未处理的异步异常'),
      );
    };
    window.addEventListener('error', onErr);
    window.addEventListener('unhandledrejection', onRej);
    return () => {
      window.removeEventListener('error', onErr);
      window.removeEventListener('unhandledrejection', onRej);
    };
  }, [pushError]);

  const overlayValue = useMemo(
    () => ({ overlayCount, registerOverlay }),
    [overlayCount, registerOverlay],
  );

  return (
    <ConfigProvider
      theme={{
        algorithm: theme.darkAlgorithm,
        token: {
          colorBgBase: '#0b1220',
          colorBgContainer: '#131c2e',
          colorBgElevated: '#1a2540',
          colorBorder: '#263350',
          colorText: '#e5ecf6',
          colorTextSecondary: '#8fa1bd',
          colorPrimary: '#38bdf8',
          borderRadius: 6,
        },
      }}
    >
      <OverlayContext.Provider value={overlayValue}>
        <AppErrorBoundary onError={pushError}>
          <AppInner provider={props.provider} initialRunId={props.initialRunId} />
        </AppErrorBoundary>
        {errors.length > 0 && (
          <details
            data-testid="error-badge"
            style={{
              position: 'fixed',
              right: 12,
              bottom: 12,
              zIndex: 3000,
              background: '#1a2540',
              border: '1px solid #f04b5f',
              borderRadius: 6,
              padding: '6px 10px',
              color: '#e5ecf6',
              maxWidth: 360,
              fontSize: 12,
              boxShadow: '0 4px 16px rgba(0,0,0,0.4)',
            }}
          >
            <summary style={{ cursor: 'pointer', color: '#f04b5f' }}>
              运行异常 ({errors.length})
            </summary>
            <ul style={{ margin: '6px 0 0', paddingLeft: 18, maxHeight: 200, overflow: 'auto' }}>
              {errors.map((m, i) => (
                <li key={i}>{m}</li>
              ))}
            </ul>
          </details>
        )}
      </OverlayContext.Provider>
    </ConfigProvider>
  );
}

function AppInner(props: AppProps) {
  const { provider } = props;
  const { overlayCount } = useContext(OverlayContext);

  const [manifest, setManifest] = useState<Manifest | null>(null);
  const [manifestError, setManifestError] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [activePlanId, setActivePlanId] = useState('');
  const [planData, setPlanData] = useState<PlanDataState>(EMPTY_PLAN_DATA);
  const [planLoading, setPlanLoading] = useState(false);
  const [planError, setPlanError] = useState<string | null>(null);

  const [dayIdx, setDayIdx] = useState(0);
  const [focusStockCode, setFocusStockCode] = useState<string | null>(null);
  const [focusSectorCode, setFocusSectorCode] = useState<string | null>(null);
  const [focusKind, setFocusKind] = useState<FocusKind>('stock');
  const [kViewMode, setKViewMode] = useState<KViewMode>('stock');
  const [kArrange, setKArrange] = useState<KArrange>('side');
  const [showRefSector, setShowRefSector] = useState(false);
  const [maskFuture, setMaskFuture] = useState(true);
  const [expanded, setExpanded] = useState(true);
  const [playing, setPlaying] = useState(false);
  const [speedMs, setSpeedMs] = useState(150);
  const [focusedTarget, setFocusedTarget] = useState<FocusedTarget>(null);
  const [activeModal, setActiveModal] = useState<ActiveModal>(null);

  // 批次复盘专属状态（与按日模式 focus/day/kView/mask state 完全隔离）
  const [viewMode, setViewMode] = useState<'batch' | 'date'>(readStoredViewMode);
  const [batchMaskFuture, setBatchMaskFuture] = useState(false);
  const [batchIdx, setBatchIdx] = useState(0);
  const [batchLegIdx, setBatchLegIdx] = useState(0);
  const [batchKViewMode, setBatchKViewMode] = useState<KViewMode>('stock');
  const [hidePostSell, setHidePostSell] = useState(false);
  const [batchWinToken, setBatchWinToken] = useState(1);
  const [batchHint, setBatchHint] = useState<string | null>(null);
  const [batchRefSectorOn, setBatchRefSectorOn] = useState(false);
  const [batchFocusStock, setBatchFocusStock] = useState<string | null>(null);
  const [batchSectorView, setBatchSectorView] = useState<string | null>(null);
  const [batchClosesState, setBatchClosesState] = useState<{
    key: string;
    closesByCode: Record<string, Record<string, number | null>>;
    lastClose: Record<string, number | null>;
  }>({ key: '', closesByCode: {}, lastClose: {} });
  const loadedPlanIdRef = useRef('');

  const [klineMap, setKlineMap] = useState<Record<string, KlineEntry>>({});
  const [dailyClosesState, setDailyClosesState] = useState<{
    key: string;
    values: Record<string, number | null>;
  }>({ key: '', values: {} });
  const [market, setMarket] = useState<MarketPayload | null>(null);
  const [marketTick, setMarketTick] = useState(0);

  const dates = useMemo(() => planData.daily.map((r) => r.date), [planData.daily]);
  const safeDayIdx =
    dates.length === 0 ? 0 : Math.max(0, Math.min(dates.length - 1, dayIdx));
  const curDate = dates[safeDayIdx] ?? manifest?.dataEndDate ?? '';

  // refs 供异步回调读取最新值而不扩大 effect 依赖
  const dailyDatesRef = useRef<string[]>(dates);
  dailyDatesRef.current = dates;
  const dayIdxRef = useRef(dayIdx);
  dayIdxRef.current = dayIdx;
  const focusStockCodeRef = useRef(focusStockCode);
  focusStockCodeRef.current = focusStockCode;
  const focusSectorCodeRef = useRef(focusSectorCode);
  focusSectorCodeRef.current = focusSectorCode;
  const activePlanRef = useRef(activePlanId);
  activePlanRef.current = activePlanId;
  const klineMapRef = useRef(klineMap);
  klineMapRef.current = klineMap;
  const mountedRef = useRef(true);
  const inflightKlineRef = useRef(new Map<string, Promise<unknown>>());
  const initFocusDoneRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // 方案切换时同步清空 market 与 klineMap（render 期间派生重置，保证本轮 effects 即看到空缓存）
  const [prevPlanId, setPrevPlanId] = useState(activePlanId);
  if (prevPlanId !== activePlanId) {
    setPrevPlanId(activePlanId);
    setMarket(null);
    setKlineMap({});
  }

  // 1. Manifest 加载
  useEffect(() => {
    let cancelled = false;
    setManifestError(null);
    provider
      .loadManifest()
      .then((m) => {
        if (cancelled) return;
        setManifest(m);
        const def =
          m.defaultPlan && m.plans.some((p) => p.id === m.defaultPlan)
            ? m.defaultPlan
            : (m.plans[0]?.id ?? '');
        setActivePlanId(def);
      })
      .catch((err) => {
        if (cancelled) return;
        setManifestError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      cancelled = true;
    };
  }, [provider, reloadNonce]);

  // 2. 当前方案 5 类数据加载与方案切换保留规则
  useEffect(() => {
    if (!manifest || !activePlanId) return;
    let cancelled = false;
    setPlanLoading(true);
    setPlanError(null);
    const layersInfo = resolveLayers(manifest);

    Promise.all([
      provider.loadPlanData<DailyRow[]>('daily', activePlanId),
      provider.loadPlanData<PositionSnapshot[]>('positions', activePlanId),
      provider.loadPlanData<CandidateSnapshot[]>('candidates', activePlanId),
      provider.loadPlanData<ReplayEvent[]>('events', activePlanId),
      provider.loadPlanData<Trade[]>('trades', activePlanId),
    ])
      .then(([daily, positions, candidates, events, trades]) => {
        if (cancelled) return;
        const dArr = Array.isArray(daily) ? daily : [];
        const pArr = Array.isArray(positions) ? positions : [];
        const cArr = Array.isArray(candidates) ? candidates : [];
        const eArr = Array.isArray(events) ? events : [];
        const tArr = Array.isArray(trades) ? trades : [];
        setPlanData({
          daily: dArr,
          positions: pArr,
          candidates: cArr,
          events: eArr,
          trades: tArr,
        });

        const newDates = dArr.map((r) => r.date);
        const prevDate = dailyDatesRef.current[dayIdxRef.current];

        if (!initFocusDoneRef.current) {
          initFocusDoneRef.current = true;
          const firstDate = newDates[0] ?? manifest.startDate ?? '';
          const initPos = positionsAtDate(pArr, firstDate);
          const initCand = candidatesAtDate(cArr, firstDate);
          setFocusStockCode(computeFallbackStock(initPos, initCand, tArr));
          setFocusSectorCode(computeFallbackSector(manifest, firstDate, initPos, initCand));
          setFocusKind(layersInfo.layerStock ? 'stock' : 'board');
          setKViewMode(!layersInfo.layerStock && layersInfo.layerSector ? 'sector' : 'stock');
          setDayIdx(0);
        } else {
          let resolvedDayIdx = 0;
          if (newDates.length > 0) {
            if (prevDate) {
              const exact = newDates.indexOf(prevDate);
              const near = exact >= 0 ? exact : indexAtOrBefore(newDates, prevDate);
              resolvedDayIdx = near >= 0 ? near : 0;
            } else {
              resolvedDayIdx = Math.min(dayIdxRef.current, newDates.length - 1);
            }
          }
          setDayIdx(resolvedDayIdx);

          const targetDate = newDates[resolvedDayIdx] ?? newDates[0] ?? '';
          if (focusStockCodeRef.current == null && layersInfo.layerStock) {
            const s = computeFallbackStock(
              positionsAtDate(pArr, targetDate),
              candidatesAtDate(cArr, targetDate),
              tArr,
            );
            if (s) setFocusStockCode(s);
          }
          if (focusSectorCodeRef.current == null && layersInfo.layerSector) {
            const b = computeFallbackSector(
              manifest,
              targetDate,
              positionsAtDate(pArr, targetDate),
              candidatesAtDate(cArr, targetDate),
            );
            if (b) setFocusSectorCode(b);
          }
        }
        if (!layersInfo.layerStock && layersInfo.layerSector) setFocusKind('board');
        else if (layersInfo.layerStock && !layersInfo.layerSector) setFocusKind('stock');
        loadedPlanIdRef.current = activePlanId;
        setPlanLoading(false);
      })
      .catch((err) => {
        if (cancelled) return;
        setPlanLoading(false);
        setPlanError(err instanceof Error ? err.message : String(err));
      });

    return () => {
      cancelled = true;
    };
  }, [provider, manifest, activePlanId]);

  // 3. MarketPayload 加载与 partial 1.5s 轮询（partial=false 后绝不产生 timer）
  const needsMarket = market == null || market.partial === true;
  useEffect(() => {
    if (!activePlanId || !needsMarket) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    provider
      .loadMarket(activePlanId, curDate || undefined)
      .then((next) => {
        if (cancelled || !next || !Array.isArray(next.dates)) return;
        setMarket((prev) => mergeMarketPayload(prev, next));
        if (next.partial === true) {
          timer = setTimeout(() => {
            if (!cancelled) setMarketTick((t) => t + 1);
          }, 1500);
        }
      })
      .catch(() => {
        // 市场数据暂缺不阻塞主页面；切日期或方案会自然重试
      });
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [provider, activePlanId, curDate, needsMarket, marketTick]);

  // 4. K 线按需加载与缓存
  const refSectorCode = useMemo(
    () => findSectorCodeForStock(focusStockCode, planData.positions, planData.trades),
    [focusStockCode, planData.positions, planData.trades],
  );

  // 批次复盘派生（须在 klineTargets useMemo 之前声明避免 TDZ）
  const batches = useMemo(
    () =>
      manifest && dates.length
        ? deriveBatches(planData.trades, dates, manifest.dataEndDate, manifest.sectorScores)
        : [],
    [planData.trades, dates, manifest],
  );
  const safeBatchIdx =
    batches.length === 0 ? 0 : Math.max(0, Math.min(batches.length - 1, batchIdx));
  const curBatch = batches[safeBatchIdx] ?? null;
  const safeBatchLegIdx =
    curBatch && curBatch.legs.length > 0
      ? Math.max(0, Math.min(curBatch.legs.length - 1, batchLegIdx))
      : 0;
  const focusLeg = curBatch ? (curBatch.legs[safeBatchLegIdx] ?? null) : null;
  const effBatchFocusStock = batchFocusStock ?? curBatch?.legs[0]?.code ?? null;
  const effectiveViewMode: 'batch' | 'date' = batches.length === 0 ? 'date' : viewMode;
  const showBatchSectors = useMemo(
    () => (manifest ? hasBoardSources(batches, manifest, planData.positions) : false),
    [batches, manifest, planData.positions],
  );
  const effBatchKViewMode: KViewMode = showBatchSectors ? batchKViewMode : 'stock';
  const batchRefSectorCode = useMemo(
    () =>
      findSectorCodeForStock(batchFocusStock, planData.positions, planData.trades) ??
      refSectorCode,
    [batchFocusStock, planData.positions, planData.trades, refSectorCode],
  );
  const batchSectorChips = useMemo(
    () => (curBatch && manifest ? buildSectorChips(curBatch, manifest.sectorScores, manifest.sectorUniverse) : []),
    [curBatch, manifest],
  );

  const batchIdxRef = useRef(batchIdx);
  batchIdxRef.current = batchIdx;
  const lastBatchInitRef = useRef<{
    planId: string;
    trades: Trade[];
    batchIdx: number;
    buyDate: string;
  } | null>(null);
  const selectedBuyDateRef = useRef<string>('');

  useEffect(() => {
    if (loadedPlanIdRef.current !== activePlanId || batches.length === 0) return;
    const prev = lastBatchInitRef.current;
    if (prev && prev.planId === activePlanId && prev.trades === planData.trades) return;
    const lastBuy = selectedBuyDateRef.current;
    const targetIdx = !prev
      ? 0
      : (() => {
          const sameDate = lastBuy ? batches.findIndex((b) => b.buyDate === lastBuy) : -1;
          return sameDate >= 0 ? sameDate : Math.min(batchIdxRef.current, batches.length - 1);
        })();
    const clampedTarget = Math.max(0, Math.min(batches.length - 1, targetIdx));
    const tb = batches[clampedTarget];
    lastBatchInitRef.current = {
      planId: activePlanId,
      trades: planData.trades,
      batchIdx: clampedTarget,
      buyDate: tb.buyDate,
    };
    selectedBuyDateRef.current = tb.buyDate;
    setBatchIdx(clampedTarget);
    setBatchLegIdx(0);
    setBatchFocusStock(tb.legs[0]?.code ?? null);
    setBatchSectorView(tb.mainSectorCode);
    setBatchWinToken((t) => t + 1);
  }, [activePlanId, batches, planData.trades]);

  const selectBatchTarget = useCallback(
    (bIdx: number, legIdx: number, mode: 'batch' | 'leg') => {
      const b = batches[bIdx];
      if (!b) return;
      selectedBuyDateRef.current = b.buyDate;
      const clampedLegIdx = b.legs.length
        ? Math.max(0, Math.min(b.legs.length - 1, legIdx))
        : 0;
      const leg = b.legs[clampedLegIdx];
      setBatchIdx(bIdx);
      setBatchLegIdx(leg ? leg.legIndex : 0);
      if (leg) setBatchFocusStock(leg.code);
      setBatchSectorView(b.mainSectorCode);
      setBatchRefSectorOn(false);
      setBatchKViewMode((prev) => (mode === 'leg' && prev === 'sector' ? 'stock' : prev));
      setBatchWinToken((t) => t + 1);
      setBatchHint(null);
    },
    [batches],
  );

  const handleSelectBatchLeg = useCallback(
    (legIdx: number) => {
      const b = batches[safeBatchIdx];
      if (!b || b.legs.length === 0) return;
      const clamped = b.legs[Math.max(0, Math.min(b.legs.length - 1, legIdx))];
      if (!clamped) return;
      setBatchLegIdx(clamped.legIndex);
      setBatchFocusStock(clamped.code);
      setBatchKViewMode((prev) => (prev === 'sector' ? 'stock' : prev));
      setBatchHint(null);
    },
    [batches, safeBatchIdx],
  );

  const onSelectSectorChip = useCallback((code: string) => {
    setBatchSectorView(code);
    setBatchRefSectorOn(false);
    setBatchKViewMode((prev) => (prev === 'stock' ? 'sector' : prev));
    setBatchHint(null);
  }, []);

  const toggleBatchRefSector = useCallback(() => {
    if (!batchRefSectorOn) {
      if (!batchRefSectorCode) return;
      setBatchRefSectorOn(true);
      setBatchSectorView(batchRefSectorCode);
      setBatchKViewMode('both');
      setBatchHint(null);
    } else {
      setBatchRefSectorOn(false);
      setBatchSectorView(curBatch?.mainSectorCode ?? null);
      setBatchKViewMode('stock');
    }
  }, [batchRefSectorOn, batchRefSectorCode, curBatch?.mainSectorCode]);

  const handleViewModeChange = useCallback((m: 'batch' | 'date') => {
    setViewMode(m);
    writeStoredViewMode(m);
  }, []);

  const klineTargets = useMemo(() => {
    const out: { kind: KlineKind; code: string; key: string }[] = [];
    const seen = new Set<string>();
    const push = (kind: KlineKind, code: string | null) => {
      if (!code) return;
      const key = `${kind}:${code}`;
      if (seen.has(key)) return;
      seen.add(key);
      out.push({ kind, code, key });
    };
    push('index', 'sh.000300');
    push('stock', focusStockCode);
    push('board', focusSectorCode);
    if (showRefSector && refSectorCode) push('board', refSectorCode);
    if (effectiveViewMode === 'batch') {
      push('stock', effBatchFocusStock);
      push('board', batchSectorView);
      push('board', curBatch?.mainSectorCode ?? null);
      if (batchRefSectorOn && batchRefSectorCode) push('board', batchRefSectorCode);
    }
    return out;
  }, [
    focusStockCode,
    focusSectorCode,
    showRefSector,
    refSectorCode,
    effectiveViewMode,
    effBatchFocusStock,
    batchSectorView,
    curBatch?.mainSectorCode,
    batchRefSectorOn,
    batchRefSectorCode,
  ]);

  const targetKeysSig = klineTargets.map((t) => t.key).join('|');
  useEffect(() => {
    const planAtStart = activePlanId;
    for (const t of klineTargets) {
      if (klineMapRef.current[t.key] !== undefined) continue;
      const inflightKey = `${planAtStart}|${t.key}`;
      if (inflightKlineRef.current.has(inflightKey)) continue;
      const p = provider
        .loadKline(t.kind, t.code)
        .then((res) => {
          if (!mountedRef.current || activePlanRef.current !== planAtStart) return;
          setKlineMap((prev) => (prev[t.key] !== undefined ? prev : { ...prev, [t.key]: res }));
        })
        .catch((err) => {
          if (!mountedRef.current || activePlanRef.current !== planAtStart) return;
          const entry: KlineEntry = {
            missing: true,
            reason: `行情加载失败：${err instanceof Error ? err.message : String(err)}`,
          };
          setKlineMap((prev) => (prev[t.key] !== undefined ? prev : { ...prev, [t.key]: entry }));
        })
        .finally(() => {
          inflightKlineRef.current.delete(inflightKey);
        });
      inflightKlineRef.current.set(inflightKey, p);
    }
    // 依赖序列 key 签名，已缓存项在循环内跳过
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [provider, activePlanId, targetKeysSig, showRefSector, refSectorCode]);

  // 5. 全局快捷键（overlayCount>0 或输入框聚焦时直接忽略）
  const dailyLen = dates.length;
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (overlayCount > 0) return;
      const t = e.target as HTMLElement | null;
      if (t) {
        const tag = t.tagName;
        if (
          tag === 'INPUT' ||
          tag === 'TEXTAREA' ||
          tag === 'SELECT' ||
          t.isContentEditable
        ) {
          return;
        }
      }
      if (e.key === 't' || e.key === 'T') {
        setExpanded((v) => !v);
      } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        if (effectiveViewMode === 'batch') {
          e.preventDefault();
          if (batches.length > 0) {
            const nextIdx =
              e.key === 'ArrowLeft'
                ? Math.max(0, safeBatchIdx - 1)
                : Math.min(batches.length - 1, safeBatchIdx + 1);
            selectBatchTarget(nextIdx, 0, 'batch');
          }
        } else if (e.key === 'ArrowLeft') {
          setPlaying(false);
          setDayIdx((i) => Math.max(0, i - 1));
        } else {
          setPlaying(false);
          setDayIdx((i) => Math.min(Math.max(0, dailyLen - 1), i + 1));
        }
      } else if (
        (e.key === 'ArrowUp' || e.key === 'ArrowDown') &&
        effectiveViewMode === 'batch' &&
        curBatch &&
        curBatch.legs.length > 0
      ) {
        e.preventDefault();
        const n = curBatch.legs.length;
        const nextLeg =
          e.key === 'ArrowUp'
            ? (safeBatchLegIdx - 1 + n) % n
            : (safeBatchLegIdx + 1) % n;
        handleSelectBatchLeg(nextLeg);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    overlayCount,
    dailyLen,
    effectiveViewMode,
    batches.length,
    safeBatchIdx,
    safeBatchLegIdx,
    curBatch,
    selectBatchTarget,
    handleSelectBatchLeg,
  ]);

  // ===== 派生数据 =====
  const layersInfo = resolveLayers(manifest);
  const { layerSector, layerStock } = layersInfo;

  const account = useMemo(() => {
    if (!manifest) return computeAccountMetrics([], 0, 0);
    return computeAccountMetrics(planData.daily, safeDayIdx, manifest.initCash);
  }, [planData.daily, safeDayIdx, manifest]);

  const klinePayloadOf = (key: string): KlinePayload | null => {
    const e = klineMap[key];
    return isKlinePayload(e) ? e : null;
  };
  const klineLoadingOf = (key: string): boolean => klineMap[key] === undefined;

  const stockEntryKey = focusStockCode ? `stock:${focusStockCode}` : '';
  const boardEntryKey = focusSectorCode ? `board:${focusSectorCode}` : '';
  const refEntryKey = refSectorCode ? `board:${refSectorCode}` : '';
  const hs300Key = 'index:sh.000300';

  const factorCard = useMemo(() => {
    const isBoardTarget =
      (focusKind === 'board' && !!focusSectorCode) ||
      (!layerStock && layerSector && !!focusSectorCode);
    const targetKind: FocusKind = isBoardTarget ? 'board' : 'stock';
    const targetCode = isBoardTarget ? focusSectorCode : focusStockCode;
    const posList = positionsAtDate(planData.positions, curDate);
    const candList = candidatesAtDate(planData.candidates, curDate);
    const item = targetCode ? posList.find((p) => p.code === targetCode) : undefined;
    const candidate = targetCode ? candList.find((c) => c.code === targetCode) : undefined;
    const entry = targetCode ? klineMap[`${targetKind}:${targetCode}`] : undefined;
    const payload = isKlinePayload(entry) ? entry : null;
    const barsAligned: (KBar | null)[] = payload ? payload.bars : [];
    const inspectIdx = payload ? indexAtOrBefore(payload.dates, curDate) : -1;

    let rank: number | null = null;
    if (targetKind === 'board' && targetCode) {
      if (manifest?.sectorScores) {
        rank = boardRanksForDate(manifest.sectorScores, curDate).get(targetCode) ?? null;
      }
      if (rank == null && payload?.extra?.rank && inspectIdx >= 0) {
        rank = payload.extra.rank[inspectIdx] ?? null;
      }
    }

    const base = computeFactorCardData({
      item,
      candidate,
      barsAligned,
      inspectIdx,
      kind: targetKind,
      rank,
    });
    const uniName = targetCode
      ? manifest?.sectorUniverse?.find((u) => u.code === targetCode)?.name
      : undefined;
    const name = item?.name || candidate?.name || payload?.name || uniName || '';
    const title = targetCode ? (name ? `${name}（${targetCode}）` : targetCode) : '未选择标的';
    return {
      data: { ...base, title },
      statusNote: item?.statusNote ?? null,
    };
  }, [
    focusKind,
    focusSectorCode,
    focusStockCode,
    layerStock,
    layerSector,
    planData.positions,
    planData.candidates,
    curDate,
    klineMap,
    manifest,
  ]);

  const posToday = useMemo(
    () => positionsAtDate(planData.positions, curDate),
    [planData.positions, curDate],
  );
  const heldStockCodes = useMemo(
    () => Array.from(new Set(posToday.filter((p) => p.type !== 'board').map((p) => p.code))).sort(),
    [posToday],
  );
  const heldCodesKey = heldStockCodes.join(',');
  const closesRequestKey = `${activePlanId}|${curDate}|${heldCodesKey}`;
  useEffect(() => {
    let cancelled = false;
    setDailyClosesState({ key: closesRequestKey, values: {} });
    if (!activePlanId || !curDate || heldStockCodes.length === 0) {
      return () => {
        cancelled = true;
      };
    }
    provider
      .loadDailyCloses(heldStockCodes, curDate)
      .then((values) => {
        if (!cancelled) setDailyClosesState({ key: closesRequestKey, values });
      })
      .catch(() => {
        if (!cancelled) setDailyClosesState({ key: closesRequestKey, values: {} });
      });
    return () => {
      cancelled = true;
    };
  }, [provider, activePlanId, curDate, heldCodesKey, closesRequestKey]);
  const closesMap = dailyClosesState.key === closesRequestKey ? dailyClosesState.values : {};

  const isStockHeldToday = useMemo(
    () => !!focusStockCode && posToday.some((p) => p.type !== 'board' && p.code === focusStockCode),
    [posToday, focusStockCode],
  );

  const klineCloses = useMemo(() => {
    const out: Record<string, number | null> = {};
    for (const [k, v] of Object.entries(klineMap)) {
      if (!k.startsWith('stock:') || !isKlinePayload(v)) continue;
      const code = k.slice('stock:'.length);
      const idx = indexAtOrBefore(v.dates, curDate);
      out[code] = idx >= 0 ? (v.bars[idx]?.close ?? null) : null;
    }
    return out;
  }, [klineMap, curDate]);

  const hs300Closes = useMemo(() => alignMarketField(market, 'hs300Close', dates), [market, dates]);

  const timelineSeries = useMemo(() => {
    const daily = planData.daily;
    const baseNav =
      manifest && manifest.initCash > 0
        ? manifest.initCash
        : (daily.find((r) => typeof r.equity === 'number' && Number.isFinite(r.equity) && r.equity > 0)?.equity ?? 1);
    const equityNavs = daily.map((r) =>
      typeof r.equity === 'number' && Number.isFinite(r.equity) && baseNav ? r.equity / baseNav : null,
    );
    const hsClose = hs300Closes;
    const firstHs = hsClose.find((v): v is number => v != null && v > 0) ?? null;
    const hs300Navs = hsClose.map((v) =>
      v != null && firstHs ? v / firstHs : null,
    );
    const posRatios = daily.map(
      (r) => r.posRatio ?? (r.cash != null && r.equity != null && r.equity > 0 ? 1 - r.cash / r.equity : null),
    );
    let peak = 0;
    const drawdowns = daily.map((r) => {
      if (typeof r.equity !== 'number' || !Number.isFinite(r.equity)) return null;
      if (r.equity > peak) peak = r.equity;
      return peak > 0 ? Math.min(0, r.equity / peak - 1) : 0;
    });
    const marketAmtYi = alignMarketField(market, 'totalAmt', dates);
    return { equityNavs, hs300Navs, posRatios, drawdowns, marketAmtYi };
  }, [planData.daily, manifest, market, dates, hs300Closes]);

  const tradeMarkers = useMemo(() => {
    const out: { dayIdx: number; side: 'buy' | 'sell' }[] = [];
    for (const t of planData.trades) {
      const bi = dates.indexOf(t.buyDate);
      if (bi >= 0) out.push({ dayIdx: bi, side: 'buy' });
      if (t.sellDate) {
        const si = dates.indexOf(t.sellDate);
        if (si >= 0) out.push({ dayIdx: si, side: 'sell' });
      }
    }
    return out;
  }, [planData.trades, dates]);

  // ===== 批次模式收益估值、极值、基准区间与窗口派生 =====
  const batchLegCodesSig = useMemo(
    () => (curBatch ? Array.from(new Set(curBatch.legs.map((l) => l.code))).sort().join(',') : ''),
    [curBatch],
  );
  const batchClosesKey = `${activePlanId}|${curBatch?.id ?? ''}|${batchLegCodesSig}`;

  useEffect(() => {
    if (effectiveViewMode !== 'batch' || !curBatch || !batchLegCodesSig) return;
    let cancelled = false;
    const codes = batchLegCodesSig.split(',').filter(Boolean);
    const endDate = curBatch.batchEndDate;

    const klinePromise = Promise.all(
      codes.map((code) => {
        const cached = klineMapRef.current[`stock:${code}`];
        if (isKlinePayload(cached)) return Promise.resolve<KlinePayload | null>(cached);
        return provider
          .loadKline('stock', code)
          .then((res) => (isKlinePayload(res) ? res : null), () => null);
      }),
    );
    const dailyPromise = provider
      .loadDailyCloses(codes, endDate)
      .catch(() => ({}) as Record<string, number | null>);

    Promise.all([klinePromise, dailyPromise])
      .then(([payloads, dailyMap]) => {
        if (cancelled) return;
        const closesByCode: Record<string, Record<string, number | null>> = {};
        payloads.forEach((p, i) => {
          const map: Record<string, number | null> = {};
          if (p) {
            for (let j = 0; j < p.dates.length; j++) {
              map[p.dates[j]] = p.bars[j]?.close ?? null;
            }
          }
          closesByCode[codes[i]] = map;
        });
        const lastClose: Record<string, number | null> = {};
        for (const code of codes) {
          const dc = dailyMap ? dailyMap[code] : undefined;
          lastClose[code] =
            dc != null && dc > 0 ? dc : closeAtOrBeforeDate(closesByCode[code], endDate);
        }
        if (!cancelled) {
          setBatchClosesState({ key: batchClosesKey, closesByCode, lastClose });
        }
      })
      .catch(() => {
        // 单项加载已在内部兜底，此处防御性忽略
      });

    return () => {
      cancelled = true;
    };
  }, [
    provider,
    activePlanId,
    curBatch?.id,
    curBatch?.batchEndDate,
    batchLegCodesSig,
    effectiveViewMode,
    batchClosesKey,
  ]);

  const maskView = useMemo(
    () => computeBatchMaskView(batches, safeBatchIdx, dates, batchMaskFuture),
    [batches, safeBatchIdx, dates, batchMaskFuture],
  );

  const returns = useMemo<Record<string, BatchReturnStats>>(() => {
    const out: Record<string, BatchReturnStats> = {};
    const ready = batchClosesState.key === batchClosesKey;
    const closesByCode = ready ? batchClosesState.closesByCode : {};
    const lastCloseState = ready ? batchClosesState.lastClose : {};
    for (const b of batches) {
      const entryFallback: Record<string, number | null> = {};
      const lastCloseMerged: Record<string, number | null> = { ...lastCloseState };
      for (const leg of b.legs) {
        if (entryFallback[leg.code] === undefined) {
          entryFallback[leg.code] = closeAtOrBeforeDate(closesByCode[leg.code], leg.buyDate);
        }
        if (lastCloseMerged[leg.code] == null) {
          lastCloseMerged[leg.code] = closeAtOrBeforeDate(closesByCode[leg.code], b.batchEndDate);
        }
      }
      out[b.id] = computeBatchReturns(b, entryFallback, lastCloseMerged);
    }
    return out;
  }, [batches, batchClosesState, batchClosesKey]);

  const stats = curBatch ? returns[curBatch.id] : undefined;

  const extremes = useMemo(() => {
    const closesByCode =
      batchClosesState.key === batchClosesKey ? batchClosesState.closesByCode : {};
    return curBatch && stats
      ? computeBatchExtremes(curBatch, stats, closesByCode, dates)
      : { maxGainPct: null, maxLossPct: null };
  }, [curBatch, stats, batchClosesState, batchClosesKey, dates]);

  const hs300RetPct = useMemo(() => {
    if (!curBatch) return null;
    const i0 = indexAtOrBefore(dates, curBatch.buyDate);
    const i1 = indexAtOrBefore(dates, curBatch.batchEndDate);
    if (i0 < 0 || i1 < 0) return null;
    const c0 = hs300Closes[i0];
    const c1 = hs300Closes[i1];
    return c0 != null && c0 > 0 && c1 != null && c1 > 0 ? (c1 / c0 - 1) * 100 : null;
  }, [curBatch, dates, hs300Closes]);

  // 第 6 张摘要卡「批次前 → 批次后金额」：批次前取建仓日前最后一条净值（无则回退 initCash），批次后取批末（F）净值；绝不读 F 之后数据
  const batchRangeEquity = useMemo(() => {
    let beforeEquity: number | null = null;
    let afterEquity: number | null = null;
    if (curBatch) {
      const buyD = curBatch.buyDate;
      const endD = curBatch.batchEndDate;
      let foundBefore = false;
      let foundAfter = false;
      for (let i = planData.daily.length - 1; i >= 0 && (!foundBefore || !foundAfter); i--) {
        const row = planData.daily[i];
        if (!row || typeof row.date !== 'string') continue;
        if (!foundAfter && row.date <= endD) {
          afterEquity = row.equity != null && Number.isFinite(row.equity) ? row.equity : null;
          foundAfter = true;
        }
        if (!foundBefore && row.date < buyD) {
          beforeEquity = row.equity != null && Number.isFinite(row.equity) ? row.equity : null;
          foundBefore = true;
        }
      }
      if (!foundBefore && manifest?.initCash != null && Number.isFinite(manifest.initCash)) {
        beforeEquity = manifest.initCash;
      }
    }
    return { beforeEquity, afterEquity };
  }, [curBatch?.buyDate, curBatch?.batchEndDate, planData.daily, manifest?.initCash]);

  const sectorRetPct = useMemo(() => {
    const code = curBatch?.mainSectorCode ?? null;
    if (!curBatch || !code) return null;
    const entry = klineMap[`board:${code}`];
    const payload = isKlinePayload(entry) ? entry : null;
    if (!payload) return null;
    const i0 = indexAtOrBefore(payload.dates, curBatch.buyDate);
    const i1 = indexAtOrBefore(payload.dates, curBatch.batchEndDate);
    if (i0 < 0 || i1 < 0) return null;
    const c0 = payload.bars[i0]?.close ?? null;
    const c1 = payload.bars[i1]?.close ?? null;
    return c0 != null && c0 > 0 && c1 != null && c1 > 0 ? (c1 / c0 - 1) * 100 : null;
  }, [curBatch, klineMap]);

  const sectorName = useMemo(() => {
    const code = curBatch?.mainSectorCode ?? null;
    if (!code) return null;
    const uni = manifest?.sectorUniverse?.find((u) => u.code === code)?.name;
    const entry = klineMap[`board:${code}`];
    const payloadName = isKlinePayload(entry) ? entry.name : undefined;
    const legSectorName = curBatch?.legs.find((l) => l.sectorCode === code)?.sectorName;
    return uni || payloadName || legSectorName || code;
  }, [curBatch, manifest, klineMap]);

  const sectorScoreRank = useMemo(() => {
    const code = curBatch?.mainSectorCode ?? null;
    if (!curBatch || !code || !manifest?.sectorScores) return null;
    const rank = boardRanksForDate(manifest.sectorScores, curBatch.buyDate).get(code);
    return rank != null ? `第 ${rank} 名` : null;
  }, [curBatch, manifest]);

  const FDate = dates[maskView.FIdx] ?? manifest?.dataEndDate ?? '';
  const stockMaxVisibleDate = computeBatchMaxVisibleDate({
    maskFuture: batchMaskFuture,
    FDate,
    dataEndDate: manifest?.dataEndDate ?? FDate,
    hidePostSell,
    focusLeg,
  });
  const boardMaxVisibleDate = batchMaskFuture ? FDate : manifest?.dataEndDate ?? FDate;

  const stockInitialWindow = useMemo(() => {
    const win = curBatch
      ? computeBatchWindowDates(curBatch, dates, focusLeg, stockMaxVisibleDate, hidePostSell)
      : { startDate: FDate, endDate: FDate };
    return {
      startDate: win.startDate,
      endDate: win.endDate,
      token: `${batchWinToken}:${stockMaxVisibleDate}`,
    };
  }, [curBatch, dates, focusLeg, stockMaxVisibleDate, hidePostSell, FDate, batchWinToken]);

  const boardInitialWindow = useMemo(() => {
    const win = curBatch
      ? computeBatchWindowDates(curBatch, dates, focusLeg, boardMaxVisibleDate, false)
      : { startDate: FDate, endDate: FDate };
    return {
      startDate: win.startDate,
      endDate: win.endDate,
      token: `${batchWinToken}:${boardMaxVisibleDate}`,
    };
  }, [curBatch, dates, focusLeg, boardMaxVisibleDate, FDate, batchWinToken]);

  const stockIntervalBands = useMemo<IntervalBand[]>(() => {
    if (!curBatch || !focusLeg) return [];
    const legEndDate = dates[focusLeg.legEndIdx] ?? curBatch.batchEndDate;
    const bands: IntervalBand[] = [
      { startDate: curBatch.buyDate, endDate: curBatch.batchEndDate, kind: 'batch', label: '本批' },
      { startDate: focusLeg.buyDate, endDate: legEndDate, kind: 'leg' },
    ];
    if (focusLeg.sellDate != null && focusLeg.legEndIdx < curBatch.batchEndIdx) {
      bands.push({
        startDate: dates[focusLeg.legEndIdx] ?? '',
        endDate: curBatch.batchEndDate,
        kind: 'idle',
        label: curBatch.batchEndIdx - focusLeg.legEndIdx >= 2 ? '已离场' : undefined,
      });
    }
    return bands;
  }, [curBatch, focusLeg, dates]);

  const boardIntervalBands = useMemo<IntervalBand[]>(() => {
    if (!curBatch) return [];
    return [
      { startDate: curBatch.buyDate, endDate: curBatch.batchEndDate, kind: 'batch', label: '本批' },
    ];
  }, [curBatch]);

  const stockBatchTrades = useMemo(() => {
    if (!curBatch || !effBatchFocusStock) return EMPTY_TRADES;
    const list = curBatch.legs.filter((l) => l.code === effBatchFocusStock).map((l) => l.trade);
    return sanitizeTradesForMask(list, batchMaskFuture, FDate);
  }, [curBatch, effBatchFocusStock, batchMaskFuture, FDate]);

  const batchFactorCard = useMemo(() => {
    const targetKind: FocusKind = focusLeg != null || batchSectorView == null ? 'stock' : 'board';
    const targetCode = focusLeg ? focusLeg.code : batchSectorView;
    const refDate =
      targetKind === 'stock'
        ? focusLeg?.buyDate ?? curBatch?.buyDate ?? manifest?.dataEndDate ?? ''
        : curBatch?.buyDate ?? manifest?.dataEndDate ?? '';
    const posList = positionsAtDate(planData.positions, refDate);
    const candList = candidatesAtDate(planData.candidates, refDate);
    const item = targetCode ? posList.find((p) => p.code === targetCode) : undefined;
    const candidate = targetCode ? candList.find((c) => c.code === targetCode) : undefined;
    const entry = targetCode ? klineMap[`${targetKind}:${targetCode}`] : undefined;
    const payload = isKlinePayload(entry) ? entry : null;
    const barsAligned: (KBar | null)[] = payload ? payload.bars : [];
    const inspectIdx = payload ? indexAtOrBefore(payload.dates, refDate) : -1;

    let rank: number | null = null;
    if (targetKind === 'board' && targetCode) {
      if (manifest?.sectorScores) {
        rank = boardRanksForDate(manifest.sectorScores, refDate).get(targetCode) ?? null;
      }
      if (rank == null && payload?.extra?.rank && inspectIdx >= 0) {
        rank = payload.extra.rank[inspectIdx] ?? null;
      }
    }

    const base = computeFactorCardData({
      item,
      candidate,
      barsAligned,
      inspectIdx,
      kind: targetKind,
      rank,
    });
    const uniName = targetCode
      ? manifest?.sectorUniverse?.find((u) => u.code === targetCode)?.name
      : undefined;
    const name = item?.name || candidate?.name || payload?.name || uniName || '';
    const title = targetCode ? (name ? `${name}（${targetCode}）` : targetCode) : '未选择标的';
    return {
      data: { ...base, title },
      statusNote: item?.statusNote ?? null,
    };
  }, [
    focusLeg,
    batchSectorView,
    curBatch,
    manifest,
    planData.positions,
    planData.candidates,
    klineMap,
  ]);

  // ===== 交互回调 =====
  const onSelectSector = (code: string) => {
    setFocusSectorCode(code);
    if (kViewMode !== 'stock') setFocusKind('board');
  };

  const onSelectStock = (code: string, sectorCode?: string) => {
    setFocusStockCode(code);
    const sec = sectorCode ?? findSectorCodeForStock(code, planData.positions, planData.trades);
    if (sec) setFocusSectorCode(sec);
    setFocusKind('stock');
  };

  const onJumpToTrade = (date: string, code?: string, sectorCode?: string) => {
    setActiveModal(null);
    setPlaying(false);
    const exact = dates.indexOf(date);
    const idx = exact >= 0 ? exact : indexAtOrBefore(dates, date);
    if (idx >= 0) setDayIdx(idx);
    if (code && isBoardCode(code)) {
      setFocusSectorCode(code);
      setFocusKind('board');
      setKViewMode((prev) => (prev === 'stock' ? 'sector' : prev));
    } else if (code) {
      setFocusStockCode(code);
      if (sectorCode) setFocusSectorCode(sectorCode);
      setFocusKind('stock');
      setKViewMode((prev) => (prev === 'sector' ? 'stock' : prev));
    }
  };

  const handleJumpTradeDetail = (info: TradeJumpInfo) => {
    if (effectiveViewMode === 'date') {
      onJumpToTrade(info.date, info.code, info.sectorCode);
      return;
    }

    if (info.kind === 'buy' || info.kind === 'sell') {
      let found: { batchIdx: number; legIndex: number } | null = null;
      const tr = info.trade;
      if (tr && tr.id != null) {
        for (let bi = 0; bi < batches.length && !found; bi++) {
          for (const leg of batches[bi].legs) {
            if (leg.trade.id === tr.id) {
              found = { batchIdx: bi, legIndex: leg.legIndex };
              break;
            }
          }
        }
      }
      if (!found && tr) {
        for (let bi = 0; bi < batches.length && !found; bi++) {
          for (const leg of batches[bi].legs) {
            if (
              leg.code === tr.code &&
              leg.trade.buyDate === tr.buyDate &&
              (leg.trade.sellDate ?? null) === (tr.sellDate ?? null) &&
              (leg.trade.buyPrice ?? null) === (tr.buyPrice ?? null)
            ) {
              found = { batchIdx: bi, legIndex: leg.legIndex };
              break;
            }
          }
        }
      }
      if (!found && tr) {
        found = findBatchForLeg(batches, tr);
      }
      if (!found && !tr) {
        const dayIdx = indexAtOrBefore(dates, info.date);
        const f = findBatchesCoveringDay(batches, dayIdx < 0 ? -1 : dayIdx);
        const bi = f.exact[0] ?? f.covering[0];
        if (bi != null) found = { batchIdx: bi, legIndex: 0 };
      }

      if (found && batches[found.batchIdx]) {
        setActiveModal(null);
        setBatchKViewMode('stock');
        selectBatchTarget(found.batchIdx, found.legIndex, 'leg');
      } else {
        setActiveModal(null);
        setBatchHint('未找到对应交易批次');
      }
      return;
    }

    const dayIdx = indexAtOrBefore(dates, info.date);
    const found = findBatchesCoveringDay(batches, dayIdx < 0 ? -1 : dayIdx);
    const bi = found.exact[0] ?? found.covering[0];
    if (bi != null) {
      setActiveModal(null);
      selectBatchTarget(bi, 0, 'batch');
    } else {
      setActiveModal(null);
      setBatchHint(`${info.date} 不属于任何批次持有期`);
    }
  };

  if (manifestError) {
    return (
      <div className="br-app" style={{ padding: 40 }}>
        <Alert
          type="error"
          showIcon
          message="回测数据加载失败"
          description={manifestError}
          action={
            <Button size="small" onClick={() => setReloadNonce((n) => n + 1)}>
              重新加载
            </Button>
          }
        />
      </div>
    );
  }

  if (!manifest) {
    return (
      <div className="br-app br-loading-screen">
        <Spin size="large" />
        <div style={{ marginTop: 16, color: '#8fa1bd' }}>正在加载回测清单与行情数据…</div>
      </div>
    );
  }

  const activePlan = manifest.plans.find((p) => p.id === activePlanId);
  const badges = Array.from(
    new Set([...(manifest.badges ?? []), ...(activePlan?.badges ?? [])]),
  );

  const stockCardNode =
    focusStockCode != null ? (
      <KlineChart
        instanceKey="stock-main"
        kind="stock"
        code={focusStockCode}
        payload={klinePayloadOf(stockEntryKey)}
        loading={klineLoadingOf(stockEntryKey)}
        missingReason={missingReasonOf(klineMap[stockEntryKey])}
        maskFuture={maskFuture}
        isBoard={false}
        trades={planData.trades}
        positions={planData.positions}
        curDate={curDate}
        focused={focusedTarget === 'stock'}
        onFocus={() => setFocusedTarget('stock')}
        onBlur={() => setFocusedTarget((t) => (t === 'stock' ? null : t))}
        shortcutsSuspended={overlayCount > 0}
        testId="stock-kline-card"
      />
    ) : (
      <div className="br-card" style={{ padding: 24 }}>
        <Empty description="当前暂无焦点个股，点击左侧个股行查看 K 线" />
      </div>
    );

  const boardCardNode =
    focusSectorCode != null ? (
      <KlineChart
        instanceKey="board-main"
        kind="board"
        code={focusSectorCode}
        payload={klinePayloadOf(boardEntryKey)}
        loading={klineLoadingOf(boardEntryKey)}
        missingReason={missingReasonOf(klineMap[boardEntryKey])}
        maskFuture={maskFuture}
        isBoard={true}
        hasBoardScore={Boolean(manifest.sectorScores)}
        trades={planData.trades}
        positions={planData.positions}
        curDate={curDate}
        focused={focusedTarget === 'board'}
        onFocus={() => setFocusedTarget('board')}
        onBlur={() => setFocusedTarget((t) => (t === 'board' ? null : t))}
        shortcutsSuspended={overlayCount > 0}
        testId="board-kline-card"
      />
    ) : (
      <div className="br-card" style={{ padding: 24 }}>
        <Empty description="当前暂无焦点板块，点击左侧板块行查看 K 线" />
      </div>
    );

  const dateStockPayload = klinePayloadOf(stockEntryKey);
  const stockInfoLine = focusStockCode != null && (
    <div className="br-kline-info">
      <span>
        当前个股：{dateStockPayload?.name && dateStockPayload.name !== focusStockCode
          ? `${dateStockPayload.name}（${focusStockCode}）`
          : focusStockCode}
      </span>
      {isStockHeldToday ? (
        <Tag color="blue" style={{ marginLeft: 8 }}>
          持仓中
        </Tag>
      ) : (
        <Tag color="orange" style={{ marginLeft: 8 }}>
          当日未持仓
        </Tag>
      )}
    </div>
  );

  const refSectorCardNode =
    showRefSector ? (
      refSectorCode ? (
        <KlineChart
          instanceKey="ref-sector"
          kind="board"
          code={refSectorCode}
          payload={klinePayloadOf(refEntryKey)}
          loading={klineLoadingOf(refEntryKey)}
          missingReason={missingReasonOf(klineMap[refEntryKey])}
          maskFuture={maskFuture}
          isBoard={true}
          trades={EMPTY_TRADES}
          positions={planData.positions}
          curDate={curDate}
          focused={focusedTarget === 'ref'}
          onFocus={() => setFocusedTarget('ref')}
          onBlur={() => setFocusedTarget((t) => (t === 'ref' ? null : t))}
          shortcutsSuspended={overlayCount > 0}
          extraHeader={<span>参考 · 所属行业（非策略选择）</span>}
          testId="ref-kline-card"
        />
      ) : (
        <KlineChart
          instanceKey="ref-sector"
          kind="board"
          code=""
          payload={null}
          loading={false}
          missingReason="该股未提供所属行业映射，无法加载行业 K 线"
          maskFuture={maskFuture}
          isBoard={true}
          trades={EMPTY_TRADES}
          positions={planData.positions}
          curDate={curDate}
          focused={focusedTarget === 'ref'}
          onFocus={() => setFocusedTarget('ref')}
          onBlur={() => setFocusedTarget((t) => (t === 'ref' ? null : t))}
          shortcutsSuspended={overlayCount > 0}
          extraHeader={<span>参考 · 所属行业（未提供所属行业映射，非策略选择）</span>}
          testId="ref-kline-card"
        />
      )
    ) : null;

  let klineBody: React.ReactNode = null;
  if (!layerSector && !layerStock) {
    klineBody = (
      <KlineChart
        instanceKey="ref-index-hs300"
        kind="index"
        code="sh.000300"
        payload={klinePayloadOf(hs300Key)}
        loading={klineLoadingOf(hs300Key)}
        missingReason={missingReasonOf(klineMap[hs300Key])}
        maskFuture={maskFuture}
        isBoard={false}
        trades={EMPTY_TRADES}
        positions={planData.positions}
        curDate={curDate}
        focused={focusedTarget === 'refIdx'}
        onFocus={() => setFocusedTarget('refIdx')}
        onBlur={() => setFocusedTarget((t) => (t === 'refIdx' ? null : t))}
        shortcutsSuspended={overlayCount > 0}
        extraHeader={<span>市场参考 · 沪深300（非持仓标的）</span>}
        testId="ref-index-kline-card"
      />
    );
  } else if (layerSector && layerStock) {
    if (kViewMode === 'stock') {
      klineBody = (
        <div>
          {stockInfoLine}
          {stockCardNode}
        </div>
      );
    } else if (kViewMode === 'sector') {
      klineBody = boardCardNode;
    } else {
      klineBody = (
        <div
          style={{
            display: 'flex',
            flexDirection: kArrange === 'side' ? 'row' : 'column',
            gap: 10,
            width: '100%',
          }}
        >
          <div style={{ flex: 1, minWidth: 0 }}>
            {stockInfoLine}
            {stockCardNode}
          </div>
          <div style={{ flex: 1, minWidth: 0 }}>{boardCardNode}</div>
        </div>
      );
    }
  } else if (!layerSector && layerStock) {
    klineBody = refSectorCardNode ? (
      <div style={{ display: 'flex', gap: 10, width: '100%' }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          {stockInfoLine}
          {stockCardNode}
        </div>
        <div style={{ flex: 1, minWidth: 0 }}>{refSectorCardNode}</div>
      </div>
    ) : (
      <div>
        {stockInfoLine}
        {stockCardNode}
      </div>
    );
  } else {
    // 纯板块
    klineBody = boardCardNode;
  }

  const batchStockEntryKey = effBatchFocusStock ? `stock:${effBatchFocusStock}` : '';
  const batchBoardEntryKey = batchSectorView ? `board:${batchSectorView}` : '';

  const batchStockCardNode =
    effBatchFocusStock != null ? (
      <KlineChart
        instanceKey="stock-batch"
        kind="stock"
        code={effBatchFocusStock}
        payload={klinePayloadOf(batchStockEntryKey)}
        loading={klineLoadingOf(batchStockEntryKey)}
        missingReason={missingReasonOf(klineMap[batchStockEntryKey])}
        maskFuture={batchMaskFuture}
        isBoard={false}
        trades={stockBatchTrades}
        positions={EMPTY_POSITIONS}
        curDate={FDate}
        focused={focusedTarget === 'stock'}
        onFocus={() => setFocusedTarget('stock')}
        onBlur={() => setFocusedTarget((t) => (t === 'stock' ? null : t))}
        shortcutsSuspended={overlayCount > 0}
        intervalBands={stockIntervalBands}
        initialWindow={stockInitialWindow}
        maxVisibleDate={stockMaxVisibleDate}
        hideDayCursor={true}
        subStagePerPaneH={100}
        testId="stock-kline-card"
      />
    ) : (
      <div className="br-card" style={{ padding: 24 }}>
        <Empty description="当前批次暂无聚焦个股" />
      </div>
    );

  const batchBoardCardNode =
    batchSectorView != null ? (
      <KlineChart
        instanceKey="board-batch"
        kind="board"
        code={batchSectorView}
        payload={klinePayloadOf(batchBoardEntryKey)}
        loading={klineLoadingOf(batchBoardEntryKey)}
        missingReason={missingReasonOf(klineMap[batchBoardEntryKey])}
        maskFuture={batchMaskFuture}
        isBoard={true}
        hasBoardScore={Boolean(manifest.sectorScores)}
        trades={EMPTY_TRADES}
        positions={EMPTY_POSITIONS}
        curDate={FDate}
        focused={focusedTarget === 'board'}
        onFocus={() => setFocusedTarget('board')}
        onBlur={() => setFocusedTarget((t) => (t === 'board' ? null : t))}
        shortcutsSuspended={overlayCount > 0}
        intervalBands={boardIntervalBands}
        initialWindow={boardInitialWindow}
        maxVisibleDate={boardMaxVisibleDate}
        hideDayCursor={true}
        subStagePerPaneH={100}
        testId="board-kline-card"
      />
    ) : (
      <div className="br-card" style={{ padding: 24 }}>
        <Empty description="请选择板块查看板块 K 线" />
      </div>
    );

  let batchKlineBody: React.ReactNode = null;
  if (effBatchKViewMode === 'sector') {
    batchKlineBody = batchBoardCardNode;
  } else if (effBatchKViewMode === 'both' && showBatchSectors) {
    batchKlineBody = (
      <div
        style={{
          display: 'flex',
          flexDirection: kArrange === 'side' ? 'row' : 'column',
          gap: 10,
          width: '100%',
        }}
      >
        <div style={{ flex: 1, minWidth: 0 }}>{batchStockCardNode}</div>
        <div style={{ flex: 1, minWidth: 0 }}>{batchBoardCardNode}</div>
      </div>
    );
  } else {
    batchKlineBody = <div>{batchStockCardNode}</div>;
  }

  const batchKlineViewBar = (
    <div className="br-kline-bar" data-testid="kline-view-bar" style={{ padding: '5px 10px', marginBottom: 6 }}>
      {showBatchSectors && (
        <div className="br-seg-group">
          <button
            type="button"
            data-testid="kv-stock"
            data-on={effBatchKViewMode === 'stock' ? 'true' : 'false'}
            className={effBatchKViewMode === 'stock' ? 'br-seg is-on' : 'br-seg'}
            onClick={() => setBatchKViewMode('stock')}
          >
            只看个股
          </button>
          <button
            type="button"
            data-testid="kv-sector"
            data-on={effBatchKViewMode === 'sector' ? 'true' : 'false'}
            className={effBatchKViewMode === 'sector' ? 'br-seg is-on' : 'br-seg'}
            onClick={() => setBatchKViewMode('sector')}
          >
            只看板块
          </button>
          <button
            type="button"
            data-testid="kv-both"
            data-on={effBatchKViewMode === 'both' ? 'true' : 'false'}
            className={effBatchKViewMode === 'both' ? 'br-seg is-on' : 'br-seg'}
            onClick={() => setBatchKViewMode('both')}
          >
            双图同屏
          </button>
        </div>
      )}

      {showBatchSectors && effBatchKViewMode === 'both' && (
        <div className="br-seg-group" style={{ marginLeft: 12 }}>
          <button
            type="button"
            data-testid="kv-arr-side"
            data-on={kArrange === 'side' ? 'true' : 'false'}
            className={kArrange === 'side' ? 'br-seg is-on' : 'br-seg'}
            onClick={() => setKArrange('side')}
          >
            左右并排
          </button>
          <button
            type="button"
            data-testid="kv-arr-vertical"
            data-on={kArrange === 'vertical' ? 'true' : 'false'}
            className={kArrange === 'vertical' ? 'br-seg is-on' : 'br-seg'}
            onClick={() => setKArrange('vertical')}
          >
            上下排列
          </button>
        </div>
      )}

      <span data-testid="batch-hide-post" style={{ marginLeft: showBatchSectors ? 12 : 0 }}>
        <Checkbox
          checked={hidePostSell}
          onChange={(e) => setHidePostSell(e.target.checked)}
        >
          隐藏卖后走势
        </Checkbox>
      </span>
      <button
        type="button"
        data-testid="batch-reset-window"
        className="br-seg"
        style={{ marginLeft: 8 }}
        onClick={() => setBatchWinToken((t) => t + 1)}
      >
        复位批次视野
      </button>
      {batchRefSectorCode && (
        <button
          type="button"
          data-testid="btn-ref-sector"
          className={batchRefSectorOn ? 'br-seg is-on' : 'br-seg'}
          data-on={batchRefSectorOn ? 'true' : 'false'}
          style={{ marginLeft: 8 }}
          onClick={toggleBatchRefSector}
        >
          参考行业
        </button>
      )}
    </div>
  );

  return (
    <div className="br-app">
      <header className="br-header">
        <div className="br-header-left">
          <h1 className="br-title">{manifest.title}</h1>
          {batches.length > 0 && (
            <Segmented
              data-testid="view-mode-switch"
              size="small"
              value={effectiveViewMode}
              options={[
                { label: '按批次复盘', value: 'batch' },
                { label: '按日期浏览', value: 'date' },
              ]}
              onChange={(v) => handleViewModeChange(v as 'batch' | 'date')}
            />
          )}
          <Select
            data-testid="plan-select"
            size="small"
            style={{ minWidth: 180 }}
            value={activePlanId || undefined}
            options={manifest.plans.map((p) => ({ value: p.id, label: p.label }))}
            onChange={(val) => setActivePlanId(val)}
          />
          <div className="br-badges">
            {badges.slice(0, 5).map((b) => (
              <Tag key={b}>{b}</Tag>
            ))}
            {badges.length > 5 && (
              <Tooltip title={badges.slice(5).join('、')}>
                <Tag>+{badges.length - 5} 更多</Tag>
              </Tooltip>
            )}
          </div>
          {planLoading && <span className="br-muted">方案数据加载中…</span>}
        </div>
        <div className="br-header-right">
          <Button
            size="small"
            data-testid="btn-overview"
            onClick={() => setActiveModal('overview')}
          >
            收益总览
          </Button>
          <Button
            size="small"
            data-testid="btn-trades"
            onClick={() => setActiveModal('trades')}
          >
            成交明细
          </Button>
          <Button
            size="small"
            data-testid="btn-data-sources"
            onClick={() => setActiveModal('ds')}
          >
            数据与数据源
          </Button>
        </div>
      </header>

      <div className="br-timeline">
        {effectiveViewMode === 'date' ? (
          <TimelinePanel
            dates={dates}
            equityNavs={timelineSeries.equityNavs}
            hs300Navs={timelineSeries.hs300Navs}
            extraBenchmarks={
              manifest.benchmarks
                ?.filter((b) => !b.dates || b.dates.length === b.nav.length)
                .map((b) => {
                  if (b.dates && b.dates.join('|') !== dates.join('|')) {
                    const map = new Map<string, number | null>();
                    b.dates!.forEach((d, i) => map.set(d, b.nav[i] ?? null));
                    return { label: b.label, nav: dates.map((d) => map.get(d) ?? null) };
                  }
                  return { label: b.label, nav: b.nav };
                })
            }
            posRatios={timelineSeries.posRatios}
            drawdowns={timelineSeries.drawdowns}
            marketAmtYi={timelineSeries.marketAmtYi}
            tradeMarkers={tradeMarkers}
            dayIdx={safeDayIdx}
            onJump={(idx) =>
              setDayIdx(Math.max(0, Math.min(Math.max(0, dates.length - 1), idx)))
            }
            expanded={expanded}
            onExpandedChange={setExpanded}
            playing={playing}
            onPlayingChange={setPlaying}
            speedMs={speedMs}
            onSpeedMsChange={setSpeedMs}
            maskFuture={maskFuture}
            onMaskFutureChange={setMaskFuture}
            focused={focusedTarget === 'tl'}
            onFocus={() => setFocusedTarget('tl')}
            onBlur={() => setFocusedTarget((t) => (t === 'tl' ? null : t))}
            shortcutsSuspended={overlayCount > 0}
          />
        ) : (
          <BatchTimelinePanel
            dates={dates}
            batches={batches}
            maskView={maskView}
            returns={returns}
            selectedBatchIdx={safeBatchIdx}
            selectedLegIndex={safeBatchLegIdx}
            onSelectTarget={(bi, li, isLegClick) =>
              selectBatchTarget(bi, li, isLegClick ? 'leg' : 'batch')
            }
            onCalendarMiss={(dayIdx) =>
              setBatchHint(`${dates[dayIdx] ?? ''} 不在任何批次持有区间内`)
            }
            maskFuture={batchMaskFuture}
            onMaskFutureChange={setBatchMaskFuture}
            expanded={expanded}
            onExpandedChange={setExpanded}
            hint={batchHint}
          />
        )}
      </div>

      {planError && (
        <Alert
          type="warning"
          showIcon
          style={{ margin: '8px 14px 0' }}
          message="当前方案数据加载失败"
          description={planError}
        />
      )}

      <div className="br-strip-section">
        {effectiveViewMode === 'date' ? (
          <MarketStrip
            market={market}
            dates={dates}
            curDate={curDate}
            account={account}
            onOpenHs300={() => setActiveModal('indexHs')}
          />
        ) : curBatch ? (
          <BatchSummaryBar
            batch={curBatch}
            stats={stats}
            hs300RetPct={hs300RetPct}
            sectorRetPct={sectorRetPct}
            sectorName={sectorName}
            sectorScoreRank={sectorScoreRank}
            nextBuyDate={batches[safeBatchIdx + 1]?.buyDate ?? null}
            beforeEquity={batchRangeEquity.beforeEquity}
            afterEquity={batchRangeEquity.afterEquity}
          />
        ) : null}
      </div>

      <main className="br-columns" style={effectiveViewMode === 'batch' ? { marginTop: 6 } : undefined}>
        {effectiveViewMode === 'date' ? (
          <>
            <aside className="br-left">
              <SelectionPanel
                manifest={manifest}
                layerSector={layerSector}
                layerStock={layerStock}
                curDate={curDate}
                positions={planData.positions}
                candidates={planData.candidates}
                events={planData.events}
                focusStockCode={focusStockCode}
                focusSectorCode={focusSectorCode}
                showRefSector={showRefSector}
                refSectorCode={refSectorCode}
                klineCloses={klineCloses}
                closesMap={closesMap}
                onSelectSector={onSelectSector}
                onSelectStock={onSelectStock}
                onToggleRefSector={() => setShowRefSector((v) => !v)}
                onEventCodeClick={(code) => {
                  if (isBoardCode(code)) {
                    setFocusSectorCode(code);
                    if (kViewMode !== 'stock') setFocusKind('board');
                  } else {
                    setFocusStockCode(code);
                  }
                }}
              />
              <FactorCard data={factorCard.data} statusNote={factorCard.statusNote} />
            </aside>

            <section className="br-right">
              {layerSector && layerStock && (
                <div className="br-kline-bar" data-testid="kline-view-bar">
                  <div className="br-seg-group">
                    <button
                      type="button"
                      data-testid="kv-stock"
                      data-on={kViewMode === 'stock' ? 'true' : 'false'}
                      className={kViewMode === 'stock' ? 'br-seg is-on' : 'br-seg'}
                      onClick={() => {
                        setKViewMode('stock');
                        setFocusKind('stock');
                      }}
                    >
                      只看个股
                    </button>
                    <button
                      type="button"
                      data-testid="kv-sector"
                      data-on={kViewMode === 'sector' ? 'true' : 'false'}
                      className={kViewMode === 'sector' ? 'br-seg is-on' : 'br-seg'}
                      onClick={() => {
                        setKViewMode('sector');
                        setFocusKind('board');
                      }}
                    >
                      只看板块
                    </button>
                    <button
                      type="button"
                      data-testid="kv-both"
                      data-on={kViewMode === 'both' ? 'true' : 'false'}
                      className={kViewMode === 'both' ? 'br-seg is-on' : 'br-seg'}
                      onClick={() => setKViewMode('both')}
                    >
                      双图同屏
                    </button>
                  </div>

                  {kViewMode === 'both' && (
                    <div className="br-seg-group" style={{ marginLeft: 12 }}>
                      <button
                        type="button"
                        data-testid="kv-arr-side"
                        data-on={kArrange === 'side' ? 'true' : 'false'}
                        className={kArrange === 'side' ? 'br-seg is-on' : 'br-seg'}
                        onClick={() => setKArrange('side')}
                      >
                        左右并排
                      </button>
                      <button
                        type="button"
                        data-testid="kv-arr-vertical"
                        data-on={kArrange === 'vertical' ? 'true' : 'false'}
                        className={kArrange === 'vertical' ? 'br-seg is-on' : 'br-seg'}
                        onClick={() => setKArrange('vertical')}
                      >
                        上下排列
                      </button>
                    </div>
                  )}
                </div>
              )}

              <div className="br-kline-body">{klineBody}</div>
            </section>
          </>
        ) : (
          <>
            <aside className="br-left">
              {curBatch && (
                <BatchSidebar
                  batch={curBatch}
                  stats={stats}
                  extremes={extremes}
                  selectedLegIndex={safeBatchLegIdx}
                  sectorChips={batchSectorChips}
                  sectorViewCode={batchSectorView}
                  showSectorSection={showBatchSectors}
                  onSelectLeg={handleSelectBatchLeg}
                  onSelectSectorChip={onSelectSectorChip}
                />
              )}
              <FactorCard
                data={batchFactorCard.data}
                statusNote={batchFactorCard.statusNote}
              />
            </aside>

            <section className="br-right">
              {batchKlineViewBar}
              <div className="br-kline-body">{batchKlineBody}</div>
            </section>
          </>
        )}
      </main>

      <OverviewModal
        open={activeModal === 'overview'}
        manifest={manifest}
        activePlanId={activePlanId}
        daily={planData.daily}
        hs300Close={timelineSeries.hs300Navs}
        onClose={() => setActiveModal(null)}
        onSelectPlan={(pid) => setActivePlanId(pid)}
      />
      <TradesDrawer
        open={activeModal === 'trades'}
        trades={planData.trades}
        events={planData.events}
        onClose={() => setActiveModal(null)}
        onJumpToTrade={onJumpToTrade}
        onJumpTradeDetail={handleJumpTradeDetail}
      />
      <DataSourcesModal
        open={activeModal === 'ds'}
        manifest={manifest}
        onClose={() => setActiveModal(null)}
      />
      <IndexKlineModal
        open={activeModal === 'indexHs'}
        curDate={curDate}
        payload={klinePayloadOf(hs300Key)}
        missingReason={missingReasonOf(klineMap[hs300Key])}
        loading={klineLoadingOf(hs300Key)}
        maskFuture={maskFuture}
        focused={focusedTarget === 'refIdx'}
        onFocus={() => setFocusedTarget('refIdx')}
        onBlur={() => setFocusedTarget((t) => (t === 'refIdx' ? null : t))}
        onClose={() => setActiveModal(null)}
      />
    </div>
  );
}
