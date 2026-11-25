# PubKit 测试资产

两套测试：**单元测试**（jsdom + stub chrome API，秒级）和 **E2E 测试**（真实 Chrome 加载真实扩展）。
文档导航与整体结构见仓库根 [`README.md`](../README.md)；微信边界见 [`docs/WECHAT_LIMITS.md`](../docs/WECHAT_LIMITS.md)。

> 本文是**测试资产的唯一说明**：每个文件的覆盖点只在这里维护，其它文档引用本文，不再复制一份。

## 环境准备

```bash
cd tests
npm install        # jsdom（单元）+ puppeteer（E2E）
```

## 一键回归

```bash
cd tests && node run-unit.js     # 单元：72 项（含 7 个语法门 + extract + 63 个测试文件 + ~/.pubkit 家目录隔离守护）
cd tests/e2e && node run-e2e.js  # E2E ：20 个 suite（verify2–verify25，其中无 verify14；2026-11-25 实跑 20 过 / 0 failed）
```

也可以 `cd tests && npm test`，等同于 `node run-unit.js`。

## 单元测试

| 文件 | 覆盖 |
| --- | --- |
| `harness.js` | jsdom + stub `chrome.storage/runtime`，注入 ProseMirror 桩，导出 `makeDom/load/check/checkContains/checkNotContains/summary` |
| `extract.js` | 从**真实的** `content.js` 里按名字抽出函数源码，避免测试与实现漂移 |
| `t_css.js` | `convertStylesToInline`：`<style>` 展平、`@media`、嵌套、优先级 |
| `t_cascade.js` | 级联的源码顺序部分：同名属性后规则覆盖前规则、`@media` 覆盖、未命中元素不加 style |
| `t_cascade2.js` | 级联裁决：specificity（id/class/元素/通配/后代/伪类/`:not()`/`:is()`）、`!important` 四层层级与标记回写、简写展开为 longhand 且不残留简写键 |
| `t_cssdecl.js` | 声明解析 / 序列化 |
| `t_svg.js` | `sanitizeSVG`：`id`/`class`/`href`/`defs` 剥离、`<text>` 包 `<tspan leaf>` |
| `t_svgroot.js` | `<svg>` 根元素自身禁用属性剥离；`foreignObject` 内嵌套 `<svg>` 不误改 |
| `t_outline.js` | SVG 元素 `style="outline:none"` 注入与去重 |
| `t_warn.js` | `warnSVGPitfalls`：`width=100%`、`max-width`、负 `margin-left`、`position` 无 flex、无限动画 |
| `t_smoke.js` | content.js 整体加载无异常 |
| `t_flow.js` | 注入 / 清空往返流程 |
| `t_upload.js` / `t_upload2.js` | 图片分类与上传分支：图片区展开 / 列表行数 / 徽标文案（已上传、失败）、无本地图时操作条隐藏、上传成功后 `<img>` 的 data: 被换成 CDN 地址（base64 痕迹消失、前后文保留）、上传失败的图被剔掉而注入按钮仍可点、混合输入（远程 / 本地相对路径 / data:）三类各归一行、有本地图待处理时注入禁用、点「跳过本地」后解禁并收起操作条、注入后编辑器里一个 `<img>` 都不剩（下载或上传失败的、跳过本地的一并被剔），18 断言 |
| `t_upload_stage.js` | 兆级 dataUrl 上传走共享 DOM 交接（消息体不带 dataUrl、stage 节点建/清）、注入前守卫拦住未替换的 data: 图（2026-11-07 真机事故回归），11 断言 |
| `t_local.js` | 本地图片识别与跳过 |
| `t_bridge.js` | content ↔ background 消息桥 |
| `t_bridge_page.js` | **网页自动按钮入口**（`plugin/page/bridge.js`）：预览页（`#pv-preview` + `#pv-zoom-inner`）自动挂 Shadow DOM 按钮、普通页/半套结构零注入、正文取 `#pv-zoom-inner` 并剥掉 `<!--pv-body-->` 标记（字面量与 `push.js` 的导出逐字比对）、标题取 `.pv-header h1`（回退 `document.title` 去后缀）、点击发 `mpImport` + `saveDraft:true`、飞行中禁用/响应恢复、`queued`/`injected`/`no_token`/`lastError`/同步抛错五类回执、重复执行只有一个 host、空正文报错且不发送，75 断言 |
| `t_bridge_platform.js` | 同一个 bridge 的**三平台**回归（`t_bridge_page.js` 只管默认的公众号那条）：平台选择器三个按钮（微信 / 小红书 / X，`aria-pressed` 表选中态、默认微信、`role=group` + `aria-label=目标平台`）、主按钮文案随平台变（微信仍是「导入到公众号编辑器」——既有契约不动）、**路由**（微信 → `mpImport` 带 `saveDraft:true` 与 `platform`；小红书 / X → `importDraftFile` v2 稿件，`platform` 随消息走且**不带** `saveDraft`）、五类回执（`queued`/`injected`/`duplicate` 用服务端 detail/`no_token`/`unsupported_platform` **用服务端 detail 不写死文案**/`lastError`/同步抛错）、空正文不发送、普通页不注入、**DOM 顺序**（主按钮必须是 shadow root 里第一个 `button`——单测与 E2E 都按 `querySelector('button')` 取）、源码层锁定 bridge 的平台 id 集合与 `plugin/background/platform-adapters.js` 一致，57 断言 |
| `t_pubkit_skill.js` | **`skill/pubkit/`（发布编排 Skill）**：平台规则镜像与插件平台契约逐条对齐（id / 标签 / 发布页 URL / 各项上限 / 是否要 token / 别名表，popup 那份镜像用正则从 `popup.js` 解析出来比对）、**`skill/mp-wechat-layout/lib/push.js` 的 `SUPPORTED_PLATFORMS` 仍是 `wechat,xhs`**（旧排版入口不许被顺手扩成三平台）、spool v2 稿件组装（版本号 / 平台 / id / 标题回退 / 正文按 `pv-body` 标记剥取 / cover / tags 去重去 `#` / `targetBrowser` / **字段顺序** / 产物文件名 `<id>-<platform>.json`）、原子写（资产真落盘、无 `.tmp` 残留、零 Base64、图片路径绝对化）、CLI 行为（publish 打文件与 `--spec` 两种入口、旗标覆盖 spec、平台与浏览器 slug 不认识退 1、稿件级错误退 2、status / doctor 的 JSON 与退出码），686 断言 |
| `t_probe_x_publish.js` | **`tools/probe-x-publish.js`（产出真机证据的探针工具）的行为覆盖**：这个探针的读数就是 `docs/X_DOM_ANALYSIS.md` 与 `docs/REAL_DOM_PROBE.md` 引用的**证据本身**，而它曾在仓库里零覆盖（语法闸门只盖 `plugin/` 六个文件）——判据悄悄坏掉，下游两篇文档会一起错且没人发现。jsdom 里造假发布页（contenteditable composer + 若干 `role="progressbar"` 环，按 `data-box` 伪造矩形）把探针原样 eval 进去，跑 `window.__xProbe.writeTest()` 逐级回读：**字数环取的是最近那个**（远的环 `valuenow=99` 排在 DOM 前面、近的环 `0` 在后面，必须取到 `0`——取到 99 就是把「还差多少字」算成已在超限边缘）、`ringVerdict` 三级判定（一致 / X 不认这段文字 / 编辑器未注册）、15 字 → 期望 5 且环读 5 时 `agree`、环读 9 时 `agree=false`（真机上 `insertText` 的形态：DOM 有字而 X 不认）、没有环时 `found=false` 但 `expected` 仍按 `floor(len/280*100)` 算得出（没环不等于没结论，只是缺真机佐证）、`firstWorkingLevelIsStaleCriterion === true`（防有人把已被真机作废的降级字段又当结论引用）、以及源码层红线（探针里没有任何 `.click(`——不许代点发布）。**字数环取法分三层**（`readCharRing`，L1 优先）：L1 `[data-testid="countdown-circle"] [role="progressbar"]`（真机编目的稳定标记，20×20，**正文非空才出现**），L1 没命中才走 L2 距离兜底，两层都没中就 `found=false` + 明确 reason。场景 F（L1 优先于距离）：页面上同时放 600×3 加载条（`valuenow=99`）和 `countdown-circle` 下的 20×20 字数环（`valuenow=5`），**故意让加载条在距离上更近**（dy=348 vs 字数环 dy=460）——裸距离法会选中加载条再被尺寸否决判 `found=false`；断言取到的是字数环、`strategy==='scoped'`、且 `nearest.ring` 记的确是加载条（证明 L1 不是靠距离赢的）。场景 G（只有加载条，复刻空框）：字数环正文非空才出现，空框时页面上只有那条 600×3 加载条；必须 `found===false`、reason 正是「只找到顶部加载条，字数环未渲染（正文为空？）」、`ariaValueNow===null`（不冒充实数读数）、`expected` 仍按 `floor(len/280*100)` 算得出。场景 H（L1 里混进 ≤4px 的）：`countdown-circle` 底下放一条 600×3 的也不认——尺寸否决对 L1 同样生效，不能因为带对了 testid 就认（这条是写测试的人自己加的，不在原始需求里）。除场景之外还有**静态守卫共 10 条**（源码层不许回退的判据）：旧判据注释已删、Post 解禁不是有效信号、`readCharRing` 存在、`writeTest` 仍在、`firstWorkingLevelIsStaleCriterion` 有标记、没有任何 `.click(`，以及**本轮新增的 4 条**——L1 的 countdown-circle 限定选择器、`strategy: null`、尺寸否决的 reason 文案、L2 的距离比较式（新增这 4 条都必须在源码里，防兜底层被删），125 断言 |
| `t_platform_content.js` | **平台内容脚本**（`plugin/content/platform-shell.js` / `content-xhs.js` / `content-x.js`，G4）：jsdom 里造假发布页（标题框 / contenteditable 正文 / 文件输入 / **带计数器的发布按钮** / 话题联想下拉），三个脚本原样 eval 进同一 window，走与真机一致的「storage.onChanged → 归属校验 → 队列 → 填入 → 回读校验」。红线是**只填不发**：发布按钮计数器必须为 0；标题按平台上限截断且**截断写进 notes**（不静默截断）、正文超限原样填入 + 面板提示、话题只认**真实 chip**（`a.tiptap-topic[data-topic]`，纯文本 `#tag` 不算）、@ 用户列表陷阱（L3 结构兜底曾命中「推荐关注」）、话题上限 10 与命名预检、同一份槽不重复填、未登录页只给提示一个字都不填；**⑳ 小红书图片上传链路回归**（2026-11-18 真机实测定位的两个 bug）：无扩展名的 File 名会被平台判成 gif 拒收（`platform-shell.js` 的 `ensureImageExt` 按 blob MIME / 源 URL 补扩展名，XHS + X 两条链路共用一个出口）、`fillImages` 用**有界轮询**替掉 320ms 固定睡眠并把实际等待毫秒写进 notes（`awaitCount`，复刻 X 的 `awaitThumbnails`）、上传成功后 `input.upload-input` 被移出 DOM 所以每次上传前重新查、toast 文案（「检测到原图为gif格式…」）读进 notes 让「格式被拒」与「平台改版」可区分；**2026-11-22 话题假成功回归**：旧 `hasTopic` 只要正文含 `#tag` 就判成功（下拉一次没点），旧 `findSuggestion` 的 L3 在空发布框上命中 @ 用户推荐列表，旧 `applyTopics` 追加的尾空格会因 `allowSpaces:false` 提前关面板；新用例钉真实 chip、@ 列表零点击、尾空格不弹面板、不匹配项绝不点第一个、面板缺失/只有不匹配项时进 missing 且 `ok=false`、超 10 个话题与命名预检，276 断言 |
| `t_save_draft.js` | **自动存草稿的按钮选择规则**（`plugin/content/content.js` 的 `ownVisibleText` / `isSaveDraftControl` / `findSaveDraftControl` / `claimSaveDraft`，从真实源码抽出 eval）：文案提取不吞 inline SVG 与嵌套 span、不跨进嵌套 `<a>`、全角空格归一；白名单精确等于「保存为草稿 / 存草稿 / 保存」；**黑名单一条不漏**（「保存并群发」「保存并发表」「保存并提交」「预览并发表」「发表」「群发」「预览」「发布」「存草稿并群发」「保存为草稿并发送」一律不点，点错就是不可撤销的群发）；前缀/后缀变体不认（白名单是精确等于不是包含）；普通 `<p>` 与纯图标按钮不算；分层查找（有 `.page_action` 容器时只点容器里那个 → 容器失效退回全文、层级标记 `scope:`/`document`）跳过 `disabled` 与 `display:none` 副本；按**槽键**去重（同槽第二次拦住、不同槽互不干扰、释放后可再认领、超出 `SAVE_DRAFT_CLAIM_KEEP` 后最早的槽被挤出），46 断言 |
| `t_popup.js` | popup HTML + popup.js 交互（jsdom）：按钮 enable/disable、`injectNow` 消息、**标题输入框 `quickTitle` 转发与 trim/清空语义**、注入成功/回退/失败/`lastError` 四种响应分支、**拖拽兜底**（v2 JSON 原样转发 / 裸 HTML 与坏 JSON 包装成 wechat v2 稿件 / change 点选同路 / `queued`·`no_token`·`unsupported_platform`·`empty`·其他五种回执渲染 / lastError 不挂断）、**宿主连接状态**（`hostStatus` 已连接/未连接两态）与**失败台账**（`mp_injector_failed` 非空显示 detail+reason、成功后重读清除、空则不显示、**拖到拖放区之外被拦掉**（不让浏览器把文件导航进 popup））、**拖放区高亮不抖**（进入计数器：子元素间移动不撤高亮、真正离开才撤、drop 归零后可重新点亮）、**file input 选中后重置 value**（同文件第二次可选）、**头部版本号与 manifest 一致**、**weui 视觉语言**（令牌表逐条对照官方值 + 主按钮品牌绿/输入框浅灰 `#F7F7F7`/圆角 8px/页面底 `#EDEDED`/标题栏白底 + 1px 分隔线/cell 分隔线/页脚无衬线 12px/focus 圈用品牌绿/reduced-motion 降级 + 深色主题残留清零）、**不出横向滚动条**（body `width:360px` + `max-width:100%` 跟着可用宽度收敛、`html` 上 `overflow-x:hidden` 兜底、不用固定高度硬裁内容）、**图标是单色 SVG 不是彩色 emoji**（主按钮内联 `stroke="currentColor"` 的信封 SVG、popup.html / popup.js 里没有 ✉ / ✅ / VS16 彩色字形）、**外部网页调起白名单管理 UI**（空白名单时「当前不允许任何外部网页调起 PubKit」+ 说明文字可见、有条目后藏起；添加走 SW `normalizeExternalOrigin` 规范化、发出去的是**原始串**、合法条目写 `pubkitExternalOrigins` 并重渲染、输入框清空；非法串只显示 SW 的 detail 且**不写 storage**、不清输入框、不加行；重复添加提示「已经在白名单里」不写第二条；SW 没回执（`lastError`）时明说「无法连接到扩展后台，请重试」不静默；通配条目可加、逐条删除、删空后提示回来；畸形条目按 `textContent` 纯文本渲染不当 HTML 解析；回车也能加；重开面板时 storage 里已有/被写坏（非数组）的白名单照常/当空白名单显示，与 SW 闸门口径一致），187 断言 |
| `t_weui_tokens.js` | **weui 令牌一致性（parity）**：唯一事实源 = weui@2.6.26（MIT，https://github.com/weui/weui）设计令牌表的**最小子集**；逐条断言 `plugin/content/content.js` 与 `plugin/popup/popup.html` 两处内联令牌**字值完全相同**、且每一档 = 官方值（BRAND `#07C160` / BRAND-120 `#38CD7F` / RED `#FA5151` / ORANGE `#FA9D3B` / LINK `#576B95` / WHITE `#FFFFFF` / 页面底 `#EDEDED` / 输入底 `#F7F7F7` / FG-0·1·2 / SEPARATOR-0·1 / 圆角 8·4px）、**深色主题残留清零**（`--mpi-sheen` / `--mpi-font-serif` / `#0C0D10` / `#6E9BFF` / `Songti SC` / 左上渐变一律不再出现）、**vendor 出处**（两处都带 `weui@2.6.26` 版本钉 + MIT 授权 + 上游仓库，且**没有**运行时 CDN 依赖）、两处主按钮都用品牌绿、**UI 里没有彩色 emoji**（✉ / ✅ / VS16 三个文件都不许出现彩色字形——emoji 是系统彩色渲染，在微信绿实心按钮上会跳色；图标一律 `stroke="currentColor"` 单色 SVG），129 断言 |
| `t_sw.js` | `service-worker.js` 的 `uploadImageFromStageInMainWorld`（MAIN world stub，payload 从共享 DOM 节点读），40 断言 |
| `t_router.js` | 消息路由 |
| `t_stress.js` | 大输入 / 畸形 HTML 健壮性 |
| `t_dollar.js` | 含 `$&` 的 CDN URL 不被 `replace` 破坏（回归） |
| `t_datauri.js` | data URI 内联版的兆级原图不再把 `replaceImageUrls` 拖死（「正在注入...」卡死回归，2026-11-06），12 断言 |
| `t_multibg.js` | **多背景声明回归**（`background-image:url(封面),url(全图)` 的第二个 url 没被换成 CDN 地址 → 注入前守卫误拦「1 处图片未上传成功（还是 data: 地址），已停止注入」，而 13 张图其实全传成功；根因是 `replaceBgImageUrls` 的正则要求每个 `url(` 紧挨 `background-image:`，只有第一段满足）：逐个 `url(…)` 查表替换（裸 / 单引号 / 双引号 / 混合引号、逗号与空白与跨换行形态、三段链、clip-reveal 真实形态）、查表未命中（`url(#fragment)`、普通外链、`url()` 空值）原样不动、上传失败那段涂成 `url()` 且元素与第一段保留、CDN 里的 `&` 仍做实体转义而 `$&` 不被 `String.replace` 展开、**端到端替换完 `findLeftoverDataUris` 返回 null**（本 bug 的回归点）与只换第一段时守卫仍拦且报「1 处」（证明这条断言有区分力）、守卫文案带残留处前文片段却不漏 data URI 本体、多处残留仍按「N 处」计数、上下文换行被压成单空格、`replaceBgImageUrls` 直接调用时 replacer 返回 `null` / `''` 两条路径，28 断言 |
| `t_probe2.js` | 边界探测 |
| `t_amp.js` | `&` 在属性中正确转义为 `&amp;`（回归） |
| `t_fo.js` | `foreignObject` 内 HTML 不被 SVG 规则误改 |
| `t_debugapi.js` | `__mpInjector.inject()` 每次都注入（不与清空切换互相干扰） |
| `t_genspec.js` | `mp-style-type` / `viewBox=0 0 750` / `foreignObject` 三项生成规范不被 sanitize 破坏、不误报 |
| `t_limits_sync.js` | `shared/wechat-limits.json` ↔ `content.js` 常量 ↔ `skill/lib/limits.js` 三方禁用集合一致（防白名单双写漂移） |
| `t_skill_validate.js` | skill 侧 12 项合规检查，每项正例 + 反例 |
| `t_skill_check.js` | 发布前检查器：每项判据正反例、`publishable` 与 blocking/warning 的对应、本地图片不被结构问题遮蔽、CLI 退出码 0/2/3 三分支、`--json` 可解析、`--html` 模式、`demo/style-demo.spec.json` 过自家发布门、COMPONENT_REQUIREMENTS 与 render.js 注册表双向对齐、`htmlPropsExample` 的值样例形状，262 断言 |
| `t_skill_components.js` | 26 个组件产物（含 `drag-carousel` 原生横向滚动、`max-width:none` 特判）：无禁用属性、viewBox 677、`tspan leaf`、`mp-style-type` 唯一且在末尾、SMIL `values`/`keyTimes` 段数自洽、**指示圆点住在帧层内**（每层恰一枚、自身 opacity 1、`pointer-events:none`、排在热区之后、没有独立圆点 `<g>` 行）、热区不重叠、文档层防护（旧结论「连 Chrome 都不渲染」必须限定在图形子元素、根 `<svg>` 可用表述在场）、文档计数守卫（「N 个组件」/「与其余 N 个组件」/「第 N 节钉住（M 条断言）」与单测、E2E 三处基线互相对齐）、`layout-box` 静态布局列数契约（`columns === items.length`，5–6 项必须 `scroll:true`）；873 断言 |
| `t_skill_spacing.js` | **空隙回归**——把「看着有空隙」变成两条可复算的断言：① image-card / frames·slides·items·cards 的 `height` 必须等于 `round(677 × 图高 / 图宽)` ±1（写高了露白带、写矮了裁图，比 margin 更隐蔽，块间距实测一直是 0）；② 闸门若按原图比例铺（`coverFit` 为 contain / `100% auto` / `100%`），折叠高 `viewH` 必须等于 `round(677 × 封面高 / 封面宽)` ±3%（用 cover 的闸门属有意裁切，不参与）。图片尺寸从 PNG IHDR / JPEG SOF / GIF LSD 直读，不引依赖。**当前树实跑 0 断言**：6 份 demo spec 里 171 个带 `height` 的图目标全是 `mmbiz.qpic.cn` / `mmecoa.qpic.cn` CDN 地址，而 `demo/` 下既没有 `images/` 目录也没有 `manifest.json` / `src-map.json`，本地一份图都取不到——作者有意把取不到的计入 `skipped` 并逐份打印「本地可量 0 项」，**不把「测不了」伪装成「测过了」**。所以它的通过数是 **0**、不是 171；那 171 条 skipped **不进任何合计**（`run-unit.js` 的 `ASSERTIONS:` 行只累加通过数，本文与三份文档声明的 9278 都不含它），要它真正开始守，得先把本地图补回 `demo/`，0 断言 |
| `t_skill_auto_motion.js` | P3a 自动编排动效：9 种 effect 渲染 + validate 0 error + 禁用 token、values/keyTimes/keySplines 段数自洽、scale 类 from/to 与 center-shrink 只缩不淡、rotate 绕画布中心 / slide 四方向 / shake 7 段、stamp 三层与 limited 时钟、switch 单层覆盖 + 自动回位（3 种 mode、`begin="click"` 动画所在 `<g>` 必须含热区、auto begin 0s、**switch 时间轴公式：淡出 dur / 停 0 共 hold / 淡回 cycle − dur − hold，keyTimes `0;dur/cycle;(dur+hold)/cycle;1`，hold=0 时 holdEnd 给 1e-6 极小平台保 keyTimes 严格递增，cycle ≤ dur + hold 抛错**）、click/auto/loop/fill freeze 组合、★ loop 循环边界 opacity 首值 = 末值 + transform 首段 = 末段（含 stamp-in 盖章在可见段、center-shrink 无快回弹）、主题 token、非法输入报错、11 个别名逐字节一致、capabilities 18 props、roadmap 11 项 mapped 与 statusCounts 748、确定性；551 断言 |
| `t_skill_aliases.js` | 组件清单 roadmap 与别名解析层：roadmap 748 项齐全/编号唯一/字段齐/状态计数自洽、映射保守性（implemented·mapped 必须落在 canonical type 上，planned·unsupported 不挂）、现有组件无孤儿、三种叫法（编号/中文名/清单原文含「高亮」/NEW）都能解析、preset 是默认且显式 props 覆盖它、canonical 输入逐字节不变、planned·unsupported 抛错并给三条建议、未知输入抛错、check 认中文名与编号、`components --json` 与 `roadmap --json` 可解析，123 断言 |
| `t_skill_freedom.js` | P2a 运行时自由度层：`T` 的形状（只露 token 根 / BASE 深冻结 / 控制面 API 不可枚举）、主题深合并与渲染期生效、嵌套恢复顺序与空主题不清外层、主题校验（未知路径 / 类型不匹配 / 非对象，错误信息带完整路径）、真实组件产物受主题影响且不传 theme 时逐字节等于基线、三条入口（renderBlock / renderBody / render）行为一致、props 五层覆盖顺序（组件默认 < 别名 preset < spec.preset < 顶层 props < overrides）、preset 复用 748 项清单（跨组件报 PRESET_TYPE_MISMATCH / 非法类型报 PRESET_INVALID）、单块 style 落到包裹层且被转义 + 危险 style 报 STYLE_INVALID、rawHtml/rawSvg 逃生舱（互斥与冲突报 RAW_CONFLICT / 根不对报 RAW_INVALID / 内容里的 `<script>` 仍进 compliance.errors）、canonical 与中文别名无 theme 时逐字节一致、错误不被吞、check 不把 raw 块当缺 type，165 断言 |
| `t_skill_capabilities.js` | P2b Agent 能力清单（机器可读契约）：组件集合与 REGISTRY 完全一致（不多不少、顺序稳定、type 唯一）、每个组件的形状与 props 契约字段合法（name 唯一 / type 合法 / required 布尔 / default 可 JSON 序列化 / description 非空 / enum 为 null 或数组，且 props 表覆盖源码全部 `props.<name>`）、每个 example 真能渲染、英文名 / 中文名 / 编号三种叫法解析到同一组件且未知输入抛错带建议、theme schema 与 `T.BASE` 同源且 block schema 的 fields 与 `R.RESERVED_KEYS` 完全一致、JSON round-trip 深相等、CLI `--json` 与库输出深相等且未知 type 退出码 1，2216 断言 |
| `t_skill_render.js` | 渲染层：旧交接残留清零（产物不含 `mp-injector-payload` / 页内导入按钮 / JSON payload script）、正文直嵌预览容器、文章页自包含、错误路径（空 title/空 blocks/未知组件/块序号定位）、CLI 参数解析与 build 落盘（`serve` 命令已移除） |
| `t_skill_push.js` | Agent 侧唯一入口：v2 spool 稿件字段与 native-host/fill-rules 逐字对齐、标题提取与 `firstTitleFromHtml` 同规则、dataURL（`<img>` 与 `background-image:url()` 双通道）解码落盘 + src 改写绝对路径（三种引号形态/多行/自闭合逐一断言 src **值**相等 + SW `replaceImgSrc` 命中模拟）、`tags:[]`/`cover:null` 交插件推导、CLI 退出码 0/1/2 与 stdout spool 路径、真宿主约定（合法 JSON 含 id、`<id>-<platform>.json`、`assets/<id>/`、零 Base64），164 断言 |
| `t_ui_render.js` | UI 重构：`render(state)` 单一入口派生正确、CSS 作用域零泄漏（直接断言 `document.styleSheets`）、toast 在 root 内、响应式宽度、a11y、`setCompliance` 挂载点、**weui 设计令牌**（`--mpi-bg #FFFFFF` / `--mpi-page #EDEDED` / `--mpi-surface #F7F7F7` / `--mpi-line rgba(0,0,0,.1)` / `--mpi-ink rgba(0,0,0,.9)` / `--mpi-accent #07C160`（weui BRAND）/ `--mpi-on-accent #FFFFFF` / `--mpi-danger #FA5151` / `--mpi-warn #FA9D3B` / `--mpi-link #576B95` / 圆角 8px 与 4px 逐条钉住、分隔线 `rgba(0,0,0,.1)` 在场、**左上 sheen 已移除**（`linear-gradient(150deg` 不再出现）、草稿预览卡用 `var(--mpi-accent)`、注入样式每条 `mpi-` 选择器都锚在 root 子树内），134 断言 |
| `t_local_compliance.js` | 插件侧本地合规检查：`<script>` 判 error、viewBox 宽度、SVG 禁用属性、`<text>` 缺 `tspan leaf`、畸形输入不崩、检查对象是原始 HTML 而非净化后，29 断言 |
| `t_sw_import.js` | service worker `mpImport` handler 九条分支：正常注入/排队兜底/旧版回执/仅侧边栏/无编辑区/`sendMessage` 抛错退回排队/`query` 抛错/空 html/tab 优先级；**`saveDraft` 透传**（`normalizeImportOpts({saveDraft:true})` → 槽里带 `saveDraft`；不传 opts 时槽里没有它，且旧调用方的 `autoInject`/`draft` 缺省不变）、**产物槽由 `slotForDraft` 统一给**（字段顺序与旧写法逐字一致，只多一个 `platform`；`writtenAt` 仍在）、`no_token` 文案与适配层 `NO_TOKEN_DETAIL` 一致；**平台路由**（走整份 SW eval + `importScripts` 垫片的 `importDraftFile` 消息）：xhs 开小红书发布页/槽带 `platform:'xhs'`/正文是剥好的纯文本、x 开 `x.com/compose/post`/无标题字段/显式标题折进正文、别名 `rednote` 同样路由、未知平台仍 `unsupported_platform` 且不开页不建槽、微信（含 `mp` 别名）路由目标一个字没变；**第三方网页调起入口（`onMessageExternal`）**：`isExternalOriginAllowed` 纯函数（空白名单/非数组一律拒、精确 origin 含端口归一 `:443`/`:80` 与非默认端口、协议不符拒、大小写、通配子域/多级/任意端口/`http`、**apex 不匹配通配**、四例绕过串 `example.com.evil.com` / `evil.com/?x=example.com` / `evil.com#example.com` / `user@example.com.evil.com` 全拒、非 URL、15 条脏名单）、`normalizeExternalOriginInput`（接受/拒绝表 + 与 allow 交叉一致）、消息侧（空白名单/不匹配/被写坏 ⇒ `origin_not_allowed` 且**开页数、槽写入数、失败标记全为 0**；命中 ⇒ 真路由 + 分槽 + 台账 + `autoInject` 缺省自动填、显式 `false` 转 `manual`；重复投递 `duplicate`；非 `pubkit:deliver`/payload 非对象 ⇒ `bad_message`；未知平台 ⇒ `unsupported_platform` 且留失败台账；15 种坏 payload + 8 种好 payload（各带唯一 id）⇒ `invalid_payload`；恰好 8388608 字节放行、超 1 字节 ⇒ `payload_too_large`；`targetBrowser` 被剥掉不进槽/台账）、**红线**（源码层没有 `pubkit:publish`/`pubkit:click`/`pubkit:submit`/`pubkit:fill` 字样、没有 `tabs.sendMessage`、没有 `scripting.executeScript`、路由被桩抛错 ⇒ `internal_error`），289 断言 |
| `t_sw_draft.js` | SW 原生端口管理与 draft 路由：**平台分支**（xhs/x 真实路由：开发布页 + 分槽写 `platform` + 报 `queued` + 台账 `routed` + 重投去重；空稿件在各平台链路之前仍报 `empty`；未知平台仍 `unsupported_platform` 不开页不建槽但写失败台账 + badge `!`）、本地绝对路径图 `file://` 直取换 dataURL、取失败整标签移除 + notes 给解法、相对路径保留在 html 里只警告、远程图原样、**已是 `file://` 的 src 照常入队并按原样 URL 直取（不再拼 `file://file://`，成功换 dataURL、失败移除 img + note 带正确 URL 与授权指引）**、无 token 复用 `no_token` 不开空编辑器页、queued 分槽 + `draft` 标志 + `autoInject=true` / `'manual'` 三态、两篇并发两槽两 tab 互不覆盖、`handleImport` opts 缺省向后兼容、src 三种引号写法/自闭合尾斜杠/`data-src` 不误判、退避序列 1s→2s→4s→…→30s 封顶且 pending 期间不叠 timer、`lastError` 分支不给死端口接线、`onDisconnect` 重连退避重置、ping→pong、**仅路由成功才 ack**（失败不回、spool 留宿主补发；xhs 帧成功也回 ack）+ `mp_injector_failed` 记录 + badge `!`、badge 未消费 draft 计数/失败优先/消费清零/成功后清记录、宿主未注册时整份 SW 顶层启动不崩 + `hostStatus`、`chrome.alarms` 30s 保活、`importDraftFile` 消息、manifest `file:///*` / `nativeMessaging` / `alarms` / 小红书与 x.com host 权限且 **content_scripts 四条**（微信 / 网页桥 / 小红书 / X，G4 落地后由两条变四条）、`chrome.tabs.create` 只有两处（微信 + 平台分支）、**plan.html 不写进槽**（归一前原文，预览卡只读封面/标签/计数，大稿件 storage 配额减半），282 断言 |
| `t_inject_contract.js` | `injectNow(html, title)` 可选标题、`mp_injector_pending` 的 `{title, autoInject}` 与旧格式向后兼容；回退路径拦下 SVG 交互产物；同一份产物两条路径只注入一次；官方 JSAPI 迟到时等它；**draft 槽 → 预览卡渲染不注入、点一键填入才注入一次 + 槽被消费 + 卡片切「已填入，待发布」、重复点不二次注入、**并发双击**（注入异步窗口内第二次点击）不二次注入、旧格式槽（无 plan）降级不崩、填入失败标 failed 且槽不消费（恢复后可重试）**，60 断言 |
| `t_editor_op.js` | **主世界编辑器写入原语**（service-worker.js 的 `runEditorOpInMainWorld`，函数体按起止标记从真实源码抠出来在 jsdom window 里 eval）：`describe` 认出正文编辑器（`inBody`）并排除标题编辑器（`inTitle`）、从 `invoke` 源码里枚举出官方 api 名；`read` 报正文长度 / 开头片段 / `data-block` 硬证据且口径是 `bodyDom`；`write` 走 `setContent` 只写正文实例、标题一个字不动、回执带注入前快照；**页面上只剩标题编辑器时拒绝写**（`no-body-editor` / `refuse-title-editor`，宁可不写也不能覆盖标题）且标题未被覆盖；微信改掉正文容器类名后唯一非标题候选仍可写，回执标明它不是 `.rich_media_content`；`apiInvoke` 的 api 名与参数键照传、回执是可序列化的文本化响应、没有官方 API 时明确回 `no-api`；未知 op 回 `unknown-op` 不崩，30 断言 |
| `t_inject_route.js` | **注入链路回归**（2026-11-08 真机回执 `inject_failed: Cannot read properties of null (reading 'classList')`——渲染层装饰步骤在 `getElementById('mp-injector-sidebar')` 返回 null 时读 `.classList`，微信 SPA 重渲染会把我们的 root 整个摘出文档，那一步崩掉后真正的写入路径根本没机会跑）：root 脱离文档后注入不抛错且成功、正文确实写进去；面板元素真的缺失时也照常注入，回执的 `detail` 与 `missing` 写明缺的是哪个选择器；第 1 条路（组件 `setContent`）的回执带注入前后长度对比 + `data-block` 硬证据 + 开头片段；**「接口回成功但正文一个字没变」不算成功**，落到下一条路（官方 JSAPI）继续写，且回执记录走的确实是第 3 条路；官方 api 名靠枚举，非文档名字也要试且回执写明用的是哪个；**超时 ≠ 失败**：`insert_html` 超时后先等迟到落地（命中即停），等待窗口内未落地则停止后续写入（不换 `set_content`、不走 `execCommand`）；写前指纹查重（按长度均匀取 2/3/5 个 48 字窗，阈值 8 字）让「正文预置」「短稿」「并发两次」都只写一份，共享页眉/页脚的两篇不会被误判；写后核对按 `min(floor(bodyCount / selfCount))` 判重复（单份里重复串不误报）；有指纹时迟到落地只认指纹，无关内容变长不再被当成落地；超时等待用本地长度基准兜底（仅 <8 字超短稿）；失败回执不会带出上一次的 trace / path，87 断言 |
| `t_title.js` | `setTitle` / `getTitle` |
| `t_titlewire.js` | 标题输入框在 `resetState` 时不被误清 |
| `t_boot.js` | 挂载状态机（编辑器守卫重构）：编辑器在场即挂载 / 编辑器迟到（waiting→mounted）、非编辑器页只挂空壳、**已发布文章页（有 `.rich_media_content` 但无可编辑元素）不挂载**、只有标题区 ProseMirror 不算编辑器、隐藏容器里的模板不算编辑器、pending 早于编辑器到达不丢、**启动前就写进 storage 的 pending 被捡回**、延迟消息 FIFO 顺序与回执、双重注入守卫、**非编辑器页超时安静（没人在等不 console.warn）**、**有稿件/消息在等时超时仍喊**、**轮询中抛错不杀死挂载循环（防弹衣）**，84 断言 |
| `t_import_ui.js` | 「导入 HTML」入口 + 工具条按钮官方样式：导入按钮存在且在标签行内、选文件后内容进面板并走完处理管线（CSS 内联 / SVG 净化 / 图片分类）、**BOM 被剥掉**、空白文件不覆盖已有内容；入口按钮逐条比对微信官方「导入文档」的实测规格（**56×36** / `inline-block` / 无边框 / 圆角 0 / 底色 `rgba(0,0,0,0.03)` / 字色 `rgb(53,53,53)` / **字号 0**（纯图标，文字在 tooltip 里）/ 图标走 **background-image** 24×24 居中 `no-repeat` / 图标 fill 固定 `#4a4a51` 不跟字色走 / tooltip 深灰底 `rgb(85,85,86)` 白字 12px 24px 高 圆角 2px `top:36px`、**居中于按钮**（`left:28px` + `translateX(-32px)`）、**带朝上的箭头**（`::before` 的 0×0 方块 + 5px border 三角，`border-bottom-color` 染色）、**与按钮留 10px 间距** / 展开态用微信绿）、**不用 background 简写**（slash 后跟 box 值会让整条声明被丢弃）、导入按钮的紧凑中性样式（weui 主题：底色 `--mpi-surface`、字色 `--mpi-ink-2`，不再是微信工具条那层 `rgba(0,0,0,.03)`）、以及样式作用域不泄漏，66 断言 |
| `t_fillrules.js` | 规则性一键填充（`plugin/background/fill-rules.js`，SW `importScripts` 加载的纯函数模块）：标题回退链（显式 → 首个 h1/h2 → 正文首句）与平台截断（xhs 20 / wechat 64）、封面回退链（payload.cover → HTML 首图 → images[0] → null 记「封面缺失」）、标签（payload.tags → 正文 `#token` 出现序去重）、图片清单、xhs 纯文本剥取（去 script/style、块级标签转行、四个实体解码、1000 字上限）与 wechat 不产 text、相对路径图片进 notes 不静默丢弃、同一输入同一输出、源码层锁定无 DOM 依赖（SW 里没有解析器，全正则实现）；自带括号配对抽取器（t_sw_import.js 同款）从 fill-rules.js 抽顶层函数 eval，72 断言 |
| `t_platform_adapters.js` | 平台适配层（`plugin/background/platform-adapters.js`，多平台计划的**唯一平台契约**，CommonJS 与 SW `importScripts` 双加载）：平台别名归一（`mp`→wechat、`rednote`/`小红书`→xhs、`twitter`/`x.com`→x、大小写与空白、未知/`null`/对象/`Symbol` → null 且不抛错）、平台表逐平台取值（URL / 标题上限 64·20·0 / 正文模式 html·plainText / 正文上限 1000·280 / 图片上限 18·4 / 话题 inline）与冻结副本（调用方改不到表）、`composeText`（标题回退链与 `resolveFillPlan` 逐字一致、wechat 给 HTML 原文、xhs 剥纯文本、x 无标题字段 + 显式标题折进正文首行且不重复正文、标签复用 `extractTags`、**超限绝不静默截断**：原样返回全文 + `overLimit` + 计数，标题与正文各一套）、`routeForPlatform`（wechat 有/无 token → ok / `no_token` 且文案未变、xhs/x 不要 token 直接给发布页 URL、未知平台 → `unsupported_platform` 且不抛错）、`slotForDraft` 字段顺序与缺省（只比旧 `handleImport` 写槽多一个 `platform`；`autoInject` 三态、`saveDraft` 只有 `=== true` 才置位、`writtenAt` 由调用方给）、跨文件锁定（编辑器 URL 基底与 SW `EDITOR_URL_BASE` 逐字一致、SW 引用适配层 `NO_TOKEN_DETAIL` 并 `importScripts` 平台适配层、不把规则引擎复制一份）、源码层锁定无 `chrome`/DOM/随机源，1287 断言 |
| `t_controls_impl_gate.js` | **Phase 2a 控件接入闸门（单独一个文件）**：把「可自动填充的控件集合为空」钉成一道**必须被人主动拆**的闸——① 全表 `impl:true` 的控件数 = 0；② skill 镜像里同样一个都不能有（只改镜像不改事实源也要红）；外加 ③ 编目规模锁死 49（小红书 29 / X 10 / 公众号 10，逐平台各一条，加一个控件也得主动改这里）、④ 恒真式「`controls` 映射里没有任何控件 `safety === 'PUBLISH'`」（发布类只归 denylist，于是「无法通过控件通道请求插件点发布」是一条恒真式，不是一条靠 `if` 守住的规则）、⑤ 三个平台都真的声明了 `controls` 且是冻结副本（漏一个平台 = 那个平台一个控件都不认）。**为什么单独一个文件**：控件形状与 `evidence` 指针的逐条校验留在 `t_platform_adapters.js`、跨文件逐字锁留在 `t_pubkit_skill.js`，而这道闸混在 `t_platform_adapters.js` 那一千多条断言里，红的时候没人会注意到它正是那道门；单独成文件，`run-unit.js` 的逐文件行上直接写着 `t_controls_impl_gate.js  N ok, M FAILED`，想忽略都难（闸门真被触发时还会打印「拆闸前必须先满足的五条真机条件」），14 断言 |
| `t_browser_target.js` | 目标浏览器定向：payload 的 `targetBrowser` 接受/拒绝（未设置不改 v2 schema）、CLI `push --browser` / `browsers`、register 每浏览器脚本与 manifest（含旧 origins 合并）、双宿主共享 spool 时只有匹配宿主转发并 ack、不匹配跳过且不删文件、argv `--browser=id`，107 断言 |
| `t_native_host.js` | native messaging 宿主（`agent/native-host.mjs`，Node 子进程 + 真管道，不起 jsdom）：Chrome 帧格式 4 字节小端长度 + UTF-8 JSON、启动扫描把浏览器没开时投放的文件补发、ack 才删 spool 文件、运行中投放经 watch/轮转转发、ack 未知 id 忽略且不删错文件、ping → pong（带 version）、半包（一帧拆两次写）不丢、两帧同一次写按长度前缀逐个切分、坏 JSON 文件忽略不崩且不影响后续文件、stdin 断开 → exit 0；**回执隔离**（spawn env 必须同时烤 `PUBKIT_SPOOL_DIR` 与 `PUBKIT_RECEIPT_DIR`，否则宿主按产品默认把回执写进 `~/.pubkit/receipts`——2026-11-14 实测一次 run-unit 污染 6 个文件）：ack 的 `<id>.json`/`last-receipt.json` 落在隔离目录、未知 id 的回执也落隔离目录、以及两条家目录守护断言（窗口内无 `at` 落在 `~/.pubkit/receipts` 的回执、窗口内无新建的 `~/.pubkit/spool` 文件），50 断言 |
| `t_pubkit_isolation.js` | **`~/.pubkit` 家目录隔离的静态守护**（配套 `tests/pubkit-home.js` 的跑后快照守护）：审 tests/ 下所有源码，抓「让 native messaging 宿主跑起来却没把回执目录指走」的三种形状——A 文件级（碰宿主的文件全文没有 `PUBKIT_RECEIPT_DIR`）、B 调用级（argv 指向宿主的 `spawn`/`execFile` 只烤了 spool，一份文件里有多个 spawn 只漏一个时 A 抓不到）、C 脚本级（宿主由 Chrome 按 manifest 拉起时，生成 wrapper 文本的那个调用里 `PUBKIT_SPOOL_DIR=` 赋值没有配对的 `PUBKIT_RECEIPT_DIR=`，verify20 的 POSIX 分支就属于这种）。自带 selfcheck：拿临时 fixture 喂同一个判据，证明「只烤 spool」「多个 spawn 漏一个」「wrapper 漏烤」都红、「都烤」「跑 push CLI（不写回执）」「只在注释里提宿主」都绿——没有这段，判据的正则一改就会静默变成永远 PASS。`agent/native-host.mjs` 默认写 `~/.pubkit` 是产品行为，不为测试改，隔离责任全在测试侧，12 断言 |
| `t_tokens_guard.js` | **令牌一致性守护（B2）**：把任务书的三条 grep 门固化成断言，从此「收口过」不是一次性手工结论而是每次回归都重算——① `components/*.js` 内 hex / `rgb(` / `rgba(` 色值字面量 = 0（`transparent` / `none` 是关键字不算审美值；issue 编号 `#339` 一类只准在注释里）、② 裸 `keySplines` 字面量 = 0（变量 / `P.splines(...)` / `undefined` 合法）、③ 裸 `font-size:NNpx` = 0（`font-size:0` 归零技巧豁免，且**反向断言豁免有真实对象**，防止豁免变躺平后门）；**注释剔除器自身先过正例/反例自测**（行尾注释与跨行块注释都要剔、字符串里的 `//` 不当注释、转义引号不提前结束字符串、剔完行号不漂；只测正例无法证明它没把代码一起剔掉——那会让三条门永远绿灯，比误报危险）；三个原本未接入 tokens.js 的组件的结论与 `内部令牌对照文档（未随公开导出提供）` 对齐（`spacer-collapse` 已补 `motion.curve.collapse`、`ghost-links` / `tap-slider` 无视觉令牌）；**无消费方 token 的漂移守卫**（白名单登记现有 11 项、过期路径与集合不一致都报错，新增无消费方 token 必须显式登记理由），27 断言 |

测试**不 import 插件代码**，而是用 `extract.js` 从 `content.js` 文本中抽出目标函数再 `eval`，
所以实现改名/移动时测试会立刻报 `not found`，不会静默通过。

## E2E 测试

| 文件 | 覆盖 |
| --- | --- |
| `verify2.js` | 真实 Chrome 加载扩展：SW 注册、侧边栏注入、`execCommand('insertHTML')` 落库、清空往返、**连点两下不会注入两遍**（注入期间按钮保持禁用）、协议相对图片分类，14 断言 |
| `verify3.js` | 含 `$&` 的 CDN URL、popup `openPopup` 消息用 `type` 而非 `action`、协议相对 URL 分类 |
| `verify4.js` | popup 快速注入 `mpImport`：真实 `chrome.runtime.sendMessage` → service worker **新开**一个编辑器标签页 → 该页的 content script 自动注入 → 真实 ProseMirror 落库；断言新页带 token、原来开着的编辑器页**没被注入**（不劫持用户正在写的稿）、popup 显示的是 SW 的 detail、无编辑器时的 alert 分支与重复注入（先把 SW 的 token 缓存清掉，场景才是真的「哪儿都没有凭据」），30 断言 |
| `verify5.js` | 侧边栏真实 DOM：微信自有图跳过、上传失败图剔除且相邻内容保留、标题写入 `textarea#title` 且不被重处理清掉、SVG 警告条与 sanitize 结果 |
| `verify6.js` | `convertStylesToInline` 落库结果：`<style>` 移除、`@media`/后代/多选择器内联、`@keyframes` 丢弃、行内 style 优先、坏选择器跳过、后规则胜出 |
| `verify7.js` | `convertStylesToInline` 级联 oracle：同页渲染两份内容，用 `getComputedStyle` 逐属性比对浏览器真值与内联结果，覆盖 specificity / `!important` / 简写展开；另 3 用例直穿真实插件管线确认编辑器内联结果 |
| `verify9.js` | 真实 Chrome E2E（`drag-carousel` 拖拽）：CDP 派发**真实触摸事件序列**（非 scrollTo 赋值），断言容器可横向滚动、`scroll-snap` 精确吸附到帧边界、连续两次左滑前进、反向回退、背景图在位，17 断言 |
| `verify11.js` | 真实 Chrome E2E（**面板内嵌化 + 自动调起**）：假编辑器用真实的微信类名（`.appmsg_edit_item` / `.rich_media_content` / `.title-editor__input`），断言面板挂在正文区卡片里、`position:static` 不浮层、与正文区同宽、在工具条之前、默认展开、设置内联展开不弹窗、storage 兜底自动接收并写标题（含可见标题区与隐藏 textarea 双写），29 断言 |
| `verify13.js` | 真实 Chrome E2E（**编辑器守卫**）：用实测到的真实后台结构分别搭出编辑器页 / 后台主页 / 已发布文章页 / 只有标题区 / 隐藏正文区 / 类名被改名六种页面，断言只有编辑器页挂载面板（`data-mpi-state="mounted"`），其余全部只挂空壳、无样式注入、无调试 API；另断言编辑器迟到会延迟挂载、非编辑器页的消息链路仍能拿到明确回执、超时后编辑器再出现仍会挂载、超时窗口内到达的产物不丢；最后一组用**真实后台的工具条结构**（`.media_header_wrap` / **三个**同名 `ul.tpl_list`，原生 `li.tpl_item` 分别 3 / 9 / 1 项，`ul.tpl_list` 是 `display:inline-block`、`.media_list_box` 是 `display:block` + `position:relative`，旧版 `.editor-toolbarbox-placeholder` 退化成 `position:fixed` 空占位 div）断言按钮挂进**li 最多的那个** `ul.tpl_list`（第 2 个，不是第 1 个也不是 `.media_header_account` 里那个）、排在原生按钮之后、与原生按钮同行、无项目符号、面板落在按钮正下方且右对齐且不越出视口左边界、没被祖先 overflow 裁掉且 `elementFromPoint` 命中面板内部；再一组断言**窄视口**（900 / 700 / 500）下面板被 `clampPanelToViewport()` 钳制进视口（右边缘恰好落在 `vw - 12`）、`--mpi-shift-x` 有实际偏移量、拉宽视口后自动归零；最后一组覆盖**「导入 HTML」入口**（点按钮 → 真实文件选择器 → `.html` 读进面板 → 走完 CSS 内联化 / SVG 净化 / 图片分类管线 → 注入按钮解禁、**BOM 被剥掉**、空白文件不覆盖已有内容）与**入口按钮的微信官方规格**（**逐项照抄官方「导入文档」**：收起态量 56×36 / `inline-block` / 无边框 / 圆角 0 / 底色 `rgba(0,0,0,0.03)` / 字色 `rgb(53,53,53)` / **字号 0**（纯图标，文字在 tooltip 里）/ **图标走 background-image** 24×24 居中 `no-repeat`、fill 固定 `#4a4a51` 不跟字色走 / **tooltip** 深灰底 `rgb(85,85,86)` 白字 12px 24px 高 圆角 2px `top:36px` 默认隐藏、**居中于按钮**（`left:28px` + `translateX(-32px)`）、**带朝上的箭头**（`::before` 的 0×0 方块 + 5px border 三角，`border-bottom-color` 染色）、**与按钮留 10px 间距**、**hover 时出现且底色变 `rgba(0,0,0,0.07)`** / 展开态字色回微信绿 `rgb(7,193,96)` 且底色换微信淡绿）；另断言**祖先链上没有第二层灰**（从**按钮**往上走，不是从图标——图标已改成背景图，`<svg>` 元素不存在了）；最后一组断言**面板配色 = weui 视觉语言**（唯一事实源 = weui@2.6.26 令牌子集：面板底色 `rgb(255,255,255)`、**没有**左上 sheen 渐变、1px 分隔线边框 `rgba(0,0,0,0.1)`、圆角 8px、轻投影、基准字号 14px、无衬线字体栈；逐令牌解析 `--mpi-bg`/`--mpi-page`/`--mpi-surface`/`--mpi-line`/`--mpi-line-strong`/`--mpi-ink`/`--mpi-ink-2`/`--mpi-ink-3`/`--mpi-accent`/`--mpi-accent-soft`/`--mpi-accent-dim`/`--mpi-on-accent`/`--mpi-danger`/`--mpi-warn`/`--mpi-link`/`--mpi-radius`；header 白底 + 分隔线 + 无衬线 16px 标题；输入控件 8px 圆角 + 浅灰底 `#F7F7F7`；主按钮品牌绿实心 `rgb(7,193,96)` + 白字、无投影），再一组断言**扩展弹窗 = 同一套 weui 令牌**（直接打开 `chrome-extension://<id>/popup/popup.html` 真页面：页面底 `#EDEDED`、360px 宽、14px 基准字号、白底标题栏 + 1px 分隔线、17px 标题、品牌绿主按钮 + 白字 + 8px 圆角、输入框浅灰 `#F7F7F7` + 8px 圆角、拖放区浅灰 + 虚线框、cell 行分隔线、12px 无衬线页脚、**不出横向滚动条**（`scrollWidth <= clientWidth`，并把视口压到 345px = 360 窗口 − 纵向滚动条复现真机宽度，body 跟着收敛而不是溢出）、**主按钮图标是单色 SVG**（`stroke` = 白 = 文字色，没有彩色 emoji)），317 断言 |
| `verify16.js` | 真实 Chrome E2E（**图片链路端到端**）：分类 → 上传映射 → 替换成 CDN 地址。断言 `background-image:url(…)` 里的外链图进 `remote`（会被下载上传）、mmbiz 图进 `skip`（跳过）、外链地址被换成微信 CDN 地址、两张图的 background-image 都还在；另断言产物不含 `<foreignObject>`。**这条链路只有真机能暴露**——单元测试与本地 E2E 用的要么是 `<img>` 要么不看 URL 替换，全绿也说明不了图会被上传（2026-10 真机：插件的 `classifyImages` 与 `replaceImageUrls` 都只认 `<img src>`，而 skill 的图全在 background-image 里，整套「下载→上传→换 CDN」从未真正执行过）；11 断言 |
| `verify17.js` | 真实 Chrome E2E（**全组件交互的真机链路验收**）：证明**落进编辑器之后每个组件的交互依然工作**——用真实扩展 + 真实注入链路（2026-11 旧交接移除后走 popup 快速注入：`mpImport` → service worker 新开带 token 的编辑器页 → 分槽投递 → 该页 content script 自动注入；含 SVG 净化剥 `id`/`class`/`href`、图片 URL 替换、CSS 内联化），再在正文区逐组件点。覆盖既有 SVG 组件：reveal（展开变高）/ reveal+bounce（过冲回落）/ card-flip（渐隐）/ swipe-gallery（自动播放在推进）/ tap-slider + tap-switch（点热区切帧，注入后仍断言圆点住在帧层内、点第 2/3 区只有对应圆点亮）/ layer-reveal（逐层淡出）/ wipe-reveal（逐条擦掉）/ frame-anim（轮流可见）/ popup-card（弹出、返回）；2026-11-13 再加注入后探针：door-reveal（真鼠标点左/右半，读门板 computed transform 的 m41 -677/+677）/ drag-carousel 纵向（4 帧、视口 400、内容 1600、scroll-snap 吸附）/ framesPerView:2 + peek:8（3 帧各 46%、第二帧露边）/ layout-box scroll:true（4 格各 48.5%、8 条 caption、可横滑）/ auto-carousel 逐帧外链（3 个 fo 内 `<a>`、fo 外 0 个）；2026-11-14 再加 spacer-collapse 注入后探针（塌陷 1s 后块高 ≤ 1px、svg computed height 0px、display:block），53 断言 |
| `verify18.js` | 真实 Chrome E2E（**`svg-card` 的动画实跑**，裸 Chrome、verify16 同款路线）：SMIL 段数不齐时浏览器**静默失效**（不报错、不降级、就是不动），单测验的是产物字符串、证明不了动画在真浏览器里跑。本 suite 渲染后采样 computed opacity，看「逐条点亮」是否真的在逐条点亮、共享时钟是否错相——判据的物理基础是 4 条动画共享同一个 dur + 同一套 keyTimes + 同一个 begin，`calcMode="discrete"` 下任一时刻有且仅有一条落在自己的 `1` 段上；时钟错相或某条动画被静默丢弃（退回 base opacity=1）时采样会看到 0 条或 2+ 条点亮。断言：4 个条目组 + 4 条 opacity 动画 + 标题与 4 条文字都在、每条都亮到过 1、任一时刻恰一条点亮、未点亮条目 = dim 0.25、图片变体的 section 背景图在位，7 断言 |
| `verify19.js` | 真实 Chrome E2E（**P1 交互组件的真实点击链**，裸 Chrome、verify18 同款路线）：zone-flip / clip-reveal / dismiss-overlay 三个「点击驱动 + SMIL 执行」的组件——单测验的是产物字符串，证明不了浏览器里真的动（段数不齐 / 大小写 / keyTimes 小数任一环节出错都是静默失效）。用 `page.mouse` 真点热区中心（先用 `elementFromPoint` 确认命中，不靠文档序猜），再采样 computed 值：zone-flip 初始 `[1,0,0]` → 点热区 1 `[1,1,0]` → 点热区 2 `[1,1,1]`（嵌套模型：视觉态 = 最深点亮层），过渡采到线性渐变的中间值（非 discrete 跳变），**不断言回退**（纯 SMIL 无 id 类事件目标，组件头注释 ③ 已记载；前进链是契约），另钉「亮过即冻住、重复点不重放」；clip-reveal 点击后 200ms 起采 2s，根 svg **height** max > 封面 3 倍、单调不减、`fill=freeze` 末值稳定、裁剪窗高涨到展开高（= 封面 + 全图），并钉「页面里没有 >1000px 的超宽元素」（旧 width 扩张实现展开后有 12,886px 宽的扩张器）；dismiss-overlay 点击后**高度从 1382 收到 0**（页内 40ms 采样，高度单调不增且在动 → 真「展开」不是渐隐）、收起完成后**第 2 块顶上来**（top 1382 → 0）、热区灭区（`rect.x.animVal` → 10000）后用**点击前保存的原始坐标**验整块 inert 且二次点击无状态变化；另每组件 1-2 条渲染面（状态图 src / 底图 viewBox / 动画段数齐 / 热区几何），30 断言 |
| `verify15.js` | 真实 Chrome E2E（**五个组件的真实点击**）：drag-carousel 横向滚动、swipe-gallery 的 SMIL 自动播放推进、tap-slider 点热点翻帧（点第 2/3 区后断言最上层可见帧的圆点 cx 与点击索引一致、且只有该圆点在像素采样里是白色）、card-flip 点击翻面、reveal 点击展开（判据看**渲染高度**而非 `height` 属性值——Chrome 动画 svg 的 height 属性时属性值不变但布局真的重排了）；22 断言 |
| `verify20.js` | 真实 Chrome E2E（**native messaging 全链路**：spool 稿件 → 真宿主进程 → SW → 新开编辑器页 → draft 预览卡 → 自动填入（+ `autoInject:false` 手动路径））。前面每个环节都有单测（t_native_host 帧协议 / t_sw_draft 路由 / verify4/11 投递侧），但没有任何测试把它们接起来跑过。本 suite 起本地 HTTPS 假编辑器（verify11 同款类名 + jsApiStub），用 `--load-extension` 起 Chrome for Testing，先从 SW target URL 解析扩展 ID，再把宿主 manifest 写进**本次启动的 user-data-dir** 内的 `NativeMessagingHosts`（首选路由；连不上时回落 brief 给的两个用户级候选目录 `Chrome for Testing` / `Chrome`，写前备份、退出恢复，命中后重启浏览器——Task 6 实测 CfT 在 macOS 上不读用户级目录、五个候选全部 miss，所以 profile 内注册才是常用路径；两种路由都不通才整组 SKIP 并注明原因）。**Windows 上 profile 内注册不生效**（只认注册表）：改成写 `HKCU\Software\Chromium\NativeMessagingHosts\com.pubkit.agent`（实测 CfT 优先读这个根），连不上再试 `Google\Chrome` 根、最后换稳定版 Chrome 兜底（品牌版 137+ 不认 `--load-extension`，用 CDP `Extensions.loadUnpacked` 装扩展）；每换一次根就重启一次浏览器，注册表写前备份、退出恢复/删除，SIGINT 也清理；全不通才 SKIP 并列出已试过的键。指向**真宿主** `agent/native-host.mjs` + 临时 spool 目录（wrapper 把 `PUBKIT_SPOOL_DIR` 烤进去，否则宿主永远看不到测试写的稿件；Windows 上是 `.cmd` shim，另烤 `PUBKIT_RECEIPT_DIR` 指到临时目录，不写用户家目录）。断言：SW 连上宿主（hostStatus.connected=true，且两篇 spool 文件均被宿主按 ack 删除——协议真跑通了的证据）、**新开**一个带 token 的编辑器标签页（fresh-editor.js 差集法）、新页出现 `#mpi-draft-card`（封面缩略/规则标题/标签/图片计数）、显式 `autoInject:false` 的第一篇走手动路径（卡片 pending、正文区先保持占位符，点 `#mpi-draft-fill` 后才含标题与内容、卡片同一张卡内切「已填入，待发布」且按钮禁用）、不写 autoInject 的第二篇走自动路径（**不点任何按钮**正文即含标题与内容、卡片轮询到 filled、槽被消费、badge 清零）、原来开着的编辑器页没有卡片且正文逐字节未动（targetTabId 路由的证据）、badge 填入前 = 1 / 两篇填入后均清零（SW 靠 storage.onChanged 重算，content 不发完成消息）；38 断言 |
| `verify21.js` | 真实 Chrome E2E（**网页自动按钮全链路，不需要 Agent / native messaging**）：用真实 `renderPage` 生成 Skill 预览页（`#pv-preview` / `#pv-zoom-inner` / `<!--pv-body-->` 标记 / `.pv-header h1`），URL 带 `token=`，起本地 HTTPS 假服务器（verify17 同款 `--host-resolver-rules`），加载真实扩展。断言：预览页打开后**按钮自动出现**（Shadow DOM 里的真 `<button>`、文案与 aria-label 逐字一致、初始可点、状态行隐藏）；点击后 SW 新开一个编辑器标签页（fresh-editor 差集法），正文标记落进 ProseMirror、`pv-body` 注释无残留、标题写进编辑器、状态行显示「已发送」且按钮恢复可点、预览页未被导航；保守性：普通网页不注入、只有 `#pv-preview` 没有 `#pv-zoom-inner` 的半套结构不注入、新开的公众号编辑器页也不注入；**自动存草稿**：正文注入成功后底部「保存为草稿」被点**恰好一次**（`window.__savedDraftClicks === 1`、按钮被置灰 = 页面有反应）、同屏的「预览」「发表」**0 次**（`__previewClicks` / `__publishClicks === 0`）、再等 3 秒仍不重复点；**反向**：从 content script 隔离世界写一份**没有** `saveDraft` 的产物槽（带 `targetTabId`，只有该页消费），正文照样落进编辑器但一个按钮都不点，30 断言 |
| `verify23.js` | 真实 Chrome E2E（**小红书 / X 内容脚本 + 「只填不发」红线**）：起本地 HTTPS 假服务器，`--host-resolver-rules` 把 `creator.xiaohongshu.com` 与 `x.com` 都指到 127.0.0.1（不登录、不发布、不访问真实平台），假发布页按真机调研的形状写（小红书 placeholder+maxlength 标题框 / quill 风 contenteditable 正文 / **`accept=".jpg,.jpeg,.png,.webp"`** 文件输入——真机实测小红书的真实 accept，不含 "image" 子串；X 的 `data-testid=tweetTextarea_0` + `role=textbox` DraftJS composer；话题联想下拉；**带点击计数器的发布按钮**）。断言：两个脚本各自挂面板、以 content script 身份写的产物槽走「`storage.onChanged` → 归属校验 → 队列 → 填入」真实路径；标题/正文/图片/话题逐项填入后**回读校验**、面板显示「已填好，待发布」且填入按钮禁用；X 超 280 字给超限警告不静默；**未登录**（登录遮罩）时给登录提示且一个字都不填；平台隔离（小红书页不消费 x 的槽）；**红线**——`publishClicks === 0` / `PostClicks === 0`；**⑧「页面已经有图」两组**（2026-11-15 真机结论入账）：⑧-A 假成功守门——预先渲染 1 张缩略图 + change 之后不加图（复刻真机隐藏 input 的行为），填入**不得**报「已填好，待发布」且诊断要说清「图片没有进去」、详情要有「N → M / 应传 K 张」的增量（防 `thumbs.count >= files.length` 绝对数量复辟）；⑧-B 已有图诊断——文件输入 `hidden` + 类名为空 + 真机形状 accept（复刻真机页面状态 B），诊断必须归因「页面上已经有图」并告诉用户关掉重开，且**不得**出现「平台可能改版了」，109 断言 |
| `verify24.js` | 真实 Chrome E2E（**三平台入口的平台选择路径**，bridge + popup 两侧）：起本地 HTTPS 假服务器，`--host-resolver-rules` 把 `mp.weixin.qq.com` / `creator.xiaohongshu.com` / `x.com` **三个域名全指到 127.0.0.1**（不登录、不发布、不访问真实平台；假发布页上放一个域名标记，用来证明「开的确实是那个平台的发布页」而不是又开了一个公众号编辑器）。断言：预览页的 bridge 选择器三个平台（id / 标签逐字、默认微信、`aria-pressed`）、主按钮文案随平台变；点小红书 → SW 开 `creator.xiaohongshu.com` 发布页且状态行点名小红书，点 X → 开 `x.com` 发布页，切回微信 → 仍开带 token 的公众号编辑器页（既有路径没被改坏）、预览页无脚本异常；popup 侧（直接打开 `chrome-extension://<id>/popup/popup.html`）：三个平台按钮与默认选中态、提示文案与「打开发布页」按钮说明随平台变、点「打开发布页」开所选平台的页、**拖入裸 HTML 按所选平台路由**（platform 随 payload 走）且拖拽回执点名平台；42 断言 |
| `verify25.js` | 真实 Chrome E2E（**第三方网页调起入口 `onMessageExternal` 全链路**）：起本地 HTTPS 假服务器，`--host-resolver-rules` 把 `tool.example.com` / `a.example.com` / `evil.com` / `example.com.evil.com` / `creator.xiaohongshu.com` **全指到 127.0.0.1**（不登录、不发布、不访问真实平台）。假「第三方工具页」跑在 `tool.example.com` 上，用 `chrome.runtime.sendMessage(扩展 ID, {type:'pubkit:deliver', payload}, cb)` 真发消息，页上再放一个**带点击计数器的发布按钮**；假小红书发布页沿用 `verify23` 那套真机形状（placeholder+maxlength 标题框 / contenteditable 正文 / `accept=".jpg,.jpeg,.png,.webp"` 文件输入 / 渐进披露 / 话题联想下拉 + `a.tiptap-topic[data-topic]` 真机 chip）。断言：① 空白名单 ⇒ `origin_not_allowed`，且 storage 里既无稿件槽也无失败台账、发布按钮 0 次；② 白名单放进精确 origin ⇒ `ok:true` + `state:'queued'`，SW 真开小红书发布页、标题/正文/图片逐项落位、面板「已填好，待发布」、`mp_injector_seen` 台账同一套、重复投递 `duplicate` 不重复开页；③ 非 `pubkit:deliver` 消息 ⇒ `bad_message` 且零副作用；④ 未知平台 ⇒ `unsupported_platform` 且留失败台账（与宿主路径同口径）；⑤ 通配 `*.example.com` 放行子域（含多级、任意端口、http），四例绕过串（`example.com.evil.com` / `evil.com/?x=example.com` / `evil.com#example.com` / `user@example.com.evil.com`）全拒且不开页、不点发布；⑥ `autoInject` 缺省 = 自动填正文（与宿主路径同解释）、显式 `false` = 只挂预览卡不填、带 `targetBrowser` 也照常路由（外部投递不指定浏览器）；⑦ popup 白名单管理 UI（直接打开 `chrome-extension://<id>/popup/popup.html`）：空白名单时那句「当前不允许任何外部网页调起 PubKit」在、非法串被拒不进白名单、合法/通配条目可加可删、删空后提示回来，且**从这里加的白名单真的放行**（同一个 storage 键）；⑧ 全程 **红线**：两边的发布按钮点击计数都是 0、工具页与发布页都无脚本异常，91 断言 |


E2E 起本地 HTTPS 服务并把 `mp.weixin.qq.com` 用
`--host-resolver-rules` 指到 `127.0.0.1`，因此**不需要真实微信账号**。

### 必要启动参数

```js
puppeteer.launch({ headless: 'new', args: [
  '--no-sandbox', '--disable-setuid-sandbox',
  '--no-proxy-server',              // macOS 系统代理会劫持请求，必须禁用
  '--disable-extensions-except=' + EXT,
  '--load-extension=' + EXT,
  '--ignore-certificate-errors',
  '--host-resolver-rules=MAP mp.weixin.qq.com 127.0.0.1:' + port
]})
```

证书在 `certs/`（`cert.pem` + `key.pem`），可用 `mkcert.sh` 重新生成。

### 「总是新开一个编辑器标签页」这条契约

service worker 的 `handleImport` 现在**总是** `chrome.tabs.create` 开一个新的
编辑器标签页，把产物写进 storage 并带上 `targetTabId`；只有那个新页的
content script 会消费它（它先向 SW 问自己的 tabId，再比对 `targetTabId`）。
**原来开着的编辑器页不再被注入**——用户正在写的稿子不会被劫持。

因此这些 suite 的断言对象都换成了「新开的那个页」，并额外断言
「原来那个页还是空的 / 没被改动」：

| suite | 新页断言 | 原来那个页的断言 |
| --- | --- | --- |
| `verify4.js` | popup 触发的三次注入都落在新页上 | 正文仍 < 200 字节 |
| `verify17.js` | popup 注入的全组件产物落在新页上，净化结果照旧 | —（交互断言全读新页） |

怎么找「新开的那个页」：**点击前**记下所有编辑器页的 `target()._targetId`
集合，之后取差集。不靠 `browser.pages()` 的顺序——那个顺序不保证是打开顺序。

怎么等注入完成：轮询（最长 30 秒、每 800ms 一次），查到正文区出现内容即停。
不写死固定时长：新页要等正文区渲染（真机约 7.7s）再自动注入。

假编辑器 URL **必须带 token**（`&token=522370588`）：service worker 从已打开的
mp 页面里提取登录凭据再拼进新页 URL，真机上少了它微信会跳「请重新登录」，
正文永远不渲染。带上 token 也顺带把 SW 的 token 提取路径覆盖到了。

这些共用逻辑放在 `lib/fresh-editor.js`，改契约时只改那一处。

`editorHtml()` 还会在正文区之后**纯追加**一条底部操作条（`bottomActionStub`）：
`.page_action` 容器里三个真按钮「保存为草稿 / 预览 / 发表」，各带一个点击计数器
（`window.__savedDraftClicks` / `__previewClicks` / `__publishClicks`）。它只服务
自动存草稿这条链——真机上那三个按钮是 pageAction、没有已知选择器，只能按可见文案找，
所以 E2E 必须有一个**真的可点**的按钮来证明「按文案找 → 点下去」这条路通。
「发表」那个按钮是**反例**：断言它 0 次被点，才算真的验到了排除规则。
追加不改上面任何一行，既有 suite 的断言一个都不受影响。

## 当前基线

- 单元：**72 文件全过**（7 个语法门 + extract + 63 个 `t_*.js` + `GUARD ~/.pubkit 隔离` 闸门），合计 **9278 断言**
- E2E ：**20 个 suite 全过，940 断言**（verify2 14 / verify3 15 / verify4 30 / verify5 21 / verify6 17 / verify7 28 / verify9 17 / verify11 29 / verify12 19 / verify13 317 / verify15 22 / verify16 11 / verify17 53 / verify18 7 / verify19 30 / verify20 38 / verify21 30 / verify23 109 / verify24 42 / verify25 91）

> **`tests/e2e/verify22.js`（注入态交互审计 harness，未纳入 `run-e2e`）**：
> 2026-11-14 注入态交互审计的驱动脚本，33 个实例 × 2 模式（注入态 + 纯页对照态），
> 按需跑：`node tests/e2e/verify22.js`，可用环境变量 `MP_AUDIT_BLOCKS=25,27` /
> `MP_AUDIT_MODES=injected` 裁剪，`MP_AUDIT_DEBUG_DOM=1` 打开落定轮询诊断。
> 它输出 `RESULT: N passed, M failed`（口径 = 66 个实例，UNCERTAIN 计入 failed），
> 但**不**作为 `run-e2e` 的通过线，原因有三：① 全量两态实测 **46.4 分钟**
> （修掉落定判据缺陷前是 50 分钟以上还没跑完；注入态约 4 分钟、对照态约 42
> 分钟，按需跑 `MP_AUDIT_BLOCKS=33` 只要 1 分半）；② 对照态预览页同时挂着 10 来块
> `repeatCount="indefinite"` 的 SMIL + 退场后 6937×14121 的浮层盒，主线程一紧
> 就会读到动画中段（审计 H1–H4 定性为非缺陷，实测浮动在同一批 25–31 块上，
> 注入态两轮 33/33 全 PASS）；③ 它的通过依赖前置条件
> 「先把开屏浮层退场」，与 `run-e2e` 里其他 suite 的「独立可跑」语义不同。
> 耗时与稳定性达标后加进 `SUITES` 只需改一行，`RESULT:` 契约行已经写好。
> 审计报告见 `内部设计记录（未随公开导出提供）`。

> `run-unit.js` 的末行按**文件**计数（`RESULT: 72 passed`，含 `GUARD ~/.pubkit 隔离` 这一行闸门）；**断言合计由紧随其后的 `ASSERTIONS:` 行直接打出**（只累加 `t_*.js` 的通过断言，语法门 / extract / GUARD 不产出断言数）。2026-11-15 加这一行之前，合计全靠 `grep -E "^  t_"` 把各文件的 `ok` 手加一遍——这就是三份文档的合计反复停在同一个过期值上的原因（守护 ③ 只查三份互相一致，不与实跑比对）。对账时拿 `ASSERTIONS:` 那个数与下面这行的 **9278** 比，不一致就是有测试加了/删了断言而文档没跟上。
> ✅ 2026-11-22（B 子集）：`t_platform_content` 新增 49 条话题断言，合计 9229 → **9278**。
> ✅ 2026-11-25：`verify16` 的抽取清单补齐（E2E 回到 20 套件 / 940 断言）后，三处同步为 **9278**
> （`ASSERTIONS: 9278`），守卫绿；此前的「三处仍写 9229」提示已过期，不再适用。
> 基线变更时同步更新此处与仓库根 `README.md` 的「当前状态」。
>
> **`tests/visual-baseline/` 不进门禁计数**：那是个**像素回归 harness**（B3 组件
> 677 画布 + B5 插件 popup），脚本是 `shoot.cjs` / `shoot-plugin.cjs` /
> `compare.cjs` / `compare-plugin.cjs` + 零依赖 `png.cjs`，没有 `t_` 前缀、
> 不被 `run-unit.js` 自动发现，跑法与口径写在 `tests/visual-baseline/README.md`
> （§一–§八 是 B3 组件，§十–§十一 是 B5 插件 UI）。要「组件默认审美 / 插件样式
> 没被改坏」的像素证据时手工跑它，不接进 `run-unit` / `run-e2e`。
>
> **2026-11-14 B2 新增 `t_tokens_guard.js`**（mpdesign 回流合并后 `t_*.js` 60 → 61、
> 单测文件 68 → 69）：它守的是**源码写法**（`components/*.js` 里的字面量），与
> `t_skill_components.js` 守的**产物**互补——产物对了但源码里又躺一个字面量，
> 只有它能抓到。三层令牌对照与撞名裁决见 `内部令牌对照文档（未随公开导出提供）`。
>
> **2026-11 旧交接移除，2026-11-14 新入口回归**：旧交接的 serve 页面 + 页内导入按钮 +
> `#mp-injector-payload` payload script 仍处于移除状态；`plugin/page/bridge.js` 与
> `tests/t_bridge_page.js` 这两个**文件名**被新入口重新启用，但实现完全不同——
> 新 bridge 是 content script，只在 Skill 预览页（`#pv-preview` + `#pv-zoom-inner`）
> 上挂按钮，点击走 SW 既有的 `mpImport` 路由，不读 payload script、不需要本地服务。
> `tests/e2e/verify8.js`、`tests/e2e/verify10.js` 仍保持移除；verify11 的「文章页点导入」组
> 仍不再适用，verify17 的注入入口仍是 popup 快速注入（同一条 SW 链路）；新入口的全链路
> 由 `verify21.js` 覆盖。

### verify15：五个组件的**真实点击**验收

2026-10-25 新增。verify12 验的是单个组件，verify15 把**全部五个**组件的交互
一次性点一遍——每个都断言「点击前后的可观测状态不同」，不看结构，只看行为。

存在的理由同样：这三个功能性 bug 之所以长期潜伏，就是因为**没有任何一条测试
真的点过组件**：

| 根因 | 表现 | 修法 |
| --- | --- | --- |
| `<animateTransform>` 写在热区 rect **内部** | SMIL 作用于自己的父元素 → 动画的是那个透明热区，画面不动 | 动画与热区 rect **并列**放在被动画的 `<g>` 内 |
| 两条动画放在**兄弟** `<g>` 里 | `begin="click"` 只对祖先链生效，兄弟动画不触发 | 同一条动画链上的元素必须同处一个 `<g>` |
| 遮罩 rect 画在封面文字**之前** | 点文字命中的是 `<text>` 而非热区 rect | rect 后绘制（在上层） |

> 另有一条与实现无关的规律值得记：**判据要看渲染高度
> （`getBoundingClientRect`），不能看 `height` 属性值**。
> Chrome 动画 `<svg>` 的 `height` 属性时，属性值本身不变（60 仍是 60），
> 但布局真的重排了（渲染高度 60 → 120）。断言写错地方就会误判成"没动"。

### verify12：组件交互的**真实点击**验收

2026-10 新增。存在的理由是它抓到了一个此前漏网的功能性 bug：
`reveal` 与 `card-flip` 的动画**根本不触发**——单元测试全绿、E2E 也全绿，
但没人真的点过。

两个根因（都已修）：

1. **`<animate>` 作用于自己的父元素**。原实现把 `<animate>` 输出成 `<svg>` 的
   直接子元素，于是被动画的是整个 `<svg>` 根——点击后「整块消失」，
   而封面层 opacity 恒为 1，正文永远露不出来。
2. **段数不匹配会让整条动画静默失效**。`values`(2 段) / `keyTimes`(3 段) /
   `keySplines`(1 条) 三者不齐时，浏览器不报错、不降级、就是不动。

这个 suite 只做一件事：**真的点一下，看结果变没变**。覆盖
`reveal` 淡出、`card-flip` 翻面、`drag-carousel` 横向滚动吸附、
`swipe-gallery` 自动播放推进。

> 教训与本项目 README 里记过的 ProseMirror 选区 bug 同一模式：
> **没有真实交互断言的结构性 bug 一律漏网**。结构断言（"字符串里有
> `attributeName="opacity"`"）挡不住这类问题。

---

> **公开导出说明**：本目录不包含 `t_skill_components.js` 与 `t_tokens_guard.js`。
> 前者校验源仓库内部三份文档的测试基线计数，后者依赖未公开的令牌对照设计文档；
> 两者都依赖公开导出里不存在的 README 结构或内部文档。组件行为本身由其余
> `t_*.js` 与真实 Chrome E2E 覆盖。上文的「72 文件」与断言总数是源仓库全量基线
> （会随源仓库更新），公开导出的实际数字以 `node run-unit.js` 末行为准。
