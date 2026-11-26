#!/usr/bin/env bash
# 把 PubKit native messaging 宿主注册到本机检测到的浏览器。
# 每个浏览器一份独立启动脚本（macOS/Linux: 本机宿主目录/pubkit-host-<id>.sh；
# Windows: 本机宿主目录/pubkit-host-<id>.cmd），脚本里烤
# PUBKIT_BROWSER=<id>；该浏览器的 com.pubkit.agent.json 的 path 指向它。
#
# 为什么不是一份共享包装脚本：Arc / Zigzag 会同时读 Chrome 的共享 manifest，
# 单看 manifest 无法区分「这次是哪个浏览器拉起的宿主」。独立脚本 + native-host
# 的父进程识别一起用，才能让 --browser 定向真正生效。
#
# Windows 的注册方式**完全不同**（注册表 + .cmd shim），见下半段「Windows 分支」；
# macOS / Linux 流程逐字节保持原样。
#
# 支持的浏览器：
#   Windows  Chrome for Testing / Google Chrome / Edge / Brave / Chromium / ego lite
#            （ego lite 是 Citro Labs 的 Chromium 分支，自有注册表根
#             HKCU\Software\Citro Labs\ego lite，slug=ego）
#   macOS    Chrome / Arc / Edge / Brave / Chromium / Zigzag
set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
HOST="$DIR/native-host.mjs"
HOSTS_DIR="$DIR/hosts"
MANIFEST="com.pubkit.agent.json"
ORIGIN_NAME="com.pubkit.agent"

# 写进 manifest 与生成脚本里的路径必须是**原生路径**。
#
# Git Bash（Windows）下 pwd 给的是 POSIX 路径（/c/Users/…），而浏览器是按
# manifest 里的 path 去 exec 的——它认不出 POSIX 路径。所以这里用 cygpath -w
# 换一份原生路径；macOS / Linux 上没有 cygpath，pwd 本来就是原生路径，
# 行为与之前完全一致。
#
# 两套路径各有用途，别混：POSIX 路径用于读写文件（bash 的重定向与 mkdir 在
# Git Bash 下只认 POSIX 路径），原生路径用于**嵌进** manifest 与启动脚本。
if command -v cygpath >/dev/null 2>&1; then
  native_path() { cygpath -w "$1"; }
else
  native_path() { printf '%s' "$1"; }
fi
NATIVE_HOST="$(native_path "$HOST")"

# JSON 字符串里的反斜杠要转义，否则 manifest 解析不了（Windows 路径全是 \）。
json_escape() { printf '%s' "$1" | sed -e 's|\\|\\\\|g'; }

DRY=0
KEEP_ORIGINS=1
UNREGISTER=0
EXT_IDS=()

usage() {
  cat >&2 <<'EOF'
用法: bash agent/register.sh --extension-id <id> [--extension-id <id> ...] [--dry-run]
      bash agent/register.sh --unregister

  --extension-id <id>   浏览器扩展 ID（32 位小写字母），可重复传多个浏览器
  --dry-run             只打印将写入的脚本/manifest，不落盘
  --no-keep-origins     不合并现有 manifest 里的 allowed_origins（默认合并）
  --unregister          卸载：删注册表键（Windows）与生成的 .cmd/.json
EOF
}

add_id() {
  local id="$1"
  if ! [[ "$id" =~ ^[a-p]{32}$ ]]; then
    echo "扩展 ID 不合法：$id（应为 32 位小写字母 a-p）" >&2
    exit 1
  fi
  EXT_IDS+=("$id")
}

while [ $# -gt 0 ]; do
  case "$1" in
    --extension-id)
      [ $# -ge 2 ] || { echo "--extension-id 缺少取值" >&2; usage; exit 1; }
      add_id "$2"; shift 2 ;;
    --extension-id=*) add_id "${1#*=}"; shift ;;
    --no-keep-origins) KEEP_ORIGINS=0; shift ;;
    --dry-run) DRY=1; shift ;;
    --unregister) UNREGISTER=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "未知参数: $1" >&2; usage; exit 1 ;;
  esac
done

if [ ${#EXT_IDS[@]} -eq 0 ] && [ "$UNREGISTER" = "0" ]; then
  echo "缺少必填参数 --extension-id" >&2
  usage
  exit 1
fi
if [ ! -f "$HOST" ]; then
  echo "找不到宿主脚本: $HOST" >&2
  exit 1
fi
NODE="$(command -v node || true)"
if [ -z "$NODE" ] && [ "$UNREGISTER" = "0" ]; then
  echo "找不到 node，请先安装 Node.js" >&2
  exit 1
fi

# ══════════════════════════════════════════════════════════════
# Windows 分支
# ══════════════════════════════════════════════════════════════
#
# Windows 与 macOS 的三处根本差异：
#
#   ① **注册位置**：Windows 上 Chrome/Edge/Brave/Chromium 系只认**注册表**
#      （HKCU\Software\<厂商>\<产品>\NativeMessagingHosts\<宿主名>，默认值 =
#      manifest 的绝对路径）。profile 目录里的 NativeMessagingHosts\ 在 Windows
#      上不生效——macOS 那条「写进 user-data-dir」的路在 Windows 上直接不通。
#
#   ② **宿主形态**：manifest 的 path 必须指向**可执行宿主**。Chrome 官方
#      native messaging 示例在 Windows 用 .cmd/.bat 包装脚本，本脚本照做：
#      本机宿主目录/pubkit-host-<slug>.cmd 里烤 node 的绝对路径与
#      PUBKIT_BROWSER=<slug>。（实测：Chrome 能正常拉起 .cmd 并与 node 走
#      stdin/stdout 帧协议；无需编译 .exe。）
#
#   ③ **slug**：Chrome for Testing 就是 Chrome（只是装了独立扩展），
#      targetBrowser 只认 chrome/edge/brave/chromium/arc/zigzag/ego 这七个，
#      所以 CfT 与真机 Chrome **共用 slug chrome**（同一份 manifest、同一
#      个 .cmd），不能自造 chrome-for-testing 这个 slug。
#      （ego 不在共用之列：它有自己的注册表根 HKCU\Software\Citro Labs\
#      ego lite，独立 slug=ego。）
#
# 实测结论（2026-11-13，本机 Chrome for Testing 153.0.8010.36 + 稳定版
# Chrome 157.0.8103.78，注册三个键后看谁被真的拉起）：
#
#   · **Chrome for Testing 优先读 HKCU\Software\Chromium\NativeMessagingHosts**；
#     该键不存在时**回落**读 HKCU\Software\Google\Chrome\NativeMessagingHosts。
#     （所以「Chrome for Testing → Google\Chrome for Testing」那个键没有任何
#     浏览器读——写了也无害，但别指望它。）
#   · **稳定版 Chrome 读 HKCU\Software\Google\Chrome\NativeMessagingHosts**
#     （该键下本来就有别的宿主，如 com.openai.codexextension，可反证）。
#   · 三个键写同一份 manifest（slug 相同）互不冲突。
#
# 注册表读写用 **reg.exe + MSYS_NO_PATHCONV=1**（实测可用）：Git Bash 默认会
# 把看起来像路径的参数转成 POSIX 形式，MSYS_NO_PATHCONV=1 关掉这个转换，
# "HKCU\Software\..." 与 "C:\..." 就原样送到 reg.exe。PowerShell
# （New-Item + Set-Item）实测同样可用，作为 reg.exe 不可用时的兜底。
#
# 浏览器探测用**用户数据目录**存在性判定（安装目录到处都有，只有用户数据目录
# 才说明用户真的用过这个浏览器、扩展装得上）：
#   Chrome             $LOCALAPPDATA/Google/Chrome/User Data
#   Chrome for Testing $LOCALAPPDATA/Google/Chrome for Testing/User Data
#   Edge               $LOCALAPPDATA/Microsoft/Edge/User Data
#   Brave              $LOCALAPPDATA/BraveSoftware/Brave-Browser/User Data
#   Chromium           $LOCALAPPDATA/Chromium/User Data
#   ego lite           $LOCALAPPDATA/Citro Labs/ego lite/User Data
#                      （注册表根 HKCU\Software\Citro Labs\ego lite，**不是**
#                       Chromium 那个键；ego 是否真读它待真机验证）

# 读注册表里某个 NativeMessagingHosts 根下 com.pubkit.agent 的默认值
# （= manifest 的绝对路径）。读不到就返回空。
#
# 用 reg.exe 而不是 PowerShell 读：快，且「默认值」那行的数据类型 REG_SZ 是
# 英文（标签「(默认)」是本地化的，所以**按 REG_SZ 切**，不按标签切）。
win_reg_value() {
  local root="$1" out
  out="$(MSYS_NO_PATHCONV=1 reg.exe query "$root\\$ORIGIN_NAME" /ve 2>/dev/null || true)"
  # 默认值那行的数据类型 REG_SZ 是英文的；标签「(默认)」是本地化的 → 按 REG_SZ 切。
  # 取第一行匹配：末尾的 sed -n '1p' 读完整条流（不会给上游 SIGPIPE），
  # 再加 || true —— 函数返回值必须恒为 0，否则 set -e 会把脚本毙掉。
  printf '%s' "$out" | sed -n 's/.*REG_SZ[[:space:]]\{1,\}//p' | sed -n '1p' || true
}

# 写注册表：值 = manifest 的绝对路径。
win_reg_set() {
  local root="$1" value="$2"
  if MSYS_NO_PATHCONV=1 reg.exe add "$root\\$ORIGIN_NAME" /ve /t REG_SZ /d "$value" /f >/dev/null 2>&1; then
    return 0
  fi
  # reg.exe 不可用/被策略挡了 → 退到 PowerShell（实测同样可用）。
  if command -v powershell.exe >/dev/null 2>&1; then
    local ps_key ps_val
    ps_key="$(printf '%s' "$root" | sed 's|^HKCU|HKCU:|' | sed 's|\\\\|\\\\|g')"
    ps_val="$(printf '%s' "$value" | sed "s|'|''|g")"
    if powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "
      \$k='$ps_key\\$ORIGIN_NAME';
      New-Item -Path \$k -Force | Out-Null;
      Set-Item -Path \$k -Value '$ps_val'" >/dev/null 2>&1; then
      return 0
    fi
  fi
  return 1
}

# 删注册表键（只删 com.pubkit.agent 这一个子键——NativeMessagingHosts 下还有
# 别的宿主，不能连坐）。
win_reg_delete() {
  local root="$1"
  MSYS_NO_PATHCONV=1 reg.exe delete "$root\\$ORIGIN_NAME" /f >/dev/null 2>&1 || true
}

# 把 '|' 分隔的列表拆成一行一个（不用 IFS，全局 IFS 不被污染）。
# ⚠️ 结尾必须有换行：`read` 读到没有换行的最后一行会返回非 0，while 循环会
# 把那一行**丢掉**（曾经因此少注册了一个注册表根）。
split_list() { printf '%s\n' "$1" | tr '|' '\n'; }

windows_main() {
  # 本地路径基准：$LOCALAPPDATA 在 Git Bash 里是原生路径（C:\...），
  # 拼出来的目录要做存在性判断，而 bash 的 -d 只认 POSIX 路径 → 先转 POSIX。
  local local_posix="$LOCALAPPDATA"
  if command -v cygpath >/dev/null 2>&1; then
    local_posix="$(cygpath -u "$LOCALAPPDATA" 2>/dev/null || printf '%s' "$LOCALAPPDATA")"
  fi

  # 浏览器表（slug / 显示名 / 用户数据目录 / 注册表根）。
  #
  # 顺序有讲究：Chrome for Testing 排在 Chromium 前面——两者共用
  # HKCU\Software\Chromium\NativeMessagingHosts 这个键，只能存一份 manifest。
  # CfT 在前 ⇒ 键里放 slug=chrome 的 manifest（CfT 与真机 Chrome 同 slug，
  # 不会把 chrome 定向的稿件搞丢）；此时若真装了开源 Chromium 浏览器，
  # 它的定向会失配，下面会明确警告。
  #
  # 新浏览器一律**追加到末尾**：脚本用 `for i in "${!WB_SLUGS[@]}"` 按下标
  # 同时取四个数组的值，任何一处错位都会把注册表根写到别的浏览器上。
  #
  # ego lite（Citro Labs 的 Chromium 分支）为什么单独占一行、不并进 Chromium：
  # 它的注册表根是**自己的** HKCU\Software\Citro Labs\ego lite（本机实测该键
  # 下已有 BLBeacon / PreferenceMACs / StabilityMetrics 等标准 Chromium 键），
  # 与 HKCU\Software\Chromium 不是同一个键。共用一个 slug 会让两边的
  # manifest 互相覆盖；给它独立 slug=ego 才谈得上「只投给 ego」。
  # （ego 是否真的读这个根尚未真机验证——先列进来，等扩展装上再验。）
  local WB_SLUGS=(chrome chrome edge brave chromium ego)
  local WB_LABELS=("Chrome for Testing" "Google Chrome" "Microsoft Edge" "Brave" "Chromium" "ego lite")
  local WB_UDIRS=(
    "${local_posix}/Google/Chrome for Testing/User Data"
    "${local_posix}/Google/Chrome/User Data"
    "${local_posix}/Microsoft/Edge/User Data"
    "${local_posix}/BraveSoftware/Brave-Browser/User Data"
    "${local_posix}/Chromium/User Data"
    "${local_posix}/Citro Labs/ego lite/User Data"
  )
  local WB_ROOTS=(
    'HKCU\Software\Chromium\NativeMessagingHosts|HKCU\Software\Google\Chrome for Testing\NativeMessagingHosts'
    'HKCU\Software\Google\Chrome\NativeMessagingHosts'
    'HKCU\Software\Microsoft\Edge\NativeMessagingHosts'
    'HKCU\Software\BraveSoftware\Brave-Browser\NativeMessagingHosts'
    'HKCU\Software\Chromium\NativeMessagingHosts'
    'HKCU\Software\Citro Labs\ego lite\NativeMessagingHosts'
  )

  # slug → 注册表根（'|' 分隔）；slug → 显示名
  declare -A slug_roots=()
  declare -A slug_labels=()
  local order=()
  local i slug label root
  for i in "${!WB_SLUGS[@]}"; do
    slug="${WB_SLUGS[$i]}"
    label="${WB_LABELS[$i]}"
    [ -d "${WB_UDIRS[$i]}" ] || continue
    if [ -z "${slug_roots[$slug]+x}" ]; then
      order+=("$slug")
      slug_roots[$slug]=""
      slug_labels[$slug]=""
    fi
    # 已有的显示名拼起来（同一 slug 可能由多个浏览器共用，如 CfT 与真机 Chrome）
    local prev_label="${slug_labels[$slug]-}"
    slug_labels[$slug]="${prev_label:+${prev_label}, }$label"
    # 合并注册表根（去重）
    local cur="${slug_roots[$slug]-}"
    while IFS= read -r root; do
      [ -n "$root" ] || continue
      case "|${cur}|" in
        *"|${root}|"*) ;;
        *) cur="${cur:+${cur}|}${root}" ;;
      esac
    done < <(split_list "${WB_ROOTS[$i]}")
    slug_roots[$slug]="$cur"
  done

  if [ ${#order[@]} -eq 0 ]; then
    echo "未检测到任何支持的浏览器（用户数据目录不存在），什么都没写。" >&2
    echo "已找的路径基准：$local_posix" >&2
    exit 1
  fi

  # ── allowed_origins ──
  # 传入的 ID 必写；默认还要**合并**现有 manifest 里的 origins（Windows 上
  # 现有 manifest 在注册表默认值指向的那个文件里）。
  local existing_ids=()
  local origins_json="" all_ids="" origin_count=0
  for slug in "${order[@]}"; do
    while IFS= read -r root; do
      [ -n "$root" ] || continue
      local cur_path
      cur_path="$(win_reg_value "$root")"
      [ -n "$cur_path" ] || continue
      local cur_posix="$cur_path"
      if command -v cygpath >/dev/null 2>&1; then
        cur_posix="$(cygpath -u "$cur_path" 2>/dev/null || printf '%s' "$cur_path")"
      fi
      [ -f "$cur_posix" ] || continue
      local id
      while IFS= read -r id; do
        [ -n "$id" ] && existing_ids+=("$id")
      done < <(grep -oE 'chrome-extension://[a-p]{32}/' "$cur_posix" 2>/dev/null \
        | sed -e 's|chrome-extension://||' -e 's|/$||' || true)
    done < <(split_list "${slug_roots[$slug]}")
  done

  if [ "$KEEP_ORIGINS" = "1" ]; then
    all_ids="$(printf '%s\n' "${EXT_IDS[@]}" "${existing_ids[@]}" | sed '/^$/d' | sort -u)"
  else
    all_ids="$(printf '%s\n' "${EXT_IDS[@]}" | sed '/^$/d' | sort -u)"
  fi
  origin_count="$(printf '%s\n' "$all_ids" | sed '/^$/d' | wc -l | tr -d ' ')"
  while IFS= read -r id; do
    [ -n "$id" ] || continue
    [ -n "$origins_json" ] && origins_json="$origins_json, "
    origins_json="$origins_json\"chrome-extension://$id/\""
  done <<< "$all_ids"
  if [ -z "$origins_json" ] && [ "$UNREGISTER" = "0" ]; then
    echo "没有可写的 allowed_origins（--extension-id 为空）" >&2
    exit 1
  fi

  local node_native=""
  if [ -n "$NODE" ]; then node_native="$(native_path "$NODE")"; fi
  local host_native="$NATIVE_HOST"

  # .cmd / manifest 的内容。.cmd 必须是 **CRLF**：cmd.exe 读 LF-only 的批处理
  # 在某些位置会解析异常。内容与 macOS 的 .sh 同款：烤 PUBKIT_BROWSER + node
  # 绝对路径；%* 是 Chrome 传来的参数（原生宿主那边会收到扩展 origin）。
  win_cmd_body() {
    local slug="$1"
    printf '@echo off\n'
    printf 'rem 由 agent/register.sh 生成；manifest 的 path 指向本文件。\n'
    printf 'set "PUBKIT_BROWSER=%s"\n' "$slug"
    printf '"%s" "%s" %%*\n' "$node_native" "$host_native"
  }

  win_manifest_body() {
    local script="$1"
    printf '{\n'
    printf '  "name": "%s",\n' "$ORIGIN_NAME"
    printf '  "description": "PubKit native messaging host：把 ~/.pubkit/spool 里的稿件转发给浏览器扩展",\n'
    printf '  "path": "%s",\n' "$(json_escape "$script")"
    printf '  "type": "stdio",\n'
    printf '  "allowed_origins": [%s]\n' "$origins_json"
    printf '}\n'
  }

  echo "node:        $NODE"
  echo "host:        $HOST"
  echo "hosts dir:   $HOSTS_DIR"
  echo "platform:    Windows（注册表注册 + .cmd shim）"
  if [ "$UNREGISTER" = "0" ]; then
    echo "extension:   ${#EXT_IDS[@]} 个传入；写入 $origin_count 个 origins"
  fi
  for slug in "${order[@]}"; do
    echo "detected:    $slug ← ${slug_labels[$slug]}   键: $(printf '%s' "${slug_roots[$slug]}" | tr '|' ' ')"
  done
  echo ""

  if [ "$UNREGISTER" = "1" ]; then
    # ── 卸载 ──
    if [ "$DRY" = "1" ]; then
      for slug in "${order[@]}"; do
        while IFS= read -r root; do
          [ -n "$root" ] || continue
          echo "[dry-run] 删除注册表键: $root\\$ORIGIN_NAME"
        done < <(split_list "${slug_roots[$slug]}")
        echo "[dry-run] 删除文件: $HOSTS_DIR/pubkit-host-$slug.cmd"
        echo "[dry-run] 删除文件: $HOSTS_DIR/com.pubkit.agent.$slug.json"
      done
      echo "[dry-run] 以上都没有执行（没删注册表、没删文件）。"
      exit 0
    fi
    local removed=0
    for slug in "${order[@]}"; do
      while IFS= read -r root; do
        [ -n "$root" ] || continue
        win_reg_delete "$root"
        echo "已删除注册表键 $root\\$ORIGIN_NAME"
        removed=1
      done < <(split_list "${slug_roots[$slug]}")
      local cmd_file="$HOSTS_DIR/pubkit-host-$slug.cmd"
      local mf_file="$HOSTS_DIR/com.pubkit.agent.$slug.json"
      if [ -f "$cmd_file" ]; then rm -f "$cmd_file"; echo "已删除 $cmd_file"; fi
      if [ -f "$mf_file" ]; then rm -f "$mf_file"; echo "已删除 $mf_file"; fi
    done
    if [ "$removed" = "0" ]; then
      echo "没有可删的注册表键（未检测到浏览器）。"
    fi
    echo ""
    echo "卸载完成。请完全退出浏览器（关掉所有窗口 + 后台进程）再重新打开。"
    return 0
  fi

  if [ "$DRY" = "1" ]; then
    for slug in "${order[@]}"; do
      local cmd_file="$HOSTS_DIR/pubkit-host-$slug.cmd"
      local mf_file="$HOSTS_DIR/com.pubkit.agent.$slug.json"
      local cmd_native mf_native
      cmd_native="$(native_path "$cmd_file")"
      mf_native="$(native_path "$mf_file")"
      echo "[dry-run] $slug（${slug_labels[$slug]}）启动脚本: $cmd_native"
      win_cmd_body "$slug" | sed 's/^/    /'
      echo "[dry-run] $slug manifest: $mf_native"
      win_manifest_body "$cmd_native" | sed 's/^/    /'
      while IFS= read -r root; do
        [ -n "$root" ] || continue
        echo "[dry-run] 注册表写入: $root\\$ORIGIN_NAME = $mf_native"
      done < <(split_list "${slug_roots[$slug]}")
      echo ""
    done
    echo "[dry-run] 以上都没有落盘，也没有写注册表。"
    exit 0
  fi

  # ── 真写 ──
  mkdir -p "$HOSTS_DIR"
  for slug in "${order[@]}"; do
    local cmd_file="$HOSTS_DIR/pubkit-host-$slug.cmd"
    local mf_file="$HOSTS_DIR/com.pubkit.agent.$slug.json"
    local cmd_native mf_native
    cmd_native="$(native_path "$cmd_file")"
    mf_native="$(native_path "$mf_file")"
    # CRLF：cmd.exe 批处理用 CRLF 最稳。
    win_cmd_body "$slug" | sed 's/$/\r/' > "$cmd_file"
    win_manifest_body "$cmd_native" | sed 's/$/\r/' > "$mf_file"
    echo "已写入 $cmd_native"
    echo "已写入 $mf_native"
    while IFS= read -r root; do
      [ -n "$root" ] || continue
      if win_reg_set "$root" "$mf_native"; then
        echo "已注册 $root\\$ORIGIN_NAME = $mf_native"
      else
        echo "注册失败：$root\\$ORIGIN_NAME" >&2
        exit 1
      fi
    done < <(split_list "${slug_roots[$slug]}")
  done

  # Chromium 浏览器（开源版）与 Chrome for Testing 共用同一个注册表根，只能存
  # 一份 manifest：上面 CfT 优先占了它 → 开源 Chromium 的定向会失配。
  if [ -d "${local_posix}/Chromium/User Data" ] && [ -d "${local_posix}/Google/Chrome for Testing/User Data" ]; then
    echo ""
    echo "注意：开源 Chromium 与 Chrome for Testing 共用 HKCU\\Software\\Chromium\\"
    echo "NativeMessagingHosts 键，只能存一份 manifest（现在存的是 slug=chrome 的）。"
    echo "若要用 Chromium 浏览器收稿件，请把 CfT 那个键删掉再单独注册 chromium。"
  fi

  echo ""
  echo "注册完成（${#order[@]} 个浏览器 slug）。"
  echo "扩展连上宿主后，ID 会写到 ~/.pubkit/extension-id"
  echo "（多浏览器按 ~/.pubkit/extension-ids/<browser>.json 分开）。"
  echo "**必须完全退出浏览器再重新打开**（关掉所有窗口；Chrome 还会留在后台，"
  echo "要用任务管理器结束 chrome.exe / msedge.exe，或退出后等几秒）。"
  echo "注册表里的 manifest 只在浏览器启动时读一次，改了不重启不生效。"
}

# 平台判断：Windows 上 Git Bash 的 uname -s 是 MINGW64_NT-* / MSYS_NT-* /
# CYGWIN_*；cmd 里跑（$OS=Windows_NT）也一样。两路都判，稳妥。
#
# ⚠️ **只在这里打标记，不在这里派发**：Windows 分支的派发点在下面的
# 「浏览器目录一个都没探测到」分支里。反过来（先判 Windows 就派发）会让
# macOS 模拟环境被 Windows 分支接管——unit test 是靠 ~/Library/… 目录模拟
# macOS 的，那样会在**真实注册表**上写键。
IS_WINDOWS=0
if [ "${OS:-}" = "Windows_NT" ]; then IS_WINDOWS=1; fi
case "$(uname -s 2>/dev/null || echo unknown)" in
  MINGW*|MSYS*|CYGWIN*) IS_WINDOWS=1 ;;
esac

# ── 浏览器目录（与共享 browsers.js 同一套：skill/pubkit/lib/shared/browsers.js）──
BROWSER_IDS=()
BROWSER_NAMES=()
BROWSER_BASES=()
BROWSER_NMS=()

add_browser() {
  local id="$1" name="$2" base="$3" nm="$4"
  if [ -d "$base" ]; then
    BROWSER_IDS+=("$id")
    BROWSER_NAMES+=("$name")
    BROWSER_BASES+=("$base")
    BROWSER_NMS+=("$nm")
  fi
}

add_browser chrome   "Google Chrome" "$HOME/Library/Application Support/Google/Chrome" \
  "$HOME/Library/Application Support/Google/Chrome/NativeMessagingHosts"
add_browser arc      "Arc" "$HOME/Library/Application Support/Arc/User Data" \
  "$HOME/Library/Application Support/Arc/User Data/NativeMessagingHosts"
add_browser edge     "Microsoft Edge" "$HOME/Library/Application Support/Microsoft Edge" \
  "$HOME/Library/Application Support/Microsoft Edge/NativeMessagingHosts"
add_browser brave    "Brave" "$HOME/Library/Application Support/BraveSoftware/Brave-Browser" \
  "$HOME/Library/Application Support/BraveSoftware/Brave-Browser/NativeMessagingHosts"
add_browser chromium "Chromium" "$HOME/Library/Application Support/Chromium" \
  "$HOME/Library/Application Support/Chromium/NativeMessagingHosts"
add_browser zigzag   "Zigzag" "$HOME/Library/Application Support/Zigzag" \
  "$HOME/Library/Application Support/Zigzag/NativeMessagingHosts"

if [ ${#BROWSER_IDS[@]} -eq 0 ]; then
  # 一个 macOS / Linux 风格的浏览器目录都没探测到：Windows 上改走注册表那条
  # 路（Windows 的浏览器目录在 %LOCALAPPDATA% 下，跟 ~/Library/… 无关）。
  if [ "$IS_WINDOWS" = "1" ]; then
    windows_main
    exit 0
  fi
  echo "未检测到任何支持定向的浏览器目录，什么都没写。" >&2
  exit 1
fi

if [ "$UNREGISTER" = "1" ]; then
  # macOS / Linux 没有注册表可删：请手动删掉各浏览器的
  # NativeMessagingHosts/com.pubkit.agent.json 与 本机宿主目录/pubkit-host-*.sh。
  echo "macOS / Linux 下没有可删的注册表键："
  echo "  1) 各浏览器的 NativeMessagingHosts/com.pubkit.agent.json"
  echo "  2) $HOSTS_DIR/pubkit-host-*.sh"
  echo "删完再去浏览器里移除扩展。"
  exit 0
fi

# 默认把现有 manifest 里的 origins 合并进来：当前机器上 Arc/Zigzag/另一个
# 扩展可能各有自己的 ID，只传一个新 ID 会把这些旧连接全部踢掉。
EXISTING_IDS=()
if [ "$KEEP_ORIGINS" = "1" ]; then
  for dir in "${BROWSER_NMS[@]}"; do
    mf="$dir/$MANIFEST"
    [ -f "$mf" ] || continue
    while IFS= read -r id; do
      [ -n "$id" ] && EXISTING_IDS+=("$id")
    done < <(grep -oE 'chrome-extension://[a-p]{32}/' "$mf" 2>/dev/null \
      | sed -e 's|chrome-extension://||' -e 's|/$||' || true)
  done
fi

ALL_IDS="$(printf '%s\n' "${EXT_IDS[@]}" "${EXISTING_IDS[@]}" | sed '/^$/d' | sort -u)"
origin_count="$(printf '%s\n' "$ALL_IDS" | sed '/^$/d' | wc -l | tr -d ' ')"
origins_json=""
while IFS= read -r id; do
  [ -n "$id" ] || continue
  [ -n "$origins_json" ] && origins_json="$origins_json, "
  origins_json="$origins_json\"chrome-extension://$id/\""
done <<< "$ALL_IDS"
if [ -z "$origins_json" ]; then
  echo "没有可写的 allowed_origins（--extension-id 为空）" >&2
  exit 1
fi

script_path() { printf '%s/pubkit-host-%s.sh' "$HOSTS_DIR" "$1"; }
# 同一个脚本的原生路径：写进 manifest 的 path 用它（浏览器按这个 path exec）。
script_path_native() { native_path "$(script_path "$1")"; }

host_script() {
  local id="$1"
  cat <<EOF
#!/usr/bin/env bash
# 由 agent/register.sh 生成；manifest 的 path 指向本文件。
# 转发 "\$@"：Chrome 会把调用方扩展的 origin（chrome-extension://<id>/）
# 作为启动参数传给宿主，宿主据此写 ~/.pubkit/extension-id（老扩展也能被发现）。
export PUBKIT_BROWSER='$id'
exec "$NODE" "$NATIVE_HOST" "\$@"
EOF
}

manifest_body() {
  local script="$1"
  cat <<EOF
{
  "name": "$ORIGIN_NAME",
  "description": "PubKit native messaging host：把 ~/.pubkit/spool 里的稿件转发给浏览器扩展",
  "path": "$(json_escape "$script")",
  "type": "stdio",
  "allowed_origins": [$origins_json]
}
EOF
}

has_shared_browser=0
for id in "${BROWSER_IDS[@]}"; do
  case "$id" in arc|zigzag) has_shared_browser=1 ;; esac
done

echo "node:        $NODE"
echo "host:        $HOST"
echo "hosts dir:   $HOSTS_DIR"
echo "extension:   ${#EXT_IDS[@]} 个传入；写入 $origin_count 个 origins"
echo "detected:    ${BROWSER_IDS[*]}"
echo ""

if [ "$DRY" = "1" ]; then
  for i in "${!BROWSER_IDS[@]}"; do
    id="${BROWSER_IDS[$i]}"
    name="${BROWSER_NAMES[$i]}"
    nm="${BROWSER_NMS[$i]}"
    sp="$(script_path "$id")"
    sp_native="$(script_path_native "$id")"
    echo "[dry-run] $name ($id) 脚本: $sp_native"
    host_script "$id" | sed 's/^/    /'
    echo "[dry-run] $name ($id) manifest: $nm/$MANIFEST"
    manifest_body "$sp_native" | sed 's/^/    /'
    echo ""
  done
  if [ "$has_shared_browser" = "1" ]; then
    echo "[note] Arc/Zigzag 可能读共享 Chrome/Brave/Chromium/Edge manifest；"
    echo "       native-host.mjs 会按父进程识别浏览器并覆盖脚本烘焙的 id。"
  fi
  exit 0
fi

mkdir -p "$HOSTS_DIR"
for i in "${!BROWSER_IDS[@]}"; do
  id="${BROWSER_IDS[$i]}"
  name="${BROWSER_NAMES[$i]}"
  nm="${BROWSER_NMS[$i]}"
  sp="$(script_path "$id")"
  sp_native="$(script_path_native "$id")"
  host_script "$id" > "$sp"
  chmod +x "$sp"
  mkdir -p "$nm"
  manifest_body "$sp_native" > "$nm/$MANIFEST"
  echo "已写入 $sp_native"
  echo "已写入 $nm/$MANIFEST"
done

echo ""
echo "注册完成（${#BROWSER_IDS[@]} 个浏览器）。重启浏览器后生效。"
echo "扩展连上宿主后，ID 会写到 ~/.pubkit/extension-id"
echo "（多浏览器按 ~/.pubkit/extension-ids/<browser>.json 分开）。"
if [ "$has_shared_browser" = "1" ]; then
  echo ""
  echo "注意：Arc/Zigzag 会读共享的 Chrome/Brave/Chromium/Edge manifest。"
  echo "宿主会按父进程识别真正的浏览器；若要完全隔离，请确保各浏览器都重新加载扩展。"
fi
