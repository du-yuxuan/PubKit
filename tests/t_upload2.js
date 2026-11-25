const H = require('./harness.js');
const w = H.makeDom();
H.load(w, '../plugin/content/content.js');
const doc = w.document;
const ta = doc.getElementById('mpi-html-input');
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  w.chrome.runtime.sendMessage = (msg, cb) => { setTimeout(() => cb({ cdnUrl: null }), 10); return true; };
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==';
  ta.value = '<p>x</p><img src="' + png + '"><img src="https://example.com/y.png"><img src="./local/a.png">';
  ta.dispatchEvent(new w.Event('input', { bubbles: true }));
  await sleep(600);

  console.log('--- state ---');
  const st = w.__mpInjector.getState();
  console.log('classified:', JSON.stringify(st.classified && { r: st.classified.remote.length, l: st.classified.local.length, d: st.classified.dataUrl.length }));
  console.log('uploadedUrlMap:', st.uploadedUrlMap, 'injected:', st.injected);
  console.log('rows:', doc.getElementById('mpi-image-list').children.length);
  console.log('badges:', Array.from(doc.querySelectorAll('.mpi-badge')).map(b => b.textContent).join(','));
  console.log('imageActions display:', doc.getElementById('mpi-image-actions').style.display);
  console.log('toast text:', doc.getElementById('mpi-toast').textContent);
  H.check('3 image rows', doc.getElementById('mpi-image-list').children.length, 3);
  H.check('local action buttons visible', doc.getElementById('mpi-image-actions').style.display, 'flex');
  H.check('inject disabled while local pending', doc.getElementById('mpi-inject-btn').disabled, true);

  // Skip local
  doc.getElementById('mpi-skip-local-btn').click();
  await sleep(50);
  H.check('after skip: inject enabled', doc.getElementById('mpi-inject-btn').disabled, false);
  H.check('after skip: actions hidden', doc.getElementById('mpi-image-actions').style.display, 'none');
  console.log('badges after skip:', Array.from(doc.querySelectorAll('.mpi-badge')).map(b => b.textContent).join(','));

  // inject
  doc.getElementById('mpi-inject-btn').click();
  await sleep(100);
  console.log('editor:', w.__pm.innerHTML);
  H.checkNotContains('failed images dropped', w.__pm.innerHTML, 'img');
  H.summary();
})().catch(e => { console.error('THREW', e); process.exit(1); });
