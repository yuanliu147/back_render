import type { CSSProperties, JSX } from 'react';
import type {
  BatchExtremes, BatchModel, BatchReturnStats, LegReturnInfo, SectorChipOption,
} from './types';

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

const CARD_STYLE: CSSProperties = {
  background: '#131c2e',
  border: '1px solid #24324a',
  borderRadius: 8,
  color: '#e5ecf6',
};

function fmtSigned(v: number | null | undefined, digits: number): string {
  if (v == null || !Number.isFinite(v)) return '--';
  return (v > 0 ? '+' : '') + v.toFixed(digits) + '%';
}

function fmtPrice(v: number | null | undefined): string {
  return v != null && Number.isFinite(v) ? v.toFixed(2) : '--';
}

function signedColor(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v) || v === 0) return '#e5ecf6';
  return v > 0 ? '#f04b5f' : '#16b876';
}

export function BatchSidebar(props: BatchSidebarProps): JSX.Element {
  const {
    batch,
    stats,
    extremes,
    selectedLegIndex,
    sectorChips,
    sectorViewCode,
    showSectorSection,
    onSelectLeg,
    onSelectSectorChip,
  } = props;

  const infoByLegIndex = new Map<number, LegReturnInfo>();
  for (const info of stats?.legs ?? []) infoByLegIndex.set(info.legIndex, info);

  let maxAbsContrib = 0;
  for (const leg of batch.legs) {
    const c = infoByLegIndex.get(leg.legIndex)?.contribPct;
    if (c != null && Number.isFinite(c)) maxAbsContrib = Math.max(maxAbsContrib, Math.abs(c));
  }

  return (
    <div
      data-testid="batch-sidebar"
      style={{ display: 'flex', flexDirection: 'column', gap: 8, color: '#e5ecf6' }}
    >
      <div>
        <div
          data-testid="batch-legs-title"
          style={{ fontSize: 13, fontWeight: 600, color: '#e5ecf6', marginBottom: 6 }}
        >
          {`本批交易（${batch.legs.length} 笔）`}
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          {batch.legs.map((leg) => {
            const on = selectedLegIndex === leg.legIndex;
            const isLegOpen = leg.sellDate == null;
            const info = infoByLegIndex.get(leg.legIndex);
            const legRetPct = info?.legRetPct ?? null;

            let priceText: string;
            let statusTags: string[];
            if (isLegOpen) {
              // 未平仓红线：绝不读取 sellPrice / exitReason / holdDays / pnlNet / retNet / divCash
              // 状态标签严格只显示「未平仓」；仅买入基准价缺失时在价格说明中追加提示（估值加载中不标缺失）
              priceText = `买 ${fmtPrice(leg.trade.buyPrice)} → 持有中`;
              if (info != null && info.entryPrice == null) priceText += '（价格缺失）';
              statusTags = ['未平仓'];
            } else {
              priceText = `买 ${fmtPrice(leg.trade.buyPrice)} → 卖 ${fmtPrice(leg.trade.sellPrice)}`;
              statusTags = [leg.legEndIdx < batch.batchEndIdx ? '提前离场' : '期末离场'];
              const reason = leg.trade.exitReason;
              if (typeof reason === 'string' && reason.trim() !== '') statusTags.push(reason);
              if (info != null && info.entryPrice == null) statusTags.push('价格缺失');
            }
            const daysText = `${leg.legEndIdx - leg.buyIdx + 1} 天`;

            return (
              <div
                key={leg.legIndex}
                data-testid="batch-leg-card"
                data-leg-index={leg.legIndex}
                data-code={leg.code}
                data-on={on ? 'true' : 'false'}
                onClick={() => onSelectLeg(leg.legIndex)}
                style={{
                  ...CARD_STYLE,
                  padding: '8px 10px',
                  cursor: 'pointer',
                  border: on ? '1px solid #38bdf8' : '1px solid #24324a',
                  background: on ? '#16233b' : '#131c2e',
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'baseline',
                    gap: 8,
                  }}
                >
                  <span style={{ fontSize: 13, fontWeight: 600, color: '#e5ecf6' }}>
                    {leg.name || leg.trade.name || leg.code}
                    <span style={{ fontSize: 11, fontWeight: 400, color: '#8fa1bd', marginLeft: 4 }}>
                      {leg.code}
                    </span>
                  </span>
                  <span
                    style={{
                      fontSize: 14,
                      fontWeight: 600,
                      color: signedColor(legRetPct),
                      fontVariantNumeric: 'tabular-nums',
                    }}
                  >
                    {isLegOpen ? `浮 ${fmtSigned(legRetPct, 1)}` : fmtSigned(legRetPct, 1)}
                  </span>
                </div>

                <div style={{ fontSize: 12, color: '#8fa1bd', marginTop: 4 }}>
                  {priceText} · {daysText}
                </div>

                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 6 }}>
                  {statusTags.map((tag) => (
                    <span
                      key={tag}
                      style={{
                        fontSize: 11,
                        lineHeight: '16px',
                        padding: '0 6px',
                        borderRadius: 4,
                        background: '#1a2540',
                        color: isLegOpen && tag === '未平仓' ? '#38bdf8' : '#8fa1bd',
                      }}
                    >
                      {tag}
                    </span>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {showSectorSection ? (
        <div data-testid="batch-sector-section" style={{ ...CARD_STYLE, padding: '8px 10px' }}>
          <div style={{ fontSize: 13, fontWeight: 600, color: '#e5ecf6', marginBottom: 8 }}>
            板块选择
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            {sectorChips.map((chip) => {
              const on = sectorViewCode === chip.code;
              return (
                <button
                  type="button"
                  key={chip.code}
                  data-testid="batch-sector-chip"
                  data-code={chip.code}
                  data-on={on ? 'true' : 'false'}
                  onClick={() => onSelectSectorChip(chip.code)}
                  style={{
                    background: on ? 'rgba(56, 189, 248, 0.14)' : '#131c2e',
                    border: on ? '1px solid #38bdf8' : '1px solid #24324a',
                    borderRadius: 8,
                    color: on ? '#38bdf8' : '#e5ecf6',
                    fontSize: 12,
                    padding: '3px 8px',
                    cursor: 'pointer',
                  }}
                >
                  {chip.isMain ? `★主线 ${chip.name}` : chip.name}
                </button>
              );
            })}
          </div>
        </div>
      ) : null}

      <div data-testid="batch-contrib-card" style={{ ...CARD_STYLE, padding: '8px 10px' }}>
        <div style={{ fontSize: 13, fontWeight: 600, color: '#e5ecf6', marginBottom: 6 }}>
          本批贡献与过程极值
        </div>
        {batch.legs.map((leg) => {
          const rawContrib = infoByLegIndex.get(leg.legIndex)?.contribPct;
          const contrib = rawContrib != null && Number.isFinite(rawContrib) ? rawContrib : null;
          const widthPx =
            contrib != null && maxAbsContrib > 0 ? (Math.abs(contrib) / maxAbsContrib) * 34 : 0;
          return (
            <div
              key={leg.legIndex}
              data-testid="batch-contrib-row"
              data-leg-index={leg.legIndex}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                fontSize: 12,
                marginTop: 6,
              }}
            >
              <span
                style={{
                  width: 56,
                  flexShrink: 0,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                  color: '#e5ecf6',
                }}
                title={leg.name || leg.trade.name || leg.code}
              >
                {leg.name || leg.trade.name || leg.code}
              </span>
              <div
                style={{
                  position: 'relative',
                  width: 72,
                  height: 14,
                  flexShrink: 0,
                  background: '#0b1220',
                  borderRadius: 3,
                }}
              >
                <div
                  style={{
                    position: 'absolute',
                    left: 36,
                    top: 0,
                    bottom: 0,
                    width: 1,
                    background: '#24324a',
                  }}
                />
                {contrib != null && widthPx > 0 ? (
                  <div
                    style={
                      contrib > 0
                        ? {
                            position: 'absolute',
                            left: 36,
                            width: widthPx,
                            top: 2,
                            bottom: 2,
                            background: '#f04b5f',
                            borderRadius: 1,
                          }
                        : {
                            position: 'absolute',
                            right: 36,
                            width: widthPx,
                            top: 2,
                            bottom: 2,
                            background: '#16b876',
                            borderRadius: 1,
                          }
                    }
                  />
                ) : null}
              </div>
              <span
                style={{
                  marginLeft: 'auto',
                  color: signedColor(contrib),
                  fontVariantNumeric: 'tabular-nums',
                }}
              >
                {fmtSigned(contrib, 2)}
              </span>
            </div>
          );
        })}

        <div
          data-testid="batch-contrib-total"
          style={{
            marginTop: 8,
            paddingTop: 8,
            borderTop: '1px solid #24324a',
            fontSize: 12,
            color: '#e5ecf6',
          }}
        >
          {`合计 ${fmtSigned(stats?.batchRetPct, 2)}（${stats?.weightMode === 'amount' ? '按建仓金额加权' : '等权'}）`}
        </div>
        <div data-testid="batch-extremes" style={{ marginTop: 4, fontSize: 12, color: '#8fa1bd' }}>
          {`峰 ${fmtSigned(extremes.maxGainPct, 1)} / 谷 ${fmtSigned(extremes.maxLossPct, 1)}`}
        </div>
      </div>
    </div>
  );
}
