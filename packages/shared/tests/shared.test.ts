import { describe, expect, it } from 'vitest';
import * as s from '../src';

const id = '123e4567-e89b-42d3-a456-426614174000';

describe('chunking', () => {
  it('covers the whole file, including a 30 GB one', () => {
    const size = 30 * 1024 ** 3;
    const n = s.chunkCount(size);
    expect((n - 1) * s.CHUNK_SIZE + s.chunkLength(n - 1, size)).toBe(size);
    expect(() => s.chunkLength(n, size)).toThrow();
    expect(s.chunkCount(0)).toBe(0);
  });
  it('round-trips a frame within the message limit', () => {
    const payload = new Uint8Array(s.CHUNK_SIZE).fill(7);
    const frame = s.encodeChunk(id, 0, payload);
    expect(frame.byteLength).toBe(s.MAX_MESSAGE_SIZE);
    const out = s.decodeChunk(frame, id, s.CHUNK_SIZE + 1);
    expect(out.index).toBe(0);
    expect(out.payload).toEqual(payload);
  });
  it('rejects wrong ID, index and length', () => {
    const frame = s.encodeChunk(id, 1, new Uint8Array(5));
    const size = s.CHUNK_SIZE + 5;
    expect(() => s.decodeChunk(frame, id.replace('1', '2'), size)).toThrow();
    expect(() => s.decodeChunk(frame, id, size + 1)).toThrow();
    expect(() => s.decodeChunk(frame, id, 10)).toThrow();
  });
});

describe('resume bitmap', () => {
  it('round-trips and counts once', () => {
    const b = new s.Bitmap(20);
    expect(b.set(3)).toBe(true);
    expect(b.set(3)).toBe(false);
    b.set(19);
    const c = new s.Bitmap(20, b.toBase64());
    expect([c.count, c.has(3), c.has(19), c.has(4)]).toEqual([2, true, true, false]);
    expect(() => b.set(20)).toThrow();
  });
});

describe('states, progress, validation', () => {
  it('allows only legal transitions', () => {
    expect(s.canTransition('transferring', 'verifying')).toBe(true);
    expect(s.canTransition('awaiting_approval', 'transferring')).toBe(false);
    expect(s.canTransition('completed', 'failed')).toBe(false);
  });
  it('calculates progress', () => {
    expect(s.progress(50, 100, 10)).toEqual({ percent: 50, remaining: 50, etaSeconds: 5 });
    expect(s.progress(0, 100, 0).etaSeconds).toBeNull();
  });
  it('validates codes and metadata', () => {
    expect(s.isValidCode(s.normalizeCode('abcd-efgh'))).toBe(true);
    expect(s.isValidCode('ABC')).toBe(false);
    const meta = { name: 'a.bin', size: 1, mime: '', lastModified: 0, sha256: 'a'.repeat(64) };
    expect(s.isFileMeta(meta)).toBe(true);
    expect(s.isFileMeta({ ...meta, name: '../a' })).toBe(false);
    expect(s.isFileMeta({ ...meta, size: -1 })).toBe(false);
    expect(s.isSignalData('sdp-offer', { type: 'answer', sdp: '' })).toBe(false);
  });
});
