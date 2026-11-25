const H = require('./harness.js');
const w = H.makeDom();
H.load(w, '../plugin/content/content.js');

// A real WeChat editor page exposes <textarea id="title">.
const ta = w.document.createElement('textarea');
ta.id = 'title';
w.document.body.appendChild(ta);

const fired = [];
['input', 'change'].forEach(t => ta.addEventListener(t, () => fired.push(t)));

const api = w.__mpInjector;
H.checkTrue('debug API exposes setTitle', typeof api.setTitle === 'function');
H.checkTrue('debug API exposes getTitle', typeof api.getTitle === 'function');
H.checkTrue('title input rendered in sidebar', !!w.document.getElementById('mpi-title-input'));

// --- happy path ---
H.check('setTitle returns true', api.setTitle('测试标题'), true);
H.check('textarea value written', ta.value, '测试标题');
H.check('input event fired', fired.filter(x => x === 'input').length, 1);
H.check('change event fired', fired.filter(x => x === 'change').length, 1);
H.check('getTitle reads back', api.getTitle(), '测试标题');

// --- overwrite ---
H.check('overwrite returns true', api.setTitle('第二个标题'), true);
H.check('value replaced, not appended', ta.value, '第二个标题');
H.check('events fired again', fired.filter(x => x === 'input').length, 2);

// --- empty / null ---
H.check('empty string clears', api.setTitle(''), true);
H.check('value cleared', ta.value, '');
H.check('null clears', api.setTitle(null), true);
H.check('null value', ta.value, '');
H.check('undefined clears', api.setTitle(undefined), true);

// --- non-string coercion ---
H.check('number coerced', api.setTitle(12345), true);
H.check('number value', ta.value, '12345');

// --- missing element returns false, does not throw ---
const before = ta.value;
ta.id = 'title-removed';
let threw = null;
let ret;
try { ret = api.setTitle('x'); } catch (e) { threw = e; }
H.check('no throw when textarea missing', threw === null, true);
H.check('returns false when textarea missing', ret, false);
H.check('getTitle null when textarea missing', api.getTitle(), null);
ta.id = 'title';
H.check('old value untouched', ta.value, before);

// --- selector fallbacks ---
const ta2 = w.document.createElement('textarea');
ta2.id = 'title2';
ta2.className = 'js_title';
w.document.body.appendChild(ta2);
w.document.getElementById('title').remove();
H.check('falls back to .js_title selector', api.setTitle('fallback'), true);
H.check('fallback element written', ta2.value, 'fallback');

H.summary();
