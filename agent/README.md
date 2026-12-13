# agent/ — native messaging 宿主与注册

Agent 与浏览器插件之间的协议通道运行在本机 Node 进程中：Chrome 按需拉起该进程，宿主将 `~/.pubkit/spool/` 中的稿件转发至扩展端口，待扩展返回 ack 后再删除对应文件。

```text
Agent（skill push）  →  ~/.pubkit/spool/*.json  →  native-host.mjs  →  扩展 service worker
```

## 本文适合谁 / 读完你会做什么

你是零基础用户。读完你会加载扩展、拿到扩展 ID、注册宿主，并确认 PubKit 能用；也会知道扩展 ID 在哪里，以及本地图片为什么要打开「允许访问 file 网址」。

## 安装（三步）

### 第 1 步：加载已解压扩展

打开 `chrome://extensions`，开启「开发者模式」，点击「加载已解压的扩展程序」；源码仓库选择 `plugin/`，完整包选择 `extension/`。

### 第 2 步：获取扩展 ID

可通过 popup 中的「复制接入代码」获取，或在 `chrome://extensions` 的扩展卡片中查看。注册宿主后，宿主也会自动将 ID 写入 `~/.pubkit/extension-id`（详见下文「扩展 ID 发现」）。

### 第 3 步：注册宿主

```bash
bash agent/register.sh --extension-id <扩展 ID>
```

`register.sh` 会检测本机已安装的 Chromium 系浏览器（Chrome / Edge / Brave / Chromium / Opera / Vivaldi），并为每个命中的 `NativeMessagingHosts` 目录写入一份 `com.pubkit.agent.json`。若想预览将要写入的内容，可添加 `--dry-run`（仅打印，不落盘）。

**Windows 的注册方式不同**（注册表 + `.cmd` shim），同一脚本会自动分流处理，详见下文「Windows」一节。

**重装或迁移后需重新执行**：manifest 中的 `path` 指向 `本机宿主目录/pubkit-host-<slug>.sh`（Windows 为 `pubkit-host-<slug>.cmd`），其中固化了 `node` 的绝对路径；更换机器、切换 Node 版本或移动仓库位置后，重跑一次即可刷新。

## 下一步

读完这份说明，看 [扩展 ID 发现](#扩展-id-发现extension-id) 与 [卸载](#卸载)。需要继续装、或排障结束后重跑验收，回到 [安装（三步）](#安装三步) 按编号做一遍安装顺序；要清理宿主时看 [卸载](#卸载)。

## Windows（注册表 + .cmd shim）

Windows 上的注册机制与 macOS 完全不同，同一个脚本会自动分流：

| | macOS / Linux | Windows |
| --- | --- | --- |
| 宿主 manifest 放哪 | 用户数据目录下的 `NativeMessagingHosts/com.pubkit.agent.json` | **注册表**：`HKCU\Software\<厂商>\<产品>\NativeMessagingHosts\com.pubkit.agent`（默认值 = manifest 的绝对路径） |
| 宿主脚本 | `本机宿主目录/pubkit-host-<slug>.sh` | `本机宿主目录/pubkit-host-<slug>.cmd`（`@echo off` + 固化 `node` 绝对路径 + `PUBKIT_BROWSER=<slug>`） |
| 浏览器探测 | `~/Library/Application Support/…` | `%LOCALAPPDATA%\…`（用户数据目录存在才算命中） |

### 怎么装（Git Bash 里跑）

```bash
bash agent/register.sh --extension-id <扩展 ID>
```

在 Windows 上，脚本会完成以下三步：

1. 生成 `本机宿主目录/pubkit-host-<slug>.cmd`（CRLF 格式批处理，包含 `node` 的原生绝对路径与 `PUBKIT_BROWSER=<slug>`）以及 `本机宿主目录/com.pubkit.agent.<slug>.json`（`path` 指向该 `.cmd`）；
2. 向对应浏览器的注册表根写入 `com.pubkit.agent` 默认值；
3. 打印「已注册的键」——完成后**必须完全退出浏览器并重新打开**（Chrome 常驻后台时需结束 `chrome.exe` 进程；注册表中的 manifest 仅在浏览器启动时读取一次）。

若需先预览操作内容，可运行 `bash agent/register.sh --extension-id <id> --dry-run`（仅打印 `.cmd` 内容、manifest 及注册表写入命令，**不落盘、不写注册表**）。

### 实测：哪个注册表根生效（2026-11-13，Chrome for Testing 153 + 稳定版 Chrome 157）

- **Chrome for Testing 优先读取 `HKCU\Software\Chromium\NativeMessagingHosts`**；当该键不存在时，**回落**读取 `HKCU\Software\Google\Chrome\NativeMessagingHosts`。
- **稳定版 Chrome 读取 `HKCU\Software\Google\Chrome\NativeMessagingHosts`**。
- `HKCU\Software\Google\Chrome for Testing\NativeMessagingHosts` **没有任何浏览器读取**（写入也无害，但不会生效）。
- Edge 读取 `HKCU\Software\Microsoft\Edge\NativeMessagingHosts`；Brave 读取 `HKCU\Software\BraveSoftware\Brave-Browser\NativeMessagingHosts`。

因此，`register.sh` 会将 slug `chrome`（Chrome 与 Chrome for Testing **共用**同一 slug——`targetBrowser` 仅识别 chrome/edge/brave/chromium/arc/zigzag/ego）的 manifest 同时写入上述几个注册表根，确保各版本读到的都是同一份配置，互不冲突。

### 手动注册（不想用脚本时）

```bash
# 1) 写 manifest（path 指向一个可执行宿主：.cmd 包装脚本或 .exe）
cat > "$TEMP/com.pubkit.agent.json" <<'JSON'
{
  "name": "com.pubkit.agent",
  "description": "PubKit native messaging host",
  "path": "C:\\Users\\<你>\\agent\\hosts\\pubkit-host-chrome.cmd",
  "type": "stdio",
  "allowed_origins": ["chrome-extension://<扩展 ID>/"]
}
JSON

# 2) 写注册表（PowerShell 或 reg.exe 都行）
powershell.exe -NoProfile -Command "
  \$k='HKCU:\Software\Google\Chrome\NativeMessagingHosts\com.pubkit.agent';
  New-Item -Path \$k -Force | Out-Null;
  Set-Item -Path \$k -Value '本机路径\<你>\com.pubkit.agent.json'"

# 3) 完全退出浏览器，再重新打开
```

## 扩展 ID 发现（`~/.pubkit/extension-id`）

本地软件或 Agent 无需让用户手动前往 `chrome://extensions` 复制 32 位 ID：宿主会在扩展建立连接时自动将其写入约定文件。两条发现路径均写入同一组文件：

1. **扩展自报**：SW 每次 `connectNative` 成功后发送一帧 `{type:'ping', extensionId: chrome.runtime.id, build: SW_BUILD}`。
2. **Chrome 启动参数**：Chrome 会将调用方的 origin（`chrome-extension://<id>/`）作为启动参数传给宿主。`register.sh` 生成的 wrapper 会转发 `"$@"`（Windows 的 `.cmd` 使用 `%*`），因此**老版本扩展**同样可被发现。

| 路径 | 内容 |
| --- | --- |
| `~/.pubkit/extension-id` | 明文，一行 32 位 ID（最近一次连接，最容易读） |
| `~/.pubkit/extension-ids/<browser>.json` | 结构化 `{version, id, browser, build, updatedAt, source}`；`<browser>` = `chrome` / `edge` / `brave` / `chromium` / `arc` / `zigzag` / `ego` / `unknown` |
| `~/.pubkit/extension-ids/last-extension-id.json` | 最近一次的同一份结构化记录 |

- **覆盖写，不缓存旧 ID**：扩展重载或切换 profile 导致 ID 变更时，下一次连接即自动刷新。
- **多浏览器与多 profile**：各浏览器的宿主分别写入自身的 `<browser>.json`；明文文件与 `last-extension-id.json` 始终记录「最近一次」连接。同一浏览器的多个 profile 无法区分（宿主无法获取 profile 信息），`<browser>.json` 保留最后连上的那个 profile。
- **权限**：POSIX 下目录为 0700、文件为 0600；Windows 由用户目录 ACL 兜底（Node 的 chmod 在 Windows 上仅尽力而为）。
- **写入失败不影响宿主**：仅向 stderr 输出一行日志，端口与稿件转发照常进行。
- **路径覆盖**：`PUBKIT_EXTENSION_ID_FILE` 可覆盖明文文件路径，结构化目录随之落在其父目录下（用于测试隔离，与 `PUBKIT_SPOOL_DIR` / `PUBKIT_RECEIPT_DIR` 采用同一套约定）。
- **向后兼容**：老版本扩展不发送 `extensionId` 时宿主不写文件（行为与此前一致）；老版本宿主会忽略 `ping` 中的多余字段，新扩展可正常使用。

## file:// 授权（本地图片必读）

稿件中的本地图片（封面、正文图）使用**绝对路径**，由扩展直接通过 `fetch` 读取。浏览器默认禁止扩展访问 `file://` 网址，因此需在 `chrome://extensions` 中为本扩展开启一次「允许访问 file 网址」。未开启时本地图片会读取失败，稿件中将附带提示，不会静默丢图。

## 卸载

卸载分两种：Windows 走 `bash agent/register.sh --unregister`（与上文「Windows」一节用的是同一个脚本），macOS / Linux 手动删文件：

- **Windows**：执行 `bash agent/register.sh --unregister`，将删除各浏览器的注册表键（仅删除 `com.pubkit.agent` 子键，以免误删同一 `NativeMessagingHosts` 下的其他宿主）以及生成的 `本机宿主目录/*.cmd` / `*.json`。
- **macOS / Linux**：删除各浏览器目录下的 `com.pubkit.agent.json`（位于 `~/Library/Application Support/<浏览器>/NativeMessagingHosts/`）以及 `本机宿主目录/pubkit-host-*.sh`。

完成宿主清理后，再前往 `chrome://extensions` 移除扩展即可。

## 协议（改两端前先看这里）

帧格式遵循 Chrome native messaging 标准：**4 字节小端长度前缀 + UTF-8 JSON**。

| 方向 | 帧 |
| --- | --- |
| 宿主 → 扩展 | `{type:'draft', payload}`（payload 为 v2 schema 稿件）、`{type:'pong', version}` |
| 扩展 → 宿主 | `{type:'ack', id}`（删除对应 spool 文件）、`{type:'ping', extensionId?, build?}`（连接探测 + 扩展身份；每次 `connectNative` 成功后发一帧） |

- spool 目录由 `PUBKIT_SPOOL_DIR` 指定，默认为 `~/.pubkit/spool`。
- 宿主启动时会扫描 spool 中既有的 `*.json` 并全部转发，用于补发浏览器未开启期间投放的稿件。
- 仅在收到 ack 后才删除文件；收到未知 id 的 ack 时忽略；遇到损坏的 JSON 文件时忽略且不崩溃。
- `native-host.mjs` 的 stdout 仅用于传输协议帧，所有日志一律输出至 stderr。

单测：`cd tests && node t_native_host.js`。
