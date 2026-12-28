import React, { useLayoutEffect, useState } from 'react';
import { InputNumber, Modal } from 'antd';
import type { ParamDef } from '../../indicators/types';
import { useOverlayCounter } from '../context/AppContexts';

export interface ParamModalProps {
  open: boolean;
  title: string;
  paramsDef: ParamDef[];
  values: Record<string, number>;
  onOk: (vals: Record<string, number>) => void;
  onCancel: () => void;
}

function initialLocal(paramsDef: ParamDef[], values: Record<string, number>): Record<string, number | null> {
  const out: Record<string, number | null> = {};
  for (const p of paramsDef) {
    const v = values[p.k];
    out[p.k] = typeof v === 'number' && Number.isFinite(v) ? v : p.def;
  }
  return out;
}

export function ParamModal(props: ParamModalProps): React.JSX.Element {
  const { open, title, paramsDef, values, onOk, onCancel } = props;
  useOverlayCounter(open);
  const [local, setLocal] = useState<Record<string, number | null>>(() => initialLocal(paramsDef, values));

  useLayoutEffect(() => {
    if (open) setLocal(initialLocal(paramsDef, values));
    // 仅在打开瞬间或切换指标时重置草稿，避免父组件重渲染覆盖正在输入的值。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, title, paramsDef]);

  const commitValue = (p: ParamDef, raw: number | null | undefined): number => {
    let v = raw != null && Number.isFinite(raw) ? raw : values[p.k] ?? p.def;
    if (p.step != null && p.step > 0 && p.step % 1 !== 0) {
      v = Math.round(v / p.step) * p.step;
      v = Number(v.toFixed(6));
    } else {
      v = Math.round(v);
    }
    if (p.min != null && v < p.min) v = p.min;
    return v;
  };

  const handleOk = () => {
    const out: Record<string, number> = { ...values };
    for (const p of paramsDef) out[p.k] = commitValue(p, local[p.k]);
    onOk(out);
  };

  return (
    <Modal
      open={open}
      title={title}
      okText="确定"
      cancelText="取消"
      onOk={handleOk}
      onCancel={onCancel}
      width={420}
      destroyOnHidden
      scrollLock={false}
      transitionName=""
      maskTransitionName=""
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10, paddingTop: 4 }}>
        {paramsDef.map((p) => (
          <div key={p.k} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
            <span style={{ color: '#e5ecf6', fontSize: 13 }}>{p.label}</span>
            <InputNumber
              style={{ width: 180 }}
              min={p.min}
              step={p.step}
              value={local[p.k]}
              onChange={(v) => {
                const num = typeof v === 'number' ? v : v != null && v !== '' ? Number(v) : null;
                setLocal((prev) => ({ ...prev, [p.k]: num != null && Number.isFinite(num) ? num : null }));
              }}
            />
          </div>
        ))}
      </div>
    </Modal>
  );
}
