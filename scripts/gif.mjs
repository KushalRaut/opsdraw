/**
 * A small GIF encoder for scripts/record-demo.mjs, with no dependencies: PNG frames in, an
 * animated GIF out. Playwright's bundled ffmpeg can decode the videos it records into PNG frames
 * but has no GIF muxer, so the palette and the LZW encoding happen here.
 *
 * Two passes: feed `sample()` the frames (or a subset) to build one global 255-color palette by
 * median cut, then `addFrame()` every frame in order. Frames are stored as the rectangle that
 * changed since the previous frame, with unchanged pixels transparent, which keeps a screen
 * recording of a mostly static UI small.
 */
/* global Buffer */
import { inflateSync } from 'node:zlib';

/** Decodes an 8-bit, non-interlaced PNG (what ffmpeg writes) to packed RGB bytes. */
export function decodePng(buf) {
  if (buf.readUInt32BE(0) !== 0x89504e47 || buf.readUInt32BE(4) !== 0x0d0a1a0a) {
    throw new Error('Not a PNG file');
  }
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  const idat = [];
  for (let pos = 8; pos + 8 <= buf.length;) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString('latin1', pos + 4, pos + 8);
    const data = buf.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      interlace = data[12];
    } else if (type === 'IDAT') {
      idat.push(data);
    } else if (type === 'IEND') {
      break;
    }
    pos += 12 + len;
  }
  const channels = { 0: 1, 2: 3, 4: 2, 6: 4 }[colorType];
  if (bitDepth !== 8 || interlace !== 0 || !channels) {
    throw new Error(
      `Unsupported PNG: ${bitDepth}-bit, color type ${colorType}, interlace ${interlace}`,
    );
  }
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const rgb = new Uint8Array(width * height * 3);
  let prev = new Uint8Array(stride);
  let cur = new Uint8Array(stride);
  let p = 0;
  for (let y = 0; y < height; y++) {
    const filter = raw[p++];
    for (let i = 0; i < stride; i++) {
      const x = raw[p + i];
      const a = i >= channels ? cur[i - channels] : 0;
      const b = prev[i];
      const c = i >= channels ? prev[i - channels] : 0;
      let v;
      switch (filter) {
        case 0:
          v = x;
          break;
        case 1:
          v = x + a;
          break;
        case 2:
          v = x + b;
          break;
        case 3:
          v = x + ((a + b) >> 1);
          break;
        case 4: {
          const pa = Math.abs(b - c);
          const pb = Math.abs(a - c);
          const pc = Math.abs(a + b - 2 * c);
          v = x + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c);
          break;
        }
        default:
          throw new Error(`Bad PNG filter type ${filter}`);
      }
      cur[i] = v & 255;
    }
    p += stride;
    let o = y * width * 3;
    for (let x = 0; x < width; x++) {
      const s = x * channels;
      if (channels >= 3) {
        rgb[o++] = cur[s];
        rgb[o++] = cur[s + 1];
        rgb[o++] = cur[s + 2];
      } else {
        rgb[o++] = cur[s];
        rgb[o++] = cur[s];
        rgb[o++] = cur[s];
      }
    }
    [prev, cur] = [cur, prev];
  }
  return { width, height, rgb };
}

/** Colors are binned to 6 bits per channel before the median cut; `bin()` is the bin of a pixel. */
const BITS = 6;
const bin = (r, g, b) =>
  ((r >> (8 - BITS)) << (2 * BITS)) | ((g >> (8 - BITS)) << BITS) | (b >> (8 - BITS));
const BINS = 1 << (3 * BITS);

/** GIF LZW, as in the classic encoders (omggif's ordering of the code-size bumps). */
function lzw(indices, minCodeSize = 8) {
  const clear = 1 << minCodeSize;
  const eoi = clear + 1;
  const out = [];
  let acc = 0;
  let bits = 0;
  let codeSize = minCodeSize + 1;
  const emit = (code) => {
    acc |= code << bits;
    bits += codeSize;
    while (bits >= 8) {
      out.push(acc & 255);
      acc >>>= 8;
      bits -= 8;
    }
  };
  let table = new Map();
  let next = eoi + 1;
  emit(clear);
  let prefix = indices[0];
  for (let i = 1; i < indices.length; i++) {
    const k = indices[i];
    const key = (prefix << 8) | k;
    const code = table.get(key);
    if (code !== undefined) {
      prefix = code;
      continue;
    }
    emit(prefix);
    if (next === 4096) {
      emit(clear);
      table = new Map();
      next = eoi + 1;
      codeSize = minCodeSize + 1;
    } else {
      if (next >= 1 << codeSize) codeSize++;
      table.set(key, next++);
    }
    prefix = k;
  }
  emit(prefix);
  emit(eoi);
  if (bits > 0) out.push(acc & 255);
  // Data sub-blocks of at most 255 bytes, then a block terminator.
  const blocks = [];
  for (let i = 0; i < out.length; i += 255) {
    const chunk = out.slice(i, i + 255);
    blocks.push(chunk.length, ...chunk);
  }
  blocks.push(0);
  return Uint8Array.from(blocks);
}

const u16 = (v) => [v & 255, (v >> 8) & 255];

export class GifBuilder {
  /**
   * @param {{ width: number, height: number, colors?: number, tolerance?: number }} options
   *   `colors` is the palette size without the transparent entry (default 255, the most a GIF
   *   can hold). A pixel whose new color is within `tolerance` (per channel, roughly) of the
   *   color already on screen counts as unchanged: video compression noise would otherwise
   *   make most of every frame "change".
   */
  constructor({ width, height, colors = 255, tolerance = 0 }) {
    this.width = width;
    this.height = height;
    this.colors = Math.min(255, Math.max(2, colors));
    this.tolerance = tolerance;
    this.counts = new Uint32Array(BINS);
    this.sums = new Float64Array(BINS * 3);
    this.lookup = null;
    this.assigned = null;
    this.palette = null;
    this.frames = [];
    this.previous = null;
  }

  /** Pass 1: counts the colors of a frame (RGB bytes). */
  sample(rgb) {
    const { counts, sums } = this;
    for (let i = 0; i < rgb.length; i += 3) {
      const b = bin(rgb[i], rgb[i + 1], rgb[i + 2]);
      counts[b]++;
      sums[b * 3] += rgb[i];
      sums[b * 3 + 1] += rgb[i + 1];
      sums[b * 3 + 2] += rgb[i + 2];
    }
  }

  /** Builds the global palette from the samples by median cut; called once before pass 2. */
  finishPalette() {
    const { counts, sums } = this;
    const used = [];
    for (let b = 0; b < BINS; b++) if (counts[b]) used.push(b);
    const coord = (b, axis) => (b >> ((2 - axis) * BITS)) & ((1 << BITS) - 1);
    const weight = (box) => box.reduce((s, b) => s + counts[b], 0);
    const range = (box, axis) => {
      let lo = Infinity;
      let hi = -Infinity;
      for (const b of box) {
        const c = coord(b, axis);
        if (c < lo) lo = c;
        if (c > hi) hi = c;
      }
      return hi - lo;
    };
    let boxes = [used];
    while (boxes.length < this.colors) {
      // Split the heaviest box that still spans more than one bin, on its widest axis, at the
      // weighted median.
      let pick = -1;
      let best = -1;
      boxes.forEach((box, i) => {
        if (box.length < 2) return;
        const w = weight(box);
        if (w > best) {
          best = w;
          pick = i;
        }
      });
      if (pick < 0) break;
      const box = boxes[pick];
      const axis = [0, 1, 2].reduce((a, ax) => (range(box, ax) > range(box, a) ? ax : a), 0);
      box.sort((x, y) => coord(x, axis) - coord(y, axis));
      const half = weight(box) / 2;
      let acc = 0;
      let cut = 0;
      while (cut < box.length - 1 && acc + counts[box[cut]] < half) acc += counts[box[cut++]];
      if (cut === 0) cut = 1;
      boxes.splice(pick, 1, box.slice(0, cut), box.slice(cut));
    }
    const palette = new Uint8Array(256 * 3);
    const lookup = new Uint8Array(BINS);
    const assigned = new Uint8Array(BINS);
    boxes.forEach((box, index) => {
      let n = 0;
      const sum = [0, 0, 0];
      for (const b of box) {
        n += counts[b];
        for (let c = 0; c < 3; c++) sum[c] += sums[b * 3 + c];
        lookup[b] = index;
        assigned[b] = 1;
      }
      for (let c = 0; c < 3; c++) palette[index * 3 + c] = Math.round(sum[c] / n);
    });
    // Bins no sample fell into (possible when later frames differ) take the nearest palette color.
    const nearest = (b) => {
      const r = (coord(b, 0) << (8 - BITS)) + (1 << (7 - BITS));
      const g = (coord(b, 1) << (8 - BITS)) + (1 << (7 - BITS));
      const bl = (coord(b, 2) << (8 - BITS)) + (1 << (7 - BITS));
      let bestI = 0;
      let bestD = Infinity;
      for (let i = 0; i < boxes.length; i++) {
        const d =
          (palette[i * 3] - r) ** 2 +
          (palette[i * 3 + 1] - g) ** 2 +
          (palette[i * 3 + 2] - bl) ** 2;
        if (d < bestD) {
          bestD = d;
          bestI = i;
        }
      }
      return bestI;
    };
    // near[a * 256 + b]: palette entries a and b are too close to tell apart.
    const near = new Uint8Array(256 * 256);
    const limit = 3 * this.tolerance ** 2;
    for (let a = 0; a < boxes.length; a++) {
      for (let b = 0; b < boxes.length; b++) {
        let d = 0;
        for (let c = 0; c < 3; c++) d += (palette[a * 3 + c] - palette[b * 3 + c]) ** 2;
        near[a * 256 + b] = d <= limit ? 1 : 0;
      }
    }
    this.near = near;
    this.nearest = nearest;
    this.palette = palette;
    this.lookup = lookup;
    this.assigned = assigned;
    this.transparent = boxes.length; // the first unused entry (at most 255)
    this.counts = null;
    this.sums = null;
  }

  /** Pass 2: adds a frame (RGB bytes) shown for `delay` hundredths of a second. */
  addFrame(rgb, delay) {
    if (!this.palette) throw new Error('finishPalette() comes before addFrame()');
    const { width, height, lookup, assigned, transparent, near } = this;
    const n = width * height;
    const indices = new Uint8Array(n);
    for (let i = 0, p = 0; i < n; i++, p += 3) {
      const b = bin(rgb[p], rgb[p + 1], rgb[p + 2]);
      if (!assigned[b]) {
        lookup[b] = this.nearest(b);
        assigned[b] = 1;
      }
      indices[i] = lookup[b];
    }
    const prev = this.previous;
    if (!prev) {
      this.previous = indices;
      this.frames.push({
        left: 0,
        top: 0,
        w: width,
        h: height,
        delay,
        transparent: -1,
        data: lzw(indices),
      });
      return;
    }
    // The rectangle of pixels that changed, compared with what is on screen (so near-misses
    // can't drift). Nothing changed means the previous frame just stays longer.
    const shown = prev.slice();
    let x0 = width;
    let y0 = height;
    let x1 = -1;
    let y1 = -1;
    for (let y = 0, i = 0; y < height; y++) {
      for (let x = 0; x < width; x++, i++) {
        if (indices[i] === prev[i] || near[indices[i] * 256 + prev[i]]) continue;
        shown[i] = indices[i];
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
    this.previous = shown;
    if (x1 < 0) {
      this.frames[this.frames.length - 1].delay += delay;
      return;
    }
    const w = x1 - x0 + 1;
    const h = y1 - y0 + 1;
    const sub = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = (y0 + y) * width + x0 + x;
        sub[y * w + x] = shown[i] === prev[i] ? transparent : shown[i];
      }
    }
    this.frames.push({ left: x0, top: y0, w, h, delay, transparent, data: lzw(sub) });
  }

  /** The finished GIF (looping forever). */
  finish() {
    const { width, height, palette, frames } = this;
    const parts = [];
    parts.push(Buffer.from('GIF89a', 'latin1'));
    // Logical screen: global color table of 256 entries, 8 bits of color resolution.
    parts.push(Buffer.from([...u16(width), ...u16(height), 0xf7, 0, 0]));
    parts.push(Buffer.from(palette));
    // Netscape looping extension: repeat forever.
    parts.push(
      Buffer.from([0x21, 0xff, 0x0b, ...Buffer.from('NETSCAPE2.0', 'latin1'), 3, 1, 0, 0, 0]),
    );
    for (const f of frames) {
      const hasTransparency = f.transparent >= 0;
      // Graphic control: disposal "do not dispose" so a frame paints over the previous one.
      parts.push(
        Buffer.from([
          0x21,
          0xf9,
          4,
          (1 << 2) | (hasTransparency ? 1 : 0),
          ...u16(Math.min(65535, Math.max(1, f.delay))),
          hasTransparency ? f.transparent : 0,
          0,
        ]),
      );
      parts.push(Buffer.from([0x2c, ...u16(f.left), ...u16(f.top), ...u16(f.w), ...u16(f.h), 0]));
      parts.push(Buffer.from([8]));
      parts.push(Buffer.from(f.data));
    }
    parts.push(Buffer.from([0x3b]));
    return Buffer.concat(parts);
  }
}
