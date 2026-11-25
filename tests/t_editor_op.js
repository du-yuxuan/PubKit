// 主世界编辑器操作（service-worker.js 的 runEditorOpInMainWorld）单测。
//
// 这段代码是**唯一**能原样把 HTML（含整棵 SVG 子树）写进微信正文的入口：
//   · 组件 setContent（Vue 实例上的方法）
//   · ProseMirror view.dispatch
//   · 官方 JSAPI invoke（api 名靠枚举）
// 它只能在浏览器 MAIN world 里跑，所以从 service-worker.js 里把函数体
// 抠出来，在 jsdom 的 window 里执行——够验「挑对了编辑器 / 不碰标题 /
// 参数与回执对不对」这些真正的风险点。
const H = require('./harness.js');
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const SW = fs.readFileSync(path.join(__dirname, '..', 'plugin', 'background', 'service-worker.js'), 'utf8');
const START = 'async function runEditorOpInMainWorld(op, payload) {';
const END = '// 在 MAIN world 里跑一次探测：把**页面到底是什么样**报回去。';

function extractOpFn() {
  const i = SW.indexOf(START);
  if (i < 0) throw new Error('service-worker.js 里找不到 runEditorOpInMainWorld');
  let end = SW.indexOf(END, i);
  if (end < 0) end = SW.length;
  let body = SW.slice(i, end);
  // 截到函数自己的收尾大括号（END 之前可能还有空行）
  const lastBrace = body.lastIndexOf('}');
  body = body.slice(0, lastBrace + 1);
  return body + '\nwindow.runEditorOpInMainWorld = runEditorOpInMainWorld;';
}

const OP_SRC = extractOpFn();

function opWindow(bodyHtml) {
  const dom = new JSDOM('<!DOCTYPE html><html><body>' + bodyHtml + '</body></html>', {
    runScripts: 'outside-only',
    url: 'https://mp.weixin.qq.com/cgi-bin/appmsg?t=media/appmsg_edit_v2&action=edit&isNew=1&type=10'
  });
  const w = dom.window;
  w.eval(OP_SRC);
  return w;
}

function fakeView(domEl) {
  return {
    dom: domEl,
    state: {
      doc: { content: { size: 12 } },
      schema: { nodes: { section: {}, p: {}, img: {} }, marks: {} },
      tr: { replaceWith: () => ({}) }
    },
    dispatch: function () {},
  };
}

function stage(w, html) {
  const el = w.document.createElement('script');
  el.id = 'mpi-op-stage';
  el.type = 'text/plain';
  el.textContent = html;
  w.document.documentElement.appendChild(el);
  return el;
}

(async () => {
  const BODY_HTML = '<div class="rich_media_content"><div class="ProseMirror">seed</div></div>' +
    '<div class="title-editor__input"><div class="ProseMirror">标题</div></div>';

  // ── 1. describe：正文编辑器被认出（inBody），标题编辑器被排除 ──
  {
    const w = opWindow(BODY_HTML);
    const bodyEl = w.document.querySelector('.rich_media_content .ProseMirror');
    const titleEl = w.document.querySelector('.title-editor__input .ProseMirror');
    const bodyView = fakeView(bodyEl);
    const titleView = fakeView(titleEl);
    w.__mpTitleEditor = {
      getContent: () => bodyEl.innerHTML,
      setContent: h => { bodyEl.innerHTML = h; },
      getView: () => bodyView,
    };
    w.__mpContentEditor = {
      getContent: () => titleEl.innerHTML,
      setContent: h => { titleEl.innerHTML = h; },
      getView: () => titleView,
    };
    // invoke 的源码里带 api 名 → 要被枚举出来
    w.__MP_Editor_JSAPI__ = {
      invoke: function (o) {
        var map = { 'mp_editor_alpha': 1, 'mp_editor_beta': 2 };
        if (map[o.apiName] && o.sucCb) o.sucCb({ ok: true });
      },
      on: function () {},
    };

    const d = await w.runEditorOpInMainWorld('describe', {});
    H.check('describe ok', d.ok, true);
    H.check('describe 找到两个编辑器实例', d.editors.length, 2);
    const title = d.editors.find(e => e.global === '__mpContentEditor');
    const bodyEd = d.editors.find(e => e.global === '__mpTitleEditor');
    H.check('标题编辑器被标成 inTitle', title && title.inTitle, true);
    H.check('标题编辑器不是 inBody', title && title.inBody, false);
    H.check('正文编辑器被标成 inBody', bodyEd && bodyEd.inBody, true);
    H.checkContains('describe 从 invoke 源码枚举出 api 名', (d.apiNames || []).join(','), 'mp_editor_alpha');
    H.checkContains('describe 枚举出第二个 api 名', (d.apiNames || []).join(','), 'mp_editor_beta');
  }

  // ── 2. read：量正文长度 / 开头 / 硬证据 ──
  {
    const w = opWindow('<div class="rich_media_content"><div class="ProseMirror">seed</div></div>');
    const bodyEl = w.document.querySelector('.rich_media_content .ProseMirror');
    bodyEl.innerHTML = '<section data-block="1"><p>正文</p></section>';
    const r = await w.runEditorOpInMainWorld('read', {});
    H.check('read ok', r.ok, true);
    H.check('read 口径是正文容器', r.source, 'bodyDom');
    H.check('read 长度', r.len, w.document.querySelector('.rich_media_content').innerHTML.length);
    H.check('read 识别 data-block 硬证据', r.hasMarker, true);
    H.checkContains('read 带开头片段', r.head, 'data-block');
  }

  // ── 3. write setContent：写到正文编辑器，不碰标题 ──
  {
    const w = opWindow(BODY_HTML);
    const bodyEl = w.document.querySelector('.rich_media_content .ProseMirror');
    const titleEl = w.document.querySelector('.title-editor__input .ProseMirror');
    w.__mpTitleEditor = {
      getContent: () => bodyEl.innerHTML,
      setContent: h => { bodyEl.innerHTML = h; },
      getView: () => fakeView(bodyEl),
    };
    w.__mpContentEditor = {
      getContent: () => titleEl.innerHTML,
      setContent: h => { titleEl.innerHTML = h; },
      getView: () => fakeView(titleEl),
    };
    const html = '<section data-block="1" mp-style-type="1"><p>写进来的正文</p></section>';
    stage(w, html);

    const r = await w.runEditorOpInMainWorld('write', { strategy: 'setContent' });
    H.check('setContent ok', r.ok, true);
    H.check('setContent 用的是正文实例', r.editorGlobal, '__mpTitleEditor');
    H.checkContains('正文真的变了', bodyEl.innerHTML, '写进来的正文');
    H.check('标题一个字都没动', titleEl.innerHTML, '标题');
    H.checkContains('回执带注入前快照', JSON.stringify(r.before), 'bodyDom');
  }

  // ── 4. 页面上只有标题编辑器时必须拒绝写（宁可不写，不能覆盖标题） ──
  {
    const w = opWindow('<div class="title-editor__input"><div class="ProseMirror">标题</div></div>');
    const titleEl = w.document.querySelector('.title-editor__input .ProseMirror');
    w.__mpTitleEditor = {
      getContent: () => titleEl.innerHTML,
      setContent: h => { titleEl.innerHTML = h; },
      getView: () => fakeView(titleEl),
    };
    stage(w, '<p>不该写进标题</p>');
    const r = await w.runEditorOpInMainWorld('write', { strategy: 'setContent' });
    H.check('只有标题编辑器时拒绝写', r.ok, false);
    H.checkTrue('拒绝原因写明（no-body-editor / refuse-title-editor）',
      /^(no-body-editor|refuse-title-editor)$/.test(String(r.why)), r.why);
    H.check('标题未被覆盖', titleEl.innerHTML, '标题');
  }

  // ── 4b. 微信改了正文容器类名时：唯一一个非标题候选仍可写 ──
  {
    const w = opWindow('<div class="editor-v-root"><div class="ProseMirror" id="renamed-body">seed</div></div>');
    const el = w.document.getElementById('renamed-body');
    w.__mpTitleEditor = {
      getContent: () => el.innerHTML,
      setContent: h => { el.innerHTML = h; },
      getView: () => fakeView(el),
    };
    stage(w, '<p>改类名后仍写入</p>');
    const r = await w.runEditorOpInMainWorld('write', { strategy: 'setContent' });
    H.check('改类名后唯一候选仍可写', r.ok, true);
    H.check('回执标明它不是 .rich_media_content', r.inBody, false);
    H.checkContains('正文真的变了', el.innerHTML, '改类名后仍写入');
  }

  // ── 5. 官方 invoke：api 名与参数键照传，回执可序列化 ──
  {
    const w = opWindow('<div class="rich_media_content"><div class="ProseMirror">seed</div></div>');
    const calls = [];
    w.__MP_Editor_JSAPI__ = {
      invoke: function (o) {
        calls.push({ apiName: o.apiName, apiParam: o.apiParam });
        if (o.sucCb) o.sucCb({ ok: true, msg: 'done' });
      },
      on: function () {},
    };
    const html = '<p>invoke 写的</p>';
    stage(w, html);
    const r = await w.runEditorOpInMainWorld('write', {
      strategy: 'apiInvoke', apiName: 'mp_editor_replace_all', paramKey: 'content'
    });
    H.check('apiInvoke ok', r.ok, true);
    H.check('api 名照传', calls[0].apiName, 'mp_editor_replace_all');
    H.check('参数键照传（content）', calls[0].apiParam.content, html);
    H.checkContains('回执里是文本化的响应（可序列化）', r.resText, 'done');
  }

  // ── 6. 没有官方 API 时 apiInvoke 明确回报 no-api ──
  {
    const w = opWindow('<div class="rich_media_content"><div class="ProseMirror">seed</div></div>');
    stage(w, '<p>x</p>');
    const r = await w.runEditorOpInMainWorld('write', { strategy: 'apiInvoke', apiName: 'mp_editor_x', paramKey: 'html' });
    H.check('没有 API 时 ok=false', r.ok, false);
    H.check('没有 API 时 why=no-api', r.why, 'no-api');
  }

  // ── 7. 未知操作不崩 ──
  {
    const w = opWindow('<div class="rich_media_content"><div class="ProseMirror">seed</div></div>');
    const r = await w.runEditorOpInMainWorld('nope', {});
    H.check('未知 op 明确回报', r.why, 'unknown-op');
  }

  H.summary();
})().catch(e => { console.error('THREW', e); process.exit(1); });
