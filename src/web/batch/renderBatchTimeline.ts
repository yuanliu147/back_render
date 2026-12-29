import type {
  BatchModel,
  BatchMaskItem,
  BatchMaskView,
  BatchReturnStats,
  LegReturnInfo,
} from './types';

export const BATCH_TRACK_PAD_L = 16;
export const BATCH_TRACK_PAD_R = 30;
export const MAX_SUB_BARS = 4;
export const MAX_SOLID_DAYS = 45;

const LANE_TOP = 18;
const LANE_PITCH = 62;
const BLOCK_H = 56;

const BG = '#0b1220';
const CARD = '#131c2e';
const TEXT = '#e5ecf6';
const MUTED = '#8fa1bd';
const ACCENT = '#38bdf8';
const UP = '#f04b5f';
const DOWN = '#16b876';
const NEUTRAL_BAR = '#475569';
const A_FILL = '#182132';
const A_STROKE = '#334155';
const B_FILL = '#132233';

function esc(v: unknown): string {
  return String(v)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function f2(n: number): string {
  return String(Math.round(n * 100) / 100);
}

/** 粗略估算 SVG 文本像素宽（中文/全角按字号，ASCII 按 0.6 倍字号），用于窄块防叠字判断 */
function estTextW(s: string, fontSize: number): number {
  let w = 0;
  for (const ch of s) {
    w += (ch.codePointAt(0) ?? 0) > 255 ? fontSize : fontSize * 0.6;
  }
  return w;
}

function blockX(
  b: BatchModel,
  pxPerDay: number,
  endIdxOverride?: number,
): { x1: number; x2: number; w: number } {
  const endIdx = endIdxOverride ?? b.batchEndIdx;
  const x1 = BATCH_TRACK_PAD_L + b.buyIdx * pxPerDay + 2.5;
  const x2 = BATCH_TRACK_PAD_L + (endIdx + 1) * pxPerDay - 2.5;
  return { x1, x2, w: Math.max(4, x2 - x1) };
}

function legInfoOf(
  st: BatchReturnStats | undefined,
  legIndex: number,
): LegReturnInfo | undefined {
  if (!st) return undefined;
  return st.legs.find((l) => l.legIndex === legIndex) ?? st.legs[legIndex];
}

function fmtSignedPct(v: number | null | undefined): string | null {
  if (v == null || !Number.isFinite(v)) return null;
  return `${v >= 0 ? '+' : ''}${v.toFixed(1)}%`;
}

/** 泳道贪心分配：先按 buyIdx 升序排序索引（并列按下标），泳道记录已放入的最大 batchEndIdx。 */
export function computeBatchTrackGeometry(
  datesLength: number,
  batches: BatchModel[],
  pxPerDay: number,
): { trackW: number; height: number; laneOf: number[]; laneCount: number; blockH: number } {
  const trackW = BATCH_TRACK_PAD_L + datesLength * pxPerDay + BATCH_TRACK_PAD_R;
  const laneOf = new Array<number>(batches.length).fill(0);
  const laneMaxEnd: number[] = [];

  const order = batches.map((_, i) => i).sort((a, b) => {
    const diff = batches[a].buyIdx - batches[b].buyIdx;
    return diff !== 0 ? diff : a - b;
  });

  for (const idx of order) {
    const b = batches[idx];
    let placed = -1;
    for (let li = 0; li < laneMaxEnd.length; li++) {
      if (b.buyIdx > laneMaxEnd[li]) {
        placed = li;
        break;
      }
    }
    if (placed === -1) {
      placed = laneMaxEnd.length;
      laneMaxEnd.push(b.batchEndIdx);
    } else {
      laneMaxEnd[placed] = Math.max(laneMaxEnd[placed], b.batchEndIdx);
    }
    laneOf[idx] = placed;
  }

  const laneCount = Math.max(1, laneMaxEnd.length);
  return {
    trackW,
    height: LANE_TOP + laneCount * LANE_PITCH + 14,
    laneOf,
    laneCount,
    blockH: BLOCK_H,
  };
}

function renderBlock(
  b: BatchModel,
  bi: number,
  item: BatchMaskItem,
  st: BatchReturnStats | undefined,
  lane: number,
  pxPerDay: number,
  selected: boolean,
  selectedLegIndex: number,
  fIdx: number,
): string {
  const y = LANE_TOP + lane * LANE_PITCH;
  const isA = item.category === 'A' || !item.showLegs;
  const isB = !isA && (item.category === 'B' || !item.showBatchRet);
  // 仅 B 类绘制右端截到观察线 F；A 类画在自身建仓日历位置与真实区间宽度
  const drawEndIdx = isB ? Math.min(b.batchEndIdx, fIdx) : b.batchEndIdx;
  const solidEndIdx = Math.min(drawEndIdx, b.buyIdx + MAX_SOLID_DAYS - 1);
  const { x1, w } = blockX(b, pxPerDay, solidEndIdx);
  const tailX2 = BATCH_TRACK_PAD_L + (drawEndIdx + 1) * pxPerDay - 2.5;
  const tailLine =
    drawEndIdx > solidEndIdx
      ? `<line class="batch-blk-tail" x1="${f2(x1 + w)}" y1="${f2(y + BLOCK_H - 6)}" x2="${f2(tailX2)}" y2="${f2(y + BLOCK_H - 6)}" stroke="#64748b" stroke-width="2" stroke-dasharray="4 3" opacity="0.7" pointer-events="none"/>`
      : '';
  const selStroke = `stroke="${selected ? ACCENT : A_STROKE}" stroke-width="${selected ? 2.2 : 1}"`;
  const open = `<g class="batch-blk" data-bi="${bi}" data-selected="${selected ? 'true' : 'false'}" style="cursor:pointer">`;

  const subBar = (
    sb: BatchMaskItem['subBars'][number],
    si: number,
    fill: string,
  ): string => {
    const endIdx = Math.min(sb.subEndIdx, solidEndIdx);
    const bx1 = BATCH_TRACK_PAD_L + sb.subStartIdx * pxPerDay + 2.5;
    const bx2 = BATCH_TRACK_PAD_L + (endIdx + 1) * pxPerDay - 2.5;
    const barW = Math.max(3, bx2 - bx1);
    const barY = y + 20 + si * 8.5;
    const legSel = selected && sb.legIndex === selectedLegIndex;
    const strokeAttrs = legSel
      ? ` stroke="${TEXT}" stroke-width="1.2"`
      : ' stroke="none" stroke-width="0"';
    return (
      `<g class="batch-sub-item" data-leg="${bi}:${sb.legIndex}" data-sub-start="${sb.subStartIdx}" data-sub-end="${endIdx}" style="cursor:pointer">` +
      `<rect class="batch-sub-bar" data-leg="${bi}:${sb.legIndex}" data-sub-end="${endIdx}" data-sub-start="${sb.subStartIdx}" ` +
      `x="${f2(bx1)}" y="${f2(barY)}" width="${f2(barW)}" height="7" rx="1.5" fill="${fill}"${strokeAttrs}/>` +
      `</g>`
    );
  };

  if (item.category === 'A' || !item.showLegs) {
    const batchTitle = `第 ${b.no} 批`;
    return (
      open +
      `<title>观察日之后建仓的批次（盲测遮罩中）</title>` +
      `<rect class="batch-blk-rect" x="${f2(x1)}" y="${y}" width="${f2(w)}" height="${BLOCK_H}" rx="5" fill="${A_FILL}" ${selStroke}/>` +
      tailLine +
      (estTextW(batchTitle, 11) + 10 <= w
        ? `<text x="${f2(x1 + 6)}" y="${y + 15}" font-size="11" fill="${MUTED}" pointer-events="none">${batchTitle}</text>`
        : '') +
      (w >= estTextW('未揭示', 11) + 8
        ? `<text class="batch-blk-muted" x="${f2(x1 + 6)}" y="${y + 32}" font-size="11" fill="${MUTED}" pointer-events="none">未揭示</text>`
        : '') +
      `</g>`
    );
  }

  if (item.category === 'B' || !item.showBatchRet) {
    const titleTxt = `第 ${b.no} 批 · ${b.buyDate} 建仓 · 截至观察日尚未全部平仓（后续卖出信息已遮蔽）`;
    const batchTitle = `第 ${b.no} 批`;
    const holdingTxt = '持有中…';
    const fitsHoldingRight = estTextW(holdingTxt, 11) + 8 <= w;
    const holdX = fitsHoldingRight ? x1 + w - 5 : x1 + 2;
    const holdAnchor = fitsHoldingRight ? 'end' : 'start';
    let bars = '';
    item.subBars.slice(0, MAX_SUB_BARS).forEach((sb, si) => {
      bars += subBar(sb, si, 'rgba(56,189,248,0.45)');
    });
    return (
      open +
      `<title>${esc(titleTxt)}</title>` +
      `<rect class="batch-blk-rect" x="${f2(x1)}" y="${y}" width="${f2(w)}" height="${BLOCK_H}" rx="5" fill="${B_FILL}" ${selStroke}/>` +
      tailLine +
      (estTextW(batchTitle, 11) + estTextW(holdingTxt, 11) + 14 <= w
        ? `<text x="${f2(x1 + 6)}" y="${y + 15}" font-size="11" font-weight="600" fill="${TEXT}" pointer-events="none">${batchTitle}</text>`
        : '') +
      `<text class="batch-blk-muted" x="${f2(holdX)}" y="${y + 15}" text-anchor="${holdAnchor}" font-size="11" fill="${MUTED}" pointer-events="none">${holdingTxt}</text>` +
      bars +
      `</g>`
    );
  }

  // normal / C：完整真实信息
  const retV = st?.batchRetPct;
  const retTxt = retV != null ? `${b.isOpen ? '浮' : ''}${fmtSignedPct(retV)}` : '--';
  const retColor = retV != null ? (retV >= 0 ? UP : DOWN) : MUTED;

  const titleLines: string[] = [
    `第 ${b.no} 批 · ${b.buyDate} 建仓 · 批次收益 ${retTxt}`,
  ];
  item.subBars.forEach((sb) => {
    const leg = b.legs.find((l) => l.legIndex === sb.legIndex);
    if (!leg) return;
    const info = legInfoOf(st, sb.legIndex);
    const pct = fmtSignedPct(info?.legRetPct);
    if (leg.sellDate == null) {
      titleLines.push(`${leg.name || leg.code}：${leg.buyDate} 买入 · 持有中（浮动）${pct ? ` ${pct}` : ''}`);
    } else {
      titleLines.push(`${leg.name || leg.code}：${leg.buyDate} 买入 · ${leg.sellDate} 卖出 · ${pct ?? '--'}`);
    }
  });

  const moreCount = item.subBars.length > MAX_SUB_BARS ? item.subBars.length - MAX_SUB_BARS : 0;
  const moreTxt = moreCount > 0 ? `+${moreCount}` : '';
  const retW = estTextW(retTxt, 11);
  const moreW = moreCount > 0 ? estTextW(moreTxt, 10) : 0;
  const rightGroupW = retW + (moreCount > 0 ? moreW + 10 : 0);
  const batchTitle = `第 ${b.no} 批`;
  const showTitle = estTextW(batchTitle, 11) + rightGroupW + 14 <= w;

  const retRightX = x1 + w - 5;
  let moreBadge = '';
  if (moreCount > 0) {
    const moreTextRightX = retRightX - retW - 8;
    const hitX = moreTextRightX - moreW - 4;
    const hitW = moreW + 8;
    moreBadge =
      `<g class="batch-more-legs" data-more-legs="${bi}" style="cursor:pointer">` +
      `<rect x="${f2(hitX)}" y="${y + 3}" width="${f2(hitW)}" height="16" fill="transparent" pointer-events="all"/>` +
      `<text x="${f2(moreTextRightX)}" y="${y + 15}" text-anchor="end" font-size="10" fill="${ACCENT}" pointer-events="none">${moreTxt}</text>` +
      `</g>`;
  }

  let bars = '';
  item.subBars.slice(0, MAX_SUB_BARS).forEach((sb, si) => {
    const info = legInfoOf(st, sb.legIndex);
    const isReal = sb.tone === 'real';
    const fill = !isReal
      ? 'rgba(56,189,248,0.45)'
      : info?.legRetPct != null
        ? (info.legRetPct >= 0 ? UP : DOWN)
        : ACCENT;
    bars += subBar(sb, si, fill);
  });

  return (
    open +
    `<title>${esc(titleLines.join('\n'))}</title>` +
    `<rect class="batch-blk-rect" x="${f2(x1)}" y="${y}" width="${f2(w)}" height="${BLOCK_H}" rx="5" fill="${CARD}" ${selStroke}/>` +
    tailLine +
    (showTitle
      ? `<text x="${f2(x1 + 6)}" y="${y + 15}" font-size="11" font-weight="600" fill="${TEXT}" pointer-events="none">${batchTitle}</text>`
      : '') +
    `<text class="batch-blk-ret" x="${f2(retRightX)}" y="${y + 15}" text-anchor="end" font-size="11" font-weight="600" fill="${retColor}" pointer-events="none">${esc(retTxt)}</text>` +
    moreBadge +
    bars +
    `</g>`
  );
}

export function renderBatchTrackSvg(args: {
  dates: string[];
  batches: BatchModel[];
  maskView: BatchMaskView;
  returns: Record<string, BatchReturnStats | undefined>;
  selectedBatchIdx: number;
  selectedLegIndex: number;
  pxPerDay: number;
}): string {
  const { dates, batches, maskView, returns, selectedBatchIdx, selectedLegIndex, pxPerDay } = args;
  const geom = computeBatchTrackGeometry(dates.length, batches, pxPerDay);
  const { trackW, height } = geom;

  const parts: string[] = [
    `<svg id="batch-track-svg" width="${trackW}" height="${height}" viewBox="0 0 ${trackW} ${height}" xmlns="http://www.w3.org/2000/svg">`,
    `<rect x="0" y="0" width="${trackW}" height="${height}" fill="${BG}" pointer-events="none"/>`,
  ];

  for (let i = 0; i < dates.length; i++) {
    const x = BATCH_TRACK_PAD_L + i * pxPerDay;
    const dt = new Date(`${dates[i]}T00:00:00Z`);
    const isMonday = !Number.isNaN(dt.getTime()) && dt.getUTCDay() === 1;
    const bg = isMonday ? 'rgba(255,255,255,0.03)' : 'transparent';
    parts.push(`<g class="batch-cal-day" data-cal="${i}" style="cursor:pointer">`);
    parts.push(
      `<rect class="batch-cal-cell" data-cal="${i}" x="${f2(x)}" y="0" width="${pxPerDay}" height="${height - 18}" fill="${bg}" stroke="#18243a" stroke-width="0.6"/>`,
    );
    const label =
      isMonday && pxPerDay >= 34
        ? (dates[i].slice(5) || dates[i])
        : (dates[i].slice(8, 10) || dates[i]);
    if (label && pxPerDay >= 10) {
      const weightAttr = isMonday ? ' font-weight="600"' : '';
      parts.push(
        `<text x="${f2(x + 3)}" y="14" font-size="10" fill="${MUTED}"${weightAttr} pointer-events="none">${esc(label)}</text>`,
      );
    }
    parts.push(`</g>`);
  }

  if (maskView.maskFuture) {
    const fx = BATCH_TRACK_PAD_L + (maskView.FIdx + 1) * pxPerDay - 0.5;
    parts.push(
      `<line x1="${f2(fx)}" y1="18" x2="${f2(fx)}" y2="${height - 18}" stroke="${ACCENT}" stroke-width="1" stroke-dasharray="3 3" opacity="0.55" pointer-events="none"/>`,
    );
  }

  for (let bi = 0; bi < batches.length; bi++) {
    const item: BatchMaskItem = maskView.items[bi] ?? {
      category: 'normal',
      showBatchRet: true,
      showLegs: true,
      subBars: batches[bi].legs.map((l) => ({
        legIndex: l.legIndex,
        subStartIdx: l.buyIdx,
        subEndIdx: l.legEndIdx,
        tone: 'real',
      })),
      barKind: 'real',
    };
    parts.push(
      renderBlock(
        batches[bi],
        bi,
        item,
        returns[batches[bi].id],
        geom.laneOf[bi] ?? 0,
        pxPerDay,
        bi === selectedBatchIdx,
        selectedLegIndex,
        maskView.FIdx,
      ),
    );
  }

  parts.push(`</svg>`);
  return parts.join('');
}

export function renderBatchMiniSvg(args: {
  batches: BatchModel[];
  maskView: BatchMaskView;
  returns: Record<string, BatchReturnStats | undefined>;
  selectedBatchIdx: number;
  trackW?: number;
  pxPerDay?: number;
}): string {
  const { batches, maskView, returns, selectedBatchIdx, trackW, pxPerDay } = args;
  const n = Math.max(1, batches.length);
  const slot = 1160 / n;
  const w = Math.max(1.5, Math.min(8, slot * 0.45));
  const pxDay = pxPerDay ?? 22;
  const tw =
    trackW && trackW > 0
      ? trackW
      : Math.max(1, ...batches.map((b) => b.batchEndIdx + 1), 1) * pxDay +
        BATCH_TRACK_PAD_L +
        BATCH_TRACK_PAD_R;

  let maxAbs = 5;
  for (let bi = 0; bi < batches.length; bi++) {
    const kind = maskView.items[bi]?.barKind ?? 'real';
    if (kind !== 'real') continue;
    const v = returns[batches[bi].id]?.batchRetPct;
    if (v != null && Number.isFinite(v)) maxAbs = Math.max(maxAbs, Math.abs(v));
  }

  const parts: string[] = [
    `<svg id="batch-mini-svg" data-testid="batch-mini-svg" viewBox="0 0 1180 48" width="100%" height="48" preserveAspectRatio="none" xmlns="http://www.w3.org/2000/svg">`,
    `<rect x="0" y="0" width="1180" height="48" fill="${BG}"/>`,
    `<line x1="10" y1="26" x2="1170" y2="26" stroke="${A_STROKE}" stroke-width="1" pointer-events="none"/>`,
  ];

  let selectedRect = '';
  for (let bi = 0; bi < batches.length; bi++) {
    const b = batches[bi];
    const kind = maskView.items[bi]?.barKind ?? 'real';
    // 柱中心锚定该批建仓日在上层日历轨道上的 trackX，与 brush 使用同一 trackX -> miniX 线性映射
    const cx = 10 + ((BATCH_TRACK_PAD_L + b.buyIdx * pxDay) / tw) * 1160;
    const x = Math.max(10, Math.min(1170 - w, cx - w / 2));
    const selAttrs = bi === selectedBatchIdx ? ` stroke="${ACCENT}" stroke-width="1"` : '';
    let rectStr: string;
    if (kind === 'neutral') {
      rectStr = `<rect class="batch-mini-bar" y="22" height="8" fill="${NEUTRAL_BAR}" x="${f2(x)}" width="${f2(w)}" data-tone="neutral" data-bi="${bi}"${selAttrs} rx="1"/>`;
    } else {
      const v = returns[b.id]?.batchRetPct;
      let y = 24;
      let h = 4;
      let fill = NEUTRAL_BAR;
      if (v != null && Number.isFinite(v)) {
        h = Math.max(2, Math.min(20, (Math.abs(v) / maxAbs) * 20));
        if (v >= 0) {
          y = 26 - h;
          fill = UP;
        } else {
          y = 26;
          fill = DOWN;
        }
      }
      rectStr = `<rect class="batch-mini-bar" y="${f2(y)}" height="${f2(h)}" fill="${fill}" x="${f2(x)}" width="${f2(w)}" data-tone="real" data-bi="${bi}"${selAttrs} rx="1"/>`;
    }
    // 选中批柱最后画（位于 brush 之下），避免被邻近批次柱身盖住蓝框
    if (bi === selectedBatchIdx) selectedRect = rectStr;
    else parts.push(rectStr);
  }

  if (selectedRect) parts.push(selectedRect);
  parts.push(
    `<rect id="batch-mini-brush" x="10" y="2" width="100" height="44" fill="rgba(56,189,248,0.12)" stroke="${ACCENT}" stroke-width="1.5" pointer-events="none"/>`,
  );
  parts.push(`</svg>`);
  return parts.join('');
}

export function computeBrushRect(
  scrollLeft: number,
  clientWidth: number,
  trackW: number,
): { x: number; width: number } {
  const maxScroll = Math.max(1, trackW - clientWidth);
  const ratio = Math.max(0, Math.min(1, scrollLeft / maxScroll));
  const width = trackW > 0
    ? Math.min(1160, Math.max(8, (clientWidth / trackW) * 1160))
    : 1160;
  const x = 10 + (1160 - width) * ratio;
  return { x, width };
}
