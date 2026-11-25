// ──────────────────────────────────────────────────────
// Service Worker - Background script
// Handles: remote image downloads, MAIN world upload forwarding,
//          and the article-page -> editor import hand-off
// ──────────────────────────────────────────────────────

const FETCH_TIMEOUT = 15000;

// 版本标记：改了 service worker 的行为后，用它确认浏览器里跑的到底是哪一版。
// （Arc/Chrome 重载扩展后，旧 SW 进程有时还会活一会儿。）
const SW_BUILD = '0.6.0-editor-op';


chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.type === 'fetchImage') {
    fetchImage(msg.url).then(sendResponse);
    return true;
  }

  if (msg.type === 'uploadImage') {
    handleUploadImage(msg.payload, sender.tab?.id).then(sendResponse);
    return true;
  }

  // 官方编辑器 JSAPI 必须在 **MAIN world** 调用。
  //
  // 原因（2026-10-28 定位）：content script 跑在隔离世界，
  // 读不到页面主世界挂的 window.__MP_Editor_JSAPI__ ——
  // 于是 getEditorJsApi() 永远返回 null，injectViaJsApi() 永远 false，
  // 一路静默回退到 execCommand('insertHTML')。
  //
  // 而 execCommand 走的是 ProseMirror 的 schema 解析：schema 不认 <svg>，
  // 整棵 SVG 子树被丢弃（真机实测：注入前 svg 5 / foreignObject 17 /
  // animate 19，插入后全部归零）。仓库文档 DOM_ANALYSIS.md §四·一 记着
  // 官方 JSAPI 插入后「正文里文本 / SVG / 行内样式全部到位」——
  // 两条路径的行为完全不同。
  //
  // 所以这里在 MAIN world 执行插入，由 content script 发消息过来。
  if (msg.type === 'editorApiCall') {
    handleEditorApiCall(msg.apiName, msg.apiParam, sender.tab?.id).then(sendResponse);
    return true;
  }

  // 主世界编辑器操作（describe / read / write）。
  //
  // 为什么需要：content script 在隔离世界，读不到页面主世界挂的
  // window.__mpTitleEditor（Vue 组件实例）与它的 ProseMirror view ——
  // 而那正是唯一能**原样**把 HTML（含整棵 SVG 子树）写进正文的入口。
  if (msg.type === 'editorOp') {
    handleEditorOp(msg.op, msg.payload, sender.tab?.id).then(sendResponse);
    return true;
  }

  // 只探测 JSAPI 是否可用（诊断用，不改内容）。
  if (msg.type === 'editorApiProbe') {
    handleEditorApiProbe(sender.tab?.id).then(sendResponse);
    return true;
  }

  if (msg.type === 'openPopup') {
    chrome.action.openPopup?.()
      .catch(() => {});
    sendResponse({ opened: true });
  }

  // 交接层中转：popup 的快速注入（以及后续 native messaging 草稿）只负责发消息，
  // 标签页查询与「新开编辑器页」一律在这里做。原因：content script 没有 tabs
  // 权限，import 消息可能来自任意扩展页；service worker 的 API 最完整，是唯一
  // 可靠的落点。调用方因此不需要任何 tabs 权限即可工作。
  if (msg.type === 'mpImport') {
    const payload = msg.payload || {};
    // opts 从 **payload** 里取（不是第二个参数）：mpImport 只有一个调用方
    // 形态（payload 里带齐 html/title/autoInject/draft/plan），handleDraft
    // 那种「显式第二参」的调用方完全不受影响。
    handleImport(payload, normalizeImportOpts(payload)).then(sendResponse);
    return true;
  }

  // popup / 诊断问一句「宿主连上了吗、跑的是哪一版 SW」。
  // 同步回执：状态都是模块级变量，不需要等任何异步。
  if (msg.type === 'hostStatus') {
    sendResponse({ connected: hostConnected === true, build: SW_BUILD });
    return true;
  }

  // popup 的拖拽兜底入口（Task 8）：把拖入的稿件文件内容当 draft 路由。
  // 与宿主转来的 draft 走同一条 handleDraft——规则计划、图片归一、分槽开页
  // 全部复用，不另开一条路由（也就不会出现第二条开标签页的逻辑）。
  // 异常也要回执：popup 等着这个响应渲染提示，挂着比报错更糟。
  if (msg.type === 'importDraftFile') {
    handleDraft(msg.payload || {}).then(sendResponse, function (e) {
      sendResponse({ ok: false, reason: 'draft_failed', detail: 'draft 路由异常：' + (e && e.message) });
    });
    return true;
  }

  // 内容脚本回报注入结果（自动注入或用户点「一键填入」之后）。
  //
  // 为什么必须有这一段：宿主回 ack 只代表「稿件已受理并开页」，正文有没有真的
  // 进编辑器是**另一段**链路（图片上传 + 官方插入 API）。没有回报，Agent 与
  // 用户就只能靠「spool 文件被删了」猜——而那个判据是错的（ack 在开页时就发了）。
  if (msg.type === 'draftResult') {
    handleDraftResult(msg.payload || {}, sender).then(sendResponse);
    return true;
  }

  // 内容脚本回报「自动存草稿」的结果（正文注入**之后**才发生，与注入结果
  // 是两个独立结论）。
  //
  // 为什么不能并进 draftResult：draftResult 的语义是「正文进没进编辑器」，
  // 且它按 payload.id 写回执——自动存草稿这条链（网页按钮入口）根本没有
  // 稿件 id，并进去会让「存草稿没成功」被读成「正文没进去」，用户据此
  // 再导入一次，正文灌两遍。
  //
  // 为什么**不**转发给 native messaging 宿主：宿主 handle() 只认
  // ping/ack/result 三种帧，多一种帧它是静默忽略的——发了等于没发，
  // 还会让人误以为宿主已经知道。所以只落 storage：popup、调试面板、
  // 下一次排障都读得到，SW 重启也不丢。
  if (msg.type === 'saveDraftResult') {
    handleSaveDraftResult(msg.payload || {}, sender).then(sendResponse);
    return true;
  }

  // content script 问「我这个标签页的 id 是多少」。
  //
  // 为什么需要：storage.onChanged 是**广播**给所有标签页的，产物必须能被
  // 精确地送到**目标那个**编辑器页。content script 本身拿不到自己的 tabId
  // （manifest 里没有 tabId 权限），但发消息给 service worker 时，
  // sender.tab.id 就是它的标签页 id。
  if (msg.type === 'whoAmI') {
    sendResponse({ tabId: sender && sender.tab ? sender.tab.id : null, build: SW_BUILD });
    return true;
  }

  // 白名单条目的输入规范化（popup 的「外部网页调起」区添加按钮用）。
  //
  // 为什么规范化放在 SW 而不是 popup：popup 是扩展页面，拿不到 background 的
  // 模块作用域（那边是 importScripts 加载的脚本），在 popup 里再写一份
  // 「什么串算合法 origin」的判断，两份实现必然漂移——漂移的表现是
  // 「popup 说加进去了、SW 永远不命中」，用户看到白名单里躺着一条
  // 永远不生效的条目，还以为是插件的 bug。所以只在这留一份。
  //
  // 它**不**做授权判断（那是 isExternalOriginAllowed 的职责），只做输入卫生。
  if (msg.type === 'normalizeExternalOrigin') {
    let norm;
    try {
      norm = normalizeExternalOriginInput(msg.raw);
    } catch (e) {
      norm = { ok: false, detail: '规范化失败：' + (e && e.message) };
    }
    sendResponse(norm);
    return true;
  }
});

// ──────────────────────────────────────────────────────
// 第三方网页调起入口（externally_connectable → onMessageExternal）
//
// 背景：原有四个入口都服务不了「第三方网页工具」——spool 文件与 native
// messaging 宿主在本机，网页一键按钮（page/bridge.js）是扩展主动注入到
// 排版预览页的，popup 拖拽要用户手动操作。这里补第五个：任意网页可以直接
// 调起扩展，把一篇 v2 稿件投进发布页。
//
// ★ 安全边界在哪里 ★
//   manifest.json 的 `externally_connectable.matches` 写了 `*://*/*`，
//   **那不是安全边界**——它只决定「哪些网页的消息能到达 onMessageExternal」。
//   真正的闸门是下面这个**运行时白名单**（chrome.storage.local 的
//   `pubkitExternalOrigins`），**默认不存在 / 空数组 = 拒绝一切外部来源**。
//   后来者注意：看到 manifest 里那个 `*://*/*` 不要以为「已经放开」了，
//   它是投递的必要条件，不是授权。
//
// ★ 红线：只填不发 ★
//   这个入口**只投递稿件**，走与 native messaging `draft` 帧完全相同的路由
//   （平台判定 → 规则计划/正文组装 → 图片归一 → 分槽开页 → 自动填入正文），
//   发布永远由用户自己在发布页点。所以消息表里**故意**只有
//   `pubkit:deliver` 一种：没有 `pubkit:publish` / `pubkit:click` /
//   `pubkit:fill` 之类的能力，将来也不加。新增消息类型前先问自己一句：
//   「它能不能让任何一方（包括第三方网页）代替用户点发布？」能就不做。
// ──────────────────────────────────────────────────────

// 白名单的 storage 键。值 = string[]（精确 origin 或 `*.域名`）。
// **键不存在 / 空数组 / 不是数组，一律按「拒绝一切」处理**（默认拒绝）。
const EXTERNAL_ORIGINS_KEY = 'pubkitExternalOrigins';

// 唯一被接受的外部消息 type。别的 type 一律 bad_message——不是「忽略」，
// 是明确回一个机器可读的失败（静默丢消息会让接入方以为网络出了问题）。
const EXTERNAL_DELIVER_TYPE = 'pubkit:deliver';

// 单条消息的 payload 序列化上限（UTF-8 字节）。
//
// 8MB 的出处：chrome.storage.local 的总配额是 10MB，而一篇稿件的
// html + 图片路径清单实测在 85KB~2.3MB 之间（见 pruneStaleSlots 的注释），
// 留一倍余量给同批的其它键（token 缓存 / 台账 / 失败记录）。
// 超限**直接拒**，不静默截断——截断的后果是用户以为全文进发布页了，
// 平台只收到前一半，这种「看起来成功」的失败最难发现。
const EXTERNAL_MAX_PAYLOAD_BYTES = 8 * 1024 * 1024;

// 外部来源白名单匹配（**纯函数**：不碰 chrome、不碰 DOM、不读时钟，
// 所以单测可以直接拿它打——t_sw_import.js 就是这么做的）。
//
// 两种条目写法：
//   · 精确 origin：`https://tool.example.com`。scheme + host + port 全等，
//     端口缺省按 scheme 的默认端口归一（`https://x.com:443` = `https://x.com`）；
//   · 域名通配：`*.example.com`。**任意端口**、http 与 https 都算；
//     **不匹配裸域** `example.com` 本身——要放开裸域就再加一条精确 origin。
//
// 为什么必须**先按 host 拆段再比**：对整串做 indexOf / endsWith 会被这些绕过——
//     https://example.com.evil.com      （host 的尾段是 evil.com，不是 example.com）
//     https://evil.com/?x=example.com   （query 里的不算 origin）
//     https://evil.com#example.com      （fragment 里的不算 origin）
//     https://user@example.com.evil.com （userinfo 里的不算 host）
// 所以先用 new URL() 取 **hostname**（浏览器已剥掉 userinfo / port / path /
// query / fragment，并转成小写），再按 '.' 拆段做**整段**后缀比对。
// origin 本身解析不了一律拒绝。
//
// 白名单为空 / 不是数组 → 拒绝一切（默认拒绝，见文件头）。
function isExternalOriginAllowed(origin, list) {
  if (typeof origin !== 'string' || !origin) return false;
  if (!Array.isArray(list) || list.length === 0) return false;

  let u;
  try { u = new URL(origin); } catch (e) { return false; }
  const host = u.hostname;          // 已小写、无端口、无 userinfo、无路径
  if (!host) return false;
  const labels = host.split('.');

  for (let i = 0; i < list.length; i++) {
    const entry = (typeof list[i] === 'string') ? list[i].trim().toLowerCase() : '';
    if (!entry) continue;

    if (entry.indexOf('*.') === 0) {
      const suffix = entry.slice(2);
      const suffixLabels = suffix.split('.');
      // 通配后缀必须是「至少两段、每段都非空、只含域名允许字符」的域名：
      // `*.com` / `*.` / 带 scheme 或路径的一律不认——认了这类字符串等于把
      // 一大片站点拱手让人，而白名单是用户逐条加进来的，不该有这种形状。
      if (suffixLabels.length < 2) continue;
      if (suffixLabels.some(function (l) { return !l; })) continue;
      if (/[^a-z0-9.-]/.test(suffix)) continue;
      // 整段后缀匹配：host 必须比后缀多至少一段（否则就是裸域，见函数头）。
      if (labels.length <= suffixLabels.length) continue;
      let hit = true;
      for (let k = 0; k < suffixLabels.length; k++) {
        if (labels[labels.length - 1 - k] !== suffixLabels[suffixLabels.length - 1 - k]) {
          hit = false;
          break;
        }
      }
      if (hit) return true;
      continue;
    }

    // 精确 origin：整串必须是 scheme://host[:port]，
    // 不带 path / query / hash / userinfo（带了就不是 origin，是 URL）。
    let e;
    try { e = new URL(entry); } catch (err) { continue; }
    if (e.username || e.password) continue;
    if (e.pathname !== '/' || e.search || e.hash) continue;
    if (e.origin === 'null') continue;
    if (e.origin === u.origin) return true;
  }
  return false;
}

// 把用户输入的字符串规范化成一条白名单条目。
// 返回 {ok:true, entry} 或 {ok:false, detail}（detail 直接给用户看）。
//
// 两种合法形态，与 isExternalOriginAllowed 的两种条目逐字对应：
//   · 精确 origin：https://tool.example.com / http://localhost:8080
//   · 域名通配：  *.example.com
// 拒绝：空串、`javascript:` 等非 http(s) scheme、带路径/查询/锚点/用户名的串、
// 以及一切不是 origin 的串。
//
// **不在这里判断「像不像恶意」**——授权是运行时白名单
// （isExternalOriginAllowed）的职责。两边分工：这里管输入卫生，
// 那里管放不放行。
function normalizeExternalOriginInput(raw) {
  const s = (typeof raw === 'string') ? raw.trim() : '';
  if (!s) {
    return { ok: false, detail: '请输入一个 origin，例如 https://tool.example.com 或 *.example.com' };
  }
  const low = s.toLowerCase();

  if (low.indexOf('*.') === 0) {
    const suffix = low.slice(2);
    const labels = suffix.split('.');
    if (labels.length < 2 || labels.some(function (l) { return !l; })
        || /[^a-z0-9.-]/.test(suffix)) {
      return { ok: false, detail: '域名通配要写成 *.example.com 这样的形状' };
    }
    return { ok: true, entry: '*.' + suffix };
  }

  // 精确 origin：必须带 http(s)://，且不能带路径/查询/锚点/用户名。
  let u;
  try { u = new URL(s); } catch (e) {
    return { ok: false, detail: '这不是一个合法的 origin：要写成 https://tool.example.com（带 https://）' };
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    return { ok: false, detail: '只支持 http:// 与 https:// 的 origin' };
  }
  if (u.username || u.password) {
    return { ok: false, detail: 'origin 里不能带用户名' };
  }
  if (u.pathname !== '/' || u.search || u.hash) {
    return { ok: false, detail: 'origin 里不能带路径 / 查询 / 锚点，只要 scheme://域名[:端口]' };
  }
  if (!u.hostname) {
    return { ok: false, detail: 'origin 里没有域名' };
  }
  return { ok: true, entry: u.origin };
}

// 序列化后的 UTF-8 字节数。
//
// 不用 TextEncoder：那要先造出一个最大 8MB 的 Uint8Array 再量长度，超限时
// 纯属浪费；手数一遍只在超限边缘多花几毫秒（8MB 约 800 万次迭代）。
function utf8ByteLength(s) {
  const str = String(s == null ? '' : s);
  let n = 0;
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff) {
      // 代理对：成对算 4 字节；落单的高位代理按 3 字节算（畸形输入不猜）
      if (i + 1 < str.length) {
        const d = str.charCodeAt(i + 1);
        if (d >= 0xdc00 && d <= 0xdfff) { n += 4; i++; continue; }
      }
      n += 3;
    } else n += 3;
  }
  return n;
}

// payload 校验：只查**形状**（v2 必填字段的类型/取值、images 条目形态），
// 不查内容好坏——内容归规则引擎（fill-rules）与平台适配层。
// 绝对路径的判定复用 fill-rules 的 isRelativePath（SW 里 importScripts 同作用域），
// 不在这里写第二套「什么算绝对路径」——Windows 盘符 / UNC / file:// 三种形态
// 都是真机踩过坑才写全的（见 isRelativePath 的注释）。
function validateExternalPayload(payload) {
  const p = payload || {};
  const bad = function (detail) {
    return { ok: false, code: 'invalid_payload', detail: detail };
  };

  // version 固定 2：popup 拖拽兜底也只放行 version === 2 的 JSON
  // （其余按裸 HTML 包装），外部入口同一个口径。
  if (p.version !== 2) {
    return bad('payload.version 必须是数字 2（收到 ' + (typeof p.version) + '）');
  }
  // id 非空：路由去重、台账、回执全按它索引，空 id 会让「同一篇重复投递」
  // 的去重失效（用户看到的就是「打开很多发布页，内容没进去」）。
  if (typeof p.id !== 'string' || !p.id.trim()) {
    return bad('payload.id 必须是非空字符串');
  }
  // title 可以是空串（规则引擎会从正文推），但必须是字符串。
  if (typeof p.title !== 'string') {
    return bad('payload.title 必须是字符串（可以是空串，交由规则引擎推导）');
  }
  // html 必须是字符串；空串放过去，由 handleDraft 按 empty 拒绝
  // （文案与宿主路径逐字一致，见 externalCodeForReason）。
  if (typeof p.html !== 'string') {
    return bad('payload.html 必须是字符串');
  }
  if (p.images !== undefined && !Array.isArray(p.images)) {
    return bad('payload.images 必须是数组');
  }
  if (p.tags !== undefined && !Array.isArray(p.tags)) {
    return bad('payload.tags 必须是数组');
  }

  const images = Array.isArray(p.images) ? p.images : [];
  for (let i = 0; i < images.length; i++) {
    const img = images[i];
    if (!img || typeof img !== 'object' || Array.isArray(img)) {
      return bad('payload.images[' + i + '] 必须是 {path} 或 {url} 对象');
    }
    const hasUrl = (typeof img.url === 'string');
    const hasPath = (typeof img.path === 'string');
    if (!hasUrl && !hasPath) {
      return bad('payload.images[' + i + '] 缺少 path / url');
    }
    if (hasUrl && !isRemoteSrc(img.url)) {
      return bad('payload.images[' + i + '].url 必须是 http(s) 地址');
    }
    if (hasPath && (isRemoteSrc(img.path) || /^(data:|blob:)/i.test(img.path) || isRelativePath(img.path))) {
      return bad('payload.images[' + i + '].path 必须是本地绝对路径（/…、C:\\…、\\\\server\\share\\… 或 file://…）');
    }
  }
  return { ok: true };
}

// handleDraft 的失败 reason → 外部契约的 code。
//
// 规格的 code 表只列了六种，而 handleDraft 走到失败分支时给出的 reason
// 有两个不在表里：`no_token`（xhs / x 的适配层判定当前没有登录态）、
// `queue_failed`（开页或写产物槽失败）。它们**都不是 payload 的错**，
// 硬塞进 invalid_payload 会让接入方误判成「改 payload 就能好」，然后反复
// 重投同一篇稿子。所以表外 reason 原样透传当 code——它们本来就是机器可读的
// 稳定值（PUBKIT_PROTOCOL.md §九 的故障自解释表用的就是它们）。
// 规格内的六个 code 一个不改、逐字对应；将来新增的 reason 也会自动透传，
// 不会被悄悄吞成 internal_error。
//
// `empty`（html 是空串）按 invalid_payload：payload 的取值不对
// （没有可注入的内容），detail 用 SW 原句，用户看到的话不变。
function externalCodeForReason(reason) {
  if (reason === 'unsupported_platform') return 'unsupported_platform';
  if (reason === 'empty') return 'invalid_payload';
  return reason || 'internal_error';
}

// onMessageExternal 的主体：白名单 → 消息形状 → 大小 → 字段 → 路由。
//
// 响应契约（v1）：
//   成功 {ok:true, id, state}      state = 'queued' | 'duplicate'
//   失败 {ok:false, code, detail}  code ∈ origin_not_allowed / bad_message /
//         unsupported_platform / invalid_payload / payload_too_large /
//         internal_error（外加三个透传的 SW reason，见 externalCodeForReason）
//
// 顺序是**契约**：白名单必须第一个判，而且要在任何副作用之前——被拒的请求
// 不许在 storage 里留下任何东西（不开页、不建槽、不写失败台账、不动 badge）。
async function handleExternalMessage(msg, sender) {
  // ① 白名单闸门（默认拒绝）
  let list = [];
  try {
    const got = await chrome.storage.local.get(EXTERNAL_ORIGINS_KEY);
    list = (got && Array.isArray(got[EXTERNAL_ORIGINS_KEY])) ? got[EXTERNAL_ORIGINS_KEY] : [];
  } catch (e) {
    list = [];   // 读不到白名单 = 没有白名单 = 拒绝（不能因为读失败就放行）
  }
  const origin = (sender && typeof sender.origin === 'string') ? sender.origin : '';
  if (!isExternalOriginAllowed(origin, list)) {
    return {
      ok: false, code: 'origin_not_allowed',
      detail: '这个网页不在 PubKit 的外部调起白名单里。在扩展 popup 的「外部网页调起」'
        + '里添加 ' + (origin || '该来源') + ' 后再试。'
    };
  }

  // ② 消息形状：只认 pubkit:deliver 一种（红线，见文件头）
  if (!msg || typeof msg !== 'object' || Array.isArray(msg)) {
    return { ok: false, code: 'bad_message', detail: '消息必须是一个对象' };
  }
  if (msg.type !== EXTERNAL_DELIVER_TYPE) {
    return {
      ok: false, code: 'bad_message',
      detail: '只支持 type 为 ' + EXTERNAL_DELIVER_TYPE + ' 的消息（收到 '
        + (typeof msg.type) + '）'
    };
  }
  const payload = msg.payload;
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return {
      ok: false, code: 'bad_message',
      detail: EXTERNAL_DELIVER_TYPE + ' 需要带一个 payload 对象（v2 稿件全文）'
    };
  }

  // ③ 大小上限（序列化后按 UTF-8 字节算，不是字符数——中文一字三字节）
  let json;
  try {
    json = JSON.stringify(payload);
  } catch (e) {
    return {
      ok: false, code: 'invalid_payload',
      detail: 'payload 无法序列化成 JSON：' + (e && e.message)
    };
  }
  const bytes = utf8ByteLength(json);
  if (bytes > EXTERNAL_MAX_PAYLOAD_BYTES) {
    return {
      ok: false, code: 'payload_too_large',
      detail: 'payload 序列化后 ' + bytes + ' 字节，超过上限 '
        + EXTERNAL_MAX_PAYLOAD_BYTES + ' 字节（8MB）'
    };
  }

  // ④ 字段形状
  const checked = validateExternalPayload(payload);
  if (!checked.ok) return checked;

  // ⑤ 路由：与 native messaging 的 draft 帧**完全相同**的一条路
  //    （onHostMessage → handleDraft），不另开第二条路由。
  //
  //    autoInject：**不设外部专属默认值**，逐字沿用宿主路径的解释——
  //    缺省/非 false = 自动填入正文，显式 false = 'manual'（只画预览卡，
  //    等用户点「一键填入」）。两条路径的槽必须长得一样，否则同一条
  //    handleDraft 会因来源不同给出不同行为，而只有一条被真机验过。
  //
  //    targetBrowser：**一律剥掉**。定向浏览器是宿主（PUBKIT_BROWSER）与
  //    用户自己的决定，外部网页根本不知道用户装了几个浏览器、哪个开着；
  //    让网页指定会把「稿子投进一个没开的浏览器」这种谁也排查不了的故障
  //    引进来。SW 本来也不读这个字段，剥掉只是为了让「网页指定的浏览器」
  //    不可能从任何后门（plan / 产物槽 / 台账）绕进来。
  const draft = Object.assign({}, payload);
  delete draft.targetBrowser;

  try {
    const result = await handleDraft(draft);
    if (result && result.ok) {
      return {
        ok: true,
        id: draft.id,
        // state 取路由结果的 reason：queued = 已开页等填入，
        // duplicate = 这篇此前已经送过，没有重复开页。
        state: (result.reason === 'duplicate') ? 'duplicate' : 'queued'
      };
    }
    return {
      ok: false,
      code: externalCodeForReason(result && result.reason),
      detail: (result && result.detail) || '稿件路由失败'
    };
  } catch (e) {
    return { ok: false, code: 'internal_error', detail: '稿件路由异常：' + (e && e.message) };
  }
}

// 注册外部入口。
//
// 用 if 而不是裸 addListener：这个 API 在个别派生内核上可能缺席，缺了不能把
// 整个 SW 带崩（扩展其余功能与外部入口在不在无关）。return true 表示异步回执。
try {
  if (chrome.runtime && chrome.runtime.onMessageExternal
      && chrome.runtime.onMessageExternal.addListener) {
    chrome.runtime.onMessageExternal.addListener(function (msg, sender, sendResponse) {
      handleExternalMessage(msg, sender).then(sendResponse, function (e) {
        // 承诺「绝不让异常从监听里逃逸」：兜一个 internal_error 回执。
        // 不回的话调用方看到的是「消息端口关了」，排查不出所以然。
        sendResponse({
          ok: false, code: 'internal_error',
          detail: '外部调起处理异常：' + (e && e.message)
        });
      });
      return true;
    });
  }
} catch (e) {
  try { console.error('[pubkit-sw] onMessageExternal 注册失败：' + (e && e.message)); } catch (_) {}
}

// 编辑器页 URL 的模板。
//
// **必须带 token**：微信公众平台的编辑器 URL 形如
//   /cgi-bin/appmsg?t=media/appmsg_edit_v2&action=edit&isNew=1&type=77&token=xxx
// 少了 token，页面会跳到「请重新登录」——正文区永远不渲染，插件也就永远
// 等不到编辑器（真机实测：不带 token 的编辑器页 body 是「请重新登录」，
// ProseMirror 数量为 0）。
//
// token 从**任意已打开的 mp.weixin.qq.com 页面**的 URL 里取——后台主页、
// 草稿箱、素材库都带 `token=` 参数。
// 编辑器页 URL。
//
// **type 必须是 10**（不是 77）：真机实测 `type=77` 的新建文章页会报
// 「系统错误(200004)，请点击返回首页」——页面根本不渲染，编辑器正文区不存在，
// 插件于是永远等不到编辑器（表现就是「点了导入，编辑器开了但没反应」）。
// `type=10` 实测正常渲染（ProseMirror ×2、.rich_media_content ×1）。
const EDITOR_URL_BASE = 'https://mp.weixin.qq.com/cgi-bin/appmsg?t=media/appmsg_edit_v2&action=edit&isNew=1&type=10';

// 从标签页列表里提取微信后台的 token。
//
// 优先从**编辑器页**取（它带 type=10/77 等参数，与我们打开的目标一致），
// 其次任意 mp.weixin 页。token 失效时（用户换了账号、token 过期），
// 拿到的是一个用不了的 token —— 这时打开编辑器会跳登录页，
// 用户重新登录后 token 就变了，插件再取一次即可。
function extractToken(tabs) {
  if (!Array.isArray(tabs)) return '';
  const fromEditor = tabs.find(t => t && /appmsg_edit/.test(t.url || ''));
  const fromAny = tabs.find(t => t && /mp\.weixin\.qq\.com/.test(t.url || ''));
  const src = (fromEditor || fromAny);
  if (!src) return '';
  const m = (src.url || '').match(/[?&]token=([^&]+)/);
  return m ? decodeURIComponent(m[1]) : '';
}

// 产物在 storage 里的键。
//
// 带 targetTabId 分槽：每个目标页一个键，并发导入互不覆盖。
// targetTabId 拿不到时退回旧的全局键（向后兼容旧版 content script）。
const PENDING_SLOT_PREFIX = 'mp_injector_pending:';
function pendingKeyFor(targetTabId) {
  return targetTabId == null ? 'mp_injector_pending' : PENDING_SLOT_PREFIX + targetTabId;
}

// 这个键是不是一份待注入的产物槽？
//
// 两代格式都要认：全局单槽 `mp_injector_pending`（旧版 SW 写的）与分槽
// `mp_injector_pending:<tabId>`（当前做法）。
function isPendingSlotKey(key) {
  return key === 'mp_injector_pending' || key.indexOf(PENDING_SLOT_PREFIX) === 0;
}

// ── 稿件 id 台账（去重 + 注入结果）──────────────────────────
//
// 为什么需要：宿主是「至少一次」语义——路由失败不回 ack，spool 文件留在盘上，
// 宿主进程重启（浏览器重启）后补发同一篇稿件。没有台账的话，重投一次就
// **再开一个编辑器页**，用户看到的正是「打开很多公众号页面，但内容没进去」。
//
// 状态：routed（已开页，等注入）/ injected（正文已进编辑器）/ failed（注入失败）。
const SEEN_KEY = 'mp_injector_seen';
const SEEN_MAX = 60;
const SEEN_TTL_MS = 6 * 60 * 60 * 1000;
// routed 的保鲜期：超过这个时间还没有注入结果，视为上次那页已经废了，
// 允许重投再开一页（否则用户永远拿不到这篇稿）。
const ROUTED_TTL_MS = 10 * 60 * 1000;
// 产物槽的存活上限。草稿槽在注入完成（或用户点「一键填入」）之前一直留在
// storage 里——缺省自动注入，只有 payload 显式 autoInject:false（槽里落
// 'manual'）时才等用户手动点；一篇 85KB~2.3MB（内联了 base64 图的更胖），
// 攒几篇就把 chrome.storage.local 的 10MB 配额撑爆——撑爆之后每次 push 都在
// 写槽时 quota exceeded，页面开了、内容进不去（真机 2026-11-08 就是这么坏的）。
const SLOT_TTL_MS = 30 * 60 * 1000;

// 读稿件台账。
async function seenAll() {
  try {
    const all = await chrome.storage.local.get(SEEN_KEY);
    const seen = all && all[SEEN_KEY];
    return (seen && typeof seen === 'object') ? seen : {};
  } catch (e) { return {}; }
}

// 记一条稿件台账（合并写入，顺带裁掉最旧的）。
async function noteSeen(id, patch) {
  if (!id) return null;
  try {
    const seen = await seenAll();
    const prev = seen[id] || {};
    seen[id] = Object.assign({}, prev, patch || {}, { at: Date.now() });
    // 台账自己也在 storage 里，不能变成新的配额压力：只留最近的若干条。
    const ids = Object.keys(seen);
    if (ids.length > SEEN_MAX) {
      ids.sort(function (a, b) { return (seen[a].at || 0) - (seen[b].at || 0); });
      for (let i = 0; i < ids.length - SEEN_MAX; i++) delete seen[ids[i]];
    }
    await chrome.storage.local.set({ [SEEN_KEY]: seen });
    return seen[id];
  } catch (e) { return null; }
}

// 这篇稿件此前处理到哪一步了？返回台账记录或 null（没处理过 / 记录已过期）。
//
// failed 也会返回：注入失败允许重投（重投会再开一页，用户能拿到内容）。
async function seenOf(id) {
  if (!id) return null;
  const seen = await seenAll();
  const rec = seen[id];
  if (!rec) return null;
  const age = Date.now() - (rec.at || 0);
  if (rec.state === 'injected' && age > SEEN_TTL_MS) return null;
  if (rec.state === 'routed' && age > ROUTED_TTL_MS) return null;
  return rec;
}

// 这个标签页还活着吗？判不了就当活着（宁可多开一页，也不要吞掉用户的稿）。
async function tabAlive(tabId) {
  if (tabId == null) return false;
  try {
    if (!chrome.tabs || !chrome.tabs.get) return true;
    const tab = await chrome.tabs.get(tabId);
    return !!tab;
  } catch (e) { return false; }
}

// 清理过期/已死的产物槽（配额保卫战）。
//
// 只清两类：① 写入时间超过 SLOT_TTL_MS 的（用户早就不打算填了）；
// ② 目标标签页已经关掉的（没人会消费它）。正在注入中的槽不动。
async function pruneStaleSlots() {
  try {
    if (!chrome.storage || !chrome.storage.local || !chrome.storage.local.get) return [];
    const all = await chrome.storage.local.get(null);
    const now = Date.now();
    const drop = [];
    const keys = Object.keys(all || {});
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i];
      if (!isPendingSlotKey(key)) continue;
      const v = all[key];
      const writtenAt = (v && v.writtenAt) || 0;
      if (writtenAt && now - writtenAt > SLOT_TTL_MS) { drop.push(key); continue; }
      const tid = v && v.targetTabId;
      if (tid != null) {
        if (!await tabAlive(tid)) drop.push(key);
      }
    }
    if (drop.length && chrome.storage.local.remove) await chrome.storage.local.remove(drop);
    return drop;
  } catch (e) { return []; }
}

// 关掉一个刚开出来、却没派上用场的标签页。
//
// 为什么要专门关：handleImport 是「先 tabs.create 拿到 tabId、再写产物槽」。
// 写槽失败（例如配额爆）时页已经开出来了，不关掉就留下一个**空白**的公众号页——
// 用户看到的正是「打开了一堆公众号页面，里面什么都没有」。
function closeTabQuietly(tabId) {
  if (tabId == null) return;
  try {
    if (chrome.tabs && chrome.tabs.remove) {
      const p = chrome.tabs.remove(tabId);
      if (p && p.catch) p.catch(function () {});
    }
  } catch (e) {}
}

// ── token 缓存（2026-11-08 修 no_token）──
//
// 真机/用户反馈：**把公众号后台的标签页都关掉之后**再导入，就会报
// `no_token`——因为 token 只从「已经打开的标签页 URL」里取，一个都没开就取不到。
// 而用户的正常操作顺序恰恰是：先关掉旧编辑器页（避免旧脚本干扰），再导入。
//
// 修法：每次从标签页里取到 token 就**缓存到 storage**；下次取不到时回退到缓存。
// token 是会话级的，只要后台没重新登录就仍然有效；失效时编辑器会跳登录页，
// 用户登一次，插件下次就能取到新 token 覆盖缓存。
const TOKEN_CACHE_KEY = 'mp_injector_token';

function rememberToken(token) {
  try {
    const p = chrome.storage && chrome.storage.local
      ? chrome.storage.local.set({ [TOKEN_CACHE_KEY]: token }) : null;
    if (p && p.catch) p.catch(function () {});
  } catch (e) {}
}

async function cachedToken() {
  try {
    if (!chrome.storage || !chrome.storage.local) return '';
    const o = await chrome.storage.local.get(TOKEN_CACHE_KEY);
    return (o && o[TOKEN_CACHE_KEY]) || '';
  } catch (e) { return ''; }
}

// 拼出可用的编辑器 URL。优先用标签页里现取的 token，取不到回退缓存。
async function buildEditorUrl(tabs) {
  let token = extractToken(tabs);
  if (token) rememberToken(token);
  else token = await cachedToken();
  return token ? EDITOR_URL_BASE + '&token=' + encodeURIComponent(token) + '&lang=zh_CN'
               : EDITOR_URL_BASE;
}

// 把 mpImport 的 **payload** 归一成 handleImport 的 opts。
//
// 为什么抽成纯函数：mpImport 的调用方（plugin/page/bridge.js 的网页自动按钮入口）
// 把所有开关都塞在 payload 里，而 handleImport 的 opts 是增量参数（native messaging
// 的 draft 路由用）。中间夹一层纯归一有两个好处：
//   ① SW 侧的透传逻辑可以在 node 里直接单测（handleImport 要 tabs/storage，
//      而 normalizeImportOpts 只需要一个普通对象）；
//   ② 「缺省值与旧行为逐字一致」这条契约有明确落点——只有 saveDraft === true
//      时才写进槽，其它任何值（undefined / false / 'true'）都不写。
//
// 三态缺省（与 handleImport 内部对 autoInject 的解释对齐）：
//   · autoInject 三态缺省/true → true，false → false，'manual' → 'manual'；
//   · draft / saveDraft 缺省 → false，只有 === true 才置 true；
//   · draftId / plan 原样带（没有就不带，不污染槽）。
function normalizeImportOpts(payload) {
  const p = payload || {};
  const opts = {
    autoInject: p.autoInject === 'manual' ? 'manual' : (p.autoInject !== false),
    draft: p.draft === true,
    saveDraft: p.saveDraft === true
  };
  if (p.draftId != null) opts.draftId = p.draftId;
  if (p.plan != null) opts.plan = p.plan;
  return opts;
}

// 导入：**总是新开一个编辑器标签页**，把内容注入进去。
//
// 为什么不用已有的编辑器页：
//
//   ① 用户的要求——不动他正在用的编辑器，新建一个标签页装这篇新文章。
//      复用已有页会把新内容追加到他正在编辑的文章里，或者顶掉他的草稿。
//
//   ② 顺带解决了一个真 bug：`chrome.storage.onChanged` 是**广播**给所有标签页的。
//      产物用全局单键 `mp_injector_pending` 投递时，页面上每一个编辑器页都会
//      收到变更、同时尝试消费——谁先 remove 键谁拿到内容，其余的拿不到。
//      于是新开的编辑器页里什么都没有，内容却进了某个旧页（用户看不到）。
//      每次新开一页 + 产物带 targetTabId，就只有目标页会消费。
//
// 返回 {ok, reason, detail}，popup 依此渲染提示（后续 native messaging 草稿同款）。
//
// opts 是增量入口（native messaging 草稿路由用）：{autoInject, draft, plan, saveDraft}。
//   · autoInject 三态：缺省/true = 自动注入正文（native 稿件默认）；
//     false / 'manual' = 只画预览卡、不自动注入正文，用户看过之后再
//     「一键填入」（payload 显式 autoInject:false 由 handleDraft 落成 'manual'）；
//   · draft=true：storage 槽打上草稿标记，content script 据此区分「快速导入」
//     与「草稿队列」，badge 也只数草稿槽；
//   · plan：fill-rules 的填充计划（封面/标签/图片计数/notes）。draft 路由透传它，
//     content 侧的预览卡靠这些字段渲染——槽里只有 {html,title,autoInject,
//     draft,targetTabId} 时预览卡只能降级成「预览信息不可用」；
//   · saveDraft=true：正文注入成功后，替用户点一下编辑器页的「保存为草稿」。
//     **只有**网页自动按钮入口（bridge.js 的 onImport）会带它，它发的
//     payload 里 saveDraft:true 是写死的，经 normalizeImportOpts 落到这里。
//     它是**尽力而为**：content 侧找不到按钮/点不动时只回报一句
//     「正文已填入，自动存草稿未完成」，**绝不**把注入判失败（详见
//     content.js 的 maybeSaveDraft）。
// 不传 opts 时三个缺省值与 0.2.1 行为完全一致——popup 快速注入等旧调用方零感知。
async function handleImport(payload, opts) {
  const o = opts || {};
  // opts 的归一（autoInject 三态 / draft / saveDraft / plan / draftId）现在由
  // platform-adapters.js 的 slotForDraft 在写槽时一次做完——本函数不再各自算一份，
  // 两份算法漂移的后果是「popup 导入与 native 稿件的槽长得不一样」。
  // 三态与显式开关的完整语义见上面 opts 那段注释。
  //
  // 正文为空直接拒：没有可注入的内容，开页也只是给用户一个空编辑器。
  const html = payload.html;
  if (!html) return { ok: false, reason: 'empty', detail: 'payload.html 为空，没有可注入的内容' };

  let tabs = [];
  try {
    tabs = await chrome.tabs.query({ url: 'https://mp.weixin.qq.com/*' });
  } catch (e) {
    return { ok: false, reason: 'query_failed', detail: '查询编辑器标签页失败：' + (e && e.message) };
  }

  // 打开一个**新的**编辑器标签页。
  //
  // 打开的 URL 必须带 token，否则页面跳「请重新登录」，正文区不渲染，
  // 插件就永远等不到编辑器 —— 表现为「点了导入，编辑器打开了，但什么都没有」。
  const url = await buildEditorUrl(tabs);
  const gotToken = /[?&]token=/.test(url);

  // 拿不到 token 时**不开编辑器**。
  //
  // 没有 token 的编辑器页会被微信判成未登录，跳「请重新登录」，正文区永远
  // 不渲染——开了也只是让用户看到一个登录页，还以为插件坏了。
  //
  // 而 token 只能从**已打开的** mp 页面取（后台主页、草稿箱都带 token）。
  // 一个都没有，说明用户浏览器里没开着公众号后台：先让他登录、或者让他
  // 先打开一次后台，再回来导入。
  if (!gotToken) {
    return {
      ok: false, reason: 'no_token',
      // 文案在 platform-adapters.js（NO_TOKEN_DETAIL）：一份来源，这里与
      // routeForPlatform 的 wechat 分支共用，字符串逐字未变。
      detail: NO_TOKEN_DETAIL
    };
  }

  let newTab = null;
  try {
    newTab = await chrome.tabs.create({ url });
    const targetTabId = newTab && newTab.id;

    // **先开标签页、拿到 tabId，再写 pending**。
    //
    // 为什么顺序重要：`chrome.storage.onChanged` 是**广播**给所有标签页的。
    // 如果先写 pending 再开标签页，页面上**其它**已打开的编辑器标签页会同时
    // 收到变更、同时尝试消费——谁先 remove 键谁拿到内容，其余的拿不到。
    // 于是新开的那个编辑器页什么都没有，而内容可能进了旧页（用户看不到）。
    //
    // 带上 targetTabId 之后，只有指定的那个标签页会消费这个 pending。
    //
    // 键也**按 targetTabId 分槽**（不是全局单键）：全局单键时两次并发导入
    // 会互相覆盖，一篇的内容被另一篇顶掉（实测：两篇都导入时，A 的页面正文
    // 是空的，内容全跑到了 B 的页上）。
    const slotKey = pendingKeyFor(targetTabId);

    // 写槽之前先清一遍过期/已死的槽。一篇草稿 85KB~2.3MB，攒几篇就把
    // chrome.storage.local 的 10MB 配额撑爆；撑爆后每次 push 都在写槽时
    // quota exceeded（真机 2026-11-08 连续四次 queue_failed 就是这个）。
    await pruneStaleSlots();

    // 槽的形状统一由 platform-adapters.js 的 slotForDraft 给（唯一一份），
    // 与这次改动之前**逐字一致、只多一个 platform 字段**（xhs/x 的内容脚本靠它
    // 识别；读取侧把缺省当 wechat，兼容旧槽）。开页顺序（先 create 再 set）、
    // 分槽键、过期清理、失败关页都还是上面那几步，一个没动。
    //
    // saveDraft / draftId / plan 的语义注释见 handleImport 顶部 opts 说明：
    //   · saveDraft 与 html/title/autoInject/draft/plan 生命周期完全一致——槽被
    //     目标页消费掉（remove）就一起消失；「一次只点一下」的幂等不靠这个字段，
    //     靠 content 侧的 slotClaimed 记忆；
    //   · draftId 是稿件自身的 id，内容脚本注入完用它回报结果；
    //   · plan 是 fill-rules 的填充计划，预览卡靠它渲染封面/标签/计数/notes。
    await chrome.storage.local.set({
      [slotKey]: slotForDraft(payload, Object.assign({}, o, { targetTabId: targetTabId }))
    });

    return {
      ok: true, reason: 'queued', tabId: targetTabId,
      detail: '已打开新的编辑器标签页，内容会自动注入。'
    };
  } catch (e) {
    // 写槽失败 → 把刚开的页关掉。留着就是一个**空白**的公众号页，
    // 用户看到的就是「开了一堆公众号页面，但里面什么都没有」。
    closeTabQuietly(newTab && newTab.id);
    return {
      ok: false, reason: 'queue_failed',
      detail: '无法打开编辑器或写入排队数据：' + (e && e.message)
    };
  }
}

// ── 原生宿主（native messaging）端口管理 ─────────────────────
//
// 架构（设计文档 §5.1）：SW 常持端口，宿主由 Chrome 在 connectNative 时按需拉起，
// 寿命绑定浏览器会话——退出浏览器即回收，不构成常驻服务。端口归 SW 不归 content
// script：content script 没有 nativeMessaging 权限，也不该每个页面各连一个宿主。
//
// MV3 的 service worker 会被空闲回收，所以三层兜底：
//   ① 启动时连（本文件末尾的启动块）；
//   ② onDisconnect → 退避重连（1s→2s→4s→…→30s 封顶，setTimeout 链，不叠多个）；
//   ③ chrome.alarms 半分钟周期保活——SW 被回收后重启时 alarm 仍在，触发时确保
//      端口在（断了此时重连，顺带让宿主把 spool 积压补发上来）。
//
// **宿主没注册 / connectNative 不可用时 SW 不能崩**（Review Focus 1）：失败在
// 不同浏览器里有时同步抛错、有时只置 chrome.runtime.lastError，两条路都兜住。
// 扩展其余功能（popup 快速注入等）与宿主在不在无关，不能连带挂掉。
const HOST_NAME = 'com.pubkit.agent';
const HOST_BACKOFF_START_MS = 1000;
const HOST_BACKOFF_MAX_MS = 30000;
const HOST_KEEPALIVE_ALARM = 'mp-host-keepalive';

// draft 路由失败时写进 storage 的记录键（只保留最后一次）。
// popup / 侧边栏读它告诉用户「刚才哪篇为什么没进去」；badge 也优先显示它。
const FAILED_KEY = 'mp_injector_failed';

let hostPort = null;
let hostConnected = false;
let hostBackoffMs = HOST_BACKOFF_START_MS;
let hostReconnectTimer = null;

// 往宿主发一帧。端口已断时静默丢——下一轮退避重连会补（host 那侧重发）。
function sendHostMessage(msg) {
  if (!hostPort) return;
  try {
    hostPort.postMessage(msg);
  } catch (e) {
    // 端口半死：交给 onDisconnect 收尾，这里不自己重连（避免双轨重连）。
  }
}

// 连上宿主后自报扩展 ID（2026-11-15）。
//
// 宿主把它覆盖写到 ~/.pubkit/extension-id（明文，最近一次）与
// ~/.pubkit/extension-ids/<browser>.json（按浏览器分文件），本地软件 / Agent
// 读文件即可，不用让用户去 chrome://extensions 抄 32 位 ID。
//
// 走的是已有的 ping 帧，不新增帧类型：老宿主对 ping 本来就回 pong，多余字段
// 会被忽略；老扩展从不发这帧，新宿主也照常工作。chrome.runtime.id 在个别
// 测试桩 / 派生内核里可能缺席——缺席就不发，绝不能让连宿主失败。
function announceHostIdentity(port) {
  let id = '';
  try { id = (chrome.runtime && chrome.runtime.id) || ''; } catch (e) {}
  if (typeof id !== 'string' || !id) return;
  try {
    port.postMessage({ type: 'ping', extensionId: id, build: SW_BUILD });
  } catch (e) {
    // 端口半死：交给 onDisconnect，不影响后续流程。
  }
}

// 确保宿主端口在。返回 Port 或 null（不抛出）。
function ensureHostPort() {
  if (hostPort) return hostPort;
  try {
    const port = chrome.runtime.connectNative(HOST_NAME);
    // 某些路径（宿主未注册、Chrome for Testing 禁用 native messaging）不抛错，
    // 只置 lastError 并返回一个马上断开的端口。必须先判它再接线——往死端口上
    // 挂监听、还报告 connected=true 的话，draft 会静静流向黑洞。
    if (chrome.runtime.lastError) {
      hostConnected = false;
      scheduleHostReconnect();
      return null;
    }
    port.onMessage.addListener(onHostMessage);
    port.onDisconnect.addListener(onHostDisconnect);
    hostPort = port;
    hostConnected = true;
    hostBackoffMs = HOST_BACKOFF_START_MS;   // 连上了就重置退避
    // 每次**新连接**上报一次扩展 ID（端口复用时不重复发）。宿主据此写
    // ~/.pubkit/extension-id；老扩展不发这一帧时宿主行为不变。
    announceHostIdentity(port);
    return port;
  } catch (e) {
    hostConnected = false;
    hostPort = null;
    scheduleHostReconnect();
    return null;
  }
}

function onHostDisconnect() {
  hostPort = null;
  hostConnected = false;
  scheduleHostReconnect();
}

// 退避重连计划。链式：触发时先取消自己的 pending 标记再连，连上由
// ensureHostPort 重置退避。已有 pending 时不叠第二个——否则每次失败都多一个
// 定时器，重连频率随失败次数指数上涨。
function scheduleHostReconnect() {
  if (hostReconnectTimer) return;
  hostReconnectTimer = setTimeout(function () {
    hostReconnectTimer = null;
    ensureHostPort();
  }, hostBackoffMs);
  hostBackoffMs = Math.min(hostBackoffMs * 2, HOST_BACKOFF_MAX_MS);
}

// 宿主 → SW 的帧处理（Task 4 协议：宿主写 draft/pong，读 ack/ping）。
async function onHostMessage(msg) {
  if (!msg || typeof msg !== 'object') return;
  if (msg.type === 'ping') {
    sendHostMessage({ type: 'pong', version: SW_BUILD });
    return;
  }
  if (msg.type === 'draft') {
    const payload = msg.payload || {};
    let result;
    try {
      result = await handleDraft(payload);
    } catch (e) {
      // 规则引擎缺失之类的意外：按普通失败处理（不回 ack，宿主重发），
      // 不让异常从端口监听里逃逸成未捕获 rejection（Review Focus 1）。
      result = { ok: false, reason: 'draft_failed', detail: 'draft 路由异常：' + (e && e.message) };
    }
    // ack 语义（设计文档 §5.1 第 3 步）：**只有路由成功才 ack**。失败
    // （no_token 等）不回——spool 文件留在盘上，宿主进程重启（浏览器重启）后
    // 补发，这是至少一次语义；填入成功与否是插件内侧边栏状态，不回写文件。
    if (result && result.ok) sendHostMessage({ type: 'ack', id: payload.id });
    return result;
  }
}

// draft 路由：平台判定 → 各平台的填充计划/正文组装 → 开发布页 → 分槽写 storage。
//
// 微信链路复用 handleImport 而不是另写一条开页逻辑：「新开带 token 的编辑器页 →
// 先 create 再 set 分槽」这套坑（广播抢内容、targetTabId、type=10）全部踩过并
// 锁在 t_sw_import.js 里，draft 只是多了一个来源，开页行为必须与 popup 导入
// 完全一致——否则两条路径会在真机上给出不同结果，而只有一条被测过。
//
// xhs/x 链路（2026-11 多平台）**不**走 handleImport：那里的 URL 只能来自
// buildEditorUrl（要 token、拿不到就不开页），是微信专属门。平台分支自己开页，
// 但分槽键、清理顺序、失败关页、槽形状（slotForDraft）与微信完全同一套，
// 两条路径的差异只有「URL 从哪来」。
//
// 平台分支（2026-11 多平台）：平台判定统一走 platform-adapters.js（唯一平台契约），
// 别名归一、URL、上限都在那里算，SW 不维护第二份平台清单。
async function handleDraft(payload) {
  const p = payload || {};

  // 路由决策：这个平台能不能送、送到哪个 URL。
  //
  // wechat 的 no_token 在这里**不终判**：token 只能从「已打开的 mp 标签页」现取
  // （取不到再回退 storage 缓存），那一步仍在 handleImport 里——微信链路逐字保持
  // （token 提取 / 新开标签页 / 分槽 / 重试 / 排队 / saveDraft 一个都没动）。
  // 所以 route.ok=false 且 reason==='no_token' 时继续往下走，由 handleImport 用
  // 同一句文案拒绝。
  //
  // 分支顺序也必须保持「平台 → 空稿件 → 各平台链路」：空稿件且无 token 时报的
  // 仍是 empty（旧行为），不会提前变成 no_token。
  //
  // 这里**不传正文**：此刻 composed 还不存在（它在下面的平台分支里才算），而
  // 空稿件要先报 empty。xhs/x 分支会用正文再取一次 URL（见 pageRoute）——
  // X 那条必须带正文走 Web Intent，其余平台两次结果逐字相同。
  const route = routeForPlatform(p.platform, {});
  const platform = route.platform;
  const routable = route.ok || (platform === 'wechat' && route.reason === 'no_token');

  let result;
  if (!routable) {
    // 未知平台：明确拒绝——不开标签页、不建 draft 槽（spool 文件因未 ack 留在宿主侧，
    // 链路接入后自然补发），但**走统一失败分支**：写 mp_injector_failed + badge '!'，
    // 让用户在扩展侧看得见（popup 显示 reason）。静默是更差的失败——这是 fix round
    // 对早前「不写 storage」裁决的修正：那句的本意是「不建 draft 槽」，
    // 不是「无失败台账」。reason 保持 'unsupported_platform' 不变（旧测试/台账认它）。
    result = { ok: false, reason: route.reason, detail: route.detail };
  } else if (!p.html) {
    result = { ok: false, reason: 'empty', detail: '稿件没有正文内容' };
  } else if (platform !== 'wechat') {
    // ── xhs / x：真实路由 ──
    //
    // URL 由适配层给，**不要求 token**：这两个平台的登录态由内容脚本检测
    // （发布页自己会跳登录页），SW 不猜、也不为此拦在开页之前。
    // 去重 / 分槽 / 排队 / 失败关页与微信分支同一套语义（台账 seenOf 也共用）。
    const prev = await seenOf(p.id);
    // routed（已开页等填入）只有在那页还活着时才跳过；页被关掉了就允许重投。
    const dup = prev && (prev.state === 'injected'
      || (prev.state === 'routed' && await tabAlive(prev.tabId)));
    if (dup) {
      result = {
        ok: true, reason: 'duplicate',
        detail: '这篇稿件此前已经送进' + route.label + '发布页（'
          + (prev.state === 'injected' ? '正文已填入' : '已开页等填入')
          + '），不重复开页。'
      };
    } else {
      // 标题/正文按平台组装：composeText 复用 fill-rules 的标题推导与正文纯文本
      // 剥取，不在这里写第二套规则。**超限绝不静默截断**——overLimit 只上报，
      // 转成 notes 让预览卡提示用户手改；静默截断的后果是用户以为全文发出去了，
      // 平台只收到前 N 字，这种「看起来成功」的失败最难发现。
      const composed = composeText(platform, p);
      // 封面 / 图片 / 标签推导仍走 fill-rules 的 resolveFillPlan（预览卡靠它渲染）。
      // 平台值传**归一后的 id**：别名（'rednote' 等）要让规则引擎也认。
      const plan = resolveFillPlan(Object.assign({}, p, { platform: platform }));
      const notes = Array.isArray(plan.notes) ? plan.notes.slice() : [];
      if (composed.overLimit) {
        notes.push('正文超出' + route.label + '上限：当前 ' + composed.charCount
          + ' 字 / 上限 ' + composed.limit + ' 字（未自动截断，请手动精简）');
      }
      if (composed.titleOverLimit) {
        notes.push('标题超出' + route.label + '上限：当前 ' + composed.titleCharCount
          + ' 字 / 上限 ' + composed.titleLimit + ' 字（未自动截断，请手动精简）');
      }
      // plan.html / plan.text 不进槽：槽里的 html 已经是按平台组装好的版本
      // （plainText 平台是剥好的纯文本），两份正文一起进槽会把大稿件的
      // chrome.storage 占用翻倍（与微信分支同理由）。
      const slotPlan = Object.assign({}, plan, { notes: notes });
      delete slotPlan.html;
      delete slotPlan.text;

      // native 来的稿件 = 用户明确按了「把这篇发进去」→ **自动填入正文**。
      // 显式关掉自动填入的写法：payload.autoInject === false → 'manual'。
      // 提出来算一次：下面开页 URL 与写槽要用同一个值（两者不一致会出现
      // 「URL 带了正文、槽却说手动」这种自相矛盾的状态）。
      const autoInjectMode = p.autoInject === false ? 'manual' : true;
      // 发布页 URL 再取一次：X 要把正文拼进 URL（官方 Web Intent，让 X 自己的代码
      // 预填发布框），其余平台与 route.url 逐字相同。
      //
      // 为什么 X 非得走 intent（2026-11-15 真机返工，详见 docs/X_DOM_ANALYSIS.md
      // §四「2026-11-15 更正」）：程序化写入 DraftJS 的每一条路都是坏的——DOM 读回
      // 正确，而 X 点发布时用的是另一份内部状态（用 X 自己的字数环当判据才看得出来）。
      // Web Intent 是唯一在真机上验证可用的预填路径。
      //
      // 手动模式（autoInject=false → 'manual'）**不带正文**：那一档的语义是「只画
      // 预览卡、等用户点一键填入」，正文进 URL 会让用户还没点就看到发布框里有字。
      // 代价是那一档在 X 上只能由用户自己粘贴（内容脚本不再硬写编辑器），面板会把
      // 这句话说清楚（content-x.js 的 needsManual 分支）。
      const pageRoute = routeForPlatform(platform, {
        text: composed.text,
        tags: plan.tags,
        autoInject: autoInjectMode
      });

      let newTab = null;
      try {
        newTab = await chrome.tabs.create({ url: pageRoute.url });
        const targetTabId = newTab && newTab.id;
        // 先开页拿到 tabId，再清过期槽、写分槽——与微信分支同一顺序
        // （storage.onChanged 是广播，晚一步写会让别的页抢走内容）。
        await pruneStaleSlots();
        await chrome.storage.local.set({
          [pendingKeyFor(targetTabId)]: slotForDraft(
            { platform: platform, html: composed.text, title: composed.title },
            {
              // 与上面 pageRoute 用的是同一个 autoInjectMode：URL 带不带正文、
              // 槽要不要自动填，必须同一个决定。
              autoInject: autoInjectMode,
              draft: true,
              plan: slotPlan,
              draftId: p.id || null,
              targetTabId: targetTabId
            }
          )
        });
        result = {
          ok: true, reason: 'queued', tabId: targetTabId,
          detail: '已打开新的' + route.label + '发布页，内容会自动填入。'
        };
      } catch (e) {
        // 写槽失败 → 把刚开的页关掉。留着就是一个空白的发布页，用户看到的就是
        // 「开了一堆页面，但里面什么都没有」（与微信分支同一处理）。
        closeTabQuietly(newTab && newTab.id);
        result = {
          ok: false, reason: 'queue_failed',
          detail: '无法打开发布页或写入排队数据：' + (e && e.message)
        };
      }
      if (result && result.ok) {
        await noteSeen(p.id, {
          state: 'routed',
          tabId: result.tabId == null ? null : result.tabId
        });
      }
      // 规则引擎的提示随结果回传：popup / 宿主都能看到「哪张图没进去」。
      if (result && typeof result === 'object') result.notes = notes;
    }
  } else {
    // 去重：同一篇稿件被重投（宿主至少一次语义、浏览器重启后补发）时不再开新页。
    // 不去重的后果就是用户看到的「打开很多公众号页面，但内容没进去」——
    // 每次重投都新开一页，重投的稿子还是没人消费（页都开歪了）。
    const prev = await seenOf(p.id);
    // routed（已开页等注入）只有在那页还活着时才跳过；页被关掉了就允许重投。
    const dup = prev && (prev.state === 'injected'
      || (prev.state === 'routed' && await tabAlive(prev.tabId)));
    if (dup) {
      result = {
        ok: true, reason: 'duplicate',
        detail: '这篇稿件此前已经送进编辑器（'
          + (prev.state === 'injected' ? '正文已注入' : '已开页等注入')
          + '），不重复开页。'
      };
    } else {
      // 规则引擎（fill-rules.js，本文件顶层 importScripts 加载）：标题回退链、
      // 平台截断、封面/图片/标签推导、notes 全部在这里做，SW 不重复实现。
      const plan = resolveFillPlan(p);
      const norm = await normalizeDraftImages(plan);
      // plan 透传给 content 侧的预览卡（封面/标签/图片计数/notes）。
      // notes 取**归一后的版本**：file:// 直取失败这类提示发生在归一阶段，
      // 预览卡必须能看到「哪张图没进去」，只给规则引擎阶段的 notes 会漏。
      //
      // plan.html **不写进槽**：它是归一前的原文，与槽里的 norm.html 有意不同
      // ——预览卡只读封面/标签/计数，不渲染正文 HTML，两份 html 一起进槽会把
      // 大稿件的 chrome.storage 占用翻倍（槽内 html 已是归一后版本）。
      const slotPlan = Object.assign({}, plan, { notes: norm.notes });
      delete slotPlan.html;
      result = await handleImport(
        { html: norm.html, title: plan.title },
        {
          // native 来的稿件 = 用户明确按了「把这篇发进去」→ **自动注入正文**。
          // 旧行为是 autoInject:false：只画一张预览卡，等用户点「一键填入」——
          // 于是 push 完正文永远不进编辑器（用户报的正是这个）。
          // 显式关掉自动注入的写法：payload.autoInject === false → 'manual'。
          autoInject: p.autoInject === false ? 'manual' : true,
          draft: true,
          plan: slotPlan,
          draftId: p.id || null
        }
      );
      if (result && result.ok) {
        await noteSeen(p.id, {
          state: 'routed',
          tabId: result.tabId == null ? null : result.tabId
        });
      }
      // 规则引擎与图片归一的提示随结果回传：popup / 宿主都能看到「哪张图没进去」。
      if (result && typeof result === 'object') result.notes = norm.notes;
    }
  }

  if (result && result.ok) {
    // 成功：清掉上一次的失败记录，badge 让位给未消费 draft 数。
    try { await chrome.storage.local.remove(FAILED_KEY); } catch (e) {}
    await updateBadge();
  } else {
    // 失败：记录（只保留最后一次）+ badge '!'。**不回 ack**（见 onHostMessage）：
    // spool 文件保留，宿主重启后补发。
    // 台账只存摘要 {id, reason, detail, at}——**不存整个 payload**：大稿件的 html
    // 会把 chrome.storage.local 配额撑爆，而下面空 catch 会静默吞掉配额错误，
    // 表现成「失败记录莫名其妙没写进去」。popup 只读 detail/reason（见 popup.js），
    // 定位具体稿件靠 id。
    try {
      await chrome.storage.local.set({
        [FAILED_KEY]: {
          id: (p && p.id != null) ? p.id : null,
          reason: result && result.reason,
          detail: result && result.detail,
          at: Date.now()
        }
      });
    } catch (e) {}
    setBadgeText('!');
  }
  return result;
}

// 内容脚本回报的注入结果：记台账 + 转发给宿主（宿主写回执文件）+ 失败进失败台账。
//
// 失败时**不回 ack**：spool 文件留在盘上，宿主重启后补发（至少一次语义）。
// 成功时也不需要 ack（ack 在开页时已经发过了），这里只补一份「真的进去了」的凭据。
async function handleDraftResult(payload, sender) {
  const p = payload || {};
  const id = p.id || null;
  const ok = p.ok === true;
  let detail = p.detail || '';
  if (!ok) {
    // 失败时顺手探一次页面：把「编辑器 DOM 在不在 / 官方 JSAPI 在不在 /
    // 页面上有哪些像官方接口的全局对象 / URL」写进回执。
    //
    // 只写「注入失败」等于没信息——真机那次失败的真因是官方 JSAPI 没挂上，
    // 但消息里看不出这一点，只能靠人去猜页面是不是编辑器页。
    try {
      const tabId = sender && sender.tab ? sender.tab.id : null;
      const probe = await handleEditorApiProbe(tabId);
      detail += ' | 页面探测: ' + JSON.stringify(probe);
    } catch (e) {
      detail += ' | 页面探测失败: ' + String(e && e.message);
    }
  }
  await noteSeen(id, { state: ok ? 'injected' : 'failed', detail: detail });
  // 转发给宿主：宿主把它写进 ~/.pubkit/receipts/，Agent 侧据此判断
  // 「文章到底进没进编辑器」——不再只能看 spool 文件在不在。
  //
  // path = 实际走通的写入路径（第几条路 + 长度证据），单独一个字段：
  // Agent 可以直接读它判断「走的是不是保真的官方通道」，
  // 不用从 detail 那段长文本里抠。
  const path = (p && typeof p.path === 'string') ? p.path : '';
  sendHostMessage({ type: 'result', id: id, ok: ok, detail: detail, path: path });
  if (!ok) {
    try {
      await chrome.storage.local.set({
        [FAILED_KEY]: {
          id: id,
          reason: 'inject_failed',
          detail: detail || '正文没有注入编辑器',
          at: Date.now()
        }
      });
    } catch (e) {}
    setBadgeText('!');
  } else {
    try { await chrome.storage.local.remove(FAILED_KEY); } catch (e) {}
    await updateBadge();
  }
  return { ok: true };
}

// 「自动存草稿」最近一次结果。
//
// 为什么不进 mp_injector_seen（注入台账）：那个台账按稿件 id 索引，语义是
// 「正文进没进编辑器」；自动存草稿没有 id，而且是注入**之后**的另一个结论。
// 混在一起会让排障时把两件事看成一件事。
const SAVE_DRAFT_KEY = 'mp_injector_save_draft';

// 存「最近一次自动存草稿」的结果。
//
// ok=false **不**置 badge「!」、不写 mp_injector_failed：那两个信号的含义是
// 「上篇稿件没能送进编辑器」，而自动存草稿失败时正文是**已经在编辑器里**的。
// 混用会让用户以为内容丢了。
async function handleSaveDraftResult(payload, sender) {
  const p = payload || {};
  const ok = p.ok === true;
  const detail = p.detail || '';
  const state = p.state || '';
  try {
    await chrome.storage.local.set({
      [SAVE_DRAFT_KEY]: {
        ok: ok,
        state: state,
        detail: detail,
        tabId: (sender && sender.tab) ? sender.tab.id : null,
        at: Date.now()
      }
    });
  } catch (e) {}
  // 只在控制台留痕：这是尽力而为的附加动作，不值得弹任何用户级告警。
  if (ok) {
    console.log('[mp-injector] 自动存草稿：' + detail);
  } else {
    console.warn('[mp-injector] 自动存草稿未完成：' + detail);
  }
  return { ok: true };
}

// 图片归一（设计文档 §5：传输层零 Base64，本地图在 SW 侧直取）：
//   · plan.images 的 {path} 绝对路径 → file:// + fetchImage → dataURL，替换 html
//     里对应的 src（html 里的本地绝对路径 src 同样处理——payload.images 可能显式
//     给了图清单，而 html 里另有本地图）；
//   · 远程 {url} 原样：编辑器侧 classifyImages 会走「下载→上传」；
//   · 相对路径 src **保留在 html 里**（走既有的本地图人工上传路径），只警告——
//     不静默删除，用户得知道「这张图没自动进来」；
//   · **已是 file:// 的 src 照常入队、直取原 URL**（拼 URL 时不再加前缀）：它就是
//     「本地绝对路径」的 URL 形态（外部导出 HTML 的真实形态）。再拼一次会得到
//     file://file:///… 直取必败；成功同样换 dataURL 走自动上传（本地图零人工的
//     本意），失败走下面的统一失败路径；
//   · file:// 直取失败 → 从 html 移除该 img + notes 记明原因与解法
//     （chrome://extensions 的「允许访问 file 网址」没开，或改用拖拽）。
async function normalizeDraftImages(plan) {
  const notes = (plan && Array.isArray(plan.notes)) ? plan.notes.slice() : [];
  let html = String((plan && plan.html) || '');
  const jobs = [];

  const images = (plan && Array.isArray(plan.images)) ? plan.images : [];
  for (let i = 0; i < images.length; i++) {
    const img = images[i];
    // 只归一**绝对路径**：远程图（{url}）原样、相对路径保留在 html 里走人工上传，
    // 两者都不该进 file:// 直取队列。已是 file:// 的算「已规范化的绝对路径」，
    // 照常入队（拼 URL 时不再加前缀，见下面 fileUrl）。
    if (img && typeof img.path === 'string' && img.path
        && !/^(data:|blob:)/i.test(img.path)
        && !isRemoteSrc(img.path) && !isRelativePath(img.path)) {
      jobs.push(img.path);
    }
  }
  const srcs = collectImgSrcs(html);
  for (let i = 0; i < srcs.length; i++) {
    // 内联图不参与 file:// 归一：它由内容脚本就地上传（Zigzag/WebKit 没有
    // file:// 权限，走这条路会 100% 失败）。
    if (/^(data:|blob:)/i.test(srcs[i])) continue;
    if (!isRemoteSrc(srcs[i]) && !isRelativePath(srcs[i])) jobs.push(srcs[i]);
  }
  // background-image:url() 的本地路径同样入队：skill 的 SVG 组件图走
  // <rect> + background-image（content.js classifyImages 同款扫描），只收 <img>
  // 会让这些图整批漏出归一管线（push.js 已把它们的 dataURL 改写成本地路径、
  // 记进 payload.images，但 html 里另有本地 bg 时只有这里扫得到）。
  const bgSrcs = collectBgSrcs(html);
  for (let i = 0; i < bgSrcs.length; i++) {
    if (/^(data:|blob:)/i.test(bgSrcs[i])) continue;
    if (!isRemoteSrc(bgSrcs[i]) && !isRelativePath(bgSrcs[i])) jobs.push(bgSrcs[i]);
  }

  // 同一路径只处理一次（封面与图片清单经常指向同一张图）。
  const seen = {};
  for (let i = 0; i < jobs.length; i++) {
    const path = jobs[i];
    if (!path || seen[path]) continue;
    seen[path] = 1;
    // 已是 file:// 开头的是**已规范化的本地路径 URL**（外部导出 HTML 的真实形态）：
    // 不能再拼一次前缀——file://file:///… 直取必败，还会把 note 指向畸形 URL。
    //
    // Windows 的原生绝对路径要转成 file:///本机路径/x/y.png：反斜杠不是 URL
    // 分隔符（file://C:\… 直取必败），盘符后还要补一段 '/'（三斜杠才是标准
    // 形态）。写成内联而不是另抽一个函数：t_sw_draft.js 只抽指定名单的函数
    // eval 进沙箱，新函数在那份沙箱里会变成未定义引用。
    let fileUrl;
    if (path.indexOf('file://') === 0) {
      fileUrl = path;
    } else if (/^[a-zA-Z]:[\\/]/.test(path)) {
      fileUrl = 'file:///' + path.split('\\').join('/');
    } else if (/^\\\\/.test(path)) {
      // UNC 路径（\\server\share\x.png）：主机名要留在 URL 的 host 段，
      // 不能像本地路径那样直接拼 file:// 前缀（file://\\server\… 直取必败）。
      // 只认反斜杠起头的 UNC：Windows 的 path.join 出来就是反斜杠，
      // 而 '//host/a.png' 这种协议相对地址要留给下面那条通用分支。
      fileUrl = 'file://' + path.split('\\').join('/').slice(2);
    } else {
      fileUrl = 'file://' + path;
    }
    const got = await fetchImage(fileUrl);
    if (got && got.success && got.dataUrl) {
      html = replaceImgSrc(html, path, got.dataUrl);
    } else {
      html = removeImgWithSrc(html, path);
      notes.push('图片获取失败: ' + fileUrl
        + '（检查 chrome://extensions 的「允许访问 file 网址」或改用拖拽）');
    }
  }
  return { html: html, notes: notes };
}

// 从 <img ...> 标签文本里定位 src 的值及其原文位置（含引号）。
//
// 为什么不用正则取 src：三种引号写法（"..." / '...' / 无引号）都要认，而
// ① 测试的括号配对抽取器会把正则字面量里的引号当成字符串定界，深度数错、
//    把函数截成半截（fill-rules.js 顶部有同款约定：正则里不写引号）；
// ② 替换时要原地 splice，光有值不够，还得知道原文在哪。
// 返回 {value, quoted, rawStart, rawEnd}；没有 src 返回 null。
// data-src / srcset 这类属性不会误判——'src' 前面必须是空白或 '<'。
function srcValueOfTag(tag) {
  const s = String(tag);
  const low = s.toLowerCase();
  let from = 0;
  for (;;) {
    const at = low.indexOf('src', from);
    if (at < 0) return null;
    const prev = at === 0 ? '<' : low.charAt(at - 1);
    if (prev === ' ' || prev === '\t' || prev === '\n' || prev === '\r' || prev === '<') {
      let i = at + 3;
      while (i < s.length && /\s/.test(s.charAt(i))) i++;
      if (s.charAt(i) === '=') {
        let j = i + 1;
        while (j < s.length && /\s/.test(s.charAt(j))) j++;
        const q = s.charAt(j);
        if (q === String.fromCharCode(34) || q === String.fromCharCode(39)) {
          const end = s.indexOf(q, j + 1);
          if (end < 0) return { value: s.slice(j + 1), quoted: true, rawStart: j, rawEnd: s.length };
          return { value: s.slice(j + 1, end), quoted: true, rawStart: j, rawEnd: end + 1 };
        }
        // 无引号：取到空白或 '>' 为止；尾部 '/'（自闭合写法）不是 URL 的一部分。
        let k = j;
        while (k < s.length && !/\s/.test(s.charAt(k)) && s.charAt(k) !== '>') k++;
        let end = k;
        if (s.charAt(end - 1) === '/') end -= 1;
        return { value: s.slice(j, end), quoted: false, rawStart: j, rawEnd: end };
      }
    }
    from = at + 3;
  }
}

// 把 html 里 src === path 的 <img> 的 src 换成 dataUrl。引号风格保持原样；
// 原本无引号的补双引号——dataURL 里有 '+' '/' '='，不引起来会被截断。
// 只动 src：正文里出现同名路径不是图片，不能一起替换。
//
// 对 background-image:url(<path>) 对称处理（C1）：skill 的 SVG 组件图走
// <rect> + background-image，只换 <img> 会让这些图「取了 dataURL 却回填不进
// 非 <img> 标签」，html 里残留本地路径、被 content 分类为 local 永不上传。
// url() 内统一补双引号。用函数替换器（非字符串替换）：dataURL 里的 '$' 不会
// 被当成 $&/$1 特殊模式（本仓库 t_dollar 历史 bug）。
function replaceImgSrc(html, path, dataUrl) {
  const dq = String.fromCharCode(34);
  let out = String(html).replace(/<img\b[^>]*>/gi, function (tag) {
    const sv = srcValueOfTag(tag);
    if (!sv || sv.value !== path) return tag;
    const quote = sv.quoted ? tag.charAt(sv.rawStart) : dq;
    return tag.slice(0, sv.rawStart) + quote + dataUrl + quote + tag.slice(sv.rawEnd);
  });
  // 正则不含引号（抽取器约定）：url() 内的引号由 bgUrlValue 在代码里剥。
  out = out.replace(/(background-image\s*:\s*url\()([^)]*)(\))/gi, function (full, head, inside, close) {
    if (bgUrlValue(inside) !== path) return full;
    // **引号风格必须沿用原来的**（2026-11-08 修）。
    //
    // 旧写法一律补双引号：`style="background-image:url(/abs/a.png)"` 被改成
    // `style="background-image:url("data:image/...")"` —— 属性在 data: 前的那个
    // 引号处就结束了，后半截变成一堆无名属性。DOM 解析器于是把 style 截成
    // `background-image:url("`，图地址整个坏掉：
    //   · content.js 的 classifyImages 认不出这张图 → 不上传；
    //   · 正文里留着 data: 地址 → 「还有 data: 图没上传成功」守卫拦下注入；
    //   · 表现就是「卡片显示填入失败，可重试」，正文一个字都没进去。
    //
    // 原来有引号就沿用（单引号在双引号属性里合法）；原来没引号就**不补**——
    // dataURL 的 base64 里没有空格/引号/括号，裸写在 url() 里是合法 CSS
    // （微信的 validate 也把「url() 里带引号」当错误，push.js 同样只换值）。
    const trimmed = String(inside).replace(/^\s+/, '');
    const q0 = trimmed.charAt(0);
    const quote = (q0 === '"' || q0 === "'") ? q0 : '';
    return head + quote + dataUrl + quote + close;
  });
  return out;
}

// 从 html 里移除 src === path 的 <img>（整标签删，不残留半个标签）。
// 对 background-image:url(<path>) 对称：移除整个 background-image 声明
// （镜像整标签删）——取图失败的组件图不能留一个指向本地路径的 url() 在正文里。
function removeImgWithSrc(html, path) {
  let out = String(html).replace(/<img\b[^>]*>/gi, function (tag) {
    const sv = srcValueOfTag(tag);
    if (!sv || sv.value !== path) return tag;
    return '';
  });
  out = out.replace(/(background-image\s*:\s*url\()([^)]*)(\))/gi, function (full, head, inside, close) {
    if (bgUrlValue(inside) !== path) return full;
    return '';
  });
  return out;
}

// 收集 html 里全部 background-image:url(<值>) 的值（原始字符串，不封装），
// 与 fill-rules 的 collectImgSrcs 并列——本地图的第二种用图方式。skill 的 SVG
// 组件图走 <rect> + background-image（content.js classifyImages 同款扫描），
// 只收 <img> 会漏掉整批。远程/相对路径的分类交给上层（isRemoteSrc/isRelativePath）。
// 正则不含引号（抽取器约定），url() 内的引号由 bgUrlValue 剥。
function collectBgSrcs(html) {
  const out = [];
  const s = String(html || '');
  const re = /background-image\s*:\s*url\(([^)]*)\)/gi;
  let m;
  while ((m = re.exec(s)) !== null) {
    const v = bgUrlValue(m[1]);
    if (v) out.push(v);
  }
  return out;
}

// url() 括号内的纯值：剥首尾空白与一对可选引号（url("…") / url('…') / url(…)）。
// 引号用 charCode 取——本函数与调用它的正则都不写裸引号（测试的括号配对抽取器
// 会把引号当字符串定界，见 srcValueOfTag 顶部同款约定）。
function bgUrlValue(inside) {
  let v = String(inside == null ? '' : inside).replace(/^\s+/, '').replace(/\s+$/, '');
  const c0 = v.charAt(0);
  if (v.length >= 2 && (c0 === String.fromCharCode(34) || c0 === String.fromCharCode(39))
      && v.charAt(v.length - 1) === c0) {
    v = v.slice(1, -1);
  }
  return v;
}

// badge = 未填入的 draft 稿件数（设计文档 §5.1：稿件到达时发布页没开就排队，
// badge 显示待处理数）。失败记录存在时优先显示 '!'——用户得知道有东西卡住了。
//
// 为什么靠 storage.onChanged 重算而不是各写入点自己维护计数：消费动作
// （content script 删槽）发生在另一个上下文里，只有 storage 变更是双方都看得见
// 的信号。本地 stub 不自动触发 onChanged，测试里手动 fire。
async function updateBadge() {
  let all = {};
  try {
    all = await chrome.storage.local.get(null) || {};
  } catch (e) {
    return;
  }
  if (all[FAILED_KEY]) {
    setBadgeText('!');
    return;
  }
  let n = 0;
  const keys = Object.keys(all);
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    if (k !== 'mp_injector_pending' && k.indexOf(PENDING_SLOT_PREFIX) !== 0) continue;
    const v = all[k];
    if (v && v.draft === true) n++;
  }
  setBadgeText(n > 0 ? String(n) : '');
}

function setBadgeText(text) {
  try {
    chrome.action.setBadgeText({ text: String(text) });
  } catch (e) {
    // 没有 action 的上下文（部分测试 stub）不影响主流程。
  }
}

// ── 官方编辑器 JSAPI（MAIN world）────────────────────────────
//
// window.__MP_Editor_JSAPI__ 由**页面主世界**挂上，content script 在
// 隔离世界里读不到。所以必须在 MAIN world 里执行。
//
// 这条通道的意义（2026-10-28 定位）：
//   · 官方 mp_editor_insert_html 走微信自己的插入逻辑，SVG 完整保留
//     （DOM_ANALYSIS.md §四·一 实测记录：「正文里文本 / SVG / 行内样式
//      全部到位」）
//   · 而 execCommand('insertHTML') 走 ProseMirror 的 schema 解析，
//     schema 不认 <svg> → 整棵 SVG 子树被丢弃
// 两条路径行为完全不同，所以 JSAPI 通道必须优先。

// 在 MAIN world 里调一次官方 jsApi。
//
// 通用入口：content script 只能发消息，页面 window 在 MAIN world，
// 所以调用必须在这里（MAIN world）执行。
async function handleEditorApiCall(apiName, apiParam, tabId) {
  try {
    const id = tabId || await findEditorTabId();
    if (!id) return { ok: false, why: 'no-tab' };
    const results = await chrome.scripting.executeScript({
      target: { tabId: id },
      world: 'MAIN',
      func: callEditorJsApiInMainWorld,
      args: [apiName, apiParam || {}],
    });
    return (results && results[0] && results[0].result) || { ok: false, why: 'no-result' };
  } catch (e) {
    return { ok: false, why: 'error', msg: String(e && e.message) };
  }
}

// 在 MAIN world 里调一次 jsApi。返回 {ok, res} / {ok:false, why}。
function callEditorJsApiInMainWorld(apiName, apiParam) {
  return new Promise(function (resolve) {
    try {
      var api = window.__MP_Editor_JSAPI__;
      if (!api || typeof api.invoke !== 'function') {
        resolve({ ok: false, why: 'no-api' });
        return;
      }
      var settled = false;
      var done = function (v) { if (settled) return; settled = true; resolve(v); };
      // 大稿的 insert_html 在页面里可能跑十几秒：固定 8s 会把「还在正常
      // 写入」误判成 timeout，content 侧随后换 set_content 就会出两份。
      // 按参数长度放大（每 10 字符 +1ms，上限 60s）。
      // 注意：本函数会被 chrome.scripting.executeScript({func}) 序列化进页面，
      // **不能引用外部变量**（公式须与 content.js 的 jsApiTimeoutFor 对齐）。
      var size = 0;
      try { var pp = apiParam || {}; size = String(pp.html || pp.content || '').length; } catch (e) {}
      var timeoutMs = Math.min(60000, 8000 + Math.floor(size / 10));
      api.invoke({
        apiName: apiName,
        apiParam: apiParam || {},
        sucCb: function (res) { done({ ok: true, res: res || {} }); },
        errCb: function (err) { done({ ok: false, why: 'err', err: err }); }
      });
      // 接口不回执时不能一直挂着
      setTimeout(function () { done({ ok: false, why: 'timeout' }); }, timeoutMs);
    } catch (e) {
      resolve({ ok: false, why: 'throw', msg: String(e && e.message) });
    }
  });
}

// ── 主世界编辑器操作（editorOp）────────────────────────────
//
// content script 跑在**隔离世界**，读不到页面主世界挂的
// window.__mpTitleEditor（Vue 组件实例）——而它的 setContent / getView
// 是唯一能**原样**把 HTML（含整棵 SVG 子树）写进正文的入口：
//   · execCommand('insertHTML') 走 ProseMirror 的 schema 解析，
//     schema 不认 <svg> → 整棵 SVG 子树被丢弃；
//   · 官方 invoke 的真实 api 名至今没摸清（只能从 invoke 的源码里枚举）。
//
// 所以这里用 chrome.scripting.executeScript({world:'MAIN'}) 跑操作。
//
// 正文（几十 KB 的稿件）**不走 args**：executeScript 的参数序列化层
// 扛不住大字符串（2026-11-07 的 1MB data URI 事故就是这么来的）。
// 改走共享 DOM：content script 把正文写进 #mpi-op-stage，这里读——
// 隔离世界与主世界共用同一个 document，节点文本没有实际大小限制。
async function handleEditorOp(op, payload, tabId) {
  try {
    const id = tabId || await findEditorTabId();
    if (!id) return { ok: false, why: 'no-tab' };
    const results = await chrome.scripting.executeScript({
      target: { tabId: id },
      world: 'MAIN',
      func: runEditorOpInMainWorld,
      args: [op, payload || {}],
    });
    return (results && results[0] && results[0].result) || { ok: false, why: 'no-result' };
  } catch (e) {
    return { ok: false, why: 'error', msg: String(e && e.message) };
  }
}

// 在 MAIN world 里跑一次编辑器操作。
//
// ⚠ 这个函数会被序列化后注入页面执行：**不能引用外层作用域**，
//    所有辅助函数都必须定义在它内部。
// ⚠ 返回值必须可序列化：DOM 对象、view、schema 一律不能进回执。
async function runEditorOpInMainWorld(op, payload) {
  function clip(s, n) {
    s = String(s == null ? '' : s);
    return s.length > n ? s.slice(0, n) : s;
  }
  function hasMarker(s) {
    return /data-block="1"|mp-style-type/.test(String(s || ''));
  }
  function stageHtml() {
    try {
      var s = document.getElementById('mpi-op-stage');
      return s ? (s.textContent || '') : '';
    } catch (e) { return ''; }
  }
  function textOf(v) {
    try {
      var s = JSON.stringify(v);
      return s == null ? String(v) : s.slice(0, 800);
    } catch (e) { return String(v); }
  }

  // 页面上的编辑器组件实例：全局里带 getView / setContent / getContent 的那些。
  //
  // 为什么要扫全局而不是只认 __mpTitleEditor：页面上同时挂着**标题**编辑器
  // 与**正文**编辑器，写错了会把标题覆盖掉。getView().dom 的祖先能分清
  // 哪个是正文（.rich_media_content）、哪个是标题（.title-editor__input）。
  function collectEditors() {
    var out = [];
    var names = [];
    try { names = Object.getOwnPropertyNames(window); } catch (e) {}
    for (var i = 0; i < names.length && out.length < 12; i++) {
      var n = names[i];
      if (!/editor|mp_|prosemirror/i.test(n)) continue;
      var v;
      try { v = window[n]; } catch (e) { continue; }
      if (!v || (typeof v !== 'object' && typeof v !== 'function')) continue;
      var rec = { global: n, obj: v, view: null };
      try { rec.hasGetView = typeof v.getView === 'function'; } catch (e) {}
      try { rec.hasSetContent = typeof v.setContent === 'function'; } catch (e) {}
      try { rec.hasGetContent = typeof v.getContent === 'function'; } catch (e) {}
      if (!rec.hasGetView && !rec.hasSetContent && !rec.hasGetContent) continue;
      try {
        var c = '';
        if (rec.hasGetContent) c = v.getContent() || '';
        else if (typeof v.currentContent === 'string') c = v.currentContent;
        rec.contentLen = c.length;
        rec.contentHead = clip(c, 160);
        rec.hasMarker = hasMarker(c);
      } catch (e) { rec.contentErr = String(e && e.message); }
      try {
        if (rec.hasGetView) {
          var view = v.getView();
          if (view) {
            rec.view = view;
            rec.docSize = (view.state && view.state.doc) ? view.state.doc.content.size : null;
            rec.domClass = view.dom ? String(view.dom.className || '') : '';
            rec.inTitle = !!(view.dom && view.dom.closest
              && view.dom.closest('.title-editor__input, .title-editor-overlay'));
            rec.inBody = !!(view.dom && view.dom.closest
              && view.dom.closest('.rich_media_content'));
            rec.schemaNodes = (view.state && view.state.schema && view.state.schema.nodes)
              ? Object.keys(view.state.schema.nodes).slice(0, 60) : null;
            rec.schemaMarks = (view.state && view.state.schema && view.state.schema.marks)
              ? Object.keys(view.state.schema.marks).slice(0, 40) : null;
            rec.hasPasteHTML = (typeof view.pasteHTML === 'function');
          }
        }
      } catch (e) { rec.viewErr = String(e && e.message); }
      out.push({ rec: rec });
    }
    return out;
  }

  // 可序列化的编辑器描述（view / obj 一律不进回执）。
  function publicEditor(entry) {
    var r = entry.rec;
    return {
      global: r.global, inBody: r.inBody, inTitle: r.inTitle,
      contentLen: r.contentLen, contentHead: r.contentHead, hasMarker: r.hasMarker,
      hasSetContent: r.hasSetContent, hasGetView: r.hasGetView,
      docSize: r.docSize, domClass: r.domClass,
      schemaNodes: r.schemaNodes, schemaMarks: r.schemaMarks,
      hasPasteHTML: r.hasPasteHTML, viewErr: r.viewErr
    };
  }

  // 挑出**正文**编辑器。
  //
  // 判据，按优先级：
  //   ① view.dom 在 .rich_media_content 里面 → 确定是正文；
  //   ② 一个都不在正文区时，**只有当恰好只有一个候选、且它不在标题区**
  //      才认它是正文——微信改类名时这是唯一的活路；
  //   ③ 其余情况宁可不写：把正文写进标题编辑器比不写更糟。
  function findBodyEditor() {
    var editors = collectEditors();
    var body = null, title = null;
    var others = [];
    for (var i = 0; i < editors.length; i++) {
      var e = editors[i];
      if (e.rec.inBody) { body = e; break; }
      if (e.rec.inTitle) { if (!title) title = e; }
      else others.push(e);
    }
    if (body) return body;
    if (others.length === 1 && !title) return others[0];
    return null;
  }

  // 读一次正文快照。权威口径是 .rich_media_content（用户看到的正文）。
  function readSnapshot() {
    var snap = { len: -1, head: '', hasMarker: false, source: 'none', sources: {} };
    try {
      var body = document.querySelector('.rich_media_content');
      if (body) {
        var h = body.innerHTML || '';
        snap.sources.bodyDom = { len: h.length, head: clip(h, 160), hasMarker: hasMarker(h) };
      }
    } catch (e) {}
    try {
      var pm = document.querySelector('.rich_media_content .ProseMirror');
      if (pm) {
        var h2 = pm.innerHTML || '';
        snap.sources.pm = { len: h2.length, head: clip(h2, 160), hasMarker: hasMarker(h2) };
      }
    } catch (e) {}
    try {
      var ed = findBodyEditor();
      if (ed && ed.rec.hasGetContent) {
        var c = ed.rec.obj.getContent() || '';
        snap.sources.editor = {
          len: c.length, head: clip(c, 160), hasMarker: hasMarker(c),
          global: ed.rec.global, inBody: !!ed.rec.inBody
        };
      }
    } catch (e) {}
    var pick = snap.sources.bodyDom || snap.sources.pm || snap.sources.editor;
    if (pick) {
      snap.len = pick.len;
      snap.head = pick.head;
      snap.hasMarker = pick.hasMarker;
      snap.source = snap.sources.bodyDom ? 'bodyDom' : (snap.sources.pm ? 'pm' : 'editor');
    }
    return snap;
  }

  // 探测：编辑器实例 + 官方 invoke 的候选接口名。
  function opDescribe() {
    var res = { ok: true, editors: [], apiNames: [], apiSource: '' };
    try {
      var api = window.__MP_Editor_JSAPI__;
      if (api && typeof api.invoke === 'function') {
        // invoke 通常是白名单分发，**真实 api 名多半是源码里的字符串字面量**。
        var src = String(api.invoke);
        res.apiSource = src.slice(0, 4000);
        var re = /["']([A-Za-z0-9_]{4,64})["']/g, m, seen = {};
        while ((m = re.exec(src)) !== null) {
          var n = m[1];
          if (seen[n]) continue;
          if (!/mp_|editor|content|html|insert|set_|append|replace/i.test(n)) continue;
          seen[n] = 1;
          res.apiNames.push(n);
          if (res.apiNames.length >= 80) break;
        }
      }
      // 有些实现把名单挂在对象属性上。
      if (api) {
        ['apiNames', 'apiList', 'apis', 'whitelist', 'names'].forEach(function (k) {
          try {
            var v = api[k];
            if (Array.isArray(v)) {
              v.forEach(function (x) {
                if (typeof x === 'string' && res.apiNames.indexOf(x) < 0) res.apiNames.push(x);
              });
            }
          } catch (e) {}
        });
      }
    } catch (e) { res.apiSourceErr = String(e && e.message); }
    try {
      var editors = collectEditors();
      res.editors = editors.map(publicEditor);
      res.editorCount = editors.length;
    } catch (e) { res.editorErr = String(e && e.message); }
    return res;
  }

  // 写入：组件 setContent / ProseMirror dispatch / 官方 invoke。
  function opWrite(strategy, html, payload) {
    var res = { ok: false, strategy: strategy, before: readSnapshot() };
    try {
      if (strategy === 'setContent') {
        var ed = findBodyEditor();
        if (!ed) { res.why = 'no-body-editor'; return res; }
        if (ed.rec.inTitle) { res.why = 'refuse-title-editor'; return res; }
        if (!ed.rec.hasSetContent) { res.why = 'no-setContent'; return res; }
        res.editorGlobal = ed.rec.global;
        res.inBody = !!ed.rec.inBody;
        ed.rec.obj.setContent(html);
        res.called = true;
      } else if (strategy === 'pmDispatch') {
        var ed2 = findBodyEditor();
        if (!ed2) { res.why = 'no-body-editor'; return res; }
        if (ed2.rec.inTitle) { res.why = 'refuse-title-editor'; return res; }
        var view = ed2.rec.view || (ed2.rec.hasGetView ? ed2.rec.obj.getView() : null);
        if (!view || !view.state) { res.why = 'no-view'; return res; }
        res.editorGlobal = ed2.rec.global;
        res.inBody = !!ed2.rec.inBody;
        var schema = view.state.schema;
        var how = '';
        // ① view.pasteHTML：ProseMirror 自带的 HTML 解析（保真最好）
        try {
          if (typeof view.pasteHTML === 'function') {
            view.pasteHTML(html);
            how = 'view.pasteHTML';
          }
        } catch (e) { res.pasteErr = String(e && e.message); }
        // ② 合成 paste 事件：让 ProseMirror 自己的 parseFromClipboard 解析
        if (!how) {
          try {
            var dt = new DataTransfer();
            dt.setData('text/html', html);
            var ev = new ClipboardEvent('paste', {
              bubbles: true, cancelable: true, clipboardData: dt
            });
            view.dom.dispatchEvent(ev);
            how = 'paste-event';
          } catch (e) { res.pasteEventErr = String(e && e.message); }
        }
        // ③ 全局 ProseMirror 的 DOMParser → slice → dispatch
        if (!how) {
          try {
            var PM = window.ProseMirror;
            if (PM && PM.DOMParser && PM.DOMParser.fromSchema) {
              var dom = new DOMParser().parseFromString('<body>' + html + '</body>', 'text/html').body;
              var slice = PM.DOMParser.fromSchema(schema).parseSlice(dom);
              var tr = view.state.tr.replaceWith(0, view.state.doc.content.size, slice);
              view.dispatch(tr);
              how = 'ProseMirror.DOMParser+dispatch';
            }
          } catch (e) { res.pmGlobalErr = String(e && e.message); }
        }
        if (!how) { res.why = 'no-slice'; return res; }
        res.how = how;
        res.called = true;
      } else {
        res.why = 'unknown-strategy';
        return res;
      }
    } catch (e) {
      res.why = 'throw';
      res.msg = String(e && e.message);
      return res;
    }
    res.ok = true;
    return res;
  }

  // 官方 invoke：api 名与参数键都由调用方给（名字是枚举出来的）。
  function opApiInvoke(html, payload) {
    return new Promise(function (resolve) {
      var res = {
        ok: false, strategy: 'apiInvoke',
        apiName: (payload && payload.apiName) || '',
        before: readSnapshot()
      };
      try {
        var api = window.__MP_Editor_JSAPI__;
        if (!api || typeof api.invoke !== 'function') {
          res.why = 'no-api';
          resolve(res);
          return;
        }
        var param = {};
        param[(payload && payload.paramKey) || 'html'] = html;
        var settled = false;
        var done = function (v) { if (settled) return; settled = true; resolve(v); };
        api.invoke({
          apiName: res.apiName,
          apiParam: param,
          sucCb: function (r) { res.ok = true; res.resText = textOf(r); done(res); },
          errCb: function (err) { res.why = 'err'; res.errText = textOf(err); done(res); }
        });
        setTimeout(function () {
          if (!settled) { res.why = 'timeout'; done(res); }
        }, 8000);
      } catch (e) {
        res.why = 'throw';
        res.msg = String(e && e.message);
        resolve(res);
      }
    });
  }

  try {
    payload = payload || {};
    if (op === 'describe') return opDescribe();
    if (op === 'read') {
      var s = readSnapshot();
      return {
        ok: true, sources: s.sources, len: s.len, head: s.head,
        hasMarker: s.hasMarker, source: s.source
      };
    }
    if (op === 'write') {
      var strategy = payload.strategy;
      if (strategy === 'apiInvoke') return opApiInvoke(stageHtml(), payload);
      return opWrite(strategy, stageHtml(), payload);
    }
    return { ok: false, why: 'unknown-op' };
  } catch (e) {
    return { ok: false, why: 'throw', msg: String(e && e.message) };
  }
}

// 在 MAIN world 里跑一次探测：把**页面到底是什么样**报回去。
//
// ⚠️ 这个函数以前**被引用但没定义**（service-worker.js 里只有
// `func: probeEditorApiInMainWorld` 这一处引用，函数体不存在）——
// 'editorApiProbe' 这条诊断消息一调就是 ReferenceError。
//
// 探测项：
//   · 官方 JSAPI 在不在、是什么类型；
//   · 编辑器 DOM（.rich_media_content .ProseMirror）在不在；
//   · 页面上还有哪些像官方接口的全局对象（/editor|jsapi|mp_|wx/i）——
//     微信改接口名时，这就是新名字的线索；
//   · **每个候选全局对象的真实方法名与签名**（自有属性 + 原型链 + 形参个数）——
//     「hasApi: true」只说明对象在，不说明能用什么方法。2026-11-08 那次
//     失败回执里只有一个布尔值，把「接口名不对」「参数不对」「isNew=false」
//     三种完全不同的原因盖成了一种；方法名清单能一眼区分；
//   · 官方接口的**只读**实调（mp_editor_get_isready）——它回什么就直接
//     告诉我们通道是否通、编辑器是否就绪、isNew 是否为 true
//     （官方文档：正文类接口只在 isNew=true 时可调用）；
//   · 当前 URL（判断是不是编辑器页 / 有没有被踢到登录页）。
async function probeEditorApiInMainWorld() {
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

  try {
    var api = window.__MP_Editor_JSAPI__;
    var globals = [];
    try {
      for (var k in window) {
        if (globals.length >= 12) break;
        if (/editor|jsapi|mp_|wx/i.test(k)) globals.push(k);
      }
    } catch (e) { /* 跨域 window 访问会抛，忽略 */ }

    var objects = {};
    var names = ['__MP_Editor_JSAPI__', '__MpEditor', 'wx', '$EDITORUI', 'editorVarGlobal',
      'JSAPIEventCallbackMap', '__mpTitleEditor', 'MP_MENU'];
    names.forEach(function (n) {
      try { objects[n] = dumpObj(window[n]); } catch (e) { objects[n] = { error: String(e && e.message) }; }
    });

    var eventMapKeys = null;
    try {
      var em = window.JSAPIEventCallbackMap;
      eventMapKeys = (em && typeof em === 'object') ? Object.keys(em).slice(0, 60) : null;
    } catch (e) {}

    // 只读实调：官方接口的回执原文（errCb 说什么就报什么）。
    var live = null;
    try {
      live = await new Promise(function (resolve) {
        var settled = false;
        var done = function (v) { if (settled) return; settled = true; resolve(v); };
        try {
          if (!api || typeof api.invoke !== 'function') { done({ ok: false, why: 'no-api' }); return; }
          api.invoke({
            apiName: 'mp_editor_get_isready',
            apiParam: {},
            sucCb: function (res) { done({ ok: true, res: res || {} }); },
            errCb: function (err) { done({ ok: false, why: 'err', err: err }); }
          });
          setTimeout(function () { done({ ok: false, why: 'timeout' }); }, 5000);
        } catch (e) {
          done({ ok: false, why: 'throw', msg: String(e && e.message) });
        }
      });
    } catch (e) { live = { ok: false, why: 'throw', msg: String(e && e.message) }; }

    return {
      ok: true,
      hasApi: !!(api && typeof api.invoke === 'function'),
      apiType: typeof window.__MP_Editor_JSAPI__,
      pm: !!document.querySelector('.rich_media_content .ProseMirror'),
      pmAny: !!document.querySelector('.ProseMirror'),
      title: !!document.querySelector('.title-editor__input .ProseMirror'),
      bodyText: (document.body && document.body.innerText || '').replace(/\s+/g, ' ').slice(0, 80),
      globals: globals,
      apiDump: objects,
      eventMapKeys: eventMapKeys,
      live: live,
      url: String(location.href || '').slice(0, 200)
    };
  } catch (e) {
    return { ok: false, why: 'throw', msg: String(e && e.message) };
  }
}

// 在 MAIN world 里探测 JSAPI 可用性。
//
// 探测内容不止「有没有 API」：真机排查「点了导入，编辑器打开了，正文没进去」
// 时需要知道**页面到底是什么样**——编辑器 DOM 在不在、页面里有没有别的
// 官方全局对象、URL 是什么。这些都写进失败回执，用户/Agent 才能判断
// 是「页面不对」还是「官方接口改名了」。
async function handleEditorApiProbe(tabId) {
  try {
    const id = tabId || await findEditorTabId();
    if (!id) return { ok: false, why: 'no-tab' };
    const results = await chrome.scripting.executeScript({
      target: { tabId: id },
      world: 'MAIN',
      func: probeEditorApiInMainWorld,
    });
    return (results && results[0] && results[0].result) || { ok: false, why: 'no-result' };
  } catch (e) {
    return { ok: false, why: 'error', msg: String(e && e.message) };
  }
}

// 找已打开的公众号编辑器标签页。
async function findEditorTabId() {
  try {
    const tabs = await chrome.tabs.query({ url: 'https://mp.weixin.qq.com/*' });
    const hit = tabs.find(t => /appmsg_edit|appmsg/.test(t.url || ''));
    return hit ? hit.id : (tabs[0] && tabs[0].id);
  } catch (e) {
    return null;
  }
}

// Upload image by injecting function into MAIN world (accesses window.wx.data)
//
// ★ payload 走共享 DOM，不走 args（2026-11-07 修）★
// 旧签名是 args:[payload.dataUrl, payload.mimeType]。data URI 内联稿的图
// base64 后可达 1MB，executeScript 的 args 序列化层直接失败，16 张图全部
// 上传失败 → data URI 原样进编辑器（图全黑 + 3.6MB 插入截断）。content
// script 现在把 dataUrl 写进页面里的 #mp-upload-stage 隐藏节点，这里只传
// mimeType；MAIN world 函数从节点读数据——隔离世界与主世界共享同一个
// document，节点文本没有实际大小限制。
async function handleUploadImage(payload, tabId) {
  try {
    if (!tabId) {
      const tabs = await chrome.tabs.query({ active: true, currentWindow: true, url: 'https://mp.weixin.qq.com/*' });
      tabId = tabs[0]?.id;
    }
    if (!tabId) return { cdnUrl: null };

    const results = await chrome.scripting.executeScript({
      target: { tabId },
      world: 'MAIN',
      func: uploadImageFromStageInMainWorld,
      args: [payload.mimeType]
    });

    const out = results && results[0] ? results[0].result : null;
    if (typeof out === 'string' && out.indexOf('#err:') === 0) {
      return { cdnUrl: null, error: out.slice(5) };
    }
    if (out) return { cdnUrl: out };
    return { cdnUrl: null, error: 'no-result' };
  } catch (e) {
    console.error('[mp-injector] upload error:', e);
    return { cdnUrl: null };
  }
}

// This function runs in MAIN world context
// It's defined here so chrome.scripting can serialize it.
// Reads the dataUrl from the shared-DOM stage node (#mp-upload-stage) that
// the content script filled in — see handleUploadImage for why args are gone.
function uploadImageFromStageInMainWorld(mimeType) {
  return new Promise((resolve) => {
    try {
      var stage = document.getElementById('mp-upload-stage');
      var dataUrl = stage ? (stage.textContent || '') : '';
      if (!dataUrl) { resolve('#err:no-stage'); return; }
      var wxData = (window.wx && window.wx.data);
      if (!wxData) { resolve('#err:no-wx'); return; }
      var token = wxData.t;
      if (!token) {
        var match = window.location.search.match(/[?&]token=([^&]+)/);
        if (match) token = match[1];
      }
      if (!token) { resolve('#err:no-token'); return; }

      var ticket = wxData.ticket || '';
      var ticketId = wxData.ticket_id || '';
      var svrTime = wxData.svr_time || '';

      var byteString = atob(dataUrl.split(',')[1]);
      var ab = new ArrayBuffer(byteString.length);
      var ia = new Uint8Array(ab);
      for (var i = 0; i < byteString.length; i++) ia[i] = byteString.charCodeAt(i);
      var blob = new Blob([ab], { type: mimeType });
      var ext = mimeType.split('/')[1] || 'png';
      var file = new File([blob], 'upload.' + ext, { type: mimeType });

      var fd = new FormData();
      fd.append('id', 'WU_FILE_0');
      fd.append('name', file.name);
      fd.append('type', mimeType);
      fd.append('lastModifiedDate', new Date().toString());
      fd.append('size', String(file.size));
      fd.append('file', file);

      var params = new URLSearchParams({
        action: 'upload_material', f: 'json', scene: '8',
        writetype: 'doublewrite', groupid: '1',
        token: token, lang: 'zh_CN',
        seq: String(Date.now()), t: String(Math.random())
      });
      if (ticketId) params.set('ticket_id', ticketId);
      if (ticket) params.set('ticket', ticket);
      if (svrTime) params.set('svr_time', String(svrTime));

      var xhr = new XMLHttpRequest();
      xhr.open('POST', '/cgi-bin/filetransfer?' + params.toString());
      // 60s：data URI 内联稿的单图 base64 后可达 1MB，慢网 30s 会超时
      // （超时也算上传失败，图就裂）。
      xhr.timeout = 60000;
      xhr.onload = function () {
        try {
          var resp = JSON.parse(xhr.responseText);
          if (resp.base_resp && resp.base_resp.ret === 0 && (resp.cdn_url || resp.content)) {
            resolve(resp.cdn_url || resp.content);
          } else {
            var ret = (resp && resp.base_resp && resp.base_resp.ret);
            var emsg = (resp && resp.base_resp && resp.base_resp.err_msg) || '';
            resolve('#err:ret=' + ret + (emsg ? ':' + emsg : ''));
          }
        } catch (e) { resolve('#err:parse:' + (e && e.message)); }
      };
      xhr.onerror = function () { resolve('#err:net'); };
      xhr.ontimeout = function () { resolve('#err:timeout'); };
      xhr.send(fd);
    } catch (e) { resolve('#err:throw:' + (e && e.message)); }
  });
}

async function fetchImage(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT);

  try {
    const resp = await fetch(url, { signal: controller.signal });
    clearTimeout(timer);

    if (!resp.ok) {
      return { success: false, error: `HTTP ${resp.status}` };
    }

    const contentType = resp.headers.get('Content-Type') || 'application/octet-stream';
    const buffer = await resp.arrayBuffer();
    const base64 = arrayBufferToBase64(buffer);

    return { success: true, dataUrl: `data:${contentType};base64,${base64}`, mimeType: contentType, size: buffer.byteLength };
  } catch (err) {
    clearTimeout(timer);
    return { success: false, error: err.message };
  }
}

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunkSize = 8192;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode.apply(null, chunk);
  }
  return btoa(binary);
}

// ── SW 启动 ──────────────────────────────────────────────
//
// 规则引擎由 importScripts 加载（SW 里没有 module 系统；fill-rules.js 全是顶层
// 纯函数，加载后与本文件的函数同作用域可直接互调）。测试里用垫片等效。
// 相对路径的基准是**worker 自身的脚本 URL**，不是调用者所在目录：
//   Chrome：SW = background/service-worker.js → 'fill-rules.js' 命中
//   Zigzag：SW 由根目录 zigzag-entry.js 用 importScripts 载入 → 基准变成根，
//           相对路径会解析成 /fill-rules.js（不存在）→ 规则引擎静默缺失，
//           draft 抛 ReferenceError: Can't find variable: resolveFillPlan
// 所以两种基准都试一遍；任一成功即可（fill-rules.js 的顶层函数会挂到 global）。
let __fillRulesLoaded = false;
try {
  importScripts('fill-rules.js');
  __fillRulesLoaded = true;
} catch (e) {
  try {
    importScripts('background/fill-rules.js');
    __fillRulesLoaded = true;
  } catch (e2) {
    try { console.error('[pubkit-sw] fill-rules 加载失败：' + (e2 && e2.message)); } catch (_) {}
  }
}
// 加载失败不影响 SW 其余功能：handleDraft 抛 ReferenceError 时由
// onHostMessage / importDraftFile 兜成明确失败（不回 ack、popup 拿到回执）。

// 平台适配层（platform-adapters.js：平台表 + 归一/路由/组装纯函数）。同款双基准
// 试载（Chrome 的 SW 在 background/ 下；Zigzag 由根目录 zigzag-entry.js 用
// importScripts 载入本文件，基准变成根）。它与 fill-rules 同作用域，加载后
// routeForPlatform / composeText / slotForDraft 直接可按名调用。
// 加载失败时微信链路会退化成 queue_failed（槽写不出去），不会静默丢稿。
try {
  importScripts('platform-adapters.js');
} catch (e) {
  try {
    importScripts('background/platform-adapters.js');
  } catch (e2) {
    try { console.error('[pubkit-sw] platform-adapters 加载失败：' + (e2 && e2.message)); } catch (_) {}
  }
}

// 连宿主。宿主没注册时 ensureHostPort 自己兜住（抛错/lastError 都不外溢），
// 拖不垮后面几行——扩展其余功能与宿主在不在无关。
ensureHostPort();

// chrome.alarms 半分钟周期保活：MV3 的 SW 空闲约 30s 就被回收，alarm 能把它
// 唤回来；触发时确保端口在（断了此时重连，顺带让宿主补发 spool 积压）。
// 周期取 30s 是 chrome.alarms 的下限（设计文档写的 20s 低于下限，取最近合法值）。
// alarms API 需要 manifest 的 "alarms" 权限；权限被裁掉时静默跳过（不崩）。
try {
  if (chrome.alarms && chrome.alarms.create) {
    chrome.alarms.create(HOST_KEEPALIVE_ALARM, { periodInMinutes: 0.5 });
    chrome.alarms.onAlarm.addListener(function (alarm) {
      if (alarm && alarm.name === HOST_KEEPALIVE_ALARM) ensureHostPort();
    });
  }
} catch (e) {}

// badge 监听：本地 storage 变更是唯一双方都看得见的信号（content script 在
// 另一个上下文里消费 / 删除槽位）。只关心 pending 槽与失败记录，别的键不重算。
try {
  if (chrome.storage && chrome.storage.onChanged && chrome.storage.onChanged.addListener) {
    chrome.storage.onChanged.addListener(function (changes, area) {
      if (area !== 'local' || !changes) return;
      const keys = Object.keys(changes);
      for (let i = 0; i < keys.length; i++) {
        const k = keys[i];
        if (k === FAILED_KEY || k === 'mp_injector_pending' || k.indexOf(PENDING_SLOT_PREFIX) === 0) {
          updateBadge();
          return;
        }
      }
    });
  }
} catch (e) {}

// SW 可能是被 alarm 唤起或刚重启的：此时 badge 还是旧值，刷一次。
updateBadge();
