// _splitDeclarations / _parseDeclarations edge cases
const H = require('./harness.js');
const w = H.makeDom();
const fs = require('fs');
w.eval(fs.readFileSync('_extracted.js','utf8'));
console.log('--- declaration splitting ---');
H.check('plain', w._parseDeclarations('color:red; font-size:12px'), {color:'red','font-size':'12px'});
H.check('data uri semicolon', w._parseDeclarations('background:url(data:image/png;base64,AAA);color:red'), {'background':'url(data:image/png;base64,AAA)','color':'red'});
H.check('quoted semicolon', w._parseDeclarations('content:"a;b";color:red'), {'content':'"a;b"','color':'red'});
H.check('single quoted', w._parseDeclarations("content:'a;b'"), {'content':"'a;b'"});
H.check('escaped quote', w._parseDeclarations('content:"a\\"b";color:red'), {'content':'"a\\"b"','color':'red'});
H.check('empty value dropped', w._parseDeclarations('color:;fill:red'), {fill:'red'});
H.check('no colon skipped', w._parseDeclarations('garbage;color:red'), {color:'red'});
H.check('prop lowercased', w._parseDeclarations('COLOR:Red'), {color:'Red'});
H.check('trailing semicolon', w._parseDeclarations('color:red;'), {color:'red'});
H.check('func with semicolon in url quoted', w._parseDeclarations('background:url("http://x/a;b.png")'), {'background':'url("http://x/a;b.png")'});
H.check('nested parens', w._parseDeclarations('filter:progid:DXImageTransform.Microsoft.gradient(startColorstr=#fff);color:red'), {'filter':'progid:DXImageTransform.Microsoft.gradient(startColorstr=#fff)','color':'red'});
console.log('');
H.summary();
