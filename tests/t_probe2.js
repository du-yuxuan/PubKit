// Regression tests for classifier edge cases found during the final audit.
const H = require('./harness.js');
const w = H.makeDom();
const fs = require('fs');
w.eval("var SVG_BANNED_ATTRS = ['id', 'class', 'defs', 'href', 'xlink:href'];");
w.eval("var SVG_BANNED_ELEMENTS = ['script', 'style', 'embed', 'defs'];");
w.eval(fs.readFileSync('_extracted.js', 'utf8'));

const C = w.classifyImages;
const backslash = String.fromCharCode(92);

console.log('--- image classifier edge cases ---');

// Protocol-relative URLs are remote, not local: they must not end up in the
// "pick a local file" bucket.
const pr = C('<img src="//cdn.example.com/a.png">');
H.check('protocol-relative goes to remote', pr.remote.length, 1);
H.check('protocol-relative is not local', pr.local.length, 0);
H.check('protocol-relative absoluteSrc', pr.remote[0].absoluteSrc, 'https://cdn.example.com/a.png');
H.check('protocol-relative filename', pr.remote[0].filename, 'a.png');

const rr = C('<img src="/img/a.png">');
H.check('root-relative stays local', rr.local.length, 1);
H.check('root-relative filename', rr.local[0].filename, 'a.png');

const bl = C('<img src=".' + backslash + 'images' + backslash + 'a.png">');
H.check('backslash local filename', bl.local[0].filename, 'a.png');

const wq = C('<img src="https://x.com/a.png?v=1&w=2">');
H.check('query string stripped from filename', wq.remote[0].filename, 'a.png');
H.check('absolute url kept verbatim', wq.remote[0].originalSrc, 'https://x.com/a.png?v=1&w=2');
H.check('absolute url absoluteSrc is same', wq.remote[0].absoluteSrc, 'https://x.com/a.png?v=1&w=2');

const du = C('<img src="data:image/png;base64,AAAA">');
H.check('dataUrl mimeType', du.dataUrl[0].mimeType, 'image/png');

const mm = C('<img src="https://mmbiz.qpic.cn/mmbiz_png/abc/640">');
H.check('mmbiz skipped', mm.skip.length, 1);
H.check('mmbiz not uploaded', mm.remote.length, 0);

const ns = C('<img alt="x">');
H.check('img without src ignored', ns.skip.length + ns.remote.length + ns.local.length + ns.dataUrl.length, 0);

const es = C('<img src="">');
H.check('empty src ignored', es.skip.length + es.remote.length + es.local.length + es.dataUrl.length, 0);

// ── background-image:url(…) 里的图也必须被识别（2026-10 真机修复）──
//
// skill 生成的图片全部走 <rect> + background-image —— 因为
//   · <foreignObject> 里的 HTML 会被微信提到 SVG 图层外按正文流渲染（展平成文字）；
//   · SVG <image href> 又因 href 被禁而不可用。
//
// 分类器早先只扫 <img>，于是这些图**从不被上传、也不被换成 CDN 地址**，
// 外链图原样进微信。三个轮播组件漏改时，真机上仍看到内容平铺。
{
  const bg = C('<svg viewBox="0 0 750 400"><rect x="0" y="0" width="750" height="400" ' +
    'style="fill:#f0f0f0;background-image:url(https://x.com/bg.png);background-size:cover"></rect></svg>');
  H.check('background-image 的外链图进 remote', bg.remote.length, 1);
  H.check('background-image 的外链图地址正确', bg.remote[0].originalSrc, 'https://x.com/bg.png');

  const bgMm = C('<rect style="background-image:url(https://mmbiz.qpic.cn/mmbiz_png/abc/640)"/>');
  H.check('background-image 的 mmbiz 图进 skip', bgMm.skip.length, 1);

  const bgQ = C('<rect style="background-image:url(\'https://x.com/q.png\')"/>');
  H.check('background-image 带引号也能识别', bgQ.remote.length, 1);

  // 同一张图出现在 <img> 与 background-image 里，只算一张。
  const bgSame = C('<img src="https://x.com/same.png"><rect style="background-image:url(https://x.com/same.png)"/>');
  H.check('同一张图不重复计数', bgSame.remote.length + bgSame.skip.length, 1);
}

// ── file:// 直取图按远程图处理（2026-11-18 修复）──
//
// Skill 预览产物页的图片是**相对路径**（`../../article-img/gen/card-1.png`）。
// 网页桥发出前按预览页自己的 URL 把它们解析成 file:///…（bridge.js 的
// absolutizeImageSrcs），所以分类器必须认这个形态。
//
// 归进 local 桶的后果（真机实测）：面板显示「共 8 张，已处理 0 张」，8 行全是
// 「待上传」——local 桶按设计**不自动上传**（要用户手点「上传本地图片」挑
// 文件）。而这份 html 来自预览页、图就在那儿躺着：下载走 SW 的 fetchImage
// 消息（扩展有 file:///* host 权限，实测能直取本地 PNG：200 / image/png），
// 拿到 dataURL 之后与远程图走完全相同的上传 / 换址 / 缓存链路。
//
// 相对路径（../../a.png、/a.png）**仍然**归 local：内容脚本跑在
// mp.weixin.qq.com 上，没有预览页的 URL 可依，解析不出来。
{
  const f1 = C('<img src="file:///C:/pubkit-fixture/landing/article-img/gen/card-1.png">');
  H.check('file:// img src 进 remote', f1.remote.length, 1);
  H.check('file:// img src 不进 local', f1.local.length, 0);
  H.check('file:// absoluteSrc 原样', f1.remote[0].absoluteSrc,
    'file:///C:/pubkit-fixture/landing/article-img/gen/card-1.png');
  H.check('file:// originalSrc 原样', f1.remote[0].originalSrc,
    'file:///C:/pubkit-fixture/landing/article-img/gen/card-1.png');
  H.check('file:// filename 取末段', f1.remote[0].filename, 'card-1.png');

  const f2 = C('<rect style="background-image:url(file:///C:/a/bg-topo-dark.png)"/>');
  H.check('file:// background-image 也进 remote', f2.remote.length, 1);
  H.check('file:// background-image 不进 local', f2.local.length, 0);

  const f3 = C('<img src="file:///C:/a/mmbiz.png"><img src="../../rel.png">');
  H.check('file:// 与相对路径分开归桶', [f3.remote.length, f3.local.length], [1, 1]);

  const f4 = C('<img src="../../a.png"><img src="/rooted.png">');
  H.check('相对路径仍然进 local（不变）', f4.local.length, 2);
  H.check('相对路径不进 remote（不变）', f4.remote.length, 0);
}

console.log('');
H.summary();
