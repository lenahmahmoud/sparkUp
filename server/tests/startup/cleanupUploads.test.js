import { describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import Startup from '../../src/models/Startup.js';
import {
  listFiles,
  parseArgs,
  referencedKeys,
} from '../../scripts/cleanup-uploads.js';

async function mkRoot() {
  return fs.mkdtemp(path.join(os.tmpdir(), 'sparkup-uploads-'));
}

async function writeFile(root, kind, name, content = 'x') {
  const dir = path.join(root, kind);
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, name), content);
  return path.join(dir, name);
}

describe('cleanup-uploads script (safe helpers)', () => {
  it('defaults to report-only and only accepts --delete', () => {
    expect(parseArgs([])).toEqual({ deleteMode: false });
    expect(parseArgs(['--delete'])).toEqual({ deleteMode: true });
    expect(() => parseArgs(['--delete', '--force'])).toThrow(/Unknown argument/);
  });

  it('reports orphan files without deleting in report-only mode', async () => {
    const root = await mkRoot();
    const referenced = await writeFile(root, 'deck', 'keep.pdf', 'deck');
    const orphan = await writeFile(root, 'logo', 'orphan.png', 'logo');

    await Startup.create({
      ownerId: '507f1f77bcf86cd799439011',
      status: 'draft',
      deck: { storageKey: 'deck/keep.pdf' },
    });

    const refs = await referencedKeys();
    const files = await listFiles(root);
    const orphans = files.filter((file) => !refs.has(file.key));

    expect(refs.has('deck/keep.pdf')).toBe(true);
    expect(files.map((f) => f.key).sort()).toEqual(['deck/keep.pdf', 'logo/orphan.png']);
    expect(orphans.map((f) => f.key)).toEqual(['logo/orphan.png']);

    // Report-only: nothing deleted by this flow.
    await expect(fs.access(referenced)).resolves.toBeUndefined();
    await expect(fs.access(orphan)).resolves.toBeUndefined();
  });

  it('deletes only orphan files when deletion is explicitly requested', async () => {
    const root = await mkRoot();
    const referenced = await writeFile(root, 'deck', 'keep.pdf', 'deck');
    const orphanDeck = await writeFile(root, 'deck', 'orphan.pdf', 'orphan');
    const orphanLogo = await writeFile(root, 'logo', 'orphan.png', 'orphan');

    await Startup.create({
      ownerId: '507f1f77bcf86cd799439012',
      status: 'draft',
      deck: { storageKey: 'deck/keep.pdf' },
      logo: { storageKey: 'logo/missing-but-referenced.png' },
    });

    const refs = await referencedKeys();
    const files = await listFiles(root);
    const orphans = files.filter((file) => !refs.has(file.key));

    // Simulate explicit deletion mode after report.
    for (const file of orphans) {
      await fs.unlink(file.absolutePath);
    }

    await expect(fs.access(referenced)).resolves.toBeUndefined();
    await expect(fs.access(orphanDeck)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(fs.access(orphanLogo)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('handles missing upload directories safely', async () => {
    const root = path.join(os.tmpdir(), `missing-${Date.now()}`);
    await expect(listFiles(root)).resolves.toEqual([]);
  });
});
