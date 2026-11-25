// P2b Agent 能力清单（capabilities）的回归。
//
// 这一层是**给 Agent 看的机器可读契约**，不是第二份渲染实现——
// 所有事实都从既有模块读出来（组件集合 / 中文名 / 别名 / token / 保留键），
// 只有「组件的 props 契约」是它独有的。
//
// 固化的不变量：
//   A. 组件集合与 REGISTRY **完全一致**（不多不少、顺序稳定、type 唯一）
//   B. 每个组件的对象形状合法（displayName / freedom / aliases / props / example）
//   C. 每个 prop 的字段合法（name 唯一、type 合法、required 是布尔、
//      default 可 JSON 序列化、description 非空、enum 为 null 或数组）
//   D. 每个 example **真的能渲染**（renderBlock 不抛错且产物非空）
//   E. capabilitiesFor 对三种叫法返回同一个组件；未知输入抛错并带建议
//   F. theme schema 与 T.BASE 深相等；themeableRoots 恰好 5 个、
//      fixedRoots 恰好 article/shell
//   G. block schema 的 fields 与 R.RESERVED_KEYS 完全一致；precedence 五层
//   H. CLI 的 --json 与库输出深相等；人类输出含关键信息；未知 type 退出码 1
//   I. JSON round-trip 后深相等（确保没有函数 / undefined 混进去）
const H = require('./harness.js');
const path = require('path');
const fs = require('fs');
const { execFileSync, spawnSync } = require('child_process');

const LIB = path.join(__dirname, '..', 'skill', 'mp-wechat-layout');
const CLI = path.join(LIB, 'cli.js');
const R = require(path.join(LIB, 'lib', 'render.js'));
const A = require(path.join(LIB, 'lib', 'aliases.js'));
const T = require(path.join(LIB, 'lib', 'tokens.js'));
const CAP = require(path.join(LIB, 'lib', 'capabilities.js'));

const CANON = R.listComponents();
const SRC = 'https://mmbiz.qpic.cn/a.png';

// 跑一段可能抛错的代码，把异常拿回来（没抛就返回 null）。
function catchErr(fn) {
  try { fn(); return null; } catch (e) { return e; }
}

// ── 1. 组件集合与 REGISTRY 完全一致 ──
{
  const caps = CAP.capabilities();
  H.check('cap: version = 1', caps.version, 1);
  H.check('cap: generatedBy', caps.generatedBy, 'mp-wechat-layout');

  H.check('cap: 组件数 = REGISTRY 长度', caps.components.length, CANON.length);
  H.check('cap: 组件数 = 26', caps.components.length, 26);

  // 顺序 = listComponents() 的字典序（稳定输出）
  H.check('cap: 组件顺序 = listComponents() 顺序',
    caps.components.map(function (c) { return c.type; }), CANON);

  // type 唯一
  const types = caps.components.map(function (c) { return c.type; });
  H.check('cap: type 唯一', new Set(types).size, types.length);

  // 每个 registry 组件都有 capability，没有多余项
  const capTypes = new Set(types);
  const missing = CANON.filter(function (t) { return !capTypes.has(t); });
  H.check('cap: 每个 registry 组件都有 capability', missing, []);
  const extra = types.filter(function (t) { return CANON.indexOf(t) < 0; });
  H.check('cap: 没有多余的能力条目', extra, []);
}

// ── 2. 每个组件的对象形状 ──
{
  const FREEDOMS = ['high', 'medium', 'low'];
  const caps = CAP.capabilities();
  for (const comp of caps.components) {
    H.checkTrue('cap: ' + comp.type + ' displayName 非空',
      typeof comp.displayName === 'string' && comp.displayName.length > 0);
    H.checkTrue('cap: ' + comp.type + ' freedom 合法',
      FREEDOMS.indexOf(comp.freedom) >= 0);
    H.checkTrue('cap: ' + comp.type + ' freedom 沿用 COMPONENT_META',
      comp.freedom === (A.COMPONENT_META[comp.type] || {}).freedom);
    H.checkTrue('cap: ' + comp.type + ' aliases 三数组',
      Array.isArray(comp.aliases.names) && Array.isArray(comp.aliases.ids) &&
      Array.isArray(comp.aliases.en));
    H.checkTrue('cap: ' + comp.type + ' props 非空',
      Array.isArray(comp.props) && comp.props.length > 0);
    H.checkTrue('cap: ' + comp.type + ' example 非空',
      comp.example && typeof comp.example === 'object');
    // example 的 type 必须就是这个组件（不能张冠李戴）
    H.check('cap: ' + comp.type + ' example 的 type 正确',
      comp.example.type, comp.type);
  }
}

// ── 2b. 本批新增/扩展组件的 props 契约（2026-11-13）──
{
  const byType = {};
  for (const c of CAP.capabilities().components) byType[c.type] = c;
  const prop = function (type, name) {
    return (byType[type].props.filter(function (p) { return p.name === name; })[0]) || null;
  };

  // drag-carousel：三个新 prop 的默认值/枚举必须与组件源码一致。
  const dc = byType['drag-carousel'];
  H.check('cap-new: drag-carousel props 含 direction/framesPerView/peek',
    ['direction', 'framesPerView', 'peek'].every(function (n) {
      return !!prop('drag-carousel', n);
    }), true);
  H.check('cap-new: drag-carousel.direction 默认 horizontal',
    prop('drag-carousel', 'direction').default, 'horizontal');
  H.check('cap-new: drag-carousel.direction 枚举',
    prop('drag-carousel', 'direction').enum, ['horizontal', 'vertical']);
  H.check('cap-new: drag-carousel.framesPerView 默认 1',
    prop('drag-carousel', 'framesPerView').default, 1);
  H.check('cap-new: drag-carousel.peek 默认 0',
    prop('drag-carousel', 'peek').default, 0);
  H.check('cap-new: drag-carousel 9 个 props', dc.props.length, 9);

  // auto-carousel：逐帧 href/target 登记为契约（说明里写明是 images[i].*）。
  H.check('cap-new: auto-carousel props 含 href/target',
    !!prop('auto-carousel', 'href') && !!prop('auto-carousel', 'target'), true);
  H.check('cap-new: auto-carousel.target 默认 _blank',
    prop('auto-carousel', 'target').default, '_blank');
  H.checkContains('cap-new: auto-carousel.images 说明含 href',
    prop('auto-carousel', 'images').description, 'href');

  // door-reveal：10 个 props，src/height 必填，mode 只放行 independent。
  const door = byType['door-reveal'];
  H.check('cap-new: door-reveal displayName', door.displayName, '双开门揭晓');
  H.check('cap-new: door-reveal props 名单',
    door.props.map(function (p) { return p.name; }),
    ['src', 'leftSrc', 'rightSrc', 'height', 'bg', 'alt', 'dur', 'easing', 'trigger', 'mode']);
  H.check('cap-new: door-reveal.src 必填', prop('door-reveal', 'src').required, true);
  H.check('cap-new: door-reveal.height 必填', prop('door-reveal', 'height').required, true);
  H.check('cap-new: door-reveal.dur 默认 0.6', prop('door-reveal', 'dur').default, 0.6);
  H.check('cap-new: door-reveal.mode 枚举',
    prop('door-reveal', 'mode').enum, ['independent']);

  // layout-box：8 个 props，items/height 必填，columns 动态默认写 null。
  const box = byType['layout-box'];
  H.check('cap-new: layout-box displayName', box.displayName, '等分布局盒');
  H.check('cap-new: layout-box props 名单',
    box.props.map(function (p) { return p.name; }),
    ['items', 'columns', 'gap', 'height', 'scroll', 'snap', 'showScrollbar', 'caption']);
  H.check('cap-new: layout-box.items 必填', prop('layout-box', 'items').required, true);
  H.check('cap-new: layout-box.height 必填', prop('layout-box', 'height').required, true);
  H.check('cap-new: layout-box.columns 动态默认写 null',
    prop('layout-box', 'columns').default, null);
  H.check('cap-new: layout-box.gap 默认 2', prop('layout-box', 'gap').default, 2);
  H.check('cap-new: layout-box.caption 默认 true', prop('layout-box', 'caption').default, true);
  // 静态/横滑列数契约必须写进 description——Agent 照着 capabilities 抄 props，
  // 说明里漏掉「静态必须 columns === items.length」就会重现横向溢出。
  H.checkContains('cap-new: layout-box.columns 说明含静态必须等于 items.length',
    prop('layout-box', 'columns').description, 'items.length');
  H.checkContains('cap-new: layout-box.columns 说明含 scroll:true 出路',
    prop('layout-box', 'columns').description, 'scroll:true');
  H.checkContains('cap-new: layout-box.scroll 说明含静态列数约束',
    prop('layout-box', 'scroll').description, 'columns 必须等于 items.length');
}

// ── 3. 每个 prop 的字段 ──
{
  const TYPES = ['string', 'number', 'boolean', 'object', 'array', 'any'];
  const caps = CAP.capabilities();
  let propTotal = 0;
  for (const comp of caps.components) {
    const names = new Set();
    for (const p of comp.props) {
      propTotal++;
      H.checkTrue('cap: ' + comp.type + '.' + p.name + ' name 是字符串',
        typeof p.name === 'string' && p.name.length > 0);
      H.checkTrue('cap: ' + comp.type + '.' + p.name + ' name 组件内唯一',
        !names.has(p.name));
      names.add(p.name);
      H.checkTrue('cap: ' + comp.type + '.' + p.name + ' type 合法',
        TYPES.indexOf(p.type) >= 0);
      H.checkTrue('cap: ' + comp.type + '.' + p.name + ' required 是布尔',
        typeof p.required === 'boolean');
      H.checkTrue('cap: ' + comp.type + '.' + p.name + ' default 可 JSON 序列化',
        p.default === undefined ||
        JSON.stringify(p.default) !== undefined);
      H.checkTrue('cap: ' + comp.type + '.' + p.name + ' description 非空',
        typeof p.description === 'string' && p.description.length > 0);
      H.checkTrue('cap: ' + comp.type + '.' + p.name + ' enum 为 null 或数组',
        p.enum === null || Array.isArray(p.enum));
      H.checkTrue('cap: ' + comp.type + '.' + p.name + ' default 不是 undefined',
        p.default !== undefined);
    }
    // props 表的 name 集合必须与组件源码里的 props.<name> 引用一致
    const src = fs.readFileSync(path.join(LIB, 'components', comp.type + '.js'), 'utf8');
    const used = new Set();
    let m;
    const re = /props\.([A-Za-z_$][A-Za-z0-9_$]*)/g;
    while ((m = re.exec(src)) !== null) used.add(m[1]);
    const missing = [...used].filter(function (n) { return !names.has(n); });
    H.check('cap: ' + comp.type + ' props 表覆盖了源码里全部 props.<name>',
      missing, []);
  }
  H.check('cap: props 总数 = 237', propTotal, 237);
}

// ── 4. 每个 example 真的能渲染 ──
{
  const caps = CAP.capabilities();
  for (const comp of caps.components) {
    const html = (function () {
      try { return R.renderBlock(comp.example); } catch (e) { return 'THREW: ' + e.message; }
    })();
    H.checkTrue('cap: ' + comp.type + ' example 可渲染且非空',
      typeof html === 'string' && html.length > 0 && html.indexOf('THREW:') !== 0);
  }
}

// ── 5. capabilitiesFor：三种叫法 + 未知输入 ──
{
  // 清单第 1 项 = 无缝图 → image-card
  const byType = CAP.capabilitiesFor('image-card');
  const byName = CAP.capabilitiesFor('无缝图（深色模式高亮）');
  const byId = CAP.capabilitiesFor(1);
  H.check('cap: capabilitiesFor 英文名 / 中文名 / 编号返回同一组件',
    [byType, byName, byId], [byType, byType, byType]);

  // 英文别名也算
  H.check('cap: capabilitiesFor 英文别名解析到同一组件',
    CAP.capabilitiesFor('banner'), byType);

  // 未知输入抛错，且带建议
  const e = catchErr(function () { CAP.capabilitiesFor('压根不存在的组件'); });
  H.checkTrue('cap: capabilitiesFor 未知输入抛错', !!e);
  H.check('cap: 未知输入错误码是别名层的', e && e.code, 'ALIAS_UNKNOWN');
  H.checkTrue('cap: 未知输入带 suggestions', !!(e && e.suggestions && e.suggestions.length));

  // planned / unsupported 也直接抛（不静默降级）
  const planned = ROADMAP_PLANNED();
  if (planned) {
    const ep = catchErr(function () { CAP.capabilitiesFor(planned); });
    H.checkTrue('cap: planned 项抛错（不静默降级）', !!ep);
    H.check('cap: planned 项错误码', ep && ep.code, 'ALIAS_NOT_IMPLEMENTED');
  }
}

// 从 roadmap 里挑一条 planned 项（用来验证「已登记但未实现」也抛错）。
function ROADMAP_PLANNED() {
  const roadmap = JSON.parse(fs.readFileSync(
    path.join(LIB, 'references', 'component-roadmap.json'), 'utf8'));
  const it = (roadmap.items || []).filter(function (x) {
    return x.status === 'planned';
  })[0];
  return it ? it.name : null;
}

// ── 6. theme schema ──
{
  const ts = CAP.themeSchema();
  H.check('cap: themeableRoots 恰好 5 个', ts.themeableRoots.length, 5);
  H.check('cap: themeableRoots 内容',
    ts.themeableRoots, ['color', 'type', 'space', 'radius', 'motion']);
  H.check('cap: fixedRoots 恰好 2 个', ts.fixedRoots.length, 2);
  H.check('cap: fixedRoots = article/shell', ts.fixedRoots, ['article', 'shell']);
  H.checkTrue('cap: theme notes 非空', typeof ts.notes === 'string' && ts.notes.length > 0);

  // tokens 必须与 T.BASE 的对应根深相等
  H.check('cap: theme.tokens.color = T.BASE.color', ts.tokens.color, T.BASE.color);
  H.check('cap: theme.tokens.type = T.BASE.type', ts.tokens.type, T.BASE.type);
  H.check('cap: theme.tokens.space = T.BASE.space', ts.tokens.space, T.BASE.space);
  H.check('cap: theme.tokens.radius = T.BASE.radius', ts.tokens.radius, T.BASE.radius);
  H.check('cap: theme.tokens.motion = T.BASE.motion', ts.tokens.motion, T.BASE.motion);

  // tokens 里不能有 article / shell（不可主题化）
  H.checkTrue('cap: theme.tokens 不含 article / shell',
    ts.tokens.article === undefined && ts.tokens.shell === undefined);

  // 深拷贝：改 schema 不得污染 T.BASE
  const copy = CAP.themeSchema();
  copy.tokens.color.night.bg = '#000000';
  H.check('cap: theme.tokens 是深拷贝（改它不影响 T.BASE）',
    T.BASE.color.night.bg, '#12212b');

  // color.bubble token 必须在（danmaku 的气泡底）
  H.check('cap: theme.tokens.color.bubble 存在',
    ts.tokens.color.bubble, 'rgba(0,0,0,0.45)');
}

// ── 7. block schema ──
{
  const bs = CAP.blockSchema();
  H.check('cap: block.fields = R.RESERVED_KEYS', bs.fields, R.RESERVED_KEYS);
  H.check('cap: block.fields 内容',
    bs.fields, ['type', 'preset', 'overrides', 'style', 'rawHtml', 'rawSvg']);
  H.check('cap: block.precedence 五层', bs.precedence.length, 5);
  H.check('cap: block.precedence 内容', bs.precedence,
    ['component-default', 'alias-preset', 'preset', 'props', 'overrides']);
  H.check('cap: block.raw.fields', bs.raw.fields, ['rawHtml', 'rawSvg']);
  H.check('cap: block.raw.conflictWith', bs.raw.conflictWith,
    ['type', 'preset', 'overrides']);
  H.check('cap: block.style.maxLength = 2000', bs.style.maxLength, 2000);
  H.check('cap: block.style.escaped = true', bs.style.escaped, true);

  const EXPECTED_ERRORS = ['THEME_INVALID', 'THEME_NOT_ALLOWED', 'THEME_UNKNOWN_PATH',
    'THEME_TYPE_MISMATCH', 'PRESET_TYPE_MISMATCH', 'PRESET_INVALID',
    'OVERRIDES_INVALID', 'STYLE_INVALID', 'RAW_CONFLICT', 'RAW_INVALID'];
  H.check('cap: block.errors 覆盖全部 10 个错误码', bs.errors, EXPECTED_ERRORS);
}

// ── 8. JSON round-trip ──
{
  const caps = CAP.capabilities();
  const round = JSON.parse(JSON.stringify(caps));
  H.check('cap: JSON round-trip 后深相等', round, caps);

  // 单组件也一样
  const one = CAP.capabilitiesFor('svg-card');
  H.check('cap: 单组件 JSON round-trip 后深相等',
    JSON.parse(JSON.stringify(one)), one);

  // 库里不得有函数 / undefined（否则 JSON 会丢字段）
  let bad = 0;
  JSON.stringify(caps, function (k, v) {
    if (typeof v === 'function') bad++;
    return v;
  });
  H.check('cap: schema 里没有函数', bad, 0);
}

// ── 9. CLI ──
{
  // --json 与库输出深相等
  const out = execFileSync('node', [CLI, 'capabilities', '--json'], { encoding: 'utf8' });
  H.check('cap: CLI --json 与库输出深相等', JSON.parse(out), CAP.capabilities());

  // 单组件 --json
  const outOne = execFileSync('node', [CLI, 'capabilities', 'image-card', '--json'], { encoding: 'utf8' });
  H.check('cap: CLI 单组件 --json 与库输出深相等',
    JSON.parse(outOne), CAP.capabilitiesFor('image-card'));

  // 人类输出：总览表
  const human = execFileSync('node', [CLI, 'capabilities'], { encoding: 'utf8' });
  H.checkContains('cap: CLI 总览输出含 image-card', human, 'image-card');
  H.checkContains('cap: CLI 总览输出含中文名', human, '通栏图卡');
  H.checkContains('cap: CLI 总览输出含 props 数', human, 'props');

  // 人类输出：单组件的 props 表
  const humanOne = execFileSync('node', [CLI, 'capabilities', 'image-card'], { encoding: 'utf8' });
  H.checkContains('cap: CLI 单组件输出含 src', humanOne, 'src');
  H.checkContains('cap: CLI 单组件输出含 description', humanOne, '图片地址');
  H.checkContains('cap: CLI 单组件输出含 example', humanOne, 'mmbiz');

  // 编号解析到 image-card
  const humanId = execFileSync('node', [CLI, 'capabilities', '1'], { encoding: 'utf8' });
  H.checkContains('cap: CLI 编号 1 解析到 image-card', humanId, 'image-card');
  H.checkContains('cap: CLI 编号 1 输出含中文名', humanId, '通栏图卡');

  // 未知 type：退出码 1，且不打 stack
  const bad = spawnSync('node', [CLI, 'capabilities', '压根不存在的组件'], { encoding: 'utf8' });
  H.check('cap: CLI 未知 type 退出码 1', bad.status, 1);
  H.checkNotContains('cap: CLI 未知 type 不打 stack', bad.stderr, 'at Object.');
  H.checkContains('cap: CLI 未知 type 错误信息可读', bad.stderr, '未知的组件类型');

  // 其它子命令不受影响
  const comps = execFileSync('node', [CLI, 'components', '--json'], { encoding: 'utf8' });
  H.checkTrue('cap: components --json 仍可解析', JSON.parse(comps).components.length === 26);
  const road = execFileSync('node', [CLI, 'roadmap', '--json'], { encoding: 'utf8' });
  H.checkTrue('cap: roadmap --json 仍可解析', JSON.parse(road).total === 748);
}

// ── 10. 与 lib 层的一致性（不是第二份实现）──
{
  // 保留键来自 render.js，不是 capabilities 自己抄的
  H.check('cap: RESERVED_KEYS 由 render.js 导出（单一事实源）',
    R.RESERVED_KEYS, ['type', 'preset', 'overrides', 'style', 'rawHtml', 'rawSvg']);

  // 别名来自 aliases.js
  const comp = CAP.capabilitiesFor('image-card');
  H.check('cap: aliases 来自 aliases.js（names 一致）',
    comp.aliases.names, A.aliasesOf('image-card').names);
  H.check('cap: aliases 来自 aliases.js（ids 一致）',
    comp.aliases.ids, A.aliasesOf('image-card').ids);
  H.check('cap: aliases 来自 aliases.js（en 一致）',
    comp.aliases.en, A.aliasesOf('image-card').en);

  // 组件集合来自 render.js
  H.check('cap: 组件集合来自 render.js',
    CAP.capabilities().components.map(function (c) { return c.type; }), CANON);
}

H.summary();
