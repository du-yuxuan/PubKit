// P5 注入契约扩展：injectNow / mp_injector_pending / __mpInjector.inject 的
// title 与 autoInject 接线。与 t_bridge.js（旧格式 pending）互补：这里覆盖
// 带 title 的新契约与 autoInject 自动注入，t_bridge.js 锁住旧格式不变。
//
// ★ draft 槽的 autoInject 契约（2026-11-08 改）★
// 判据是 **`autoInject !== 'manual'`**，不是 `autoInject === true`：
//   · draft 槽默认**自动注入正文**（native 稿件 = 用户按了「把这篇发进去」；
//     旧行为 autoInject:false 会让 push 完正文永远不进编辑器——当时用户报
//     的现象，见 service-worker.js handleDraft 与 content.js wantsAutoInject，
//     以及 docs/PUBKIT_PROTOCOL.md §五.4）；
//   · 只有槽里写字符串 'manual' 才是「等用户点一键填入」。
//
// 所以本文件里凡是**要手动填入**的槽一律写 autoInject:'manual'；
// 写 false 会被当成自动注入（卡片渲染即填入），测不到手动路径。
const H = require('./harness.js');
const sleep = ms => new Promise(r => setTimeout(r, ms));

// Capture the two onMessage listeners registered by content.js so the message
// bridge can be driven directly, like t_bridge.js does. The listeners must be
// captured from a FRESH window: content.js returns early when #mp-injector-root
// already exists, so re-loading the same window registers nothing.
function freshWindow() {
  const win = H.makeDom();
  const handlers = [];
  win.chrome.runtime.onMessage.addListener = fn => handlers.push(fn);
  H.load(win, '../plugin/content/content.js');
  const ta = win.document.createElement('textarea');
  ta.id = 'title';
  win.document.body.appendChild(ta);
  return { win, handlers, ta };
}

async function fireMessage(handlers, msg) {
  let resp = null;
  handlers.forEach(h => h(msg, {}, r => { if (r) resp = r; }));
  await sleep(600);
  return resp;
}

(async () => {
  // ── 1. injectNow with an explicit title ──
  {
    const { win: w1, handlers: h, ta: ta1 } = freshWindow();
    const resp = await fireMessage(h, {
      action: 'injectNow', html: '<p>with-title</p>', title: '来自桥接层的标题'
    });
    H.check('injectNow with title reports injected', resp && resp.injected, true);
    H.check('explicit title wins over sidebar field', ta1.value, '来自桥接层的标题');
    H.checkContains('body injected with title', w1.__pm.innerHTML, 'with-title');
    H.check('sidebar title field left alone', w1.document.getElementById('mpi-title-input').value, '');
  }

  // ── 2. injectNow without a title falls back to the sidebar input ──
  {
    const { win: w2, handlers: h, ta: ta2 } = freshWindow();
    w2.document.getElementById('mpi-title-input').value = '面板手填标题';
    const resp = await fireMessage(h, { action: 'injectNow', html: '<p>no-title</p>' });
    H.check('legacy injectNow still injects', resp && resp.injected, true);
    H.check('no title -> panel field used', ta2.value, '面板手填标题');
    H.checkContains('legacy body injected', w2.__pm.innerHTML, 'no-title');
  }

  // ── 3. pending with autoInject injects itself ──
  {
    const w3 = H.makeDom();
    H.load(w3, '../plugin/content/content.js');
    const ta3 = w3.document.createElement('textarea');
    ta3.id = 'title';
    w3.document.body.appendChild(ta3);
    const pending = { html: '<p>auto-injected</p>', title: '排队文章标题', autoInject: true };
    w3.__storageListeners.forEach(fn => fn({ mp_injector_pending: { newValue: pending } }, 'local'));
    await sleep(900);
    H.checkContains('autoInject body reached the editor', w3.__pm.innerHTML, 'auto-injected');
    H.check('autoInject title written to textarea', ta3.value, '排队文章标题');
    H.check('pending consumed', w3.__store.mp_injector_pending, undefined);
  }

  // ── 4. legacy pending {html} only fills the sidebar ──
  {
    const w4 = H.makeDom();
    H.load(w4, '../plugin/content/content.js');
    const ta4 = w4.document.createElement('textarea');
    ta4.id = 'title';
    w4.document.body.appendChild(ta4);
    w4.__storageListeners.forEach(fn => fn(
      { mp_injector_pending: { newValue: { html: '<p>legacy</p>' } } }, 'local'
    ));
    await sleep(900);
    H.check('legacy pending fills textarea', w4.document.getElementById('mpi-html-input').value, '<p>legacy</p>');
    H.check('legacy pending does NOT auto-inject', w4.__pm.innerHTML.indexOf('legacy') < 0, true);
    H.check('legacy pending leaves title alone', ta4.value, '');
    H.check('legacy pending consumed', w4.__store.mp_injector_pending, undefined);
  }

  // ── 5. __mpInjector.inject(html, title) honours the second argument ──
  {
    const w5 = H.makeDom();
    H.load(w5, '../plugin/content/content.js');
    const ta5 = w5.document.createElement('textarea');
    ta5.id = 'title';
    w5.document.body.appendChild(ta5);
    const r = await w5.__mpInjector.inject('<p>debug-inject</p>', '调试注入标题');
    await sleep(300);
    H.check('inject(html, title) returns true', r, true);
    H.check('debug API title applied', ta5.value, '调试注入标题');
    H.checkContains('debug API body injected', w5.__mpInjector.getEditorContent(), 'debug-inject');

    // 不传 title 时仍走输入框回退，行为与旧版一致。
    const r2 = await w5.__mpInjector.inject('<p>second</p>');
    await sleep(300);
    H.check('inject without title still injects', r2, true);
    H.check('title untouched by the no-title call', ta5.value, '调试注入标题');
    H.checkContains('second debug inject landed', w5.__mpInjector.getEditorContent(), 'second');
  }

  // ── 6. 回退路径必须拦下含 SVG 交互的产物 ──
  //
  // 背景（2026-10-28）：JSAPI 不可用时会回退到 execCommand('insertHTML')，
  // 而那条路走 ProseMirror 的 schema 解析 —— schema 不认 <svg>，
  // 整棵 SVG 子树被丢弃（真机实测：svg/foreignObject/animate 全部归零）。
  //
  // 结果是「文字摊平成正文、图竖排、交互全失效」的**静默坏内容**。
  // 所以回退路径要主动拦下并报错，而不是让它写进去。
  {
    const w6 = H.makeDom();
    w6.chrome.runtime.sendMessage = (msg, cb) => {
      // 模拟 JSAPI 不可用
      if (cb) cb(undefined);
      return true;
    };
    H.load(w6, '../plugin/content/content.js');
    const ta6 = w6.document.createElement('textarea');
    ta6.id = 'title';
    w6.document.body.appendChild(ta6);

    const svgHtml = '<svg viewBox="0 0 750 100" width="677" height="100">' +
      '<foreignObject x="0" y="0" width="750" height="100"><p>x</p></foreignObject></svg>';
    let threw = null;
    try {
      await w6.__mpInjector.inject(svgHtml, 'SVG 交互');
    } catch (e) {
      threw = e;
    }
    await sleep(200);
    H.checkTrue('回退路径遇到 SVG 交互产物时抛错（不静默写坏内容）',
      !!threw, threw && threw.message);
    H.checkNotContains('含 SVG 的内容没有写进正文区',
      w6.__pm.innerHTML, 'foreignObject');

    // 纯 HTML 产物照旧能走回退路径
    const r = await w6.__mpInjector.inject('<p>plain html</p>', '纯 HTML');
    await sleep(200);
    H.check('纯 HTML 产物仍可走回退路径注入', r, true);
    H.checkContains('纯 HTML 内容确实进去了', w6.__pm.innerHTML, 'plain html');
  }

  // ── 7. 同一份产物的两条路径只能注入一次 ──
  //
  // 背景（2026-10-29 真机报「正确版本前面还有一个失败版本」）：
  // 同一份 pending 产物有两条消费路径——
  //   ① 启动期 chrome.storage.local.get(null) 快照 → boot() 后 pickUp 捡回
  //   ② storage.onChanged 广播
  // 两条都入队就是两次注入，而官方 mp_editor_insert_html 是**追加**语义，
  // 于是同一篇内容在正文里出现两遍。
  //
  // 旧代码在注入**完成后**才记去重指纹，可注入前要跑完图片上传（十几张图
  // 好几秒）——那个窗口里第二条路照样入队。修法是「入队即认领」。
  //
  // 这里把两条路都逼出来：先让快照读到产物（load 前写进 store），
  // boot 注入完再手动补一次 onChanged。无论先后，只允许注入一次。
  {
    const w7 = H.makeDom();
    w7.__jsApi.available = true;   // 官方通道可用，注入追加进 __pm
    const payload = {
      html: '<svg viewBox="0 0 750 100" width="677" height="100">' +
        '<foreignObject x="0" y="0" width="750" height="100"><p>x</p></foreignObject></svg>',
      title: '重复注入', autoInject: true, targetTabId: 1
    };
    const KEY = 'mp_injector_pending:1';
    w7.__store[KEY] = payload;
    H.load(w7, '../plugin/content/content.js');
    // 等 boot() 挂载 + 快照那条路把内容注入完
    await sleep(4000);
    const afterFirst = w7.__pm.innerHTML.split('foreignObject').length - 1;
    // 再补一次 onChanged（SW 写得晚、监听器先注册的那条路）
    w7.__storageListeners.forEach(function (fn) {
      fn({ [KEY]: { newValue: payload } }, 'local');
    });
    await sleep(4000);
    const afterSecond = w7.__pm.innerHTML.split('foreignObject').length - 1;
    H.check('快照路径注入了内容', afterFirst >= 1, true);
    H.check('onChanged 那条路没有造成第二次注入', afterSecond, afterFirst);
    H.check('注入只走官方 JSAPI，没有走 execCommand 回退',
      w7.__execCommands.filter(c => c.cmd === 'insertHTML').length, 0);
  }

  // ── 8. 官方 JSAPI 迟到时要等它，不能放弃也不能走回退 ──
  //
  // 2026-10-29 实测：真机的编辑器是页面加载后才挂 window.__MP_Editor_JSAPI__ 的，
  // content script（document_idle）比它早。旧代码一发现「没有 API」就判死 ——
  // 含 SVG 的产物抛错、纯 HTML 的走 execCommand，两种都让用户觉得「导入失败了」。
  // 现在要先轮询等它（15s 预算）。
  {
    const w8 = H.makeDom();
    let jsApiCalls = 0;
    // 前两次调用回「页面还没挂上 API」，第三次才挂上并真的插入
    w8.chrome.runtime.sendMessage = (msg, cb) => {
      if (msg && msg.type === 'editorApiCall') {
        jsApiCalls++;
        if (jsApiCalls < 3) { if (cb) cb({ ok: false, why: 'no-api' }); return; }
        if (msg.apiName === 'mp_editor_insert_html' && w8.__pm) {
          w8.__pm.innerHTML += (msg.apiParam && msg.apiParam.html) || '';
        }
        if (cb) cb({ ok: true, res: {} });
        return;
      }
      if (cb) cb(undefined);
      return true;
    };
    H.load(w8, '../plugin/content/content.js');
    const ta8 = w8.document.createElement('textarea');
    ta8.id = 'title';
    w8.document.body.appendChild(ta8);

    let threw = null;
    const svgHtml = '<svg viewBox="0 0 750 100" width="677" height="100">' +
      '<foreignObject x="0" y="0" width="750" height="100"><p>迟到的 API</p></foreignObject></svg>';
    try {
      await w8.__mpInjector.inject(svgHtml, 'JSAPI 迟到');
    } catch (e) { threw = e; }
    await sleep(500);
    H.check('JSAPI 迟到但最终挂上 → 注入成功（不抛错）', threw, null);
    H.checkContains('内容确实通过官方通道落地', w8.__pm.innerHTML, 'foreignObject');
    H.checkTrue('确实重试过（不是一次就中）', jsApiCalls >= 3);
    H.check('没有退而求其次走 execCommand',
      w8.__execCommands.filter(c => c.cmd === 'insertHTML').length, 0);
  }

  // ── 9. draft 槽 → 预览卡渲染、不自动注入；点「一键填入」才注入一次 ──
  //
  // Task 6：native messaging 草稿路由（SW handleDraft）写出的槽带
  // `draft:true` 与 `plan`（fill-rules 的规则填充计划：封面/标签/图片计数/
  // notes）。消费侧必须**只渲染预览卡**——用户看过之后点 `#mpi-draft-fill`
  // 才注入正文；自动注入会把用户没审过的内容直接写进编辑器。
  // 槽在填入成功后才移除（失败留着重试），badge 由 SW 靠 storage 重算，
  // content 侧不发任何完成消息。
  {
    const w9 = H.makeDom();
    // 清掉假编辑器自带的占位内容（78 字符）：下面「注入前正文为空」的判据是
    // 长度 < 50，占位本身超门槛——与 draft 行为无关，先清掉才干净。
    // （content.js 每次注入都重新 querySelector('.ProseMirror')，清引用不变。）
    w9.__pm.innerHTML = '';
    H.load(w9, '../plugin/content/content.js');
    const doc = w9.document;
    const draft = {
      html: '<h1>规则标题</h1><p>正文内容</p>',
      title: '规则标题',
      autoInject: 'manual',
      draft: true,
      targetTabId: 1,
      plan: {
        platform: 'wechat',
        title: '规则标题',
        html: '<h1>规则标题</h1><p>正文内容</p>',
        cover: { url: 'https://mmbiz.qpic.cn/mmbiz_png/cover/640' },
        images: [{ url: 'https://mmbiz.qpic.cn/mmbiz_png/cover/640' }],
        tags: ['公众号', '排版'],
        text: null,
        notes: []
      }
    };
    // 槽先真的写进 storage（SW 就是这么投递的）：onChanged 只是广播，
    // 不落 store 的话「槽被消费」的断言是空过的（store 里本来就没有）。
    w9.__store['mp_injector_pending:1'] = draft;
    w9.__storageListeners.forEach(fn => fn({ 'mp_injector_pending:1': { newValue: draft } }, 'local'));
    await sleep(900);
    // draft 槽 → 预览卡渲染，编辑器仍空
    H.check('draft card shown', doc.getElementById('mpi-draft-card') !== null, true);
    H.check('draft title in card', doc.querySelector('[data-mpi-draft-title]').textContent, '规则标题');
    H.checkContains('draft cover in card',
      (doc.querySelector('[data-mpi-draft-cover] img') || {}).src, 'mmbiz.qpic.cn');
    H.checkContains('draft tags in card',
      doc.querySelector('[data-mpi-draft-tags]').textContent, '公众号');
    H.checkContains('draft image count in card',
      doc.querySelector('[data-mpi-draft-images]').textContent, '1');
    H.check('draft notes empty when no notes', doc.querySelector('[data-mpi-draft-notes]').textContent, '');
    H.check('editor empty before fill', w9.__pm.innerHTML.length < 50, true);
    H.check('draft card state is pending',
      doc.getElementById('mpi-draft-card').getAttribute('data-mpi-draft-state'), 'pending');
    // 点填入 → 注入一次 + 槽被消费
    doc.getElementById('mpi-draft-fill').click();
    await sleep(600);
    H.checkContains('injected after fill', w9.__pm.innerHTML, '正文内容');
    H.check('slot consumed', w9.__store['mp_injector_pending:1'], undefined);
    // 同一张卡切状态（不弹窗）：按钮禁用 + 「已填入，待发布」
    H.check('draft card state is filled',
      doc.getElementById('mpi-draft-card').getAttribute('data-mpi-draft-state'), 'filled');
    H.checkContains('filled status text',
      doc.getElementById('mpi-draft-card').textContent, '已填入，待发布');
    H.check('fill button disabled after fill', doc.getElementById('mpi-draft-fill').disabled, true);
    // 再点也不会二次注入（官方 API 是追加语义，重复点会出两份内容）
    doc.getElementById('mpi-draft-fill').click();
    await sleep(300);
    H.check('second click does not re-inject',
      w9.__pm.innerHTML.split('正文内容').length - 1, 1);
  }

  // ── 10. 旧格式 draft 槽（无 plan）降级：只显示标题 + 预览信息不可用 ──
  //
  // 兼容旧版 SW 写出的槽（Task 5 之前的格式没有 plan）：预览卡不能崩，
  // 只显示标题并说明「预览信息不可用」，填入照常可用。
  {
    const w10 = H.makeDom();
    w10.__pm.innerHTML = '';
    H.load(w10, '../plugin/content/content.js');
    const doc = w10.document;
    const legacy = {
      html: '<p>旧格式正文</p>', title: '旧格式标题',
      autoInject: 'manual', draft: true, targetTabId: 1
    };
    w10.__store['mp_injector_pending:1'] = legacy;
    w10.__storageListeners.forEach(fn => fn({
      'mp_injector_pending:1': { newValue: legacy }
    }, 'local'));
    await sleep(900);
    H.check('legacy draft card shown', doc.getElementById('mpi-draft-card') !== null, true);
    H.check('legacy draft title in card',
      doc.querySelector('[data-mpi-draft-title]').textContent, '旧格式标题');
    H.checkContains('legacy draft shows unavailable notice',
      doc.querySelector('[data-mpi-draft-notes]').textContent, '预览信息不可用');
    H.check('legacy draft editor still empty', w10.__pm.innerHTML.length, 0);
    doc.getElementById('mpi-draft-fill').click();
    await sleep(600);
    H.checkContains('legacy draft filled on click', w10.__pm.innerHTML, '旧格式正文');
    H.check('legacy draft slot consumed', w10.__store['mp_injector_pending:1'], undefined);
  }

  // ── 11. 填入失败：卡片标 failed、槽不消费；恢复后可重试 ──
  //
  // 注入失败（编辑器区找不到之类）时不能消费槽——稿件留在 storage 里，
  // 刷新页面或重新到达都能再试；卡片切 failed 且按钮仍可点（文案就是
  // 「可重试」，拦住重试等于骗人）。
  {
    const w11 = H.makeDom();
    H.load(w11, '../plugin/content/content.js');
    const doc = w11.document;
    const pm = w11.__pm;
    const retryPayload = {
      html: '<p>重试正文</p>', title: '重试标题', autoInject: 'manual',
      draft: true, targetTabId: 1,
      plan: { platform: 'wechat', title: '重试标题', html: '<p>重试正文</p>', cover: null, images: [], tags: [], text: null, notes: [] }
    };
    w11.__store['mp_injector_pending:1'] = retryPayload;
    w11.__storageListeners.forEach(fn => fn({
      'mp_injector_pending:1': { newValue: retryPayload }
    }, 'local'));
    await sleep(900);
    const card = doc.getElementById('mpi-draft-card');
    // 把正文区摘掉：injectHTML 找不到编辑器 → injectNow 返回 false
    pm.remove();
    doc.getElementById('mpi-draft-fill').click();
    await sleep(500);
    H.check('fill failure marks card failed', card.getAttribute('data-mpi-draft-state'), 'failed');
    H.check('fill failure keeps the slot (retryable)', w11.__store['mp_injector_pending:1'] !== undefined, true);
    // 编辑器恢复 → 再点一次 → 成功
    w11.document.body.appendChild(pm);
    doc.getElementById('mpi-draft-fill').click();
    await sleep(600);
    H.check('retry after recovery fills', card.getAttribute('data-mpi-draft-state'), 'filled');
    H.check('retry consumes the slot', w11.__store['mp_injector_pending:1'], undefined);
    H.checkContains('retry injected content', w11.__pm.innerHTML, '重试正文');
  }

  // ── 12. 并发双击：注入异步窗口内的第二次点击不能再注入一份 ──
  //
  // 2026-11-02 评审发现：防重入守卫只在 handler 入口同步执行，而 injectNow
  // 是异步的（processHtmlInput 要等图片上传，窗口可达数秒）。这期间第二次
  // 点击看到的状态还是 pending，穿过守卫再跑一遍 injectNow——官方
  // mp_editor_insert_html 是**追加**语义，正文出现两份内容。「点填入只注入
  // 一次」覆盖并发双击，不只是顺序重复点（block 9 锁的是后者）。
  {
    const w12 = H.makeDom();
    w12.__jsApi.available = true;
    let insertCalls = 0;
    // 让官方通道慢返回：insert 延迟 800ms 才落进正文——模拟真机图片上传
    // 那个数秒级异步窗口。
    w12.__jsApi.responder = function (msg) {
      if (msg && msg.apiName === 'mp_editor_insert_html') {
        insertCalls++;
        return new Promise(function (resolve) {
          setTimeout(function () {
            if (w12.__pm) w12.__pm.innerHTML += (msg.apiParam && msg.apiParam.html) || '';
            resolve({ ok: true, res: {} });
          }, 800);
        });
      }
      return { ok: true, res: {} };
    };
    H.load(w12, '../plugin/content/content.js');
    const doc = w12.document;
    const payload = {
      html: '<p>并发正文</p>', title: '并发标题', autoInject: 'manual',
      draft: true, targetTabId: 1,
      plan: { platform: 'wechat', title: '并发标题', html: '<p>并发正文</p>', cover: null, images: [], tags: [], text: null, notes: [] }
    };
    w12.__store['mp_injector_pending:1'] = payload;
    w12.__storageListeners.forEach(fn => fn({ 'mp_injector_pending:1': { newValue: payload } }, 'local'));
    await sleep(900);
    // 并发双击：第一次 click 后**不等完成**立刻第二次 click
    doc.getElementById('mpi-draft-fill').click();
    doc.getElementById('mpi-draft-fill').click();
    await sleep(2500);
    H.check('并发双击：正文只有一份', w12.__pm.innerHTML.split('并发正文').length - 1, 1);
    H.check('并发双击：官方插入只调一次', insertCalls, 1);
    H.check('并发双击：卡片最终是 filled',
      doc.getElementById('mpi-draft-card').getAttribute('data-mpi-draft-state'), 'filled');
    H.check('并发双击：槽被消费', w12.__store['mp_injector_pending:1'], undefined);
  }

  H.summary();
})().catch(e => { console.error('THREW', e); process.exit(1); });