// Regression: the 2026-11-07 real-machine incident where a data-URI-inlined
// article injected as black boxes with most sections missing.
//
// Root cause: uploadImage passed the whole (up to ~1MB base64) dataUrl as a
// chrome.runtime.sendMessage payload, and the SW passed it again as
// chrome.scripting.executeScript args into the MAIN world. Small images
// (~100KB, what verify16 exercised) survived; megabyte data URIs did not —
// every upload failed, the raw 3.6MB HTML went into the editor, WeChat
// stripped the data: URLs (black boxes) and the oversized insertion was
// truncated (missing sections).
//
// Two things are pinned here:
//   1. uploadImage hands the big payload over through the SHARED DOM
//      (#mp-upload-stage) — the message it sends must not carry the dataUrl.
//   2. findLeftoverDataUris gates injection: if any data: image address
//      survives replacement, the inject path must refuse instead of
//      silently producing a broken article.
const fs = require('fs');
const path = require('path');
const { makeDom, load, check, checkTrue, summary } = require('./harness.js');
const { extractFunctions } = require('./extract.js');

const SRC = path.join(__dirname, '..', 'plugin', 'content', 'content.js');
const src = fs.readFileSync(SRC, 'utf8');

const w = makeDom();
load(w, SRC);

const fnSrc = extractFunctions(src, [
  { name: 'uploadImage', indent: true },
  { name: 'findLeftoverDataUris', indent: true }
]);

// ── 1. 上传交接：大数据走共享 DOM，消息体只带 mimeType ──
const BIG = 'data:image/png;base64,' + 'A'.repeat(900000); // ~900KB base64

const r = w.eval([
  '(function () {',
  '  var sent = [];',
  '  var origSend = chrome.runtime.sendMessage;',
  '  chrome.runtime.sendMessage = function (msg, cb) { sent.push(msg); if (cb) cb({ cdnUrl: "https://mmbiz.qpic.cn/x/640" }); };',
  fnSrc,
  '  return uploadImage(' + JSON.stringify(BIG) + ', "image/png").then(function (cdn) {',
  '    var stage = document.getElementById("mp-upload-stage");',
  '    return {',
  '      cdn: cdn,',
  '      sent: sent,',
  '      stageExists: !!stage,',
  '      stageCleared: stage ? (stage.textContent || "") === "" : false,',
  '      stageType: stage ? stage.getAttribute("type") : null,',
  '      origSend: typeof origSend',
  '    };',
  '  });',
  '})()'
].join('\n'));

r.then(function (res) {
  check('uploadImage resolves the CDN url from the response', res.cdn, 'https://mmbiz.qpic.cn/x/640');
  check('exactly one message sent', res.sent.length, 1);
  checkTrue('message carries no dataUrl (only mimeType + staged flag)',
    res.sent[0] && res.sent[0].payload
      && res.sent[0].payload.dataUrl === undefined
      && res.sent[0].payload.mimeType === 'image/png'
      && res.sent[0].payload.staged === true,
    JSON.stringify(res.sent[0] && res.sent[0].payload));
  checkTrue('serialized message stays small (no megabyte payload)',
    JSON.stringify(res.sent[0]).length < 200,
    'len=' + JSON.stringify(res.sent[0]).length);
  checkTrue('stage node created in the shared DOM', res.stageExists, '');
  check('stage node is a non-executing script holder', res.stageType, 'text/plain');
  checkTrue('stage node cleared after the upload returns', res.stageCleared, '');

  // ── 2. 注入守卫：替换后仍有 data: 图就拦住 ──
  const g = w.eval([
    '(function () {',
    fnSrc,
    '  return {',
    '    clean: findLeftoverDataUris("<section><p>no images here</p></section>"),',
    '    dirty: findLeftoverDataUris("<section style=\\"background-image:url(data:image/png;base64,AAA)\\"></section>"),',
    '    many: findLeftoverDataUris("<img src=\\"data:image/png;base64,A\\"><img src=\\"data:image/png;base64,B\\">")',
    '  };',
    '})()'
  ].join('\n'));

  check('clean html passes the gate', g.clean, null);
  checkTrue('leftover data uri is reported with a count',
    typeof g.dirty === 'string' && g.dirty.indexOf('1 处') >= 0, String(g.dirty));
  checkTrue('multiple leftovers counted',
    typeof g.many === 'string' && g.many.indexOf('2 处') >= 0, String(g.many));
  checkTrue('gate message says injection was stopped',
    typeof g.dirty === 'string' && g.dirty.indexOf('已停止注入') >= 0, String(g.dirty));

  summary();
});
