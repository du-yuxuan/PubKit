const H = require('./harness.js');
const w = H.makeDom();
H.load(w, '../plugin/content/content.js');
const src = require('fs').readFileSync('../plugin/content/content.js','utf8');
const cs = src.indexOf('const SVG_BANNED_ATTRS');
const ce = src.indexOf('// ── Image Classifier');
const fn = src.slice(cs, ce);
const pre = ['(function () {', fn, 'return sanitizeSVG;', '})()'].join(String.fromCharCode(10));
const sanitize = w.eval(pre);
const NL = String.fromCharCode(10);
let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra ? NL + '       ' + extra : '')); }
}
function styleOf(html) {
  const m = html.match(/style="([^"]*)"/);
  return m ? m[1] : '';
}

// 1. element with no style gets outline:none injected
{
  const out = sanitize('<svg><rect width="10" height="10"></rect></svg>');
  const s = styleOf(out);
  check('no-style element receives outline:none', /outline\s*:\s*none/.test(s), s);
  check('no-style element keeps other attrs', /width="10"/.test(out), out);
}

// 2. element with style keeps its decls and gains outline:none
{
  const out = sanitize('<svg><rect style="fill:red"></rect></svg>');
  const s = styleOf(out);
  check('styled element keeps fill:red', /fill\s*:\s*red/.test(s), s);
  check('styled element gains outline:none', /outline\s*:\s*none/.test(s), s);
}

// 3. existing outline is not duplicated
{
  const out = sanitize('<svg><rect style="outline:none;fill:red"></rect></svg>');
  const s = styleOf(out);
  const n = (s.match(/outline\s*:/g) || []).length;
  check('existing outline not duplicated (count=' + n + ')', n === 1, s);
}

// 4. outline: 0 / outline:0px also counts as present
{
  const out = sanitize('<svg><rect style="outline:0;fill:red"></rect></svg>');
  const s = styleOf(out);
  const n = (s.match(/outline\s*:/g) || []).length;
  check('outline:0 treated as present (count=' + n + ')', n === 1, s);
}

// 5. quoted url still stripped, and outline added alongside
{
  const out = sanitize('<svg><rect style="background:url(&quot;https://a.com/x.png&quot;)"></rect></svg>');
  const s = styleOf(out);
  check('url quotes stripped', /url\(https:\/\/a\.com\/x\.png\)/.test(s), s);
  check('outline added to url() style', /outline\s*:\s*none/.test(s), s);
}

// 6. nested svg children also get the fix
{
  const out = sanitize('<svg><g transform="translate(1,2)"><rect width="5" height="5"></rect></g></svg>');
  const outs = out.match(/style="([^"]*)"/g) || [];
  const allHaveOutline = outs.length > 0 && outs.every(function (m) { return /outline\s*:\s*none/.test(m); });
  check('all nested elements get outline:none (' + outs.length + ' styles)', allHaveOutline, out);
}

// 7. banned attributes still removed alongside outline work
{
  const out = sanitize('<svg><rect class="a" id="b" width="5" height="5"></rect></svg>');
  check('class still removed', !/class=/.test(out), out);
  check('id still removed', !/id=/.test(out), out);
  check('outline still added after attr scrub', /outline\s*:\s*none/.test(styleOf(out)), out);
}

// 8. text/tspan handling unaffected
{
  const out = sanitize('<svg><text>hello</text></svg>');
  check('tspan wrapping still happens', /<tspan leaf="">/.test(out), out);
  const out2 = sanitize('<svg><text><tspan>hi</tspan></text></svg>');
  const n2 = (out2.match(/<tspan/g) || []).length;
  check('existing tspan not double-wrapped (count=' + n2 + ')', n2 === 1, out2);
  check('tspan content preserved', /hi<\/tspan>/.test(out2), out2);
}

console.log(NL + 'RESULT: ' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
