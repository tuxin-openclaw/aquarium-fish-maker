#!/usr/bin/env node
/**
 * aquarium-fish-maker CLI (Node >= 22 + sharp)
 *
 * Deterministic image cutout, anchor normalization, 8x9 Codex/Tuxin Aquarium
 * spritesheet packing, validation, and QA contact-sheet rendering.
 *
 * Subcommands:
 *   single         Process 1 custom fish image -> trimmed transparent fish.webp
 *   pack           Pack row strips / frame lists -> 1536x1872 spritesheet.webp + pet.json + contact-sheet.png
 *   validate       Validate an existing 8x9 or 8x11 spritesheet against Tuxin Aquarium & Codex specs
 *   contact-sheet  Render a labeled visual QA grid over dark checkerboard for any spritesheet
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, dirname, extname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const CELL_W = 192;
const CELL_H = 208;
const ATLAS_COLS = 8;
const V1_ROWS = 9;
const V1_W = ATLAS_COLS * CELL_W; // 1536
const V1_H = V1_ROWS * CELL_H;    // 1872

const ROW_SPECS = [
  { row: 0, key: 'idle', label: 'IDLE', frames: 6 },
  { row: 1, key: 'runRight', label: 'RUN-R', frames: 8 },
  { row: 2, key: 'runLeft', label: 'RUN-L', frames: 8 },
  { row: 3, key: 'wave', label: 'WAVE', frames: 4 },
  { row: 4, key: 'eat', label: 'EAT/JUMP', frames: 5 },
  { row: 5, key: 'failed', label: 'FAILED', frames: 8 },
  { row: 6, key: 'sleep', label: 'SLEEP/WAIT', frames: 6 },
  { row: 7, key: 'running', label: 'RUNNING', frames: 6 },
  { row: 8, key: 'review', label: 'REVIEW', frames: 6 },
];

async function loadSharp() {
  const candidates = [
    () => import('sharp'),
    () => {
      const here = dirname(fileURLToPath(import.meta.url));
      const repoApiPkg = resolve(here, '../../../apps/api/package.json');
      if (existsSync(repoApiPkg)) {
        const req = createRequire(repoApiPkg);
        return import(pathToFileURL(req.resolve('sharp')).href);
      }
      throw new Error('not in monorepo');
    },
    () => {
      const cwdApiPkg = resolve(process.cwd(), 'apps/api/package.json');
      if (existsSync(cwdApiPkg)) {
        const req = createRequire(cwdApiPkg);
        return import(pathToFileURL(req.resolve('sharp')).href);
      }
      throw new Error('not in cwd monorepo');
    },
  ];
  for (const loader of candidates) {
    try {
      const mod = await loader();
      return mod.default ?? mod;
    } catch {
      // try next resolution path
    }
  }
  console.error('Error: Could not resolve "sharp". Install it via `npm i sharp` or run from a workspace with sharp installed.');
  process.exit(1);
}

function parseArgs(argv) {
  const [command, ...rest] = argv;
  const flags = {};
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i];
    if (!arg.startsWith('--')) continue;
    const key = arg.slice(2);
    const next = rest[i + 1];
    if (!next || next.startsWith('--')) {
      flags[key] = true;
    } else {
      flags[key] = next;
      i++;
    }
  }
  return { command, flags };
}

function printHelp() {
  console.log(`aquarium-fish-maker CLI

Usage:
  node pack-fish.mjs single --input <img.png> --out <dir> [--name <昵称>] [--cutout] [--tolerance 42]
  node pack-fish.mjs pack --out <dir> --name <昵称> [--id <slug>] [--description <desc>] [--cutout] [--tolerance 42]
                          [--config <manifest.json>]
                          [--idle <strip>] [--run-right <strip>] [--run-left <strip>]
                          [--wave <strip>] [--eat <strip>] [--sleep <strip>]
                          [--failed <strip>] [--running <strip>] [--review <strip>]
  node pack-fish.mjs validate --input <spritesheet.webp>
  node pack-fish.mjs contact-sheet --input <spritesheet.webp> --out <contact-sheet.png>`);
}

function truncateName(raw, maxCodeUnits = 16) {
  const input = String(raw || '').trim();
  if (!input) return '我的小鱼';
  if (input.length <= maxCodeUnits) return input;
  const seg = new Intl.Segmenter('zh-CN', { granularity: 'grapheme' });
  let out = '';
  for (const { segment } of seg.segment(input)) {
    if (out.length + segment.length > maxCodeUnits) break;
    out += segment;
  }
  return out.trim() || '我的小鱼';
}

/**
 * Border flood-fill removal for solid or 2-tone checkerboard backgrounds.
 * Preserves interior white eyes/highlights enclosed by dark outlines.
 */
function removeBorderBackground(rgba, width, height, tolerance = 42) {
  const total = width * height;
  const border = [];
  for (let x = 0; x < width; x++) {
    border.push(x);
    if (height > 1) border.push((height - 1) * width + x);
  }
  for (let y = 1; y < height - 1; y++) {
    border.push(y * width);
    if (width > 1) border.push(y * width + (width - 1));
  }

  let transparentBorder = 0;
  const buckets = new Map();
  for (const idx of border) {
    const p = idx * 4;
    if (rgba[p + 3] < 20) {
      transparentBorder++;
      continue;
    }
    const r = rgba[p];
    const g = rgba[p + 1];
    const b = rgba[p + 2];
    const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
    const cur = buckets.get(key);
    if (cur) {
      cur.count++;
      cur.r += r;
      cur.g += g;
      cur.b += b;
    } else {
      buckets.set(key, { count: 1, r, g, b });
    }
  }
  if (transparentBorder / border.length >= 0.65) return { changed: false, removedRatio: 0 };

  const opaqueBorder = border.length - transparentBorder;
  const sorted = [...buckets.values()].sort((a, b) => b.count - a.count);
  const seeds = [];
  if (sorted[0] && sorted[0].count / opaqueBorder >= 0.18) {
    seeds.push([sorted[0].r / sorted[0].count, sorted[0].g / sorted[0].count, sorted[0].b / sorted[0].count]);
  }
  if (sorted[1] && sorted[1].count / opaqueBorder >= 0.16) {
    seeds.push([sorted[1].r / sorted[1].count, sorted[1].g / sorted[1].count, sorted[1].b / sorted[1].count]);
  }
  if (!seeds.length) return { changed: false, removedRatio: 0 };

  const tolSq = tolerance * tolerance;
  const featherTolSq = (tolerance * 1.48) ** 2;
  const minDistSq = (r, g, b) => {
    let best = Infinity;
    for (const [sr, sg, sb] of seeds) {
      const d = (r - sr) ** 2 + (g - sg) ** 2 + (b - sb) ** 2;
      if (d < best) best = d;
    }
    return best;
  };

  const removed = new Uint8Array(total);
  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;
  const push = (idx) => {
    if (removed[idx]) return;
    const p = idx * 4;
    if (rgba[p + 3] < 20 || minDistSq(rgba[p], rgba[p + 1], rgba[p + 2]) <= tolSq) {
      removed[idx] = 1;
      queue[tail++] = idx;
    }
  };

  for (const idx of border) push(idx);
  while (head < tail) {
    const idx = queue[head++];
    const x = idx % width;
    const y = (idx - x) / width;
    if (x > 0) push(idx - 1);
    if (x + 1 < width) push(idx + 1);
    if (y > 0) push(idx - width);
    if (y + 1 < height) push(idx + width);
  }

  const removedRatio = tail / total;
  if (removedRatio < 0.01 || removedRatio > 0.96) return { changed: false, removedRatio };

  for (let i = 0; i < tail; i++) rgba[queue[i] * 4 + 3] = 0;
  for (let y = 0; y < height; y++) {
    const rowOff = y * width;
    for (let x = 0; x < width; x++) {
      const idx = rowOff + x;
      if (removed[idx]) continue;
      const touches =
        (x > 0 && removed[idx - 1]) ||
        (x + 1 < width && removed[idx + 1]) ||
        (y > 0 && removed[idx - width]) ||
        (y + 1 < height && removed[idx + width]);
      if (!touches) continue;
      const p = idx * 4;
      const a = rgba[p + 3];
      if (a < 20) continue;
      const dSq = minDistSq(rgba[p], rgba[p + 1], rgba[p + 2]);
      if (dSq <= featherTolSq) {
        const t = Math.max(0, Math.min(1, (Math.sqrt(dSq) - tolerance * 0.72) / Math.max(1, tolerance * 0.76)));
        rgba[p + 3] = Math.round(a * t * 0.85);
      }
    }
  }
  return { changed: true, removedRatio };
}

function findAlphaBounds(rgba, width, height, alphaThreshold = 20) {
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (rgba[(y * width + x) * 4 + 3] > alphaThreshold) {
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < minX || maxY < minY) return null;
  return { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 };
}

async function loadRgbaBuffer(sharp, inputPath, { cutout = false, tolerance = 42 } = {}) {
  const { data, info } = await sharp(inputPath)
    .rotate()
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const rgba = new Uint8ClampedArray(data.buffer, data.byteOffset, data.byteLength);
  let cutoutResult = { changed: false, removedRatio: 0 };
  if (cutout) {
    cutoutResult = removeBorderBackground(rgba, info.width, info.height, tolerance);
  }
  return { rgba, width: info.width, height: info.height, cutoutResult };
}

async function runSingle(sharp, flags) {
  const input = flags.input;
  const outDir = flags.out || './fish-out';
  if (!input) {
    console.error('Missing --input <path>');
    process.exit(1);
  }
  const cutout = Boolean(flags.cutout);
  const tolerance = Number(flags.tolerance ?? 42);
  const name = truncateName(flags.name || basename(input, extname(input)));

  mkdirSync(outDir, { recursive: true });
  const { rgba, width, height, cutoutResult } = await loadRgbaBuffer(sharp, input, { cutout, tolerance });
  const bounds = findAlphaBounds(rgba, width, height);
  if (!bounds) {
    console.error('Error: Image is completely transparent after processing.');
    process.exit(1);
  }

  // Keep a small transparent breathing pad (4% of max dim, at least 2px)
  const pad = Math.max(2, Math.round(Math.max(bounds.w, bounds.h) * 0.04));
  let img = sharp(Buffer.from(rgba), { raw: { width, height, channels: 4 } })
    .extract({ left: bounds.x, top: bounds.y, width: bounds.w, height: bounds.h })
    .extend({
      top: pad,
      bottom: pad,
      left: pad,
      right: pad,
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    });

  const outW = bounds.w + pad * 2;
  const outH = bounds.h + pad * 2;
  const isSmallPixel = outW <= 192 && outH <= 192;
  if (Math.max(outW, outH) > 1024) {
    img = img.resize(1024, 1024, { fit: 'inside', withoutEnlargement: true });
  }
  const outPath = resolve(outDir, 'fish.webp');
  await img.webp(isSmallPixel ? { lossless: true } : { quality: 92 }).toFile(outPath);

  console.log(JSON.stringify({
    mode: 'single',
    name,
    output: outPath,
    sourceSize: [width, height],
    trimmedSize: [outW, outH],
    lossless: isSmallPixel,
    cutoutApplied: cutoutResult.changed,
    removedRatio: Number(cutoutResult.removedRatio.toFixed(3)),
  }, null, 2));
}

async function extractFramesFromSource(sharp, source, expectedCount, { cutout, tolerance }) {
  if (Array.isArray(source)) {
    const frames = [];
    for (const file of source.slice(0, expectedCount)) {
      const { rgba, width, height } = await loadRgbaBuffer(sharp, file, { cutout, tolerance });
      frames.push({ rgba, width, height });
    }
    return frames;
  }

  // Horizontal strip image divided evenly into expectedCount cells
  const { rgba, width, height } = await loadRgbaBuffer(sharp, source, { cutout, tolerance });
  const cellW = width / expectedCount;
  const frames = [];
  for (let i = 0; i < expectedCount; i++) {
    const x0 = Math.round(i * cellW);
    const x1 = Math.round((i + 1) * cellW);
    const fw = Math.max(1, x1 - x0);
    const cellBuf = new Uint8ClampedArray(fw * height * 4);
    for (let y = 0; y < height; y++) {
      const srcOff = (y * width + x0) * 4;
      cellBuf.set(rgba.subarray(srcOff, srcOff + fw * 4), y * fw * 4);
    }
    frames.push({ rgba: cellBuf, width: fw, height });
  }
  return frames;
}

async function normalizeFrameToCell(sharp, frame, { flipX = false } = {}) {
  const bounds = findAlphaBounds(frame.rgba, frame.width, frame.height);
  if (!bounds) return null;

  const targetMaxW = Math.round(CELL_W * 0.78);
  const targetMaxH = Math.round(CELL_H * 0.76);
  const isPixel = Math.max(bounds.w, bounds.h) <= 96;

  let pipe = sharp(Buffer.from(frame.rgba), {
    raw: { width: frame.width, height: frame.height, channels: 4 },
  }).extract({ left: bounds.x, top: bounds.y, width: bounds.w, height: bounds.h });

  if (flipX) pipe = pipe.flop();

  const resized = await pipe
    .resize(targetMaxW, targetMaxH, {
      fit: 'inside',
      kernel: isPixel ? sharp.kernel.nearest : sharp.kernel.lanczos3,
    })
    .png()
    .toBuffer({ resolveWithObject: true });

  const rw = resized.info.width;
  const rh = resized.info.height;
  // Center horizontally, anchor near bottom-center (12% bottom margin) for steady motion
  const left = Math.round((CELL_W - rw) / 2);
  const top = Math.max(6, Math.round(CELL_H * 0.88 - rh));
  return { buffer: resized.data, left, top };
}

async function renderContactSheet(sharp, atlasPath, outPath) {
  const meta = await sharp(atlasPath).metadata();
  const w = meta.width || V1_W;
  const h = meta.height || V1_H;
  const rows = Math.abs(w / h - V1_W / (11 * CELL_H)) < 0.03 ? 11 : 9;
  const cw = w / ATLAS_COLS;
  const ch = h / rows;

  const labelColW = 160;
  const outW = labelColW + w;
  const outH = h;
  let gridSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="${outW}" height="${outH}">
    <defs>
      <pattern id="chk" width="24" height="24" patternUnits="userSpaceOnUse">
        <rect width="24" height="24" fill="#14182e"/>
        <rect width="12" height="12" fill="#1e2445"/>
        <rect x="12" y="12" width="12" height="12" fill="#1e2445"/>
      </pattern>
    </defs>
    <rect width="${outW}" height="${outH}" fill="#0b0e1d"/>
    <rect x="${labelColW}" y="0" width="${w}" height="${h}" fill="url(#chk)"/>`;

  for (let r = 0; r < rows; r++) {
    const y = Math.round(r * ch);
    const spec = ROW_SPECS[r] || { label: `ROW-${r}`, frames: 8 };
    gridSvg += `<line x1="0" y1="${y}" x2="${outW}" y2="${y}" stroke="#4f46e5" stroke-opacity="0.5" stroke-width="1"/>`;
    gridSvg += `<text x="14" y="${y + Math.round(ch * 0.52)}" font-family="monospace" font-size="18" font-weight="bold" fill="#e0e7ff">R${r} ${spec.label}</text>`;
    gridSvg += `<text x="14" y="${y + Math.round(ch * 0.68)}" font-family="monospace" font-size="13" fill="#94a3b8">${spec.frames} frames</text>`;
  }
  for (let c = 0; c <= ATLAS_COLS; c++) {
    const x = labelColW + Math.round(c * cw);
    gridSvg += `<line x1="${x}" y1="0" x2="${x}" y2="${outH}" stroke="#818cf8" stroke-opacity="0.35" stroke-width="1"/>`;
  }
  gridSvg += `</svg>`;

  await sharp(Buffer.from(gridSvg))
    .composite([{ input: atlasPath, left: labelColW, top: 0 }])
    .png()
    .toFile(outPath);
}

async function runValidate(sharp, inputPath) {
  const { data, info } = await sharp(inputPath).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const w = info.width;
  const h = info.height;
  const ratio = w / Math.max(1, h);
  const v1Ratio = V1_W / V1_H;
  const v2Ratio = V1_W / (11 * CELL_H);

  const errors = [];
  let version = null;
  let rows = 9;
  if (Math.abs(ratio - v1Ratio) < 0.025) {
    version = 1;
    rows = 9;
  } else if (Math.abs(ratio - v2Ratio) < 0.025) {
    version = 2;
    rows = 11;
  } else {
    errors.push(`Aspect ratio ${ratio.toFixed(4)} does not match Codex v1 (${v1Ratio.toFixed(4)}) or v2 (${v2Ratio.toFixed(4)})`);
  }

  let transparent = 0;
  for (let i = 0; i < w * h; i++) {
    if (data[i * 4 + 3] <= 24) transparent++;
  }
  const transparentRatio = transparent / Math.max(1, w * h);
  if (transparentRatio < 0.2) {
    errors.push(`Transparent pixel ratio too low (${(transparentRatio * 100).toFixed(1)}% < 20%) — image may not have a transparent background`);
  }

  const cw = w / ATLAS_COLS;
  const ch = h / rows;
  const cellOpaqueCount = (col, row) => {
    const x0 = Math.floor(col * cw) + 2;
    const x1 = Math.max(x0 + 1, Math.floor((col + 1) * cw) - 2);
    const y0 = Math.floor(row * ch) + 2;
    const y1 = Math.max(y0 + 1, Math.floor((row + 1) * ch) - 2);
    let count = 0;
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        if (data[(y * w + x) * 4 + 3] > 28) count++;
      }
    }
    return count;
  };

  for (const r of [0, 1, 2, 3, 4]) {
    if (cellOpaqueCount(0, r) < 10) {
      errors.push(`Row ${r} column 0 appears empty`);
    }
  }
  for (const [c, r] of [[7, 0], [6, 3], [7, 3], [7, 4]]) {
    if (cellOpaqueCount(c, r) > 10) {
      errors.push(`Trailing empty slot (col ${c}, row ${r}) contains unexpected pixels`);
    }
  }

  let gutterTotal = 0;
  let gutterTransparent = 0;
  for (let r = 1; r < rows; r++) {
    const y = Math.min(h - 1, Math.round(r * ch));
    for (let x = 0; x < w; x++) {
      gutterTotal++;
      if (data[(y * w + x) * 4 + 3] <= 28) gutterTransparent++;
    }
  }
  const gutterRatio = gutterTransparent / Math.max(1, gutterTotal);
  if (gutterRatio < 0.72) {
    errors.push(`Row gutter transparency too low (${(gutterRatio * 100).toFixed(1)}% < 72%) — rows may be bleeding across cell borders`);
  }

  const report = {
    valid: errors.length === 0,
    version,
    dimensions: [w, h],
    grid: version ? `${ATLAS_COLS}x${rows}` : null,
    transparentRatio: Number(transparentRatio.toFixed(3)),
    gutterTransparency: Number(gutterRatio.toFixed(3)),
    errors,
  };
  console.log(JSON.stringify(report, null, 2));
  if (!report.valid) process.exit(2);
}

async function runPack(sharp, flags) {
  const outDir = flags.out || './pet-out';
  const cutout = Boolean(flags.cutout);
  const tolerance = Number(flags.tolerance ?? 42);
  let cfg = {};
  if (flags.config) {
    cfg = JSON.parse(readFileSync(flags.config, 'utf8'));
  }

  const id = String(flags.id || cfg.id || 'custom-fish')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'custom-fish';
  const displayName = truncateName(flags.name || cfg.displayName || cfg.name || id);
  const description = String(flags.description || cfg.description || `Custom animated fish: ${displayName}`);

  const rowInputs = {
    idle: flags.idle || cfg.rows?.idle,
    runRight: flags['run-right'] || cfg.rows?.runRight || cfg.rows?.['run-right'],
    runLeft: flags['run-left'] || cfg.rows?.runLeft || cfg.rows?.['run-left'],
    wave: flags.wave || cfg.rows?.wave,
    eat: flags.eat || cfg.rows?.eat || cfg.rows?.jump,
    failed: flags.failed || cfg.rows?.failed,
    sleep: flags.sleep || cfg.rows?.sleep || cfg.rows?.waiting,
    running: flags.running || cfg.rows?.running,
    review: flags.review || cfg.rows?.review,
  };

  if (!rowInputs.idle) {
    console.error('Error: At least --idle (or config.rows.idle) is required.');
    process.exit(1);
  }

  mkdirSync(outDir, { recursive: true });
  const extracted = {};
  for (const spec of ROW_SPECS) {
    const src = rowInputs[spec.key];
    if (src) {
      extracted[spec.key] = await extractFramesFromSource(sharp, src, spec.frames, { cutout, tolerance });
    }
  }

  // Smart fallbacks so Tuxin Aquarium users only need to generate 4-5 core rows:
  // - runLeft auto-mirrors runRight (just like Codex hatch-pet)
  // - missing optional rows fall back to idle/runRight
  const composites = [];
  for (const spec of ROW_SPECS) {
    let frames = extracted[spec.key];
    let flipX = false;
    if (!frames) {
      if (spec.key === 'runLeft' && extracted.runRight) {
        frames = extracted.runRight;
        flipX = true;
      } else if (spec.key === 'runRight' && extracted.runLeft) {
        frames = extracted.runLeft;
        flipX = true;
      } else if (spec.key === 'running' && (extracted.runRight || extracted.idle)) {
        frames = extracted.runRight || extracted.idle;
      } else {
        frames = extracted.idle;
      }
    }

    const activeCount = spec.frames;
    for (let c = 0; c < activeCount; c++) {
      const frame = frames[c % frames.length];
      const cell = await normalizeFrameToCell(sharp, frame, { flipX });
      if (!cell) continue;
      composites.push({
        input: cell.buffer,
        left: c * CELL_W + cell.left,
        top: spec.row * CELL_H + cell.top,
      });
    }
  }

  const atlasPath = resolve(outDir, 'spritesheet.webp');
  await sharp({
    create: { width: V1_W, height: V1_H, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
  })
    .composite(composites)
    .webp({ quality: 92 })
    .toFile(atlasPath);

  const petJson = {
    id,
    displayName,
    description,
    spriteVersionNumber: 1,
    spritesheetPath: 'spritesheet.webp',
  };
  const petJsonPath = resolve(outDir, 'pet.json');
  writeFileSync(petJsonPath, JSON.stringify(petJson, null, 2) + '\n');

  const contactPath = resolve(outDir, 'contact-sheet.png');
  await renderContactSheet(sharp, atlasPath, contactPath);

  console.log(JSON.stringify({
    mode: 'pack',
    atlas: atlasPath,
    manifest: petJsonPath,
    contactSheet: contactPath,
    displayName,
    dimensions: [V1_W, V1_H],
    grid: `${ATLAS_COLS}x${V1_ROWS}`,
    totalFramesPlaced: composites.length,
  }, null, 2));

  await runValidate(sharp, atlasPath);
}

const { command, flags } = parseArgs(process.argv.slice(2));
if (!command || command === '--help' || command === '-h') {
  printHelp();
  process.exit(0);
}

const sharp = await loadSharp();
if (command === 'single') {
  await runSingle(sharp, flags);
} else if (command === 'pack') {
  await runPack(sharp, flags);
} else if (command === 'validate') {
  if (!flags.input) {
    console.error('Missing --input <spritesheet.webp>');
    process.exit(1);
  }
  await runValidate(sharp, flags.input);
} else if (command === 'contact-sheet') {
  if (!flags.input || !flags.out) {
    console.error('Missing --input and --out');
    process.exit(1);
  }
  await renderContactSheet(sharp, flags.input, flags.out);
  console.log('Wrote contact sheet:', resolve(flags.out));
} else {
  console.error(`Unknown command: ${command}`);
  printHelp();
  process.exit(1);
}
