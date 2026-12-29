import type { CSSProperties, JSX } from 'react';
import type { BatchModel, BatchReturnStats } from './types';

export interface BatchSummaryBarProps {
  batch: BatchModel;
  stats: BatchReturnStats | undefined;
  hs300RetPct: number | null;
  sectorRetPct: number | null;
  sectorName?: string | null;
  sectorScoreRank?: string | null;
  nextBuyDate?: string | null;
}

const CARD_STYLE: CSSProperties = {
  background: '#131c2e',
  border: '1px solid #24324a',
  borderRadius: 8,
  color: '#e5ecf6',
  padding: '8px 10px',
  minWidth: 0,
};

const TITLE_STYLE: CSSProperties = { fontSize: 11, color: '#8fa1bd' };
const SUB_STYLE: CSSProperties = { fontSize: 11, color: '#8fa1bd', marginTop: 4 };

function fmtSigned(v: number | null | undefined, digits: number): string {
  if (v == null || !Number.isFinite(v)) return '--';
  return (v > 0 ? '+' : '') + v.toFixed(digits) + '%';
}

function signedColor(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v) || v === 0) return '#e5ecf6';
  return v > 0 ? '#f04b5f' : '#16b876';
}

function legNameOf(batch: BatchModel, legIndex: number): string {
  const leg = batch.legs.find((l) => l.legIndex === legIndex);
  return leg ? leg.name || leg.trade.name || leg.code : '';
}

export function BatchSummaryBar(props: BatchSummaryBarProps): JSX.Element {
  const { batch, stats, hs300RetPct, sectorRetPct, sectorName, sectorScoreRank, nextBuyDate } = props;

  const batchRetPct = stats?.batchRetPct ?? null;
  const excessPct = batchRetPct != null && hs300RetPct != null ? batchRetPct - hs300RetPct : null;

  const retMain =
    batchRetPct != null ? `${batch.isOpen ? '浮 ' : ''}${fmtSigned(batchRetPct, 1)}` : '--';
  const rangeMain = `${batch.buyDate.slice(5)} → ${batch.isOpen ? '至今' : batch.batchEndDate.slice(5)}`;
  const reasonMain = sectorScoreRank ?? '按建仓日分组';
  const reasonSub = nextBuyDate
    ? `下一批建仓 ${nextBuyDate.slice(5)}`
    : batch.isOpen
      ? '持有中（未触发下一批调仓）'
      : `批末 ${batch.batchEndDate.slice(5)}`;

  const hsText = excessPct != null ? `，超额 ${fmtSigned(excessPct, 1)}` : '';
  let bestWorstText = '';
  const pricedLegs = (stats?.legs ?? []).filter(
    (l): l is typeof l & { legRetPct: number } => l.legRetPct != null && Number.isFinite(l.legRetPct),
  );
  if (pricedLegs.length > 0) {
    let best = pricedLegs[0];
    let worst = pricedLegs[0];
    for (const l of pricedLegs) {
      if (l.legRetPct > best.legRetPct) best = l;
      if (l.legRetPct < worst.legRetPct) worst = l;
    }
    bestWorstText = `批内最好 ${legNameOf(batch, best.legIndex)}（${fmtSigned(best.legRetPct, 1)}），最弱 ${legNameOf(batch, worst.legIndex)}（${fmtSigned(worst.legRetPct, 1)}）。`;
  }
  const names = batch.legs.map((l) => l.name || l.trade.name || l.code).join('、');
  const storyline = `本批${sectorName ? `主线 ${sectorName}` : '组合'}（${names}），整批${batch.isOpen ? '浮动' : '收益'} ${fmtSigned(batchRetPct, 1)}${hsText}。${bestWorstText}`;

  return (
    <div data-testid="batch-summary-bar" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
          gap: 8,
        }}
      >
        <div data-testid="batch-kpi-ret" style={CARD_STYLE}>
          <div style={TITLE_STYLE}>本批整体收益</div>
          <div style={{ fontSize: 17, fontWeight: 600, marginTop: 4, color: signedColor(batchRetPct) }}>
            {retMain}
          </div>
          <div style={SUB_STYLE}>{batch.isOpen ? '含未平仓（浮动未实现）' : '按买卖成交价计算'}</div>
        </div>

        <div data-testid="batch-kpi-range" style={CARD_STYLE}>
          <div style={TITLE_STYLE}>建仓 → 批次结束</div>
          <div style={{ fontSize: 16, fontWeight: 600, marginTop: 4, color: '#e5ecf6' }}>{rangeMain}</div>
          <div style={SUB_STYLE}>{`跨 ${batch.batchEndIdx - batch.buyIdx + 1} 个交易日`}</div>
        </div>

        <div data-testid="batch-kpi-sector" style={CARD_STYLE}>
          <div style={TITLE_STYLE}>主线板块同期</div>
          <div style={{ fontSize: 17, fontWeight: 600, marginTop: 4, color: signedColor(sectorRetPct) }}>
            {fmtSigned(sectorRetPct, 1)}
          </div>
          <div style={SUB_STYLE}>{sectorName ? `主线：${sectorName}` : '无主线板块'}</div>
        </div>

        <div data-testid="batch-kpi-hs300" style={CARD_STYLE}>
          <div style={TITLE_STYLE}>沪深300</div>
          <div style={{ fontSize: 17, fontWeight: 600, marginTop: 4, color: signedColor(hs300RetPct) }}>
            {fmtSigned(hs300RetPct, 1)}
          </div>
          <div style={SUB_STYLE}>同期沪深300</div>
        </div>

        <div data-testid="batch-kpi-excess" style={CARD_STYLE}>
          <div style={TITLE_STYLE}>超额收益</div>
          <div style={{ fontSize: 17, fontWeight: 600, marginTop: 4, color: signedColor(excessPct) }}>
            {fmtSigned(excessPct, 1)}
          </div>
          <div style={SUB_STYLE}>本批 − 沪深300</div>
        </div>

        <div data-testid="batch-kpi-reason" style={CARD_STYLE}>
          <div style={TITLE_STYLE}>当期入选与调仓</div>
          <div
            style={{
              fontSize: 12,
              fontWeight: 600,
              marginTop: 4,
              color: '#38bdf8',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
            title={reasonMain}
          >
            {reasonMain}
          </div>
          <div style={SUB_STYLE}>{reasonSub}</div>
        </div>
      </div>

      <div
        data-testid="batch-storyline"
        title={storyline}
        style={{
          background: '#131c2e',
          border: '1px solid #24324a',
          borderRadius: 8,
          color: '#8fa1bd',
          padding: '6px 10px',
          fontSize: 12,
          whiteSpace: 'nowrap',
          overflow: 'hidden',
          textOverflow: 'ellipsis',
        }}
      >
        {storyline}
      </div>
    </div>
  );
}
