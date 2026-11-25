// 插件 UI 的 before/after 截图（B5）。
//
// 用法：
//   node shoot-plugin.cjs <popup.html> <outDir> [--scale N]
//
// 与 B3 的 shoot.cjs 是两件事，不要混：B3 拍的是**文章里的组件**（skill 的
// 677 画布 demo 页，按 [data-block] 逐块）；本脚本拍的是**插件自己的 UI**
// （扩展弹窗 popup.html），判据是整页像素。
//
// 口径（改这里就等于改基线）：
//   · 视口 420×1000，deviceScaleFactor 1——popup 的 body 是固定 360px 宽，
//     420 给滚动条留位，1000 覆盖整页（不滚动，一次拍全）。
//   · chrome.* 打桩：file:// 下没有扩展上下文，chrome.runtime.sendMessage 会
//     走 lastError、chrome.storage 干脆是 undefined（popup.js 的
//     refreshFailedLedger 会同步抛 TypeError，把后面的监听器全带掉）。
//     桩让页面落到**真实的「未连接（未注册宿主）」终态**且监听器都挂上，
//     失败台账行 hidden——这正好是「宿主状态行底下挂着一条空发丝线」
//     那个已知瑕疵出现的状态（见 popup.html 里那段注释）。
//   · 拍两个状态：default（加载完就拍）与 focus（连按 Tab 让键盘焦点落到
//     按钮上再拍）。focus-visible 是 B5 的主要改动之一，不模拟键盘
//     就拍不到——element.focus() 在按钮上不触发 :focus-visible。
//   · 全尺寸 PNG 落 outDir/full/；--scale 降采样的小图才进得了 git。
'use strict';

const fs = require('fs');
const path = require('path');
const { createRequire } = require('module');

const REPO = path.resolve(__dirname, '..', '..');
const require2 = createRequire(path.join(REPO, 'tests', 'package.json'));
const puppeteer = require2('puppeteer');
const png = require('./png.cjs');

const VIEW_W = 420, VIEW_H = 1000;

// 让 popup.js 在 file:// 下也能跑完的**最小**桩：只回「未连接 + 空台账」。
// 刻意不模拟任何成功路径——成功态的视觉由 verify13 的探针管，不在像素基线里。
const CHROME_STUB = () => {
  window.chrome = {
    runtime: {
      sendMessage: (msg, cb) => {
        try { if (cb) cb({ connected: false }); } catch (e) { /* 桩不抛 */ }
      },
      lastError: null
    },
    storage: {
      local: {
        get: (keys, cb) => { try { if (cb) cb({}); } catch (e) { /* 桩不抛 */ } }
      }
    }
  };
};

(async () => {
  const args = process.argv.slice(2);
  const page_ = args[0], outDir = args[1];
  if (!page_ || !outDir) {
    console.error('用法：node shoot-plugin.cjs <popup.html> <outDir> [--scale N]');
    process.exit(2);
  }
  const pagePath = path.resolve(page_);
  if (!fs.existsSync(pagePath)) { console.error('找不到页面：' + pagePath); process.exit(2); }
  fs.mkdirSync(outDir, { recursive: true });
  fs.mkdirSync(path.join(outDir, 'full'), { recursive: true });
  const scale = Number((args[args.indexOf('--scale') + 1]) || 2);

  const browser = await puppeteer.launch({ headless: 'new', args: ['--no-sandbox'] });
  const rows = [];
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: VIEW_W, height: VIEW_H, deviceScaleFactor: 1 });
    await page.evaluateOnNewDocument(CHROME_STUB);
    await page.goto('file:///' + pagePath.split(String.fromCharCode(92)).join('/'),
      { waitUntil: 'load', timeout: 60000 });

    // 等 popup.js 的 DOMContentLoaded 把宿主状态写成终态（同步回执，一帧内完成，
    // 但仍轮询文案而不是固定 sleep——固定 sleep 在慢机器上就是 flaky）。
    await page.waitForFunction(
      () => (document.getElementById('mpi-host-status') || {}).textContent !== '宿主连接状态：检测中…',
      { timeout: 10000 });

    const settle = async (label) => {
      const state = await page.evaluate(() => {
        const ta = document.getElementById('quickHtml');
        const btn = document.getElementById('quickInjectBtn');
        const a = document.activeElement;
        return {
          host: (document.getElementById('mpi-host-status') || {}).textContent,
          failedHidden: !!document.getElementById('mpi-failed-row').hidden,
          pageH: document.documentElement.scrollHeight,
          scrollW: document.documentElement.scrollWidth,
          // 证据字段：焦点落在谁身上、两个带 transition 的控件是否已到终值。
          // 没有这几个字段，「差异是回归还是没等过渡」分不清——第一版就栽在这。
          active: a ? (a.id || a.className || a.tagName) : null,
          taBorder: ta ? getComputedStyle(ta).borderTopColor : null,
          taShadow: ta ? getComputedStyle(ta).boxShadow : null,
          btnBg: btn ? getComputedStyle(btn).backgroundColor : null,
          btnDisabled: btn ? btn.disabled : null
        };
      });
      const buf = await page.screenshot({ type: 'png', fullPage: true });
      const name = label + '.png';
      fs.writeFileSync(path.join(outDir, 'full', name), buf);
      const img = png.decode(buf);
      const small = png.downscale(img, scale);
      fs.writeFileSync(path.join(outDir, name), png.encode(small.width, small.height, small.data));
      rows.push({ state: label, w: img.width, h: img.height, bytes: buf.length, ...state });
      console.log(label + ':', img.width + 'x' + img.height, JSON.stringify(state));
    };

    // 等到「所有带 transition 的控件都到了终值」再拍。
    //
    // 两个控件各有 150ms transition，都是这一段的噪声来源：
    //   · .quick-inject .btn-primary 的 background（disabled → enabled）
    //   · .quick-inject textarea 的 border-color + box-shadow（:focus → blur）
    // 第一版只等了按钮，没等 textarea：before 抓到
    //   taBorder rgba(7,184,91,0.698) / taShadow 1.32925px
    // after 抓到
    //   taBorder rgb(7,193,96)      / taShadow 2px
    // 两者焦点完全相同（都是 clearCacheBtn），差的全是过渡中间帧——
    // 868 个像素"不同"是 race，不是回归。轮询终值，不用固定 sleep。
    const waitSettled = () => page.waitForFunction(() => {
      const ta = document.getElementById('quickHtml');
      const btn = document.getElementById('quickInjectBtn');
      const taOk = ta
        && getComputedStyle(ta).borderTopColor === 'rgba(0, 0, 0, 0.1)'
        && getComputedStyle(ta).boxShadow === 'none';
      const btnOk = btn && (btn.disabled || getComputedStyle(btn).backgroundColor === 'rgb(7, 193, 96)');
      return !!(taOk && btnOk);
    }, { timeout: 5000 });

    await settle('default');

    // 用键盘把焦点送到指定元素，**送不到就报错退出**，不静默拍一张别的。
    //
    // 为什么不写「按 N 次 Tab」：N 是拿 DOM 顺序猜的，而 popup 里有两个
    // 会让猜测失效的东西——① #quickInjectBtn 初始 disabled，不在 tab 序里；
    // ② .mpi-drop-zone 是 div + cursor:pointer，根本没有聚焦能力。
    // 第一版就是写死 3 次，结果 focus-primary 实际落在 clearCacheBtn 上，
    // 「覆盖 .btn-primary:focus-visible」这个目的静默没达成（是 settle 里
    // 新加的 active 证据字段把它揪出来的）。改成边按边核对，按满 12 次还
    // 没到就 exit 4——宁可失败，不要一张名不副实的基线。
    const tabTo = async (sel) => {
      for (let i = 0; i < 12; i++) {
        const hit = await page.evaluate((s) => {
          const a = document.activeElement;
          return !!(a && a.matches && a.matches(s));
        }, sel);
        if (hit) return i;
        await page.keyboard.press('Tab');
      }
      const now = await page.evaluate(() => {
        const a = document.activeElement;
        return a ? (a.id || a.className || a.tagName) : null;
      });
      throw new Error('tabTo(' + sel + ') 按满 12 次 Tab 没送到，当前焦点在 ' + now);
    };

    // ① 次级按钮 .btn：灰底白卡，圈画在圈外的白卡上。
    await page.evaluate(() => { if (document.activeElement) document.activeElement.blur(); });
    await tabTo('#openEditorBtn');
    await waitSettled();
    await settle('focus-btn');

    // ② 主按钮 .btn-primary：绿底，圈画在圈外的页面灰上。
    //    它初始 disabled，要先往 textarea 敲个字符让 popup.js 放开。
    //    **必须等过渡跑完再拍**：见 waitSettled 上面的注释。
    await page.evaluate(() => { if (document.activeElement) document.activeElement.blur(); });
    await page.type('#quickHtml', 'x');
    await page.evaluate(() => { if (document.activeElement) document.activeElement.blur(); });
    await waitSettled();
    await tabTo('#quickInjectBtn');
    await waitSettled();
    await settle('focus-primary');
  } finally {
    await browser.close();
  }

  fs.writeFileSync(path.join(outDir, 'index.json'),
    JSON.stringify({ page: path.basename(pagePath), viewport: [VIEW_W, VIEW_H], deviceScaleFactor: 1, scale: scale, states: rows }, null, 2));
  console.log('written:', outDir, '（' + rows.length + ' 个状态）');
})().catch((e) => { console.error(e); process.exit(1); });
