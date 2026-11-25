// 无依赖 PNG 解码 / 编码 / 比对。
//
// 为什么要自己写：仓库 tests/node_modules 里没有 pngjs / pixelmatch
// （见 tests/package.json），而视觉基线**不能**引一个只在某台机器上装过的包——
// 否则「基线」本身不可复现。PNG 的无交错 8bit RGBA 子集足够覆盖 puppeteer 的
// 截图输出，实现只有几十行。
//
// 覆盖范围（ intentionally 最小）：
//   · 解码：color type 6（RGBA）/ 2（RGB）/ 0（灰度），bit depth 8，非交错
//   · 编码：color type 6，bit depth 8，非交错，filter 0（None）
// 遇到不支持的格式直接抛错，不静默降级——降级会让「比对通过」变成假象。
'use strict';

const zlib = require('zlib');

const SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

// CRC-32（PNG 每个 chunk 都要）
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td), 0);
  return Buffer.concat([len, td, crc]);
}

const CHANNELS = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

// 解码 → { width, height, channels, data: Buffer(RGBA, 每像素 4 字节) }
function decode(buf) {
  if (!buf || buf.length < 8 || !buf.subarray(0, 8).equals(SIG)) {
    throw new Error('png: 不是 PNG 文件');
  }
  let off = 8;
  let width = 0, height = 0, depth = 0, colorType = 0, interlace = 0;
  const idat = [];
  let palette = null;
  while (off < buf.length) {
    const len = buf.readUInt32BE(off); off += 4;
    const type = buf.toString('ascii', off, off + 4); off += 4;
    const data = buf.subarray(off, off + len); off += len;
    off += 4; // CRC（解码不校验，交给 chunk() 生成侧保证）
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      depth = data[8];
      colorType = data[9];
      interlace = data[12];
      if (depth !== 8) throw new Error('png: 只支持 bit depth 8（得到 ' + depth + '）');
      if (interlace !== 0) throw new Error('png: 不支持交错（interlaced）PNG');
      if (!CHANNELS[colorType]) throw new Error('png: 不支持的 color type ' + colorType);
    } else if (type === 'PLTE') {
      palette = Buffer.from(data);
    } else if (type === 'IDAT') {
      idat.push(Buffer.from(data));
    } else if (type === 'IEND') {
      break;
    }
  }
  if (!width || !height) throw new Error('png: IHDR 缺失或尺寸为 0');
  const ch = CHANNELS[colorType];
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = width * ch;
  const out = Buffer.alloc(width * height * 4);
  let prev = Buffer.alloc(stride);
  let cur = Buffer.alloc(stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, y * (stride + 1) + 1 + stride);
    if (filter === 0) {
      line.copy(cur);
    } else if (filter === 1) {           // Sub
      for (let i = 0; i < stride; i++) {
        const a = i >= ch ? cur[i - ch] : 0;
        cur[i] = (line[i] + a) & 0xff;
      }
    } else if (filter === 2) {           // Up
      for (let i = 0; i < stride; i++) cur[i] = (line[i] + prev[i]) & 0xff;
    } else if (filter === 3) {           // Average
      for (let i = 0; i < stride; i++) {
        const a = i >= ch ? cur[i - ch] : 0;
        cur[i] = (line[i] + ((a + prev[i]) >> 1)) & 0xff;
      }
    } else if (filter === 4) {           // Paeth
      for (let i = 0; i < stride; i++) {
        const a = i >= ch ? cur[i - ch] : 0;
        const b = prev[i];
        const c = i >= ch ? prev[i - ch] : 0;
        const p = a + b - c;
        const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        const pr = (pa <= pb && pa <= pc) ? a : (pb <= pc ? b : c);
        cur[i] = (line[i] + pr) & 0xff;
      }
    } else {
      throw new Error('png: 未知 scanline filter ' + filter + '（行 ' + y + '）');
    }
    for (let x = 0; x < width; x++) {
      const s = x * ch, d = (y * width + x) * 4;
      if (colorType === 6) {
        out[d] = cur[s]; out[d + 1] = cur[s + 1]; out[d + 2] = cur[s + 2]; out[d + 3] = cur[s + 3];
      } else if (colorType === 2) {
        out[d] = cur[s]; out[d + 1] = cur[s + 1]; out[d + 2] = cur[s + 2]; out[d + 3] = 255;
      } else if (colorType === 0) {
        out[d] = out[d + 1] = out[d + 2] = cur[s]; out[d + 3] = 255;
      } else { // 3 = palette
        const p = cur[s] * 3;
        out[d] = palette[p]; out[d + 1] = palette[p + 1]; out[d + 2] = palette[p + 2]; out[d + 3] = 255;
      }
    }
    const t = prev; prev = cur; cur = t;
  }
  return { width: width, height: height, channels: 4, data: out };
}

// 编码（color type 6 / filter 0）。简单但合法，任何解码器都吃得下。
function encode(width, height, rgba) {
  if (rgba.length !== width * height * 4) throw new Error('png: 编码尺寸与数据不符');
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;    // bit depth
  ihdr[9] = 6;    // color type RGBA
  ihdr[10] = 0;   // compression
  ihdr[11] = 0;   // filter
  ihdr[12] = 0;   // interlace
  const stride = width * 4;
  const raw = Buffer.alloc(height * (stride + 1));
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0;
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  return Buffer.concat([SIG, chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

// 整数倍降采样（box filter，取邻域均值）。factor=2 → 宽高各减半。
function downscale(img, factor) {
  if (factor <= 1) return img;
  const w = Math.floor(img.width / factor), h = Math.floor(img.height / factor);
  const out = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const acc = [0, 0, 0, 0];
      for (let dy = 0; dy < factor; dy++) {
        for (let dx = 0; dx < factor; dx++) {
          const i = ((y * factor + dy) * img.width + (x * factor + dx)) * 4;
          acc[0] += img.data[i]; acc[1] += img.data[i + 1];
          acc[2] += img.data[i + 2]; acc[3] += img.data[i + 3];
        }
      }
      const n = factor * factor, d = (y * w + x) * 4;
      out[d] = Math.round(acc[0] / n); out[d + 1] = Math.round(acc[1] / n);
      out[d + 2] = Math.round(acc[2] / n); out[d + 3] = Math.round(acc[3] / n);
    }
  }
  return { width: w, height: h, channels: 4, data: out };
}

// 逐像素比对。阈值按「每通道差 > tolerance 才算不同像素」判，
// 抗锯齿的 1–2 级抖动不会把整块判成回归。
function diff(a, b, tolerance) {
  const tol = tolerance === undefined ? 0 : tolerance;
  if (a.width !== b.width || a.height !== b.height) {
    return { sizeMismatch: true, a: { w: a.width, h: a.height }, b: { w: b.width, h: b.height }, diffPixels: -1, totalPixels: a.width * a.height, maxDelta: -1 };
  }
  let diffPixels = 0, maxDelta = 0;
  const mask = Buffer.alloc(a.width * a.height * 4);
  for (let i = 0; i < a.data.length; i += 4) {
    const dr = Math.abs(a.data[i] - b.data[i]);
    const dg = Math.abs(a.data[i + 1] - b.data[i + 1]);
    const db = Math.abs(a.data[i + 2] - b.data[i + 2]);
    const da = Math.abs(a.data[i + 3] - b.data[i + 3]);
    const m = Math.max(dr, dg, db, da);
    if (m > maxDelta) maxDelta = m;
    if (m > tol) {
      diffPixels++;
      const p = i / 4;
      mask[p * 4] = 255; mask[p * 4 + 1] = 0; mask[p * 4 + 2] = 255; mask[p * 4 + 3] = 255;
    } else {
      const p = i / 4;
      mask[p * 4] = a.data[i]; mask[p * 4 + 1] = a.data[i + 1];
      mask[p * 4 + 2] = a.data[i + 2]; mask[p * 4 + 3] = 255;
    }
  }
  return {
    sizeMismatch: false,
    diffPixels: diffPixels,
    totalPixels: a.width * a.height,
    maxDelta: maxDelta,
    mask: mask,
  };
}

module.exports = { decode: decode, encode: encode, downscale: downscale, diff: diff };
