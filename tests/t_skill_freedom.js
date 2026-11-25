// P2a 运行时自由度层的回归：主题 / preset / overrides / style / raw。
//
// 三层自由度：
//   ① 文档级 theme（lib/tokens.js 的 withTheme / resolveTheme）
//   ② 块级 preset / overrides（lib/render.js 的 props 四层覆盖）
//   ③ 块级 style / rawHtml / rawSvg（lib/render.js 的包裹层与逃生舱）
//
// 固化的不变量：
//   A. T 的形状：只暴露 token 根，BASE 深冻结，控制面 API 不可枚举
//   B. 主题是**渲染期**的：进入即生效、退出即恢复、可嵌套、空主题不清外层
//   C. 主题校验要**指名道姓**：未知路径 / 类型不匹配都带完整路径
//   D. 不传 theme、传 {}、传 undefined 三者产物逐字节相同（回归 P1 不变量）
//   E. props 四层覆盖顺序：组件默认 < 别名 preset < spec.preset < 顶层 < overrides
//   F. style 落到包裹层且被转义；危险 style 拒绝
//   G. raw 块是逃生舱不是免检舱：内容照样过 validate
//   H. check 不把 raw 块当「缺 type」的非法块
const H = require('./harness.js');
const path = require('path');

const LIB = path.join(__dirname, '..', 'skill', 'mp-wechat-layout');
const T = require(path.join(LIB, 'lib', 'tokens.js'));
const R = require(path.join(LIB, 'lib', 'render.js'));
const C = require(path.join(LIB, 'lib', 'check.js'));
const V = require(path.join(LIB, 'lib', 'validate.js'));

const SRC = 'https://mmbiz.qpic.cn/a.png';

// 跑一段可能抛错的代码，把异常拿回来（没抛就返回 null）。
function catchErr(fn) {
  try { fn(); return null; } catch (e) { return e; }
}

// ── 1. T 的形状 ──
{
  H.check('T: Object.keys 只含 token 根',
    Object.keys(T), ['color', 'type', 'space', 'radius', 'motion', 'article', 'shell']);
  H.check('T: 控制面 API 不可枚举',
    Object.keys(T).indexOf('withTheme') >= 0
    || Object.keys(T).indexOf('resolveTheme') >= 0
    || Object.keys(T).indexOf('BASE') >= 0, false);

  const json = JSON.stringify(T);
  H.checkTrue('T: JSON.stringify 可序列化', typeof json === 'string' && json.length > 0);
  H.check('T: JSON.stringify 后仍是那 7 个根',
    Object.keys(JSON.parse(json)), Object.keys(T));
  H.checkNotContains('T: 序列化结果里没有控制面 API', json, 'withTheme');

  H.checkTrue('T: BASE 深冻结（顶层）', Object.isFrozen(T.BASE));
  H.checkTrue('T: BASE 深冻结（二层）', Object.isFrozen(T.BASE.color));
  H.checkTrue('T: BASE 深冻结（三层）', Object.isFrozen(T.BASE.color.night));
  H.check('T: BASE 是当前主题', T.currentTheme, T.BASE);
  H.check('T: BASE.color.night.bg 是基准值', T.BASE.color.night.bg, '#12212b');
}

// ── 2. 主题深合并 ──
{
  T.withTheme({ color: { night: { bg: '#010203' } } }, function () {
    H.check('theme: 指定路径生效', T.color.night.bg, '#010203');
    H.check('theme: 同层其他键不变', T.color.night.surface, T.BASE.color.night.surface);
    H.check('theme: 同根其他组不变', T.color.paper.bg, T.BASE.color.paper.bg);
    H.check('theme: 别的根不变', T.space.md, T.BASE.space.md);
    H.check('theme: 别的根不变（type）', T.type.lead.size, T.BASE.type.lead.size);
  });
  H.check('theme: 退出后恢复', T.color.night.bg, T.BASE.color.night.bg);
  H.check('theme: 退出后 currentTheme 回到 BASE', T.currentTheme, T.BASE);

  // resolveTheme 返回冻结对象；空对象返回 BASE 本体
  const merged = T.resolveTheme({ color: { night: { bg: '#0a0b0c' } } });
  H.checkTrue('resolveTheme: 结果是冻结的', Object.isFrozen(merged));
  H.checkTrue('resolveTheme: 结果深冻结', Object.isFrozen(merged.color.night));
  H.check('resolveTheme: 合并后的新值', merged.color.night.bg, '#0a0b0c');
  H.check('resolveTheme: 未提及的键保持基准', merged.color.night.ink, T.BASE.color.night.ink);
  H.check('resolveTheme: 空对象返回 BASE 本体', T.resolveTheme({}), T.BASE);
}

// ── 3. 嵌套与空主题 ──
{
  T.withTheme({ color: { night: { bg: '#111111' } } }, function () {
    H.check('nested: 外层主题生效', T.color.night.bg, '#111111');
    T.withTheme({ space: { md: 99 } }, function () {
      H.check('nested: 内层改 space', T.space.md, 99);
      // 内层主题是**基于 BASE 解析的完整替换**（契约：resolveTheme 深合并到 BASE），
      // 所以内层没提到的根回到基准值——这正是「空主题不清外层」这条规则存在的原因。
      H.check('nested: 内层主题完整替换（未提到的根回基准）',
        T.color.night.bg, T.BASE.color.night.bg);
    });
    H.check('nested: 内层退出后 space 恢复', T.space.md, T.BASE.space.md);
    H.check('nested: 内层退出后外层 color 恢复', T.color.night.bg, '#111111');

    // 空主题**不许**清掉外层主题（嵌套时的经典坑）
    T.withTheme({}, function () {
      H.check('nested: 空对象主题不清外层', T.color.night.bg, '#111111');
    });
    T.withTheme(null, function () {
      H.check('nested: null 主题不清外层', T.color.night.bg, '#111111');
    });
    T.withTheme(undefined, function () {
      H.check('nested: undefined 主题不清外层', T.color.night.bg, '#111111');
    });
  });
  H.check('nested: 最外层退出后恢复', T.color.night.bg, T.BASE.color.night.bg);

  // withTheme 的返回值要透传出来
  H.check('withTheme: 返回 fn 的返回值', T.withTheme({}, function () { return 42; }), 42);
}

// ── 4. 主题校验 ──
{
  const cases = [
    { name: '未知路径', theme: { color: { nope: '#000' } }, path: 'theme.color.nope' },
    { name: '未知根', theme: { nope: { a: 1 } }, path: 'theme.nope' },
    { name: '不可主题化的根', theme: { article: { canvas: 700 } }, path: 'theme.article' },
    { name: '对象给了标量', theme: { color: '#fff' }, path: 'theme.color' },
    { name: '标量给了对象', theme: { color: { night: '#fff' } }, path: 'theme.color.night' },
    { name: '数字给了字符串', theme: { space: { md: '12' } }, path: 'theme.space.md' },
    { name: '字符串给了数字', theme: { color: { night: { bg: 123 } } }, path: 'theme.color.night.bg' },
    { name: '数字不是有限数', theme: { space: { md: Infinity } }, path: 'theme.space.md' },
    { name: '字符串为空', theme: { color: { night: { bg: '  ' } } }, path: 'theme.color.night.bg' },
  ];
  for (const c of cases) {
    const e = catchErr(function () { T.resolveTheme(c.theme); });
    H.checkTrue('theme 校验: ' + c.name + ' 抛错', !!e);
    H.checkContains('theme 校验: ' + c.name + ' 错误信息带完整路径', e && e.message, c.path);
  }

  // 非对象
  for (const bad of [null, [], 123, 'x', true]) {
    const e = catchErr(function () { T.resolveTheme(bad); });
    H.checkTrue('theme 校验: 非对象 ' + JSON.stringify(bad) + ' 抛错', !!e);
    H.checkContains('theme 校验: 非对象 ' + JSON.stringify(bad) + ' 信息含 theme',
      e && e.message, 'theme');
  }

  // 数组当 theme：不是 plain object
  const eArr = catchErr(function () { T.resolveTheme([{ color: { night: { bg: '#000' } } }]); });
  H.checkTrue('theme 校验: 数组抛错', !!eArr);

  // withTheme 里的非法主题也要抛（不能默默吞掉）
  const eWith = catchErr(function () {
    T.withTheme({ color: { nope: 1 } }, function () { return 1; });
  });
  H.checkTrue('withTheme: 非法主题抛错', !!eWith);
  H.checkContains('withTheme: 非法主题错误信息带路径', eWith && eWith.message, 'theme.color.nope');
  H.check('withTheme: 抛错后主题已恢复', T.color.night.bg, T.BASE.color.night.bg);
}

// ── 5. 真实组件受主题影响 ──
{
  const SPEC = { type: 'svg-card', title: '标题', items: [{ text: '一' }, { text: '二' }], height: 400 };
  const base = R.renderBlock(SPEC);
  H.checkContains('theme: 基线含基准底色', base, T.BASE.color.paper.bg);

  const themed = R.renderBlock(SPEC, { theme: { color: { paper: { bg: '#010203' } } } });
  H.checkContains('theme: 主题后含新底色', themed, '#010203');
  H.checkNotContains('theme: 主题后不含旧底色', themed, T.BASE.color.paper.bg);

  const noTheme = R.renderBlock(SPEC, { theme: undefined });
  H.check('theme: 不传 theme 与基线逐字节相同', noTheme, base);

  // 组件自己显式覆盖的 prop 不受主题影响（显式值优先于 token）
  const explicit = R.renderBlock(
    Object.assign({ bg: '#abcdef' }, SPEC), { theme: { color: { paper: { bg: '#010203' } } } });
  H.checkContains('theme: 显式 prop 赢过主题', explicit, '#abcdef');
  H.checkNotContains('theme: 显式 prop 时主题不生效', explicit, '#010203');
}

// ── 6. 三条入口的 theme 行为一致 ──
{
  const SPEC = { type: 'svg-card', title: '标题', items: [{ text: '一' }], height: 400 };
  const THEME = { color: { paper: { bg: '#010203' } } };
  const a = R.renderBlock(SPEC, { theme: THEME });
  const b = R.renderBody([SPEC], { theme: THEME });
  const c = R.render({ title: 't', blocks: [SPEC], theme: THEME });
  H.checkContains('入口一致: renderBlock 含新色', a, '#010203');
  H.checkContains('入口一致: renderBody 含新色', b, '#010203');
  H.checkContains('入口一致: render(payload.html) 含新色', c.payload.html, '#010203');
  H.checkNotContains('入口一致: render 不传 theme 时不含新色',
    R.render({ title: 't', blocks: [SPEC] }).payload.html, '#010203');
  H.check('入口一致: renderBody 与 render(payload.html) 逐字节相同',
    b, R.render({ title: 't', blocks: [SPEC], theme: THEME }).payload.html);
}

// ── 7. 不传 / {} / undefined 三者逐字节相同 ──
{
  const SPECS = [
    { type: 'image-card', src: SRC, height: 300 },
    { type: 'svg-card', title: '标题', items: [{ text: '一' }], height: 400 },
  ];
  const none = R.renderBody(SPECS);
  const empty = R.renderBody(SPECS, { theme: {} });
  const undef = R.renderBody(SPECS, { theme: undefined });
  H.check('theme: 不传与空对象逐字节相同', empty, none);
  H.check('theme: 不传与 undefined 逐字节相同', undef, none);
  H.check('theme: render() 三态逐字节相同',
    R.render({ title: 't', blocks: SPECS, theme: {} }).payload.html,
    R.render({ title: 't', blocks: SPECS }).payload.html);
}

// ── 8. props 四层覆盖 ──
{
  // 用清单第 1 项（无缝图 → image-card）当别名 preset 的来源：
  // canonical type 的 preset 恒为 null，别名层才带 preset。
  const BASE = { type: 1, src: SRC, height: 300 };
  // ② 别名 preset（清单第 1 项带 seam=-0.33vw）
  const alias = R.renderBlock(BASE);
  H.checkContains('preset: 别名 preset 生效（seam=-0.33vw）', alias, '-0.33vw');

  // ③ spec.preset 压过别名 preset
  const p1 = R.renderBlock(Object.assign({}, BASE, { preset: { seam: '-1vw' } }));
  H.checkContains('preset: spec.preset 压过别名 preset', p1, '-1vw');
  H.checkNotContains('preset: spec.preset 生效后别名 preset 失效', p1, '-0.33vw');

  // ④ 顶层显式 props 压过 spec.preset
  const p2 = R.renderBlock(Object.assign({}, BASE, { preset: { seam: '-1vw' }, seam: '-2vw' }));
  H.checkContains('preset: 顶层 props 压过 spec.preset', p2, '-2vw');
  H.checkNotContains('preset: 顶层 props 生效后 spec.preset 失效', p2, '-1vw');

  // ⑤ overrides 压过一切
  const p3 = R.renderBlock(Object.assign({}, BASE, {
    preset: { seam: '-1vw' }, seam: '-2vw', overrides: { seam: '-3vw' },
  }));
  H.checkContains('preset: overrides 压过顶层 props', p3, '-3vw');
  H.checkNotContains('preset: overrides 生效后顶层 props 失效', p3, '-2vw');

  // 保留键不得进组件 props：style 不该出现在组件产物里
  const withStyle = R.renderBlock(Object.assign({}, BASE, { style: 'border:1px solid red' }));
  H.checkNotContains('保留键: style 不进组件 props', withStyle, 'border:1px solid red');
}

// ── 9. preset 复用清单（编号 / 字符串）──
{
  const BASE = { type: 'image-card', src: SRC, height: 300 };
  // 同 canonical type：清单第 1 项（无缝图）也是 image-card
  const same = R.renderBlock(Object.assign({}, BASE, { preset: 1 }));
  H.checkContains('preset: 编号 preset 复用清单里的 preset', same, '-0.33vw');

  const sameName = R.renderBlock(Object.assign({}, BASE, { preset: '无缝图（深色模式高亮）' }));
  H.checkContains('preset: 中文名 preset 复用清单里的 preset', sameName, '-0.33vw');

  // 跨 type：清单第 49 项是 motion-in
  const eCross = catchErr(function () {
    R.renderBlock(Object.assign({}, BASE, { preset: 49 }));
  });
  H.checkTrue('preset: 跨组件 preset 抛错', !!eCross);
  H.check('preset: 跨组件 preset 错误码', eCross && eCross.code, 'PRESET_TYPE_MISMATCH');

  // 非法类型
  for (const bad of [true, [], null]) {
    const e = catchErr(function () { R.renderBlock(Object.assign({}, BASE, { preset: bad })); });
    H.checkTrue('preset: 非法类型 ' + JSON.stringify(bad) + ' 抛错', !!e);
    H.check('preset: 非法类型 ' + JSON.stringify(bad) + ' 错误码', e && e.code, 'PRESET_INVALID');
  }
}

// ── 10. style 落到包裹层并被转义 ──
{
  const body = R.renderBody([{ type: 'image-card', src: SRC, height: 300, style: 'border-radius:8px' }]);
  H.checkContains('style: 落到包裹层 section 上',
    body, '<section data-block="1" style="border-radius:8px">');

  const esc = R.renderBody([{ type: 'image-card', src: SRC, height: 300, style: 'content:"a&b<c"' }]);
  H.checkContains('style: 引号被转义', esc, 'style="content:&quot;a&amp;b&lt;c&quot;"');
  H.checkNotContains('style: 原始引号不落进属性', esc, 'content:"a&b<c"');

  // 空字符串 = 不写 style
  const empty = R.renderBody([{ type: 'image-card', src: SRC, height: 300, style: '' }]);
  H.checkContains('style: 空字符串不写 style 属性', empty, '<section data-block="1">');

  // 危险 style 一律拒绝
  const bads = [
    'background:url(javascript:alert(1))',
    'width:expression(alert(1))',
    '@import url(x.css)',
    'behavior:url(x.htc)',
    '-moz-binding:url(x.xml)',
    'color:red;/* <script> */',
    '<iframe src="x"></iframe>',
  ];
  for (const b of bads) {
    const e = catchErr(function () {
      R.renderBody([{ type: 'image-card', src: SRC, height: 300, style: b }]);
    });
    H.checkTrue('style: 危险 style 被拒 —— ' + b, !!e);
    H.check('style: 危险 style 错误码 —— ' + b, e && e.code, 'STYLE_INVALID');
  }

  // 超长
  const eLong = catchErr(function () {
    R.renderBody([{ type: 'image-card', src: SRC, height: 300, style: 'x:' + 'a'.repeat(2100) }]);
  });
  H.checkTrue('style: 超长被拒', !!eLong);
  H.check('style: 超长错误码', eLong && eLong.code, 'STYLE_INVALID');
}

// ── 11. raw 块 ──
{
  const rawHtml = '<p style="color:red">手写段落</p>';
  const body = R.renderBody([{ rawHtml: rawHtml }]);
  H.checkContains('raw: rawHtml 原样进正文', body, rawHtml);
  H.checkContains('raw: rawHtml 也被包进 section', body, '<section data-block="1">');
  H.checkContains('raw: 文末仍只有一份 mp-style-type',
    body, '<mp-style-type data-value="10000"></mp-style-type>');

  const rawSvg = '<svg viewBox="0 0 677 100" width="677" height="100"><rect width="677" height="100" fill="#eee"/></svg>';
  const bodySvg = R.renderBody([{ rawSvg: rawSvg }]);
  H.checkContains('raw: rawSvg 进正文', bodySvg, '<rect width="677" height="100" fill="#eee"/>');

  // 互斥
  const eBoth = catchErr(function () { R.renderBlock({ rawHtml: rawHtml, rawSvg: rawSvg }); });
  H.checkTrue('raw: rawHtml + rawSvg 抛错', !!eBoth);
  H.check('raw: 互斥错误码', eBoth && eBoth.code, 'RAW_CONFLICT');

  // 与 type / preset / overrides 冲突
  for (const k of ['type', 'preset', 'overrides']) {
    const e = catchErr(function () {
      const spec = { rawHtml: rawHtml };
      spec[k] = k === 'type' ? 'image-card' : (k === 'preset' ? { src: SRC } : { src: SRC });
      R.renderBlock(spec);
    });
    H.checkTrue('raw: raw + ' + k + ' 抛错', !!e);
    H.check('raw: raw + ' + k + ' 错误码', e && e.code, 'RAW_CONFLICT');
  }

  // style 与 raw 可以共存
  const rawStyled = R.renderBody([{ rawHtml: rawHtml, style: 'padding:4px' }]);
  H.checkContains('raw: style 对 raw 块同样生效',
    rawStyled, '<section data-block="1" style="padding:4px">');

  // rawSvg 根不对
  for (const bad of ['<div>不是 svg</div>', '<svgx></svgx>', '']) {
    const e = catchErr(function () { R.renderBlock({ rawSvg: bad }); });
    H.checkTrue('raw: rawSvg 根不对抛错 —— ' + JSON.stringify(bad), !!e);
    H.check('raw: rawSvg 根不对错误码 —— ' + JSON.stringify(bad), e && e.code, 'RAW_INVALID');
  }

  // rawHtml 为空
  const eEmpty = catchErr(function () { R.renderBlock({ rawHtml: '   ' }); });
  H.checkTrue('raw: 空 rawHtml 抛错', !!eEmpty);
  H.check('raw: 空 rawHtml 错误码', eEmpty && eEmpty.code, 'RAW_INVALID');

  // raw 不是免检舱：<script> 照旧被 validate 抓出来
  const doc = R.render({ title: 'raw', blocks: [{ rawHtml: '<script>alert(1)</script>' }] });
  H.checkTrue('raw: raw 里的 <script> 进 compliance.errors', doc.compliance.errors.length > 0);
  H.check('raw: 错误码是 BANNED_ELEMENT', doc.compliance.errors[0].code, 'BANNED_ELEMENT');
  H.check('raw: 错误码是 BANNED_ELEMENT（validate 口径）',
    V.validate(doc.payload.html).errors[0].code, 'BANNED_ELEMENT');

  // payload.meta.components 对 raw 块记 raw-html / raw-svg
  H.check('raw: payload.meta.components 记 raw-html',
    R.render({ title: 'x', blocks: [{ rawHtml: rawHtml }] }).payload.meta.components, ['raw-html']);
  H.check('raw: payload.meta.components 记 raw-svg',
    R.render({ title: 'x', blocks: [{ rawSvg: rawSvg }] }).payload.meta.components, ['raw-svg']);
}

// ── 12. canonical 与中文别名在无 theme 时逐字节一致 ──
{
  const item = { id: 1, name: '无缝图（深色模式高亮）' };
  const base = { src: SRC, height: 300 };
  H.check('别名: 中文名与编号逐字节一致',
    R.renderBlock(Object.assign({ type: item.name }, base)),
    R.renderBlock(Object.assign({ type: item.id }, base)));
  H.check('别名: canonical 与直接调组件函数逐字节一致',
    R.renderBlock(Object.assign({ type: 'image-card' }, base)),
    R.REGISTRY['image-card'](base));

  // 有 theme 时也一样一致——**直接组件调用也必须在主题作用域内**。
  //
  // ★ 这一条原先是恒真的 ★：旧写法把 `R.REGISTRY['image-card'](base)` 放在
  // 主题**外面**调用，于是直调拿到的是基准 token、renderBlock 拿到的是主题值，
  // 两者**本来就不该相等**——旧断言却断言它们相等，说明它压根没测到东西
  // （更糟的是它当时能过，是因为测试里的 THEME 改的是 color.paper.bg，
  // 而 image-card 默认底色是 color.placeholder，两边都没被主题改到）。
  // 现在改成在 withTheme 内直调，才真的验证「别名解析层与组件函数在同一主题下
  // 渲染出同一份产物」。
  //
  // 主题改的必须是 **image-card 真的会用到的 token**（color.placeholder），
  // 否则「一致」还是因为两边都没被主题改到。
  const THEME = { color: { placeholder: '#010203' } };
  const themedDirect = T.withTheme(THEME, function () {
    return R.REGISTRY['image-card'](base);
  });
  const themedBlock = R.renderBlock(Object.assign({ type: 'image-card' }, base), { theme: THEME });
  H.check('别名: 有 theme 时 canonical 与直接调组件函数仍逐字节一致',
    themedBlock, themedDirect);
  // 反向护栏：主题确实作用到了产物上（否则上面那条又是恒真的）
  H.checkContains('别名: 主题确实改到了 image-card 的产物里', themedBlock, '#010203');
  H.checkNotContains('别名: 主题后不再含基准占位色', themedBlock, T.BASE.color.placeholder);
}

// ── 13. 错误不要吞 ──
{
  const eType = catchErr(function () {
    R.render({ title: 'x', blocks: [{ type: '压根不存在的组件' }] });
  });
  H.checkTrue('render: 未知 type 抛错', !!eType);
  H.checkContains('render: 未知 type 错误信息可读（中文）', eType && eType.message, '未知的组件类型');

  const eTheme = catchErr(function () {
    R.render({ title: 'x', blocks: [{ type: 'image-card', src: SRC, height: 300 }], theme: { color: { nope: 1 } } });
  });
  H.checkTrue('render: 未知 theme 路径抛错', !!eTheme);
  H.checkContains('render: 未知 theme 路径错误信息带路径', eTheme && eTheme.message, 'theme.color.nope');

  // 主题错了要在渲染**之前**报（消息干净，不带「第 N 个组件」噪声）
  H.check('render: 主题错误不带块序号噪声',
    eTheme && eTheme.message.indexOf('第 1 个组件') < 0, true);
}

// ── 14. check 集成：raw 块是合法块 ──
{
  const c1 = C.check({ title: 'x', blocks: [{ rawHtml: '<p>段落</p>' }] });
  const codes = c1.blocking.map(function (i) { return i.code; });
  H.checkTrue('check: raw 块不报 COMPONENT_NO_TYPE', codes.indexOf('COMPONENT_NO_TYPE') < 0);
  H.checkTrue('check: raw 块不报 COMPONENT_UNKNOWN', codes.indexOf('COMPONENT_UNKNOWN') < 0);

  const c2 = C.check({ title: 'x', blocks: [{ rawSvg: '<svg viewBox="0 0 677 100" width="677" height="100"></svg>' }] });
  const codes2 = c2.blocking.map(function (i) { return i.code; });
  H.checkTrue('check: rawSvg 块不报 COMPONENT_NO_TYPE', codes2.indexOf('COMPONENT_NO_TYPE') < 0);

  // raw 内容里的禁用构造照旧被报出来（不因走 raw 通道就跳过校验）
  const c3 = C.check({ title: 'x', blocks: [{ rawHtml: '<script>alert(1)</script>' }] });
  const codes3 = c3.blocking.map(function (i) { return i.code; });
  H.checkTrue('check: raw 里的 <script> 被报为阻断项',
    codes3.indexOf('RENDER_BANNED_ELEMENT') >= 0);

  // 普通组件块的行为不受影响
  const c4 = C.check({ title: 'x', blocks: [{ type: 'image-card', src: SRC, height: 300 }] });
  H.checkTrue('check: 普通块仍不报 COMPONENT_NO_TYPE',
    c4.blocking.map(function (i) { return i.code; }).indexOf('COMPONENT_NO_TYPE') < 0);
}

// ── 15. color.bubble：danmaku 的气泡底走 token（P2b 补 token）──
//
// 为什么单开一组：danmaku 的气泡底原来是字面量 'rgba(0,0,0,0.45)'，绕过 token
// 体系——于是「换个主题把弹幕气泡调亮一点」这件事做不到。P2b 把它收进
// T.color.bubble，值与原字面量**逐字相同**，所以默认产物必须逐字节不变。
{
  const SPEC = { type: 'danmaku', items: [{ text: '第一条弹幕' }, { text: '第二条' }], height: 400 };
  const base = R.renderBlock(SPEC);

  // 基准值：与迁移前的字面量逐字相同（这条守住「换 token 不改产物」）
  H.check('bubble: token 值与迁移前的字面量逐字相同',
    T.BASE.color.bubble, 'rgba(0,0,0,0.45)');
  H.checkContains('bubble: 默认产物含 token 里的气泡底色', base, T.BASE.color.bubble);

  // 不传 theme：与基准逐字节一致（不传 / {} / undefined 三态的老规矩仍然成立）
  H.check('bubble: 不传 theme 与基准逐字节相同',
    R.renderBlock(SPEC, { theme: undefined }), base);
  H.check('bubble: 空主题与基准逐字节相同',
    R.renderBlock(SPEC, { theme: {} }), base);

  // 传 theme：产物含新色、不含旧色
  const themed = R.renderBlock(SPEC, { theme: { color: { bubble: '#010203' } } });
  H.checkContains('bubble: 主题后含新色', themed, '#010203');
  H.checkNotContains('bubble: 主题后不含旧色', themed, T.BASE.color.bubble);

  // 组件自己显式覆盖的 item.bg 赢过主题
  const explicit = R.renderBlock(
    { type: 'danmaku', items: [{ text: 'x', bg: '#abcdef' }], height: 400 },
    { theme: { color: { bubble: '#010203' } } });
  H.checkContains('bubble: 显式 item.bg 赢过主题', explicit, '#abcdef');
  H.checkNotContains('bubble: 显式 item.bg 时主题不生效', explicit, '#010203');
}

H.summary();
