/**
 * Lossless CPU PNG decode for the thematic class rasters (thematic_2021.png,
 * crop_class_raw_2021.png).
 *
 * Why not canvas/createImageBitmap: a 2D canvas stores pixels PREMULTIPLIED,
 * so any RGBA pixel with A = 0 loses its RGB bytes on the round-trip. The
 * thematic PNG uses the alpha byte as a FLAGS channel (bit0 = raw
 * temporary-crop flag, docs/data-formats.md) — A = 0 is a VALID value that
 * covers ~68% of the AOI (all non-crop classes plus unflagged cropland).
 * The canvas path therefore zeroed the class/confidence/WorldCover bytes of
 * every such pixel: the GPU overlay (TextureLoader → texImage2D, no
 * premultiplication) stayed correct while the CPU picking side saw NoData —
 * hover highlight/tooltip silently dead over most of the map.
 *
 * This decoder walks the chunk structure, inflates the concatenated IDAT
 * streams through the native DecompressionStream and unfilters the scanlines
 * — byte-exact RGBA, nothing premultiplied anywhere. Supports 8-bit
 * non-interlaced colour types 0/2/4/6 (everything data-prep emits); anything
 * else rejects with a readable error instead of decoding garbage.
 */

export interface DecodedPng {
  /** RGBA8 bytes, row-major (straight alpha, never premultiplied). */
  data: Uint8ClampedArray;
  width: number;
  height: number;
}

const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;

/** True when the bytes start with the 8-byte PNG signature. */
export function isPng(bytes: Uint8Array): boolean {
  if (bytes.length < SIGNATURE.length) {
    return false;
  }
  return SIGNATURE.every((b, i) => bytes[i] === b);
}

/** Decodes an 8-bit, non-interlaced PNG (colour types 0/2/4/6) to RGBA8. */
export async function decodePngBytes(bytes: Uint8Array): Promise<DecodedPng> {
  if (!isPng(bytes)) {
    throw new Error('pngDecode: not a PNG (bad signature)');
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = SIGNATURE.length;
  let width = 0;
  let height = 0;
  let colorType = -1;
  let bitDepth = -1;
  const idat: Uint8Array[] = [];
  let ended = false;

  const readChunk = (): { type: string; data: Uint8Array } | null => {
    if (offset + 8 > bytes.length) {
      return null;
    }
    const length = view.getUint32(offset);
    const type = String.fromCharCode(
      bytes[offset + 4] as number,
      bytes[offset + 5] as number,
      bytes[offset + 6] as number,
      bytes[offset + 7] as number,
    );
    const data = bytes.subarray(offset + 8, offset + 8 + length);
    offset += 12 + length; // length + type + data + CRC
    return { type, data };
  };

  for (let chunk = readChunk(); chunk !== null && !ended; chunk = readChunk()) {
    switch (chunk.type) {
      case 'IHDR': {
        const dv = new DataView(chunk.data.buffer, chunk.data.byteOffset, chunk.data.byteLength);
        width = dv.getUint32(0);
        height = dv.getUint32(4);
        bitDepth = dv.getUint8(8);
        colorType = dv.getUint8(9);
        const compression = dv.getUint8(10);
        const filterMethod = dv.getUint8(11);
        const interlace = dv.getUint8(12);
        if (compression !== 0 || filterMethod !== 0) {
          throw new Error(`pngDecode: unsupported compression/filter method (${compression}/${filterMethod})`);
        }
        if (interlace !== 0) {
          throw new Error('pngDecode: interlaced PNG not supported');
        }
        break;
      }
      case 'IDAT':
        idat.push(chunk.data);
        break;
      case 'IEND':
        ended = true;
        break;
      default:
        break; // ancillary chunks (gAMA, sRGB, …) are ignored
    }
  }

  if (width <= 0 || height <= 0) {
    throw new Error('pngDecode: missing or invalid IHDR');
  }
  if (bitDepth !== 8) {
    throw new Error(`pngDecode: unsupported bit depth ${bitDepth} (only 8)`);
  }
  const channels = ({ 0: 1, 2: 3, 4: 2, 6: 4 } as Record<number, number>)[colorType];
  if (channels === undefined) {
    throw new Error(`pngDecode: unsupported colour type ${colorType}`);
  }
  if (idat.length === 0) {
    throw new Error('pngDecode: no IDAT chunks');
  }

  const total = idat.reduce((sum, part) => sum + part.length, 0);
  const zlib = new Uint8Array(total);
  let at = 0;
  for (const part of idat) {
    zlib.set(part, at);
    at += part.length;
  }
  const raw = await inflateZlib(zlib);

  const stride = width * channels;
  if (raw.length < (stride + 1) * height) {
    throw new Error(`pngDecode: IDAT too short (${raw.length} < ${(stride + 1) * height})`);
  }
  const scanlines = unfilter(raw, width, height, channels);

  // Expand to RGBA8 (straight alpha).
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i += 1) {
    const src = i * channels;
    const dst = i * 4;
    if (colorType === 6) {
      rgba[dst] = scanlines[src] as number;
      rgba[dst + 1] = scanlines[src + 1] as number;
      rgba[dst + 2] = scanlines[src + 2] as number;
      rgba[dst + 3] = scanlines[src + 3] as number;
    } else if (colorType === 2) {
      rgba[dst] = scanlines[src] as number;
      rgba[dst + 1] = scanlines[src + 1] as number;
      rgba[dst + 2] = scanlines[src + 2] as number;
      rgba[dst + 3] = 255;
    } else if (colorType === 4) {
      rgba[dst] = scanlines[src] as number;
      rgba[dst + 1] = scanlines[src] as number;
      rgba[dst + 2] = scanlines[src] as number;
      rgba[dst + 3] = scanlines[src + 1] as number;
    } else {
      rgba[dst] = scanlines[src] as number;
      rgba[dst + 1] = scanlines[src] as number;
      rgba[dst + 2] = scanlines[src] as number;
      rgba[dst + 3] = 255;
    }
  }
  return { data: rgba, width, height };
}

/** PNG IDAT is a zlib stream (RFC 1950) — native inflate, no dependencies. */
async function inflateZlib(data: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream !== 'function') {
    throw new Error('pngDecode: DecompressionStream unavailable in this runtime');
  }
  const stream = new Blob([data as unknown as BlobPart])
    .stream()
    .pipeThrough(new DecompressionStream('deflate'));
  const buffer = await new Response(stream).arrayBuffer();
  return new Uint8Array(buffer);
}

/** Reverses PNG per-row filters (0 None, 1 Sub, 2 Up, 3 Average, 4 Paeth). */
function unfilter(raw: Uint8Array, width: number, height: number, bpp: number): Uint8Array {
  const stride = width * bpp;
  const out = new Uint8Array(stride * height);
  for (let row = 0; row < height; row += 1) {
    const filter = raw[row * (stride + 1)] as number;
    const src = row * (stride + 1) + 1;
    const dst = row * stride;
    for (let x = 0; x < stride; x += 1) {
      const left = x >= bpp ? (out[dst + x - bpp] as number) : 0;
      const up = row > 0 ? (out[dst + x - stride] as number) : 0;
      const upperLeft = row > 0 && x >= bpp ? (out[dst + x - stride - bpp] as number) : 0;
      const value = raw[src + x] as number;
      let predictor: number;
      switch (filter) {
        case 0:
          predictor = 0;
          break;
        case 1:
          predictor = left;
          break;
        case 2:
          predictor = up;
          break;
        case 3:
          predictor = Math.floor((left + up) / 2);
          break;
        case 4: {
          const p = left + up - upperLeft;
          const pa = Math.abs(p - left);
          const pb = Math.abs(p - up);
          const pc = Math.abs(p - upperLeft);
          predictor = pa <= pb && pa <= pc ? left : pb <= pc ? up : upperLeft;
          break;
        }
        default:
          throw new Error(`pngDecode: unknown filter type ${filter}`);
      }
      out[dst + x] = (value + predictor) & 0xff;
    }
  }
  return out;
}
