import { crc32, deflateSync } from 'node:zlib';
import { decodePng } from './capture.mjs';

// A page counts as visually changed when its size changed or more than this share of
// pixels differ; below it, clocks, counters, and anti-aliasing would flag every rescan.
export const changeThreshold = 0.005;
const tolerance = 8;

function differs(a, at, b, bt) {
  return Math.abs(a[at] - b[bt]) > tolerance || Math.abs(a[at + 1] - b[bt + 1]) > tolerance || Math.abs(a[at + 2] - b[bt + 2]) > tolerance;
}

const faded = Uint8Array.from({ length: 256 }, (_, value) => 255 - Math.round((255 - value) * 0.25));

// Paints one pixel of the diff image: changed pixels red, everything else a faded copy of the current page.
function paintPixel(diff, offset, pixels, at, changed) {
  diff[offset] = changed ? 230 : faded[pixels[at]];
  diff[offset + 1] = changed ? 30 : faded[pixels[at + 1]];
  diff[offset + 2] = changed ? 40 : faded[pixels[at + 2]];
}

// Where a pixel starts, or -1 when the screenshot does not reach that far.
function pixelOffset(image, x, y) {
  return x < image.width && y < image.height ? (y * image.width + x) * image.bpp : -1;
}

function decodedPair(previousBytes, currentBytes) {
  const pair = [decodePng(previousBytes), decodePng(currentBytes)];
  if (pair.some(image => typeof image === 'string')) throw new Error('Screenshots must be 8-bit RGB or RGBA PNGs to compare.');
  return pair;
}

// Paints the diff image over the larger of the two screenshots, so nothing either one shows is cut
// off, and counts changed pixels in the same pass.
function paintDifference(previous, current, width, height) {
  const diff = Buffer.alloc(width * height * 3);
  let changedPixels = 0;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const before = pixelOffset(previous, x, y);
      const now = pixelOffset(current, x, y);
      // A pixel only one screenshot has is a change.
      const changed = before < 0 || now < 0 || differs(previous.pixels, before, current.pixels, now);
      changedPixels += Number(changed);
      paintPixel(diff, (y * width + x) * 3, current.pixels, now, changed);
    }
  }
  return { diff, changedPixels };
}

// Compares two screenshots of the same page and draws where the current one differs.
export function imageDifference(previousBytes, currentBytes) {
  const [previous, current] = decodedPair(previousBytes, currentBytes);
  const width = Math.max(previous.width, current.width);
  const height = Math.max(previous.height, current.height);
  const { diff, changedPixels } = paintDifference(previous, current, width, height);
  const sizeChanged = previous.width !== current.width || previous.height !== current.height;
  const changedShare = changedPixels / (width * height);
  return { sizeChanged, changedShare, changed: sizeChanged || changedShare > changeThreshold, png: encodePng(width, height, diff) };
}

function chunk(type, body) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(body.length);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(Buffer.concat([Buffer.from(type), body])));
  return Buffer.concat([length, Buffer.from(type), body, checksum]);
}

// Minimal 8-bit RGB PNG writer: every row uses filter 0, and zlib does the compression.
export function encodePng(width, height, rgb) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const stride = width * 3;
  const rows = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) rgb.copy(rows, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}
