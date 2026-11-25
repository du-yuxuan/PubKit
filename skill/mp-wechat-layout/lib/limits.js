// 微信 SVG 白名单语义化出口。
// 唯一真相源是仓库根目录的 shared/wechat-limits.json；content.js 与其各自保留同步常量
// （sanitize 是同步热路径，不能 import），tests/t_limits_sync.js 断言三方一致。
// 本文件零外部依赖，仅用 Node 内置 fs + path。
const fs = require('fs');
const path = require('path');

// 从本文件 skill/mp-wechat-layout/lib/ 上溯到仓库根，再读 shared/wechat-limits.json。
// 这样无论被谁 require，都能定位到同一份真相源，避免相对路径随调用方漂移。
function resolveLimitsPath() {
  let dir = __dirname;
  for (let i = 0; i < 8; i++) {
    const candidate = path.join(dir, 'shared', 'wechat-limits.json');
    if (fs.existsSync(candidate)) return candidate;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  // 兜底：相对本文件固定上溯两级（skill/mp-wechat-layout/lib -> repo root）。
  return path.join(__dirname, '..', '..', '..', 'shared', 'wechat-limits.json');
}

const RAW = JSON.parse(fs.readFileSync(resolveLimitsPath(), 'utf8'));

// 预展平：禁用集合只比较「名称/标签」本身，why 等元信息不参与比较。
const BANNED_ELEMENT_TAGS = RAW.bannedElements.map(e => e.tag.toLowerCase());
const BANNED_ATTR_NAMES = RAW.bannedAttrs.map(a => a.name.toLowerCase());
const BANNED_ATTR_PREFIXES = RAW.bannedAttrPrefixes.map(p => p.prefix);
const SMIL_ELEMENTS = RAW.smilElements.map(s => s.toLowerCase());

// SMIL 元素 -> 允许动画的 attributeName 集合，小写化便于不区分大小写比对。
const SMIL_ANIMATABLE_MAP = {};
for (const el of SMIL_ELEMENTS) {
  SMIL_ANIMATABLE_MAP[el] = (RAW.smilAnimatable[el] || []).map(x => String(x.attributeName).toLowerCase());
}
// <animateTransform> 的可动画维度不在 attributeName（恒为 transform）而在 type 上。
const TRANSFORM_TYPES = (RAW.smilTransformTypes || []).map(x => String(x.type).toLowerCase());
// <animateMotion> 沿 path 运动，不用 attributeName。
const MOTION_ATTRS = (RAW.smilMotionAttrs || []).map(x => String(x.attributeName).toLowerCase());
const ANIMATION_EVENTS = RAW.animationEvents.map(e => e.event.toLowerCase());

// 标签是否被禁用（大小写不敏感，SVG 标签大小写敏感但微信一律小写处理）。
function isBannedElement(tag) {
  return BANNED_ELEMENT_TAGS.indexOf(String(tag).toLowerCase()) !== -1;
}

// 属性名是否被禁用（含 id/class/defs/href/xlink:href），大小写不敏感。
function isBannedAttr(name) {
  return BANNED_ATTR_NAMES.indexOf(String(name).toLowerCase()) !== -1;
}

// 属性名是否命中禁用前缀（xmlns:/xlink:），用于前缀类批量剥离。
function isBannedAttrPrefix(name) {
  const n = String(name).toLowerCase();
  return BANNED_ATTR_PREFIXES.some(p => n.indexOf(p.toLowerCase()) === 0);
}

// SMIL 元素能否对该属性做声明式动画（属性名大小写不敏感，因为白名单里多为小写属性）。
// 注意 animateTransform 恒为 transform、animateMotion 不用 attributeName，它们的可动画维度
// 由 isTransformType / isMotionAttr 判定，不要用本函数判它们。
function isSmilAnimatable(element, attributeName) {
  const el = String(element).toLowerCase();
  const list = SMIL_ANIMATABLE_MAP[el];
  if (!list) return false;
  return list.indexOf(String(attributeName).toLowerCase()) !== -1;
}

// <animateTransform type="..."> 的 type 是否在白名单内（translate/scale/rotate/skewX/skewY）。
function isTransformType(type) {
  return TRANSFORM_TYPES.indexOf(String(type).toLowerCase()) !== -1;
}

// <animateMotion path="..."> 的 path 是否在白名单内（恒为 path）。
function isMotionAttr(attributeName) {
  return MOTION_ATTRS.indexOf(String(attributeName).toLowerCase()) !== -1;
}

// 列出某 SMIL 元素允许动画的全部属性名（小写），便于组件库校验/提示。
function smilAnimatableFor(element) {
  const el = String(element).toLowerCase();
  return (SMIL_ANIMATABLE_MAP[el] || []).slice();
}

// 该事件名是否为支持的动画触发事件（click/dblclick/mousedown/touchstart +delay）。
function isAnimationEvent(event) {
  const e = String(event).toLowerCase();
  if (ANIMATION_EVENTS.indexOf(e) !== -1) return true;
  // begin 支持 +延迟 后缀（如 click+0.8s），剥掉后缀再比对。
  const base = e.replace(/^[+\-].*$/, '').replace(/\+[\d.]+s$/, '');
  return ANIMATION_EVENTS.indexOf(base) !== -1;
}

// 标签是否为 SMIL 动画元素之一。
function isSmilElement(tag) {
  return SMIL_ELEMENTS.indexOf(String(tag).toLowerCase()) !== -1;
}

// begin 是否带 +延迟 后缀（如 click+0.8s）。
function hasDelaySuffix(begin) {
  return /\+[\d.]+s$/.test(String(begin));
}

// 断言一段 HTML 字符串不含任何禁用属性或前缀（基于正则轻量扫描，不依赖 DOMParser）。
// 返回命中的 {tag, attr, value} 列表，便于调用方定位片段。
function assertNoBannedAttrs(html) {
  const hits = [];
  // 匹配任意元素起始标签里的属性：name="..." / name='...' / 裸 name。
  const tagRe = /<([a-zA-Z][\w:-]*)\b([^>]*?)>/g;
  const attrRe = /([a-zA-Z_][\w:.-]*)(?:\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]*)))?/g;
  let m;
  while ((m = tagRe.exec(html)) !== null) {
    const tag = m[1];
    const attrs = m[2];
    if (isBannedElement(tag)) continue; // 禁用元素单独处理，这里只看属性
    let a;
    while ((a = attrRe.exec(attrs)) !== null) {
      const name = a[1];
      const value = a[3] !== undefined ? a[3] : (a[4] !== undefined ? a[4] : (a[5] !== undefined ? a[5] : ''));
      if (isBannedAttr(name) || isBannedAttrPrefix(name)) {
        hits.push({ tag: tag, attr: name, value: value });
      }
    }
  }
  return hits;
}

// 数值像素化：返回 `${n}px`。生成器一律用 px 写死宽高，避免 width="100%" 被忽略。
function px(n) {
  return n + 'px';
}

// 直接导出原始 JSON，方便需要 why 元信息的消费方（如文档生成、测试比对）。
function raw() { return RAW; }

module.exports = {
  RAW,
  BANNED_ELEMENT_TAGS,
  BANNED_ATTR_NAMES,
  BANNED_ATTR_PREFIXES,
  SMIL_ELEMENTS,
  SMIL_ANIMATABLE_MAP,
  TRANSFORM_TYPES,
  MOTION_ATTRS,
  ANIMATION_EVENTS,
  isBannedElement,
  isBannedAttr,
  isBannedAttrPrefix,
  isSmilAnimatable,
  isTransformType,
  isMotionAttr,
  smilAnimatableFor,
  isAnimationEvent,
  isSmilElement,
  hasDelaySuffix,
  assertNoBannedAttrs,
  px,
  raw,
  // 简单别名，便于测试与文档阅读
  isBannedAttrPrefixes: isBannedAttrPrefix,
};
