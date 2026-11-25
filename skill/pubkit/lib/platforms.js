// 平台规则**只读镜像**——与 `plugin/background/platform-adapters.js` 的同名语义逐字对齐。
//
// 为什么是镜像而不是直接 require 插件那份：
//   · 插件那份是 service worker 的 `importScripts` 脚本，它的顶层 `const` 进的是
//     worker 全局作用域，node 侧 require 得到的是**另一份** module.exports 副本；
//     两边各跑各的 → 平台表会漂移（表现是「CLI 说支持 X、插件说不支持」）。
//   · Skill 是给 Agent 用的**独立** skill：它可能被单独安装（连同
//     mp-wechat-layout），不应该拖着整个 plugin/ 目录走。
//   · 所以这里带一份只读镜像，并用 `tests/t_pubkit_skill.js` 的跨文件断言把它与
//     插件那份**逐条锁死**：改一边不改另一边，单测立刻红。
//
// **唯一事实源永远是插件那份**（`plugin/background/platform-adapters.js`）。
// 本文件只读不改；确要改平台规则（上限 / URL / 正文模式），改插件那份 + 协议文档，
// 然后同步这里。
//
// 上限都是**平台规则**不是产品偏好，改任何一个都要有出处（平台文档 / 实测）。
//
// 只用 Node 内置模块，不引入任何依赖。
'use strict';

// 平台表（字段与插件那份逐字一致）。
//
//   id           稳定平台 id（payload.platform 归一后的值）
//   label        中文名（用户可见）
//   url          发布页 URL；wechat 是 null——它的 URL 由插件按 token 现拼
//   urlNeedsToken 开页前是否必须拿到 token（只有 wechat）
//   titleLimit   标题上限（字符数）。0 = 平台没有独立标题字段（X）；null = 无上限
//   bodyMode     'html' = 正文区吃 HTML 原文；'plainText' = 正文区吃纯文本
//   textLimit    正文上限（字符数）；null = 无上限
//   imageLimit   图片上限（张）；null = 无上限
//   topicMode    话题标签形态：'inline' = 正文内 #token；null = 平台不接话题
//   controls     辅助控件声明表：id → {kind, safety, impl, warn?, evidence}
//                （设计 docs/CONTROLS_ENVELOPE.md §3.1；Phase 2a 全表 impl:false，
//                一个控件都不自动填）。**与插件那份逐字一致**，tests/t_pubkit_skill.js
//                用 JSON.stringify 整表比对锁死——改一边不改另一边，单测立刻红。
const PLATFORM_TABLE = [
  {
    id: 'wechat',
    label: '微信公众号',
    url: null,
    urlNeedsToken: true,
    titleLimit: 64,
    bodyMode: 'html',
    textLimit: null,
    imageLimit: null,
    topicMode: null,
    // 辅助控件（设计 §3.5 公众号表，出处 docs/WECHAT_DOM_ANALYSIS.md §四.1）。
    // **11 项候选里只进 10 项**：`发布形式`（#10）是 PUBLISH，归 denylist 不归
    // 注册表（设计 §3.3）。全部真机待验 → evidence 一律 (unverified)。
    controls: {
      digest: {
        kind: 'text',
        safety: 'CONFIG',
        impl: false,
        warn: '自动截取与手动填的优先级未验',
        evidence: 'docs/WECHAT_DOM_ANALYSIS.md §四.1 #1 (unverified)'
      },
      cover: {
        // kind 是 '—'：封面是文件输入还是弹层未定（文档 §六.2 标 UNKNOWN），
        // 没有值类型可言。它也不是第二条图片路径——images 通道已经实现那个。
        kind: '—',
        safety: 'CONFIG',
        impl: false,
        warn: '文件输入还是弹层未定（§六.2 标 `UNKNOWN`）',
        evidence: 'docs/WECHAT_DOM_ANALYSIS.md §四.1 #2 (unverified)'
      },
      collection: {
        kind: 'select',
        safety: 'CONFIG',
        impl: false,
        evidence: 'docs/WECHAT_DOM_ANALYSIS.md §四.1 #3 (unverified)'
      },
      author: {
        kind: 'text',
        safety: 'CONFIG',
        impl: false,
        evidence: 'docs/WECHAT_DOM_ANALYSIS.md §四.1 #4 (unverified)'
      },
      source_url: {
        kind: 'text',
        safety: 'CONFIG',
        impl: false,
        evidence: 'docs/WECHAT_DOM_ANALYSIS.md §四.1 #5 (unverified)'
      },
      original: {
        kind: 'toggle',
        safety: 'CONFIG',
        impl: false,
        warn: '打开后通常要补原创声明信息，表单未验',
        evidence: 'docs/WECHAT_DOM_ANALYSIS.md §四.1 #6 (unverified)'
      },
      reward: {
        kind: 'toggle',
        safety: 'CONFIG',
        impl: false,
        warn: '大概率依赖「声明原创」先打开',
        evidence: 'docs/WECHAT_DOM_ANALYSIS.md §四.1 #7 (unverified)'
      },
      comment: {
        kind: 'toggle',
        safety: 'CONFIG',
        impl: false,
        evidence: 'docs/WECHAT_DOM_ANALYSIS.md §四.1 #8 (unverified)'
      },
      topic: {
        kind: 'text',
        safety: 'CONFIG',
        impl: false,
        warn: '`topicMode: null` 意味着正文里的 `#token` 不会自动进这里',
        evidence: 'docs/WECHAT_DOM_ANALYSIS.md §四.1 #9 (unverified)'
      },
      schedule: {
        kind: 'datetime',
        safety: 'RISKY',
        impl: false,
        warn: '依赖先展开「发布形式」弹层，而展开它要点一次发布类按钮 → 与红线冲突'
          + '（`WECHAT_DOM_ANALYSIS.md` §六.3），可能最终设计成「永不接入」',
        evidence: 'docs/WECHAT_DOM_ANALYSIS.md §四.1 #11 (unverified)'
      }
    }
  },
  {
    id: 'xhs',
    label: '小红书',
    url: 'https://creator.xiaohongshu.com/publish/publish?target=image',
    urlNeedsToken: false,
    titleLimit: 20,
    bodyMode: 'plainText',
    textLimit: 1000,
    imageLimit: 18,
    topicMode: 'inline',
    // 辅助控件（设计 §3.5 小红书表，出处 docs/XHS_DOM_ANALYSIS.md §3.5.2）。
    // 分组字母 = 文档 §3.5.2 的 A–E 五个分区；**刻意不进注册表的编目项**见设计
    // §3.5 末尾那张表（上传区按钮走 images 通道、话题/@ 不需要点按钮、只读项、
    // PUBLISH 主键归 denylist、tab 栏与折叠是页面导航）。
    // 全表 bundle 推断（§3.5 抬头：未传媒体时表单不在 DOM）→ evidence 一律
    // (bundle-inferred)。
    controls: {
      // ── A. 正文框正下方那一排（div.bottom-wrapper > div.btns）──
      topic_template: {
        kind: 'menu',
        safety: 'CONFIG',
        impl: false,
        evidence: 'docs/XHS_DOM_ANALYSIS.md §3.5.2 A (bundle-inferred)'
      },
      emoticons: {
        kind: 'menu',
        safety: 'CONFIG',
        impl: false,
        warn: '面板 Teleport 到 `body` 下',
        evidence: 'docs/XHS_DOM_ANALYSIS.md §3.5.2 A (bundle-inferred)'
      },
      timestamp: {
        kind: 'toggle',
        safety: 'CONFIG',
        impl: false,
        evidence: 'docs/XHS_DOM_ANALYSIS.md §3.5.2 A (bundle-inferred)'
      },
      // ── B. 「内容设置」分区 ──
      original: {
        kind: 'toggle',
        safety: 'CONFIG',
        impl: false,
        warn: '开启会禁用「内容类型声明 → 来源转载」；视频 <10s 时开关本身禁用',
        evidence: 'docs/XHS_DOM_ANALYSIS.md §3.5.2 B (bundle-inferred)'
      },
      declaration: {
        kind: 'select',
        safety: 'CONFIG',
        impl: false,
        warn: '选 `自主拍摄` / `来源转载` 会各弹一个模态要补信息',
        evidence: 'docs/XHS_DOM_ANALYSIS.md §3.5.2 B (bundle-inferred)'
      },
      collection: {
        kind: 'select',
        safety: 'CONFIG',
        impl: false,
        evidence: 'docs/XHS_DOM_ANALYSIS.md §3.5.2 B (bundle-inferred)'
      },
      co_creation: {
        kind: 'menu',
        safety: 'CONFIG',
        impl: false,
        warn: '会改作者署名',
        evidence: 'docs/XHS_DOM_ANALYSIS.md §3.5.2 B (bundle-inferred)'
      },
      chapter: {
        kind: 'menu',
        safety: 'CONFIG',
        impl: false,
        evidence: 'docs/XHS_DOM_ANALYSIS.md §3.5.2 B (bundle-inferred)'
      },
      short_drama: {
        kind: 'menu',
        safety: 'CONFIG',
        impl: false,
        evidence: 'docs/XHS_DOM_ANALYSIS.md §3.5.2 B (bundle-inferred)'
      },
      // ── C. 「添加组件」分区 ──
      geo: {
        kind: 'select',
        safety: 'CONFIG',
        impl: false,
        warn: '聚焦会触发 `navigator.geolocation.getCurrentPosition`（3s 超时）→'
          + ' 一次定位授权请求；多 POI 时「暂不支持多POI修改」',
        evidence: 'docs/XHS_DOM_ANALYSIS.md §3.5.2 C (bundle-inferred)'
      },
      group: {
        // 文档原文建议按 RISKY 对待（语义是把笔记绑定到群聊 = 改分发面）。
        // safety:'RISKY' 是为了**将来接上时自动继承门**，不是为了现在能填。
        kind: 'select',
        safety: 'RISKY',
        impl: false,
        warn: '把笔记绑定到群聊 = 改分发面，看不出会不会推给群成员',
        evidence: 'docs/XHS_DOM_ANALYSIS.md §3.5.2 C (bundle-inferred)'
      },
      vote: {
        kind: 'menu',
        safety: 'CONFIG',
        impl: false,
        warn: '发布后问题与选项不可改',
        evidence: 'docs/XHS_DOM_ANALYSIS.md §3.5.2 C (bundle-inferred)'
      },
      live_preview: {
        kind: 'menu',
        safety: 'UNKNOWN',
        impl: false,
        warn: '关联外部直播计划，看不出会不会通知已预约用户',
        evidence: 'docs/XHS_DOM_ANALYSIS.md §3.5.2 C (bundle-inferred)'
      },
      next_live: {
        kind: 'toggle',
        safety: 'CONFIG',
        impl: false,
        evidence: 'docs/XHS_DOM_ANALYSIS.md §3.5.2 C (bundle-inferred)'
      },
      red_circle: {
        kind: 'select',
        safety: 'CONFIG',
        impl: false,
        evidence: 'docs/XHS_DOM_ANALYSIS.md §3.5.2 C (bundle-inferred)'
      },
      relate_note: {
        kind: 'menu',
        safety: 'CONFIG',
        impl: false,
        evidence: 'docs/XHS_DOM_ANALYSIS.md §3.5.2 C (bundle-inferred)'
      },
      relate_podcast: {
        kind: 'menu',
        safety: 'CONFIG',
        impl: false,
        evidence: 'docs/XHS_DOM_ANALYSIS.md §3.5.2 C (bundle-inferred)'
      },
      route: {
        kind: 'menu',
        safety: 'CONFIG',
        impl: false,
        warn: '清除路线后才允许添加地点',
        evidence: 'docs/XHS_DOM_ANALYSIS.md §3.5.2 C (bundle-inferred)'
      },
      file: {
        kind: 'menu',
        safety: 'CONFIG',
        impl: false,
        evidence: 'docs/XHS_DOM_ANALYSIS.md §3.5.2 C (bundle-inferred)'
      },
      game: {
        kind: 'menu',
        safety: 'CONFIG',
        impl: false,
        evidence: 'docs/XHS_DOM_ANALYSIS.md §3.5.2 C (bundle-inferred)'
      },
      marker: {
        kind: 'menu',
        safety: 'CONFIG',
        impl: false,
        evidence: 'docs/XHS_DOM_ANALYSIS.md §3.5.2 C (bundle-inferred)'
      },
      // ── D. 「更多设置」分区 ──
      schedule: {
        kind: 'datetime',
        safety: 'RISKY',
        impl: false,
        warn: '会让笔记在未来自动发出；北京时间，未来 1 小时～14 天；'
          + '发布键文案会变成「定时发布」',
        evidence: 'docs/XHS_DOM_ANALYSIS.md §3.5.2 D (bundle-inferred)'
      },
      allow_copy: {
        kind: 'toggle',
        safety: 'CONFIG',
        impl: false,
        evidence: 'docs/XHS_DOM_ANALYSIS.md §3.5.2 D (bundle-inferred)'
      },
      allow_duet: {
        kind: 'toggle',
        safety: 'CONFIG',
        impl: false,
        evidence: 'docs/XHS_DOM_ANALYSIS.md §3.5.2 D (bundle-inferred)'
      },
      comment_scope: {
        kind: 'select',
        safety: 'CONFIG',
        impl: false,
        evidence: 'docs/XHS_DOM_ANALYSIS.md §3.5.2 D (bundle-inferred)'
      },
      visibility: {
        kind: 'select',
        safety: 'CONFIG',
        impl: false,
        warn: '「只给谁看 / 不给谁看」会开 `SelectUserModal`；'
          + '内容合作订单会把它锁成公开',
        evidence: 'docs/XHS_DOM_ANALYSIS.md §3.5.2 D (bundle-inferred)'
      },
      pro_review: {
        kind: 'toggle',
        safety: 'CONFIG',
        impl: false,
        evidence: 'docs/XHS_DOM_ANALYSIS.md §3.5.2 D (bundle-inferred)'
      },
      gift: {
        kind: 'toggle',
        safety: 'CONFIG',
        impl: false,
        warn: '改留言会弹「将更新所有笔记的礼物留言」——跨笔记生效',
        evidence: 'docs/XHS_DOM_ANALYSIS.md §3.5.2 D (bundle-inferred)'
      },
      // ── E. 底部操作条与页级控件 ──
      save_draft: {
        // 文档 §3.5.2 E 按文案规则把它落 `CONFIG`，但同一行的备注原话是「插件应当作
        // 『不可点击』处理」。设计 §3.3 裁定它归 UNKNOWN：`CONFIG` 的定义（「可以填/读，
        // 但必须有回读」）套在一个会写草稿箱的按钮上会给出错误的许可。这正是 UNKNOWN
        // 这一级的用途——语义拿不准的不自动碰，哪怕文案规则说它是配置。
        kind: '—',
        safety: 'UNKNOWN',
        impl: false,
        warn: '唯一「看起来是配置、其实是真实写入」的控件：会把当前内容写进草稿箱',
        evidence: 'docs/XHS_DOM_ANALYSIS.md §3.5.2 E (bundle-inferred)'
      }
    }
  },
  {
    id: 'x',
    label: 'X',
    url: 'https://x.com/compose/post',
    urlNeedsToken: false,
    titleLimit: 0,
    bodyMode: 'plainText',
    textLimit: 280,
    imageLimit: 4,
    topicMode: 'inline',
    // 辅助控件（设计 §3.5 X 表，出处 docs/X_DOM_ANALYSIS.md §3.5.1 / §3.5.2，
    // 行号用文档表格里的 #）。**15 项候选里只进 10 项**：`Add photos or video`
    // 与隐藏 fileInput 已经由 images 通道实现（走 controls 会变成第二条图片路径），
    // `Previous`/`Next` 与字数环是只读/只滚动，`Post` 是 PUBLISH 归 denylist
    // （设计 §3.3 与 §3.5 末尾那张「刻意不进注册表」的表）。
    // §3.5 是**真机只读编目**（已登录态下的 DOM 快照）→ evidence 一律 (real-device)。
    // 注意这与「面板未验」不矛盾：控件**存在与其可访问名**是真机看到的，
    // 点开后面板的 DOM 一条都没有（文档 §3.5.5 的未验清单）——所以全部 impl:false。
    controls: {
      // ── §3.5.1 工具栏内 ──
      'x.gif': {
        kind: 'menu',
        safety: 'CONFIG',
        impl: false,
        evidence: 'docs/X_DOM_ANALYSIS.md §3.5.1 #2 (real-device)'
      },
      'x.poll': {
        kind: 'menu',
        safety: 'CONFIG',
        impl: false,
        evidence: 'docs/X_DOM_ANALYSIS.md §3.5.1 #3 (real-device)'
      },
      'x.emoji': {
        kind: 'menu',
        safety: 'CONFIG',
        impl: false,
        evidence: 'docs/X_DOM_ANALYSIS.md §3.5.1 #4 (real-device)'
      },
      'x.schedule': {
        kind: 'datetime',
        safety: 'RISKY',
        impl: false,
        warn: '会让帖子在未来自动发出',
        evidence: 'docs/X_DOM_ANALYSIS.md §3.5.1 #5 (real-device)'
      },
      'x.geo': {
        kind: 'menu',
        safety: 'CONFIG',
        impl: false,
        warn: '本账号下 `disabled=true / aria-disabled=true`，点不了',
        evidence: 'docs/X_DOM_ANALYSIS.md §3.5.1 #6 (real-device)'
      },
      'x.disclosure': {
        kind: 'menu',
        safety: 'CONFIG',
        impl: false,
        warn: '定性是推断的（文档标「CONFIG（推断）」）',
        evidence: 'docs/X_DOM_ANALYSIS.md §3.5.1 #7 (real-device)'
      },
      // ── §3.5.2 工具栏外 / 条件控件 ──
      'x.reply_scope': {
        kind: 'menu',
        safety: 'CONFIG',
        impl: false,
        evidence: 'docs/X_DOM_ANALYSIS.md §3.5.2 #9 (real-device)'
      },
      'x.add_post': {
        // 文档 #10：不是填入目标，点了会改变 composer 数量和发布结构，后果未验。
        kind: '—',
        safety: 'UNKNOWN',
        impl: false,
        warn: '点了会改 composer 数量与发布结构',
        evidence: 'docs/X_DOM_ANALYSIS.md §3.5.2 #10 (real-device)'
      },
      'x.drafts': {
        kind: '—',
        safety: 'UNKNOWN',
        impl: false,
        warn: '点开可能加载/切换草稿、替换当前 composer 内容',
        evidence: 'docs/X_DOM_ANALYSIS.md §3.5.2 #11 (real-device)'
      },
      'x.close': {
        kind: '—',
        safety: 'UNKNOWN',
        impl: false,
        warn: '关闭 composer，可能丢弃内容',
        evidence: 'docs/X_DOM_ANALYSIS.md §3.5.2 #12 (real-device)'
      }
    }
  }
];

// 平台别名：用户/Agent 侧怎么写都能归一到稳定 id。
// 键统一小写后匹配（'X' / 'XHS' 都认）；中文别名原样。
const PLATFORM_ALIASES = {
  wechat: 'wechat',
  mp: 'wechat',
  xhs: 'xhs',
  xiaohongshu: 'xhs',
  rednote: 'xhs',
  '小红书': 'xhs',
  x: 'x',
  twitter: 'x',
  tweet: 'x',
  'x.com': 'x'
};

// 深拷贝 + 逐层冻结：调用方拿到的副本改不动表。
function frozenCopy(v) {
  if (Array.isArray(v)) return Object.freeze(v.map(frozenCopy));
  if (v && typeof v === 'object') {
    const o = {};
    Object.keys(v).forEach(function (k) { o[k] = frozenCopy(v[k]); });
    return Object.freeze(o);
  }
  return v;
}

// 平台归一。返回稳定 id（'wechat' / 'xhs' / 'x'）或 null（未知）。
// **不抛错**——与插件那份同语义：CLI 侧要给出可读的失败信息，由调用方决定怎么报。
function normalizePlatform(value) {
  if (value == null) return null;
  const key = String(value).trim().toLowerCase();
  if (!key) return null;
  return Object.prototype.hasOwnProperty.call(PLATFORM_ALIASES, key)
    ? PLATFORM_ALIASES[key]
    : null;
}

// 取平台表副本（冻结）。未知 id 返回 null。
function getPlatform(id) {
  const key = normalizePlatform(id);
  if (!key) return null;
  for (let i = 0; i < PLATFORM_TABLE.length; i++) {
    if (PLATFORM_TABLE[i].id === key) return frozenCopy(PLATFORM_TABLE[i]);
  }
  return null;
}

// 已接入平台的 id 列表。
function supportedPlatformIds() {
  return PLATFORM_TABLE.map(function (p) { return p.id; });
}

// 平台的中文名（未知平台回退成原样描述）。
function platformLabel(value) {
  const spec = getPlatform(value);
  if (spec) return spec.label;
  const s = String(value == null ? '' : value).trim();
  return s ? s : '(未指定)';
}

module.exports = {
  PLATFORM_TABLE: frozenCopy(PLATFORM_TABLE),
  PLATFORM_ALIASES: frozenCopy(PLATFORM_ALIASES),
  normalizePlatform: normalizePlatform,
  getPlatform: getPlatform,
  supportedPlatformIds: supportedPlatformIds,
  platformLabel: platformLabel
};
