// 平台适配层（plugin/background/platform-adapters.js）的回归。
//
// 为什么有这些测试：这个文件是 PubKit 多平台计划的**唯一平台契约**——平台表、
// 别名归一、正文组装、路由决策、产物槽形状全在这里。SW 与将来的平台内容脚本
// （content-xhs.js / content-x.js）都只查它，不各自维护一份清单。所以这里锁的
// 不只是「当前三个平台的值」，还有几条容易悄悄漂移的契约：
//
//   ① 超限**不静默截断**（composeText）：截断了用户以为全文发出去了，平台只收到
//      前 N 字——这种「看起来成功」的失败最难发现，必须红在预览卡上；
//   ② 未知平台返回 null / ok:false 而**不抛错**：路由层要拿它做明确拒绝；
//   ③ 平台表是冻结副本：调用方改不到表（改表 = 所有平台上限静默漂移）；
//   ④ 与 service-worker.js 的跨文件一致：微信编辑器 URL 基底逐字相同、
//      SW 里引用的是本文件的 NO_TOKEN_DETAIL（一份来源，两个调用方）；
//   ⑤ 标题推导链与 fill-rules 的 resolveFillPlan 逐字一致（复用不重写）；
//   ⑥ X 的发布页 URL 按「带不带正文」分成两个形态：表里那个 compose/post 是
//       popup「打开发布页」用的（只读镜像，t_pubkit_skill.js 逐条比对），带正文的
//       稿件走 routeForPlatform 现拼的 Web Intent（text/hashtags 怎么编码、正文里
//       已有的 #话题 为什么不重复塞、超 280 字为什么不截断、手动模式为什么不带正文）。
//
// 加载方式：CommonJS require（文件末尾的 module.exports；SW 里没有 module，
// 那段被跳过，顶层函数经 importScripts 进全局——两条路同一份实现）。
const fs = require('fs');
const path = require('path');
const H = require('./harness.js');

const PA = require('../plugin/background/platform-adapters.js');
const SW_SRC = fs.readFileSync(__dirname + '/../plugin/background/service-worker.js', 'utf8');
const ADAPTERS_SRC = fs.readFileSync(__dirname + '/../plugin/background/platform-adapters.js', 'utf8');
const RULES = require('../plugin/background/fill-rules.js');

(async () => {
  // ── 1. 平台归一（别名 → 稳定 id；未知 → null，不抛错）──
  H.check('norm: wechat', PA.normalizePlatform('wechat'), 'wechat');
  H.check('norm: mp → wechat', PA.normalizePlatform('mp'), 'wechat');
  H.check('norm: xhs', PA.normalizePlatform('xhs'), 'xhs');
  H.check('norm: xiaohongshu → xhs', PA.normalizePlatform('xiaohongshu'), 'xhs');
  H.check('norm: rednote → xhs', PA.normalizePlatform('rednote'), 'xhs');
  H.check('norm: 小红书 → xhs', PA.normalizePlatform('小红书'), 'xhs');
  H.check('norm: x', PA.normalizePlatform('x'), 'x');
  H.check('norm: twitter → x', PA.normalizePlatform('twitter'), 'x');
  H.check('norm: tweet → x', PA.normalizePlatform('tweet'), 'x');
  H.check('norm: x.com → x', PA.normalizePlatform('x.com'), 'x');
  // 大小写与空白不敏感（'X' / 'XHS' 是同一家）
  H.check('norm: 大小写不敏感', PA.normalizePlatform('XHS'), 'xhs');
  H.check('norm: 空白被 trim', PA.normalizePlatform('  x  '), 'x');
  // 未知值 → null，且**不抛错**（路由层要用它做明确拒绝）
  H.check('norm: 未知字符串', PA.normalizePlatform('douyin'), null);
  H.check('norm: 空串', PA.normalizePlatform(''), null);
  H.check('norm: null', PA.normalizePlatform(null), null);
  H.check('norm: undefined', PA.normalizePlatform(undefined), null);
  H.check('norm: 数字', PA.normalizePlatform(42), null);
  H.check('norm: 对象', PA.normalizePlatform({ id: 'x' }), null);
  H.check('norm: 布尔', PA.normalizePlatform(true), null);
  // 'undefined' / 'null' 这两个字符串也不能被当成平台（String(undefined) 的坑）
  H.check('norm: 字符串 undefined', PA.normalizePlatform('undefined'), null);
  H.check('norm: 字符串 null', PA.normalizePlatform('null'), null);
  let threw = false;
  try { PA.normalizePlatform(Symbol ? Symbol('x') : 'sym'); } catch (e) { threw = true; }
  H.check('norm: 奇怪入参不抛错', threw, false);

  // ── 2. 平台表：字段、取值、冻结副本 ──
  H.check('table: 三个平台',
    PA.PLATFORM_TABLE.map(p => p.id).join(','), 'wechat,xhs,x');
  H.check('table: supportedPlatformIds', PA.supportedPlatformIds().join(','), 'wechat,xhs,x');
  {
    // 'controls' 是 2026-11 加的辅助控件声明表（设计 docs/CONTROLS_ENVELOPE.md §3.1）。
    // 这条「无多余字段」断言因此必须把它算进去——它不是被放宽，而是契约面真的多了
    // 一个键；断言的本意（表里不许躺着没人知道的字段）一个字没变。
    const keys = ['id', 'label', 'url', 'urlNeedsToken', 'titleLimit', 'bodyMode',
      'textLimit', 'imageLimit', 'topicMode', 'controls'];
    for (const spec of PA.PLATFORM_TABLE) {
      H.check('table: ' + spec.id + ' 字段齐全',
        keys.every(k => Object.prototype.hasOwnProperty.call(spec, k)), true);
      H.check('table: ' + spec.id + ' 无多余字段',
        Object.keys(spec).slice().sort().join(','), keys.slice().sort().join(','));
    }
    // 逐平台取值（契约表）
    const w = PA.getPlatform('wechat');
    H.check('table: wechat label', w.label, '微信公众号');
    H.check('table: wechat url 由 buildEditorUrl 生成', w.url, null);
    H.check('table: wechat 要 token', w.urlNeedsToken, true);
    H.check('table: wechat 标题上限 64', w.titleLimit, 64);
    H.check('table: wechat 正文模式 html', w.bodyMode, 'html');
    H.check('table: wechat 正文无上限', w.textLimit, null);
    H.check('table: wechat 图片无上限', w.imageLimit, null);
    H.check('table: wechat 不接话题', w.topicMode, null);
    const x = PA.getPlatform('xhs');
    H.check('table: xhs label', x.label, '小红书');
    H.check('table: xhs url', x.url, 'https://creator.xiaohongshu.com/publish/publish?target=image');
    H.check('table: xhs 不要 token', x.urlNeedsToken, false);
    H.check('table: xhs 标题上限 20', x.titleLimit, 20);
    H.check('table: xhs 正文模式 plainText', x.bodyMode, 'plainText');
    H.check('table: xhs 正文上限 1000', x.textLimit, 1000);
    H.check('table: xhs 图片上限 18', x.imageLimit, 18);
    H.check('table: xhs 话题 inline', x.topicMode, 'inline');
    const t = PA.getPlatform('x');
    H.check('table: x label', t.label, 'X');
    H.check('table: x url', t.url, 'https://x.com/compose/post');
    H.check('table: x 不要 token', t.urlNeedsToken, false);
    H.check('table: x 无独立标题字段', t.titleLimit, 0);
    H.check('table: x 正文模式 plainText', t.bodyMode, 'plainText');
    H.check('table: x 正文上限 280', t.textLimit, 280);
    H.check('table: x 图片上限 4', t.imageLimit, 4);
    H.check('table: x 话题 inline', t.topicMode, 'inline');
  }
  H.check('table: 未知 id → null', PA.getPlatform('douyin'), null);
  H.check('table: null → null', PA.getPlatform(null), null);
  // 别名也能取到表（getPlatform 内部走归一）
  H.check('table: 别名 mp 取到 wechat', PA.getPlatform('mp').id, 'wechat');
  // 冻结副本：调用方改不到表（改表 = 所有平台上限静默漂移）
  {
    const a = PA.getPlatform('xhs');
    H.checkTrue('table: 返回的是冻结对象', Object.isFrozen(a));
    H.check('table: 不是表本身（副本）', a === PA.PLATFORM_TABLE[1], false);
    const before = PA.getPlatform('xhs').titleLimit;
    try { a.titleLimit = 999; } catch (e) {}
    H.check('table: 改副本不动表', PA.getPlatform('xhs').titleLimit, before);
    H.check('table: 改副本不动原值', a.titleLimit, 20);
  }

  // ── 3. composeText：按平台组装标题与正文 ──
  // 3-a. wechat：标题上限 64、正文给 HTML 原文、正文无上限
  {
    const r = PA.composeText('wechat', { html: '<h1>甲</h1><p>正文</p>' });
    H.check('compose wechat: platform', r.platform, 'wechat');
    H.check('compose wechat: 标题来自 h1', r.title, '甲');
    H.check('compose wechat: 正文是 HTML 原文（bodyMode html）', r.text, '<h1>甲</h1><p>正文</p>');
    H.check('compose wechat: 正文无上限', r.limit, null);
    H.check('compose wechat: 正文不超限', r.overLimit, false);
    H.check('compose wechat: 标题上限 64', r.titleLimit, 64);
    H.check('compose wechat: 标题不超限', r.titleOverLimit, false);
  }
  // 3-b. 标题回退链（复用 fill-rules）：显式 → h1/h2 → 正文首句
  H.check('compose: 显式 title 优先',
    PA.composeText('wechat', { title: '显式', html: '<h1>HTML</h1>' }).title, '显式');
  H.check('compose: 没有 title 取 h1',
    PA.composeText('wechat', { html: '<h2>二级题</h2>' }).title, '二级题');
  H.check('compose: 没有 h1 取正文首句',
    PA.composeText('wechat', { html: '<p>第一句。第二句</p>' }).title, '第一句。');
  H.check('compose: 全都没有 → 空',
    PA.composeText('wechat', { html: '<p><br></p>' }).title, '');
  // 标题推导与 resolveFillPlan 逐字一致（复用不重写；链条任一侧改动都会被抓住）
  {
    const cases = [
      { title: '显式标题', html: '<h1>别的</h1>' },
      { html: '<h1>HTML 标题</h1><p>正文</p>' },
      { html: '<p>首句一。后面</p>' },
      { title: '  带空白的标题  ', html: '' },
      { html: '<h1><em>嵌标签</em></h1>' }
    ];
    let same = true;
    for (const c of cases) {
      if (PA.composeText('wechat', c).title !== RULES.resolveFillPlan(c).title) same = false;
    }
    H.check('compose: 标题链与 fill-rules resolveFillPlan 一致', same, true);
  }
  // 3-c. xhs：标题上限 20、正文剥纯文本、上限 1000
  {
    const r = PA.composeText('xhs', {
      title: '标题',
      html: '<h1>标题</h1><p>第一段</p><p>第二段</p><script>var x=1</script>'
    });
    H.check('compose xhs: platform', r.platform, 'xhs');
    H.check('compose xhs: 标题上限 20', r.titleLimit, 20);
    H.check('compose xhs: 正文剥成纯文本', r.text, '标题\n第一段\n第二段');
    H.check('compose xhs: 正文上限 1000', r.limit, 1000);
    H.check('compose xhs: 不超限', r.overLimit, false);
    // 纯文本剥取复用 fill-rules 的 htmlToPlainText（script 内容不进正文）
    H.check('compose xhs: 纯文本与 fill-rules 同款',
      r.text, RULES.htmlToPlainText('<h1>标题</h1><p>第一段</p><p>第二段</p><script>var x=1</script>'));
  }
  // 3-d. x：没有独立标题字段 → title 为空、标题折进正文首行
  {
    const r = PA.composeText('x', { title: '钩子', html: '<p>正文</p>' });
    H.check('compose x: 平台无标题字段 → title 空', r.title, '');
    H.check('compose x: 标题折进正文首行', r.text, '钩子\n\n正文');
    H.check('compose x: 标题上限 0', r.titleLimit, 0);
    H.check('compose x: 标题不算超限（没有标题框）', r.titleOverLimit, false);
    H.check('compose x: 正文上限 280', r.limit, 280);
    H.check('compose x: 不超限', r.overLimit, false);
  }
  {
    // 无显式标题时不加空行（否则正文第一行是空的）。
    // 注意：这里**不**走标题推导链——推导出来的标题就是正文首句，折进去等于把
    // 第一段在原位重复一遍（见 composeText 的实现注释）。
    const r = PA.composeText('x', { html: '<p>只有正文</p>' });
    H.check('compose x: 无显式标题时不加空行、不重复正文', r.text, '只有正文');
  }
  {
    // 显式标题才折进正文；HTML 里的 h1 属于正文本身，不重复
    const r = PA.composeText('x', { html: '<h1>推导题</h1><p>正文</p>' });
    H.check('compose x: h1 不重复折进正文', r.text, '推导题\n正文');
  }
  {
    // 2026-11-17 真机实测：显式标题**已经**写在正文第一个 <h1> 里时，不能再
    // 前插一遍——真机上就是这么出现两遍标题的（另一遍来自 <head><title> 漏进
    // 纯文本，见 t_fillrules.js 的 head/title 用例）。整篇稿 <h1>标题</h1> +
    // <p>…</p> + 显式 title=标题 → 标题在正文里只出现一次。
    const r = PA.composeText('x', {
      title: '标题', html: '<h1>标题</h1><p>第一段</p><p>第二段</p>'
    });
    H.check('compose x: 标题已在正文首行 → 不前插', r.text, '标题\n第一段\n第二段');
    H.check('compose x: 标题只出现一次', (r.text.match(/标题/g) || []).length, 1);
  }
  {
    // 完整文档形态（<!doctype> + <head><title> + <h1> 同文）：三个来源收敛成
    // 一次。这就是真机那篇测试稿的形状。
    const html = '<!DOCTYPE html><html><head><meta charset="utf-8">'
      + '<title>实机测试稿</title></head><body><article><h1>实机测试稿</h1>'
      + '<p>第一段</p><p>第二段</p></article></body></html>';
    const r = PA.composeText('x', { title: '实机测试稿', html: html });
    H.check('compose x: 完整文档里标题只出现一次', (r.text.match(/实机测试稿/g) || []).length, 1);
    H.check('compose x: 完整文档正文首行是标题', r.text.split('\n')[0], '实机测试稿');
    H.check('compose x: 完整文档正文段落完好', r.text, '实机测试稿\n第一段\n第二段');
  }
  {
    // 反方向：标题和正文首行**不同**时照旧前插（这一档才是「折进首行」的本意）
    const r = PA.composeText('x', { title: '摘要题', html: '<h1>别的题</h1><p>正文</p>' });
    H.check('compose x: 标题与正文首行不同 → 仍前插', r.text, '摘要题\n\n别的题\n正文');
  }
  // 3-e. 未知/缺省平台按 wechat 处理（与 fill-rules 的「未知平台按公众号处理」一致）
  {
    const r = PA.composeText('douyin', { title: '题', html: '<p>正文</p>' });
    H.check('compose: 未知平台按 wechat', r.platform, 'wechat');
    H.check('compose: 未知平台给 HTML 原文', r.text, '<p>正文</p>');
    H.check('compose: 不传平台也按 wechat', PA.composeText(undefined, { html: '<p>x</p>' }).platform, 'wechat');
  }

  // ── 4. 超限语义：绝不静默截断 ──
  {
    // 标题超限：原样返回 + overLimit + 计数
    const long = '题'.repeat(65);
    const r = PA.composeText('wechat', { title: long, html: '' });
    H.check('over: wechat 标题原样返回（不截断）', r.title, long);
    H.check('over: wechat 标题长度', r.titleCharCount, 65);
    H.check('over: wechat 标题超限', r.titleOverLimit, true);
    H.check('over: wechat 上限 64', r.titleLimit, 64);
    // 正好等于上限不算超
    H.check('over: 正好 64 不算超',
      PA.composeText('wechat', { title: '题'.repeat(64) }).titleOverLimit, false);
  }
  {
    const long = '题'.repeat(21);
    const r = PA.composeText('xhs', { title: long, html: '<p>正文</p>' });
    H.check('over: xhs 标题原样返回（不截断）', r.title, long);
    H.check('over: xhs 标题超限', r.titleOverLimit, true);
    H.check('over: xhs 正好 20 不算超',
      PA.composeText('xhs', { title: '题'.repeat(20) }).titleOverLimit, false);
  }
  {
    // 正文超限：原样返回 + overLimit + 计数（这是最关键的一条）
    const body = '<p>' + '正'.repeat(1500) + '</p>';
    const r = PA.composeText('xhs', { title: '题', html: body });
    H.check('over: xhs 正文原样返回（不截断）', r.text.length, 1500);
    H.check('over: xhs 正文字数', r.charCount, 1500);
    H.check('over: xhs 正文超限', r.overLimit, true);
    H.check('over: xhs 上限 1000', r.limit, 1000);
    H.check('over: xhs 正好 1000 不算超',
      PA.composeText('xhs', { html: '<p>' + '正'.repeat(1000) + '</p>' }).overLimit, false);
  }
  {
    const body = '<p>' + 'x'.repeat(300) + '</p>';
    const r = PA.composeText('x', { title: '钩子', html: body });
    // '钩子'(2) + '\n\n'(2) + 300 = 304
    H.check('over: x 正文原样返回（不截断）', r.text.length, 304);
    H.check('over: x 正文字数含折进来的标题', r.charCount, 304);
    H.check('over: x 正文超限', r.overLimit, true);
    H.check('over: x 上限 280', r.limit, 280);
  }
  {
    // wechat 正文无上限：再长也不超
    const r = PA.composeText('wechat', { html: '<p>' + 'x'.repeat(5000) + '</p>' });
    H.check('over: wechat 正文无上限', r.overLimit, false);
    H.check('over: wechat 正文 limit 为 null', r.limit, null);
  }

  // ── 5. 标签提取复用 fill-rules ──
  {
    const html = '<p>#甲 #乙 #甲</p><p>#丙,</p>';
    const r = PA.composeText('xhs', { html: html });
    H.check('tags: 出现序去重', r.tags, ['甲', '乙', '丙']);
    H.check('tags: 与 fill-rules extractTags 同款',
      r.tags.join(','), RULES.extractTags(RULES.htmlToPlainText(html)).join(','));
    // payload.tags 优先（Agent 预填时不重新推导）
    H.check('tags: payload.tags 优先',
      PA.composeText('xhs', { tags: ['给定'], html: '<p>#甲</p>' }).tags, ['给定']);
    // 无标签 → 空数组（不是 undefined）
    H.check('tags: 没有标签时是空数组',
      PA.composeText('xhs', { html: '<p>纯正文</p>' }).tags, []);
  }

  // ── 6. routeForPlatform ──
  // 6-a. wechat：有 token 才 ok
  {
    const r = PA.routeForPlatform('wechat', { url: 'https://mp.weixin.qq.com/x?token=111&lang=zh_CN' });
    H.check('route wechat: ok', r.ok, true);
    H.check('route wechat: platform', r.platform, 'wechat');
    H.check('route wechat: 用调用方的 URL（buildEditorUrl 结果）', r.url,
      'https://mp.weixin.qq.com/x?token=111&lang=zh_CN');
    H.check('route wechat: label', r.label, '微信公众号');
  }
  {
    const r = PA.routeForPlatform('wechat', { token: 'abc' });
    H.check('route wechat: token 也能拼 URL', r.ok, true);
    H.checkContains('route wechat: URL 带 token', r.url, 'token=abc');
    H.checkContains('route wechat: URL 是编辑器页', r.url, 'appmsg_edit_v2');
    H.checkContains('route wechat: URL 带 lang', r.url, 'lang=zh_CN');
    H.check('route wechat: URL 基底与 SW 的 EDITOR_URL_BASE 逐字一致',
      r.url.indexOf(PA.WECHAT_EDITOR_URL_BASE), 0);
  }
  {
    // 别名同样路由到微信
    const r = PA.routeForPlatform('mp', { token: 'abc' });
    H.check('route: mp 别名走微信', [r.ok, r.platform], [true, 'wechat']);
  }
  {
    const r = PA.routeForPlatform('wechat', {});
    H.check('route wechat: 无 token → not ok', r.ok, false);
    H.check('route wechat: 无 token → no_token', r.reason, 'no_token');
    H.check('route wechat: 无 token → 沿用现有文案', r.detail, PA.NO_TOKEN_DETAIL);
    H.checkContains('route wechat: 文案提示先登录', r.detail, '请先在同一个浏览器里登录');
    // url 传了但不带 token（buildEditorUrl 取不到 token 时的形态）同样拒绝
    const r2 = PA.routeForPlatform('wechat', { url: 'https://mp.weixin.qq.com/cgi-bin/appmsg?t=0' });
    H.check('route wechat: URL 无 token → no_token', r2.reason, 'no_token');
    H.check('route wechat: URL 无 token → not ok', r2.ok, false);
  }
  // 6-b. xhs / x：不要求 token，直接给发布页 URL
  {
    const r = PA.routeForPlatform('xhs', {});
    H.check('route xhs: ok', r.ok, true);
    H.check('route xhs: platform', r.platform, 'xhs');
    H.check('route xhs: url', r.url, 'https://creator.xiaohongshu.com/publish/publish?target=image');
    H.check('route xhs: label', r.label, '小红书');
    // 不给 token 也 ok（登录态由内容脚本检测）
    H.check('route xhs: 不要 token', r.reason, undefined);
  }
  {
    const r = PA.routeForPlatform('x', {});
    H.check('route x: ok', r.ok, true);
    H.check('route x: platform', r.platform, 'x');
    H.check('route x: url', r.url, 'https://x.com/compose/post');
    H.check('route x: label', r.label, 'X');
  }
  {
    // 别名
    H.check('route: 小红书别名', PA.routeForPlatform('小红书', {}).platform, 'xhs');
    H.check('route: twitter 别名', PA.routeForPlatform('twitter', {}).platform, 'x');
  }
  // 6-c. 未知平台 → unsupported_platform（reason 保持不变），不抛错
  {
    const r = PA.routeForPlatform('douyin', {});
    H.check('route unknown: not ok', r.ok, false);
    H.check('route unknown: reason 保持不变', r.reason, 'unsupported_platform');
    H.check('route unknown: platform 为 null', r.platform, null);
    H.checkContains('route unknown: detail 带上传的值', r.detail, 'douyin');
    H.checkContains('route unknown: detail 列出已接入平台', r.detail, 'wechat / xhs / x');
    H.check('route unknown: null 平台', PA.routeForPlatform(null, {}).reason, 'unsupported_platform');
    H.check('route unknown: 不传 opts', PA.routeForPlatform('xhs').url,
      'https://creator.xiaohongshu.com/publish/publish?target=image');
    let t2 = false;
    try { PA.routeForPlatform(undefined, null); } catch (e) { t2 = true; }
    H.check('route: 空 opts 不抛错', t2, false);
  }

  // ── 6-d. X 的 Web Intent：正文进 URL，让 X 自己的代码预填 ──
  //
  // 为什么值得单独一组（2026-11-15 真机返工，见 docs/X_DOM_ANALYSIS.md §四
  // 「2026-11-15 更正」）：程序化写入 DraftJS 每条路都能写进 DOM，而 X 点发布时
  // 用的是另一份内部状态。唯一可用的路径是官方 Web Intent
  // `https://x.com/intent/post?text=…&hashtags=…`——文字由 X 自己填进发布框。
  // 这里锁的是「URL 怎么拼」这条纯函数契约：SW 与内容脚本（回读校验要比对
  // URL 里的 text/hashtags）都依赖它。
  {
    // 基底：表里的 compose/post **不动**（popup 的「打开发布页」按钮与
    // t_pubkit_skill.js 的镜像比对都认它），intent URL 是按正文现拼的。
    H.check('intent: 表里的 url 还是 compose/post', PA.getPlatform('x').url,
      'https://x.com/compose/post');
    H.check('intent: 不传正文 → 退回 compose/post（popup 那条路）',
      PA.routeForPlatform('x', {}).url, 'https://x.com/compose/post');
    H.check('intent: 正文为空串 → 同样退回',
      PA.routeForPlatform('x', { text: '' }).url, 'https://x.com/compose/post');
    H.check('intent: 正文不是字符串 → 退回（不拼个 ?text=undefined）',
      PA.routeForPlatform('x', { text: null }).url, 'https://x.com/compose/post');
    H.check('intent: 基底常量', PA.X_INTENT_BASE, 'https://x.com/intent/post');

    // 单段正文：text 原样编码，没有 hashtags 参数
    H.check('intent: 单段正文', PA.routeForPlatform('x', { text: 'pubkit intent 单段' }).url,
      'https://x.com/intent/post?text=pubkit%20intent%20%E5%8D%95%E6%AE%B5');
    H.checkNotContains('intent: 没有话题就不加 hashtags 参数',
      PA.routeForPlatform('x', { text: '正文' }).url, 'hashtags');
    H.check('intent: ok/platform/label 不变',
      [PA.routeForPlatform('x', { text: 'x' }).ok,
      PA.routeForPlatform('x', { text: 'x' }).platform,
      PA.routeForPlatform('x', { text: 'x' }).label],
      [true, 'x', 'X']);
    // 别名同样走 intent（别名归一再查表）
    H.check('intent: twitter 别名',
      PA.routeForPlatform('twitter', { text: '正文' }).url,
      'https://x.com/intent/post?text=' + encodeURIComponent('正文'));

    // 换行必须完整保留（多段正文是 X 的常态：标题折进首行就是这个格式）
    const multi = '第一段\n第二段 withEnglish';
    H.check('intent: 多段换行完整保留',
      PA.routeForPlatform('x', { text: multi }).url,
      'https://x.com/intent/post?text=' + encodeURIComponent(multi));
    // 特殊字符逐字正确（& # + % = 都在 URL 里被编码，不会被当成分隔符）
    const special = 'a&b #话题 c+d 100% e=f 中文';
    H.check('intent: 特殊字符逐字正确',
      PA.routeForPlatform('x', { text: special }).url,
      'https://x.com/intent/post?text=' + encodeURIComponent(special));
    // emoji
    const emoji = 'emoji测试😀🎉 done';
    H.check('intent: emoji 逐字正确',
      PA.routeForPlatform('x', { text: emoji }).url,
      'https://x.com/intent/post?text=' + encodeURIComponent(emoji));
  }
  {
    // hashtags：逗号分隔的**裸词**（X 的 hashtags 参数不要 '#' 前缀）
    const r = PA.routeForPlatform('x', { text: '正文', tags: ['科技', 'AI'] });
    H.check('intent: hashtags 是逗号分隔的裸词', r.url,
      'https://x.com/intent/post?text=' + encodeURIComponent('正文')
      + '&hashtags=' + encodeURIComponent('科技,AI'));
    // 去重 + 去前导 '#'
    H.check('intent: 话题去重、去 # 前缀',
      PA.routeForPlatform('x', { text: '正文', tags: ['#科技', '科技', 'AI'] }).url,
      'https://x.com/intent/post?text=' + encodeURIComponent('正文')
      + '&hashtags=' + encodeURIComponent('科技,AI'));
    // 空白话题被丢掉；全空时整个参数不出现
    H.check('intent: 只有空白话题 → 不加 hashtags',
      PA.routeForPlatform('x', { text: '正文', tags: ['', '  ', null] }).url,
      'https://x.com/intent/post?text=' + encodeURIComponent('正文'));
    H.check('intent: 不传 tags → 不加 hashtags',
      PA.routeForPlatform('x', { text: '正文' }).url,
      'https://x.com/intent/post?text=' + encodeURIComponent('正文'));
    // **正文里已有的 #话题 不重复塞**：X 会把 hashtags 展开成正文末尾的
    // '#科技 #AI '，作者手写过的再传一遍就是重复话题
    H.check('intent: 正文里已有的 #科技 不再塞进 hashtags',
      PA.routeForPlatform('x', { text: '正文里已经有 #科技 了', tags: ['科技', 'AI'] }).url,
      'https://x.com/intent/post?text=' + encodeURIComponent('正文里已经有 #科技 了')
      + '&hashtags=' + encodeURIComponent('AI'));
    H.check('intent: 正文里两个话题都有 → 完全没有 hashtags 参数',
      PA.routeForPlatform('x', { text: '#甲 #乙', tags: ['甲', '乙'] }).url,
      'https://x.com/intent/post?text=' + encodeURIComponent('#甲 #乙'));
    // xHashtagParam 直接打（内容脚本回读校验的期望文本要靠同一套规则推）
    H.check('intent: xHashtagParam 基本用法',
      PA.xHashtagParam('正文', ['科技', 'AI']), ['科技', 'AI']);
    H.check('intent: xHashtagParam 去 #/去重/去空白',
      PA.xHashtagParam('正文', ['#甲', ' 甲 ', '甲', '', null, '乙']), ['甲', '乙']);
    H.check('intent: xHashtagParam 跳过正文里已有的',
      PA.xHashtagParam('已经有 #甲 了', ['甲', '乙']), ['乙']);
    H.check('intent: xHashtagParam 不接受非数组（不抛错）',
      PA.xHashtagParam('正文', '科技'), ['科技']);
    H.check('intent: xHashtagParam 空入参', PA.xHashtagParam('正文', []), []);
    // 与 content-x.js 的 dedupeTags 语义一致（两边各一份实现，见适配层注释）
    H.check('intent: xIntentUrl 与 xHashtagParam 一致',
      PA.xIntentUrl('正文', ['#科技', 'AI']).indexOf('hashtags='
        + encodeURIComponent('科技,AI')) >= 0, true);
  }
  {
    // **超限不截断**：280 字上限，正文 + 话题拼起来超了也原样放。
    // 理由有两条（都与「不静默」这条红线有关）：
    //   ① 截断了用户以为全文发出去了、X 只收到前 N 字；超限上报走 composeText
    //      的 overLimit → SW 的 notes → 面板红条，那条链已经在；
    //   ② 这里更不能截：截了 X 预填的就是截断版，内容脚本的回读校验
    //      （sameText(读回, 稿件正文)）必然失配 → 面板报「没有预填成功」，
    //      一个与实情不符的失败。原样放至少让回读、面板字数、X 自己的字数环
    //      三者对得上（X 会自己提示超限）。
    const long = '长'.repeat(300);
    H.check('intent: 超 280 字也原样放（不截断）',
      PA.routeForPlatform('x', { text: long }).url,
      'https://x.com/intent/post?text=' + encodeURIComponent(long));
    H.check('intent: 正好 280 字也原样放',
      PA.routeForPlatform('x', { text: '长'.repeat(280) }).url,
      'https://x.com/intent/post?text=' + encodeURIComponent('长'.repeat(280)));
    // 超限 + 话题：话题照加（作者要的），长度的事由 SW 的 notes 与面板提示
    H.check('intent: 超限时话题照加（不静默丢话题）',
      PA.routeForPlatform('x', { text: long, tags: ['科技'] }).url,
      'https://x.com/intent/post?text=' + encodeURIComponent(long)
      + '&hashtags=' + encodeURIComponent('科技'));
    // composeText 那侧的 overLimit 语义没变（超限只上报）
    const composed = PA.composeText('x', { title: '钩子', html: '<p>' + long + '</p>' });
    H.check('intent: composeText 仍然报 overLimit', composed.overLimit, true);
    H.check('intent: composeText 返回的正文没被截断', composed.text.length, 304);
  }
  {
    // 手动模式（autoInject === false / 'manual'）**不把正文塞进 URL**：
    // 那一档的语义是「只画预览卡、等用户点一键填入」，正文进 URL 会让用户
    // 还没点就看到发布框里有字。
    H.check('intent: autoInject=false → 退回 compose/post',
      PA.routeForPlatform('x', { text: '正文', autoInject: false }).url,
      'https://x.com/compose/post');
    H.check('intent: autoInject=\'manual\' → 退回 compose/post',
      PA.routeForPlatform('x', { text: '正文', autoInject: 'manual' }).url,
      'https://x.com/compose/post');
    H.check('intent: autoInject=true → 走 intent',
      PA.routeForPlatform('x', { text: '正文', autoInject: true }).url,
      'https://x.com/intent/post?text=' + encodeURIComponent('正文'));
    H.check('intent: autoInject 缺省 → 走 intent（native 稿件默认自动填入）',
      PA.routeForPlatform('x', { text: '正文' }).url,
      'https://x.com/intent/post?text=' + encodeURIComponent('正文'));
    // 只有 x 认这套参数：xhs 传了 text 也照样给发布页原样 URL
    H.check('intent: xhs 不吃 text 参数',
      PA.routeForPlatform('xhs', { text: '正文', tags: ['甲'] }).url,
      'https://creator.xiaohongshu.com/publish/publish?target=image');
    H.check('intent: wechat 传 text 也不影响 token 门',
      PA.routeForPlatform('wechat', { text: '正文' }).reason, 'no_token');
  }

  // ── 7. slotForDraft：产物槽字段完整性 ──
  {
    const slot = PA.slotForDraft(
      { platform: 'xhs', html: '<p>正文</p>', title: '题' },
      { autoInject: true, draft: true, plan: { tags: ['甲'] }, draftId: 'd1', targetTabId: 7,
        writtenAt: 1234 });
    // 字段顺序即契约序（只比现有 handleImport 写槽多一个 platform）
    H.check('slot: 字段顺序',
      Object.keys(slot).join(','),
      'platform,html,title,autoInject,draft,saveDraft,draftId,targetTabId,writtenAt,plan');
    H.check('slot: platform', slot.platform, 'xhs');
    H.check('slot: html', slot.html, '<p>正文</p>');
    H.check('slot: title', slot.title, '题');
    H.check('slot: autoInject', slot.autoInject, true);
    H.check('slot: draft', slot.draft, true);
    H.check('slot: saveDraft 缺省 false', slot.saveDraft, false);
    H.check('slot: draftId', slot.draftId, 'd1');
    H.check('slot: targetTabId', slot.targetTabId, 7);
    H.check('slot: writtenAt 用调用方给的（纯函数可断言）', slot.writtenAt, 1234);
    H.check('slot: plan 透传', slot.plan, { tags: ['甲'] });
  }
  {
    // 缺省与旧 handleImport 写槽逐字一致（不传 opts 时）
    const slot = PA.slotForDraft({ html: '<p>x</p>', title: 't' }, {});
    H.check('slot 缺省: platform 按 wechat', slot.platform, 'wechat');
    H.check('slot 缺省: title', slot.title, 't');
    H.check('slot 缺省: autoInject true', slot.autoInject, true);
    H.check('slot 缺省: draft false', slot.draft, false);
    H.check('slot 缺省: saveDraft false', slot.saveDraft, false);
    H.check('slot 缺省: draftId null', slot.draftId, null);
    H.check('slot 缺省: targetTabId null', slot.targetTabId, null);
    H.check('slot 缺省: plan null', slot.plan, null);
    H.checkTrue('slot 缺省: writtenAt 取当前时间', typeof slot.writtenAt === 'number' && slot.writtenAt > 0);
  }
  {
    // title 缺省 → 空串（不是 undefined）；payload 缺省整体也不炸
    H.check('slot: title 缺省为空串', PA.slotForDraft({ html: 'x' }, {}).title, '');
    H.check('slot: 不传 payload 不抛错', PA.slotForDraft(undefined, undefined).html, undefined);
  }
  {
    // autoInject 三态
    H.check('slot: autoInject manual', PA.slotForDraft({ html: 'x' }, { autoInject: 'manual' }).autoInject, 'manual');
    // false 是旧 SW 写进槽的值：content 侧 wantsAutoInject 要能把它与 'manual'
    // 区分开，所以原样落下、不归一成 true（与旧 handleImport 逐字一致）
    H.check('slot: autoInject false 原样保留',
      PA.slotForDraft({ html: 'x' }, { autoInject: false }).autoInject, false);
    H.check('slot: autoInject 缺省 → true',
      PA.slotForDraft({ html: 'x' }, {}).autoInject, true);
    H.check('slot: autoInject 幂等（true 再归一还是 true）',
      PA.slotForDraft({ html: 'x' }, { autoInject: true }).autoInject, true);
    H.check('slot: autoInject manual 再归一还是 manual',
      PA.slotForDraft({ html: 'x' }, { autoInject: 'manual' }).autoInject, 'manual');
  }
  {
    // saveDraft 只有 === true 才置位
    H.check('slot: saveDraft true', PA.slotForDraft({ html: 'x' }, { saveDraft: true }).saveDraft, true);
    H.check('slot: saveDraft 字符串 true 不算', PA.slotForDraft({ html: 'x' }, { saveDraft: 'true' }).saveDraft, false);
    H.check('slot: saveDraft 1 不算', PA.slotForDraft({ html: 'x' }, { saveDraft: 1 }).saveDraft, false);
    H.check('slot: draft 只有 true 才算', PA.slotForDraft({ html: 'x' }, { draft: 'true' }).draft, false);
  }
  {
    // platform 的三个来源：opts.platform > payload.platform > 缺省 wechat
    H.check('slot: opts.platform 优先',
      PA.slotForDraft({ platform: 'xhs', html: 'x' }, { platform: 'x' }).platform, 'x');
    H.check('slot: payload.platform',
      PA.slotForDraft({ platform: 'rednote', html: 'x' }, {}).platform, 'xhs');
    H.check('slot: 都没有 → wechat（兼容旧槽）',
      PA.slotForDraft({ html: 'x' }, {}).platform, 'wechat');
    H.check('slot: 平台值非法 → wechat（不写个认不出来的平台进去）',
      PA.slotForDraft({ platform: 'douyin', html: 'x' }, {}).platform, 'wechat');
  }

  // ── 7-b. 辅助控件信封（Phase 2a，设计 docs/CONTROLS_ENVELOPE.md）──────
  //
  // 这一组锁四件事：
  //   ① 49 个控件的声明形状逐个校验（kind / safety / impl / evidence 四件套）；
  //   ② evidence 指针**指得动**：文档存在、章节号在文档源码里真的出现、行号落在
  //      **该章节内部**、而且那一行就是这个控件的页面原文。这条同时锁住「指针指向
  //      不存在的章节」与「行号串到别的表格去」（三份 DOM 分析文档里都有编号相同的
  //      表格，全局搜 `| 3 |` 会命中 §3.1 的 composer 分层表而不是控件表）；
  //   ③ normalizeControls 的正例与反例：形状错了必须抛**可读**的错，不能静默丢；
  //   ④ 产物槽的「空则不出现」先例（设计 §2.5）。
  // 「全表 impl === false」那道闸门单独放在 tests/t_controls_impl_gate.js——它红的
  // 时候必须让人一眼看见「有人接入控件了」，而不是淹在这一片断言里。
  console.log('--- 辅助控件信封 ---');

  // 设计 §3.5 的三张表逐条录入。键集合与每个字段逐条比对：漏一个、多一个都红。
  // 第五列是 evidence 的「章节 + 行号」，第六列是控件在 DOM 分析文档里的页面原文
  // （指针有效性要用它反查那一行）。
  const CONTROL_DESIGN = {
    wechat: {
      doc: 'docs/WECHAT_DOM_ANALYSIS.md', strength: 'unverified', rows: [
        ['digest', '摘要', 'text', 'CONFIG', '§四.1 #1'],
        ['cover', '封面', '—', 'CONFIG', '§四.1 #2'],
        ['collection', '合集', 'select', 'CONFIG', '§四.1 #3'],
        ['author', '作者', 'text', 'CONFIG', '§四.1 #4'],
        ['source_url', '原文链接', 'text', 'CONFIG', '§四.1 #5'],
        ['original', '声明原创', 'toggle', 'CONFIG', '§四.1 #6'],
        ['reward', '赞赏', 'toggle', 'CONFIG', '§四.1 #7'],
        ['comment', '留言', 'toggle', 'CONFIG', '§四.1 #8'],
        ['topic', '话题标签', 'text', 'CONFIG', '§四.1 #9'],
        // #10「发布形式」是 PUBLISH，归 denylist 不归注册表（设计 §3.3），
        // 所以表里从 #9 直接跳到 #11——这不是漏了一条。
        ['schedule', '发表时间', 'datetime', 'RISKY', '§四.1 #11']
      ]
    },
    xhs: {
      doc: 'docs/XHS_DOM_ANALYSIS.md', strength: 'bundle-inferred', rows: [
        ['topic_template', '话题模版', 'menu', 'CONFIG', '§3.5.2 A'],
        ['emoticons', '表情', 'menu', 'CONFIG', '§3.5.2 A'],
        ['timestamp', '时间点', 'toggle', 'CONFIG', '§3.5.2 A'],
        ['original', '原创声明', 'toggle', 'CONFIG', '§3.5.2 B'],
        ['declaration', '添加内容类型声明', 'select', 'CONFIG', '§3.5.2 B'],
        ['collection', '合集', 'select', 'CONFIG', '§3.5.2 B'],
        ['co_creation', '共创', 'menu', 'CONFIG', '§3.5.2 B'],
        ['chapter', '章节', 'menu', 'CONFIG', '§3.5.2 B'],
        ['short_drama', '添加短剧', 'menu', 'CONFIG', '§3.5.2 B'],
        ['geo', '添加地点', 'select', 'CONFIG', '§3.5.2 C'],
        ['group', '选择群聊', 'select', 'RISKY', '§3.5.2 C'],
        ['vote', '投票', 'menu', 'CONFIG', '§3.5.2 C'],
        ['live_preview', '关联直播预告', 'menu', 'UNKNOWN', '§3.5.2 C'],
        ['next_live', '预约下一场直播', 'toggle', 'CONFIG', '§3.5.2 C'],
        ['red_circle', '添加小红圈', 'select', 'CONFIG', '§3.5.2 C'],
        ['relate_note', '关联笔记', 'menu', 'CONFIG', '§3.5.2 C'],
        ['relate_podcast', '关联播客', 'menu', 'CONFIG', '§3.5.2 C'],
        ['route', '添加路线', 'menu', 'CONFIG', '§3.5.2 C'],
        ['file', '添加文件', 'menu', 'CONFIG', '§3.5.2 C'],
        ['game', '添加游戏', 'menu', 'CONFIG', '§3.5.2 C'],
        ['marker', '标记', 'menu', 'CONFIG', '§3.5.2 C'],
        ['schedule', '定时发布', 'datetime', 'RISKY', '§3.5.2 D'],
        ['allow_copy', '允许正文复制', 'toggle', 'CONFIG', '§3.5.2 D'],
        ['allow_duet', '允许合拍', 'toggle', 'CONFIG', '§3.5.2 D'],
        ['comment_scope', '评论权限', 'select', 'CONFIG', '§3.5.2 D'],
        ['visibility', '公开可见', 'select', 'CONFIG', '§3.5.2 D'],
        ['pro_review', '专业审核通道', 'toggle', 'CONFIG', '§3.5.2 D'],
        ['gift', '允许向我送礼物', 'toggle', 'CONFIG', '§3.5.2 D'],
        ['save_draft', '暂存离开', '—', 'UNKNOWN', '§3.5.2 E']
      ]
    },
    x: {
      doc: 'docs/X_DOM_ANALYSIS.md', strength: 'real-device', rows: [
        ['x.gif', 'Add a GIF', 'menu', 'CONFIG', '§3.5.1 #2'],
        ['x.poll', 'Add poll', 'menu', 'CONFIG', '§3.5.1 #3'],
        ['x.emoji', 'Add emoji', 'menu', 'CONFIG', '§3.5.1 #4'],
        ['x.schedule', 'Schedule post', 'datetime', 'RISKY', '§3.5.1 #5'],
        ['x.geo', 'Tag location', 'menu', 'CONFIG', '§3.5.1 #6'],
        ['x.disclosure', 'Content disclosure', 'menu', 'CONFIG', '§3.5.1 #7'],
        ['x.reply_scope', 'Everyone can reply', 'menu', 'CONFIG', '§3.5.2 #9'],
        ['x.add_post', 'Add post', '—', 'UNKNOWN', '§3.5.2 #10'],
        ['x.drafts', 'Drafts', '—', 'UNKNOWN', '§3.5.2 #11'],
        ['x.close', 'Close', '—', 'UNKNOWN', '§3.5.2 #12']
      ]
    }
  };
  // 设计 §一 第 14 行：小红书 29 / X 10 / 公众号 10 = 49 项全部进表、全部 impl:false。
  const DESIGN_TOTAL = 29 + 10 + 10;
  const ROOT = path.join(__dirname, '..');

  function escRe(s) { return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

  // 章节正文：从标题行到下一个**同级或更高级**标题之前。
  // 章节号可能是中文数字（公众号 `§四.1` 的标题写的是 `### 4.1`），两种形态都试。
  // 返回 null = 文档里没有这个章节（指针指空了）。
  function sectionBody(src, token) {
    const forms = [token];
    const ascii = token.replace(/[一二三四五六七八九十]/g,
      (ch) => String('一二三四五六七八九十'.indexOf(ch) + 1));
    if (ascii !== token) forms.push(ascii);
    for (const form of forms) {
      const head = new RegExp('(?:^|\\n)(#{2,5})\\s+' + escRe(form) + '(?:\\s|$)').exec(src);
      if (!head) continue;
      const start = head.index + head[0].length;
      const rest = src.slice(start);
      const next = new RegExp('(?:^|\\n)#{2,' + head[1].length + '}\\s').exec(rest);
      return next ? rest.slice(0, next.index) : rest;
    }
    return null;
  }

  // evidence 指针 → {doc, section, row, strength}；格式不合法返回 null。
  function parseEvidence(ev) {
    return /^(docs\/[^\s]+)\s+(§[^\s]+)(?:\s+(#[0-9]+|[A-E]))?(?:\s+\(([a-z-]+)\))?\s*$/
      .exec(String(ev == null ? '' : ev));
  }

  // 表里声明的控件总数（三平台合计）与设计 §3.5 逐条对。
  {
    let total = 0;
    for (const spec of PA.PLATFORM_TABLE) total += Object.keys(spec.controls).length;
    H.check('controls: 全表控件总数 = 49（设计 §3.5）', total, DESIGN_TOTAL);
    for (const spec of PA.PLATFORM_TABLE) {
      const want = CONTROL_DESIGN[spec.id].rows.map((r) => r[0]);
      H.check('controls: ' + spec.id + ' 的控件 id 集合与设计表逐条一致',
        Object.keys(spec.controls).join(','), want.join(','));
      H.check('controls: ' + spec.id + ' 的控件条数 = ' + want.length,
        Object.keys(spec.controls).length, want.length);
    }
  }

  // 逐控件：形状 + evidence 指针有效性。
  {
    const sample = {
      toggle: true,
      select: '仅粉丝可评论',
      datetime: '2026-11-20T20:00:00+08:00'
    };
    let normalizedOk = 0;
    for (const spec of PA.PLATFORM_TABLE) {
      const design = CONTROL_DESIGN[spec.id];
      const src = fs.readFileSync(path.join(ROOT, design.doc), 'utf8');
      for (const row of design.rows) {
        const id = row[0], label = row[1], kind = row[2], safety = row[3], locator = row[4];
        const d = spec.controls[id];
        const tag = '控件 ' + spec.id + '/' + id;
        H.checkTrue('controls: ' + tag + ' 在表里', !!d);
        if (!d) continue;
        H.check('controls: ' + tag + ' 的 kind 取自设计表', d.kind, kind);
        H.checkTrue('controls: ' + tag + ' 的 kind 在合法域内',
          PA.CONTROL_KINDS.indexOf(d.kind) >= 0);
        H.check('controls: ' + tag + ' 的 safety 取自设计表', d.safety, safety);
        H.checkTrue('controls: ' + tag + ' 的 safety 在合法域内',
          PA.CONTROL_SAFETIES.indexOf(d.safety) >= 0);
        H.check('controls: ' + tag + ' 不是 PUBLISH（设计 §3.3 恒真式）',
          d.safety === 'PUBLISH', false);
        H.check('controls: ' + tag + ' 的 impl === false（Phase 2a 一个都不接）',
          d.impl, false);
        H.checkTrue('controls: ' + tag + ' 的 evidence 非空',
          typeof d.evidence === 'string' && d.evidence.length > 0);
        H.check('controls: ' + tag + ' 的条目只有五个字段',
          Object.keys(d).slice().sort().join(','),
          ['evidence', 'impl', 'kind', 'safety'].concat(d.warn === undefined ? [] : ['warn'])
            .sort().join(','));

        // ── evidence 指针有效性 ──
        const m = parseEvidence(d.evidence);
        H.checkTrue('controls: ' + tag + ' 的 evidence 格式合法', !!m);
        if (!m) continue;
        H.check('controls: ' + tag + ' 指向的文档就是设计给出的出处', m[1], design.doc);
        H.checkTrue('controls: ' + tag + ' 指向的文档存在',
          fs.existsSync(path.join(ROOT, m[1])));
        H.checkTrue('controls: ' + tag + ' 的证据强度合法且可区分',
          PA.EVIDENCE_STRENGTHS.indexOf(m[4]) >= 0);
        H.check('controls: ' + tag + ' 的证据强度 = ' + design.strength, m[4], design.strength);
        H.check('controls: ' + tag + ' 的章节号 = ' + locator.split(' ')[0], m[2], locator.split(' ')[0]);
        // m[2] 带着 § 前缀（指针的语法），章节标题里没有它——剥掉再找。
        const body = sectionBody(src, m[2].replace(/^§/, ''));
        H.checkTrue('controls: ' + tag + ' 指向的章节在文档源码里真的出现', body !== null);
        if (body === null) continue;
        H.check('controls: ' + tag + ' 的行号 = ' + locator.split(' ')[1], m[3], locator.split(' ')[1]);
        if (!m[3]) continue;
        if (/^#[0-9]+$/.test(m[3])) {
          const rowRe = new RegExp('(?:^|\\n)\\|\\s*' + m[3].slice(1) + '\\s*\\|[^\\n]*');
          const hit = rowRe.exec(body);
          H.checkTrue('controls: ' + tag + ' 的 ' + m[3] + ' 行落在该章节里', !!hit);
          H.checkContains('controls: ' + tag + ' 的 ' + m[3] + ' 行就是「' + label + '」',
            hit ? hit[0] : '', label);
        } else {
          H.checkTrue('controls: ' + tag + ' 的分组标题 ' + m[3] + ' 落在该章节里',
            new RegExp('(?:^|\\n)\\*\\*' + escRe(m[3]) + '\\.').test(body));
          H.checkContains('controls: ' + tag + ' 的「' + label + '」在该章节里', body, label);
        }

        // 表里 kind 落在 Phase 2a payload 域内的控件，必须真的能被归一——
        // 否则 Phase 2b 接入时会发现「表里声明了、信封却收不了」。
        if (PA.PAYLOAD_KINDS.indexOf(d.kind) >= 0) {
          const n = PA.normalizeControls({ [id]: { kind: d.kind, value: sample[d.kind] } });
          H.check('controls: ' + tag + '（' + d.kind + '）能被信封归一',
            JSON.stringify(n[id]), JSON.stringify({ id: id, kind: d.kind, value: sample[d.kind] }));
          normalizedOk++;
        }
      }
    }
    H.checkTrue('controls: 有 payload 合法 kind 的控件都被归一过了（>0）', normalizedOk > 0);
  }

  // normalizeControls：正例。
  {
    H.check('normCtl: 不传 → 空映射', JSON.stringify(PA.normalizeControls()), '{}');
    H.check('normCtl: null → 空映射', JSON.stringify(PA.normalizeControls(null)), '{}');
    H.check('normCtl: 空对象 → 空映射', JSON.stringify(PA.normalizeControls({})), '{}');
    H.check('normCtl: toggle 正例（键填进条目）',
      JSON.stringify(PA.normalizeControls({ original: { kind: 'toggle', value: true } })),
      '{"original":{"id":"original","kind":"toggle","value":true}}');
    H.check('normCtl: toggle 的 false 不被当成空值丢掉',
      JSON.stringify(PA.normalizeControls({ original: { kind: 'toggle', value: false } })),
      '{"original":{"id":"original","kind":"toggle","value":false}}');
    H.check('normCtl: select 的 value 是选项文案',
      JSON.stringify(PA.normalizeControls({ comment_scope: { kind: 'select', value: '仅粉丝可评论' } })),
      '{"comment_scope":{"id":"comment_scope","kind":"select","value":"仅粉丝可评论"}}');
    H.check('normCtl: datetime 的 value 带偏移',
      JSON.stringify(PA.normalizeControls({ schedule: { kind: 'datetime', value: '2026-11-20T20:00:00+08:00' } })),
      '{"schedule":{"id":"schedule","kind":"datetime","value":"2026-11-20T20:00:00+08:00"}}');
    H.check('normCtl: 多条控件各自归一',
      JSON.stringify(PA.normalizeControls({
        original: { kind: 'toggle', value: true },
        'x.schedule': { kind: 'datetime', value: '2026-11-20T20:00:00+08:00' }
      })),
      '{"original":{"id":"original","kind":"toggle","value":true},'
      + '"x.schedule":{"id":"x.schedule","kind":"datetime","value":"2026-11-20T20:00:00+08:00"}}');
    H.check('normCtl: 输出条目只有 id/kind/value 三个键',
      Object.keys(PA.normalizeControls({ a: { kind: 'toggle', value: true } }).a).sort().join(','),
      'id,kind,value');
    H.check('normCtl: 键序 = 插入序（映射的序被保留）',
      Object.keys(PA.normalizeControls({ z: { kind: 'toggle', value: true }, a: { kind: 'toggle', value: true } })).join(','),
      'z,a');
  }

  // normalizeControls：反例。每一条都必须抛错，而且错误信息里要点名控件
  // （「哪个控件错了」是用户唯一能动作的信息）。
  {
    const bad = [
      ['raw 是字符串', 'nope'],
      ['raw 是数组', [{ kind: 'toggle', value: true }]],
      ['raw 是数字', 42],
      ['raw 是布尔', true],
      ['条目是字符串', { a: 'toggle' }],
      ['条目是数组', { a: [1] }],
      ['条目是 null', { a: null }],
      ['条目缺 kind', { a: { value: true } }],
      ['条目缺 value', { a: { kind: 'toggle' } }],
      ['条目多一个字段：safety', { a: { kind: 'toggle', value: true, safety: 'CONFIG' } }],
      ['条目多一个字段：confirm', { a: { kind: 'toggle', value: true, confirm: true } }],
      ['条目多一个字段：id', { a: { kind: 'toggle', value: true, id: 'b' } }],
      ['条目多一个字段：warn', { a: { kind: 'toggle', value: true, warn: 'x' } }],
      ['未知 kind', { a: { kind: 'slider', value: 1 } }],
      ['kind 是数字', { a: { kind: 7, value: true } }],
      ['kind 大小写不对', { a: { kind: 'Toggle', value: true } }],
      ['Phase 2a 不收 text', { wechat_digest: { kind: 'text', value: '摘要' } }],
      ['Phase 2a 不收 menu', { a: { kind: 'menu', value: 'x' } }],
      ['Phase 2a 不收 number', { a: { kind: 'number', value: 1 } }],
      ['Phase 2a 不收「没有值类型」的 —', { save_draft: { kind: '—', value: null } }],
      ['toggle 配字符串', { a: { kind: 'toggle', value: 'true' } }],
      ['toggle 配数字', { a: { kind: 'toggle', value: 1 } }],
      ['toggle 配 null', { a: { kind: 'toggle', value: null } }],
      ['select 配布尔', { a: { kind: 'select', value: true } }],
      ['select 配数字', { a: { kind: 'select', value: 3 } }],
      ['select 配数组', { a: { kind: 'select', value: ['甲'] } }],
      ['datetime 配数字', { a: { kind: 'datetime', value: 1760000000 } }],
      ['datetime 配对象', { a: { kind: 'datetime', value: { iso: '2026-11-20T20:00:00+08:00' } } }],
      ['datetime 配布尔', { a: { kind: 'datetime', value: true } }]
    ];
    for (const [name, raw] of bad) {
      let msg = '';
      try { PA.normalizeControls(raw); } catch (e) { msg = String(e && e.message); }
      H.checkTrue('normCtl 反例抛错：' + name, msg.length > 0);
      H.checkContains('normCtl 反例可读：' + name, msg, '控件');
    }
    // 错误信息要点名是哪个控件、哪个字段——「控件 a 的 kind 不合法」而不是
    // 「controls 格式错误」。用户要靠这句话知道去改哪儿。
    H.checkContains('normCtl: 错误点名控件 id',
      (() => { try { PA.normalizeControls({ 定时: { kind: 'slider', value: 1 } }); } catch (e) { return String(e.message); } })(),
      '控件 定时');
    H.checkContains('normCtl: safety 的拒绝说明了为什么',
      (() => { try { PA.normalizeControls({ a: { kind: 'toggle', value: true, safety: 'RISKY' } }); } catch (e) { return String(e.message); } })(),
      'safety');
    H.checkContains('normCtl: confirm 的拒绝说明了为什么',
      (() => { try { PA.normalizeControls({ a: { kind: 'toggle', value: true, confirm: true } }); } catch (e) { return String(e.message); } })(),
      'confirm');
    H.checkContains('normCtl: value 类型不符时报出期望与实收',
      (() => { try { PA.normalizeControls({ a: { kind: 'toggle', value: 'true' } }); } catch (e) { return String(e.message); } })(),
      'boolean');
  }

  // controlsOf / controlIds：供 SW、内容脚本与 CLI 预检用。
  {
    H.check('controlsOf: xhs 有 29 个', Object.keys(PA.controlsOf('xhs')).length, 29);
    H.check('controlsOf: 未知平台 → 空映射', JSON.stringify(PA.controlsOf('douyin')), '{}');
    H.check('controlsOf: null → 空映射', JSON.stringify(PA.controlsOf(null)), '{}');
    H.check('controlIds: x 的 10 个 id', PA.controlIds('x').join(','),
      'x.gif,x.poll,x.emoji,x.schedule,x.geo,x.disclosure,x.reply_scope,x.add_post,x.drafts,x.close');
    H.check('controlIds: 别名也认（小红书 → xhs）', PA.controlIds('小红书').length, 29);
    H.checkTrue('controlsOf: 返回的是冻结副本（调用方改不到表）',
      Object.isFrozen(PA.controlsOf('xhs')));
    H.check('controlsOf: 跨平台同名不同义的带前缀（schedule vs x.schedule）',
      [PA.controlIds('xhs').indexOf('schedule') >= 0, PA.controlIds('x').indexOf('schedule') >= 0,
      PA.controlIds('x').indexOf('x.schedule') >= 0],
      [true, false, true]);
  }

  // 产物槽：controls 非空才落（设计 §2.5）。旧内容脚本读到的槽与今天逐字节相同。
  {
    const noCtl = PA.slotForDraft({ html: '<p>x</p>', title: 't' }, {});
    H.check('slot controls: 不传时没有这个键', 'controls' in noCtl, false);
    H.check('slot controls: 显式传空对象也没有这个键',
      'controls' in PA.slotForDraft({ html: 'x' }, { controls: {} }), false);
    H.check('slot controls: undefined 也没有这个键',
      'controls' in PA.slotForDraft({ html: 'x' }, { controls: undefined }), false);
    H.check('slot controls: null 也没有这个键',
      'controls' in PA.slotForDraft({ html: 'x' }, { controls: null }), false);
    const withCtl = PA.slotForDraft({ html: 'x' }, {
      controls: { original: { kind: 'toggle', value: true } }
    });
    H.check('slot controls: 有时键在', 'controls' in withCtl, true);
    H.check('slot controls: 值原样（键已填进条目）', JSON.stringify(withCtl.controls),
      '{"original":{"id":"original","kind":"toggle","value":true}}');
    H.check('slot controls: 键序排在 plan 之后',
      Object.keys(withCtl).join(','),
      'platform,html,title,autoInject,draft,saveDraft,draftId,targetTabId,writtenAt,plan,controls');
    H.check('slot controls: 无控件时键序与今天逐字相同',
      Object.keys(noCtl).join(','),
      'platform,html,title,autoInject,draft,saveDraft,draftId,targetTabId,writtenAt,plan');
    let msg = '';
    try { PA.slotForDraft({ html: 'x' }, { controls: { a: { kind: 'slider', value: 1 } } }); }
    catch (e) { msg = String(e && e.message); }
    H.checkContains('slot controls: 形状错了照样抛错（不静默丢）', msg, '控件 a');
  }

  // ── 8. 跨文件锁定：与 service-worker.js 逐字一致 ──
  {
    const m = /const EDITOR_URL_BASE = '([^']*)';/.exec(SW_SRC);
    H.checkTrue('xfile: SW 里找得到 EDITOR_URL_BASE', !!m);
    H.check('xfile: 编辑器 URL 基底与 SW 逐字一致', PA.WECHAT_EDITOR_URL_BASE, m && m[1]);
    H.checkContains('xfile: SW 引用适配层的 NO_TOKEN_DETAIL（一份来源）', SW_SRC, 'detail: NO_TOKEN_DETAIL');
    H.checkContains('xfile: SW importScripts 平台适配层', SW_SRC, "importScripts('platform-adapters.js')");
    H.checkContains('xfile: SW 用 slotForDraft 写槽', SW_SRC, 'slotForDraft(payload,');
    H.checkContains('xfile: SW 用 routeForPlatform 判平台', SW_SRC, 'routeForPlatform(p.platform, {})');
    // 适配层不把规则引擎复制一份（复用 fill-rules）
    H.checkNotContains('xfile: 不复制 resolveFillPlan', ADAPTERS_SRC, 'function resolveFillPlan');
    H.checkNotContains('xfile: 不复制 htmlToPlainText', ADAPTERS_SRC, 'function htmlToPlainText');
    H.checkNotContains('xfile: 不复制 extractTags', ADAPTERS_SRC, 'function extractTags');
  }

  // ── 9. 源码层锁定：纯函数、无副作用 ──
  H.checkNotContains('src: 不碰 chrome', ADAPTERS_SRC, 'chrome.');
  H.checkNotContains('src: 不用 DOMParser', ADAPTERS_SRC, 'DOMParser');
  H.checkNotContains('src: 不碰 document', ADAPTERS_SRC, 'document.');
  H.checkNotContains('src: 不用 Math.random', ADAPTERS_SRC, 'Math.random');
  // 唯一允许的时钟读取是 slotForDraft 的 writtenAt 缺省值
  H.checkContains('src: writtenAt 缺省才读时钟', ADAPTERS_SRC, 'Date.now()');
  H.check('src: Date.now 只出现一次', ADAPTERS_SRC.split('Date.now()').length - 1, 1);

  H.summary();
})().catch(e => { console.error('THREW', e); process.exit(1); });
