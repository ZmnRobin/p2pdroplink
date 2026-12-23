import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { CODE_ALPHABET, CODE_LENGTH, FileMeta, Role } from '@droplink/shared';

export interface Peer {
  token: string;
  socketId: string | null;
}

export interface Session {
  id: string;
  code: string;
  meta: FileMeta;
  sender: Peer;
  receiver: Peer | null;
  requested: boolean;
  approved: boolean;
  lastSeen: number;
}

/** 32 symbols divide 256 evenly, so there is no modulo bias. */
export const generateCode = (): string =>
  Array.from(randomBytes(CODE_LENGTH), (b) => CODE_ALPHABET[b % 32]).join('');

const newToken = () => randomBytes(32).toString('base64url');

const same = (a: string, b: string) =>
  a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

export class SessionStore {
  private sessions = new Map<string, Session>();

  constructor(
    private waitingTtl = 30 * 60_000,
    private activeTtl = 6 * 60 * 60_000,
    private max = 1000,
  ) {}

  create(meta: FileMeta, socketId: string, now = Date.now()): Session {
    if (this.sessions.size >= this.max) throw new Error('Server is busy, try again later');
    let code = generateCode();
    while (this.sessions.has(code)) code = generateCode();
    const session: Session = {
      id: randomUUID(),
      code,
      meta,
      sender: { token: newToken(), socketId },
      receiver: null,
      requested: false,
      approved: false,
      lastSeen: now,
    };
    this.sessions.set(code, session);
    return session;
  }

  get(code: string): Session | undefined {
    return this.sessions.get(code);
  }

  /** A new receiver may take over only if the previous one is gone, and must be approved again. */
  join(code: string, socketId: string): Session {
    const s = this.sessions.get(code);
    if (!s) throw new Error('Invalid or expired sharing code');
    if (!s.sender.socketId) throw new Error('The sender is offline');
    if (s.receiver?.socketId) throw new Error('This session already has a receiver');
    s.receiver = { token: newToken(), socketId };
    s.requested = false;
    s.approved = false;
    return s;
  }

  rejoin(code: string, token: string, socketId: string): { session: Session; role: Role } {
    const session = this.sessions.get(code);
    if (session) {
      for (const role of ['sender', 'receiver'] as const) {
        const peer = session[role];
        if (peer && same(peer.token, token)) {
          peer.socketId = socketId;
          return { session, role };
        }
      }
    }
    throw new Error('Invalid or expired session');
  }

  find(socketId: string): { session: Session; role: Role } | undefined {
    for (const session of this.sessions.values()) {
      if (session.sender.socketId === socketId) return { session, role: 'sender' };
      if (session.receiver?.socketId === socketId) return { session, role: 'receiver' };
    }
    return undefined;
  }

  delete(code: string): void {
    this.sessions.delete(code);
  }

  sweep(now = Date.now()): Session[] {
    const expired = [...this.sessions.values()].filter(
      (s) => now - s.lastSeen > (s.approved ? this.activeTtl : this.waitingTtl),
    );
    expired.forEach((s) => this.sessions.delete(s.code));
    return expired;
  }
}

/** Fixed-window limiter used to slow down code guessing. */
export class RateLimiter {
  private hits = new Map<string, { count: number; start: number }>();
  constructor(
    private limit: number,
    private windowMs: number,
  ) {}

  allow(key: string, now = Date.now()): boolean {
    const h = this.hits.get(key);
    if (!h || now - h.start > this.windowMs) {
      this.hits.set(key, { count: 1, start: now });
      return true;
    }
    return ++h.count <= this.limit;
  }

  prune(now = Date.now()): void {
    for (const [k, h] of this.hits) if (now - h.start > this.windowMs) this.hits.delete(k);
  }
}
