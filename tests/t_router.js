// Test service-worker message routing + fetchImage, with a fake global scope.
const fs = require('fs');
const H = require('./harness.js');
const src = fs.readFileSync('../plugin/background/service-worker.js', 'utf8');

const handlers = [];
const chromeStub = {
  runtime: { onMessage: { addListener: fn => handlers.push(fn) } },
  action: { openPopup: () => Promise.resolve() },
  tabs: { query: () => Promise.resolve([{ id: 42 }]) },
  scripting: { executeScript: () => Promise.resolve([{ result: 'https://mmbiz.qpic.cn/ROUTED' }]) }
};

(async () => {
  // Provide a minimal global environment then eval the whole SW.
  const sandbox = {
    chrome: chromeStub,
    console: { log: () => {}, error: () => {}, warn: () => {} },
    fetch: null, setTimeout, clearTimeout, AbortController, URLSearchParams,
    atob: s => Buffer.from(s, 'base64').toString('binary'),
    btoa: s => Buffer.from(s, 'binary').toString('base64'),
    FormData: class { constructor() { this.e = []; } append(k, v) { this.e.push([k, v]); } },
    Blob: class {}, File: class {}, XMLHttpRequest: class {}
  };
  const vm = require('vm');
  const ctx = vm.createContext(sandbox);
  vm.runInContext(src, ctx);

  H.check('listener registered', handlers.length, 1);
  const listener = handlers[0];

  function call(msg) {
    return new Promise(res => {
      const ret = listener(msg, { tab: { id: 42 } }, r => res(r));
      if (ret !== true) res(undefined);
    });
  }

  // openPopup
  H.check('openPopup responds', await call({ type: 'openPopup' }), { opened: true });

  // uploadImage routes through executeScript
  const up = await call({ type: 'uploadImage', payload: { dataUrl: 'data:image/png;base64,AA==', mimeType: 'image/png' } });
  H.check('uploadImage returns cdnUrl', up && up.cdnUrl, 'https://mmbiz.qpic.cn/ROUTED');

  // uploadImage: executeScript returns nothing
  sandbox.chrome.scripting.executeScript = () => Promise.resolve([]);
  const up2 = await call({ type: 'uploadImage', payload: { dataUrl: 'data:image/png;base64,AA==', mimeType: 'image/png' } });
  H.check('no result -> cdnUrl null', up2 && up2.cdnUrl, null);

  // uploadImage: executeScript throws
  sandbox.chrome.scripting.executeScript = () => Promise.reject(new Error('no tab'));
  const up3 = await call({ type: 'uploadImage', payload: { dataUrl: 'x', mimeType: 'image/png' } });
  H.check('throw -> cdnUrl null', up3 && up3.cdnUrl, null);

  // uploadImage: tabId lookup fallback
  sandbox.chrome.scripting.executeScript = () => Promise.resolve([{ result: 'FROM_QUERY' }]);
  const up4 = await call({ type: 'uploadImage', payload: { dataUrl: 'x', mimeType: 'image/png' } });
  H.check('tab query fallback', up4 && up4.cdnUrl, 'FROM_QUERY');

  // fetchImage success
  const b64 = Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString('base64');
  sandbox.fetch = () => Promise.resolve({ ok: true, headers: { get: () => 'image/png' }, arrayBuffer: () => Promise.resolve(Buffer.from([0x89, 0x50, 0x4e, 0x47])) });
  const fi = await call({ type: 'fetchImage', url: 'https://example.com/a.png' });
  H.check('fetchImage success', fi && fi.success, true);
  H.check('fetchImage dataUrl', fi && fi.dataUrl, 'data:image/png;base64,' + b64);
  H.check('fetchImage mimeType', fi && fi.mimeType, 'image/png');
  H.check('fetchImage size', fi && fi.size, 4);

  // fetchImage http error
  sandbox.fetch = () => Promise.resolve({ ok: false, status: 404, headers: { get: () => '' }, arrayBuffer: () => Promise.resolve(new ArrayBuffer(0)) });
  const fe = await call({ type: 'fetchImage', url: 'https://example.com/missing.png' });
  H.check('404 -> success false', fe && fe.success, false);
  H.check('404 message', fe && fe.error, 'HTTP 404');

  // fetchImage network throw
  sandbox.fetch = () => Promise.reject(new Error('boom'));
  const fn = await call({ type: 'fetchImage', url: 'https://example.com/x.png' });
  H.check('network fail', fn && fn.success, false);
  H.check('network fail msg', fn && fn.error, 'boom');

  // unknown message -> undefined response, return value not true
  let unknownRet = 'unset';
  unknownRet = listener({ type: 'nope' }, {}, () => {});
  H.check('unknown message returns falsy', unknownRet, undefined);

  H.summary();
})().catch(e => { console.error('THREW', e); process.exit(1); });
