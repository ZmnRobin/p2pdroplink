import { app, BrowserWindow, dialog, ipcMain, safeStorage, shell } from 'electron';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isFileMeta } from '@droplink/shared';
import type { Settings } from '../../src/types';
import { SinkFile, SourceFile } from './files';

const sources = new Map<string, SourceFile>();
const sinks = new Map<string, SinkFile>();
let chosenDir: string | null = null;
let win: BrowserWindow;

// Test hooks replace the native dialogs. They are ignored in packaged builds.
const testEnv = (name: string) => (app.isPackaged ? undefined : process.env[name]);
if (testEnv('DROPLINK_USER_DATA')) app.setPath('userData', testEnv('DROPLINK_USER_DATA')!);

const settingsPath = () => join(app.getPath('userData'), 'settings.json');

async function loadSettings(): Promise<Settings> {
  const defaults: Settings = {
    serverUrl: process.env.DROPLINK_SERVER_URL ?? 'http://localhost:3001',
    stunUrl: process.env.DROPLINK_STUN_URL ?? 'stun:stun.l.google.com:19302',
    turnUrl: process.env.DROPLINK_TURN_URL ?? '',
    turnUsername: process.env.DROPLINK_TURN_USERNAME ?? '',
    turnCredential: process.env.DROPLINK_TURN_CREDENTIAL ?? '',
    downloadDir: app.getPath('downloads'),
    maxBufferMB: 8,
  };
  try {
    const saved = JSON.parse(await readFile(settingsPath(), 'utf8'));
    if (saved.encrypted) {
      saved.turnCredential = safeStorage.decryptString(Buffer.from(saved.turnCredential, 'base64'));
    }
    delete saved.encrypted;
    return { ...defaults, ...saved };
  } catch {
    return defaults;
  }
}

async function saveSettings(input: unknown) {
  const s = input as Settings;
  const current = await loadSettings();
  const text = [s?.serverUrl, s?.stunUrl, s?.turnUrl, s?.turnUsername, s?.turnCredential];
  if (!text.every((v) => typeof v === 'string' && v.length < 500)) throw new Error('Bad settings');
  if (!/^https?:\/\/\S+$/.test(s.serverUrl)) throw new Error('Server URL must be http(s)://');
  if (s.stunUrl && !/^stuns?:\S+$/.test(s.stunUrl)) throw new Error('STUN URL must be stun:');
  if (s.turnUrl && !/^turns?:\S+$/.test(s.turnUrl)) throw new Error('TURN URL must be turn:');
  const maxBufferMB = Math.min(64, Math.max(1, Math.floor(Number(s.maxBufferMB) || 8)));
  const encrypted = !!s.turnCredential && safeStorage.isEncryptionAvailable();
  await writeFile(
    settingsPath(),
    JSON.stringify({
      serverUrl: s.serverUrl,
      stunUrl: s.stunUrl,
      turnUrl: s.turnUrl,
      turnUsername: s.turnUsername,
      turnCredential: encrypted
        ? safeStorage.encryptString(s.turnCredential).toString('base64')
        : s.turnCredential,
      encrypted,
      maxBufferMB,
      downloadDir: current.downloadDir,
    }),
    { mode: 0o600 },
  );
}

function get<T>(map: Map<string, T>, id: unknown): T {
  const item = typeof id === 'string' ? map.get(id) : undefined;
  if (!item) throw new Error('Unknown file handle');
  return item;
}

function handle(channel: string, fn: (...args: unknown[]) => unknown) {
  ipcMain.handle(channel, (event, ...args) => {
    if (event.senderFrame !== win.webContents.mainFrame) throw new Error('Forbidden');
    return fn(...args);
  });
}

async function pickDirectory(): Promise<string | null> {
  const test = testEnv('DROPLINK_TEST_DIR');
  if (test) return test;
  const r = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'] });
  return r.canceled ? null : r.filePaths[0];
}

function registerIpc() {
  handle('file:select', async () => {
    let path = testEnv('DROPLINK_TEST_FILE');
    if (!path) {
      const r = await dialog.showOpenDialog(win, { properties: ['openFile'] });
      if (r.canceled) return null;
      path = r.filePaths[0];
    }
    let last = 0;
    const source = await SourceFile.open(path, (done, total) => {
      if (Date.now() - last < 200) return;
      last = Date.now();
      win.webContents.send('hash-progress', total ? done / total : 1);
    });
    const id = randomUUID();
    sources.set(id, source);
    return { id, meta: source.meta };
  });
  handle('source:read', (id, index) => get(sources, id).read(index as number));
  handle('source:close', async (id) => {
    await sources.get(id as string)?.close();
    sources.delete(id as string);
  });

  handle('dir:choose', async () => {
    chosenDir = (await pickDirectory()) ?? chosenDir;
    return chosenDir ?? (await loadSettings()).downloadDir;
  });
  handle('sink:open', async (meta) => {
    if (!isFileMeta(meta)) throw new Error('Invalid file metadata');
    const sink = await SinkFile.open(chosenDir ?? (await loadSettings()).downloadDir, meta);
    const id = randomUUID();
    sinks.set(id, sink);
    return id;
  });
  handle('sink:have', (id) => get(sinks, id).done.toBase64());
  handle('sink:write', (id, index, data) => {
    if (!(data instanceof Uint8Array)) throw new Error('Invalid data');
    return get(sinks, id).write(index as number, data);
  });
  handle('sink:commit', (id) => get(sinks, id).commit());
  handle('sink:finalize', async (id) => {
    const result = await get(sinks, id).finalize();
    sinks.delete(id as string);
    return result;
  });
  handle('sink:close', async (id, keep) => {
    await sinks.get(id as string)?.close(keep === true);
    sinks.delete(id as string);
  });

  handle('settings:get', loadSettings);
  handle('settings:save', saveSettings);
  handle('settings:downloadDir', async () => {
    const dir = await pickDirectory();
    if (dir) {
      const s = await loadSettings();
      await saveSettings(s);
      const raw = JSON.parse(await readFile(settingsPath(), 'utf8'));
      await writeFile(settingsPath(), JSON.stringify({ ...raw, downloadDir: dir }));
    }
    return (await loadSettings()).downloadDir;
  });
}

void app.whenReady().then(async () => {
  registerIpc();
  win = new BrowserWindow({
    width: 960,
    height: 700,
    title: 'DropLink',
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // Transfers must keep running at full speed when the window is hidden.
      backgroundThrottling: false,
    },
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) void shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  await win.loadFile(join(__dirname, 'renderer/index.html'));
});

app.on('window-all-closed', () => app.quit());
