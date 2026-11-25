// verify18 — svg-card 的**动画实跑**验收（裸 Chrome，verify16 同款路线）。
//
// 为什么值得单开一个 suite：SMIL 段数不齐时浏览器**静默失效**（不报错、不降级、
// 就是不动）。单测断言的是产物字符串——结构全绿也证明不了动画在真浏览器里跑。
// 本 suite 只做一件事：渲染后采样 computed opacity，看「逐条点亮」是否真的在
// 逐条点亮、共享时钟是否错相。
//
// 判据的物理基础（为什么「任一时刻恰一条点亮」不是恒真）：
//   4 条动画共享同一个 dur + 同一套 keyTimes + 同一个 begin，calcMode="discrete"
//   下值 j 作用于 [keyTimes[j], keyTimes[j+1])，任一时刻有且仅有一条落在
//   自己的 '1' 段上。若时钟错相（dur/keyTimes 不一致）或某条动画被浏览器
//   静默丢弃（退回无动画的 base opacity=1），采样立刻能看到 0 条或 2+ 条点亮。
'use strict';
const puppeteer = require('puppeteer');
const path = require('path');
const R = require(path.join(__dirname, '..', '..', 'skill', 'mp-wechat-layout', 'lib', 'render.js'));

let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log('  PASS ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? '  >> ' + extra : '')); }
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const rendered = R.render({
    title: 'svg-card 动画实跑',
    blocks: [{ type: 'svg-card', title: '采样标题', dur: '0.8s',
      items: [{ text: '甲' }, { text: '乙' }, { text: '丙' }, { text: '丁' }] }],
  });
  const browser = await puppeteer.launch({ headless: 'new', args: ['--no-sandbox'] });
  const page = await browser.newPage();
  await page.setContent('<!DOCTYPE html><html><body>' + rendered.payload.html + '</body></html>');
  await sleep(300);

  // 渲染面：4 条目组 + 标题，全在 DOM 里
  const dom = await page.evaluate(() => ({
    groups: document.querySelectorAll('svg > g').length,
    texts: [...document.querySelectorAll('text')].map(t => t.textContent),
    animates: document.querySelectorAll('animate[attributename="opacity"]').length,
  }));
  check('4 个条目组', dom.groups === 4, String(dom.groups));
  check('4 条 opacity 动画', dom.animates === 4, String(dom.animates));
  check('标题与 4 条文字都在', dom.texts.length === 5 && dom.texts.includes('甲'), JSON.stringify(dom.texts));

  // 动画面：dur 0.8s / 4 条 = 每段 200ms；每 60ms 采一次，采 2.4s（40 次，约 3 个循环）。
  // 每段 200ms 必然落入 ≥2 个采样点，每条都有 ≥3 次被看到点亮的机会。
  const samples = [];
  for (let k = 0; k < 40; k++) {
    samples.push(await page.evaluate(() =>
      [...document.querySelectorAll('svg > g')].map(g => parseFloat(getComputedStyle(g).opacity))));
    await sleep(60);
  }
  // 每条都亮起来过（证明动画在跑，不是静默失效）
  const maxOf = i => Math.max.apply(null, samples.map(s => s[i]));
  check('每条都亮到过 1', [0,1,2,3].every(i => maxOf(i) === 1),
    JSON.stringify([0,1,2,3].map(maxOf)));
  // 共享时钟：任一采样时刻恰一条点亮、其余 = dim（不错相、不交叉）
  check('任一时刻恰一条点亮',
    samples.every(s => s.filter(o => o >= 0.9).length === 1), '有采样时刻错相');
  check('未点亮条目 = dim 0.25',
    samples.every(s => s.filter(o => o < 0.9).every(o => Math.abs(o - 0.25) < 0.01)), '');

  // 图片变体：背景 section 在 DOM 里且带 background-image
  const imgHtml = R.render({ title: '带图', blocks: [
    { type: 'svg-card', items: [{ text: '图卡' }], image: 'https://mmbiz.qpic.cn/e2e/640' }] }).payload.html;
  await page.setContent('<!DOCTYPE html><html><body>' + imgHtml + '</body></html>');
  await sleep(200);
  const bg = await page.evaluate(() => {
    const s = document.querySelector('foreignObject section');
    return s ? getComputedStyle(s).backgroundImage : '';
  });
  check('图片变体：section 背景图在 DOM 里', /mmbiz\.qpic\.cn\/e2e\/640/.test(bg), bg);

  await browser.close();
  console.log('');
  console.log('RESULT: ' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})().catch(function (e) { console.error('FATAL', e.message); process.exit(2); });
