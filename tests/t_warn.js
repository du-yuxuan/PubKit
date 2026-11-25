const H = require('./harness.js');
const w = H.makeDom();
H.load(w, '../plugin/content/content.js');
const fs = require('fs');
const src = fs.readFileSync('../plugin/content/content.js', 'utf8');
const cs = src.indexOf('// ── SVG Pitfall Diagnostics ──');
const ce = src.indexOf('// Strips WeChat-rejected markup');
const warn = w.eval(['(function () {', src.slice(cs, ce), 'return warnSVGPitfalls;', '})()'].join(String.fromCharCode(10)));

H.check('clean svg -> no warnings', warn('<svg viewBox="0 0 750 100"><rect width="100" height="50"/></svg>').length, 0);
H.check('plain html -> no warnings', warn('<p>hello</p>').length, 0);
H.check('empty -> no warnings', warn('').length, 0);

{
  const r = warn('<svg viewBox="0 0 750 100"><rect width="100%" height="50"/></svg>');
  H.check('width=100% flagged', r.length, 1);
  H.checkContains('width message mentions pixel width', r[0] || '', '像素宽高');
}
{
  const r = warn('<svg><rect style="max-width:600px"/></svg>');
  H.check('max-width flagged', r.length, 1);
  H.checkContains('max-width message', r[0] || '', 'max-width');
}
{
  const r = warn('<svg><rect style="margin-left:-100%"/></svg>');
  H.check('negative margin-left flagged', r.length, 1);
  H.checkContains('margin message', r[0] || '', 'margin-left');
}
{
  const r = warn('<svg><g style="position:absolute;top:0"><rect/></g></svg>');
  H.check('position without flex flagged', r.length, 1);
  H.checkContains('position message', r[0] || '', 'flex');
}
{
  const r = warn('<svg><g style="display:flex;position:relative"><rect/></g></svg>');
  H.check('position inside flex is fine', r.length, 0);
}
{
  const r = warn('<svg><animate attributeName="width" repeatCount="indefinite" values="1;2"/></svg>');
  H.check('width+indefinite flagged', r.length, 1);
  H.checkContains('loop message', r[0] || '', '循环会失效');
}
{
  const r = warn('<svg><animate attributeName="width" repeatCount="3" values="1;2"/></svg>');
  H.check('finite width loop is fine', r.length, 0);
}
{
  const r = warn('<svg><animate attributeName="opacity" repeatCount="indefinite" values="1;0"/></svg>');
  H.check('opacity+indefinite is fine', r.length, 0);
}
{
  const r = warn('<svg><rect width="100%" style="max-width:600px;margin-left:-50%"/></svg>');
  H.check('multiple pitfalls on one element all reported', r.length, 3);
}
{
  // duplicate pitfalls must be de-duplicated
  const r = warn('<svg><rect width="100%"/><rect width="100%"/></svg>');
  H.check('duplicates de-duplicated', r.length, 1);
}
H.summary();
