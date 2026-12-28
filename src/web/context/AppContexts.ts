import React, { useContext, useEffect } from 'react';

export interface AppOverlayContextValue {
  overlayCount: number;
  registerOverlay: (delta: number) => void;
}

export const OverlayContext = React.createContext<AppOverlayContextValue>({
  overlayCount: 0,
  registerOverlay: () => {},
});

/** 弹窗/抽屉打开期间向全局 OverlayContext 挂一个计数，关闭或卸载时精确减回。 */
export function useOverlayCounter(open: boolean): void {
  const ctx = useContext(OverlayContext);
  const registerOverlay = ctx.registerOverlay;
  useEffect(() => {
    if (!open) return;
    registerOverlay(1);
    return () => registerOverlay(-1);
  }, [open, registerOverlay]);
}
