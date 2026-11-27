# PubKit 0.5.0 安装说明

`PubKit-0.5.0-complete.zip` 是一套「把自包含 HTML 填进微信公众号 / 小红书 / X 发布页」的
工具链。发布按钮始终由你自己按，这个工具只负责填入。

## 下载哪个

| 压缩包 | 里面有什么 | 怎么用 |
| --- | --- | --- |
| `PubKit-0.5.0-complete.zip`（推荐） | `extension/` + `skill/` + `agent/` + `docs/` + `安装说明.md` | 解压后按本说明装扩展；用 Agent / CLI 时再注册宿主、安装 Skill |
| `pubkit-extension-0.5.0.zip` | 只有浏览器扩展；zip 根目录就是 `manifest.json` | 解压，在「加载已解压的扩展程序」里选中根目录带 `manifest.json` 的那个文件夹 |
| `pubkit-skill-0.5.0.zip` | 只有投递 Skill；zip 根目录是 `SKILL.md` | 解压到 `<Skill 根目录>/pubkit/`。宿主不在这个包里，只在完整包 |

> **发布页文件名与标签**：完整包的文件名是 `PubKit-0.5.0-complete.zip`，Release 页标签为「完整包」；
> 安装说明单独下载时文件名为 `INSTALL.md`，Release 页标签为「安装说明」，完整包内仍叫 `安装说明.md`。

Release 页共 6 个资产：`PubKit-0.5.0-complete.zip`、`pubkit-extension-0.5.0.zip`、
`pubkit-skill-0.5.0.zip`、`INSTALL.md`、`SHA256SUMS.txt`、`RELEASE_MANIFEST.json`。

完整包解压后包含四个目录，另有 `安装说明.md` 与许可证文件：

| 目录 | 是什么 | 要不要装 |
| --- | --- | --- |
| `extension/` | 浏览器扩展（Chrome MV3）。负责打开发布页，把标题 / 正文 / 图片 / 话题填进去，然后**停手**。 | 要装 |
| `agent/` | native messaging 宿主（`native-host.mjs`）+ 注册脚本（`register.sh`）。让命令行 / Skill 能把稿件投递给扩展。 | 用 Skill / CLI 才装 |
| `skill/` | Agent 侧 Skill：`pubkit`（发布编排）。 | 用 Agent 才装 |
| `docs/` | 协议、对外接口、各平台 DOM 分析等文档。 | 按需读 |

> **路径说明**：完整包里浏览器扩展在 `extension/`；`docs/` 里提到的 `plugin/`、
> `tools/`、`tests/` 是源码仓库路径，完整包不含 `tools/` 与 `tests/`。

> **只填不发**：三个平台的「发布」按钮都由你自己在发布页上点，本工具一次都不会替你点。
> 这是产品的硬边界，写死在代码与测试里。

---

## 一、安装扩展

1. 解压压缩包。完整包会得到一个 `extension/` 目录；扩展 zip 解压后根目录直接就是
   `manifest.json` 所在的那个文件夹。
2. 浏览器地址栏输入 `chrome://extensions` 回车。
3. 打开页面右上角的「**开发者模式** / Developer mode」开关。
4. 点「**加载已解压的扩展程序** / Load unpacked」，选中上面那个目录。
5. 加载后，扩展卡片上会显示一串 **32 位扩展 ID**（形如
   `abcdefghijklmnopabcdefghijklmnop`）。**记住它，第二步注册宿主要用。**

### ⚠️ 扩展 ID 由扩展目录的「绝对路径」决定，路径一变 ID 就变

本扩展的 `manifest.json` **没有 `key` 字段**。对「加载已解压的扩展程序」这种方式加载的
扩展，Chrome 算出的扩展 ID 是**从该目录的绝对路径派生**的。也就是说：

- **只要你移动或重命名扩展目录（改变了它的绝对路径），扩展 ID 就会变。**
- ID 一变，第二步注册的 native messaging 宿主就不再认这个扩展（宿主配置里烤着旧 ID），
  之后 Skill / CLI 就再也投不进稿件，`chrome://extensions` 上也会看到 ID 换了。

所以：**把压缩包解压到一个你确定长期不挪动的地方，再加载扩展目录。** 如果日后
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
  Windows 需要先安装 **Git Bash**（Git for Windows 自带），在 Git Bash 里运行
  `bash agent/register.sh …`；不要用 cmd 或 PowerShell 直接执行 `.sh`。
- 注册完要**完全退出浏览器再重开**（Chrome 会留在后台，宿主配置只在浏览器启动时读一次）。

> **为什么压缩包里没有预置注册产物**：注册产物会烤进**本机 node 的绝对路径**和
> **你这台机器的扩展 ID**，换台机器、换个 Node 版本、或扩展 ID 一变就全是错的。
> 所以它没法预先打包，必须由你在自己机器上现生成——这也是为什么这一步
> **每台机器都要重做一次**，且本包**不含**预置的宿主注册产物。

---

## 三、安装 Skill（用 Agent 才需要）

把本包里的 `skill/pubkit/` 整个目录放进你的 Skill 根目录，目录名保持 `pubkit`：

```
<你的 Skill 根目录>/
└─ pubkit/              ← 来自本包的 skill/pubkit/
```

- `skill/pubkit/` 是自包含的：`SKILL.md`、CLI 与共享投递实现都在目录内，不依赖其它 Skill。
- 如果你下载的是单独的 `pubkit-skill-0.5.0.zip`，解压后根目录就是 Skill 内容；宿主仍需从
  完整包获取，并完成第二步注册。

---

## 四、开始使用

1. 在浏览器里打开并登录目标平台的发布页（公众号后台 / 小红书创作服务平台 / X）。
2. 点工具栏里的 PubKit 图标，选择目标平台。
3. 粘贴自包含 HTML（可选填标题），点「注入到编辑器」。
4. 在发布页检查标题、正文、图片与话题。
5. 确认无误后，**自己**点发布。

> **只填不发**：插件不会点发表 / 发布 / 群发 / Post。唯一的例外是兼容预览页（例如
> mpdesign）选公众号时，正文注入成功后会替你点一次「保存为草稿」；popup、拖拽与
> Agent publish 都不会自动存草稿。

- **需要公众号 SVG 交互排版**：请单独安装外部排版产品 **mpdesign**（原 mp-wechat-layout），
  它不是 PubKit 的一部分，也不由本包提供。PubKit 只负责把排版产物投递到发布页，
  不依赖排版实现即可工作。

---

## 五、许可证

PubKit 采用 **PolyForm Noncommercial 1.0.0**（source-available，不是 OSI 定义的开源软件）：

- 许可证全文：<https://polyformproject.org/licenses/noncommercial/1.0.0>
- **Required Notice: Copyright Duyuxuan (https://pubkit.dyxuuu.com/)**
- 商业使用需要单独授权，见完整包根目录的 `COMMERCIAL.md`，或
  <https://github.com/du-yuxuan/pubkit/blob/main/COMMERCIAL.md>。

许可证与 Required Notice 随分发包一起提供：扩展 zip 根目录含 `LICENSE` 与
`THIRD_PARTY_NOTICES.md`；Skill zip 根目录含 `LICENSE`；完整包根目录含
`LICENSE`、`COMMERCIAL.md` 与 `THIRD_PARTY_NOTICES.md`。
