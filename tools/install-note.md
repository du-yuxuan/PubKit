# PubKit 0.5.0 安装说明

这个压缩包是一套「把排好的内容一键送进微信公众号 / 小红书 / X 发布页」的工具链，
解压后有四部分：

| 目录 | 是什么 | 要不要装 |
| --- | --- | --- |
| `extension/` | 浏览器扩展（Chrome MV3）。负责打开发布页，把标题 / 正文 / 图片 / 话题填进去，然后**停手**。 | 要装 |
| `agent/` | native messaging 宿主（`native-host.mjs`）+ 注册脚本（`register.sh`）。让命令行 / Skill 能把稿件投递给扩展。 | 用 Skill / CLI 才装 |
| `skill/` | Agent 侧两个 Skill：`pubkit`（发布编排）与 `mp-wechat-layout`（公众号 SVG 交互排版）。 | 用 Agent 才装 |
| `docs/` | 协议、对外接口、各平台 DOM 分析等文档。 | 按需读 |

> **只填不发**：三个平台的「发布」按钮都由你自己在发布页上点，本工具一次都不会替你点。
> 这是产品的硬边界，写死在代码与测试里。

---

## 一、安装扩展

1. 解压本压缩包，得到一个 `extension/` 目录。
2. 浏览器地址栏输入 `chrome://extensions` 回车。
3. 打开页面右上角的「**开发者模式** / Developer mode」开关。
4. 点「**加载已解压的扩展程序** / Load unpacked」，选中解压出来的 `extension/` 目录。
5. 加载后，扩展卡片上会显示一串 **32 位扩展 ID**（形如
   `abcdefghijklmnopabcdefghijklmnop`）。**记住它，第二步注册宿主要用。**

### ⚠️ 扩展 ID 由 `extension/` 目录的「绝对路径」决定，路径一变 ID 就变

本扩展的 `manifest.json` **没有 `key` 字段**。对「加载已解压的扩展程序」这种方式加载的
扩展，Chrome 算出的扩展 ID 是**从该目录的绝对路径派生**的。也就是说：

- **只要你移动或重命名 `extension/` 目录（改变了它的绝对路径），扩展 ID 就会变。**
- ID 一变，第二步注册的 native messaging 宿主就不再认这个扩展（宿主配置里烤着旧 ID），
  之后 Skill / CLI 就再也投不进稿件，`chrome://extensions` 上也会看到 ID 换了。

所以：**把压缩包解压到一个你确定长期不挪动的地方，再加载 `extension/`。** 如果日后
必须移动目录，重新加载扩展、拿到新 ID 后，照第二步重跑一次注册脚本即可恢复。

（补充：如果稿件里带**本地图片**，还要在 `chrome://extensions` 的扩展卡片上给本扩展
打开一次「**允许访问 file 网址** / Allow access to file URLs」，否则本地图片会取失败。
稿件里会带提示，不会静默丢图。）

---

## 二、注册 native messaging 宿主（用 Skill / CLI 才需要；**每台机器都要做一次**）

扩展负责在浏览器里填页，而命令行 / Skill 是通过本机一个 Node 进程当「宿主」，
把稿件转交给扩展的。这个宿主必须**按当前机器 + 当前扩展 ID** 注册一次：

```bash
bash agent/register.sh --extension-id <上一步记住的 32 位扩展 ID>
```

- **扩展 ID 从哪来**：`chrome://extensions` 页面上扩展卡片显示的那串 32 位字符。
- 脚本会自动探测本机装了的 Chromium 系浏览器（Chrome / Edge / Brave / Chromium /
  Opera / Vivaldi），给每个命中的浏览器写好宿主配置。
- 想先看看会写什么、暂不落盘：加 `--dry-run`。
- **Windows** 上走的是「注册表 + `.cmd` shim」，与 macOS / Linux 不同，同一个脚本会自动分流。
- 注册完要**完全退出浏览器再重开**（Chrome 会留在后台，宿主配置只在浏览器启动时读一次）。

> **为什么压缩包里没有预置注册产物**：注册产物会烤进**本机 node 的绝对路径**和
> **你这台机器的扩展 ID**，换台机器、换个 Node 版本、或扩展 ID 一变就全是错的。
> 所以它没法预先打包，必须由你在自己机器上现生成——这也是为什么这一步
> **每台机器都要重做一次**，且本包**不含** `本机宿主目录/` 目录。

---

## 三、安装 Skill（用 Agent 才需要）

把两个 Skill **并排**放进你的 Skill 根目录，保持 `pubkit/` 与 `mp-wechat-layout/`
同级相邻：

```
<你的 Skill 根目录>/
├─ pubkit/              ← 来自本包的 skill/pubkit/
└─ mp-wechat-layout/    ← 来自本包的 skill/mp-wechat-layout/
```

- `skill/pubkit/SKILL.md` 里有指向 `../mp-wechat-layout/references/...` 的**相对链接**，
  只有两个 Skill 并排安装时才成立。
- **只装 `pubkit`、不装 `mp-wechat-layout` 也能正常投递稿件**，只是会少一层
  「公众号 SVG 交互排版」的参考能力；要完整能力就两个一起装。
