const fs = require('fs');
const { JSDOM } = require('jsdom');
const H = require('./harness.js');
const dom = new JSDOM('<!DOCTYPE html><html><body></body></html>', { runScripts: 'dangerously' });
const w = dom.window;
global.document = w.document;
global.DOMParser = w.DOMParser;
w.eval(fs.readFileSync('_extracted.js', 'utf8'));

function rules(css) { return w.parseCSSRules(css); }
function sel(css) { return rules(css).map(r => r.selectors.join('|')); }
function decl(css) { return rules(css).map(r => r.declarations.trim()); }

console.log('--- selectors ---');
H.check('simple', sel('.a{color:red}'), ['.a']);
H.check('multi selector', sel('h1, h2 { margin: 0 }'), ['h1|h2']);
H.check('descendant', sel('div p { color: red }'), ['div p']);
H.check('child', sel('ul > li { color: red }'), ['ul > li']);
H.check('attr', sel('a[href^="http"] { color: red }'), ['a[href^="http"]']);
H.check('pseudo', sel('a:hover { color: red }'), ['a:hover']);
H.check('pseudo-element', sel('p::first-line { color: red }'), ['p::first-line']);
H.check('universal', sel('* { margin: 0 }'), ['*']);
H.check('nth-child', sel('li:nth-child(2n+1) { color: red }'), ['li:nth-child(2n+1)']);
H.check('id', sel('#main { color: red }'), ['#main']);
H.check('not()', sel('p:not(.x) { color: red }'), ['p:not(.x)']);
H.check('escaped', sel('.a\\.b { color: red }'), ['.a\\.b']);

console.log('--- at-rules ---');
H.check('media recursed', sel('@media (max-width:600px){ .a{color:red} }'), ['.a']);
H.check('media decl kept', decl('@media (max-width:600px){ .a{color:red} }'), ['color:red']);
H.check('supports recursed', sel('@supports (display:grid){ .a{color:red} }'), ['.a']);
H.check('nested media', sel('@media screen{ @media (max-width:600px){ .a{color:red} } }'), ['.a']);
H.check('keyframes dropped', sel('@keyframes spin{ from{transform:none} to{transform:none} }'), []);
H.check('font-face dropped', sel('@font-face{ font-family:X }'), []);
H.check('page dropped', sel('@page { margin: 0 }'), []);
H.check('media with comma rules', sel('@media (max-width:600px){ .a{color:red} .b{color:blue} }'), ['.a', '.b']);

console.log('--- native nesting ---');
H.check('nested flat', sel('.a { color: red; .b { color: blue } }'), ['.a', '.a .b']);
H.check('nested decls', decl('.a { color: red; .b { color: blue } }'), ['color: red', 'color: blue']);
H.check('nested ampersand', sel('.a { &.b { color: blue } }'), ['.a &.b']);
H.check('nested deep', sel('.a { .b { .c { color: red } } }'), ['.a .b .c']);
H.check('nested with pseudo', sel('.a { &:hover { color: red } }'), ['.a &:hover']);
H.check('nested media inside', sel('.a { color: red; @media (max-width:1px){ color: blue } }'), ['.a']);
H.check('nested trailing decl', sel('.a { .b { color: blue } color: red; }'), ['.a .b', '.a']);

console.log('--- strings / comments / braces ---');
H.check('brace in string', decl('.q::before { content: "{" }'), ['content: "{"']);
H.check('brace in string 2', decl('.q::after { content: "}" }'), ['content: "}"']);
H.check('brace in url', sel('.a { background: url("x{y}.png") }'), ['.a']);
H.check('comment stripped from decl', decl('.a { /* c */ color: red /* d */ }'), ['color: red']);
H.check('comment between rules', sel('.a{color:red}/* mid */.b{color:blue}'), ['.a', '.b']);
H.check('line comment', sel('.a{color:red}\n// line\n.b{color:blue}'), ['.a', '// line\n.b']);
H.check('empty rule', sel('.a { }'), ['.a']);
H.check('stray selector no block', sel('.a'), []);
H.check('unclosed block', sel('.a { color: red'), ['.a']);
H.check('data uri braces', sel('.a{background:url(data:image/svg+xml;base64,AAAA)}'), ['.a']);
H.check('multiple decls', decl('.a { color: red; font-size: 12px; }'), ['color: red; font-size: 12px;']);
H.check('semicolon in url', decl('.a{background:url("a;b.png")}'), ['background:url("a;b.png")']);
H.check('escaped quote in string', decl('.a::before{content:"\\\""}'), ['content:"\\\""']);

console.log('');
H.summary();
