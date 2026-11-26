# PubKit 公开测试资产

两套测试：**单元测试**（jsdom + stub chrome API，秒级）和 **E2E 测试**（真实 Chrome 加载真实扩展）。
本文件是公开导出的测试说明；源码 monorepo 的全量测试说明由 mpdesign 工作树维护，
公开导出时用本文件覆盖 `tests/README.md`。

## 环境准备

```bash
cd tests
npm install        # jsdom（单元）+ puppeteer（E2E）
```

E2E 需要本机 Chrome / Chromium，但**不需要真实平台账号**：所有平台域名都会被
`--host-resolver-rules` 指到本地 HTTPS 假服务器。首次运行前先生成本地自签证书
（证书与私钥不随仓库分发）：

```bash
mkdir -p tests/e2e/certs
openssl req -x509 -newkey rsa:2048 -nodes -days 365 \
  -keyout tests/e2e/certs/key.pem -out tests/e2e/certs/cert.pem \
  -subj "/CN=mp.weixin.qq.com" \
  -addext "subjectAltName=DNS:mp.weixin.qq.com"
```

## 一键回归

```bash
cd tests && node run-unit.js     # 单元：62 文件（7 个语法门 + extract + 53 个 t_*.js + ~/.pubkit 家目录隔离守护）
cd tests && node e2e/run-e2e.js  # E2E ：14 个 suite（清单在 tests/e2e/suites.json）
```

也可以 `cd tests && npm test`，等同于 `node run-unit.js`。

## 单元测试

### 基础设施

| 文件 | 覆盖 |
| --- | --- |
| `harness.js` | jsdom + stub `chrome.storage/runtime`，注入 ProseMirror 桩，导出 `makeDom/load/check/checkContains/checkNotContains/summary` |
| `extract.js` | 从**真实的** `content.js` 里按名字抽出函数源码，避免测试与实现漂移 |
| `pubkit-home.js` | `~/.pubkit/{receipts,spool}` 跑前快照 / 跑后比对，守住测试不污染用户家目录 |

### 注入与 DOM 管线

`t_css.js`、`t_cascade.js`、`t_cascade2.js`、`t_cssdecl.js`、`t_svg.js`、`t_svgroot.js`、
`t_outline.js`、`t_warn.js`、`t_smoke.js`、`t_flow.js`、`t_stress.js`、`t_dollar.js`、
`t_datauri.js`、`t_multibg.js`、`t_amp.js`、`t_fo.js`、`t_genspec.js`、`t_probe2.js`、
`t_local_compliance.js`、`t_local.js`、`t_upload.js`、`t_upload2.js`、`t_upload_stage.js`、
`t_inject_contract.js`、`t_inject_route.js`、`t_editor_op.js`、`t_save_draft.js`、
`t_import_ui.js`、`t_boot.js`、`t_title.js`、`t_titlewire.js`

覆盖 CSS 内联化 / 级联裁决、SVG 净化、图片分类与上传、注入路由与迟到落地、
自动存草稿按钮选择、编辑器写入原语、挂载状态机、导入入口与官方按钮规格等。

### 平台、popup 与协议

| 文件 | 覆盖 |
| --- | --- |
| `t_platform_adapters.js` | 平台表（URL / 上限 / 正文模式 / 话题）、别名归一、`composeText`、`routeForPlatform`、产物槽；与 SW 的跨文件逐字锁定 |
| `t_platform_content.js` | 小红书 / X 内容脚本：标题 / 正文 / 图片 / 话题填入与回读、未登录、平台隔离、「只填不发」红线 |
| `t_popup.js` | popup 快速注入、拖拽兜底、平台选择、宿主连接状态、失败台账、weui 令牌与白名单管理 UI |
| `t_sw.js` / `t_sw_draft.js` / `t_sw_import.js` | service worker：上传、宿主端口管理、draft 路由、分槽、badge、外部网页调起入口 |
| `t_router.js` / `t_bridge.js` / `t_bridge_page.js` / `t_bridge_platform.js` | 消息路由；预览页自动按钮（检测保守性、正文/标题提取、三平台回执与路由） |
| `t_fillrules.js` | 规则引擎：标题 / 封面 / 标签 / 图片回退链，xhs 纯文本剥取，不静默截断 |
| `t_limits_sync.js` | `shared/wechat-limits.json` ↔ `content.js` 常量一致性（防白名单双写漂移） |
| `t_controls_impl_gate.js` | 辅助控件接入闸门：`impl:true` 控件数必须为 0，编目规模 49，无 `safety:'PUBLISH'` |

### PubKit Skill、宿主与红线

| 文件 | 覆盖 |
| --- | --- |
| `t_pubkit_skill.js` | `skill/pubkit/`：平台镜像与插件契约逐条对齐、spool v2 组装、原子写、`publish` / `status` / `doctor` / `controls` 与退出码 |
| `t_pubkit_push.js` | `skill/pubkit/lib/shared/push.js`：v2 字段、dataURL 双通道落盘与 src 改写、CLI 退出码、真宿主约定 |
| `t_native_host.js` | native messaging 宿主：Chrome 帧格式、启动扫描补发、ack 才删、ping→pong、半包/坏 JSON、回执隔离 |
| `t_browser_target.js` | `targetBrowser` 定向：payload 接受/拒绝、`push --browser` / `browsers`、每浏览器宿主脚本、双宿主过滤 |
| `t_pubkit_isolation.js` | `~/.pubkit` 家目录隔离的静态守护（三种漏烤回执目录的形状 + 自测） |
| `t_probe_x_publish.js` | X 真机探针的读数与静态红线（探针产出的证据被 `docs/X_DOM_ANALYSIS.md` 引用） |
| `t_ui_render.js` / `t_weui_tokens.js` | 面板 UI 单一渲染入口、CSS 作用域、weui 令牌一致性 |

## E2E 测试

清单由 `tests/e2e/suites.json` 提供（14 个 suite）：

| 文件 | 覆盖 |
| --- | --- |
| `verify2.js` | SW 注册、侧边栏注入、`insertHTML` 落库、清空往返、连点不重复注入、协议相对图片分类 |
| `verify3.js` | 含 `$&` 的 CDN URL、popup 消息类型、协议相对 URL 分类 |
| `verify4.js` | popup 快速注入 → SW 新开编辑器页 → content script 自动注入；原编辑器页不被劫持 |
| `verify5.js` | 侧边栏真实 DOM：微信图跳过、失败图剔除、标题写入、SVG 警告条与净化结果 |
| `verify6.js` | `convertStylesToInline` 落库结果：`<style>` 移除、`@media` / 后代 / 多选择器内联 |
| `verify7.js` | 级联 oracle：用 `getComputedStyle` 逐属性比对浏览器真值与内联结果 |
| `verify11.js` | 面板内嵌化 + 自动调起：真实微信类名假编辑器、工具条按钮、默认展开、storage 兜底自动接收、标题双写 |
| `verify13.js` | 编辑器守卫：六种页面只有编辑器页挂载；工具条定位、窄视口钳制、导入入口与 weui 面板规格 |
| `verify16.js` | 图片链路端到端：分类 → 上传映射 → `<img src>` / `background-image` 替换成微信 CDN |
| `verify20.js` | native messaging 全链路：spool → 真宿主 → SW → 新开编辑器页 → 预览卡 → 自动 / 手动填入 |
| `verify21.js` | 网页自动按钮全链路：兼容预览页 → 浮动按钮 → SW 开编辑器页 → 正文/标题落库 → 自动存草稿恰好一次 |
| `verify23.js` | 小红书 / X 内容脚本 + 「只填不发」红线：标题 / 正文 / 图片 / 话题回读、未登录、平台隔离 |
| `verify24.js` | 三平台入口的平台选择：bridge 与 popup 按所选平台打开发布页；三个域名全指本地假服务器 |
| `verify25.js` | 第三方网页调起入口：白名单、`pubkit:deliver`、错误码、通配 origin、零发布点击 |

## 测试夹具（`tests/fixtures/`）

公开仓库不带 mpdesign 的排版代码。4 个 E2E suite 需要的渲染产物已由 mpdesign
（原 mp-wechat-layout）渲染层**一次性生成并冻结**：

| 文件 | 使用方 | 保留的判据 |
| --- | --- | --- |
| `article-body.html` | `verify11` / `verify16` | `<!--pv-body-->` 边界、`data-block`、`<img>`（含远程图与 mmbiz 图）、`mp-style-type` |
| `preview-wechat.html` | `verify21` | `#pv-preview`、`#pv-zoom-inner`、`.pv-header h1`、`<!--pv-body-->`、平台 meta、公众号标题后缀 |
| `preview-xhs.html` | `verify24` | 同上，小红书平台 meta 与标题后缀 |
| `preview-x.html` | 备用 | 同上，X 平台 meta 与标题后缀 |

夹具来源：mpdesign 渲染层 `render.js` / `renderPage`，merge-base `c08ff2e`，
源仓库 2026-11-26 合并后的版本。文件头记录了生成命令与占位符说明。
**重生成流程**（在 mpdesign 源仓库）：`node .build/gen-public-fixtures.cjs`，
然后重跑 `node tests/e2e/run-e2e.js` 确认 14 个 suite 全绿。公开仓库不含生成器。

## 公开导出不包含什么

- **mpdesign 的 10 个排版单测**：`t_skill_aliases.js`、`t_skill_auto_motion.js`、
  `t_skill_capabilities.js`、`t_skill_check.js`、`t_skill_components.js`、
  `t_skill_freedom.js`、`t_skill_render.js`、`t_skill_spacing.js`、
  `t_skill_validate.js`、`t_tokens_guard.js`。它们由 mpdesign 项目维护；
  公开导出里没有 mpdesign 的排版 skill 目录，也没有 `demo/` 与
  `tests/visual-baseline/`。
- **`t_skill_push.js`**：旧排版入口的测试，公开导出由 `t_pubkit_push.js` 替代。
- **6 个 E2E suite**：`verify9` / `verify12` / `verify15` / `verify17` / `verify18` /
  `verify19`，它们直接依赖 mpdesign 的组件产物或渲染层。
- **`verify22`**：源码内部的 46 分钟全组件注入态审计，不在公开 E2E 清单里，也不随公开导出提供。

## 当前基线

在公开导出目录实跑：

- 单元：**62 文件全过**（7 个语法门 + extract + 53 个 `t_*.js` + `GUARD ~/.pubkit 隔离`），
  合计 **4832 断言**
- E2E：**14 个 suite 全过，792 断言**（verify2 14 / verify3 15 / verify4 30 / verify5 21 /
  verify6 17 / verify7 28 / verify11 29 / verify13 317 / verify16 11 / verify20 38 /
  verify21 30 / verify23 109 / verify24 42 / verify25 91）

> 数字以 `node run-unit.js` 的 `ASSERTIONS:` 行与 `node e2e/run-e2e.js` 的
> `ASSERTIONS:` 行为准；本节的分解行只用于快速判断是否整体少跑了一批。
