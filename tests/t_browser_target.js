// 目标浏览器定向回归：
//   ① payload：targetBrowser 接受合法 slug / 拒绝非法值，未设置时不改变 v2 schema
//   ② CLI：publish --browser 写入字段；doctor --json 的 host.browsers 列出本机
//      浏览器/宿主/扩展（PubKit 没有 push / browsers 子命令）
//   ③ register.sh：每个浏览器独立脚本 + manifest path 指向它；默认合并旧 origins
//   ④ 宿主：两份 host 共享一个 spool，只有 targetBrowser 匹配的那个转发并 ack，
//      不匹配的跳过且不删文件（模拟 Arc 抢 Zigzag 稿件的真实事故）
const H = require('./harness.js');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFileSync } = require('child_process');

const SKILL = path.join(__dirname, '..', 'skill', 'pubkit');
const CLI = path.join(SKILL, 'cli.js');
const HOST = path.join(__dirname, '..', 'agent', 'native-host.mjs');
// PubKit 自包含：浏览器探测与 spool 投递都用 skill/pubkit/lib/shared/。
const B = require(path.join(SKILL, 'lib', 'shared', 'browsers.js'));
const P = require(path.join(SKILL, 'lib', 'shared', 'push.js'));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function mkdtemp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeJson(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(obj, null, 2));
}

function writeFiles(files) {
  for (const f of files) {
    fs.mkdirSync(path.dirname(f.path), { recursive: true });
    fs.writeFileSync(f.path, f.buffer);
  }
}

function runCli(args, env) {
  try {
    const out = execFileSync('node', [CLI].concat(args), {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 20000,
      env: Object.assign({}, process.env, env || {}),
    });
    return { code: 0, out: out };
  } catch (e) {
    return { code: e.status, out: (e.stdout || '') + (e.stderr || '') };
  }
}

function frame(obj) {
  const body = Buffer.from(JSON.stringify(obj), 'utf8');
  const head = Buffer.alloc(4);
  head.writeUInt32LE(body.length, 0);
  return Buffer.concat([head, body]);
}

function makeReader(stream) {
  const st = { acc: Buffer.alloc(0), waiters: [] };
  function drain() {
    while (st.waiters.length && st.acc.length >= 4) {
      const len = st.acc.readUInt32LE(0);
      if (st.acc.length < 4 + len) return;
      const body = st.acc.subarray(4, 4 + len);
      st.acc = st.acc.subarray(4 + len);
      const w = st.waiters.shift();
      clearTimeout(w.timer);
      try { w.resolve(JSON.parse(body.toString('utf8'))); }
      catch (e) { w.reject(e); }
    }
  }
  stream.on('data', (chunk) => { st.acc = Buffer.concat([st.acc, chunk]); drain(); });
  return {
    next(timeout = 3000) {
      return new Promise((resolve, reject) => {
        const w = { resolve, reject, timer: null };
        w.timer = setTimeout(() => {
          const i = st.waiters.indexOf(w);
          if (i >= 0) st.waiters.splice(i, 1);
          reject(new Error('readFrame timeout ' + timeout + 'ms'));
        }, timeout);
        st.waiters.push(w);
        drain();
      });
    },
  };
}

function nextOrNull(reader, ms) {
  return reader.next(ms).catch(() => null);
}

async function waitGone(p, timeout = 3000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    if (!fs.existsSync(p)) return true;
    await sleep(25);
  }
  return false;
}

function spawnHost(opts) {
  const args = [HOST];
  if (opts.args) args.push.apply(args, opts.args);
  const env = Object.assign({}, process.env, {
    PUBKIT_SPOOL_DIR: opts.spool,
    // 0.3.0 宿主会写 receipts；测试也隔离到临时目录，别碰真实 ~/.pubkit。
    PUBKIT_RECEIPT_DIR: path.join(opts.spool, 'receipts'),
    // 0.3.x 宿主在扩展连上时写扩展 ID 发现文件（2026-11-15）；同样隔离。
    // 放在 identity/ 子目录：宿主只扫 spool 顶层的 *.json，不会误转发。
    PUBKIT_EXTENSION_ID_FILE: path.join(opts.spool, 'identity', 'extension-id'),
  });
  delete env.PUBKIT_BROWSER;
  if (opts.browser) env.PUBKIT_BROWSER = opts.browser;
  const child = spawn(process.execPath, args, { env: env, stdio: ['pipe', 'pipe', 'pipe'] });
  let err = '';
  child.stderr.on('data', (d) => { err += d.toString(); });
  return { host: child, reader: makeReader(child.stdout), stderr: () => err };
}

function stopHost(h) {
  try { h.host.stdin.end(); } catch (e) {}
  try { h.host.kill(); } catch (e) {}
}

(async () => {
  // ── 1. payload 校验 ──
  {
    const tmp = mkdtemp('pubkit-target-payload-');
    H.check('target: unset -> null', B.normalizeTargetBrowser(undefined), null);
    H.check('target: empty -> null', B.normalizeTargetBrowser(''), null);
    H.check('target: trim/lower', B.normalizeTargetBrowser('  ZigZag  '), 'zigzag');
    let bad = null;
    try { B.normalizeTargetBrowser('firefox'); } catch (e) { bad = e.message; }
    H.checkTrue('target: unknown rejected', /只支持/.test(bad || ''));
    let badType = null;
    try { B.normalizeTargetBrowser(42); } catch (e) { badType = e.message; }
    H.checkTrue('target: non-string rejected', /字符串/.test(badType || ''));

    const plain = P.buildPushPayload('<h1>无定向</h1><p>x</p>', { platform: 'wechat', spoolDir: tmp });
    H.check('payload: unset omits targetBrowser', 'targetBrowser' in plain.payload, false);
    H.check('payload: unset keeps v2 schema keys',
      Object.keys(plain.payload).sort().join(','),
      'cover,createdAt,html,id,images,platform,tags,title,version');

    const targeted = P.buildPushPayload('<h1>定向</h1><p>x</p>',
      { platform: 'wechat', targetBrowser: ' ZigZag ', spoolDir: tmp });
    H.check('payload: target normalized', targeted.payload.targetBrowser, 'zigzag');
    writeFiles(targeted.files);
    const spool = JSON.parse(fs.readFileSync(targeted.files[targeted.files.length - 1].path, 'utf8'));
    H.check('payload: spool json carries targetBrowser', spool.targetBrowser, 'zigzag');

    let badBuild = null;
    try {
      P.buildPushPayload('<h1>x</h1>', { platform: 'wechat', targetBrowser: 'firefox', spoolDir: tmp });
    } catch (e) { badBuild = e.message; }
    H.checkTrue('payload: unknown target rejected', /只支持/.test(badBuild || ''));
    fs.rmSync(tmp, { recursive: true, force: true });
  }

  // ── 2. CLI：publish --browser 与 doctor --json ──
  {
    const tmp = mkdtemp('pubkit-target-cli-');
    const html = '<h1>定向 CLI</h1><p>正文</p>';
    const htmlPath = path.join(tmp, 'article.html');
    fs.writeFileSync(htmlPath, html, 'utf8');

    // PubKit 的公开入口是 publish（没有 push 子命令）。--spool-dir 指到临时目录，
    // 不碰 ~/.pubkit/spool；publish 只落盘，不开浏览器。
    const ok = runCli(['publish', htmlPath, '--platform', 'wechat', '--browser', 'zigzag', '--spool-dir', tmp]);
    H.check('cli: --browser exits 0', ok.code, 0);
    H.checkContains('cli: stdout names target', ok.out, '目标浏览器 zigzag');
    const files = fs.readdirSync(tmp).filter((f) => f.endsWith('.json'));
    H.check('cli: one spool json', files.length, 1);
    const written = JSON.parse(fs.readFileSync(path.join(tmp, files[0]), 'utf8'));
    H.check('cli: targetBrowser written', written.targetBrowser, 'zigzag');

    const missing = runCli(['publish', htmlPath, '--platform', 'wechat', '--browser', '--spool-dir', tmp]);
    H.check('cli: --browser missing value exits 1', missing.code, 1);
    H.checkContains('cli: --browser missing value message', missing.out, '--browser 缺少取值');

    const unknown = runCli(['publish', htmlPath, '--platform', 'wechat', '--browser', 'firefox', '--spool-dir', tmp]);
    H.check('cli: unknown browser exits 1', unknown.code, 1);
    H.checkContains('cli: unknown browser message', unknown.out, '只支持');

    const tmp2 = mkdtemp('pubkit-target-cli2-');
    const plain = runCli(['publish', htmlPath, '--platform', 'wechat', '--spool-dir', tmp2]);
    H.check('cli: no --browser exits 0', plain.code, 0);
    const plainFile = fs.readdirSync(tmp2).filter((f) => f.endsWith('.json'))[0];
    const plainPayload = JSON.parse(fs.readFileSync(path.join(tmp2, plainFile), 'utf8'));
    H.check('cli: no --browser omits field', 'targetBrowser' in plainPayload, false);

    // doctor --json 的 host.browsers：假 HOME，六个浏览器 + Chrome Preferences +
    // Zigzag state.json。PubKit 没有 browsers 子命令，探测结果从 doctor 读。
    const home = mkdtemp('pubkit-browsers-home-');
    const chrome = path.join(home, 'Library/Application Support/Google/Chrome');
    const arc = path.join(home, 'Library/Application Support/Arc/User Data');
    const edge = path.join(home, 'Library/Application Support/Microsoft Edge');
    const brave = path.join(home, 'Library/Application Support/BraveSoftware/Brave-Browser');
    const chromium = path.join(home, 'Library/Application Support/Chromium');
    const zigzag = path.join(home, 'Library/Application Support/Zigzag');
    for (const d of [chrome, arc, edge, brave, chromium, zigzag]) fs.mkdirSync(d, { recursive: true });
    writeJson(path.join(chrome, 'NativeMessagingHosts/com.pubkit.agent.json'), {
      name: 'com.pubkit.agent', path: '/x', type: 'stdio',
      allowed_origins: ['chrome-extension://' + 'a'.repeat(32) + '/'],
    });
    const pref = {
      extensions: { settings: {
        abcdefghijklmnop: {
          path: '/fake/chrome-plugin',
          manifest: { name: 'PubKit', version: '0.4.0', action: { default_popup: 'popup/popup.html' } },
        },
      } },
    };
    writeJson(path.join(chrome, 'Default/Preferences'), pref);
    const zigPlugin = path.join(home, 'fake-zigzag-plugin');
    writeJson(path.join(zigPlugin, 'manifest.json'), {
      name: 'PubKit - 多平台内容发布', version: '0.4.0', action: { default_popup: 'popup/popup.html' },
    });
    writeJson(path.join(zigzag, 'Extensions/iclkncgnineiacogmipfeikehmaiaabc/state.json'), {
      enabled: true, version: '0.4.0', unpackedPath: zigPlugin,
    });

    const doc = runCli(['doctor', '--json', '--spool-dir', tmp], {
      HOME: home,
      PUBKIT_RECEIPT_DIR: path.join(home, 'receipts'),
    });
    H.check('doctor: exits 0', doc.code, 0);
    let rows = [];
    try { rows = JSON.parse(doc.out).host.browsers; } catch (e) { rows = []; }
    H.check('doctor: six detected', rows.length, 6);
    H.check('doctor: ids', rows.map((r) => r.id).sort().join(','), 'arc,brave,chrome,chromium,edge,zigzag');
    const chromeRow = rows.find((r) => r.id === 'chrome') || {};
    const zigRow = rows.find((r) => r.id === 'zigzag') || {};
    H.check('doctor: chrome host registered', chromeRow.hostRegistered, true);
    H.check('doctor: chrome extension detected', chromeRow.extensionPath, '/fake/chrome-plugin');
    H.check('doctor: zigzag extension detected', zigRow.extensionPath, zigPlugin);
    H.check('doctor: zigzag version', zigRow.extensionVersion, '0.4.0');

    fs.rmSync(tmp, { recursive: true, force: true });
    fs.rmSync(tmp2, { recursive: true, force: true });
    fs.rmSync(home, { recursive: true, force: true });
  }

  // ── 3. register.sh：每浏览器独立脚本 + manifest path ──
  {
    const tmp = mkdtemp('pubkit-register-');
    const home = path.join(tmp, 'home');
    const agent = path.join(tmp, 'agent');
    fs.cpSync(path.join(__dirname, '..', 'agent'), agent, { recursive: true });
    const mk = (rel) => fs.mkdirSync(path.join(home, rel), { recursive: true });
    mk('Library/Application Support/Google/Chrome/NativeMessagingHosts');
    mk('Library/Application Support/Microsoft Edge');
    mk('Library/Application Support/BraveSoftware/Brave-Browser');
    mk('Library/Application Support/Chromium');
    mk('Library/Application Support/Arc/User Data');
    mk('Library/Application Support/Zigzag');

    const oldId = 'c'.repeat(32);
    const id1 = 'a'.repeat(32);
    const id2 = 'b'.repeat(32);
    const chromeManifest = path.join(home, 'Library/Application Support/Google/Chrome/NativeMessagingHosts/com.pubkit.agent.json');
    writeJson(chromeManifest, {
      name: 'com.pubkit.agent', path: '/old', type: 'stdio',
      allowed_origins: ['chrome-extension://' + oldId + '/'],
    });

    const dry = execFileSync('bash', [path.join(agent, 'register.sh'), '--extension-id', id1, '--dry-run'], {
      encoding: 'utf8', env: Object.assign({}, process.env, { HOME: home }),
    });
    H.checkContains('register dry-run: chrome script', dry, "PUBKIT_BROWSER='chrome'");
    H.checkContains('register dry-run: zigzag script', dry, "PUBKIT_BROWSER='zigzag'");
    H.checkContains('register dry-run: per-browser path', dry, 'pubkit-host-arc.sh');

    const real = execFileSync('bash', [path.join(agent, 'register.sh'),
      '--extension-id', id1, '--extension-id', id2], {
      encoding: 'utf8', env: Object.assign({}, process.env, { HOME: home }),
    });
    H.checkContains('register: completes six browsers', real, '注册完成（6 个浏览器）');

    const expected = [
      ['chrome', 'Library/Application Support/Google/Chrome/NativeMessagingHosts'],
      ['arc', 'Library/Application Support/Arc/User Data/NativeMessagingHosts'],
      ['edge', 'Library/Application Support/Microsoft Edge/NativeMessagingHosts'],
      ['brave', 'Library/Application Support/BraveSoftware/Brave-Browser/NativeMessagingHosts'],
      ['chromium', 'Library/Application Support/Chromium/NativeMessagingHosts'],
      ['zigzag', 'Library/Application Support/Zigzag/NativeMessagingHosts'],
    ];
    for (const pair of expected) {
      const id = pair[0];
      const script = path.join(agent, 'hosts', 'pubkit-host-' + id + '.sh');
      H.checkTrue('register: script exists ' + id, fs.existsSync(script));
      if (fs.existsSync(script)) {
        const body = fs.readFileSync(script, 'utf8');
        H.checkContains('register: ' + id + ' bakes PUBKIT_BROWSER', body, "PUBKIT_BROWSER='" + id + "'");
        H.checkContains('register: ' + id + ' execs copied host', body, path.join(agent, 'native-host.mjs'));
        // Chrome 把扩展 origin 作为启动参数传给宿主；wrapper 必须转发它，
        // 否则老扩展（不发 ping）的 ID 发现路径就断了。
        H.checkContains('register: ' + id + ' forwards browser args to host', body, '"$@"');
      }
      const mf = path.join(home, pair[1], 'com.pubkit.agent.json');
      H.checkTrue('register: manifest exists ' + id, fs.existsSync(mf));
      if (fs.existsSync(mf)) {
        const m = JSON.parse(fs.readFileSync(mf, 'utf8'));
        H.check('register: ' + id + ' manifest path', m.path, script);
        H.checkContains('register: ' + id + ' keeps new id1', JSON.stringify(m.allowed_origins), id1);
        H.checkContains('register: ' + id + ' keeps new id2', JSON.stringify(m.allowed_origins), id2);
        H.checkContains('register: ' + id + ' keeps old origin', JSON.stringify(m.allowed_origins), oldId);
      }
    }
    H.checkTrue('register: zigzag script has shared-manifest note in output', /Arc\/Zigzag/.test(real));
    fs.rmSync(tmp, { recursive: true, force: true });
  }

  // ── 4. 双宿主：只有 targetBrowser 匹配的宿主转发，另一个跳过且不删文件 ──
  async function hostCase(name, payload, matchingBrowser, silentBrowser) {
    const tmp = mkdtemp('pubkit-host-' + name + '-');
    const file = path.join(tmp, payload.id + '-wechat.json');
    writeJson(file, payload);
    const match = spawnHost({ spool: tmp, browser: matchingBrowser });
    const silent = spawnHost({ spool: tmp, browser: silentBrowser });
    try {
      const got = await match.reader.next(4000);
      H.check(name + ': matching host forwards', got.type, 'draft');
      H.check(name + ': payload id', got.payload.id, payload.id);
      H.check(name + ': payload target', got.payload.targetBrowser, payload.targetBrowser);

      const quiet = await nextOrNull(silent.reader, 1600);
      H.check(name + ': non-matching host stays silent', quiet, null);
      H.check(name + ': spool file remains before ack', fs.existsSync(file), true);
      H.checkContains(name + ': non-matching host logs skip', silent.stderr(), '跳过');
      H.check(name + ': skip log once (no 500ms spam)',
        (silent.stderr().match(/跳过/g) || []).length, 1);

      match.host.stdin.write(frame({ type: 'ack', id: payload.id }));
      H.check(name + ': matching ack deletes file', await waitGone(file), true);
    } finally {
      stopHost(match);
      stopHost(silent);
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }

  await hostCase('zigzag-target',
    { version: 2, platform: 'wechat', id: 'zig-1', title: 'Z', html: '<p>z</p>', targetBrowser: 'zigzag' },
    'zigzag', 'arc');
  await hostCase('arc-target',
    { version: 2, platform: 'wechat', id: 'arc-1', title: 'A', html: '<p>a</p>', targetBrowser: 'arc' },
    'arc', 'zigzag');

  // 未设置 targetBrowser = 任意浏览器：单宿主照常消费（旧行为）
  {
    const tmp = mkdtemp('pubkit-host-any-');
    const file = path.join(tmp, 'any-1-wechat.json');
    writeJson(file, { version: 2, platform: 'wechat', id: 'any-1', title: 'Any', html: '<p>x</p>' });
    const host = spawnHost({ spool: tmp, browser: 'arc' });
    try {
      const got = await host.reader.next(4000);
      H.check('unset target: host forwards', got.payload.id, 'any-1');
      H.check('unset target: no targetBrowser field', 'targetBrowser' in got.payload, false);
      host.host.stdin.write(frame({ type: 'ack', id: 'any-1' }));
      H.check('unset target: ack deletes', await waitGone(file), true);
    } finally {
      stopHost(host);
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }

  // argv --browser=<id>（不依赖环境变量）
  {
    const tmp = mkdtemp('pubkit-host-arg-');
    const file = path.join(tmp, 'arg-1-wechat.json');
    writeJson(file, { version: 2, platform: 'wechat', id: 'arg-1', title: 'Arg', html: '<p>x</p>', targetBrowser: 'zigzag' });
    const host = spawnHost({ spool: tmp, args: ['--browser=zigzag'] });
    try {
      const got = await host.reader.next(4000);
      H.check('argv --browser: forwards target', got.payload.id, 'arg-1');
      host.host.stdin.write(frame({ type: 'ack', id: 'arg-1' }));
      H.check('argv --browser: ack deletes', await waitGone(file), true);
    } finally {
      stopHost(host);
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }

  H.summary();
})().catch((e) => { console.error('THREW', e); process.exit(1); });
