// 空隙回归：把「看着有空隙」变成两条可复算的断言。
//
// ① image-card / 帧的 height 必须等于 round(677 × 图高 / 图宽) ±1。
//    写高了露白带，写矮了裁图——这是公号排版里最常见的「空隙」来源，
//    比 margin 更隐蔽（块间距实测一直是 0）。
// ② 闸门若按原图比例铺（coverFit 为 contain / 100% auto / 100%），
//    折叠高 viewH 必须等于 round(677 × 封面高 / 封面宽) ±3%；
//    用 cover 的闸门属于「有意裁切」，不参与这条。
//
// 只检查能拿到真实尺寸的图（spec 目录下的 images/ 或 manifest.json）。
// 拿不到的计入 skipped 并打印，不静默通过——这是为了不把「测不了」
// 伪装成「测过了」。
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const WECHAT_W = 677;
let pass = 0, fail = 0, skipped = 0;
const fails = [];

function ok(name, cond, detail) {
  if (cond) { pass++; return; }
  fail++;
  fails.push(name + (detail ? '  → ' + detail : ''));
  console.log('  FAIL ' + name + (detail ? '  → ' + detail : ''));
}

// PNG 的 IHDR / JPEG 的 SOF / GIF 的 LSD——只读尺寸，不引依赖。
function dims(buf) {
  if (buf.length > 24 && buf.readUInt32BE(0) === 0x89504e47) {
    return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
  }
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    let i = 2;
    while (i < buf.length - 9) {
      if (buf[i] !== 0xff) { i++; continue; }
      const m = buf[i + 1];
      const len = buf.readUInt16BE(i + 2);
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
        return { h: buf.readUInt16BE(i + 5), w: buf.readUInt16BE(i + 7) };
      }
      i += 2 + len;
    }
  }
  if (buf.slice(0, 4).toString('latin1') === 'GIF8') {
    return { w: buf.readUInt16LE(6), h: buf.readUInt16LE(8) };
  }
  return null;
}

// 图片可能来自：spec 同目录的 images/、manifest.json、或本地绝对路径。
function resolve(src, specDir, manifest) {
  if (!src || /^https?:/.test(src)) {
    const base = src ? path.basename(new URL(src).pathname) : null;
    if (!base) return null;
    const cand = [path.join(specDir, 'images', base), path.join(specDir, base)];
    for (const c of cand) if (fs.existsSync(c)) return c;
    const hit = manifest.find((m) => m.url && m.url.includes(base));
    if (hit) return path.join(specDir, 'images', hit.file);
    return null;
  }
  const p = path.isAbsolute(src) ? src : path.join(specDir, src);
  return fs.existsSync(p) ? p : null;
}

function expectedH(w, h) {
  return Math.round((WECHAT_W * h) / w);
}

function checkSpec(specPath) {
  const specDir = path.dirname(specPath);
  const spec = JSON.parse(fs.readFileSync(specPath, 'utf8'));
  const mfPath = path.join(specDir, 'images', 'manifest.json');
  const manifest = fs.existsSync(mfPath) ? JSON.parse(fs.readFileSync(mfPath, 'utf8')) : [];
  // 从文章原始链接重新抓回来的图：按块号映射（见 scripts/map_live_assets.mjs）。
  // 目录名不写死——`images-live`（旧稿）和 `images-a2`（按文章分目录）都要认，
  // 只要目录里有 src-map.json 就用它。旧 spec 存的 CDN 地址早就过期，
  // basename 也全叫 /640，不靠这份映射没法量。
  // 按 spec 名里的篇号优先匹配（style-a4-*.spec.json → images-a4），
  // 否则同一目录下多份 images-*/ 会互相串图（实测 a4 误用了 a2 的图）。
  // 合并**所有** images*/src-map.json。一篇稿的图可能分散在多个目录
  // （a6 的主图在 images-a6、补块在 images-a6-extra），只取第一个会漏测。
  // 键同名时后读到的覆盖，但值统一存成绝对路径，避免跨目录拼错。
  const liveMap = {};
  {
    const key = (/style-(a\d)/.exec(path.basename(specPath)) || [])[1];
    const subdirs = (fs.existsSync(specDir) ? fs.readdirSync(specDir) : []).filter((x) => /^images/.test(x));
    // 只合并本篇自己的目录（images-a2 / images-a2-extra …）。
    // 不含篇号的一律不参与——否则 a2 会把 a4 的映射并进来，键（块号）同名即串图。
    const ordered = key ? subdirs.filter((x) => x === 'images-' + key || x.startsWith('images-' + key + '-'))
                        : subdirs.filter((x) => !/^images-a\d/.test(x));
    for (const sub of ordered) {
      const mp = path.join(specDir, sub, 'src-map.json');
      if (!fs.existsSync(mp)) continue;
      const m = JSON.parse(fs.readFileSync(mp, 'utf8'));
      for (const k of Object.keys(m)) liveMap[k] = path.join(specDir, sub, m[k]);
    }
  }
  const rel = path.relative(ROOT, specPath);
  let local = 0;

  const targets = [];
  for (const [i, b] of (spec.blocks || []).entries()) {
    if (b.type === 'image-card' && b.height) targets.push({ i, type: 'image-card', src: b.src, h: b.height });
    for (const key of ['frames', 'slides', 'items', 'cards']) {
      if (!Array.isArray(b[key])) continue;
      for (const f of b[key]) {
        if (f && typeof f === 'object' && f.height && (f.src || f.image)) {
          targets.push({ i, type: b.type + '.' + key, src: f.src || f.image, h: f.height });
        }
      }
    }
  }

  for (const t of targets) {
    const mapped = liveMap[String(t.i)] || null;
    const file = (mapped && fs.existsSync(mapped)) ? mapped : resolve(t.src, specDir, manifest);
    if (!file) { skipped++; continue; }
    const d = dims(fs.readFileSync(file));
    if (!d) { skipped++; continue; }
    local++;
    const want = expectedH(d.w, d.h);
    ok(`${rel} #${t.i} ${t.type} 块高`,
      Math.abs(t.h - want) <= 1,
      `图 ${d.w}×${d.h} → 应为 ${want}，实为 ${t.h}（差 ${t.h - want}px）`);
  }

  // ② 闸门比例
  const g = spec.gate;
  if (g && g.viewH && g.coverSrc) {
    const fit = g.coverFit || 'cover';
    if (fit !== 'cover') {
      const file = resolve(g.coverSrc, specDir, manifest);
      if (!file) { skipped++; }
      else {
        const d = dims(fs.readFileSync(file));
        if (!d) { skipped++; }
        else {
          local++;
          const want = expectedH(d.w, d.h);
          const pct = Math.abs(g.viewH - want) / want;
          ok(`${rel} 闸门 viewH 与封面比例`,
            pct <= 0.03,
            `封面 ${d.w}×${d.h} → 应为 ${want}，实为 ${g.viewH}（偏 ${(pct * 100).toFixed(1)}%）`);
        }
      }
    }
  }

  console.log(`- ${rel}：本地可量 ${local} 项`);
}

console.log('空隙回归（spec + 本地图片）');
const specs = [];
for (const dir of ['demo', 'a6-replica', 'examples']) {
  const abs = path.join(ROOT, dir);
  if (!fs.existsSync(abs)) continue;
  for (const f of fs.readdirSync(abs)) {
    if (f.endsWith('.spec.json') || f === 'spec-url.json' || f === 'spec.json') {
      specs.push(path.join(abs, f));
    }
  }
}
if (!specs.length) { console.log('  没有找到 spec'); process.exit(1); }
for (const s of specs) {
  try { checkSpec(s); } catch (e) { ok(path.relative(ROOT, s) + ' 可解析', false, e.message); }
}

console.log(`\nRESULT: ${pass} passed, ${fail} failed, ${skipped} skipped`);
process.exit(fail ? 1 : 0);
