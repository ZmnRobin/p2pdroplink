import {
  ConnectedSocket,
  MessageBody,
  OnGatewayDisconnect,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import type { Server, Socket } from 'socket.io';
import { Ack, isFileMeta, isSignalData, isValidCode, SignalEvent } from '@droplink/shared';
import { RateLimiter, Session, SessionStore } from './sessions';

type Body = Record<string, unknown> | undefined;

function guard<T extends object>(fn: () => T): Ack<T> {
  try {
    return { ok: true, ...fn() };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : 'Request failed' };
  }
}

@WebSocketGateway({ maxHttpBufferSize: 200_000, cors: { origin: '*' } })
export class SignalingGateway implements OnGatewayDisconnect {
  @WebSocketServer() server!: Server;
  private store = new SessionStore();
  private joins = new RateLimiter(10, 60_000);
  private creates = new RateLimiter(20, 60_000);

  constructor() {
    setInterval(() => {
      for (const s of this.store.sweep()) this.toBoth(s, 'session-expired', {});
      this.joins.prune();
      this.creates.prune();
    }, 30_000).unref();
  }

  @SubscribeMessage('create-session')
  create(@ConnectedSocket() c: Socket, @MessageBody() body: Body) {
    return guard(() => {
      this.limit(this.creates, c);
      const meta = body?.meta;
      if (!isFileMeta(meta)) throw new Error('Invalid file metadata');
      this.leaveCurrent(c);
      // Copy known fields only, so nothing else is stored or forwarded.
      const { name, size, mime, lastModified, sha256 } = meta;
      const s = this.store.create({ name, size, mime, lastModified, sha256 }, c.id);
      return { sessionId: s.id, code: s.code, token: s.sender.token };
    });
  }

  @SubscribeMessage('join-session')
  join(@ConnectedSocket() c: Socket, @MessageBody() body: Body) {
    return guard(() => {
      this.limit(this.joins, c);
      if (!isValidCode(body?.code)) throw new Error('Invalid sharing code');
      this.leaveCurrent(c);
      const s = this.store.join(body.code, c.id);
      this.to(s.sender.socketId, 'receiver-connected', {});
      return { sessionId: s.id, code: s.code, token: s.receiver!.token, meta: s.meta };
    });
  }

  @SubscribeMessage('rejoin-session')
  rejoin(@ConnectedSocket() c: Socket, @MessageBody() body: Body) {
    return guard(() => {
      this.limit(this.joins, c);
      if (!isValidCode(body?.code) || typeof body.token !== 'string') {
        throw new Error('Invalid session');
      }
      const { session } = this.store.rejoin(body.code, body.token, c.id);
      // Delayed so the ack reaches the client before peer events.
      setImmediate(() => this.ready(session));
      return {};
    });
  }

  @SubscribeMessage('request-transfer')
  request(@ConnectedSocket() c: Socket) {
    return guard(() => {
      const s = this.require(c, 'receiver');
      s.requested = true;
      this.to(s.sender.socketId, 'incoming-transfer-request', {});
      return {};
    });
  }

  @SubscribeMessage('approve-transfer')
  approve(@ConnectedSocket() c: Socket) {
    return guard(() => {
      const s = this.require(c, 'sender');
      if (!s.requested || !s.receiver?.socketId) throw new Error('No pending request');
      s.approved = true;
      this.to(s.receiver.socketId, 'transfer-approved', {});
      setImmediate(() => this.ready(s));
      return {};
    });
  }

  @SubscribeMessage('reject-transfer')
  reject(@ConnectedSocket() c: Socket) {
    return guard(() => {
      const s = this.require(c, 'sender');
      this.to(s.receiver?.socketId, 'transfer-rejected', {});
      s.receiver = null;
      s.requested = false;
      return {};
    });
  }

  /** Either side asks for a fresh WebRTC negotiation after the peer link fails. */
  @SubscribeMessage('reconnect-peer')
  reconnect(@ConnectedSocket() c: Socket) {
    return guard(() => {
      const found = this.store.find(c.id);
      if (!found) throw new Error('Not in a session');
      this.ready(found.session);
      return {};
    });
  }

  @SubscribeMessage('sdp-offer')
  offer(@ConnectedSocket() c: Socket, @MessageBody() body: Body) {
    return this.relay(c, 'sdp-offer', body);
  }

  @SubscribeMessage('sdp-answer')
  answer(@ConnectedSocket() c: Socket, @MessageBody() body: Body) {
    return this.relay(c, 'sdp-answer', body);
  }

  @SubscribeMessage('ice-candidate')
  ice(@ConnectedSocket() c: Socket, @MessageBody() body: Body) {
    return this.relay(c, 'ice-candidate', body);
  }

  @SubscribeMessage('heartbeat')
  heartbeat(@ConnectedSocket() c: Socket) {
    return guard(() => {
      const found = this.store.find(c.id);
      // A waiting, unapproved session keeps its original expiry.
      if (found?.session.approved) found.session.lastSeen = Date.now();
      return {};
    });
  }

  @SubscribeMessage('leave-session')
  leave(@ConnectedSocket() c: Socket) {
    return guard(() => {
      this.leaveCurrent(c);
      return {};
    });
  }

  handleDisconnect(c: Socket) {
    const found = this.store.find(c.id);
    if (!found) return;
    const { session, role } = found;
    session[role]!.socketId = null;
    const other = role === 'sender' ? session.receiver : session.sender;
    this.to(other?.socketId, 'peer-disconnected', { left: false });
  }

  private leaveCurrent(c: Socket) {
    const found = this.store.find(c.id);
    if (!found) return;
    const { session, role } = found;
    if (role === 'sender') {
      this.to(session.receiver?.socketId, 'peer-disconnected', { left: true });
      this.store.delete(session.code);
    } else {
      session.receiver = null;
      session.requested = false;
      session.approved = false;
      this.to(session.sender.socketId, 'peer-disconnected', { left: true });
    }
  }

  private relay(c: Socket, event: SignalEvent, body: Body) {
    return guard(() => {
      const found = this.store.find(c.id);
      if (!found?.session.approved) throw new Error('Transfer is not approved');
      const { session, role } = found;
      if (
        (event === 'sdp-offer' && role !== 'sender') ||
        (event === 'sdp-answer' && role !== 'receiver') ||
        !isSignalData(event, body?.data)
      ) {
        throw new Error('Invalid signal');
      }
      const other = role === 'sender' ? session.receiver : session.sender;
      this.to(other?.socketId, event, { data: body!.data });
      return {};
    });
  }

  private ready(s: Session) {
    if (s.approved && s.sender.socketId && s.receiver?.socketId) {
      this.to(s.receiver.socketId, 'peer-ready', {});
      this.to(s.sender.socketId, 'peer-ready', {});
    }
  }

  private require(c: Socket, role: 'sender' | 'receiver'): Session {
    const found = this.store.find(c.id);
    if (found?.role !== role) throw new Error('Not allowed');
    return found.session;
  }

  private limit(limiter: RateLimiter, c: Socket) {
    if (!limiter.allow(c.handshake.address)) throw new Error('Too many attempts, wait a minute');
  }

  private to(socketId: string | null | undefined, event: string, data: object) {
    if (socketId) this.server.to(socketId).emit(event, data);
  }

  private toBoth(s: Session, event: string, data: object) {
    this.to(s.sender.socketId, event, data);
    this.to(s.receiver?.socketId, event, data);
  }
}
