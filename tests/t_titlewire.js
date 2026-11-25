const H = require('./harness.js');
const w = H.makeDom();
H.load(w, '../plugin/content/content.js');

const ta = w.document.createElement('textarea');
ta.id = 'title';
w.document.body.appendChild(ta);

const htmlInput = w.document.getElementById('mpi-html-input');
const titleInput = w.document.getElementById('mpi-title-input');
const injectBtn = w.document.getElementById('mpi-inject-btn');
const clearBtn = w.document.getElementById('mpi-clear-btn');

// Let the mutation observer fire (300ms debounce).
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  // 1. no title typed -> inject does not touch the textarea
  htmlInput.value = '<p>hello</p>';
  htmlInput.dispatchEvent(new w.Event('input', { bubbles: true }));
  await sleep(400);
  injectBtn.click();
  await sleep(50);
  H.check('title untouched when input blank', ta.value, '');
  H.check('body injected', w.__pm.innerHTML.indexOf('<p>hello</p>') >= 0, true);

  // 2. whitespace-only title is treated as blank
  titleInput.value = '   ';
  htmlInput.value = '<p>again</p>';
  htmlInput.dispatchEvent(new w.Event('input', { bubbles: true }));
  await sleep(400);
  injectBtn.click();
  await sleep(50);
  H.check('whitespace-only title ignored', ta.value, '');

  // 3. real title is written on inject
  titleInput.value = '  真实标题  ';
  htmlInput.value = '<p>third</p>';
  htmlInput.dispatchEvent(new w.Event('input', { bubbles: true }));
  await sleep(400);
  injectBtn.click();
  await sleep(50);
  H.check('title trimmed and applied', ta.value, '真实标题');
  H.check('body injected with title set', w.__pm.innerHTML.indexOf('<p>third</p>') >= 0, true);

  // 4. clear button resets the title field
  injectBtn.click();   // injected -> now clears
  await sleep(50);
  H.check('clear button empties title field', titleInput.value, '');

  // 5. missing textarea must not block injection
  ta.remove();
  titleInput.value = 'no-textarea';
  htmlInput.value = '<p>noTa</p>';
  htmlInput.dispatchEvent(new w.Event('input', { bubbles: true }));
  await sleep(400);
  let threw = null;
  try { injectBtn.click(); } catch (e) { threw = e; }
  await sleep(50);
  H.check('no throw when textarea absent', threw === null, true);
  H.check('body still injected', w.__pm.innerHTML.indexOf('<p>noTa</p>') >= 0, true);

  H.summary();
})();
