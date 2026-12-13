# PubKit Agent 配置说明（给 LLM / Agent 读）

> **raw URL**：<https://raw.githubusercontent.com/du-yuxuan/pubkit/main/docs/AGENT_SETUP.md>
>
> 本文只负责**安装与验收**；稿件字段、spool 格式与平台规则以
> [`PUBKIT_PROTOCOL.md`](PUBKIT_PROTOCOL.md) 和
> [`INTEGRATE_YOUR_TOOL.md`](INTEGRATE_YOUR_TOOL.md) 为准。

PubKit 是本地多平台内容投递与填入工具：把单份自包含 HTML 按平台规范解析、处理素材并映射到微信公众号、小红书、X 发布编辑器。MpDesign 是独立可选上游，不随 PubKit 打包。

## 0. 本文适合谁 / 读完你会做什么

你是被派来执行的 Agent。读完你会安装 Skill、引导加载扩展、注册宿主并验收。

## 目标

读完本文后，Agent 应当能：

1. 把 `skill/pubkit` 安装到自己的 Skill 目录；
2. **引导你手动**加载 Chrome / Chromium 扩展；
3. 拿到扩展 ID 后注册 native messaging 宿主；
4. 用 `doctor` / `status` 验收；
5. 守住「只填不发」：Agent 不碰平台凭据，不点发布。

执行时守住这些边界：只填不发；超限只提示，不静默截断；不保存账号、密码、Cookie、token，账号凭证不离开本机；扩展必须你手动加载；Agent 不代登录。仅兼容预览页浮动按钮注入公众号时会点一次保存草稿，popup、拖拽、Agent / CLI 都不自动存草稿；小红书与 X 不碰草稿。

## 1. 前置条件

- 一台装有 Chrome / Chromium 系浏览器的机器（Windows / macOS / Linux 均可）。
- Node.js 可用（`node --version` 能跑）。
- Windows 需要 **Git Bash**（Git for Windows 自带）；`register.sh` 要在 Git Bash 里跑。
- 你已经拿到下面两种形态之一：
  - **完整包**：`PubKit-0.5.0-complete.zip`，解压后包含 `extension/`、`agent/`、
    `skill/pubkit/`、`docs/` 与 `安装说明.md`；
  - **源码 / 公开仓库**：根目录包含 `plugin/`、`agent/`、`skill/pubkit/`、`docs/`。
- 平台登录由你自己完成；Agent **不要**索要账号、密码、cookie 或 token。

## 2. 先确认目录形态

不同形态只差「扩展在哪」，宿主与 Skill 的路径相同：

| 形态 | 扩展目录 | 宿主 | Skill | 本文档 |
| --- | --- | --- | --- | --- |
| 完整包 | `extension/` | `agent/` | `skill/pubkit/` | `docs/AGENT_SETUP.md` |
| 源码 / 公开仓库 | `plugin/` | `agent/` | `skill/pubkit/` | `docs/AGENT_SETUP.md` |

如果你只下载了 `pubkit-skill-0.5.0.zip`，包里**没有宿主**；让你改用完整包，或从
源码仓库拿 `agent/` 三个文件（`native-host.mjs` / `register.sh` / `README.md`）。

## 3. 执行前读什么

先读协议文档与接入文档。稿件字段以它们为准。

## 4. 分步执行

读完后按下面编号做。每步写清动作、命令、预期结果和失败怎么办。

### 3.1 第 1 步：安装 Skill

动作：安装 Skill。

把 `skill/pubkit/` 整个目录放进 Agent 的 Skill 根目录，目录名保持 `pubkit`：

```text
<Skill 根目录>/
└─ pubkit/              ← 来自完整包或仓库的 skill/pubkit/
```

预期结果：目录里有 `SKILL.md`、`cli.js` 与 `lib/`。skill 是自包含的，不依赖其它 Skill。

失败怎么办：目录不齐就回到完整包或仓库重新复制。

### 3.2 第 2 步：引导你手动加载扩展（停止点）

动作：把下面编号交给你做。

**这是停止点。** 扩展必须由你在浏览器里手点加载。Agent **不得**尝试自动化、
绕过或代替你操作 `chrome://extensions`；也不要假设自己能调用浏览器扩展管理 API。

请把下面几步原样交给你，并等对方确认：

1. 打开 `chrome://extensions`；
2. 打开右上角的「开发者模式 / Developer mode」；
3. 点「加载已解压的扩展程序 / Load unpacked」；
4. 选择扩展目录：完整包选 `extension/`，源码 / 公开仓库选 `plugin/`；
5. 在扩展卡片上抄下 **32 位扩展 ID**（形如 `abcdefghijklmnopabcdefghijklmnop`）；
6. 如果稿件里有本地图片，在扩展卡片上打开「允许访问 file 网址 / Allow access to file URLs」；
7. 把扩展 ID 发给 Agent。

预期结果：扩展卡片出现，ID 已抄下，file 网址开关按需打开。

失败怎么办：少一项就停在这一步，不要继续注册。

让你确认这三件事后再继续：**扩展已加载**、**扩展 ID 已拿到**、**file 网址开关已按需打开**。

### 3.3 第 3 步：注册 native messaging 宿主（每台机器一次）

动作：在完整包根目录或仓库根目录运行注册命令。

```bash
bash agent/register.sh --extension-id <扩展 ID>
```

- Windows：在 **Git Bash** 里运行；脚本会自动改走注册表 + `.cmd` shim。
- 想先看会写什么：加 `--dry-run`，只打印不落盘。
- 注册后**完全退出浏览器再重新打开**（Chrome 会留在后台，必要时结束 `chrome.exe` /
  `msedge.exe` 进程）。注册表 / manifest 只在浏览器启动时读一次。
- 换机器、换 Node 版本、移动仓库或扩展目录后要重跑一次。

**这是第二个停止点**：注册完成后，请你手动重启浏览器，并确认重启完成。

### 3.4 第 4 步：验收

动作：运行下面两条命令。

```bash
node skill/pubkit/cli.js doctor
node skill/pubkit/cli.js status
```

预期结果：`doctor` 是只读检查：宿主注册没、spool 目录能不能写、回执目录在不在。退出码 `0`
表示没有阻断项；`1` 表示有待处理项。`status` 会列出 spool 里还剩哪些稿、最近回执到
哪一步。

再让你打开扩展 popup，确认「稿件文件」区的宿主状态显示
`已连接（SW …）`；显示「未连接（未注册宿主）」时回到 3.3。

完整判据见第 6 步。

## 4. 只填不发与边界

- **发布按钮永远由你点。** 扩展把标题、正文、图片与话题填进发布页就停；
  「发布 / 发表 / 群发 / Post」一次都不碰。
- **登录由你完成。** Agent 不要索要或读取平台账号、密码、cookie、token；公众号的
  `token` 只由扩展从你已打开的 `mp.weixin.qq.com` 页面 URL 里取。
- **不要代你操作发布页。** Agent 可以 `publish` 写 spool，但不要用浏览器自动化去点
  发布控件，也不要试图绕过平台登录。
- 唯一的自动点击是**兼容预览页浮动按钮**入口下公众号的一次「保存为草稿」；Agent 的
  `publish` 路径不自动存草稿。

## 5. 停止条件与需要你确认的地方

遇到下面任意一条，停下来问你，不要猜。确认后再继续。

| 情况 | 停下来确认什么 |
| --- | --- |
| 准备加载扩展 | 你是否已打开 `chrome://extensions`，是否同意手动加载 |
| 拿到扩展 ID | 32 位 ID 是否完整；是否是从你当前扩展卡片抄的 |
| 注册宿主前 | 是否在完整包 / 仓库根目录；Windows 是否在 Git Bash |
| 注册完成后 | 是否已完全退出并重启浏览器 |
| `doctor` 非 0 | 按输出逐项处理；不要反复重跑注册脚本覆盖现场 |
| `status` 有稿但没回执 | 浏览器是否打开、宿主是否连接；先查 popup 状态 |
| 投递后 `acked` 但不是 `injected` | 正文可能还没落；等回执或让你在发布页确认 |
| 平台跳登录页 | 让你自己登录后重投；Agent 不碰凭据 |

## 6. 完成判据

全部满足才算配置完成。少一项就回到对应步骤。

1. `skill/pubkit/` 在 Skill 根目录下，`SKILL.md` 可读；
2. 你在 `chrome://extensions` 看到 PubKit 已加载，并抄到了扩展 ID；
3. `bash agent/register.sh --extension-id <ID>` 已成功执行；
4. 你已完全退出并重启浏览器；
5. `node skill/pubkit/cli.js doctor` 退出码 `0`（或只剩你可自行处理的提示）；
6. `node skill/pubkit/cli.js status` 能正常输出 spool 与回执；
7. 扩展 popup 显示「已连接（SW …）」；
8. 可选：投递一篇测试稿后，回执从 `acked` 走到 `injected`；你在发布页看到内容，
   自己点发布。

## 7. 常见故障

| 现象 | 处理 |
| --- | --- |
| `doctor` 报「native messaging 宿主未注册」 | 重跑 3.3 的 `register.sh`，然后**完全退出浏览器再打开**。 |
| popup 显示「未连接（未注册宿主）」 | 同上；确认扩展 ID 与注册时一致。 |
| 扩展 ID 变了 | 扩展 ID 由加载目录的绝对路径派生；移动 / 重命名目录后要重新加载扩展并用新 ID 重跑注册。 |
| 稿件一直躺在 spool | 目标浏览器没开 / 宿主没起来；`status` 看它还在不在，必要时用 `--browser` 重新定向。 |
| 本地图片没进正文 | 在扩展卡片上打开「允许访问 file 网址」；未打开时图片会从正文移除并在 notes 说明原因。 |
| 公众号 `no_token` | 让你在同一个浏览器里打开一次 `mp.weixin.qq.com`，让地址栏出现 `token=`，再投一次。 |
| 小红书 / X 发布页空白 | 发布页没登录（页面自己跳登录页）；让你登录后重投。 |
| 回执 `acked` 但正文没进去 | `acked` 只表示已受理并开页；等 `injected`，或让你在发布页确认。 |
| Windows 上 `register.sh` 跑不动 | 必须用 **Git Bash**，不要用 cmd / PowerShell 直接执行 `.sh`。 |

## 8. 相关文档

- [`../README.md`](../README.md)：下载、四种用法、平台支持、只填不发；
- [`USER_GUIDE.md`](USER_GUIDE.md)：手动加载、验收与排障；
- [`INTEGRATE_YOUR_TOOL.md`](INTEGRATE_YOUR_TOOL.md)：Agent / CLI / 网页 / CMS 四条接入路径；
- [`PUBKIT_PROTOCOL.md`](PUBKIT_PROTOCOL.md)：v2 稿件、spool、native messaging 帧与回执；
- [`../skill/pubkit/SKILL.md`](../skill/pubkit/SKILL.md)：`publish` / `status` / `doctor` 命令；
- [`../agent/README.md`](../agent/README.md)：宿主注册与 Windows 差异。

---

### 1.0.0 PolyForm Noncommercial 许可证

源码公开，个人与非商业用途免费；商业使用需单独授权，见公开仓库的 COMMERCIAL.md。

## 下一步

Agent 继续看第 8 节列出的 Skill 说明，学 Skill 说明里的命令。装完后按第 6 步判据验收。

**一句话：Agent 负责装 Skill、注册宿主、验收；扩展由你手点加载，发布由你自己点。**
