// P1 组件清单 roadmap + 别名解析层的回归。
//
// 这一层解决的是「同一个组件的三种叫法」：
//   英文 canonical type（'drag-carousel'）/ 清单中文名（'无缝图（深色模式高亮）'）/ 编号（1）
//
// 固化六个不变量：
//   1. roadmap 清单本身是自洽的：748 项齐全、编号唯一、字段齐、状态计数对得上
//   2. 映射是**保守**的：implemented/mapped 的项必须落在 REGISTRY 的 canonical type 上；
//      planned/unsupported 的项不得挂着 canonical type（否则就是「说没做其实做了」）
//   3. 现有 24 个组件每一个都被清单覆盖到（不许有孤儿组件）
//   4. 三种叫法都能解析到同一个 canonical type
//   5. preset 只是**默认**：显式 props 覆盖它；canonical 输入逐字节不变
//   6. 做不到的项要**报错并给建议**，不能悄悄降级
const H = require('./harness.js');
const path = require('path');
const fs = require('fs');
const { execFileSync } = require('child_process');

const LIB = path.join(__dirname, '..', 'skill', 'mp-wechat-layout');
const R = require(path.join(LIB, 'lib', 'render.js'));
const A = require(path.join(LIB, 'lib', 'aliases.js'));
const C = require(path.join(LIB, 'lib', 'check.js'));
const V = require(path.join(LIB, 'lib', 'validate.js'));

const ROADMAP_PATH = path.join(LIB, 'references', 'component-roadmap.json');
const ROADMAP = JSON.parse(fs.readFileSync(ROADMAP_PATH, 'utf8'));
const ITEMS = ROADMAP.items;

const CANON = R.listComponents();
const SRC = 'https://mmbiz.qpic.cn/a.png';

// ── 1. roadmap 文件本身 ──
{
  H.check('roadmap: total = 748', ROADMAP.total, 748);
  H.check('roadmap: items 齐全（748）', ITEMS.length, 748);

  const ids = new Set(ITEMS.map(function (i) { return i.id; }));
  H.check('roadmap: 编号唯一', ids.size, 748);

  const REQUIRED = ['id', 'name', 'displayName', 'category', 'highlight', 'isNew',
    'family', 'mapsTo', 'preset', 'status', 'priority', 'notes'];
  let missing = 0;
  for (const it of ITEMS) {
    for (const k of REQUIRED) {
      if (!Object.prototype.hasOwnProperty.call(it, k)) { missing++; break; }
    }
    if (typeof it.id !== 'number' || typeof it.name !== 'string' ||
      typeof it.displayName !== 'string' || typeof it.category !== 'string' ||
      typeof it.highlight !== 'boolean' || typeof it.isNew !== 'boolean' ||
      typeof it.family !== 'string' || typeof it.mapsTo !== 'string' ||
      typeof it.status !== 'string' || typeof it.priority !== 'string' ||
      typeof it.notes !== 'string' || it.notes.length === 0) {
      missing++;
    }
  }
  H.check('roadmap: 每项必需字段齐全且类型正确', missing, 0);

  const STATUSES = ['implemented', 'mapped', 'planned', 'unsupported'];
  const PRIORITIES = ['P0', 'P1', 'P2', 'P3'];
  H.check('roadmap: status 取值合法', ITEMS.every(function (i) { return STATUSES.indexOf(i.status) >= 0; }), true);
  H.check('roadmap: priority 取值合法', ITEMS.every(function (i) { return PRIORITIES.indexOf(i.priority) >= 0; }), true);

  const cnt = { implemented: 0, mapped: 0, planned: 0, unsupported: 0 };
  for (const it of ITEMS) cnt[it.status]++;
  H.check('roadmap: 状态计数之和 = 748',
    cnt.implemented + cnt.mapped + cnt.planned + cnt.unsupported, 748);
  H.check('roadmap: statusCounts 与实际一致', ROADMAP.statusCounts, cnt);

  // 类别：22 个，计数与实际条目数一致
  H.check('roadmap: 22 个类别', ROADMAP.categories.length, 22);
  let catBad = 0;
  for (const c of ROADMAP.categories) {
    const n = ITEMS.filter(function (i) { return i.category === c.name; }).length;
    if (n !== c.count) catBad++;
  }
  H.check('roadmap: 各类别计数与实际一致', catBad, 0);
  H.check('roadmap: 类别计数之和 = 748',
    ROADMAP.categories.reduce(function (s, c) { return s + c.count; }, 0), 748);

  // 族：计数与实际一致
  let famBad = 0;
  for (const f of ROADMAP.families) {
    const n = ITEMS.filter(function (i) { return i.family === f.name; }).length;
    if (n !== f.count) famBad++;
  }
  H.check('roadmap: 各族计数与实际一致', famBad, 0);
  H.check('roadmap: 族计数之和 = 748',
    ROADMAP.families.reduce(function (s, f) { return s + f.count; }, 0), 748);

  // 映射保守性：能用的必须挂在 canonical type 上，不能用的不许挂
  const badMap = ITEMS.filter(function (i) {
    if (i.status === 'implemented' || i.status === 'mapped') return CANON.indexOf(i.mapsTo) < 0;
    return i.mapsTo !== '';
  });
  H.check('roadmap: implemented/mapped 都挂在 canonical type 上，planned/unsupported 不挂',
    badMap.length, 0);

  // 现有 26 个组件每一个都被清单覆盖（不许有孤儿组件）
  const orphans = CANON.filter(function (t) {
    return !ITEMS.some(function (i) {
      return i.mapsTo === t && (i.status === 'implemented' || i.status === 'mapped');
    });
  });
  H.check('roadmap: 现有组件都被清单覆盖（无孤儿）', orphans.join(','), '');

  // 本批（drag-carousel 方向/多帧/预感应、door-reveal、layout-box）直接覆盖的
  // 清单项：mapsTo / status / preset 必须与实现契约一致（只钉这 10 条，
  // 不做全表重写）。
  const DIRECT = {
    38: { mapsTo: 'layout-box', status: 'mapped', preset: { columns: 2, scroll: true } },
    58: { mapsTo: 'drag-carousel', status: 'mapped', preset: { direction: 'vertical' } },
    123: { mapsTo: 'door-reveal', status: 'implemented', preset: null },
    466: { mapsTo: 'drag-carousel', status: 'mapped', preset: { framesPerView: 2, peek: 10 } },
    567: { mapsTo: 'drag-carousel', status: 'mapped', preset: { direction: 'vertical' } },
    773: { mapsTo: 'layout-box', status: 'mapped', preset: { scroll: true } },
    912: { mapsTo: 'layout-box', status: 'mapped', preset: { scroll: true, snap: true } },
    1840: { mapsTo: 'drag-carousel', status: 'mapped', preset: { framesPerView: 2, peek: 10 } },
    1841: { mapsTo: 'drag-carousel', status: 'mapped', preset: { peek: 10 } },
    2237: { mapsTo: 'drag-carousel', status: 'mapped', preset: { direction: 'vertical' } },
  };
  for (const id of Object.keys(DIRECT)) {
    const it = ITEMS.filter(function (x) { return x.id === Number(id); })[0];
    const want = DIRECT[id];
    H.check('roadmap-direct: 第 ' + id + ' 项 mapsTo', it && it.mapsTo, want.mapsTo);
    H.check('roadmap-direct: 第 ' + id + ' 项 status', it && it.status, want.status);
    H.check('roadmap-direct: 第 ' + id + ' 项 preset',
      it && JSON.stringify(it.preset), JSON.stringify(want.preset));
  }
  H.check('roadmap-direct: statusCounts 已同步本批 10 项',
    [ROADMAP.statusCounts.implemented, ROADMAP.statusCounts.mapped,
      ROADMAP.statusCounts.planned, ROADMAP.statusCounts.unsupported],
    [4, 71, 536, 137]);

  // 每个 implemented/mapped 的项都能解析到它声明的 canonical type
  let resolveBad = 0;
  for (const it of ITEMS) {
    if (it.status !== 'implemented' && it.status !== 'mapped') continue;
    let r = null;
    try { r = A.resolveType(it.id); } catch (e) { resolveBad++; continue; }
    if (!r || r.type !== it.mapsTo) resolveBad++;
  }
  H.check('roadmap: 每个 implemented/mapped 项按编号都能解析到自己的 canonical type',
    resolveBad, 0);
}

// ── 2. resolveType：三种叫法 ──
{
  const item = ITEMS.filter(function (i) { return i.id === 1; })[0];
  H.check('resolveType: canonical type 原样返回',
    A.resolveType('drag-carousel').type, 'drag-carousel');
  H.check('resolveType: canonical type 的 preset 为 null',
    A.resolveType('drag-carousel').preset, null);
  H.check('resolveType: canonical type 的 item 为 null',
    A.resolveType('drag-carousel').item, null);

  const byId = A.resolveType(1);
  H.check('resolveType: 数字编号 → canonical type', byId.type, 'image-card');
  H.check('resolveType: 数字编号命中方式', byId.matchedBy, 'id');
  H.check('resolveType: 数字编号带回 preset', byId.preset, item.preset);

  const byIdStr = A.resolveType('1');
  H.check('resolveType: 数字字符串编号 → 同一个 canonical type', byIdStr.type, byId.type);
  H.check('resolveType: 数字字符串编号命中方式', byIdStr.matchedBy, 'id');

  const byName = A.resolveType(item.name);
  H.check('resolveType: 中文名 → 同一个 canonical type', byName.type, byId.type);
  H.check('resolveType: 中文名命中方式', byName.matchedBy, 'name');

  // 清单原文（带「（高亮）」/「NEW」尾巴的那种）也要能解析
  const rawItem = ITEMS.filter(function (i) { return i.raw !== i.name; })[0];
  const byRaw = A.resolveType(rawItem.raw);
  H.check('resolveType: 清单原文 → 同一个 canonical type', byRaw.type, byRaw.item.mapsTo);
  H.check('resolveType: 清单原文命中方式', byRaw.matchedBy, 'raw');

  const byDisplay = A.resolveType(item.displayName);
  H.check('resolveType: 短名 → 同一个 canonical type', byDisplay.type, byId.type);

  // 带「（高亮）」/「NEW」的原文要能解析
  const rawWithMark = ITEMS.filter(function (i) {
    return i.raw.indexOf('高亮') >= 0 || i.raw.indexOf('NEW') >= 0;
  });
  H.checkTrue('roadmap: 存在带「高亮」/「NEW」的原文条目', rawWithMark.length > 0);
  // planned/unsupported 的项本来就会抛错——但抛错必须**指向这一条**
  // （e.item 就是它），这才叫「解析到了，只是做不出来」。
  let rawBad = 0;
  for (const it of rawWithMark) {
    try {
      const r = A.resolveType(it.raw);
      if (r.type !== it.mapsTo) rawBad++;
    } catch (e) {
      const pointed = e.item && e.item.id === it.id;
      const expectedThrow = it.status === 'planned' || it.status === 'unsupported';
      if (!pointed || !expectedThrow) rawBad++;
    }
  }
  H.check('resolveType: 带「高亮」/「NEW」的原文全部可解析', rawBad, 0);

  // 英文别名
  H.check('resolveType: 英文别名可用', A.resolveType('flip-card').type, 'card-flip');
  H.check('resolveType: 英文别名命中方式', A.resolveType('flip-card').matchedBy, 'alias');

  // 每个清单项按编号都必须能解析（planned/unsupported 抛错也算「解析到该条目」）
  let idBad = 0;
  for (const it of ITEMS) {
    try {
      const r = A.resolveType(it.id);
      if (r.type !== it.mapsTo) idBad++;
    } catch (e) {
      if (e.code !== 'ALIAS_NOT_IMPLEMENTED' && e.code !== 'ALIAS_UNSUPPORTED') idBad++;
    }
  }
  H.check('resolveType: 748 个编号全部有确定归宿', idBad, 0);
}

// ── 3. 做不到的项必须报错并给建议 ──
{
  const planned = ITEMS.filter(function (i) { return i.status === 'planned'; })[0];
  let err = null;
  try { A.resolveType(planned.id); } catch (e) { err = e; }
  H.checkTrue('resolveType: planned 项抛错', !!err);
  H.check('resolveType: planned 错误码', err && err.code, 'ALIAS_NOT_IMPLEMENTED');
  H.checkContains('resolveType: planned 错误信息写明「已登记但未实现」', err && err.message, '已登记但未实现');
  H.checkContains('resolveType: planned 错误信息带族', err && err.message, planned.family);
  H.checkContains('resolveType: planned 错误信息带优先级', err && err.message, planned.priority);
  H.check('resolveType: planned 给 3 条建议', (err && err.suggestions || []).length, 3);
  H.checkTrue('resolveType: 建议都是可用组件',
    (err && err.suggestions || []).every(function (s) { return CANON.indexOf(s.type) >= 0; }));

  const unsup = ITEMS.filter(function (i) { return i.status === 'unsupported'; })[0];
  let err2 = null;
  try { A.resolveType(unsup.id); } catch (e) { err2 = e; }
  H.checkTrue('resolveType: unsupported 项抛错', !!err2);
  H.check('resolveType: unsupported 错误码', err2 && err2.code, 'ALIAS_UNSUPPORTED');
  H.checkContains('resolveType: unsupported 错误信息写明「平台不支持」', err2 && err2.message, '平台不支持');
  H.check('resolveType: unsupported 也给 3 条建议', (err2 && err2.suggestions || []).length, 3);

  let err3 = null;
  try { A.resolveType('压根不存在的组件'); } catch (e) { err3 = e; }
  H.checkTrue('resolveType: 未知输入抛错', !!err3);
  H.check('resolveType: 未知输入错误码', err3 && err3.code, 'ALIAS_UNKNOWN');
  H.checkContains('resolveType: 未知输入错误信息带可用列表', err3 && err3.message, '可用');
  H.checkTrue('resolveType: 未知输入带建议', (err3 && err3.suggestions || []).length > 0);

  let err4 = null;
  try { A.resolveType(null); } catch (e) { err4 = e; }
  H.checkTrue('resolveType: 空输入抛错', !!err4);
}

// ── 4. render 集成：preset 是默认、显式 props 覆盖、canonical 不变 ──
{
  const item = ITEMS.filter(function (i) { return i.id === 1; })[0];
  const base = { src: SRC, height: 300 };

  const byName = R.renderBlock(Object.assign({ type: item.name }, base));
  const byNum = R.renderBlock(Object.assign({ type: item.id }, base));
  H.check('render: 中文名与编号渲染结果一致', byName === byNum, true);
  H.checkContains('render: preset 生效（拼缝 -0.33vw）', byName, '-0.33vw');

  const overridden = R.renderBlock(Object.assign({ type: item.id }, base, { seam: '0' }));
  H.checkNotContains('render: 显式 props 覆盖 preset', overridden, '-0.33vw');

  // ★ canonical 输入逐字节不变 ★
  // 别名层只在非 canonical 输入时生效；canonical 输入必须与「直接调用组件函数」
  // 产出的 HTML 完全一致——这是现有 52 个测试文件之外的又一道回归网。
  const SPOT = [
    { type: 'image-card', props: { src: SRC, height: 300 } },
    { type: 'motion-in', props: { items: [{ lines: ['甲'] }, { lines: ['乙'] }], height: 200 } },
    { type: 'tap-switch', props: { items: [{ lines: ['甲'] }, { lines: ['乙'] }], height: 200 } },
    { type: 'wipe-reveal', props: { content: { lines: ['甲'] }, height: 200 } },
  ];
  for (const s of SPOT) {
    H.check('render: canonical 输入逐字节不变 — ' + s.type,
      R.renderBlock(Object.assign({ type: s.type }, s.props)),
      R.REGISTRY[s.type](s.props));
  }

  // 别名渲染出来的正文要过得了合规检查
  const body = R.renderBody([
    { type: item.name, src: SRC, height: 300 },
    { type: item.id, src: SRC, height: 300 },
  ]);
  H.check('render: 别名渲染 validate 0 error', V.validate(body).errors.length, 0);

  // 做不到的项在渲染期也要报错（不悄悄降级）
  const planned = ITEMS.filter(function (i) { return i.status === 'planned'; })[0];
  let rerr = null;
  try { R.renderBlock({ type: planned.id }); } catch (e) { rerr = e; }
  H.checkTrue('render: planned 项在渲染期抛错', !!rerr);
  H.checkContains('render: 渲染期错误信息带「已登记但未实现」', rerr && rerr.message, '已登记但未实现');

  // listComponents 只认 canonical type（别名不许混进去）
  H.check('render: listComponents 仍是 26 个 canonical type', CANON.length, 26);
  H.checkTrue('render: listComponents 里没有中文名',
    CANON.every(function (t) { return !/[一-龥]/.test(t); }));
}

// ── 5. check 集成 ──
{
  const item = ITEMS.filter(function (i) { return i.id === 1; })[0];
  const has = function (list, code) {
    return list.some(function (i) { return i.code === code; });
  };

  const r1 = C.check({ title: 'x', blocks: [{ type: item.name, src: SRC, height: 300 }] });
  H.checkTrue('check: 中文名不报 COMPONENT_UNKNOWN', !has(r1.blocking, 'COMPONENT_UNKNOWN'));
  H.check('check: 中文名 0 阻断项', r1.blocking.length, 0);

  const r2 = C.check({ title: 'x', blocks: [{ type: item.id, src: SRC, height: 300 }] });
  H.checkTrue('check: 编号不报 COMPONENT_UNKNOWN', !has(r2.blocking, 'COMPONENT_UNKNOWN'));

  const planned = ITEMS.filter(function (i) { return i.status === 'planned'; })[0];
  const r3 = C.check({ title: 'x', blocks: [{ type: planned.id }] });
  H.checkTrue('check: planned 报 COMPONENT_NOT_IMPLEMENTED', has(r3.blocking, 'COMPONENT_NOT_IMPLEMENTED'));
  H.checkContains('check: planned 的阻断信息带建议',
    (r3.blocking.filter(function (i) { return i.code === 'COMPONENT_NOT_IMPLEMENTED'; })[0] || {}).fix,
    '改用');

  const unsup = ITEMS.filter(function (i) { return i.status === 'unsupported'; })[0];
  const r4 = C.check({ title: 'x', blocks: [{ type: unsup.id }] });
  H.checkTrue('check: unsupported 报 COMPONENT_UNSUPPORTED', has(r4.blocking, 'COMPONENT_UNSUPPORTED'));

  const r5 = C.check({ title: 'x', blocks: [{ type: '压根不存在的组件' }] });
  H.checkTrue('check: 未知类型报 COMPONENT_UNKNOWN', has(r5.blocking, 'COMPONENT_UNKNOWN'));

  // 已建成的组件一个都不许再被误报「未知组件类型」
  let unknownBad = 0;
  for (const t of CANON) {
    const r = C.check({ title: 'x', blocks: [{ type: t }] });
    if (has(r.blocking, 'COMPONENT_UNKNOWN')) unknownBad++;
  }
  H.check('check: 已建成的组件都不报 COMPONENT_UNKNOWN', unknownBad, 0);
}

// ── 6. CLI：components --json / roadmap --json ──
{
  const runCli = function (args) {
    try {
      const out = execFileSync('node', [path.join(LIB, 'cli.js')].concat(args),
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 20000 });
      return { code: 0, out: out };
    } catch (e) {
      return { code: e.status, out: (e.stdout || '') + (e.stderr || '') };
    }
  };

  const human = runCli(['components']);
  H.check('cli: components 退出码 0', human.code, 0);
  H.checkContains('cli: components 人读输出列出 drag-carousel', human.out, 'drag-carousel');
  H.checkContains('cli: components 人读输出列出全部 26 个', human.out, CANON[CANON.length - 1]);

  const json = runCli(['components', '--json']);
  H.check('cli: components --json 退出码 0', json.code, 0);
  let parsed = null;
  try { parsed = JSON.parse(json.out); } catch (e) { parsed = null; }
  H.checkTrue('cli: components --json 是合法 JSON', !!parsed);
  H.check('cli: components --json 列出 26 个组件', parsed && parsed.components.length, 26);
  const dc = parsed && parsed.components.filter(function (c) { return c.type === 'drag-carousel'; })[0];
  H.checkTrue('cli: components --json 含 drag-carousel', !!dc);
  H.checkTrue('cli: components --json 每项字段齐',
    parsed && parsed.components.every(function (c) {
      return typeof c.type === 'string' && typeof c.displayName === 'string' &&
        Array.isArray(c.aliases) && typeof c.freedom === 'string' && Array.isArray(c.props);
    }));
  H.check('cli: components --json 的 roadmap.total', parsed && parsed.roadmap.total, 748);
  const rs = A.roadmapSummary();
  H.check('cli: components --json 的 roadmap 状态计数与 roadmapSummary 一致',
    parsed && [parsed.roadmap.implemented, parsed.roadmap.mapped,
      parsed.roadmap.planned, parsed.roadmap.unsupported],
    [rs.implemented, rs.mapped, rs.planned, rs.unsupported]);
  H.check('cli: components --json 的 roadmap.categories', parsed && parsed.roadmap.categories.length, 22);

  const rh = runCli(['roadmap']);
  H.check('cli: roadmap 退出码 0', rh.code, 0);
  H.checkContains('cli: roadmap 人读输出有总数', rh.out, '748');
  H.checkContains('cli: roadmap 人读输出有状态分布', rh.out, 'implemented');

  const rhj = runCli(['roadmap', '--json']);
  H.check('cli: roadmap --json 退出码 0', rhj.code, 0);
  let rparsed = null;
  try { rparsed = JSON.parse(rhj.out); } catch (e) { rparsed = null; }
  H.checkTrue('cli: roadmap --json 是合法 JSON', !!rparsed);
  H.check('cli: roadmap --json 的 total', rparsed && rparsed.total, 748);
  H.check('cli: roadmap --json 的状态之和', rparsed &&
    rparsed.status.implemented + rparsed.status.mapped +
    rparsed.status.planned + rparsed.status.unsupported, 748);
  H.check('cli: roadmap --json 的类别数', rparsed && rparsed.categories.length, 22);
  H.checkTrue('cli: roadmap --json 的族数', rparsed && rparsed.families.length > 0);
  H.checkTrue('cli: roadmap --json 列出下一批待实现',
    rparsed && Array.isArray(rparsed.next) && rparsed.next.length > 0);
  H.checkTrue('cli: roadmap --json 的下一批都是 planned',
    rparsed && rparsed.next.every(function (i) {
      return A.listAliases().some(function (a) { return a.id === i.id && a.status === 'planned'; });
    }));
}

H.summary();
