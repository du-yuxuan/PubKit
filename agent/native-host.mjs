// Chrome native messaging 宿主：把 spool 里的稿件转发给扩展端口。
// Agent（skill push）把稿件 JSON 写进 ~/.pubkit/spool/，浏览器按需拉起本进程；
// 浏览器没开时投放的文件在启动扫描时补发。
//
// 帧格式（Chrome native messaging 标准，两端一致）：
//   4 字节小端长度前缀 + UTF-8 JSON。
//   宿主 -> 扩展：{type:'draft', payload}（payload 含 v2 schema 全部字段）、{type:'pong', version}
//   扩展 -> 宿主：{type:'ack', id}（删除对应 spool 文件）、
//                {type:'ping', extensionId?, build?}（连接探测 + 扩展身份）、
//                {type:'result', id, ok, detail}（正文到底有没有注入编辑器）
// stdout 只走帧，任何日志一律 stderr。
//
// 扩展 ID 发现（2026-11-15）：扩展每次 connectNative 成功后会发一帧
// {type:'ping', extensionId, build}；宿主把 ID 覆盖写到 ~/.pubkit/extension-id
// （明文）、~/.pubkit/extension-ids/<browser>.json（按浏览器 slug 分文件）与
// ~/.pubkit/extension-ids/last-extension-id.json。Chrome 还会把
// chrome-extension://<id>/ 作为启动参数传给宿主（register.sh 生成的 wrapper
// 现在会转发 "$@"），所以老版本扩展也能被发现。写失败只记 stderr，不拖垮宿主。
//
// ⚠️ ack 的真实语义（2026-11-08 定位）：扩展在**开页 + 写入产物槽成功**时就回 ack，
// 与「正文有没有真的进编辑器」无关。所以「spool 文件被删了」只代表**已受理**，
// 不能当「文章已经进去了」的判据。正文那一段的结果由扩展另发 {type:'result'}，
// 宿主把它写进 ~/.pubkit/receipts/<id>.json（以及 last-receipt.json）——
// 那份回执才是可核对的判据。
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';

const VERSION = '0.3.1';
const SPOOL = process.env.PUBKIT_SPOOL_DIR || path.join(os.homedir(), '.pubkit', 'spool');
// 回执目录：每篇稿件一份 JSON，记录「已受理」与「正文是否注入成功」两个状态。
const RECEIPTS = process.env.PUBKIT_RECEIPT_DIR || path.join(os.homedir(), '.pubkit', 'receipts');
const POLL_MS = 500;

// 扩展 ID 发现文件的落点（约定与 spool / receipts 同风格）：
//   ~/.pubkit/extension-id                          明文，一行最近一次连上来的 ID
//   ~/.pubkit/extension-ids/<browser>.json          按浏览器 slug 分文件
//   ~/.pubkit/extension-ids/last-extension-id.json  最近一次的结构化记录
// PUBKIT_EXTENSION_ID_FILE 可覆盖明文文件路径；结构化目录跟着它的父目录走
// （测试隔离用，与 PUBKIT_SPOOL_DIR / PUBKIT_RECEIPT_DIR 同一套约定）。
// 三个文件都是**覆盖写**：扩展重载 / 换 profile 后 ID 变了，下一次连接就刷新，
// 不缓存旧值。同浏览器多 profile 无法区分（宿主拿不到 profile 信息），
// <browser>.json 是最后连上的那个 profile；明文与 last 文件是「最近一次」。
const IDENTITY_FILE = process.env.PUBKIT_EXTENSION_ID_FILE
  || path.join(os.homedir(), '.pubkit', 'extension-id');
const IDENTITY_DIR = path.join(path.dirname(IDENTITY_FILE), 'extension-ids');
// Chrome 扩展 ID 的字母表是 a-p，固定 32 位（与 agent/register.sh 同一判据）。
const EXTENSION_ID_RE = /^[a-p]{32}$/;

// 浏览器 slug：与 ~/.agents/skills/mpdesign/lib/browsers.js、agent/register.sh
// 同一套。targetBrowser 不匹配时本宿主跳过，文件留给正确的浏览器。
function normalizeBrowser(value) {
  return String(value == null ? '' : value).trim().toLowerCase();
}

function argBrowser() {
  const args = process.argv.slice(2);
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a.indexOf('--browser=') === 0) return a.slice('--browser='.length);
    if (a === '--browser') return args[++i] || '';
  }
  return '';
}

// Chrome 拉起 native messaging 宿主时会把调用方的 origin 作为启动参数传进来：
//   chrome-extension://<32 位 a-p ID>/
// Windows 的 .cmd shim 用 %* 转发；macOS/Linux 的 wrapper 由 register.sh 生成，
// 现在也会转发 "$@"（老 wrapper 丢参数 → 这条发现路径缺席，新扩展的 ping 兜底）。
// 解析它不依赖扩展版本：老扩展从不发 ping 也能被写进 ID 发现文件。
function argExtensionId() {
  const args = process.argv.slice(2);
  for (let i = 0; i < args.length; i++) {
    const m = /^chrome-extension:\/\/([a-p]{32})\/?$/.exec(String(args[i]));
    if (m) return m[1];
  }
  return '';
}

function psInfo(pid) {
  try {
    const out = execFileSync('ps', ['-p', String(pid), '-o', 'ppid=,comm='], {
      encoding: 'utf8', timeout: 1000,
    }).trim();
    const m = /^(\d+)\s+([\s\S]+)$/.exec(out);
    if (!m) return null;
    return { ppid: parseInt(m[1], 10), comm: m[2] };
  } catch (e) {
    return null;
  }
}

function browserFromComm(comm) {
  const s = String(comm || '').toLowerCase();
  if (s.indexOf('/zigzag.app/') >= 0 || /\/zigzag$/.test(s)) return 'zigzag';
  if (s.indexOf('/arc.app/') >= 0 || /\/arc$/.test(s)) return 'arc';
  if (s.indexOf('/google chrome') >= 0) return 'chrome';
  if (s.indexOf('/microsoft edge') >= 0) return 'edge';
  if (s.indexOf('/brave browser') >= 0) return 'brave';
  if (s.indexOf('/chromium') >= 0) return 'chromium';
  return '';
}

// Arc/Zigzag 没有独立 NM 目录，会共用 Chrome 的 manifest；单靠脚本里的
// PUBKIT_BROWSER 会把 Zigzag 误认成 Chrome。这里按父进程链纠正：
// 只有父进程确实是某个浏览器时才覆盖，普通 node/测试进程不受影响。
function detectParentBrowser() {
  // Windows 没有 ps：父进程识别只会换来一串 ENOENT（每层 1s 超时）。
  // Windows 的启动 shim（本机宿主目录/pubkit-host-<slug>.cmd）已经烤了
  // PUBKIT_BROWSER=<slug>，不依赖父进程识别。
  if (process.platform === 'win32') return '';
  let pid = process.ppid;
  for (let i = 0; i < 8 && pid > 0; i++) {
    const info = psInfo(pid);
    if (!info) break;
    const id = browserFromComm(info.comm);
    if (id) return id;
    if (!info.ppid || info.ppid === pid) break;
    pid = info.ppid;
  }
  return '';
}

const CONFIGURED_BROWSER = normalizeBrowser(process.env.PUBKIT_BROWSER || argBrowser());
const PARENT_BROWSER = detectParentBrowser();
const SELF_BROWSER = (PARENT_BROWSER && PARENT_BROWSER !== CONFIGURED_BROWSER)
  ? PARENT_BROWSER
  : CONFIGURED_BROWSER;
// Chrome 启动宿主时带的 origin 参数（老扩展没有 ping，也能靠它发现 ID）。
const ARG_EXTENSION_ID = argExtensionId();

if (PARENT_BROWSER && CONFIGURED_BROWSER && PARENT_BROWSER !== CONFIGURED_BROWSER) {
  console.error('[pubkit-host] 父进程是 ' + PARENT_BROWSER
    + '，覆盖脚本烘焙的 PUBKIT_BROWSER=' + CONFIGURED_BROWSER);
}
if (!SELF_BROWSER) {
  console.error('[pubkit-host] 未识别浏览器 id（PUBKIT_BROWSER / --browser / 父进程）；定向稿件会被跳过');
}

fs.mkdirSync(SPOOL, { recursive: true });
fs.mkdirSync(RECEIPTS, { recursive: true });

// Chrome 拉起宿主时把扩展 origin 作为启动参数传进来 → 先落一次 ID 发现文件。
// 扩展连上后的 ping 还会再落一次（带 build），两处写的是同一组文件。
if (ARG_EXTENSION_ID) {
  recordExtensionIdentity({ extensionId: ARG_EXTENSION_ID }, 'argv');
}

// id -> spool 文件绝对路径。启动扫描与运行中发现的新文件都登记在这里：
// 已转发未 ack 的稿件不重复投递，ack 时按 id 找到文件删掉。
const pending = new Map();
// 同一份定向稿件每 500ms 都会扫到：跳过日志只打一次，避免刷屏。
const skipLogged = new Set();

function encode(obj) {
  const body = Buffer.from(JSON.stringify(obj), 'utf8');
  const head = Buffer.alloc(4);
  head.writeUInt32LE(body.length, 0);
  return Buffer.concat([head, body]);
}

// 写侧同样可能半途被打断（stdout 背压），退出前等未落盘的帧写完。
let inflight = 0;
let stopping = false;
function send(obj) {
  inflight++;
  process.stdout.write(encode(obj), () => {
    inflight--;
    if (stopping && inflight === 0) process.exit(0);
  });
}

function forward(file) {
  let payload;
  try { payload = JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch { return; }   // 写了一半的/坏文件：忽略，下一轮轮转再试
  if (!payload || typeof payload.id !== 'string' || !payload.id) return;
  // 必须像一篇**稿件**：带正文。spool 目录里若混进别的 json（回执、
  // 调试产物……），只凭一个 id 就转发会造出「幽灵稿件」——扩展会为它开一个
  // 编辑器页，用户看到莫名其妙多出来的公众号页面。
  if (typeof payload.html !== 'string' || !payload.html) return;

  // 定向规则：稿件声明了 targetBrowser，而本宿主不是它 → 跳过且不登记
  // pending（更不 ack），文件留给正确的浏览器宿主消费。
  const target = typeof payload.targetBrowser === 'string'
    ? normalizeBrowser(payload.targetBrowser)
    : '';
  if (target && target !== SELF_BROWSER) {
    if (!skipLogged.has(file)) {
      skipLogged.add(file);
      console.error('[pubkit-host] 跳过 ' + path.basename(file) + '：targetBrowser='
        + target + '，本宿主=' + (SELF_BROWSER || '未声明'));
    }
    return;
  }

  if (pending.has(payload.id)) return;
  pending.set(payload.id, file);
  send({ type: 'draft', payload });
}

function scan() {
  let names;
  try { names = fs.readdirSync(SPOOL); } catch { return; }
  for (const name of names) {
    if (name.endsWith('.json')) forward(path.join(SPOOL, name));
  }
}

// ── 扩展 ID 发现（2026-11-15）────────────────────────────────
//
// 目标：本地软件 / Agent 不用让用户去 chrome://extensions 抄 32 位 ID。
// 扩展每次 connectNative 成功后发 {type:'ping', extensionId, build}；Chrome
// 还会把 chrome-extension://<id>/ 作为启动参数传给宿主。两条路都落到同一组
// 文件（见文件头与 IDENTITY_FILE 注释）。
//
// 原子写：先写同目录临时文件再 rename。读取方（本地软件 / Agent）任何时刻
// 读到的要么是旧文件、要么是完整的新文件，不会是写了一半的 JSON。
// 权限：POSIX 下目录 0700、文件 0600；Windows 的 chmod 只尽力而为（用户目录
// 本身的 ACL 才是边界）。任何写失败都只记 stderr——宿主的主职责是转发稿件，
// 不能因为一个发现文件写不进去就退出。
function writeIdentityFile(file, content) {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  try { fs.chmodSync(dir, 0o700); } catch {}
  const tmp = file + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, content, { mode: 0o600 });
  try { fs.chmodSync(tmp, 0o600); } catch {}
  try {
    fs.renameSync(tmp, file);
  } catch (e) {
    // Windows 上目标被占用 / 跨设备等：退回直接覆盖，仍然不让异常逃逸。
    try { fs.unlinkSync(tmp); } catch {}
    fs.writeFileSync(file, content, { mode: 0o600 });
  }
  try { fs.chmodSync(file, 0o600); } catch {}
}

function recordExtensionIdentity(msg, source) {
  try {
    const raw = msg && msg.extensionId;
    if (raw == null || raw === '') return;   // 老扩展的 ping 不带这个字段：不写
    const id = (typeof raw === 'string') ? raw.trim() : '';
    if (!EXTENSION_ID_RE.test(id)) {
      console.error('[pubkit-host] 忽略非法扩展 ID（'
        + String(raw).slice(0, 64) + '）；期望 32 位小写 a-p');
      return;
    }
    // 浏览器 slug 来自 PUBKIT_BROWSER / --browser / 父进程识别；识别不到时
    // 用 unknown，保证文件一定落得下来且不覆盖别的浏览器。
    const browser = (SELF_BROWSER || 'unknown').replace(/[^a-z0-9_-]/g, '_') || 'unknown';
    const build = (typeof msg.build === 'string' ? msg.build : '')
      .replace(/[\u0000-\u001f]/g, '').slice(0, 64);
    const record = {
      version: 1,
      id: id,
      browser: browser,
      build: build,
      updatedAt: new Date().toISOString(),
      source: source || ''
    };
    const json = JSON.stringify(record, null, 2) + '\n';
    const targets = [
      [IDENTITY_FILE, id + '\n'],
      [path.join(IDENTITY_DIR, browser + '.json'), json],
      [path.join(IDENTITY_DIR, 'last-extension-id.json'), json]
    ];
    for (const t of targets) {
      try {
        writeIdentityFile(t[0], t[1]);
      } catch (e) {
        console.error('[pubkit-host] 写扩展 ID 文件失败（' + t[0] + '）：' + (e && e.message));
      }
    }
    console.error('[pubkit-host] 扩展 ID ' + id + '（browser=' + browser
      + '，source=' + (source || 'unknown') + '）已记录');
  } catch (e) {
    console.error('[pubkit-host] 记录扩展 ID 失败：' + (e && e.message));
  }
}

// 写一份稿件回执：~/.pubkit/receipts/<id>.json（另存一份 last-receipt.json）。
//
// 为什么要有：ack 只代表「已受理」（见文件头注释），判断「文章到底进没进
// 编辑器」需要正文那一段的结果。扩展把它发过来，这里落成文件——Agent 与
// 用户可以直接读它，不用猜「spool 文件是不是没了」。
function writeReceipt(id, patch) {
  if (!id) return;
  const safe = String(id).replace(/[^\w.-]/g, '_');
  const file = path.join(RECEIPTS, safe + '.json');
  let prev = {};
  try { prev = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}
  const body = Object.assign({}, prev, patch || {}, { id: String(id), at: new Date().toISOString() });
  try {
    fs.writeFileSync(file, JSON.stringify(body, null, 2) + '\n');
    // 最近一份也放在**回执目录里**，不要写到它的上级目录——上级目录可能是
    // spool 目录（宿主会把 spool 里所有 *.json 当稿件转发，写进去就会被
    // 自己转发出去，变成一篇「幽灵稿件」）。
    fs.writeFileSync(path.join(RECEIPTS, 'last-receipt.json'), JSON.stringify(body, null, 2) + '\n');
  } catch (e) {
    console.error('[pubkit-host] 写回执失败：' + (e && e.message));
  }
}

function handle(msg) {
  if (!msg || typeof msg !== 'object') return;
  if (msg.type === 'ping') {
    // 扩展在每次 connectNative 成功后发一帧 ping，带自己的 chrome.runtime.id
    // 与 SW_BUILD。没有 extensionId 的是老扩展 / 纯连接探测：不写文件，照常回 pong。
    recordExtensionIdentity(msg, 'ping');
    send({ type: 'pong', version: VERSION });
    return;
  }
  if (msg.type === 'ack') {
    const file = pending.get(msg.id);
    writeReceipt(msg.id, { state: 'acked', acked: true });
    if (!file) return;   // 未知 id：忽略，不删错文件
    pending.delete(msg.id);
    try { fs.unlinkSync(file); } catch {}
    console.error('[pubkit-host] 已受理 ' + msg.id + '，spool 文件已删除（受理 ≠ 正文已注入）');
    return;
  }
  // 正文注入结果：state=injected / inject_failed。
  if (msg.type === 'result') {
    const ok = msg.ok === true;
    writeReceipt(msg.id, {
      state: ok ? 'injected' : 'inject_failed',
      ok: ok,
      detail: msg.detail || '',
      // path = 实际走通的写入路径（第几条路 + 注入前后正文长度对比）。
      // 单独存一个字段，Agent 不用从 detail 那段长文本里抠。
      path: msg.path || ''
    });
    console.error('[pubkit-host] 注入结果 ' + msg.id + '：' + (ok ? '成功' : '失败') + '（' + (msg.detail || '') + '）');
  }
}

// 读帧循环：Buffer 累积，长度前缀够长才切（半包等下一个 data）。
// 帧长 sanity 上限：长度前缀越界（对端乱发，或流已错位）时不能傻等一个永远
// 凑不齐的帧——那会让 acc 随后续数据无限增长（内存风险）。超过即记录并断开。
const MAX_FRAME_BYTES = 64 * 1024 * 1024;   // 64MB：稿件 JSON 远小于此
let acc = Buffer.alloc(0);
process.stdin.on('data', chunk => {
  acc = Buffer.concat([acc, chunk]);
  while (acc.length >= 4) {
    const len = acc.readUInt32LE(0);
    if (len > MAX_FRAME_BYTES) {
      console.error('[pubkit-host] 帧长越界（' + len + ' > ' + MAX_FRAME_BYTES
        + ' 字节），判定流已错位，断开连接');
      shutdown();
      return;
    }
    if (acc.length < 4 + len) break;
    const body = acc.subarray(4, 4 + len);
    acc = acc.subarray(4 + len);
    let msg;
    try { msg = JSON.parse(body.toString('utf8')); } catch { continue; }
    handle(msg);
  }
});

let watcher = null;
try {
  watcher = fs.watch(SPOOL, () => scan());
  watcher.on('error', () => {});
} catch {}   // 某些文件系统没有 watch：靠下面的轮转兜底
const poll = setInterval(scan, POLL_MS);

scan();

function shutdown() {
  if (stopping) return;
  stopping = true;
  try { if (watcher) watcher.close(); } catch {}
  clearInterval(poll);
  if (inflight === 0) process.exit(0);
}

process.stdin.on('end', shutdown);
process.stdin.on('close', shutdown);
process.stdin.on('error', shutdown);
