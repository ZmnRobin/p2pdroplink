import type { FileMeta } from '@droplink/shared';

export interface Settings {
  serverUrl: string;
  stunUrl: string;
  turnUrl: string;
  turnUsername: string;
  turnCredential: string;
  downloadDir: string;
  maxBufferMB: number;
}

export interface DropLinkApi {
  selectFile(): Promise<{ id: string; meta: FileMeta } | null>;
  onHashProgress(cb: (fraction: number) => void): () => void;
  readChunk(id: string, index: number): Promise<Uint8Array>;
  closeSource(id: string): Promise<void>;
  chooseDirectory(): Promise<string>;
  openSink(meta: FileMeta): Promise<string>;
  sinkHave(id: string): Promise<string>;
  writeChunk(id: string, index: number, data: Uint8Array): Promise<void>;
  commit(id: string): Promise<number[]>;
  finalize(id: string): Promise<{ ok: boolean; path?: string }>;
  closeSink(id: string, keep: boolean): Promise<void>;
  getSettings(): Promise<Settings>;
  saveSettings(s: Settings): Promise<void>;
  chooseDownloadDir(): Promise<string>;
}

declare global {
  interface Window {
    droplink: DropLinkApi;
  }
}
