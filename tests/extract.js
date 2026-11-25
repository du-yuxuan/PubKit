// Robust function extractor: handles strings, template literals, comments,
// and regex literals using a proper prev-significant-char heuristic.
//
// 作为 CLI 用时（node extract.js <file> <fn...>）把抽出的函数写进
// tests/_extracted.js；作为模块用时（require('./extract.js')）导出
// extractFrom / extractFunctions，供其它测试直接抽取单个函数。
//
// 为什么需要「作为模块用」：有些测试要单独抽几个函数在自己的沙箱里跑，
// 以前它们按源码位置切片（src.slice(src.indexOf('fn'), end)）——
// 那种写法在函数被挪位置后会切错范围（escapeHtml/escapeRe 提到顶层时就翻车了）。
const fs = require('fs');

function extractFrom(src, name, opts) {
  // opts.indent: 允许匹配带缩进的声明（IIFE 内部的函数）。
  //
  // 默认只认顶格，是因为 tests/_extracted.js 是被 eval 进页面的，
  // 顶格声明不会与页面里已有的名字撞车。放宽到允许缩进后，
  // 同一文件里同名函数会重复定义 —— 所以只在明确需要时打开。
  const pat = (opts && opts.indent)
    ? '^[ \\t]*(async\\s+)?function\\s+' + name.replace(/[$]/g, '\\$') + '\\s*\\('
    : '^(async\\s+)?function\\s+' + name.replace(/[$]/g, '\\$') + '\\s*\\(';
  const re = new RegExp(pat, 'm');
  const m = re.exec(src);
  if (!m) throw new Error('not found: ' + name);
  const start = m.index + (m[1] ? m[1].length : 0);
  // 跳过缩进与函数名，返回函数体起点
  let i = src.indexOf('{', start);
  if (i < 0) throw new Error('no brace: ' + name);
  let depth = 0, quote = '', prevSig = '';
  for (; i < src.length; i++) {
    const ch = src[i];
    if (quote) {
      if (ch === '\\') { i++; continue; }
      if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; prevSig = ch; continue; }
    if (ch === '/' && src[i + 1] === '/') { while (src[i] !== '\n') i++; continue; }
    if (ch === '/' && src[i + 1] === '*') { const e = src.indexOf('*/', i + 2); i = e === -1 ? src.length : e + 1; continue; }
    // regex literal: '/' preceded (ignoring whitespace) by an operator/punct
    if (ch === '/') {
      let k = i - 1;
      while (k >= 0 && /\s/.test(src[k])) k--;
      const pc = k >= 0 ? src[k] : '';
      const isRegex = pc === '' || /[=(,:[!&|?{};+\-*%<>~^]/.test(pc) || src.slice(k - 5, k + 1) === 'return';
      if (isRegex) {
        let j = i + 1, inClass = false, ok = false;
        while (j < src.length) {
          if (src[j] === '\\') { j += 2; continue; }
          if (src[j] === '[') inClass = true;
          else if (src[j] === ']') inClass = false;
          else if (src[j] === '/' && !inClass) { ok = true; break; }
          else if (src[j] === '\n') break;
          j++;
        }
        if (ok) { i = j; prevSig = '/'; continue; }
      }
    }
    if (ch === '{') depth++;
    else if (ch === '}') { depth--; if (depth === 0) return src.slice(m.index, i + 1); }
    if (!/\s/.test(ch)) prevSig = ch;
  }
  throw new Error('unbalanced: ' + name);
}

// 抽多个函数并拼成一段源码。
//
// names 可以是字符串数组，也可以是 {name, indent} 数组 ——
// 后者用于抽 IIFE 内部的函数（带缩进）。
function extractFunctions(src, names) {
  return names.map(function (n) {
    if (typeof n === 'string') return extractFrom(src, n);
    return extractFrom(src, n.name, { indent: n.indent });
  }).join('\n\n');
}

module.exports = { extractFrom, extractFunctions };

// ── CLI ──
if (require.main === module) {
  const src = fs.readFileSync(process.argv[2], 'utf8');
  const want = process.argv.slice(3);
  const out = want.map(function (n) { return extractFrom(src, n); });
  fs.writeFileSync(require('path').join(__dirname, '_extracted.js'), out.join('\n\n'));
  console.log('extracted: ' + want.join(', '));
}
