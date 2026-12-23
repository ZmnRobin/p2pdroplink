// Runs the signaling server and two real app instances on this computer.
// Usage: pnpm build && node apps/desktop/tests/e2e.mjs   (FILE_MB sets the size)
import { execSync, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdtemp, open, readdir, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron } from 'playwright-core';

const desktop = join(dirname(fileURLToPath(import.meta.url)), '..');
const electronPath = createRequire(import.meta.url)('electron');
const MB = Number(process.env.FILE_MB ?? 300);
const PORT = 3999;
const work = await mkdtemp(join(tmpdir(), 'droplink-e2e-'));
const out = await mkdtemp(join(work, 'out-'));
const input = join(work, 'input.bin');
const handle = await open(input, 'w');
for (let i = 0; i < MB; i++) await handle.write(randomBytes(1024 * 1024));
await handle.close();

const server = spawn('node', [join(desktop, '../signaling-server/dist/main.js')], {
  env: { ...process.env, PORT: String(PORT) },
  stdio: 'ignore',
});

async function launch(name, extra) {
  const app = await _electron.launch({
    executablePath: electronPath,
    args: [desktop, ...(process.getuid?.() === 0 ? ['--no-sandbox'] : [])],
    env: {
      ...process.env,
      DROPLINK_SERVER_URL: `http://localhost:${PORT}`,
      DROPLINK_USER_DATA: join(work, name),
      DROPLINK_STUN_URL: '',
      ...extra,
    },
  });
  const page = await app.firstWindow();
  page.on('pageerror', (e) => console.log(name, 'page error:', e.message));
  return { app, page };
}

const click = (p, name) => p.getByRole('button', { name, exact: true }).first().click();
const state = (p, text) =>
  p.getByTestId('state').filter({ hasText: text }).waitFor({ timeout: 600_000 });

async function joinAndDownload(receiver, sender, code) {
  await click(receiver.page, 'Receive File');
  await receiver.page.getByPlaceholder('Sharing code').fill(code);
  await click(receiver.page, 'Join session');
  await click(receiver.page, 'Download');
  await click(sender.page, 'Approve');
}

const sha = async (path) => {
  const h = createHash('sha256');
  for await (const c of createReadStream(path)) h.update(c);
  return h.digest('hex');
};

let sender;
let receiver;
// Peak memory of all Electron processes, sampled once a second (Linux only).
let peak = 0;
const memory = setInterval(() => {
  try {
    const rss = execSync('ps -C electron -o rss=').toString().trim().split('\n');
    peak = Math.max(
      peak,
      rss.reduce((n, v) => n + Number(v), 0),
    );
  } catch {
    // ps is unavailable
  }
}, 1000);

try {
  await new Promise((r) => setTimeout(r, 1500));
  sender = await launch('sender', { DROPLINK_TEST_FILE: input });
  receiver = await launch('receiver', { DROPLINK_TEST_DIR: out });
  await click(sender.page, 'Send File');
  await click(sender.page, 'Select file');
  await click(sender.page, 'Generate sharing code');
  const code = await sender.page.getByTestId('code').textContent();
  await receiver.page.getByRole('button', { name: 'Settings', exact: true }).waitFor();

  await click(receiver.page, 'Receive File');
  await receiver.page.getByPlaceholder('Sharing code').fill(code);
  await click(receiver.page, 'Join session');
  await click(receiver.page, 'Choose folder');
  await click(receiver.page, 'Download');
  await click(sender.page, 'Approve');
  await state(receiver.page, 'transferring');
  console.log('connection:', await receiver.page.getByTestId('connection').textContent());

  await click(receiver.page, 'Pause');
  await state(sender.page, 'paused');
  await click(receiver.page, 'Resume');
  await state(sender.page, /transferring|verifying|completed/);
  console.log('pause/resume ok');

  // Kill the receiver mid-transfer, restart it and resume with the same code.
  await receiver.page.waitForFunction(
    () => /(^|\s)([1-9]\d)\.\d%/.test(document.body.innerText),
    null,
    { polling: 20 },
  );
  receiver.app.process().kill('SIGKILL');
  console.log('receiver killed; partial files:', (await readdir(out)).length);
  await new Promise((r) => setTimeout(r, 1500));
  const manifest = (await readdir(out)).find((f) => f.endsWith('manifest.json'));
  const { bitmap } = JSON.parse(await readFile(join(out, manifest), 'utf8'));
  const saved = [...Buffer.from(bitmap, 'base64')].reduce(
    (n, b) => n + b.toString(2).split('1').length - 1,
    0,
  );
  console.log(`chunks safely on disk before resume: ${saved}`);
  receiver = await launch('receiver', { DROPLINK_TEST_DIR: out });
  const started = Date.now();
  await click(receiver.page, 'Receive File');
  await receiver.page.getByPlaceholder('Sharing code').fill(code);
  await click(receiver.page, 'Join session');
  await click(receiver.page, 'Choose folder');
  await click(receiver.page, 'Download');
  console.log(
    'before resume:',
    await receiver.page
      .getByText(/% ·|Waiting for/)
      .first()
      .textContent(),
  );
  await click(sender.page, 'Approve');
  await state(receiver.page, 'completed');
  await state(sender.page, 'completed');
  console.log(`finished ${((Date.now() - started) / 1000).toFixed(1)}s after restart`);

  const files = await readdir(out);
  const ok = files.length === 1 && (await sha(join(out, files[0]))) === (await sha(input));
  if (!ok) throw new Error(`Output mismatch: ${files}`);
  console.log(`peak memory, both apps together: ${Math.round(peak / 1024)} MB`);
  console.log(`PASS: ${MB} MB transferred, SHA-256 matches`);
} catch (e) {
  process.exitCode = 1;
  console.log('FAIL', e.message);
  for (const [n, x] of [
    ['sender', sender],
    ['receiver', receiver],
  ]) {
    console.log(
      n,
      await x?.page
        .locator('main')
        .innerText()
        .catch(() => 'n/a'),
    );
  }
} finally {
  clearInterval(memory);
  await sender?.app.close().catch(() => {});
  await receiver?.app.close().catch(() => {});
  server.kill();
  await rm(work, { recursive: true, force: true });
}
