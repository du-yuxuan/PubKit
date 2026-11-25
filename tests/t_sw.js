const fs = require('fs');
const { JSDOM } = require('jsdom');
const H = require('./harness.js');
const src = fs.readFileSync('../plugin/background/service-worker.js', 'utf8');
// 2026-11-07：上传函数改名 + 改契约——dataUrl 不再走 executeScript args
// （兆级 payload 过序列化层会全体失败），改由 content script 写进页面里的
// #mp-upload-stage 隐藏节点，本函数从节点读。签名只剩 mimeType。
const s = src.indexOf('function uploadImageFromStageInMainWorld');
const e = src.indexOf(String.fromCharCode(10) + 'async function fetchImage');
const fnSrc = src.slice(s, e);

function mk(url, respText, opts) {
  opts = opts || {};
  const dom = new JSDOM('<!DOCTYPE html><html><body></body></html>', { runScripts: 'dangerously', url: url });
  const w = dom.window;
  const cap = {};
  w.__cap = cap;
  w.wx = opts.wx === undefined ? { data: { t: 'WXTOKEN', ticket: 'TICK', ticket_id: 'TID', svr_time: '1700000000' } } : opts.wx;
  w.URLSearchParams = class { constructor(o) { this.o = o || {}; } toString() { return Object.entries(this.o).map(([k, v]) => k + '=' + encodeURIComponent(v)).join('&'); } set(k, v) { this.o[k] = v; } };
  w.FormData = class { constructor() { this.entries = []; } append(k, v) { this.entries.push([k, v]); } };
  w.Blob = class { constructor(p, o) { this.parts = p; this.type = o && o.type; } };
  w.File = class { constructor(p, n, o) { this.parts = p; this.name = n; this.type = o && o.type; } };
  w.XMLHttpRequest = class {
    open(m, u) { cap.url = u; cap.method = m; }
    send(fd) {
      cap.fd = fd;
      if (opts.netError) { this.onerror && this.onerror(); return; }
      if (opts.timeout) { this.ontimeout && this.ontimeout(); return; }
      this.responseText = respText;
      this.onload && this.onload();
    }
  };
  // 共享 DOM 交接节点（content script 在真实页面里建，这里由测试代建）。
  const stage = w.document.createElement('script');
  stage.id = 'mp-upload-stage';
  stage.type = 'text/plain';
  w.document.documentElement.appendChild(stage);
  const f = w.eval('(' + fnSrc + ')');
  const put = (dataUrl) => { stage.textContent = dataUrl; };
  return { w, f, cap, put };
}
const PNG = 'data:image/png;base64,iVBORw0KGgo=';
const JPEG = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQ==';

(async () => {
  H.check('fn parses', typeof mk('https://mp.weixin.qq.com/').f, 'function');

  // happy path
  const ok = mk('https://mp.weixin.qq.com/x', '{"base_resp":{"ret":0},"cdn_url":"https://mmbiz.qpic.cn/UP"}');
  ok.put(PNG);
  H.check('resolves cdn_url', await ok.f('image/png'), 'https://mmbiz.qpic.cn/UP');
  const u = ok.cap.url;
  H.checkContains('endpoint', u, '/cgi-bin/filetransfer?');
  H.checkContains('method POST', ok.cap.method, 'POST');
  H.checkContains('action upload_material', u, 'action=upload_material');
  H.checkContains('f=json', u, 'f=json');
  H.checkContains('scene=8', u, 'scene=8');
  H.checkContains('writetype doublewrite', u, 'writetype=doublewrite');
  H.checkContains('groupid 1', u, 'groupid=1');
  H.checkContains('token from wx.data', u, 'token=WXTOKEN');
  H.checkContains('lang zh_CN', u, 'lang=zh_CN');
  H.checkContains('ticket_id', u, 'ticket_id=TID');
  H.checkContains('ticket', u, 'ticket=TICK');
  H.checkContains('svr_time', u, 'svr_time=1700000000');
  H.checkContains('seq present', u, 'seq=');
  H.checkContains('t present', u, '&t=');
  const keys = ok.cap.fd.entries.map(x => x[0]);
  for (const k of ['id', 'name', 'type', 'lastModifiedDate', 'size', 'file']) H.check('formdata ' + k, keys.indexOf(k) >= 0, true);
  H.check('groupid is URL param not form field', u.indexOf('groupid=1') >= 0 && keys.indexOf('groupid') < 0, true);
  const file = ok.cap.fd.entries.find(x => x[0] === 'file')[1];
  H.check('file name png', file.name, 'upload.png');
  H.check('file type', file.type, 'image/png');
  H.check('blob type', file.parts[0].type, 'image/png');
  H.check('decoded bytes', Buffer.from(file.parts[0].parts[0]).toString('hex'), '89504e470d0a1a0a');

  // jpeg extension
  const j = mk('https://mp.weixin.qq.com/', '{"base_resp":{"ret":0},"cdn_url":"J"}');
  j.put(JPEG);
  await j.f('image/jpeg');
  H.check('jpeg ext', j.cap.fd.entries.find(x => x[0] === 'file')[1].name, 'upload.jpeg');

  // gif
  const g = mk('https://mp.weixin.qq.com/', '{"base_resp":{"ret":0},"cdn_url":"G"}');
  g.put('data:image/gif;base64,R0lGOD==');
  await g.f('image/gif');
  H.check('gif ext', g.cap.fd.entries.find(x => x[0] === 'file')[1].name, 'upload.gif');

  // no mime -> png fallback
  const n = mk('https://mp.weixin.qq.com/', '{"base_resp":{"ret":0},"cdn_url":"N"}');
  n.put('data:image/png;base64,AA==');
  await n.f('');
  H.check('empty mime -> png ext', n.cap.fd.entries.find(x => x[0] === 'file')[1].name, 'upload.png');

  // 交接节点为空（content script 没放数据）→ 直接 null，不白发请求
  const empty = mk('https://mp.weixin.qq.com/', '{"base_resp":{"ret":0},"cdn_url":"X"}');
  H.check('empty stage -> 失败原因 no-stage', await empty.f('image/png'), '#err:no-stage');

  // no wx.data
  const n1 = mk('https://mp.weixin.qq.com/', '', { wx: null });
  n1.put(PNG);
  H.check('no wx.data -> 失败原因 no-wx', await n1.f('image/png'), '#err:no-wx');

  // no token
  const n2 = mk('https://mp.weixin.qq.com/', '', { wx: { data: {} } });
  n2.put(PNG);
  H.check('no token -> 失败原因 no-token', await n2.f('image/png'), '#err:no-token');

  // url token fallback
  const u1 = mk('https://mp.weixin.qq.com/cgi-bin/appmsg?token=URLTOK&lang=zh_CN', '{"base_resp":{"ret":0},"cdn_url":"U"}', { wx: { data: {} } });
  u1.put(PNG);
  H.check('url token fallback', await u1.f('image/png'), 'U');
  H.checkContains('url token used', u1.cap.url, 'token=URLTOK');

  // api error
  const e1 = mk('https://mp.weixin.qq.com/', '{"base_resp":{"ret":200003}}');
  e1.put(PNG);
  H.checkTrue('api error -> 带 ret 的失败原因', String(await e1.f('image/png')).indexOf('#err:ret=200003') === 0, await e1.f('image/png'));

  // content fallback
  const c1 = mk('https://mp.weixin.qq.com/', '{"base_resp":{"ret":0},"content":"https://mmbiz.qpic.cn/CONTENT"}');
  c1.put(PNG);
  H.check('content fallback', await c1.f('image/png'), 'https://mmbiz.qpic.cn/CONTENT');

  // bad json
  const m1 = mk('https://mp.weixin.qq.com/', 'not json');
  m1.put(PNG);
  H.checkTrue('bad json -> 带 parse 的失败原因', String(await m1.f('image/png')).indexOf('#err:parse') === 0, await m1.f('image/png'));

  // network error / timeout
  const x1 = mk('https://mp.weixin.qq.com/', '', { netError: true });
  x1.put(PNG);
  H.check('network error -> #err:net', await x1.f('image/png'), '#err:net');
  const x2 = mk('https://mp.weixin.qq.com/', '', { timeout: true });
  x2.put(PNG);
  H.check('timeout -> #err:timeout', await x2.f('image/png'), '#err:timeout');

  H.summary();
})().catch(e => { console.error('THREW', e); process.exit(1); });
