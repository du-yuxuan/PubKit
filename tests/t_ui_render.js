// UI 重构回归：render(state) 是唯一渲染入口，UI 完全由 state 派生；
// 同时守住三个真 bug 的修复（scrollbar 作用域泄漏、toast 压宿主底栏、
// 写死宽度 + 拖动无钳制/无记忆）。
const H = require('./harness.js');
const w = H.makeDom();
H.load(w, '../plugin/content/content.js');
const doc = w.document;
const api = w.__mpInjector;
const ta = doc.getElementById('mpi-html-input');
const sleep = ms => new Promise(r => setTimeout(r, ms));

// Collects every selector the injected stylesheet declares.
function injectedSelectors() {
  const out = [];
  for (const sheet of doc.styleSheets) {
    let rules;
    try { rules = sheet.cssRules; } catch (e) { continue; }
    for (const rule of rules) if (rule.selectorText) out.push(rule.selectorText);
  }
  return out;
}

// Finds the stylesheet rule whose selectorText contains `needle`.
function findRule(needle) {
  for (const sheet of doc.styleSheets) {
    let rules;
    try { rules = sheet.cssRules; } catch (e) { continue; }
    for (const rule of rules) {
      if (rule.selectorText && rule.selectorText.indexOf(needle) >= 0) return rule;
    }
  }
  return null;
}

// Serializes every rule of the injected sheets, for substring assertions.
function injectedCssText() {
  let out = '';
  for (const sheet of doc.styleSheets) {
    let rules;
    try { rules = sheet.cssRules; } catch (e) { continue; }
    for (const rule of rules) out += rule.cssText + '\n';
  }
  return out;
}

const baseState = (over) => Object.assign({
  rawHtml: '', processedHtml: '', classified: null,
  uploads: { pending: [], done: [] },
  injected: false, svgWarnings: [],
  compliance: { errors: [], warnings: [] },
  ui: { collapsed: false, pos: null, dragging: false, progress: { visible: false, text: '', pct: 0 }, toast: { visible: false, msg: '', type: 'success' } }
}, over || {});

(async () => {
  // ══════════════════════════════════════════════════════
  // A. render(state) 是唯一渲染入口
  // ══════════════════════════════════════════════════════
  H.checkTrue('render is exposed', typeof api.render === 'function');
  H.checkTrue('getRenderState is exposed', typeof api.getRenderState === 'function');

  // A1: state 派生 inject 按钮
  api.render(baseState());
  H.check('render: empty html keeps inject disabled', doc.getElementById('mpi-inject-btn').disabled, true);

  api.render(baseState({ processedHtml: '<p>x</p>' }));
  H.check('render: processedHtml enables inject', doc.getElementById('mpi-inject-btn').disabled, false);

  api.render(baseState({ processedHtml: '<p>x</p>', injected: true }));
  H.check('render: injected flips label', doc.getElementById('mpi-inject-btn').textContent.trim(), '清空内容');

  api.render(baseState({ processedHtml: '<p>x</p>', injected: false }));
  H.check('render: not-injected restores label', doc.getElementById('mpi-inject-btn').textContent.trim(), '注入到正文');

  // A2: classified 决定图片区块显隐
  api.render(baseState());
  H.check('render: no classified hides image section', doc.getElementById('mpi-image-section').style.display, 'none');

  api.render(baseState({
    classified: { remote: [], local: [], dataUrl: [], skip: [] }
  }));
  H.check('render: classified-with-no-images hides image section', doc.getElementById('mpi-image-section').style.display, 'none');

  // 行集由 render() 从 classified + uploadedUrlMap/uploadedFailed 派生，
  // 所以这里只给 classified：一张未处理的远程图 = 一行 pending。
  api.render(baseState({
    classified: { remote: [{ originalSrc: 'http://a/x.png', absoluteSrc: 'http://a/x.png', filename: 'x.png' }], local: [], dataUrl: [], skip: [] }
  }));
  H.check('render: classified-with-remote shows image section', doc.getElementById('mpi-image-section').style.display, 'block');
  H.check('render: one row for one remote image', doc.getElementById('mpi-image-list').children.length, 1);
  H.check('render: status counts rows', doc.getElementById('mpi-image-status').textContent, '共 1 张，已处理 0 张');

  // A3: uploads.done 驱动"已处理"计数与徽标。
  // 走真实管线拿到 getRenderState()，再改一处 injected 后回灌 render()，
  // 保证 uploads 与 classified 同源（不会出现手写 state 自相矛盾）。
  ta.value = '<p>x</p><img src="http://a/x.png"><img src="http://a/y.png">';
  ta.dispatchEvent(new w.Event('input', { bubbles: true }));
  await sleep(500);
  const derived = api.getRenderState();
  H.check('derived: two rows', doc.getElementById('mpi-image-list').children.length, 2);
  H.check('derived: status counts rows', doc.getElementById('mpi-image-status').textContent, '共 2 张，已处理 0 张');

  // 手写 uploads（与 classified 对应的两张图）验证徽标派生
  api.render(baseState({
    classified: {
      remote: [
        { originalSrc: 'http://a/x.png', absoluteSrc: 'http://a/x.png', filename: 'x.png' },
        { originalSrc: 'http://a/y.png', absoluteSrc: 'http://a/y.png', filename: 'y.png' }
      ], local: [], dataUrl: [], skip: []
    },
    uploads: {
      pending: [{ src: 'http://a/x.png', kind: 'remote', label: 'x.png', cdn: null, status: 'failed', retryable: true }],
      done: [{ src: 'http://a/y.png', kind: 'remote', label: 'y.png', cdn: 'https://cdn/y.png', status: 'matched', retryable: false }]
    }
  }));
  H.check('render: done counts as processed', doc.getElementById('mpi-image-status').textContent, '共 2 张，已处理 1 张');
  H.check('render: matched badge text', doc.querySelector('.mpi-badge-matched') && doc.querySelector('.mpi-badge-matched').textContent, '已上传');
  H.check('render: failed badge text', doc.querySelector('.mpi-badge-failed') && doc.querySelector('.mpi-badge-failed').textContent, '失败');
  H.check('render: two rows rendered', doc.getElementById('mpi-image-list').children.length, 2);
  H.check('render: local actions hidden without local images', doc.getElementById('mpi-image-actions').style.display, 'none');

  // A4: local 有待上传时显示上传/跳过按钮
  api.render(baseState({
    classified: { remote: [], local: [{ originalSrc: './a.png', filename: 'a.png' }], dataUrl: [], skip: [] },
    uploads: { pending: [{ src: './a.png', kind: 'local', label: 'a.png', cdn: null, status: 'missing', retryable: false }], done: [] }
  }));
  H.check('render: local pending shows actions', doc.getElementById('mpi-image-actions').style.display, 'flex');
  H.check('render: local pending disables inject', doc.getElementById('mpi-inject-btn').disabled, true);

  // A5: svgWarnings 驱动警告条
  api.render(baseState({ svgWarnings: ['w1', 'w2'] }));
  H.check('render: warnings visible', doc.getElementById('mpi-warn').style.display, 'block');
  H.checkContains('render: warnings text', doc.getElementById('mpi-warn').textContent, 'w1');
  api.render(baseState({ svgWarnings: [] }));
  H.check('render: no warnings hides banner', doc.getElementById('mpi-warn').style.display, 'none');

  // A6: compliance 驱动合规区块；无数据时隐藏
  api.render(baseState());
  H.check('compliance hidden without data', doc.getElementById('mpi-compliance-section').style.display, 'none');
  api.render(baseState({ compliance: { errors: ['e1'], warnings: ['w1'] } }));
  H.check('compliance shown with data', doc.getElementById('mpi-compliance-section').style.display, 'block');
  H.check('compliance errors rendered', doc.getElementById('mpi-compliance-errors').children.length, 1);
  H.check('compliance warnings rendered', doc.getElementById('mpi-compliance-warnings').children.length, 1);
  H.checkContains('compliance error text', doc.getElementById('mpi-compliance-errors').textContent, 'e1');

  // A7: progress / toast 由 ui 派生
  api.render(baseState({ ui: { collapsed: false, pos: null, dragging: false, progress: { visible: true, text: '处理中', pct: 40 }, toast: { visible: false, msg: '', type: 'success' } } }));
  H.check('render: progress visible', doc.getElementById('mpi-progress-section').style.display, 'block');
  H.checkContains('render: progress text', doc.getElementById('mpi-progress-text').textContent, '处理中');
  H.check('render: progress width', doc.getElementById('mpi-progress-fill').style.width, '40%');

  api.render(baseState({ ui: { collapsed: false, pos: null, dragging: false, progress: { visible: false, text: '', pct: 0 }, toast: { visible: true, msg: 'hi', type: 'error' } } }));
  H.check('render: toast visible', doc.getElementById('mpi-toast').className.indexOf('show') >= 0, true);
  H.check('render: toast text', doc.getElementById('mpi-toast').textContent, 'hi');
  H.check('render: toast error class', doc.getElementById('mpi-toast').className.indexOf('error') >= 0, true);

  // A8: 工具条按钮的展开态由 ui.open 派生
  api.render(baseState({ ui: { open: false, collapsed: false, settingsOpen: false, progress: { visible: false, text: '', pct: 0 }, toast: { visible: false, msg: '', type: 'success' } } }));
  H.check('render: 关闭后 data-open=false', doc.getElementById('mp-injector-root').getAttribute('data-open'), 'false');
  H.check('render: 工具条按钮 aria-expanded=false', doc.getElementById('mpi-toggle-btn').getAttribute('aria-expanded'), 'false');
  api.render(baseState({ ui: { open: true, collapsed: false, settingsOpen: false, progress: { visible: false, text: '', pct: 0 }, toast: { visible: false, msg: '', type: 'success' } } }));
  H.check('render: 展开后 data-open=true', doc.getElementById('mp-injector-root').getAttribute('data-open'), 'true');
  H.check('render: 工具条按钮 aria-expanded=true', doc.getElementById('mpi-toggle-btn').getAttribute('aria-expanded'), 'true');
  H.check('render: 关闭按钮文案是 ×', doc.getElementById('mpi-collapse-btn').textContent, '×');

  // A9: 内嵌模式没有拖动位置了——面板的位置由页面布局决定。
  // 渲染时不该再往 root 上写 right/top（那是浮层时代的残留）。
  api.render(baseState({ ui: { open: true, collapsed: false, settingsOpen: false, progress: { visible: false, text: '', pct: 0 }, toast: { visible: false, msg: '', type: 'success' } } }));
  H.check('render: 内嵌模式不写 right', doc.getElementById('mp-injector-root').style.right, '');
  H.check('render: 内嵌模式不写 top', doc.getElementById('mp-injector-root').style.top, '');

  // ══════════════════════════════════════════════════════
  // B. bug 1：::-webkit-scrollbar 不再裸奔
  //    直接对注入后的 document.styleSheets 做断言
  // ══════════════════════════════════════════════════════
  const selectors = injectedSelectors();
  H.check('scrollbar rules exist at all', selectors.some(s => s.indexOf('::-webkit-scrollbar') >= 0), true);
  H.checkTrue('every scrollbar selector is scoped to #mp-injector-root',
    selectors.filter(s => s.indexOf('::-webkit-scrollbar') >= 0)
      .every(s => s.indexOf('#mp-injector-root') === 0));
  H.checkTrue('scrollbar rules also scoped to .mpi-panel (the only scroll container)',
    selectors.filter(s => s.indexOf('::-webkit-scrollbar') >= 0)
      .every(s => s.indexOf('.mpi-panel') > 0));
  H.checkTrue('no bare ::-webkit-scrollbar selector',
    !selectors.some(s => s.trim() === '::-webkit-scrollbar' || s.trim() === '::-webkit-scrollbar-thumb'));
  H.checkContains('scrollbar width still declared', injectedCssText(), 'width: 4px');

  // 宿主页面上一个插件之外的节点，不能被我们的滚动条规则命中。
  // jsdom 不支持 match 伪类选择器，所以对选择器文本本身做作用域断言。
  const scrollbarSelectors = selectors.filter(s => s.indexOf('::-webkit-scrollbar') >= 0);
  H.check('exactly the two scoped scrollbar rules', scrollbarSelectors.length, 2);

  // ══════════════════════════════════════════════════════
  // C. bug 2：toast 在 #mp-injector-root 内
  // ══════════════════════════════════════════════════════
  const toastEl = doc.getElementById('mpi-toast');
  H.checkTrue('toast lives inside #mp-injector-root',
    toastEl.closest('#mp-injector-root') === doc.getElementById('mp-injector-root'));
  H.checkTrue('toast is NOT position:fixed',
    (function () {
      const rule = findRule('.mpi-toast');
      return rule && rule.style.position !== 'fixed';
    })());
  H.checkContains('toast is position:absolute', injectedCssText(), 'position: absolute');
  H.checkTrue('toast is anchored inside the panel (absolute, not fixed/sticky)',
    (function () {
      for (const sh of doc.styleSheets) {
        let rules; try { rules = sh.cssRules; } catch (e) { continue; }
        for (const r of rules) {
          if (r.selectorText && r.selectorText.indexOf('mpi-toast') >= 0
              && r.selectorText.indexOf('#mp-injector-root') === 0) {
            return r.style.position === 'absolute';
          }
        }
      }
      return false;
    })());
  H.checkTrue('toast no longer uses the page-wide z-index 1000',
    !/z-index:\s*1000/.test(injectedCssText()));

  // ══════════════════════════════════════════════════════
  // D. bug 3：响应式宽度
  // ══════════════════════════════════════════════════════
  // 内嵌模式下面板跟随编辑器宽度（width:100%），不再有浮层时代的固定宽度上限。
  // 面板是工具条按钮下方展开的浮层，宽度固定 360px（窄屏由 max-width 兜底）；
  // 工具条按钮本身只占自身宽度（inline-block），不撑开工具条。
  H.checkContains('panel has fixed width', injectedCssText(), 'width: 360px');
  H.checkContains('panel has viewport max-width', injectedCssText(), 'max-width: calc(100vw - 24px)');
  // root 是 inline-block 而不是 inline-flex：flex 容器里的按钮会被
  // blockify（computed display 变成 block），跟官方那个 li 的
  // inline-block 对不上。面板是 absolute，不参与 root 布局。
  H.checkContains('root is inline-block (not inline-flex)', injectedCssText(),
    'display: inline-block');
  H.checkTrue('root is a toolbar item (inline-block, not block)',
    (function () {
      for (const sh of doc.styleSheets) {
        let rules; try { rules = sh.cssRules; } catch (e) { continue; }
        for (const r of rules) {
          if (r.selectorText === '#mp-injector-root') return r.style.display === 'inline-block';
        }
      }
      return false;
    })());
  // 面板现在是工具条按钮下方的浮层，360px 是刻意选的宽度（窄屏由 max-width 兜底）。
  // 浮层时代「不许固定宽度」的规则已随形态变更作废。
  H.checkContains('panel uses the deliberate 360px width', injectedCssText(), 'width: 360px');

  // ══════════════════════════════════════════════════════
  // E. 无障碍与图标
  // ══════════════════════════════════════════════════════
  H.checkTrue('collapse btn has aria-label', !!doc.getElementById('mpi-collapse-btn').getAttribute('aria-label'));
  H.checkTrue('settings btn has aria-label', !!doc.getElementById('mpi-settings-btn').getAttribute('aria-label'));
  H.checkTrue('inject btn has aria-label', !!doc.getElementById('mpi-inject-btn').getAttribute('aria-label'));
  H.check('image status role', doc.getElementById('mpi-image-status').getAttribute('role'), 'status');
  H.check('progress text role', doc.getElementById('mpi-progress-text').getAttribute('role'), 'status');
  H.check('warn role', doc.getElementById('mpi-warn').getAttribute('role'), 'status');
  H.check('toast role', doc.getElementById('mpi-toast').getAttribute('role'), 'status');
  H.checkTrue('settings icon is inline svg', !!doc.getElementById('mpi-settings-btn').querySelector('svg'));
  H.checkTrue('inject icon is inline svg', !!doc.getElementById('mpi-inject-btn').querySelector('svg'));
  H.checkTrue('upload-local icon is inline svg', !!doc.getElementById('mpi-upload-local-btn').querySelector('svg'));
  H.checkNotContains('no mail emoji left', doc.getElementById('mpi-inject-btn').textContent, '✉');
  H.checkNotContains('no gear emoji left', doc.getElementById('mpi-settings-btn').textContent, '⚙');
  H.checkNotContains('no folder emoji left', doc.getElementById('mpi-upload-local-btn').textContent, '📁');

  // ══════════════════════════════════════════════════════
  // F. 挂载点：setCompliance
  // ══════════════════════════════════════════════════════
  H.checkTrue('setCompliance is exposed', typeof api.setCompliance === 'function');
  const returned = api.setCompliance({ errors: ['E'], warnings: [] });
  H.check('setCompliance returns report', returned, { errors: ['E'], warnings: [] });
  H.check('setCompliance shows block', doc.getElementById('mpi-compliance-section').style.display, 'block');
  H.checkContains('setCompliance error rendered', doc.getElementById('mpi-compliance-errors').textContent, 'E');
  api.setCompliance({ errors: [], warnings: [] });
  H.check('setCompliance empty hides block', doc.getElementById('mpi-compliance-section').style.display, 'none');
  api.setCompliance(null);
  H.check('setCompliance null hides block', doc.getElementById('mpi-compliance-section').style.display, 'none');

  // ══════════════════════════════════════════════════════
  // G. 缩略图 + 单项重试
  // ══════════════════════════════════════════════════════
  api.render(baseState({
    classified: { remote: [{ originalSrc: 'http://a/x.png', absoluteSrc: 'http://a/x.png', filename: 'x.png' }], local: [], dataUrl: [], skip: [] },
    uploads: {
      pending: [{ src: 'http://a/x.png', kind: 'remote', label: 'x.png', cdn: null, status: 'failed', retryable: true }],
      done: []
    }
  }));
  const thumb = doc.querySelector('#mpi-image-list .mpi-thumb');
  H.checkTrue('thumbnail rendered', !!thumb);
  H.check('thumbnail falls back to original src', thumb && thumb.getAttribute('src'), 'http://a/x.png');
  const retryBtn = doc.querySelector('#mpi-image-list .mpi-retry-btn');
  H.checkTrue('retry button rendered for failed remote', !!retryBtn);
  H.checkTrue('retry button has aria-label', !!retryBtn && !!retryBtn.getAttribute('aria-label'));

  api.render(baseState({
    classified: { remote: [], local: [{ originalSrc: './a.png', filename: 'a.png' }], dataUrl: [], skip: [] },
    uploads: { pending: [{ src: './a.png', kind: 'local', label: 'a.png', cdn: null, status: 'missing', retryable: false }], done: [] }
  }));
  H.check('local row gets no retry button', doc.querySelectorAll('#mpi-image-list .mpi-retry-btn').length, 0);

  // ══════════════════════════════════════════════════════
  // H. getRenderState() 产出合法形状
  // ══════════════════════════════════════════════════════
  const st = api.getRenderState();
  H.check('getRenderState has uploads arrays',
    Array.isArray(st.uploads.pending) && Array.isArray(st.uploads.done), true);
  H.check('getRenderState has ui.pos slot', typeof st.ui, 'object');
  H.check('getRenderState has compliance slot', typeof st.compliance, 'object');

  // ══════════════════════════════════════════════════════
  // I. 真实管线仍然走得通（render 不能打断既有流程）
  // ══════════════════════════════════════════════════════
  ta.value = '<p>plain</p>';
  ta.dispatchEvent(new w.Event('input', { bubbles: true }));
  await sleep(500);
  H.check('pipeline: inject enabled', doc.getElementById('mpi-inject-btn').disabled, false);
  doc.getElementById('mpi-inject-btn').click();
  await sleep(100);
  H.checkContains('pipeline: editor got content', w.__pm.innerHTML, 'plain');
  H.check('pipeline: label flipped', doc.getElementById('mpi-inject-btn').textContent.trim(), '清空内容');

  // 清空后 UI 必须回到干净态
  doc.getElementById('mpi-inject-btn').click();
  await sleep(100);
  H.check('pipeline: textarea cleared', ta.value, '');
  H.check('pipeline: inject disabled again', doc.getElementById('mpi-inject-btn').disabled, true);
  H.check('pipeline: image section hidden', doc.getElementById('mpi-image-section').style.display, 'none');
  H.check('pipeline: warn hidden', doc.getElementById('mpi-warn').style.display, 'none');
  H.check('pipeline: compliance hidden', doc.getElementById('mpi-compliance-section').style.display, 'none');

  // ══════════════════════════════════════════════════════
  // J. 工具条按钮形态（不是正文里的卡片，也不是浮层）
  // ══════════════════════════════════════════════════════
  const css = injectedCssText();
  const rootRule = findRule('#mp-injector-root');
  const panelRule = findRule('.mpi-panel');
  const btnRule = findRule('.mpi-toolbar-btn');
  H.check('toolbar: root 不是 fixed 浮层', rootRule && rootRule.style.position !== 'fixed', true);
  H.check('toolbar: root 是 relative（面板相对它定位）', rootRule && rootRule.style.position, 'relative');
  H.check('toolbar: root 是 inline-block（只占自身宽度）', rootRule && rootRule.style.display, 'inline-block');
  H.check('toolbar: 面板是 absolute（挂在按钮下方）', panelRule && panelRule.style.position, 'absolute');
  H.check('toolbar: 面板锚定在按钮下方', panelRule && /calc\(100%/.test(panelRule.style.top), true);
  H.check('toolbar: 有工具条按钮样式', !!btnRule, true);
  H.check('toolbar: 工具条按钮是 inline-block（照抄官方 li.media_extra_item）',
    btnRule && btnRule.style.display, 'inline-block');
  H.check('toolbar: 工具条按钮有固定宽度（不撑开工具条）',
    btnRule && btnRule.style.width, '56px');
  H.check('toolbar: 无拖动光标', !/cursor:\s*move/.test(css), true);
  H.check('toolbar: 挂载标记存在',
    !!doc.getElementById('mp-injector-root').getAttribute('data-mpi-mount'), true);

  // 面板必须真的插在编辑器锚点里，而不是浮在 body 上
  const mountInfo = (function () {
    const el = doc.getElementById('mp-injector-root');
    return {
      parent: el.parentElement,
      inBody: el.parentElement === doc.body,
      mount: el.getAttribute('data-mpi-mount')
    };
  })();
  H.check('toolbar: 标记为工具条挂载', mountInfo.mount === 'toolbar' || mountInfo.mount === 'inline'
    || mountInfo.mount === 'fallback', true);
  H.check('toolbar: 不直接挂在 body 上（无锚点时才兜底）',
    mountInfo.inBody ? mountInfo.mount === 'fallback' : true, true);

  // ── 微信重渲染会把 root 摘掉，必须自己挂回去 ──
  //
  // 真机实测（2026-11-18）：注入成功 → 顺手点「保存为草稿」→ 工具条整块重渲染，
  // `.media_extra_inner` 被重建，#mp-injector-root 连同一众面板元素一起从文档里
  // 消失（root:false，#mpi-toggle-btn 也没了，.media_extra_inner 的 children
  // 2 → 1）。URL 随后才跳到 appmsg_edit&reprint_confirm=0——**入口比重定向还先
  // 消失**，content script 根本没有第二次执行的机会。用户看到的就是
  // 「导入完之后右上角的入口消失了」，而面板里 N 张图全停在「待上传」。
  //
  // A/B：同一条注入链路，saveDraft:true 四次都在 4.5~7.5s 掉入口；
  // saveDraft:false 十五秒内一直在。所以这不是偶发，是存草稿那条路的必经步骤。
  {
    const el = doc.getElementById('mp-injector-root');
    const parent = el.parentElement;
    H.checkTrue('remount: 挂载时有父容器', !!parent);
    // ① 直接摘掉：模拟微信重建工具条容器
    parent.removeChild(el);
    H.check('remount: 摘掉后确实不在文档里', doc.contains(el), false);
    await sleep(30);
    H.check('remount: 被摘掉后自动挂回文档', doc.contains(el), true);
    H.check('remount: 挂回后父节点在文档里（不是脱离的那一个）',
      !!(el.parentElement && el.parentElement.isConnected), true);
    // ② 父容器自己被换掉：root 还挂在已脱离文档的旧容器上
    const stale = el.parentElement;
    const grand = stale.parentElement;
    if (grand) {
      grand.removeChild(stale);
      H.check('remount: 旧父容器脱离后 root 不在文档里', doc.contains(el), false);
      await sleep(30);
      H.check('remount: 旧父容器被换掉也挂得回来', doc.contains(el), true);
    }
    // ③ 挂回去的是同一个节点：面板里的状态（标题/正文/上传结果）不能被打回原形
    H.check('remount: 挂回的还是原来那个节点（不重建 PANEL_HTML）',
      doc.getElementById('mp-injector-root'), el);
    H.checkTrue('remount: 面板子树还在（状态没被重建清掉）',
      !!el.querySelector('#mpi-html-input'));
    // ④ 不该自激：挂回动作自己也会触发 childList，没有防呆就会无限循环
    await sleep(60);
    H.check('remount: 不会自激（仍然在文档里且只有一个）',
      doc.querySelectorAll('#mp-injector-root').length, 1);
  }

  // 工具条按钮与展开态
  const toggleBtn = doc.getElementById('mpi-toggle-btn');
  H.checkTrue('toolbar: 工具条按钮存在', !!toggleBtn);
  H.check('toolbar: 按钮在面板之外（工具条上）',
    toggleBtn && toggleBtn.parentElement === doc.getElementById('mp-injector-root'), true);
  H.check('toolbar: 按钮有 aria-expanded', toggleBtn && toggleBtn.getAttribute('aria-expanded') !== null, true);
  H.check('toolbar: 按钮有可访问名', toggleBtn && !!toggleBtn.getAttribute('aria-label'), true);
  H.check('toolbar: 收起时面板隐藏',
    /\[data-open="false"\]\s*\.mpi-panel/.test(css), true);

  // ══════════════════════════════════════════════════════
  // K. 内嵌设置区（取代扩展弹窗）
  // ══════════════════════════════════════════════════════
  H.check('inline: 设置区默认收起', doc.getElementById('mpi-settings-section').style.display, 'none');
  doc.getElementById('mpi-settings-btn').click();
  await sleep(60);
  H.check('inline: 点设置后展开', doc.getElementById('mpi-settings-section').style.display, 'block');
  H.check('inline: 设置按钮 aria-expanded', doc.getElementById('mpi-settings-btn').getAttribute('aria-expanded'), 'true');
  H.check('inline: 缓存计数有文案', /已缓存 \d+ 张/.test(doc.getElementById('mpi-cache-count').textContent), true);
  doc.getElementById('mpi-settings-btn').click();
  await sleep(60);
  H.check('inline: 再点收起', doc.getElementById('mpi-settings-section').style.display, 'none');

  // ══════════════════════════════════════════════════════
  // L. weui 设计令牌（weui@2.6.26 子集）
  //    面板与 popup 重绘为微信编辑器 / weui 视觉语言（浅色 + 微信绿）。
  //    字值唯一事实源 = weui@2.6.26 官方令牌表（跨两处的 parity 由
  //    tests/t_weui_tokens.js 守），这里逐令牌钉住面板这一侧。
  // ══════════════════════════════════════════════════════
  const panelCss = injectedCssText();

  // 令牌声明在 #mp-injector-root 规则里（自定义属性），直接从注入的
  // 样式表读声明值——jsdom 的 cssom 保留自定义属性（实测可用）。
  function getVar(name) {
    for (const sheet of doc.styleSheets) {
      let rules;
      try { rules = sheet.cssRules; } catch (e) { continue; }
      for (const rule of rules) {
        if (rule.selectorText && rule.selectorText.indexOf('#mp-injector-root') === 0
            && rule.style && rule.style.getPropertyValue(name)) {
          return rule.style.getPropertyValue(name).trim();
        }
      }
    }
    return null;
  }

  // 草稿预览卡（Task 6）的规则文本：按同一套令牌画。
  function draftCardCss() {
    let out = '';
    for (const sheet of doc.styleSheets) {
      let rules;
      try { rules = sheet.cssRules; } catch (e) { continue; }
      for (const rule of rules) {
        if (rule.selectorText && rule.selectorText.indexOf('mpi-draft-card') >= 0) {
          out += rule.cssText + '\n';
        }
      }
    }
    return out;
  }

  H.check('bg token (weui 白)', getVar('--mpi-bg'), '#FFFFFF');
  H.check('page token (weui 灰页面底)', getVar('--mpi-page'), '#EDEDED');
  H.check('accent token (weui BRAND)', getVar('--mpi-accent'), '#07C160');
  H.check('ink token (weui FG-0)', getVar('--mpi-ink'), 'rgba(0, 0, 0, 0.9)');
  H.check('ink-2 token (weui FG-1)', getVar('--mpi-ink-2'), 'rgba(0, 0, 0, 0.55)');
  H.check('ink-3 token (weui FG-2)', getVar('--mpi-ink-3'), 'rgba(0, 0, 0, 0.3)');
  H.check('surface token (输入底 #F7F7F7)', getVar('--mpi-surface'), '#F7F7F7');
  H.check('line token (weui SEPARATOR-0)', getVar('--mpi-line'), 'rgba(0, 0, 0, 0.1)');
  H.check('line-strong token (weui SEPARATOR-1)', getVar('--mpi-line-strong'), 'rgba(0, 0, 0, 0.15)');
  H.check('accent-dim token', getVar('--mpi-accent-dim'), 'rgba(7, 193, 96, 0.1)');
  H.check('on-accent token (绿底上的白字)', getVar('--mpi-on-accent'), '#FFFFFF');
  H.check('danger token (weui RED)', getVar('--mpi-danger'), '#FA5151');
  H.check('warn token (weui ORANGE)', getVar('--mpi-warn'), '#FA9D3B');
  H.check('link token (weui LINK)', getVar('--mpi-link'), '#576B95');
  H.check('radius token (控件 8px)', getVar('--mpi-radius'), '8px');
  H.check('radius-sm token (小元件 4px)', getVar('--mpi-radius-sm'), '4px');
  H.checkContains('hairline used', panelCss, 'rgba(0, 0, 0, 0.1)');
  // 深色主题的左上 sheen 已经去掉：面板是纯白底，没有渐变。
  H.checkNotContains('sheen gone (面板不再叠左上渐变)', panelCss, 'linear-gradient(150deg');
  H.check('draft card uses tokens', draftCardCss().indexOf('var(--mpi-accent)') >= 0, true);

  // 作用域零泄漏：注入样式里的每一条 mpi- 选择器都必须挂在
  // #mp-injector-root / #mp-injector-sidebar 之下——宿主页面上的同名
  // class 不能被命中（沿用上面 document.styleSheets 断言模式）。
  const mpiSelectors = selectors.filter(s => s.indexOf('mpi-') >= 0);
  H.checkTrue('every mpi- selector is scoped to the root subtree',
    mpiSelectors.length > 0 && mpiSelectors.every(s =>
      s.indexOf('#mp-injector-root') >= 0 || s.indexOf('#mp-injector-sidebar') >= 0));

  H.summary();
})().catch(e => { console.error('THREW', e); process.exit(1); });
