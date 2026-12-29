import type { IndicatorRenderSpec } from '../../indicators/types';
import type { KBar, KlinePayload } from '../../shared/types';
import { indexAtOrBefore } from '../../shared/dateCode';
import type { computeTradeOverlays, KlineViewState, StageSize } from './viewState';

export const STAGE_H: Record<StageSize, number> = { compact: 200, normal: 290, roomy: 420 };

export const PLOT_LEFT = 64;
export const PLOT_RIGHT_PAD = 12;

const UP = '#f04b5f';
const DOWN = '#16b876';
const TEXT = '#e5ecf6';
const MUTED = '#8fa1bd';
const ACCENT = '#38bdf8';
const HEADER_BG = '#111c30';

export interface IntervalBand {
  startDate: string;
  endDate: string;
  kind: 'batch' | 'leg' | 'idle';
  label?: string;
}

export interface RenderMainKlineArgs {
  width: number;
  height?: number;
  payload: KlinePayload;
  s: number;
  e: number;
  inspectBarIdx: number;
  cursorBarIdx: number;
  view: KlineViewState;
  overlays: ReturnType<typeof computeTradeOverlays>;
  dispBars: KBar[];
  specLines: IndicatorRenderSpec[];
  intervalBands?: IntervalBand[];
}

export interface RenderSubStageArgs {
  width: number;
  payload: KlinePayload;
  s: number;
  e: number;
  inspectBarIdx: number;
  view: KlineViewState;
  subSpecs: IndicatorRenderSpec[];
  heightOverride?: number;
}

interface YDomain {
  lo: number;
  hi: number;
  inverted: boolean;
}

function isNum(v: number | null | undefined): v is number {
  return v != null && Number.isFinite(v);
}

function esc(v: unknown): string {
  return String(v)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function f2(v: number): string {
  return (Math.abs(v) < 1e-9 ? 0 : v).toFixed(2);
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function fmtVal(v: number | null | undefined, nd: number): string {
  return isNum(v) ? v.toFixed(nd) : '--';
}

function plotWidth(width: number): number {
  return Math.max(1, width - PLOT_LEFT - PLOT_RIGHT_PAD);
}

function makeXMapper(s: number, e: number, width: number): (i: number) => number {
  const pw = plotWidth(width);
  const count = Math.max(1, e - s + 1);
  return (i: number) => PLOT_LEFT + (i - s + 0.5) * (pw / count);
}

/** 主图/副图鼠标横向像素偏移 → 最近窗口内 bar 下标（与 x 映射严格互逆）。 */
export function barIndexFromOffset(offsetX: number, width: number, s: number, e: number): number {
  if (e < s) return -1;
  const count = e - s + 1;
  const rel = (offsetX - PLOT_LEFT) / plotWidth(width);
  return clamp(s + Math.floor(rel * count), s, e);
}

function tickPair(lo: number, hi: number, nd: number): { maxS: string; minS: string } {
  const span = Math.abs(hi - lo);
  const baseDigits = span >= 50 ? 1 : span >= 2 ? 2 : 4;
  const fmt = (v: number, d: number) => (nd === 0 ? String(Math.round(v)) : String(Number(v.toFixed(d))));
  let d = baseDigits;
  let minS = fmt(lo, d);
  let maxS = fmt(hi, d);
  while (nd !== 0 && Number(maxS) <= Number(minS) && d < 8) {
    d++;
    minS = fmt(lo, d);
    maxS = fmt(hi, d);
  }
  if (!(Number(maxS) > Number(minS))) {
    minS = String(lo);
    maxS = String(hi);
  }
  return { maxS, minS };
}

function buildLinePath(
  values: (number | null)[],
  s: number,
  e: number,
  xOf: (i: number) => number,
  yOf: (v: number) => number,
): string {
  const parts: string[] = [];
  let penDown = false;
  const start = Math.max(0, s);
  const end = Math.min(e, values.length - 1);
  for (let i = start; i <= end; i++) {
    const v = values[i];
    if (!isNum(v)) {
      penDown = false;
      continue;
    }
    parts.push(`${penDown ? 'L' : 'M'}${f2(xOf(i))} ${f2(yOf(v))}`);
    penDown = true;
  }
  return parts.join(' ');
}

function computeSubDomain(spec: IndicatorRenderSpec, s: number, e: number): YDomain {
  const inverted = spec.invertY === true || spec.domain === 'rank';
  const vals: number[] = [];
  const start = Math.max(0, s);
  const end = Math.max(start - 1, e);
  for (let i = start; i <= end; i++) {
    for (const line of spec.lines) {
      if (isNum(line.values[i])) vals.push(line.values[i]!);
    }
    const bv = spec.bars?.values[i];
    if (isNum(bv)) vals.push(bv);
  }
  const refs = (spec.refs ?? []).map((r) => r.v).filter(isNum);
  let lo = vals.length ? Math.min(...vals) : 0;
  let hi = vals.length ? Math.max(...vals) : 1;

  switch (spec.domain) {
    case 'fixed':
      lo = spec.dMin ?? lo;
      hi = spec.dMax ?? hi;
      break;
    case 'zero':
      lo = 0;
      hi = Math.max(0, hi, spec.dMax ?? 0);
      if (hi <= 0) hi = 1;
      break;
    case 'zeroSym': {
      const m = Math.max(Math.abs(lo), Math.abs(hi), ...refs.map((r) => Math.abs(r)), 0);
      const top = m > 0 ? m * 1.1 : 1;
      lo = -top;
      hi = top;
      break;
    }
    case 'kdj': {
      lo = Math.min(0, lo, ...refs);
      hi = Math.max(100, hi, ...refs);
      const pad = (hi - lo || 100) * 0.05;
      lo -= pad;
      hi += pad;
      break;
    }
    case 'rank': {
      lo = spec.dMin != null ? Math.max(1, Math.floor(spec.dMin)) : 1;
      const refMax = refs.length ? Math.max(...refs) : 15;
      hi = Math.max(15, hi, spec.dMax ?? 15, refMax);
      hi = Math.ceil(hi + (hi - lo) * 0.05 + 1);
      break;
    }
    case 'auto':
    default: {
      for (const r of refs) {
        if (r < lo) lo = r;
        if (r > hi) hi = r;
      }
      if (lo === hi) {
        lo -= 1;
        hi += 1;
      } else {
        const pad = (hi - lo) * 0.08;
        lo -= pad;
        hi += pad;
      }
      break;
    }
  }

  if (!(hi > lo)) {
    hi = lo + 1;
  }
  return { lo, hi, inverted };
}

function buildSubReadings(spec: IndicatorRenderSpec, inspectBarIdx: number, maxChars: number): string {
  if (maxChars < 3) return inspectBarIdx < 0 ? '--' : '';
  const idxValid = inspectBarIdx >= 0;
  const nd = spec.nd;
  const items: string[] = [];
  for (const line of spec.lines) {
    const v = idxValid ? line.values[inspectBarIdx] : null;
    items.push(`${line.label} ${isNum(v) ? v.toFixed(nd) : '--'}`);
  }
  if (spec.bars) {
    const bv = idxValid ? spec.bars.values[inspectBarIdx] : null;
    items.push(`柱 ${idxValid && isNum(bv) ? bv.toFixed(nd) : '--'}`);
  }
  let text = items.join('  ');
  if (text.length > maxChars) text = text.slice(0, maxChars);
  return text || (idxValid ? '' : '--');
}

export function renderMainKlineSvg(args: RenderMainKlineArgs): string {
  const { width, payload, s, e, inspectBarIdx, overlays, dispBars, specLines, view } = args;
  const height = args.height ?? 290;
  const right = Math.max(PLOT_LEFT + 20, width - PLOT_RIGHT_PAD);
  const xOf = makeXMapper(s, e, width);

  // 收集各主图线对应的 spec（仅取当前 view.mainIds 开启的主图指标）
  const activeSpecs = specLines.filter((sp) => sp.kind === 'main' && view.mainIds.includes(sp.id));

  // 图例行布局（超出宽度自动换行，绘图区顶部随之下移，避免压图）
  interface LegendItem {
    label: string;
    color: string;
    text: string;
    hidden: boolean;
    x: number;
    y: number;
  }
  const legendItems: LegendItem[] = [];
  const idxInData = inspectBarIdx >= 0 && inspectBarIdx < dispBars.length;
  let lx = 8;
  let ly = 31;
  for (const spec of activeSpecs) {
    for (const line of spec.lines) {
      const hidden = view.lineOff[line.label] === true;
      const raw = inspectBarIdx >= 0 ? line.values[inspectBarIdx] : null;
      const valStr = isNum(raw) ? raw.toFixed(2) : '--';
      const labelText = hidden ? `${line.label} (隐) ${valStr}` : `${line.label} ${valStr}`;
      if (lx > 8 && lx + labelText.length * 6 + 22 > right) {
        lx = 8;
        ly += 15;
      }
      legendItems.push({ label: line.label, color: line.color, text: labelText, hidden, x: lx, y: ly });
      lx += labelText.length * 6 + 22;
    }
  }

  const plotTop = legendItems.length > 0 ? ly + 12 : 26;
  const plotBot = Math.max(plotTop + 10, height - 22);

  // 主图价格 Y 域：窗口内蜡烛 high/low + 可见叠加线（含 BOLL 带）
  let pLo = Infinity;
  let pHi = -Infinity;
  const acc = (v: number | null | undefined) => {
    if (isNum(v)) {
      if (v < pLo) pLo = v;
      if (v > pHi) pHi = v;
    }
  };
  for (let i = Math.max(0, s); i <= e && i < dispBars.length; i++) {
    const b = dispBars[i];
    if (!b || !isNum(b.close)) continue;
    const c = b.close;
    const o = isNum(b.open) ? b.open : c;
    acc(isNum(b.high) ? b.high : Math.max(o, c));
    acc(isNum(b.low) ? b.low : Math.min(o, c));
    acc(c);
  }
  for (const spec of activeSpecs) {
    for (const line of spec.lines) {
      if (view.lineOff[line.label] === true) continue;
      for (let i = Math.max(0, s); i <= Math.min(e, line.values.length - 1); i++) acc(line.values[i]);
    }
    if (spec.band) {
      for (let i = Math.max(0, s); i <= Math.min(e, spec.band.up.length - 1); i++) {
        acc(spec.band.up[i]);
        acc(spec.band.dn[i]);
      }
    }
  }
  if (!Number.isFinite(pLo) || !Number.isFinite(pHi)) {
    pLo = 0;
    pHi = 1;
  }
  if (pHi <= pLo) {
    pHi = pLo + Math.max(1, Math.abs(pLo) * 0.01);
  }
  const margin = (pHi - pLo) * 0.08;
  let lo = pLo - margin;
  let hi = pHi + margin;
  const yShift = view.yPan * (hi - lo) * 0.12;
  lo -= yShift;
  hi -= yShift;
  const yOfRaw = (v: number) => plotBot - ((v - lo) / (hi - lo)) * (plotBot - plotTop);
  const yOf = (v: number) => clamp(yOfRaw(v), plotTop, plotBot);

  const out: string[] = [];
  out.push(
    `<svg class="kline-main-svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" style="width:100%;height:${height}px;display:block" xmlns="http://www.w3.org/2000/svg">`,
  );

  // 参考网格与 Y 轴上下刻度
  out.push(`<line x1="${PLOT_LEFT}" x2="${f2(right)}" y1="${f2(plotTop)}" y2="${f2(plotTop)}" stroke="#263350" stroke-width="0.6" />`);
  out.push(`<line x1="${PLOT_LEFT}" x2="${f2(right)}" y1="${f2(plotBot)}" y2="${f2(plotBot)}" stroke="#263350" stroke-width="0.6" />`);
  const mainTicks = tickPair(lo, hi, 2);
  out.push(`<text class="y-tick-max" x="6" y="${f2(plotTop + 10)}" font-size="10.5" fill="${MUTED}">${esc(mainTicks.maxS)}</text>`);
  out.push(`<text class="y-tick-min" x="6" y="${f2(plotBot - 2)}" font-size="10.5" fill="${MUTED}">${esc(mainTicks.minS)}</text>`);

  // 持仓背景色带（画在蜡烛下方）
  const dates = dispBars.map((b) => b.date);
  const idxByDate = new Map<string, number>();
  for (let i = 0; i < dates.length; i++) idxByDate.set(dates[i], i);

  if (args.intervalBands && args.intervalBands.length > 0) {
    const styleByKind: Record<IntervalBand['kind'], string> = {
      batch: 'fill="rgba(56,189,248,0.06)" stroke="#38bdf8" stroke-dasharray="4 3"',
      leg: 'fill="rgba(56,189,248,0.12)" stroke="none"',
      idle: 'fill="rgba(148,163,184,0.18)" stroke="none"',
    };
    const order: IntervalBand['kind'][] = ['batch', 'idle', 'leg'];
    const rectParts: string[] = [];
    const labelParts: string[] = [];
    const labelBoxes: { x0: number; x1: number }[] = [];
    for (const kind of order) {
      for (const band of args.intervalBands) {
        if (band.kind !== kind) continue;
        let i0 = idxByDate.get(band.startDate) ?? indexAtOrBefore(dates, band.startDate);
        if (i0 < 0 && dates.length > 0 && band.startDate <= dates[0]) i0 = 0;
        const i1 = idxByDate.get(band.endDate) ?? indexAtOrBefore(dates, band.endDate);
        if (i0 < 0 || i1 < 0) continue;
        const a = Math.max(Math.max(0, s), i0);
        const bIdx = Math.min(Math.min(e, dispBars.length - 1), i1);
        if (bIdx < a) continue;
        const x1 = PLOT_LEFT + (a - s) * ((right - PLOT_LEFT) / Math.max(1, e - s + 1));
        const x2 = PLOT_LEFT + (bIdx - s + 1) * ((right - PLOT_LEFT) / Math.max(1, e - s + 1));
        const wPx = Math.max(1, x2 - x1);
        rectParts.push(
          `<rect class="interval-band" data-band-kind="${band.kind}" data-start="${esc(band.startDate)}" data-end="${esc(band.endDate)}" x="${f2(x1)}" y="${f2(plotTop)}" width="${f2(wPx)}" height="${f2(plotBot - plotTop)}" ${styleByKind[band.kind]} />`,
        );
        if (band.label && wPx >= 40) {
          const lx = x1 + 4;
          const lw = band.label.length * 7;
          if (!labelBoxes.some((b) => lx < b.x1 && lx + lw > b.x0)) {
            labelBoxes.push({ x0: lx, x1: lx + lw });
            labelParts.push(
              `<text class="interval-band-label" data-band-kind="${band.kind}" x="${f2(lx)}" y="${f2(plotTop + 12)}" font-size="10" fill="#38bdf8">${esc(band.label)}</text>`,
            );
          }
        }
      }
    }
    out.push(...rectParts, ...labelParts);
  } else {
    for (const band of overlays.bands) {
      let i0 = idxByDate.get(band.startDate) ?? indexAtOrBefore(dates, band.startDate);
      if (i0 < 0 && dates.length > 0 && band.startDate <= dates[0]) i0 = 0;
      const i1 = idxByDate.get(band.endDate) ?? indexAtOrBefore(dates, band.endDate);
      if (i0 < 0 || i1 < 0) continue;
      const a = Math.max(Math.max(0, s), i0);
      const bIdx = Math.min(Math.min(e, dispBars.length - 1), i1);
      if (bIdx < a) continue;
      const x1 = PLOT_LEFT + (a - s) * ((right - PLOT_LEFT) / Math.max(1, e - s + 1));
      const x2 = PLOT_LEFT + (bIdx - s + 1) * ((right - PLOT_LEFT) / Math.max(1, e - s + 1));
      out.push(
        `<rect class="hold-band" x="${f2(x1)}" y="${f2(plotTop)}" width="${f2(Math.max(1, x2 - x1))}" height="${f2(plotBot - plotTop)}" fill="rgba(56,189,248,0.08)" />`,
      );
    }
  }

  // BOLL 填充带（画在蜡烛下方）
  for (const spec of activeSpecs) {
    if (spec.band) {
      const upPts: string[] = [];
      const dnPts: string[] = [];
      for (let i = Math.max(0, s); i <= Math.min(e, spec.band.up.length - 1); i++) {
        const u = spec.band.up[i];
        const d = spec.band.dn[i];
        if (isNum(u) && isNum(d)) {
          upPts.push(`${f2(xOf(i))},${f2(yOf(u))}`);
          dnPts.unshift(`${f2(xOf(i))},${f2(yOf(d))}`);
        }
      }
      out.push(`<polygon class="boll-band" points="${[...upPts, ...dnPts].join(' ')}" fill="${esc(spec.band.fill)}" />`);
    }
  }

  // 蜡烛：严格遍历 [s, e]，s > e 或越界时 0 根
  const bodyW = Math.max(1, Math.min(14, ((right - PLOT_LEFT) / Math.max(1, e - s + 1)) * 0.68));
  for (let i = Math.max(0, s); i <= e && i < dispBars.length; i++) {
    const b = dispBars[i];
    if (!b || !isNum(b.close)) continue;
    const close = b.close;
    const open = isNum(b.open) ? b.open : close;
    const high = isNum(b.high) ? b.high : Math.max(open, close);
    const low = isNum(b.low) ? b.low : Math.min(open, close);
    const isUp = close >= open;
    const cls = isUp ? 'candle-up' : 'candle-down';
    const color = isUp ? UP : DOWN;
    const xc = xOf(i);
    const yO = yOf(open);
    const yC = yOf(close);
    out.push(`<line x1="${f2(xc)}" x2="${f2(xc)}" y1="${f2(yOf(high))}" y2="${f2(yOf(low))}" stroke="${color}" stroke-width="1" />`);
    out.push(
      `<rect class="${cls}" data-date="${esc(b.date)}" x="${f2(xc - bodyW / 2)}" y="${f2(Math.min(yO, yC))}" width="${f2(bodyW)}" height="${f2(Math.max(1, Math.abs(yO - yC)))}" fill="${color}" />`,
    );
  }

  // 主图叠加线（lineOff 命中的线不画 path，仅保留图例）
  for (const spec of activeSpecs) {
    for (const line of spec.lines) {
      if (view.lineOff[line.label] === true) continue;
      const d = buildLinePath(line.values, s, e, xOf, yOf);
      out.push(
        `<path class="overlay-line" data-line-label="${esc(line.label)}" d="${d}" fill="none" stroke="${esc(line.color)}" stroke-width="${line.width ?? 1.2}" />`,
      );
    }
  }

  // 成本线（在 Y 域内才画）
  for (const c of overlays.costLines) {
    if (isNum(c) && c >= lo && c <= hi) {
      const cy = f2(yOf(c));
      out.push(
        `<line class="cost-line" x1="${PLOT_LEFT}" x2="${f2(right)}" y1="${cy}" y2="${cy}" stroke="${ACCENT}" stroke-width="1" stroke-dasharray="4 3" />`,
      );
    }
  }

  // 买卖点（overlays 已按遮罩过滤；再限定在可视窗口 [s, e] 内）
  const inWin = (m: { date: string }) => {
    const idx = idxByDate.get(m.date) ?? indexAtOrBefore(dates, m.date);
    return idx >= 0 && idx >= Math.max(0, s) && idx <= Math.min(e, dispBars.length - 1) ? idx : -1;
  };
  for (const m of overlays.buys) {
    const idx = inWin(m);
    if (idx < 0) continue;
    const b = dispBars[idx];
    const xc = xOf(idx);
    const py = clamp(yOf(b?.low ?? m.price) + 11, plotTop + 8, plotBot - 10);
    const tri = `${f2(xc)},${f2(py - 7)} ${f2(xc - 4)},${f2(py)} ${f2(xc + 4)},${f2(py)}`;
    out.push(
      `<g class="mark-buy" data-date="${esc(m.date)}"><title>${esc(m.info)}</title><polygon points="${tri}" fill="${UP}" /><text x="${f2(xc)}" y="${f2(py + 9)}" text-anchor="middle" font-size="10.5" fill="${UP}">B</text></g>`,
    );
  }
  for (const m of overlays.sells) {
    const idx = inWin(m);
    if (idx < 0) continue;
    const b = dispBars[idx];
    const xc = xOf(idx);
    const py = clamp(yOf(b?.high ?? m.price) - 11, plotTop + 12, plotBot - 8);
    const tri = `${f2(xc)},${f2(py + 7)} ${f2(xc - 4)},${f2(py)} ${f2(xc + 4)},${f2(py)}`;
    out.push(
      `<g class="mark-sell" data-date="${esc(m.date)}"><title>${esc(m.info)}</title><polygon points="${tri}" fill="${DOWN}" /><text x="${f2(xc)}" y="${f2(py - 4)}" text-anchor="middle" font-size="10.5" fill="${DOWN}">S</text></g>`,
    );
  }

  // 十字线：唯一规则，只在 inspectBarIdx 落在可视窗口内画 1 条
  if (inspectBarIdx >= 0 && inspectBarIdx >= s && inspectBarIdx <= e && inspectBarIdx < dispBars.length) {
    const cx = f2(xOf(inspectBarIdx));
    out.push(
      `<line class="crosshair-v" x1="${cx}" x2="${cx}" y1="${f2(plotTop)}" y2="${f2(plotBot)}" stroke="${MUTED}" stroke-width="1" stroke-dasharray="4 3" />`,
    );
  }

  // 第一行 OHLC 信息与日期
  let infoText = '-- 开 -- 高 -- 低 -- 收 --';
  if (idxInData) {
    const b = dispBars[inspectBarIdx];
    const pc = b.preclose ?? (inspectBarIdx > 0 ? dispBars[inspectBarIdx - 1]?.close ?? null : null);
    const pct = isNum(b.close) && isNum(pc) && pc !== 0 ? `${(((b.close - pc) / pc) * 100).toFixed(2)}%` : '--';
    infoText = `${b.date} 开${fmtVal(b.open, 2)} 高${fmtVal(b.high, 2)} 低${fmtVal(b.low, 2)} 收${fmtVal(b.close, 2)} ${pct}`;
  }
  out.push(`<text class="main-info" x="8" y="14" font-size="10.5" fill="${TEXT}">${esc(infoText)}</text>`);

  // 第二行起：主图线可点击图例（同一 data-line-off 在 DOM 中唯一）
  for (const item of legendItems) {
    out.push(
      `<g data-line-off="${esc(item.label)}" style="cursor:pointer"><rect x="${f2(item.x)}" y="${f2(item.y - 6)}" width="8" height="3" rx="1" fill="${esc(item.color)}" /><text x="${f2(item.x + 12)}" y="${f2(item.y)}" font-size="10.5" fill="${item.hidden ? MUTED : TEXT}">${esc(item.text)}</text></g>`,
    );
  }

  // 底部日期刻度
  if (e >= s) {
    const ticks = width < 760 ? 4 : 7;
    let lastIdx = -1;
    for (let k = 0; k < ticks; k++) {
      const idx = Math.round(s + ((e - s) * k) / (ticks - 1));
      if (idx === lastIdx || idx < 0 || idx >= dates.length) continue;
      lastIdx = idx;
      const anchor = k === 0 ? 'start' : k === ticks - 1 ? 'end' : 'middle';
      const tx = k === 0 ? PLOT_LEFT : k === ticks - 1 ? right : xOf(idx);
      const label = width < 760 ? dates[idx].slice(0, 7) : dates[idx];
      out.push(
        `<text x="${f2(tx)}" y="${f2(height - 5)}" text-anchor="${anchor}" font-size="10.5" fill="${MUTED}">${esc(label)}</text>`,
      );
    }
  }

  out.push('</svg>');
  return out.join('');
}

export function renderSubStageSvg(args: RenderSubStageArgs): { svg: string; height: number } {
  const { width, payload, s, e, inspectBarIdx, view, subSpecs } = args;
  const height = args.heightOverride ?? STAGE_H[view.stageSize] ?? STAGE_H.normal;
  const right = Math.max(PLOT_LEFT + 20, width - PLOT_RIGHT_PAD);
  const xOf = makeXMapper(s, e, width);
  const out: string[] = [];

  out.push(
    `<svg class="kline-sub-svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" style="width:100%;height:${height}px;display:block" xmlns="http://www.w3.org/2000/svg">`,
  );

  const ids = view.viewSubs;
  const count = ids.length;
  if (count === 0) {
    out.push(`<text x="${PLOT_LEFT}" y="30" font-size="11" fill="${MUTED}">暂无副图指标</text>`);
    out.push('</svg>');
    return { svg: out.join(''), height };
  }

  const dateAxisH = 20;
  const paneH = (height - dateAxisH) / count;
  const crossOk = inspectBarIdx >= 0 && inspectBarIdx >= s && inspectBarIdx <= e;

  for (let p = 0; p < count; p++) {
    const id = ids[p];
    const spec = subSpecs[p] ?? subSpecs.find((sp) => sp.id === id);
    if (!spec) continue;
    const paneTop = p * paneH;
    const headerTextY = paneTop + 15;
    const plotTop = paneTop + 22;
    const plotBot = Math.max(plotTop + 4, paneTop + paneH - 6);

    out.push(`<g class="sub-pane" data-sub-id="${esc(id)}">`);
    out.push(`<rect class="sub-header-bg" x="0" y="${f2(paneTop)}" width="${width}" height="22" fill="${HEADER_BG}" />`);
    out.push(
      `<line x1="0" x2="${width}" y1="${f2(paneTop + 22)}" y2="${f2(paneTop + 22)}" stroke="#263350" stroke-width="1" />`,
    );

    const maxReadChars = Math.floor((width - 215 - spec.title.length * 11) / 6);
    const readings = buildSubReadings(spec, inspectBarIdx, maxReadChars);
    const tspan =
      readings.length > 0
        ? `<tspan fill="${MUTED}" font-size="10.5" dx="8">${esc(readings)}</tspan>`
        : '';
    out.push(
      `<text x="8" y="${f2(headerTextY)}" font-size="11" fill="${TEXT}">${esc(spec.title)}${tspan}</text>`,
    );

    out.push(
      `<text data-sub-action="solo" data-sub-id="${esc(id)}" x="${f2(width - 6)}" y="${f2(headerTextY)}" text-anchor="end" font-size="10.5" fill="${ACCENT}" style="cursor:pointer">单显</text>`,
    );
    out.push(
      `<text data-sub-action="cfg" data-sub-id="${esc(id)}" x="${f2(width - 38)}" y="${f2(headerTextY)}" text-anchor="end" font-size="10.5" fill="${TEXT}" style="cursor:pointer">⚙参数</text>`,
    );
    out.push(
      `<text data-sub-action="remove" data-sub-id="${esc(id)}" x="${f2(width - 86)}" y="${f2(headerTextY)}" text-anchor="end" font-size="11" fill="${MUTED}" style="cursor:pointer">×</text>`,
    );

    const dom = computeSubDomain(spec, s, e);
    const yOf = (v: number) => {
      const ratio = (v - dom.lo) / (dom.hi - dom.lo);
      const raw = dom.inverted ? plotTop + ratio * (plotBot - plotTop) : plotBot - ratio * (plotBot - plotTop);
      return clamp(raw, plotTop, plotBot);
    };

    // 参考虚线
    for (const ref of spec.refs ?? []) {
      if (!isNum(ref.v) || ref.v < dom.lo || ref.v > dom.hi) continue;
      const ry = f2(yOf(ref.v));
      out.push(
        `<line x1="${PLOT_LEFT}" x2="${f2(right)}" y1="${ry}" y2="${ry}" stroke="#263350" stroke-width="0.8" stroke-dasharray="3 3" />`,
      );
      if (ref.label) {
        out.push(
          `<text x="${f2(right)}" y="${f2(clamp(yOf(ref.v) - 2, plotTop + 9, plotBot - 2))}" text-anchor="end" font-size="10.5" fill="${MUTED}">${esc(ref.label)}</text>`,
        );
      }
    }

    // 柱状序列
    if (spec.bars) {
      const vals = spec.bars.values;
      const baseVal = clamp(0, dom.lo, dom.hi);
      const stepW = (right - PLOT_LEFT) / Math.max(1, e - s + 1);
      const bw = Math.max(1, Math.min(14, stepW * 0.7));
      for (let i = Math.max(0, s); i <= e && i < vals.length && i < payload.bars.length; i++) {
        const v = vals[i];
        if (!isNum(v)) continue;
        const b = payload.bars[i];
        let color: string;
        if (spec.bars.byCandle === true) {
          const o = b.open ?? b.close ?? 0;
          const c = b.close ?? o;
          color = c >= o ? UP : DOWN;
        } else if (spec.bars.fixedColor) {
          color = spec.bars.fixedColor;
        } else {
          color = v >= 0 ? UP : DOWN;
        }
        const yV = yOf(v);
        const yB = yOf(baseVal);
        let ry = Math.min(yV, yB);
        let rh = Math.abs(yB - yV);
        if (rh < 1) rh = 1;
        if (ry + rh > plotBot) {
          ry = Math.max(plotTop, plotBot - rh);
          rh = Math.min(rh, plotBot - ry);
        }
        if (rh <= 0) rh = 1;
        out.push(
          `<rect class="sub-bar" x="${f2(xOf(i) - bw / 2)}" y="${f2(ry)}" width="${f2(bw)}" height="${f2(rh)}" fill="${esc(color)}" />`,
        );
      }
    }

    // 折线序列（已限制在标题带下方的绘图区）
    for (const line of spec.lines) {
      const d = buildLinePath(line.values, s, e, xOf, yOf);
      out.push(
        `<path class="sub-line" data-line-label="${esc(line.label)}" d="${d}" fill="none" stroke="${esc(line.color)}" stroke-width="1.2" />`,
      );
    }

    // 独立 Y 轴：y-tick-max 始终存放大数值文本，y-tick-min 存放小数值文本；
    // 倒置排名轴上小值（第 1 名）在顶部、大值在底部，保证数值语义与位置同时正确。
    const ticks = tickPair(dom.lo, dom.hi, spec.domain === 'rank' || spec.nd === 0 ? 0 : spec.nd);
    const yTopTxt = f2(plotTop + 10);
    const yBotTxt = f2(plotBot - 2);
    if (dom.inverted) {
      out.push(`<text class="y-tick-min" x="6" y="${yTopTxt}" font-size="10.5" fill="${MUTED}">${esc(ticks.minS)}</text>`);
      out.push(`<text class="y-tick-max" x="6" y="${yBotTxt}" font-size="10.5" fill="${MUTED}">${esc(ticks.maxS)}</text>`);
    } else {
      out.push(`<text class="y-tick-max" x="6" y="${yTopTxt}" font-size="10.5" fill="${MUTED}">${esc(ticks.maxS)}</text>`);
      out.push(`<text class="y-tick-min" x="6" y="${yBotTxt}" font-size="10.5" fill="${MUTED}">${esc(ticks.minS)}</text>`);
    }

    if (crossOk) {
      const cx = f2(xOf(inspectBarIdx));
      out.push(
        `<line class="sub-crosshair" x1="${cx}" x2="${cx}" y1="${f2(plotTop)}" y2="${f2(plotBot)}" stroke="${MUTED}" stroke-width="1" stroke-dasharray="4 3" />`,
      );
    }

    out.push('</g>');
  }

  // 底部公共日期刻度
  if (e >= s && payload.dates.length > 0) {
    const ticks = width < 760 ? 4 : 7;
    let lastIdx = -1;
    for (let k = 0; k < ticks; k++) {
      const idx = Math.round(s + ((e - s) * k) / (ticks - 1));
      if (idx === lastIdx || idx < 0 || idx >= payload.dates.length) continue;
      lastIdx = idx;
      const anchor = k === 0 ? 'start' : k === ticks - 1 ? 'end' : 'middle';
      const tx = k === 0 ? PLOT_LEFT : k === ticks - 1 ? right : xOf(idx);
      const label = width < 760 ? payload.dates[idx].slice(0, 7) : payload.dates[idx];
      out.push(
        `<text x="${f2(tx)}" y="${f2(height - 5)}" text-anchor="${anchor}" font-size="10.5" fill="${MUTED}">${esc(label)}</text>`,
      );
    }
  }

  out.push('</svg>');
  return { svg: out.join(''), height };
}
