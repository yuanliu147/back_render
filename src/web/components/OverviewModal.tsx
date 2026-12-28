import { useMemo } from 'react';
import { Modal, Table } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import type { DailyRow, Manifest, PlanMeta } from '../../shared/types';
import { useOverlayCounter } from '../context/AppContexts';

export interface OverviewModalProps {
  open: boolean;
  manifest: Manifest;
  activePlanId: string | null;
  daily: DailyRow[];
  hs300Close?: (number | null)[];
  onClose: () => void;
  onSelectPlan?: (planId: string) => void;
}

interface AnnualRow {
  key: string;
  year: string;
  ret: string;
  endEquity: string;
}

export function OverviewModal(props: OverviewModalProps) {
  const { open, manifest, activePlanId, daily, hs300Close, onClose, onSelectPlan } = props;
  useOverlayCounter(open);

  const metricLabels = useMemo(() => {
    const labels: string[] = [];
    for (const p of manifest.plans) {
      for (const m of p.metrics ?? []) {
        if (!labels.includes(m.label)) labels.push(m.label);
      }
    }
    return labels;
  }, [manifest.plans]);

  const columns = useMemo<ColumnsType<PlanMeta>>(() => {
    const cols: ColumnsType<PlanMeta> = [
      {
        title: '方案',
        key: 'label',
        render: (_, p) => (
          <span>
            {p.label}
            {p.id === activePlanId ? <span className="br-muted">（当前）</span> : null}
          </span>
        ),
      },
    ];
    if (metricLabels.length === 0) {
      cols.push({
        title: '说明',
        key: 'note',
        render: (_, p) => p.notes?.join('；') || p.label,
      });
    } else {
      for (const label of metricLabels) {
        cols.push({
          title: label,
          key: label,
          render: (_, p) => p.metrics?.find((m) => m.label === label)?.value ?? '--',
        });
      }
    }
    return cols;
  }, [metricLabels, activePlanId]);

  const annualRows = useMemo<AnnualRow[]>(() => {
    const byYear = new Map<string, DailyRow[]>();
    for (const d of daily) {
      const y = d.date.slice(0, 4);
      const list = byYear.get(y);
      if (list) list.push(d);
      else byYear.set(y, [d]);
    }
    const out: AnnualRow[] = [];
    let prevYearEnd: number | null = null;
    for (const [year, rows] of Array.from(byYear.entries()).sort((a, b) => a[0].localeCompare(b[0]))) {
      const valid = rows.filter(
        (r): r is DailyRow & { equity: number } => typeof r.equity === 'number' && Number.isFinite(r.equity),
      );
      if (valid.length === 0) {
        out.push({ key: year, year, ret: '--', endEquity: '--' });
        continue;
      }
      const firstValue = valid[0].equity;
      const lastValue = valid[valid.length - 1].equity;
      const base = prevYearEnd ?? firstValue;
      const ret = base > 0 ? (lastValue / base - 1) * 100 : null;
      out.push({
        key: year,
        year,
        ret: ret == null ? '--' : `${ret >= 0 ? '+' : ''}${ret.toFixed(2)}%`,
        endEquity: lastValue.toLocaleString('zh-CN', { maximumFractionDigits: 0 }),
      });
      prevYearEnd = lastValue;
    }
    return out;
  }, [daily]);

  const chartPoints = useMemo(() => {
    if (daily.length < 2) return { nav: '', hs: '' };
    const base = manifest.initCash > 0
      ? manifest.initCash
      : (daily.find((d) => typeof d.equity === 'number' && Number.isFinite(d.equity) && d.equity > 0)?.equity ?? 1);
    const navs = daily.map((d) =>
      typeof d.equity === 'number' && Number.isFinite(d.equity) && base ? d.equity / base : null,
    );
    const all = [...navs, ...(hs300Close ?? [])].filter(
      (v): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0,
    );
    let lo = Math.min(...all);
    let hi = Math.max(...all);
    if (hi - lo < 1e-6) {
      hi += 0.01;
      lo -= 0.01;
    }
    const toPoly = (vals: (number | null)[]) =>
      vals
        .map((v, i) => {
          if (v == null) return '';
          const x = (i / Math.max(1, vals.length - 1)) * 880 + 10;
          const y = 160 - ((v - lo) / (hi - lo)) * 140;
          return `${x.toFixed(1)},${y.toFixed(1)}`;
        })
        .filter(Boolean)
        .join(' ');
    return {
      nav: toPoly(navs),
      hs: hs300Close && hs300Close.length === daily.length ? toPoly(hs300Close) : '',
    };
  }, [daily, hs300Close, manifest.initCash]);

  const activePlan = manifest.plans.find((p) => p.id === activePlanId);

  return (
    <Modal open={open} title="收益总览" onCancel={onClose} footer={null} width={1000}>
      <div data-testid="overview-modal">
        <h4 style={{ margin: '4px 0 8px', color: '#e5ecf6' }}>方案对比</h4>
        <p className="br-muted" style={{ marginTop: 0 }}>
          数据截止日（盲测硬截止 dataEndDate）：<strong>{manifest.dataEndDate}</strong>
          ；下方展示全部方案横向指标、当前方案净值曲线与分年度收益。点击方案行可切换方案。
        </p>
        <Table<PlanMeta>
          size="small"
          rowKey="id"
          columns={columns}
          dataSource={manifest.plans}
          pagination={false}
          onRow={(record) => ({
            onClick: () => {
              onSelectPlan?.(record.id);
              onClose();
            },
          })}
        />

        <h4 style={{ margin: '16px 0 8px', color: '#e5ecf6' }}>
          当前方案净值走势{activePlan ? `（${activePlan.label}）` : ''}
        </h4>
        {daily.length >= 2 ? (
          <div style={{ background: '#0b1220', border: '1px solid #263350', borderRadius: 6, padding: 8 }}>
            <svg viewBox="0 0 900 180" style={{ width: '100%', height: 180, display: 'block' }}>
              {chartPoints.hs && (
                <polyline points={chartPoints.hs} fill="none" stroke="#8fa1bd" strokeWidth={1.5} />
              )}
              {chartPoints.nav && (
                <polyline points={chartPoints.nav} fill="none" stroke="#38bdf8" strokeWidth={2} />
              )}
            </svg>
            <div className="br-muted" style={{ fontSize: 12 }}>
              蓝线：策略净值（equity / 初始资金）；灰线：沪深300（如有）。全段起止：{manifest.startDate} ~{' '}
              {manifest.endDate}。
            </div>
          </div>
        ) : (
          <p className="br-muted">暂无可绘制的净值序列</p>
        )}

        <h4 style={{ margin: '16px 0 8px', color: '#e5ecf6' }}>分年度收益</h4>
        <p className="br-muted" style={{ marginTop: 0 }}>
          首年以当年首个有效净值为基准，其余年份以上一年最后一个有效净值为基准。
        </p>
        <Table<AnnualRow>
          size="small"
          rowKey="key"
          dataSource={annualRows}
          pagination={false}
          columns={[
            { title: '年份', dataIndex: 'year', key: 'year' },
            { title: '年度收益（上年末基准）', dataIndex: 'ret', key: 'ret' },
            { title: '年末权益（元）', dataIndex: 'endEquity', key: 'endEquity' },
          ]}
        />

        {manifest.notes && manifest.notes.length > 0 && (
          <>
            <h4 style={{ margin: '16px 0 8px', color: '#e5ecf6' }}>全局说明与口径备注</h4>
            <ul style={{ margin: 0, paddingLeft: 20, color: '#c7d3e8' }}>
              {manifest.notes.map((n, i) => (
                <li key={i}>{n}</li>
              ))}
            </ul>
          </>
        )}
        {activePlan?.notes && activePlan.notes.length > 0 && (
          <ul style={{ margin: '8px 0 0', paddingLeft: 20, color: '#8fa1bd' }}>
            {activePlan.notes.map((n, i) => (
              <li key={i}>
                {activePlan.label}：{n}
              </li>
            ))}
          </ul>
        )}
      </div>
    </Modal>
  );
}
