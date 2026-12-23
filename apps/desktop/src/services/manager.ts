import type { FileMeta } from '@droplink/shared';
import { Snapshot, TransferSession } from './session';

/** The engine supports many sessions; raise this limit to allow parallel transfers. */
const MAX_ACTIVE = 1;
const HISTORY_KEY = 'droplink.history';

export interface HistoryItem {
  id: string;
  name: string;
  size: number;
  role: string;
  state: string;
  at: number;
}

function readHistory(): HistoryItem[] {
  try {
    return JSON.parse(localStorage.getItem(HISTORY_KEY) ?? '[]');
  } catch {
    return [];
  }
}

class TransferManager {
  private sessions = new Map<string, TransferSession>();
  private listeners = new Set<() => void>();
  private history = readHistory();
  private view = { current: null as Snapshot | null, history: this.history };

  subscribe = (cb: () => void) => {
    this.listeners.add(cb);
    return () => {
      this.listeners.delete(cb);
    };
  };

  getView = () => this.view;

  private changed = () => {
    const all = [...this.sessions.values()];
    for (const s of all) {
      const x = s.snapshot;
      if (!s.active && !this.history.some((h) => h.id === `${x.id}:${x.role}`)) {
        const item = {
          id: `${x.id}:${x.role}`,
          name: x.meta.name,
          size: x.meta.size,
          role: x.role,
          state: x.state,
          at: Date.now(),
        };
        this.history = [item, ...this.history].slice(0, 30);
        localStorage.setItem(HISTORY_KEY, JSON.stringify(this.history));
      }
    }
    this.view = { current: all.at(-1)?.snapshot ?? null, history: this.history };
    this.listeners.forEach((cb) => cb());
  };

  private checkLimit() {
    const active = [...this.sessions.values()].filter((s) => s.active).length;
    if (active >= MAX_ACTIVE) throw new Error('Finish or cancel the current transfer first');
  }

  private add(session: TransferSession) {
    this.sessions.set(session.snapshot.id, session);
    this.changed();
  }

  async send(file: { id: string; meta: FileMeta }) {
    this.checkLimit();
    const settings = await window.droplink.getSettings();
    this.add(await TransferSession.send(file, settings, this.changed));
  }

  async join(code: string) {
    this.checkLimit();
    const settings = await window.droplink.getSettings();
    this.add(await TransferSession.join(code, settings, this.changed));
  }

  get(id: string): TransferSession {
    return this.sessions.get(id)!;
  }

  dismiss(id: string) {
    this.sessions.delete(id);
    this.changed();
  }
}

export const manager = new TransferManager();
