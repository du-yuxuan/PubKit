# 视觉基线

> 2026-11-14 · 对应融合执行计划 B 线：**B3 第 4 条**（组件）+ **B5**（插件 UI）。
> 作用：把「默认审美没被改坏」从一次性的肉眼结论，变成**可复算的像素证据**。
>
> 两份基线拍的是**两个不同的对象**，判据也不同，不要混用：
>
> | 基线 | 对象 | 判据 | 脚本 |
> | --- | --- | --- | --- |
> | §一–§八 | 文章里的组件（skill 的 677 画布 demo 页） | 按 `[data-block]` 逐块 | `shoot.cjs` / `compare.cjs` |
> | §十 | 插件自己的 UI（`plugin/popup/popup.html`） | 整页像素 | `shoot-plugin.cjs` / `compare-plugin.cjs` |

## 一、结论（先看这个）

| 页面 | 块数 | 截图块数 | 盒子尺寸 | 像素比对（tolerance=0） |
| --- | --- | --- | --- | --- |
| `demo/all-components-preview.html` | 73 | 72 | 73/73 一致 | **72 identical / 0 different** |
| `demo/style-demo.html` | 33 | 32 | 33/33 一致 | **32 identical / 0 different** |

对照的是两棵树：

- **before** = `git archive 584ab0d`（B2 之前的原始树）
- **after** = 当前工作树（B2 之后）

而且不止像素一致——**两个页面 rebuild 出来的 HTML 逐字节相同**
（`all-components-preview` md5 `63c623695e1cb87b7ba5e933bda23e0c`，
`style-demo` md5 `ad95e01f97508a8c499ba9234330f8d7`），
**全尺寸截图集合的哈希也相同**（`952cc73d…` / `7aa8b840…`）。

所以 B2 的 9 处 `8 → T.space.sm` 与 `spacer-collapse` 的曲线归口是**纯写法改动**，
零视觉变化——这是 B2 报告里「245 个块逐字节相同」的独立复验（不同工具、不同判据）。

## 二、目录

```
tests/visual-baseline/
  shoot.cjs       逐块截图（puppeteer）
  compare.cjs     逐块像素 + 盒子几何比对
  png.cjs         无依赖 PNG 解码/编码/降采样/比对
  before-all/     all-components 的 before 小图 + index.json
  after-all/      all-components 的 after 小图 + index.json
  before-style/   style-demo 的 before 小图 + index.json
  after-style/    style-demo 的 after 小图 + index.json
```

小图是 **4× 降采样**（677 画布 → 169px 宽），只为入库看形；判读请用全尺寸。
全尺寸 PNG 在系统临时目录（本机的绝对路径见 §六）。

## 三、截图口径（改这里就等于改基线）

| 项 | 值 | 为什么 |
| --- | --- | --- |
| 视口 | 1000×800，`deviceScaleFactor: 1` | 与注入态审计（verify22）同口径 |
| 缩放 | **强制 1**：把 `#pv-zoom-inner` 的 `zoom` 钉成 1 | 预览外壳的 `__fitZoom()` 按 `clientWidth` 算比例，窗口一窄整页缩放，基线就不再是 677 画布原尺寸 |
| 远端图 | **一律替换成确定性占位图** | 见 §四 |
| SMIL | `pauseAnimations()` + `setCurrentTime(0)` | 见 §五 |
| 等待 | `load` + 轮询 `document.images` 全部 `complete`，再轮询块几何连续 3 帧不变（20s 超时） | `networkidle0` 在 style-demo 上不收敛（远端图被拦后仍挂 60s）；固定 `sleep` 在慢机器上就是 flaky——`verify17.js` 刚从固定 sleep 改成轮询，同一个理由 |
| 超高的块 | 只截顶部 **4000 CSS px**，记 `clipped: true` | `spacer-collapse` 在 t=0 还没塌陷，盒子是 677×99704；整块存下来既没信息量又撑爆仓库。**完整盒子尺寸仍进 `index.json`，由 compare 侧比几何** |
| 零高度的块 | 不截图，记 `skipped: 'zero-height'`，只比几何 | `spacer-collapse` 的设计终点就是 height 0；给它截图只会拿到 puppeteer 的 "Node has 0 height" |

### 为什么不用 ego-browser

任务书写的是 ego-browser。本机 `chrome-devtools` MCP 连接失败、ego-browser 不可用；
而 puppeteer 是仓库 `tests/node_modules` 里已有依赖、E2E 全套在用的同一套浏览器驱动，
可脚本化、可复跑。**这是口径变更，不是降级**——用 ego 手工截图反而无法做到
「同一脚本对两棵树各拍一次」这种可比性。

## 四、为什么远端图必须换成占位图

两个 demo 页各有 **49 处远端 `background-image`**（`all-components-preview` 走
`images.unsplash.com`，`style-demo` 走 `picsum.photos`）。留着它们，基线有两个致命问题：

1. **离线跑不了**——`style-demo` 的 `goto` 直接 60s 超时（本机实测）。
2. **不可复现**——CDN 返回的照片会变，before/after 的差异里就混进「照片换了」
   这种与我们的代码无关的噪声，真正的回归会被淹没。

所以 `shoot.cjs` 拦掉所有非 `file://` 请求，按 URL 的 FNV-1a 哈希回一张**确定性占位图**
（同 URL 永远同色，不同 URL 大概率不同色，所以「引错了图」仍能被抓到）。

**代价说清楚**：这份基线记录的是**组件框架 + 排版 + 色板角色**，不是照片内容本身。
照片相关的回归（图被裁、比例错、载体选错）仍能从「占位图铺没铺满盒子」看出来，
但「引错了一张具体的照片」只能靠 `index.json` 的几何 + 代码审查。

## 五、为什么 SMIL 必须 seek 到 0

`auto-carousel` / `swipe-gallery` / `danmaku` / `parallax-scroll` / `motion-in(loop)` /
`auto-motion` / `zone-flip` / `frame-anim` 的动画是 `begin="0s"` + `repeatCount="indefinite"`。
截图的时刻差几毫秒就是另一帧，而「等几何稳定」抓不到它们——几何本来就不动，
动的是 `opacity` / `transform`。

所以每棵 `<svg>` 都 `pauseAnimations()` 再 `setCurrentTime(0)`：

- **seek 到 0 而不是「停在当前」**——当前时刻取决于机器快慢，换机器复现不了；
- `begin="click"` 的动画在 t=0 仍处于**基态（未点击）**，正是基线要的形态。

自检：同一条命令对同一页面跑两遍，72/72 与 32/32 块**逐像素相同**。
没有这个自检，「零差异」可能只是「两次都糊在同一帧」。

## 六、全尺寸 PNG 的绝对路径（本机，临时目录）

```
本机路径\AppData\Local\Temp\b3-scratch\final\before-all\full\    (72 张, 912 KB)
本机路径\AppData\Local\Temp\b3-scratch\final\after-all\full\     (72 张, 912 KB)
本机路径\AppData\Local\Temp\b3-scratch\final\before-style\full\  (32 张, 618 KB)
本机路径\AppData\Local\Temp\b3-scratch\final\after-style\full\   (32 张, 618 KB)
```

差异图（本轮为空——零差异，所以目录里没有文件）：

```
本机路径\AppData\Local\Temp\b3-scratch\final\diff-all\
本机路径\AppData\Local\Temp\b3-scratch\final\diff-style\
```

> `%TEMP%` 会被系统清理。要长期保留，把上面四个 `full/` 目录拷到别处即可；
> 随时也可以用 §七 的命令重新生成。

## 七、怎么重跑

```bash
cd <repo>

# 1) 取 before 树（B2 之前的原始提交）并 build 出两个预览页
mkdir -p /tmp/vb/before
git archive 584ab0d skill demo shared | tar -x -C /tmp/vb/before
cd /tmp/vb/before/skill/mp-wechat-layout
node cli.js build ../../demo/all-components-preview.spec.json -o ../../demo/all-components-preview.html
node cli.js build ../../demo/style-demo.spec.json            -o ../../demo/style-demo.html

# 2) build 出 after 的两个预览页（不许直接改 demo/*.html，产物落临时目录）
cd <repo>
node skill/mp-wechat-layout/cli.js build demo/all-components-preview.spec.json -o /tmp/vb/after-all.html
node skill/mp-wechat-layout/cli.js build demo/style-demo.spec.json            -o /tmp/vb/after-style.html

# 3) 截图（--full 同时落全尺寸；--scale 4 是入库小图的降采样倍数）
node tests/visual-baseline/shoot.cjs /tmp/vb/before/demo/all-components-preview.html /tmp/vb/before-all  --full --scale 4
node tests/visual-baseline/shoot.cjs /tmp/vb/after-all.html                          /tmp/vb/after-all   --full --scale 4
node tests/visual-baseline/shoot.cjs /tmp/vb/before/demo/style-demo.html             /tmp/vb/before-style --full --scale 4
node tests/visual-baseline/shoot.cjs /tmp/vb/after-style.html                        /tmp/vb/after-style  --full --scale 4

# 4) 比对（tolerance=0 是最严；只想抓「肉眼可见」的回归可给 2–3）
node tests/visual-baseline/compare.cjs /tmp/vb/before-all   /tmp/vb/after-all   --diff-dir /tmp/vb/diff-all
node tests/visual-baseline/compare.cjs /tmp/vb/before-style /tmp/vb/after-style --diff-dir /tmp/vb/diff-style
```

`compare.cjs` 的退出码：0 = 全部一致，1 = 有差异（可直接接进 CI）。

**没有回归时预期看到**：`几何：N 块盒子尺寸全部一致。` + `COMPARE RESULT: N identical, 0 different`。

## 八、局限（读结论时要扣掉的部分）

1. **只覆盖 `begin="0s"` 的初态**。点击类组件（reveal / card-flip / door-reveal /
   popup-card / tap-switch / zone-flip / nested-reveal / layer-reveal / wipe-reveal /
   clip-reveal / dismiss-overlay）在基线里都是**未点击**的形态；点击后的形态由
   `tests/e2e/verify15.js`（22 断言）与 `verify17.js`（53 断言）覆盖，不在本基线里。
2. **远端图被替换**（§四），所以照片内容相关的变化不在基线判据内。
3. **`spacer-collapse` 的塌陷终点没有像素证据**：t=0 时它还没塌（97704px），基线只截了
   顶部 4000px。它的契约（`display:block`、塌到 0 不留行盒）由
   `tests/t_skill_components.js` 与 `tests/e2e/verify17.js` 结构断言守护。
4. **单一浏览器**：只有本机 Chrome 一个引擎。Firefox/Safari 的 SMIL 与字体度量差异未覆盖。
5. **字体**：截图用的是本机字体栈（PingFang 缺失时回落到 Microsoft YaHei 等）。
   换机器重跑可能因字体栅格化差异产生 1–2 级抗锯齿抖动，这是 `--tolerance` 存在的原因。
6. **真机未验**：这份基线证明的是「Chrome 里没变」，不是「微信里没变」。

## 九、B3 期间顺带发现的两处口径事实（不影响本基线结论）

- `demo/*.html` 的**仓库版本与 rebuild 结果只差行尾**（工作树 CRLF / 构建产物 LF）；
  按行比对完全一致。所以「仓库里的 demo 页是旧的」这个担心不成立。
- `tests/e2e/mkcert.sh` 在本机是坏的（硬编码 `/tmp/chrometest/certs` + `#!/bin/zsh`，
  而 `verify17.js` 读 `tests/e2e/certs/`）。当前 `tests/e2e/certs/` 里的证书是手工
  生成的（gitignored）。**没有改脚本**——它是 E2E 资产，不属于 B3 范围。
  Git Bash 下 `openssl -subj "/CN=…"` 需要 `MSYS_NO_PATHCONV=1`，否则 subject 会被
  改写成 Windows 路径。

---

## 十、插件 UI 基线（B5）

拍的是 `plugin/popup/popup.html` 整页，before = `git show HEAD:`（B5 之前），
after = B5 之后的工作树。**B5 只改样式块**，所以这份基线的意义是证明
「改动确实只落在它该落的地方」。

### 结论

| 状态 | 焦点 | 差异像素（420×1022） | 差异落在哪 |
| --- | --- | --- | --- |
| `default` | 无 | **0** | 静态布局逐像素相同 |
| `focus-btn` | `#openEditorBtn` | 536 | 单一条带 y758–794 = 次级按钮的 focus 圈 |
| `focus-primary` | `#quickInjectBtn` | 1508 | 单一条带 y238–280 = 主按钮的 focus 圈 |

**0 差异的 `default` 是最有价值的一行**：B5 把 `.mpi-drop-zone` 从
「块级 + `.mpi-drop-zone-hint { margin-top: 4px }`」改成「flex 列 + `gap: 4px`」，
排版结果必须一字不差——这一行证明它确实等价。

两个 focus 态各只有**一条**差异带，且带的位置与 `index.json` 里记录的
`active` 字段对得上：没有第三处意外改动。

### 口径

| 项 | 值 | 为什么 |
| --- | --- | --- |
| 视口 | 420×1000，`deviceScaleFactor: 1` | popup 的 body 固定 360px 宽，420 给滚动条留位；1000 覆盖整页不滚动 |
| `chrome.*` | **打桩**回「未连接 + 空台账」 | `file://` 下没有扩展上下文：`sendMessage` 走 lastError，`chrome.storage` 直接 undefined（`popup.js` 的 `refreshFailedLedger` 会同步抛 TypeError，把后面的监听器全带掉）。桩让页面落到**真实终态**且监听器挂全 |
| 过渡 | **轮询终值，不固定 sleep** | 见下 |
| 焦点 | `tabTo(选择器)`，按满 12 次没送到就 `exit 4` | 见下 |
| 截图 | `fullPage: true` | 一次拍全，不拼图 |

### 两个必须轮询的过渡（这份基线最主要的噪声来源）

`.quick-inject .btn-primary` 的 `background` 与 `.quick-inject textarea` 的
`border-color` + `box-shadow` 各带 150ms transition。不等它们跑完就拍，
before/after 会各自抓到不同的中间帧，看起来像大面积回归：

- 第一版没等按钮：before 抓到 `rgb(79,211,142)`、after 抓到 `rgb(99,216,155)`
  ——后者的提量正好是前者的 **1.28 倍**，整颗按钮 76% 的像素「不同」，全是中间帧。
- 第二版等了按钮没等 textarea：before 抓到 `taBorder rgba(7,184,91,0.698)` /
  `taShadow 1.32925px`，after 抓到 `rgb(7,193,96)` / `2px`——868 像素「不同」，
  而两者焦点完全相同（都是 `clearCacheBtn`）。

所以 `settle()` 每次都带 `active` / `taBorder` / `taShadow` / `btnBg` /
`btnDisabled` 五个**证据字段**落进 `index.json`。没有它们，「差异是回归还是
没等过渡」分不清——上面两次都是靠这些字段定位的。

### 为什么焦点不能写「按 N 次 Tab」

N 是拿 DOM 顺序猜的，而 popup 里有两个会让猜测失效的东西：

1. `#quickInjectBtn` 初始 `disabled`（`popup.js` 等用户粘了 HTML 才放开），
   **不在 tab 序里**——所以 `.btn-primary:focus-visible` 那套圈在初始态
   根本走不到，要拍它必须先往 textarea 敲个字符。
2. `.mpi-drop-zone` 是 `div` + `cursor:pointer`，**没有任何聚焦能力**。

第一版就是写死 3 次 Tab，结果 `focus-primary` 实际落在 `clearCacheBtn` 上，
「覆盖 `.btn-primary:focus-visible`」这个目的**静默没达成**——是 `active`
证据字段把它揪出来的。现在改成 `tabTo(选择器)` 边按边核对，按满 12 次还
没到就报错退出：宁可失败，不要一张名不副实的基线。

> 这两条同时也是 **B5 的记录项**（不是脚本缺陷）：
> ① 主按钮在可用前键盘不可达是 disabled 按钮的正常语义，无需改；
> ② 「点击选择文件」纯鼠标可达，**修它要改 HTML/JS，B5 不动**。

### 怎么重跑

```bash
cd <repo>

# 1) 取 before 树（B5 之前的 popup.html）。popup.js 未改动，直接复用工作树的
mkdir -p /tmp/vb/b5-before /tmp/vb/b5-after
git show HEAD:plugin/popup/popup.html > /tmp/vb/b5-before/popup.html
cp plugin/popup/popup.js /tmp/vb/b5-before/
cp plugin/popup/popup.html plugin/popup/popup.js /tmp/vb/b5-after/

# 2) 截图（--full 同时落全尺寸；--scale 4 是入库小图的降采样倍数）
node tests/visual-baseline/shoot-plugin.cjs   /tmp/vb/b5-before/popup.html tests/visual-baseline/plugin-before --full --scale 4
node tests/visual-baseline/shoot-plugin.cjs   /tmp/vb/b5-after/popup.html  tests/visual-baseline/plugin-after  --full --scale 4

# 3) 比对（tolerance=0 最严）
node tests/visual-baseline/compare-plugin.cjs tests/visual-baseline/plugin-before tests/visual-baseline/plugin-after --tolerance 0 --diff-dir /tmp/vb/b5-diff
```

`compare-plugin.cjs` 的退出码：0 = 全部一致，1 = 有差异。
**注意**它比的是目录根下的**降采样小图**；要按全尺寸判读请用 §十一的口径
自己算一遍，或直接看 `full/` 里的原图。

### 局限

1. **只覆盖 popup**。注入态面板（`plugin/content/content.js` 的
   `#mp-injector-root`）要像素基线，得先有微信编辑器的宿主页——
   `verify13.js` 里的 `REAL_TOOLBAR_HTML` 就是那个 mock，但它跑在
   `https://` + 本地证书 + content script 注入的完整链路里，
   **复用成本高于收益**，本轮不做。面板的 B5 改动由
   `t_weui_tokens.js`（129 断言）+ `t_ui_render.js`（134）+ `t_import_ui.js`（66）
   与 `verify13` / `verify17` / `verify19` / `verify20` 的结构断言守护。
2. **只拍三个状态**：初始 + 两个按钮的 focus 态。错误态 / 上传中态要造数据
   （失败台账、上传中的图片），本轮未覆盖。
3. **单一浏览器**：只有本机 Chrome。
4. **`chrome.*` 是桩**，不是真实扩展环境——回执文案映射
   （`renderDropReceipt` 那些分支）不在基线判据内。

---

## 十一、B5 全尺寸差异的判读口径（可复算）

`compare-plugin.cjs` 默认比降采样小图，方便快速看「有没有变化」；要按
**全尺寸**判读「变化到底有多大、落在哪」，用下面这段（`png.cjs` 是零依赖的）：

```bash
B=<beforeDir>/full A=<afterDir>/full node -e "
const fs=require('fs'),path=require('path');const png=require('./tests/visual-baseline/png.cjs');
for(const s of ['default','focus-btn','focus-primary']){
  const a=png.decode(fs.readFileSync(path.join(process.env.B,s+'.png')));
  const b=png.decode(fs.readFileSync(path.join(process.env.A,s+'.png')));
  const d=png.diff(a,b,0);const W=a.width;
  const rows=new Array(a.height).fill(0);
  for(let i=0;i<d.mask.length;i+=4){if(d.mask[i]===255&&d.mask[i+1]===0&&d.mask[i+2]===255){const p=i/4;rows[(p-(p%W))/W]++;}}
  const segs=[];let cur=null;
  rows.forEach((v,y)=>{if(v>0){if(cur&&y===cur[1]+1){cur[1]=y;cur[2]+=v;}else{if(cur)segs.push(cur);cur=[y,y,v];}}});
  if(cur)segs.push(cur);
  console.log(s+': '+d.diffPixels+' px → '+segs.map(g=>'y'+g[0]+'-'+g[1]+'('+g[2]+'px)').join(', '));
}"
```

判读规则：**每个状态应当只有一条连续差异带**（一个 focus 圈就是一条带）。
出现多条、或某条带宽到跨整个控件，先怀疑「过渡没等完」或「焦点落错人」，
不要去改 tolerance——那是把证据调看不见。
