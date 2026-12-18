#!/usr/bin/env node
/**
 * Small PSD -> Inkwell (.inkwell) converter.
 *
 * Usage:
 *   node scripts/psd-to-inkwell.mjs <input.psd> [output.inkwell] [--name "Project"] [--id "id"]
 *
 * Supports layered 8-bit RGB or Grayscale PSDs (PSD v1) with raw, RLE, or ZIP
 * compressed channel data. Layer groups (section dividers) are flattened by
 * skipping the group marker records; layer masks, adjustment layers, smart
 * objects, and unsupported blend modes are ignored/fallback to normal.
 */

import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { zipSync } from "fflate";

const MANIFEST_VERSION = 1;
const MANIFEST_APP = "inkwell";
const MAX_LAYERS = 20;
const MIN_DOC_SIZE = 64;
const MAX_DOC_SIZE = 8192;
const THUMBNAIL_MAX_SIZE = 320;

const BLEND_MAP = new Map([
  ["norm", "normal"],
  ["mul ", "multiply"],
  ["scrn", "screen"],
  ["over", "overlay"],
  ["dark", "darken"],
  ["lite", "lighten"],
  ["div ", "color-dodge"],
  ["idiv", "color-burn"],
  ["sLit", "soft-light"],
  ["hLit", "hard-light"],
  ["diff", "difference"],
]);

const CHANNEL_TRANSPARENCY = -1;

class Reader {
  constructor(bytes) {
    this.bytes = bytes;
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    this.offset = 0;
  }

  need(count) {
    if (count < 0 || this.offset + count > this.bytes.length) {
      throw new Error(
        `Unexpected end of PSD at 0x${this.offset.toString(16)} (needed ${count} bytes).`,
      );
    }
  }

  skip(count) {
    this.need(count);
    this.offset += count;
  }

  u8() {
    this.need(1);
    return this.bytes[this.offset++];
  }

  u16() {
    this.need(2);
    const value = this.view.getUint16(this.offset, false);
    this.offset += 2;
    return value;
  }

  i16() {
    this.need(2);
    const value = this.view.getInt16(this.offset, false);
    this.offset += 2;
    return value;
  }

  u32() {
    this.need(4);
    const value = this.view.getUint32(this.offset, false);
    this.offset += 4;
    return value;
  }

  i32() {
    this.need(4);
    const value = this.view.getInt32(this.offset, false);
    this.offset += 4;
    return value;
  }

  ascii(length) {
    this.need(length);
    const text = this.bytes.subarray(this.offset, this.offset + length);
    this.offset += length;
    let result = "";
    for (let i = 0; i < text.length; i++) {
      result += String.fromCharCode(text[i]);
    }
    return result;
  }

  bytesView(length) {
    this.need(length);
    const view = this.bytes.subarray(this.offset, this.offset + length);
    this.offset += length;
    return view;
  }
}

function decodeUtf16be(bytes) {
  let text = "";
  for (let i = 0; i + 1 < bytes.length; i += 2) {
    text += String.fromCharCode((bytes[i] << 8) | bytes[i + 1]);
  }
  return text.replace(/\0+$/, "");
}

function readPascalString(reader, padTo) {
  const start = reader.offset;
  const length = reader.u8();
  const text = reader.ascii(length);
  const consumed = 1 + length;
  const padded = Math.ceil(consumed / padTo) * padTo;
  reader.offset = start + padded;
  return text;
}

function readHeader(reader) {
  const signature = reader.ascii(4);
  if (signature !== "8BPS") {
    throw new Error("This is not a PSD file (missing 8BPS signature).");
  }
  const version = reader.u16();
  if (version !== 1) {
    throw new Error(
      version === 2
        ? "PSB (large document) files are not supported; use a standard PSD."
        : `Unsupported PSD version ${version}.`,
    );
  }
  reader.skip(6); // reserved
  const channels = reader.u16();
  const height = reader.u32();
  const width = reader.u32();
  const depth = reader.u16();
  const colorMode = reader.u16();

  if (depth !== 8) {
    throw new Error(
      `Only 8-bit PSD files are supported (this file is ${depth}-bit).`,
    );
  }
  if (colorMode !== 1 && colorMode !== 3) {
    const names = {
      0: "Bitmap",
      2: "Indexed",
      4: "CMYK",
      7: "Multichannel",
      8: "Duotone",
      9: "Lab",
    };
    throw new Error(
      `Unsupported PSD color mode: ${names[colorMode] ?? colorMode}. Use 8-bit RGB or Grayscale.`,
    );
  }
  if (
    width < MIN_DOC_SIZE ||
    height < MIN_DOC_SIZE ||
    width > MAX_DOC_SIZE ||
    height > MAX_DOC_SIZE
  ) {
    throw new Error(
      `PSD size ${width}x${height} is outside Inkwell's ${MIN_DOC_SIZE}-${MAX_DOC_SIZE} px limit.`,
    );
  }

  return { channels, height, width, colorMode };
}

function readPascalNameAndInfo(reader, extraEnd, layer) {
  // Layer name: legacy Pascal string padded to 4 bytes.
  const nameStart = reader.offset;
  let name = "";
  try {
    name = readPascalString(reader, 4);
  } catch {
    name = "";
  }

  // Some writers don't pad the Pascal string; realign to the first 8BIM/8B64
  // block if our padded read doesn't land on a signature.
  if (reader.offset > extraEnd) reader.offset = nameStart;
  const validSignature = (offset) => {
    if (offset + 4 > extraEnd) return false;
    const sig = String.fromCharCode(
      reader.bytes[offset],
      reader.bytes[offset + 1],
      reader.bytes[offset + 2],
      reader.bytes[offset + 3],
    );
    return sig === "8BIM" || sig === "8B64";
  };

  if (reader.offset < extraEnd && !validSignature(reader.offset)) {
    let found = -1;
    for (let i = nameStart + 1; i + 12 <= extraEnd; i++) {
      if (validSignature(i)) {
        found = i;
        break;
      }
    }
    if (found !== -1) reader.offset = found;
  }

  layer.name = name;

  while (reader.offset + 12 <= extraEnd) {
    const sig = reader.ascii(4);
    if (sig !== "8BIM" && sig !== "8B64") {
      // Unknown trailing bytes; stop scanning this extra block.
      reader.offset -= 4;
      break;
    }
    const key = reader.ascii(4);
    let length;
    if (sig === "8B64") {
      // Large additional-info blocks use a 64-bit length; PSD v1 blocks are
      // small enough to read as two 32-bit halves.
      length = reader.u32() * 0x100000000 + reader.u32();
    } else {
      length = reader.u32();
    }
    const blockEnd = Math.min(extraEnd, reader.offset + length);

    if (key === "luni") {
      try {
        const count = reader.u32();
        const byteLength = Math.min(count * 2, blockEnd - reader.offset);
        layer.name =
          decodeUtf16be(reader.bytes.subarray(reader.offset, reader.offset + byteLength)) ||
          layer.name;
      } catch {
        // Ignore malformed Unicode names and keep the Pascal fallback.
      }
    } else if (key === "lsct" || key === "lsdk") {
      // Section divider / group marker (type 1/2 = group open/close, 3 = end).
      layer.isGroupMarker = true;
    }

    reader.offset = blockEnd;
  }
}

function readLayerRecord(reader) {
  const top = reader.i32();
  const left = reader.i32();
  const bottom = reader.i32();
  const right = reader.i32();
  const channelCount = reader.u16();
  const channels = [];
  for (let i = 0; i < channelCount; i++) {
    channels.push({ id: reader.i16(), length: reader.u32() });
  }

  const blendSignature = reader.ascii(4);
  if (blendSignature !== "8BIM") {
    throw new Error(`Invalid PSD layer blend signature "${blendSignature}".`);
  }
  const blendKey = reader.ascii(4);
  const opacity = reader.u8() / 255;
  const clipping = reader.u8() === 1;
  const flags = reader.u8();
  reader.skip(1); // filler

  const extraLength = reader.u32();
  const extraEnd = reader.offset + extraLength;
  reader.need(extraLength);

  // Layer mask data (we ignore masks in this small converter).
  const maskLength = reader.u32();
  reader.skip(maskLength);

  // Blending ranges.
  const blendingLength = reader.u32();
  reader.skip(blendingLength);

  const layer = {
    top,
    left,
    bottom,
    right,
    channels,
    blendKey,
    opacity: Math.min(1, Math.max(0, opacity)),
    clipped: clipping,
    // Bit 1 (0x02) is the hidden flag; bit 0 is transparency protection.
    visible: (flags & 0x02) === 0,
    alphaLock: (flags & 0x01) !== 0,
    locked: false,
    name: "Layer",
    isGroupMarker: false,
  };

  readPascalNameAndInfo(reader, extraEnd, layer);
  reader.offset = extraEnd;
  return layer;
}

function readLayerInfo(reader) {
  const layerInfoLength = reader.u32();
  if (layerInfoLength === 0) return { layers: [], globalAlpha: false };

  const layerInfoEnd = reader.offset + layerInfoLength;
  reader.need(layerInfoLength);

  let layerCount = reader.i16();
  let globalAlpha = false;
  if (layerCount < 0) {
    globalAlpha = true;
    layerCount = -layerCount;
  }
  if (layerCount < 0 || layerCount > 1000) {
    throw new Error(`Invalid PSD layer count ${layerCount}.`);
  }

  const records = [];
  for (let i = 0; i < layerCount; i++) {
    records.push(readLayerRecord(reader));
  }

  for (const record of records) {
    const planes = new Map();
    const width = Math.max(0, record.right - record.left);
    const height = Math.max(0, record.bottom - record.top);

    for (const channel of record.channels) {
      const start = reader.offset;
      const end = Math.min(layerInfoEnd, start + channel.length);
      let compression = 0;
      let data = null;
      if (channel.length >= 2) {
        compression = reader.u16();
        data = reader.bytes.subarray(reader.offset, end);
      }
      reader.offset = start + channel.length;

      if (channel.length < 2 || data === null) continue;
      if (width === 0 || height === 0) continue;
      // Skip user/real masks and extra saved channels for this small converter.
      if (channel.id === -2 || channel.id === -3) continue;
      if (channel.id < -1 || channel.id > 2) continue;

      try {
        planes.set(
          channel.id,
          decodeChannel(data, compression, width, height),
        );
      } catch (error) {
        console.warn(
          `[psd] Skipping channel ${channel.id} of layer "${record.name}": ${messageOf(error)}`,
        );
      }
    }

    record.planes = planes;
    record.width = width;
    record.height = height;
  }

  reader.offset = layerInfoEnd;
  return { layers: records, globalAlpha };
}

function decodeChannel(data, compression, width, height) {
  const pixelCount = width * height;
  if (pixelCount <= 0) return new Uint8Array(0);

  if (compression === 0) {
    if (data.length < pixelCount) {
      throw new Error(
        `raw channel too short (${data.length} < ${pixelCount}).`,
      );
    }
    return data.length === pixelCount ? data : data.subarray(0, pixelCount);
  }

  if (compression === 1) {
    return decodeRleChannel(data, width, height);
  }

  if (compression === 2 || compression === 3) {
    const inflated = new Uint8Array(zlib.inflateSync(data));
    if (inflated.length < pixelCount) {
      throw new Error(
        `ZIP channel too short (${inflated.length} < ${pixelCount}).`,
      );
    }
    const out = inflated.subarray(0, pixelCount);
    if (compression === 3) {
      for (let y = 0; y < height; y++) {
        const row = y * width;
        for (let x = 1; x < width; x++) {
          out[row + x] = (out[row + x] + out[row + x - 1]) & 0xff;
        }
      }
    }
    return out;
  }

  throw new Error(`unsupported compression ${compression}.`);
}

function decodeRleChannel(data, width, height) {
  const countsSize = height * 2;
  if (data.length < countsSize) {
    throw new Error("RLE channel is missing row length table.");
  }
  const out = new Uint8Array(width * height);
  let dataOffset = countsSize;

  for (let y = 0; y < height; y++) {
    const rowLength = (data[y * 2] << 8) | data[y * 2 + 1];
    const rowEnd = Math.min(data.length, dataOffset + rowLength);
    let i = dataOffset;
    let o = y * width;
    const rowTarget = o + width;

    while (i < rowEnd && o < rowTarget) {
      const header = (data[i++] << 24) >> 24;
      if (header >= 0) {
        const count = header + 1;
        const take = Math.min(count, rowEnd - i, rowTarget - o);
        out.set(data.subarray(i, i + take), o);
        i += take;
        o += take;
      } else if (header !== -128) {
        const count = 1 - header;
        const value = data[i++] ?? 0;
        const take = Math.min(count, rowTarget - o);
        out.fill(value, o, o + take);
        o += take;
      }
    }

    dataOffset += rowLength;
  }

  return out;
}

function decodeCompositeImage(reader, header) {
  const { width, height, colorMode, channels } = header;
  const colorChannels = colorMode === 1 ? 1 : 3;
  const compression = reader.u16();
  const planeSize = width * height;
  const planes = [];

  if (compression === 0) {
    for (let c = 0; c < channels; c++) {
      const bytes = reader.bytesView(planeSize);
      planes.push(bytes);
    }
  } else if (compression === 1) {
    const rowCounts = new Uint16Array(channels * height);
    for (let i = 0; i < rowCounts.length; i++) rowCounts[i] = reader.u16();
    for (let c = 0; c < channels; c++) {
      const out = new Uint8Array(planeSize);
      for (let y = 0; y < height; y++) {
        const rowLength = rowCounts[c * height + y];
        const rowEnd = reader.offset + rowLength;
        let i = reader.offset;
        let o = y * width;
        const rowTarget = o + width;
        while (i < rowEnd && o < rowTarget) {
          const headerByte = (reader.bytes[i++] << 24) >> 24;
          if (headerByte >= 0) {
            const count = headerByte + 1;
            const take = Math.min(count, rowEnd - i, rowTarget - o);
            out.set(reader.bytes.subarray(i, i + take), o);
            i += take;
            o += take;
          } else if (headerByte !== -128) {
            const count = 1 - headerByte;
            const value = reader.bytes[i++] ?? 0;
            const take = Math.min(count, rowTarget - o);
            out.fill(value, o, o + take);
            o += take;
          }
        }
        reader.offset = rowEnd;
      }
      planes.push(out);
    }
  } else if (compression === 2 || compression === 3) {
    const remaining = reader.bytes.subarray(reader.offset);
    let inflated;
    try {
      inflated = new Uint8Array(zlib.inflateSync(remaining));
    } catch {
      throw new Error(
        `Unsupported flattened PSD composite ZIP compression (${compression}).`,
      );
    }
    const total = planeSize * channels;
    if (inflated.length < total) {
      throw new Error("Flattened PSD composite image is truncated.");
    }
    for (let c = 0; c < channels; c++) {
      const plane = inflated.subarray(c * planeSize, (c + 1) * planeSize);
      if (compression === 3) {
        for (let y = 0; y < height; y++) {
          const row = y * width;
          for (let x = 1; x < width; x++) {
            plane[row + x] = (plane[row + x] + plane[row + x - 1]) & 0xff;
          }
        }
      }
      planes.push(plane);
    }
  } else {
    throw new Error(`Unsupported flattened PSD compression ${compression}.`);
  }

  const rgba = new Uint8Array(width * height * 4);
  for (let p = 0, i = 0; p < planeSize; p++, i += 4) {
    if (colorMode === 1) {
      const gray = planes[0]?.[p] ?? 0;
      rgba[i] = gray;
      rgba[i + 1] = gray;
      rgba[i + 2] = gray;
      rgba[i + 3] = planes[1]?.[p] ?? 255;
    } else {
      rgba[i] = planes[0]?.[p] ?? 0;
      rgba[i + 1] = planes[1]?.[p] ?? 0;
      rgba[i + 2] = planes[2]?.[p] ?? 0;
      rgba[i + 3] = planes[3]?.[p] ?? 255;
    }
  }
  return rgba;
}

function layerToRgba(layer, header) {
  const { width: docW, height: docH, colorMode } = header;
  const out = new Uint8Array(docW * docH * 4);
  const { width, height, left, top, planes } = layer;
  if (width <= 0 || height <= 0) return out;

  const rPlane = colorMode === 1 ? planes.get(0) : planes.get(0);
  const gPlane = colorMode === 1 ? planes.get(0) : planes.get(1);
  const bPlane = colorMode === 1 ? planes.get(0) : planes.get(2);
  const alphaPlane = planes.get(CHANNEL_TRANSPARENCY);

  const startX = Math.max(0, -left);
  const startY = Math.max(0, -top);
  const endX = Math.min(width, docW - left);
  const endY = Math.min(height, docH - top);

  for (let y = startY; y < endY; y++) {
    const srcRow = y * width;
    const dstRow = (top + y) * docW;
    for (let x = startX; x < endX; x++) {
      const dst = (dstRow + left + x) * 4;
      const src = srcRow + x;
      out[dst] = rPlane?.[src] ?? 0;
      out[dst + 1] = gPlane?.[src] ?? 0;
      out[dst + 2] = bPlane?.[src] ?? 0;
      out[dst + 3] = alphaPlane ? alphaPlane[src] : 255;
    }
  }
  return out;
}

/* --------------------------------------------------------------------- PNG */

let crcTable = null;

function crc32(bytes) {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) {
        c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      }
      crcTable[n] = c >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = crcTable[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBytes = Buffer.from(type, "ascii");
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBytes, data])), 0);
  return Buffer.concat([length, typeBytes, data, crc]);
}

function encodePng(width, height, rgba) {
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  const source = Buffer.from(rgba.buffer, rgba.byteOffset, rgba.byteLength);
  for (let y = 0; y < height; y++) {
    const rowStart = y * (stride + 1);
    raw[rowStart] = 0; // filter: None
    source.copy(raw, rowStart + 1, y * stride, (y + 1) * stride);
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const idat = zlib.deflateSync(raw, { level: 6 });
  return new Uint8Array(
    Buffer.concat([
      signature,
      pngChunk("IHDR", ihdr),
      pngChunk("IDAT", idat),
      pngChunk("IEND", Buffer.alloc(0)),
    ]),
  );
}

/* -------------------------------------------------------------- converter */

function thumbnailSize(header) {
  const scale = Math.min(
    1,
    THUMBNAIL_MAX_SIZE / Math.max(header.width, header.height),
  );
  return {
    scale,
    width: Math.max(1, Math.round(header.width * scale)),
    height: Math.max(1, Math.round(header.height * scale)),
  };
}

/**
 * Composites one bottom-to-top layer into the small thumbnail buffer, then the
 * full-size layer RGBA can be released before converting the next layer.
 */
function compositeLayerIntoThumbnail(
  thumb,
  thumbInfo,
  rgba,
  header,
  visible,
  layerOpacity,
) {
  if (!visible || layerOpacity <= 0) return;
  const { scale, width: thumbW, height: thumbH } = thumbInfo;
  const { width: docW, height: docH } = header;

  for (let ty = 0; ty < thumbH; ty++) {
    const docY = Math.min(docH - 1, Math.floor((ty + 0.5) / scale));
    for (let tx = 0; tx < thumbW; tx++) {
      const docX = Math.min(docW - 1, Math.floor((tx + 0.5) / scale));
      const sourceIndex = (docY * docW + docX) * 4;
      const sa = (rgba[sourceIndex + 3] / 255) * layerOpacity;
      if (sa <= 0) continue;

      const dst = (ty * thumbW + tx) * 4;
      const outA = thumb[dst + 3] / 255;
      const nextA = sa + outA * (1 - sa);
      if (nextA <= 0) continue;

      for (let channel = 0; channel < 3; channel++) {
        const src = rgba[sourceIndex + channel];
        const dstValue = thumb[dst + channel];
        thumb[dst + channel] = Math.round(
          (src * sa + dstValue * outA * (1 - sa)) / nextA,
        );
      }
      thumb[dst + 3] = Math.round(nextA * 255);
    }
  }
}

function convertPsd(psdBytes, options) {
  const reader = new Reader(psdBytes);
  const header = readHeader(reader);

  // Color mode data
  const colorModeLength = reader.u32();
  reader.skip(colorModeLength);

  // Image resources
  const resourcesLength = reader.u32();
  reader.skip(resourcesLength);

  // Layer and mask info
  let layers = [];
  if (reader.offset + 4 <= reader.bytes.length) {
    const layerMaskLength = reader.u32();
    const layerMaskEnd = reader.offset + layerMaskLength;
    reader.need(layerMaskLength);

    if (layerMaskLength >= 4) {
      const { layers: parsedLayers } = readLayerInfo(reader);
      layers = parsedLayers;
    }
    reader.offset = layerMaskEnd;
  }

  const pixelLayers = layers.filter(
    (layer) => !layer.isGroupMarker && layer.width > 0 && layer.height > 0,
  );

  if (pixelLayers.length > MAX_LAYERS) {
    throw new Error(
      `PSD has ${pixelLayers.length} pixel layers; Inkwell supports at most ${MAX_LAYERS}.`,
    );
  }

  if (pixelLayers.length === 0) {
    const rgba = decodeCompositeImage(reader, header);
    pixelLayers.push({
      name: "Background",
      top: 0,
      left: 0,
      bottom: header.height,
      right: header.width,
      width: header.width,
      height: header.height,
      visible: true,
      alphaLock: false,
      locked: false,
      clipped: false,
      opacity: 1,
      blendKey: "norm",
      rgba,
    });
  }

  const pngFiles = {};
  const manifestLayers = [];
  const thumbInfo = thumbnailSize(header);
  const thumbRgba = new Uint8Array(thumbInfo.width * thumbInfo.height * 4);

  for (let i = 0; i < pixelLayers.length; i++) {
    const layer = pixelLayers[i];
    const id = `layer-${i}`;
    const rgba = layer.rgba ?? layerToRgba(layer, header);
    const blend = BLEND_MAP.get(layer.blendKey) ?? "normal";
    if (!BLEND_MAP.has(layer.blendKey) && layer.blendKey !== "pass") {
      console.warn(
        `[psd] Layer "${layer.name}" uses unsupported blend mode "${layer.blendKey}"; using normal.`,
      );
    }
    const name =
      (layer.name || "").trim() || `Layer ${i + 1}`;
    const manifestLayer = {
      id,
      name,
      visible: layer.visible !== false,
      locked: false,
      alphaLock: layer.alphaLock === true,
      opacity: layer.opacity ?? 1,
      blend,
      clipped: layer.clipped === true,
      file: `layers/${id}.png`,
    };

    const png = encodePng(header.width, header.height, rgba);
    pngFiles[manifestLayer.file] = [png, { level: 0 }];
    compositeLayerIntoThumbnail(
      thumbRgba,
      thumbInfo,
      rgba,
      header,
      manifestLayer.visible,
      manifestLayer.opacity,
    );
    manifestLayers.push(manifestLayer);
  }

  const now = new Date().toISOString();
  const activeLayerId = manifestLayers[manifestLayers.length - 1].id;
  const manifest = {
    version: MANIFEST_VERSION,
    app: MANIFEST_APP,
    id: options.id || randomUUID(),
    name: options.name,
    width: header.width,
    height: header.height,
    createdAt: now,
    modifiedAt: now,
    activeLayerId,
    layers: manifestLayers,
  };

  const files = {
    ...pngFiles,
    "manifest.json": [
      new TextEncoder().encode(JSON.stringify(manifest, null, 2)),
      { level: 6 },
    ],
    "thumbnail.png": [
      encodePng(thumbInfo.width, thumbInfo.height, thumbRgba),
      { level: 0 },
    ],
  };

  return {
    bytes: zipSync(files, { level: 6 }),
    manifest,
  };
}

function parseArgs(argv) {
  let input = "";
  let output = "";
  let name = "";
  let id = "";
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") {
      return { help: true };
    }
    if (arg === "--name" || arg === "-n") {
      name = argv[++i] ?? "";
    } else if (arg === "--id") {
      id = argv[++i] ?? "";
    } else if (arg === "--output" || arg === "-o") {
      output = argv[++i] ?? "";
    } else if (arg.startsWith("-")) {
      throw new Error(`Unknown option: ${arg}`);
    } else if (!input) {
      input = arg;
    } else if (!output) {
      output = arg;
    } else {
      throw new Error(`Unexpected argument: ${arg}`);
    }
  }
  if (!input) return { help: true };
  if (!output) {
    const parsed = path.parse(input);
    output = path.join(parsed.dir, `${parsed.name}.inkwell`);
  }
  if (!name) name = path.parse(input).name;
  return { help: false, input, output, name, id };
}

function printHelp() {
  console.log(`Usage: node scripts/psd-to-inkwell.mjs <input.psd> [output.inkwell] [options]

Options:
  -o, --output <file>   Output .inkwell path (default: input name with .inkwell)
  -n, --name <name>     Project display name (default: input filename)
      --id <id>         Project manifest id (default: random UUID)
  -h, --help            Show this help

Supported: 8-bit RGB or Grayscale PSD v1 files with raw, RLE, or ZIP channel
compression. Layer groups are flattened; masks, adjustment/smart-object layers,
and unsupported blend modes are ignored or fall back to normal.`);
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

  const inputPath = path.resolve(options.input);
  const psdBytes = readFileSync(inputPath);
  const result = convertPsd(psdBytes, {
    name: options.name,
    id: options.id,
  });
  const outputPath = path.resolve(options.output);
  writeFileSync(outputPath, result.bytes);
  console.log(
    `Converted ${result.manifest.layers.length} layer(s) ${result.manifest.width}x${result.manifest.height} -> ${outputPath}`,
  );
} catch (error) {
  console.error(`psd-to-inkwell: ${messageOf(error)}`);
  process.exit(1);
}
