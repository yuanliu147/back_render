import { useMemo } from 'react';
import { Tag } from 'antd';
import { isBoardCode } from '../../shared/dateCode';
import { candidatesAtDate, positionsAtDate } from '../../shared/snapshots';
import { topBoardsAt } from '../../shared/sectorScores';
import type {
  CandidateItem,
  CandidateSnapshot,
  Manifest,
  PositionItem,
  PositionSnapshot,
  ReplayEvent,
} from '../../shared/types';

const UP = '#f04b5f';
const DOWN = '#16b876';

export interface SelectionPanelProps {
  manifest: Manifest;
  layerSector: boolean;
  layerStock: boolean;
  curDate: string;
  positions: PositionSnapshot[];
  candidates: CandidateSnapshot[];
  events: ReplayEvent[];
  focusStockCode: string | null;
  focusSectorCode: string | null;
  showRefSector: boolean;
  refSectorCode: string | null;
  klineCloses: Record<string, number | null>;
  closesMap: Record<string, number | null>;
  onSelectSector: (code: string) => void;
  onSelectStock: (code: string, sectorCode?: string) => void;
  onToggleRefSector: () => void;
  onEventCodeClick?: (code: string) => void;
}

interface BoardRowView {
  code: string;
  name: string;
  rank?: number;
  scoreText?: string;
  held: boolean;
  tag?: string;
}

interface StockRowView {
  code: string;
  name: string;
  item?: PositionItem;
  cand?: CandidateItem;
}

export function SelectionPanel(props: SelectionPanelProps) {
  const {
    manifest,
    layerSector,
    layerStock,
    curDate,
    positions,
    candidates,
    events,
    focusStockCode,
    focusSectorCode,
    showRefSector,
    refSectorCode,
    klineCloses,
    closesMap,
    onSelectSector,
    onSelectStock,
    onToggleRefSector,
    onEventCodeClick,
  } = props;

  const posItems = useMemo(() => positionsAtDate(positions, curDate), [positions, curDate]);
  const candItems = useMemo(() => candidatesAtDate(candidates, curDate), [candidates, curDate]);

  const nameOf = (code: string): string => {
    const fromU = manifest.sectorUniverse?.find((u) => u.code === code)?.name;
    if (fromU) return fromU;
    const fromP = posItems.find((p) => (p.code === code || p.sectorCode === code) && p.name)?.name;
    if (fromP && fromP !== code) {
      const exact = posItems.find((p) => p.code === code && p.name)?.name;
      if (exact) return exact;
    }
    const exactPos = posItems.find((p) => p.code === code && p.name)?.name;
    if (exactPos) return exactPos;
    const exactCand = candItems.find((c) => c.code === code && c.name)?.name;
    if (exactCand) return exactCand;
    const uniSector = posItems.find((p) => p.sectorCode === code && p.sectorName)?.sectorName;
    if (uniSector) return uniSector;
    return code;
  };

  const boardRows: BoardRowView[] = useMemo(() => {
    const rows: BoardRowView[] = [];
    const seen = new Set<string>();
    const heldSectorSet = new Set<string>();
    for (const p of posItems) {
      if (p.type === 'board') heldSectorSet.add(p.code);
      else if (p.sectorCode) heldSectorSet.add(p.sectorCode);
    }
    const pushRow = (r: BoardRowView) => {
      if (seen.has(r.code)) return;
      seen.add(r.code);
      rows.push(r);
    };

    if (manifest.sectorScores) {
      for (const t of topBoardsAt(manifest.sectorScores, curDate, 5, nameOf)) {
        pushRow({
          code: t.code,
          name: t.name || nameOf(t.code),
          rank: t.rank,
          scoreText: t.score.toFixed(1),
          held: heldSectorSet.has(t.code),
          tag: heldSectorSet.has(t.code) ? '配置' : undefined,
        });
      }
      // 补充未进 Top5 但处于持仓中的板块，保证可点选
      for (const code of heldSectorSet) {
        if (!seen.has(code)) {
          pushRow({ code, name: nameOf(code), held: true, tag: '配置' });
        }
      }
    } else {
      for (const p of posItems) {
        if (p.type === 'board') {
          pushRow({
            code: p.code,
            name: p.name || nameOf(p.code),
            held: true,
            tag: '配置',
            scoreText: p.weight != null ? `权重 ${(p.weight * 100).toFixed(1)}%` : undefined,
          });
        }
      }
      for (const p of posItems) {
        if (p.type !== 'board' && p.sectorCode && !seen.has(p.sectorCode)) {
          pushRow({
            code: p.sectorCode,
            name: p.sectorName || nameOf(p.sectorCode),
            held: true,
            tag: '所属行业',
          });
        }
      }
      for (const c of candItems) {
        if (c.type === 'board' || isBoardCode(c.code)) {
          pushRow({
            code: c.code,
            name: c.name || nameOf(c.code),
            held: heldSectorSet.has(c.code),
            scoreText: c.score != null ? c.score.toFixed(1) : undefined,
          });
        }
      }
    }
    return rows;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [manifest.sectorScores, manifest.sectorUniverse, posItems, candItems, curDate]);

  const boardCodesRendered = useMemo(() => new Set(boardRows.map((r) => r.code)), [boardRows]);

  const { heldStocks, candOnlyStocks } = useMemo(() => {
    const held: StockRowView[] = [];
    const heldCodes = new Set<string>();
    for (const p of posItems) {
      if (p.type === 'board') continue;
      if (heldCodes.has(p.code) || boardCodesRendered.has(p.code)) continue;
      heldCodes.add(p.code);
      held.push({ code: p.code, name: p.name || p.code, item: p });
    }
    const candOnly: StockRowView[] = [];
    const candCodes = new Set<string>();
    for (const c of candItems) {
      if (c.type === 'board' || isBoardCode(c.code)) continue;
      if (heldCodes.has(c.code) || candCodes.has(c.code) || boardCodesRendered.has(c.code)) continue;
      candCodes.add(c.code);
      candOnly.push({ code: c.code, name: c.name || c.code, cand: c });
    }
    return { heldStocks: held, candOnlyStocks: candOnly };
  }, [posItems, candItems, boardCodesRendered]);

  const todayEvents = useMemo(
    () => events.filter((e) => e.date === curDate),
    [events, curDate],
  );

  return (
    <div data-testid="selection-panel" className="br-selection-panel">
      {layerSector && (
        <section className="br-card" data-testid="board-selection-card">
          <div className="br-card-head">
            <span className="br-card-title">板块选择</span>
            <span className="br-muted" style={{ fontSize: 11 }}>
              {manifest.sectorScores ? '打分 Top5' : '持仓/候选板块'}
            </span>
          </div>
          {boardRows.length === 0 ? (
            <div className="br-muted">本策略未提供板块打分榜，当日亦无持仓板块</div>
          ) : (
            <div className="br-rows">
              {boardRows.map((r) => (
                <div
                  key={r.code}
                  data-code={r.code}
                  className={
                    'br-select-row' + (r.code === focusSectorCode ? ' is-active' : '')
                  }
                  onClick={() => onSelectSector(r.code)}
                >
                  <div className="br-select-main">
                    {r.rank != null && <span className="br-rank">#{r.rank}</span>}
                    <span className="br-row-name">{r.name}</span>
                    {r.tag && (
                      <Tag color="blue" style={{ marginInlineEnd: 0 }}>
                        {r.tag}
                      </Tag>
                    )}
                  </div>
                  <div className="br-select-side">
                    {r.scoreText && <span className="br-code-text">{r.scoreText}</span>}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {layerStock && (
        <section className="br-card" data-testid="stock-selection-card">
          <div className="br-card-head">
            <span className="br-card-title">个股选择</span>
            <span className="br-muted" style={{ fontSize: 11 }}>
              持仓 {heldStocks.length} / 候选 {candOnlyStocks.length}
            </span>
          </div>

          <div className="br-sub-head">当日持仓</div>
          {heldStocks.length === 0 ? (
            <div className="br-muted br-empty-line">当日无持仓个股</div>
          ) : (
            <div className="br-rows">
              {heldStocks.map((r) => {
                const p = r.item!;
                const close = Object.prototype.hasOwnProperty.call(closesMap, r.code)
                  ? closesMap[r.code]
                  : klineCloses[r.code];
                let rightText = '--';
                let rightColor = '#8fa1bd';
                if (close != null && p.costPrice != null && p.costPrice > 0) {
                  const ret = (close / p.costPrice - 1) * 100;
                  rightText = `${ret >= 0 ? '+' : ''}${ret.toFixed(1)}%`;
                  rightColor = ret > 0 ? UP : ret < 0 ? DOWN : '#e5ecf6';
                } else if (p.weight != null) {
                  rightText = `权重 ${(p.weight * 100).toFixed(1)}%`;
                  rightColor = '#8fa1bd';
                }
                return (
                  <div
                    key={r.code}
                    data-code={r.code}
                    className={'br-select-row' + (r.code === focusStockCode ? ' is-active' : '')}
                    onClick={() => onSelectStock(r.code, p.sectorCode)}
                  >
                    <div className="br-select-main">
                      <span className="br-row-name">{r.name}</span>
                      <span className="br-code-text">{r.code}</span>
                      {p.statusNote ? (
                        <Tag color="orange" style={{ marginInlineEnd: 0 }}>
                          {p.statusNote}
                        </Tag>
                      ) : null}
                    </div>
                    <div className="br-select-side" style={{ color: rightColor }}>
                      {rightText}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          <div className="br-sub-head" style={{ marginTop: 10 }}>
            当日候选
          </div>
          {candOnlyStocks.length === 0 ? (
            <div className="br-muted br-empty-line">当日暂无额外候选个股</div>
          ) : (
            <div className="br-rows">
              {candOnlyStocks.map((r) => (
                <div
                  key={r.code}
                  data-code={r.code}
                  className={'br-select-row' + (r.code === focusStockCode ? ' is-active' : '')}
                  onClick={() => onSelectStock(r.code)}
                >
                  <div className="br-select-main">
                    {r.cand?.rank != null && <span className="br-rank">#{r.cand.rank}</span>}
                    <span className="br-row-name">{r.name}</span>
                    <span className="br-code-text">{r.code}</span>
                  </div>
                  <div className="br-select-side">
                    {r.cand?.score != null ? r.cand.score.toFixed(1) : '--'}
                  </div>
                </div>
              ))}
            </div>
          )}

          {!layerSector && (
            <>
              <button
                type="button"
                data-testid="btn-ref-sector"
                data-on={showRefSector ? 'true' : 'false'}
                className="br-ref-btn"
                title={
                  refSectorCode
                    ? '展开/收起该股所属行业指数对照'
                    : '该股未提供所属行业映射（点击展开说明）'
                }
                onClick={onToggleRefSector}
              >
                {showRefSector ? '收起所属行业参考对照' : '+ 展开所属行业参考对照'}
              </button>
              {!refSectorCode && (
                <div className="br-muted" style={{ fontSize: 11, marginTop: 4 }}>
                  该股未提供所属行业映射
                </div>
              )}
            </>
          )}
        </section>
      )}

      {!layerSector && !layerStock && (
        <section className="br-card">
          <div className="br-card-head">
            <span className="br-card-title">数据说明</span>
          </div>
          <p className="br-muted" style={{ margin: 0, lineHeight: 1.7 }}>
            本报告仅提供净值/仓位数据，未提供持仓或成交明细，可拖动上方主时间轴查看各日市场环境与收益变化。
          </p>
        </section>
      )}

      <section className="br-card">
        <div className="br-card-head">
          <span className="br-card-title">当日事件</span>
          <span className="br-muted" style={{ fontSize: 11 }}>
            {curDate}
          </span>
        </div>
        {todayEvents.length === 0 ? (
          <div className="br-muted br-empty-line">当日无交易/调仓事件</div>
        ) : (
          <div className="br-events">
            {todayEvents.map((e, i) => {
              const color =
                e.side === 'buy'
                  ? UP
                  : e.side === 'sell'
                    ? DOWN
                    : e.side === 'dividend'
                      ? '#d28e05'
                      : '#38bdf8';
              return (
                <div key={i} className="br-event-item" style={{ borderLeftColor: color }}>
                  <span className="br-event-msg">{e.msg}</span>
                  {e.code && (
                    <button
                      type="button"
                      className="br-ev-code"
                      onClick={() => onEventCodeClick?.(e.code!)}
                    >
                      {e.code}
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
