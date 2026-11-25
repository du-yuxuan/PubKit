// Runs the REAL content.js IIFE inside jsdom with a stubbed chrome API.
const fs = require('fs');
const { JSDOM } = require('jsdom');

// 主世界 editorOp 的默认回执（测试没有自定义 responder 时用）。
//
// 形状对齐真机的 service-worker.js runEditorOpInMainWorld：
//   · describe → { ok, editors:[…], apiNames:[…] }
//   · read     → { ok, sources:{ bodyDom:{ len, head, hasMarker } } }
//   · write    → { ok, editorGlobal, how, called }
//
// 正文不走消息参数（真机几十万字节的正文撞消息序列化会爆），而是走共享 DOM
// 节点 #mpi-op-stage —— content.js 的 stageOpHtml 写、这里读。
function defaultEditorOp(msg, pm) {
  const op = msg && msg.op;
  const doc = pm && pm.ownerDocument;
  const cur = pm ? (pm.innerHTML || '') : '';
  if (op === 'describe') {
    return {
      ok: true,
      editors: pm ? [{
        global: '__mpTitleEditor', inBody: true, inTitle: false,
        contentLen: cur.length, hasSetContent: true, hasGetView: true,
        hasGetContent: true, docSize: 0
      }] : [],
      apiNames: [],
      editorCount: pm ? 1 : 0
    };
  }
  if (op === 'read') {
    return {
      ok: true,
      sources: {
        bodyDom: {
          len: cur.length, head: cur.slice(0, 160),
          hasMarker: /data-block="1"|mp-style-type/.test(cur)
        }
      }
    };
  }
  if (op === 'write') {
    if (!pm) return { ok: false, why: 'no-body-editor' };
    const stage = doc && doc.getElementById('mpi-op-stage');
    const body = stage ? (stage.textContent || '') : '';
    const strategy = (msg.payload && msg.payload.strategy) || '';
    if (strategy !== 'setContent' && strategy !== 'pmDispatch') {
      return { ok: false, why: 'no-body-editor' };
    }
    pm.innerHTML = body;
    return {
      ok: true, strategy: strategy, editorGlobal: '__mpTitleEditor',
      inBody: true, called: true, how: strategy
    };
  }
  return { ok: false, why: 'unknown-op' };
}

function makeDom(html) {
  const dom = new JSDOM(html || '<!DOCTYPE html><html><body></body></html>', { runScripts: 'outside-only', pretendToBeVisual: true, url: 'https://mp.weixin.qq.com/cgi-bin/appmsg?t=media/appmsg_edit_v2&action=edit&isNew=1&type=77' });
  const w = dom.window;

  // ── chrome stub ──
  const store = {};
  const listeners = [];
  const sent = [];
  w.chrome = {
    storage: {
      local: {
        get: (k, cb) => {
          if (typeof k === 'string') cb({ [k]: store[k] });
          // null = 取全部键（Chrome 的标准用法）。
          // content script 读产物时用它扫所有分槽键，所以 stub 必须支持。
          else if (k === null || k === undefined) cb(Object.assign({}, store));
          else { const o = {}; k.forEach(x => { if (x in store) o[x] = store[x]; }); cb(o); }
        },
        set: (obj, cb) => { Object.assign(store, obj); if (cb) cb(); },
        remove: (k, cb) => { delete store[k]; if (cb) cb(); }
      },
      onChanged: { addListener: fn => listeners.push(fn) }
    },
    runtime: {
      onMessage: { addListener: () => {} },
      sendMessage: (msg, cb) => {
        sent.push(msg);
        if (typeof msg === 'object' && msg.__autoResp) { if (cb) cb(msg.__autoResp); return; }
        // editorApiCall = content.js 请求在主世界调官方 JSAPI。
        // JSAPI 开启时回一个「成功」，关闭时回 undefined（= 不可用）。
        if (msg && msg.type === 'editorApiCall') {
          if (jsApiAvailable) {
            if (jsApiHandler.responder) { if (cb) cb(jsApiHandler.responder(msg)); return; }
            // 模拟主世界的官方 API：把 html 追加进正文区。
            if (msg.apiName === 'mp_editor_insert_html' && pm) {
              const html = (msg.apiParam && msg.apiParam.html) || '';
              pm.innerHTML += html;
            }
            if (cb) cb({ ok: true, res: {} });
            return;
          }
          if (cb) cb(undefined);
          return;
        }
        // editorOp = content.js 请求在主世界跑一次编辑器操作
        // （describe / read / write）。与 editorApiCall 是两条不同的通道：
        // editorApiCall 调官方 mp_editor_* JSAPI，editorOp 操作页面上的
        // 编辑器组件实例（window.__mpTitleEditor）与 ProseMirror view。
        // 通道关闭时回 undefined（= 不可用）。
        if (msg && msg.type === 'editorOp') {
          if (editorOpAvailable) {
            if (editorOpHandler.responder) { if (cb) cb(editorOpHandler.responder(msg)); return; }
            if (cb) cb(defaultEditorOp(msg, w.__pm));
            return;
          }
          if (cb) cb(undefined);
          return;
        }
        if (cb) cb(undefined);
      },
      lastError: null
    }
  };
  // 主世界 editorOp 通道开关。
  //
  // content script 在**隔离世界**，读不到页面主世界挂的 window.__mpTitleEditor
  // （Vue 组件实例）——那条通道是 content script → service worker →
  // chrome.scripting.executeScript({world:'MAIN'})。harness 里没有 MAIN world，
  // 于是这里用「假编辑器」冒充：makeDom 造的那个 .ProseMirror div 就是正文区。
  //
  // available=false → 通道不可用（回 undefined，content.js 会退回老的
  // JSAPI / execCommand 路径）；available=true → 按 op 应答。
  // responder 可以自定义回执（测「接口回成功但正文没变」这类分支）。
  let editorOpAvailable = false;
  const editorOpHandler = {
    set available(v) { editorOpAvailable = !!v; },
    get available() { return editorOpAvailable; },
    // 自定义回执（可选）
    responder: null,
  };
  // JSAPI 通道开关（2026-10-28）。
  //
  // 微信官方 JSAPI（mp_editor_insert_html）必须在**页面主世界**执行，
  // content script 只能发消息让 service worker 代跑。所以默认的 stub
  // 返回 undefined = 「JSAPI 不可用」→ content.js 会回退到 execCommand，
  // 而那条路走 ProseMirror 的 schema 解析，会**丢弃整棵 SVG 子树**
  // （真机实测 svg/foreignObject/animate 全部归零）。
  //
  // 于是 content.js 在回退路径上会主动拦下含 SVG 交互的产物并报错
  // ——这是**正确行为**，但会挡住那些只是想测「内容有没有进去」的测试。
  //
  // 打开这个开关 = 模拟「官方 JSAPI 可用」，注入路径与真机一致。
  let jsApiAvailable = false;
  const jsApiHandler = {
    set available(v) { jsApiAvailable = !!v; },
    get available() { return jsApiAvailable; },
    // 自定义回执（可选）
    responder: null,
  };
  w.__jsApi = jsApiHandler;
  w.__editorOp = editorOpHandler;

  w.__sent = sent;
  w.__store = store;
  w.__storageListeners = listeners;

  // crypto.subtle is missing in jsdom
  if (!w.crypto.subtle) {
    const nodec = require('crypto');
    w.crypto.subtle = {
      digest: async (alg, buf) => {
        const h = nodec.createHash('sha256').update(Buffer.from(buf)).digest();
        return h.buffer.slice(h.byteOffset, h.byteOffset + h.byteLength);
      }
    };
  }
  // ProseMirror stub so injectHTML() finds an editor
  const pm = w.document.createElement('div');
  pm.className = 'ProseMirror ProseMirror-focused';
  pm.innerHTML = '<section><span leaf=""><br class="ProseMirror-trailingBreak"></span></section>';
  w.document.body.appendChild(pm);
  w.document.createElement('div').scrollIntoView = function () {};
  const _proto = w.HTMLElement.prototype;
  _proto.scrollIntoView = function () {};
  w.__execCommands = [];
  w.document.execCommand = function (cmd, ui, val) {
    w.__execCommands.push({ cmd: cmd, value: val });
    if (cmd === 'insertHTML' && w.__pm) w.__pm.innerHTML = val;
    return true;
  };
  w.__pm = pm;
  return w;
}

function load(w, srcPath) {
  const src = fs.readFileSync(srcPath, 'utf8');
  try {
    w.eval(src);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e };
  }
}

let pass = 0, fail = 0;
function check(label, actual, expected) {
  const a = JSON.stringify(actual), e = JSON.stringify(expected);
  if (a === e) { pass++; console.log('  PASS ' + label); }
  else { fail++; console.log('  FAIL ' + label + '\n    expected ' + e + '\n    actual   ' + a); }
}
function checkTrue(label, v) { check(label, !!v, true); }
function checkContains(label, hay, needle) {
  if (String(hay).indexOf(needle) >= 0) { pass++; console.log('  PASS ' + label); }
  else { fail++; console.log('  FAIL ' + label + '\n    expected to contain: ' + needle + '\n    actual: ' + String(hay).slice(0, 300)); }
}
function checkNotContains(label, hay, needle) {
  if (String(hay).indexOf(needle) < 0) { pass++; console.log('  PASS ' + label); }
  else { fail++; console.log('  FAIL ' + label + '\n    should NOT contain: ' + needle + '\n    actual: ' + String(hay).slice(0, 300)); }
}
function summary() { console.log(''); console.log('RESULT: ' + pass + ' passed, ' + fail + ' failed'); process.exit(fail ? 1 : 0); }

module.exports = { makeDom, load, check, checkTrue, checkContains, checkNotContains, summary };
