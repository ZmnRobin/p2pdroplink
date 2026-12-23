import { FileMeta, MAX_FILE_SIZE } from './protocol';

/** No I, L, O or U, so codes are easy to read aloud. */
export const CODE_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
export const CODE_LENGTH = 8;

export const normalizeCode = (input: string): string =>
  input.toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');

export const isValidCode = (code: unknown): code is string =>
  typeof code === 'string' &&
  code.length === CODE_LENGTH &&
  [...code].every((c) => CODE_ALPHABET.includes(c));

export type Role = 'sender' | 'receiver';

export type Ack<T = object> = ({ ok: true } & T) | { ok: false; error: string };

export const SIGNAL_EVENTS = ['sdp-offer', 'sdp-answer', 'ice-candidate'] as const;
export type SignalEvent = (typeof SIGNAL_EVENTS)[number];

export function isFileMeta(v: unknown): v is FileMeta {
  const m = v as FileMeta;
  return (
    !!m &&
    typeof m.name === 'string' &&
    m.name.length > 0 &&
    m.name.length <= 255 &&
    !/[\\/\u0000-\u001f]/.test(m.name) &&
    Number.isSafeInteger(m.size) &&
    m.size >= 0 &&
    m.size <= MAX_FILE_SIZE &&
    typeof m.mime === 'string' &&
    m.mime.length <= 100 &&
    Number.isFinite(m.lastModified) &&
    typeof m.sha256 === 'string' &&
    /^[0-9a-f]{64}$/.test(m.sha256)
  );
}

export function isSignalData(event: SignalEvent, data: unknown): boolean {
  const d = data as Record<string, unknown>;
  if (!d || typeof d !== 'object') return false;
  if (event === 'ice-candidate') {
    return typeof d.candidate === 'string' && d.candidate.length < 2048;
  }
  return (
    d.type === (event === 'sdp-offer' ? 'offer' : 'answer') &&
    typeof d.sdp === 'string' &&
    d.sdp.length < 100_000
  );
}
