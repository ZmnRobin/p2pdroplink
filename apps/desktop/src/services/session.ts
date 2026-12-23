import { io, Socket } from 'socket.io-client';
import {
  Ack,
  Bitmap,
  canTransition,
  chunkCount,
  chunkLength,
  decodeChunk,
  encodeChunk,
  FileMeta,
  FINAL_STATES,
  parseControl,
  ControlMessage,
  Role,
  TransferState,
} from '@droplink/shared';
import type { Settings } from '../types';

/** Unacknowledged chunks allowed at once (about 32 MB), which bounds memory on both sides. */
const WINDOW = 128;
/** The receiver syncs to disk and acknowledges in batches of this size, or every 500 ms. */
const ACK_BATCH = 64;

const api = () => window.droplink;
const errorText = (e: unknown) =>
  (e instanceof Error ? e.message : String(e)).replace(
    /^Error invoking remote method '[^']+': (Error: )?/,
    '',
  );

export interface Snapshot {
  id: string;
  role: Role;
  state: TransferState;
  meta: FileMeta;
  code: string;
  bytes: number;
  speed: number;
  connection: 'Direct' | 'Relay' | null;
  notice: string | null;
  error: string | null;
  savedTo: string | null;
  pausedByMe: boolean;
}

/** One transfer: its own signaling socket, peer connection, progress and errors. */
export class TransferSession {
  private snap: Snapshot;
  private socket!: Socket;
  private token = '';
  private pc: RTCPeerConnection | null = null;
  private channel: RTCDataChannel | null = null;
  private candidates: RTCIceCandidateInit[] = [];
  private wake: (() => void) | null = null;
  private remotePaused = false;
  private inflight = new Set<number>();
  private acked: Bitmap;
  private sinkId: string | null = null;
  private received: Bitmap;
  private unflushed = 0;
  private inbox: Promise<void> = Promise.resolve();
  private result: ControlMessage | null = null;
  private timers: number[] = [];
  private lastSample = { bytes: 0, at: Date.now() };

  private constructor(
    role: Role,
    meta: FileMeta,
    private settings: Settings,
    private onChange: () => void,
    private sourceId: string | null,
  ) {
    this.snap = {
      id: '',
      role,
      meta,
      state: 'idle',
      code: '',
      bytes: 0,
      speed: 0,
      connection: null,
      notice: null,
      error: null,
      savedTo: null,
      pausedByMe: false,
    };
    this.acked = new Bitmap(chunkCount(meta.size));
    this.received = new Bitmap(chunkCount(meta.size));
  }

  get snapshot(): Snapshot {
    return this.snap;
  }

  get active() {
    return !FINAL_STATES.includes(this.snap.state);
  }

  static async send(
    file: { id: string; meta: FileMeta },
    settings: Settings,
    onChange: () => void,
  ) {
    const s = new TransferSession('sender', file.meta, settings, onChange, file.id);
    try {
      await s.connect();
      const r = await s.emit<{ sessionId: string; code: string; token: string }>('create-session', {
        meta: file.meta,
      });
      s.token = r.token;
      s.update({ id: r.sessionId, code: r.code });
      s.to('waiting_for_receiver');
      return s;
    } catch (e) {
      s.socket?.disconnect();
      throw e;
    }
  }

  static async join(code: string, settings: Settings, onChange: () => void) {
    const empty = { name: '', size: 0, mime: '', lastModified: 0, sha256: '' };
    const s = new TransferSession('receiver', empty, settings, onChange, null);
    try {
      await s.connect();
      const r = await s.emit<{ sessionId: string; token: string; meta: FileMeta }>('join-session', {
        code,
      });
      s.token = r.token;
      s.acked = new Bitmap(chunkCount(r.meta.size));
      s.received = new Bitmap(chunkCount(r.meta.size));
      s.update({ id: r.sessionId, code, meta: r.meta });
      s.to('receiver_connected');
      return s;
    } catch (e) {
      s.socket?.disconnect();
      throw e;
    }
  }

  /** Receiver: prepare the destination (or find a partial download) and ask the sender. */
  async request() {
    try {
      this.sinkId = await api().openSink(this.snap.meta);
      this.received = new Bitmap(this.received.length, await api().sinkHave(this.sinkId));
      this.update({ bytes: this.bytesOf(this.received), error: null });
      this.lastSample.bytes = this.snap.bytes;
      await this.emit('request-transfer');
      this.to('awaiting_approval');
    } catch (e) {
      await this.fail(errorText(e));
    }
  }

  async approve() {
    try {
      this.to('connecting');
      await this.emit('approve-transfer');
    } catch (e) {
      await this.fail(errorText(e));
    }
  }

  async reject() {
    await this.emit('reject-transfer').catch(() => undefined);
    this.to('rejected');
    this.cleanup();
  }

  setPaused(paused: boolean) {
    if (!this.channel) return;
    this.update({ pausedByMe: paused });
    this.control({ type: paused ? 'pause' : 'resume' });
    this.applyPause();
  }

  async cancel() {
    if (!this.active) return;
    this.control({ type: 'cancel' });
    this.to('cancelled');
    await new Promise((r) => setTimeout(r, 200));
    this.cleanup(false);
  }

  private async connect() {
    this.socket = io(this.settings.serverUrl, { transports: ['websocket'], timeout: 8000 });
    await new Promise<void>((resolve, reject) => {
      this.socket.once('connect', () => resolve());
      this.socket.once('connect_error', () =>
        reject(new Error('Cannot reach the signaling server')),
      );
    });
    this.socket.on('connect', () => void this.rejoin());
    this.socket.on('disconnect', () => this.update({ notice: 'Signaling server connection lost' }));
    this.socket.on('receiver-connected', () => {
      // A restarted receiver can join while the old peer link still looks open.
      this.dropPeer();
      this.remotePaused = false;
      if (this.snap.state !== 'waiting_for_receiver') this.to('reconnecting');
      this.to('receiver_connected');
      this.update({ notice: null, connection: null, pausedByMe: false });
    });
    this.socket.on('incoming-transfer-request', () => {
      this.to('awaiting_approval');
      this.notify('Incoming transfer request');
    });
    this.socket.on('transfer-approved', () => this.to('connecting'));
    this.socket.on('transfer-rejected', () => {
      this.to('rejected');
      this.cleanup();
    });
    this.socket.on('peer-ready', () => {
      this.update({ notice: null });
      if (this.snap.role === 'sender' && this.channel?.readyState !== 'open') void this.offer();
    });
    this.socket.on('sdp-offer', ({ data }) => void this.answer(data));
    this.socket.on('sdp-answer', ({ data }) => void this.setRemote(data));
    this.socket.on('ice-candidate', ({ data }) => {
      if (this.pc?.remoteDescription) void this.pc.addIceCandidate(data).catch(() => undefined);
      else this.candidates.push(data);
    });
    this.socket.on('peer-disconnected', ({ left }) => this.peerGone(left));
    this.socket.on('session-expired', () => void this.fail('The sharing code expired'));

    this.timers.push(
      window.setInterval(() => void this.emit('heartbeat').catch(() => undefined), 30_000),
      window.setInterval(() => this.sample(), 500),
      window.setInterval(() => {
        if (this.snap.state === 'reconnecting') {
          void this.emit('reconnect-peer').catch(() => undefined);
        }
      }, 10_000),
    );
  }

  private async emit<T = object>(event: string, body?: object): Promise<T> {
    const r = (await this.socket
      .timeout(10_000)
      .emitWithAck(event, body ?? {})
      .catch(() => {
        throw new Error('The signaling server did not respond');
      })) as Ack<T>;
    if (!r.ok) throw new Error(r.error);
    return r;
  }

  private async rejoin() {
    try {
      await this.emit('rejoin-session', { code: this.snap.code, token: this.token });
      this.update({ notice: null });
    } catch (e) {
      // A live peer link can finish without the signaling server.
      if (this.active && this.channel?.readyState !== 'open') await this.fail(errorText(e));
    }
  }

  private createPeer() {
    this.dropPeer();
    const { stunUrl, turnUrl, turnUsername, turnCredential } = this.settings;
    const iceServers: RTCIceServer[] = [];
    if (stunUrl) iceServers.push({ urls: stunUrl });
    if (turnUrl) {
      iceServers.push({ urls: turnUrl, username: turnUsername, credential: turnCredential });
    }
    const pc = new RTCPeerConnection({ iceServers });
    pc.onicecandidate = (e) => {
      if (e.candidate) {
        void this.emit('ice-candidate', { data: e.candidate.toJSON() }).catch(() => undefined);
      }
    };
    pc.onconnectionstatechange = () => {
      if (pc === this.pc && pc.connectionState === 'failed') {
        this.lost(
          this.settings.turnUrl
            ? 'Connection failed, including the TURN relay. Retrying…'
            : 'No direct connection possible. Retrying… (configure TURN for a relay fallback)',
        );
      }
    };
    this.pc = pc;
    return pc;
  }

  private dropPeer() {
    const { pc, channel } = this;
    this.pc = null;
    this.channel = null;
    this.candidates = [];
    this.inflight.clear();
    this.wake?.();
    channel?.close();
    pc?.close();
  }

  private lost(notice: string) {
    this.dropPeer();
    if (!this.active) return;
    this.to('reconnecting');
    this.update({ notice, pausedByMe: false, connection: null });
    this.remotePaused = false;
    window.setTimeout(() => {
      if (this.snap.state === 'reconnecting') {
        void this.emit('reconnect-peer').catch(() => undefined);
      }
    }, 2000);
  }

  private peerGone(left: boolean) {
    // If only the signaling link dropped, the peer link keeps working.
    if (!this.active || (!left && this.channel?.readyState === 'open')) return;
    if (this.snap.role === 'receiver') {
      if (left) void this.fail('The sender ended the session. The partial download was kept.');
      else this.lost('The sender is offline. Resuming is not possible until they return.');
      return;
    }
    this.dropPeer();
    if (this.snap.state !== 'waiting_for_receiver') {
      if (!canTransition(this.snap.state, 'waiting_for_receiver')) this.to('reconnecting');
      if (left) this.to('waiting_for_receiver');
    }
    this.update({
      notice: left ? 'The receiver left the session' : 'The receiver is offline',
      connection: null,
    });
  }

  private async offer() {
    try {
      const pc = this.createPeer();
      this.to('connecting');
      const channel = pc.createDataChannel('file', { ordered: true });
      this.attach(channel);
      await pc.setLocalDescription(await pc.createOffer());
      await this.emit('sdp-offer', { data: { type: 'offer', sdp: pc.localDescription!.sdp } });
    } catch (e) {
      this.lost(errorText(e));
    }
  }

  private async answer(offer: RTCSessionDescriptionInit) {
    try {
      const pc = this.createPeer();
      if (this.active) this.to('connecting');
      pc.ondatachannel = (e) => this.attach(e.channel);
      await this.setRemote(offer);
      await pc.setLocalDescription(await pc.createAnswer());
      await this.emit('sdp-answer', { data: { type: 'answer', sdp: pc.localDescription!.sdp } });
    } catch (e) {
      this.lost(errorText(e));
    }
  }

  private async setRemote(description: RTCSessionDescriptionInit) {
    const pc = this.pc;
    if (!pc) return;
    await pc.setRemoteDescription(description);
    for (const c of this.candidates.splice(0)) await pc.addIceCandidate(c).catch(() => undefined);
  }

  private attach(channel: RTCDataChannel) {
    this.channel = channel;
    channel.binaryType = 'arraybuffer';
    channel.bufferedAmountLowThreshold = (this.settings.maxBufferMB * 1024 * 1024) / 2;
    channel.onbufferedamountlow = () => this.wake?.();
    channel.onopen = () => {
      this.update({ notice: null });
      this.to('transferring');
      void this.detectRoute();
      if (this.snap.role === 'receiver') {
        if (this.result) return this.control(this.result);
        // Anything received but not yet committed will be sent again.
        this.inbox = this.inbox.then(async () => {
          try {
            await this.flush(false);
            this.control({ type: 'have', bitmap: this.received.toBase64() });
            await this.verifyIfComplete();
          } catch (e) {
            await this.fail(errorText(e));
          }
        });
      }
    };
    channel.onclose = () => {
      if (channel === this.channel) this.lost('Peer connection lost. Reconnecting…');
    };
    channel.onmessage = (e) => {
      if (typeof e.data === 'string') {
        try {
          this.onControl(parseControl(e.data));
        } catch (err) {
          void this.fail(errorText(err));
        }
      } else if (this.snap.role === 'receiver') {
        this.inbox = this.inbox.then(() => this.onChunk(e.data as ArrayBuffer));
      }
    };
  }

  private onControl(m: ControlMessage) {
    const sender = this.snap.role === 'sender';
    if (m.type === 'pause' || m.type === 'resume') {
      this.remotePaused = m.type === 'pause';
      this.applyPause();
    } else if (m.type === 'cancel') {
      this.to('cancelled');
      this.update({ notice: 'The other side cancelled the transfer' });
      this.cleanup(true);
    } else if (m.type === 'have' && sender) {
      this.acked = new Bitmap(this.acked.length, m.bitmap);
      this.update({ bytes: this.bytesOf(this.acked) });
      this.lastSample.bytes = this.snap.bytes;
      void this.pump(this.channel!);
    } else if (m.type === 'ack' && sender) {
      let bytes = this.snap.bytes;
      for (const i of m.indices) {
        if (this.acked.set(i)) bytes += chunkLength(i, this.snap.meta.size);
        this.inflight.delete(i);
      }
      this.snap = { ...this.snap, bytes };
      this.wake?.();
    } else if (m.type === 'verifying' && sender) {
      this.to('verifying');
    } else if (m.type === 'result') {
      if (m.ok && sender) {
        this.update({ bytes: this.snap.meta.size });
        this.to('completed');
        this.notify('Transfer complete and verified');
        this.cleanup();
      } else if (!m.ok) {
        void this.fail(m.error ?? 'The other side reported an error', false);
      }
    }
  }

  private async pump(channel: RTCDataChannel) {
    const max = this.settings.maxBufferMB * 1024 * 1024;
    const current = () => channel === this.channel && channel.readyState === 'open' && this.active;
    try {
      for (let i = 0; i < this.acked.length; i++) {
        if (this.acked.has(i)) continue;
        while (
          current() &&
          (this.snap.pausedByMe ||
            this.remotePaused ||
            this.inflight.size >= WINDOW ||
            channel.bufferedAmount > max)
        ) {
          await new Promise<void>((resolve) => (this.wake = resolve));
        }
        if (!current()) return;
        const data = await api().readChunk(this.sourceId!, i);
        if (!current()) return;
        this.inflight.add(i);
        channel.send(encodeChunk(this.snap.id, i, data));
      }
    } catch (e) {
      if (current()) await this.fail(errorText(e));
    }
  }

  private async onChunk(frame: ArrayBuffer) {
    if (!this.active || !this.sinkId) return;
    try {
      const { index, payload } = decodeChunk(frame, this.snap.id, this.snap.meta.size);
      if (this.received.has(index)) return;
      await api().writeChunk(this.sinkId, index, payload);
      this.snap = { ...this.snap, bytes: this.snap.bytes + payload.length };
      this.unflushed++;
      const last = this.snap.bytes >= this.snap.meta.size;
      if (this.unflushed >= ACK_BATCH || last) await this.flush(true);
      else if (this.unflushed === 1) {
        window.setTimeout(() => {
          this.inbox = this.inbox.then(() =>
            this.flush(true).catch((e) => this.fail(errorText(e))),
          );
        }, 500);
      }
      if (last) await this.verifyIfComplete();
    } catch (e) {
      if (this.active) await this.fail(errorText(e));
    }
  }

  private async flush(acknowledge: boolean) {
    if (!this.sinkId || !this.unflushed || !this.active) return;
    const indices = await api().commit(this.sinkId);
    this.unflushed = 0;
    indices.forEach((i) => this.received.set(i));
    if (acknowledge && indices.length) this.control({ type: 'ack', indices });
  }

  private async verifyIfComplete() {
    if (!this.sinkId || this.received.count !== this.received.length || !this.active) return;
    this.to('verifying');
    this.control({ type: 'verifying' });
    const sinkId = this.sinkId;
    this.sinkId = null;
    const r = await api().finalize(sinkId);
    this.result = r.ok
      ? { type: 'result', ok: true }
      : { type: 'result', ok: false, error: 'SHA-256 mismatch: the file is corrupted' };
    this.control(this.result);
    if (!r.ok) return this.fail('SHA-256 mismatch: the file is corrupted', false);
    this.update({ bytes: this.snap.meta.size, savedTo: r.path ?? null, notice: null });
    this.to('completed');
    this.notify('Download complete and verified');
  }

  private control(m: ControlMessage) {
    if (this.channel?.readyState === 'open') this.channel.send(JSON.stringify(m));
  }

  private applyPause() {
    const paused = this.snap.pausedByMe || this.remotePaused;
    this.to(paused ? 'paused' : 'transferring');
    this.update({ notice: this.remotePaused ? 'Paused by the other side' : null });
    this.wake?.();
  }

  private async detectRoute() {
    const pc = this.pc;
    if (!pc) return;
    const stats = await pc.getStats();
    stats.forEach((report) => {
      if (report.type !== 'transport' || !report.selectedCandidatePairId) return;
      const pair = stats.get(report.selectedCandidatePairId);
      const relay = [pair?.localCandidateId, pair?.remoteCandidateId].some(
        (id) => stats.get(id)?.candidateType === 'relay',
      );
      this.update({ connection: relay ? 'Relay' : 'Direct' });
    });
  }

  private bytesOf(map: Bitmap) {
    let bytes = 0;
    for (let i = 0; i < map.length; i++) {
      if (map.has(i)) bytes += chunkLength(i, this.snap.meta.size);
    }
    return bytes;
  }

  private sample() {
    const now = Date.now();
    const rate =
      ((this.snap.bytes - this.lastSample.bytes) * 1000) / Math.max(1, now - this.lastSample.at);
    this.lastSample = { bytes: this.snap.bytes, at: now };
    const speed =
      this.snap.state === 'transferring' ? this.snap.speed * 0.6 + Math.max(0, rate) * 0.4 : 0;
    this.update({ speed });
  }

  private to(state: TransferState) {
    if (state !== this.snap.state && canTransition(this.snap.state, state)) this.update({ state });
  }

  private update(patch: Partial<Snapshot>) {
    this.snap = { ...this.snap, ...patch };
    this.onChange();
  }

  private notify(body: string) {
    new Notification('DropLink', { body });
  }

  private async fail(message: string, tellPeer = true) {
    if (!this.active) return;
    if (tellPeer) this.control({ type: 'result', ok: false, error: message });
    this.update({ error: message, speed: 0 });
    this.to('failed');
    await new Promise((r) => setTimeout(r, 200));
    this.cleanup(true);
  }

  /** keepPartial preserves an unfinished download for a later resume. */
  private cleanup(keepPartial = true) {
    this.timers.forEach(clearInterval);
    this.dropPeer();
    this.socket.off();
    if (this.socket.connected) {
      this.socket.emit('leave-session', {}, () => this.socket.disconnect());
      window.setTimeout(() => this.socket.disconnect(), 1000);
    } else this.socket.disconnect();
    if (this.sourceId) void api().closeSource(this.sourceId);
    if (this.sinkId) void api().closeSink(this.sinkId, keepPartial);
    this.sinkId = null;
    this.onChange();
  }
}
