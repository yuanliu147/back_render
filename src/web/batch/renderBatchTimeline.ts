import type {
  BatchModel,
  BatchMaskItem,
  BatchMaskView,
  BatchReturnStats,
  LegReturnInfo,
} from './types';

export const BATCH_TRACK_PAD_L = 16;
export const BATCH_TRACK_PAD_R = 30;

const LANE_TOP = 22;
const LANE_PITCH = 72;
const BLOCK_H = 64;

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

function blockX(b: BatchModel, pxPerDay: number): { x1: number; x2: number; w: number } {
  const x1 = BATCH_TRACK_PAD_L + b.buyIdx * pxPerDay + 2.5;
  const x2 = BATCH_TRACK_PAD_L + (b.batchEndIdx + 1) * pxPerDay - 2.5;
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
    height: LANE_TOP + laneCount * LANE_PITCH + 20,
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
): string {
  const { x1, w } = blockX(b, pxPerDay);
  const y = LANE_TOP + lane * LANE_PITCH;
  const selStroke = `stroke="${selected ? ACCENT : A_STROKE}" stroke-width="${selected ? 2.2 : 1}"`;
  const open = `<g class="batch-blk" data-bi="${bi}" data-selected="${selected ? 'true' : 'false'}" style="cursor:pointer">`;

  const subBar = (
    sb: BatchMaskItem['subBars'][number],
    si: number,
    fill: string,
    labelHtml: string,
  ): string => {
    const bx1 = BATCH_TRACK_PAD_L + sb.subStartIdx * pxPerDay + 2.5;
    const bx2 = BATCH_TRACK_PAD_L + (sb.subEndIdx + 1) * pxPerDay - 2.5;
    const barW = Math.max(3, bx2 - bx1);
    const barY = y + 35 + si * 13;
    const legSel = selected && sb.legIndex === selectedLegIndex;
    const strokeAttrs = legSel
      ? ` stroke="${TEXT}" stroke-width="1.2"`
      : ' stroke="none" stroke-width="0"';
    return (
      `<g class="batch-sub-item" data-leg="${bi}:${sb.legIndex}" data-sub-start="${sb.subStartIdx}" data-sub-end="${sb.subEndIdx}" style="cursor:pointer">` +
      `<rect class="batch-sub-bar" data-leg="${bi}:${sb.legIndex}" data-sub-end="${sb.subEndIdx}" data-sub-start="${sb.subStartIdx}" ` +
      `x="${f2(bx1)}" y="${barY}" width="${f2(barW)}" height="11" rx="2" fill="${fill}"${strokeAttrs}/>` +
      labelHtml +
      `</g>`
    );
  };

  if (item.category === 'A' || !item.showLegs) {
    return (
      open +
      `<title>观察日之后建仓的批次（盲测遮罩中）</title>` +
      `<rect class="batch-blk-rect" x="${f2(x1)}" y="${y}" width="${f2(w)}" height="${BLOCK_H}" rx="5" fill="${A_FILL}" ${selStroke}/>` +
      (w >= 52
        ? `<text x="${f2(x1 + 6)}" y="${y + 16}" font-size="11" fill="${MUTED}" pointer-events="none">第 ${b.no} 批</text>`
        : '') +
      `<text class="batch-blk-muted" x="${f2(x1 + 6)}" y="${y + 34}" font-size="11" fill="${MUTED}" pointer-events="none">未揭示</text>` +
      `</g>`
    );
  }

  if (item.category === 'B' || !item.showBatchRet) {
    const titleTxt = `第 ${b.no} 批 · ${b.buyDate} 建仓 · 截至观察日尚未全部平仓（后续卖出信息已遮蔽）`;
    let bars = '';
    item.subBars.slice(0, 2).forEach((sb, si) => {
      bars += subBar(sb, si, 'rgba(56,189,248,0.45)', '');
    });
    return (
      open +
      `<title>${esc(titleTxt)}</title>` +
      `<rect class="batch-blk-rect" x="${f2(x1)}" y="${y}" width="${f2(w)}" height="${BLOCK_H}" rx="5" fill="${B_FILL}" ${selStroke}/>` +
      (w >= 36
        ? `<text x="${f2(x1 + 6)}" y="${y + 16}" font-size="11" font-weight="600" fill="${TEXT}" pointer-events="none">第 ${b.no} 批</text>`
        : '') +
      `<text class="batch-blk-muted" x="${f2(x1 + 6)}" y="${y + 29}" font-size="10" fill="${MUTED}" pointer-events="none">持有中…</text>` +
      (b.legs.length > 2
        ? `<text x="${f2(x1 + w - 5)}" y="${y + 29}" text-anchor="end" font-size="10" fill="${MUTED}" pointer-events="none">+${b.legs.length - 2}</text>`
        : '') +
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
  item.subBars.slice(0, 2).forEach((sb) => {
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

  let bars = '';
  item.subBars.slice(0, 2).forEach((sb, si) => {
    const leg = b.legs.find((l) => l.legIndex === sb.legIndex);
    const info = legInfoOf(st, sb.legIndex);
    const isReal = sb.tone === 'real';
    const fill = !isReal
      ? 'rgba(56,189,248,0.45)'
      : info?.legRetPct != null
        ? (info.legRetPct >= 0 ? UP : DOWN)
        : ACCENT;
    let label = '';
    if (isReal) {
      const bx1 = BATCH_TRACK_PAD_L + sb.subStartIdx * pxPerDay + 2.5;
      const bx2 = BATCH_TRACK_PAD_L + (sb.subEndIdx + 1) * pxPerDay - 2.5;
      const barW = Math.max(3, bx2 - bx1);
      if (barW > 75) {
        const shortName = (leg?.name || leg?.code || '').slice(0, 2);
        const pct = fmtSignedPct(info?.legRetPct);
        const candidate = pct ? `${shortName} ${pct}` : shortName;
        label = `<text class="batch-sub-label" x="${f2(bx1 + 4)}" y="${y + 35 + si * 13 + 9}" font-size="9" font-weight="600" fill="${BG}" pointer-events="none">${esc(candidate)}</text>`;
      }
    }
    bars += subBar(sb, si, fill, label);
  });

  return (
    open +
    `<title>${esc(titleLines.join('\n'))}</title>` +
    `<rect class="batch-blk-rect" x="${f2(x1)}" y="${y}" width="${f2(w)}" height="${BLOCK_H}" rx="5" fill="${CARD}" ${selStroke}/>` +
    (w >= 56
      ? `<text x="${f2(x1 + 6)}" y="${y + 16}" font-size="11" font-weight="600" fill="${TEXT}" pointer-events="none">第 ${b.no} 批</text>`
      : '') +
    `<text class="batch-blk-ret" x="${f2(x1 + w - 5)}" y="${y + 16}" text-anchor="end" font-size="11" font-weight="600" fill="${retColor}" pointer-events="none">${esc(retTxt)}</text>` +
    (b.legs.length > 2
      ? `<text x="${f2(x1 + w - 5)}" y="${y + 29}" text-anchor="end" font-size="10" fill="${MUTED}" pointer-events="none">+${b.legs.length - 2}</text>`
      : '') +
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
    const label = isMonday
      ? (dates[i].slice(5) || dates[i])
      : (dates[i].slice(8, 10) || dates[i]);
    if (label && (isMonday ? pxPerDay >= 22 : pxPerDay >= 10)) {
      parts.push(
        `<text x="${f2(x + 3)}" y="14" font-size="10" fill="${MUTED}" pointer-events="none">${esc(label)}</text>`,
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
}): string {
  const { batches, maskView, returns, selectedBatchIdx } = args;
  const n = Math.max(1, batches.length);
  const slot = 1140 / n;
  const w = Math.max(1.5, slot - 2);

  let maxAbs = 5;
  for (let bi = 0; bi < batches.length; bi++) {
    const kind = maskView.items[bi]?.barKind ?? 'real';
    if (kind !== 'real') continue;
    const v = returns[batches[bi].id]?.batchRetPct;
    if (v != null && Number.isFinite(v)) maxAbs = Math.max(maxAbs, Math.abs(v));
  }

  const parts: string[] = [
    `<svg id="batch-mini-svg" data-testid="batch-mini-svg" viewBox="0 0 1180 48" width="100%" height="48" xmlns="http://www.w3.org/2000/svg">`,
    `<rect x="0" y="0" width="1180" height="48" fill="${BG}"/>`,
    `<line x1="10" y1="26" x2="1170" y2="26" stroke="${A_STROKE}" stroke-width="1" pointer-events="none"/>`,
  ];

  for (let bi = 0; bi < batches.length; bi++) {
    const b = batches[bi];
    const kind = maskView.items[bi]?.barKind ?? 'real';
    const x = 20 + bi * slot;
    const selAttrs = bi === selectedBatchIdx ? ` stroke="${ACCENT}" stroke-width="1"` : '';
    if (kind === 'neutral') {
      parts.push(
        `<rect class="batch-mini-bar" y="22" height="8" fill="${NEUTRAL_BAR}" x="${f2(x)}" width="${f2(w)}" data-tone="neutral" data-bi="${bi}"${selAttrs} rx="1"/>`,
      );
      continue;
    }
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
    parts.push(
      `<rect class="batch-mini-bar" y="${f2(y)}" height="${f2(h)}" fill="${fill}" x="${f2(x)}" width="${f2(w)}" data-tone="real" data-bi="${bi}"${selAttrs} rx="1"/>`,
    );
  }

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
