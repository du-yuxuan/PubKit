// ──────────────────────────────────────────────────────
// Content Script - injected into mp.weixin.qq.com pages
// Creates a floating sidebar in the editor page for HTML injection
// Includes all utilities inline (css-inliner, svg-sanitizer, image-classifier, upload-cache)
// ──────────────────────────────────────────────────────

// IIFE: keeps every declaration out of the page global scope
(function () {
  'use strict';

// ══════════════════════════════════════════════════════════
// UTILITIES - inlined so they're available in content script
// ══════════════════════════════════════════════════════════

// ── CSS Inliner ──
// Parses <style> blocks and applies declarations as inline styles so the
// WeChat editor keeps the layout (it strips <style> tags on paste).
function convertStylesToInline(html) {
  try {
    const container = document.createElement('div');
    container.innerHTML = html;

    const styleElements = Array.from(container.querySelectorAll('style'));
    if (styleElements.length === 0) return container.innerHTML;

    const cssTexts = styleElements.map(function(el) { return el.textContent || ''; });
    styleElements.forEach(function(el) { el.remove(); });

    const totalLen = cssTexts.reduce(function(n, t) { return n + t.length; }, 0);
    // Very large stylesheets are not worth inlining; keep markup, drop styles.
    if (totalLen > 50000) {
      console.warn('[mp-injector] CSS too large (' + totalLen + ' chars), stripping styles only');
      return container.innerHTML;
    }

    // Collect rules in document order so later rules override earlier ones.
    const rules = [];
    for (const cssText of cssTexts) {
      for (const rule of parseCSSRules(cssText)) rules.push(rule);
    }

    // Resolve the cascade the way a browser does.
    //
    // Three signals decide the winner for one property on one element,
    // compared in this order:
    //   1. important   - declarations flagged !important outrank plain ones
    //   2. specificity - id count, then class/attr/pseudo-class, then element
    //   3. source order - when the two above tie, the later rule wins
    //
    // The author's own inline style participates as a declaration of its own:
    // a plain inline style outranks every plain rule (specificity is treated as
    // "authored after the sheet, at the highest specificity"), but an !important
    // rule still beats a plain inline style, and an !important inline style beats
    // everything.
    //
    // Shorthands are expanded to longhands first, so that a later
    // `padding: 10px` correctly overrides an earlier `padding-left: 5px`,
    // exactly as the browser does.
    const INLINE = { important: false, spec: [1, 0, 0, 0], order: Infinity };
    const INLINE_IMP = { important: true, spec: [1, 0, 0, 0], order: Infinity };

    // beats(a, b) == true when declaration a wins over declaration b.
    const beats = (a, b) => {
      if (a.important !== b.important) return a.important;
      for (let k = 0; k < 4; k++) {
        if (a.spec[k] !== b.spec[k]) return a.spec[k] > b.spec[k];
      }
      return a.order >= b.order;
    };

    // winners.get(el) is a Map of prop -> { value, important, spec, order }.
    const winners = new Map();
    const winnersFor = (el) => {
      let m = winners.get(el);
      if (!m) { m = new Map(); winners.set(el, m); }
      return m;
    };

    // Seed every element with its own inline style. Plain inline declarations
    // get the INLINE rank, !important ones get INLINE_IMP.
    const inlineOf = (el) => {
      const raw = el.getAttribute('style') || '';
      if (!raw) return null;
      const decls = _parseDeclarationsWithFlags(raw);
      if (decls.length === 0) return null;
      const m = new Map();
      for (const d of decls) {
        const rank = d.important ? INLINE_IMP : INLINE;
        const prev = m.get(d.prop);
        if (!prev || beats(rank, prev)) m.set(d.prop, { value: d.value, rank: rank });
      }
      return m;
    };

    for (let r = rules.length - 1; r >= 0; r--) {
      const rule = rules[r];
      const decls = _parseDeclarationsWithFlags(rule.declarations);
      if (decls.length === 0) continue;

      for (const selector of rule.selectors) {
        const spec = _selectorSpecificity(selector);
        if (!spec) continue;

        let elements;
        try {
          elements = container.querySelectorAll(selector);
        } catch (e) {
          continue; // unsupported selector: skip only this one
        }

        for (const el of elements) {
          const own = winnersFor(el);
          // Seed lazily: only elements a rule actually matches need the
          // inline-style seed, so untouched elements stay untouched.
          if (!own.seeded) {
            own.seeded = true;
            const inline = inlineOf(el);
            if (inline) for (const [p, v] of inline) if (!own.has(p)) own.set(p, v);
          }
          for (const d of decls) {
            const rank = { important: d.important, spec: spec, order: r };
            const prev = own.get(d.prop);
            if (!prev || beats(rank, prev.rank)) {
              own.set(d.prop, { value: d.value, rank: rank });
            }
          }
        }
      }
    }

    // Only elements that actually received styles are touched.
    for (const [el, m] of winners) {
      m.delete('seeded');
      if (m.size > 0) {
        const out = {};
        for (const [p, v] of m) {
          // A winner flagged !important has to stay flagged. The flag is part
          // of the value the cascade resolved, and dropping it would silently
          // demote the declaration back below every other rule on the page.
          out[p] = v.rank.important ? v.value + ' !important' : v.value;
        }
        el.setAttribute('style', _serializeStyles(out));
      }
    }

      return container.innerHTML;
  } catch (e) {
    console.warn('[mp-injector] CSS inlining error:', e && e.message);
    return html;
  }
}

// Tokenize CSS into { selectors, declarations } pairs.
// Handles braces inside strings, comments, and nested at-rule blocks.
// @media/@supports blocks are recursed into so their inner rules are kept.
function parseCSSRules(cssText) {
  return _parseRuleList(cssText, 0).rules;
}

// Parses rules starting at `from` until the end of the input or the closing
// brace of an enclosing block. Returns the rules plus the index just past
// the terminating '}' (or the end of input).
function _parseRuleList(cssText, from) {
  const rules = [];
  let i = from;
  const len = cssText.length;

  while (i < len) {
    i = _skipCssNoise(cssText, i);
    if (i >= len) break;

    // A closing brace ends this list (we are inside an at-rule block).
    if (cssText[i] === '}') return { rules: rules, next: i + 1 };

    // Read up to the first '{' as the selector or at-rule prelude.
    let prelude = '';
    while (i < len && cssText[i] !== '{' && cssText[i] !== '}') {
      if (cssText[i] === '/' && cssText[i + 1] === '*') {
        const end = cssText.indexOf('*/', i + 2);
        i = end === -1 ? len : end + 2;
        continue;
      }
      prelude += cssText[i];
      i++;
    }

    if (i >= len || cssText[i] === '}') {
      // Stray selector with no block — skip it.
      continue;
    }
    i++; // consume '{'

    const isAtRule = prelude.trim().charAt(0) === '@';

    // @font-face / @page carry declarations we can inline onto nothing useful,
    // and @keyframes holds animation steps — both are dropped wholesale.
    const isDroppableAtRule = /^@(media|supports|document|layer|container|scope)/i.test(prelude.trim());

    if (isAtRule && !isDroppableAtRule) {
      const skipped = _skipBlock(cssText, i);
      i = skipped;
      continue;
    }

    // Read the block body, tracking nested braces and string literals.
    let body = '';
    let depth = 1;
    let quote = '';
    while (i < len && depth > 0) {
      const ch = cssText[i];
      if (quote) {
        if (ch === '\\') { body += ch + (cssText[i + 1] || ''); i += 2; continue; }
        if (ch === quote) quote = '';
        body += ch;
        i++;
        continue;
      }
      if (ch === '"' || ch === "'") { quote = ch; body += ch; i++; continue; }
      if (ch === '/' && cssText[i + 1] === '*') {
        const end = cssText.indexOf('*/', i + 2);
        i = end === -1 ? len : end + 2;
        continue;
      }
      if (ch === '{') { depth++; body += ch; i++; continue; }
      if (ch === '}') {
        depth--;
        if (depth === 0) break;
        body += ch;
        i++;
        continue;
      }
      body += ch;
      i++;
    }
    i++; // consume closing '}'

    if (isDroppableAtRule) {
      // @media / @supports: the body is itself a list of rules — recurse so the
      // inner rules are kept with their own selectors (no at-rule prefix).
      const inner = _parseRuleList(body, 0).rules;
      for (const innerRule of inner) rules.push(innerRule);
      continue;
    }

    // Native CSS nesting: a block may hold plain declarations AND nested rules,
    // interleaved in any order:
    //   .card { color: red; .title { font-weight: bold } padding: 4px; }
    // Walk the body chunk by chunk: each run of declarations before a nested
    // selector belongs to the parent, and each nested rule is flattened to
    // `parent child` so it can still match elements after inlining.
    if (body.indexOf('{') !== -1) {
      const parentSelectors = prelude.split(',')
        .map(function(x) { return x.trim(); })
        .filter(Boolean);

      const pushParentDecls = function(text) {
        const styles = _parseDeclarations(text);
        if (Object.keys(styles).length > 0 && parentSelectors.length > 0) {
          rules.push({ selectors: parentSelectors, declarations: _serializeStyles(styles) });
        }
      };

      let cursor = body;
      let guard = 0;
      while (cursor && guard++ < 128) {
        const seg = _splitNestedBody(cursor);
        pushParentDecls(seg.head);
        if (!seg.rest) break;

        const openIdx = _findBlockOpen(seg.rest, 0);
        if (openIdx === -1) break;
        const closeIdx = _skipBlock(seg.rest, openIdx + 1);
        const nestedRule = seg.rest.slice(0, closeIdx);

        for (const innerRule of _parseRuleList(nestedRule, 0).rules) {
          const combined = [];
          for (const parentSel of parentSelectors) {
            for (const childSel of innerRule.selectors) combined.push(parentSel + ' ' + childSel);
          }
          if (combined.length > 0) {
            rules.push({ selectors: combined, declarations: innerRule.declarations });
          }
        }
        cursor = seg.rest.slice(closeIdx);
      }
      continue;
    }

    prelude = prelude.trim();
    if (!prelude) continue;

    const selectors = prelude.split(',')
      .map(function(s) { return s.trim(); })
      .filter(Boolean);
    if (selectors.length === 0) continue;

    rules.push({ selectors: selectors, declarations: body.trim() });
  }

  return { rules: rules, next: i };
}

// Returns the index just past the '}' that closes the block starting at `from`.
function _skipBlock(cssText, from) {
  let i = from;
  let depth = 1;
  let quote = '';
  const len = cssText.length;
  while (i < len && depth > 0) {
    const ch = cssText[i];
    if (quote) {
      if (ch === '\\') { i += 2; continue; }
      if (ch === quote) quote = '';
      i++;
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; i++; continue; }
    if (ch === '/' && cssText[i + 1] === '*') {
      const end = cssText.indexOf('*/', i + 2);
      i = end === -1 ? len : end + 2;
      continue;
    }
    if (ch === '{') depth++;
    else if (ch === '}') depth--;
    i++;
  }
  return i;
}
// Splits a nested rule body into `head` (the leading plain declarations) and
// `rest` (everything from the first nested selector onwards). Tracks strings,
// comments, parentheses and braces so `content: "{"` cannot confuse it.
function _splitNestedBody(body) {
  const len = body.length;
  let i = 0;
  let quote = '';
  let paren = 0;
  let depth = 0;

  while (i < len) {
    const ch = body[i];
    if (quote) {
      if (ch === '\\') { i += 2; continue; }
      if (ch === quote) quote = '';
      i++;
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; i++; continue; }
    if (ch === '/' && body[i + 1] === '*') {
      const endC = body.indexOf('*/', i + 2);
      i = endC === -1 ? len : endC + 2;
      continue;
    }
    if (ch === '(') { paren++; i++; continue; }
    if (ch === ')') { if (paren > 0) paren--; i++; continue; }
    if (ch === '{') { depth++; i++; continue; }
    if (ch === '}') { if (depth > 0) depth--; i++; continue; }

    // A nested selector can only begin at the top level of this block, outside
    // parens, and only right after a ';' (or at the very start).
    if (depth === 0 && paren === 0 && _atSelectorStart(body, i) &&
        (ch === '.' || ch === '#' || ch === '&' || ch === ':' || ch === '@' || ch === '*')) {
      const found = _findBlockOpen(body, i);
      if (found !== -1) {
        return { head: body.slice(0, i), rest: body.slice(i) };
      }
    }
    i++;
  }
  return { head: body, rest: '' };
}

// True when position `i` in `body` begins a fresh selector rather than sitting
// inside a declaration value. Walks back over whitespace/comments to the
// previous significant character, which must be ';', '{', '}' or nothing.
function _atSelectorStart(body, i) {
  let j = i - 1;
  while (j >= 0) {
    const ch = body[j];
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f') { j--; continue; }
    if (ch === '/' && body[j - 1] === '*') {
      const st = body.lastIndexOf('/*', j - 1);
      if (st === -1) return false;
      j = st - 1;
      continue;
    }
    return ch === ';' || ch === '{' || ch === '}';
  }
  return true;
}

// Returns the index of the '{' that opens the block for the selector starting at
// `from`, or -1 when there is no such block before the end of the body.
function _findBlockOpen(body, from) {
  const len = body.length;
  let j = from;
  let quote = '';
  let paren = 0;
  while (j < len) {
    const ch = body[j];
    if (quote) {
      if (ch === '\\') { j += 2; continue; }
      if (ch === quote) quote = '';
      j++;
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; j++; continue; }
    if (ch === '/' && body[j + 1] === '*') {
      const endC = body.indexOf('*/', j + 2);
      j = endC === -1 ? len : endC + 2;
      continue;
    }
    if (ch === '(') { paren++; j++; continue; }
    if (ch === ')') { if (paren > 0) paren--; j++; continue; }
    if (ch === ';' || ch === '}') return -1;
    if (ch === '{' && paren === 0) return j;
    j++;
  }
  return -1;
}

function _skipCssNoise(cssText, i) {
  while (i < cssText.length) {
    let ch = cssText[i];
    if (/\s/.test(ch)) { i++; continue; }
    if (ch === '/' && cssText[i + 1] === '*') {
      const end = cssText.indexOf('*/', i + 2);
      i = end === -1 ? cssText.length : end + 2;
      continue;
    }
    break;
  }
  return i;
}

// Splits a declaration block into individual declarations, honouring quoted
// strings and parentheses so that `background: url(data:image/png;base64,...)`
// and `content: "a;b"` survive intact.
function _splitDeclarations(str) {
  const parts = [];
  let cur = '';
  let quote = '';
  let paren = 0;
  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    if (quote) {
      cur += ch;
      if (ch === '\\') { if (i + 1 < str.length) { cur += str[i + 1]; i++; } }
      else if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; cur += ch; continue; }
    if (ch === '(') { paren++; cur += ch; continue; }
    if (ch === ')') { if (paren > 0) paren--; cur += ch; continue; }
    if (ch === ';' && paren === 0) { parts.push(cur); cur = ''; continue; }
    cur += ch;
  }
  parts.push(cur);
  return parts;
}

function _parseDeclarations(str) {
  const result = {};
  for (const part of _splitDeclarations(str)) {
    const colonIndex = part.indexOf(':');
    if (colonIndex === -1) continue;
    const prop = part.substring(0, colonIndex).trim().toLowerCase();
    const val = part.substring(colonIndex + 1).trim();
    if (prop && val) result[prop] = val;
  }
  return result;
}

// Parses a declaration list into [{ prop, value, important }] instead of a plain
// object, because the cascade needs the !important flag and shorthands must be
// expanded to longhands before two rules can be compared property by property.
function _parseDeclarationsWithFlags(str) {
  const out = [];
  for (const part of _splitDeclarations(str)) {
    const colonIndex = part.indexOf(':');
    if (colonIndex === -1) continue;
    const prop = part.substring(0, colonIndex).trim().toLowerCase();
    let val = part.substring(colonIndex + 1).trim();
    if (!prop || !val) continue;

    // !important may be spelled with any amount of space before it.
    let important = false;
    const impMatch = val.match(/!\s*important\s*$/i);
    if (impMatch) {
      important = true;
      val = val.slice(0, impMatch.index).trim();
      if (!val) continue;
    }

    // A shorthand must be expanded so the cascade can compare like with like:
    // `padding-left: 5px` and `padding: 10px` are different keys otherwise, and
    // whichever landed first would silently win.
    for (const e of _expandShorthand(prop, val, 0)) {
      out.push({ prop: e.prop, value: e.value, important: important });
    }
  }
  return out;
}

// Splits a value on top-level whitespace, respecting parentheses and strings so
// `url(a b.png)` or `rgb(1, 2, 3)` stay in one piece.
function _splitTopLevel(value) {
  const parts = [];
  let cur = '', quote = '', paren = 0;
  for (let i = 0; i < value.length; i++) {
    const ch = value[i];
    if (quote) {
      cur += ch;
      if (ch === '\\') { cur += value[i + 1] || ''; i++; }
      else if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; cur += ch; continue; }
    if (ch === '(') { paren++; cur += ch; continue; }
    if (ch === ')') { if (paren > 0) paren--; cur += ch; continue; }
    if (/\s/.test(ch) && paren === 0) {
      if (cur) { parts.push(cur); cur = ''; }
      continue;
    }
    cur += ch;
  }
  if (cur) parts.push(cur);
  return parts;
}

// Expands a shorthand into its longhands so the cascade can compare like with
// like. `padding: 10px` and `padding-left: 5px` are different keys otherwise,
// and whichever landed first would silently win.
//
// Two rules the expansion has to get right, or the inliner re-creates the bug
// it is trying to remove:
//   1. Never emit the shorthand key alongside the longhands. The browser reads
//      the emitted attribute left to right, so a leftover `padding: 10px`
//      would clobber the `padding-left: 5px` that legitimately won.
//   2. Recurse. `border: 1px solid red` is only one level deep: its expansion
//      yields `border-width` / `border-style` / `border-color`, which are
//      themselves shorthands and would clobber `border-top-width` in the same
//      way. Expanding stops as soon as nothing expands any further.
//
// Unrecognised shorthands are passed through untouched rather than guessed at,
// so a value the grammar does not cover is never silently reinterpreted.
function _expandShorthand(prop, value, depth) {
  const single = [{ prop: prop, value: value }];
  if (depth > 4) return single; // defence against a pathological cycle
  // Box shorthands that fan out to four longhands; the value grammar is the
  // 1-to-4 rule described in four() below.
  const _BOX_SHORTHANDS = {
    margin: ['margin-top', 'margin-right', 'margin-bottom', 'margin-left'],
    padding: ['padding-top', 'padding-right', 'padding-bottom', 'padding-left'],
    inset: ['top', 'right', 'bottom', 'left'],
    'border-width': ['border-top-width', 'border-right-width', 'border-bottom-width', 'border-left-width'],
    'border-color': ['border-top-color', 'border-right-color', 'border-bottom-color', 'border-left-color'],
    'border-style': ['border-top-style', 'border-right-style', 'border-bottom-style', 'border-left-style'],
    'scroll-margin': ['scroll-margin-top', 'scroll-margin-right', 'scroll-margin-bottom', 'scroll-margin-left'],
    'scroll-padding': ['scroll-padding-top', 'scroll-padding-right', 'scroll-padding-bottom', 'scroll-padding-left']
  };

  const four = function (names) {
    const v = _splitTopLevel(value);
    // A 1-value box shorthand still fans out to all four sides.
    if (v.length < 2) {
      const w = v.length === 1 ? v[0] : value;
      return names.map(n => ({ prop: n, value: w }));
    }
    const top = v[0];
    const right = v[1] !== undefined ? v[1] : v[0];
    const bottom = v[2] !== undefined ? v[2] : v[0];
    const left = v[3] !== undefined ? v[3] : (v[1] !== undefined ? v[1] : v[0]);
    return [
      { prop: names[0], value: top },
      { prop: names[1], value: right },
      { prop: names[2], value: bottom },
      { prop: names[3], value: left }
    ];
  };

  let first;
  if (prop === 'overflow') {
    const v = _splitTopLevel(value);
    first = [
      { prop: 'overflow-x', value: v[0] },
      { prop: 'overflow-y', value: v[1] !== undefined ? v[1] : v[0] }
    ];
  } else if (_BOX_SHORTHANDS[prop]) {
    first = four(_BOX_SHORTHANDS[prop]);
  } else if (prop === 'gap') {
    // gap: <row-gap> <column-gap>
    const v = _splitTopLevel(value);
    first = [
      { prop: 'row-gap', value: v[0] },
      { prop: 'column-gap', value: v[1] !== undefined ? v[1] : v[0] }
    ];
  } else if (prop === 'place-items' || prop === 'place-content' || prop === 'place-self') {
    // place-*: <align> <justify>
    const v = _splitTopLevel(value);
    const alignName = prop === 'place-content' ? 'align-content'
      : (prop === 'place-self' ? 'align-self' : 'align-items');
    const justifyName = prop === 'place-content' ? 'justify-content'
      : (prop === 'place-self' ? 'justify-self' : 'justify-items');
    first = [
      { prop: alignName, value: v[0] },
      { prop: justifyName, value: v[1] !== undefined ? v[1] : v[0] }
    ];
  } else if (prop === 'border' || /^border-(top|right|bottom|left)$/.test(prop)) {
    // border: <width> || <style> || <color>, in any order.
    let w = '', st = '', c = '';
    const WIDTH = /^(thin|medium|thick|[\d.]+(px|em|rem|pt|%)?)$/i;
    const STYLE = /^(none|hidden|dotted|dashed|solid|double|groove|ridge|inset|outset)$/i;
    for (const q of _splitTopLevel(value)) {
      if (STYLE.test(q)) st = q;
      else if (WIDTH.test(q)) w = q;
      else c = q;
    }
    const res = [];
    if (w) res.push({ prop: prop + '-width', value: w });
    if (st) res.push({ prop: prop + '-style', value: st });
    if (c) res.push({ prop: prop + '-color', value: c });
    // Nothing recognisable: keep the shorthand verbatim rather than guessing.
    if (!res.length) return single;
    first = res;
  } else {
    return single;
  }

  // Resolve the newly produced properties one level deeper.
  const out = [];
  for (const d of first) {
    const deeper = _expandShorthand(d.prop, d.value, depth + 1);
    for (const e of deeper) out.push(e);
  }
  return out.length ? out : single;
}

// Selector specificity as [ids, classes+attrs+pseudo-classes,
// elements+pseudo-elements, inline-marker].
// The 4th slot is reserved for the inline-style marker: it makes a plain
// inline declaration outrank every stylesheet rule while still losing to an
// !important rule. Returns null when the selector cannot be parsed at all.
function _selectorSpecificity(selector) {
  try {
    let s = String(selector || '').trim();
    if (!s) return null;
    let ids = 0, cls = 0, el = 0;

    s = s.replace(/\/\*[\s\S]*?\*\//g, '');

    // :is()/:not()/:has() take the specificity of their most specific
    // argument, per spec. Resolve those by recursion.
    const FN = /:(?:is|not|has|matches|any)\(([^()]*)\)/i;
    let guard = 0, m;
    while ((m = FN.exec(s)) && guard++ < 32) {
      let best = [0, 0, 0];
      const args = m[1].split(',').map(x => x.trim()).filter(Boolean);
      for (const a of args) {
        const sp = _selectorSpecificity(a) || [0, 0, 0];
        for (let k = 0; k < 3; k++) if (sp[k] > best[k]) best[k] = sp[k];
      }
      ids += best[0]; cls += best[1]; el += best[2];
      // Replace the whole functional pseudo with a neutral token.
      s = s.slice(0, m.index) + ' ' + s.slice(m.index + m[0].length);
    }

    const eat = function (re, add) {
      const found = s.match(re);
      if (found) add += found.length;
      s = s.replace(re, '');
      return add;
    };

    ids = eat(/#[\w\-]+/g, ids);
    cls = eat(/\[[^\]]*\]/g, cls);
    el = eat(/::[\w\-]+/g, el);
    cls = eat(/:[\w\-]+/g, cls);
    cls = eat(/\.[\w\-]+/g, cls);

    // Whatever words are left are element names; the universal selector adds
    // nothing to specificity.
    const rest = s.match(/[a-zA-Z][\w\-]*/g);
    if (rest) { for (const e of rest) if (e !== '*') el++; }

    return [ids, cls, el, 0];
  } catch (e) {
    return null;
  }
}

function _serializeStyles(obj) {
  return Object.keys(obj).map(function(k) { return k + ': ' + obj[k]; }).join('; ');
}

// ── SVG Sanitizer ──
const SVG_BANNED_ATTRS = ['id', 'class', 'defs', 'href', 'xlink:href'];
const SVG_BANNED_ELEMENTS = ['script', 'style', 'embed', 'defs'];

// ── SVG Pitfall Diagnostics ──
// research/微信公众号SVG交互实现技术.md §3 lists markup WeChat silently
// drops or ignores. Rewriting the author's markup would be destructive and
// wrong (e.g. width="100%" has no pixel equivalent), so these are reported
// as warnings instead of being auto-fixed.
function warnSVGPitfalls(html) {
  const out = [];
  try {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const svgs = doc.querySelectorAll('svg');
    for (const svg of svgs) {
      // width="100%" / max-width are ignored -> rendered 1:1 from viewBox.
      for (const el of svg.querySelectorAll('[width]')) {
        const v = (el.getAttribute('width') || '').trim();
        if (/%$/.test(v)) out.push('<svg> 子元素 width="' + v + '" 会被微信忽略，请写死像素宽高');
      }
      for (const el of svg.querySelectorAll('[style]')) {
        const s = (el.getAttribute('style') || '').replace(/\s+/g, '');
        if (/max-width/i.test(s)) out.push('<svg> style 里的 max-width 会被微信忽略，请写死像素宽度');
        if (/margin-left:-\d/i.test(s)) out.push('<svg> style 里的 margin-left 负值会被微信抹去');
        if (/position:(absolute|fixed|relative)/i.test(s) && !/display:flex/i.test(s)) {
          out.push('<svg> position/z-index 需在 flex 容器前提下才生效');
        }
      }
      // width/height animation + repeatCount=indefinite loses its loop after 2022.3.
      for (const an of svg.querySelectorAll('animate, animateTransform, animateMotion, set')) {
        const name = (an.getAttribute('attributeName') || '').toLowerCase();
        const rep = (an.getAttribute('repeatCount') || '').toLowerCase();
        if ((name === 'width' || name === 'height') && rep === 'indefinite') {
          out.push('<animate attributeName="' + name + '" repeatCount="indefinite"> 在 2022.3 后循环会失效，请改用有限次数循环');
        }
      }
    }
  } catch (e) {
    return [];
  }
  return Array.from(new Set(out));
}

// 本地合规检查：在插件侧自己跑一遍「这段 HTML 会不会被微信拒」。
//
// 为什么需要：合规区块原本只接受外部注入的报告
// （window.__mpInjector.setCompliance，来自 skill 侧的 validate）。
// 但用户绝大多数时候是**直接往面板里粘 HTML**——这条路上没有任何报告，
// 于是 <script> 被静默剥掉、viewBox 宽度不对也不提示，用户完全无感。
// 插件自己明明能查，就该自己查。
//
// 与 skill 侧 validate 的关系：validate 是给「生成期」用的 12 项渲染层检查，
// 这里只做注入侧能就地判定的几项硬约束（会被微信直接过滤 / 直接忽略的）。
// 两者互补，不重复：validate 管「生成得对不对」，这里管「粘进来的对不对」。
function checkLocalCompliance(html) {
  const errors = [];
  const warnings = [];
  const add = (list, code, why, fix) => list.push({ code: code, why: why, fix: fix });

  let doc;
  try {
    doc = new DOMParser().parseFromString(html, 'text/html');
  } catch (e) {
    return { errors: errors, warnings: warnings };
  }

  // <script>：微信直接过滤，JS 不会执行
  for (const s of doc.querySelectorAll('script')) {
    add(errors, 'BANNED_ELEMENT',
      '<script> 会被微信过滤，里面的代码不会执行',
      '删掉 <script>，交互改用 SMIL 声明式动画（animate / set + begin="click"）');
  }

  // 顶层 <svg> 的 viewBox 宽度必须等于其 width 属性（画布 1:1）
  //
  // ★ 2026-10-30 从「必须 750」改过来 ★
  //
  // 旧规则要求 viewBox 宽恒为 750，配套「width 677 + height = viewBox高×677/750」
  // 把缩放比锁在 0.9027。但**微信对 foreignObject 里的 HTML 不走 viewBox 缩放**
  // （按 CSS px 直接渲染）——Chrome 里 750px 内容被缩到 677px，微信里不缩，
  // 750px 落进 677px 容器宽出 10.8%。真机两次反馈「展开时继续变大」都是这个根因。
  //
  // 现在画布宽 = width = 677，缩放比恒 1，两个渲染器结果一致。
  // 规则相应改为「viewBox 宽必须等于 width 属性」——不一致就自带一个缩放比，
  // 正是放大的来源。与 skill 侧 validate.js 检查⑥同一条。
  //
  // ★ 2026-10-31 补充：没有 viewBox 的 svg 直接跳过 ★
  // height 会被动画拉高的 svg（reveal / nested-reveal）**不写 viewBox**——
  // 微信按默认 meet 算缩放比，任何固定 viewBox 都躲不开（折叠态缩小 /
  // 展开态放大，真机原话「初始太小，展开后变大」）。无 viewBox → 用户单位
  // = CSS px → 三种渲染模型都 1:1。没有 viewBox 就没有「不一致」可言。
  const topSvgs = Array.from(doc.querySelectorAll('svg')).filter(function (s) {
    return !s.parentElement || s.parentElement.tagName.toLowerCase() !== 'svg';
  });
  for (const svg of topSvgs) {
    const vb = (svg.getAttribute('viewBox') || '').trim();
    if (!vb) continue;
    const parts = vb.split(/[\s,]+/);
    const vbW = (parts[2] || '').trim();
    const wAttr = (svg.getAttribute('width') || '').trim();
    if (!vbW || !wAttr) continue;
    if (vbW !== wAttr) {
      add(warnings, 'VIEWBOX_WIDTH',
        'viewBox 宽（' + vbW + '）与 svg 的 width 属性（' + wAttr + '）不一致，'
        + '会自带一个缩放比；而微信对 foreignObject 里的 HTML 不走 viewBox 缩放，'
        + '内容会比正文容器宽出一截（真机反馈「展开时继续变大」）',
        '把 viewBox 宽改成与 width 一致（都是 ' + wAttr + '）：'
        + 'viewBox="0 0 ' + wAttr + ' ' + ((parts[3] || '').trim() || '…') + '"');
    }
  }

  // SVG 里的 id / class / href：依赖它们的引用会全部失效
  for (const svg of doc.querySelectorAll('svg')) {
    const bad = [];
    for (const el of svg.querySelectorAll('*')) {
      if (el.hasAttribute('id')) bad.push('id');
      if (el.hasAttribute('class')) bad.push('class');
      if (el.hasAttribute('href') || el.hasAttribute('xlink:href')) bad.push('href');
    }
    if (bad.length) {
      add(warnings, 'SVG_BANNED_ATTR',
        'SVG 里有 ' + Array.from(new Set(bad)).join(' / ') + ' 属性，微信会剥除，'
          + '依赖它们的渐变、裁剪、滤镜、<use> 会一并失效',
        '删掉这些属性；渐变改用多层叠加色块模拟');
    }
  }

  // <text> 内必须有 <tspan leaf="">，否则微信不渲染文字
  for (const t of doc.querySelectorAll('text')) {
    if (!t.querySelector('tspan[leaf]') && t.textContent.trim()) {
      add(warnings, 'TEXT_NO_TSPAN_LEAF',
        '<text> 里的文字没有包 <tspan leaf="">，微信不渲染',
        '把文字包进 <tspan leaf="">…</tspan>');
    }
  }

  return { errors: errors, warnings: warnings };
}

// Strips WeChat-rejected markup from SVG subtrees and fixes url() quoting.
// Parses as text/html (NOT image/svg+xml): parsing a full HTML document as XML
// fails and would return a <parsererror> root, wiping out all content.
// Removes the attributes WeChat rejects (id/class/href/xlink:*) from one
// element. Shared by the <svg> root and its descendants.
function scrubBannedAttrs(el) {
  for (const attr of Array.from(el.attributes)) {
    const name = attr.name;
    if (SVG_BANNED_ATTRS.indexOf(name) !== -1 ||
        name.indexOf('xmlns:') === 0 ||
        name.indexOf('xlink:') === 0) {
      el.removeAttribute(name);
    }
  }
}

function sanitizeSVG(html) {
  try {
    const parser = new DOMParser();
    const doc = parser.parseFromString(html, 'text/html');

    // Remove banned elements everywhere (they are never valid in WeChat articles).
    for (const tag of SVG_BANNED_ELEMENTS) {
      doc.querySelectorAll(tag).forEach(function(el) { el.remove(); });
    }

    const svgs = doc.querySelectorAll('svg');
    if (svgs.length === 0) return doc.body ? doc.body.innerHTML : html;

    for (const svg of svgs) {
      // querySelectorAll(*) below only covers descendants, so the <svg>
      // root itself must be scrubbed separately: an id on the root breaks
      // url(#id) just as much as one on a child does.
      scrubBannedAttrs(svg);

      // foreignObject carries ordinary HTML that WeChat renders as body
      // content, not as SVG graphics. The outline fix and the attribute
      // scrub below target SVG rendering artifacts, so HTML inside a
      // foreignObject is left untouched.
      const nodes = Array.from(svg.querySelectorAll('*')).filter(function (el) {
        // closest() walks all the way to the document root. Bounding the
        // walk at this <svg> would miss an ancestor foreignObject that
        // sits above a nested <svg>, which would then get scrubbed even
        // though WeChat renders it as body content.
        return !el.closest('foreignObject');
      });
      for (const el of nodes) {
        scrubBannedAttrs(el);
        if (el.hasAttribute('style')) {
          let style = el.getAttribute('style');
          // WeChat drops quoted urls inside background:url(...).
          style = style.replace(/url\(\s*(["'])([^"']*)\1\s*\)/g, 'url($2)');
          // Android draws a focus border after click-driven translate
          // animations; the documented workaround is outline:none.
          if (!/outline\s*:/.test(style)) style += '; outline: none';
          el.setAttribute('style', style);
        } else {
          // Same Android border fix for elements that carry no style at all.
          el.setAttribute('style', 'outline: none');
        }
      }

      // WeChat requires SVG text to be wrapped in <tspan leaf="">.
      // <text> inside foreignObject is ordinary HTML text and must not
      // be force-wrapped in a WeChat-only tspan.
      const texts = Array.from(svg.querySelectorAll('text')).filter(function (el) {
        return !el.closest('foreignObject');
      });
      for (const textEl of texts) {
        if (!textEl.querySelector('tspan')) {
          const tspan = doc.createElement('tspan');
          tspan.setAttribute('leaf', '');
          while (textEl.firstChild) tspan.appendChild(textEl.firstChild);
          textEl.appendChild(tspan);
        }
      }
    }

    return doc.body ? doc.body.innerHTML : html;
  } catch (e) {
    console.warn('[mp-injector] SVG sanitize error:', e && e.message);
    return html;
  }
}

// HTML 实体转义。替换图片 URL 时用它把 CDN 地址里的 & 变成 &
// （裸 & 放在 style="…" 属性里会被 HTML 解析器当成实体起始符，
//  微信的解析器可能据此提前截断属性 → 图片失效）。
//
// 定义在**顶层**（不在 UI 层的 IIFE 里）：tests/extract.js 的抽取器只认顶格
// 声明，IIFE 内部（带缩进）的函数它找不到——提到顶层才能被抽进
// _extracted.js，供 tools/build-core-script.js 打进真实后台验收脚本。
function escapeHtml(s) {
  return s.replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// escapeHtml 的逆运算：只解 &amp;（上传映射的键是原串，html 里是转义形态，
// 查表前后各试一次）。定义在顶层同样是为了让 tests/extract.js 抽得走。
function unescapeHtml(s) {
  return String(s).replace(/&amp;/g, '&');
}

// 正则元字符转义。用来把原图地址安全地嵌进 RegExp。
function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// ── Image Classifier ──
function classifyImages(html) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const result = { skip: [], remote: [], local: [], dataUrl: [] };

  // 收集两种图片来源：
  //   ① <img src="…">                 —— HTML 图片
  //   ② style 里的 background-image:url(…) —— SVG 图形上的背景图
  //
  // ② 是必需的：微信把 <foreignObject> 里的 HTML 提到 SVG 图层之外按正文流渲染
  // （docs/WECHAT_LIMITS.md §3.5），而 SVG <image href> 又因 href 被禁不可用，
  // 所以 skill 生成的图片一律走 <rect> + background-image。
  //
  // 早先只扫 <img>，于是这些背景图**从不被上传、也不被替换成 CDN 地址**——
  // 外链图原样进微信。真机截图里图片能显示（外链可达），但它们绕过了
  // 整套素材库流程：不会压缩、不会转存，域名失效就直接裂图。
  //
  // 两个来源按 src 去重：同一个地址出现在两处只算一张。
  const sources = [];
  const seen = new Set();
  const push = function (src) {
    if (!src || seen.has(src)) return;
    seen.add(src);
    sources.push(src);
  };

  for (const img of Array.from(doc.querySelectorAll('img'))) {
    push(img.getAttribute('src'));
  }
  // 所有 url(...) 都收，不再要求紧贴 background-image: ── 多背景声明
  // `background-image:url(封面),url(全图)` 的第二个 url 前面是 "),"，旧正则
  // 收不到它：13 张图都传成功，正文里仍留 1 处 data:，被守卫拦下（2026-11-10
  // Zigzag 真机就是这个 1 处）。url(#fragment) 之类的非图片值在这里跳过。
  //
  // `file:` 一并放行（2026-11-18）：Skill 预览页的图片是**相对路径**，网页桥
  // 发出前按预览页自己的 URL 把它们解析成 file:///…（bridge.js 的
  // absolutizeImageSrcs）。少了这一条，这批图在**收集阶段**就被整批丢掉——
  // 面板连「有 8 张图」都不会显示，正文里则留着一堆相对路径的破图。
  const BG_RE = /url\(\s*(['"]?)([^'")]*)\1\s*\)/gi;
  let bm;
  while ((bm = BG_RE.exec(html)) !== null) {
    const v = (bm[2] || '').trim();
    if (!v) continue;
    if (!/^(data:|https?:|file:|\/\/)/i.test(v)) continue;
    push(v);
  }

  for (const src of sources) {
    if (src.startsWith('data:')) {
      const match = src.match(/^data:(image\/[^;]+)/);
      result.dataUrl.push({ originalSrc: src, mimeType: match ? match[1] : 'image/png' });
    } else if (/^(https?:)?\/\//.test(src)) {
      if (src.includes('mmbiz.qpic.cn') || src.includes('mmbiz.qlogo.cn')) {
        result.skip.push({ originalSrc: src });
      } else {
        // Protocol-relative URLs ("//host/a.png") are remote too; resolve them
        // so the download step gets an absolute https URL.
        const absolute = src.startsWith('//') ? 'https:' + src : src;
        const parts = src.replace(/\\/g, '/').split('/');
        const filename = parts[parts.length - 1]?.split('?')[0] || '';
        result.remote.push({ originalSrc: src, absoluteSrc: absolute, filename: filename });
      }
    } else if (/^file:/i.test(src)) {
      // file:// 直取图（2026-11-18）：Skill 预览页按自己的 URL 把相对图片地址
      // 解析出来的形态。**按远程图处理**，不是 local——
      //
      // 归进 local 桶就等于「等用户手点上传本地图片挑文件」，而这份 html 来自
      // 预览页、图就在那儿躺着：下载这步走 SW 的 fetchImage 消息（扩展有
      // file:///* host 权限，实测能直取本地 PNG：200 / image/png），
      // 拿到 dataURL 之后与远程图走**完全相同**的上传、换址、缓存链路。
      //
      // 相对路径（../../a.png、/a.png）仍然归 local：内容脚本跑在
      // mp.weixin.qq.com 上，没有预览页的 URL 可依，解析不出来。
      const parts = src.replace(/\\/g, '/').split('/');
      const filename = parts[parts.length - 1]?.split('?')[0] || '';
      result.remote.push({ originalSrc: src, absoluteSrc: src, filename: filename });
    } else {
      const normalized = src.replace(/\\/g, '/');
      const parts = normalized.split('/');
      result.local.push({ originalSrc: src, filename: parts[parts.length - 1] || '' });
    }
  }
  return result;
}

// ── Upload Cache ──
const CACHE_KEY = 'mp_injector_uploaded_images';

function _getCache() {
  return new Promise(function(resolve) {
    chrome.storage.local.get(CACHE_KEY, function(result) {
      resolve(result[CACHE_KEY] || {});
    });
  });
}

function _setCache(cache) {
  return new Promise(function(resolve) {
    chrome.storage.local.set({ [CACHE_KEY]: cache }, resolve);
  });
}

function getCacheItem(key) {
  return _getCache().then(function(cache) { return cache[key] || null; });
}

function setCacheItem(key, cdnUrl, hash) {
  return _getCache().then(function(cache) {
    cache[key] = { cdnUrl: cdnUrl, hash: hash || '', uploadTime: Date.now() };
    return _setCache(cache);
  });
}

// ── Editor detection ──
// The content script matches the whole mp.weixin.qq.com origin, but the
// panel only makes sense on the article editor. Everything else on that
// origin (home, drafts, analytics, settings) and every published article
// page (/s/xxx) must be left alone.
//
// The discriminator is "there is a *live, editable* body area", not the URL:
// the editor URL has several shapes (appmsg_edit_v2, type=77, type=10 …)
// and WeChat renames classes between releases.
//
// Real-background measurements (Arc, same-origin iframe probes) decided each
// candidate:
//
//   page              .rich_media_content  .ProseMirror  visible contenteditable
//   ────────────────────────────────────────────────────────────────────────
//   editor (new)      yes                 2 (title+body)  yes
//   home              no                  0             0
//   drafts            no                  0             0
//   analytics/settings no                 0             0
//   published /s/xxx  YES                 0             0  ← the trap
//
// The published-article page is the reason `.rich_media_content` alone is
// not enough: it uses the same class for its rendered body, but it is not
// editable. Its `contenteditable="true"` occurrences are only inside CSS
// selector strings (a `*:not([contenteditable="true"])` rule), never a real
// attribute — so a *visible* editable element is the clean discriminator.
//
// `visible` matters for the same reason: a hidden template instance must not
// count as an editor.
function _isVisible(el) {
  if (!el) return false;
  if (el.hidden) return false;

  // Walk the ancestor chain: an element inside a display:none container is
  // not visible, even though its own computed display is 'block'. Checking
  // only the element itself misses that (and jsdom does not fold the
  // parent's display into the child's computed style, so the gap shows up
  // in tests as well as in the wild).
  try {
    for (let node = el; node && node.nodeType === 1; node = node.parentElement) {
      const cs = window.getComputedStyle ? window.getComputedStyle(node) : null;
      if (cs) {
        if (cs.display === 'none') return false;
        if (cs.visibility === 'hidden' || cs.visibility === 'collapse') return false;
      }
    }
  } catch (e) {}

  // getClientRects() is empty for display:none and for detached nodes.
  // In a real browser this is the authoritative check, so use it when the
  // element is actually laid out.
  try {
    if (el.isConnected && el.getClientRects().length > 0) return true;
  } catch (e) {}

  // No layout information (jsdom, detached nodes): fall back to "the
  // ancestor chain did not hide it".
  return true;
}

// Returns the editable body area of the editor, or null when this page is
// not an editor. `body` is the element that receives the injected HTML.
function findEditableBody() {
  // ① The body's own ProseMirror instance — the editor's happy path.
  const pm = document.querySelector('.rich_media_content .ProseMirror');
  if (pm && _isVisible(pm)) return pm;

  // ② A contenteditable inside the body container.
  const ce = document.querySelector('.rich_media_content [contenteditable="true"]');
  if (ce && _isVisible(ce)) return ce;

  // ③ The body ProseMirror without the container (the container class may
  //    have been renamed). Exclude the title editor: the title is a
  //    ProseMirror too, and injecting into it would fill the headline.
  const pms = Array.from(document.querySelectorAll('.ProseMirror')).filter(function (p) {
    if (!p.closest('.title-editor__input') && !p.closest('.title-editor-overlay')) {
      return _isVisible(p);
    }
    return false;
  });
  if (pms.length) return pms[0];

  // ④ A visible contenteditable that is not the title field.
  const ces = Array.from(document.querySelectorAll('[contenteditable="true"]')).filter(function (el) {
    if (el.closest('.title-editor__input') || el.closest('.title-editor-overlay')) return false;
    return _isVisible(el);
  });
  if (ces.length) return ces[0];

  return null;
}

// True only on the article editor page.
function isEditorPage() {
  return !!findEditableBody();
}

function computeHashFromDataUrl(dataUrl) {
  return new Promise(function(resolve) {
    try {
      const base64 = dataUrl.split(',')[1];
      const binary = atob(base64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      crypto.subtle.digest('SHA-256', bytes.buffer).then(function(hash) {
        resolve(Array.from(new Uint8Array(hash)).map(function(b) { return b.toString(16).padStart(2, '0'); }).join(''));
      }).catch(function() { resolve(''); });
    } catch { resolve(''); }
  });
}


  // ── 官方编辑器 JSAPI ──
  //
  // 微信把编辑器的一部分能力以 jsApi 形式挂在页面上的
  // `window.__MP_Editor_JSAPI__`（见官方文档「服务号 → 编辑器 JSAPI」），
  // 供第三方插件调用：
  //
  //   invoke({ apiName, apiParam, sucCb, errCb })
  //   on({ eventName, callback })
  //
  // 相关的接口：
  //   mp_editor_get_isready    → { isNew, isReady }，判断编辑器是否就绪
  //   mp_editor_insert_html    → 插入富文本
  //   mp_editor_set_content    → 设置全文
  //   mp_editor_get_content    → 读全文
  //
  // **为什么优先用它**：下面的 DOM 方案是绕开编辑器内部实现的取巧做法
  // （找 .rich_media_content .ProseMirror → execCommand('insertHTML')），
  // 微信一改 DOM 结构就可能失效。官方接口是给第三方插件的正规入口，
  // 语义明确、不依赖内部类名。真机实测：inject_html 回「文章内容设置成功」，
  // 文本 / SVG / 行内样式全部落进正文区。
  //
  // 拿不到这个对象时（非编辑器页、旧版后台、或微信把它撤了），
  // 自动回退到 DOM 方案。

  // ── 官方编辑器 JSAPI：必须经 MAIN world ──
  //
  // window.__MP_Editor_JSAPI__ 由**页面主世界**挂上，而 content script
  // 跑在**隔离世界** —— 直接读 window 永远是 undefined。
  //
  // 2026-10-28 定位到的静默故障：这条路径从未真正走通，
  // injectViaJsApi() 一直返回 false，于是每次都回退到
  // execCommand('insertHTML')。而 execCommand 走的是 ProseMirror 的
  // schema 解析，schema 不认 <svg> → 整棵 SVG 子树被丢弃。
  //
  // 后果：真机上文字被摊平成正文、图竖排、交互全失效，
  // 而本地测试全绿（本地用的是真浏览器的完整 schema，不丢 svg）。
  //
  // 现在改成经 service worker 在 MAIN world 里执行。
  // service worker 用 chrome.scripting.executeScript({world:'MAIN'})，
  // 这是唯一能同时拿到页面 window 与 chrome API 的地方。

  // 经 MAIN world 调一次 jsApi。返回 null = 通道不可用。
  function callEditorJsApiViaMain(apiName, apiParam, timeoutMs) {
    return new Promise(function (resolve) {
      let settled = false;
      const done = function (v) { if (settled) return; settled = true; resolve(v); };
      try {
        chrome.runtime.sendMessage({
          type: 'editorApiCall',
          apiName: apiName,
          apiParam: apiParam || {},
        }, function (resp) {
          if (chrome.runtime.lastError) {
            done(null);
            return;
          }
          done(resp || null);
        });
      } catch (e) {
        done(null);
        return;
      }
      // service worker 不回执时不能挂死——上层在等这个 Promise。
      //
      // 回 timeout 而不是 null：null 只表示「通道不可用」（上层会换一条路），
      // 超时则表示**请求已经发出去了、页面里的 invoke 可能还在飞**。两者混成
      // 一个值，上层就会在「写入可能迟到落地」时再写一遍 → 正文两份。
      setTimeout(function () { done({ ok: false, why: 'timeout' }); }, timeoutMs || 10000);
    });
  }

  // ── 主世界编辑器操作（editorOp）─────────────────────────
  //
  // 为什么需要这条通道：content script 在**隔离世界**，读不到页面主世界挂的
  // window.__mpTitleEditor（Vue 组件实例）——而它的 setContent / getView
  // 是唯一能**原样**把 HTML（含整棵 SVG 子树）写进正文的入口：
  //   · execCommand('insertHTML') 走 ProseMirror 的 schema 解析，
  //     schema 不认 <svg> → 整棵 SVG 子树被丢弃；
  //   · 官方 invoke 接口的真实 api 名至今没摸清（只能枚举）。
  //
  // 通道：content script → service worker → chrome.scripting.executeScript(
  // {world:'MAIN'})。主世界是唯一能同时拿到 window 与页面对象的地方
  // （service worker 用 executeScript(world:'MAIN') 跑，见 service-worker.js
  // 的 runEditorOpInMainWorld）。
  //
  // 正文（几十 KB）不通过消息参数传（会撞上序列化层），而是走共享 DOM：
  // content script 把它写进 #mpi-op-stage，主世界函数从节点读——
  // 隔离世界与主世界共用同一个 document，节点文本没有实际大小限制。
  const OP_STAGE_ID = 'mpi-op-stage';

  function stageOpHtml(html) {
    let stage = document.getElementById(OP_STAGE_ID);
    if (!stage) {
      stage = document.createElement('script');
      stage.id = OP_STAGE_ID;
      stage.type = 'text/plain';
      stage.style.display = 'none';
      (document.documentElement || document.body).appendChild(stage);
    }
    stage.textContent = html == null ? '' : String(html);
    return stage;
  }

  function clearOpStage() {
    try {
      const stage = document.getElementById(OP_STAGE_ID);
      if (stage) stage.textContent = '';
    } catch (e) {}
  }

  // 在主世界跑一次编辑器操作。返回 null = 通道不可用
  // （service worker 还没重载 / 不是编辑器页 / 扩展上下文失效）。
  function callEditorOpViaMain(op, payload, timeoutMs) {
    return new Promise(function (resolve) {
      let settled = false;
      const done = function (v) { if (settled) return; settled = true; resolve(v); };
      try {
        chrome.runtime.sendMessage({
          type: 'editorOp',
          op: op,
          payload: payload || {}
        }, function (resp) {
          if (chrome.runtime.lastError) { done(null); return; }
          done(resp || null);
        });
      } catch (e) {
        done(null);
        return;
      }
      setTimeout(function () { done(null); }, timeoutMs || 15000);
    });
  }

  // 编辑器就绪了吗？
  //
  // 有 jsApi 就问它（准）；没有就退回「正文区在不在」（粗但够用）。
  //
  // 回退用 findEditableBody() 而不是 findEditor()：后者定义在 boot() 内部，
  // 这里（IIFE 顶层）拿不到 —— 早期版本就是在这栽的（isEditorReady 抛
  // "findEditor is not defined"，整个挂载流程静默中断）。
  // findEditableBody 是顶层的，而且判据更准（要求**可见**的正文区）。
  async function isEditorReady() {
    const res = await callEditorJsApiViaMain('mp_editor_get_isready', {}, 4000);
    if (res && typeof res.isReady === 'boolean') return res.isReady;
    return !!findEditableBody();
  }

  // 用官方 jsApi 插入内容。
  //
  // 返回的不是布尔，而是三种状态——调用方要靠它决定「该不该等」：
  //   'ok'     插入成功
  //   'no-api' 页面还没挂上 window.__MP_Editor_JSAPI__（编辑器脚本仍在加载）
  //   'fail'   通道不可用 / 接口报错（等也没用）
  //
  // 为什么必须分开：真机的公众号编辑器是**页面加载后**才挂 JSAPI 的，
  // content script 在 document_idle 就跑，很可能比它早。旧代码这时直接
  // 回退到 execCommand —— 对含 SVG 的产物那是毁内容，对纯 HTML 也会
  // 丢掉官方通道本该有的行为。2026-10-29 实测：JSAPI 延迟 3 秒挂载时，
  // 内容**完全没落地**（正文只剩占位符）。
  //
  // **每次调用的原始回执都留档**（jsApiTrace）：以前 errCb 的内容被直接丢掉，
  // 失败回执里只剩一句「JSAPI 不可用」——参数不对 / isNew=false / 接口不存在 /
  // 超时，四种完全不同的原因长得一模一样。现在原文进回执。
  const jsApiTrace = [];

  // 这一次注入实际走的**哪条路**（官方 JSAPI 的哪个接口 / 还是回退路径）。
  // 回执里要写清楚：同样是「注入成功」，官方通道和 execCommand 回退对含 SVG
  // 的产物是天壤之别，不写清楚等于没写。
  let lastInjectPath = '';

  // 这一次注入的**重复判定**：正文里已经有多份产物（写前查重 / 写后核对命中）。
  // 单独留一个字段：lastInjectPath 里虽然有 ⚠，但调用方（卡片状态、回执）
  // 需要一个稳定的布尔值，不能靠解析文案。
  let lastInjectDuplicate = false;
  // 超时后迟到落地的记录：{ api, waitedMs }。写进回执，便于区分
  // 「一次就成功」和「等了几秒才落地」——后者说明超时预算该放大。
  let lastInjectLateLanding = null;

  function traceJsApi(apiName, res) {
    jsApiTrace.push({ apiName: apiName, res: res === undefined ? null : res });
    if (jsApiTrace.length > 10) jsApiTrace.shift();
  }

  // 回执里带的上限。回执会写进 ~/.pubkit/receipts/ 并由 Agent 读，太长会把
  // 关键信息淹掉——只留最近几次调用的原文。
  function jsApiTraceText(limit) {
    const max = limit || 3000;
    let out = '';
    try {
      out = jsApiTrace.map(function (t) {
        return t.apiName + ' → ' + safeJson(t.res);
      }).join(' ｜ ');
    } catch (e) {
      out = '(调用记录序列化失败)';
    }
    return out.length > max ? out.slice(0, max) + '…' : out;
  }

  // JSON.stringify 的安全版：回执里可能有循环引用 / BigInt。
  function safeJson(v) {
    try {
      return JSON.stringify(v);
    } catch (e) {
      return '"(不可序列化: ' + String(e && e.message) + ')"';
    }
  }

  // 官方 JSAPI 的等待预算。
  //
  // 主世界的 service worker 侧有一个按参数长度放大的超时
  // （callEditorJsApiInMainWorld：8s + 正文长度/10，上限 60s）。这边必须比它
  // **再长 8s**，否则大稿在页面里的 invoke 还没回执，content 侧就先判超时，
  // 会误走「超时后迟到落地」分支（虽然能兜住，但白等一轮）。
  // 公式必须与 service-worker.js 的 callEditorJsApiInMainWorld 保持一致。
  function jsApiTimeoutFor(param) {
    var size = 0;
    try { size = String((param && (param.html || param.content)) || '').length; } catch (e) {}
    // 上限 68s（主世界 60s + 8s 余量）。
    return Math.min(60000, 8000 + Math.floor(size / 10)) + 8000;
  }

  async function tryInjectViaJsApi(html, apiName, apiParam) {
    const name = apiName || 'mp_editor_insert_html';
    const param = apiParam || { html: html };
    const res = await callEditorJsApiViaMain(name, param, jsApiTimeoutFor(param));
    traceJsApi(name, res);
    if (res && res.ok) return 'ok';
    if (res && res.ok === false && res.why === 'no-api') return 'no-api';
    // 超时必须单独成一种状态：它意味着页面里的 invoke **可能还在飞**，
    // 不能像普通失败那样立刻换下一条写入路径（那是追加/替换语义，会出两份）。
    if (res && res.ok === false && res.why === 'timeout') return 'timeout';
    return 'fail';
  }

  // 官方「获取编辑器状态」。
  //
  // 官方文档（mp_editor_jsapi.html）对每个正文接口都挂了一句：
  // 「接口 mp_editor_get_isready 返回 isNew=true 的时可调用」。
  // 所以正文接口报「不可用」时，第一件要问的就是它——不看就调，
  // errCb 只会回一句没头没尾的话。
  async function probeEditorIsReady() {
    const res = await callEditorJsApiViaMain('mp_editor_get_isready', {}, 6000);
    traceJsApi('mp_editor_get_isready', res);
    return res;
  }

  // 官方「获取全文内容」——用来**核对**注入是不是真的落地了。
  async function readEditorContent() {
    const res = await callEditorJsApiViaMain('mp_editor_get_content', {}, 8000);
    traceJsApi('mp_editor_get_content', res);
    if (res && res.ok && res.res && typeof res.res.content === 'string') return res.res.content;
    return null;
  }


  // Avoid double injection
  if (document.getElementById('mp-injector-root')) return;

  // Icons are inline SVG rather than emoji: an emoji renders through the
  // host page's font stack and varies across platforms (and gets mangled in
  // the WeChat editor's own fonts), while an SVG is identical everywhere.
  //
  // Every glyph shares the same 24-unit grid, 2px stroke and round caps so
  // they read as one family; only `size` varies, and only by role — 14 for
  // controls, 16 for the primary action, 12 inside dense image rows.
  const svg = (size, body) => '<svg viewBox="0 0 24 24" width="' + size + '" height="' + size + '" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' + body + '</svg>';
  const ICON = {
    gear: svg(14, '<circle cx="12" cy="12" r="3"></circle><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"></path>'),
    folder: svg(14, '<path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"></path>'),
    mail: svg(16, '<path d="M4 4h16c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2V6c0-1.1.9-2 2-2z"></path><polyline points="22,6 12,13 2,6"></polyline>'),
    retry: svg(12, '<polyline points="23 4 23 10 17 10"></polyline><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"></path>'),
    x: svg(14, '<line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line>'),
    warn: svg(14, '<path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"></path><line x1="12" y1="9" x2="12" y2="13"></line><line x1="12" y1="17" x2="12.01" y2="17"></line>'),
    check: svg(14, '<polyline points="20 6 9 17 4 12"></polyline>'),
    image: svg(22, '<rect x="3" y="3" width="18" height="18" rx="2" ry="2"></rect><circle cx="8.5" cy="8.5" r="1.5"></circle><polyline points="21 15 16 10 5 21"></polyline>'),
    // 工具条按钮图标：星芒 + 闪电，比「排版注入」四个字更紧凑，
    // 也能和微信自带的「图片/视频/音频」图标保持同样的视觉重量。
    sparkle: svg(16, '<path d="M12 2l1.8 5.4L19 9.2l-5.2 1.8L12 16.4l-1.8-5.4L5 9.2l5.2-1.8z"></path><path d="M18.5 14.5l.9 2.6 2.6.9-2.6.9-.9 2.6-.9-2.6-2.6-.9 2.6-.9z"></path>'),
    // 「导入 HTML」用的文件图标。画法照微信官方「导入文档」那个图标
    // （文档轮廓 + 右上角导入箭头），这样两个入口在视觉上是一家人。
    file: svg(14, '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path><polyline points="14 2 14 8 20 8"></polyline><path d="M12 18v-6"></path><polyline points="9.5 14.5 12 12 14.5 14.5"></polyline>')
  };

  // ── Create Sidebar UI ──
  const root = document.createElement('div');
  root.id = 'mp-injector-root';
  // 面板本体是**工具条里的一个按钮**（与「图片」「视频」这些同级），
  // 点开后展开的内容是一块浮层，挂在按钮下方——不是正文里的一张卡片。
  const PANEL_HTML = `
    <!-- 工具条入口：**完全照抄官方「导入文档」那个 li 的结构**。
         官方（#js_import_file / .media_extra_item.import_file）实测：
           · 56×36、背景 rgba(0,0,0,0.03)、无边框无圆角
           · 图标是 **background-image**（24×24 的 data URI，fill 固定 #4a4a51），
             **不是** <svg> 元素——所以颜色不跟字色走
           · 文字用 <a class="weui-desktop-tooltip"> 藏起来，hover 才显示
         这三点都要照抄，否则两块方块并排看着不是一家的。 -->
    <button id="mpi-toggle-btn" type="button" class="mpi-toolbar-btn" aria-label="排版注入" aria-expanded="true">
      <span class="mpi-toolbar-label">排版注入</span>
      <a href="javascript:;" aria-label="排版注入" class="mpi-tooltip">排版注入</a>
    </button>
    <div id="mp-injector-sidebar" class="mpi-panel">
      <div class="mpi-header">
        <span class="mpi-title">PubKit</span>
        <div class="mpi-header-actions">
          <button id="mpi-collapse-btn" type="button" title="关闭面板" aria-label="关闭 PubKit 面板">×</button>
          <button id="mpi-settings-btn" type="button" title="设置" aria-label="打开设置">${ICON.gear}</button>
        </div>
      </div>
      <div class="mpi-body" id="mpi-body">
        <div class="mpi-section">
          <label class="mpi-label" for="mpi-title-input"><span class="mpi-label-text">标题</span><span class="mpi-label-hint">可选</span></label>
          <input id="mpi-title-input" type="text" class="mpi-input" placeholder="留空则不改动原标题" autocomplete="off" spellcheck="false" />
        </div>

        <div class="mpi-section">
          <div class="mpi-label-row">
            <label class="mpi-label" for="mpi-html-input"><span class="mpi-label-text">HTML 内容</span><span class="mpi-label-hint">Ctrl + Enter 注入</span></label>
            <!-- 从文件导入 HTML：只粘贴代码不够用——skill 产出的文章页是
                 一个 .html 文件，用户手上往往就是那个文件。微信官方的
                 「导入文档」也是同一个交互（选文件 → 读进编辑器）。
                 视觉跟官方那个入口一致：灰底、无边框。 -->
            <button id="mpi-import-html-btn" type="button" class="mpi-btn mpi-btn-quiet mpi-btn-compact"
                    title="从文件导入 HTML">${ICON.file}<span class="mpi-btn-label">导入 HTML</span></button>
          </div>
          <textarea id="mpi-html-input" spellcheck="false" placeholder="粘贴 HTML 代码，或点「导入 HTML」从文件读入...

支持：普通 HTML、SVG 交互、SMIL 动画
CSS 会自动转 inline style"></textarea>
        </div>

        <div class="mpi-section" id="mpi-image-section" style="display:none;">
          <div class="mpi-image-header">
            <span class="mpi-label mpi-label-flat">图片</span>
            <span id="mpi-image-status" class="mpi-image-status" role="status" aria-live="polite"></span>
          </div>
          <div id="mpi-image-list" class="mpi-image-list"></div>
          <div class="mpi-image-actions" id="mpi-image-actions" style="display:none;">
            <button id="mpi-upload-local-btn" type="button" class="mpi-btn mpi-btn-soft">${ICON.folder}<span class="mpi-btn-label">上传本地图片</span></button>
            <button id="mpi-skip-local-btn" type="button" class="mpi-btn mpi-btn-ghost"><span class="mpi-btn-label">跳过图片注入</span></button>
          </div>
        </div>

        <div class="mpi-empty" id="mpi-image-empty" style="display:none;">
          <span class="mpi-empty-icon">${ICON.image}</span>
          <span class="mpi-empty-text">正文里没有图片</span>
          <span class="mpi-empty-hint">纯文字内容可直接注入</span>
        </div>

        <div class="mpi-section" id="mpi-compliance-section" style="display:none;">
          <div class="mpi-image-header">
            <span class="mpi-label mpi-label-flat">合规检查</span>
            <span id="mpi-compliance-summary" class="mpi-compliance-summary" role="status" aria-live="polite"></span>
          </div>
          <div id="mpi-compliance-errors" class="mpi-compliance-list mpi-compliance-errors"></div>
          <div id="mpi-compliance-warnings" class="mpi-compliance-list mpi-compliance-warnings"></div>
        </div>

        <div class="mpi-section" id="mpi-progress-section" style="display:none;">
          <div class="mpi-progress-bar" role="progressbar" aria-hidden="true">
            <div class="mpi-progress-fill" id="mpi-progress-fill"></div>
          </div>
          <p id="mpi-progress-text" class="mpi-progress-text" role="status" aria-live="polite"></p>
        </div>

        <!-- 内嵌设置区：取代扩展弹窗。面板已经在编辑器版面里，
             设置也应该在同一块版面里展开，而不是弹出一个独立窗口。 -->
        <div class="mpi-section" id="mpi-settings-section" style="display:none;">
          <div class="mpi-image-header">
            <span class="mpi-label mpi-label-flat">设置</span>
          </div>
          <div class="mpi-settings-row">
            <span class="mpi-settings-label">图片上传缓存</span>
            <span id="mpi-cache-count" class="mpi-settings-value">已缓存 0 张</span>
          </div>
          <div class="mpi-settings-actions">
            <button id="mpi-clear-cache-btn" type="button" class="mpi-btn mpi-btn-ghost">
              <span class="mpi-btn-label">清空缓存</span>
            </button>
          </div>
        </div>

        <div class="mpi-actions">
          <button id="mpi-inject-btn" type="button" class="mpi-btn mpi-btn-primary mpi-btn-large" disabled aria-label="注入 HTML 到公众号正文">
            <span class="mpi-btn-icon">${ICON.mail}</span><span class="mpi-btn-label">注入到正文</span>
          </button>
          <button id="mpi-clear-btn" type="button" class="mpi-btn mpi-btn-ghost mpi-btn-icononly" title="清空输入与状态" aria-label="清空输入">
            ${ICON.x}<span class="mpi-btn-label">清空</span>
          </button>
        </div>

        <div id="mpi-warn" class="mpi-warn" role="status" aria-live="polite" style="display:none;"></div>
        <div id="mpi-toast" class="mpi-toast" role="status" aria-live="polite"></div>
      </div>
    </div>
  `;

  // ── 编辑器守卫 ──
  // content_scripts 匹配整个 mp.weixin.qq.com/*，所以后台主页、素材库、设置页、
  // 以及已发布文章页（/s/xxx）都会跑到这里。面板只对**编辑器页**有意义。
  //
  // 判据见上面的 findEditableBody()：要「可见的可编辑正文区」，而不是 URL
  // （编辑器 URL 有多个变体，微信也会改类名）。实测数据记录在那里的注释里。
  //
  // 关键设计：**不要一次性判定**。微信后台是 SPA，站内点击进入编辑器不会触发
  // 页面重载，content script 不会重跑；而编辑器 DOM 是异步渲染的
  // （同源 iframe 实测：正文区在 load 事件前约 7.7s 才出现，load 约 9.4s）。
  // 若在 document_idle 那一刻判定为「非编辑器」就永久放弃，扩展在编辑器页
  // 会彻底失效——比注入到后台主页严重得多。
  //
  // 所以这里改成「等编辑器出现就挂载」：轮询到编辑器就绪再走挂载流程，
  // 期间消息链路照常注册（见下方顶层监听器），一条都不丢。
  const EDITOR_WAIT_INTERVAL_MS = 250;
  const EDITOR_WAIT_TIMEOUT_MS = 30000;
  // 超时后的轮询频率：编辑器随时可能出现（用户过一会儿才点进编辑器），
  // 所以不能停轮询；但也没必要再按 250ms 的节奏查，降成 4s 一次省 CPU。
  const EDITOR_WAIT_IDLE_INTERVAL_MS = 4000;

  // ── 挂载 ──
  // 把「挂载到工具条 + 注入样式 + 绑定事件 + 导出调试 API」收进一个函数，
  // 让「编辑器已经在了」和「等编辑器出现」两条路径共用同一份逻辑——
  // 否则延迟挂载路径很容易漏掉一半功能。
  let booted = false;
  // 是否已经过了「等编辑器」的等待窗口。超时后仍继续低频轮询（编辑器随时
  // 可能才出现），但**新来的消息**要立刻回执而不是无限排队——否则调用方
  // （popup / service worker）会永久悬挂。
  let timedOut = false;

  // boot() 之前收到的产物与消息先排队，等编辑器就绪后按到达顺序补处理。
  // 这些内容来自 skill / popup / service worker，丢了就是「用户点了导入但
  // 什么都没发生」，所以宁可晚一点处理，也不能丢。
  //
  // 产物（storage）与消息（runtime.onMessage）走**同一条队列**：两条路都会写
  // htmlInput.value 与正文区，各跑各的会互相覆盖——后一条的 processHtmlInput()
  // 会把前一条的 processedHtml 清掉。排成一条 FIFO 顺序处理，产物与消息就只
  // 会互相覆盖一次，而不是交错。
  const deferredQueue = [];
  let queueReady = false;   // boot() 完成后置 true，队列才开始消化
  let pumping = false;

  // 这三个句柄由 boot() 赋值。boot() 之前队列只进不出，所以不会在处理器
  // 还不存在时被调用。
  let applyPendingPayload = null;
  let handleInjectHtml = null;
  let handleInjectNow = null;

  // 同一份产物可能从两条路进来：
  //   ① 启动时主动读一次 storage（补 onChanged 漏掉的那一次，见下）
  //   ② onChanged 事件本身
  // 短时间内重复到达的同一份产物只处理一次；隔开的两次导入是两次独立事件，
  // 不去重——用户确实可能连续导入同一篇文章。
  //
  // 去重只针对「同一次到达的两条路径」，不针对「还没被处理的产物」。
  // pendingFromStorageList 记着启动期从 storage 读到的那些产物：如果编辑器一直没
  // 出现，它不会被处理，但 storage 里那份还在——编辑器真正出现时必须再捡
  // 一次，否则这份产物就永久丢了。
  //
  // 恢复路径（pickUpPendingFromStorage）**不走**去重：那里是同一笔产物的
  // 第二次尝试，第一次没成功。超时分支也会重置 lastPending——同理，
  // 那笔产物从未被处理过，不该算「已消费」。
  const PENDING_DEDUP_MS = 5000;
  let lastPending = { key: '', at: 0 };
  // 已经注入过的产物指纹。用来防止「onChanged 已处理 → pickUpPendingFromStorage
  // 又捡一次」造成的**重复注入**（官方 mp_editor_insert_html 是追加语义，
  // 两遍内容都会留在正文里）。详见 pickUpPendingFromStorage() 的注释。
  //
  // ⚠️ 指纹在**入队时**就记下，不是注入完成时。
  //
  // 2026-10-29 真机复现的漏洞：两条路径（storage.onChanged 事件 / 启动期
  // storage 快照）可能在同一个毫秒里都看到同一份产物，而注入本身是异步的
  // （要先跑完图片上传，十几张图就是好几秒）。旧代码在注入**完成后**才记指纹，
  // 于是第二条路径趁那个窗口再次入队 —— 官方 API 是追加语义，用户看到的就是
  // 「正确版本前面多一个失败版本」。
  //
  // 认领之后如果这次注入**失败**，pump() 会把认领释放掉，恢复路径仍能重试
  // （「第一次没成功」的场景不能丢）。
  const injectedPendingKeys = new Set();
  function pendingFingerprint(p) {
    return String(p.html || '') + '\u0000' + String(p.title == null ? '' : p.title);
  }
  // 认领一份产物。返回 true = 我是第一个认领它的（可以入队）；
  // false = 已经被另一条路径认领了（跳过，否则就是重复注入）。
  //
  // 集合有上限：每条记的是整篇 html + 标题（几十 KB），长时间编辑会话里
  // 无限攒着就是白占内存。而认领只需要在「两条路径同时到达」的那几秒内
  // 有效，留最近 50 条足够。
  const CLAIM_KEEP = 50;
  function claimPending(p) {
    const fp = pendingFingerprint(p);
    if (injectedPendingKeys.has(fp)) return false;
    injectedPendingKeys.add(fp);
    if (injectedPendingKeys.size > CLAIM_KEEP) {
      const oldest = injectedPendingKeys.values().next().value;
      injectedPendingKeys.delete(oldest);
    }
    return true;
  }
  // 注入失败时释放认领，让恢复路径（pickUpPendingFromStorage）能再试一次。
  function releasePendingClaim(p) {
    injectedPendingKeys.delete(pendingFingerprint(p));
  }
  // 启动期从 storage 读到的产物：等编辑器就绪时才真正落地。
  //
  // ⚠️ 必须是**列表**，不能只留一份（2026-11-08 修，真机症状）。
  //
  // 旧写法只留**第一份**产物（`if (pendingFromStorage && ...) continue`），
  // 剩下的全丢。而 storage 里同时躺着几份旧产物时（每次 push 留下的槽在
  // 用户点「一键填入」之前都不会被删），第一份往往是**别的标签页的旧产物**：
  //   · 启动快照挑了旧产物 → isForMe 判「不是我的」→ 直接放弃；
  //   · 新产物那份再也没人捡（onChanged 事件早于 content script 加载就发过了）；
  //   · 结果：新开的编辑器页里什么都没有，插件也不报错——
  //     正是用户报的「打开很多公众号页面，但文章没进去」。
  //
  // 改成列表后：每一份都按 isForMe 判归属，属于自己的那份照常落地。
  const pendingFromStorageList = [];
  // pendingFromStorage 对应的 storage 键（分槽后每个目标页一个键）。
  let pendingStorageKey = 'mp_injector_pending';

  function pendingKey(p) {
    return String(p.html || '') + '\u0000' + String(p.title == null ? '' : p.title);
  }

  function isDuplicatePending(p) {
    const key = pendingKey(p);
    const now = Date.now();
    if (lastPending.key === key && now - lastPending.at < PENDING_DEDUP_MS) return true;
    lastPending = { key: key, at: now };
    return false;
  }

  // 队列消化器：一次只处理一条，等它跑完再取下一条。
  //
  // handleXxx 在 boot() 里赋值，queueReady 也在那时才置 true——所以队列在
  // 编辑器就绪之前只进不出，不会出现「处理器还不存在就被调用」。
  function pump() {
    if (!queueReady || pumping) return;
    pumping = true;
    (async function drain() {
      while (deferredQueue.length) {
        const item = deferredQueue.shift();
        try {
          if (item.kind === 'pending') {
            // 启动时读到的产物只是快照，可能已经被别的标签页消费掉了
            // （处理完会 remove 掉 storage 里的键）。落地前再确认一次还在。
            if (item.fromStorage && !(await pendingStillInStorage(item.pending, item.storageKey))) {
              // 产物没了（被别的页消费了）→ 释放认领，恢复路径可以重新评估。
              releasePendingClaim(item.pending);
              continue;
            }
            // 认领在入队时就记好了（见 claimPending），这里只处理「失败要释放」。
            // injectNow() 返回 false = 注入了但没落进去；抛错 = 链路炸了。
            // 两种都释放认领，让 pickUpPendingFromStorage() 能重试——
            // 「第一次没成功」的场景不能因为认领过就永久放弃。
            let landed;
            try {
              landed = await applyPendingPayload(item.pending, item.storageKey);
            } catch (e) {
              releasePendingClaim(item.pending);
              console.warn('[mp-injector] 产物注入失败，已释放认领以便重试：', e && e.message);
              continue;
            }
            if (landed === false) releasePendingClaim(item.pending);
          } else if (item.kind === 'injectHtml') {
            await handleInjectHtml(item.msg, item.sendResponse);
          } else if (item.kind === 'injectNow') {
            await handleInjectNow(item.msg, item.sendResponse);
          }
        } catch (e) {}
      }
      pumping = false;
    })();
  }

  // ── 我是这个标签页吗 ──
  //
  // storage.onChanged 是**广播**给所有标签页的：service worker 写一份产物，
  // 页面上**每一个**编辑器标签页都会收到。若谁都去消费，多个编辑器页会互相
  // 抢——谁先 remove 键谁拿到内容，其余的拿不到。表现就是：用户点了导入，
  // 新开的编辑器页里什么都没有，内容却进了某个旧页（用户看不到）。
  //
  // 所以产物里带一个 targetTabId，只有**那个**标签页才消费。
  // content script 自己拿不到 tabId（manifest 没这个权限），但发消息给
  // service worker 时 sender.tab.id 就是它的标签页 id——问一次即可。
  let myTabId = null;
  let tabIdResolved = false;
  let tabIdWaiters = [];

  function resolveTabId() {
    if (tabIdResolved) return Promise.resolve(myTabId);
    return new Promise(function (resolve) {
      tabIdWaiters.push(resolve);
      try {
        chrome.runtime.sendMessage({ type: 'whoAmI' }, function (resp) {
          if (chrome.runtime.lastError) {
            // 问不到（比如 service worker 正在重启）——保守起见当作「不知道」，
            // 由下面的 targetTabId 判断兜住。
            myTabId = null;
          } else {
            myTabId = resp && resp.tabId != null ? resp.tabId : null;
          }
          tabIdResolved = true;
          const waiters = tabIdWaiters;
          tabIdWaiters = [];
          waiters.forEach(function (w) { w(myTabId); });
        });
      } catch (e) {
        myTabId = null;
        tabIdResolved = true;
        const waiters = tabIdWaiters;
        tabIdWaiters = [];
        waiters.forEach(function (w) { w(myTabId); });
      }
    });
  }

  // 这个 storage 键是不是一份待注入的产物？
  //
  // · `mp_injector_pending`      —— 全局单槽（旧版 SW 写的，向后兼容）
  // · `mp_injector_pending:<id>` —— 按目标标签页分槽（当前做法）
  function isPendingKey(key) {
    return key === 'mp_injector_pending' || key.indexOf('mp_injector_pending:') === 0;
  }

  // 这个 storage 键是不是一份待注入的产物？
  //
  // · `mp_injector_pending`      —— 全局单槽（旧版 SW 写的，向后兼容）
  // · `mp_injector_pending:<id>` —— 按目标标签页分槽（当前做法）
  function isPendingKey(key) {
    return key === 'mp_injector_pending' || key.indexOf('mp_injector_pending:') === 0;
  }

  // 这份产物是给我的吗？
  //
  // · 产物没写 targetTabId（旧版 SW 写的）→ 放行，保持向后兼容
  // · 写了 targetTabId → 必须等于我的 tabId 才放行
  // · 我还不知道自己的 tabId（握手未完成）→ 等握手完成再判断
  async function isForMe(pending) {
    if (!pending || !pending.html) return false;
    if (pending.targetTabId == null) return true;
    const id = await resolveTabId();
    if (id == null) {
      // 问不到自己的 id：无法判断归属。放行比丢内容好——多一个页收到总比
      // 用户点了导入什么都没发生强。但只放行一次（isDuplicatePending 会去重）。
      return true;
    }
    return pending.targetTabId === id;
  }

  function pendingStillInStorage(p, storageKey) {
    const key = storageKey || 'mp_injector_pending';
    return new Promise(function (resolve) {
      try {
        chrome.storage.local.get(key, function (result) {
          const cur = result && result[key];
          resolve(!!cur && !!cur.html && pendingKey(cur) === pendingKey(p));
        });
      } catch (e) { resolve(true); }
    });
  }

  // ── Listen for external HTML (from popup or Skill) ──
  // 监听器注册在顶层，而不是 boot() 里：编辑器还没渲染出来时，skill 通过
  // storage 送来的 html 也不能丢。收到后进队列，等编辑器就绪再按序处理。
  //
  // 监听**所有**产物键：全局的 `mp_injector_pending`（旧版 SW 写的）与
  // 分槽的 `mp_injector_pending:<tabId>`（新版）。分槽是必要的——全局单键时
  // 两次并发导入会互相覆盖，一篇的内容被另一篇顶掉。
  //
  // 收到后仍要用 `isForMe` 过滤：storage 变更广播给所有标签页，只有
  // targetTabId 等于自己 tabId 的那个才消费。
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    for (const key of Object.keys(changes)) {
      if (!isPendingKey(key)) continue;
      const pending = changes[key].newValue;
      if (!pending || !pending.html) continue;
      if (isDuplicatePending(pending)) continue;
      // 广播给所有标签页——只有目标那个才收。
      isForMe(pending).then(function (mine) {
        if (!mine) return;
        // 入队即认领：同一份产物可能同时被「启动期快照」那条路看到，
        // 谁先认领谁处理，另一条跳过（官方 API 是追加语义，处理两遍
        // 就是「同一篇文章出现两个版本」）。
        if (!claimPending(pending)) return;
        deferredQueue.push({ kind: 'pending', pending: pending, fromStorage: false, storageKey: key });
        pump();
      });
    }
  });

  // service worker（或上一个标签页）可能早就把产物写进 storage 了，而
  // content script 是**之后**才加载的——那时 onChanged 事件已经发过，不会重放，
  // 产物就丢了（用户点了「导入」，编辑器里什么都没有）。所以启动时主动读一次，
  // 把漏掉的产物捡回来。
  //
  // 这里**只记下、不入队**：编辑器可能还没出现（后台主页、SPA 站内跳转）。
  // 立刻入队会在「30 秒内编辑器一直没出现」时被超时逻辑清掉，而 storage 里
  // 那份也会在别处被 remove——产物就没了。所以改成记在 pendingFromStorageList，
  // 等编辑器真的就绪（boot 完成）时再捡。
  try {
    chrome.storage.local.get(null, function (result) {
      const all = result || {};
      for (const key of Object.keys(all)) {
        if (!isPendingKey(key)) continue;
        const p = all[key];
        if (!p || !p.html) continue;
        // 每一份都记下来（连同它的 storage 键）：归属由 isForMe 判，
        // 不能再在这里「只留第一份」——第一份很可能是别人的。
        pendingFromStorageList.push({ pending: p, storageKey: key });
      }
      if (!pendingFromStorageList.length) return;
      // 编辑器已经在了的话，boot() 会紧接着捡走它；还没在就等。
      if (booted) pickUpPendingFromStorage();
    });
  } catch (e) {}

  // 把启动期记下的产物放进队列（若它仍在 storage 里）。
  //
  // ⚠️ 这里必须**与 onChanged 分支互斥**（2026-10-28 首修，2026-10-29 补严）。
  //
  // 重复注入的路径（用户真机报「同一篇文章里出现两个版本」）：
  //
  //   service worker 写 pending（分槽键）
  //     ├─ storage.onChanged 广播 → 入队 → 注入 ✓
  //     └─ 启动期 chrome.storage.local.get(null) 快照 → pendingFromStorageList 里同一份
  //        boot() 完成 → pickUpPendingFromStorage() → 入队 → **再注入一次** ✗
  //
  // 而官方 mp_editor_insert_html 是**追加**语义（不覆盖已有正文），
  // 于是两遍内容都留在正文里 —— 用户看到的就是「正确的版本前面多了一个失败版本」。
  //
  // 修法演进：
  //   2026-10-28：注入**完成后**才记指纹，pickUp 时比对。
  //     漏洞：注入前要跑完图片上传（十几张图好几秒），那个窗口里第二条路
  //     照样入队 —— 指纹还没记上呢。真机复现依旧两个版本。
  //   2026-10-29：改成**入队即认领**（claimPending）。谁先入队谁处理，
  //     另一条立刻跳过；这次注入失败时 pump() 释放认领，恢复路径仍能重试
  //     （「第一次没成功」的场景不能丢）。
  function pickUpPendingFromStorage() {
    if (!pendingFromStorageList.length) return;
    // 逐份判归属：属于本页的才入队（不属于的直接跳过，别把别人的稿子抢走）。
    const items = pendingFromStorageList.splice(0, pendingFromStorageList.length);
    items.forEach(function (item) {
      const p = item.pending;
      isForMe(p).then(function (mine) {
        if (!mine) return;
        if (!claimPending(p)) return;
        deferredQueue.push({ kind: 'pending', pending: p, fromStorage: true, storageKey: item.storageKey });
        pump();
      });
    });
    return;
  }


  // Also listen for messages from popup
  //
  // 消息链路同样不能依赖编辑器是否已就绪：popup 与 service worker 都会直接
  // 发 injectHtml / injectNow。未就绪时把消息排队，boot() 完成后逐条重放——
  // MV3 里 sendResponse 只要在监听器 return true 之后异步调用就仍然有效，
  // 所以延迟回执不会让调用方一直悬着。
  //
  // 但**超时之后进来的消息**不能只入队：那时 queueReady 仍是 false，
  // pump() 会直接返回，消息既不被处理也拿不到回执——调用方永久悬挂。
  // （verify13 实测：超时后发 injectNow，45 秒无任何响应。）
  // 所以超时状态下直接回执「编辑器未就绪」。
  function enqueueOrReject(kind, msg, sendResponse) {
    if (!booted && timedOut) {
      try {
        sendResponse({ success: false, injected: false, error: '编辑器未就绪' });
      } catch (e) {}
      return;
    }
    deferredQueue.push({ kind: kind, msg: msg, sendResponse: sendResponse });
    pump();
  }

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg.action === 'injectHtml' && msg.html) {
      enqueueOrReject('injectHtml', msg, sendResponse);
    }
    return true;
  });

  // Full inject on request. processHtmlInput() is async and waits on image
  // uploads, so respond only once the pipeline settled: a bare `return true`
  // would let the popup report success while the editor is still empty.
  // Response contract: { success, injected } -- `injected` lets the popup tell
  // a real injection from the injectHtml sidebar-only fallback.
  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg.action !== 'injectNow' || !msg.html) return;
    enqueueOrReject('injectNow', msg, sendResponse);
    return true;
  });

  if (isEditorPage()) {
    boot();
  } else {
    // 不是编辑器页（或编辑器还没渲染出来）：先挂一个空壳占位，让「重入守卫」
    // （文件开头的 if (document.getElementById('mp-injector-root')) return）
    // 继续生效，避免同一页被多次注入时重复创建 DOM。
    //
    // 占位是**空的**：面板 HTML 与样式都在 boot() 里才填进去，否则非编辑器页上
    // 会出现一坨没样式的原始 HTML。
    root.setAttribute('data-mpi-mounted', 'false');
    root.setAttribute('data-mpi-state', 'waiting');
    document.documentElement.appendChild(root);
    waitForEditorThenMount();
  }

  // 等编辑器出现再挂载。
//
// 微信后台是 SPA：站内点击进入编辑器不会触发页面重载，content script 不会
// 重跑；而编辑器 DOM 是异步渲染的（同源 iframe 实测：正文区在 load 事件前
// 约 7.7s 才出现，load 约 9.4s）。所以在 document_idle 那一刻判定
// 「不是编辑器」就永久放弃，扩展在编辑器页会彻底失效。
  //
  // 轮询到编辑器就绪就 boot()。轮询期间消息链路照常工作（监听器在顶层
  // 注册，storage 的 pending 与页面消息各自排队，boot 后补处理）。
  function waitForEditorThenMount() {
    let waited = 0;
    let stopped = false;

    // setTimeout 递归而不是 setInterval：超时后要把频率降下来，
    // setInterval 的间隔在调用时就定死了，改一个变量是改不动的。
    // 轮询体防弹衣。
    //
    // tick 里任何一个环节抛错（微信改 DOM 让判定踩空、扩展被重载后 chrome.*
    // 调用失效……）都不能让循环悄悄死掉——死了就是「用户进了编辑器，面板
    // 永远不出现」，控制台只留一条一次性报错，极难排查。所以整块包住：
    // 上下文失效就干净收尾（页面要刷新才能拿到新上下文），其余情况记一条
    // （同一原因只记一次，别每 250ms 刷屏）然后继续轮询。
    let lastTickError = '';
    function tick() {
      if (stopped) return;
      try {
        waited += EDITOR_WAIT_INTERVAL_MS;
        if (isEditorPage()) {
          stopped = true;
          boot();
          return;
        }
        // DOM 看着还没就绪，但**官方 jsApi 说就绪了**——以 jsApi 为准。
        //
        // 微信编辑器的 DOM 结构（.rich_media_content / .ProseMirror）是内部实现，
        // 微信一改就可能对不上；而 `mp_editor_get_isready` 是官方给第三方插件的
        // 稳定接口。真机实测：jsApi 报 isReady:true 的时机比 DOM 出现更准。
        //
        // 这里只在**已经有 jsApi** 时才问它（问一次要发一次消息，不能太频繁）。
        if (waited >= 2000) {
          isEditorReady().then(function (ready) {
            if (stopped || !ready) return;
            stopped = true;
            boot();
          }).catch(function (e) {
            // boot() 在 .then 里抛错不会进 tick 的 try（微任务另跑一轮），
            // 这里接住，别变成没人看见的 unhandled rejection。
            console.warn('[mp-injector] 延迟挂载失败：', e && e.message);
          });
        }
        if (!timedOut && waited >= EDITOR_WAIT_TIMEOUT_MS) {
          timedOut = true;
          root.setAttribute('data-mpi-state', 'timeout');
          // 降噪：只有真有东西在等才喊。普通非编辑器页（主页 / 草稿箱 / 素材库）
          // 30 秒一到也走这个分支，无条件 console.warn 会让用户每次进后台都看到
          // 一条带堆叠追踪的红字，像插件坏了一样（2026-11-07 用户截图报障）。
          // 没人在等就安静——状态属性已经记了 timeout，诊断照样能查。
          if (deferredQueue.length || pendingFromStorageList.length) {
            console.warn('[mp-injector] 未等到编辑器出现，面板保持未挂载状态（有稿件/消息在等待）');
          }
          // 没挂上就没法处理消息：给还在等的调用方一个明确的回执，
          // 否则 popup / service worker 会一直悬着。
          //
          // 但**产物不能丢**：storage 里的 mp_injector_pending 保持原样，
          // 编辑器真正出现（或用户刷新页面）时，启动期的主动读取会把它捡回来。
          // 这里只清掉消息类队列——消息没有第二份副本，清掉即回执。
          // 反过来把产物也清掉的话，用户点了导入、30 秒后什么都没发生，
          // 而且这份产物已经被从 storage 里 remove 掉了，不可恢复。
          //
          // 同时把 pendingFromStorage 重新记上：它在超时这条路上没被处理过，
          // storage 里那份还在，等编辑器出现时还要再捡一次。
          while (deferredQueue.length) {
            const item = deferredQueue.shift();
            if (item.kind === 'pending') {
              // 产物留在 storage 里，不回执（它还有机会被捡回来）
              // 重新记回启动期列表：编辑器随后出现时还要再捡一次。
              pendingFromStorageList.push({ pending: item.pending, storageKey: item.storageKey });
              // 释放认领：这一笔**从未被注入过**（编辑器一直没出现，队列在这儿
              // 被清空）。认领是「入队即占位」用的，不释放的话编辑器随后出现时
              // pickUpPendingFromStorage() 会被 claimPending 判成已认领而丢弃 ——
              // 面板挂上了、内容没进去，用户只能刷新页面。
              releasePendingClaim(item.pending);
              // 重置去重状态：理由同上，这笔产物不该算「已消费」。
              // （verify13 ⑨ 组 A/B 实测：间隔 3.7s 丢弃 / 7.8s 注入，
              //   分界线正是 PENDING_DEDUP_MS。）
              lastPending = { key: '', at: 0 };
              continue;
            }
            if (!item.sendResponse) continue;
            try { item.sendResponse({ success: false, injected: false, error: '编辑器未就绪' }); } catch (e) {}
          }
          // 轮询**不停**：微信后台可能挂在那里很久，用户过一会儿才点进编辑器。
          // 停了轮询就等于「过了 30 秒插件彻底失灵」——而编辑器随时可能出现。
          // 超时后只把频率降下来（4s 一次），省一点 CPU 又不影响响应。
        }
      } catch (e) {
        // 扩展被重载/更新：旧 content script 的 chrome.* 会抛
        // "Extension context invalidated"。续跑没有意义，收尾并说明原因。
        if (!chrome.runtime || !chrome.runtime.id) {
          stopped = true;
          console.warn('[mp-injector] 扩展上下文已失效，面板轮询停止；刷新页面恢复');
          return;
        }
        const msg = String((e && e.message) || e);
        if (msg !== lastTickError) {
          lastTickError = msg;
          console.warn('[mp-injector] 轮询异常（继续重试）：', msg);
        }
      }
      setTimeout(tick, timedOut ? EDITOR_WAIT_IDLE_INTERVAL_MS : EDITOR_WAIT_INTERVAL_MS);
    }

    setTimeout(tick, EDITOR_WAIT_INTERVAL_MS);
  }


  function boot() {
  if (booted) return;
  booted = true;

  // 面板 HTML 在这里才填进 root：编辑器还没出现时只留一个空壳占位，
  // 而样式是 boot() 才注入的——原始 HTML 直接挂上去只是一坨没样式的源码。
  root.innerHTML = PANEL_HTML;

  // ── 把按钮挂进编辑器的工具条 ──
  // 面板不再是正文区里的一张卡片，而是**工具条里的一个按钮**——和「图片 / 视频 /
  // 音频」这些按钮同级。点它才展开下方的浮层。
  //
  // 挂载点有两层，**必须分开对待**：
  //
  //   ① 工具条容器（决定落在哪一行）
  //   ② 按钮所在的那一层（决定排在第几个）
  //
  // 真实后台实测（2026-10-24，Arc）：
  //
  //   .media_header_wrap                 ← 工具条容器（1082px 宽）
  //   ├── .media_header_placeholder      ← 左侧空占位
  //   ├── .media_list_box (position:relative)
  //   │   └── .media_list_box_inner
  //   │       └── ul.tpl_list  ×2         ← 两个同名列表！
  //   │           ├── 第一个：图片 / 视频 / 音频（3 项，宽 165）
  //   │           └── 第二个：视频号 / 账号名片 / … / 超链接 / 小程序（27 项，宽 563）
  //   └── .media_header_account           ← 右侧「导入」
  //
  // 两个坑：
  //
  // ① `ul.tpl_list` **有两个**，querySelector 只会取到第一个（只有 3 项）。
  //    按钮多的第二个才是「插入类」按钮的主体，挂上去位置更靠右、更顺手。
  //    所以这里取 li 最多的那个。
  //
  // ② `.editor-toolbarbox-placeholder` 是**旧版类名**，新版里它是个
  //    `position:fixed` 的空占位 div（实测 children=1，且那 child 里只有
  //    我们自己的按钮）。挂到它身上 = 挂到整行最左边，面板会跟着跑到
  //    屏幕外。所以它排在候选的**最后**。
  //
  // 另外 `.media_list_box` 是 `position:relative` —— 它会成为面板
  // `position:absolute` 的包含块。实测该链上所有祖先的 overflow 都是
  // visible，面板不会被裁掉。
  const tplLists = Array.from(document.querySelectorAll('ul.tpl_list'));
  // li 最多的那个优先；一样多就取最后一个（DOM 顺序上更靠右）。
  const bestTplList = tplLists.length
    ? tplLists.reduce(function (a, b) {
      const na = a.children.length, nb = b.children.length;
      return nb > na ? b : a;
    })
    : null;

  // 「导入文档」那一组：`.media_header_account` › `ul.media_extra_list`
  // › `div.media_extra_inner` › `li.media_extra_item.import_file`
  //
  // 为什么首选这里（而不是「图片/视频/音频」那排）：
  //
  //   ① 语义对——「导入文档」和「排版注入」是同一类动作（把外部内容拿进来），
  //      放一起一眼就知道是干什么的；混在插入类按钮里反而找不到。
  //   ② 视觉对——那组容器 `.media_extra_list` / `.media_extra_inner` 都是
  //      **透明**的，而 `ul.tpl_list` 自身带 `rgba(0,0,0,0.03)` 底色。
  //      我们的按钮如果也有同色底，叠在 `ul.tpl_list` 上就是两层灰
  //      （合成后 rgb(240)），比官方的单层（rgb(247)）明显更暗更脏。
  //      挂到透明的那组，底色就和官方按钮完全一致。
  //
  // 挂到**哪一层**很讲究：`ul.media_extra_list` 是 inline-block，它的第一层
  // 子节点是 `div.media_extra_inner`（内含官方那个 li）。把 root 挂到 ul 上
  // 会成为 ul 的第二个子节点——inline-flex 的 div 排在 block 的 inner 之后，
  // 直接**换行掉到第二行**（实测 t 从 9 变成 45，ul 高度从 36 变成 72）。
  // 所以要挂到 `.media_extra_inner` 里面，与官方那个 li 同级。
  const extraInner = document.querySelector('.media_extra_inner')
    || document.querySelector('ul.media_extra_list > div')
    || document.querySelector('ul.media_extra_list');

  const toolbarRowCandidates = [
    // ① 「导入文档」那一组（首选）
    extraInner,
    // ② 原生插入类按钮所在的那一层
    bestTplList,
    document.querySelector('.media_list_box_inner ul'),
    document.querySelector('.media_list_box ul'),
    // ③ 其它版本的类名
    document.querySelector('.edui-toolbarbox'),
    document.querySelector('.toolbar'),
    // ④ 旧版类名：fixed 的空占位，挂上去会跑到最左
    document.querySelector('.editor-toolbarbox-placeholder'),
  ];
  let toolbar = toolbarRowCandidates.find(function (el) { return el; });

  // 兜底：微信改版会换类名。工具条的特征是「一行里排着多个按钮」，
  // 而正文区是 contenteditable。找一个含 >=3 个 button 的非编辑区容器，
  // 当作工具条——猜错也只是挂到别处，不会让插件失效。
  if (!toolbar) {
    const row = Array.from(document.querySelectorAll('div,section')).find(function (el) {
      if (el.querySelector('.ProseMirror,[contenteditable="true"]')) return false;
      const btns = el.querySelectorAll('button');
      if (btns.length < 3) return false;
      // 工具条通常不高：按钮排成一行
      const r = el.getBoundingClientRect();
      return r.height > 0 && r.height < 120;
    });
    if (row) toolbar = row;
  }

  // ── Inject Sidebar Styles ──────────────────────────────────────
  // **必须在挂载之前注入**。
  //
  // 面板是 `position: absolute`，它的包含块是 `#mp-injector-root`（root 上有
  // `position: relative`）。如果先挂载再注入样式，挂载那一刻 root 还没有
  // `position: relative` —— 面板就变成 `position: static`，于是**参与正常布局**：
  // 实测 root 被面板撑到 385×159px，容器高度也跟着变，插件被误判成「装不下」
  // 而回退到次选位置。样式先注入、root 的定位上下文就位，挂载才对。
  // ── Inject Sidebar Styles ──
  // Every rule is scoped under #mp-injector-root. The host page (WeChat
  // editor) has its own scrollbars, and an unscoped `::-webkit-scrollbar`
  // rewrites the scrollbar of every element on the page. Id- and
  // root-prefixed selectors also stop the panel's class names (.mpi-btn,
  // .mpi-body, …) from ever matching a same-named node in the host page.
  const style = document.createElement('style');
  style.textContent = `
    /* ── Design tokens ──────────────────────────────────────────────
       **weui / 微信编辑器视觉语言**（浅色 + 微信绿），不是 PubKit 深色主题。

       字值来源 = weui@2.6.26（MIT，https://github.com/weui/weui）那份设计
       令牌表的**最小子集**——只取配色 / 分隔线 / 圆角 / 字号。
       **不含** weui 的完整 CSS 包，页面也**没有**任何运行时 CDN 依赖：
       下面 vendor 的是「令牌字值」，不是「样式包」。

         --weui-BRAND       #07c160        → --mpi-accent
         --weui-BRAND-120   #38cd7f        → --mpi-accent-soft
         --weui-RED         #fa5151        → --mpi-danger
         --weui-ORANGE      #fa9d3b        → --mpi-warn
         --weui-LINK        #576b95        → --mpi-link
         --weui-WHITE       #fff           → --mpi-bg（面板/卡片底）
         --weui-FG-0        rgba(0,0,0,.9) → --mpi-ink
         --weui-FG-1        rgba(0,0,0,.55)→ --mpi-ink-2
         --weui-FG-2        rgba(0,0,0,.3) → --mpi-ink-3
         --weui-SEPARATOR-0 rgba(0,0,0,.1) → --mpi-line
         --weui-SEPARATOR-1 rgba(0,0,0,.15)→ --mpi-line-strong

       页面底 #EDEDED、输入底 #F7F7F7、圆角 8/4px、字号 14/16/17px 是微信
       后台与 weui 的通用规格（weui CSS 里直接写死，不走变量）。

       **唯一事实源 = tests/t_weui_tokens.js**：那张表同时断言
       ① content.js 与 popup/popup.html 两处字值**逐条相同**（parity）
       ② 每一档字值 = weui 2.6.26 的官方值。
       为什么不是「两处共用一个文件」：content script 的样式必须在**挂载
       之前同步注入**（DOM_ANALYSIS.md §「样式注入必须在挂载之前」）——
       外部 CSS 要等 fetch 回来，那一刻 root 还没有 position:relative，
       面板会退化成 static 参与正常布局（实测 root 被撑到 385×159px）。
       所以 content.js 只能内联；popup 侧同理（JSDOM 单测与 E2E 都直接
       加载内联样式）。两处的一致性由单测守住，漂移会当场被抓。 */
    /* 根节点是工具条里的**一个条目**：像微信自带的「图片 / 视频」按钮那样排在一行里，
       不占整块版面。展开的面板是挂在按钮下方的浮层（见 .mpi-panel）。 */
    #mp-injector-root {
      /* ── weui 令牌（weui@2.6.26 子集） ───────────────────────────── */
      /* 面板 / 卡片底 = 白 */
      --mpi-bg: #FFFFFF;
      /* 页面底 = 微信后台 / weui 的灰底（面板浮在它上面） */
      --mpi-page: #EDEDED;
      /* 输入框 / 次级填充底 = weui 的浅灰 */
      --mpi-surface: #F7F7F7;
      --mpi-surface-2: #F7F7F7;
      /* 分隔线 = weui SEPARATOR-0 / SEPARATOR-1 */
      --mpi-line: rgba(0, 0, 0, 0.1);
      --mpi-line-strong: rgba(0, 0, 0, 0.15);
      /* 三级文字 = weui FG-0 / FG-1 / FG-2 */
      --mpi-ink: rgba(0, 0, 0, 0.9);
      --mpi-ink-2: rgba(0, 0, 0, 0.55);
      --mpi-ink-3: rgba(0, 0, 0, 0.3);
      /* 品牌绿 = weui BRAND：面板里唯一的强调色 */
      --mpi-accent: #07C160;
      --mpi-accent-soft: #38CD7F;
      --mpi-accent-dim: rgba(7, 193, 96, 0.1);
      --mpi-on-accent: #FFFFFF;
      /* 链接色 = weui LINK */
      --mpi-link: #576B95;
      /* 圆角：控件 8px / 小元件 4px */
      --mpi-radius-sm: 4px;
      --mpi-radius: 8px;
      --mpi-radius-lg: 8px;
      --mpi-ease: cubic-bezier(.22, 1, .36, 1);
      /* 正文字体栈 = weui 的系统字体栈。**没有**衬线标题，也**没有**等宽
         元信息——等宽只剩「代码输入框」那一处（那是代码，不是元信息）。 */
      --mpi-font: -apple-system, BlinkMacSystemFont, "Helvetica Neue", Helvetica, Segoe UI, Arial, Roboto, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
      --mpi-font-mono: ui-monospace, "SF Mono", Menlo, Consolas, "Liberation Mono", monospace;
      /* 语义色 = weui RED / ORANGE */
      --mpi-danger: #FA5151;
      --mpi-danger-dim: rgba(250, 81, 81, 0.1);
      --mpi-warn: #FA9D3B;
      --mpi-warn-dim: rgba(250, 157, 59, 0.1);
      /* 工具条入口按钮：融进微信工具条，配色**跟着微信走**（混色是其职责），
         不随面板主题换值——那套官方规格由 verify13 ⑫-B 钉住。 */
      --mpi-wx-accent: #07C160;
      --mpi-accent-weak: #e8f8ef;
      --mpi-wx-ring: 0 0 0 2px rgba(7, 193, 96, 0.2);
      /* 面板内侧的 focus 圈：微信绿（入口按钮用 --mpi-wx-ring，同一族）。 */
      --mpi-ring: 0 0 0 2px rgba(7, 193, 96, 0.2);

      /* 工具条条目：与周围的「图片 / 视频」按钮并排。
         display:inline-block 让它只占自身宽度，不撑开整条工具条。

         为什么不是 inline-flex：root 是 flex 容器时，里面的按钮会**被
         blockify**（flex item 的 display 会被算成 block）——实测按钮的
         computed display 变成 block，跟官方那个 li 的 inline-block 不一致。
         面板是 position:absolute，不参与 root 的布局，所以 root 没有
         flex 化的必要。

         为什么 font-size/line-height 是 0：inline-block 元素自己**不是**
         行盒里的 strut（strut 只在块容器的行盒里产生），所以它的
         font-size/line-height 不会撑高行盒——撑高的是它**所在**那个块容器
         （.media_extra_inner）的继承值。

         那 13px 字号从哪来？面板是 position:absolute 的独立格式化上下文，
         **不继承** root 的 font-size。所以面板里所有字号都必须在
         .mpi-panel 上显式写出来（见下），root 自己归 0。
         （实测：root 保留 13px 时 .media_extra_inner 的行盒被撑到
           41.5px——比官方那个 36px 的 li 高 5.5px，整组看着没对齐。） */
      display: inline-block;
      position: relative;
      vertical-align: middle;
      margin: 0 2px;
      font-family: var(--mpi-font);
      font-size: 0;
      color: var(--mpi-ink);
      line-height: 0;
    }

    /* 工具条入口按钮：跟微信官方「导入文档」那个按钮同一套视觉。
       规格来自真实后台实测（2026-10-24，#js_import_file）：
         高度 36px、**无边框**、背景 rgba(0,0,0,0.03)、圆角 0、
         字色 rgb(53,53,53)、图标 24×24 居中、描边色 #4a4a51
       官方那个是纯图标（font-size:0，文字走 tooltip）。

       我们保留「排版注入」文字，但**灰底只托住图标**——和官方一样，
       文字放在灰底之外。整块灰底裹住文字会显得又灰又脏：
       官方按钮 56px 宽里 24px 是图标、四周全是灰底留白，视觉上很透气；
       同样一块灰底裹住四个字就变成一坨「灰底 + 灰字」。
       所以这里给图标单独一个 24×24 的灰底方块（官方图标位的大小），
       文字用工具条正文的黑色（#353535），跟「图片 / 视频」那排一致。 */
    /* 工具条入口按钮：**完全复刻官方「导入文档」那个 li**。
       真实后台实测（2026-10-25，#js_import_file / .media_extra_item）：
         尺寸 56×36、背景 rgba(0,0,0,0.03)、无边框无圆角、font-size:0
         图标是 **background-image**（24×24 的 data URI，fill 固定 #4a4a51），
           **不是** <svg> 元素——所以颜色不跟字色走
         文字用 <a class="weui-desktop-tooltip"> 藏起来，hover 才显示

       三点都得照抄，否则两块方块并排看着不是一家的：
         ① 尺寸与底色一样 → 才是同一个形状
         ② 图标走背景图、颜色固定 #4a4a51 → 灰度才一致
         ③ tooltip 用官方那套（深灰底白字，在按钮下方） */
    #mp-injector-root .mpi-toolbar-btn {
      display: inline-block;
      position: relative;
      width: 56px;
      height: 36px;
      padding: 0;
      /* 图标走**背景图**、颜色固定 #4a4a51——与官方「导入文档」那枚图标
         同一套画法、同一档灰度，所以两块方块并排时是同一族。
         图形用我们自己的星芒（跟官方那枚文档+箭头区分开，
         但尺寸/灰度/画法完全一致）。

         这里用 longhand 而不是 background 简写：简写里 size 后面
         只能跟尺寸，写成 size + padding-box/border-box 整条声明会被
         浏览器判为非法而**整体丢弃**（底色和图标一起没了）。 */
      background-color: rgba(0, 0, 0, 0.03);
      background-image: url("data:image/svg+xml,%3Csvg width='24' height='24' xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cg fill='%234a4a51'%3E%3Cpath d='M12 2.5l1.55 5.35 5.45 1.4-5.45 1.4L12 16l-1.55-5.35L5 9.25l5.45-1.4z'/%3E%3Cpath d='M18.6 14.6l.72 2.48 2.48.72-2.48.72-.72 2.48-.72-2.48-2.48-.72 2.48-.72z'/%3E%3C/g%3E%3C/svg%3E");
      background-repeat: no-repeat;
      background-position: 50% 50%;
      background-size: 24px 24px;
      border: 0;
      border-radius: 0;
      color: rgb(53, 53, 53);
      /* 文字隐藏（同官方 font-size:0）：靠 tooltip 说明，不占位置。 */
      font-size: 0;
      font-family: inherit;
      line-height: 0;
      cursor: pointer;
      white-space: nowrap;
      transition: background-color 0.15s ease;
    }

    #mp-injector-root .mpi-toolbar-btn:hover {
      /* 官方实测是 rgba(0,0,0,0.07)（不是 0.06）——照抄。 */
      background-color: rgba(0, 0, 0, 0.07);
    }

    /* 展开态：底色换成微信淡绿，和官方「有内容待处理」的高亮一致。 */
    #mp-injector-root .mpi-toolbar-btn[aria-expanded="true"] {
      background-color: var(--mpi-accent-weak);
    }

    /* tooltip：照抄官方 .weui-desktop-tooltip__up-center 的规格。
     *
     * 真实后台实测（#js_import_file 里的那个 <a>）：
     *   · 深灰底 rgb(85,85,86)、白字、12px、line-height 24px、高 24px、
     *     圆角 2px、padding 0 8px、min-width 48px、z-index 50000
     *   · position:absolute、top:36px、left:28px（按钮 56px 宽的一半 = 28，
     *     配合 translateX(-32px) 把气泡**居中**在按钮上）
     *   · 默认 opacity:0 + visibility:hidden，hover 才 opacity:1
     *   · **有一个朝上的箭头**：::before 是一个 0×0 的方块，
     *     border 5px solid transparent，border-bottom-color 改成气泡底色，
     *     bottom:24px、top:-10px —— 箭头在气泡**上方**，指向按钮。
     *
     * 箭头为什么必须自己画：官方的 .weui-desktop-tooltip__up-center 是
     * 微信的样式表里的类，我们不能引用它（那会把整个微信样式表拽进来），
     * 所以 ::before 的三角形得自己写一份。
     */
    #mp-injector-root .mpi-tooltip {
      display: block;
      position: absolute;
      top: 36px;
      /* left:28px = 按钮宽 56px 的一半；再 translateX(-32px) 把气泡居中。
         官方气泡实测宽 64px（4 个汉字 48px + padding 16px），
         -32px 正好是 64px 的一半。 */
      left: 28px;
      z-index: 50000;
      width: auto;
      min-width: 48px;
      height: 24px;
      padding: 0 8px;
      /* 官方气泡在按钮下方留 10px 间距（实测 margin: 10px 0 0），
         箭头再往上指回来——看起来是「飘在按钮下面」而不是「贴着」。 */
      margin: 10px 0 0;
      background: rgb(85, 85, 86);
      color: #fff;
      border-radius: 2px;
      font-size: 12px;
      line-height: 24px;
      text-align: center;
      white-space: pre;
      transform: translateX(-32px);
      opacity: 0;
      visibility: hidden;
      pointer-events: none;
      transition: opacity 0.15s ease;
    }

    /* 朝上的箭头（在气泡上方，指向按钮）。 */
    #mp-injector-root .mpi-tooltip::before {
      content: "";
      position: absolute;
      top: -10px;
      left: 32px;
      width: 0;
      height: 0;
      /* 面板里有一条全局的 box-sizing:border-box（对 * 和 *::before 都生效）。
         官方那个箭头的 computed width 是 0px（content-box 量法），
         所以这里显式改回 content-box，量到的值才和官方一致。 */
      box-sizing: content-box;
      border: 5px solid transparent;
      border-bottom-color: rgb(85, 85, 86);
    }

    #mp-injector-root .mpi-toolbar-btn:hover .mpi-tooltip {
      opacity: 1;
      visibility: visible;
    }

    /* 键盘也要看得到这个标签：tooltip 里的「排版注入」原本只有 hover 才出现，
       Tab 到按钮时是一片空白。按钮自己有 aria-label（读屏器拿得到名字），
       但**看得见**键盘焦点的人拿不到——补一条 :focus-visible 触发，
       结构一个字没改（仍是官方那套 font-size:0 + tooltip）。

       必须排在 :hover 规则**之后**：tests/t_import_ui.js 的 findRule 取的是
       「选择器包含 #mp-injector-root .mpi-tooltip 的第一条规则」，这条要是
       排在前面，会把基准规则的底色/字号/top/left 断言顶掉。 */
    #mp-injector-root .mpi-toolbar-btn:focus-visible .mpi-tooltip {
      opacity: 1;
      visibility: visible;
    }

    /* 文字用工具条正文的黑，和「图片 / 视频 / 音频」那排完全一致。 */
    /* 文字只给读屏器和 tooltip 用，视觉上不占位（同官方「导入文档」：
       font-size:0 + 文字藏在 DOM 里）。 */
    #mp-injector-root .mpi-toolbar-label {
      position: absolute;
      width: 1px;
      height: 1px;
      padding: 0;
      margin: -1px;
      overflow: hidden;
      clip: rect(0, 0, 0, 0);
      white-space: nowrap;
      border: 0;
    }

    #mp-injector-root .mpi-toolbar-btn:focus-visible {
      /* 入口按钮的 focus 圈跟微信绿（不是面板内侧那个圈）——它融在微信
         工具条里，混色是其职责。

         outline 用**内缩**（offset -3px）而不是外凸：这个 56×36 的方块和
         微信自带那排按钮紧挨着，外凸 2px 会压到邻居的边上。内缩后圈住在
         方块自己的灰底里，和居中的 24px 图标（左右各留 16px）不相碰。
         原来只有 box-shadow: var(--mpi-wx-ring)——那一档是 2px **20% 透明**
         绿，在微信工具条的浅底上几乎看不见；令牌字值不动（parity 钉死），
         在它之外补一条实线，柔晕仍然留着。 */
      outline: 2px solid var(--mpi-wx-accent);
      outline-offset: -3px;
      box-shadow: var(--mpi-wx-ring);
    }

    /* 展开态：微信的绿，和官方「有内容待处理」的高亮一致。 */
    /* 展开态：图标块用微信绿，文字也跟着变绿——和官方「有内容待处理」
       的高亮一致。绿底只托图标，文字仍在灰底之外。
       注意用 --mpi-wx-accent（微信绿）而**不是** --mpi-accent（面板的
       品牌绿）：入口按钮保持微信官方规格，不随面板主题换值。 */
    #mp-injector-root .mpi-toolbar-btn[aria-expanded="true"] {
      color: var(--mpi-wx-accent);
    }

    /* 兜底：找不到工具条时，按钮排在页面开头。仍不用 fixed 浮窗。 */
    #mp-injector-root[data-mpi-mount="fallback"] {
      display: block;
      margin: 12px auto;
      max-width: 760px;
    }

    /* The host page's own box-sizing, line-height and button resets must
       not leak into the panel, so every box inside restates them. */
    #mp-injector-root *,
    #mp-injector-root *::before,
    #mp-injector-root *::after {
      box-sizing: border-box;
    }

    /* 展开的面板：从工具条按钮下方展开，锚定在按钮上。
       绝对定位是这里唯一合理的定位方式——它必须相对按钮而不是相对页面，
       否则页面一滚动就错位。用 absolute（不是 fixed）是为了让它随页面滚动。 */
    #mp-injector-root .mpi-panel {
      position: absolute;
      top: calc(100% + 6px);
      /* 右对齐：按钮在工具条靠右，浮层若左对齐会横跨工具条、
         盖住「图片/视频」这些按钮。右对齐让浮层落在按钮正下方。 */
      right: 0;
      /* 窄视口钳制：JS 量出超出视口的距离写进这个变量，由 transform 吃掉。
         CSS 没有「相对视口右对齐」这种值，只能这么办。 */
      transform: translateX(var(--mpi-shift-x, 0px));
      z-index: 30;
      width: 360px;
      max-width: calc(100vw - 24px);
      /* weui：白底卡片。**没有**深色主题那层左上 sheen——浅色底上再叠
         渐变只会发灰，实心白 + 一条发丝线边框才是微信后台的面板长相。

         ── 为什么是白底，且不需要深色主题 ──
         微信编辑器（mp.weixin.qq.com）**没有暗色模式**，它的工具条与正文区
         本来就是浅色：docs/DOM_ANALYSIS.md §「① 为什么是导入文档那组」实测
         .media_extra_list / .media_extra_inner 都是**透明**的，只有
         ul.tpl_list 自带一层 rgba(0,0,0,0.03)；我们的入口按钮挂在透明组上
         时合成 rgb(247)，与官方那个 li 逐位一致。所以面板用 --mpi-bg（白）
         落在白/近白的宿主底上是对的，分层靠 1px 发丝线 +一层柔投影，
         不靠「反色」。
         tests/t_weui_tokens.js ③ 同时把上一代深色主题的字值全部钉成
         「不许再出现」（石墨底 / 钴蓝 / 衬线标题栈 / 左上渐变那几族，
         连注释里写一遍都会被 checkNotContains 抓到）——所以
         「对齐微信编辑器」的意思是**保持浅色**，不是给它加一套深色；
         想加深色必须先改那张表，那是规格变更，不是样式微调。 */
      background: var(--mpi-bg);
      display: flex;
      flex-direction: column;
      overflow: hidden;
      /* weui 卡片：1px 分隔线边框 + 8px 圆角 + 一层轻投影（浮在页面上）。 */
      border: 1px solid var(--mpi-line);
      border-radius: var(--mpi-radius-lg);
      box-shadow: 0 4px 16px rgba(0, 0, 0, 0.1);
      /* root 的 font-size 是 0（见上面的说明：留 13px 会把「导入文档」
         那一组的行盒撑到 41.5px）。面板是 absolute 定位，**不继承**
         root 的 font-size，所以基准字号必须在这里显式写出来。
         基准 = 14px（weui 正文字号）。 */
      font-family: var(--mpi-font);
      font-size: 14px;
      line-height: 1.5;
      /* 面板动效统一走面板自己的缓动。 */
      transition: border-color 0.2s var(--mpi-ease);
    }

    /* 收起时面板不显示（按钮仍在工具条里）。 */
    #mp-injector-root[data-open="false"] .mpi-panel {
      display: none;
    }

    /* 内嵌模式下没有浮层那么显眼，内容到达时用 header 一闪来提示。 */
    #mp-injector-root.mpi-flash .mpi-header {
      animation: mpi-flash 1.6s ease-out;
    }

    @keyframes mpi-flash {
      0%, 40% { background: var(--mpi-accent-dim); }
      100% { background: transparent; }
    }

    /* ── 内嵌设置区（取代扩展弹窗）── */
    #mp-injector-root .mpi-settings-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 6px 0;
      font-size: 13px;
    }

    #mp-injector-root .mpi-settings-label {
      color: var(--mpi-ink-2);
    }

    #mp-injector-root .mpi-settings-value {
      color: var(--mpi-ink-3);
      font-variant-numeric: tabular-nums;
      /* 计数用等宽数字（tabular-nums），但**不再**用等宽字体——那是
         深色主题的「元信息」语言，weui 里元信息就是普通无衬线。 */
    }

    #mp-injector-root .mpi-settings-actions {
      display: flex;
      gap: 8px;
    }

    #mp-injector-root .mpi-settings-actions .mpi-btn {
      flex: 0 0 auto;
      padding: 5px 12px;
      font-size: 12px;
      border: 1px solid var(--mpi-line);
    }

    /* ── Header ── */
    #mp-injector-root .mpi-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 10px 10px 10px 14px;
      /* weui：标题栏**透明**——面板自己的白底透出来，
         底部一条 1px 分隔线。没有彩色标题带。 */
      background: transparent;
      color: var(--mpi-ink);
      border-bottom: 1px solid var(--mpi-line);
      user-select: none;
      flex-shrink: 0;
    }

    #mp-injector-root .mpi-title {
      /* weui：无衬线、16px。深色主题那套宋体标题栈已经去掉。 */
      font-family: var(--mpi-font);
      font-size: 16px;
      font-weight: 500;
      white-space: nowrap;
    }

    #mp-injector-root .mpi-title::before {
      content: "";
      display: inline-block;
      width: 6px;
      height: 6px;
      margin-right: 8px;
      vertical-align: 2px;
      border-radius: 50%;
      /* 状态指示器：默认中性（ink-3），有合规问题时变色。
         纯装饰的小圆点没有信息量，不如让它承担「当前内容是否合规」的状态。 */
      background: var(--mpi-ink-3);
      transition: background 0.2s var(--mpi-ease);
    }

    #mp-injector-root.mpi-has-errors .mpi-title::before {
      background: var(--mpi-danger);
      opacity: 1;
    }

    #mp-injector-root.mpi-has-warnings .mpi-title::before {
      background: var(--mpi-warn);
      opacity: 1;
    }

    #mp-injector-root .mpi-header-actions {
      display: flex;
      gap: 4px;
      flex-shrink: 0;
    }

    #mp-injector-root .mpi-header-actions button {
      background: transparent;
      border: none;
      color: var(--mpi-ink-2);
      width: 26px;
      height: 26px;
      border-radius: var(--mpi-radius-sm);
      cursor: pointer;
      font-size: 15px;
      font-family: inherit;
      line-height: 1;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 0;
      transition: background 0.15s var(--mpi-ease), color 0.15s var(--mpi-ease);
    }

    #mp-injector-root .mpi-header-actions button:hover {
      background: var(--mpi-surface);
      color: var(--mpi-ink);
    }

    #mp-injector-root .mpi-header-actions button:active {
      background: var(--mpi-line-strong);
    }

    #mp-injector-root .mpi-header-actions button:focus-visible {
      outline: 2px solid var(--mpi-accent);
      outline-offset: 1px;
    }

    #mp-injector-root .mpi-header-actions svg {
      display: block;
    }

    /* ── Collapsed: header only ──
       The title used to stay full width while the actions wrapped below it,
       so the pill read as a two-line block. Now the header alone sizes the
       pill. */
    #mp-injector-sidebar.collapsed .mpi-body {
      display: none;
    }

    /* 折叠态：收起面板内容区，但工具条按钮与整块面板都保留。 */
    #mp-injector-root .mpi-panel.collapsed .mpi-body {
      display: none;
    }

    #mp-injector-sidebar.collapsed .mpi-header {
      padding: 8px 8px 8px 12px;
    }

    #mp-injector-sidebar.collapsed .mpi-title {
      font-size: 13px;
    }

    /* ── Body ── */
    /* 内嵌模式下面板随页面滚动，所以 body 不再自带滚动容器——
       自己再套一层滚动会让用户在两层滚动条之间来回。 */
    #mp-injector-root .mpi-body {
      padding: 14px;
    }

    #mp-injector-root .mpi-section {
      margin-bottom: 14px;
    }

    #mp-injector-root .mpi-section:last-of-type {
      margin-bottom: 10px;
    }

    #mp-injector-root .mpi-label {
      display: flex;
      align-items: baseline;
      justify-content: space-between;
      gap: 8px;
      font-size: 14px;
      font-weight: 500;
      color: var(--mpi-ink);
      margin-bottom: 6px;
    }

    /* 标签行：左边是 label，右边可以放一个动作按钮（「导入 HTML」）。
       label 自己已经是 flex + space-between，所以放进行里后要把
       margin-bottom 收掉，否则行与输入框之间会多出一截空白。 */
    #mp-injector-root .mpi-label-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      margin-bottom: 6px;
    }

    #mp-injector-root .mpi-label-row .mpi-label {
      margin-bottom: 0;
      flex: 1 1 auto;
      min-width: 0;
    }

    #mp-injector-root .mpi-label-flat {
      display: inline-flex;
      margin-bottom: 0;
    }

    #mp-injector-root .mpi-label-text {
      white-space: nowrap;
    }

    #mp-injector-root .mpi-label-hint {
      font-size: 13px;
      font-weight: 400;
      color: var(--mpi-ink-3);
      white-space: nowrap;
    }

    /* ── Inputs ── */
    #mp-injector-root .mpi-body input.mpi-input {
      width: 100%;
      height: 34px;
      padding: 0 12px;
      border: 1px solid var(--mpi-line);
      /* 圆角 8px（weui 控件档）。 */
      border-radius: var(--mpi-radius);
      font-family: inherit;
      font-size: 14px;
      color: var(--mpi-ink);
      /* weui 输入框：浅灰底 #F7F7F7（不是白底——白底分不出「框」）。 */
      background: var(--mpi-surface);
      transition: border-color 0.15s var(--mpi-ease), box-shadow 0.15s var(--mpi-ease);
      outline: none;
      display: block;
    }

    #mp-injector-root .mpi-body input.mpi-input::placeholder {
      color: var(--mpi-ink-3);
    }

    #mp-injector-root .mpi-body input.mpi-input:hover {
      border-color: var(--mpi-line-strong);
    }

    #mp-injector-root .mpi-body input.mpi-input:focus {
      border-color: var(--mpi-accent);
      box-shadow: var(--mpi-ring);
    }

    #mp-injector-root .mpi-body textarea {
      width: 100%;
      height: 150px;
      min-height: 96px;
      padding: 8px;
      border: 1px solid var(--mpi-line);
      border-radius: var(--mpi-radius);
      /* 这是**代码**输入框（不是元信息），所以留等宽字体；面板里其它
         元信息已经全部改回无衬线。 */
      font-family: var(--mpi-font-mono);
      font-size: 13px;
      line-height: 1.55;
      color: var(--mpi-ink);
      background: var(--mpi-surface);
      resize: vertical;
      outline: none;
      display: block;
      transition: border-color 0.15s var(--mpi-ease), box-shadow 0.15s var(--mpi-ease),
                  background 0.15s var(--mpi-ease);
    }

    #mp-injector-root .mpi-body textarea::placeholder {
      color: var(--mpi-ink-3);
      font-family: var(--mpi-font);
    }

    #mp-injector-root .mpi-body textarea:hover {
      border-color: var(--mpi-line-strong);
    }

    #mp-injector-root .mpi-body textarea:focus {
      border-color: var(--mpi-accent);
      background: var(--mpi-surface);
      box-shadow: var(--mpi-ring);
    }

    /* ── Section header row (images / compliance / progress) ── */
    #mp-injector-root .mpi-image-header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 8px;
      margin-bottom: 8px;
    }

    #mp-injector-root .mpi-image-status {
      font-size: 13px;
      color: var(--mpi-ink-3);
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
    }

    /* ── Image list ── */
    #mp-injector-root .mpi-image-list {
      max-height: 168px;
      overflow-y: auto;
      margin-bottom: 6px;
      display: flex;
      flex-direction: column;
      gap: 4px;
    }

    #mp-injector-root .mpi-image-list:empty {
      margin-bottom: 0;
    }

    /* weui cell：行与行之间一条 1px 分隔线（不铺底色），
       左侧一道状态色条仍保留（一眼分辨已上传/失败/待处理，
       不用读 badge 文字）。 */
    #mp-injector-root .mpi-image-item {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 6px 8px 6px 5px;
      background: transparent;
      border: 1px solid transparent;
      border-bottom: 1px solid var(--mpi-line);
      border-radius: 0;
      font-size: 13px;
      transition: background 0.12s var(--mpi-ease), border-color 0.12s var(--mpi-ease);
    }

    #mp-injector-root .mpi-image-item:hover {
      background: var(--mpi-surface);
    }

    /* A status stripe on the left edge of each row: at a glance the list
       reads as green / red / amber / grey without parsing the badge text.
       matched 用品牌绿（面板里唯一的强调色），其余是语义状态色。 */
    #mp-injector-root .mpi-image-item.mpi-row-matched { box-shadow: inset 3px 0 0 var(--mpi-accent); }
    #mp-injector-root .mpi-image-item.mpi-row-failed { box-shadow: inset 3px 0 0 var(--mpi-danger); background: var(--mpi-danger-dim); }
    #mp-injector-root .mpi-image-item.mpi-row-pending { box-shadow: inset 3px 0 0 var(--mpi-warn); }
    #mp-injector-root .mpi-image-item.mpi-row-missing { box-shadow: inset 3px 0 0 var(--mpi-ink-3); }

    #mp-injector-root .mpi-image-name {
      flex: 1;
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      color: var(--mpi-ink-2);
    }

    /* 行首名字**不用**语义色。原本 failed / pending 上 #FA5151 / #FA9D3B，
       这两个色压在白底上只有 3.27:1 / 2.11:1，13px 的名字读不动；状态语义
       已经由右侧徽标那一重承担（dim 底 + 圆点，见下），名字再上一遍实色
       是重复第二遍，还把可读性搭进去。改成字重层级说话：
         failed → ink（要用户动手，最该被看见）
         pending → ink-2（在办，等结果）
         missing → ink-3（没得可办，弱化）
       matched 原来有一条 color: var(--mpi-ink-2)，与基准规则逐字相同，
       是死声明，删掉。 */
    #mp-injector-root .mpi-image-name.failed { color: var(--mpi-ink); }
    #mp-injector-root .mpi-image-name.pending { color: var(--mpi-ink-2); }
    #mp-injector-root .mpi-image-name.missing { color: var(--mpi-ink-3); }

    /* 徽标文字用 ink：11px 的实色语义字压在各自的 dim 底上约 2:1
       （accent 2.23 / danger 3.27 / warn 1.97），读不动。语义由**底色 +
       圆点**两重承担，文字只负责被读清——这条与 .mpi-warn /
       .mpi-compliance-item / .mpi-image-name 是同一条规则：
       「语义色做图标/色条/圆点，不写正文」。 */
    #mp-injector-root .mpi-badge {
      display: inline-flex;
      align-items: center;
      gap: 3px;
      padding: 1px 7px;
      border-radius: var(--mpi-radius-sm);
      font-size: 11px;
      font-weight: 500;
      line-height: 16px;
      flex-shrink: 0;
      white-space: nowrap;
      color: var(--mpi-ink);
    }

    /* 徽标里的圆点：三个态各给一个颜色线索，即使徽标挨着一个同色的行也
       认得出。圆点是徽标上**唯一**的语义色载体（文字已经是 ink，见上），
       所以颜色走各自那一档实色，不用 dim。 */
    #mp-injector-root .mpi-badge::before {
      content: "";
      width: 5px;
      height: 5px;
      border-radius: 50%;
      background: currentColor;
      flex-shrink: 0;
    }

    /* matched = 品牌绿（唯一强调色）；failed / pending = 语义色。底色统一用
       dim 变体（10% 不透明度）。 */
    #mp-injector-root .mpi-badge-matched { background: var(--mpi-accent-dim); }
    #mp-injector-root .mpi-badge-matched::before { background: var(--mpi-accent); }
    #mp-injector-root .mpi-badge-failed { background: var(--mpi-danger-dim); }
    #mp-injector-root .mpi-badge-failed::before { background: var(--mpi-danger); }
    #mp-injector-root .mpi-badge-pending { background: var(--mpi-warn-dim); }
    #mp-injector-root .mpi-badge-pending::before { background: var(--mpi-warn); }

    /* 「上传中」徽标 + 转圈：这两个 class 在 content.js:3999-4001 被创建，
       但样式表里**一条规则都没有**——于是底色透明（前三个态都有 dim 底）、
       里头的 .mpi-spinner 没有尺寸也没有动画，等于一个白底黑字的「上传中」
       贴在行尾，和前三个态不像一家人，而它恰恰是唯一表示"正在办"的态。
       底色用 warn-dim（= pending 的"在办"色，行首色条也是那一档），
       文字仍走 .mpi-badge 的 ink。 */
    #mp-injector-root .mpi-badge-uploading { background: var(--mpi-warn-dim); }

    /* 上传中不画圆点：转圈本身就是"在动"的指示，再叠一个静态圆点是两套
       语言说同一件事。 */
    #mp-injector-root .mpi-badge-uploading::before { display: none; }

    /* 转圈：8px 圆环，缺一口，currentColor 由上面那条指到 warn。
       reduced-motion 的全局降级在样式表尾部（animation-duration 归零），
       这里不必再写一遍 @media。 */
    #mp-injector-root .mpi-spinner {
      width: 8px;
      height: 8px;
      flex-shrink: 0;
      border-radius: 50%;
      border: 1.5px solid currentColor;
      border-top-color: transparent;
      color: var(--mpi-warn);
      animation: mpi-spin 0.8s linear infinite;
    }

    @keyframes mpi-spin {
      to { transform: rotate(360deg); }
    }

    #mp-injector-root .mpi-thumb {
      width: 28px;
      height: 28px;
      flex-shrink: 0;
      border-radius: var(--mpi-radius-sm);
      object-fit: cover;
      background: var(--mpi-surface-2);
      border: 1px solid var(--mpi-line);
    }

    #mp-injector-root .mpi-retry-btn {
      flex-shrink: 0;
      display: flex;
      align-items: center;
      justify-content: center;
      width: 22px;
      height: 22px;
      padding: 0;
      border: none;
      border-radius: var(--mpi-radius-sm);
      background: transparent;
      color: var(--mpi-ink-3);
      cursor: pointer;
      transition: background 0.12s var(--mpi-ease), color 0.12s var(--mpi-ease);
    }

    #mp-injector-root .mpi-retry-btn:hover { background: var(--mpi-surface); color: var(--mpi-accent); box-shadow: 0 0 0 1px var(--mpi-line); }
    #mp-injector-root .mpi-retry-btn:active { background: var(--mpi-line-strong); }
    #mp-injector-root .mpi-retry-btn:focus-visible { outline: 2px solid var(--mpi-accent); outline-offset: 1px; }
    #mp-injector-root .mpi-retry-btn svg { display: block; }

    /* ── Empty state ──
       与 popup 的拖放区（plugin/popup/popup.html .mpi-drop-zone）是同一类
       「这儿没东西」：虚线边 + 浅灰底 + 8px 圆角 + 居中。两处都用
       flex 列 + gap 排文字，不靠各自的 margin-top 微调。 */
    #mp-injector-root .mpi-empty {
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      /* gap 4px = 面板里其它纵向堆叠的档（.mpi-image-list /
         .mpi-compliance-list / .mpi-header-actions 都是 4px）。
         原来是 2px，且图标另带一个 margin-bottom:4px——同一个"间距"
         在两处各写一遍，还差一倍。 */
      gap: 4px;
      padding: 18px 8px 16px;
      /* 空态：一条虚线分隔线 + 浅灰底（weui 的空态块）。
         虚线是刻意的（"可以往这儿放"），与其它盒子的 1px 实线区分开。 */
      border: 1px dashed var(--mpi-line-strong);
      border-radius: var(--mpi-radius);
      background: var(--mpi-surface);
      text-align: center;
      margin-bottom: 14px;
    }

    #mp-injector-root .mpi-empty-icon {
      color: var(--mpi-ink-3);
      line-height: 0;
    }

    #mp-injector-root .mpi-empty-text {
      font-size: 13px;
      font-weight: 500;
      color: var(--mpi-ink-2);
    }

    #mp-injector-root .mpi-empty-hint {
      font-size: 12px;
      color: var(--mpi-ink-3);
    }

    /* ── Buttons ── */
    #mp-injector-root .mpi-actions {
      display: flex;
      gap: 8px;
      padding-top: 12px;
      margin-top: 2px;
      border-top: 1px solid var(--mpi-line);
    }

    #mp-injector-root .mpi-btn {
      flex: 1;
      min-width: 0;
      padding: 8px 12px;
      border: 1px solid transparent;
      border-radius: var(--mpi-radius);
      cursor: pointer;
      font-family: inherit;
      font-size: 14px;
      /* 常规字重（400），不是中等字重。 */
      font-weight: 400;
      line-height: 1.2;
      transition: background 0.15s var(--mpi-ease), color 0.15s var(--mpi-ease),
                  border-color 0.15s var(--mpi-ease), box-shadow 0.15s var(--mpi-ease),
                  transform 0.08s var(--mpi-ease);
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 6px;
      /* display:flex 会把按钮里的纯文本变成一个匿名 flex item，
         窄容器下它会被压到 0 宽并换行，两个字挤成一竖列，
         两个按钮看起来像贴在一起（真机截图抓到过）。
         这里禁掉换行、给文本节点兜底不收缩，并保证有最小可点面积。 */
      white-space: nowrap;
      box-sizing: border-box;
      min-height: 36px;
      color: var(--mpi-ink);
      /* weui 默认按钮：浅灰底 + 一条分隔线边框。 */
      background: var(--mpi-surface);
      border-color: var(--mpi-line);
    }

    #mp-injector-root .mpi-btn > span,
    #mp-injector-root .mpi-btn > svg {
      flex: 0 0 auto;
    }

    #mp-injector-root .mpi-btn-icon,
    #mp-injector-root .mpi-btn > svg {
      display: inline-flex;
      align-items: center;
      line-height: 0;
    }

    #mp-injector-root .mpi-btn-label {
      flex: 0 1 auto;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    /* focus 圈与面板里其它控件（.mpi-header-actions button /
       .mpi-retry-btn，见上）同一套写法：2px 实线 + 1px 外偏移。
       原来只有 box-shadow: var(--mpi-ring)——那一档是 2px **20% 透明**绿，
       在 --mpi-surface（#F7F7F7）上几乎看不见，而 .mpi-btn 恰好是面板里
       最重要的控件组（「注入到正文」在里头）。令牌字值不动（parity 钉死），
       在它之外补一条实线。 */
    #mp-injector-root .mpi-btn:focus-visible {
      outline: 2px solid var(--mpi-accent);
      outline-offset: 1px;
      box-shadow: var(--mpi-ring);
    }

    /* 紧凑按钮：放在标签行里的小动作按钮（「导入 HTML」）。
       .mpi-btn 默认 flex:1 会撑满一行，标签行里不能那样——它要贴着右边、
       宽度按内容来。 */
    #mp-injector-root .mpi-btn-compact {
      flex: 0 0 auto;
      padding: 4px 8px;
      min-height: 0;
      font-size: 13px;
      font-weight: 500;
      gap: 4px;
      border-radius: var(--mpi-radius-sm);
    }

    #mp-injector-root .mpi-btn-compact svg {
      width: 13px;
      height: 13px;
    }

    #mp-injector-root .mpi-btn:active:not(:disabled) {
      transform: translateY(1px);
    }

    #mp-injector-root .mpi-btn:disabled {
      opacity: 0.45;
      cursor: not-allowed;
    }

    /* Primary: the only saturated fill in the body, so the eye lands on the
       one action that matters.
       weui：品牌绿实心 + 白字（--mpi-on-accent）。 */
    #mp-injector-root .mpi-btn-primary {
      background: var(--mpi-accent);
      border-color: var(--mpi-accent);
      color: var(--mpi-on-accent);
      box-shadow: none;
    }

    #mp-injector-root .mpi-btn-primary:hover:not(:disabled) {
      background: var(--mpi-accent-soft);
      border-color: var(--mpi-accent-soft);
      box-shadow: none;
    }

    #mp-injector-root .mpi-btn-primary:active:not(:disabled) {
      background: var(--mpi-accent);
      border-color: var(--mpi-accent);
      box-shadow: none;
    }

    #mp-injector-root .mpi-btn-primary:disabled {
      /* 禁用态 = dim 底 + 三级字色（不再是「浅绿块」）。 */
      background: var(--mpi-accent-dim);
      border-color: transparent;
      color: var(--mpi-ink-3);
      box-shadow: none;
      opacity: 1;
    }

    #mp-injector-root .mpi-btn-large {
      padding: 0 14px;
      font-size: 15px;
      /* 常规字重，不是加粗。 */
      font-weight: 400;
      min-height: 36px;
      flex: 1;
    }

    /* Narrow but legible secondary: icon + label, no fill. */
    #mp-injector-root .mpi-btn-ghost {
      flex: 0 0 auto;
      background: transparent;
      color: var(--mpi-ink-2);
      border-color: var(--mpi-line);
    }

    #mp-injector-root .mpi-btn-ghost:hover:not(:disabled) {
      background: var(--mpi-surface);
      color: var(--mpi-ink);
      border-color: var(--mpi-ink-3);
    }

    #mp-injector-root .mpi-btn-icononly {
      padding: 9px 12px;
      gap: 4px;
    }

    #mp-injector-root .mpi-btn-icononly svg {
      color: var(--mpi-ink-3);
    }

    #mp-injector-root .mpi-btn-icononly:hover:not(:disabled) svg {
      color: var(--mpi-danger);
    }

    /* Soft: tonal fill for a real action that is still below the primary */
    #mp-injector-root .mpi-btn-soft {
      background: var(--mpi-accent-dim);
      color: var(--mpi-accent);
      border-color: transparent;
      font-weight: 500;
    }

    #mp-injector-root .mpi-btn-soft:hover:not(:disabled) {
      background: var(--mpi-accent-dim);
      border-color: var(--mpi-accent);
      color: var(--mpi-accent);
    }

    /* 中性按钮：次要动作（「导入 HTML」）。用「面」色 + 分隔线边框。 */
    #mp-injector-root .mpi-btn-quiet {
      background: var(--mpi-surface);
      color: var(--mpi-ink-2);
      border-color: var(--mpi-line);
    }

    #mp-injector-root .mpi-btn-quiet:hover:not(:disabled) {
      background: var(--mpi-line);
      color: var(--mpi-ink);
    }

    #mp-injector-root .mpi-image-actions {
      display: flex;
      gap: 6px;
      margin-top: 6px;
    }

    #mp-injector-root .mpi-image-actions .mpi-btn {
      font-size: 13px;
      padding: 6px 10px;
      min-height: 30px;
      gap: 5px;
    }

    /* ── Progress ── */
    #mp-injector-root .mpi-progress-section {
      padding: 2px 0 6px;
    }

    #mp-injector-root .mpi-progress-bar {
      height: 4px;
      /* 轨道 = weui 分隔线色（浅灰），不铺白底。 */
      background: var(--mpi-line);
      border-radius: 2px;
      overflow: hidden;
      position: relative;
    }

    #mp-injector-root .mpi-progress-fill {
      height: 100%;
      /* 进度条是状态而非强调：品牌绿同色系渐变。 */
      background: linear-gradient(90deg, var(--mpi-accent), var(--mpi-accent-soft));
      border-radius: 2px;
      transition: width 0.3s var(--mpi-ease);
      width: 0%;
      position: relative;
      overflow: hidden;
    }

    /* Indeterminate sweep: a 0%→0% progress (e.g. "正在读取图片…") would
       otherwise look frozen, so a highlight keeps travelling across it. */
    #mp-injector-root .mpi-progress-fill::after {
      content: "";
      position: absolute;
      inset: 0;
      background: linear-gradient(90deg, transparent, rgba(255, 255, 255, 0.55), transparent);
      transform: translateX(-100%);
      animation: mpi-sweep 1.2s ease-in-out infinite;
    }

    @keyframes mpi-sweep {
      to { transform: translateX(100%); }
    }

    #mp-injector-root .mpi-progress-text {
      text-align: left;
      font-size: 12px;
      color: var(--mpi-ink-2);
      margin: 6px 0 0;
    }

    /* ── Warning banner ──
       琥珀语义色（weui ORANGE）。

       盒子的统一规则（与 .mpi-compliance-item / .mpi-panel / .mpi-draft-card /
       .mpi-input / .mpi-thumb 一致）：**发丝线一律用 --mpi-line**，语义色只
       出现在左侧色条与图标上。原来这里写的是
       border: 1px solid var(--mpi-warn-dim)
       ——10% 透明的琥珀压在同样 10% 透明的琥珀底上等于没有，却让"盒子的边"
       在三处用了三种写法。

       正文用 --mpi-ink 而不是 --mpi-warn：#FA9D3B 压在 warn-dim 底上对比度
       约 1.97:1，12px 读不动。颜色交给左侧 3px 实色条和 「!」。 */
    #mp-injector-root .mpi-warn {
      margin-top: 10px;
      padding: 8px 10px 8px 22px;
      position: relative;
      background: var(--mpi-warn-dim);
      border: 1px solid var(--mpi-line);
      border-left: 3px solid var(--mpi-warn);
      border-radius: var(--mpi-radius-sm);
      color: var(--mpi-ink);
      font-size: 12px;
      line-height: 1.6;
      white-space: pre-wrap;
    }

    #mp-injector-root .mpi-warn::before {
      content: "!";
      position: absolute;
      left: 9px;
      top: 7px;
      font-weight: 700;
      /* 正文改成 ink 之后，「!」要显式拿回语义色，否则整条都是黑的。 */
      color: var(--mpi-warn);
    }

    /* ── Compliance ── */
    #mp-injector-root .mpi-compliance-summary {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      font-size: 12px;
      font-weight: 500;
      padding: 1px 8px;
      border-radius: var(--mpi-radius-sm);
      line-height: 17px;
    }

    /* ok = 品牌绿（唯一强调色）；bad / warn = 语义色。底色统一 dim 变体。 */
    #mp-injector-root .mpi-compliance-summary.mpi-ok { background: var(--mpi-accent-dim); color: var(--mpi-accent); }
    #mp-injector-root .mpi-compliance-summary.mpi-bad { background: var(--mpi-danger-dim); color: var(--mpi-danger); }
    #mp-injector-root .mpi-compliance-summary.mpi-warn { background: var(--mpi-warn-dim); color: var(--mpi-warn); }

    #mp-injector-root .mpi-compliance-list {
      display: flex;
      flex-direction: column;
      gap: 4px;
      margin: 0 0 6px;
    }

    #mp-injector-root .mpi-compliance-list:empty {
      display: none;
    }

    #mp-injector-root .mpi-compliance-item {
      display: flex;
      align-items: flex-start;
      gap: 6px;
      padding: 6px 8px;
      border-radius: var(--mpi-radius-sm);
      font-size: 13px;
      line-height: 1.5;
      word-break: break-word;
      /* 正文一律 ink：语义色压在各自的 dim 底上只有 danger 3.27:1 /
         warn 1.97:1，13px 读不动。颜色由图标承担（见下面两条）。 */
      color: var(--mpi-ink);
    }

    #mp-injector-root .mpi-compliance-item svg {
      flex: 0 0 auto;
      margin-top: 2px;
    }

    #mp-injector-root .mpi-compliance-errors .mpi-compliance-item {
      background: var(--mpi-danger-dim);
    }

    /* 图标（.mpi-compliance-icon 里的那个 svg）拿语义色——渲染处在
       content.js:4057 附近，class 是 mpi-compliance-icon，样式表里原先
       没有它的规则，颜色全靠从条目继承；现在显式给。 */
    #mp-injector-root .mpi-compliance-errors .mpi-compliance-item svg {
      color: var(--mpi-danger);
    }

    #mp-injector-root .mpi-compliance-warnings .mpi-compliance-item {
      background: var(--mpi-warn-dim);
    }

    #mp-injector-root .mpi-compliance-warnings .mpi-compliance-item svg {
      color: var(--mpi-warn);
    }

    #mp-injector-root .mpi-compliance-text {
      flex: 1;
      min-width: 0;
    }

    /* ── Draft 预览卡（Task 6）──
       Agent 推来的稿件在侧边栏里的一张卡：封面缩略 + 标题 + 标签 + 图片计数
       + notes + 「一键填入」。结构可测（#mpi-draft-card / data-mpi-draft-*
       / #mpi-draft-fill）。按 weui 令牌画：浅灰底 + 分隔线边框 + 8px 圆角；
       填入成功态 = 品牌绿边 + dim 底（唯一强调色）。 */
    #mp-injector-root .mpi-draft-card {
      border: 1px solid var(--mpi-line);
      border-radius: var(--mpi-radius);
      background: var(--mpi-surface);
      padding: 10px 12px;
      margin-bottom: 14px;
    }

    #mp-injector-root .mpi-draft-card[data-mpi-draft-state="filled"] {
      border-color: var(--mpi-accent);
      background: var(--mpi-accent-dim);
    }

    #mp-injector-root .mpi-draft-card[data-mpi-draft-state="failed"] {
      border-color: var(--mpi-danger);
    }

    #mp-injector-root .mpi-draft-card[data-mpi-draft-state="filling"] {
      border-color: var(--mpi-accent);
      opacity: 0.75;
    }

    #mp-injector-root .mpi-draft-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      margin-bottom: 8px;
    }

    #mp-injector-root .mpi-draft-status {
      font-size: 12px;
      font-weight: 500;
      color: var(--mpi-ink-3);
      white-space: nowrap;
    }

    #mp-injector-root .mpi-draft-card[data-mpi-draft-state="filled"] .mpi-draft-status {
      color: var(--mpi-accent);
    }

    #mp-injector-root .mpi-draft-cover {
      margin-bottom: 8px;
    }

    #mp-injector-root .mpi-draft-cover img {
      display: block;
      max-width: 100%;
      max-height: 120px;
      border-radius: var(--mpi-radius-sm);
      border: 1px solid var(--mpi-line);
    }

    #mp-injector-root .mpi-draft-title {
      /* 稿件标题：无衬线、15px（深色主题那套衬线标题已经去掉）。 */
      font-family: var(--mpi-font);
      font-size: 15px;
      font-weight: 500;
      color: var(--mpi-ink);
      line-height: 1.5;
      word-break: break-word;
      margin-bottom: 6px;
    }

    #mp-injector-root .mpi-draft-meta {
      display: flex;
      flex-wrap: wrap;
      gap: 4px 10px;
      font-size: 12px;
      color: var(--mpi-ink-2);
      line-height: 1.6;
      margin-bottom: 6px;
      /* 元信息用**普通无衬线**——等宽是深色主题的语言，weui 里没有。 */
    }

    #mp-injector-root .mpi-draft-notes {
      /* 正文用 ink-2 而不是 --mpi-warn：琥珀实色压在 --mpi-surface 上约
         2:1，12px 的提示读不动。卡片本身已有
         [data-mpi-draft-state="failed"] 的危险色边框说"这篇有问题"。 */
      font-size: 12px;
      color: var(--mpi-ink-2);
      line-height: 1.6;
      white-space: pre-line;
      word-break: break-word;
    }

    #mp-injector-root .mpi-draft-notes:empty {
      display: none;
    }

    #mp-injector-root .mpi-draft-actions {
      margin-top: 10px;
    }

    #mp-injector-root .mpi-draft-fill {
      width: 100%;
    }

    /* ── Toast ──
       Anchored to the root's box rather than the viewport: a fixed toast would
       land on the WeChat editor's own bottom toolbar. The left edge tracks the
       panel width (min(360px, …)) so a centred toast cannot overflow a narrow
       viewport; right:0 is inert at width <= 360px. */
    /* toast：内嵌模式下用 sticky 贴在面板底部——跟着页面滚动时始终可见，
       又不会像 fixed 那样压住微信自己的底栏。 */
    #mp-injector-root .mpi-toast {
      /* 面板浮层是 absolute 定位，toast 必须同为 absolute 才能贴住面板底部。
         sticky 在这里无效（父级不是滚动容器）。 */
      position: absolute;
      bottom: 10px;
      left: 0;
      right: 0;
      /* z-index 只在这里出现一次：原来同一规则里先写 z-index: 2 又在末尾
         写 z-index: 3，前面那条是死的（同规则后者覆盖前者），删掉。 */
      z-index: 3;
      width: max-content;
      max-width: 100%;
      margin: 0 auto;
      padding: 8px 14px 8px 12px;
      border-radius: var(--mpi-radius);
      font-size: 13px;
      font-weight: 500;
      line-height: 1.5;
      /* weui toast：版面上唯一「反色」的浮条——近黑底 + 白字，
         错误态用 danger 底 + 白字。 */
      color: var(--mpi-bg);
      text-align: center;
      box-shadow: 0 6px 18px rgba(0, 0, 0, 0.2);
      opacity: 0;
      transform: translateY(8px);
      transition: opacity 0.2s var(--mpi-ease), transform 0.2s var(--mpi-ease);
      pointer-events: none;
      z-index: 3;
    }

    #mp-injector-root .mpi-toast.show {
      opacity: 1;
      transform: translateY(0);
    }

    #mp-injector-root .mpi-toast.success { background: var(--mpi-ink); }
    #mp-injector-root .mpi-toast.error { background: var(--mpi-danger); }

    @media (prefers-reduced-motion: reduce) {
      #mp-injector-root *,
      #mp-injector-root *::before,
      #mp-injector-root *::after {
        animation-duration: 0.01ms !important;
        transition-duration: 0.01ms !important;
      }
    }

    /* Scrollbars are styled only inside our own subtree. */
    #mp-injector-root .mpi-panel ::-webkit-scrollbar { width: 4px; }
    #mp-injector-root .mpi-panel ::-webkit-scrollbar-thumb { background: var(--mpi-line-strong); border-radius: 2px; }
  `;

  document.head.appendChild(style);

  if (toolbar) {
    // 插到这一组的末尾：排版注入属于「写入类」操作，位置靠右更顺手，
    // 也不会挤在「图片/视频」这类插入按钮前面。
    //
    // **用 insertBefore 而不是 appendChild**：`.media_extra_inner` 里官方那个
    // `li` 后面带一个**空白文本节点**（HTML 缩进产生的换行+空格）。
    // appendChild 会把 root 放在那个空白节点**之后**，于是「官方按钮右边缘
    // → root 左边缘」= 我们的 margin + 空白字符宽度（约 4px）——
    // 间距就变成了一个说不清道不明的数（实测 42.19px 图标间距）。
    //
    // 用 insertBefore(官方 li 的 nextSibling) 把 root 插到**空白节点之前**，
    // 空白节点就跑到 root 后面去了，间距只剩我们显式给的 margin，精确可控。
    const anchor = toolbar === extraInner
      ? (extraInner.querySelector('.media_extra_item.import_file') || extraInner.firstElementChild)
      : null;
    if (anchor && anchor.nextSibling) {
      toolbar.insertBefore(root, anchor.nextSibling);
    } else {
      toolbar.appendChild(root);
    }
    // 挂到 ul（真实现）时，root 是 div 而不是 li：浏览器会把它当成
    // 列表项渲染出项目符号。去掉 list-style，它就是个普通的行内条目。
    if (toolbar.tagName === 'UL') root.style.listStyle = 'none';
    // 挂到「导入文档」那一组时，与官方按钮之间留一点间距。
    //
    // 官方那个 li（`li.media_extra_item.import_file`）自己**没有** margin，
    // 整组的留白来自 `ul.media_extra_list` 的 `margin-right:15px`——那是
    // 组与右边内容的距离，不是按钮之间的距离。两个 inline-block 挨在一起
    // 只有 2px 的空白字符间隔，视觉上会贴住。所以这里显式给 root 加左边距。
    //
    // **间距为什么按「组间距」算（2026-10-25 按真实后台实测重新校准）**：
    //
    // 微信自己的工具条节奏（真实后台实测）：
    //   · 同一组内的项之间：**5px**（图片 380 → 视频 437 → 音频 493）
    //   · 组与组之间：**25px**（音频组结束 545 → 视频号组开始 570）
    //   · 工具条主区 → 右侧「导入文档」组：**10px**（1029 → 1039）
    //
    // 我们和官方「导入文档」是**两个不同的组**（官方那一组只有它自己一个
    // 按钮），所以按微信的「组间距」节奏走，而不是「项间距」的 5px。
    //
    // 之前用 12px 的问题：两个 56px 的**同色**灰底方块之间只隔 12px，
    // 视觉上会连成一块（用户反馈「合并到一个组了，中间没有间隔」）。
    //
    // 代价是这一组的宽度：官方 56 + 我们 56 + 间距 25 = 137px。
    // 真实后台 `ul.media_extra_list` 实测只有 126px（shrink-to-fit）——
    // **装不下 25px**，会被挤到第二行。所以间距必须跟着可用宽度走。
    if (toolbar === extraInner) {
      // **必须是 inline-block**。`.media_extra_inner` 是 block 容器，里面只有
      // 官方那个 inline-block 的 `li`。我们这个 root 是 div，默认 block——
      // 在 block 容器里会**另起一行**，把容器撑成两行（36 → 72px），
      // 把整个工具条顶高、把下面的内容挤开。
      //
      // 官方那个 li 靠 `vertical-align: top` 对齐行盒，我们同样用 top。
      root.style.display = 'inline-block';
      root.style.verticalAlign = 'top';
      root.setAttribute('data-mpi-mount', 'extra');

      // 「导入文档」那一组的宽度是**内容撑出来的**（shrink-to-fit），
      // 真实后台实测 `ul.media_extra_list` 宽 126px（= 官方 56 + 间距 12 +
      // 我们 56 + 2px 空白字符）。它会跟着内容长，所以加间距本身是可行的
      // ——但要确认**不会把右边那一组（「HelioPause」账号区）挤走**。
      //
      // **间距按微信自己的「图标 → 图标」节奏算**（2026-10-25 二次校准）。
      //
      // 第一次用 25px（照抄「组间距」）的问题：那是**方块边缘**之间的距离，
      // 但用户看到的是**图标**之间的距离——官方那个 li 的图标居中在 56px
      // 方块里，两侧各留 16px，所以 25px 的方块间距 = 57px 的图标间距，
      // 视觉上明显比微信自己的节奏松（用户反馈「间距更大了」）。
      //
      // 微信真实的节奏（真实后台实测，2026-10-25）：
      //   · 「⋯」图标右边缘 1017 → 「导入文档」图标左边缘 1055 = **38px**
      //   · 「超链接」图标 → 「小程序」图标 = 24px
      //   · 各项的 li 都是 `padding: 12px`，所以 24px 是「项」之间的节奏
      //
      // 我们要对齐的是**紧邻的官方按钮**（「导入文档」）那一条：38px。
      // 换算成 margin：官方图标右边缘 = li.left + 40，我们要图标左边缘
      // = 官方图标右边缘 + 38 = li.left + 78，而我们的图标左边缘 =
      // btn.left + 16 → btn.left = li.left + 62 → margin = 62 - 56 = **6px**。
      //
      // 换行的判据：容器高度变成两行（> 50px）。掉到第二行会把整个工具条
      // 撑高、把下面的内容挤开，比挂在次选位置糟得多。
      const innerRect = extraInner.getBoundingClientRect();
      const firstChild = extraInner.firstElementChild;
      const officialRect = firstChild && firstChild.getBoundingClientRect();
      const officialRight = officialRect ? officialRect.right : 0;

      // 右边最近的一个「组」：在 .media_header_account 里，我们这一组
      // （ul.media_extra_list）后面的兄弟节点。
      const account = extraInner.closest && extraInner.closest('.media_header_account');
      let freeSpace = Infinity;
      if (account) {
        for (const sib of account.children) {
          if (sib.contains && sib.contains(extraInner)) continue;
          const sr = sib.getBoundingClientRect();
          if (sr.width > 0 && sr.left >= officialRight) {
            freeSpace = Math.min(freeSpace, sr.left - officialRight);
          }
        }
      }
      // 我们自己的按钮占 56px + 2px 空白字符，剩下的才是留给「间距」的。
      const roomForGap = (freeSpace === Infinity ? 999 : freeSpace) - 56 - 2;
      const gap = roomForGap >= 6 ? '6px' : (roomForGap >= 2 ? '2px' : '0px');
      root.style.marginLeft = gap;
      root.setAttribute('data-mpi-gap', gap);

      if (innerRect.height > 50) {
        const fallback = toolbarRowCandidates.find(function (el) {
          return el && el !== extraInner;
        });
        if (fallback) {
          extraInner.removeChild(root);
          root.style.display = '';
          root.style.verticalAlign = '';
          root.style.marginLeft = '';
          root.removeAttribute('data-mpi-gap');
          fallback.appendChild(root);
          if (fallback.tagName === 'UL') root.style.listStyle = 'none';
          root.setAttribute('data-mpi-mount', 'toolbar');
        }
      }
    } else {
      root.setAttribute('data-mpi-mount', 'toolbar');
    }
  } else {
    const all = Array.from(document.querySelectorAll('.appmsg_edit_item'));
    const bodyCard = all.find(function (el) {
      return el.querySelector('.rich_media_content') || el.querySelector('.toolbar');
    });
    const host = bodyCard || document.querySelector('.editor-v-root')
      || document.querySelector('.rich_media_content')?.parentElement;
    if (host) {
      host.insertBefore(root, host.firstChild);
      root.setAttribute('data-mpi-mount', 'inline');
    } else {
      document.body.appendChild(root);
      root.setAttribute('data-mpi-mount', 'fallback');
    }
  }
  root.setAttribute('data-open', 'true');

  // ── 把入口挂回去：微信重渲染会把 root 整个摘掉 ────────────────
  //
  // 真机实测（2026-11-18，ego lite 0.6.3.14，公众号后台）：
  //   注入成功 → maybeSaveDraft 点「保存为草稿」→ 工具条整块重渲染，
  //   `.media_extra_inner` 被重建，#mp-injector-root 连同 #mpi-toggle-btn
  //   一起从文档里消失（root:false，.media_extra_inner 的 children 2 → 1）。
  //   URL 随后才跳到 `appmsg_edit&reprint_confirm=0`——**入口比重定向还先消失**，
  //   所以这不是「页面跳转了、content script 会重跑」能解释的现象：
  //   脚本根本没有第二次执行的机会。
  //
  // A/B 对照：同一篇文章、同一条注入链路，只有 saveDraft 不同——
  //   · saveDraft:true  → root 在 4.5s / 6.0s / 7.0s / 7.5s 四次里先后消失，
  //     URL 每次都跳；
  //   · saveDraft:false → 15s 内 root 与入口按钮一直在，URL 从不跳。
  //
  // 用户看到的后果：「导入完之后右上角的入口消失了」，而面板里 8 张图全停在
  // 「待上传」，连重试按钮都点不到。
  //
  // 为什么用 MutationObserver 而不是定时器：重渲染是**事件驱动**的（存草稿 /
  // 路由切换 / 微信自己的状态更新），不是匀速发生的。观察父链的 childList 只在
  // 这一刻醒一次，平时零开销；定时器则要在整个编辑器会话里反复扫 DOM。
  //
  // 挂回去的是**同一个 root 节点**，不重建 PANEL_HTML：标题、正文、图片上传
  // 状态、展开/折叠态全在这棵子树里，重建等于把用户刚传完的图打回「待上传」。
  // 上面 3716 行那段注释（面板元素一律从 root 内部找）说的就是 root 会被摘掉
  // 这件事——那里让渲染层别崩，这里让入口回来。
  (function keepRootMounted() {
    if (typeof MutationObserver !== 'function') return;
    let parent = root.parentElement;
    if (!parent) return;

    const remount = function () {
      // root 还在文档里：什么都不做（这条判断也是防自激——append 自己也会
      // 触发 childList，没有它就会无限循环）。
      if (root.parentElement && root.parentElement.isConnected) return;
      // 重新找一届挂载点：当前文档里**真实存在**的工具条容器优先，启动时那个
      // 父容器只是兜底（它可能已经被微信换掉了）。
      //
      // 不能顺着「原来的父容器」往上找祖先：容器一旦被摘掉，它的 parentElement
      // 就是 null，那条路一步都走不通（2026-11-18 单测里实测踩到）。
      const host = document.querySelector('.media_extra_inner')
        || document.querySelector('ul.media_extra_list > div')
        || document.querySelector('ul.media_extra_list')
        || document.querySelector('.media_list_box_inner ul')
        || document.querySelector('.media_list_box ul')
        || (parent.isConnected ? parent : null)
        || document.body
        || document.documentElement;
      if (!host || host === root.parentElement) return;
      // 插到官方「导入文档」li 后面的空白文本节点**之前**：间距才是可控的
      // 那个数（mountToolbar 里同一套理由，appendChild 会多出一个空白字符宽）。
      const official = host.querySelector
        ? host.querySelector('.media_extra_item.import_file') : null;
      try {
        if (official && official.nextSibling) host.insertBefore(root, official.nextSibling);
        else host.appendChild(root);
      } catch (e) { /* 容器又被换掉了：下一次 mutation 再试 */ }
    };

    const obs = new MutationObserver(remount);
    // 从父容器一路观察到文档根：重渲染可能发生在任意一层（实测是
    // `.media_extra_inner` 被重建，但微信改版会换层），只观察一层的话，
    // 上面的 remount 永远不被触发。都是 childList 不带 subtree——
    // 每条链上一次直接的子节点增删才醒，不扫整棵文档。
    let node = parent;
    for (let depth = 0; node && depth < 12; depth++) {
      try { obs.observe(node, { childList: true }); } catch (e) { break; }
      node = node.parentElement;
    }
  })();


  // ── State ──
  // render(state) is the only place that touches UI DOM. Everything the panel
  // shows is derived from this shape, so a stray imperative mutation can no
  // longer leave a label and its underlying state disagreeing.
  let rawHtml = '';
  let processedHtml = '';
  let classified = null;
  let uploadedUrlMap = new Map();
  let uploadedFailed = new Set();
  let injected = false;
  // 注入是否正在跑。injectHTML 是异步的（probe → MAIN-world describe →
  // component setContent → ProseMirror dispatch → JSAPI invoke → execCommand
  // 回退），可能跑好几秒；这段窗口里按钮必须锁死，否则会注入两遍。
  let injecting = false;
  let svgWarnings = [];
  let compliance = { errors: [], warnings: [] };
  let uiSettingsOpen = false; // 内嵌设置区是否展开
  let uiOpen = true;         // 工具条按钮点开的浮层是否展开
  let cacheCount = 0;         // 已缓存的图片数（设置区展示）
  let progress = { visible: false, text: '', pct: 0 };
  const toastState = { msg: '', type: 'success', visible: false };
  let toastTimer = null;

  // ── DOM refs ──
  const $ = id => document.getElementById(id);

  // 面板元素一律从 **root 内部**找，不要用 document.getElementById。
  //
  // 为什么（2026-11-08 16:56 的真机崩溃）：
  // 微信后台是 SPA，编辑器区域重渲染时会把**我们的 root 整个从文档里摘掉**
  // （root 是工具条的子节点）。root 脱离文档后：
  //   · root.querySelector(...) 照样能找到面板（DOM 子树跟着 root 走）
  //   · document.getElementById('mp-injector-sidebar') 返回 **null**
  // 而旧代码在 getRenderState() 里无条件读 `$('mp-injector-sidebar').classList`
  // ——于是整个注入流程在**第一步**就以
  // "Cannot read properties of null (reading 'classList')" 崩掉，
  // 真正的写入路径根本没机会跑（面板渲染是装饰步骤，不该有能力一票否决注入）。
  //
  // 找不到时**记下选择器名**，随回执报出去——静默失败是最难查的一种。
  const panelEl = sel => {
    let el = null;
    try { el = root.querySelector(sel); } catch (e) {}
    if (!el) { try { el = document.querySelector(sel); } catch (e) {} }
    return el;
  };
  const missingSelectors = new Set();
  const noteMissing = sel => { try { missingSelectors.add(sel); } catch (e) {} };
  const missingSelectorsText = () => {
    try { return Array.from(missingSelectors).filter(Boolean).join(', '); } catch (e) { return ''; }
  };
  const htmlInput = $('mpi-html-input');
  const titleInput = $('mpi-title-input');
  const injectBtn = $('mpi-inject-btn');
  const injectLabel = injectBtn.querySelector('.mpi-btn-label');
  const clearBtn = $('mpi-clear-btn');
  const imageSection = $('mpi-image-section');
  const imageStatus = $('mpi-image-status');
  const imageList = $('mpi-image-list');
  const imageActions = $('mpi-image-actions');
  const complianceSection = $('mpi-compliance-section');
  const complianceErrors = $('mpi-compliance-errors');
  const complianceWarnings = $('mpi-compliance-warnings');
  const progressSection = $('mpi-progress-section');
  const progressFill = $('mpi-progress-fill');
  const progressText = $('mpi-progress-text');
  const toastEl = $('mpi-toast');
  const warnEl = $('mpi-warn');
  const imageEmpty = $('mpi-image-empty');
  const complianceSummary = $('mpi-compliance-summary');
  const settingsSection = $('mpi-settings-section');
  const cacheCountEl = $('mpi-cache-count');

  // ── State shape ──
  // uploads mirrors classified but with the per-image outcome resolved, which
  // is what the image list renders. `retryable` marks rows that can be retried
  // (failed remote/dataUrl uploads, and missing local files).
  function getUploads() {
    const rows = resolveRows(classified, { pending: [], done: [] });
    return {
      pending: rows.filter(r => !r.cdn),
      done: rows.filter(r => r.cdn)
    };
  }

  // Derives the display rows for a classified image set. `uploads` (when given)
  // supplies the per-image outcome; without it every image reads as pending.
  // This is the single source of truth for the row list, so render() and
  // getUploads() can never disagree about what is on screen.
  function resolveRows(classified, uploads) {
    const bySrc = new Map();
    const list = uploads ? (uploads.pending || []).concat(uploads.done || []) : [];
    for (const u of list) bySrc.set(u.src, u);

    const remote = (classified && classified.remote) || [];
    const dataUrl = (classified && classified.dataUrl) || [];
    const local = (classified && classified.local) || [];

    const pick = (item, kind, fallbackLabel) => {
      const src = item.originalSrc;
      const cdn = uploadedUrlMap.get(src) || null;
      const failed = uploadedFailed.has(src);
      // A local file that was never picked (or was skipped) has no CDN; only
      // the never-touched case reads as "pending".
      const missing = kind === 'local' && !cdn && !failed;
      let status = 'pending';
      if (cdn) status = 'matched';
      else if (failed) status = 'failed';
      else if (missing) status = 'missing';

      // Prefer the caller's resolved outcome when present, so an externally
      // supplied state renders exactly what it describes.
      const given = bySrc.get(src);
      if (given) {
        return {
          src: src, kind: kind, label: given.label || item.filename || fallbackLabel,
          cdn: given.cdn || cdn, status: given.cdn ? 'matched' : given.status,
          retryable: !given.cdn && kind !== 'local'
        };
      }
      return {
        src: src, kind: kind, label: item.filename || fallbackLabel,
        cdn: cdn, status: status,
        retryable: !cdn && kind !== 'local'
      };
    };

    return [
      ...remote.map(i => pick(i, 'remote', '远程图片')),
      ...dataUrl.map((i, idx) => pick(i, 'dataUrl', '内嵌-' + (idx + 1))),
      ...local.map(i => pick(i, 'local', i.filename))
    ];
  }

  function getRenderState() {
    const uploads = getUploads();
    return {
      rawHtml: rawHtml,
      processedHtml: processedHtml,
      classified: classified,
      uploads: uploads,
      injected: injected,
      injecting: injecting,
      svgWarnings: svgWarnings,
      compliance: compliance,
      ui: {
        open: uiOpen,
        collapsed: (function () {
          const s = panelEl('#mp-injector-sidebar');
          if (!s) { noteMissing('#mp-injector-sidebar'); return false; }
          return s.classList.contains('collapsed');
        })(),
        settingsOpen: uiSettingsOpen,
        progress: progress,
        toast: toastState
      }
    };
  }

  // ── Single render entry ──
  // 把展开的面板钳制进视口。
  //
  // 背景：面板是 `position:absolute; right:0`，包含块是最近的 position:relative
  // 祖先（真实后台里是 `.media_list_box`），**不是视口**。当浏览器窗口调窄、
  // 工具条本身比视口还宽时，root 的右边缘已经跑到视口外，面板会跟着跑出去，
  // 右半截看不见、也点不到。
  //
  // CSS 没有「相对视口右对齐」这种值，所以只能 JS 算：量出面板当前的实际
  // 位置，算出超出视口多少 px，把这个偏移量写成 CSS 变量由 `transform` 吃掉。
  // 偏移量只往「往回拉」的方向给，不会把面板推离按钮。
  function clampPanelToViewport() {
    const panel = panelEl('#mp-injector-sidebar');
    if (!panel) { noteMissing('#mp-injector-sidebar'); return; }
    // 先清掉上一次的偏移量，否则会拿旧值去量新位置（自我放大）。
    panel.style.setProperty('--mpi-shift-x', '0px');
    panel.style.transform = '';

    const margin = 12;
    const vw = window.innerWidth || 0;
    if (!vw) return;

    const rect = panel.getBoundingClientRect();
    if (!rect.width) return;

    let shift = 0;
    // 右侧超出：往左拉
    if (rect.right > vw - margin) shift = (vw - margin) - rect.right;
    // 左侧超出（面板比视口还宽时）：优先保证左侧留边距
    if (rect.left + shift < margin) shift = margin - rect.left;

    if (!shift) return;
    panel.style.setProperty('--mpi-shift-x', shift + 'px');
  }

  // Reads only `state`, writes only DOM. Every panel mutation funnels through
  // here so the view can never drift from the state it claims to show.
  // Rows are derived from state.classified alone, with the per-image outcome
  // (cdn / status) resolved out of state.uploads — so a caller that supplies
  // only `classified` still gets the right list, and the counts can never
  // disagree with the rows actually rendered.
  function render(state) {
    // 渲染是**装饰步骤**：面板元素缺失（微信 SPA 重渲染把 root 从文档里摘掉了）
    // 只该影响面板外观，绝不能把注入流程一起带崩——2026-11-08 那次真机失败
    // 就是「渲染里读了一个 null 的 classList」，真正的写入路径压根没机会跑。
    try {
      renderInner(state);
    } catch (e) {
      noteMissing('render:' + String((e && e.message) || e));
      console.warn('[mp-injector] 面板渲染失败（不影响注入）:', e && e.message);
    }
  }

  function renderInner(state) {
    const compliance = state.compliance || { errors: [], warnings: [] };
    const ui = state.ui || {};
    const classified = state.classified || null;

    // Image section: visible whenever the pipeline classified anything at all.
    const classifiedAny = !!classified &&
      (((classified.remote && classified.remote.length) ||
       (classified.local && classified.local.length) ||
       (classified.dataUrl && classified.dataUrl.length)) > 0);
    imageSection.style.display = classifiedAny ? 'block' : 'none';

    // 标题旁的状态点：合规有问题时变色，让「内容有问题」在滚动位置之外也能看到。
    root.classList.toggle('mpi-has-errors', (compliance.errors || []).length > 0);
    root.classList.toggle('mpi-has-warnings',
      (compliance.errors || []).length === 0 && (compliance.warnings || []).length > 0);

    if (classifiedAny) {
      const rows = resolveRows(classified, state.uploads);
      const done = rows.filter(r => r.cdn).length;
      imageStatus.textContent = '共 ' + rows.length + ' 张，已处理 ' + done + ' 张';
      paintImageList(rows);
      const hasLocal = (classified.local || []).some(img =>
        !uploadedUrlMap.has(img.originalSrc) && !uploadedFailed.has(img.originalSrc)
      );
      imageActions.style.display = hasLocal ? 'flex' : 'none';
    } else {
      imageStatus.textContent = '';
      imageList.innerHTML = '';
      imageActions.style.display = 'none';
    }

    // Empty state: the "no pictures" placeholder only stands in for a body
    // that was actually processed. An empty textarea is still a blank form,
    // and prompting about pixels there would be noise.
    //
    // It lives in its own element rather than inside the image section:
    // "no images" is the normal case for a text-only article, and several
    // suites assert that the image section stays hidden for one.
    const rowsShown = imageList.children.length;
    const hasContent = !!(state.processedHtml || state.rawHtml);
    imageEmpty.style.display = (rowsShown === 0 && hasContent) ? 'flex' : 'none';

    // Compliance block: hidden until an external caller pushes a report.
    renderCompliance(compliance);

    // Progress: a moving bar needs a moving number next to it, otherwise the
    // user cannot tell a stalled upload from a slow one. The section keeps
    // its own visibility so the layer below the image list never jumps.
    const prog = ui.progress || { visible: false, text: '', pct: 0 };
    progressSection.style.display = prog.visible ? 'block' : 'none';
    progressText.textContent = prog.text || '';
    progressFill.style.width = Math.max(0, Math.min(100, Number(prog.pct) || 0)) + '%';

    // SVG warnings. The banner text stays a single string because the E2E
    // suite reads it back verbatim, and its display stays exactly "block" for
    // the same reason; the icon and accent stripe are a ::before on the box.
    if (state.svgWarnings && state.svgWarnings.length) {
      warnEl.textContent = 'SVG 写法警告 ' + state.svgWarnings.length + ' 条，微信可能忽略：' + state.svgWarnings.join('\n');
      warnEl.style.display = 'block';
    } else {
      warnEl.style.display = 'none';
      warnEl.textContent = '';
    }

    // Toast
    const toast = ui.toast || { visible: false, msg: '', type: 'success' };
    toastEl.className = 'mpi-toast ' + (toast.type || 'success') + (toast.visible ? ' show' : '');
    toastEl.textContent = toast.msg || '';

    // Inject button
    renderInjectButton(state);

    // 工具条按钮的展开态
    root.setAttribute('data-open', ui.open ? 'true' : 'false');
    const toggleBtn = panelEl('#mpi-toggle-btn');
    if (toggleBtn) toggleBtn.setAttribute('aria-expanded', ui.open ? 'true' : 'false');
    else noteMissing('#mpi-toggle-btn');

    // Collapse
    const sidebar = panelEl('#mp-injector-sidebar');
    if (!sidebar) {
      noteMissing('#mp-injector-sidebar');
    } else {
      sidebar.classList.toggle('collapsed', !!(ui.collapsed));
    }
    const collapseBtn = panelEl('#mpi-collapse-btn');
    if (collapseBtn) collapseBtn.textContent = '×';
    else noteMissing('#mpi-collapse-btn');

    // 面板位置钳制：展开时把浮层拉回视口内。
    //
    // CSS 的 `right: 0` 是相对**包含块**对齐的，而包含块是 `.media_list_box`
    //（position:relative）——不是视口。root 挂在 `ul.tpl_list` 里，它的右边缘
    // 可能已经超出视口（窄窗口时工具条本身就比视口宽），于是面板右半截跑出屏幕。
    // `max-width: calc(100vw - 24px)` 只管**宽度**，管不住**位置**。
    //
    // 纯 CSS 没法把绝对定位元素钳制到视口内（没有「相对视口右对齐」这种值），
    // 所以这里用 JS 算一次偏移量写进 --mpi-shift-x。
    if (ui.open) clampPanelToViewport();

    // 内嵌设置区
    settingsSection.style.display = ui.settingsOpen ? 'block' : 'none';
    cacheCountEl.textContent = '已缓存 ' + cacheCount + ' 张';
    const settingsBtn = panelEl('#mpi-settings-btn');
    if (settingsBtn) settingsBtn.setAttribute('aria-expanded', ui.settingsOpen ? 'true' : 'false');
    else noteMissing('#mpi-settings-btn');
  }

  // ── Inject button state ──
  // Only the label span is rewritten: assigning button.textContent would wipe
  // the inline SVG icon sitting next to it.
  //
  // The label always names the next action, which is inject, clear, or —
  // while remote images are still uploading — "wait". Saying "注入到正文"
  // over a disabled button left the user guessing why it would not respond.
  function renderInjectButton(state) {
    try {
      injectBtn.classList.remove('mpi-injecting');
      // 注入进行中：按钮必须保持禁用。
      // 旧写法只把 injectBtn.disabled 置 true，但注入期间任何一次 render()
      // 都会走 renderInjectButton 把按钮重新启用（state.injected 还是 false、
      // processedHtml 有值）——于是用户在第一次注入还没落定时再点一次，
      // 同一份内容落两遍（2026-11-13 verify2 实测：HelloHello）。
      if (state.injecting) {
        injectBtn.disabled = true;
        injectBtn.classList.add('mpi-injecting');
        injectLabel.textContent = '注入中…';
        return;
      }
      if (state.injected) {
        injectLabel.textContent = '清空内容';
        injectBtn.disabled = false;
        return;
      }
      // Label must track the injected flag, not processedHtml: after a clear,
      // processedHtml is empty but injected is already false, so the button
      // would otherwise stay stuck on the "clear" label while disabled.
      injectLabel.textContent = '注入到正文';
      if (!state.processedHtml) { injectBtn.disabled = true; return; }

      if (!state.classified) { injectBtn.disabled = false; return; }

      const needUpload = (state.classified.remote ? state.classified.remote.length : 0)
        + (state.classified.local ? state.classified.local.length : 0)
        + (state.classified.dataUrl ? state.classified.dataUrl.length : 0);

      if (needUpload === 0) { injectBtn.disabled = false; return; }

      const localPending = (state.classified.local || []).filter(img =>
        !uploadedUrlMap.has(img.originalSrc) && !uploadedFailed.has(img.originalSrc)
      );
      injectBtn.disabled = localPending.length > 0;

      // Auto-uploads only: a local file waits for the user to pick it, so a
      // spinner there would claim work that is not happening.
      const autoCount = (state.classified.remote ? state.classified.remote.length : 0)
        + (state.classified.dataUrl ? state.classified.dataUrl.length : 0);
      const ui = state.ui || {};
      const prog = ui.progress || {};
      if (localPending.length === 0 && autoCount > 0 && prog.visible && !prog.jobDone) {
        injectBtn.disabled = true;
        injectBtn.classList.add('mpi-injecting');
        injectLabel.textContent = '图片处理中';
      }
    } catch (e) {
      console.error('[mp-injector] renderInjectButton error:', e);
      injectBtn.disabled = false;
    }
  }

  // ── Image list rows (called from render) ──
  function paintImageList(rows) {
    imageList.innerHTML = '';

    // Rows of the batch currently uploading: automatic images only (a local
    // file waits for the user, so it is not "in flight").
    const prog = progress || {};
    const inFlight = new Set();
    if (prog.visible && !prog.jobDone) {
      for (const r of rows) if (r.kind !== 'local') inFlight.add(r.src);
    }

    for (const item of rows) {
      const uploading = inFlight.has(item.src) && !item.cdn && item.status !== 'failed';
      const row = document.createElement('div');
      row.className = 'mpi-image-item mpi-row-' + (uploading ? 'pending' : item.status);

      const thumb = document.createElement('img');
      thumb.className = 'mpi-thumb';
      // Prefer the WeChat CDN copy; fall back to the original src. A broken
      // remote thumbnail is worse than none, so hide it if the load fails.
      //
      // file:// 的图不放缩略图（2026-11-18）：编辑器页是 https 的，浏览器必定
      // 拒绝加载本地资源，每张图还会在控制台留一条 "Not allowed to load local
      // resource"。没有 CDN 副本时留空 src，error 处理照旧把它藏掉。
      thumb.src = item.cdn || (/^(https?:|data:)/i.test(item.src || '') ? item.src : '');
      thumb.alt = '';
      thumb.setAttribute('aria-hidden', 'true');
      thumb.addEventListener('error', function () { thumb.style.display = 'none'; });
      row.appendChild(thumb);

      const name = document.createElement('span');
      name.className = 'mpi-image-name ' + item.status;
      name.textContent = item.label;
      name.title = item.label;
      row.appendChild(name);

      // Badge text is the contract several suites assert on; the spinner and
      // the status dot are decoration around it, never inside it.
      if (item.status === 'matched') {
        const badge = document.createElement('span');
        badge.className = 'mpi-badge mpi-badge-matched';
        badge.textContent = '已上传';
        row.appendChild(badge);
      } else if (item.status === 'failed') {
        const badge = document.createElement('span');
        badge.className = 'mpi-badge mpi-badge-failed';
        badge.textContent = '失败';
        row.appendChild(badge);
      } else if (item.status === 'missing') {
        const badge = document.createElement('span');
        badge.className = 'mpi-badge mpi-badge-pending';
        badge.textContent = '待上传';
        row.appendChild(badge);
      } else if (uploading) {
        const badge = document.createElement('span');
        badge.className = 'mpi-badge mpi-badge-uploading';
        const spin = document.createElement('span');
        spin.className = 'mpi-spinner';
        spin.setAttribute('aria-hidden', 'true');
        badge.appendChild(spin);
        badge.appendChild(document.createTextNode('上传中'));
        row.appendChild(badge);
      }

      // Only automatically-uploaded rows can be retried; a local file the user
      // never picked has nothing to retry with.
      if (item.retryable && !uploading) {
        const retry = document.createElement('button');
        retry.type = 'button';
        retry.className = 'mpi-retry-btn';
        retry.title = '重试上传';
        retry.setAttribute('aria-label', '重试上传 ' + item.label);
        retry.innerHTML = ICON.retry;
        retry.addEventListener('click', () => retryUpload(item));
        row.appendChild(retry);
      }

      imageList.appendChild(row);
    }
  }

  // ── Compliance block ──
  // Data arrives from the outside via window.__mpInjector.setCompliance() (the
  // skill-side validate report). With no report the whole block stays hidden.
  function renderCompliance(compliance) {
    const errors = (compliance && compliance.errors) || [];
    const warnings = (compliance && compliance.warnings) || [];

    if (errors.length === 0 && warnings.length === 0) {
      complianceSection.style.display = 'none';
      complianceErrors.innerHTML = '';
      complianceWarnings.innerHTML = '';
      complianceSummary.textContent = '';
      complianceSummary.className = 'mpi-compliance-summary';
      complianceSection.classList.remove('mpi-compliance-has-errors');
      return;
    }

    complianceSection.style.display = 'block';
    // Errors outrank warnings in the summary: a message that only counts
    // warnings reads as a pass, and a blocking error must never look like one.
    complianceSummary.className = 'mpi-compliance-summary ' +
      (errors.length ? 'mpi-bad' : 'mpi-warn');
    const parts = [];
    if (errors.length) parts.push(errors.length + ' 个错误');
    if (warnings.length) parts.push(warnings.length + ' 条提醒');
    complianceSummary.textContent = parts.join(' · ');
    complianceSection.classList.toggle('mpi-compliance-has-errors', errors.length > 0);

    const fill = (box, items, kind) => {
      box.innerHTML = '';
      for (const text of items) {
        const item = document.createElement('div');
        item.className = 'mpi-compliance-item mpi-compliance-' + kind;
        const icon = document.createElement('span');
        icon.className = 'mpi-compliance-icon';
        icon.innerHTML = kind === 'error' ? ICON.x : ICON.warn;
        const body = document.createElement('span');
        body.className = 'mpi-compliance-text';
        body.textContent = String(text);
        item.appendChild(icon);
        item.appendChild(body);
        box.appendChild(item);
      }
    };
    fill(complianceErrors, errors, 'error');
    fill(complianceWarnings, warnings, 'warning');
  }

  // ── Convenience wrappers ──
  // Mutators update state then call render(); the DOM itself is never written
  // outside render().
  function updateInjectButton() { render(getRenderState()); }
  function updateView() { render(getRenderState()); }

  // ── Toast ──
  function showToast(msg, type) {
    toastState.msg = msg;
    toastState.type = type || 'success';
    toastState.visible = true;
    updateView();
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toastState.visible = false;
      updateView();
    }, 3000);
  }

  // ── Progress ──
  // `jobDone` marks an upload batch owned by the injection pipeline. It keeps
  // the inject button in its "processing" state for the whole run — including
  // the brief windows between showProgress() calls — and is cleared when the
  // button is re-rendered after the batch settles.
  function showProgress(text, pct, jobDone) {
    progress.visible = true;
    progress.text = text;
    progress.pct = pct || 0;
    if (jobDone !== undefined) progress.jobDone = !!jobDone;
    updateView();
  }
  function hideProgress() {
    progress.visible = false;
    progress.text = '';
    progress.pct = 0;
    progress.jobDone = false;
    updateView();
  }

  // ── Process HTML input ──
  async function processHtmlInput(html) {
    try {
      const inputHtml = html.trim();
      if (!inputHtml) { resetState(); return; }

      // resetState() clears rawHtml, so reset BEFORE assigning it.
      resetState();
      rawHtml = inputHtml;
      processedHtml = await convertStylesToInline(rawHtml);

      // WeChat strips <style> tags and rejects some SVG markup - sanitize after inlining.
      processedHtml = sanitizeSVG(processedHtml);
      console.log('[mp-injector] after SVG sanitize, length:', processedHtml.length);
      svgWarnings = warnSVGPitfalls(processedHtml);
      if (svgWarnings.length) {
        console.warn('[mp-injector] SVG pitfall warnings:', svgWarnings);
      }
      // 自己查一遍合规：用户直接粘 HTML 时没有任何外部报告，
      // 不查就等于静默吞掉问题（<script> 被剥、viewBox 不对也不提示）。
      // 外部注入的报告（skill 侧 validate）优先级更高，存在时不覆盖。
      //
      // 检查对象是**原始 HTML**（rawHtml）而不是净化后的 processedHtml：
      // sanitizeSVG 会把 <script> 移除，净化后再查就永远看不到它了——
      // 而「你粘的内容里有 script 被我丢掉了」正是用户最需要知道的事。
      //
      // 渲染层把 issues 当字符串数组处理（renderCompliance 里 String(text)），
      // 所以这里拼成「问题 + 怎么改」的可读句子，而不是结构化对象。
      if (!compliance || (!compliance.errors.length && !compliance.warnings.length)) {
        const local = checkLocalCompliance(rawHtml);
        const toText = function (it) { return it.why + (it.fix ? '（' + it.fix + '）' : ''); };
        compliance = {
          errors: local.errors.map(toText),
          warnings: local.warnings.map(toText)
        };
      }
      classified = classifyImages(processedHtml);

      // Ensure classified has all required arrays
      classified.remote = classified.remote || [];
      classified.local = classified.local || [];
      classified.dataUrl = classified.dataUrl || [];
      classified.skip = classified.skip || [];

      console.log('[mp-injector] classified:', JSON.stringify({
        skip: classified.skip.length,
        remote: classified.remote.length,
        local: classified.local.length,
        dataUrl: classified.dataUrl.length,
        processedHtmlLen: processedHtml.length
      }));

      const needUpload = classified.remote.length + classified.local.length + classified.dataUrl.length;

      if (needUpload > 0) {
        updateView();
        await processUploads();
      }

      updateInjectButton();
    } catch (e) {
      console.error('[mp-injector] processHtmlInput error:', e);
      processedHtml = rawHtml;
      classified = { remote: [], local: [], dataUrl: [], skip: [] };
      updateInjectButton();
    }
  }

  // ── Process image uploads ──
  async function processUploads() {
    const autoTotal = classified.dataUrl.length + classified.remote.length;
    if (autoTotal === 0) { updateInjectButton(); return; }

    let done = 0;
    // Marks the whole run as an injection job so the inject button keeps
    // saying "processing" between progress updates instead of flickering.
    showProgress('准备上传图片…', 0, false);

    // dataURL images
    for (const item of classified.dataUrl) {
      const hash = await computeHashFromDataUrl(item.originalSrc);
      const cached = await getCacheItem(hash);
      if (cached) {
        uploadedUrlMap.set(item.originalSrc, cached.cdnUrl);
      } else {
        const cdnUrl = await uploadImage(item.originalSrc, item.mimeType);
        if (cdnUrl) { await setCacheItem(hash, cdnUrl, ''); uploadedUrlMap.set(item.originalSrc, cdnUrl); }
        else { uploadedFailed.add(item.originalSrc); }
      }
      done++; showProgress(`处理图片 ${done}/${autoTotal}`, Math.round(done / autoTotal * 100));
      updateView();
    }

    // remote images
    for (const item of classified.remote) {
      const cached = await getCacheItem(item.originalSrc);
      if (cached) {
        uploadedUrlMap.set(item.originalSrc, cached.cdnUrl);
      } else {
        const download = await fetchRemoteImage(item.absoluteSrc || item.originalSrc);
        if (download) {
          const cdnUrl = await uploadImage(download.dataUrl, download.mimeType);
          if (cdnUrl) { await setCacheItem(item.originalSrc, cdnUrl, download.hash); uploadedUrlMap.set(item.originalSrc, cdnUrl); }
          else { uploadedFailed.add(item.originalSrc); }
        } else {
          uploadedFailed.add(item.originalSrc);
        }
      }
      done++; showProgress(`处理图片 ${done}/${autoTotal}`, Math.round(done / autoTotal * 100));
      updateView();
    }

    hideProgress();
    updateView();
    updateInjectButton();

    if (uploadedFailed.size > 0) {
      showToast(`${uploadedFailed.size} 张图片处理失败` + (lastUploadError ? `（${lastUploadError}）` : ''), 'error');
      try { console.warn('[mp-injector] 图片上传失败原因：' + (lastUploadError || '未知')); } catch (e) {}
    }
  }

  // ── Retry a single failed upload ──
  // Remote and dataUrl images carry everything needed to retry inside the
  // page; a skipped local file has no bytes left, so it gets no button.
  async function retryUpload(item) {
    if (uploadedUrlMap.has(item.src)) return;
    uploadedFailed.delete(item.src);
    showProgress('正在重试…', 30, false);
    updateView();

    let cdnUrl = null;
    if (item.kind === 'remote') {
      const source = (classified.remote || []).find(i => i.originalSrc === item.src);
      const download = await fetchRemoteImage(source ? (source.absoluteSrc || source.originalSrc) : item.src);
      if (download) {
        cdnUrl = await uploadImage(download.dataUrl, download.mimeType);
        if (cdnUrl) await setCacheItem(item.src, cdnUrl, download.hash || '');
      }
    } else {
      const source = (classified.dataUrl || []).find(i => i.originalSrc === item.src);
      if (source) {
        const hash = await computeHashFromDataUrl(source.originalSrc);
        cdnUrl = await uploadImage(source.originalSrc, source.mimeType);
        if (cdnUrl) await setCacheItem(hash, cdnUrl, '');
      }
    }

    if (cdnUrl) uploadedUrlMap.set(item.src, cdnUrl);
    else uploadedFailed.add(item.src);

    hideProgress();
    updateView();
    updateInjectButton();
  }

  // ── Upload via MAIN world (through background) ──
  // 最近一次上传失败的原因（SW 的 MAIN world 上传函数回传，如 no-wx / no-token /
  // ret=xxxxx / net）。只用于把「图片全失败」变成可定位的一句话。
  let lastUploadError = '';
  function uploadImage(dataUrl, mimeType) {
    return new Promise((resolve) => {
      // ★ 兆级 dataUrl 不走消息/args 的序列化层（2026-11-07 真机事故）★
      // 旧写法把整个 dataUrl 当 chrome.runtime.sendMessage payload 发给 SW，
      // SW 再把它当 chrome.scripting.executeScript 的 args 传进 MAIN world。
      // 小图（verify16 的 ~100KB 远程图）能过；data URI 内联稿的图 base64
      // 后可达 1MB，序列化层直接失败——16 张全部上传失败，data URI 原样
      // 进编辑器：微信剥掉 data: 地址 → 图全黑；3.6MB 内容插入被截断 →
      // 后面章节整块消失。用户侧看到的就是「长度有问题、很多显示不出来」。
      //
      // 现在改走**共享 DOM**：隔离世界与页面主世界共用同一个 document，
      // 把 payload 写进一个隐藏节点，MAIN world 的上传函数从节点读——
      // 大数据两边都不碰序列化层，节点文本没有实际大小限制。
      var stage = document.getElementById('mp-upload-stage');
      if (!stage) {
        stage = document.createElement('script');
        stage.id = 'mp-upload-stage';
        stage.type = 'text/plain';
        stage.style.display = 'none';
        (document.documentElement || document.body).appendChild(stage);
      }
      stage.textContent = dataUrl;
      chrome.runtime.sendMessage({
        type: 'uploadImage',
        payload: { mimeType: mimeType, staged: true }
      }, (resp) => {
        try { stage.textContent = ''; } catch (e) {}
        if (chrome.runtime.lastError) { lastUploadError = 'lastError: ' + chrome.runtime.lastError.message; resolve(null); return; }
        if (resp && resp.error) lastUploadError = String(resp.error);
        resolve(resp?.cdnUrl || null);
      });
    });
  }

  // ── Download remote image ──
  function fetchRemoteImage(url) {
    return new Promise((resolve) => {
      chrome.runtime.sendMessage({ type: 'fetchImage', url }, (resp) => {
        if (chrome.runtime.lastError) {
          lastUploadError = 'lastError: ' + chrome.runtime.lastError.message;
          resolve(null); return;
        }
        // SW 下载失败时回 { success:false, error:'…' }——那是个**真值对象**。
        // 直接 resolve 会让调用方当成「下载成功」，拿 undefined 的 dataUrl 去
        // 上传，于是 staged 载荷变成字符串 "undefined"，还照样发起了上传。
        // 失败必须 resolve(null)：调用方（processUploads / retryUpload）
        // 本来就把 null 当失败处理——图片行标「失败」、toast 报失败张数、
        // replaceImageUrls() 在注入前删掉这张 <img>。
        if (!resp || resp.success !== true || !resp.dataUrl) {
          lastUploadError = (resp && resp.error) ? String(resp.error) : '下载失败';
          resolve(null);
          return;
        }
        resolve(resp);
      });
    });
  }

  // ── Inject HTML ──
  // The editor only carries the focused class while it has focus; fall back to
  // any .ProseMirror element so injecting still works when focus was lost.
  // ── Set article title ──
  // The WeChat editor keeps the headline in <textarea id="title">.
  // DOM_ANALYSIS.md §9 sets .value and fires an input event; React/Pre
  // state is only updated when the event bubbles.
  function findTitleEl() {
    return document.getElementById('title')
      || document.querySelector('textarea#title')
      || document.querySelector('.js_title');
  }

  // 可见的标题区。真实微信编辑器里 textarea#title 是**隐藏的**（visibility:hidden、
  // 高度 0），用户看到与编辑的是 .title-editor__input 里的另一个 ProseMirror。
  // 只写 textarea 的话：数据层有了，但用户界面上标题是空的。
  function findTitleEditor() {
    return document.querySelector('.title-editor__input .ProseMirror')
      || document.querySelector('.title-editor-overlay [contenteditable="true"]');
  }

  function setTitle(title) {
    const value = title == null ? '' : String(title);
    let ok = false;

    // ① 可见的标题编辑器（用户看得到的那一个）
    //
    // 微信编辑器里 textarea#title 是**隐藏的**（visibility:hidden、高度 0），
    // 用户看到与编辑的是 .title-editor__input 里的另一个 ProseMirror。
    // 只写 textarea 的话：数据层有了，但界面上标题是空的——
    // 真机反馈「导入标题那里不显示，但标题也成功导入了」正是这个状态。
    //
    // 写入方式的选择很讲究，四个坑都踩过：
    //
    //   ① execCommand('insertText') 依赖焦点与选区。微信标题区是一个
    //      **独立的 ProseMirror 实例**，若它当前不是活动编辑器，
    //      execCommand 可能返回 false 或写到别处。
    //   ② 兜底不能直接 te.textContent = value —— 那样把 ProseMirror 的
    //      内容换成裸文本节点，微信的编辑器状态与 DOM 不同步，
    //      下一次重渲染就会把标题清掉（真机反馈：「导入标题那里不显示，
    //      但标题也成功导入了」——数据层有值、界面空）。
    //   ③ execCommand('insertText') 在真机上**会成功返回 true**，但插进去的
    //      仍是裸文本节点——所以「返回 true」不等于「写对了」。
    //      判据必须是 DOM 结构本身，而不是命令的返回值。
    //   ④ 不能只写 DOM 了事：微信的 ProseMirror 靠 input 事件更新自己的
    //      state，事件必须派发到**它监听的那个节点**上。
    //
    // 所以顺序是：先按 ProseMirror 的原生方式插入（选区 + execCommand），
    // 再检查 DOM 结构是否合格（必须是块级元素，不能是裸文本节点）；
    // 不合格就退到「拼一个 <p> 节点 + 派发 input」。
    const te = findTitleEditor();
    if (te) {
      try {
        te.focus();
        const sel = window.getSelection();
        const range = document.createRange();
        range.selectNodeContents(te);
        if (sel) { sel.removeAllRanges(); sel.addRange(range); }
        let done = false;
        try { done = document.execCommand('insertText', false, value); } catch (e) {}

        // 判据：内容在位 **且** 结构是编辑器认识的块级元素。
        // 只看 innerText 会漏掉「裸文本节点」这种微信会重置掉的形态。
        const hasBlockChild = Array.prototype.some.call(te.childNodes, function (n) {
          return n.nodeType === 1 && /^(P|DIV|H[1-6])$/.test(n.tagName);
        });
        const contentOk = te.innerText.trim() === value.trim();
        const shapeOk = hasBlockChild || (!value && te.innerText.trim() === '');

        if (!done || !contentOk || !shapeOk) {
          // 兜底：按段落结构拼 DOM（微信标题区是单段落），
          // 再派发 input 让 ProseMirror 收到变更信号。
          // 不再用 textContent —— 那会留下裸文本节点，微信会重置掉。
          try {
            while (te.firstChild) te.removeChild(te.firstChild);
            const p = document.createElement('p');
            p.appendChild(document.createTextNode(value));
            te.appendChild(p);
          } catch (e2) {
            te.textContent = value;
          }
          te.dispatchEvent(new Event('input', { bubbles: true }));
        }
        ok = true;
      } catch (e) {
        console.warn('[mp-injector] 写可见标题失败，回退到 textarea:', e && e.message);
      }
    }

    // ② 隐藏的 textarea#title 是数据层，能写就写（微信保存时读它）
    const el = findTitleEl();
    if (el) {
      try {
        el.value = value;
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
        ok = true;
      } catch (e) {
        console.warn('[mp-injector] setTitle textarea failed:', e && e.message);
      }
    }

    return ok;
  }

  // 找正文编辑区。
  //
  // 微信编辑器页面里有两个 .ProseMirror：第 0 个是**标题区**
  // （祖先 .title-editor__input），第 1 个才是**正文区**
  // （祖先 .rich_media_content，同级有 .editor_content_placeholder）。
  // 早期版本用 `.ProseMirror.ProseMirror-focused || .ProseMirror`，
  // 在真实页面上会命中标题区——内容被塞进标题栏，正文是空的。
  // 假编辑器只有一个 ProseMirror，所以 207 条断言全绿也没抓到这个问题。
  // 真实后台验收（tools/real-mp-verify.js）第一次跑就暴露了它。
  //
  // 定位顺序：正文区特征 → 排除标题区 → 兜底。
  function findEditor() {
    // ① 微信正文区的确定特征
    const body = document.querySelector('.rich_media_content .ProseMirror')
      || document.querySelector('.rich_media_content [contenteditable="true"]');
    if (body) return body;

    // ② 有多个 ProseMirror 时，排除标题区那个
    const pms = Array.from(document.querySelectorAll('.ProseMirror'));
    if (pms.length) {
      const notTitle = pms.filter(function (p) {
        return !p.closest('.title-editor__input') && !p.closest('.title-editor-overlay');
      });
      const focused = notTitle.filter(function (p) { return p.classList.contains('ProseMirror-focused'); });
      if (focused.length) return focused[0];
      if (notTitle.length) return notTitle[0];
      return pms[0];
    }

    // ③ 兜底
    return document.querySelector('[contenteditable="true"]');
  }
  // 等官方 JSAPI 挂上来的预算。
  //
  // 真机的公众号编辑器是页面加载后才挂 window.__MP_Editor_JSAPI__ 的，
  // content script（document_idle）往往比它早。含 SVG 交互的产物不能走
  // 回退路径，所以这里只能等 —— 等多久是个取舍：
  //   · 太短 → 编辑器慢一点就「导入后什么都没有」
  //   · 太长 → 真的没有 JSAPI 时（非编辑器页）要干等
  // 15s 覆盖真机观测到的编辑器就绪时间（约 7.7s）再留一倍余量。
  const JSAPI_ATTACH_WAIT_MS = 15000;
  const JSAPI_ATTACH_POLL_MS = 400;

  function delay(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
  }

  // 产物里有没有「会被 schema 销毁的 SVG 交互」：
  // 带 <foreignObject> 或 SMIL 动画元素的 svg。
  function hasSvgInteraction(html) {
    const svgRe = /<svg\b[\s\S]*?<\/svg>/gi;
    let m;
    while ((m = svgRe.exec(String(html || ''))) !== null) {
      if (/<foreignObject\b/i.test(m[0])) return true;
      if (/<(animate|animateTransform|animateMotion|set)\b/i.test(m[0])) return true;
    }
    return false;
  }

  // ── 写入路径阶梯（2026-11-08）────────────────────────────
  //
  // 判据只有一条：**正文内容真的变了**。
  //
  // 「没抛异常」「接口回了成功」都不算——2026-11-08 16:56 那次失败回执里，
  // 官方通道明明是通的（live: isReady=true），正文却一个字没进去。
  //
  // 四条路，按优先级来，成功即停：
  //   ① 组件 setContent —— window.__mpTitleEditor.setContent(html)
  //      （Vue 组件实例上的方法，最像官方写入入口，原样保真）
  //   ② ProseMirror dispatch —— getView() 拿 view，把 HTML 解析成 slice 再
  //      view.dispatch(...)（最贴近微信真实的编辑路径）
  //   ③ 官方 JSAPI invoke —— 真实 api 名未知：从 invoke 的源码里**枚举**
  //      候选名，逐个实调，每个都做前后长度对比
  //   ④ execCommand 回退 —— 已知会丢 SVG 子树，只给纯文本稿件用
  //
  // 每条路都记「注入前 / 注入后」的正文长度与开头片段；走的是第几条、
  // 证据是什么，全部写进回执 detail。
  const CONTENT_MARKER_RE = /data-block="1"|mp-style-type/;

  // 主世界 editorOp 通道在不在。
  //
  // 不在时（service worker 还没重载、非编辑器页）**不要**反复去问它：
  // 每问一次都要多等一轮，真机上那几秒延迟会把「点了导入没反应」的
  // 体验直接放大。此时退回隔离世界的正文快照 + 老的 JSAPI 通道。
  let editorOpAvailable = false;
  function settleMs() { return editorOpAvailable ? 700 : 0; }

  // 官方 invoke 的候选接口名：枚举出来的排前面，后面是按官方文档命名规律
  // 猜的兜底（真机上 invoke 的真实名字至今没摸清，只能枚举 + 试）。
  const FALLBACK_JSAPI_NAMES = [
    'mp_editor_insert_html', 'mp_editor_set_content', 'mp_editor_insert_content',
    'mp_editor_set_html', 'mp_editor_replace_content', 'mp_editor_append_html',
    'mp_editor_update_content', 'editor_insert_html', 'insert_html',
    'set_content', 'set_html'
  ];

  // 读一次正文快照。
  //
  // 权威口径是主世界量出来的 `.rich_media_content`（用户看到的正文本身）。
  // 主世界通道不可用时（service worker 还没重载 / 非编辑器页）退回隔离世界
  // 量同一个 ProseMirror 元素——判据照样成立，只是口径粗一点。
  async function readBodySnapshot() {
    if (!editorOpAvailable) return readLocalSnapshot();
    const res = await callEditorOpViaMain('read', {}, 12000);
    if (res && res.sources) {
      const s = res.sources;
      const pick = s.bodyDom || s.pm || s.editor;
      if (pick && typeof pick.len === 'number') {
        return {
          len: pick.len,
          head: pick.head || '',
          hasMarker: !!pick.hasMarker,
          source: s.bodyDom ? 'bodyDom' : (s.pm ? 'pm' : 'editor')
        };
      }
    }
    return readLocalSnapshot();
  }

  // 隔离世界里的正文快照（量的是同一个编辑区元素）。
  function readLocalSnapshot() {
    try {
      const pm = findEditor();
      if (!pm) return { len: -1, head: '', hasMarker: false, why: 'no-editor', source: 'local' };
      const h = pm.innerHTML || '';
      return {
        len: h.length,
        head: h.slice(0, 160),
        hasMarker: CONTENT_MARKER_RE.test(h),
        source: 'local'
      };
    } catch (e) {
      return { len: -1, head: '', hasMarker: false, why: 'throw', source: 'local' };
    }
  }

  // 判定「正文真的变了」。
  //
  // 不接受「没抛异常」当成功：长度必须变；产物里带硬证据时，正文里必须
  // 真的出现 data-block / mp-style-type。
  function judgeWrite(html, before, after, extra, trusted) {
    const wantMarker = CONTENT_MARKER_RE.test(String(html || ''));
    const parts = [
      '正文长度 ' + before.len + ' → ' + after.len,
      '开头「' + String(after.head || '').slice(0, 60) + '」'
    ];
    if (after.len < 0) {
      return { ok: false, detail: parts.join('，') + '，正文读不回来（主世界通道不可用？）' };
    }
    if (after.len === before.len && String(after.head) === String(before.head)) {
      return { ok: false, detail: parts.join('，') + '，正文没有变化' };
    }
    // 主证据是「正文长度真的涨了」——微信编辑器会**改写/剥掉**属性，
    // 用 data-block / mp-style-type 当必要条件会在新编辑器（type=10）上
    // 把成功判成失败：实测 mp_editor_insert_html 返回「文章内容设置成功」、
    // 正文 420 → 94703，却因为属性被重写而报 inject_failed（2026-11-10 真机）。
    //
    // 所以：长度增长达到产物的一半（或标记出现）即判成功；两者都没有才失败。
    // execCommand 回退会丢掉整棵 SVG 子树，长度增长远达不到一半，仍会被拦。
    const expected = String(html || '').length;
    const growth = after.len - before.len;
    // 官方 JSAPI 是可信来源：接口自己回了「成功」，正文也确实变了 → 成功。
    // 它会把属性/空白改写掉，长度甚至可能变短，按比例卡会误判（真机与单测都踩过）。
    if (trusted) {
      return {
        ok: true,
        detail: parts.join('，') + '，增长 ' + growth + ' 字符（官方接口回成功，正文已变化）'
          + (extra ? '，' + extra : '')
      };
    }
    const grewEnough = growth >= Math.max(1, Math.round(expected * 0.5));
    if (!grewEnough && !after.hasMarker) {
      return {
        ok: false,
        detail: parts.join('，') + '，增长 ' + growth + ' 字符（产物 ' + expected
          + '），不足以证明正文写入成功'
      };
    }
    return {
      ok: true,
      detail: parts.join('，')
        + '，增长 ' + growth + ' 字符（产物 ' + expected + '）'
        + '，标记：' + (after.hasMarker ? '正文含 data-block/mp-style-type' : '未保留（编辑器改写了属性，长度证据充分）')
        + (extra ? '，' + extra : '')
    };
  }

  // 主世界写入的补充说明（编辑器实例 / 失败原因 / 写入方式）。
  function describeOpResult(res) {
    if (!res) return '主世界通道无回执';
    const parts = [];
    if (res.editorGlobal) parts.push('编辑器实例 ' + res.editorGlobal);
    if (res.how) parts.push('写入方式 ' + res.how);
    if (res.why) parts.push('原因 ' + res.why + (res.msg ? '（' + res.msg + '）' : ''));
    if (!parts.length) return '';
    return parts.join('，');
  }

  // 走一次主世界写入（正文经共享 DOM 传，不进消息参数）。
  async function writeViaOp(strategy, html, timeoutMs, extraPayload) {
    stageOpHtml(html);
    try {
      return await callEditorOpViaMain(
        'write',
        Object.assign({ strategy: strategy }, extraPayload || {}),
        timeoutMs || 25000
      );
    } finally {
      clearOpStage();
    }
  }

  // 从主世界探测结果里收集候选 api 名（枚举出来的优先）。
  function collectApiNames(desc) {
    const out = [];
    const seen = new Set();
    const push = function (n) {
      if (!n || seen.has(n)) return;
      if (!/mp_|editor|insert|set_|_html|_content/i.test(n)) return;
      seen.add(n);
      out.push(n);
    };
    try {
      const names = (desc && desc.apiNames) || [];
      names.forEach(push);
    } catch (e) {}
    FALLBACK_JSAPI_NAMES.forEach(push);
    return out.slice(0, 12);
  }

  function describeSummary(desc) {
    if (!desc || desc.ok !== true) {
      return { ok: false, why: (desc && desc.why) || 'no-describe', msg: desc && desc.msg };
    }
    const editors = (desc.editors || []).map(function (e) {
      return {
        global: e.global, inBody: e.inBody, inTitle: e.inTitle,
        contentLen: e.contentLen, hasSetContent: e.hasSetContent,
        hasGetView: e.hasGetView, docSize: e.docSize
      };
    });
    return { editors: editors, apiNames: (desc.apiNames || []).slice(0, 12) };
  }

  // ── 写前查重：同一篇稿件不许在正文里出现两份 ──
  //
  // 官方 mp_editor_insert_html 是**追加**语义，mp_editor_set_content 是**替换**
  // 语义。超时后立刻换下一条路，等于在「追加可能还在飞」时又写一遍；等迟到
  // 落地后若再写一次，同样会得到两份。所以每条写入路径动手前都先看正文里
  // 是不是已经有这篇——首、中、尾三段样本**都**命中才算已有，零写入直接成功。
  //
  // 只比首尾会被「共享页眉/页脚模板」骗过：A、B 两篇首尾相同、中段不同，
  // 注入 B 时会被误判成「正文里已有 B」。中段样本把这种误判压下去。
  function normalizeBodyText(s) {
    return String(s == null ? '' : s).replace(/[\s\u200b\u200c\u200d\ufeff]+/g, '');
  }
  function textOfHtml(html) {
    try {
      const d = document.createElement('div');
      d.innerHTML = String(html || '');
      const junk = d.querySelectorAll('style,script');
      for (let i = 0; i < junk.length; i++) junk[i].remove();
      return normalizeBodyText(d.textContent);
    } catch (e) { return ''; }
  }
  // 均匀采样：固定 head/mid/tail 三点在 97–143 字（没有 mid）和 300 字
  // （三个 48 字窗恰好都被共享）时会留下盲区。按长度取 2/3/5 个均匀窗口，
  // 并记下每个窗口在**源文本**里的自然出现次数（selfCounts）——正文里
  // 重复串导致的自重复不能算成「多份」。
  function articleFingerprint(html) {
    const t = textOfHtml(html);
    if (t.length < 8) return null;           // 8 字以下不做指纹：短到没有辨识度
    const raw = [];
    if (t.length < 48) {
      raw.push(t);                            // 不足 48 字：全文就是唯一窗口
    } else {
      const n = t.length >= 192 ? 5 : (t.length >= 96 ? 3 : 2);
      for (let i = 0; i < n; i++) {
        const start = Math.round(i * (t.length - 48) / (n - 1));
        raw.push(t.slice(start, start + 48));
      }
    }
    const samples = [];
    for (let i = 0; i < raw.length; i++) {
      if (samples.indexOf(raw[i]) < 0) samples.push(raw[i]);
    }
    const selfCounts = samples.map(function (s) {
      return Math.max(1, countOccurrences(t, s));
    });
    return { samples: samples, selfCounts: selfCounts, len: t.length };
  }
  // 必须用 textContent：指纹来自 textOfHtml 的 textContent（含 display:none /
  // visibility:hidden 的文本）。innerText 在真实 Chrome 里会排除隐藏文本，
  // 两边口径不一致时，首/中/尾落在隐藏元素里就会「正文明明有、却查不到」。
  function editorTextNow() {
    try { const pm = findEditor(); return pm ? normalizeBodyText(pm.textContent || '') : ''; }
    catch (e) { return ''; }
  }
  function editorLenNow() {
    try { const pm = findEditor(); return pm ? String(pm.innerHTML || '').length : -1; }
    catch (e) { return -1; }
  }
  function countOccurrences(hay, needle) {
    if (!hay || !needle) return 0;
    let n = 0, i = 0;
    while ((i = hay.indexOf(needle, i)) >= 0) { n++; i += needle.length; }
    return n;
  }
  // 命中要求：每个样本在正文里的出现次数 >= 它在源文本里的自然出现次数；
  // 份数 = min(floor(bodyCount / selfCount))。这样单份正文里的重复串
  // （selfCount>1）不会被算成多份，共享首尾的两篇也不会被误判成同一篇。
  function fingerprintCopyCount(text, fp) {
    if (!fp || !text || text.length < fp.len) return 0;
    if (!fp.samples || !fp.samples.length) return 0;
    let min = Infinity;
    for (let i = 0; i < fp.samples.length; i++) {
      const bodyCount = countOccurrences(text, fp.samples[i]);
      const selfCount = fp.selfCounts[i] || 1;
      if (bodyCount < selfCount) return 0;
      const copies = Math.floor(bodyCount / selfCount);
      if (copies < min) min = copies;
    }
    return min === Infinity ? 0 : min;
  }
  function bodyAlreadyHasArticle(html) {
    const fp = articleFingerprint(html);
    if (!fp) return { present: false, count: 0 };
    const text = editorTextNow();
    if (!text || text.length < fp.len) return { present: false, count: 0 };
    const count = fingerprintCopyCount(text, fp);
    return { present: count > 0, count: count };
  }
  // 命中就直接把这次注入判成功（零写入）。返回 true = 调用方应立即 return true。
  function skipIfAlreadyInBody(html) {
    const pre = bodyAlreadyHasArticle(html);
    if (!pre.present) return false;
    lastInjectPath = '已在正文中（指纹命中，跳过写入）'
      + (pre.count > 1 ? '｜⚠ 正文里出现 ' + pre.count + ' 份' : '');
    lastInjectDuplicate = pre.count > 1;
    return true;
  }

  // 超时后等「迟到落地」的预算。测试用 window.__mpiLateWaitMs 覆盖。
  function lateWaitMs() {
    const v = Number(window.__mpiLateWaitMs);
    return Number.isFinite(v) && v >= 0 ? v : 30000;
  }

  // 官方接口超时后，页面里的 invoke 可能还在飞。用**同步**的 findEditor()
  // 轮询正文（不要调 readBodySnapshot：主世界读通道可能一卡 12s，把等待
  // 预算整个吃掉）：
  //   ① 有指纹 → **只认指纹**。正文变长可能只是别的内容（用户输入、编辑器
  //      自动补内容），拿它当「这篇落地了」会静默丢稿。
  //   ② 只有 <8 字超短稿（fp === null）才允许本地长度兜底；基准必须是注入前
  //      的本地 innerHTML 长度（主世界 read 的 before.len 与本地不是一个口径）。
  async function waitForLateLanding(html, before, waitMs, beforeLocalLen) {
    const start = Date.now();
    const fp = articleFingerprint(html);
    const baseLen = (typeof beforeLocalLen === 'number' && beforeLocalLen >= 0)
      ? beforeLocalLen : before.len;
    let waitedMs = 0;
    while (true) {
      waitedMs = Date.now() - start;
      const text = editorTextNow();
      if (fp) {
        // 有指纹时只认指纹：所有样本都达到源文本里的自然出现次数才算落地。
        if (fingerprintCopyCount(text, fp) > 0) {
          return {
            landed: true, waitedMs: waitedMs,
            detail: '正文长度 ' + baseLen + ' → ' + editorLenNow()
              + '，均匀指纹命中（超时后 ' + waitedMs + 'ms 迟到落地）'
          };
        }
      } else {
        // 超短稿没有指纹，才允许长度兜底。baseLen < 0 说明两个长度源都读不到，
        // 不能用 lenNow=0 之类的值误判增长。
        const lenNow = editorLenNow();
        if (baseLen >= 0 && lenNow > baseLen) {
          return {
            landed: true, waitedMs: waitedMs,
            detail: '正文长度 ' + baseLen + ' → ' + lenNow
              + '（超时后 ' + waitedMs + 'ms 迟到落地，长度增长（指纹未命中））'
          };
        }
      }
      if (waitedMs >= waitMs) break;
      await delay(500);
    }
    return { landed: false, waitedMs: Date.now() - start, detail: '超时后 ' + waitMs + 'ms 内正文未变化' };
  }

  // ── 注入串行锁 ──
  //
  // 自动填入、卡片「一键填入」、popup、调试 API 是四条独立入口。它们都可能
  // 在同一个窗口里对同一篇稿件发起注入；官方 insert_html 是追加语义，并发
  // 跑两次就是正文两份。写前查重能兜住「第二次开始时第一次已落地」，但兜
  // 不住「两次都还在写之前」。这里用一条 Promise 链把 injectNow / 按钮路径
  // 串起来。injectNowInner 内部**不能**再套锁（会死锁）。
  let injectChain = Promise.resolve();
  function withInjectLock(fn) {
    const run = injectChain.then(fn, fn);
    injectChain = run.then(function () {}, function () {});
    return run;
  }

  async function injectHTML(html) {
    // 写入路径共四条，按优先级依次尝试、**成功即停**（详见上方
    // 「写入路径阶梯」的注释）：
    //
    //   ⓪ mp_editor_get_isready —— 先问状态。官方文档对每个正文接口都挂了一句
    //      「接口返回 isNew=true 的时可调用」，所以 isNew=false 时正文接口
    //      本来就不该调（2026-11-08 之前从没问过它，于是「JSAPI 不可用」
    //      这四个字把四种完全不同的原因盖成了一种）。
    //   ① 组件 setContent（window.__mpTitleEditor.setContent）
    //   ② ProseMirror view.dispatch
    //   ③ 官方 JSAPI invoke（mp_editor_insert_html / set_content / 枚举出的名字）
    //   ④ 回退 execCommand（**仅限不含 SVG 交互**的产物）
    //
    // 每条路都要**读回正文核对**：接口回「成功」不等于内容落地。
    // 2026-11-08 出现过「16:05 报注入成功、16:36 报失败」，两次之间代码没变
    // ——没有读回核对就分不清是环境回归还是回执假阳性。
    // 判据是「注入前后正文长度 / 开头片段 / 硬证据标记」，全部写进回执。
    // 每次注入都重置回执状态：jsApiTrace 是模块级数组，不清理会把上一次的
    // 调用原文带进这一次的回执；重复 / 迟到落地标记同理。
    jsApiTrace.length = 0;
    lastInjectDuplicate = false;
    lastInjectLateLanding = null;

    const steps = [];
    const needSvg = hasSvgInteraction(html);

    // 写前查重（第一道）：正文里已经有这篇 → 零写入直接成功。
    if (skipIfAlreadyInBody(html)) return true;

    // ① 编辑器状态（官方要求：正文接口要在 isNew=true 时才可调用）。
    let ready = null;
    try {
      ready = await probeEditorIsReady();
    } catch (e) {
      ready = { ok: false, why: 'throw', msg: String(e && e.message) };
    }
    steps.push('状态 ' + safeJson(ready && ready.res ? ready.res : ready));

    // 官方要求正文接口在编辑器就绪后才可用（get_isready 回 isReady / isNew）。
    //
    // 实测（2026-11-08）：编辑器刚开出来时，JSAPI **对象已经在**，但正文区
    // 还没初始化完 —— 这时 insert_html 会直接报错。同样的代码 16:05 成功、
    // 16:36 失败、16:49 又成功：**时序竞争**，不是方法名或参数的问题
    // （16:36 的回执里 hasApi=true、pm=true，却照样注入失败）。
    // 旧代码只在「API 根本不在」时才等，API 在但编辑器没就绪就直接调用 →
    // 撞上就失败。所以这里补上「没就绪就等就绪」。
    if (ready && ready.ok && ready.res && ready.res.isReady === false) {
      const readyDeadline = Date.now() + JSAPI_ATTACH_WAIT_MS;
      while (Date.now() < readyDeadline) {
        await delay(JSAPI_ATTACH_POLL_MS);
        const again = await probeEditorIsReady();
        if (again && again.ok && again.res && again.res.isReady === true) {
          ready = again;
          steps.push('等到编辑器就绪 ' + safeJson(again.res));
          break;
        }
        // 通道断了 / 接口报错 → 再等也没用
        if (!again || !again.ok) break;
      }
    }

    // ② 依次尝试写入路径（成功即停）。
    //
    // 每条路都自己量「注入前 / 注入后」的正文长度与开头片段——
    // 官方通道回「成功」不等于内容落地，接口回了成功但正文没变的情况
    // 在真机上出现过（16:05 报成功、16:36 报失败，两次之间代码没变）。
    let landed = false;
    let landedVia = '';
    let landedRoute = 0;
    let landedEvidence = '';
    // 官方接口超时、等完迟到落地窗口仍未落地 → 绝不能再走后面的写入路径
    // （execCommand / 下一个接口），否则「可能还在飞的追加」+ 新写入 = 两份。
    let timedOutUnlanded = false;
    let timedOutWaitMs = 0;

    // 主世界探测：编辑器实例（哪个是正文、哪个是标题）+ 官方 api 名候选。
    let desc = null;
    try {
      desc = await callEditorOpViaMain('describe', {}, 15000);
    } catch (e) {
      desc = null;
    }
    editorOpAvailable = !!(desc && desc.ok === true);
    steps.push('主世界探测：' + safeJson(describeSummary(desc)));

    // ① 组件 setContent（只在主世界通道可用时才跑得通）
    if (editorOpAvailable) {
      if (skipIfAlreadyInBody(html)) return true;
      const before = await readBodySnapshot();
      const res = await writeViaOp('setContent', html, 25000);
      await delay(settleMs());
      const after = await readBodySnapshot();
      const verdict = judgeWrite(html, before, after, describeOpResult(res));
      steps.push('【第 1 条路 · 组件 setContent】' + verdict.detail);
      if (verdict.ok) {
        landed = true; landedRoute = 1; landedVia = '组件 setContent';
        landedEvidence = verdict.detail;
      }
    }

    // ② ProseMirror view.dispatch
    if (editorOpAvailable && !landed) {
      if (skipIfAlreadyInBody(html)) return true;
      const before = await readBodySnapshot();
      const res = await writeViaOp('pmDispatch', html, 25000);
      await delay(settleMs());
      const after = await readBodySnapshot();
      const verdict = judgeWrite(html, before, after, describeOpResult(res));
      steps.push('【第 2 条路 · ProseMirror view.dispatch】' + verdict.detail);
      if (verdict.ok) {
        landed = true; landedRoute = 2; landedVia = 'ProseMirror view.dispatch';
        landedEvidence = verdict.detail;
      }
    }

    // ③ 官方 JSAPI invoke：真实 api 名未知 → 逐个候选实调，
    //    每个名字都做前后长度对比。
    if (!landed) {
      // 文档里写明的两个接口用**文档的参数字键**；其余候选名只在拿到
      // 主世界探测结果时才试——没证据的盲猜名字会把一次注入拖成十几轮
      // （真机上每一轮都要一次消息往返）。
      const attempts = [
        { name: 'mp_editor_insert_html', paramKey: 'html' },
        { name: 'mp_editor_set_content', paramKey: 'content' }
      ];
      if (editorOpAvailable) {
        collectApiNames(desc).forEach(function (n) {
          if (attempts.length >= 8) return;
          for (let a = 0; a < attempts.length; a++) if (attempts[a].name === n) return;
          attempts.push({ name: n, paramKey: /content/i.test(n) ? 'content' : 'html' });
        });
      }

      for (let i = 0; i < attempts.length && !landed; i++) {
        const name = attempts[i].name;
        const paramKey = attempts[i].paramKey;
        // 每次 attempt 写入前查一次：上一条路可能已经写进去了（或正文里
        // 本来就有），追加语义会再落一份。
        if (skipIfAlreadyInBody(html)) return true;
        const before = await readBodySnapshot();
        // 本地长度基准：主世界 read 的 before.len 与本地 innerHTML 不是一个
        // 口径（前者量 .rich_media_content），迟到落地判断必须用同口径的本地值。
        const beforeLocalLen = editorLenNow();
        let via;
        try {
          via = await tryInjectViaJsApi(html, name, { [paramKey]: html });
        } catch (e) {
          via = 'fail';
        }

        // 页面还没挂上 JSAPI：等它。真机上 JSAPI 比 content script 晚几秒
        // 才出现，不等就是「点了导入，编辑器打开了，里面什么都没有」
        // （2026-10-29 实测）。只在含 SVG 交互时等——那种产物没有可用的
        // 回退路径，等是唯一选择。
        if (via === 'no-api' && needSvg && i === 0) {
          const deadline = Date.now() + JSAPI_ATTACH_WAIT_MS;
          while (Date.now() < deadline) {
            await delay(JSAPI_ATTACH_POLL_MS);
            try {
              via = await tryInjectViaJsApi(html, name, { [paramKey]: html });
            } catch (e) {
              via = 'fail';
            }
            if (via !== 'no-api') break;
          }
          if (via === 'no-api') {
            console.warn('[mp-injector] 等待官方 JSAPI 超时（' + JSAPI_ATTACH_WAIT_MS + 'ms）');
          }
        }

        if (via === 'timeout') {
          // 超时 ≠ 失败：页面里的 invoke **可能还在飞**。先等迟到落地；
          // 落地就停，未落地也必须停——下一条接口 mp_editor_set_content
          // 是替换语义，会和迟到的追加撞成「先追加、再替换」，正文两份。
          steps.push('【第 3 条路】' + name + ' / ' + paramKey + ' → timeout');
          const waitMs = lateWaitMs();
          const late = await waitForLateLanding(html, before, waitMs, beforeLocalLen);
          if (late.landed) {
            landed = true; landedRoute = 3;
            landedVia = '官方 JSAPI · ' + name + '（超时后迟到落地）';
            landedEvidence = late.detail;
            lastInjectLateLanding = { api: name, waitedMs: late.waitedMs };
            break;
          }
          timedOutUnlanded = true;
          timedOutWaitMs = waitMs;
          steps.push('【第 3 条路】' + name + ' / ' + paramKey + ' → 超时且 ' + waitMs + 'ms 内未落地');
          break;
        }

        if (via !== 'ok') {
          steps.push('【第 3 条路】' + name + ' / ' + paramKey + ' → ' + via);
          continue;
        }
        // 接口回了成功，但**要核对正文**：接口说成功不等于内容落地。
        await delay(settleMs());
        const after = await readBodySnapshot();
        const verdict = judgeWrite(html, before, after, '接口 ' + name + '，参数键 ' + paramKey, true);
        steps.push('【第 3 条路】' + name + ' / ' + paramKey + ' → ' + verdict.detail);
        if (verdict.ok) {
          landed = true; landedRoute = 3; landedVia = '官方 JSAPI · ' + name;
          landedEvidence = verdict.detail;
        }
      }
    }

    if (landed) {
      // 额外核对：正文里的 SVG 数量不能比产物少——execCommand 那种
      // 「文字摊平成正文、图竖排、交互全失效」的静默坏内容就是这么漏过去的。
      const svgVerdict = await verifyInjected(html);
      if (svgVerdict && svgVerdict.duplicate) lastInjectDuplicate = true;
      lastInjectPath = '第 ' + landedRoute + ' 条路 · ' + landedVia + '｜' + landedEvidence
        + (svgVerdict && svgVerdict.detail ? '｜' + svgVerdict.detail : '');
      return true;
    }

    // 超时且等完迟到落地窗口仍未落地：**到此为止**。继续走 execCommand 或
    // 下一条接口，就是在「可能还在飞的追加」之后再写一次——正文两份。
    if (!landed && timedOutUnlanded) {
      lastInjectPath = '失败：官方接口超时且 ' + timedOutWaitMs + 'ms 内未落地，已停止后续写入以免重复｜' + steps.join('｜');
      return false;
    }

    // 含 SVG 交互的产物**绝不能走回退路径**（见下面的说明）。
    if (needSvg) {

      // ★ 回退路径的致命限制：execCommand 走 ProseMirror 的 schema 解析，
      //   schema 不认 <svg> → 整棵 SVG 子树被丢弃（真机实测：注入前
      //   svg 5 / foreignObject 17 / animate 19，插入后全部归零）。
      //
      //   所以**含 foreignObject / SMIL 的产物不能走这条路** ——
      //   走过去会静默产出「文字摊平成正文、图竖排、交互全失效」的内容。
      //
      //   这里主动拦下并报错，而不是让它悄悄变成一份坏内容。
      //   （这条限制曾以「产物级警告」的形式出现在校验器里，
      //     但它其实是**运行时状态**——作者无法自行处理，
      //     挂在那里只是噪音。现在放在它真正该在的地方。）
      // 报错文案里必须带**证据**：官方接口的原始回执（errCb 说了什么）、
      // 每一步的过程、以及页面主世界看到的 API 表面。以前这里只有一句
      // 「JSAPI 不可用」，把参数不对 / isNew=false / 接口不存在 / 超时
      // 四种完全不同的原因盖成了一种，排查只能靠猜。
      const apiDump = await collectPageApiDump();
      const err = new Error(
        '写入通道（组件 setContent / ProseMirror dispatch / 官方 mp_editor_* invoke）'
        + '未能注入含 SVG 交互的内容：'
        + '回退路径（execCommand）会被微信编辑器的 schema 丢弃整棵 SVG 子树。'
        + '｜过程：' + steps.join(' ｜ ')
        + '｜官方调用原文：' + jsApiTraceText(2500)
        + (apiDump ? '｜页面 API 表面：' + apiDump : '｜页面 API 表面：未取到（页面 CSP 挡住内联探测）'));
      console.error('[mp-injector]', err.message);
      throw err;
    }

    // ④ 回退路径：execCommand。已知会丢 SVG 子树，所以只走到这一步的产物
    //    一定不含 SVG 交互（上面 needSvg 已经拦下并抛错）。
    //    这一步同样要核对正文——回退路径历史上「返回 true 但正文没变」。
    const beforeFallback = await readBodySnapshot();
    const pm = findEditor();
    if (!pm) {
      lastInjectPath = '失败：找不到编辑器正文区';
      return false;
    }
    // 回退写入前最后查一次：正文里已经有这篇就零写入返回，绝不再追加一份。
    if (skipIfAlreadyInBody(html)) return true;

    // 真实微信编辑器（ProseMirror）里，只调 focus() 不够：拿不到编辑区内的选区时
    // execCommand('insertHTML') 写进去的内容会被编辑器状态覆盖掉。
    // 真实后台验收（tools/real-mp-verify.js）实测：不建选区 → 写入 1744 字节，
    // 刷新状态后只剩占位符；建了选区 → 内容持久。
    //
    // 所以这里显式：聚焦 → 把选区放到编辑区末尾 → 再插入。
    // 末尾而不是开头，是为了「追加」语义：已有正文时不该把新内容插到最前面。
    try { if (typeof pm.focus === 'function') pm.focus(); } catch (e) {}

    let placed = false;
    try {
      const sel = window.getSelection();
      const range = document.createRange();
      range.selectNodeContents(pm);
      range.collapse(false);     // 折叠到末尾
      if (sel) { sel.removeAllRanges(); sel.addRange(range); placed = true; }
    } catch (e) {
      // 某些环境下 Selection API 受限，退化为只 focus（至少不抛错）
    }

    const ok = document.execCommand('insertHTML', false, html);

    // 兜底：execCommand 在部分场景静默失败（返回 false 或没写入）。
    // 那时直接拼 DOM——虽然丢了 undo 栈，但内容确实进去了，
    // 比「用户以为注入了其实没有」好得多。
    if (!ok || !placed) {
      try {
        if (pm.innerHTML.indexOf(html.slice(0, 40)) === -1) {
          const tmp = document.createElement('div');
          tmp.innerHTML = html;
          while (tmp.firstChild) pm.appendChild(tmp.firstChild);
        }
      } catch (e) { /* 兜底也失败就交给上层报告 */ }
    }

    pm.dispatchEvent(new Event('input', { bubbles: true }));

    // 回退路径同样要核对正文：「execCommand 返回 true」不等于内容落地。
    await delay(editorOpAvailable ? 600 : 0);
    const afterFallback = await readBodySnapshot();
    const fallbackVerdict = judgeWrite(html, beforeFallback, afterFallback,
      '回退路径 execCommand(insertHTML)');

    // 「注入后长度没变」也可能是**内容本来就在里面**（重复注入同一篇）。
    // 这种情况下 DOM 里已经读得到产物——不算失败。
    let fallbackOk = fallbackVerdict.ok;
    let fallbackDetail = fallbackVerdict.detail;
    if (!fallbackOk) {
      try {
        if (String(pm.innerHTML || '').indexOf(String(html).slice(0, 40)) >= 0) {
          fallbackOk = true;
          fallbackDetail += '，但正文里已有该内容（重复注入，未重复写入）';
        }
      } catch (e) {}
    }

    // 走了回退：回执里必须写明「走了回退」，否则「已注入」会被误读成
    // 「官方 JSAPI 通道正常」——两者对含 SVG 的产物是天壤之别。
    if (!fallbackOk) {
      lastInjectPath = '失败：第 4 条路 execCommand 回退后正文没有变化｜' + fallbackDetail;
      return false;
    }
    lastInjectPath = '第 4 条路 · 回退路径 execCommand(insertHTML)｜' + fallbackDetail;
    return true;
  }

  // ── 注入后的核对 ──
  //
  // 官方接口回「成功」不等于内容落地了。读回正文看一眼：
  //   · 读不回（get_content 不可用）→ 不判失败（没证据不等于有罪）；
  //   · 正文里 <svg> 比产物里少 → 判失败（这就是 execCommand 那种
  //     「文字摊平成正文、图竖排、交互全失效」的静默坏内容）。
  async function verifyInjected(html) {
    // 编辑器可能还在异步处理刚插进去的内容，先给它一点时间。
    await delay(editorOpAvailable ? 600 : 0);
    const content = await readEditorContent();
    if (content == null) return { ok: true, detail: '读不回正文（跳过核对）' };
    const wantSvg = countMatches(html, /<svg\b/gi);
    const gotSvg = countMatches(content, /<svg\b/gi);
    if (wantSvg > 0 && gotSvg < wantSvg) {
      return { ok: false, detail: '正文里 SVG 数量对不上：产物 ' + wantSvg + ' 个，正文 ' + gotSvg + ' 个' };
    }
    // 通过后追加查重：原来的判据只防「少了」，防不住「多了」——正文两份时
    // SVG got/want 是 86/43，照样通过。取各段样本出现次数的最小值：单份正文
    // 里 head 自然重复（长标题）不会被误判，只有每段都出现 N 次才是 N 份。
    const bodyText = textOfHtml(content);
    const fp = articleFingerprint(html);
    const copies = fingerprintCopyCount(bodyText, fp);
    const svgDoubled = wantSvg > 0 && gotSvg >= wantSvg * 2;
    if (copies > 1 || svgDoubled) {
      const n = copies > 1 ? copies : Math.max(2, Math.floor(gotSvg / Math.max(1, wantSvg)));
      return {
        ok: true, duplicate: true,
        detail: '正文已核对（SVG ' + gotSvg + '/' + wantSvg + '）｜⚠ 正文里出现 ' + n + ' 份'
      };
    }
    return { ok: true, detail: '正文已核对（SVG ' + gotSvg + '/' + wantSvg + '）' };
  }

  function countMatches(hay, re) {
    const s = String(hay || '');
    const flags = re.flags && re.flags.indexOf('g') >= 0 ? re.flags : (re.flags || '') + 'g';
    const r = new RegExp(re.source, flags);
    let n = 0;
    let m;
    while ((m = r.exec(s)) !== null) {
      n++;
      if (m.index === r.lastIndex) r.lastIndex++;
    }
    return n;
  }

  // ── 页面主世界的 API 表面 dump ──
  //
  // content script 在**隔离世界**，读不到页面挂的 window.__MP_Editor_JSAPI__。
  // 常规做法是让 service worker 用 chrome.scripting.executeScript({world:'MAIN'})
  // 去读（service-worker.js 的 probeEditorApiInMainWorld），但那条路要**重载
  // 扩展**才生效。这里用「往页面里插一段 <script>」的办法，在**不重载扩展**
  // 的前提下拿到同样的信息：插进去的脚本跑在主世界，把结果写进 <html> 的
  // data 属性（DOM 是两个世界共享的），content script 再读回来。
  //
  // 页面 CSP 挡住内联脚本时这条路走不通——那就只剩 service worker 那条。
  function collectPageApiDump() {
    return new Promise(function (resolve) {
      let settled = false;
      const done = function (v) { if (settled) return; settled = true; resolve(v); };
      const ATTR = 'data-mpi-apidump';
      try {
        const el = document.documentElement;
        if (!el) { done(null); return; }
        const cached = el.getAttribute(ATTR);
        if (cached) { done(cached); return; }
        const s = document.createElement('script');
        s.textContent = '(' + pageApiDumpFn.toString() + ')();';
        (document.head || el).appendChild(s);
        setTimeout(function () {
          try { s.remove(); } catch (e) {}
          done(el.getAttribute(ATTR) || null);
        }, 400);
      } catch (e) {
        done(null);
      }
    });
  }

  // 在**页面主世界**执行：dump 官方 JSAPI 的真实方法名与签名。
  //
  // 必须是自包含函数（会被 toString() 后注入页面执行），不能引用外层作用域。
  function pageApiDumpFn() {
    var out = { url: String(location.href || '').slice(0, 200) };
    function dumpObj(obj) {
      var rec = { type: typeof obj };
      if (obj == null || (typeof obj !== 'object' && typeof obj !== 'function')) return rec;
      var own = [];
      try { own = Object.getOwnPropertyNames(obj); } catch (e) { own = []; }
      rec.own = own.slice(0, 80);
      rec.ownCount = own.length;
      var protos = [];
      try {
        var p = Object.getPrototypeOf(obj);
        var lv = 0;
        while (p && lv < 3) {
          var pn = [];
          try { pn = Object.getOwnPropertyNames(p); } catch (e) { pn = []; }
          protos.push({ level: lv, count: pn.length, names: pn.slice(0, 60) });
          p = Object.getPrototypeOf(p);
          lv++;
        }
      } catch (e) {}
      rec.protos = protos;
      var methods = {};
      var seen = {};
      var re = /insert|html|content|set|editor|invoke|api|body|append|cover|selection|ready|on$/i;
      function collect(names) {
        names.forEach(function (n) {
          if (seen[n]) return;
          seen[n] = 1;
          if (!re.test(n)) return;
          var v;
          try { v = obj[n]; } catch (e) { methods[n] = { t: 'throw' }; return; }
          var t = typeof v;
          var m = { t: t };
          if (t === 'function') { try { m.len = v.length; } catch (e) {} }
          methods[n] = m;
        });
      }
      collect(own);
      protos.forEach(function (l) { collect(l.names); });
      rec.methods = methods;
      return rec;
    }
    var names = ['__MP_Editor_JSAPI__', '__MpEditor', 'wx', '$EDITORUI', 'editorVarGlobal',
      'JSAPIEventCallbackMap', '__mpTitleEditor', 'MP_MENU'];
    out.objects = {};
    names.forEach(function (n) {
      try { out.objects[n] = dumpObj(window[n]); } catch (e) { out.objects[n] = { error: String(e && e.message) }; }
    });
    try {
      var m = window.JSAPIEventCallbackMap;
      out.eventMapKeys = (m && typeof m === 'object') ? Object.keys(m).slice(0, 60) : null;
    } catch (e) {}
    try {
      document.documentElement.setAttribute('data-mpi-apidump', JSON.stringify(out));
    } catch (e) {}
  }

  // ── Replace image URLs ──
  // The replacement is a plain string, so a CDN url containing '$&' or '$1'
  // would be expanded by String.replace. A replacer function keeps it verbatim.
  //
  // Two further realities the naive string form missed:
  //  1. classifyImages reads src via DOMParser#getAttribute, which decodes
  //     entities. The html being patched is serialized text, where '&' is
  //     written '&amp;'. So "...?wx_fmt=png&wxfrom=5" never matched.
  //  2. The attribute may be single-quoted or unquoted.
  // escapeRe / escapeHtml 定义在文件顶层（见「── Image Classifier ──」附近），
  // 提到顶层是为了让 tests/extract.js 能把它们抽进 _extracted.js ——
  // 那里的抽取器只认顶格声明，IIFE 内部（带缩进）的函数它找不到。

  // 把 html 里 background-image:url(原图) 里的地址换成 CDN 地址。
  //
  // 单独成函数有两个原因：
  //   ① 可被 tools/build-core-script.js 抽取后单独测试；
  //   ② 逻辑独立，读起来清楚。
  //
  // 覆盖三种写法（原图可能带单引号、双引号，或无引号）：
  //   background-image:url(a.png)
  //   background-image:url("a.png")
  //   background-image:url('a.png')
  // 引号形态原样保留（\2 回引保证成对），不强行抹掉。
  //
  // **多背景声明**（逗号分隔的第二个 url）同样要换（2026-11-09 修）：
  //   background-image:url(封面),url(全图)
  // 见下面 replaceBgImageUrls 里的说明——不再要求 url( 紧挨 background-image:。
  //
  // ★ 为什么不再把原图编进正则（2026-11-06 修，注入卡死的根因）★
  // 旧写法用 new RegExp('...' + escapeRe(orig) + '...') 把原图嵌进
  // pattern。data URI 内联版的原图可达 1MB（723KB 的 PNG base64 后约
  // 964KB，attr() 还会把它复制三份）——V8 直接抛
  // "Invalid regular expression"（本机实测 75ms 抛）。这个调用点在
  // 注入 click handler 的 try 外面，一抛就是 unhandled rejection，
  // hideProgress() 永不执行 → 进度条永久停在「正在注入...」。
  // 现在改成通用匹配器：只认 url() 结构，值交给 replacer 查表，
  // 原图多大都无所谓。
  //
  // replacer(从 html 捕获到的原值) 的约定：
  //   · 返回字符串 → 换成它（插入前做 &amp; 实体转义，见下）
  //   · 返回 null   → 保持原样（这张图不归本次批次管）
  //   · 返回 ''     → 涂空 url（上传失败的背景图：保留元素与占位底色，
  //                   块的高度还在，只是不再显示破图）
  function replaceBgImageUrls(html, replacer) {
    // 形态覆盖：url(值) / url("值") / url('值')，引号可留空白。
    // \2 回引保证引号成对；值里不允许再出现引号或右括号。
    // [^"')]+ 至少要一个字符 → url() 空值不匹配：上传失败涂空后的
    // url() 不会被第二次处理（否则查表 miss 还好，命中了反而会插图）。
    //
    // ★ 为什么不再要求 url( 前面紧挨着 background-image:（2026-11-09 修）★
    // 多背景声明只有第一个 url 满足那个前缀：
    //   background-image:url(封面),url(全图)
    // 第二个 url 前面是 "),"，带前缀的正则匹配不到它 → 那个 data: 地址
    // 原样留在 html 里 → findLeftoverDataUris 数到 1 处 → 明明图片全部上传
    // 成功，注入却被守卫误拦（mpdesign 的 clip-reveal 组件正是这个形态）。
    // 所以现在**逐个 url(…) 查表**，不认前缀。
    //
    // 逐个查表为何安全：replacer 是查表函数，未命中返回 null → 原样返回
    // 匹配串。所以 url(#fragment)、普通外链、url() 空值、微信自己的
    // 图标 url(data:image/svg+xml,…) 都不会被改写。
    const re = /(url\(\s*)(["']?)([^"')]+)(\2)(\s*\))/gi;
    return html.replace(re, function (m, pre, q, val, _q2, post) {
      // 值两侧可能带空白（贪婪匹配会把 url( B ) 的尾空格吃进 val），
      // 查表前先 trim —— 上传映射的键是原串，带空格的键永远查不到。
      const cdn = replacer(val.trim());
      if (cdn === null || cdn === undefined) return m;
      // 插入的 CDN 地址必须做 **HTML 实体转义**。
      //
      // 微信的 CDN 地址形如 …/640?wx_fmt=png&from=appmsg，里面的 & 若是裸的，
      // 在 style="…" 属性里会被 HTML 解析器当成实体起始符 —— 微信的解析器
      // 可能据此提前截断属性，background-image 随之失效，图片就整块不显示
      // （真机现象：面板显示「已上传」，编辑器里图却不见了）。
      //
      // sanitizeSVG 那一步会把 & 转成 &amp;，但替换发生在它之后，
      // 直接塞原串会把转义又抹掉 —— 所以这里补上。
      const esc = String(cdn).replace(/&/g, '&amp;');
      // 值两侧的空白原样保留（url( B ) → url( CDN )）。
      const lead = val.slice(0, val.length - val.trimStart().length);
      const tail = val.slice(val.trimEnd().length);
      return pre + q + lead + esc + tail + q + post;
    });
  }

  // 注入前的最后一道闸：替换之后 HTML 里若还留着 data: 图片地址，说明有图
  // 没换成 CDN 地址（上传失败或漏分类）。这种 HTML 进微信编辑器=事故：
  // 微信剥掉 data: 地址 → 图全黑；兆级体积直接把插入截断 → 后面章节整块
  // 消失（2026-11-07 真机：16 张图全败，3.6MB 进去只剩 2 个区块）。
  // 宁可拦住并说清楚，不要静默产出一篇坏文章。
  // 返回 null = 放行；返回字符串 = 拦住原因（含剩余处数）。
  function findLeftoverDataUris(html) {
    const s2 = String(html);
    const n = (s2.match(/data:image/gi) || []).length;
    if (n === 0) return null;
    // 附首个残留处**前** 40 字符：只看「还有 N 处」无法判断是哪种写法漏了
    // （多背景第二个 url？srcset？内联 style？），带片段一眼能定位。
    const hit = /data:image/i.exec(s2);
    const idx = hit ? hit.index : 0;
    const ctx = s2.slice(Math.max(0, idx - 60), idx).replace(/\s+/g, ' ').trim();
    return n + ' 处图片未上传成功（还是 data: 地址），已停止注入（首个残留处前文：…'
      + ctx + '）';
  }

  function replaceImageUrls(html) {
    let result = html;
    const DQ = String.fromCharCode(34);
    const SQ = String.fromCharCode(39);

    // 查表帮手：html 里捕获到的值可能是实体转义形态（sanitizeSVG 把 &
    // 变成 &amp;），而 map 的键是原串——两种形态都要试。
    // 返回 undefined 表示两张表都没命中。
    const lookup = (val) => {
      if (uploadedUrlMap.has(val)) return uploadedUrlMap.get(val);
      const un = unescapeHtml(val);
      if (un !== val && uploadedUrlMap.has(un)) return uploadedUrlMap.get(un);
      return undefined;
    };
    const failedHit = (val) =>
      uploadedFailed.has(val) || uploadedFailed.has(unescapeHtml(val));

    // ① <img src="…">：一遍过所有 img 标签，查表决定 换址 / 删除 / 不管。
    //   ★ 同样不把原图编进正则（理由见 replaceBgImageUrls 头注释）★
    //   <img\b 而不匹配 <image：SVG 的 <image> 用 href 且被微信禁掉，
    //   不归这条路径管；\b 保证 <image>、<imgx> 都不会误中。
    if (uploadedUrlMap.size || uploadedFailed.size) {
      const srcRe = /\ssrc\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/i;
      result = result.replace(/<img\b[^>]*>/gi, function (tag) {
        const m = tag.match(srcRe);
        if (!m) return tag;
        let val = m[1];
        const q = val.charAt(0);
        if (q === DQ || q === SQ) val = val.slice(1, -1);
        const cdn = lookup(val);
        if (cdn !== undefined) {
          const cq = (q === DQ || q === SQ) ? q : DQ;
          // 替换串用函数返回：CDN 地址里的 $& / $1 不会被 String.replace
          // 展开（旧代码同款教训，见文件顶部 replaceImageUrls 段注释）。
          return tag.replace(srcRe, function () {
            return ' src=' + cq + escapeHtml(cdn) + cq;
          });
        }
        // 上传失败的图：整标签删掉（留着就是一块永远加载不出来的破图）
        if (failedHit(val)) return '';
        return tag;
      });
    }

    // ② background-image:url(…) —— skill 生成的图片走这条路径
    //    （<foreignObject> 被微信展平成正文，SVG <image href> 又被禁）。
    //    漏了它，上传过的图仍以原始外链进微信。
    if (uploadedUrlMap.size) {
      result = replaceBgImageUrls(result, function (val) {
        const cdn = lookup(val);
        return cdn === undefined ? null : cdn;
      });
    }
    if (uploadedFailed.size) {
      // background-image 也要处理：上传失败的背景图若留着，会变成一块
      // 永远加载不出来的空白（用户看到「排版坏了」）。把失败地址换成空 url ——
      // 保留元素与占位底色，块的高度还在，只是不再显示破图。
      result = replaceBgImageUrls(result, function (val) {
        return failedHit(val) ? '' : null;
      });
    }

    // 兜底：按**已知原值**做字面替换。
    //
    // 正则只认 url(...) / src="..." 这两种结构，但真实稿件里同一个 data URI
    // 可能出现在别的形态里（多背景第二段、被实体转义过、或经过 sanitize 后
    // 结构变了）。那种「14 张全传成功、正文还剩 1 处 data:」的拦截就是这里漏的
    // （2026-11-10 Zigzag 真机，前文以 "),url(" 结尾）。
    // 这里对每个成功上传的原值做一次精确替换：命中即换，不命中不动，
    // 不会误伤别的地址。
    if (uploadedUrlMap.size) {
      uploadedUrlMap.forEach(function (cdn, original) {
        if (!original || !cdn) return;
        if (result.indexOf(original) < 0) return;
        result = result.split(original).join(escapeHtml(cdn));
      });
    }
    return result;
  }

  // ── Render image list ──
  // Kept as the named entry point the upload paths call; it derives the row
  // set from state and hands it to render(), which owns the DOM.
  function renderImageList() { updateView(); }

  function resetState() {
    rawHtml = ''; processedHtml = ''; classified = null;
    uploadedUrlMap = new Map(); uploadedFailed = new Set(); injected = false;
    injecting = false;
    svgWarnings = [];
    // 合规结果也要清：否则上一份 HTML 的检查结论会挂在新内容上，
    // 用户改对了问题却还看到旧警告。清空后 processHtmlInput 会重新自查。
    compliance = { errors: [], warnings: [] };
    hideProgress();
    updateView();
  }

  // ── Event Listeners ──

  console.log('[mp-injector] attaching event listeners');

  // HTML input - use MutationObserver for reliability across worlds
  let inputDebounce = null;
  const observer = new MutationObserver(() => {
    if (inputDebounce) clearTimeout(inputDebounce);
    inputDebounce = setTimeout(() => {
      console.log('[mp-injector] textarea changed, value length:', htmlInput.value.length);
      processHtmlInput(htmlInput.value);
    }, 300);
  });
  observer.observe(htmlInput, { attributes: true, childList: true, characterData: true, subtree: true });

  // Also listen for input events as backup
  htmlInput.addEventListener('input', () => {
    if (inputDebounce) clearTimeout(inputDebounce);
    inputDebounce = setTimeout(() => {
      processHtmlInput(htmlInput.value);
    }, 300);
  });

  // Listen for postMessage from page context (for debugging/external trigger)
  window.addEventListener('message', (e) => {
    if (e.data && e.data.type === 'mp-injector-html') {
      htmlInput.value = e.data.html || '';
      processHtmlInput(htmlInput.value);
    }
  });

  // Keyboard shortcut
  htmlInput.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      if (!injectBtn.disabled) injectBtn.click();
    }
  });

  // Inject button
  injectBtn.addEventListener('click', async () => {
    if (injected) {
      // Clear editor
      const pm = findEditor();
      if (pm) {
        pm.innerHTML = '<section><span leaf=""><br class="ProseMirror-trailingBreak"></span></section>';
        pm.dispatchEvent(new Event('input', { bubbles: true }));
      }
      resetState();
      htmlInput.value = '';
      titleInput.value = '';
      showToast('已清空编辑器');
      return;
    }

    if (!processedHtml) return;

    injecting = true;
    updateInjectButton();          // 立刻禁用并换成「注入中…」
    showProgress('正在注入...', 50);

    const finalHtml = replaceImageUrls(processedHtml);
    // 注入前守卫：还有 data: 图没换成 CDN 地址就拦住（见 findLeftoverDataUris）。
    // 放行只会得到一篇图全黑、内容被截断的坏文章——那是 2026-11-07 的真机事故。
    const leftover = findLeftoverDataUris(finalHtml);
    if (leftover) {
      hideProgress();
      injecting = false;
      updateInjectButton();
      showToast(leftover + '。请重试上传，或改用 cli.js push（图片零 Base64）', 'error');
      return;
    }
    // Title is applied before the body: a missing textarea should not
    // abort the injection.
    const wantTitle = (titleInput.value || '').trim();
    if (wantTitle) setTitle(wantTitle);

    // injectHTML 会在「JSAPI 不可用 + 产物含 SVG 交互」时抛错
    // （回退路径会被微信 schema 丢弃整棵 SVG）。这里必须接住，
    // 否则会变成未处理的 Promise rejection —— 用户只看到控制台报错，
    // 面板上毫无反馈。
    let success = false;
    let injectError = null;
    try {
      // 与 injectNow 共用串行锁：按钮路径与自动填入 / popup 并发时不能同时写。
      success = await withInjectLock(function () { return injectHTML(finalHtml); });
    } catch (e) {
      injectError = e;
      console.error('[mp-injector] 注入失败：', e && e.message);
    } finally {
      // 无论成功、失败还是抛错，都必须解锁按钮，否则面板永远停在「注入中…」。
      injecting = false;
    }

    hideProgress();

    if (success) {
      injected = true;
      const uploaded = uploadedUrlMap.size;
      const failed = uploadedFailed.size;
      if (uploaded > 0 && failed === 0) showToast(`注入成功！${uploaded} 张图片已上传`);
      else if (uploaded > 0 && failed > 0) showToast(`已注入，${failed} 张图片失败`, 'error');
      else showToast('注入成功！');
      updateInjectButton();
    } else {
      showToast(
        injectError ? ('注入失败：' + injectError.message) : '注入失败，未找到编辑器',
        'error');
      updateInjectButton();
    }
  });

  // Clear button
  clearBtn.addEventListener('click', () => {
    titleInput.value = '';
    htmlInput.value = '';
    resetState();
  });

  // 从文件导入 HTML
  //
  // 交互对齐微信官方的「导入文档」：选一个文件 → 内容读进编辑器 → 走同一条
  // 处理管线（CSS 内联化 / SVG 净化 / 图片分类）。用户手上通常是 skill 产出的
  // 那份 .html 文章页，而不是一段复制来的代码。
  //
  // 读文件用 FileReader.readAsText 而不是 fetch(URL.createObjectURL(...))：
  // 前者不依赖 blob URL 的生命周期，也不需要额外的权限。
  $('mpi-import-html-btn').addEventListener('click', () => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.html,.htm,text/html';
    input.onchange = async () => {
      const file = (input.files || [])[0];
      if (!file) return;

      showProgress('正在读取 ' + file.name + '...', 0);
      try {
        const text = await readFileAsText(file);
        hideProgress();
        if (!text) {
          showToast('文件读取失败：' + file.name, 'error');
          return;
        }
        // 空的（只有 BOM 或纯空白）当没读到，别把面板清空成一句话。
        if (!text.trim()) {
          showToast('文件是空的：' + file.name, 'error');
          return;
        }
        htmlInput.value = text;
        // 走与粘贴完全相同的管线：processHtmlInput 会做 CSS 内联化、SVG 净化、
        // 图片分类。这里必须 await，否则用户点「注入到正文」时会拿到旧状态。
        await processHtmlInput(text);
        showToast('已导入 ' + file.name + '（' + text.length + ' 字符）', 'success');
      } catch (e) {
        hideProgress();
        showToast('导入失败：' + (e && e.message ? e.message : e), 'error');
      }
    };
    input.click();
  });

  // Upload local images
  $('mpi-upload-local-btn').addEventListener('click', async () => {
    if (!classified || !classified.local.length) return;

    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = true;
    input.accept = 'image/*';
    input.onchange = async () => {
      const files = Array.from(input.files || []);
      if (!files.length) return;

      showProgress('正在读取图片...', 0);

      for (const img of classified.local) {
        if (uploadedUrlMap.has(img.originalSrc) || uploadedFailed.has(img.originalSrc)) continue;
        const file = files.find(f => f.name === img.filename);
        if (!file) continue;

        // readFileAsDataUrl resolves to { dataUrl, mimeType }, not to the
        // dataURL string itself. Passing the whole object down made every
        // local upload fail: atob() received '[object Object]'. Destructure.
        const read = await readFileAsDataUrl(file);
        if (!read || !read.dataUrl) continue;
        const dataUrl = read.dataUrl;
        const mimeType = read.mimeType || file.type || 'image/png';

        const cached = await getCacheItem(img.filename);
        if (cached) {
          uploadedUrlMap.set(img.originalSrc, cached.cdnUrl);
        } else {
          const cdnUrl = await uploadImage(dataUrl, mimeType);
          if (cdnUrl) { await setCacheItem(img.filename, cdnUrl, ''); uploadedUrlMap.set(img.originalSrc, cdnUrl); }
          else { uploadedFailed.add(img.originalSrc); }
        }
        renderImageList();
      }

      hideProgress();
      updateView();
      updateInjectButton();
    };
    input.click();
  });

  // Skip local images
  $('mpi-skip-local-btn').addEventListener('click', () => {
    for (const img of classified.local) {
      if (!uploadedUrlMap.has(img.originalSrc) && !uploadedFailed.has(img.originalSrc)) {
        uploadedFailed.add(img.originalSrc);
      }
    }
    updateView();
  });

  // Collapse button
  // 面板标题栏上的「−」：收起面板浮层（等价于点工具条按钮收起）。
  // 折叠内容区与「关掉面板」是两件事：
  //   折叠 = 面板还在，内容区收起（下次展开还留着已填的内容）
  //   关闭 = 整个浮层收起（工具条上只剩一个按钮）
  // 工具条按钮负责「展开」，这里负责「关掉」，两者互为逆操作。
  $('mpi-collapse-btn').addEventListener('click', () => {
    uiOpen = false;
    updateView();
  });

 // Clear the uploaded-image cache (replaces the popup's clear-cache button).
 $('mpi-clear-cache-btn').addEventListener('click', () => {
   try {
     chrome.storage.local.remove('mp_injector_uploaded_images', function () {
       cacheCount = 0;
       updateView();
       showToast('图片缓存已清空', 'success');
     });
   } catch (e) {
     showToast('清空缓存失败：' + (e && e.message), 'error');
   }
 });

 // Settings button - toggle the inline settings section.
 // 早期版本点开扩展弹窗（chrome.action.openPopup）。既然面板已经内嵌在编辑器版面里，
 // 设置也应该在同一块版面里展开，而不是弹出一个独立窗口。
 $('mpi-settings-btn').addEventListener('click', () => {
   uiSettingsOpen = !uiSettingsOpen;
   updateView();
 });

  // 工具条按钮：点开/收起面板浮层。
  // 这是「融入工具条」之后的唯一常驻入口——面板本身是挂在按钮下方的浮层，
  // 按钮才是留在工具条上的那个东西。
  $('mpi-toggle-btn').addEventListener('click', () => {
    uiOpen = !uiOpen;
    try { chrome.storage.local.set({ mp_injector_panel_open: uiOpen }); } catch (e) {}
    updateView();
  });

  // 窗口尺寸变了要重新钳制面板：窄窗口下展开的面板会被挤出视口，
  // 用户把窗口拉宽/拉窄后面板应该跟着回到可见位置。
  window.addEventListener('resize', () => {
    if (uiOpen) clampPanelToViewport();
  });

  // ── 面板自动调起 ──
  // 早期版本是纯浮层：用户要点扩展图标、开面板、粘 HTML、点注入。
  // 现在面板内嵌在编辑器版面里，并且**进页面就展开**——
  // 「自动调起」有两层含义，这里都实现了：
  //   ① 面板自动出现（不需要点扩展图标）
  //   ② 有待注入的产物时自动接收并可一键注入
  //
  // 浮层时代的拖动（mousedown/mousemove 改 right/top）已移除：
  // 内嵌后位置由页面布局决定，拖动既无意义也会把面板拖出编辑区。
  const header = root.querySelector('.mpi-header');

  // 面板默认展开（自动调起）。用户手动关掉后记住这个选择，
  // 下次进页面不再强制弹出——但有内容送进来时会自动展开。
  const OPEN_KEY = 'mp_injector_panel_open';
  try {
    chrome.storage.local.get(OPEN_KEY, function (result) {
      if (result && result[OPEN_KEY] === false) {
        uiOpen = false;
        updateView();
      }
    });
  } catch (e) {}

  // 设置区要展示已缓存的图片数，启动时读一次。
  try {
    chrome.storage.local.get(CACHE_KEY, function (result) {
      const cache = (result && result[CACHE_KEY]) || {};
      cacheCount = Object.keys(cache).length;
      updateView();
    });
  } catch (e) {}

  // ── 自动存草稿（网页「一键发布」入口：槽里 saveDraft:true）──────────
  //
  // 链路：网页预览页的按钮（plugin/page/bridge.js 的 onImport）发
  //   {type:'mpImport', payload:{html, title, saveDraft:true}}
  // → SW 的 normalizeImportOpts 把它归一成 opts → handleImport 写进产物槽
  //   → 本文件注入正文成功后调 maybeSaveDraft()。
  //
  // 三条硬约束（按重要性排）：
  //
  //   ① **只点保存类按钮，绝不点发表类**。白名单只有「保存为草稿 / 存草稿 /
  //      保存」三个**精确**文案；黑名单是「发表 / 群发 / 预览 / 发布 / 上线 /
  //      提交 / 发送」——文案里出现任何一个就直接淘汰，哪怕它以「保存」开头。
  //      真实后台底部操作条里并存着「保存并群发」「预览并发表」这类二合一
  //      按钮，用「包含保存」去匹配就可能点成一次**群发**，而群发不可撤销
  //      （粉丝立刻收到）。所以这条宁可漏点，不可点错。
  //   ② **点不动绝不连坐注入**。找不到按钮 / 点击抛错 / 等超时，都只回报
  //      一句「正文已填入，自动存草稿未完成」，注入本身的结论一个字不改
  //      ——两个结果各走各的通道（reportDraftResult vs reportSaveDraftResult）。
  //   ③ **一个槽只点一次**。SPA 重渲染、重复消息、恢复路径重放都会让同一篇
  //      稿子再走到这里；重复点会让用户看到多个草稿副本。
  //
  // 为什么只在编辑器页点：content script 匹配整个 mp.weixin.qq.com 源，
  // 主页 / 草稿箱 / 素材库也会加载它。那些页面没有底部操作条，
  // 在那里「找一个像保存的按钮点一下」就是在乱点。
  //
  // 为什么不承诺「保存成功」：微信点完「保存为草稿」不弹 toast、不跳转、
  // 按钮也不一定置灰，**没有可靠的完成信号**。任何「确认已保存」的判据都是
  // 猜，所以这里只承诺「我点了这个按钮」，观察到的页面变化写进 detail 附注。

  // 白名单文案：**精确等于**才认（不是包含）。顺序即优先级。
  const SAVE_DRAFT_LABELS = ['保存为草稿', '存草稿', '保存'];

  // 黑名单子串：命中任何一个就**一律不点**。
  const SAVE_DRAFT_FORBIDDEN = ['发表', '群发', '预览', '发布', '上线', '提交', '发送'];

  // 底部操作区的**已知容器**。真实后台的三个 pageAction 按钮
  // （保存为草稿 / 预览 / 发表）在同一个容器里（docs/DOM_ANALYSIS.md §三
  // 「保存草稿 | button | pageAction」）。
  //
  // 为什么仍然需要全文兜底：这张表是按类名硬记的，微信改一次版就可能整表
  // 失效；表失效时退回「全文精确文案 + 可见性 + 排除名单」——安全性靠
  // 白/黑名单兜，不靠容器名。
  const SAVE_DRAFT_SCOPES = [
    '.page_action', '.appmsg_edit_action', '#js_action_box',
    '.edui_editor_bottom', '.tool_area', '.appmsg-edit-action'
  ];

  // 等按钮出现的上限。注入本身要几秒（图片上传），底部操作条通常早就渲染
  // 好了；这条上限只兜「页面特别慢」，绝不无限等。
  const SAVE_DRAFT_FIND_MS = 8000;
  // 点完之后观察页面反馈的上限（见 observeSaveDraftFeedback）。
  const SAVE_DRAFT_SETTLE_MS = 1500;
  // 每个槽的「已点过」记忆条数。一次编辑会话导入的篇数是有限的，
  // 而每条只存一个槽键（几十字节），留 20 条足够覆盖「同会话重放」。
  const SAVE_DRAFT_CLAIM_KEEP = 20;
  const saveDraftClaimed = new Set();

  function sleepMs(ms) {
    return new Promise(function (r) { setTimeout(r, ms); });
  }

  // 认领/释放一个槽的「点保存」名额。
  //
  // 为什么按**槽键**而不是按内容指纹：用户故意把同一篇导入两次 = 两次独立
  // 请求，槽键不同，应该各点一次；而**同一次**导入被重放（SPA 重渲染、
  // 重复消息、pickUpPendingFromStorage 恢复路径）槽键相同，只能点一次。
  // 按内容指纹去重会把前一种情况误拦——用户第二次导入反而不存草稿了。
  function claimSaveDraft(storageKey) {
    const k = String(storageKey || 'mp_injector_pending');
    if (saveDraftClaimed.has(k)) return false;
    saveDraftClaimed.add(k);
    if (saveDraftClaimed.size > SAVE_DRAFT_CLAIM_KEEP) {
      const oldest = saveDraftClaimed.values().next().value;
      saveDraftClaimed.delete(oldest);
    }
    return true;
  }
  // 没点成（按钮不存在）时把名额还回去：恢复路径重试时还应该再试一次。
  // 只有**真的点了**才永久占住名额。
  function releaseSaveDraftClaim(storageKey) {
    saveDraftClaimed.delete(String(storageKey || 'mp_injector_pending'));
  }

  // 元素**自己**的可见文案。
  //
  // 为什么不直接读 textContent：按钮里常混着 inline SVG 图标和嵌套 span
  // （`<button><svg/>保存为草稿</button>`、`<button><span>保存为草稿</span></button>`）。
  // textContent 把它们一起吞了，拿去比「精确等于」永远不相等。
  // 递归进元素子节点、但**不**跨进嵌套的交互元素，拿到的就是纯文案。
  function ownVisibleText(el) {
    if (!el) return '';
    let out = '';
    try {
      const walk = function (node) {
        for (let i = 0; i < node.childNodes.length; i++) {
          const c = node.childNodes[i];
          if (c.nodeType === 3) { out += c.nodeValue || ''; continue; }
          if (c.nodeType !== 1) continue;
          const tag = c.tagName;
          if (tag === 'BUTTON' || tag === 'A' || tag === 'INPUT'
            || tag === 'SELECT' || tag === 'TEXTAREA') continue;
          walk(c);
        }
      };
      walk(el);
    } catch (e) {}
    // 去掉所有空白（含全角空格）：真机文案里常夹着换行与缩进。
    return out.replace(/[\s　]+/g, '');
  }

  // 这个元素是不是「可点的保存类按钮」？三个条件同时成立：
  //   ① 标签是交互元素（button / a / [role=button]）——不点普通 div，
  //      页面上一段写着「保存为草稿」的说明文字不是按钮；
  //   ② 文案**精确**命中白名单；
  //   ③ 文案不含黑名单词（「保存并群发」在这一步被淘汰）。
  function isSaveDraftControl(el) {
    if (!el || el.nodeType !== 1) return false;
    const tag = el.tagName;
    const interactive = tag === 'BUTTON' || tag === 'A'
      || (el.getAttribute && el.getAttribute('role') === 'button');
    if (!interactive) return false;
    const text = ownVisibleText(el);
    if (!text) return false;
    for (let i = 0; i < SAVE_DRAFT_FORBIDDEN.length; i++) {
      if (text.indexOf(SAVE_DRAFT_FORBIDDEN[i]) >= 0) return false;
    }
    for (let j = 0; j < SAVE_DRAFT_LABELS.length; j++) {
      if (text === SAVE_DRAFT_LABELS[j]) return true;
    }
    return false;
  }

  // 分层找按钮：先在底部操作区里找，找不到再全文兜底。
  // 返回 {el, label, how} 或 null。**永不抛错**。
  function findSaveDraftControl() {
    const pick = function (root) {
      let all;
      try { all = root.querySelectorAll('button, a, [role="button"]'); }
      catch (e) { return null; }
      for (let i = 0; i < all.length; i++) {
        const el = all[i];
        if (!isSaveDraftControl(el)) continue;
        // 跳过隐藏副本（模板里的、display:none 的）与置灰的——
        // 点置灰按钮什么都不会发生，还会让回执说谎。
        if (!_isVisible(el)) continue;
        if (el.disabled === true) continue;
        return el;
      }
      return null;
    };
    for (let s = 0; s < SAVE_DRAFT_SCOPES.length; s++) {
      let scope = null;
      try { scope = document.querySelector(SAVE_DRAFT_SCOPES[s]); } catch (e) {}
      if (!scope) continue;
      const el = pick(scope);
      if (el) return { el: el, label: ownVisibleText(el), how: 'scope:' + SAVE_DRAFT_SCOPES[s] };
    }
    const el2 = pick(document);
    if (el2) return { el: el2, label: ownVisibleText(el2), how: 'document' };
    return null;
  }

  // 点完之后观察一会儿：按钮被禁用/移除、或页面上出现「已保存」类文本，
  // 都算「页面受理了这次点击」。什么都没变也**不判失败**——微信保存完
  // 不改 DOM 是常态，这里只是给回执多一句可查的线索。
  function observeSaveDraftFeedback(btn) {
    return new Promise(function (resolve) {
      const t0 = Date.now();
      (function poll() {
        let seen = '';
        try {
          if (!btn.isConnected) { resolve('按钮已从 DOM 移除'); return; }
          if (btn.disabled === true) { resolve('按钮被置灰'); return; }
          const body = document.body ? (document.body.innerText || '') : '';
          const m = body.match(/[^\n]{0,12}(已保存|保存成功|草稿已保存|保存失败)[^\n]{0,12}/);
          if (m) seen = m[0].replace(/\s+/g, ' ').trim();
        } catch (e) {}
        if (seen) { resolve('页面反馈：' + seen); return; }
        if (Date.now() - t0 >= SAVE_DRAFT_SETTLE_MS) { resolve(''); return; }
        setTimeout(poll, 250);
      })();
    });
  }

  // 回报自动存草稿的结果。与注入回报**完全分离**：
  // 这里 ok=false 不会让任何调用方把注入判失败。
  function reportSaveDraftResult(state) {
    const st = state || {};
    const detail = st.detail || '';
    if (st.ok !== true) {
      // 失败要说清楚「正文已经进去了」——否则用户会以为整件事都失败了，
      // 手动再导入一次，把正文灌两遍。
      try { showToast('正文已填入，自动存草稿未完成', 'error'); } catch (e) {}
      console.warn('[mp-injector] 自动存草稿未完成：' + detail);
    }
    try {
      chrome.runtime.sendMessage({
        type: 'saveDraftResult',
        payload: {
          ok: st.ok === true,
          state: st.state || '',
          detail: detail,
          at: Date.now()
        }
      });
    } catch (e) {}
    return st;
  }

  // 自动存草稿的**唯一**入口，由注入成功之后的调用方触发。
  // 返回 Promise<{ok,state,detail}>，永不 reject。
  async function maybeSaveDraft(pending, storageKey) {
    if (!pending || pending.saveDraft !== true) {
      return { ok: true, state: 'skipped', detail: '这个槽没有 saveDraft 标记' };
    }
    // 只在编辑器页点（见本节开头的注释）。
    if (!isEditorPage()) {
      return reportSaveDraftResult({
        ok: false, state: 'not_editor',
        detail: '当前页不是编辑器页，跳过自动存草稿'
      });
    }
    if (!claimSaveDraft(storageKey)) {
      return { ok: true, state: 'already', detail: '这个槽已经点过一次「保存为草稿」，不重复点' };
    }
    // 等底部操作条渲染出来（有上限）。
    let found = null;
    const t0 = Date.now();
    while (Date.now() - t0 < SAVE_DRAFT_FIND_MS) {
      found = findSaveDraftControl();
      if (found) break;
      await sleepMs(250);
    }
    if (!found) {
      // 没点成 → 把名额还回去，让恢复路径重试时还能再试。
      releaseSaveDraftClaim(storageKey);
      return reportSaveDraftResult({
        ok: false, state: 'no_button',
        detail: '正文已填入，自动存草稿未完成：编辑器页找不到「保存为草稿」按钮'
          + '（已等 ' + SAVE_DRAFT_FIND_MS + 'ms）'
      });
    }
    try {
      found.el.scrollIntoView && found.el.scrollIntoView({ block: 'nearest' });
    } catch (e) {}
    try {
      found.el.click();
    } catch (e) {
      releaseSaveDraftClaim(storageKey);
      return reportSaveDraftResult({
        ok: false, state: 'click_failed',
        detail: '正文已填入，自动存草稿未完成：点击「' + found.label + '」时抛错：'
          + (e && e.message)
      });
    }
    const feedback = await observeSaveDraftFeedback(found.el);
    const detail = '已点击「' + found.label + '」（' + found.how + '）'
      + (feedback
        ? '｜' + feedback
        : '｜点击后 ' + SAVE_DRAFT_SETTLE_MS + 'ms 内未观察到页面状态变化，无法确认是否保存成功');
    return reportSaveDraftResult({ ok: true, state: 'clicked', detail: detail });
  }

  // ── 外部产物处理（来自 popup 或 Skill）──
  //
  // 抽成函数是因为同一条路径有两个入口：boot() 之前收到时先存进
  // 排进队列，boot() 完成后按到达顺序处理；boot() 之后收到的直接处理。
  //
  // 返回 Promise：队列要按到达顺序**逐条等完**再处理下一条，否则两条产物的
  // processHtmlInput() 会交错，谁后跑谁覆盖，谁先跑谁白跑。
  function doApplyPending(pending, storageKey) {
    // draft 队列（Agent 稿件，SW handleDraft 写的槽）：进预览卡。
    //
    // 注入与否由 wantsAutoInject 决定：draft 槽默认自动填入正文（native 稿件
    // 默认 autoInject=true）；只有槽里显式写 'manual'（payload autoInject:false）
    // 才只渲染卡片、等用户点「一键填入」。旧 SW 写的 autoInject=false 仍按自动
    // 处理（见 wantsAutoInject 的兼容注释）。分支判据是 draft 标志而不是
    // autoInject——非 draft 槽走下面那条 legacy 路径（填侧边栏文本框）。
    if (pending.draft) return applyDraftPending(pending, storageKey);
    // Show the incoming headline before the async pipeline starts, so the
    // field never sits stale while images are still uploading.
    const pendingTitle = (pending.title == null ? '' : String(pending.title)).trim();
    if (pendingTitle) setTitle(pendingTitle);
    htmlInput.value = pending.html;
    const done = processHtmlInput(pending.html).then(() => {
      // autoInject is the hand-off's "one-click import" flag. Without it the
      // payload keeps the legacy contract: fill the sidebar only.
      if (pending.autoInject) return injectNow(htmlInput.value, pendingTitle);
    }).then(function (landed) {
      // 没落地就**原样透传**（undefined / false 都不变）：pump() 靠
      // `landed === false` 释放认领、让恢复路径再试一次。把这个值吞掉或改掉，
      // 同一份产物就再也不会被重试了。
      if (landed !== true) return landed;
      // 自动存草稿（网页「一键发布」入口）：注入**成功之后**才点，
      // 而且它的成败与注入的成败互不影响（见 maybeSaveDraft 的注释）。
      //
      // 为什么挂在 legacy 路径而不是 draft 预览卡那条：只有网页按钮入口会带
      // saveDraft:true，而它发的 payload 里没有 draft:true，永远走这一条。
      //
      // catch **就地消化**：绝不让它变成 reject——pump 会把 reject 当成
      // 「这次产物注入失败」，既释放认领去重试，又让正文被灌第二遍。
      // 自动存草稿是附加动作，没道理连坐注入。
      return Promise.resolve()
        .then(() => maybeSaveDraft(pending, storageKey))
        .catch(function (e) {
          console.warn('[mp-injector] 自动存草稿链路异常：', e && e.message);
          return null;
        })
        .then(() => true);
    });
    // Consume the hand-off: leaving it in storage would replay the same
    // html every time this tab reloads.
    //
    // remove 的是**自己那个槽位键**——产物按 targetTabId 分槽存，删全局键会
    // 删错（分槽后全局键根本不存在），也会把别的页正在等的产物弄丢。
    try {
      chrome.storage.local.remove(storageKey || 'mp_injector_pending');
    } catch (e) {}
    if (typeof publishPendingDiag === 'function') publishPendingDiag();
    // 有内容到达时把折叠的面板展开——用户不该还要再点一次才看到东西。
    if (!uiOpen) {
      uiOpen = true;
      try { chrome.storage.local.set({ mp_injector_panel_open: true }); } catch (e) {}
    }
    // 滚到面板处，让用户看到新到的内容。内嵌模式下面板就在版面上，
    // 用 scrollIntoView 比改 scrollTop 稳。
    if (typeof root.scrollIntoView === 'function') {
      try { root.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); } catch (e) {}
    }
    // 提示一下「有内容进来了」：内嵌面板没有浮层那么显眼，
    // 用 header 的一闪代替浮层时代的投影闪烁（投影已随浮层一起去掉）。
    root.classList.add('mpi-flash');
    setTimeout(function () { root.classList.remove('mpi-flash'); }, 1600);
    return done;
  }

  // ── draft 预览卡（Task 6）───────────────────────────────
  //
  // `draft:true` 的槽 = Agent 经 native messaging 推来的稿件。
  //
  // 注入时机：draft 槽**默认自动注入正文**（判据见 wantsAutoInject：只有槽里
  // 显式 'manual' 才手动）——native 来的稿件默认如此，用户按下 push 的那一刻
  // 就授权了「把这篇发进去」；payload 显式 autoInject:false 时 SW 落成
  // 'manual'，只渲染预览卡、等用户点「一键填入」。
  //
  // 旧行为是所有 draft 槽都只画卡片、等用户点一下，于是 push 完正文永远
  // 不进编辑器（用户报的正是这个：页面开了，内容没进去）。
  //
  // 预览数据来自 SW 透传的 `slot.plan`（fill-rules 的填充计划：封面/标签/
  // 图片计数/notes）。旧格式槽没有 plan：降级成「只显示标题 + 预览信息
  // 不可用」，填入照常可用（不崩比信息全更重要）。
  //
  // badge 不在这里维护：填入成功后移除 storage 槽，SW 的 storage.onChanged
  // 会重算未消费 draft 数——content 侧不发任何完成消息（裁决 2）。

  // 把注入结果回报给 service worker（再由它转给宿主写回执）。
  //
  // 为什么要有这一层：宿主回 ack 只代表「稿件已受理并开页」，正文有没有真的
  // 进编辑器是**另一段**链路（图片上传 + 官方插入 API）。没有回报，Agent 与
  // 用户就只能靠「spool 文件没了」猜——而那个判据是错的（ack 在开页时就发了）。
  // 回执 detail：注入路径 + 证据 + 面板缺失的选择器。
  //
  // 「哪个选择器没找到」必须写出来——静默失败是最难查的一种
  // （2026-11-08 16:56：面板元素缺失让整个注入崩在第一步，回执里却只有
  // 一句 "Cannot read properties of null (reading 'classList')"）。
  function injectDetail(prefix) {
    const miss = missingSelectorsText();
    const parts = [prefix];
    if (miss) parts.push('面板缺失选择器：' + miss);
    // 稳定键值：宿主 / Agent 读回执时不用解析中文长句。
    if (jsApiTrace.length) parts.push('jsApiTrace ' + jsApiTraceText(400));
    if (lastInjectLateLanding) {
      parts.push('lateLanding ' + lastInjectLateLanding.waitedMs + 'ms（' + lastInjectLateLanding.api + '）');
    }
    if (lastInjectDuplicate) parts.push('duplicateCheck 正文里出现多份');
    return parts.join('｜');
  }

  function reportDraftResult(pending, ok, detail) {
    const id = pending && pending.draftId;
    if (!id) return;
    // 图片结果必须进回执：用户看到的「图片全部失败」以前只能靠猜，
    // 回执里只有正文长度，看不出上传到底成没成（2026-11-10）。
    const imgOk = uploadedUrlMap.size;
    const imgFail = uploadedFailed.size;
    const imgText = (imgOk + imgFail)
      ? ('｜图片 ' + imgOk + '/' + (imgOk + imgFail) + ' 已上传'
         + (imgFail ? '，失败 ' + imgFail + (lastUploadError ? '（' + lastUploadError + '）' : '') : ''))
      : '｜无图片';
    try {
      chrome.runtime.sendMessage({
        type: 'draftResult',
        payload: {
          id: id,
          ok: !!ok,
          detail: (detail || '') + imgText,
          path: lastInjectPath || '',
          missing: missingSelectorsText()
        }
      });
    } catch (e) {}
  }

  // draft 槽要不要自动注入正文？
  //
  // 判据是 `autoInject !== 'manual'`，**不是** `autoInject === true`。
  //
  // 为什么：旧版 SW 写的 draft 槽带的是 `autoInject:false`（当时的契约是
  // 「只画预览卡，等用户点一键填入」）。若这里认 false 就手动，Arc 里**还没
  // 重载扩展**的旧 SW 照样让 push 完什么都没发生——正是 2026-11-08 用户报的
  // 那个症状（页面开了，正文没进去）。所以：
  //   · draft 槽默认**自动注入**；
  //   · 只有新 SW 显式写 'manual'（payload 里 autoInject:false）才回到手动确认。
  //
  // 非 draft 槽（popup「填入面板」的旧格式）不受影响：仍走 legacy 路径，
  // 只填侧边栏文本框，不注入。
  function wantsAutoInject(pending) {
    if (!pending || pending.draft !== true) return false;
    return pending.autoInject !== 'manual';
  }

  function applyDraftPending(pending, storageKey) {
    const plan = (pending.plan && typeof pending.plan === 'object') ? pending.plan : null;
    const draftTitle = (plan && plan.title != null && String(plan.title))
      ? String(plan.title)
      : (pending.title == null ? '' : String(pending.title));

    const panelBody = root.querySelector('#mpi-body') || root;
    // 同一标签页只保留一张卡：正常一篇稿件一个新标签页（SW 总是 tabs.create），
    // 重复到达时换最新的一份，而不是叠两张。
    const stale = panelBody.querySelector('#mpi-draft-card');
    if (stale) stale.remove();

    const card = document.createElement('div');
    card.id = 'mpi-draft-card';
    card.className = 'mpi-section mpi-draft-card';
    card.setAttribute('data-mpi-draft-state', 'pending');

    const head = document.createElement('div');
    head.className = 'mpi-draft-head';
    const headLabel = document.createElement('span');
    headLabel.className = 'mpi-label mpi-label-flat';
    headLabel.textContent = '稿件预览';
    const status = document.createElement('span');
    status.className = 'mpi-draft-status';
    status.setAttribute('data-mpi-draft-status', '');
    status.textContent = '待填入';
    head.appendChild(headLabel);
    head.appendChild(status);

    const cover = document.createElement('div');
    cover.className = 'mpi-draft-cover';
    cover.setAttribute('data-mpi-draft-cover', '');
    // 封面缩略：{url}/{path}/dataURL 一律直接 <img src>。远程图可能加载
    // 失败（内网/防盗链），onerror 藏掉即可——不能因此让整张卡崩掉。
    const coverSrc = plan && plan.cover
      ? (plan.cover.url || plan.cover.path || plan.cover.dataUrl || '')
      : '';
    if (coverSrc) {
      const img = document.createElement('img');
      img.src = coverSrc;
      img.alt = '封面';
      img.onerror = function () { img.style.display = 'none'; };
      cover.appendChild(img);
    }

    const titleEl = document.createElement('div');
    titleEl.className = 'mpi-draft-title';
    titleEl.setAttribute('data-mpi-draft-title', '');
    titleEl.textContent = draftTitle;

    const meta = document.createElement('div');
    meta.className = 'mpi-draft-meta';
    const tagsEl = document.createElement('span');
    tagsEl.className = 'mpi-draft-tags';
    tagsEl.setAttribute('data-mpi-draft-tags', '');
    const tags = (plan && Array.isArray(plan.tags)) ? plan.tags.filter(Boolean) : [];
    tagsEl.textContent = tags.length ? '#' + tags.join(' #') : '无标签';
    const imagesEl = document.createElement('span');
    imagesEl.className = 'mpi-draft-images';
    imagesEl.setAttribute('data-mpi-draft-images', '');
    const imageCount = (plan && Array.isArray(plan.images)) ? plan.images.length : 0;
    imagesEl.textContent = imageCount > 0 ? ('图片 ' + imageCount + ' 张') : '无图片';
    meta.appendChild(tagsEl);
    meta.appendChild(imagesEl);

    const notesEl = document.createElement('div');
    notesEl.className = 'mpi-draft-notes';
    notesEl.setAttribute('data-mpi-draft-notes', '');
    if (plan) {
      const notes = Array.isArray(plan.notes) ? plan.notes.filter(Boolean) : [];
      notesEl.textContent = notes.join('\n');
    } else {
      // 旧格式槽（无 plan）：告诉用户预览信息不可用，但填入仍可用。
      notesEl.textContent = '预览信息不可用';
    }

    const actions = document.createElement('div');
    actions.className = 'mpi-draft-actions';
    const fillBtn = document.createElement('button');
    fillBtn.id = 'mpi-draft-fill';
    fillBtn.type = 'button';
    fillBtn.className = 'mpi-btn mpi-btn-primary mpi-btn-large mpi-draft-fill';
    fillBtn.textContent = '一键填入';
    actions.appendChild(fillBtn);

    card.appendChild(head);
    card.appendChild(cover);
    card.appendChild(titleEl);
    card.appendChild(meta);
    card.appendChild(notesEl);
    card.appendChild(actions);
    // 插到面板最上面：稿件预览是用户此刻最该看到的东西。
    panelBody.insertBefore(card, panelBody.firstChild);

    // 填入动作：按钮点击与自动填入共用这一条路径。
    //
    // 防重入：injectNow 是异步的（processHtmlInput 要等图片上传，窗口可达
    // 数秒），守卫必须**同步**把状态切走——只在入口读状态的话，第二次点击
    // 在这个窗口里看到的还是 pending，会穿过守卫再跑一遍注入，而官方
    // mp_editor_insert_html 是追加语义，正文出现两份内容。
    // 放行 pending 与 failed（失败可重试，见下）；filling / filled 拦截。
    async function runFill() {
      const stateOnEntry = card.getAttribute('data-mpi-draft-state');
      if (stateOnEntry !== 'pending' && stateOnEntry !== 'failed') return;
      card.setAttribute('data-mpi-draft-state', 'filling');
      fillBtn.disabled = true;
      status.textContent = '正在填入…';
      let ok = false;
      let failDetail = '';
      try {
        ok = await injectNow(pending.html, draftTitle);
        if (!ok) failDetail = '注入未落地（编辑器找不到，或还有图没上传成功）'
          + (lastInjectFail ? '｜原因：' + lastInjectFail : '');
      } catch (e) {
        // 把**真实的错误**带出去（2026-11-08）：失败回执里写「注入失败」四个字
        // 等于没说——真机那次就是官方 JSAPI 没挂上，错误消息里有全部线索。
        failDetail = (e && e.message) ? String(e.message) : '注入异常';
        console.warn('[mp-injector] draft 一键填入失败：', e && e.message);
      }
      if (!ok) {
        // 注入失败**不消费槽**：稿件留在 storage 里，页面刷新或重新到达都能
        // 再试；badge 继续计数，用户知道还有东西没填。状态回到 failed
        // （按钮重新可点——文案就是「可重试」，拦住了等于骗人）。
        card.setAttribute('data-mpi-draft-state', 'failed');
        status.textContent = '填入失败，可重试';
        fillBtn.disabled = false;
        reportDraftResult(pending, false, injectDetail('注入失败：' + failDetail));
        return;
      }
      // 填入成功才移除槽——badge 由 SW 的 storage.onChanged 重算（见上）。
      try {
        chrome.storage.local.remove(storageKey || 'mp_injector_pending');
      } catch (e) {}
      if (typeof publishPendingDiag === 'function') publishPendingDiag();
      // 同一张卡内切状态，不弹窗（产品要求：无弹窗无浮窗）。
      card.setAttribute('data-mpi-draft-state', 'filled');
      status.textContent = lastInjectDuplicate ? '已填入，但正文疑似重复，请检查' : '已填入，待发布';
      fillBtn.disabled = true;
      reportDraftResult(pending, true, injectDetail('正文已注入编辑器（' + (lastInjectPath || '未记录注入路径') + '）'));
    }

    fillBtn.addEventListener('click', function () { runFill(); });

    // 自动填入：draft 槽默认自动注入（判据见 wantsAutoInject 的注释）。
    //
    // 放最后：卡片先渲染出来，用户在图片上传那几秒里能看到「正在填入…」，
    // 失败时也有地方点「重试」。
    if (wantsAutoInject(pending)) {
      setTimeout(function () { runFill(); }, 0);
    }

    // 有内容到达时把折叠的面板展开——用户不该还要再点一次才看到卡片。
    if (!uiOpen) {
      uiOpen = true;
      try { chrome.storage.local.set({ mp_injector_panel_open: true }); } catch (e) {}
    }
    if (typeof publishPendingDiag === 'function') publishPendingDiag();
    // 卡片是同步渲染的，队列不在这里等任何异步——返回已 resolve 的 Promise
    // 保持 pump() 的接口一致（applyPendingPayload 的调用方一律 await）。
    return Promise.resolve();
  }

  // popup 的「填入面板」路径。回执在填完之后立刻给：这条路径本来就不注入
  // 正文，等图片上传没有意义。
  function doInjectHtml(msg, sendResponse) {
    htmlInput.value = msg.html;
    const done = processHtmlInput(msg.html);
    sendResponse({ success: true });
    return done;
  }

  // 完整注入路径。processHtmlInput() 是异步的（要等图片上传），所以回执
  // 必须等管线跑完：直接 return true 会让 popup 报成功，而编辑器还是空的。
  function doInjectNow(msg, sendResponse) {
    return (async () => {
      try {
        const ok = await injectNow(msg.html, msg.title);
        // path = 实际走通的写入路径（第几条路 + 长度证据），给 popup/调试面板看。
        sendResponse({ success: ok, injected: ok, path: lastInjectPath || '' });
      } catch (e) {
        sendResponse({ success: false, injected: false, path: lastInjectPath || '' });
      }
    })();
  }


  // Shared by the message handlers above and the debug API below.
  // `title` is optional: an explicit title wins (the popup / skill hand-off
  // both pass one), otherwise the sidebar field stays authoritative —
  // which is exactly the old single-argument behaviour.
  // 最近一次注入被挡下的原因（守卫/编辑器/写入失败），进回执用。
  let lastInjectFail = '';
  async function injectNowInner(html, title) {
    // 入口就清回执状态：空稿 / data URI 守卫会在进 injectHTML 之前 early
    // return；如果不清，失败回执会把上一次注入的 trace / duplicate 标记带出去。
    jsApiTrace.length = 0;
    lastInjectDuplicate = false;
    lastInjectLateLanding = null;
    // 早失败的回执同样不能带出上一次的成功路径。
    lastInjectPath = '';
    lastInjectFail = '';
    // A falsy html means "inject whatever was processed last"; the debug
    // API and the message handlers both rely on that.
    if (html) await processHtmlInput(html);
    if (!processedHtml) { lastInjectFail = '处理后的正文为空'; return false; }
    // The hand-off sends title:'' for a missing headline; only a non-blank
    // value overrides what the user typed in the sidebar.
    const given = (title == null ? '' : String(title)).trim();
    const wantTitle = given || (titleInput.value || '').trim();
    if (wantTitle) setTitle(wantTitle);
    const finalHtml = replaceImageUrls(processedHtml);
    // 同 injectBtn 路径的守卫：预览卡「一键填入」也可能是 data URI 内联稿。
    const leftover = findLeftoverDataUris(finalHtml);
    if (leftover) {
      lastInjectFail = leftover;
      showToast(leftover + '。请重试上传，或改用 cli.js push（图片零 Base64）', 'error');
      return false;
    }
    // 同 injectBtn 路径：注入期间锁住按钮，避免 popup/自动注入与用户点击
    // 撞车把同一份内容落两遍。finally 保证抛错（SVG 产物）也会解锁。
    injecting = true;
    updateInjectButton();
    let ok = false;
    try {
      ok = await injectHTML(finalHtml);
    } finally {
      injecting = false;
      updateInjectButton();
    }
    if (!ok) {
      lastInjectFail = lastInjectPath || 'injectHTML 返回 false';
      updateInjectButton();
      return false;
    }
    injected = true;
    updateInjectButton();
    return true;
  }

  // 所有入口共用这一把串行锁（见 withInjectLock）：自动填入、卡片按钮、
  // popup、调试 API 并发调用时，第二个会等第一个跑完，再由写前查重跳过。
  // injectNowInner 内部调 injectHTML 时**不能**再加锁（会死锁）。
  function injectNow(html, title) {
    return withInjectLock(function () { return injectNowInner(html, title); });
  }

  // ── Helpers ──

  function readFileAsDataUrl(file) {
    return new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = () => {
        const match = reader.result.match(/^data:(image\/[^;]+)/);
        resolve({ dataUrl: reader.result, mimeType: match ? match[1] : file.type || 'image/png' });
      };
      reader.onerror = () => resolve(null);
      reader.readAsDataURL(file);
    });
  }

  // 读文本文件（导入 HTML 用）。
  //
  // 去 BOM：UTF-8 with BOM 的文件，开头会带一个 U+FEFF，直接塞进 HTML 会在
  // 最前面多出一个不可见字符，微信正文里会显示成空白行。
  function readFileAsText(file) {
    return new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = () => {
        let text = String(reader.result || '');
        if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
        resolve(text);
      };
      reader.onerror = () => resolve(null);
      reader.readAsText(file, 'utf-8');
    });
  }

  console.log('[mp-injector] sidebar injected into editor page');

  // Expose debug API to page context
  // 诊断标记：把自己看到的 pending 状态写到 DOM 上，让**主世界**也能读到
  // （主世界看不到隔离世界的 window.__mpInjector）。
  // 排查「点了导入但内容没进去」时，第一件事就是看这个属性。
  function publishPendingDiag() {
    try {
      // 顺便问 service worker 自己是哪一版（whoAmI 回执里带 build 标记）。
      // 浏览器重载扩展后，旧 SW 进程有时还会活一会儿，这时看到的就是旧版。
      try {
        chrome.runtime.sendMessage({ type: 'whoAmI' }, function (resp) {
          root.setAttribute('data-mpi-sw-build', resp && resp.build ? String(resp.build) : 'unknown');
          root.setAttribute('data-mpi-my-tab', resp && resp.tabId != null ? String(resp.tabId) : '');
        });
      } catch (e) { /* 问不到就留空 */ }
      chrome.storage.local.get(null, function (result) {
        const all = result || {};
        const keys = Object.keys(all).filter(isPendingKey);
        root.setAttribute('data-mpi-pending-keys', keys.join(','));
        root.setAttribute('data-mpi-pending-count', String(keys.length));
        root.setAttribute('data-mpi-my-tab', myTabId == null ? '' : String(myTabId));
      });
    } catch (e) {
      root.setAttribute('data-mpi-pending-keys', 'ERR:' + (e && e.message));
    }
  }
  // 每次处理完产物、以及 boot 完成后，都刷新一次诊断标记。
  const _origDoApplyPending = typeof doApplyPending === 'function' ? doApplyPending : null;

  window.__mpInjector = {
    getState: () => ({ rawHtml, processedHtml, processedHtmlLength: processedHtml ? processedHtml.length : 0, classified, uploadedUrlMap: uploadedUrlMap.size, uploadedFailed: uploadedFailed.size, injected, injecting, svgWarnings, compliance, lastInjectPath, lastInjectDuplicate, lastInjectLateLanding, missingSelectors: missingSelectorsText() }),
    // 调试：把 storage 里所有待注入的产物键dump出来。
    //
    // 排查「点了导入，编辑器打开了但内容是空的」时需要看三件事：
    //   ① storage 里还有没有产物（被谁消费了？）
    //   ② 产物的键名对不对（是不是写成目标页的槽位？）
    //   ③ targetTabId 是不是我这个标签页（归属判定会不会把它拦掉？）
    dumpPending: () => new Promise(function (resolve) {
      try {
        chrome.storage.local.get(null, function (result) {
          const all = result || {};
          const keys = Object.keys(all).filter(isPendingKey);
          resolve({
            keys: keys,
            items: keys.map(function (k) {
              const v = all[k] || {};
              return {
                key: k,
                hasHtml: !!v.html,
                htmlLen: (v.html || '').length,
                targetTabId: v.targetTabId == null ? null : v.targetTabId,
                autoInject: !!v.autoInject
              };
            }),
            myTabId: myTabId,
            tabIdResolved: tabIdResolved
          });
        });
      } catch (e) {
        resolve({ err: e && e.message });
      }
    }),
    // The single render entry, exposed for tests: the UI is a pure function
    // of this state object.
    render: (state) => render(state),
    getRenderState: () => getRenderState(),
    // Mount point for the skill chain's validate report. Until something
    // calls this, the compliance block stays hidden.
    setCompliance: (report) => {
      const r = report || {};
      compliance = {
        errors: Array.isArray(r.errors) ? r.errors.slice() : [],
        warnings: Array.isArray(r.warnings) ? r.warnings.slice() : []
      };
      updateView();
      return compliance;
    },
    processHtml: (html) => processHtmlInput(html),
    // Inject a specific html string. This deliberately does NOT go through
    // injectBtn.click(): the button doubles as a clear toggle once
    // injected === true, and processHtmlInput() resets that flag, so a
    // programmatic second call would clear instead of inject. Sharing
    // injectNow() with the message bridge keeps both paths identical.
    // The optional `title` overrides the sidebar field, matching injectNow().
    inject: (html, title) => injectNow(html, title),
    setTitle: (t) => setTitle(t),
    getTitle: () => { const el = findTitleEl(); return el ? el.value : null; },
    getEditorContent: () => { const pm = findEditor(); return pm ? pm.innerHTML : ''; }
  };

  console.log('[mp-injector] debug API: window.__mpInjector');
  console.log('[mp-injector] Test: window.__mpInjector.processHtml("<p>Hello</p>")');

  // ── 收尾：接上 boot() 之前排队的产物与消息 ──
  // 挂载完成，标记状态。编辑器没出现时 root 上是 'waiting'/'timeout'，
  // 面板始终没有真正挂进工具条。
  root.setAttribute('data-mpi-state', 'mounted');
  root.setAttribute('data-mpi-mounted', 'true');

  // 这三个句柄交给顶层队列：它们要在**任何时刻**都能被调用，包括
  // 编辑器还没出现的那个窗口期。
  applyPendingPayload = doApplyPending;
  handleInjectHtml = doInjectHtml;
  handleInjectNow = doInjectNow;

  // 处理器齐了，打开队列消化：先把编辑器出现之前排队的产物与消息按序跑完。
  queueReady = true;
  pump();

  // 编辑器就绪了，把启动期从 storage 读到的那份产物捡回来（若它还在）。
  // 这一步是「编辑器迟到」场景下产物不丢的关键。
  pickUpPendingFromStorage();
  publishPendingDiag();
  }


})();
