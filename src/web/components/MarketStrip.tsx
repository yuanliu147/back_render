import { useMemo } from 'react';
import type { MarketPayload } from '../../shared/types';
import { alignMarketField, type AccountMetrics } from '../state/selectors';

const UP = '#f04b5f';
const DOWN = '#16b876';

function toneOf(v: number | null): string {
  if (v == null || v === 0) return '#e5ecf6';
  return v > 0 ? UP : DOWN;
}

function fmtPctRatio(r: number | null, signed = true): string {
  if (r == null || !Number.isFinite(r)) return '--';
  const pct = r * 100;
  const sign = signed && pct > 0 ? '+' : '';
  return `${sign}${pct.toFixed(2)}%`;
}

function fmtFixed(v: number | null, digits = 2): string {
  return v != null && Number.isFinite(v) ? v.toFixed(digits) : '--';
}

export interface MarketStripProps {
  market: MarketPayload | null;
  dates: string[];
  curDate: string;
  account: AccountMetrics;
  onOpenHs300: () => void;
}

export function MarketStrip(props: MarketStripProps) {
  const { market, dates, curDate, account, onOpenHs300 } = props;
  const di = useMemo(() => {
    const exact = dates.indexOf(curDate);
    if (exact >= 0) return exact;
    let ans = -1;
    for (let i = 0; i < dates.length; i++) if (dates[i] <= curDate) ans = i;
    return ans >= 0 ? ans : 0;
  }, [dates, curDate]);

  const series = useMemo(
    () => ({
      hs300Close: alignMarketField(market, 'hs300Close', dates),
      hs300Pct: alignMarketField(market, 'hs300Pct', dates),
      shIndexClose: alignMarketField(market, 'shIndexClose', dates),
      shIndexPct: alignMarketField(market, 'shIndexPct', dates),
      totalAmt: alignMarketField(market, 'totalAmt', dates),
      mainAmt: alignMarketField(market, 'mainAmt', dates),
      upCnt: alignMarketField(market, 'upCnt', dates),
      downCnt: alignMarketField(market, 'downCnt', dates),
    }),
    [market, dates],
  );

  const hs300Pct = series.hs300Pct[di] ?? null;
  const shPct = series.shIndexPct[di] ?? null;
  const amt = series.totalAmt[di] ?? null;
  const prevAmt = di > 0 ? (series.totalAmt[di - 1] ?? null) : null;
  const amtDelta = amt != null && prevAmt != null && prevAmt > 0 ? amt / prevAmt - 1 : null;
  const upCnt = series.upCnt[di] ?? null;
  const downCnt = series.downCnt[di] ?? null;

  return (
    <div className="br-strip-wrap">
      <div
        data-testid="mkt-strip"
        className="br-card br-mkt-strip"
        style={{ borderColor: '#2d4f7c', background: '#101b30' }}
      >
        <span className="br-mkt-label">当时市场</span>

        <button
          type="button"
          data-testid="btn-index-hs300"
          className="br-mkt-chip br-mkt-chip-btn"
          title="点击查看沪深300 指数 K 线"
          onClick={onOpenHs300}
        >
          <span className="br-mkt-chip-name">沪深300</span>
          <strong>{fmtFixed(series.hs300Close[di] ?? null, 2)}</strong>
          <span style={{ color: toneOf(hs300Pct) }}>{fmtPctRatio(hs300Pct)}</span>
        </button>

        <div className="br-mkt-chip">
          <span className="br-mkt-chip-name">上证指数</span>
          <strong>{fmtFixed(series.shIndexClose[di] ?? null, 2)}</strong>
          <span style={{ color: toneOf(shPct) }}>{fmtPctRatio(shPct)}</span>
        </div>

        <div className="br-mkt-chip">
          <span className="br-mkt-chip-name">全市场成交额</span>
          <strong>{amt != null ? `${fmtFixed(amt, 1)} 亿` : '--'}</strong>
          {amtDelta != null && (
            <span style={{ color: toneOf(amtDelta) }}>较昨日 {fmtPctRatio(amtDelta)}</span>
          )}
        </div>

        <div className="br-mkt-chip">
          <span className="br-mkt-chip-name">主板成交额</span>
          <strong>{series.mainAmt[di] != null ? `${fmtFixed(series.mainAmt[di], 1)} 亿` : '--'}</strong>
        </div>

        <div className="br-mkt-chip">
          <span className="br-mkt-chip-name">涨/跌家数</span>
          <span style={{ color: UP, fontWeight: 600 }}>{upCnt != null ? Math.round(upCnt) : '--'}</span>
          <span className="br-muted">/</span>
          <span style={{ color: DOWN, fontWeight: 600 }}>
            {downCnt != null ? Math.round(downCnt) : '--'}
          </span>
        </div>

        {market?.partial && <span className="br-mkt-partial">市场数据补齐中…</span>}
      </div>

      <div data-testid="acct-kpis" className="br-kpi-wrap">
        <div className="br-kpi-date">账户回放日期：{curDate}</div>
        <div className="br-kpi-grid">
        <div className="br-card br-kpi" data-testid="kpi-equity">
          <div className="br-kpi-label">总权益（元）</div>
          <div className="br-kpi-val">{account.equity != null ? account.equity.toLocaleString('zh-CN', { maximumFractionDigits: 0 }) : '--'}</div>
        </div>
        <div className="br-card br-kpi" data-testid="kpi-cum-return">
          <div className="br-kpi-label">累计收益（截至当日）</div>
          <div className="br-kpi-val" style={{ color: toneOf(account.cumReturn) }}>
            {fmtPctRatio(account.cumReturn)}
          </div>
        </div>
        <div className="br-card br-kpi" data-testid="kpi-day-return">
          <div className="br-kpi-label">当日盈亏</div>
          <div className="br-kpi-val" style={{ color: toneOf(account.dayReturn) }}>
            {fmtPctRatio(account.dayReturn)}
          </div>
        </div>
        <div className="br-card br-kpi" data-testid="kpi-drawdown">
          <div className="br-kpi-label">当前回撤</div>
          <div className="br-kpi-val" style={{ color: account.drawdown != null && account.drawdown < 0 ? DOWN : '#e5ecf6' }}>
            {fmtPctRatio(account.drawdown, false)}
          </div>
        </div>
        <div className="br-card br-kpi" data-testid="kpi-pos-ratio">
          <div className="br-kpi-label">当前仓位</div>
          <div className="br-kpi-val">{(account.posRatio * 100).toFixed(1)}%</div>
        </div>
        <div className="br-card br-kpi" data-testid="kpi-cash-ratio">
          <div className="br-kpi-label">现金占比</div>
          <div className="br-kpi-val">{(account.cashRatio * 100).toFixed(1)}%</div>
        </div>
        </div>
      </div>
    </div>
  );
}
