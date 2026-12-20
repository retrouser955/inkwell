#!/usr/bin/env node
/**
 * Resize an Inkwell (.inkwell) project to new document dimensions.
 *
 * Usage:
 *   node scripts/resize.js <input.inkwell> <width> <height> [output.inkwell]
 *   node scripts/resize.js <input.inkwell> --size 2048x1152 [--output out.inkwell]
 *
 * Options:
 *   -o, --output <file>   Output path (default: <name>-<width>x<height>.inkwell)
 *   -w, --width <px>      Target width (64-8192)
 *       --height <px>     Target height (64-8192)
 *       --size <WxH>      Target size, e.g. 2048x1152
 *   -h, --help            Show this help
 *
 * Every layer PNG is resampled with premultiplied alpha (area averaging when
 * downscaling, Catmull-Rom bicubic when upscaling). The thumbnail is resampled
 * to the same aspect ratio as the new dimensions, the manifest width/height
 * are updated, and the project is written to a temp file before renaming.
 */

import { readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { unzipSync, zipSync } from "fflate";

const MIN_DOC_SIZE = 64;
const MAX_DOC_SIZE = 8192;
const MAX_LAYERS = 20;
const THUMBNAIL_MAX_SIZE = 320;
const MANIFEST_VERSION = 1;
const MANIFEST_APP = "inkwell";
const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

/* --------------------------------------------------------------------- CRC */

const crcTable = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) {
    c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  crcTable[n] = c >>> 0;
}

function crc32(bytes) {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = crcTable[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/* --------------------------------------------------------------------- PNG */

function readU32(bytes, offset) {
  return (
    ((bytes[offset] << 24) |
      (bytes[offset + 1] << 16) |
      (bytes[offset + 2] << 8) |
      bytes[offset + 3]) >>>
    0
  );
}

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function decodePng(input) {
  const bytes = Buffer.isBuffer(input) ? input : Buffer.from(input);
  if (
    bytes.length < 8 ||
    !PNG_SIGNATURE.equals(bytes.subarray(0, PNG_SIGNATURE.length))
  ) {
    throw new Error("layer is not a PNG image.");
  }

  let offset = 8;
  let header = null;
  let palette = null;
  let transparency = null;
  const idat = [];

  while (offset + 8 <= bytes.length) {
    const length = readU32(bytes, offset);
    const type = bytes.toString("ascii", offset + 4, offset + 8);
    const dataStart = offset + 8;
    if (dataStart + length + 4 > bytes.length) {
      throw new Error("truncated PNG chunk.");
    }
    const data = bytes.subarray(dataStart, dataStart + length);
    if (type === "IHDR") {
      if (length !== 13) throw new Error("invalid PNG header.");
      header = {
        width: readU32(data, 0),
        height: readU32(data, 4),
        bitDepth: data[8],
        colorType: data[9],
        compression: data[10],
        filter: data[11],
        interlace: data[12],
      };
    } else if (type === "PLTE") {
      palette = data;
    } else if (type === "tRNS") {
      transparency = data;
    } else if (type === "IDAT") {
      idat.push(data);
    } else if (type === "IEND") {
      break;
    }
    offset = dataStart + length + 4;
  }

  if (!header) throw new Error("PNG has no header.");
  const {
    width,
    height,
    bitDepth,
    colorType,
    compression,
    filter,
    interlace,
  } = header;
  if (width <= 0 || height <= 0) throw new Error("PNG has no pixels.");
  if (compression !== 0 || filter !== 0) {
    throw new Error("unsupported PNG compression or filter method.");
  }
  if (interlace !== 0) {
    throw new Error("interlaced PNG layers are not supported.");
  }
  if (bitDepth !== 8 && bitDepth !== 16) {
    throw new Error(`unsupported PNG bit depth ${bitDepth}.`);
  }
  if (![0, 2, 3, 4, 6].includes(colorType)) {
    throw new Error(`unsupported PNG color type ${colorType}.`);
  }
  if (colorType === 3 && bitDepth !== 8) {
    throw new Error("unsupported PNG palette format.");
  }
  if (colorType === 3 && !palette) {
    throw new Error("palette PNG has no PLTE chunk.");
  }
  if (idat.length === 0) throw new Error("PNG has no image data.");

  const channels =
    colorType === 0
      ? 1
      : colorType === 2
        ? 3
        : colorType === 3
          ? 1
          : colorType === 4
            ? 2
            : 4;
  const bytesPerSample = bitDepth / 8;
  const bpp = channels * bytesPerSample;
  const stride = width * bpp;
  const expected = (stride + 1) * height;
  const inflated = zlib.inflateSync(Buffer.concat(idat));
  if (inflated.length < expected) {
    throw new Error("PNG image data is truncated.");
  }

  const raw = Buffer.allocUnsafe(stride * height);
  let src = 0;
  let dst = 0;
  for (let y = 0; y < height; y++) {
    const filterType = inflated[src++];
    const prevStart = dst - stride;
    for (let x = 0; x < stride; x++) {
      const value = inflated[src++];
      if (filterType === 0) {
        raw[dst++] = value;
      } else if (filterType === 1) {
        const left = x >= bpp ? raw[dst - bpp] : 0;
        raw[dst++] = (value + left) & 0xff;
      } else if (filterType === 2) {
        const up = prevStart >= 0 ? raw[prevStart + x] : 0;
        raw[dst++] = (value + up) & 0xff;
      } else if (filterType === 3) {
        const left = x >= bpp ? raw[dst - bpp] : 0;
        const up = prevStart >= 0 ? raw[prevStart + x] : 0;
        raw[dst++] = (value + ((left + up) >> 1)) & 0xff;
      } else if (filterType === 4) {
        const left = x >= bpp ? raw[dst - bpp] : 0;
        const up = prevStart >= 0 ? raw[prevStart + x] : 0;
        const upLeft =
          prevStart >= 0 && x >= bpp ? raw[prevStart + x - bpp] : 0;
        raw[dst++] = (value + paeth(left, up, upLeft)) & 0xff;
      } else {
        throw new Error(`unknown PNG filter type ${filterType}.`);
      }
    }
  }

  const rgba = new Uint8ClampedArray(width * height * 4);

  // Fast path: the format Inkwell's convertToBlob() writes.
  if (bitDepth === 8 && colorType === 6) {
    rgba.set(raw);
    return { width, height, rgba };
  }

  if (bitDepth === 8) {
    const trnsGray =
      colorType === 0 && transparency && transparency.length >= 2
        ? transparency.readUInt16BE(0)
        : -1;
    const trnsR =
      colorType === 2 && transparency && transparency.length >= 6
        ? transparency.readUInt16BE(0)
        : -1;
    const trnsG =
      colorType === 2 && transparency && transparency.length >= 6
        ? transparency.readUInt16BE(2)
        : -1;
    const trnsB =
      colorType === 2 && transparency && transparency.length >= 6
        ? transparency.readUInt16BE(4)
        : -1;

    for (let p = 0; p < width * height; p++) {
      const si = p * channels;
      const di = p * 4;
      if (colorType === 6) {
        rgba[di] = raw[si];
        rgba[di + 1] = raw[si + 1];
        rgba[di + 2] = raw[si + 2];
        rgba[di + 3] = raw[si + 3];
      } else if (colorType === 2) {
        const r = raw[si];
        const g = raw[si + 1];
        const b = raw[si + 2];
        rgba[di] = r;
        rgba[di + 1] = g;
        rgba[di + 2] = b;
        rgba[di + 3] =
          r === trnsR && g === trnsG && b === trnsB ? 0 : 255;
      } else if (colorType === 0) {
        const gray = raw[si];
        rgba[di] = gray;
        rgba[di + 1] = gray;
        rgba[di + 2] = gray;
        rgba[di + 3] = gray === trnsGray ? 0 : 255;
      } else if (colorType === 4) {
        const gray = raw[si];
        rgba[di] = gray;
        rgba[di + 1] = gray;
        rgba[di + 2] = gray;
        rgba[di + 3] = raw[si + 1];
      } else {
        const index = raw[si];
        const pi = index * 3;
        if (pi + 2 >= palette.length) {
          throw new Error("palette PNG index is out of range.");
        }
        rgba[di] = palette[pi];
        rgba[di + 1] = palette[pi + 1];
        rgba[di + 2] = palette[pi + 2];
        rgba[di + 3] =
          transparency && index < transparency.length
            ? transparency[index]
            : 255;
      }
    }
    return { width, height, rgba };
  }

  // 16-bit PNG: keep the high byte of each sample as 8-bit sRGB.
  const sampleCount = width * height * channels;
  const high = Buffer.allocUnsafe(sampleCount);
  for (let i = 0; i < sampleCount; i++) high[i] = raw[i * 2];

  for (let p = 0; p < width * height; p++) {
    const si = p * channels;
    const di = p * 4;
    if (colorType === 6) {
      rgba[di] = high[si];
      rgba[di + 1] = high[si + 1];
      rgba[di + 2] = high[si + 2];
      rgba[di + 3] = high[si + 3];
    } else if (colorType === 2) {
      rgba[di] = high[si];
      rgba[di + 1] = high[si + 1];
      rgba[di + 2] = high[si + 2];
      rgba[di + 3] = 255;
    } else if (colorType === 0) {
      rgba[di] = high[si];
      rgba[di + 1] = high[si];
      rgba[di + 2] = high[si];
      rgba[di + 3] = 255;
    } else if (colorType === 4) {
      rgba[di] = high[si];
      rgba[di + 1] = high[si];
      rgba[di + 2] = high[si];
      rgba[di + 3] = high[si + 1];
    }
  }
  return { width, height, rgba };
}

function pngChunk(type, data) {
  const typeBytes = Buffer.from(type, "ascii");
  const body = Buffer.concat([typeBytes, data]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([length, body, crc]);
}

function encodePng(width, height, rgba) {
  const stride = width * 4;
  const raw = Buffer.allocUnsafe((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const rowStart = y * (stride + 1);
    raw[rowStart] = 0;
    raw.set(
      rgba.subarray(y * stride, (y + 1) * stride),
      rowStart + 1,
    );
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const idat = zlib.deflateSync(raw, { level: 6 });
  return Buffer.concat([
    PNG_SIGNATURE,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", idat),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

/* ---------------------------------------------------------------- Resampling */

function cubic(x) {
  const ax = Math.abs(x);
  if (ax < 1) return (1.5 * ax - 2.5) * ax * ax + 1;
  if (ax < 2) return ((-0.5 * ax + 2.5) * ax - 4) * ax + 2;
  return 0;
}

/**
 * Builds per-destination-pixel source spans and normalized weights.
 * Downscaling uses area averaging (exact pixel coverage); upscaling uses
 * Catmull-Rom bicubic interpolation.
 */
function computeWeights(srcLen, dstLen) {
  const starts = new Int32Array(dstLen);
  const counts = new Int32Array(dstLen);
  const offsets = new Int32Array(dstLen);
  const list = [];

  if (dstLen < srcLen) {
    const scale = srcLen / dstLen;
    for (let i = 0; i < dstLen; i++) {
      const left = i * scale;
      const right = (i + 1) * scale;
      const start = Math.min(srcLen - 1, Math.floor(left));
      const end = Math.min(srcLen - 1, Math.ceil(right) - 1);
      const offset = list.length;
      let total = 0;
      for (let j = start; j <= end; j++) {
        const overlap = Math.min(right, j + 1) - Math.max(left, j);
        if (overlap <= 0) continue;
        list.push(overlap);
        total += overlap;
      }
      if (total <= 0) {
        list.push(1);
        total = 1;
      }
      offsets[i] = offset;
      starts[i] = start;
      counts[i] = list.length - offset;
      for (let k = offset; k < list.length; k++) {
        list[k] /= total;
      }
    }
  } else {
    for (let i = 0; i < dstLen; i++) {
      const center = ((i + 0.5) * srcLen) / dstLen - 0.5;
      let start = Math.max(0, Math.floor(center) - 1);
      let end = Math.min(srcLen - 1, Math.floor(center) + 2);
      if (start > end) {
        start = end = Math.max(0, Math.min(srcLen - 1, Math.round(center)));
      }
      const offset = list.length;
      let total = 0;
      for (let j = start; j <= end; j++) {
        const weight = cubic(center - j);
        list.push(weight);
        total += weight;
      }
      if (total === 0) {
        list.length = offset;
        start = Math.max(0, Math.min(srcLen - 1, Math.round(center)));
        end = start;
        list.push(1);
        total = 1;
      }
      offsets[i] = offset;
      starts[i] = start;
      counts[i] = list.length - offset;
      for (let k = offset; k < list.length; k++) {
        list[k] /= total;
      }
    }
  }

  return { starts, counts, offsets, weights: Float32Array.from(list) };
}

function horizontalPremul(rgba, srcW, srcH, dstW, weights) {
  const { starts, counts, offsets, weights: w } = weights;
  const out = new Float32Array(dstW * srcH * 4);
  const row = new Float32Array(srcW * 4);

  for (let y = 0; y < srcH; y++) {
    const srcRow = y * srcW * 4;
    for (let x = 0; x < srcW; x++) {
      const si = srcRow + x * 4;
      const alpha = rgba[si + 3];
      const factor = alpha / 255;
      const ri = x * 4;
      row[ri] = rgba[si] * factor;
      row[ri + 1] = rgba[si + 1] * factor;
      row[ri + 2] = rgba[si + 2] * factor;
      row[ri + 3] = alpha;
    }
    const dstRow = y * dstW * 4;
    for (let dx = 0; dx < dstW; dx++) {
      const start = starts[dx];
      const count = counts[dx];
      const off = offsets[dx];
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let k = 0; k < count; k++) {
        const weight = w[off + k];
        const ri = (start + k) * 4;
        r += row[ri] * weight;
        g += row[ri + 1] * weight;
        b += row[ri + 2] * weight;
        a += row[ri + 3] * weight;
      }
      const di = dstRow + dx * 4;
      out[di] = r;
      out[di + 1] = g;
      out[di + 2] = b;
      out[di + 3] = a;
    }
  }
  return out;
}

function premultiplyRows(rgba, width, height) {
  const out = new Float32Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const si = i * 4;
    const alpha = rgba[si + 3];
    const factor = alpha / 255;
    out[si] = rgba[si] * factor;
    out[si + 1] = rgba[si + 1] * factor;
    out[si + 2] = rgba[si + 2] * factor;
    out[si + 3] = alpha;
  }
  return out;
}

function verticalPremulAndEncode(premul, width, srcH, dstH, weights) {
  const { starts, counts, offsets, weights: w } = weights;
  const out = new Uint8ClampedArray(width * dstH * 4);

  for (let y = 0; y < dstH; y++) {
    const start = starts[y];
    const count = counts[y];
    const off = offsets[y];
    const dstRow = y * width * 4;
    for (let x = 0; x < width; x++) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let k = 0; k < count; k++) {
        const weight = w[off + k];
        const si = ((start + k) * width + x) * 4;
        r += premul[si] * weight;
        g += premul[si + 1] * weight;
        b += premul[si + 2] * weight;
        a += premul[si + 3] * weight;
      }
      const di = dstRow + x * 4;
      if (a <= 0.0001) {
        out[di] = 0;
        out[di + 1] = 0;
        out[di + 2] = 0;
        out[di + 3] = 0;
      } else {
        const inv = 255 / a;
        out[di] = Math.round(r * inv);
        out[di + 1] = Math.round(g * inv);
        out[di + 2] = Math.round(b * inv);
        out[di + 3] = Math.round(a);
      }
    }
  }
  return out;
}

function resizeRgba(src, srcW, srcH, dstW, dstH) {
  if (srcW === dstW && srcH === dstH) {
    return new Uint8ClampedArray(src);
  }
  const horizontal =
    srcW === dstW
      ? premultiplyRows(src, srcW, srcH)
      : horizontalPremul(
          src,
          srcW,
          srcH,
          dstW,
          computeWeights(srcW, dstW),
        );
  return verticalPremulAndEncode(
    horizontal,
    dstW,
    srcH,
    dstH,
    computeWeights(srcH, dstH),
  );
}

/* --------------------------------------------------------------- Inkwell I/O */

function parseDimension(value, label) {
  const parsed = Number(value);
  if (
    !Number.isInteger(parsed) ||
    parsed < MIN_DOC_SIZE ||
    parsed > MAX_DOC_SIZE
  ) {
    throw new Error(
      `${label} must be a whole number from ${MIN_DOC_SIZE} to ${MAX_DOC_SIZE}.`,
    );
  }
  return parsed;
}

function parseSizeToken(value) {
  const match = /^(\d+)\s*[x×]\s*(\d+)$/i.exec(String(value).trim());
  if (!match) {
    throw new Error(`Invalid size "${value}". Use WIDTHxHEIGHT, e.g. 2048x1152.`);
  }
  return {
    width: parseDimension(match[1], "width"),
    height: parseDimension(match[2], "height"),
  };
}

function parseArgs(argv) {
  let output = "";
  let outputFromOption = false;
  let width = 0;
  let height = 0;
  const positionals = [];

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") return { help: true };
    if (arg === "-o" || arg === "--output") {
      output = argv[++i] ?? "";
      if (!output) throw new Error(`${arg} needs a file path.`);
      outputFromOption = true;
    } else if (arg === "-w" || arg === "--width") {
      width = parseDimension(argv[++i] ?? "", "width");
    } else if (arg === "--height") {
      height = parseDimension(argv[++i] ?? "", "height");
    } else if (arg === "--size") {
      const size = parseSizeToken(argv[++i] ?? "");
      width = size.width;
      height = size.height;
    } else if (arg.startsWith("-")) {
      throw new Error(`Unknown option: ${arg}`);
    } else {
      positionals.push(arg);
    }
  }

  if (positionals.length === 0) return { help: true };
  const input = positionals.shift();
  let positionalOutput = "";
  for (const value of positionals) {
    if (!width && !height && /^\d+\s*[x×]\s*\d+$/i.test(value)) {
      const size = parseSizeToken(value);
      width = size.width;
      height = size.height;
    } else if (!width) {
      width = parseDimension(value, "width");
    } else if (!height) {
      height = parseDimension(value, "height");
    } else if (!positionalOutput) {
      positionalOutput = value;
    } else {
      throw new Error(`Unexpected argument: ${value}`);
    }
  }

  if (!width || !height) {
    throw new Error("Target width and height are required.");
  }
  if (!output) output = positionalOutput;
  if (outputFromOption && positionalOutput) {
    throw new Error("Output path was provided twice.");
  }
  if (output && path.extname(output) === "") output += ".inkwell";
  if (!output) {
    const parsed = path.parse(input);
    output = path.join(
      parsed.dir,
      `${parsed.name}-${width}x${height}.inkwell`,
    );
  }
  return { help: false, input, output, width, height };
}

function parseManifest(value) {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("Invalid project manifest.");
  }
  const record = value;
  if (record.app !== MANIFEST_APP) {
    throw new Error("This file is not an Inkwell project.");
  }
  if (typeof record.version !== "number" || !Number.isFinite(record.version)) {
    throw new Error("Invalid project manifest version.");
  }
  if (record.version > MANIFEST_VERSION) {
    throw new Error(
      `This project uses format ${record.version}; this script supports ` +
        `${MANIFEST_VERSION}.`,
    );
  }
  if (record.version !== MANIFEST_VERSION) {
    throw new Error(`Unsupported project format version ${record.version}.`);
  }
  const width = parseDimension(record.width, "document width");
  const height = parseDimension(record.height, "document height");
  if (!Array.isArray(record.layers) || record.layers.length === 0) {
    throw new Error("Invalid project manifest: layers list is empty.");
  }
  if (record.layers.length > MAX_LAYERS) {
    throw new Error(
      `Invalid project manifest: ${record.layers.length} layers, maximum is ${MAX_LAYERS}.`,
    );
  }
  const ids = new Set();
  for (const layer of record.layers) {
    if (
      typeof layer !== "object" ||
      layer === null ||
      typeof layer.id !== "string" ||
      layer.id.length === 0 ||
      typeof layer.file !== "string" ||
      layer.file !== `layers/${layer.id}.png`
    ) {
      throw new Error("Invalid layer entry in project manifest.");
    }
    if (ids.has(layer.id)) {
      throw new Error(`Duplicate layer id "${layer.id}".`);
    }
    ids.add(layer.id);
  }
  if (
    typeof record.activeLayerId !== "string" ||
    !ids.has(record.activeLayerId)
  ) {
    throw new Error("Active layer id does not match any layer.");
  }
  return { manifest: record, width, height };
}

function resizeInkwell(inputBytes, targetW, targetH) {
  let files;
  try {
    files = unzipSync(inputBytes);
  } catch {
    throw new Error("This file is not a valid Inkwell project (bad zip).");
  }

  const manifestBytes = files["manifest.json"];
  if (!manifestBytes) {
    throw new Error("This file is not an Inkwell project (no manifest).");
  }
  let manifest;
  try {
    manifest = JSON.parse(new TextDecoder().decode(manifestBytes));
  } catch {
    throw new Error("The project manifest is not valid JSON.");
  }
  const { manifest: parsed, width: srcW, height: srcH } = parseManifest(manifest);

  const outFiles = {};
  for (const [name, data] of Object.entries(files)) {
    outFiles[name] = [data, { level: name.endsWith(".png") ? 0 : 6 }];
  }

  for (const layer of parsed.layers) {
    const layerBytes = files[layer.file];
    if (!layerBytes || layerBytes.length === 0) {
      throw new Error(`Project is missing the image for layer "${layer.name}".`);
    }
    const decoded = decodePng(layerBytes);
    if (decoded.width !== srcW || decoded.height !== srcH) {
      throw new Error(
        `Layer "${layer.name}" is ${decoded.width}x${decoded.height}, ` +
          `but the project is ${srcW}x${srcH}.`,
      );
    }
    const resized = resizeRgba(
      decoded.rgba,
      decoded.width,
      decoded.height,
      targetW,
      targetH,
    );
    outFiles[layer.file] = [
      encodePng(targetW, targetH, resized),
      { level: 0 },
    ];
  }

  const thumbBytes = files["thumbnail.png"];
  if (thumbBytes && thumbBytes.length > 0) {
    const thumb = decodePng(thumbBytes);
    const scale = Math.min(
      1,
      THUMBNAIL_MAX_SIZE / Math.max(targetW, targetH),
    );
    const thumbW = Math.max(1, Math.round(targetW * scale));
    const thumbH = Math.max(1, Math.round(targetH * scale));
    const resizedThumb = resizeRgba(
      thumb.rgba,
      thumb.width,
      thumb.height,
      thumbW,
      thumbH,
    );
    outFiles["thumbnail.png"] = [
      encodePng(thumbW, thumbH, resizedThumb),
      { level: 0 },
    ];
  }

  parsed.width = targetW;
  parsed.height = targetH;
  outFiles["manifest.json"] = [
    new TextEncoder().encode(JSON.stringify(parsed, null, 2)),
    { level: 6 },
  ];

  return {
    bytes: zipSync(outFiles, { level: 6 }),
    layers: parsed.layers.length,
    sourceWidth: srcW,
    sourceHeight: srcH,
  };
}

function printHelp() {
  console.log(`Usage: node scripts/resize.js <input.inkwell> <width> <height> [output.inkwell]
   or: node scripts/resize.js <input.inkwell> --size 2048x1152 [--output out.inkwell]

Options:
  -o, --output <file>   Output path (default: <name>-<width>x<height>.inkwell)
  -w, --width <px>      Target width (${MIN_DOC_SIZE}-${MAX_DOC_SIZE})
      --height <px>     Target height (${MIN_DOC_SIZE}-${MAX_DOC_SIZE})
      --size <WxH>      Target size, e.g. 2048x1152
  -h, --help            Show this help

All layer PNGs and the thumbnail are resampled, and the manifest dimensions are
updated. Pass -o with the input path to replace the original atomically.`);
}

function messageOf(error) {
  return error instanceof Error ? error.message : String(error);
}

try {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    printHelp();
    process.exit(0);
  }
  if (options.width < MIN_DOC_SIZE || options.width > MAX_DOC_SIZE) {
    throw new Error(
      `width must be between ${MIN_DOC_SIZE} and ${MAX_DOC_SIZE}.`,
    );
  }
  if (options.height < MIN_DOC_SIZE || options.height > MAX_DOC_SIZE) {
    throw new Error(
      `height must be between ${MIN_DOC_SIZE} and ${MAX_DOC_SIZE}.`,
    );
  }

  const inputPath = path.resolve(options.input);
  const outputPath = path.resolve(options.output);
  const inputBytes = new Uint8Array(readFileSync(inputPath));
  const result = resizeInkwell(inputBytes, options.width, options.height);
  const tempPath = `${outputPath}.tmp`;
  try {
    writeFileSync(tempPath, result.bytes);
    renameSync(tempPath, outputPath);
  } catch (error) {
    try {
      unlinkSync(tempPath);
    } catch {
      // Temporary file may not exist.
    }
    throw error;
  }
  console.log(
    `Resized ${result.layers} layer(s) ${result.sourceWidth}x${result.sourceHeight} -> ` +
      `${options.width}x${options.height}: ${outputPath}`,
  );
} catch (error) {
  console.error(`resize: ${messageOf(error)}`);
  process.exit(1);
}
