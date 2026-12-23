import { describe, expect, it } from 'vitest';
import { isValidCode } from '@droplink/shared';
import { generateCode, RateLimiter, SessionStore } from '../src/sessions';

const meta = { name: 'a', size: 1, mime: '', lastModified: 0, sha256: 'a'.repeat(64) };

describe('sessions', () => {
  it('generates valid, distinct codes', () => {
    const codes = Array.from({ length: 1000 }, generateCode);
    expect(codes.every(isValidCode)).toBe(true);
    expect(new Set(codes).size).toBe(1000);
  });
  it('allows one live receiver and re-requires approval for a new one', () => {
    const store = new SessionStore();
    const s = store.create(meta, 'a');
    store.join(s.code, 'b');
    expect(() => store.join(s.code, 'c')).toThrow();
    s.approved = true;
    s.receiver!.socketId = null;
    expect(store.join(s.code, 'c').approved).toBe(false);
  });
  it('rejoins only with the right token', () => {
    const store = new SessionStore();
    const s = store.create(meta, 'a');
    expect(() => store.rejoin(s.code, 'bad', 'x')).toThrow();
    expect(store.rejoin(s.code, s.sender.token, 'x').role).toBe('sender');
  });
  it('expires idle sessions and limits attempts', () => {
    const store = new SessionStore(1000);
    const s = store.create(meta, 'a', 0);
    expect(store.sweep(500)).toHaveLength(0);
    expect(store.sweep(2000)).toHaveLength(1);
    expect(store.get(s.code)).toBeUndefined();
    const limit = new RateLimiter(2, 1000);
    expect([limit.allow('a', 0), limit.allow('a', 1), limit.allow('a', 2)]).toEqual([
      true,
      true,
      false,
    ]);
  });
});
