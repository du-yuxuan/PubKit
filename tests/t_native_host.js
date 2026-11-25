// Native messaging host 集成测试：起真的 agent/native-host.mjs 子进程，
// 用 Chrome native messaging 帧格式（4 字节小端长度 + UTF-8 JSON）收发。
// 不起 jsdom——被测物是独立进程，协议全走管道。
const H = require('./harness.js');
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const HOST = path.join(__dirname, '..', 'agent', 'native-host.mjs');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'pubkit-spool-'));

// 回执隔离：宿主每收到一个 ack 就往 PUBKIT_RECEIPT_DIR 写一份 <id>.json
// 外加 last-receipt.json，默认是 ~/.pubkit/receipts。不指走的话每跑一次这个
// 测试就往用户家目录塞 6 个文件（2026-11-14 实测：一次 run-unit 就污染了
// id-a / id-b / id-c / id-d / id-404 / last-receipt.json，全是 acked）。
//
// ⚠️ 必须是 spool 的**兄弟**目录，不能塞进 TMP 里：宿主会把 spool 下所有
// *.json 当稿件转发，回执混进去就是「幽灵稿件」（native-host.mjs 的
// writeReceipt 注释里点名过这个坑）。
const RCP = fs.mkdtempSync(path.join(os.tmpdir(), 'pubkit-receipts-'));
// 扩展 ID 发现文件的隔离目录（2026-11-15）。宿主默认写
// ~/.pubkit/extension-id + ~/.pubkit/extension-ids/，测试必须指走。
// 与 spool 分开：identity 目录里全是 .json，混进 spool 会被当稿件转发。
const IDT = fs.mkdtempSync(path.join(os.tmpdir(), 'pubkit-identity-'));
const ID_FILE = path.join(IDT, 'extension-id');
const ID_DIR = path.join(IDT, 'extension-ids');
// 真实家目录（守护用）：本测试不允许往里写任何东西。
const HOME_RCP = path.join(os.homedir(), '.pubkit', 'receipts');
const HOME_SPOOL = path.join(os.homedir(), '.pubkit', 'spool');
const T0 = Date.now();
const SPOOL_BEFORE = (() => {
  try { return fs.readdirSync(HOME_SPOOL).sort(); } catch (e) { return []; }
})();

const sleep = ms => new Promise(r => setTimeout(r, ms));

function readJson(p) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch (e) { return null; }
}

function readText(p) {
  try { return fs.readFileSync(p, 'utf8'); } catch (e) { return null; }
}

// 家目录回执里有没有「本测试窗口内写的」文件。
//
// 按 at 字段判，不按文件名集 / mtime：at 是宿主 writeReceipt 盖的出生时间，
// 只有真的由本次运行写进去的才会落进 [T0, T1]。
//
// ⚠️ 还要排除「隔离目录里也有同名文件」的：同一台机器上并行跑另一轮测试时，
// 它那份（没修好的）测试会往家目录写同样的 id-a/id-404…… 那种不能算我们头上
// （实测：并行 agent 跑同一套件时，这条会随机红）。我们自己的宿主若真的漏烤了
// PUBKIT_RECEIPT_DIR，家目录里有、隔离目录里没有 → 照样红。
function homeReceiptsWrittenInWindow(until) {
  let list = [];
  try { list = fs.readdirSync(HOME_RCP); } catch (e) { return []; }
  const bad = [];
  for (const n of list) {
    if (!/\.json$/.test(n)) continue;
    if (fs.existsSync(path.join(RCP, n))) continue;   // 隔离目录里有 → 不是我们漏烤
    const j = readJson(path.join(HOME_RCP, n));
    const at = j && typeof j.at === 'string' ? Date.parse(j.at) : NaN;
    if (!isNaN(at) && at >= T0 && at <= until) bad.push(n);
  }
  return bad;
}

// 家目录 spool 里有没有「本测试窗口内新建/改过」的文件。稿件没有 at 字段，
// 只能用 mtime（并发的真实用户 push 会误伤，见报告遗留风险一节）。
function homeSpoolTouchedInWindow() {
  let list = [];
  try { list = fs.readdirSync(HOME_SPOOL); } catch (e) { return []; }
  return list.filter(n => {
    if (SPOOL_BEFORE.indexOf(n) >= 0) return false;
    let m = NaN;
    try { m = fs.statSync(path.join(HOME_SPOOL, n)).mtimeMs; } catch (e) {}
    return isNaN(m) || m >= T0;
  });
}

function draftPayload(id) {
  return {
    version: 2,
    platform: 'wechat',
    id: id,
    title: '标题 ' + id,
    html: '<p>正文 ' + id + '</p>',
    cover: { path: '/tmp/cover.png' },
    images: [{ path: '/tmp/cover.png' }],
    tags: ['标签'],
    createdAt: '2026-11-02T15:30:00.000Z'
  };
}

function writeSpool(name, payload) {
  fs.writeFileSync(path.join(TMP, name), JSON.stringify(payload));
}

function frame(obj) {
  const body = Buffer.from(JSON.stringify(obj), 'utf8');
  const head = Buffer.alloc(4);
  head.writeUInt32LE(body.length, 0);
  return Buffer.concat([head, body]);
}

function writeFrame(stream, obj) { stream.write(frame(obj)); }

// 半个帧分两次写：考宿主读侧的 Buffer 累积（半包不能丢）。
async function writeFrameSplit(stream, obj, firstBytes) {
  const f = frame(obj);
  stream.write(f.slice(0, firstBytes));
  await sleep(40);
  stream.write(f.slice(firstBytes));
}

// 多个帧拼成一次写：考宿主读侧的长度前缀切分。
function writeFrames(stream, objs) { stream.write(Buffer.concat(objs.map(frame))); }

// 读侧同样要累积：一帧可能跨多个 chunk，一个 chunk 也可能带多帧。
function makeReader(stream) {
  const state = { acc: Buffer.alloc(0), waiters: [] };
  function drain() {
    while (state.waiters.length) {
      if (state.acc.length < 4) return;
      const len = state.acc.readUInt32LE(0);
      if (state.acc.length < 4 + len) return;
      const body = state.acc.subarray(4, 4 + len);
      state.acc = state.acc.subarray(4 + len);
      const w = state.waiters.shift();
      try { w.resolve(JSON.parse(body.toString('utf8'))); }
      catch (e) { w.reject(new Error('frame json: ' + e.message)); }
    }
  }
  stream.on('data', chunk => {
    state.acc = Buffer.concat([state.acc, chunk]);
    drain();
  });
  return {
    next(timeout = 5000) {
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('readFrame timeout ' + timeout + 'ms')), timeout);
        state.waiters.push({
          resolve: v => { clearTimeout(timer); resolve(v); },
          reject: e => { clearTimeout(timer); reject(e); }
        });
        drain();   // 上个 chunk 可能一次带了多帧，先结算已到的
      });
    }
  };
}

async function waitGone(p, timeout = 3000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    if (!fs.existsSync(p)) return true;
    await sleep(25);
  }
  return false;
}

// 等一个文件出现（宿主写回执是另一进程的异步动作，未知 id 的 ack 后面没有
// 「删 spool 文件」这个天然同步点，只能轮询等它落盘）。
async function waitExists(p, timeout = 3000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    if (fs.existsSync(p)) return true;
    await sleep(25);
  }
  return false;
}

function exitCode(child, timeout = 5000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('exit timeout')), timeout);
    child.on('exit', code => { clearTimeout(timer); resolve(code); });
  });
}

(async () => {
  // 浏览器没开时投放的文件：host 一启动就转发（补发）
  writeSpool('a.json', draftPayload('id-a'));
  const host = spawn(process.execPath, [HOST], {
    env: Object.assign({}, process.env, {
      PUBKIT_SPOOL_DIR: TMP,
      PUBKIT_RECEIPT_DIR: RCP,
      PUBKIT_EXTENSION_ID_FILE: ID_FILE,
      PUBKIT_BROWSER: 'chrome'
    }),
    stdio: ['pipe', 'pipe', 'pipe']
  });
  host.stderr.on('data', d => process.stderr.write('[host] ' + d));
  const reader = makeReader(host.stdout);

  try {
    const m1 = await reader.next();
    H.check('startup scan type', m1.type, 'draft');
    H.check('startup scan payload id', m1.payload.id, 'id-a');
    H.check('draft keeps v2 fields',
      Object.keys(m1.payload).sort().join(','),
      'cover,createdAt,html,id,images,platform,tags,title,version');

    // ack 才删文件
    writeFrame(host.stdin, { type: 'ack', id: 'id-a' });
    H.check('ack deletes spool file', await waitGone(path.join(TMP, 'a.json')), true);

    // 回执必须落在**隔离目录**里——这是 PUBKIT_RECEIPT_DIR 真被宿主认了的证据。
    // 少烤这一个变量的话，ack 就会往 ~/.pubkit/receipts 写（2026-11-14 实测），
    // 文件末尾的家目录守护会红。
    {
      const ra = readJson(path.join(RCP, 'id-a.json'));
      H.check('receipt: id-a 回执落在隔离目录（state/acked/id）',
        ra && [ra.state, ra.acked, ra.id].join('|'), 'acked|true|id-a');
    }

    // 运行中投放：转发 + ack 删除
    writeSpool('b.json', draftPayload('id-b'));
    const m2 = await reader.next();
    H.check('runtime drop forwarded', m2.payload.id, 'id-b');
    writeFrame(host.stdin, { type: 'ack', id: 'id-b' });
    H.check('runtime drop acked', await waitGone(path.join(TMP, 'b.json')), true);

    // ack 未知 id：忽略、不崩、不删错文件
    writeSpool('d.json', draftPayload('id-d'));
    writeFrame(host.stdin, { type: 'ack', id: 'id-404' });
    const md = await reader.next();
    H.check('unknown ack ignored', md.payload.id, 'id-d');
    H.check('unknown ack keeps other files', fs.existsSync(path.join(TMP, 'd.json')), true);
    // 未知 id **也**写回执：writeReceipt 在查 pending 之前就跑（宿主源码顺序），
    // 落点同样必须是隔离目录——家目录里那个 id-404.json 就是这么来的。
    // 这条 ack 不删任何 spool 文件，没有天然同步点，只能轮询等落盘。
    {
      const p4 = path.join(RCP, 'id-404.json');
      H.check('receipt: 未知 id 的回执落在隔离目录',
        await waitExists(p4) && (readJson(p4) || {}).id, 'id-404');
    }
    writeFrame(host.stdin, { type: 'ack', id: 'id-d' });
    H.check('ack d deletes d.json', await waitGone(path.join(TMP, 'd.json')), true);

    // ping → pong
    writeFrame(host.stdin, { type: 'ping' });
    const p1 = await reader.next();
    H.check('pong', p1.type, 'pong');
    H.check('pong carries version', typeof p1.version === 'string' && p1.version.length > 0, true);

    // ── 扩展 ID 发现：ping 带 extensionId → 写约定文件 ──
    //
    // 这是「本地软件 / Agent 不用让用户抄 32 位 ID」的宿主侧契约：
    //   ~/.pubkit/extension-id                  明文，最近一次
    //   ~/.pubkit/extension-ids/<browser>.json  按浏览器分文件
    //   ~/.pubkit/extension-ids/last-extension-id.json  最近一次的结构化记录
    // 三个文件都必须是**覆盖写**（扩展重载 / 换 profile 后 ID 会变）。
    {
      const extA = 'a'.repeat(32);
      writeFrame(host.stdin, { type: 'ping', extensionId: extA, build: '0.6.0-test' });
      const p = await reader.next();
      H.check('identity: 带 ID 的 ping 仍回 pong', p.type, 'pong');
      const seen = await waitExists(ID_FILE);
      const idText = readText(ID_FILE);
      H.check('identity: 明文文件写入 ID',
        seen && idText != null ? idText.trim() : null, extA);
      const per = readJson(path.join(ID_DIR, 'chrome.json'));
      H.check('identity: 按浏览器分文件（id/browser/build/source）',
        per && [per.id, per.browser, per.build, per.source].join('|'),
        extA + '|chrome|0.6.0-test|ping');
      const last = readJson(path.join(ID_DIR, 'last-extension-id.json'));
      H.check('identity: last-extension-id.json 同步',
        last && [last.id, last.browser].join('|'), extA + '|chrome');

      // 覆盖更新：模拟扩展重载 / 换 profile
      const extB = 'b'.repeat(32);
      writeFrame(host.stdin, { type: 'ping', extensionId: extB, build: '0.6.0-test2' });
      await reader.next();
      H.check('identity: 明文文件覆盖成新 ID', (readText(ID_FILE) || '').trim(), extB);
      H.check('identity: 同浏览器文件覆盖',
        (readJson(path.join(ID_DIR, 'chrome.json')) || {}).id, extB);
      H.check('identity: last 文件覆盖',
        (readJson(path.join(ID_DIR, 'last-extension-id.json')) || {}).id, extB);

      // 老扩展 / 纯连接探测：ping 不带 extensionId → 不写、不崩
      writeFrame(host.stdin, { type: 'ping' });
      H.check('identity: 老扩展 ping 仍回 pong', (await reader.next()).type, 'pong');
      H.check('identity: 老扩展不覆盖文件', (readText(ID_FILE) || '').trim(), extB);

      // 非法 ID：拒绝落盘，不制造任意文件名 / 任意内容
      writeFrame(host.stdin, { type: 'ping', extensionId: '../../evil', build: 'x' });
      H.check('identity: 非法 ID 仍回 pong', (await reader.next()).type, 'pong');
      H.check('identity: 非法 ID 不覆盖文件', (readText(ID_FILE) || '').trim(), extB);
      H.check('identity: 非法 ID 不越界建文件', fs.existsSync(path.join(IDT, 'evil')), false);

      // POSIX 权限收紧；Windows 的 chmod 只尽力而为（用户目录 ACL 兜底），不在这断言。
      if (process.platform !== 'win32') {
        H.check('identity: 明文文件 0600', fs.statSync(ID_FILE).mode & 0o777, 0o600);
        H.check('identity: 结构化目录 0700', fs.statSync(ID_DIR).mode & 0o777, 0o700);
      }
    }

    // 半包：ping 帧拆成两次写，宿主仍能解出
    await writeFrameSplit(host.stdin, { type: 'ping' }, 3);
    H.check('half packet ping', (await reader.next()).type, 'pong');

    // 两帧同一次写：长度前缀逐个切分
    writeFrames(host.stdin, [{ type: 'ping' }, { type: 'ping' }]);
    H.check('two frames one chunk 1', (await reader.next()).type, 'pong');
    H.check('two frames one chunk 2', (await reader.next()).type, 'pong');

    // 坏 JSON 文件被忽略不崩，不影响后续文件
    fs.writeFileSync(path.join(TMP, 'bad.json'), 'not json');
    writeSpool('c.json', draftPayload('id-c'));
    const mc = await reader.next();
    H.check('survives bad file', mc.payload.id, 'id-c');
    H.check('bad file left alone', fs.existsSync(path.join(TMP, 'bad.json')), true);
    writeFrame(host.stdin, { type: 'ack', id: 'id-c' });
    H.check('ack c deletes c.json', await waitGone(path.join(TMP, 'c.json')), true);

    // last-receipt.json 与 <id>.json 同目录（宿主刻意不写到 receipts 的上级），
    // 也必须落在隔离目录里。
    {
      const lp = path.join(RCP, 'last-receipt.json');
      const ok = await waitExists(lp);
      const lr = ok ? readJson(lp) : null;
      H.check('receipt: last-receipt.json 落在隔离目录',
        !!(lr && typeof lr.id === 'string' && lr.id.length > 0), true);
    }

    // 帧长越界：长度前缀超过 sanity 上限 → 记录 + 断开，不无限累积 buffer
    // （修复前：越界前缀让宿主死等一个永远凑不齐的帧，acc 随数据无限增长）。
    {
      const TMP2 = fs.mkdtempSync(path.join(os.tmpdir(), 'pubkit-spool2-'));
      const host2 = spawn(process.execPath, [HOST], {
        env: Object.assign({}, process.env, { PUBKIT_SPOOL_DIR: TMP2, PUBKIT_RECEIPT_DIR: RCP }),
        stdio: ['pipe', 'pipe', 'pipe']
      });
      let err2 = '';
      host2.stderr.on('data', d => { err2 += d.toString(); });
      const head = Buffer.alloc(4);
      head.writeUInt32LE(0xFFFFFFFF, 0);   // ~4GB，远超 64MB 上限；只发前缀不发 body
      host2.stdin.write(head);
      const code2 = await exitCode(host2, 5000).catch(() => 'timeout');
      try { host2.kill(); } catch (_) {}
      // H.check 是值相等（JSON 比）：宿主越界即走 shutdown→exit(0)；死等凑帧则
      // exitCode 超时 → code2='timeout'，断言失败。
      H.check('oversized frame: 宿主断开退出（不死等凑帧）', code2, 0);
      H.checkContains('oversized frame: stderr 记录越界', err2, '帧长');
      try { fs.rmSync(TMP2, { recursive: true, force: true }); } catch (_) {}
    }

    // 端口断开（stdin 结束）→ 进程退出
    host.stdin.end();
    H.check('exits on disconnect', await exitCode(host), 0);
  } catch (e) {
    H.check('no exception: ' + e.message, false, true);
    try { host.kill(); } catch (_) {}
  } finally {
    try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (_) {}
  }

  // ── 扩展 ID 发现：Chrome 启动参数（老扩展也能被发现）+ 多浏览器分文件 ──
  //
  // Chrome 把调用方的 origin（chrome-extension://<id>/）作为启动参数传给宿主。
  // 老扩展从不发 ping，这条路径是它唯一的发现方式；register.sh 生成的 wrapper
  // 现在会转发 "$@"（Windows 的 .cmd 用 %*）。宿主按 PUBKIT_BROWSER 分文件，
  // 两个浏览器同时注册时不能互相覆盖。
  {
    const extArg = 'c'.repeat(32);
    const extPing = 'd'.repeat(32);
    const chromeId = 'b'.repeat(32);   // 上面主宿主 ping 写入的 chrome.json
    const TMP_EDGE = fs.mkdtempSync(path.join(os.tmpdir(), 'pubkit-edge-spool-'));
    const RCP_EDGE = fs.mkdtempSync(path.join(os.tmpdir(), 'pubkit-edge-receipts-'));
    const edge = spawn(process.execPath, [HOST, 'chrome-extension://' + extArg + '/'], {
      env: Object.assign({}, process.env, {
        PUBKIT_SPOOL_DIR: TMP_EDGE,
        PUBKIT_RECEIPT_DIR: RCP_EDGE,
        PUBKIT_EXTENSION_ID_FILE: ID_FILE,
        PUBKIT_BROWSER: 'edge'
      }),
      stdio: ['pipe', 'pipe', 'pipe']
    });
    const edgeReader = makeReader(edge.stdout);
    try {
      H.check('identity argv: 启动即写 edge.json',
        await waitExists(path.join(ID_DIR, 'edge.json')), true);
      const edgeRec = readJson(path.join(ID_DIR, 'edge.json'));
      H.check('identity argv: id/browser/build/source',
        edgeRec && [edgeRec.id, edgeRec.browser, edgeRec.build, edgeRec.source].join('|'),
        extArg + '|edge||argv');
      H.check('identity argv: 不覆盖 chrome.json',
        (readJson(path.join(ID_DIR, 'chrome.json')) || {}).id, chromeId);
      H.check('identity argv: 明文是最新一次（edge）',
        (readText(ID_FILE) || '').trim(), extArg);
      H.check('identity argv: last 是 edge',
        (readJson(path.join(ID_DIR, 'last-extension-id.json')) || {}).browser, 'edge');

      // 同一个浏览器再 ping：覆盖自己的文件，不影响另一个浏览器
      writeFrame(edge.stdin, { type: 'ping', extensionId: extPing, build: 'edge-build' });
      H.check('identity argv: ping 仍回 pong', (await edgeReader.next()).type, 'pong');
      const edgeRec2 = readJson(path.join(ID_DIR, 'edge.json'));
      H.check('identity argv: ping 覆盖 edge.json',
        edgeRec2 && [edgeRec2.id, edgeRec2.source].join('|'), extPing + '|ping');
      H.check('identity argv: ping 后 chrome.json 仍是原值',
        (readJson(path.join(ID_DIR, 'chrome.json')) || {}).id, chromeId);
      edge.stdin.end();
      H.check('identity argv: 断开后正常退出', await exitCode(edge), 0);
    } catch (e) {
      H.check('identity argv: no exception: ' + e.message, false, true);
      try { edge.kill(); } catch (_) {}
    } finally {
      try { fs.rmSync(TMP_EDGE, { recursive: true, force: true }); } catch (_) {}
      try { fs.rmSync(RCP_EDGE, { recursive: true, force: true }); } catch (_) {}
    }
  }

  // ── 扩展 ID 发现：写失败不拖垮宿主 ──
  //
  // 家目录可能只读 / 被占满 / 路径被一个文件挡住。宿主的主职责是转发稿件，
  // identity 写不进去只能记 stderr，端口与后续帧必须照常。
  {
    const blockRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pubkit-identity-block-'));
    const blocker = path.join(blockRoot, 'not-a-dir');
    fs.writeFileSync(blocker, 'x');
    const blockedFile = path.join(blocker, 'extension-id');
    const TMP_BLOCK = fs.mkdtempSync(path.join(os.tmpdir(), 'pubkit-block-spool-'));
    const RCP_BLOCK = fs.mkdtempSync(path.join(os.tmpdir(), 'pubkit-block-receipts-'));
    const blocked = spawn(process.execPath, [HOST], {
      env: Object.assign({}, process.env, {
        PUBKIT_SPOOL_DIR: TMP_BLOCK,
        PUBKIT_RECEIPT_DIR: RCP_BLOCK,
        PUBKIT_EXTENSION_ID_FILE: blockedFile,
        PUBKIT_BROWSER: 'chrome'
      }),
      stdio: ['pipe', 'pipe', 'pipe']
    });
    const blockedReader = makeReader(blocked.stdout);
    let blockedErr = '';
    blocked.stderr.on('data', d => { blockedErr += d.toString(); });
    try {
      writeFrame(blocked.stdin, { type: 'ping', extensionId: 'e'.repeat(32), build: 'x' });
      H.check('identity failure: 写不进去仍回 pong',
        (await blockedReader.next()).type, 'pong');
      // 再来一帧证明宿主还活着（写失败没有把它带崩）
      writeFrame(blocked.stdin, { type: 'ping' });
      H.check('identity failure: 宿主仍能处理后续帧',
        (await blockedReader.next()).type, 'pong');
      H.checkContains('identity failure: stderr 记录写失败', blockedErr, '写扩展 ID 文件失败');
      blocked.stdin.end();
      H.check('identity failure: 断开后正常退出', await exitCode(blocked), 0);
    } catch (e) {
      H.check('identity failure: no exception: ' + e.message, false, true);
      try { blocked.kill(); } catch (_) {}
    } finally {
      try { fs.rmSync(blockRoot, { recursive: true, force: true }); } catch (_) {}
      try { fs.rmSync(TMP_BLOCK, { recursive: true, force: true }); } catch (_) {}
      try { fs.rmSync(RCP_BLOCK, { recursive: true, force: true }); } catch (_) {}
    }
  }

  try { fs.rmSync(IDT, { recursive: true, force: true }); } catch (_) {}

  // ── 守护：本测试不许往用户家目录写任何东西 ──
  //
  // 放在 finally 之后：即使中间抛了异常也要判。隔离目录 RCP 故意留到判完再删——
  // 家目录守护要靠「隔离目录里有没有同名文件」排除并行进程的写入。
  //
  // 抓得住的：谁把 PUBKIT_RECEIPT_DIR / PUBKIT_SPOOL_DIR 从 spawn env 里删掉，
  // 谁把宿主指回真身（而不是带隔离 env 的 wrapper）。其实那三条
  // 「receipt: … 落在隔离目录」的正面断言已经能抓到了，这里兜的是
  // 「漏烤 PUBKIT_SPOOL_DIR → 宿主去建 ~/.pubkit/spool」那条正面断言看不到的路。
  // 抓不住的：并行的**真实用户** push（窗口内新建的 spool 文件会误报），以及
  // 并行进程写的、隔离目录里没有的回执 id（窗口内会误报）。
  const T1 = Date.now();
  H.check('guard: 家目录 receipts 无本测试写入', homeReceiptsWrittenInWindow(T1), []);
  H.check('guard: 家目录 spool 无本测试写入', homeSpoolTouchedInWindow(), []);
  try { fs.rmSync(RCP, { recursive: true, force: true }); } catch (_) {}

  H.summary();
})();
