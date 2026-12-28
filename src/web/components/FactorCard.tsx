import { Tag } from 'antd';
import type { FactorCardData } from '../state/selectors';

export interface FactorCardProps {
  data: FactorCardData;
  statusNote?: string | null;
}

export function FactorCard({ data, statusNote }: FactorCardProps) {
  return (
    <section className="br-card br-factor-card" data-testid="factor-card">
      <div className="br-card-head">
        <span className="br-card-title">当时选股参考因子</span>
        {statusNote ? <Tag color="orange">{statusNote}</Tag> : null}
      </div>
      <div className="br-factor-target" style={{ color: '#38bdf8', fontWeight: 600, marginBottom: 8 }}>
        {data.title}
      </div>
      {data.pairs.length > 0 ? (
        <div className="br-factor-grid">
          {data.pairs.map((p) => (
            <div className="br-factor-cell" key={p.k}>
              <div className="br-factor-k">{p.k}</div>
              <div className="br-factor-v">{p.v}</div>
            </div>
          ))}
        </div>
      ) : (
        <div className="br-muted">暂无可展示的因子数据</div>
      )}
      {data.isFallback && (
        <div className="br-factor-note">
          未提供策略自报因子，当前为按行情计算的通用技术指标参考值
        </div>
      )}
    </section>
  );
}
