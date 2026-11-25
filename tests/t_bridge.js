const H = require('./harness.js');
const w = H.makeDom();
H.load(w, '../plugin/content/content.js');
const doc = w.document;
const ta = doc.getElementById('mpi-html-input');
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  // ── storage.onChanged bridge (Skill / popup path) ──
  w.__storageListeners.forEach(fn => fn(
    { mp_injector_pending: { newValue: { html: '<p class="q">from storage</p><style>.q{color:red}</style>' } } },
    'local'
  ));
  await sleep(600);
  H.check('storage bridge fills textarea', ta.value.indexOf('from storage') >= 0, true);
  const st = w.__mpInjector.getState();
  H.checkContains('storage bridge processed', st.processedHtml, 'color: red');

  // ── popup injectHtml message bridge ──
  // content.js registers chrome.runtime.onMessage listener; capture it
  const handlers = [];
  w.chrome.runtime.onMessage.addListener = fn => handlers.push(fn);
  // re-load to re-register with our capture
  const w2 = H.makeDom();
  const handlers2 = [];
  w2.chrome.runtime.onMessage.addListener = fn => handlers2.push(fn);
  H.load(w2, '../plugin/content/content.js');
  H.check('onMessage listener registered', handlers2.length >= 1, true);
  let resp = null;
  const ret = handlers2[0]({ action: 'injectHtml', html: '<p>from popup</p>' }, {}, r => { resp = r; });
  await sleep(500);
  H.check('injectHtml response success', resp && resp.success, true);
  H.check('popup bridge filled textarea', w2.document.getElementById('mpi-html-input').value, '<p>from popup</p>');
  H.checkContains('popup html processed', w2.__mpInjector.getState().processedHtml, 'from popup');

  // ── postMessage bridge (page context) ──
  w2.window.postMessage({ type: 'mp-injector-html', html: '<p>from postMessage</p>' }, '*');
  await sleep(500);
  H.check('postMessage bridge filled textarea', w2.document.getElementById('mpi-html-input').value, '<p>from postMessage</p>');

  // ── double-injection guard ──
  const before = w2.document.querySelectorAll('#mp-injector-root').length;
  H.load(w2, '../plugin/content/content.js');
  const after = w2.document.querySelectorAll('#mp-injector-root').length;
  H.check('no double injection', before === after && after === 1, true);

  // ── Ctrl+Enter shortcut ──
  const w3 = H.makeDom();
  H.load(w3, '../plugin/content/content.js');
  const ta3 = w3.document.getElementById('mpi-html-input');
  ta3.value = '<p>kbd</p>';
  ta3.dispatchEvent(new w3.Event('input', { bubbles: true }));
  await sleep(500);
  const ev = new w3.KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true, cancelable: true });
  ta3.dispatchEvent(ev);
  await sleep(150);
  H.checkContains('ctrl+enter injected', w3.__pm.innerHTML, 'kbd');
  H.check('ctrl+enter default prevented', ev.defaultPrevented, true);

  // ── 面板开关 ──
  // 面板现在是工具条按钮下方的浮层：工具条按钮负责展开/收起，
  // 面板标题栏上的 × 负责关闭。两者都改同一个 state.ui.open。
  const sb = w3.document.getElementById('mp-injector-sidebar');
  const root3 = w3.document.getElementById('mp-injector-root');
  H.check('panel open initially', root3.getAttribute('data-open'), 'true');
  w3.document.getElementById('mpi-collapse-btn').click();
  H.check('closed after clicking ×', root3.getAttribute('data-open'), 'false');
  w3.document.getElementById('mpi-toggle-btn').click();
  H.check('reopened by toolbar button', root3.getAttribute('data-open'), 'true');
  H.check('close button label is ×', w3.document.getElementById('mpi-collapse-btn').textContent, '×');
  w3.document.getElementById('mpi-collapse-btn').click();
  H.check('expanded again', sb.classList.contains('collapsed'), false);

  H.summary();
})().catch(e => { console.error('THREW', e); process.exit(1); });
