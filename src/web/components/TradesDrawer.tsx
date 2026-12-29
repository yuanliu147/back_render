import { useState } from 'react';
import { Button, Drawer, Input, Select, Table } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import type { ReplayEvent, Trade } from '../../shared/types';
import { useOverlayCounter } from '../context/AppContexts';

export interface TradeJumpInfo {
  kind: 'buy' | 'sell' | 'event';
  date: string;
  code?: string;
  sectorCode?: string;
  trade?: Trade;
}

export interface TradesDrawerProps {
  open: boolean;
  trades: Trade[];
  events?: ReplayEvent[];
  onClose: () => void;
  onJumpToTrade?: (date: string, code?: string, sectorCode?: string) => void;
  onJumpTradeDetail?: (info: TradeJumpInfo) => void;
}

const UP = '#f04b5f';
const DOWN = '#16b876';

type TradeRow = Trade & { key: string };
type EventRow = { key: string; date: string; side: string; code: string; msg: string };

export function TradesDrawer({
  open,
  trades,
  events = [],
  onClose,
  onJumpToTrade = () => {},
  onJumpTradeDetail,
}: TradesDrawerProps) {
  useOverlayCounter(open);
  const [search, setSearch] = useState('');
  const [year, setYear] = useState('');
  const [exitReason, setExitReason] = useState('');
  const [pnlDirection, setPnlDirection] = useState('');

  const emit = (info: TradeJumpInfo, d: string, c?: string, s?: string) => {
    if (onJumpTradeDetail) onJumpTradeDetail(info);
    else onJumpToTrade(d, c, s);
  };

  const columns: ColumnsType<TradeRow> = [
    { title: '代码', dataIndex: 'code', key: 'code', width: 90 },
    { title: '名称', dataIndex: 'name', key: 'name', render: (v?: string) => v || '--' },
    { title: '买入日', dataIndex: 'buyDate', key: 'buyDate', width: 105 },
    {
      title: '卖出日',
      dataIndex: 'sellDate',
      key: 'sellDate',
      width: 105,
      render: (v?: string | null) => v ?? '持有中',
    },
    {
      title: '买价',
      dataIndex: 'buyPrice',
      key: 'buyPrice',
      render: (v?: number | null) => (v != null ? v.toFixed(2) : '--'),
    },
    {
      title: '卖价',
      dataIndex: 'sellPrice',
      key: 'sellPrice',
      render: (v?: number | null) => (v != null ? v.toFixed(2) : '--'),
    },
    {
      title: '净盈亏',
      dataIndex: 'pnlNet',
      key: 'pnlNet',
      render: (v?: number | null) =>
        v != null ? (
          <span style={{ color: v >= 0 ? UP : DOWN }}>
            {v >= 0 ? '+' : ''}
            {v.toFixed(0)}
          </span>
        ) : (
          '--'
        ),
    },
    {
      title: '原因',
      dataIndex: 'exitReason',
      key: 'exitReason',
      render: (v?: string | null) => v ?? '--',
    },
    {
      title: '操作',
      key: 'op',
      width: 170,
      render: (_, t) => (
        <div style={{ display: 'flex', gap: 6 }}>
          <Button
            size="small"
            onClick={() =>
              emit(
                { kind: 'buy', date: t.buyDate, code: t.code, sectorCode: t.sectorCode, trade: t },
                t.buyDate,
                t.code,
                t.sectorCode,
              )
            }
          >
            看买点
          </Button>
          <Button
            size="small"
            disabled={!t.sellDate}
            title={t.sellDate ? undefined : '尚未平仓'}
            onClick={() => {
              if (t.sellDate)
                emit(
                  { kind: 'sell', date: t.sellDate, code: t.code, sectorCode: t.sectorCode, trade: t },
                  t.sellDate,
                  t.code,
                  t.sectorCode,
                );
            }}
          >
            看卖点
          </Button>
        </div>
      ),
    },
  ];

  const allRows = trades.map((t, i) => ({
    ...t,
    key: t.id ?? `${t.code}-${t.buyDate}-${i}`,
  }));
  const needle = search.trim().toLowerCase();
  const rows = allRows.filter((t) => {
    if (needle) {
      const haystack = [t.code, t.name, t.sectorCode, t.sectorName]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      if (!haystack.includes(needle)) return false;
    }
    if (year && t.buyDate.slice(0, 4) !== year && t.sellDate?.slice(0, 4) !== year) return false;
    if (exitReason && t.exitReason !== exitReason) return false;
    if (pnlDirection === 'profit' && !(t.pnlNet != null && t.pnlNet > 0)) return false;
    if (pnlDirection === 'loss' && !(t.pnlNet != null && t.pnlNet < 0)) return false;
    if (pnlDirection === 'holding' && t.sellDate != null) return false;
    return true;
  });

  const years = Array.from(
    new Set(
      trades
        .flatMap((t) => [t.buyDate.slice(0, 4), t.sellDate?.slice(0, 4) ?? ''])
        .filter(Boolean),
    ),
  ).sort((a, b) => b.localeCompare(a));
  const reasons = Array.from(
    new Set(trades.map((t) => t.exitReason).filter((v): v is string => typeof v === 'string' && v.length > 0)),
  ).sort();

  const eventRows: EventRow[] = events
    .filter((e) => e.side === 'buy' || e.side === 'sell' || e.type === 'buy' || e.type === 'sell')
    .map((e, i) => ({
      key: `${e.date}-${e.side ?? e.type}-${e.code ?? ''}-${i}`,
      date: e.date,
      side: e.side === 'buy' || e.side === 'sell' ? e.side : String(e.type),
      code: e.code ?? '',
      msg: e.msg,
    }));
  const eventColumns: ColumnsType<EventRow> = [
    { title: '日期', dataIndex: 'date', key: 'date', width: 110 },
    { title: '方向', dataIndex: 'side', key: 'side', width: 70, render: (v: string) => (v === 'buy' ? '买入' : '卖出') },
    { title: '代码', dataIndex: 'code', key: 'code', width: 100, render: (v: string) => v || '--' },
    { title: '说明', dataIndex: 'msg', key: 'msg' },
    {
      title: '操作',
      key: 'op',
      width: 110,
      render: (_, row) => (
        <Button
          size="small"
          onClick={() =>
            emit(
              { kind: 'event', date: row.date, code: row.code || undefined },
              row.date,
              row.code || undefined,
            )
          }
        >
          跳转当日
        </Button>
      ),
    },
  ];

  return (
    <Drawer open={open} title="成交明细" onClose={onClose} size={1080}>
      <div data-testid="trades-drawer">
        <p className="br-muted" style={{ marginTop: 0 }}>
          共 {trades.length} 笔成交。点击「看买点」「看卖点」关闭抽屉并跳转到对应回放日期、聚焦该标的 K 线；未平仓交易不显示卖点。
        </p>
        {trades.length > 0 && (
          <div data-testid="trades-filter" style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 12 }}>
            <Input
              allowClear
              placeholder="搜索代码/名称/板块"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              style={{ width: 210 }}
            />
            <Select
              data-testid="trades-filter-year"
              value={year}
              onChange={setYear}
              options={[{ value: '', label: '全部年份' }, ...years.map((y) => ({ value: y, label: y }))]}
              style={{ width: 125 }}
            />
            <Select
              data-testid="trades-filter-reason"
              value={exitReason}
              onChange={setExitReason}
              options={[{ value: '', label: '全部原因' }, ...reasons.map((r) => ({ value: r, label: r }))]}
              style={{ width: 150 }}
            />
            <Select
              data-testid="trades-filter-pnl"
              value={pnlDirection}
              onChange={setPnlDirection}
              options={[
                { value: '', label: '全部' },
                { value: 'profit', label: '盈利' },
                { value: 'loss', label: '亏损' },
                { value: 'holding', label: '持有中' },
              ]}
              style={{ width: 110 }}
            />
          </div>
        )}
        {trades.length === 0 && eventRows.length > 0 ? (
          <Table<EventRow>
            size="small"
            rowKey="key"
            columns={eventColumns}
            dataSource={eventRows}
            pagination={false}
          />
        ) : (
          <Table<TradeRow>
            size="small"
            rowKey="key"
            columns={columns}
            dataSource={rows}
            pagination={{ pageSize: 20, showSizeChanger: false }}
            locale={{ emptyText: '暂无成交明细' }}
          />
        )}
      </div>
    </Drawer>
  );
}
