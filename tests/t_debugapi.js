// window.__mpInjector.inject() must inject, not clear, and must not be
// defeated by the async processing pipeline.
const H = require('./harness.js');
const w = H.makeDom();
H.load(w, '../plugin/content/content.js');

// The real editor page keeps the headline in <textarea id="title">.
// The harness leaves it out so setTitle() fallback tests stay honest,
// so this test supplies its own.
const ta = w.document.createElement('textarea');
ta.id = 'title';
w.document.body.appendChild(ta);
const NL = String.fromCharCode(10);

(async function () {
  // The button toggles to "clear" once injected === true, but inject() is a
  // pure inject API and must keep injecting on every call.
  const r1 = await w.__mpInjector.inject('<p>first</p>');
  H.check('first inject() returns true', r1, true);
  await new Promise(r => setTimeout(r, 300));
  H.checkContains('first inject() lands in editor', w.__mpInjector.getEditorContent(), 'first');

  const r2 = await w.__mpInjector.inject('<p>second</p>');
  H.check('second inject() still injects (not clears)', r2, true);
  await new Promise(r => setTimeout(r, 300));
  H.checkContains('second inject() content present', w.__mpInjector.getEditorContent(), 'second');

  // inject() with no argument injects whatever was processed last.
  await w.__mpInjector.processHtml('<p>third</p>');
  await w.__mpInjector.inject();
  await new Promise(r => setTimeout(r, 300));
  H.checkContains('inject() with no arg uses current processedHtml', w.__mpInjector.getEditorContent(), 'third');

  // Title round trip through the debug API.
  w.__mpInjector.setTitle('My Title');
  H.check('setTitle round trip', w.__mpInjector.getTitle(), 'My Title');
  await w.__mpInjector.inject('<p>fourth</p>');
  await new Promise(r => setTimeout(r, 300));
  H.check('title survives debug inject', w.__mpInjector.getTitle(), 'My Title');
  H.checkContains('fourth inject() landed', w.__mpInjector.getEditorContent(), 'fourth');

  // inject() with a falsy argument keeps the current processedHtml, so it
  // must not throw and must still report success.
  let r5;
  try { r5 = await w.__mpInjector.inject(''); } catch (e) { r5 = 'THREW ' + e.message; }
  H.check('inject(empty) does not throw', r5, true);

  H.summary();
})();
