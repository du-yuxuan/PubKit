// Regression: the <svg> ROOT element must get the same banned-attribute scrub
// as its descendants (querySelectorAll('*') only covers descendants), and an
// ancestor foreignObject must keep the scrub off even when a nested <svg>
// sits between it and the element.
const H = require('./harness.js');
const fs = require('fs');
const w = H.makeDom();
H.load(w, '../plugin/content/content.js');
const src = fs.readFileSync(__dirname + '/../plugin/content/content.js', 'utf8');
const cs = src.indexOf('const SVG_BANNED_ATTRS');
const ce = src.indexOf('function classifyImages');
H.checkTrue('extract markers found', cs > 0 && ce > cs);
const api = w.eval(['(function () {', src.slice(cs, ce), 'return { sanitize: sanitizeSVG, warn: warnSVGPitfalls };', '})()'].join(String.fromCharCode(10)));
const svg = api.sanitize;

console.log('--- svg root attribute scrub ---');
// id on the root breaks every url(#id) reference in the same way one on a
// child does, and WeChat rejects it outright.
H.checkNotContains('root id removed', svg('<svg id="s"><rect/></svg>'), 'id=');
H.checkNotContains('root class removed', svg('<svg class="c"><rect/></svg>'), 'class=');
H.checkNotContains('root href removed', svg('<svg href="x"><rect/></svg>'), 'href');
H.checkNotContains('root xmlns:xlink removed', svg('<svg xmlns:xlink="http://www.w3.org/1999/xlink"><rect/></svg>'), 'xmlns:xlink');
H.checkContains('root still serialises as svg', svg('<svg id="s"><rect/></svg>'), '<svg>');
H.checkContains('root children still get outline', svg('<svg id="s"><rect/></svg>'), 'outline: none');

// scrubbing the root must not eat the presentation attributes that matter
H.checkContains('viewBox survives root scrub', svg('<svg id="s" viewBox="0 0 750 100"><rect/></svg>'), 'viewBox="0 0 750 100"');
H.checkContains('mp-style-type data-value survives', svg('<svg id="s"><mp-style-type data-value="10000"/></svg>'), 'data-value="10000"');
// a referenced id must go, even though the reference itself survives as text
H.checkNotContains('gradient defs id removed', svg('<svg><defs><linearGradient id="g"/></defs><rect fill="url(#g)"/></svg>'), 'id="g"');

// ── nested <svg> inside a foreignObject ──
// The inner svg is still real SVG, but it lives under HTML that WeChat renders
// as body content, so the SVG-only fixes must not reach it.
console.log('--- nested svg inside foreignObject ---');
{
  const out = svg('<svg><foreignObject><svg><rect style="fill:red"/></svg></foreignObject></svg>');
  H.checkContains('outer svg kept', out, '<svg>');
  H.checkContains('inner svg kept', out, '<svg><rect');
  H.checkNotContains('inner rect untouched by outline', out, 'outline');
  H.checkContains('inner rect keeps fill', out, 'fill:red');
  H.checkContains('foreignObject kept', out, 'foreignObject');
}
{
  const out = svg('<svg><foreignObject><svg><g id="keep"/></svg></foreignObject></svg>');
  H.checkContains('inner svg id left alone', out, 'id="keep"');
}
{
  // text inside the nested svg must not be force-wrapped either
  const out = svg('<svg><foreignObject><svg><text>hi</text></svg></foreignObject></svg>');
  H.checkNotContains('no tspan under foreignObject', out, 'tspan');
}
{
  // sibling SVG *outside* the foreignObject still gets the full treatment
  const out = svg('<svg><foreignObject><svg><rect/></svg></foreignObject><rect id="r"/></svg>');
  H.checkNotContains('sibling id still removed', out, 'id="r"');
  H.checkContains('sibling still gets outline', out, 'outline: none');
}
{
  // foreignObject nested under a <g> deeper than one level
  const out = svg('<svg><g><foreignObject><svg><rect style="fill:red"/></svg></foreignObject></g></svg>');
  H.checkContains('outer g still gets outline', out, '<g style="outline: none">');
  H.checkContains('inner rect keeps its own style only', out, '<rect style="fill:red">');
  H.checkNotContains('inner svg not scrubbed', out, '<rect style="fill:red; outline');
}

H.summary();
