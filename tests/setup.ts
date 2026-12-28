// jsdom 组件测试 polyfill；node 环境测试也会执行本 setup，需避免直接访问未定义的 window/Element。
if (typeof window !== 'undefined') {
  window.matchMedia = ((q: string) => ({
    matches: false,
    media: q,
    onchange: null,
    addListener() {},
    removeListener() {},
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent: () => false,
  })) as any;
  window.scrollTo = (() => {}) as any;
}

(globalThis as any).ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

if (typeof Element !== 'undefined') {
  if (!Element.prototype.setPointerCapture) {
    (Element.prototype as any).setPointerCapture = () => {};
  }
  if (!Element.prototype.releasePointerCapture) {
    (Element.prototype as any).releasePointerCapture = () => {};
  }
  if (!Element.prototype.hasPointerCapture) {
    (Element.prototype as any).hasPointerCapture = () => false;
  }
}
