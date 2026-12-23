/** Binary chunk frame: magic(2) version(1) type(1) transferId(16) index(4) length(4) payload */
export const HEADER_SIZE = 28;
/** Chromium's maximum SCTP message is 256 KiB, so the header must fit inside it. */
export const MAX_MESSAGE_SIZE = 256 * 1024;
export const CHUNK_SIZE = MAX_MESSAGE_SIZE - HEADER_SIZE;
/** Keeps the resume bitmap small enough to send in one control message. */
export const MAX_FILE_SIZE = 256 * 1024 ** 3;
const MAGIC = 0x444c;
const VERSION = 1;

export interface FileMeta {
  name: string;
  size: number;
  mime: string;
  lastModified: number;
  sha256: string;
}

export const chunkCount = (size: number, chunkSize = CHUNK_SIZE): number =>
  Math.ceil(size / chunkSize);

export function chunkLength(index: number, size: number, chunkSize = CHUNK_SIZE): number {
  if (!Number.isInteger(index) || index < 0 || index >= chunkCount(size, chunkSize)) {
    throw new RangeError('Chunk index out of range');
  }
  return Math.min(chunkSize, size - index * chunkSize);
}

function uuidBytes(uuid: string): Uint8Array {
  const hex = uuid.replace(/-/g, '');
  if (!/^[0-9a-f]{32}$/i.test(hex)) throw new Error('Invalid transfer ID');
  return Uint8Array.from({ length: 16 }, (_, i) => parseInt(hex.slice(i * 2, i * 2 + 2), 16));
}

export function encodeChunk(transferId: string, index: number, payload: Uint8Array): ArrayBuffer {
  const out = new ArrayBuffer(HEADER_SIZE + payload.byteLength);
  const view = new DataView(out);
  view.setUint16(0, MAGIC);
  view.setUint8(2, VERSION);
  view.setUint8(3, 1);
  new Uint8Array(out, 4, 16).set(uuidBytes(transferId));
  view.setUint32(20, index);
  view.setUint32(24, payload.byteLength);
  new Uint8Array(out, HEADER_SIZE).set(payload);
  return out;
}

/** Treats the frame as untrusted: checks ID, index and exact expected length. */
export function decodeChunk(
  frame: ArrayBuffer,
  transferId: string,
  fileSize: number,
): { index: number; payload: Uint8Array } {
  if (frame.byteLength < HEADER_SIZE) throw new Error('Frame too short');
  const view = new DataView(frame);
  if (view.getUint16(0) !== MAGIC || view.getUint8(2) !== VERSION || view.getUint8(3) !== 1) {
    throw new Error('Unknown frame');
  }
  const id = new Uint8Array(frame, 4, 16);
  if (!uuidBytes(transferId).every((b, i) => b === id[i])) throw new Error('Wrong transfer ID');
  const index = view.getUint32(20);
  const length = view.getUint32(24);
  if (length !== frame.byteLength - HEADER_SIZE || length !== chunkLength(index, fileSize)) {
    throw new Error('Wrong chunk length');
  }
  return { index, payload: new Uint8Array(frame, HEADER_SIZE, length) };
}

/** Messages sent on the data channel as JSON text. */
export type ControlMessage =
  | { type: 'have'; bitmap: string }
  | { type: 'ack'; indices: number[] }
  | { type: 'pause' }
  | { type: 'resume' }
  | { type: 'cancel' }
  | { type: 'verifying' }
  | { type: 'result'; ok: boolean; error?: string };

export function parseControl(text: string): ControlMessage {
  const m = JSON.parse(text) as ControlMessage;
  switch (m?.type) {
    case 'have':
      if (typeof m.bitmap === 'string') return m;
      break;
    case 'ack':
      if (Array.isArray(m.indices) && m.indices.every((i) => Number.isInteger(i) && i >= 0))
        return m;
      break;
    case 'result':
      if (typeof m.ok === 'boolean') return m;
      break;
    case 'pause':
    case 'resume':
    case 'cancel':
    case 'verifying':
      return m;
  }
  throw new Error('Invalid control message');
}

export function progress(done: number, total: number, bytesPerSecond: number) {
  return {
    percent: total === 0 ? 100 : Math.min(100, (done / total) * 100),
    remaining: Math.max(0, total - done),
    etaSeconds: bytesPerSecond > 0 ? (total - done) / bytesPerSecond : null,
  };
}
