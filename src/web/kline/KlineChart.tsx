import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Empty, Spin } from 'antd';
import { INDICATOR_DEFS, MAIN_OVERLAY_IDS, defaultIndicatorParams } from '../../indicators/registry';
import type { IndicatorId, IndicatorRenderSpec } from '../../indicators/types';
import { computeQfqSeries } from '../../shared/qfq';
import { indexAtOrBefore } from '../../shared/dateCode';
import { positionsAtDate } from '../../shared/snapshots';
import type { KBar, KlineKind, KlinePayload, PositionSnapshot, Trade } from '../../shared/types';
import {
  addSubId,
  applyInitialWindow,
  computeKlineWindow,
  computeTradeOverlays,
  dragPanKline,
  initialKlineView,
  panKlineX,
  panKlineY,
  removeSubId,
  setSubParams,
  soloSub,
  toggleLineOff,
  toggleMainId,
  togglePinSub,
  zoomKline,
  type KlineViewState,
  type StageSize,
} from './viewState';
import {
  PLOT_LEFT,
  PLOT_RIGHT_PAD,
  STAGE_H,
  barIndexFromOffset,
  renderMainKlineSvg,
  renderSubStageSvg,
  type IntervalBand,
} from './renderKline';
import { getIndicatorSpec } from '../indicatorsClient';
import { ParamModal } from '../components/ParamModal';
import { IndicatorLibraryModal } from '../components/IndicatorLibraryModal';

export interface KlineChartProps {
  instanceKey: string;
  kind: KlineKind;
  code: string;
  payload: KlinePayload | null;
  loading: boolean;
  missingReason?: string | null;
  maskFuture: boolean;
  isBoard: boolean;
  hasBoardScore?: boolean;
  trades: Trade[];
  positions: PositionSnapshot[];
  curDate: string;
  focused: boolean;
  onFocus: () => void;
  onBlur: () => void;
  shortcutsSuspended: boolean;
  extraHeader?: React.ReactNode;
  testId?: string;
  intervalBands?: IntervalBand[];
  initialWindow?: { startDate: string; endDate: string; token: string | number } | null;
  maxVisibleDate?: string | null;
  hideDayCursor?: boolean;
  subStagePerPaneH?: number;
}

/** 会话内按 instanceKey 记忆完整视图状态（隐藏卸载后再挂载恢复）。 */
const sessionViews = new Map<string, KlineViewState>();

const STAGE_OPTIONS: { value: StageSize; label: string }[] = [
  { value: 'compact', label: '紧凑 200px' },
  { value: 'normal', label: '标准 290px' },
  { value: 'roomy', label: '宽松 420px' },
];

const MUTED = '#8fa1bd';
const TEXT = '#e5ecf6';
const ACCENT = '#38bdf8';
const BORDER = '#263350';

function prefsKey(instanceKey: string): string {
  return `backRender:prefs:v1:${instanceKey}`;
}

function cloneView(v: KlineViewState): KlineViewState {
  return {
    ...v,
    mainIds: [...v.mainIds],
    lineOff: { ...v.lineOff },
    params: Object.fromEntries(Object.entries(v.params).map(([k, p]) => [k, { ...p }])),
    subIds: [...v.subIds],
    viewSubs: [...v.viewSubs],
  };
}

function readPrefs(instanceKey: string, isBoard: boolean): Partial<KlineViewState> {
  try {
    const raw = window.localStorage.getItem(prefsKey(instanceKey));
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const out: Partial<KlineViewState> = {};
    if (Array.isArray(parsed.mainIds)) {
      out.mainIds = parsed.mainIds.filter((id): id is IndicatorId =>
        typeof id === 'string' && MAIN_OVERLAY_IDS.includes(id as IndicatorId),
      );
    }
    if (parsed.stageSize === 'compact' || parsed.stageSize === 'normal' || parsed.stageSize === 'roomy') {
      out.stageSize = parsed.stageSize;
    }
    if (parsed.priceMode === 'raw' || parsed.priceMode === 'qfq') {
      out.priceMode = isBoard ? 'raw' : parsed.priceMode;
    }
    return out;
  } catch {
    return {};
  }
}

function loadInitialState(instanceKey: string, isBoard: boolean, hasBoardScore: boolean): KlineViewState {
  const base = initialKlineView(isBoard, hasBoardScore);
  const cached = sessionViews.get(instanceKey);
  const merged: KlineViewState = cached
    ? cloneView(cached)
    : { ...cloneView(base), ...readPrefs(instanceKey, isBoard) };
  if (isBoard) merged.priceMode = 'raw';
  return merged;
}

function btnStyle(on = false): React.CSSProperties {
  return {
    background: on ? '#1a2540' : '#131c2e',
    color: on ? ACCENT : MUTED,
    border: `1px solid ${on ? ACCENT : BORDER}`,
    borderRadius: 4,
    padding: '1px 7px',
    fontSize: 12,
    lineHeight: '20px',
    cursor: 'pointer',
  };
}

interface MainToolbarProps {
  name: string;
  code: string;
  kind: KlineKind;
  priceMode: 'raw' | 'qfq';
  mainIds: IndicatorId[];
  stageSize: StageSize;
  span: number;
  focused: boolean;
  missingReason?: string | null;
  extraHeader?: React.ReactNode;
  onPriceMode: (m: 'raw' | 'qfq') => void;
  onToggleMain: (id: IndicatorId) => void;
  onParamMain: (id: IndicatorId) => void;
  onPanBars: (dBars: number) => void;
  onZoom: (factor: number) => void;
  onReset: () => void;
  onStageSize: (s: StageSize) => void;
}

function MainToolbar(p: MainToolbarProps) {
  const handle =
    (fn: () => void) =>
    (ev: React.MouseEvent) => {
      ev.stopPropagation();
      fn();
    };
  return (
    <div
      style={{
        display: 'flex',
        flexWrap: 'wrap',
        alignItems: 'center',
        gap: 6,
        padding: '6px 8px',
        borderBottom: `1px solid ${BORDER}`,
      }}
    >
      <span style={{ fontWeight: 600, fontSize: 13, color: TEXT, marginRight: 4 }}>
        {p.name && p.name !== p.code ? `${p.name}（${p.code}）` : p.code}
      </span>
      {p.focused && <span style={{ color: ACCENT, fontSize: 11, marginRight: 4 }}>● 已聚焦</span>}

      {p.kind === 'stock' && (
        <>
          <button type="button" data-testid="chip-price-raw" data-on={p.priceMode === 'raw' ? 'true' : 'false'} onClick={handle(() => p.onPriceMode('raw'))} style={btnStyle(p.priceMode === 'raw')}>不复权</button>
          <button type="button" data-testid="chip-price-qfq" data-on={p.priceMode === 'qfq' ? 'true' : 'false'} onClick={handle(() => p.onPriceMode('qfq'))} style={btnStyle(p.priceMode === 'qfq')}>前复权</button>
        </>
      )}

      {MAIN_OVERLAY_IDS.map((id) => {
        const on = p.mainIds.includes(id);
        const label = id === 'ma' ? 'MA' : id === 'ema' ? 'EMA' : 'BOLL';
        return (
          <React.Fragment key={id}>
            <button type="button" data-testid={'chip-' + id} data-on={on ? 'true' : 'false'} onClick={handle(() => p.onToggleMain(id))} style={btnStyle(on)}>{label}</button>
            <button type="button" data-testid={'cfg-main-' + id} title={`${label} 参数`} onClick={handle(() => p.onParamMain(id))} style={{ ...btnStyle(false), padding: '1px 4px' }}>⚙</button>
          </React.Fragment>
        );
      })}

      <button type="button" data-testid="kline-pan-left" title="向左平移" onClick={handle(() => p.onPanBars(-10))} style={btnStyle(false)}>◀</button>
      <button type="button" data-testid="kline-pan-right" title="向右平移" onClick={handle(() => p.onPanBars(10))} style={btnStyle(false)}>▶</button>
      <button type="button" data-testid="kline-zoom-out" title="缩小（窗口扩大）" onClick={handle(() => p.onZoom(1.25))} style={btnStyle(false)}>－</button>
      <button type="button" data-testid="kline-zoom-in" title="放大（窗口缩小）" onClick={handle(() => p.onZoom(0.8))} style={btnStyle(false)}>＋</button>
      <button type="button" data-testid="kline-reset" onClick={handle(p.onReset)} style={btnStyle(false)}>复位视野</button>
      <span style={{ color: MUTED, fontSize: 11 }}>窗口 {p.span} 根</span>

      <select
        data-testid="stage-size-select"
        value={p.stageSize}
        aria-label="副图舞台高度"
        onClick={(ev) => ev.stopPropagation()}
        onChange={(ev) => p.onStageSize(ev.target.value as StageSize)}
        style={{ background: '#131c2e', color: MUTED, border: `1px solid ${BORDER}`, borderRadius: 4, fontSize: 11, padding: '1px 4px' }}
      >
        {STAGE_OPTIONS.map((o) => (
          <option key={o.value} value={o.value}>{o.label}</option>
        ))}
      </select>

      {p.missingReason && <span style={{ color: '#d28e05', fontSize: 11 }}>{p.missingReason}</span>}
      {p.extraHeader}
    </div>
  );
}

interface SubTabBarProps {
  subIds: IndicatorId[];
  viewSubs: IndicatorId[];
  onPin: (id: IndicatorId) => void;
  onSolo: (id: IndicatorId) => void;
  onRemove: (id: IndicatorId) => void;
  onAdd: () => void;
}

function SubTabBar(p: SubTabBarProps) {
  return (
    <div
      className="kline-sub-tabbar"
      style={{
        display: 'flex',
        flexWrap: 'wrap',
        alignItems: 'center',
        gap: 6,
        padding: '4px 8px',
        borderTop: `1px solid ${BORDER}`,
        borderBottom: `1px solid ${BORDER}`,
      }}
    >
      {p.subIds.map((id) => {
        const def = INDICATOR_DEFS.find((d) => d.id === id);
        const active = p.viewSubs.includes(id);
        const multi = p.viewSubs.length > 1;
        return (
          <div
            key={id}
            className="kline-sub-tab"
            data-sub-tab={id}
            data-on={active ? 'true' : 'false'}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              padding: '1px 7px',
              borderRadius: 4,
              border: `1px solid ${active ? ACCENT : BORDER}`,
              background: active ? '#1a2540' : '#131c2e',
              color: active ? TEXT : MUTED,
              fontSize: 12,
              userSelect: 'none',
            }}
          >
            <span
              data-testid={'pin-sub-' + id}
              onClick={(ev) => { ev.stopPropagation(); p.onPin(id); }}
              title={multi ? '取消钉住' : '钉住同屏对比'}
              style={{ cursor: 'pointer', color: active && multi ? ACCENT : active ? TEXT : MUTED, fontWeight: active && multi ? 700 : 400 }}
            >
              {active ? '●' : '○'}
            </span>
            <span onClick={(ev) => { ev.stopPropagation(); p.onSolo(id); }} style={{ cursor: 'pointer' }}>
              {def?.short ?? id.toUpperCase()}
            </span>
            <span onClick={(ev) => { ev.stopPropagation(); p.onRemove(id); }} style={{ cursor: 'pointer', color: MUTED, marginLeft: 2 }}>
              ×
            </span>
          </div>
        );
      })}
      <button
        type="button"
        data-testid="btn-add-sub"
        onClick={(ev) => { ev.stopPropagation(); p.onAdd(); }}
        style={btnStyle(false)}
      >
        + 副图指标
      </button>
    </div>
  );
}

export function KlineChart(props: KlineChartProps) {
  const [view, setViewState] = useState<KlineViewState>(() =>
    loadInitialState(props.instanceKey, props.isBoard, !!props.hasBoardScore),
  );
  const viewRef = useRef(view);
  const [width, setWidth] = useState(1000);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const [paramTarget, setParamTarget] = useState<IndicatorId | null>(null);
  const [paramOpen, setParamOpen] = useState(false);
  const [libOpen, setLibOpen] = useState(false);

  const cardRef = useRef<HTMLDivElement | null>(null);
  const mainBoxRef = useRef<HTMLDivElement | null>(null);
  const identRef = useRef({ instanceKey: props.instanceKey, isBoard: props.isBoard });
  const lastInitTokenRef = useRef<string | number | null>(null);
  const dragCleanupRef = useRef<(() => void) | null>(null);
  const [, setSvgGateTick] = useState(0);
  const mainSvgGateRef = useRef<{
    locked: boolean;
    frozenSvg: string;
    lastRendered: string;
    unlockTimer: ReturnType<typeof setTimeout> | null;
  }>({ locked: false, frozenSvg: '', lastRendered: '', unlockTimer: null });

  const updateView = useCallback(
    (updater: (s: KlineViewState) => KlineViewState) => {
      const next = updater(viewRef.current);
      viewRef.current = next;
      sessionViews.set(props.instanceKey, cloneView(next));
      setViewState(next);
    },
    [props.instanceKey],
  );

  // instanceKey / isBoard 变化时切换到对应实例的视图状态
  useEffect(() => {
    const prev = identRef.current;
    if (prev.instanceKey !== props.instanceKey || prev.isBoard !== props.isBoard) {
      identRef.current = { instanceKey: props.instanceKey, isBoard: props.isBoard };
      lastInitTokenRef.current = null;
      const next = loadInitialState(props.instanceKey, props.isBoard, !!props.hasBoardScore);
      viewRef.current = next;
      setViewState(next);
      setHoverIdx(null);
    }
  }, [props.instanceKey, props.isBoard, props.hasBoardScore]);

  // 组件卸载时兜底移除未完成的拖拽 window 监听并清理延迟解锁定时器
  useEffect(() => () => {
    dragCleanupRef.current?.();
    const gate = mainSvgGateRef.current;
    if (gate.unlockTimer != null) clearTimeout(gate.unlockTimer);
    gate.unlockTimer = null;
    gate.locked = false;
  }, []);

  // 同步会话缓存与 localStorage 偏好
  useEffect(() => {
    sessionViews.set(props.instanceKey, cloneView(view));
  }, [props.instanceKey, view]);

  useEffect(() => {
    try {
      window.localStorage.setItem(
        prefsKey(props.instanceKey),
        JSON.stringify({
          mainIds: view.mainIds,
          stageSize: view.stageSize,
          priceMode: props.kind === 'stock' ? view.priceMode : 'raw',
        }),
      );
    } catch {
      // 隐私模式等场景忽略 localStorage 写入失败
    }
  }, [props.instanceKey, props.kind, view.mainIds, view.stageSize, view.priceMode]);

  const hasPayload = props.payload != null;
  const priceMode: 'raw' | 'qfq' = props.kind === 'stock' ? view.priceMode : 'raw';

  const qfqRes = useMemo(() => {
    return props.payload ? computeQfqSeries(props.payload.bars) : { qfqBars: [] as KBar[], factorNorm: [] as (number | null)[] };
  }, [props.payload]);

  const dispBars = useMemo<KBar[]>(() => {
    if (!props.payload) return [];
    return priceMode === 'qfq' ? qfqRes.qfqBars : props.payload.bars;
  }, [props.payload, priceMode, qfqRes]);

  const cursorBarIdx = props.payload ? indexAtOrBefore(props.payload.dates, props.curDate) : -1;
  const maxBarIdx = useMemo(
    () => (props.maxVisibleDate && props.payload ? indexAtOrBefore(props.payload.dates, props.maxVisibleDate) : null),
    [props.maxVisibleDate, props.payload],
  );

  const win = useMemo(
    () =>
      computeKlineWindow(view, {
        dayBarIdx: cursorBarIdx,
        totalBars: dispBars.length,
        maskFuture: props.maskFuture,
        maxBarIdx,
      }),
    [view.span, view.shift, cursorBarIdx, dispBars.length, props.maskFuture, maxBarIdx], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const s = win.s;
  const e = win.e;
  const ctxWithMax = { dayBarIdx: cursorBarIdx, totalBars: dispBars.length, maskFuture: props.maskFuture, maxBarIdx };

  const resetToInitialWindow = useCallback(() => {
    const iw = props.initialWindow;
    if (iw && props.payload) {
      const startIdx = Math.max(0, indexAtOrBefore(props.payload.dates, iw.startDate));
      const endIdx = Math.max(startIdx, indexAtOrBefore(props.payload.dates, iw.endDate));
      updateView((v) =>
        applyInitialWindow(v, { startIdx, endIdx }, dispBars.length, {
          dayBarIdx: cursorBarIdx,
          maskFuture: props.maskFuture,
          maxBarIdx,
        }),
      );
    } else {
      updateView((v) => ({ ...v, span: 110, shift: 0, yPan: 0, accX: 0 }));
    }
  }, [props.initialWindow, props.payload, dispBars.length, cursorBarIdx, props.maskFuture, maxBarIdx, updateView]);

  // token 变化（或首次非 null / instanceKey 切换后）应用批次初始窗口；token 不变不覆盖用户手动缩放平移
  useEffect(() => {
    const iw = props.initialWindow;
    if (!iw || !props.payload) return;
    if (lastInitTokenRef.current === iw.token) return;
    lastInitTokenRef.current = iw.token;
    resetToInitialWindow();
  }, [props.initialWindow, props.payload, props.instanceKey, resetToInitialWindow]);

  const readIdx =
    hoverIdx !== null && hoverIdx >= s && hoverIdx <= e && hoverIdx >= 0
      ? hoverIdx
      : !props.hideDayCursor && cursorBarIdx >= s && cursorBarIdx <= e && cursorBarIdx >= 0
        ? cursorBarIdx
        : -1;

  // 指标统一基于完整序列计算（仅 vol/amt/turn 用原始量能 bars，其余用 raw/qfq 后的完整 dispBars）
  const computeSpecsFor = (ids: readonly IndicatorId[]): IndicatorRenderSpec[] => {
    const p = props.payload;
    if (!p) return [];
    return ids.map((id) => {
      const src = id === 'vol' || id === 'amt' || id === 'turn' ? p.bars : dispBars;
      return getIndicatorSpec(id, src, view.params[id] ?? defaultIndicatorParams(id), p.extra);
    });
  };

  const mainSpecs = useMemo<IndicatorRenderSpec[]>(
    () => {
      const ordered = MAIN_OVERLAY_IDS.filter((id) => view.mainIds.includes(id));
      return props.payload ? computeSpecsFor(ordered) : [];
    },
    [props.payload, dispBars, view.mainIds, view.params], // eslint-disable-line react-hooks/exhaustive-deps
  );

  const subSpecs = useMemo<IndicatorRenderSpec[]>(
    () => (props.payload ? computeSpecsFor(view.viewSubs) : []),
    [props.payload, dispBars, view.viewSubs, view.params], // eslint-disable-line react-hooks/exhaustive-deps
  );

  const overlays = useMemo<ReturnType<typeof computeTradeOverlays>>(() => {
    const empty = { buys: [], sells: [], bands: [], costLines: [] };
    const p = props.payload;
    if (!p) return empty;
    const assetType: 'stock' | 'board' = props.isBoard || props.kind === 'board' ? 'board' : 'stock';
    const posAtCursor = positionsAtDate(props.positions, props.curDate).find(
      (it) => it.code === props.code && it.type === assetType,
    );
    return computeTradeOverlays({
      trades: props.trades,
      code: props.code,
      assetType,
      positions: props.positions,
      posAtCursor,
      cursorDate: props.curDate,
      maskFuture: props.maskFuture,
      bars: p.bars,
      priceAt: (date, rawPrice) => {
        if (priceMode !== 'qfq') return rawPrice;
        const idx = indexAtOrBefore(p.dates, date);
        const fn = idx >= 0 ? qfqRes.factorNorm[idx] : null;
        return rawPrice * (fn ?? 1);
      },
    });
  }, [
    props.payload,
    props.trades,
    props.positions,
    props.code,
    props.curDate,
    props.maskFuture,
    props.isBoard,
    props.kind,
    priceMode,
    qfqRes,
  ]);

  const mainSvg = useMemo(() => {
    if (!props.payload) return '';
    return renderMainKlineSvg({
      width,
      payload: props.payload,
      s,
      e,
      inspectBarIdx: readIdx,
      cursorBarIdx,
      view,
      overlays,
      dispBars,
      specLines: mainSpecs,
      intervalBands: props.intervalBands,
    });
  }, [props.payload, width, s, e, readIdx, cursorBarIdx, view, overlays, dispBars, mainSpecs, props.intervalBands]);

  // 单击窗口（按下累计位移 <=4px）内冻结 innerHTML 字符串，避免同步聚焦/悬停提交重建 <svg> 吞掉 click 或误触 blur
  if (!mainSvgGateRef.current.locked) mainSvgGateRef.current.lastRendered = mainSvg;
  const gatedMainSvg = mainSvgGateRef.current.locked ? mainSvgGateRef.current.frozenSvg : mainSvg;

  const subStage = useMemo<{ svg: string; height: number }>(() => {
    const perPane = props.subStagePerPaneH;
    const overrideH =
      perPane != null
        ? view.viewSubs.length === 0
          ? 56
          : 20 + view.viewSubs.length * perPane
        : undefined;
    if (!props.payload) return { svg: '', height: overrideH ?? (STAGE_H[view.stageSize] ?? STAGE_H.normal) };
    return renderSubStageSvg({
      width,
      payload: props.payload,
      s,
      e,
      inspectBarIdx: readIdx,
      view,
      subSpecs,
      heightOverride: overrideH,
    });
  }, [props.payload, props.subStagePerPaneH, width, s, e, readIdx, view, subSpecs]);

  // 宽度自适应：测量主图 SVG 的父容器 clientWidth，保证 viewBox 宽度与 SVG clientWidth 1:1
  useLayoutEffect(() => {
    if (!hasPayload) return;
    const el = mainBoxRef.current;
    if (!el) return;
    const measure = () => {
      const cw = el.clientWidth || Math.round(el.getBoundingClientRect().width);
      if (cw > 0) setWidth((prev) => (prev === cw ? prev : cw));
    };
    measure();
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(() => measure());
      ro.observe(el);
    }
    window.addEventListener('resize', measure);
    return () => {
      ro?.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [hasPayload]);

  // 原生非 passive wheel 监听（禁止用 React onWheel，避免根节点 passive 导致 preventDefault 失效）
  useEffect(() => {
    const el = mainBoxRef.current;
    if (!el || !hasPayload) return;
    const handler = (ev: WheelEvent) => {
      if (!props.focused || props.shortcutsSuspended) return;
      ev.preventDefault();
      const ctx = { dayBarIdx: cursorBarIdx, totalBars: dispBars.length, maskFuture: props.maskFuture, maxBarIdx };

      if (ev.ctrlKey || ev.metaKey) {
        const rect = el.getBoundingClientRect();
        let anchorFrac: number;
        if (rect.width > 0) {
          const px = (ev.clientX - rect.left) * (width / rect.width);
          anchorFrac = (px - PLOT_LEFT) / Math.max(1, width - PLOT_LEFT - PLOT_RIGHT_PAD);
        } else {
          anchorFrac = cursorBarIdx >= s && cursorBarIdx <= e ? (cursorBarIdx - s) / Math.max(1, e - s) : 0.5;
        }
        anchorFrac = Math.max(0, Math.min(1, anchorFrac));
        const factor = Math.max(0.7, Math.min(1.4, Math.exp(ev.deltaY * 0.0022)));
        updateView((v) => zoomKline(v, factor, anchorFrac, ctx));
        return;
      }

      let dx = ev.deltaX;
      let dy = ev.deltaY;
      if (ev.shiftKey && Math.abs(dx) < Math.abs(dy)) {
        dx = dy;
        dy = 0;
      }
      if (Math.abs(dx) > Math.abs(dy)) {
        const dBars = Math.round(dx / 10) || (dx > 0 ? 1 : -1);
        updateView((v) => panKlineX(v, dBars, ctx));
      } else if (dy !== 0) {
        updateView((v) => panKlineY(v, dy));
      }
    };
    el.addEventListener('wheel', handler, { passive: false });
    return () => {
      el.removeEventListener('wheel', handler);
    };
  }, [
    hasPayload,
    props.focused,
    props.shortcutsSuspended,
    cursorBarIdx,
    dispBars.length,
    props.maskFuture,
    maxBarIdx,
    s,
    e,
    width,
    updateView,
  ]);

  // 聚焦快捷键（弹窗打开或快捷键挂起时不响应）
  useEffect(() => {
    if (!props.focused || props.shortcutsSuspended || paramOpen || libOpen) return;
    const onKeyDown = (ev: KeyboardEvent) => {
      const t = ev.target as HTMLElement | null;
      if (
        t &&
        (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)
      ) {
        return;
      }
      const ctx = { dayBarIdx: cursorBarIdx, totalBars: dispBars.length, maskFuture: props.maskFuture, maxBarIdx };
      if (ev.key === '+' || ev.key === '=') {
        ev.preventDefault();
        updateView((v) => zoomKline(v, 0.8, 0.5, ctx));
      } else if (ev.key === '-' || ev.key === '_') {
        ev.preventDefault();
        updateView((v) => zoomKline(v, 1.25, 0.5, ctx));
      } else if (ev.key === '0') {
        ev.preventDefault();
        resetToInitialWindow();
      } else if (ev.key === 'Escape') {
        ev.stopPropagation();
        props.onBlur();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    props.focused,
    props.shortcutsSuspended,
    paramOpen,
    libOpen,
    props.onBlur,
    cursorBarIdx,
    dispBars.length,
    props.maskFuture,
    maxBarIdx,
    resetToInitialWindow,
    updateView,
  ]);

  // 点击卡片外部退出聚焦（忽略弹窗内部点击）
  useEffect(() => {
    if (!props.focused) return;
    const onDocDown = (ev: MouseEvent) => {
      const target = ev.target as Element | null;
      if (!target || typeof target.closest !== 'function') return;
      if (cardRef.current) {
        const path = typeof ev.composedPath === 'function' ? ev.composedPath() : [];
        if (cardRef.current.contains(target) || path.includes(cardRef.current)) return;
      }
      if (target.closest('.ant-modal') || target.closest('.ant-select-dropdown')) return;
      props.onBlur();
    };
    document.addEventListener('mousedown', onDocDown);
    return () => document.removeEventListener('mousedown', onDocDown);
  }, [props.focused, props.onBlur]);

  const handleChartMouseMove = (ev: React.MouseEvent<HTMLDivElement>) => {
    if (s > e) return;
    const rect = ev.currentTarget.getBoundingClientRect();
    const offsetX =
      rect.width > 0
        ? ((ev.clientX - rect.left) / rect.width) * width
        : ev.clientX > 0
          ? ev.clientX
          : (PLOT_LEFT + width - PLOT_RIGHT_PAD) / 2;
    setHoverIdx(barIndexFromOffset(offsetX, width, s, e));
  };

  const handleMouseLeave = () => setHoverIdx(null);

  // 主图左键二维拖拽平移（不依赖预先聚焦，横纵共用同一起点基准纯函数累计）
  const handleMainMouseDown = (ev: React.MouseEvent<HTMLDivElement>) => {
    if (ev.button !== 0 || !props.payload || props.shortcutsSuspended) return;
    ev.preventDefault();
    const el = mainBoxRef.current;
    if (!el) return;

    // 先锁 gate 再同步 onFocus，保证 onFocus 引发的同步渲染仍沿用当前 DOM 中的 SVG 字符串
    const gate = mainSvgGateRef.current;
    if (gate.unlockTimer != null) {
      clearTimeout(gate.unlockTimer);
      gate.unlockTimer = null;
    }
    gate.locked = true;
    gate.frozenSvg = gate.lastRendered;

    if (!props.focused) props.onFocus();
    const rect = el.getBoundingClientRect();
    const startX = ev.clientX;
    const startY = ev.clientY;
    const startView = { shift: viewRef.current.shift, yPan: viewRef.current.yPan, accX: viewRef.current.accX };
    const pxPerBar = (rect.width * 0.88 || width) / Math.max(1, e - s + 1);
    const dragCtx = ctxWithMax;

    const scheduleUnlock = () => {
      const g = mainSvgGateRef.current;
      if (g.unlockTimer != null) clearTimeout(g.unlockTimer);
      // 等紧随 mouseup 的原生 click 完整派发完后再解冻刷新，避免替换节点吞 click
      g.unlockTimer = setTimeout(() => {
        g.unlockTimer = null;
        if (!g.locked) return;
        g.locked = false;
        setSvgGateTick((t) => t + 1);
      }, 0);
    };
    const cleanupDrag = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      if (dragCleanupRef.current === cleanupDrag) dragCleanupRef.current = null;
    };
    const onMove = (me: MouseEvent) => {
      const g = mainSvgGateRef.current;
      if (g.locked && Math.hypot(me.clientX - startX, me.clientY - startY) > 4) {
        g.locked = false;
      }
      const dXBars = -(me.clientX - startX) / pxPerBar;
      const dYPan = -(me.clientY - startY) * 0.005;
      updateView((v) => dragPanKline(v, startView, dXBars, dYPan, dragCtx));
    };
    const onUp = () => {
      scheduleUnlock();
      cleanupDrag();
    };

    dragCleanupRef.current?.();
    dragCleanupRef.current = cleanupDrag;
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  // SVG 由字符串渲染，图例与子图标题操作通过事件委托处理
  const handleSvgAreaClick = (ev: React.MouseEvent<HTMLDivElement>) => {
    const target = ev.target as Element | null;
    if (!target || typeof target.closest !== 'function') return;

    const lineEl = target.closest('[data-line-off]');
    if (lineEl && ev.currentTarget.contains(lineEl)) {
      ev.stopPropagation();
      const label = lineEl.getAttribute('data-line-off');
      if (label) updateView((v) => toggleLineOff(v, label));
      return;
    }

    const actEl = target.closest('[data-sub-action]');
    if (actEl && ev.currentTarget.contains(actEl)) {
      ev.stopPropagation();
      const action = actEl.getAttribute('data-sub-action');
      const subId = actEl.getAttribute('data-sub-id') as IndicatorId | null;
      if (!subId) return;
      if (action === 'solo') updateView((v) => soloSub(v, subId));
      else if (action === 'cfg') {
        setParamTarget(subId);
        setParamOpen(true);
      } else if (action === 'remove') updateView((v) => removeSubId(v, subId));
    }
  };

  const openParam = (id: IndicatorId) => {
    setParamTarget(id);
    setParamOpen(true);
  };

  const handleParamOk = (vals: Record<string, number>) => {
    if (paramTarget) updateView((v) => setSubParams(v, paramTarget, vals));
    setParamOpen(false);
  };

  const handleLibToggle = (id: IndicatorId) => {
    updateView((v) => (v.subIds.includes(id) ? removeSubId(v, id) : addSubId(v, id)));
  };

  const paramDef = paramTarget ? INDICATOR_DEFS.find((d) => d.id === paramTarget) : undefined;
  const paramTitle = paramDef ? `参数设置（${paramDef.name}）` : '指标参数设置';
  const paramValues = paramTarget
    ? { ...(view.params[paramTarget] ?? defaultIndicatorParams(paramTarget)) }
    : {};

  const testId = props.testId ?? (props.isBoard ? 'board-kline-card' : 'stock-kline-card');

  return (
    <div
      ref={cardRef}
      className={props.focused ? 'kline-card kline-card-focused' : 'kline-card'}
      data-testid={testId}
      data-instance-key={props.instanceKey}
      data-span={view.span}
      data-ypan={view.yPan.toFixed(3)}
      data-shift={view.shift}
      data-cursor-idx={cursorBarIdx}
      data-focused={String(props.focused)}
      onClick={() => props.onFocus()}
      style={{
        background: '#131c2e',
        border: `1px solid ${props.focused ? ACCENT : BORDER}`,
        boxShadow: props.focused ? '0 0 0 2px rgba(56,189,248,0.25)' : 'none',
        borderRadius: 8,
        color: TEXT,
        fontSize: 12,
        overflow: 'hidden',
        boxSizing: 'border-box',
      }}
    >
      {props.payload == null ? (
        <div>
          {props.extraHeader}
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: 180, padding: 16 }}>
            {props.loading ? <Spin /> : <Empty description={props.missingReason || '暂无行情数据'} />}
          </div>
        </div>
      ) : (
        <>
          <MainToolbar
            name={props.payload.name}
            code={props.code}
            kind={props.kind}
            priceMode={priceMode}
            mainIds={view.mainIds}
            stageSize={view.stageSize}
            span={view.span}
            focused={props.focused}
            missingReason={props.missingReason}
            extraHeader={props.extraHeader}
            onPriceMode={(m) => updateView((v) => ({ ...v, priceMode: m }))}
            onToggleMain={(id) => updateView((v) => toggleMainId(v, id))}
            onParamMain={openParam}
            onPanBars={(dBars) => updateView((v) => panKlineX(v, dBars, ctxWithMax))}
            onZoom={(factor) => updateView((v) => zoomKline(v, factor, 0.5, ctxWithMax))}
            onReset={resetToInitialWindow}
            onStageSize={(size) => updateView((v) => ({ ...v, stageSize: size }))}
          />

          <div onClick={handleSvgAreaClick}>
            <div
              ref={mainBoxRef}
              className="kline-main-box"
              onMouseDown={handleMainMouseDown}
              onMouseMove={handleChartMouseMove}
              onMouseLeave={handleMouseLeave}
              style={{ width: '100%', height: 290, lineHeight: 0 }}
              dangerouslySetInnerHTML={{ __html: gatedMainSvg }}
            />

            <SubTabBar
              subIds={view.subIds}
              viewSubs={view.viewSubs}
              onPin={(id) => updateView((v) => togglePinSub(v, id))}
              onSolo={(id) => updateView((v) => soloSub(v, id))}
              onRemove={(id) => updateView((v) => removeSubId(v, id))}
              onAdd={() => setLibOpen(true)}
            />

            <div
              className="kline-sub-box"
              onMouseMove={handleChartMouseMove}
              onMouseLeave={handleMouseLeave}
              style={{ width: '100%', height: `${subStage.height}px`, overflow: 'hidden', lineHeight: 0 }}
              dangerouslySetInnerHTML={{ __html: subStage.svg }}
            />
          </div>
        </>
      )}

      <ParamModal
        open={paramOpen}
        title={paramTitle}
        paramsDef={paramDef?.params ?? []}
        values={paramValues}
        onOk={handleParamOk}
        onCancel={() => setParamOpen(false)}
      />
      <IndicatorLibraryModal
        open={libOpen}
        isBoard={props.isBoard}
        hasBoardScore={props.hasBoardScore ?? false}
        subIds={view.subIds}
        onToggle={handleLibToggle}
        onClose={() => setLibOpen(false)}
      />
    </div>
  );
}
