const H = require('./harness.js');
const w = H.makeDom();
H.load(w, '../plugin/content/content.js');
const doc = w.document;
const ta = doc.getElementById('mpi-html-input');
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  // capture the hidden <input type=file> the plugin creates
  let pickedFiles = [];
  const realCreate = doc.createElement.bind(doc);
  doc.createElement = function (tag) {
    const el = realCreate(tag);
    if (String(tag).toLowerCase() === 'input') {
      Object.defineProperty(el, 'click', { value: function () {
        setTimeout(() => {
          try { Object.defineProperty(el, 'files', { value: pickedFiles, configurable: true }); } catch (e) {}
          el.onchange && el.onchange();
        }, 5);
      } });
    }
    return el;
  };

  // FileReader stub: jsdom has it, but ensure result is a data URL
  const pngBytes = Buffer.from('89504e470d0a1a0a', 'hex');
  const file = {
    name: 'a.png', type: 'image/png', size: pngBytes.length,
    __buf: pngBytes
  };
  w.FileReader = class {
    readAsDataURL(f) {
      const self = this;
      setTimeout(() => {
        self.result = 'data:image/png;base64,' + f.__buf.toString('base64');
        self.onload && self.onload();
      }, 5);
    }
  };

  ta.value = '<p>x</p><img src="./local/a.png">';
  ta.dispatchEvent(new w.Event('input', { bubbles: true }));
  await sleep(400);
  H.check('local pending -> inject disabled', doc.getElementById('mpi-inject-btn').disabled, true);
  H.check('upload-local btn visible', doc.getElementById('mpi-image-actions').style.display, 'flex');

  // mock upload success
  w.chrome.runtime.sendMessage = (msg, cb) => { setTimeout(() => cb({ cdnUrl: 'https://mmbiz.qpic.cn/local/xyz' }), 10); return true; };

  pickedFiles = [file];
  doc.getElementById('mpi-upload-local-btn').click();
  await sleep(400);

  const st = w.__mpInjector.getState();
  console.log('uploadedUrlMap size:', st.uploadedUrlMap);
  H.check('local uploaded', st.uploadedUrlMap, 1);
  H.check('inject enabled after local upload', doc.getElementById('mpi-inject-btn').disabled, false);
  console.log('badges:', Array.from(doc.querySelectorAll('.mpi-badge')).map(b => b.textContent).join(','));

  doc.getElementById('mpi-inject-btn').click();
  await sleep(100);
  console.log('editor:', w.__pm.innerHTML);
  H.checkContains('local cdn injected', w.__pm.innerHTML, 'https://mmbiz.qpic.cn/local/xyz');

  // cache: re-run with same filename, no sendMessage call needed
  let calls = 0;
  w.chrome.runtime.sendMessage = (msg, cb) => { calls++; setTimeout(() => cb({ cdnUrl: 'SHOULD_NOT_BE_CALLED' }), 5); return true; };
  ta.value = '<img src="./other/a.png">';
  ta.dispatchEvent(new w.Event('input', { bubbles: true }));
  await sleep(300);
  pickedFiles = [file];
  doc.getElementById('mpi-upload-local-btn').click();
  await sleep(400);
  H.check('cache hit avoided upload call', calls, 0);
  H.check('cache hit injected', w.__mpInjector.getState().uploadedUrlMap, 1);

  H.summary();
})().catch(e => { console.error('THREW', e); process.exit(1); });
