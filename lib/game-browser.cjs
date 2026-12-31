'use strict';
// Test-only. Playwright serialises this function into each document and frame.
function simulatePointerLock() {
  const proto = Element.prototype;
  let owner = null;
  const define = (obj, key, descriptor) =>
    Object.defineProperty(obj, key, { ...descriptor, configurable: false });
  const fixed = (obj, key, value) => define(obj, key, { value, writable: false });
  function change(next) {
    if (next === owner) return;
    owner = next;
    setTimeout(() => document.dispatchEvent(new Event('pointerlockchange')), 0);
  }
  function request() {
    if (this.ownerDocument !== document || !this.isConnected)
      return Promise.reject(new DOMException('Detached element', 'InvalidStateError'));
    change(this);
    return Promise.resolve();
  }
  const release = () => change(null);
  const noop = () => {};
  try {
    for (const name of ['requestPointerLock','webkitRequestPointerLock','mozRequestPointerLock','msRequestPointerLock']) {
      fixed(proto, name, request);
      for (const type of [HTMLElement, HTMLCanvasElement, SVGElement]) {
        if (Object.hasOwn(type.prototype, name)) fixed(type.prototype, name, request);
      }
    }
    for (const name of ['pointerLockElement','webkitPointerLockElement','mozPointerLockElement','msPointerLockElement'])
      define(Document.prototype, name, { get: () => owner });
    for (const name of ['exitPointerLock','webkitExitPointerLock','mozExitPointerLock','msExitPointerLock'])
      fixed(Document.prototype, name, release);
    for (const name of ['requestFullscreen','webkitRequestFullscreen','webkitRequestFullScreen','mozRequestFullScreen'])
      fixed(proto, name, () => Promise.resolve());
    fixed(window, 'focus', noop);
    window.addEventListener('keydown', e => {
      if (owner && e.key === 'Escape') release();
    }, true);
    window.addEventListener('blur', release);
    window.addEventListener('pagehide', release);
    document.addEventListener('visibilitychange', () => { if (document.hidden) release(); });
    if (proto.requestPointerLock !== request || document.exitPointerLock !== release || document.pointerLockElement !== null)
      throw Error('Pointer simulation unavailable');
    fixed(window, '__MH_NO_NATIVE_POINTER__', true);
  } catch (error) {
    window.stop();
    window.__abortGameTest?.();
    throw error;
  }
}

async function protect(browser) {
  const create = browser.newContext.bind(browser);
  browser.newContext = async options => {
    const context = await create(options);
    try {
      await context.exposeBinding('__abortGameTest', () => context.close());
      await context.addInitScript(simulatePointerLock);
      return context;
    } catch (error) {
      await context.close();
      throw error;
    }
  };
  browser.newPage = async options => {
    const context = await browser.newContext(options);
    try {
      const page = await context.newPage();
      page.once('close', () => context.close().catch(() => {}));
      return page;
    } catch (error) {
      await context.close();
      throw error;
    }
  };
  return browser;
}

async function launch(engine, options = {}) {
  if (options.devtools || options.args?.some(arg => /^--(user-data-dir|start-fullscreen|kiosk|app)(=|$)/.test(arg)))
    throw Error('Unsafe game test launch options');
  return protect(await engine.launch({ ...options, headless: true, devtools: false }));
}
module.exports = { launch, protect, simulatePointerLock };
