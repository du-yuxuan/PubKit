const H = require('./harness.js');
const w = H.makeDom();
H.load(w, '../plugin/content/content.js');
const doc = w.document;
const ta = doc.getElementById('mpi-html-input');
const sleep = ms => new Promise(r => setTimeout(r, ms));

// 条件等待：图片上传是异步流水线（crypto.subtle.digest → storage.get →
// storage.set → render），用固定 sleep 会在系统繁忙时偶发失败。
// 这里等到「期望的终态」真的出现为止，再继续断言。
async function waitFor(predicate, timeoutMs) {
  const deadline = Date.now() + (timeoutMs || 5000);
  while (Date.now() < deadline) {
    let ok = false;
    try { ok = predicate(); } catch (e) { ok = false; }
    if (ok) return true;
    await sleep(20);
  }
  return false;
}

(async () => {
  // ── dataUrl image: upload mocked via chrome.runtime.sendMessage ──
  w.chrome.runtime.sendMessage = (msg, cb) => {
    if (msg.type === 'uploadImage') {
      setTimeout(() => cb({ cdnUrl: 'https://mmbiz.qpic.cn/cdn/abc123' }), 10);
      return true;
    }
    cb(undefined); return true;
  };

  const png = 'data:image/png;base64,iVBORw0KGgo=';
  ta.value = '<p>before</p><img src="' + png + '"><p>after</p>';
  ta.dispatchEvent(new w.Event('input', { bubbles: true }));
  const uploaded = await waitFor(() => doc.querySelector('.mpi-badge-matched'));

  H.check('image section visible', doc.getElementById('mpi-image-section').style.display, 'block');
  H.check('upload finished (waited for badge)', uploaded, true);
  H.check('image list has 1 row', doc.getElementById('mpi-image-list').children.length, 1);
  H.check('badge says 已上传', doc.querySelector('.mpi-badge-matched') && doc.querySelector('.mpi-badge-matched').textContent, '已上传');
  H.check('image actions hidden (no local)', doc.getElementById('mpi-image-actions').style.display, 'none');

  // inject: url should be replaced
  doc.getElementById('mpi-inject-btn').click();
  await sleep(100);
  H.checkContains('cdn url injected', w.__pm.innerHTML, 'https://mmbiz.qpic.cn/cdn/abc123');
  H.checkNotContains('data url gone', w.__pm.innerHTML, 'base64,iVBORw0KGgo');
  H.checkContains('surrounding text kept', w.__pm.innerHTML, 'before');

  // ── upload failure: img should be dropped ──
  doc.getElementById('mpi-inject-btn').click();
  await sleep(100);
  w.chrome.runtime.sendMessage = (msg, cb) => { setTimeout(() => cb({ cdnUrl: null }), 10); return true; };
  // use a different dataUrl so the upload cache cannot replay the earlier success
  const png2 = 'data:image/png;base64,AAAAFAILEDUPLOAD';
  ta.value = '<p>x</p><img src="' + png2 + '">';
  ta.dispatchEvent(new w.Event('input', { bubbles: true }));
  const failedBadge = await waitFor(() => doc.querySelector('.mpi-badge-failed'));
  H.check('failed badge shown', failedBadge && doc.querySelector('.mpi-badge-failed').textContent, '失败');
  H.check('inject still enabled after failure', doc.getElementById('mpi-inject-btn').disabled, false);
  doc.getElementById('mpi-inject-btn').click();
  await sleep(100);
  H.checkContains('failed img dropped', w.__pm.innerHTML, 'x</p>');
  H.checkNotContains('failed img not present', w.__pm.innerHTML, 'base64');

  H.summary();
})().catch(e => { console.error('THREW', e); process.exit(1); });
