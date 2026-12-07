import 'dotenv/config';
import fs from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import mongoose from 'mongoose';
import Startup from '../src/models/Startup.js';
import { env } from '../src/config/env.js';

const DELETE_FLAG = '--delete';
const KINDS = ['deck', 'logo'];

function usage() {
  return [
    'Usage: node scripts/cleanup-uploads.js [--delete]',
    '',
    'Default: report orphan files only (no deletion).',
    'With --delete: remove orphan files after the report.',
  ].join('\n');
}

function parseArgs(argv) {
  const unknown = argv.filter((arg) => arg !== DELETE_FLAG);
  if (unknown.length > 0) {
    throw new Error(`Unknown argument(s): ${unknown.join(', ')}`);
  }
  return { deleteMode: argv.includes(DELETE_FLAG) };
}

function isSafeStorageName(name) {
  return typeof name === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name);
}

async function listFiles(root) {
  const files = [];

  for (const kind of KINDS) {
    const dir = path.join(root, kind);
    let entries;

    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch (error) {
      if (error?.code === 'ENOENT') continue;
      throw error;
    }

    for (const entry of entries) {
      if (!entry.isFile()) continue;
      files.push({
        kind,
        name: entry.name,
        key: `${kind}/${entry.name}`,
        absolutePath: path.join(dir, entry.name),
      });
    }
  }

  return files;
}

async function referencedKeys() {
  const refs = new Set();
  const cursor = Startup.find(
    {},
    { 'deck.storageKey': 1, 'logo.storageKey': 1, _id: 0 }
  ).cursor();

  for await (const doc of cursor) {
    const deckKey = doc?.deck?.storageKey;
    const logoKey = doc?.logo?.storageKey;
    if (typeof deckKey === 'string' && deckKey) refs.add(deckKey);
    if (typeof logoKey === 'string' && logoKey) refs.add(logoKey);
  }

  return refs;
}

async function main(argv = process.argv.slice(2)) {
  if (argv.includes('--help') || argv.includes('-h')) {
    console.log(usage());
    return;
  }

  const { deleteMode } = parseArgs(argv);
  const root = path.resolve(env.UPLOAD_DIR);

  await mongoose.connect(env.MONGODB_URI);

  try {
    const [files, refs] = await Promise.all([listFiles(root), referencedKeys()]);
    const orphans = files.filter(
      (file) => isSafeStorageName(file.name) && !refs.has(file.key)
    );
    const skippedUnsafe = files.filter((file) => !isSafeStorageName(file.name));

    console.log(`Upload directory: ${root}`);
    console.log(`Mode: ${deleteMode ? 'DELETE' : 'REPORT ONLY'}`);
    console.log(`Referenced files: ${refs.size}`);
    console.log(`Scanned files: ${files.length}`);
    console.log(`Orphan files: ${orphans.length}`);

    if (skippedUnsafe.length > 0) {
      console.log(`Skipped unsafe names: ${skippedUnsafe.length}`);
    }

    for (const file of orphans) {
      console.log(`ORPHAN ${file.key}`);
    }

    if (!deleteMode) {
      console.log('No files were deleted. Re-run with --delete to remove orphan files.');
      return;
    }

    let deleted = 0;
    for (const file of orphans) {
      await fs.unlink(file.absolutePath);
      deleted += 1;
      console.log(`DELETED ${file.key}`);
    }

    console.log(`Deleted files: ${deleted}`);
  } finally {
    await mongoose.disconnect();
  }
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));

if (isDirectRun) {
  main().catch((error) => {
    console.error(`Cleanup failed: ${error?.name ?? 'Error'}`);
    process.exitCode = 1;
  });
}

export { isSafeStorageName, listFiles, main, parseArgs, referencedKeys };