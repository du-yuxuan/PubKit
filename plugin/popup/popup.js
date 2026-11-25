// PubKit - Settings Popup
// This is a lightweight settings panel
// The main HTML input happens in the sidebar injected into the editor page

// ── 平台表（**只读镜像**）──────────────────────────────────────
//
// 唯一事实源 = plugin/background/platform-adapters.js（插件后台那份平台契约：
// 平台表 + 归一/组装/路由/产物槽）。popup 是扩展页面，拿不到 background 的
// 模块（那边是 service worker 用 importScripts 加载的脚本），所以这里带一份
// 只读镜像；tests/t_pubkit_skill.js 会把两边的平台 id / 标签 / 发布页 URL
// 逐条比对，改一边不改另一边立刻红。
//
// 三个平台都是**只填不发**：插件把内容填进发布页就停，发布永远由用户自己点
// （popup 快速注入不自动存草稿；只有 Skill 预览页的导入按钮要求存草稿）。
const PLATFORMS = [
  { id: 'wechat', label: '微信公众号', short: '微信', url: null },
  { id: 'xhs', label: '小红书', short: '小红书', url: 'https://creator.xiaohongshu.com/publish/publish?target=image' },
  { id: 'x', label: 'X', short: 'X', url: 'https://x.com/compose/post' }
];

// 当前选中的平台（默认公众号）。popup 里的三个入口——快速注入、拖拽稿件、
// 打开发布页——都按它走。
let currentPlatform = 'wechat';

function platformSpec(id) {
  for (const p of PLATFORMS) if (p.id === id) return p;
  return PLATFORMS[0];
}

// ── 扩展 ID 发现：生成「已填好 ID」的接入代码 ───────────────
//
// 第三方网页没法读本地文件，所以 ID 的发现要落在**复制粘贴**这一步：
// popup 知道自己的 chrome.runtime.id，直接生成一段能用的 JS，用户粘到
// 自己的页面脚本里即可。纯函数（不碰 DOM / chrome），单测可直接打。
function buildIntegrationSnippet(extensionId) {
  const id = String(extensionId || '').trim() || '<扩展 ID 不可用>';
  return [
    '// PubKit 接入片段（由 PubKit popup 生成，扩展 ID 已填好）',
    '// 1) 在 PubKit popup 的「外部网页调起」里加入本页 origin（默认拒绝一切）。',
    '// 2) 在需要发送的地方调用 sendToPubkit(draft, callback)。',
    'var PUBKIT_EXTENSION_ID = ' + JSON.stringify(id) + ';',
    '',
    'function sendToPubkit(draft, callback) {',
    '  chrome.runtime.sendMessage(PUBKIT_EXTENSION_ID, {',
    '    type: "pubkit:deliver",',
    '    payload: draft',
    '  }, function (resp) {',
    '    var err = chrome.runtime.lastError;',
    '    callback({ resp: resp || null, error: err ? err.message : null });',
    '  });',
    '}',
    '',
    '// 示例（v2 稿件）：',
    '// sendToPubkit({',
    '//   version: 2, platform: "xhs", id: "my-tool-" + Date.now(),',
    '//   title: "文章标题", html: "<p>正文第一段</p>",',
    '//   cover: null, images: [], tags: []',
    '// }, console.log);'
  ].join('\n');
}

// execCommand 兜底：navigator.clipboard 在个别派生内核 / 旧环境里可能缺席，
// 或写入被权限策略拒绝。用临时 textarea + execCommand('copy')，失败返回 false。
function fallbackCopyText(text) {
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.top = '-9999px';
    document.body.appendChild(ta);
    ta.select();
    const ok = (typeof document.execCommand === 'function')
      ? document.execCommand('copy') : false;
    document.body.removeChild(ta);
    return ok === true;
  } catch (e) {
    return false;
  }
}

// 复制文本；成功/失败都回调一次（cb(boolean)）。剪贴板 API 返回 Promise，
// 失败时自动退到 execCommand 兜底。
function copyTextToClipboard(text, cb) {
  let done = false;
  const finish = (ok) => {
    if (done) return;
    done = true;
    cb(ok === true);
  };
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard
        && typeof navigator.clipboard.writeText === 'function') {
      const p = navigator.clipboard.writeText(String(text));
      if (p && typeof p.then === 'function') {
        p.then(() => finish(true), () => finish(fallbackCopyText(String(text))));
      } else {
        finish(true);
      }
      return;
    }
  } catch (e) {
    // 落到下面的兜底
  }
  finish(fallbackCopyText(String(text)));
}

document.addEventListener('DOMContentLoaded', () => {
  const quickHtml = document.getElementById('quickHtml');
  const quickTitle = document.getElementById('quickTitle');
  const quickInjectBtn = document.getElementById('quickInjectBtn');
  const openEditorBtn = document.getElementById('openEditorBtn');
  const clearCacheBtn = document.getElementById('clearCacheBtn');
  const cacheCount = document.getElementById('cacheCount');

  // ── 平台选择器 ────────────────────────────────────────────────
  //
  // 选中态存在按钮的 aria-pressed 上（HTML 里的初值 = 微信）。popup 会被
  // 重新初始化（DOMContentLoaded 重派发），所以初值从 DOM 读，不写死——
  // 写死会把用户刚选的平台打回微信。
  const platformButtons = Array.from(document.querySelectorAll('.mpi-platform'));
  const platformHint = document.getElementById('mpi-platforms-hint');
  const openEditorDesc = document.getElementById('mpi-open-editor-desc');

  function selectPlatform(id) {
    const spec = platformSpec(id);
    currentPlatform = spec.id;
    for (const b of platformButtons) {
      b.setAttribute('aria-pressed',
        b.getAttribute('data-platform') === currentPlatform ? 'true' : 'false');
    }
    if (platformHint) {
      platformHint.textContent = spec.id === 'wechat'
        ? '插件只把内容填进编辑器，不自动存草稿；发布由你自己点。'
        : '插件只把内容填进' + spec.label + '发布页；发布由你自己点。';
    }
    if (openEditorDesc) {
      openEditorDesc.textContent = spec.id === 'wechat'
        ? '不在编辑器时先打开公众号编辑器'
        : '打开' + spec.label + '发布页';
    }
  }

  for (const b of platformButtons) {
    b.addEventListener('click', () => selectPlatform(b.getAttribute('data-platform')));
  }
  const initialPressed = platformButtons.find(
    (b) => b.getAttribute('aria-pressed') === 'true');
  selectPlatform(initialPressed ? initialPressed.getAttribute('data-platform') : 'wechat');

  // Load cached settings
  chrome.storage.local.get(['mp_injector_uploaded_images'], (result) => {
    const cache = result['mp_injector_uploaded_images'] || {};
    const count = Object.keys(cache).length;
    cacheCount.textContent = `已缓存 ${count} 张图片`;
  });

  // Quick inject from popup
  quickHtml.addEventListener('input', () => {
    quickInjectBtn.disabled = !quickHtml.value.trim();
  });

  quickInjectBtn.addEventListener('click', async () => {
    const html = quickHtml.value.trim();
    if (!html) return;

    // 按所选平台投递：
    //   · 公众号 → mpImport（SW 的 handleImport：新开带 token 的编辑器页，
    //     正文按 HTML 原文填入）；
    //   · 小红书 / X → importDraftFile（SW 的 handleDraft：按平台路由到各自
    //     的发布页，正文按平台规则组装成纯文本）。
    // 两条路都由 service worker 独家实现，popup 只负责把内容变成消息。
    const spec = platformSpec(currentPlatform);
    const title = (quickTitle.value || '').trim();
    const message = spec.id === 'wechat'
      ? { type: 'mpImport', payload: { html: html, title: title } }
      : {
        type: 'importDraftFile',
        payload: {
          version: 2,
          platform: spec.id,
          html: html,
          title: title,
          cover: null,
          images: [],
          tags: []
        }
      };

    // 交给 service worker 的 mpImport 处理。
    //
    // 为什么不在 popup 里直接做：那条路要处理「新开编辑器标签页（URL 带 token）
    // → 把产物投给它 → 它的 content script 自动注入」，
    // 而 service worker 里已经有一份完整实现。两处各写一份必然漂移——所以只留一份。
    //
    // 注意：**不复用**已打开的编辑器页——用户可能正在编辑别的文章，
    // 把新内容追加进去会毁掉他正在写的东西。
    chrome.runtime.sendMessage(message, (resp) => {
      if (chrome.runtime.lastError) {
        alert('无法连接到扩展后台，请重试');
        return;
      }
      const r = resp || {};
      if (!r.ok && r.reason === 'no_token') {
        alert('⚠ ' + (r.detail || '没有找到公众号后台的登录凭据，请先登录并打开一次公众号后台。'));
        return;
      }
      if (!r.ok && r.reason === 'unsupported_platform') {
        // 平台不支持的文案**用服务端返回的 detail**：哪个平台没接入这件事
        // 只有插件侧知道，写死一份文案只会说错。
        alert('⚠ ' + (r.detail || '这个平台还没接入。'));
        return;
      }
      if (r.ok && (r.reason === 'injected' || r.reason === 'queued')) {
        quickHtml.value = '';
        quickTitle.value = '';
        quickInjectBtn.disabled = true;
        alert(r.reason === 'injected'
          ? '✓ 已注入编辑器正文'
          // detail 里可能带着「未找到登录凭据，编辑器可能要求重新登录」的提示，
          // 那句话要透出来，否则用户只看到「正在注入」而不知道要去登录。
          : (r.detail || '已打开新的编辑器标签页，内容会自动注入。'));
        // **不自动关闭 popup**。
        //
        // 想过程：注入完成后自动关掉确实体验更好（popup 正好挡在编辑器前面），
        // 但代价是**关掉的时机很难做对**：
        //   · window.close() 会立刻销毁 target，调用方（popup 自己的回调、
        //     以及依赖 popup 存活的测试）可能拿不到结果；
        //   · chrome.windows.remove 在某些环境下会把整个浏览器窗口关掉。
        // 而且 popup 里的结果提示（✅ 已注入 / 已排队…）用户要看一眼才放心，
        // 自动关掉反而可能错过。
        //
        // 所以保留 popup，由用户点 × 关。内容已经进编辑器了，popup 在不在
        // 不影响结果。
        return;
      }
      if (r.ok && r.reason === 'duplicate') {
        alert('ⓘ ' + (r.detail || '这篇稿件此前已经送进去了，不重复开页。'));
        return;
      }
      if (r.ok && r.reason === 'sidebar_only') {
        quickHtml.value = '';
        quickTitle.value = '';
        quickInjectBtn.disabled = true;
        alert('⚠ HTML 已填入面板，请打开编辑器点「注入到正文」');
        return;
      }
      if (r.ok && r.reason === 'legacy') {
        // 旧版 content script：只回了 {success}，内容可能只填进了面板。
        // 属**部分成功**——提示用户去编辑器确认，而不是报失败。
        quickHtml.value = '';
        quickTitle.value = '';
        quickInjectBtn.disabled = true;
        alert('⚠ 编辑器插件为旧版，已把内容送过去，请到编辑器确认正文');
        return;
      }
      alert('注入失败：' + (r.detail || '未知原因'));
    });
  });

  // Open the publish page of the selected platform
  //
  // 公众号：已有编辑器页就聚焦它，否则新开一个**带 token**的编辑器页
  // （少了 token 微信会跳「请重新登录」，正文区永远不渲染——真机实测
  // ProseMirror 数量为 0）。
  //
  // 小红书 / X：它们的发布页 URL 是固定的，登录态由页面自己判
  // （没有登录就跳登录页，插件不猜、也不拦在开页之前）。
  openEditorBtn.addEventListener('click', async () => {
    const spec = platformSpec(currentPlatform);

    if (spec.id !== 'wechat') {
      // 匹配模式按 Chrome 的写法：<scheme>://<host>/*（不能用裸 '*' 当 scheme）。
      const u = new URL(spec.url);
      const pattern = u.protocol + '//' + u.host + '/*';
      const tabs = await chrome.tabs.query({ url: pattern });
      const base = spec.url.split('?')[0];
      const existing = (tabs || []).find((t) => (t.url || '').indexOf(base) === 0);
      if (existing) {
        chrome.tabs.update(existing.id, { active: true });
        return;
      }
      chrome.tabs.create({ url: spec.url });
      return;
    }

    const tabs = await chrome.tabs.query({ url: 'https://mp.weixin.qq.com/*' });

    // 只认**真正的编辑器页**：`/cgi-bin/appmsg` + `t=media/appmsg_edit`。
    // 之前只匹配 `appmsg_edit_v2`，会漏掉 `appmsg_edit&type=77&appmsgid=...`
    // 这种形态（改已有文章时就是这个 URL）。
    const isEditor = (u) => /\/cgi-bin\/appmsg(\?|$)/.test(u) && /[?&]t=media\/appmsg_edit/.test(u);
    const editorTab = tabs.find(t => isEditor(t.url || ''));

    if (editorTab) {
      chrome.tabs.update(editorTab.id, { active: true });
      return;
    }

    // 打开新的编辑器页。
    //
    // URL **必须带 token**：微信的编辑器页少了 token 会跳「请重新登录」，
    // 正文区永远不渲染（真机实测：ProseMirror 数量为 0）。token 从任意已
    // 打开的 mp 页面 URL 里取——后台主页、草稿箱都带 `token=` 参数。
    const token = (() => {
      const src = tabs.find(t => /appmsg_edit/.test(t.url || '')) || tabs[0];
      const m = src ? (src.url || '').match(/[?&]token=([^&]+)/) : null;
      return m ? decodeURIComponent(m[1]) : '';
    })();
    const base = 'https://mp.weixin.qq.com/cgi-bin/appmsg?t=media/appmsg_edit_v2&action=edit&isNew=1&type=10';
    const url = token ? base + '&token=' + encodeURIComponent(token) + '&lang=zh_CN' : base;
    chrome.tabs.create({ url });
  });

  // Clear upload cache
  clearCacheBtn.addEventListener('click', async () => {
    if (!confirm('确定要清空所有图片上传缓存吗？')) return;
    await chrome.storage.local.remove('mp_injector_uploaded_images');
    cacheCount.textContent = '已缓存 0 张图片';
  });

  // ── 稿件文件兜底：拖拽 / 点选 → importDraftFile（Task 8）──
  //
  // 与 native messaging 走**完全相同**的 SW 路由（importDraftFile → handleDraft）：
  // 规则计划、图片归一、分槽开页全部复用，popup 只负责把文件内容变成消息。
  // 文件形态两种：
  //   ① v2 JSON（version===2）：原样转发——platform/title/images 等字段规则引擎
  //      要用，一个都不能改（稿件自带哪个平台就投哪个平台）；
  //   ② 其余（裸 HTML、旧版 JSON、坏 JSON）：包成 v2 稿件再发，**平台取当前
  //      选中的那个**（裸 HTML 没有平台信息，用户在上面选的就是意图）。
  const dropZone = document.getElementById('mpi-drop-zone');
  const fileInput = document.getElementById('mpi-file-input');
  const dropStatus = document.getElementById('mpi-drop-status');
  const hostStatus = document.getElementById('mpi-host-status');
  const failedRow = document.getElementById('mpi-failed-row');
  const failedStatus = document.getElementById('mpi-failed-status');

  // 宿主连接状态（Task 5 的 hostStatus 消息）。同步回执：SW 那边全是模块级变量。
  // 「未注册宿主」是正常状态（用户没装/没起 Agent）——文案要说清兜底入口在下面，
  // 而不是报错。
  chrome.runtime.sendMessage({ type: 'hostStatus' }, (resp) => {
    const r = resp || {};
    hostStatus.textContent = r.connected
      ? '已连接' + (r.build ? '（' + r.build + '）' : '')
      : '未连接（未注册宿主）';
    // 纯展示状态：CSS 用它给状态行画绿/灰小圆点；文案契约不变。
    hostStatus.setAttribute('data-state', r.connected ? 'ok' : 'off');
  });

  // 失败台账（Task 5 的 mp_injector_failed，badge '!' 的数据源）：上篇稿件为什么
  // 没进去，就地显示。**只读不写**——清理由是 SW 在成功路径做的（popup 写会和
  // SW 竞态）；成功后重读一次即可（见 renderDropReceipt）。
  function refreshFailedLedger() {
    chrome.storage.local.get(['mp_injector_failed'], (result) => {
      const failed = (result && result['mp_injector_failed']) || null;
      failedRow.hidden = !failed;
      failedStatus.textContent = failed
        ? '上篇稿件未能送入：' + (failed.detail || failed.reason || '未知原因')
          + '（' + (failed.reason || 'unknown') + '）'
        : '';
    });
  }
  refreshFailedLedger();

  // 回执渲染（与 mpImport 的文案映射同风格：每个 reason 一句自解释的话）。
  function renderDropReceipt(resp) {
    const r = resp || {};
    const spec = platformSpec(currentPlatform);
    if (r.ok && r.reason === 'queued') {
      // 缺省 autoInject=true：SW 打开发布页后正文会自动填入；只有稿件显式
      // autoInject:false 时才退回预览卡、等用户点「一键填入」。
      dropStatus.textContent = spec.id === 'wechat'
        ? '已打开编辑器，内容会自动填入'
        : '已打开' + spec.label + '发布页，内容会自动填入';
      refreshFailedLedger();
      return;
    }
    if (r.ok && r.reason === 'duplicate') {
      dropStatus.textContent = r.detail || '这篇稿件此前已经送进去了，不重复开页。';
      return;
    }
    if (!r.ok && r.reason === 'no_token') {
      dropStatus.textContent = '⚠ 请先登录公众号后台：在同一个浏览器里打开一次 mp.weixin.qq.com，再拖入稿件。';
      return;
    }
    if (!r.ok && r.reason === 'unsupported_platform') {
      // 平台不支持的文案**用服务端返回的 detail**：哪个平台没接入这件事
      // 只有插件侧知道，写死一份文案只会说错（G2 遗留项）。
      dropStatus.textContent = r.detail || '这个平台还没接入。';
      return;
    }
    if (!r.ok && r.reason === 'empty') {
      dropStatus.textContent = '文件里没有可注入的内容';
      return;
    }
    dropStatus.textContent = '送入失败：' + (r.detail || r.reason || '未知原因');
  }

  function sendDraftFile(file) {
    dropStatus.textContent = '正在读取 ' + (file.name || '文件') + ' …';
    const reader = new FileReader();
    reader.onload = () => {
      const text = String(reader.result || '');
      let payload = null;
      try {
        const parsed = JSON.parse(text);
        if (parsed && typeof parsed === 'object' && parsed.version === 2) payload = parsed;
      } catch (e) {
        // 不是 JSON（裸 HTML）或坏 JSON：走包装分支。
      }
      if (!payload) {
        payload = {
          version: 2,
          platform: platformSpec(currentPlatform).id,
          html: text,
          title: ''
        };
      }
      chrome.runtime.sendMessage({ type: 'importDraftFile', payload: payload }, (resp) => {
        if (chrome.runtime.lastError) {
          dropStatus.textContent = '无法连接到扩展后台，请重试';
          return;
        }
        renderDropReceipt(resp);
      });
    };
    reader.onerror = () => {
      dropStatus.textContent = '文件读取失败：' + (file.name || '未知文件');
    };
    reader.readAsText(file);
  }

  // dragover 只要 preventDefault：不拦的话浏览器默认行为是直接打开/跳转到该文件，
  // drop 事件根本不派发。**不碰计数器**——dragover 在拖拽过程中会反复触发
  // （浏览器每隔几百毫秒发一次），计进去计数器永远归不了零。
  dropZone.addEventListener('dragover', (e) => e.preventDefault());
  // dragenter 才计数：每进入一个元素触发一次（子元素的 enter 会冒泡上来），
  // 与 dragleave 一一对应。指针在拖放区里移到子元素上时，浏览器交替派发
  // enter（子）/ leave（区）——「一 dragleave 就撤高亮」会让指针每越过一条
  // 子元素边界就闪一下；计数归零才意味着真正离开了拖放区。
  let dragDepth = 0;
  dropZone.addEventListener('dragenter', (e) => {
    e.preventDefault();
    dragDepth++;
    dropZone.classList.add('is-dragover');
  });
  dropZone.addEventListener('dragleave', () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) dropZone.classList.remove('is-dragover');
  });
  dropZone.addEventListener('drop', (e) => {
    e.preventDefault();
    dragDepth = 0;
    dropZone.classList.remove('is-dragover');
    const files = e.dataTransfer && e.dataTransfer.files;
    if (files && files[0]) sendDraftFile(files[0]);
  });
  // 「或点击选择文件」：拖放区即按钮，隐藏的 file input 承接真实选择器。
  dropZone.addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', () => {
    if (fileInput.files && fileInput.files[0]) sendDraftFile(fileInput.files[0]);
    // 选中后重置 value：浏览器只在 value **变化**时派发 change，不重置的话
    // 同一个文件第二次选不会触发（用户以为点了没反应）。
    fileInput.value = '';
  });

  // 拖到拖放区之外也要拦：不拦的话浏览器默认把文件**导航进 popup**（整个面板变成
  // 文件查看器，UI 没了）。只对拖放区以外的目标生效——区内的 drop 由上面的处理器
  // 自己 preventDefault 并消费。
  document.addEventListener('dragover', (e) => {
    if (!dropZone.contains(e.target)) e.preventDefault();
  });
  document.addEventListener('drop', (e) => {
    if (!dropZone.contains(e.target)) e.preventDefault();
  });

  // ── 外部网页调起白名单 ───────────────────────────────────
  //
  // 第三方网页（manifest 的 externally_connectable）可以把一篇 v2 稿件投进
  // 发布页，但**默认全部拒绝**：SW 的闸门是 chrome.storage.local 的
  // `pubkitExternalOrigins`，键不存在 / 空数组 = 谁都不许调起。
  // 这里就是那个白名单的管理 UI——列出、删除、添加，一个小区块，不撑成面板。
  //
  // 规范化与校验**不在这份文件里做第二套**：popup 把原始字符串发给 SW
  // （normalizeExternalOrigin 消息），用 SW 里那一份实现（与运行时闸门
  // isExternalOriginAllowed 的条目解析同源）。两份解析必然漂移，而漂移的
  // 表现是「popup 说加进去了、SW 永远不命中」——用户看到白名单里躺着一条
  // 永远不生效的条目，还以为是插件的 bug。
  const EXTERNAL_ORIGINS_KEY = 'pubkitExternalOrigins';
  const extEmpty = document.getElementById('mpi-ext-empty');
  const extEmptyDesc = document.getElementById('mpi-ext-empty-desc');
  const extList = document.getElementById('mpi-ext-list');
  const extInput = document.getElementById('mpi-ext-input');
  const extAddBtn = document.getElementById('mpi-ext-add-btn');
  const extStatus = document.getElementById('mpi-ext-status');

  // 读当前白名单。storage 里被写坏（不是数组）时按空处理——与 SW 的闸门
  // 同一个口径，否则面板显示着三条、SW 却当空的，用户完全没法排查。
  function readExternalOrigins(cb) {
    chrome.storage.local.get([EXTERNAL_ORIGINS_KEY], (result) => {
      const list = (result && Array.isArray(result[EXTERNAL_ORIGINS_KEY]))
        ? result[EXTERNAL_ORIGINS_KEY]
        : [];
      cb(list);
    });
  }

  // 渲染：空白名单时那句醒目提示 + 每条一个删除按钮。
  // 用 textContent 而不是 innerHTML 拼条目——条目是用户自己输进去的串，
  // 拼 HTML 就等于给 XSS 开了门（popup 是扩展页面，权限比普通网页大）。
  function renderExternalOrigins(list) {
    const entries = (list || []).filter((x) => typeof x === 'string' && x.trim());
    extEmpty.hidden = entries.length > 0;
    extEmptyDesc.hidden = entries.length > 0;
    extList.textContent = '';
    for (const entry of entries) {
      const row = document.createElement('div');
      row.className = 'mpi-ext-item';
      const label = document.createElement('span');
      label.className = 'mpi-ext-item-origin';
      label.textContent = entry;
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'btn btn-danger';
      del.textContent = '删除';
      del.addEventListener('click', () => {
        readExternalOrigins((cur) => {
          chrome.storage.local.set(
            { [EXTERNAL_ORIGINS_KEY]: cur.filter((x) => x !== entry) },
            () => renderExternalOrigins(
              (cur || []).filter((x) => x !== entry)));
        });
      });
      row.appendChild(label);
      row.appendChild(del);
      extList.appendChild(row);
    }
  }

  readExternalOrigins(renderExternalOrigins);

  // 添加：先发去 SW 规范化，通过了才写 storage。
  // 输入框清空 + 状态行给反馈（成功/失败都要说，失败了用户才知道要改什么）。
  function addExternalOrigin() {
    const raw = extInput.value;
    extStatus.textContent = '正在校验 …';
    chrome.runtime.sendMessage({ type: 'normalizeExternalOrigin', raw: raw }, (resp) => {
      if (chrome.runtime.lastError) {
        extStatus.textContent = '无法连接到扩展后台，请重试';
        return;
      }
      const r = resp || {};
      if (!r.ok || !r.entry) {
        extStatus.textContent = '⚠ ' + (r.detail || '这个字符串不是合法的 origin');
        return;
      }
      readExternalOrigins((cur) => {
        if (cur.indexOf(r.entry) >= 0) {
          extStatus.textContent = 'ⓘ ' + r.entry + ' 已经在白名单里了';
          return;
        }
        const next = cur.concat([r.entry]);
        chrome.storage.local.set({ [EXTERNAL_ORIGINS_KEY]: next }, () => {
          extInput.value = '';
          extStatus.textContent = '✓ 已添加 ' + r.entry;
          renderExternalOrigins(next);
        });
      });
    });
  }

  extAddBtn.addEventListener('click', addExternalOrigin);
  // 回车也能加：这是个输入框，用户天然会试回车。
  extInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      addExternalOrigin();
    }
  });

  // ── 扩展 ID 发现：显示 ID + 一键复制接入代码 ─────────────────
  //
  // 第三方网页读不了本地文件（`~/.pubkit/extension-id` 只服务本地软件 /
  // Agent），所以网页侧的摩擦靠这里消：把 chrome.runtime.id 直接填进一段
  // 可用的 sendToPubkit 片段，用户粘到自己的页面脚本里即可。
  const extIdEl = document.getElementById('mpi-ext-id');
  const extCopyBtn = document.getElementById('mpi-ext-copy-btn');
  const extCopyStatus = document.getElementById('mpi-ext-copy-status');
  const extensionId = (() => {
    try { return (chrome.runtime && chrome.runtime.id) || ''; } catch (e) { return ''; }
  })();
  if (extIdEl) {
    extIdEl.textContent = extensionId || '（当前环境取不到扩展 ID）';
  }
  if (extCopyBtn) {
    extCopyBtn.addEventListener('click', () => {
      const snippet = buildIntegrationSnippet(extensionId);
      extCopyStatus.textContent = '正在复制 …';
      copyTextToClipboard(snippet, (ok) => {
        extCopyStatus.textContent = ok
          ? '✓ 已复制接入代码（扩展 ID 已填好），粘到你的网页脚本里即可'
          : '⚠ 复制失败：请手动选中上面的扩展 ID，或从 docs/INTEGRATION.md 的示例里填';
      });
    });
  }

});
