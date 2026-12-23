import { contextBridge, ipcRenderer } from 'electron';
import type { DropLinkApi } from '../../src/types';

const call = (channel: string, ...args: unknown[]) => ipcRenderer.invoke(channel, ...args);

const api: DropLinkApi = {
  selectFile: () => call('file:select'),
  onHashProgress: (cb) => {
    const listener = (_: unknown, fraction: number) => cb(fraction);
    ipcRenderer.on('hash-progress', listener);
    return () => ipcRenderer.removeListener('hash-progress', listener);
  },
  readChunk: (id, index) => call('source:read', id, index),
  closeSource: (id) => call('source:close', id),
  chooseDirectory: () => call('dir:choose'),
  openSink: (meta) => call('sink:open', meta),
  sinkHave: (id) => call('sink:have', id),
  writeChunk: (id, index, data) => call('sink:write', id, index, data),
  commit: (id) => call('sink:commit', id),
  finalize: (id) => call('sink:finalize', id),
  closeSink: (id, keep) => call('sink:close', id, keep),
  getSettings: () => call('settings:get'),
  saveSettings: (s) => call('settings:save', s),
  chooseDownloadDir: () => call('settings:downloadDir'),
};

contextBridge.exposeInMainWorld('droplink', api);
