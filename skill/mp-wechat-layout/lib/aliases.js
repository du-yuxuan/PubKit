// 别名解析层 —— 同一个组件的三种叫法都能用。
//
//   英文 canonical type：  { "type": "drag-carousel" }
//   中文名（清单原文）：     { "type": "无缝图（深色模式高亮）" }
//   清单编号：              { "type": 1 }
//
// 这层是**纯解析**，不碰渲染：render.js / check.js 都在入口处先过
// resolveType()，拿到的还是那个 canonical type + 一份 preset 默认 props。
//
// ── 为什么要有这一层 ──
//
// 组件清单是给人看的（中文名 + 编号），组件注册表是给代码看的（英文 type）。
// 两边对不上时，Agent 只能靠猜——「用户说的『无缝图』到底是哪个组件」
// 是个反复出错的地方。把这份对应关系固化进仓库（references/component-roadmap.json），
// 解析层只做「查表 + 报错时说清楚为什么不行」，就再也不会猜错。
//
// ── 状态语义（status）──
//
//   implemented  清单里的这一项**就是**某个 canonical 组件本身（1:1）
//   mapped       能用现有组件 + 明确的 props/preset 做出来（等价映射）
//   planned      需要新机制或新组件才能做（已登记，未实现）
//   unsupported  需要 JS / 随机数 / 真 3D / 音视频自动播放等微信正文不支持的能力
//
// planned / unsupported 在 resolveType 里**抛错**而不是悄悄降级——
// 悄悄降级出来的产物和用户要的东西长得不一样，那比报错更糟。
//
// 只读依赖：roadmap 是仓库内的静态 JSON，零外部依赖。
'use strict';

const fs = require('fs');
const path = require('path');

const ROADMAP_PATH = path.join(__dirname, '..', 'references', 'component-roadmap.json');

// ── 组件元信息（CLI 的 components --json 用）──
//
// displayName：中文显示名（给人看）
// freedom：定制自由度 —— high=内容与结构都能换 / medium=内容能换、结构固定 /
//          low=只换素材与参数
// props：关键 props（速查用，不追求穷举；完整契约见 references/component-catalog.md）
const COMPONENT_META = {
  'drag-carousel': {
    displayName: '拖拽轮播',
    freedom: 'medium',
    props: ['images', 'height', 'snap', 'snapStop', 'showScrollbar', 'seamFix',
      'direction', 'framesPerView', 'peek'],
  },
  'swipe-gallery': {
    displayName: '渐现渐隐画廊',
    freedom: 'medium',
    props: ['images', 'height', 'perFrame', 'showDots', 'dotColor'],
  },
  'auto-carousel': {
    displayName: '无缝自播轮播',
    freedom: 'medium',
    props: ['images', 'height', 'perFrame', 'seamless', 'showDots', 'dotColor',
      'href', 'target'],
  },
  'snap-gallery': {
    displayName: '共享画布轮播',
    freedom: 'medium',
    props: ['frames', 'ratio', 'snap', 'showScrollbar'],
  },
  'tap-slider': {
    displayName: '图片点击切换',
    freedom: 'medium',
    props: ['images', 'height', 'transition', 'trigger', 'dotColor'],
  },
  'tap-switch': {
    displayName: '任意内容点击切换',
    freedom: 'high',
    props: ['items', 'images', 'height', 'transition', 'trigger', 'dotColor'],
  },
  'reveal': {
    displayName: '点击展开揭晓',
    freedom: 'high',
    props: ['bodyRaw', 'bodyText', 'coverText', 'dur', 'easing', 'collapsedHeight', 'expandedHeight', 'pad'],
  },
  'card-flip': {
    displayName: '翻牌揭晓',
    freedom: 'high',
    props: ['cards', 'width', 'height', 'dur', 'pad', 'frontText', 'backText', 'frontHtml', 'backHtml'],
  },
  'layer-reveal': {
    displayName: '逐层点击揭晓',
    freedom: 'medium',
    props: ['layers', 'height', 'dur'],
  },
  'wipe-reveal': {
    displayName: '逐条擦除揭晓',
    freedom: 'medium',
    props: ['content', 'cover', 'bands', 'height', 'dur'],
  },
  'frame-anim': {
    displayName: '序列帧动画',
    freedom: 'medium',
    props: ['frames', 'height', 'perFrame', 'loop', 'begin'],
  },
  'popup-card': {
    displayName: '弹出海报',
    freedom: 'medium',
    props: ['coverText', 'coverLines', 'popupText', 'popupLines', 'dur', 'height', 'pad'],
  },
  'nested-reveal': {
    displayName: '展开套展开',
    freedom: 'high',
    props: ['inner', 'coverText', 'coverLines', 'collapsedHeight', 'pad', 'charsPerLine'],
  },
  'parallax-scroll': {
    displayName: '视差 / 倾斜视差',
    freedom: 'high',
    props: ['layers', 'height', 'dur', 'tilt'],
  },
  'motion-in': {
    displayName: '入场动效',
    freedom: 'high',
    props: ['items', 'effect', 'trigger', 'stagger', 'cycle', 'dur', 'gap', 'height'],
  },
  'auto-motion': {
    displayName: '自动编排动效',
    freedom: 'high',
    props: ['items', 'effect', 'trigger', 'mode', 'dur', 'delay', 'hold', 'cycle',
      'loop', 'stagger', 'easing', 'direction', 'distance', 'angle', 'from', 'to',
      'height', 'width'],
  },
  'danmaku': {
    displayName: '弹幕',
    freedom: 'medium',
    props: ['items', 'src', 'bg', 'color', 'size', 'dur', 'height', 'tracks'],
  },
  'svg-card': {
    displayName: 'SVG 图解卡',
    freedom: 'high',
    props: ['title', 'items', 'image', 'bg', 'dur', 'loop', 'dash', 'gap', 'pad', 'rx', 'stroke'],
  },
  'image-card': {
    displayName: '通栏图卡',
    freedom: 'medium',
    props: ['src', 'alt', 'bg', 'height', 'ratio', 'radius', 'seam', 'carrier'],
  },
  'ghost-links': {
    displayName: '尾部隐形外链',
    freedom: 'low',
    props: ['src', 'height', 'links', 'columns'],
  },
  'zone-flip': {
    displayName: '图上热区切态',
    freedom: 'medium',
    props: ['zones', 'states', 'height', 'fade', 'once'],
  },
  'clip-reveal': {
    displayName: '超慢伸长展开',
    freedom: 'low',
    props: ['coverSrc', 'fullSrc', 'coverH', 'fullH', 'dur', 'easing', 'gapTop', 'gapBottom', 'hotzone', 'once'],
  },
  'dismiss-overlay': {
    displayName: '全屏浮层退场',
    freedom: 'low',
    props: ['src', 'viewW', 'viewH', 'fadeDur', 'growDur', 'growPct', 'slideDelay', 'slideX'],
  },
  'spacer-collapse': {
    displayName: '占位塌陷',
    freedom: 'low',
    props: ['height', 'delay', 'dur'],
  },
  'door-reveal': {
    displayName: '双开门揭晓',
    freedom: 'low',
    props: ['src', 'leftSrc', 'rightSrc', 'height', 'bg', 'alt', 'dur', 'easing', 'trigger', 'mode'],
  },
  'layout-box': {
    displayName: '等分布局盒',
    freedom: 'medium',
    props: ['items', 'columns', 'gap', 'height', 'scroll', 'snap', 'showScrollbar', 'caption'],
  },
};

// 英文别名 → canonical type。
// 只放「Agent 与用户大概率会顺口写出来的」那几个词；别的一律回到清单里查。
const EN_ALIASES = {
  'carousel': 'drag-carousel',
  'slider': 'drag-carousel',
  'swiper': 'drag-carousel',
  'scroll-gallery': 'drag-carousel',
  'gallery': 'swipe-gallery',
  'auto-play': 'auto-carousel',
  'flip': 'card-flip',
  'flip-card': 'card-flip',
  'text-card': 'svg-card',
  'links': 'ghost-links',
  'hotspot': 'zone-flip',
  'hot-zone': 'zone-flip',
  'image': 'image-card',
  'banner': 'image-card',
  'animation': 'motion-in',
  'entrance': 'motion-in',
  'popup': 'popup-card',
  'parallax': 'parallax-scroll',
  'frames': 'frame-anim',
  'gif': 'frame-anim',
  'stretch': 'clip-reveal',
  'long-image': 'clip-reveal',
  'overlay': 'dismiss-overlay',
  'spacer': 'spacer-collapse',
  'switch': 'tap-switch',
  'bullet-screen': 'danmaku',
};

// 每个族对应的「最接近的三个可用组件」——报错时的建议从这里来。
const FAMILY_SUGGEST = {
  'image-card': ['image-card', 'svg-card', 'tap-slider'],
  'reveal': ['reveal', 'card-flip', 'layer-reveal'],
  'stretch': ['clip-reveal', 'nested-reveal', 'reveal'],
  'carousel': ['drag-carousel', 'auto-carousel', 'swipe-gallery'],
  'scroll': ['drag-carousel', 'snap-gallery', 'tap-switch'],
  'gallery': ['tap-switch', 'tap-slider', 'zone-flip'],
  'columns': ['image-card', 'ghost-links', 'svg-card'],
  'motion': ['motion-in', 'parallax-scroll', 'svg-card'],
  'filter': ['image-card', 'svg-card', 'danmaku'],
  'link': ['ghost-links', 'zone-flip', 'tap-switch'],
  'hotspot': ['zone-flip', 'ghost-links', 'tap-switch'],
  'media': ['image-card', 'popup-card', 'tap-switch'],
  'layout': ['spacer-collapse', 'image-card', 'svg-card'],
  'text': ['svg-card', 'reveal', 'card-flip'],
  'sequence': ['frame-anim', 'motion-in', 'svg-card'],
  'particle': ['motion-in', 'parallax-scroll', 'danmaku'],
  'game': ['tap-switch', 'zone-flip', 'tap-slider'],
  'chart': ['svg-card', 'image-card', 'motion-in'],
  'canvas': ['image-card', 'svg-card', 'spacer-collapse'],
  'misc': ['motion-in', 'popup-card', 'svg-card'],
};

// ── roadmap 载入 ──

const ROADMAP = JSON.parse(fs.readFileSync(ROADMAP_PATH, 'utf8'));

const ITEMS = ROADMAP.items || [];

// canonical type 清单。
// 用惰性 require 拿 render.js 的 REGISTRY：render.js 顶层会 require 本模块，
// 若这里再顶层 require 回去就成环。惰性 require 发生在运行时，两边都已加载完。
function canonicalTypes() {
  const R = require('./render.js');
  return Object.keys(R.REGISTRY).sort();
}

function isCanonical(type) {
  return Object.prototype.hasOwnProperty.call(COMPONENT_META, type);
}

// ── 索引 ──
//
// 优先级：同名多义时「能用的」压过「不能用的」，其次按编号小的来。
// 清单里有两条同名（高阶二维码/小程序码），两条状态一致，所以不影响结果。
function pickBetter(a, b) {
  if (!a) return b;
  if (!b) return a;
  const rank = { implemented: 0, mapped: 1, planned: 2, unsupported: 3 };
  const ra = rank[a.status];
  const rb = rank[b.status];
  if (ra !== rb) return ra < rb ? a : b;
  return a.id <= b.id ? a : b;
}

const BY_ID = new Map();        // "1" -> item
const BY_NAME = new Map();      // 中文名 -> item
const BY_RAW = new Map();       // 清单原文（含「（高亮）」「NEW」）-> item
const BY_DISPLAY = new Map();   // 去掉括号的短名 -> item

for (const it of ITEMS) {
  BY_ID.set(String(it.id), it);
  BY_NAME.set(it.name, pickBetter(BY_NAME.get(it.name), it));
  BY_RAW.set(it.raw, pickBetter(BY_RAW.get(it.raw), it));
  BY_DISPLAY.set(it.displayName, pickBetter(BY_DISPLAY.get(it.displayName), it));
}

// ── 相似度（给「你是不是想写这个」用）──
//
// 用 bigram 的 Dice 系数：中文短串上比编辑距离更稳，
// 「无缝图」与「无缝图片」这种差一个字的关系能被捕捉到。
function bigrams(s) {
  const out = new Set();
  for (let i = 0; i < s.length - 1; i++) out.add(s.slice(i, i + 2));
  if (s.length === 1) out.add(s);
  return out;
}

function similarity(a, b) {
  if (!a || !b) return 0;
  if (a === b) return 1;
  const ga = bigrams(a);
  const gb = bigrams(b);
  if (!ga.size || !gb.size) return a.indexOf(b) === 0 ? 0.5 : 0;
  let hit = 0;
  for (const g of ga) if (gb.has(g)) hit++;
  return (2 * hit) / (ga.size + gb.size);
}

function nearestCandidates(input, limit) {
  const scored = [];
  // 每个清单项取它所有写法里得分最高的那一个——只算第一个写法会漏掉
  // 「短名更贴近」的情况（「无缝图片」对「无缝图」的相似度远高于对全名的）。
  for (const it of ITEMS) {
    let best = 0;
    for (const key of [it.name, it.raw, it.displayName]) {
      const s = similarity(input, key);
      if (s > best) best = s;
    }
    if (best > 0.15) scored.push({ item: it, score: best });
  }
  // canonical type 名字也参与候选（用户可能把英文 type 写错）
  for (const t of canonicalTypes()) {
    const s = similarity(input.toLowerCase(), t.toLowerCase());
    if (s > 0.3) scored.push({ type: t, score: s });
  }
  scored.sort(function (a, b) {
    if (b.score !== a.score) return b.score - a.score;
    const ia = a.item ? a.item.id : 0;
    const ib = b.item ? b.item.id : 0;
    return ia - ib;
  });
  return scored.slice(0, limit || 3).map(function (s) {
    if (s.type) {
      return { type: s.type, displayName: (COMPONENT_META[s.type] || {}).displayName || s.type, why: '英文类型名' };
    }
    return {
      id: s.item.id,
      name: s.item.name,
      status: s.item.status,
      family: s.item.family,
      priority: s.item.priority,
      displayName: (COMPONENT_META[s.item.mapsTo] || {}).displayName || s.item.mapsTo || s.item.name,
      type: s.item.mapsTo || '',
      why: '清单第 ' + s.item.id + ' 项',
    };
  });
}

function familySuggestions(family, limit) {
  const list = FAMILY_SUGGEST[family] || FAMILY_SUGGEST.misc;
  return list.slice(0, limit || 3).map(function (t) {
    return { type: t, displayName: (COMPONENT_META[t] || {}).displayName || t, why: '同族可用组件' };
  });
}

// ── resolveType ──
//
// 返回 { type, preset, item, matchedBy }
//   type     —— canonical type（永远是可以直接进 REGISTRY 的英文 type）
//   preset   —— 该条目对应的默认 props（可为 null）
//   item     —— 命中的清单条目（canonical 输入时为 null）
//   matchedBy—— 'type' | 'alias' | 'id' | 'name' | 'raw' | 'display'
//
// 抛错的情形：
//   ① 清单里登记了但还没实现（planned）/ 平台不支持（unsupported）
//   ② 完全不认识
function resolveType(input) {
  if (input === undefined || input === null || input === '') {
    throw aliasError('ALIAS_EMPTY', '组件类型不能为空。可用类型见 `node cli.js components`。', null, []);
  }
  if (typeof input !== 'string' && typeof input !== 'number') {
    throw aliasError('ALIAS_BAD_INPUT', '组件类型必须是字符串或编号，得到 ' + typeof input, null, []);
  }

  const raw = String(input).trim();
  if (raw === '') {
    throw aliasError('ALIAS_EMPTY', '组件类型不能为空。可用类型见 `node cli.js components`。', null, []);
  }

  // ① canonical type
  if (isCanonical(raw)) {
    return { type: raw, preset: null, item: null, matchedBy: 'type' };
  }
  // ② 英文别名
  const en = EN_ALIASES[raw.toLowerCase()];
  if (en && isCanonical(en)) {
    return { type: en, preset: null, item: null, matchedBy: 'alias' };
  }
  // ③ 编号（数字或数字字符串）
  if (/^\d+$/.test(raw)) {
    const item = BY_ID.get(raw);
    if (item) return resolveItem(item, 'id');
  }
  // ④ 中文名 / 清单原文 / 短名
  if (BY_NAME.has(raw)) return resolveItem(BY_NAME.get(raw), 'name');
  if (BY_RAW.has(raw)) return resolveItem(BY_RAW.get(raw), 'raw');
  if (BY_DISPLAY.has(raw)) return resolveItem(BY_DISPLAY.get(raw), 'display');

  // ⑤ 不认识
  const suggestions = nearestCandidates(raw, 3);
  throw aliasError(
    'ALIAS_UNKNOWN',
    '未知的组件类型 "' + raw + '"（可用：' + canonicalTypes().join(', ') + '）。' +
      '清单里没有这一项，也没匹配到任何别名。',
    null,
    suggestions,
    '可能是别名写法不对：可用写法 = 英文 type / 清单中文名 / 清单编号。'
  );
}

function resolveItem(item, matchedBy) {
  if (item.status === 'implemented' || item.status === 'mapped') {
    return {
      type: item.mapsTo,
      preset: item.preset || null,
      item: item,
      matchedBy: matchedBy,
    };
  }
  const planned = item.status === 'planned';
  const headline = planned
    ? '已登记但未实现'
    : '已登记但平台不支持';
  const detail = planned
    ? '这一项已进 roadmap，需要新机制或新组件才能做出来。'
    : '这一项依赖微信正文不支持的能力（JS / 随机数 / 真 3D / 音视频自动播放等），做不出来。';
  const suggestions = familySuggestions(item.family, 3);
  const err = aliasError(
    planned ? 'ALIAS_NOT_IMPLEMENTED' : 'ALIAS_UNSUPPORTED',
    '组件 "' + item.name + '"（编号 ' + item.id + '）' + headline + '：' + detail +
      '\n  族 = ' + item.family + ' · 优先级 = ' + item.priority +
      '\n  说明：' + item.notes +
      '\n  最近的可用组件：' + suggestions.map(function (s) {
        return s.type + '（' + s.displayName + '）';
      }).join(' / '),
    item,
    suggestions
  );
  return (function () { throw err; }());
}

function aliasError(code, message, item, suggestions, hint) {
  const e = new Error(message);
  e.code = code;
  e.item = item || null;
  e.suggestions = suggestions || [];
  if (hint) e.hint = hint;
  return e;
}

// ── listAliases / roadmapSummary ──

// 列出全部可用的「非 canonical 写法」：清单中文名 / 原文 / 编号 / 英文别名。
// 按命中类型分组，方便 CLI / 文档渲染。
function listAliases(filter) {
  const out = [];
  for (const it of ITEMS) {
    if (filter && filter.status && it.status !== filter.status) continue;
    if (filter && filter.family && it.family !== filter.family) continue;
    if (filter && filter.type && it.mapsTo !== filter.type) continue;
    out.push({
      id: it.id,
      name: it.name,
      raw: it.raw,
      displayName: it.displayName,
      category: it.category,
      family: it.family,
      status: it.status,
      priority: it.priority,
      type: it.mapsTo || '',
      preset: it.preset || null,
    });
  }
  return out;
}

// roadmap 汇总：状态分布 / 类别分布 / 族分布。
function roadmapSummary() {
  const status = { implemented: 0, mapped: 0, planned: 0, unsupported: 0 };
  for (const it of ITEMS) {
    if (Object.prototype.hasOwnProperty.call(status, it.status)) status[it.status]++;
  }
  return {
    total: ITEMS.length,
    implemented: status.implemented,
    mapped: status.mapped,
    planned: status.planned,
    unsupported: status.unsupported,
    categories: (ROADMAP.categories || []).map(function (c) {
      return { name: c.name, count: c.count };
    }),
    families: (ROADMAP.families || []).map(function (f) {
      return {
        name: f.name,
        status: f.status,
        canonical: f.canonical,
        count: f.count,
        description: f.description,
      };
    }),
  };
}

// 某个 canonical type 的别名集合（CLI 的 components --json 用）。
function aliasesOf(type) {
  const names = [];
  const ids = [];
  for (const it of ITEMS) {
    if (it.mapsTo !== type) continue;
    names.push(it.name);
    ids.push(it.id);
  }
  const en = Object.keys(EN_ALIASES).filter(function (k) { return EN_ALIASES[k] === type; });
  return { names: names, ids: ids, en: en };
}

// 下一批要做的（planned + 优先级 P0/P1），按编号排序。
function nextBatchAll() {
  return ITEMS.filter(function (it) {
    return it.status === 'planned' && (it.priority === 'P0' || it.priority === 'P1');
  }).sort(function (a, b) { return a.id - b.id; }).map(function (it) {
    return {
      id: it.id,
      name: it.name,
      family: it.family,
      priority: it.priority,
      category: it.category,
      notes: it.notes,
    };
  });
}

function nextBatch(limit) {
  return nextBatchAll().slice(0, limit || 12);
}

module.exports = {
  resolveType,
  listAliases,
  roadmapSummary,
  aliasesOf,
  nextBatch,
  nextBatchAll,
  nearestCandidates,
  familySuggestions,
  canonicalTypes,
  COMPONENT_META,
  EN_ALIASES,
  ROADMAP,
};
