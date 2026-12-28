import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Button, Checkbox, ConfigProvider, Input, Select, theme } from 'antd';
import { indexAtOrBefore } from '../../shared/dateCode';
import {
  clampBrushWindow,
  ensureCursorInBrush,
  findTradeStepIndex,
  idxFromClientX,
  stepBrushView,
} from './timelineMath';
import { TIMELINE_PAD_L, TIMELINE_PAD_R, renderTimelineSvg } from './renderTimeline';

export interface TimelinePanelProps {
  dates: string[];
  equityNavs: (number | null)[];
  hs300Navs: (number | null)[];
  extraBenchmarks?: { label: string; nav: (number | null)[] }[];
  posRatios: (number | null)[];
  drawdowns: (number | null)[];
  marketAmtYi: (number | null)[];
  tradeMarkers: { dayIdx: number; side: 'buy' | 'sell' }[];
  dayIdx: number;
  onJump: (idx: number) => void;
  expanded: boolean;
  onExpandedChange: (exp: boolean) => void;
  playing: boolean;
  onPlayingChange: (playing: boolean) => void;
  speedMs: number;
  onSpeedMsChange: (ms: number) => void;
  maskFuture: boolean;
  onMaskFutureChange: (v: boolean) => void;
  focused: boolean;
  onFocus: () => void;
  onBlur: () => void;
  shortcutsSuspended: boolean;
}

type SubKind = 'pos' | 'dd' | 'amt';

interface DragState {
  mode: 'jump' | 'l' | 'r' | 'mid';
  startClientX: number;
  startS: number;
  startE: number;
  lastIdx: number;
}

const MONO_FONT = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
const MIN_WIN = 0.005;

const SUB_OPTIONS: { value: SubKind; label: string }[] = [
  { value: 'pos', label: '仓位比例' },
  { value: 'dd', label: '回撤' },
  { value: 'amt', label: '全市场成交额' },
];

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

function isNum(v: number | null | undefined): v is number {
  return v != null && Number.isFinite(v);
}

/** 收起态迷你净值曲线带：x 在 [0, w] 上全区间线性映射（与点击 idxFromClientX 严格互逆）。 */
function renderMiniRibbonSvg(
  equityNavs: (number | null)[],
  tradeMarkers: { dayIdx: number; side: 'buy' | 'sell' }[],
  dayIdx: number,
  width: number,
  maskFuture: boolean,
): string {
  const w = Math.max(1, width);
  const h = 34;
  const n = equityNavs.length;
  const lastIdx = Math.max(0, n - 1);
  const ci = clamp(Math.round(Number.isFinite(dayIdx) ? dayIdx : 0), 0, lastIdx);
  const visibleEnd = maskFuture ? ci : lastIdx;
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = 0; i <= visibleEnd; i++) {
    const v = equityNavs[i];
    if (!isNum(v)) continue;
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) {
    lo = 0.9;
    hi = 1.1;
  }
  if (hi - lo < 1e-9) {
    lo -= 0.05;
    hi += 0.05;
  }
  const xOf = (i: number) => (i / Math.max(1, lastIdx)) * w;
  const yOf = (v: number) => h - 6 - ((v - lo) / (hi - lo)) * (h - 10);

  let d = '';
  let pen = false;
  for (let i = 0; i <= visibleEnd; i++) {
    const v = equityNavs[i];
    if (!isNum(v)) {
      pen = false;
      continue;
    }
    d += pen ? `L${xOf(i).toFixed(1)} ${yOf(v).toFixed(1)}` : `M${xOf(i).toFixed(1)} ${yOf(v).toFixed(1)}`;
    pen = true;
  }

  const ticks: string[] = [];
  let lastTickX = -Infinity;
  for (const m of tradeMarkers) {
    if (!Number.isFinite(m.dayIdx) || m.dayIdx < 0 || m.dayIdx > lastIdx) continue;
    if (maskFuture && m.dayIdx > ci) continue;
    const tx = xOf(m.dayIdx);
    if (tx - lastTickX < 3) continue;
    lastTickX = tx;
    const c = m.side === 'buy' ? '#f04b5f' : '#16b876';
    ticks.push(`<line x1="${tx.toFixed(1)}" y1="29" x2="${tx.toFixed(1)}" y2="33" stroke="${c}" stroke-width="1.2"/>`);
  }

  const cx = xOf(ci);
  return (
    `<svg viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" xmlns="http://www.w3.org/2000/svg" style="display:block;width:100%;height:34px">` +
    `<rect x="0" y="0" width="${w}" height="${h}" fill="#0b1220" rx="3"/>` +
    (d ? `<path d="${d}" fill="none" stroke="#38bdf8" stroke-width="1.2"/>` : '') +
    ticks.join('') +
    `<line x1="${cx.toFixed(2)}" y1="1" x2="${cx.toFixed(2)}" y2="${h - 1}" stroke="#ffffff" stroke-width="1.5"/>` +
    `</svg>`
  );
}

export function TimelinePanel(props: TimelinePanelProps) {
  const {
    dates,
    equityNavs,
    posRatios,
    drawdowns,
    marketAmtYi,
    tradeMarkers,
    dayIdx,
    expanded,
    playing,
    speedMs,
    maskFuture,
    focused,
  } = props;

  const propsRef = useRef(props);
  propsRef.current = props;

  const rootRef = useRef<HTMLDivElement | null>(null);
  const mainBoxRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<DragState | null>(null);
  const miniDragRef = useRef<{ active: boolean; lastIdx: number }>({ active: false, lastIdx: -1 });

  const [win, setWin] = useState<{ viewS: number; viewE: number }>({ viewS: 0, viewE: 1 });
  const [subKind, setSubKind] = useState<SubKind>('pos');
  const [sticky, setSticky] = useState(true);
  const [jumpText, setJumpText] = useState('');
  const [width, setWidth] = useState(1000);

  // 播放游标：播放期间由定时器推进，暂停或非连续外部跳变时与 dayIdx 对齐
  const playCursorRef = useRef(dayIdx);
  useEffect(() => {
    if (!playing || Math.abs(dayIdx - playCursorRef.current) > 1) {
      playCursorRef.current = dayIdx;
    }
  }, [dayIdx, playing]);

  useEffect(() => {
    if (!playing) return;
    const id = setInterval(() => {
      const next = playCursorRef.current + 1;
      if (next < propsRef.current.dates.length) {
        playCursorRef.current = next;
        propsRef.current.onJump(next);
      } else {
        propsRef.current.onPlayingChange(false);
      }
    }, speedMs);
    return () => clearInterval(id);
  }, [playing, speedMs, dates.length]);

  // 播放自动移窗：仅当窗口真的变化时才返回新对象，避免死循环
  useEffect(() => {
    setWin((w) => {
      const n = ensureCursorInBrush(w.viewS, w.viewE, dayIdx, dates.length);
      return Math.abs(n.viewS - w.viewS) < 1e-9 && Math.abs(n.viewE - w.viewE) < 1e-9
        ? w
        : { viewS: n.viewS, viewE: n.viewE };
    });
  }, [dayIdx, dates.length]);

  // 主图宽度自适应：保证 SVG viewBox 宽度与真实 clientWidth 1:1
  useLayoutEffect(() => {
    if (!expanded) return;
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
  }, [expanded]);

  // 主图原生非 passive wheel：未聚焦直接 return 不 preventDefault
  useEffect(() => {
    if (!expanded) return;
    const el = mainBoxRef.current;
    if (!el) return;
    const handler = (ev: WheelEvent) => {
      const p = propsRef.current;
      if (!p.focused || p.shortcutsSuspended) return;
      ev.preventDefault();

      if (ev.ctrlKey || ev.metaKey) {
        const svgEl = el.querySelector('svg');
        const rect = svgEl ? svgEl.getBoundingClientRect() : el.getBoundingClientRect();
        let anchor = 0.5;
        if (rect.width > 0) {
          const plotL = rect.left + (rect.width * TIMELINE_PAD_L) / width;
          const plotW = (rect.width * Math.max(1, width - TIMELINE_PAD_L - TIMELINE_PAD_R)) / width;
          anchor = clamp((ev.clientX - plotL) / Math.max(1, plotW), 0, 1);
        }
        const factor = Math.exp(clamp(ev.deltaY, -240, 240) * 0.002);
        setWin((w0) => {
          const cw = w0.viewE - w0.viewS;
          const nw = clamp(cw * factor, MIN_WIN, 1);
          const anchorGlobal = w0.viewS + anchor * cw;
          const ns = clamp(anchorGlobal - anchor * nw, 0, Math.max(0, 1 - nw));
          return clampBrushWindow(ns, ns + nw);
        });
        return;
      }

      const dxPx = ev.shiftKey && ev.deltaX === 0 ? ev.deltaY : ev.deltaX;
      if (dxPx !== 0) {
        setWin((w0) => {
          const cw = w0.viewE - w0.viewS;
          const ns = clamp(w0.viewS + (dxPx / 600) * cw, 0, Math.max(0, 1 - cw));
          return clampBrushWindow(ns, ns + cw);
        });
      }
    };
    el.addEventListener('wheel', handler, { passive: false });
    return () => {
      el.removeEventListener('wheel', handler);
    };
  }, [expanded, width]);

  // 点击外部 / Esc 退出时间轴聚焦（T 与方向键留给 App 统一绑定）
  useEffect(() => {
    if (!focused) return;
    const onDocDown = (ev: MouseEvent) => {
      const target = ev.target as Element | null;
      if (!target || typeof target.closest !== 'function') return;
      if (rootRef.current?.contains(target)) return;
      if (target.closest('.ant-select-dropdown') || target.closest('.ant-modal')) return;
      propsRef.current.onBlur();
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key !== 'Escape' || propsRef.current.shortcutsSuspended) return;
      const t = ev.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
      propsRef.current.onBlur();
    };
    document.addEventListener('mousedown', onDocDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onDocDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [focused]);

  const tradeFlags = useMemo(() => {
    const flags = new Array<boolean>(dates.length).fill(false);
    for (const m of tradeMarkers) {
      if (m.dayIdx >= 0 && m.dayIdx < dates.length) flags[m.dayIdx] = true;
    }
    return flags;
  }, [tradeMarkers, dates.length]);

  const subValues = subKind === 'pos' ? posRatios : subKind === 'dd' ? drawdowns : marketAmtYi;
  const svgHtml = useMemo(
    () =>
      renderTimelineSvg({
        width,
        dates,
        equityNavs,
        hs300Navs: props.hs300Navs,
        extraBenchmarks: props.extraBenchmarks,
        subValues,
        subKind,
        viewS: win.viewS,
        viewE: win.viewE,
        dayIdx,
        maskFuture,
        tradeMarkers,
      }),
    [width, dates, equityNavs, props.hs300Navs, props.extraBenchmarks, subValues, subKind, win.viewS, win.viewE, dayIdx, maskFuture, tradeMarkers],
  );
  const miniSvgHtml = useMemo(
    () => renderMiniRibbonSvg(equityNavs, tradeMarkers, dayIdx, Math.max(160, width - 360), maskFuture),
    [equityNavs, tradeMarkers, dayIdx, width, maskFuture],
  );

  const jumpTo = (idx: number) => {
    if (dates.length <= 0) return;
    const target = clamp(Math.round(idx), 0, dates.length - 1);
    playCursorRef.current = target;
    props.onPlayingChange(false);
    props.onJump(target);
  };

  const handleTogglePlay = () => {
    if (playing) {
      playCursorRef.current = dayIdx;
      props.onPlayingChange(false);
      return;
    }
    if (dates.length > 0 && dayIdx >= dates.length - 1) {
      playCursorRef.current = 0;
      props.onJump(0);
    } else {
      playCursorRef.current = dayIdx;
    }
    props.onPlayingChange(true);
  };

  const doJumpDate = () => {
    const v = jumpText.trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return;
    const idx = indexAtOrBefore(dates, v);
    jumpTo(idx < 0 ? 0 : idx);
  };

  const computeMainIdx = (clientX: number, host: HTMLElement): number => {
    const svgEl = host.querySelector('svg');
    const rect = svgEl ? svgEl.getBoundingClientRect() : host.getBoundingClientRect();
    const rectW = rect.width > 0 ? rect.width : 1000;
    const lastIdx = Math.max(0, dates.length - 1);
    const raw = idxFromClientX(
      clientX,
      rect.left,
      rectW,
      TIMELINE_PAD_L,
      TIMELINE_PAD_R,
      win.viewS * lastIdx,
      win.viewE * lastIdx,
    );
    return clamp(Math.round(raw), 0, lastIdx);
  };

  const handleMainPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.stopPropagation();
    props.onFocus();
    try {
      e.currentTarget.setPointerCapture?.(e.pointerId);
    } catch {
      // 某些合成事件无活动 pointer，忽略即可
    }
    const targetEl = e.target as Element | null;
    const partEl = targetEl?.getAttribute?.('data-brush-part')
      ? targetEl
      : targetEl?.closest?.('[data-brush-part]');
    const part = partEl?.getAttribute('data-brush-part') ?? null;

    props.onPlayingChange(false);
    if (part === 'l' || part === 'r' || part === 'mid') {
      dragRef.current = {
        mode: part,
        startClientX: e.clientX,
        startS: win.viewS,
        startE: win.viewE,
        lastIdx: -1,
      };
      return;
    }

    if (!Number.isFinite(e.clientX)) return;

    const idx = computeMainIdx(e.clientX, e.currentTarget);
    dragRef.current = {
      mode: 'jump',
      startClientX: e.clientX,
      startS: win.viewS,
      startE: win.viewE,
      lastIdx: idx,
    };
    props.onJump(idx);
  };

  const handleMainPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = dragRef.current;
    if (!d) return;
    if (!Number.isFinite(e.clientX)) return;
    if (d.mode === 'jump') {
      const idx = computeMainIdx(e.clientX, e.currentTarget);
      if (idx !== d.lastIdx) {
        d.lastIdx = idx;
        props.onJump(idx);
      }
      return;
    }

    const svgEl = e.currentTarget.querySelector('svg');
    const rectW = (svgEl ? svgEl.getBoundingClientRect().width : e.currentTarget.getBoundingClientRect().width) || width || 1000;
    const plotPx = Math.max(1, rectW - TIMELINE_PAD_L - TIMELINE_PAD_R);
    const dRatio = (e.clientX - d.startClientX) / plotPx;

    if (d.mode === 'l') {
      const ns = clamp(d.startS + dRatio, 0, d.startE - MIN_WIN);
      setWin(clampBrushWindow(ns, d.startE));
    } else if (d.mode === 'r') {
      const ne = clamp(d.startE + dRatio, d.startS + MIN_WIN, 1);
      setWin(clampBrushWindow(d.startS, ne));
    } else {
      const bw = d.startE - d.startS;
      const ns = clamp(d.startS + dRatio, 0, Math.max(0, 1 - bw));
      setWin(clampBrushWindow(ns, ns + bw));
    }
  };

  const handleMainPointerEnd = (e: React.PointerEvent<HTMLDivElement>) => {
    dragRef.current = null;
    try {
      e.currentTarget.releasePointerCapture?.(e.pointerId);
    } catch {
      // ignore
    }
  };

  const computeMiniIdx = (clientX: number, host: HTMLElement): number => {
    const svgEl = host.querySelector('svg');
    const rect = svgEl ? svgEl.getBoundingClientRect() : host.getBoundingClientRect();
    const rectW = rect.width > 0 ? rect.width : 600;
    const lastIdx = Math.max(0, dates.length - 1);
    return clamp(Math.round(idxFromClientX(clientX, rect.left, rectW, 0, 0, 0, lastIdx)), 0, lastIdx);
  };

  const handleMiniPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.stopPropagation();
    props.onFocus();
    if (!Number.isFinite(e.clientX)) return;
    props.onPlayingChange(false);
    try {
      e.currentTarget.setPointerCapture?.(e.pointerId);
    } catch {
      // ignore
    }
    const idx = computeMiniIdx(e.clientX, e.currentTarget);
    miniDragRef.current = { active: true, lastIdx: idx };
    if (dates.length > 0) {
      playCursorRef.current = idx;
      props.onJump(idx);
    }
  };

  const handleMiniPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!miniDragRef.current.active || dates.length <= 0) return;
    const idx = computeMiniIdx(e.clientX, e.currentTarget);
    if (idx !== miniDragRef.current.lastIdx) {
      miniDragRef.current.lastIdx = idx;
      playCursorRef.current = idx;
      props.onJump(idx);
    }
  };

  const handleMiniPointerEnd = (e: React.PointerEvent<HTMLDivElement>) => {
    miniDragRef.current = { active: false, lastIdx: -1 };
    try {
      e.currentTarget.releasePointerCapture?.(e.pointerId);
    } catch {
      // ignore
    }
  };

  const speedOptions = [
    { value: 400, label: '慢 · 400ms' },
    { value: 150, label: '中 · 150ms' },
    { value: 40, label: '快 · 40ms' },
    ...([400, 150, 40].includes(speedMs) ? [] : [{ value: speedMs, label: `${speedMs}ms/步` }]),
  ];

  const navNow = equityNavs[dayIdx];
  const posNow = posRatios[dayIdx];
  const retPct = isNum(navNow) ? (navNow - 1) * 100 : null;
  const summaryText = `净值 ${isNum(navNow) ? navNow.toFixed(3) : '--'} · 累计 ${
    retPct !== null ? `${retPct >= 0 ? '+' : ''}${retPct.toFixed(1)}%` : '--'
  } · 仓位 ${isNum(posNow) ? `${(posNow * 100).toFixed(0)}%` : '--'}`;

  const dateSpanStyle: React.CSSProperties = {
    fontFamily: MONO_FONT,
    fontWeight: 700,
    color: '#e5ecf6',
    letterSpacing: 0.3,
  };

  const expandedPanel = (
    <div
      data-testid="timeline-panel"
      style={{
        background: '#131c2e',
        border: `1px solid ${focused ? '#38bdf8' : '#263350'}`,
        borderRadius: 8,
        padding: '8px 10px',
        color: '#e5ecf6',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 6, marginBottom: 6 }}>
        <span data-testid="timeline-date" style={{ ...dateSpanStyle, fontSize: 18, marginRight: 4 }}>
          {dates[dayIdx] ?? '--'}
        </span>
        <Button size="small" data-testid="btn-prev-day" onClick={() => jumpTo(dayIdx - 1)}>
          前一天
        </Button>
        <Button
          size="small"
          type={playing ? 'primary' : 'default'}
          data-testid="btn-toggle-play"
          onClick={handleTogglePlay}
        >
          {playing ? '暂停' : '播放'}
        </Button>
        <Button size="small" data-testid="btn-next-day" onClick={() => jumpTo(dayIdx + 1)}>
          后一天
        </Button>
        <Button
          size="small"
          data-testid="btn-prev-trade"
          onClick={() => jumpTo(findTradeStepIndex(tradeFlags, dayIdx, -1))}
        >
          上一调仓
        </Button>
        <Button
          size="small"
          data-testid="btn-next-trade"
          onClick={() => jumpTo(findTradeStepIndex(tradeFlags, dayIdx, 1))}
        >
          下一调仓
        </Button>

        <Input
          size="small"
          data-testid="input-jump-date"
          placeholder="YYYY-MM-DD"
          style={{ width: 115 }}
          value={jumpText}
          onChange={(e) => setJumpText(e.target.value)}
          onPressEnter={doJumpDate}
        />
        <Button size="small" onClick={doJumpDate}>
          跳转
        </Button>

        <span style={{ fontSize: 12, color: '#8fa1bd', marginLeft: 2 }}>速度</span>
        <Select
          size="small"
          data-testid="select-speed"
          style={{ width: 118 }}
          value={speedMs}
          onChange={(ms) => props.onSpeedMsChange(ms)}
          options={speedOptions}
        />

        <Checkbox
          checked={maskFuture}
          onChange={(e) => props.onMaskFutureChange(e.target.checked)}
        >
          遮罩未来走势
        </Checkbox>

        <Button
          size="small"
          data-testid="btn-toggle-timeline"
          style={{ marginLeft: 'auto' }}
          onClick={() => props.onExpandedChange(false)}
        >
          收起时间轴
        </Button>
      </div>

      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: 6,
          marginBottom: 6,
          fontSize: 12,
          color: '#8fa1bd',
        }}
      >
        <span>区间</span>
        <Button size="small" onClick={() => setWin(clampBrushWindow(0, 1))}>
          全段
        </Button>
        <Button size="small" onClick={() => setWin(clampBrushWindow(2 / 3, 1))}>
          近1/3段
        </Button>
        <Button size="small" onClick={() => setWin(clampBrushWindow(8 / 9, 1))}>
          近1/9段
        </Button>
        <Button
          size="small"
          onClick={() =>
            setWin(stepBrushView(win.viewS, win.viewE, { type: 'center', value: dayIdx / Math.max(1, dates.length - 1) }))
          }
        >
          定位当前
        </Button>
        <Button
          size="small"
          aria-label="窗口左移"
          onClick={() => setWin(stepBrushView(win.viewS, win.viewE, { type: 'left' }))}
        >
          ◀
        </Button>
        <Button
          size="small"
          aria-label="窗口右移"
          onClick={() => setWin(stepBrushView(win.viewS, win.viewE, { type: 'right' }))}
        >
          ▶
        </Button>

        <span style={{ marginLeft: 8 }}>副图</span>
        <Select
          size="small"
          data-testid="select-sub-kind"
          style={{ width: 136 }}
          value={subKind}
          onChange={(v) => setSubKind(v as SubKind)}
          options={SUB_OPTIONS}
        />

        <div style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 10, fontSize: 11 }}>
          <span style={{ color: '#38bdf8' }}>— 策略净值</span>
          <span style={{ color: '#f59e0b' }}>┄ 沪深300</span>
          <span style={{ color: '#f04b5f' }}>▲ 买入</span>
          <span style={{ color: '#16b876' }}>▼ 卖出</span>
        </div>
      </div>

      <div
        ref={mainBoxRef}
        data-focused={String(focused)}
        onPointerDown={handleMainPointerDown}
        onPointerMove={handleMainPointerMove}
        onPointerUp={handleMainPointerEnd}
        onPointerCancel={handleMainPointerEnd}
        style={{ width: '100%', padding: 0, lineHeight: 0, touchAction: 'none', cursor: 'crosshair', userSelect: 'none' }}
        dangerouslySetInnerHTML={{ __html: svgHtml }}
      />
      <div style={{ fontSize: 11, color: '#8fa1bd', marginTop: 4, lineHeight: 1.4 }}>
        {focused
          ? '时间轴已聚焦：Ctrl/⌘ + 滚轮缩放区间，横向滚轮平移区间，Esc 或点击外部退出聚焦。'
          : '单击或拖动主图跳转交易日；点击图表聚焦后可用滚轮缩放/平移区间。'}
      </div>
    </div>
  );

  const collapsedBar = (
    <div
      data-testid="sticky-timeline-bar"
      style={{
        position: sticky ? 'sticky' : 'relative',
        top: sticky ? 0 : undefined,
        zIndex: 40,
        display: 'flex',
        alignItems: 'center',
        flexWrap: 'wrap',
        gap: 6,
        padding: '5px 10px',
        background: '#131c2e',
        border: `1px solid ${focused ? '#38bdf8' : '#263350'}`,
        borderRadius: sticky ? 0 : 8,
        boxShadow: sticky ? '0 4px 12px rgba(0,0,0,0.35)' : undefined,
        color: '#e5ecf6',
      }}
    >
      <span data-testid="timeline-date" style={{ ...dateSpanStyle, fontSize: 16 }}>
        {dates[dayIdx] ?? '--'}
      </span>
      <Button size="small" data-testid="btn-prev-day" aria-label="前一天" onClick={() => jumpTo(dayIdx - 1)}>
        ◀
      </Button>
      <Button
        size="small"
        type={playing ? 'primary' : 'default'}
        data-testid="btn-toggle-play"
        onClick={handleTogglePlay}
      >
        {playing ? '暂停' : '播放'}
      </Button>
      <Button size="small" data-testid="btn-next-day" aria-label="后一天" onClick={() => jumpTo(dayIdx + 1)}>
        ▶
      </Button>
      <Button
        size="small"
        data-testid="btn-prev-trade"
        onClick={() => jumpTo(findTradeStepIndex(tradeFlags, dayIdx, -1))}
      >
        上一调仓
      </Button>
      <Button
        size="small"
        data-testid="btn-next-trade"
        onClick={() => jumpTo(findTradeStepIndex(tradeFlags, dayIdx, 1))}
      >
        下一调仓
      </Button>

      <Select
        size="small"
        data-testid="select-speed"
        style={{ width: 112 }}
        value={speedMs}
        onChange={(ms) => props.onSpeedMsChange(ms)}
        options={speedOptions}
      />

      <span style={{ fontSize: 11, color: '#8fa1bd', whiteSpace: 'nowrap' }}>{summaryText}</span>

      <div
        data-testid="mini-ribbon"
        onPointerDown={handleMiniPointerDown}
        onPointerMove={handleMiniPointerMove}
        onPointerUp={handleMiniPointerEnd}
        onPointerCancel={handleMiniPointerEnd}
        style={{
          flex: '1 1 160px',
          minWidth: 140,
          height: 34,
          cursor: 'crosshair',
          touchAction: 'none',
          lineHeight: 0,
        }}
        dangerouslySetInnerHTML={{ __html: miniSvgHtml }}
      />

      <label
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: 4,
          fontSize: 12,
          color: '#8fa1bd',
          cursor: 'pointer',
          userSelect: 'none',
        }}
      >
        <input
          type="checkbox"
          data-testid="checkbox-sticky"
          checked={sticky}
          onChange={(e) => setSticky(e.target.checked)}
        />
        吸顶
      </label>

      <Button size="small" data-testid="btn-toggle-timeline" onClick={() => props.onExpandedChange(true)}>
        展开时间轴
      </Button>
    </div>
  );

  return (
    <ConfigProvider
      button={{ autoInsertSpace: false }}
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
      <div
        ref={rootRef}
        data-testid="timeline-root"
        data-day-idx={dayIdx}
        data-playing={String(playing)}
        data-speed-ms={speedMs}
        data-focused={String(focused)}
      >
        {expanded ? expandedPanel : collapsedBar}
      </div>
    </ConfigProvider>
  );
}
