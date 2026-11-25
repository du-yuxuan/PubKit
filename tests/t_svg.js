// SVG sanitizer unit tests (svg-sanitizer is inlined in content.js)
const H = require('./harness.js');
const w = H.makeDom();
const fs = require('fs');
w.eval("var SVG_BANNED_ATTRS = ['id', 'class', 'defs', 'href', 'xlink:href'];");
w.eval("var SVG_BANNED_ELEMENTS = ['script', 'style', 'embed', 'defs'];");
w.eval(fs.readFileSync('_extracted.js','utf8'));
const S = w.sanitizeSVG;

console.log('--- svg sanitizer ---');
H.checkContains('tspan leaf added', S('<svg><text>hi</text></svg>'), '<tspan leaf="">hi</tspan>');
H.checkContains('script removed', S('<svg><script>alert(1)</script><circle r="5"/></svg>'), 'circle');
H.checkNotContains('script content gone', S('<svg><script>alert(1)</script><circle r="5"/></svg>'), 'alert');
H.checkNotContains('style element removed', S('<svg><style>rect{fill:red}</style><rect/></svg>'), '<style');
H.checkNotContains('defs removed', S('<svg><defs><g/></defs><g/></svg>'), '<defs');
H.checkNotContains('id attr removed', S('<svg><g id="a"/></svg>'), 'id=');
H.checkNotContains('class attr removed', S('<svg><g class="a"/></svg>'), 'class=');
H.checkNotContains('href attr removed', S('<svg><use href="#x"/></svg>'), 'href');
H.checkNotContains('xlink removed', S('<svg><image xlink:href="x.png"/></svg>'), 'xlink');
H.checkContains('url quotes stripped', S('<svg><rect style="background:url(&quot;https://x/a.png&quot;)"/></svg>'), 'url(https://x/a.png)');
H.checkContains('viewBox kept', S('<svg viewBox="0 0 750 100"><rect/></svg>'), 'viewBox="0 0 750 100"');
H.checkContains('animate kept', S('<svg><animate attributeName="opacity" begin="click" dur="1s"/></svg>'), 'begin="click"');
H.checkContains('non-svg passthrough', S('<p>hello</p>'), '<p>hello</p>');
H.checkContains('nested svg kept', S('<div><svg><rect/></svg></div>'), '<svg>');
H.checkContains('existing tspan not double-wrapped', S('<svg><text><tspan>a</tspan></text></svg>'), '<tspan style="outline: none">a</tspan>');
H.checkContains('plain text node in svg kept', S('<svg viewBox="0 0 2 2">x</svg>'), 'x');
H.check('empty string', S(''), '');

// ── foreignObject 内的 HTML 必须原样保留 ──
//
// 2026-10 真机定位的头号根因是「行内内容没包 <span leaf="">」，
// 而 leaf 包裹是在生成侧做的。插件的净化管线**不能把它弄掉**——
// foreignObject 里的 HTML 按正文渲染，不参与 SVG 的属性净化，
// 所以 <span leaf="">、<img> 都必须原样留着。
{
  const fo = '<svg viewBox="0 0 750 100"><foreignObject x="0" y="0" width="750" height="100">' +
    '<section><p style="margin:0"><span leaf="">你好</span></p>' +
    '<span leaf=""><img src="https://x/a.png"/></span></section></foreignObject></svg>';
  const out = S(fo);
  H.checkContains('foreignObject 里的 <span leaf=""> 保留', out, '<span leaf="">你好</span>');
  H.checkContains('foreignObject 里的 <img> 保留', out, '<img src="https://x/a.png"');
  H.checkContains('foreignObject 本身保留', out, '<foreignObject');
}

console.log('');
H.summary();
