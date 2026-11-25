// foreignObject carries plain HTML that WeChat renders as body content, not
// as SVG graphics. The SVG-only fixes (outline:none, banned-attr scrub,
// <tspan leaf> wrapping) must not touch markup inside a foreignObject.
const H = require('./harness.js');
const fs = require('fs');
const w = H.makeDom();
H.load(w, '../plugin/content/content.js');
const src = fs.readFileSync(__dirname + '/../plugin/content/content.js', 'utf8');
const cs = src.indexOf('const SVG_BANNED_ATTRS');
const ce = src.indexOf('// ── Image Classifier');
const svg = w.eval(['(function () {', src.slice(cs, ce), 'return sanitizeSVG;', '})()'].join(String.fromCharCode(10)));

// 1. outline:none is NOT added to HTML inside foreignObject
{
  const out = svg('<svg><foreignObject><section><p>x</p></section></foreignObject></svg>');
  H.checkNotContains('no outline on foreignObject itself', out, '<foreignObject style=');
  H.checkNotContains('no outline on inner section', out, '<section style=');
  H.checkNotContains('no outline on inner p', out, '<p style=');
  H.checkContains('foreignObject preserved', out, 'foreignObject');
  H.checkContains('inner section preserved', out, '<section>');
  H.checkContains('inner p preserved', out, '<p>x</p>');
}

// 2. <text> inside foreignObject is NOT wrapped in tspan
{
  const out = svg('<svg><foreignObject><text>plain html text</text></foreignObject></svg>');
  H.checkNotContains('no tspan inside foreignObject', out, 'tspan');
  H.checkContains('foreignObject text preserved', out, 'plain html text');
}

// 3. banned attrs on HTML inside foreignObject are left alone (HTML, not SVG)
{
  const out = svg('<svg><foreignObject><div id="keep" class="keep">x</div></foreignObject></svg>');
  H.checkContains('id inside foreignObject kept', out, 'id=');
  H.checkContains('class inside foreignObject kept', out, 'class=');
}

// 4. SVG elements OUTSIDE foreignObject still get the full treatment
{
  const out = svg('<svg><foreignObject><p>html</p></foreignObject><rect id="r" width="5"></rect></svg>');
  H.checkContains('rect still gets outline', out, 'outline');
  H.checkNotContains('rect id still removed', out, 'id="r"');
  H.checkContains('html inside foreignObject still untouched', out, '<p>html</p>');
}

// 5. deeply nested HTML inside foreignObject is skipped too
{
  const out = svg('<svg><g><foreignObject><div><span><b>deep</b></span></div></foreignObject></g></svg>');
  H.checkNotContains('no outline on deep b', out, '<b style=');
  H.checkContains('deep content preserved', out, 'deep');
}

// 6. the nested structure the research doc calls the core layout vehicle
{
  const html = '<section><section><svg><g><foreignObject><section><p>inner</p></section></foreignObject></g></svg></section></section>';
  const out = svg(html);
  const n = (out.match(/<section>/g) || []).length;
  H.check('all sections survive verbatim (got ' + n + ')', n, 3);
}

H.summary();
