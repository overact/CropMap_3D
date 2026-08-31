/**
 * Tile binary decoding (docs/data-formats.md).
 *
 * A tile file is zlib-compressed (RFC 1950, `zlib.compress` on the Python
 * side) little-endian Uint16, row-major, `vertices x vertices`. Decoded
 * metres: `height = u16 * elevationScale + elevationOffset`.
 *
 * Inflation uses the browser-standard `DecompressionStream('deflate')` (which
 * expects exactly the RFC 1950 zlib container). The same code path runs in
 * vitest because Node >= 18 exposes DecompressionStream globally.
 */

/** Structural type so this compiles under both DOM and WebWorker libs. */
interface InflateStream {
  readable: ReadableStream<Uint8Array>;
  writable: WritableStream<Uint8Array>;
}
type InflateStreamCtor = new (format: 'deflate' | 'deflate-raw' | 'gzip') => InflateStream;

function getDecompressionStreamCtor(): InflateStreamCtor {
  const ctor = (globalThis as { DecompressionStream?: InflateStreamCtor })
    .DecompressionStream;
  if (!ctor) {
    throw new Error(
      'DecompressionStream is unavailable: cannot decode terrain tiles in this runtime.',
    );
  }
  return ctor;
}

function u8ToReadableStream(bytes: Uint8Array): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
}

async function readAllChunks(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    if (value) {
      chunks.push(value);
      total += value.byteLength;
    }
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

const LE_PROBE = new Uint8Array(new Uint16Array([1]).buffer);
const IS_LITTLE_ENDIAN = (LE_PROBE[0] ?? 0) === 1;

/**
 * Little-endian Uint16 -> Float32 metres.
 * Uses a fast typed-array view on little-endian platforms and a DataView
 * fallback elsewhere.
 */
export function uint16LeToHeights(
  bytes: Uint8Array,
  elevationScale: number,
  elevationOffset: number,
): Float32Array {
  const usable = bytes.byteLength - (bytes.byteLength % 2);
  const count = usable / 2;
  const heights = new Float32Array(count);
  if (IS_LITTLE_ENDIAN) {
    const view = new Uint16Array(bytes.buffer, bytes.byteOffset, count);
    for (let i = 0; i < count; i += 1) {
      heights[i] = (view[i] ?? 0) * elevationScale + elevationOffset;
    }
  } else {
    const view = new DataView(bytes.buffer, bytes.byteOffset, usable);
    for (let i = 0; i < count; i += 1) {
      heights[i] = view.getUint16(i * 2, true) * elevationScale + elevationOffset;
    }
  }
  return heights;
}

export interface TileDecodeMeta {
  elevationScale: number;
  elevationOffset: number;
}

/**
 * Inflates a `.bin.zlib` tile payload and converts it to metres.
 * Returns a fresh Float32Array of `vertices * vertices` samples, row-major,
 * vertex (i, j) at index i * vertices + j.
 */
export async function decodeTile(
  compressed: ArrayBuffer | Uint8Array,
  meta: TileDecodeMeta,
): Promise<Float32Array> {
  const bytes =
    compressed instanceof Uint8Array
      ? compressed
      : new Uint8Array(compressed);
  const Ctor = getDecompressionStreamCtor();
  const inflater = new Ctor('deflate');
  const inflated = await readAllChunks(
    u8ToReadableStream(bytes).pipeThrough(
      inflater as unknown as ReadableWritablePair<Uint8Array, Uint8Array>,
    ),
  );
  return uint16LeToHeights(inflated, meta.elevationScale, meta.elevationOffset);
}
