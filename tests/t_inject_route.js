// 注入链路回归：面板元素缺失不得让注入崩掉 + 写入路径阶梯的判定与证据。
//
// 背景（2026-11-08 16:56 真机回执）：
//   state=inject_failed, detail="注入失败：Cannot read properties of null
//   (reading 'classList')"
// 根因是渲染层（装饰步骤）在 document.getElementById('mp-injector-sidebar')
// 返回 null 时读了 .classList —— 微信 SPA 重渲染会把我们的 root 整个摘出
// 文档。那一步崩掉之后，真正的写入路径（组件 setContent / ProseMirror /
// 官方 JSAPI）根本没机会跑。
//
// 这里锁住两件事：
//   ① 面板元素缺失 / root 脱离文档 → 注入照常完成，且回执写明缺了哪个选择器；
//   ② 写入路径必须**证明正文真的变了**（前后长度 + 开头片段），
//      「接口回成功但正文没变」不算成功，要落到下一条路。
const H = require('./harness.js');
const sleep = ms => new Promise(r => setTimeout(r, ms));

function load(win) {
  H.load(win, '../plugin/content/content.js');
  const ta = win.document.createElement('textarea');
  ta.id = 'title';
  win.document.body.appendChild(ta);
  return ta;
}

function draftResult(win) {
  return win.__sent.filter(m => m && m.type === 'draftResult');
}

async function runDraft(win, payload) {
  win.__store['mp_injector_pending:1'] = payload;
  win.__storageListeners.forEach(fn => fn({ 'mp_injector_pending:1': { newValue: payload } }, 'local'));
}

(async () => {
  // ── 1. root 被摘出文档（SPA 重渲染）→ 注入不能再崩 ──
  {
    const w = H.makeDom();
    w.__jsApi.available = true;
    load(w);
    // 模拟微信重渲染：把我们的 root 从文档里摘掉。
    // 此时 document.getElementById('mp-injector-sidebar') === null，
    // 但 root.querySelector(...) 照样找得到面板。
    const root = w.document.getElementById('mp-injector-root');
    H.check('前置：面板原本在文档里', !!w.document.getElementById('mp-injector-sidebar'), true);
    root.remove();
    H.check('前置：摘掉后 getElementById 拿不到面板',
      w.document.getElementById('mp-injector-sidebar'), null);

    const r = await w.__mpInjector.inject('<p>after-detach</p>', '摘掉 root 后注入');
    await sleep(300);
    H.check('root 脱离文档后注入不抛错且成功', r, true);
    H.checkContains('正文确实写进去了', w.__pm.innerHTML, 'after-detach');
  }

  // ── 2. 面板元素真的缺失 → 注入照常，回执写明缺了哪个选择器 ──
  {
    const w = H.makeDom();
    w.__jsApi.available = true;
    load(w);
    const sidebar = w.document.getElementById('mp-injector-sidebar');
    sidebar.remove();

    const payload = {
      html: '<p>面板缺失也要注入</p>',
      title: '缺失选择器',
      autoInject: true,
      draft: true,
      draftId: 'route-missing-sidebar',
      targetTabId: 1,
      plan: { platform: 'wechat', title: '缺失选择器', html: '<p>面板缺失也要注入</p>', cover: null, images: [], tags: [], text: null, notes: [] }
    };
    await runDraft(w, payload);
    await sleep(2000);

    const results = draftResult(w);
    H.check('面板缺失时仍然回报注入结果', results.length, 1);
    H.check('面板缺失时注入成功', results[0] && results[0].payload.ok, true);
    H.checkContains('正文照常落地', w.__pm.innerHTML, '面板缺失也要注入');
    H.checkContains('回执 detail 写明缺失的选择器',
      (results[0] && results[0].payload.detail) || '', 'mp-injector-sidebar');
    H.checkContains('回执 missing 字段带选择器名',
      (results[0] && results[0].payload.missing) || '', 'mp-injector-sidebar');
  }

  // ── 3. 第 1 条路（组件 setContent）：注入前后长度对比进回执 ──
  {
    const w = H.makeDom();
    w.__editorOp.available = true;
    load(w);
    const html = '<section data-block="1" mp-style-type="1"><p>setContent 正文</p></section>';
    const payload = {
      html: html, title: 'setContent', autoInject: true, draft: true,
      draftId: 'route-1', targetTabId: 1,
      plan: { platform: 'wechat', title: 'setContent', html: html, cover: null, images: [], tags: [], text: null, notes: [] }
    };
    const beforeLen = w.__pm.innerHTML.length;
    await runDraft(w, payload);
    await sleep(3500);

    const results = draftResult(w);
    const p = (results[0] && results[0].payload) || {};
    H.check('第 1 条路：注入成功', p.ok, true);
    H.checkContains('正文落进编辑器', w.__pm.innerHTML, 'setContent 正文');
    H.checkContains('回执写明走的是第 1 条路', p.path || '', '第 1 条路');
    H.checkContains('回执带注入前后长度对比', p.path || '', '正文长度 ' + beforeLen + ' → ' + w.__pm.innerHTML.length);
    H.checkContains('回执带硬证据（data-block）', p.path || '', 'data-block');
    H.checkContains('回执带开头片段', p.path || '', '开头「');
  }

  // ── 4. 「接口回成功但正文没变」不算成功，落到下一条路 ──
  {
    const w = H.makeDom();
    w.__editorOp.available = true;
    // 主世界通道一律回「成功」，但正文一个字都没改。
    w.__editorOp.responder = function (msg) {
      if (msg.op === 'describe') {
        return { ok: true, editors: [{ global: '__mpTitleEditor', inBody: true, hasSetContent: true, hasGetView: true }], apiNames: [] };
      }
      if (msg.op === 'read') {
        const h = w.__pm.innerHTML || '';
        return { ok: true, sources: { bodyDom: { len: h.length, head: h.slice(0, 160), hasMarker: false } } };
      }
      return { ok: true, editorGlobal: '__mpTitleEditor', called: true };
    };
    // 官方 JSAPI 是通的：只有它真的写进正文。
    w.__jsApi.available = true;
    w.__jsApi.responder = function (msg) {
      if (msg.apiName === 'mp_editor_insert_html') {
        w.__pm.innerHTML += (msg.apiParam && msg.apiParam.html) || '';
      }
      return { ok: true, res: {} };
    };
    load(w);

    const r = await w.__mpInjector.inject('<p>第 3 条路兜底</p>', '假成功');
    await sleep(300);
    H.check('前两条路「假成功」不拦注入', r, true);
    H.checkContains('正文由第 3 条路写入', w.__pm.innerHTML, '第 3 条路兜底');
    const p = w.__mpInjector.getState();
    H.checkContains('回执记录走的是第 3 条路', p.lastInjectPath || '', '第 3 条路');
  }

  // ── 5. 官方 api 名枚举：非文档名字也要试 ──
  {
    const w = H.makeDom();
    w.__editorOp.available = true;
    w.__editorOp.responder = function (msg) {
      if (msg.op === 'describe') {
        // 没有可写的编辑器实例（①② 直接失败），但枚举出了真实 api 名。
        return { ok: true, editors: [], apiNames: ['mp_editor_replace_all'] };
      }
      if (msg.op === 'read') {
        const h = w.__pm.innerHTML || '';
        return { ok: true, sources: { bodyDom: { len: h.length, head: h.slice(0, 160), hasMarker: false } } };
      }
      return { ok: false, why: 'no-body-editor' };
    };
    w.__jsApi.available = true;
    w.__jsApi.responder = function (msg) {
      if (msg.apiName === 'mp_editor_replace_all') {
        w.__pm.innerHTML = (msg.apiParam && msg.apiParam.html) || '';
        return { ok: true, res: {} };
      }
      return { ok: false, why: 'err' };
    };
    load(w);

    const r = await w.__mpInjector.inject('<p>枚举出来的接口</p>', '枚举');
    await sleep(300);
    H.check('枚举出的 api 名可用时注入成功', r, true);
    H.checkContains('正文由枚举出的接口写入', w.__pm.innerHTML, '枚举出来的接口');
    H.checkContains('回执写明枚举出的接口名',
      w.__mpInjector.getState().lastInjectPath || '', 'mp_editor_replace_all');
  }

  // ── 6. 官方接口超时后迟到落地：等它落地，不能再写一遍 ──
  //
  // 根因（2026-11-22）：insert_html 超时后旧代码直接 continue 到
  // mp_editor_set_content（替换语义），而页面里的追加还在飞 → 正文两份。
  // 指纹要求正文 ≥80 字，下面所有用例共用这段足够长的正文。
  const LONG_BODY = '这是一段用于验证重复注入防护的正文，长度必须超过八十个字符，'
    + '否则指纹不会启用。为了让指纹稳定命中，正文里还会出现同一个标记，'
    + '并且首尾片段都要足够长。这是第三句话，用来把长度稳稳推过阈值。';
  function articleHtml(marker) {
    return '<section data-block="1" mp-style-type="1"><h1>' + marker + '</h1><p>' + LONG_BODY + '</p></section>';
  }

  {
    const w = H.makeDom();
    w.__jsApi.available = true;
    const html = articleHtml('LATE-LANDING-MARKER');
    let insertCalls = 0;
    let setCalls = 0;
    w.__jsApi.responder = function (msg) {
      if (msg.apiName === 'mp_editor_get_isready') return { ok: true, res: { isNew: true, isReady: true } };
      if (msg.apiName === 'mp_editor_get_content') return { ok: true, res: { content: w.__pm.innerHTML } };
      if (msg.apiName === 'mp_editor_insert_html') {
        insertCalls++;
        // 主世界回 timeout 之后，页面里的追加才真正落地。
        setTimeout(function () { w.__pm.innerHTML += (msg.apiParam && msg.apiParam.html) || ''; }, 1200);
        return { ok: false, why: 'timeout' };
      }
      if (msg.apiName === 'mp_editor_set_content') {
        setCalls++;
        w.__pm.innerHTML = (msg.apiParam && msg.apiParam.content) || '';
        return { ok: true, res: {} };
      }
      return { ok: false, why: 'err' };
    };
    w.__mpiLateWaitMs = 4000;
    load(w);

    const r = await w.__mpInjector.inject(html, '迟到落地');
    const count = w.__pm.innerHTML.split('LATE-LANDING-MARKER').length - 1;
    H.check('超时后迟到落地：inject 判成功', r, true);
    H.check('超时后迟到落地：正文只有一份', count, 1);
    H.check('超时后迟到落地：没有调用 set_content', setCalls, 0);
    H.check('超时后迟到落地：insert_html 只调一次', insertCalls, 1);
    H.checkContains('超时后迟到落地：回执写明迟到落地',
      w.__mpInjector.getState().lastInjectPath || '', '迟到落地');
  }

  // ── 7. 超时且窗口内不落地：必须停手，不能换 set_content / execCommand ──
  {
    const w = H.makeDom();
    w.__jsApi.available = true;
    const html = articleHtml('TIMEOUT-UNLANDED-MARKER');
    let setCalls = 0;
    w.__jsApi.responder = function (msg) {
      if (msg.apiName === 'mp_editor_get_isready') return { ok: true, res: { isNew: true, isReady: true } };
      if (msg.apiName === 'mp_editor_insert_html') return { ok: false, why: 'timeout' };
      if (msg.apiName === 'mp_editor_set_content') {
        setCalls++;
        w.__pm.innerHTML = (msg.apiParam && msg.apiParam.content) || '';
        return { ok: true, res: {} };
      }
      return { ok: false, why: 'err' };
    };
    w.__mpiLateWaitMs = 800;
    load(w);

    const r = await w.__mpInjector.inject(html, '超时未落地');
    H.check('超时未落地：inject 判失败', r, false);
    H.check('超时未落地：没有调用 set_content', setCalls, 0);
    H.check('超时未落地：没有走 execCommand', w.__execCommands.length, 0);
    H.checkContains('超时未落地：回执写明停止后续写入',
      w.__mpInjector.getState().lastInjectPath || '', '停止后续写入');
  }

  // ── 8. 正文预置：指纹命中就零写入直接成功 ──
  {
    const w = H.makeDom();
    w.__jsApi.available = true;
    const html = articleHtml('PREEXIST-MARKER');
    w.__pm.innerHTML = html;
    let insertCalls = 0;
    let setCalls = 0;
    w.__jsApi.responder = function (msg) {
      if (msg.apiName === 'mp_editor_get_isready') return { ok: true, res: { isNew: true, isReady: true } };
      if (msg.apiName === 'mp_editor_insert_html') {
        insertCalls++;
        w.__pm.innerHTML += (msg.apiParam && msg.apiParam.html) || '';
        return { ok: true, res: {} };
      }
      if (msg.apiName === 'mp_editor_set_content') {
        setCalls++;
        w.__pm.innerHTML = (msg.apiParam && msg.apiParam.content) || '';
        return { ok: true, res: {} };
      }
      return { ok: false, why: 'err' };
    };
    load(w);

    const r = await w.__mpInjector.inject(html, '预置正文');
    H.check('正文预置：inject 判成功', r, true);
    H.check('正文预置：insert_html 零调用', insertCalls, 0);
    H.check('正文预置：set_content 零调用', setCalls, 0);
    H.checkContains('正文预置：回执写明已在正文中',
      w.__mpInjector.getState().lastInjectPath || '', '已在正文中');
  }

  // ── 9. 并发两次 inject：串行锁 + 写前查重，只写一次 ──
  {
    const w = H.makeDom();
    w.__jsApi.available = true;
    const html = articleHtml('CONCURRENT-MARKER');
    let insertCalls = 0;
    w.__jsApi.responder = function (msg) {
      if (msg.apiName === 'mp_editor_get_isready') return { ok: true, res: { isNew: true, isReady: true } };
      if (msg.apiName === 'mp_editor_get_content') return { ok: true, res: { content: w.__pm.innerHTML } };
      if (msg.apiName === 'mp_editor_insert_html') {
        insertCalls++;
        w.__pm.innerHTML += (msg.apiParam && msg.apiParam.html) || '';
        return { ok: true, res: {} };
      }
      if (msg.apiName === 'mp_editor_set_content') {
        w.__pm.innerHTML = (msg.apiParam && msg.apiParam.content) || '';
        return { ok: true, res: {} };
      }
      return { ok: false, why: 'err' };
    };
    load(w);

    const results = await Promise.all([
      w.__mpInjector.inject(html, '并发A'),
      w.__mpInjector.inject(html, '并发B')
    ]);
    const count = w.__pm.innerHTML.split('CONCURRENT-MARKER').length - 1;
    H.check('并发两次：第一次成功', results[0], true);
    H.check('并发两次：第二次成功（查重跳过）', results[1], true);
    H.check('并发两次：insert_html 只调一次', insertCalls, 1);
    H.check('并发两次：正文只有一份', count, 1);
  }

  // ── 10. 正文已经两份：核对要报重复，且不再写第三份 ──
  {
    const w = H.makeDom();
    w.__jsApi.available = true;
    const html = articleHtml('DUP-MARKER');
    let setCalls = 0;
    w.__jsApi.responder = function (msg) {
      if (msg.apiName === 'mp_editor_get_isready') return { ok: true, res: { isNew: true, isReady: true } };
      if (msg.apiName === 'mp_editor_get_content') return { ok: true, res: { content: w.__pm.innerHTML } };
      if (msg.apiName === 'mp_editor_insert_html') {
        const h = (msg.apiParam && msg.apiParam.html) || '';
        w.__pm.innerHTML += h + h; // 模拟已发生的重复：一次调用落了两份
        return { ok: true, res: {} };
      }
      if (msg.apiName === 'mp_editor_set_content') {
        setCalls++;
        w.__pm.innerHTML = (msg.apiParam && msg.apiParam.content) || '';
        return { ok: true, res: {} };
      }
      return { ok: false, why: 'err' };
    };
    load(w);

    const r = await w.__mpInjector.inject(html, '正文两份');
    const state = w.__mpInjector.getState();
    H.check('正文两份：注入本身仍判成功', r, true);
    H.check('正文两份：getState 暴露 lastInjectDuplicate', state.lastInjectDuplicate, true);
    H.checkContains('正文两份：回执 path 标出重复份数',
      state.lastInjectPath || '', '⚠ 正文里出现 2 份');
    H.check('正文两份：没有调用 set_content', setCalls, 0);
  }

  // ── 11. P2-1：共享页眉/页脚（首尾 48 字相同、中段不同）不能误判「已有」 ──
  {
    const SHARED_HEAD_48 = 'SHARED-HEAD-0123456789-ABCDEFGHIJKLMNOPQRSTUVWXY';
    const SHARED_TAIL_48 = 'SHARED-TAIL-0123456789-ZYXWVUTSRQPONMLKJIHGFEDCB';
    const sharedFrameArticle = function (tag) {
      const mid = tag + '-MIDDLE-' + tag.repeat(30) + '-UNIQUE-' + tag;
      return SHARED_HEAD_48 + mid + SHARED_TAIL_48;
    };
    const htmlA = '<section data-block="1" mp-style-type="1"><p>'
      + sharedFrameArticle('ARTICLE-A') + '</p></section>';
    const htmlB = '<section data-block="1" mp-style-type="1"><p>'
      + sharedFrameArticle('ARTICLE-B') + '</p></section>';

    const w = H.makeDom();
    w.__jsApi.available = true;
    w.__pm.innerHTML = htmlA; // 正文里预置 A（首尾与 B 相同）
    let insertCalls = 0;
    w.__jsApi.responder = function (msg) {
      if (msg.apiName === 'mp_editor_get_isready') return { ok: true, res: { isNew: true, isReady: true } };
      if (msg.apiName === 'mp_editor_get_content') return { ok: true, res: { content: w.__pm.innerHTML } };
      if (msg.apiName === 'mp_editor_insert_html') {
        insertCalls++;
        w.__pm.innerHTML += (msg.apiParam && msg.apiParam.html) || '';
        return { ok: true, res: {} };
      }
      if (msg.apiName === 'mp_editor_set_content') {
        w.__pm.innerHTML = (msg.apiParam && msg.apiParam.content) || '';
        return { ok: true, res: {} };
      }
      return { ok: false, why: 'err' };
    };
    load(w);

    const r = await w.__mpInjector.inject(htmlB, '共享页眉页脚');
    H.check('P2-1 首尾相同中段不同：注入成功', r, true);
    H.check('P2-1 首尾相同中段不同：insert_html 写了一次', insertCalls, 1);
    H.checkContains('P2-1 首尾相同中段不同：正文含 B 的中段',
      w.__pm.innerHTML, 'ARTICLE-B-UNIQUE');
    H.check('P2-1 首尾相同中段不同：正文里 B 只有一份',
      w.__pm.innerHTML.split('ARTICLE-B-UNIQUE').length - 1, 1);
  }

  // ── 12. P2-3：短稿（<80 字）预置也要能查重，零写入 ──
  {
    const shortHtml = '<p>SHORT-PRESET-MARKER短稿正文用于验证八字阈值也会启用指纹。</p>';
    const w = H.makeDom();
    w.__jsApi.available = true;
    w.__pm.innerHTML = shortHtml;
    let insertCalls = 0;
    let setCalls = 0;
    w.__jsApi.responder = function (msg) {
      if (msg.apiName === 'mp_editor_get_isready') return { ok: true, res: { isNew: true, isReady: true } };
      if (msg.apiName === 'mp_editor_insert_html') {
        insertCalls++;
        w.__pm.innerHTML += (msg.apiParam && msg.apiParam.html) || '';
        return { ok: true, res: {} };
      }
      if (msg.apiName === 'mp_editor_set_content') {
        setCalls++;
        w.__pm.innerHTML = (msg.apiParam && msg.apiParam.content) || '';
        return { ok: true, res: {} };
      }
      return { ok: false, why: 'err' };
    };
    load(w);

    const r = await w.__mpInjector.inject(shortHtml, '短稿预置');
    H.check('P2-3 短稿预置：inject 判成功', r, true);
    H.check('P2-3 短稿预置：insert_html 零调用', insertCalls, 0);
    H.check('P2-3 短稿预置：set_content 零调用', setCalls, 0);
    H.checkContains('P2-3 短稿预置：回执写明已在正文中',
      w.__mpInjector.getState().lastInjectPath || '', '已在正文中');
  }

  // ── 13. P2-3：短稿超时、窗口后才落地、用户重试 → 重试必须查重跳过 ──
  {
    const shortHtml = '<p>SHORT-RETRY-MARKER短稿超时后迟到落地，重试时不能写第二份。</p>';
    const w = H.makeDom();
    w.__jsApi.available = true;
    let insertCalls = 0;
    let setCalls = 0;
    w.__jsApi.responder = function (msg) {
      if (msg.apiName === 'mp_editor_get_isready') return { ok: true, res: { isNew: true, isReady: true } };
      if (msg.apiName === 'mp_editor_insert_html') {
        insertCalls++;
        // 比等待窗口（500ms）晚得多才落地。
        setTimeout(function () { w.__pm.innerHTML += (msg.apiParam && msg.apiParam.html) || ''; }, 1200);
        return { ok: false, why: 'timeout' };
      }
      if (msg.apiName === 'mp_editor_set_content') {
        setCalls++;
        w.__pm.innerHTML = (msg.apiParam && msg.apiParam.content) || '';
        return { ok: true, res: {} };
      }
      return { ok: false, why: 'err' };
    };
    w.__mpiLateWaitMs = 500;
    load(w);

    const r1 = await w.__mpInjector.inject(shortHtml, '短稿超时');
    H.check('P2-3 短稿超时：第一次判失败', r1, false);
    await sleep(900); // 等窗口外的迟到落地
    const r2 = await w.__mpInjector.inject(shortHtml, '短稿重试');
    // 再等一个完整的迟到追加窗口：旧实现若在重试时又调了一次 insert_html，
    // 它的迟到追加会在 1200ms 后落地——数早了会看不到第二份。
    await sleep(1500);
    const count = w.__pm.innerHTML.split('SHORT-RETRY-MARKER').length - 1;
    H.check('P2-3 短稿重试：查重跳过并判成功', r2, true);
    H.check('P2-3 短稿重试：insert_html 只调一次', insertCalls, 1);
    H.check('P2-3 短稿重试：正文只有一份', count, 1);
    H.check('P2-3 短稿重试：没有调用 set_content', setCalls, 0);
  }

  // ── 14. P3-1：单份正文里 head 自然出现两次，不能被误报成两份 ──
  {
    const REPEAT_HEAD_48 = 'HEAD-REPEAT-0123456789-ABCDEFGHIJKLMNOPQRSTUVWXY';
    const mid = 'MIDDLE-SEGMENT-' + 'mnbvcxzlkjhgfdsa'.repeat(8);
    const tail = 'TAIL-UNIQUE-'
      + ['qwertyuiopasdfghjklzxcvbnm', '1234567890', 'QWERTYUIOPASDFGHJKLZXCVBNM'].join('');
    // head / mid 各出现两次、tail 一次 → 最小次数为 1，不能判成两份。
    const html = '<section data-block="1" mp-style-type="1"><p>'
      + REPEAT_HEAD_48 + mid + REPEAT_HEAD_48 + tail + '</p></section>';

    const w = H.makeDom();
    w.__jsApi.available = true;
    w.__jsApi.responder = function (msg) {
      if (msg.apiName === 'mp_editor_get_isready') return { ok: true, res: { isNew: true, isReady: true } };
      if (msg.apiName === 'mp_editor_get_content') return { ok: true, res: { content: w.__pm.innerHTML } };
      if (msg.apiName === 'mp_editor_insert_html') {
        w.__pm.innerHTML += (msg.apiParam && msg.apiParam.html) || '';
        return { ok: true, res: {} };
      }
      return { ok: false, why: 'err' };
    };
    load(w);

    const r = await w.__mpInjector.inject(html, 'head 自然重复');
    const state = w.__mpInjector.getState();
    H.check('P3-1 单份正文 head 自然重复：注入成功', r, true);
    H.check('P3-1 单份正文 head 自然重复：lastInjectDuplicate 为 false',
      state.lastInjectDuplicate, false);
    H.checkNotContains('P3-1 单份正文 head 自然重复：回执不报重复',
      state.lastInjectPath || '', '⚠ 正文里出现');
  }

  // ── 15. P3-3：第二次 early return 的失败回执不能带出第一次的 trace ──
  {
    const TOKEN = ['P33', 'TRACE', 'TOKEN'].join('-');
    const w = H.makeDom();
    w.__jsApi.available = true;
    w.__jsApi.responder = function (msg) {
      if (msg.apiName === 'mp_editor_get_isready') {
        return { ok: true, res: { isNew: true, isReady: true, token: TOKEN } };
      }
      if (msg.apiName === 'mp_editor_get_content') return { ok: true, res: { content: w.__pm.innerHTML } };
      if (msg.apiName === 'mp_editor_insert_html') {
        w.__pm.innerHTML += (msg.apiParam && msg.apiParam.html) || '';
        return { ok: true, res: {} };
      }
      if (msg.apiName === 'mp_editor_set_content') {
        w.__pm.innerHTML = (msg.apiParam && msg.apiParam.content) || '';
        return { ok: true, res: {} };
      }
      return { ok: false, why: 'err' };
    };
    load(w);

    const firstHtml = articleHtml('P33-FIRST-MARKER');
    await runDraft(w, {
      html: firstHtml, title: 'trace-one', autoInject: true, draft: true,
      draftId: 'p33-first', targetTabId: 1,
      plan: { platform: 'wechat', title: 'trace-one', html: firstHtml, cover: null, images: [], tags: [], text: null, notes: [] }
    });
    await sleep(1200);
    const firstReceipts = draftResult(w).filter(function (m) {
      return m.payload && m.payload.id === 'p33-first';
    });
    H.check('P3-3 前置：第一次注入成功',
      firstReceipts[0] && firstReceipts[0].payload.ok, true);
    H.checkContains('P3-3 前置：第一次回执带 trace token',
      (firstReceipts[0] && firstReceipts[0].payload.detail) || '', TOKEN);

    // 空白稿：processHtmlInput 会 trim 成空串，injectHTML 之前就 early return。
    await runDraft(w, {
      html: '   ', title: 'empty', autoInject: true, draft: true,
      draftId: 'p33-second', targetTabId: 1,
      plan: { platform: 'wechat', title: 'empty', html: '   ', cover: null, images: [], tags: [], text: null, notes: [] }
    });
    await sleep(600);
    const secondReceipts = draftResult(w).filter(function (m) {
      return m.payload && m.payload.id === 'p33-second';
    });
    H.check('P3-3 前置：第二次空稿失败',
      secondReceipts[0] && secondReceipts[0].payload.ok, false);
    H.checkNotContains('P3-3 第二次失败回执不含第一次 trace',
      (secondReceipts[0] && secondReceipts[0].payload.detail) || '', TOKEN);
  }

  // ── 16. P3-2：主世界 read 与本地长度口径差 1000（超短稿长度兜底） ──
  //
  // 有指纹的稿件现在只认指纹（P2-1：无关变长不能当落地）；长度兜底只保留
  // 给 <8 字超短稿。这里用超短稿验证兜底基准必须用本地长度——主世界 read
  // 故意多报 1000，用 before.len 做基准会永远追不上。
  {
    const w = H.makeDom();
    w.__editorOp.available = true;
    w.__editorOp.responder = function (msg) {
      if (msg.op === 'describe') return { ok: true, editors: [], apiNames: [] };
      if (msg.op === 'read') {
        const h = w.__pm.innerHTML || '';
        return { ok: true, sources: { bodyDom: { len: h.length + 1000, head: h.slice(0, 160), hasMarker: false } } };
      }
      return { ok: false, why: 'no-body-editor' };
    };
    w.__jsApi.available = true;
    const html = '<p>P32超短稿</p>'; // 正文 6 字 → 无指纹，走长度兜底
    let insertCalls = 0;
    let setCalls = 0;
    w.__jsApi.responder = function (msg) {
      if (msg.apiName === 'mp_editor_get_isready') return { ok: true, res: { isNew: true, isReady: true } };
      if (msg.apiName === 'mp_editor_get_content') return { ok: true, res: { content: w.__pm.innerHTML } };
      if (msg.apiName === 'mp_editor_insert_html') {
        insertCalls++;
        setTimeout(function () {
          w.__pm.innerHTML += (msg.apiParam && msg.apiParam.html) || '';
        }, 1000);
        return { ok: false, why: 'timeout' };
      }
      if (msg.apiName === 'mp_editor_set_content') {
        setCalls++;
        w.__pm.innerHTML = (msg.apiParam && msg.apiParam.content) || '';
        return { ok: true, res: {} };
      }
      return { ok: false, why: 'err' };
    };
    w.__mpiLateWaitMs = 3000;
    load(w);

    const r = await w.__mpInjector.inject(html, '长度口径');
    const state = w.__mpInjector.getState();
    H.check('P3-2 长度口径不一致：迟到落地被识别', r, true);
    H.check('P3-2 长度口径不一致：没有换 set_content', setCalls, 0);
    H.check('P3-2 长度口径不一致：insert_html 只调一次', insertCalls, 1);
    H.checkContains('P3-2 长度口径不一致：回执写明长度增长兜底',
      state.lastInjectPath || '', '长度增长（指纹未命中）');
    H.checkContains('P3-2 长度口径不一致：迟到落地内容在正文里',
      w.__pm.innerHTML, 'P32超短稿');
  }

  // ── 18. P2-1 回归：无关内容变长不得当成「这篇迟到落地」 ──
  {
    const w = H.makeDom();
    w.__jsApi.available = true;
    const html = articleHtml('UNRELATED-GROWTH-MARKER');
    let insertCalls = 0;
    let setCalls = 0;
    w.__jsApi.responder = function (msg) {
      if (msg.apiName === 'mp_editor_get_isready') return { ok: true, res: { isNew: true, isReady: true } };
      if (msg.apiName === 'mp_editor_insert_html') {
        insertCalls++;
        return { ok: false, why: 'timeout' }; // 这篇永远不会落地
      }
      if (msg.apiName === 'mp_editor_set_content') {
        setCalls++;
        w.__pm.innerHTML = (msg.apiParam && msg.apiParam.content) || '';
        return { ok: true, res: {} };
      }
      return { ok: false, why: 'err' };
    };
    w.__mpiLateWaitMs = 1500;
    load(w);

    // 等待窗口里往正文追加 30 字无关内容：长度涨了，但这篇并没有落地。
    setTimeout(function () {
      w.__pm.innerHTML += '<p>' + '无关内容'.repeat(7) + '甲乙</p>';
    }, 700);
    const r = await w.__mpInjector.inject(html, '无关变长');
    const state = w.__mpInjector.getState();
    H.check('P2-1 回归 无关变长：inject 判失败', r, false);
    H.check('P2-1 回归 无关变长：正文里没有 marker',
      w.__pm.innerHTML.split('UNRELATED-GROWTH-MARKER').length - 1, 0);
    H.check('P2-1 回归 无关变长：没有调用 set_content', setCalls, 0);
    H.check('P2-1 回归 无关变长：insert_html 只调一次', insertCalls, 1);
    H.checkContains('P2-1 回归 无关变长：回执写明未落地',
      state.lastInjectPath || '', '未落地');
  }

  // ── 19. P3-1 采样盲区：100 字共享首尾、中间 4 字不同 → 必须写入 B ──
  {
    const HEAD48 = 'SHARED-HEAD-0123456789-ABCDEFGHIJKLMNOPQRSTUVWXY';
    const TAIL48 = 'SHARED-TAIL-0123456789-ZYXWVUTSRQPONMLKJIHGFEDCB';
    const textA = HEAD48 + 'MIDA' + TAIL48;
    const textB = HEAD48 + 'MIDB' + TAIL48;
    const htmlA = '<section data-block="1" mp-style-type="1"><p>' + textA + '</p></section>';
    const htmlB = '<section data-block="1" mp-style-type="1"><p>' + textB + '</p></section>';

    const w = H.makeDom();
    w.__jsApi.available = true;
    w.__pm.innerHTML = htmlA;
    let insertCalls = 0;
    w.__jsApi.responder = function (msg) {
      if (msg.apiName === 'mp_editor_get_isready') return { ok: true, res: { isNew: true, isReady: true } };
      if (msg.apiName === 'mp_editor_get_content') return { ok: true, res: { content: w.__pm.innerHTML } };
      if (msg.apiName === 'mp_editor_insert_html') {
        insertCalls++;
        w.__pm.innerHTML += (msg.apiParam && msg.apiParam.html) || '';
        return { ok: true, res: {} };
      }
      if (msg.apiName === 'mp_editor_set_content') {
        w.__pm.innerHTML = (msg.apiParam && msg.apiParam.content) || '';
        return { ok: true, res: {} };
      }
      return { ok: false, why: 'err' };
    };
    load(w);

    const r = await w.__mpInjector.inject(htmlB, '100字共享首尾');
    H.check('P3-1 100 字共享首尾：注入成功', r, true);
    H.check('P3-1 100 字共享首尾：insert_html 写了一次', insertCalls, 1);
    H.checkContains('P3-1 100 字共享首尾：正文含 B 的中段', w.__pm.innerHTML, 'MIDB');
    H.check('P3-1 100 字共享首尾：正文里 B 只有一份',
      w.__pm.innerHTML.split('MIDB').length - 1, 1);
  }

  // ── 20. P3-1 采样盲区：300 字共享三个 48 字窗、其余不同 → 必须写入 B ──
  {
    const seg = function (tag, len) {
      let s = '';
      while (s.length < len) s += tag + ':' + s.length + ';';
      return s.slice(0, len);
    };
    // 长度 300；5 个均匀窗口起点 0 / 63 / 126 / 189 / 252。
    // 共享窗口 0、2、4；窗口 1、3 用 A/B 专属内容（旧的三点采样只看 0/126/252）。
    const build = function (w1, w3) {
      return seg('S0', 63) + seg(w1, 48) + seg('S1', 15)
        + seg('S2', 48) + seg('S3', 15) + seg(w3, 48)
        + seg('S4', 15) + seg('S5', 48);
    };
    const htmlA = '<section data-block="1" mp-style-type="1"><p>' + build('W1A', 'W3A') + '</p></section>';
    const htmlB = '<section data-block="1" mp-style-type="1"><p>' + build('W1B', 'W3B') + '</p></section>';
    const w1bSample = seg('W1B', 48); // 窗口 1 的完整 48 字样本（每份只出现一次）

    const w = H.makeDom();
    w.__jsApi.available = true;
    w.__pm.innerHTML = htmlA;
    let insertCalls = 0;
    w.__jsApi.responder = function (msg) {
      if (msg.apiName === 'mp_editor_get_isready') return { ok: true, res: { isNew: true, isReady: true } };
      if (msg.apiName === 'mp_editor_get_content') return { ok: true, res: { content: w.__pm.innerHTML } };
      if (msg.apiName === 'mp_editor_insert_html') {
        insertCalls++;
        w.__pm.innerHTML += (msg.apiParam && msg.apiParam.html) || '';
        return { ok: true, res: {} };
      }
      if (msg.apiName === 'mp_editor_set_content') {
        w.__pm.innerHTML = (msg.apiParam && msg.apiParam.content) || '';
        return { ok: true, res: {} };
      }
      return { ok: false, why: 'err' };
    };
    load(w);

    const r = await w.__mpInjector.inject(htmlB, '300字共享三窗');
    H.check('P3-1 300 字共享三窗：注入成功', r, true);
    H.check('P3-1 300 字共享三窗：insert_html 写了一次', insertCalls, 1);
    H.checkContains('P3-1 300 字共享三窗：正文含 B 的窗口 1', w.__pm.innerHTML, 'W1B');
    H.checkContains('P3-1 300 字共享三窗：正文含 B 的窗口 3', w.__pm.innerHTML, 'W3B');
    H.check('P3-1 300 字共享三窗：正文里 B 只有一份',
      w.__pm.innerHTML.split(w1bSample).length - 1, 1);
  }

  // ── 21. P3-2：单份正文的中段是 48 字重复串，且与另一篇共享首尾 → 不误报 ──
  {
    const REPEAT48 = 'REPEAT-MID-0123456789-ABCDEFGHIJKLMNOPQRSTUVWXYZ';
    const PREFIX3 = 'PRE';
    const GAP3 = 'GAP';
    const TAIL48 = 'SHARED-TAIL-0123456789-ZYXWVUTSRQPONMLKJIHGFEDCB';
    // B 的正文 150 字：中段 REPEAT48 连续出现两次（selfCount=2），首尾与 A 相同。
    const textB = PREFIX3 + REPEAT48 + REPEAT48 + GAP3 + TAIL48;
    // A 与 B 共享首 48 字与尾 48 字，中段是 A 专属填充。
    const textA = textB.slice(0, 48) + 'A'.repeat(54) + TAIL48;
    const htmlA = '<section data-block="1" mp-style-type="1"><p>' + textA + '</p></section>';
    const htmlB = '<section data-block="1" mp-style-type="1"><p>' + textB + '</p></section>';

    const w = H.makeDom();
    w.__jsApi.available = true;
    w.__pm.innerHTML = htmlA;
    let insertCalls = 0;
    w.__jsApi.responder = function (msg) {
      if (msg.apiName === 'mp_editor_get_isready') return { ok: true, res: { isNew: true, isReady: true } };
      if (msg.apiName === 'mp_editor_get_content') return { ok: true, res: { content: w.__pm.innerHTML } };
      if (msg.apiName === 'mp_editor_insert_html') {
        insertCalls++;
        w.__pm.innerHTML += (msg.apiParam && msg.apiParam.html) || '';
        return { ok: true, res: {} };
      }
      if (msg.apiName === 'mp_editor_set_content') {
        w.__pm.innerHTML = (msg.apiParam && msg.apiParam.content) || '';
        return { ok: true, res: {} };
      }
      return { ok: false, why: 'err' };
    };
    load(w);

    const r = await w.__mpInjector.inject(htmlB, '重复串中段');
    const state = w.__mpInjector.getState();
    H.check('P3-2 单份重复串中段：注入成功', r, true);
    H.check('P3-2 单份重复串中段：insert_html 写了一次', insertCalls, 1);
    H.check('P3-2 单份重复串中段：lastInjectDuplicate 为 false',
      state.lastInjectDuplicate, false);
    H.checkNotContains('P3-2 单份重复串中段：回执不报重复',
      state.lastInjectPath || '', '⚠ 正文里出现');
  }

  // ── 17. P2-2：innerText 排除隐藏文本时，查重必须仍用 textContent ──
  {
    const w = H.makeDom();
    w.__jsApi.available = true;
    const html = articleHtml('P22-HIDDEN-MARKER');
    w.__pm.innerHTML = html;
    // 模拟真实 Chrome：innerText 看不到隐藏节点（这里直接返回不含正文的值）。
    Object.defineProperty(w.__pm, 'innerText', {
      configurable: true,
      get: function () { return 'hidden-only'; }
    });
    let insertCalls = 0;
    w.__jsApi.responder = function (msg) {
      if (msg.apiName === 'mp_editor_get_isready') return { ok: true, res: { isNew: true, isReady: true } };
      if (msg.apiName === 'mp_editor_insert_html') {
        insertCalls++;
        w.__pm.innerHTML += (msg.apiParam && msg.apiParam.html) || '';
        return { ok: true, res: {} };
      }
      return { ok: false, why: 'err' };
    };
    load(w);

    const r = await w.__mpInjector.inject(html, '隐藏文本');
    H.check('P2-2 innerText 排除隐藏文本：仍能查到已有正文', r, true);
    H.check('P2-2 innerText 排除隐藏文本：insert_html 零调用', insertCalls, 0);
  }

  H.summary();
})().catch(e => { console.error('THREW', e); process.exit(1); });
