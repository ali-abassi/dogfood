import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { inflateSync } from 'node:zlib';
import { capturePathPattern } from './schema.mjs';

const pngSignature = '89504e470d0a1a0a';
const maximumBytes = 25_000_000;
const channels = { 2: 3, 6: 4 };
// A capture taken with the wrong device pixel ratio draws the page into the top-left
// quarter and leaves the right and bottom strips blank. A real page, even a sparse one,
// almost never leaves both strips a single colour.
const blankShare = 0.45;

export function readPng(file) {
  const bytes = readFileSync(file);
  if (bytes.length > maximumBytes) throw new Error('Capture exceeds the 25 MB limit.');
  if (bytes.subarray(0, 8).toString('hex') !== pngSignature) throw new Error('Capture is not a PNG image.');
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  return { bytes, sha256, width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

export function readCapture(dataDir, path) {
  if (!capturePathPattern.test(path)) throw new Error('Capture path is invalid.');
  return { path, ...readPng(join(dataDir, path.slice(1))) };
}

const knownFiles = new Map();

// Whether the picture a record names is still in place, byte for byte. Opening a project asks this for every page, so a
// file is read again only after it changed.
export function captureInPlace(dataDir, capture) {
  const file = join(dataDir, String(capture.path));
  const found = statSync(file, { throwIfNoEntry: false });
  if (!found?.isFile()) return false;
  const version = [found.ino, found.size, found.mtimeMs].join();
  if (knownFiles.get(file)?.version !== version) knownFiles.set(file, { version, sha256: createHash('sha256').update(readFileSync(file)).digest('hex') });
  return knownFiles.get(file).sha256 === capture.sha256;
}

// Returns why a capture cannot serve as page evidence, or '' when it can. `viewport` is the declared size, such as
// "1440 × 900": a screenshot exactly that wide has the right pixel ratio, so its blank strips are a small page's own.
export function captureProblem(bytes, viewport) {
  const image = decodePng(bytes);
  if (typeof image === 'string') return image;
  if (regionIsBlank(image, 0, 0)) return 'The screenshot is blank: the page drew nothing. Check the page, then capture it again.';
  if (image.width === Number.parseInt(viewport, 10) || !fillsOnlyTopLeft(image)) return '';
  return 'The page fills only the top-left of the screenshot; the right and bottom are blank. This usually means the wrong device pixel ratio; capture the page again.';
}

function fillsOnlyTopLeft(image) {
  const left = Math.floor(image.width * (1 - blankShare));
  const top = Math.floor(image.height * (1 - blankShare));
  return regionIsBlank(image, left, 0) && regionIsBlank(image, 0, top);
}

// True when every pixel right of `left` and below `top` matches the bottom-right pixel.
function regionIsBlank(image, left, top) {
  const { width, height, bpp, pixels } = image;
  const last = pixels.length - bpp;
  for (let y = top; y < height; y += 1) {
    const end = (y + 1) * width * bpp;
    for (let at = (y * width + left) * bpp; at < end; at += 1) {
      if (Math.abs(pixels[at] - pixels[last + at % bpp]) > 3) return false;
    }
  }
  return true;
}

function pngChunks(bytes) {
  const chunks = [];
  for (let offset = 8; offset < bytes.length;) {
    const length = bytes.readUInt32BE(offset);
    chunks.push({ type: bytes.toString('latin1', offset + 4, offset + 8), data: bytes.subarray(offset + 8, offset + 8 + length) });
    offset += length + 12;
  }
  return chunks;
}

// Returns the image layout, or why the PNG is outside what the validity check reads.
function pngLayout(header) {
  if (!header) return 'Capture has no PNG header.';
  const [bitDepth, colorType, , , interlace] = header.subarray(8, 13);
  const bpp = channels[colorType];
  if (bitDepth !== 8 || !bpp || interlace !== 0) return 'Capture must be a non-interlaced 8-bit RGB or RGBA PNG.';
  return { width: header.readUInt32BE(0), height: header.readUInt32BE(4), bpp };
}

export function decodePng(bytes) {
  const chunks = pngChunks(bytes);
  const layout = pngLayout(chunks.find(chunk => chunk.type === 'IHDR')?.data);
  if (typeof layout === 'string') return layout;
  const data = inflateSync(Buffer.concat(chunks.filter(chunk => chunk.type === 'IDAT').map(chunk => chunk.data)));
  return { ...layout, pixels: unfilter(data, layout.width, layout.height, layout.bpp) };
}

function unfilter(data, width, height, bpp) {
  const stride = width * bpp;
  const pixels = Buffer.alloc(stride * height);
  // PNG treats the row above the first one as zero.
  let above = new Uint8Array(stride);
  for (let y = 0; y < height; y += 1) {
    const start = y * (stride + 1);
    const row = pixels.subarray(y * stride, (y + 1) * stride);
    row.set(data.subarray(start + 1, start + 1 + stride));
    rowFilters[data[start]]?.(row, above, bpp);
    above = row;
  }
  return pixels;
}

// One loop per PNG filter, each undoing its filter in place: this runs for every byte of every
// screenshot, so it allocates nothing. Bytes left of the first pixel count as zero.
const rowFilters = {
  1(row, above, bpp) {
    for (let x = bpp; x < row.length; x += 1) row[x] += row[x - bpp];
  },
  2(row, above) {
    for (let x = 0; x < row.length; x += 1) row[x] += above[x];
  },
  3(row, above, bpp) {
    for (let x = 0; x < bpp; x += 1) row[x] += above[x] >> 1;
    for (let x = bpp; x < row.length; x += 1) row[x] += (row[x - bpp] + above[x]) >> 1;
  },
  4(row, above, bpp) {
    for (let x = 0; x < bpp; x += 1) row[x] += above[x];
    for (let x = bpp; x < row.length; x += 1) row[x] += paeth(row[x - bpp], above[x], above[x - bpp]);
  },
};

function paeth(left, up, upLeft) {
  const a = Math.abs(up - upLeft);
  const b = Math.abs(left - upLeft);
  const c = Math.abs(left + up - 2 * upLeft);
  if (a <= b && a <= c) return left;
  return b <= c ? up : upLeft;
}
