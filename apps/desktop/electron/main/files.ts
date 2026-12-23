import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { FileHandle, open, readFile, rename, rm, stat, statfs, access } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';
import { Bitmap, CHUNK_SIZE, chunkCount, chunkLength, FileMeta } from '@droplink/shared';

export async function hashFile(path: string, onProgress?: (bytes: number) => void) {
  const hash = createHash('sha256');
  let done = 0;
  for await (const chunk of createReadStream(path, { highWaterMark: 1024 * 1024 })) {
    hash.update(chunk as Buffer);
    done += (chunk as Buffer).length;
    onProgress?.(done);
  }
  return hash.digest('hex');
}

/** Makes a peer-supplied name safe to use on Windows, macOS and Linux. */
export function safeName(name: string): string {
  let n = basename(name.replace(/\\/g, '/'))
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
    .replace(/[. ]+$/, '');
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(n)) n = `_${n}`;
  if (!n || n === '.' || n === '..') n = 'download';
  const ext = extname(n).slice(0, 20);
  return n.length > 120 ? n.slice(0, 120 - ext.length) + ext : n;
}

async function exists(path: string) {
  return access(path).then(
    () => true,
    () => false,
  );
}

async function freePath(dir: string, name: string) {
  const ext = extname(name);
  const stem = name.slice(0, name.length - ext.length);
  let path = join(dir, name);
  for (let i = 1; await exists(path); i++) path = join(dir, `${stem} (${i})${ext}`);
  return path;
}

async function writeAll(handle: FileHandle, data: Uint8Array, position: number) {
  let done = 0;
  while (done < data.length) {
    const { bytesWritten } = await handle.write(data, done, data.length - done, position + done);
    done += bytesWritten;
  }
}

interface Source {
  path: string;
  handle: FileHandle;
  size: number;
  mtimeMs: number;
}

export class SourceFile {
  private constructor(
    private src: Source,
    readonly meta: FileMeta,
  ) {}

  static async open(path: string, onProgress?: (done: number, total: number) => void) {
    const before = await stat(path);
    if (!before.isFile()) throw new Error('Only regular files can be sent');
    const sha256 = await hashFile(path, (n) => onProgress?.(n, before.size));
    const handle = await open(path, 'r');
    const after = await handle.stat();
    if (after.size !== before.size || after.mtimeMs !== before.mtimeMs) {
      await handle.close();
      throw new Error('The file changed while it was being prepared');
    }
    const meta = {
      name: basename(path),
      size: after.size,
      mime: 'application/octet-stream',
      lastModified: Math.round(after.mtimeMs),
      sha256,
    };
    return new SourceFile({ path, handle, size: after.size, mtimeMs: after.mtimeMs }, meta);
  }

  async read(index: number): Promise<Uint8Array> {
    const length = chunkLength(index, this.src.size);
    const now = await stat(this.src.path).catch(() => {
      throw new Error('The original file was moved or deleted');
    });
    if (now.size !== this.src.size || now.mtimeMs !== this.src.mtimeMs) {
      throw new Error('The original file changed during the transfer');
    }
    const out = new Uint8Array(length);
    let done = 0;
    while (done < length) {
      const { bytesRead } = await this.src.handle.read(
        out,
        done,
        length - done,
        index * CHUNK_SIZE + done,
      );
      if (bytesRead === 0) throw new Error('Could not read the file');
      done += bytesRead;
    }
    return out;
  }

  close() {
    return this.src.handle.close();
  }
}

interface Manifest {
  version: 1;
  sha256: string;
  size: number;
  chunkSize: number;
  bitmap: string;
}

/**
 * Partial download plus manifest. A chunk enters the manifest only after its
 * data has been synced to disk, and the manifest is replaced atomically.
 */
export class SinkFile {
  private pending: number[] = [];
  private queue: Promise<unknown> = Promise.resolve();
  private closed = false;

  private constructor(
    private dir: string,
    private meta: FileMeta,
    private partPath: string,
    private manifestPath: string,
    private handle: FileHandle,
    readonly done: Bitmap,
  ) {}

  static async open(dir: string, meta: FileMeta) {
    const base = join(dir, `${safeName(meta.name)}.${meta.sha256.slice(0, 12)}`);
    const partPath = `${base}.droplink-part`;
    const manifestPath = `${base}.droplink-manifest.json`;
    const total = chunkCount(meta.size);
    let done = new Bitmap(total);
    let resume = false;
    try {
      const m = JSON.parse(await readFile(manifestPath, 'utf8')) as Manifest;
      if (
        m.version === 1 &&
        m.sha256 === meta.sha256 &&
        m.size === meta.size &&
        m.chunkSize === CHUNK_SIZE &&
        (await exists(partPath))
      ) {
        done = new Bitmap(total, m.bitmap);
        resume = true;
      }
    } catch {
      // No usable manifest: start over.
    }
    const have = resume ? (await stat(partPath)).size : 0;
    const space = await statfs(dir);
    if (space.bavail * space.bsize < meta.size - have) {
      throw new Error('Not enough free disk space in the destination folder');
    }
    const handle = await open(partPath, resume ? 'r+' : 'w');
    return new SinkFile(dir, meta, partPath, manifestPath, handle, done);
  }

  private run<T>(task: () => Promise<T>): Promise<T> {
    const next = this.queue.then(() => {
      if (this.closed) throw new Error('The download file is already closed');
      return task();
    });
    this.queue = next.catch(() => undefined);
    return next;
  }

  write(index: number, data: Uint8Array) {
    return this.run(async () => {
      if (data.length !== chunkLength(index, this.meta.size)) throw new Error('Wrong chunk length');
      await writeAll(this.handle, data, index * CHUNK_SIZE);
      this.pending.push(index);
    });
  }

  private async flush(): Promise<number[]> {
    const indices = this.pending;
    if (indices.length === 0) return indices;
    await this.handle.datasync();
    indices.forEach((i) => this.done.set(i));
    this.pending = [];
    const manifest: Manifest = {
      version: 1,
      sha256: this.meta.sha256,
      size: this.meta.size,
      chunkSize: CHUNK_SIZE,
      bitmap: this.done.toBase64(),
    };
    const tmp = `${this.manifestPath}.${randomUUID()}.tmp`;
    const file = await open(tmp, 'w');
    try {
      await file.writeFile(JSON.stringify(manifest));
      await file.sync();
    } finally {
      await file.close();
    }
    await rename(tmp, this.manifestPath);
    return indices;
  }

  commit() {
    return this.run(() => this.flush());
  }

  /** Verifies the SHA-256 and only then gives the file its real name. */
  finalize(): Promise<{ ok: boolean; path?: string }> {
    return this.run(async () => {
      await this.flush();
      if (this.done.count !== this.done.length) throw new Error('Download is incomplete');
      await this.handle.truncate(this.meta.size);
      await this.handle.sync();
      await this.handle.close();
      this.closed = true;
      const ok = (await hashFile(this.partPath)) === this.meta.sha256;
      let path: string | undefined;
      if (ok) {
        path = await freePath(this.dir, safeName(this.meta.name));
        await rename(this.partPath, path);
      } else {
        // The damaged chunk is unknown, so the partial data cannot be reused.
        await rm(this.partPath, { force: true });
      }
      await rm(this.manifestPath, { force: true });
      return { ok, path };
    });
  }

  /** keep=true preserves the partial file so the download can be resumed. */
  async close(keep: boolean) {
    await this.queue;
    if (!this.closed) {
      if (keep) await this.flush();
      this.closed = true;
      await this.handle.close();
    }
    if (!keep) {
      await rm(this.partPath, { force: true });
      await rm(this.manifestPath, { force: true });
    }
  }
}
