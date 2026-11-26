# agent/ — native messaging 宿主与注册

Agent 与浏览器插件之间的协议通道跑在本机的 Node 进程里：Chrome 按需拉起它，
它把 `~/.pubkit/spool/` 里的稿件转发给扩展端口，扩展 ack 后才删文件。

```
Agent（skill push）  →  ~/.pubkit/spool/*.json  →  native-host.mjs  →  扩展 service worker
```

## 安装（三步）

1. **加载已解压扩展**：`chrome://extensions` → 开「开发者模式」→「加载已解压的扩展程序」→ 源码仓库选 `plugin/`，完整包选 `extension/`。
2. **拿扩展 ID**：popup 的「复制接入代码」会带 ID；或 `chrome://extensions` 卡片。
   注册宿主后，宿主也会把 ID 写到 `~/.pubkit/extension-id`（见下面「扩展 ID 发现」）。
3. **注册宿主**：

```bash
bash agent/register.sh --extension-id <扩展 ID>
```

`register.sh` 检测本机装了的 Chromium 系浏览器（Chrome / Edge / Brave / Chromium / Opera / Vivaldi），
给每个命中的 `NativeMessagingHosts` 目录写一份 `com.pubkit.agent.json`。
想先看会写什么，加 `--dry-run`（只打印不落盘）。

**Windows 上不是这么注册的**（注册表 + `.cmd` shim），同一个脚本自动分流，
见下面的「Windows」一节。

**换机器 / 换 Node 版本 / 挪动仓库后要重跑一次**：manifest 的 `path` 指向
`本机宿主目录/pubkit-host-<slug>.sh`（Windows 是 `pubkit-host-<slug>.cmd`），
里面烤着 `node` 的绝对路径，重跑即刷新。

## Windows（注册表 + .cmd shim）

Windows 上的注册方式**与 macOS 完全不同**，同一个脚本会自动分流：

| | macOS / Linux | Windows |
| --- | --- | --- |
| 宿主 manifest 放哪 | 用户数据目录下的 `NativeMessagingHosts/com.pubkit.agent.json` | **注册表**：`HKCU\Software\<厂商>\<产品>\NativeMessagingHosts\com.pubkit.agent`（默认值 = manifest 的绝对路径） |
| 宿主脚本 | `本机宿主目录/pubkit-host-<slug>.sh` | `本机宿主目录/pubkit-host-<slug>.cmd`（`@echo off` + 烤 `node` 绝对路径 + `PUBKIT_BROWSER=<slug>`） |
| 浏览器探测 | `~/Library/Application Support/…` | `%LOCALAPPDATA%\…`（用户数据目录存在才算命中） |

### 怎么装（Git Bash 里跑）

```bash
bash agent/register.sh --extension-id <扩展 ID>
```

Windows 上要做的三件事：

1. 生成 `本机宿主目录/pubkit-host-<slug>.cmd`（CRLF 的批处理，内容是 `node` 的
   原生绝对路径 + `PUBKIT_BROWSER=<slug>`）与
   `本机宿主目录/com.pubkit.agent.<slug>.json`（`path` 指向那个 `.cmd`）；
2. 往该浏览器的注册表根写一条 `com.pubkit.agent` 默认值；
3. 打印出「已注册的键」——**必须完全退出浏览器再重新打开**（Chrome 还会留在
   后台，要结束 `chrome.exe` 进程；注册表里的 manifest 只在启动时读一次）。

想先看会写什么：`bash agent/register.sh --extension-id <id> --dry-run`
（打印 `.cmd` 内容、manifest、注册表写入命令，**不落盘、不写注册表**）。

### 实测：哪个注册表根生效（2026-11-13，Chrome for Testing 153 + 稳定版 Chrome 157）

- **Chrome for Testing 优先读 `HKCU\Software\Chromium\NativeMessagingHosts`**，
  该键不存在时**回落**读 `HKCU\Software\Google\Chrome\NativeMessagingHosts`；
- **稳定版 Chrome 读 `HKCU\Software\Google\Chrome\NativeMessagingHosts`**；
- `HKCU\Software\Google\Chrome for Testing\NativeMessagingHosts` **没有任何浏览器读**
  （写上也无害，但别指望它命中）；
- Edge：`HKCU\Software\Microsoft\Edge\NativeMessagingHosts`；
  Brave：`HKCU\Software\BraveSoftware\Brave-Browser\NativeMessagingHosts`。

`register.sh` 因此把 slug `chrome`（Chrome 与 Chrome for Testing **共用**
一个 slug——`targetBrowser` 只认 chrome/edge/brave/chromium/arc/zigzag/ego）的 manifest
同时写进上面几个根：谁读到都是同一份，不会互相打架。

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

### 卸载

Windows 见下面的「卸载」一节（`bash agent/register.sh --unregister`）。

## 扩展 ID 发现（`~/.pubkit/extension-id`）

本地软件 / Agent 不用让用户去 `chrome://extensions` 抄 32 位 ID：宿主在扩展连上时
把它写到约定文件。两条发现路径（写的是同一组文件）：

1. **扩展自报**：SW 每次 `connectNative` 成功后发一帧
   `{type:'ping', extensionId: chrome.runtime.id, build: SW_BUILD}`；
2. **Chrome 启动参数**：Chrome 会把调用方的 origin（`chrome-extension://<id>/`）
   作为启动参数传给宿主。`register.sh` 生成的 wrapper 现在会转发 `"$@"`
   （Windows 的 `.cmd` 用 `%*`），所以**老版本扩展**也能被发现。

| 路径 | 内容 |
| --- | --- |
| `~/.pubkit/extension-id` | 明文，一行 32 位 ID（最近一次连接，最容易读） |
| `~/.pubkit/extension-ids/<browser>.json` | 结构化 `{version, id, browser, build, updatedAt, source}`；`<browser>` = `chrome` / `edge` / `brave` / `chromium` / `arc` / `zigzag` / `ego` / `unknown` |
| `~/.pubkit/extension-ids/last-extension-id.json` | 最近一次的同一份结构化记录 |

- **覆盖写，不缓存旧 ID**：扩展重载 / 换 profile 后 ID 变了，下一次连接就刷新。
- **多浏览器**：每个浏览器的宿主写自己的 `<browser>.json`；明文与
  `last-extension-id.json` 是「最近一次」。同一浏览器的多 profile 无法区分
  （宿主拿不到 profile 信息），`<browser>.json` 是最后连上的那个 profile。
- **权限**：POSIX 下目录 0700、文件 0600；Windows 由用户目录 ACL 兜底
  （Node 的 chmod 在 Windows 上只尽力而为）。
- **写失败不拖垮宿主**：只往 stderr 记一行，端口与稿件转发照常。
- `PUBKIT_EXTENSION_ID_FILE` 可覆盖明文文件路径；结构化目录跟着它的父目录走
  （测试隔离用，与 `PUBKIT_SPOOL_DIR` / `PUBKIT_RECEIPT_DIR` 同一套约定）。
- 老版本扩展不发 `extensionId` 时宿主不写（行为与以前一致）；老版本宿主会忽略
  `ping` 里的多余字段，新扩展照常工作。

## file:// 授权（本地图片必读）

稿件里的本地图片（封面、正文图）是**绝对路径**，由扩展直接 `fetch`。
浏览器默认禁止扩展读 `file://` 网址，所以要在 `chrome://extensions` 里给本扩展
打开一次「允许访问 file 网址」。没开的话，本地图会取失败——稿件里会带提示，不会静默丢图。

## 卸载

- **Windows**：`bash agent/register.sh --unregister`——删掉各浏览器的注册表键
  （只删 `com.pubkit.agent` 这一个子键：同一个 `NativeMessagingHosts` 下还有别的
  宿主，不能连坐）与生成的 `本机宿主目录/*.cmd` / `*.json`。
- **macOS / Linux**：删掉各浏览器目录里的 `com.pubkit.agent.json`（都在
  `~/Library/Application Support/<浏览器>/NativeMessagingHosts/` 下）与
  `本机宿主目录/pubkit-host-*.sh`。

最后再去 `chrome://extensions` 移除扩展。

## 协议（改两端前先看这里）

帧格式是 Chrome native messaging 标准：**4 字节小端长度前缀 + UTF-8 JSON**。

| 方向 | 帧 |
| --- | --- |
| 宿主 → 扩展 | `{type:'draft', payload}`（payload 为 v2 schema 稿件）、`{type:'pong', version}` |
| 扩展 → 宿主 | `{type:'ack', id}`（删除对应 spool 文件）、`{type:'ping', extensionId?, build?}`（连接探测 + 扩展身份；每次 `connectNative` 成功后发一帧） |

- spool 目录：`PUBKIT_SPOOL_DIR`，默认 `~/.pubkit/spool`。
- 启动时扫描 spool 里既有 `*.json` 全部转发（浏览器没开时投放的补发）。
- ack 才删文件；ack 未知 id 忽略；坏 JSON 文件忽略不崩。
- `native-host.mjs` 的 stdout 只走帧，日志一律 stderr。

单测：`cd tests && node t_native_host.js`。
