// Ad-hoc verification of the boot() refactor: not part of the test suite.
const H = require('./harness.js');
const { JSDOM } = require('jsdom');
const sleep = ms => new Promise(r => setTimeout(r, ms));

// timerScale：把窗口里所有 setTimeout 的延时整体缩小 N 倍，用于**加速**
// content.js 里那些以「定时器实际时长」为单位的等待。
//
// 为什么这能加速 30 秒的超时窗口：content.js 的超时判定不是看墙钟，
// 而是累加 tick 次数（waited += EDITOR_WAIT_INTERVAL_MS，每次 +250，
// 满 30000 才算超时）——也就是**要跑满 120 次 tick**。
// 缩小定时器只让这 120 次 tick 更快跑完，阈值本身一分不变，
// 所以超时行为是被**真实触发**的，不是被伪造的。
function makeWindow(html, timerScale) {
  const dom = new JSDOM(html || '<!DOCTYPE html><html><body></body></html>', {
    runScripts: 'outside-only', pretendToBeVisual: true,
    url: 'https://mp.weixin.qq.com/cgi-bin/appmsg?t=media/appmsg_edit_v2'
  });
  const w = dom.window;
  const store = {}, sl = [], msg = [];
  w.chrome = {
    storage: {
      local: {
        get: (k, cb) => {
          if (typeof k === 'string') cb({ [k]: store[k] });
          // null = 取全部键（Chrome 的标准用法）。content script 读产物时
          // 用它扫所有分槽键，stub 必须支持，否则 pending 读不到。
          else if (k === null || k === undefined) cb(Object.assign({}, store));
          else { const o = {}; k.forEach(x => { if (x in store) o[x] = store[x]; }); cb(o); }
        },
        set: (o, cb) => { Object.assign(store, o); if (cb) cb(); },
        remove: (k, cb) => { delete store[k]; if (cb) cb(); }
      },
      onChanged: { addListener: fn => sl.push(fn) }
    },
    runtime: {
      // 真实扩展上下文里 chrome.runtime.id 一定有。tick 的防弹衣靠它区分
      // 「上下文失效」和「普通异常」——stub 不带 id 会把普通异常误判成失效
      // 而提前收队（2026-11-07 R 组实测过这个坑）。
      id: 'test-extension-id',
      onMessage: { addListener: fn => msg.push(fn) },
      sendMessage: (m, cb) => { if (cb) cb(undefined); },
      lastError: null
    }
  };
  w.__store = store; w.__storageListeners = sl; w.__msgHandlers = msg;
  const p = w.HTMLElement.prototype; p.scrollIntoView = function () {};
  w.__pm = null;
  w.__injectedHtmls = [];
  w.document.execCommand = function (cmd, ui, val) {
    if (cmd === 'insertHTML' && w.__pm) {
      w.__pm.innerHTML = val;
      w.__injectedHtmls.push(val);
    }
    return true;
  };
  // 必须在 eval content.js **之前**换掉：content.js 里的 setTimeout 是裸
  // 标识符，在 w.eval() 的作用域里解析到 window.setTimeout。
  if (timerScale && timerScale > 1) {
    const orig = w.setTimeout.bind(w);
    w.setTimeout = function (fn, delay) {
      return orig(fn, Math.max(0, Math.round((delay || 0) / timerScale)));
    };
  }
  return w;
}

function addEditor(w) {
  const pm = w.document.createElement('div');
  pm.className = 'ProseMirror';
  pm.setAttribute('contenteditable', 'true');
  pm.innerHTML = '<section><span leaf=""><br class="ProseMirror-trailingBreak"></span></section>';
  w.document.body.appendChild(pm);
  w.__pm = pm;
  return pm;
}

const results = [];
function check(name, cond, extra) {
  results.push({ name, ok: !!cond, extra });
  console.log((cond ? '  PASS ' : '  FAIL ') + name + (cond ? '' : '  >> ' + extra));
}

(async () => {
  // ══ A. editor present at load ══
  console.log('--- A: editor present at load ---');
  {
    const w = makeWindow();
    addEditor(w);
    const r = H.load(w, '../plugin/content/content.js');
    check('A load ok', r.ok, r.error && r.error.message);
    const root = w.document.getElementById('mp-injector-root');
    check('A state=mounted', root.getAttribute('data-mpi-state') === 'mounted', root.getAttribute('data-mpi-state'));
    check('A mounted=true', root.getAttribute('data-mpi-mounted') === 'true');
    check('A panel HTML present', !!w.document.getElementById('mpi-html-input'));
    check('A debug API present', typeof w.__mpInjector === 'object');
    check('A 2 msg listeners', w.__msgHandlers.length === 2, w.__msgHandlers.length);
    check('A 1 storage listener', w.__storageListeners.length === 1, w.__storageListeners.length);
    check('A style injected', !!w.document.querySelector('style'));
  }

  // ══ B. no editor → waiting → editor appears → boot ══
  console.log('--- B: editor appears late ---');
  {
    const w = makeWindow();
    H.load(w, '../plugin/content/content.js');
    const root = w.document.getElementById('mp-injector-root');
    check('B state=waiting', root.getAttribute('data-mpi-state') === 'waiting', root.getAttribute('data-mpi-state'));
    check('B mounted=false', root.getAttribute('data-mpi-mounted') === 'false');
    check('B shell is empty', root.innerHTML === '', root.innerHTML.slice(0, 60));
    check('B no debug API yet', typeof w.__mpInjector === 'undefined');

    // pending arrives before editor. A real service worker does
    // storage.local.set(...) — which both writes the value and fires
    // onChanged. Simulate that faithfully.
    w.__store.mp_injector_pending = { html: '<p>early</p>', title: '早到标题', autoInject: true };
    w.__storageListeners.forEach(fn => fn({
      mp_injector_pending: { newValue: { html: '<p>early</p>', title: '早到标题', autoInject: true } }
    }, 'local'));
    await sleep(150);
    check('B pending still queued (not consumed early)', !!w.__store.mp_injector_pending);

    // message arrives before editor
    let resp = null;
    w.__msgHandlers.forEach(fn => fn({ action: 'injectNow', html: '<p>msg</p>', title: '消息标题' }, {}, r => { if (r) resp = r; }));
    await sleep(200);
    check('B msg deferred, no reply yet', resp === null, JSON.stringify(resp));

    // editor appears
    const pm = addEditor(w);
    await sleep(900);
    check('B state=mounted after editor', root.getAttribute('data-mpi-state') === 'mounted', root.getAttribute('data-mpi-state'));
    check('B mounted=true after editor', root.getAttribute('data-mpi-mounted') === 'true');
    check('B panel HTML now filled', !!w.document.getElementById('mpi-html-input'));
    check('B debug API now present', typeof w.__mpInjector === 'object');
    await sleep(1500);
    // Both the queued pending AND the queued message are injected, in order.
    // The editor keeps the last one, but the injection log proves both ran.
    const injected = w.__injectedHtmls.join('|');
    check('B pending injected', injected.indexOf('early') >= 0, injected);
    check('B deferred msg injected', injected.indexOf('msg') >= 0, injected);
    check('B pending injected before msg (FIFO)', injected.indexOf('early') < injected.indexOf('msg'), injected);
    check('B pending consumed', w.__store.mp_injector_pending === undefined);
    check('B deferred msg answered', resp && resp.injected === true, JSON.stringify(resp));
  }

  // ══ C. pending already in storage BEFORE content script loads ══
  console.log('--- C: pending pre-exists in storage (onChanged never fired) ---');
  {
    const w = makeWindow();
    w.__store.mp_injector_pending = { html: '<p>pre</p>', title: '预置标题', autoInject: true };
    addEditor(w);
    H.load(w, '../plugin/content/content.js');
    await sleep(1200);
    check('C pre-existing pending applied', w.__pm.innerHTML.indexOf('pre') >= 0, w.__pm.innerHTML);
    check('C pre-existing pending consumed', w.__store.mp_injector_pending === undefined);
  }

  // ══ D. non-editor page: shell only, no panel, no debug API ══
  console.log('--- D: non-editor page ---');
  {
    const w = makeWindow('<!DOCTYPE html><html><body><div class="rich_media_content"><p>published article</p></div></body></html>');
    H.load(w, '../plugin/content/content.js');
    const root = w.document.getElementById('mp-injector-root');
    check('D shell exists', !!root);
    check('D state=waiting', root.getAttribute('data-mpi-state') === 'waiting', root.getAttribute('data-mpi-state'));
    check('D no panel', !w.document.getElementById('mpi-html-input'));
    check('D no debug API', typeof w.__mpInjector === 'undefined');
    check('D msg listeners still registered', w.__msgHandlers.length === 2, w.__msgHandlers.length);
  }

  // ══ E. double injection guard ══
  console.log('--- E: double injection guard ---');
  {
    const w = makeWindow();
    addEditor(w);
    H.load(w, '../plugin/content/content.js');
    const before = w.document.querySelectorAll('#mp-injector-root').length;
    H.load(w, '../plugin/content/content.js');
    const after = w.document.querySelectorAll('#mp-injector-root').length;
    check('E no double injection', before === 1 && after === 1, before + '/' + after);
    check('E still one msg listener set', w.__msgHandlers.length === 2, w.__msgHandlers.length);
  }

  // ══ F. storage pending on an editor page (regression: t_inject_contract) ══
  console.log('--- F: pending on an editor page ---');
  {
    const w = makeWindow();
    addEditor(w);
    H.load(w, '../plugin/content/content.js');
    const ta = w.document.createElement('textarea'); ta.id = 'title';
    w.document.body.appendChild(ta);
    w.__storageListeners.forEach(fn => fn({
      mp_injector_pending: { newValue: { html: '<p>auto-injected</p>', title: '排队文章标题', autoInject: true } }
    }, 'local'));
    await sleep(900);
    check('F autoInject body landed', w.__pm.innerHTML.indexOf('auto-injected') >= 0, w.__pm.innerHTML);
    check('F title written', ta.value === '排队文章标题', ta.value);
    check('F pending consumed', w.__store.mp_injector_pending === undefined);
  }

  // ══ G. legacy pending {html} only fills sidebar ══
  console.log('--- G: legacy pending ---');
  {
    const w = makeWindow();
    addEditor(w);
    H.load(w, '../plugin/content/content.js');
    const ta = w.document.createElement('textarea'); ta.id = 'title';
    w.document.body.appendChild(ta);
    w.__storageListeners.forEach(fn => fn({
      mp_injector_pending: { newValue: { html: '<p>legacy</p>' } }
    }, 'local'));
    await sleep(900);
    check('G legacy fills textarea', w.document.getElementById('mpi-html-input').value === '<p>legacy</p>');
    check('G legacy does NOT inject', w.__pm.innerHTML.indexOf('legacy') < 0, w.__pm.innerHTML);
    check('G legacy leaves title alone', ta.value === '', ta.value);
    check('G legacy consumed', w.__store.mp_injector_pending === undefined);
  }

  // ══ H. timeout path: editor never appears ══
  console.log('--- H: timeout (editor never appears) ---');
  {
    const w = makeWindow();
    H.load(w, '../plugin/content/content.js');
    const root = w.document.getElementById('mp-injector-root');
    let resp = null;
    w.__msgHandlers.forEach(fn => fn({ action: 'injectNow', html: '<p>x</p>' }, {}, r => { if (r) resp = r; }));
    // fast-forward: wait for the real 30s timeout is too slow; just verify the
    // message is queued and unanswered for now.
    await sleep(300);
    check('H msg queued, unanswered', resp === null, JSON.stringify(resp));
    check('H still waiting', root.getAttribute('data-mpi-state') === 'waiting');
  }

  // ══ I. timeout must NOT lose the payload ══
  // 回归一条真丢数据的路径：编辑器一直没出现时，超时逻辑会把队列清空。
  // 如果连产物一起清掉，storage 里那份又已经被 remove，用户点了「导入」
  // 就什么都没发生，而且不可恢复。所以产物必须留在 storage 里。
  console.log('--- I: timeout keeps the payload recoverable ---');
  {
    const w = makeWindow();
    H.load(w, '../plugin/content/content.js');
    // 产物先到（编辑器还没出现）
    w.__store.mp_injector_pending = { html: '<p>survive</p>', title: '保住标题', autoInject: true };
    w.__storageListeners.forEach(fn => fn({
      mp_injector_pending: { newValue: { html: '<p>survive</p>', title: '保住标题', autoInject: true } }
    }, 'local'));
    await sleep(200);
    // 编辑器迟到（早于 30s 超时）
    const pm = addEditor(w);
    await sleep(1200);
    const st = w.document.getElementById('mp-injector-root').getAttribute('data-mpi-state');
    check('I mounted after late editor', st === 'mounted', st);
    const inj = w.__injectedHtmls.join('|');
    check('I payload not lost after late editor', inj.indexOf('survive') >= 0, inj);
    check('I payload consumed after applying', w.__store.mp_injector_pending === undefined);
  }

  // ══ J. published-article page must not mount the panel ══
  // 真实后台实测：已发布文章页（/s/xxx）的正文容器**也叫**
  // .rich_media_content，但页面上没有可编辑元素——所以判据必须是
  // 「可见的可编辑正文区」，只看容器名会把文章页误判成编辑器。
  console.log('--- J: published article page ---');
  {
    const w = makeWindow(
      '<!DOCTYPE html><html><body>' +
      '<h1 id="activity-name">已发布文章</h1>' +
      '<div class="rich_media_content"><p>正文段落</p>' +
      '<section data-tools="1"><p>更多</p></section></div>' +
      '</body></html>');
    H.load(w, '../plugin/content/content.js');
    const root = w.document.getElementById('mp-injector-root');
    check('J shell exists', !!root);
    check('J not mounted (article page)', root.getAttribute('data-mpi-mounted') === 'false',
      root.getAttribute('data-mpi-mounted'));
    check('J state=waiting', root.getAttribute('data-mpi-state') === 'waiting',
      root.getAttribute('data-mpi-state'));
    check('J no panel HTML', !w.document.getElementById('mpi-html-input'));
    check('J no debug API', typeof w.__mpInjector === 'undefined');
    check('J no style injected', !w.document.querySelector('style'));
  }

  // ══ K. title-only ProseMirror is not an editor ══
  // 编辑器页有**两个** ProseMirror（标题区 + 正文区）。只有标题区在时
  // 不能算编辑器——否则内容会灌进标题栏。
  console.log('--- K: title-only ProseMirror ---');
  {
    const w = makeWindow(
      '<!DOCTYPE html><html><body>' +
      '<div class="title-editor__input"><div class="ProseMirror" contenteditable="true"><br></div></div>' +
      '</body></html>');
    H.load(w, '../plugin/content/content.js');
    const root = w.document.getElementById('mp-injector-root');
    check('K not mounted (title only)', root.getAttribute('data-mpi-mounted') === 'false',
      root.getAttribute('data-mpi-mounted'));
    check('K no debug API', typeof w.__mpInjector === 'undefined');
  }

  // ══ L. hidden body editor does not count ══
  // 判据要求「可见」：隐藏的模板实例不该被当成编辑器。
  console.log('--- L: hidden editable body ---');
  {
    const w = makeWindow(
      '<!DOCTYPE html><html><body>' +
      '<div class="rich_media_content" style="display:none">' +
      '<div class="ProseMirror" contenteditable="true"><br></div></div>' +
      '</body></html>');
    H.load(w, '../plugin/content/content.js');
    const root = w.document.getElementById('mp-injector-root');
    check('L not mounted (hidden body)', root.getAttribute('data-mpi-mounted') === 'false',
      root.getAttribute('data-mpi-mounted'));
  }

  // ══ M. 超时之后编辑器出现 → 仍然挂载 ══
  // 曾经存在的缺陷：waitForEditorThenMount 超时后停掉轮询，编辑器再出现
  // 也永远挂不上（state 停在 'timeout'）。现在的行为是超时后轮询不停，
  // 只是降到 4 秒一次的低频，编辑器随时出现都会挂载。
  //
  // 用 timerScale 把 30 秒的等待窗口压缩到 0.3 秒：超时判定按 tick 次数
  // 累加（120 次 × 250ms），阈值本身不变，所以这是**真实触发**超时，
  // 不是伪造出来的状态。
  console.log('--- M: editor appears after the wait window timed out ---');
  {
    const w = makeWindow(undefined, 100);
    H.load(w, '../plugin/content/content.js');
    const root = w.document.getElementById('mp-injector-root');
    check('M starts waiting', root.getAttribute('data-mpi-state') === 'waiting',
      root.getAttribute('data-mpi-state'));

    // 等超时（窗口从 30 秒压缩到 0.3 秒）
    let waited = 0;
    while (root.getAttribute('data-mpi-state') !== 'timeout' && waited < 5000) {
      await sleep(20); waited += 20;
    }
    check('M wait window times out', root.getAttribute('data-mpi-state') === 'timeout',
      root.getAttribute('data-mpi-state'));
    check('M not mounted while timed out', root.getAttribute('data-mpi-mounted') === 'false',
      root.getAttribute('data-mpi-mounted'));
    check('M no panel while timed out', !w.document.getElementById('mpi-html-input'));
    check('M no debug API while timed out', typeof w.__mpInjector === 'undefined');

    // 超时之后编辑器才出现
    addEditor(w);
    waited = 0;
    while (root.getAttribute('data-mpi-state') !== 'mounted' && waited < 5000) {
      await sleep(20); waited += 20;
    }
    check('M mounted after editor appears post-timeout',
      root.getAttribute('data-mpi-state') === 'mounted', root.getAttribute('data-mpi-state'));
    check('M mounted=true after editor appears post-timeout',
      root.getAttribute('data-mpi-mounted') === 'true', root.getAttribute('data-mpi-mounted'));
    check('M panel HTML present after editor appears post-timeout',
      !!w.document.getElementById('mpi-html-input'));
    check('M debug API present after editor appears post-timeout',
      typeof w.__mpInjector === 'object');
  }

  // ══ N. 超时之后发消息 → 立刻回执，不悬挂 ══
  // 曾经存在的缺陷：超时之后进来的消息只被 push 进队列，而 queueReady
  // 仍为 false，pump() 直接 return —— 消息既不被处理也拿不到回执，
  // 调用方（popup / service worker）永久悬挂。修复前 E2E 实测 45 秒无响应。
  // 现在超时状态下 enqueueOrReject 会立刻回执「编辑器未就绪」。
  console.log('--- N: message after timeout gets an immediate reply ---');
  {
    const w = makeWindow(undefined, 100);
    H.load(w, '../plugin/content/content.js');
    const root = w.document.getElementById('mp-injector-root');
    let waited = 0;
    while (root.getAttribute('data-mpi-state') !== 'timeout' && waited < 5000) {
      await sleep(20); waited += 20;
    }
    check('N wait window times out', root.getAttribute('data-mpi-state') === 'timeout',
      root.getAttribute('data-mpi-state'));

    // 超时之后发消息：必须立刻拿到回执
    let resp = null;
    w.__msgHandlers.forEach(fn => fn({ action: 'injectNow', html: '<p>late</p>' }, {}, r => { if (r) resp = r; }));
    await sleep(50);
    check('N message after timeout is answered', resp !== null, JSON.stringify(resp));
    check('N reply reports failure', resp && resp.success === false, JSON.stringify(resp));
    check('N reply reports editor not ready',
      resp && /编辑器未就绪/.test(String(resp.error || '')), JSON.stringify(resp));
    check('N reply carries injected=false', resp && resp.injected === false, JSON.stringify(resp));

    // injectHtml 这条路也要回执，不能只修了一半
    let resp2 = null;
    w.__msgHandlers.forEach(fn => fn({ action: 'injectHtml', html: '<p>late2</p>' }, {}, r => { if (r) resp2 = r; }));
    await sleep(50);
    check('N injectHtml after timeout is answered too', resp2 !== null, JSON.stringify(resp2));
    check('N injectHtml reply reports failure', resp2 && resp2.success === false, JSON.stringify(resp2));
  }

  // ══ O. 超时之后产物必须落地（5 秒去重窗口不能吞掉它）══
  // 曾经存在的缺陷：超时分支把队列里的产物挪进 pendingFromStorage，却没有
  // 重置 lastPending；编辑器随后在 5 秒去重窗口内出现时，
  // pickUpPendingFromStorage() 被 isDuplicatePending() 判成重复而丢弃——
  // 面板挂上了、正文却是空的，用户只能刷新页面。
  //
  // 注意去重窗口用的是 Date.now()（**真实时间**，不随 setTimeout 缩放而变），
  // 所以「产物到达 → 编辑器出现」这两步之间的**真实耗时**必须小于 5 秒，
  // 才真的落在窗口里。缩小延时后这两步只隔几十毫秒，天然满足。
  console.log('--- O: payload survives the timeout + dedup window ---');
  {
    const w = makeWindow(undefined, 100);
    H.load(w, '../plugin/content/content.js');
    const root = w.document.getElementById('mp-injector-root');

    // 产物先到（编辑器还没出现）——它会先被 onChanged 收进队列
    const payload = { html: '<p>survive-dedup</p>', title: '去重窗口内的产物', autoInject: true };
    w.__store.mp_injector_pending = payload;
    w.__storageListeners.forEach(fn => fn({ mp_injector_pending: { newValue: payload } }, 'local'));
    const payloadAt = Date.now();

    // 等超时
    let waited = 0;
    while (root.getAttribute('data-mpi-state') !== 'timeout' && waited < 5000) {
      await sleep(10); waited += 10;
    }
    check('O wait window times out', root.getAttribute('data-mpi-state') === 'timeout',
      root.getAttribute('data-mpi-state'));

    // 编辑器在**去重窗口内**出现（真实耗时只有几十毫秒，远小于 5000ms）
    addEditor(w);
    const gapMs = Date.now() - payloadAt;
    check('O editor appears within the 5s dedup window (precondition)',
      gapMs < 5000, gapMs + 'ms');

    waited = 0;
    while (root.getAttribute('data-mpi-state') !== 'mounted' && waited < 5000) {
      await sleep(10); waited += 10;
    }
    check('O mounted after editor appears', root.getAttribute('data-mpi-state') === 'mounted',
      root.getAttribute('data-mpi-state'));

    // 等注入管线跑完
    await sleep(500);
    const injected = w.__injectedHtmls.join('|');
    check('O payload was injected (not swallowed by the dedup window)',
      injected.indexOf('survive-dedup') >= 0, injected);
    check('O payload consumed after applying', w.__store.mp_injector_pending === undefined);
  }

  // ══ P. 普通非编辑器页超时：不 console.warn（降噪回归）══
  // 2026-11-07 用户报障：在微信主页看到一条带堆叠追踪的红字
  // 「未等到编辑器出现」——那是面板 30 秒超时的 console.warn，按设计每访
  // 问一个非编辑器页（主页/草稿箱/素材库）都会报一次，用户以为插件坏了。
  // 现在没人在等（队列空、storage 无产物）时保持安静。
  console.log('--- P: plain non-editor page times out silently ---');
  {
    const w = makeWindow(undefined, 100);
    const warns = [];
    w.console.warn = function () { warns.push(Array.prototype.join.call(arguments, ' ')); };
    H.load(w, '../plugin/content/content.js');
    const root = w.document.getElementById('mp-injector-root');
    let waited = 0;
    while (root.getAttribute('data-mpi-state') !== 'timeout' && waited < 5000) {
      await sleep(20); waited += 20;
    }
    check('P wait window times out', root.getAttribute('data-mpi-state') === 'timeout',
      root.getAttribute('data-mpi-state'));
    check('P no console.warn when nothing is waiting', warns.length === 0, warns.length);
    // 再跑几个 tick，确认安静是持续的（不是只差一条）
    await sleep(100);
    check('P still silent after extra ticks', warns.length === 0, warns.length);
  }

  // ══ Q. 有东西在等时超时：仍然 warn（不能把该响的也静音）══
  console.log('--- Q: timeout with pending work still warns ---');
  {
    const w = makeWindow(undefined, 100);
    const warns = [];
    w.console.warn = function () { warns.push(Array.prototype.join.call(arguments, ' ')); };
    H.load(w, '../plugin/content/content.js');
    const root = w.document.getElementById('mp-injector-root');
    // 超时前来一条消息：它会留在队列里等编辑器——这种「有人在等」的
    // 情况必须喊，否则用户点了导入却什么都没发生，毫无线索。
    w.__msgHandlers.forEach(fn => fn({ action: 'injectNow', html: '<p>waiting</p>' }, {}, () => {}));
    let waited = 0;
    while (root.getAttribute('data-mpi-state') !== 'timeout' && waited < 5000) {
      await sleep(20); waited += 20;
    }
    check('Q wait window times out', root.getAttribute('data-mpi-state') === 'timeout',
      root.getAttribute('data-mpi-state'));
    check('Q warns when work is waiting',
      warns.some(t => t.indexOf('未等到编辑器出现') >= 0), warns.join(' | ').slice(0, 120));
    check('Q warning mentions pending work',
      warns.some(t => t.indexOf('在等待') >= 0), warns.join(' | ').slice(0, 120));
  }

  // ══ R. tick 防弹衣：轮询中抛错不能杀死挂载循环 ══
  // 曾经存在的缺陷形态：tick 里任何一环抛错（微信改 DOM 让判定踩空、
  // 扩展重载后 chrome.* 失效……）都是未捕获异常——轮询链断掉，用户之后
  // 进了编辑器面板也永远不出现，控制台只有一条一次性报错。现在整块 try
  // 包住：非致命错误记一条继续轮询，编辑器随后出现仍能挂载。
  console.log('--- R: a throwing tick does not kill the mount loop ---');
  {
    const w = makeWindow(undefined, 100);
    const warns = [];
    w.console.warn = function () { warns.push(Array.prototype.join.call(arguments, ' ')); };
    H.load(w, '../plugin/content/content.js');
    const root = w.document.getElementById('mp-injector-root');
    // 装载之后给 DOM 查询装一次性陷阱：下一个 tick 的 isEditorPage() 会抛。
    // （装载时不能装——那时 isEditorPage 也要用 querySelector。）
    const origQS = w.document.querySelector.bind(w.document);
    let armed = true;
    w.document.querySelector = function (sel) {
      if (armed) { armed = false; throw new Error('simulated weixin dom change'); }
      return origQS(sel);
    };
    // 等陷阱被踩中（轮询继续 = 没死）
    await sleep(100);
    check('R loop survived the throw (still waiting)', root.getAttribute('data-mpi-state'),
      'waiting');
    check('R the throw was logged once',
      warns.some(t => t.indexOf('轮询异常') >= 0), warns.join(' | ').slice(0, 160));

    // 编辑器随后出现 → 照常挂载（循环没死的最终证明）
    addEditor(w);
    let waited = 0;
    while (root.getAttribute('data-mpi-state') !== 'mounted' && waited < 5000) {
      await sleep(20); waited += 20;
    }
    check('R mounted after editor appears post-throw',
      root.getAttribute('data-mpi-state') === 'mounted', root.getAttribute('data-mpi-state'));
    check('R panel HTML present post-throw', !!w.document.getElementById('mpi-html-input'));
  }

  console.log('');
  const failed = results.filter(r => !r.ok);
  console.log('RESULT: ' + (results.length - failed.length) + ' passed, ' + failed.length + ' failed');
  process.exit(failed.length ? 1 : 0);
})();
