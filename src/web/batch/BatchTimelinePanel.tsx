import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Button, Checkbox, ConfigProvider, theme } from 'antd';
import { findBatchesCoveringDay } from './batchModel';
import type { BatchModel, BatchMaskView, BatchReturnStats } from './types';
import {
  BATCH_TRACK_PAD_L,
  MAX_SOLID_DAYS,
  MAX_SUB_BARS,
  computeBatchTrackGeometry,
  computeBrushRect,
  renderBatchMiniSvg,
  renderBatchTrackSvg,
} from './renderBatchTimeline';
import { useOverlayCounter } from '../context/AppContexts';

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

interface OverlapState {
  dayIdx: number;
  cands: number[];
}

const PANEL_THEME = {
  algorithm: theme.darkAlgorithm,
  token: {
    colorBgBase: '#0b1220',
    colorBgContainer: '#131c2e',
    colorBgElevated: '#1a2540',
    colorBorder: '#334155',
    colorText: '#e5ecf6',
    colorTextSecondary: '#8fa1bd',
    colorPrimary: '#38bdf8',
    borderRadius: 6,
  },
};

export function BatchTimelinePanel(props: BatchTimelinePanelProps): React.JSX.Element {
  const {
    dates,
    batches,
    maskView,
    returns,
    selectedBatchIdx,
    selectedLegIndex,
    onSelectTarget,
    onCalendarMiss,
    maskFuture,
    onMaskFutureChange,
    expanded,
    onExpandedChange,
    hint,
  } = props;

  const [pxPerDay, setPxPerDay] = useState(22);
  const [overlapState, setOverlapState] = useState<OverlapState | null>(null);
  const [moreLegsBi, setMoreLegsBi] = useState<number | null>(null);

  const moreBatch = moreLegsBi !== null ? batches[moreLegsBi] : undefined;
  const moreItem = moreLegsBi !== null ? maskView.items[moreLegsBi] : undefined;
  const moreRestSubs =
    moreBatch && moreItem && moreItem.showLegs && moreItem.showBatchRet
      ? moreItem.subBars.slice(MAX_SUB_BARS)
      : [];
  const moreOpen = Boolean(
    moreLegsBi !== null &&
      moreBatch &&
      moreItem &&
      moreItem.showLegs &&
      moreItem.showBatchRet &&
      moreRestSubs.length > 0,
  );
  useOverlayCounter(expanded && (overlapState !== null || moreOpen));

  useEffect(() => {
    if (!expanded) {
      setOverlapState(null);
      setMoreLegsBi(null);
    }
  }, [expanded]);

  useEffect(() => {
    setMoreLegsBi(null);
  }, [selectedBatchIdx, maskFuture]);

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const miniWrapRef = useRef<HTMLDivElement | null>(null);
  const suppressClickRef = useRef(false);
  const suppressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const trackDragCleanupRef = useRef<(() => void) | null>(null);
  const miniDragCleanupRef = useRef<(() => void) | null>(null);

  const trackW = useMemo(
    () => computeBatchTrackGeometry(dates.length, batches, pxPerDay).trackW,
    [dates.length, batches, pxPerDay],
  );

  const trackSvg = useMemo(
    () =>
      renderBatchTrackSvg({
        dates,
        batches,
        maskView,
        returns,
        selectedBatchIdx,
        selectedLegIndex,
        pxPerDay,
      }),
    [dates, batches, maskView, returns, selectedBatchIdx, selectedLegIndex, pxPerDay],
  );

  const miniSvg = useMemo(
    () =>
      renderBatchMiniSvg({
        batches,
        maskView,
        returns,
        selectedBatchIdx,
        trackW,
        pxPerDay,
      }),
    [batches, maskView, returns, selectedBatchIdx, trackW, pxPerDay],
  );

  const syncBrush = useCallback(() => {
    const vp = scrollRef.current;
    const mini = miniWrapRef.current;
    if (!vp || !mini) return;
    const brush = mini.querySelector('#batch-mini-brush');
    if (!brush) return;
    const { x, width } = computeBrushRect(vp.scrollLeft, vp.clientWidth, trackW);
    brush.setAttribute('x', String(x));
    brush.setAttribute('width', String(width));
  }, [trackW]);

  useLayoutEffect(() => {
    syncBrush();
  });

  useEffect(() => {
    return () => {
      trackDragCleanupRef.current?.();
      miniDragCleanupRef.current?.();
      if (suppressTimerRef.current != null) clearTimeout(suppressTimerRef.current);
    };
  }, []);

  // 选中块不在视口内时滚入（横向居中、纵向最小滚动可见）；已完全可见则不动 scrollLeft
  useEffect(() => {
    if (!expanded) return;
    const vp = scrollRef.current;
    if (!vp || vp.clientWidth <= 0) return;
    const b = batches[selectedBatchIdx];
    if (!b) return;
    const solidEndIdx = Math.min(b.batchEndIdx, b.buyIdx + MAX_SOLID_DAYS - 1);
    const x1 = BATCH_TRACK_PAD_L + b.buyIdx * pxPerDay + 2.5;
    const x2 = BATCH_TRACK_PAD_L + (solidEndIdx + 1) * pxPerDay - 2.5;
    if (x1 < vp.scrollLeft || x2 > vp.scrollLeft + vp.clientWidth) {
      const maxSL = Math.max(0, trackW - vp.clientWidth);
      const target = x1 - (vp.clientWidth - (x2 - x1)) / 2;
      vp.scrollLeft = Math.max(0, Math.min(maxSL, target));
      syncBrush();
    }
    if (vp.clientHeight > 0) {
      const geom = computeBatchTrackGeometry(dates.length, batches, pxPerDay);
      const lane = geom.laneOf[selectedBatchIdx] ?? 0;
      const blockTop = 18 + lane * 62;
      const blockBottom = blockTop + geom.blockH;
      const maxST = Math.max(0, geom.height - vp.clientHeight);
      if (blockTop < vp.scrollTop) {
        vp.scrollTop = Math.max(0, Math.min(maxST, blockTop - 4));
      } else if (blockBottom > vp.scrollTop + vp.clientHeight) {
        vp.scrollTop = Math.max(0, Math.min(maxST, blockBottom - vp.clientHeight + 4));
      }
    }
  }, [expanded, selectedBatchIdx, pxPerDay, batches, dates.length, trackW, syncBrush]);

  const scrollByStep = (dir: -1 | 1) => {
    const vp = scrollRef.current;
    if (!vp) return;
    const step = (vp.clientWidth || 400) / 3;
    const maxSL = Math.max(0, trackW - vp.clientWidth);
    vp.scrollLeft = Math.max(0, Math.min(maxSL, vp.scrollLeft + dir * step));
    syncBrush();
  };

  const handleTrackMouseDown = (ev: React.MouseEvent<HTMLDivElement>) => {
    if (ev.button !== 0) return;
    const vp = scrollRef.current;
    if (!vp) return;
    trackDragCleanupRef.current?.();

    const startX = ev.clientX;
    const startSL = vp.scrollLeft;
    let moved = false;

    const onMove = (me: MouseEvent) => {
      const dx = me.clientX - startX;
      if (Math.abs(dx) > 5) {
        moved = true;
        vp.scrollLeft = startSL - dx;
        syncBrush();
      }
    };
    const cleanup = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      if (trackDragCleanupRef.current === cleanup) trackDragCleanupRef.current = null;
    };
    const onUp = () => {
      cleanup();
      if (moved) {
        suppressClickRef.current = true;
        if (suppressTimerRef.current != null) clearTimeout(suppressTimerRef.current);
        suppressTimerRef.current = setTimeout(() => {
          suppressClickRef.current = false;
          suppressTimerRef.current = null;
        }, 0);
      }
    };

    trackDragCleanupRef.current = cleanup;
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const handleTrackClick = (ev: React.MouseEvent<HTMLDivElement>) => {
    if (suppressClickRef.current) {
      suppressClickRef.current = false;
      ev.stopPropagation();
      return;
    }
    const t = ev.target as Element | null;
    if (!t || typeof t.closest !== 'function') return;
    const host = ev.currentTarget;

    const moreEl = t.closest('[data-more-legs]');
    if (moreEl && host.contains(moreEl)) {
      const mbi = Number(moreEl.getAttribute('data-more-legs'));
      if (Number.isFinite(mbi)) {
        setOverlapState(null);
        setMoreLegsBi((prev) => (prev === mbi ? null : mbi));
      }
      return;
    }

    const legEl = t.closest('[data-leg]');
    if (legEl && host.contains(legEl)) {
      const parts = (legEl.getAttribute('data-leg') ?? '').split(':');
      const bi = Number(parts[0]);
      const li = Number(parts[1]);
      if (Number.isFinite(bi) && Number.isFinite(li)) {
        setMoreLegsBi(null);
        onSelectTarget(bi, li, true);
      }
      return;
    }

    const blkEl = t.closest('[data-bi]');
    if (blkEl && host.contains(blkEl)) {
      const bi = Number(blkEl.getAttribute('data-bi'));
      if (Number.isFinite(bi)) {
        setMoreLegsBi(null);
        onSelectTarget(bi, 0);
      }
      return;
    }

    const calEl = t.closest('[data-cal]');
    if (calEl && host.contains(calEl)) {
      const dayIdx = Number(calEl.getAttribute('data-cal'));
      if (!Number.isFinite(dayIdx)) return;
      const { covering } = findBatchesCoveringDay(batches, dayIdx);
      if (covering.length === 0) {
        setOverlapState(null);
        setMoreLegsBi(null);
        onCalendarMiss?.(dayIdx);
      } else if (covering.length === 1) {
        setOverlapState(null);
        setMoreLegsBi(null);
        onSelectTarget(covering[0], 0);
      } else {
        setMoreLegsBi(null);
        setOverlapState({ dayIdx, cands: covering });
      }
    }
  };

  const handleMiniMouseDown = (ev: React.MouseEvent<HTMLDivElement>) => {
    if (ev.button !== 0) return;
    const host = miniWrapRef.current;
    const vp = scrollRef.current;
    if (!host || !vp) return;
    miniDragCleanupRef.current?.();

    const applyAt = (clientX: number) => {
      const rect = host.getBoundingClientRect();
      if (rect.width <= 0 || vp.clientWidth <= 0) return;
      const frac = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
      const maxSL = Math.max(0, trackW - vp.clientWidth);
      const trackPos = Math.max(0, Math.min(trackW, ((frac * 1180 - 10) / 1160) * trackW));
      const targetLeft = trackPos - vp.clientWidth / 2;
      vp.scrollLeft = Math.max(0, Math.min(maxSL, targetLeft));
      syncBrush();
    };

    applyAt(ev.clientX);
    const onMove = (me: MouseEvent) => applyAt(me.clientX);
    const cleanup = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      if (miniDragCleanupRef.current === cleanup) miniDragCleanupRef.current = null;
    };
    const onUp = () => cleanup();

    miniDragCleanupRef.current = cleanup;
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const prevDisabled = batches.length === 0 || selectedBatchIdx <= 0;
  const nextDisabled = batches.length === 0 || selectedBatchIdx >= batches.length - 1;
  const selBatch = batches[selectedBatchIdx];
  const posText = `第 ${selectedBatchIdx + 1} / ${batches.length} 批${selBatch ? ` · ${selBatch.buyDate.slice(5)} 建仓` : ''}`;

  const morePopup =
    moreBatch && moreLegsBi !== null && moreItem && moreItem.showLegs && moreItem.showBatchRet && moreRestSubs.length > 0 ? (
      <div
        data-testid="batch-more-legs-pop"
        style={{
          position: 'absolute',
          right: 16,
          top: 42,
          zIndex: 30,
          minWidth: 240,
          background: '#1a2540',
          border: '1px solid #38bdf8',
          borderRadius: 6,
          padding: '8px 10px',
          boxShadow: '0 6px 20px rgba(0,0,0,0.45)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
          <span style={{ fontSize: 12, color: '#8fa1bd' }}>
            {`第 ${moreBatch.no} 批 · 其余 ${moreRestSubs.length} 条腿`}
          </span>
          <Button
            size="small"
            type="text"
            data-testid="batch-more-legs-close"
            onClick={() => setMoreLegsBi(null)}
          >
            关闭
          </Button>
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4, maxHeight: 220, overflowY: 'auto' }}>
          {moreRestSubs.map((sb) => {
            const leg = moreBatch.legs.find((l) => l.legIndex === sb.legIndex);
            const stLeg =
              returns[moreBatch.id]?.legs.find((l) => l.legIndex === sb.legIndex) ??
              returns[moreBatch.id]?.legs[sb.legIndex];
            const retPct = stLeg?.legRetPct;
            const pctText =
              retPct != null && Number.isFinite(retPct)
                ? `${retPct >= 0 ? '+' : ''}${retPct.toFixed(1)}%`
                : leg?.sellDate == null
                  ? '持有中'
                  : '--';
            return (
              <button
                key={sb.legIndex}
                type="button"
                data-testid="batch-more-legs-item"
                data-leg-index={sb.legIndex}
                onClick={() => {
                  const targetBi = moreLegsBi;
                  setMoreLegsBi(null);
                  onSelectTarget(targetBi, sb.legIndex, true);
                }}
                style={{
                  textAlign: 'left',
                  background: '#131c2e',
                  color: '#e5ecf6',
                  border: '1px solid #334155',
                  borderRadius: 4,
                  padding: '4px 8px',
                  fontSize: 12,
                  cursor: 'pointer',
                }}
              >
                {`${leg?.name || leg?.code || ''} ${leg?.code ?? ''} · ${pctText}`}
              </button>
            );
          })}
        </div>
      </div>
    ) : null;

  const navButtons = (
    <>
      <Button
        size="small"
        data-testid="batch-prev"
        disabled={prevDisabled}
        onClick={() => {
          setMoreLegsBi(null);
          onSelectTarget(Math.max(0, selectedBatchIdx - 1), 0);
        }}
      >
        ◀ 上一批
      </Button>
      <span data-testid="batch-timeline-pos" style={{ fontWeight: 600, color: '#e5ecf6', fontSize: 12 }}>
        {posText}
      </span>
      <Button
        size="small"
        data-testid="batch-next"
        disabled={nextDisabled}
        onClick={() => {
          setMoreLegsBi(null);
          onSelectTarget(Math.min(batches.length - 1, selectedBatchIdx + 1), 0);
        }}
      >
        下一批 ▶
      </Button>
    </>
  );

  return (
    <ConfigProvider button={{ autoInsertSpace: false }} theme={PANEL_THEME}>
      {expanded ? (
        <div
          data-testid="batch-timeline-panel"
          style={{
            position: 'relative',
            background: '#131c2e',
            border: '1px solid #334155',
            borderRadius: 8,
            padding: '6px 10px',
            color: '#e5ecf6',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 6, marginBottom: 4 }}>
            {navButtons}
            <Button size="small" data-testid="batch-scroll-left" onClick={() => scrollByStep(-1)}>
              ◀ 向左滑
            </Button>
            <Button size="small" data-testid="batch-scroll-right" onClick={() => scrollByStep(1)}>
              向右滑 ▶
            </Button>
            <Button size="small" data-testid="batch-zoom-out" onClick={() => setPxPerDay((p) => Math.max(18, p - 6))}>
              －缩窄
            </Button>
            <Button size="small" data-testid="batch-zoom-in" onClick={() => setPxPerDay((p) => Math.min(76, p + 6))}>
              ＋加宽
            </Button>
            <Checkbox
              checked={maskFuture}
              onChange={(e) => {
                setMoreLegsBi(null);
                onMaskFutureChange(e.target.checked);
              }}
            >
              遮罩未来走势
            </Checkbox>
            <span style={{ fontSize: 11, color: '#8fa1bd' }}>点色块选批次 · 点子条看个股 · 点顶部日期底尺定位</span>
            {hint ? (
              <span data-testid="batch-timeline-hint" style={{ color: '#38bdf8', fontSize: 11 }}>
                {hint}
              </span>
            ) : null}
            <Button
              size="small"
              data-testid="batch-collapse"
              style={{ marginLeft: 'auto' }}
              onClick={() => {
                setOverlapState(null);
                setMoreLegsBi(null);
                onExpandedChange(false);
              }}
            >
              收起时间轴
            </Button>
          </div>

          <div
            ref={scrollRef}
            data-testid="batch-track-scroll"
            onScroll={syncBrush}
            onMouseDown={handleTrackMouseDown}
            onClick={handleTrackClick}
            style={{
              overflowX: 'auto',
              overflowY: 'auto',
              maxHeight: 200,
              borderRadius: 4,
              cursor: 'grab',
              userSelect: 'none',
              background: '#0b1220',
            }}
            dangerouslySetInnerHTML={{ __html: trackSvg }}
          />

          <div
            ref={miniWrapRef}
            data-testid="batch-mini-wrap"
            onMouseDown={handleMiniMouseDown}
            style={{ width: '100%', marginTop: 3, lineHeight: 0, cursor: 'pointer', userSelect: 'none' }}
            dangerouslySetInnerHTML={{ __html: miniSvg }}
          />

          {overlapState ? (
            <div
              data-testid="batch-overlap-pop"
              style={{
                position: 'absolute',
                right: 16,
                top: 42,
                zIndex: 30,
                minWidth: 230,
                background: '#1a2540',
                border: '1px solid #38bdf8',
                borderRadius: 6,
                padding: '8px 10px',
                boxShadow: '0 6px 20px rgba(0,0,0,0.45)',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
                <span style={{ fontSize: 12, color: '#8fa1bd' }}>该日持有区间覆盖多个批次</span>
                <Button
                  size="small"
                  type="text"
                  data-testid="batch-overlap-close"
                  onClick={() => setOverlapState(null)}
                >
                  关闭
                </Button>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                {overlapState.cands.map((bi) => {
                  const b = batches[bi];
                  if (!b) return null;
                  const item = maskView.items[bi];
                  let extra = '';
                  if (item && item.showBatchRet) {
                    const v = returns[b.id]?.batchRetPct;
                    extra = v != null ? ` · ${v >= 0 ? '+' : ''}${v.toFixed(1)}%` : ' · --';
                  } else if (item) {
                    extra = item.showLegs ? ' · 持有中（已遮罩）' : ' · 未揭示';
                  }
                  return (
                    <button
                      key={bi}
                      type="button"
                      data-testid="batch-overlap-item"
                      data-bi={bi}
                      onClick={() => {
                        setOverlapState(null);
                        onSelectTarget(bi, 0);
                      }}
                      style={{
                        textAlign: 'left',
                        background: bi === selectedBatchIdx ? '#132233' : '#131c2e',
                        color: '#e5ecf6',
                        border: `1px solid ${bi === selectedBatchIdx ? '#38bdf8' : '#334155'}`,
                        borderRadius: 4,
                        padding: '4px 8px',
                        fontSize: 12,
                        cursor: 'pointer',
                      }}
                    >
                      {`第 ${b.no} 批 · ${b.buyDate} 建仓${extra}`}
                    </button>
                  );
                })}
              </div>
            </div>
          ) : null}

          {morePopup}
        </div>
      ) : (
        <div
          data-testid="batch-timeline-compact"
          style={{
            display: 'flex',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: 6,
            padding: '5px 10px',
            background: '#131c2e',
            border: '1px solid #334155',
            borderRadius: 8,
            color: '#e5ecf6',
          }}
        >
          {navButtons}
          <Button
            size="small"
            data-testid="batch-expand"
            style={{ marginLeft: 'auto' }}
            onClick={() => onExpandedChange(true)}
          >
            展开时间轴
          </Button>
        </div>
      )}
    </ConfigProvider>
  );
}
