import { createHash, randomBytes } from 'node:crypto';
import { mkdtemp, readdir, readFile, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { chunkCount, CHUNK_SIZE } from '@droplink/shared';
import { safeName, SinkFile, SourceFile } from '../electron/main/files';

async function setup() {
  const dir = await mkdtemp(join(tmpdir(), 'droplink-'));
  const data = randomBytes(CHUNK_SIZE * 3 + 100);
  await writeFile(join(dir, 'in.bin'), data);
  const source = await SourceFile.open(join(dir, 'in.bin'));
  return { dir, data, source, out: await mkdtemp(join(tmpdir(), 'droplink-out-')) };
}

describe('files', () => {
  it('hashes the source with SHA-256', async () => {
    const { data, source } = await setup();
    expect(source.meta.sha256).toBe(createHash('sha256').update(data).digest('hex'));
  });

  it('resumes from committed chunks only and verifies', async () => {
    const { data, source, out } = await setup();
    let sink = await SinkFile.open(out, source.meta);
    await sink.write(2, await source.read(2));
    await sink.commit();
    await sink.write(0, await source.read(0));
    expect(sink.done.has(0)).toBe(false); // written but not yet committed
    await sink.close(true);
    sink = await SinkFile.open(out, source.meta);
    expect([sink.done.has(2), sink.done.has(0), sink.done.has(1)]).toEqual([true, true, false]);
    for (let i = 0; i < chunkCount(data.length); i++) {
      if (!sink.done.has(i)) await sink.write(i, await source.read(i));
    }
    const result = await sink.finalize();
    expect(result.ok).toBe(true);
    expect((await readFile(result.path!)).equals(data)).toBe(true);
    expect(await readdir(out)).toEqual(['in.bin']);
  });

  it('rejects corrupted data', async () => {
    const { data, source, out } = await setup();
    const sink = await SinkFile.open(out, source.meta);
    for (let i = 0; i < chunkCount(data.length); i++) {
      const chunk = await source.read(i);
      if (i === 1) chunk[0] ^= 1;
      await sink.write(i, chunk);
    }
    expect((await sink.finalize()).ok).toBe(false);
    expect(await readdir(out)).toEqual([]);
  });

  it('detects a changed source and unsafe names', async () => {
    const { dir, source } = await setup();
    await utimes(join(dir, 'in.bin'), new Date(0), new Date(0));
    await expect(source.read(0)).rejects.toThrow(/changed/);
    expect(safeName('../../etc/passwd')).toBe('passwd');
    expect(safeName('..')).toBe('download');
    expect(safeName('CON.txt')).toBe('_CON.txt');
  });
});
