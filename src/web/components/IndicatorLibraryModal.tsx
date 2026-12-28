import React, { useEffect, useMemo, useState } from 'react';
import { Input, Modal } from 'antd';
import { INDICATOR_DEFS } from '../../indicators/registry';
import type { IndicatorId } from '../../indicators/types';
import { useOverlayCounter } from '../context/AppContexts';

export interface IndicatorLibraryModalProps {
  open: boolean;
  isBoard: boolean;
  hasBoardScore: boolean;
  subIds: IndicatorId[];
  onToggle: (id: IndicatorId) => void;
  onClose: () => void;
}

type CatKey = 'all' | 'vol' | 'osc' | 'risk' | 'board';

const BASE_CATS: { key: CatKey; label: string }[] = [
  { key: 'all', label: '全部' },
  { key: 'vol', label: '量能与换手' },
  { key: 'osc', label: '摆动与强弱' },
  { key: 'risk', label: '波动与振幅' },
];

export function IndicatorLibraryModal(props: IndicatorLibraryModalProps): React.JSX.Element {
  const { open, isBoard, hasBoardScore, subIds, onToggle, onClose } = props;
  useOverlayCounter(open);
  const [kw, setKw] = useState('');
  const [cat, setCat] = useState<CatKey>('all');

  useEffect(() => {
    if (open) {
      setKw('');
      setCat('all');
    }
  }, [open]);

  const cats = useMemo(() => {
    if (!isBoard) return BASE_CATS;
    return [...BASE_CATS, { key: 'board' as CatKey, label: '板块自身指标' }];
  }, [isBoard]);

  const items = useMemo(() => {
    const q = kw.trim().toLowerCase();
    return INDICATOR_DEFS.filter((d) => {
      if (d.kind !== 'sub') return false;
      if (d.sectorOnly && !(isBoard && hasBoardScore)) return false;
      if (cat === 'board') {
        if (d.cat !== 'board') return false;
      } else if (cat !== 'all' && d.cat !== cat) {
        return false;
      }
      if (q) {
        const hay = `${d.name} ${d.short} ${d.desc}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [kw, cat, isBoard, hasBoardScore]);

  return (
    <Modal
      open={open}
      title="添加副图技术指标"
      footer={null}
      onCancel={onClose}
      width={780}
      destroyOnHidden
      scrollLock={false}
      transitionName=""
      maskTransitionName=""
    >
      <div data-testid="indicator-lib-modal">
        <Input
          placeholder="搜索指标"
          value={kw}
          onChange={(e) => setKw(e.target.value)}
          allowClear
          style={{ marginBottom: 10 }}
        />
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 12 }}>
          {cats.map((c) => {
            const active = cat === c.key;
            return (
              <button
                key={c.key}
                type="button"
                onClick={() => setCat(c.key)}
                style={{
                  background: active ? '#1a2540' : '#131c2e',
                  color: active ? '#38bdf8' : '#8fa1bd',
                  border: `1px solid ${active ? '#38bdf8' : '#263350'}`,
                  borderRadius: 14,
                  padding: '2px 10px',
                  fontSize: 12,
                  cursor: 'pointer',
                }}
              >
                {c.label}
              </button>
            );
          })}
        </div>
        {items.length === 0 ? (
          <div style={{ color: '#8fa1bd', padding: '18px 0', textAlign: 'center' }}>没有匹配的指标</div>
        ) : (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 8 }}>
            {items.map((d) => {
              const added = subIds.includes(d.id);
              return (
                <div
                  key={d.id}
                  data-testid={'lib-item-' + d.id}
                  onClick={() => onToggle(d.id)}
                  style={{
                    background: added ? '#16243d' : '#131c2e',
                    border: `1px solid ${added ? '#38bdf8' : '#263350'}`,
                    borderRadius: 6,
                    padding: '8px 10px',
                    cursor: 'pointer',
                    minHeight: 88,
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6, marginBottom: 4 }}>
                    <span style={{ color: '#e5ecf6', fontWeight: 600, fontSize: 13 }}>
                      {d.short} {d.name}
                    </span>
                    <span style={{ color: added ? '#38bdf8' : '#8fa1bd', fontSize: 12, whiteSpace: 'nowrap' }}>
                      {added ? '✓ 已添加' : '+ 添加'}
                    </span>
                  </div>
                  <div style={{ color: '#8fa1bd', fontSize: 12, lineHeight: 1.45 }}>{d.desc}</div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </Modal>
  );
}
