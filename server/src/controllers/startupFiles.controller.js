import { randomUUID } from 'node:crypto';
import { PDFDocument } from 'pdf-lib';
import Startup from '../models/Startup.js';
import { cancelActiveJob } from '../services/analysisJob.service.js';
import { storage } from '../services/storage/index.js';
import { now } from '../utils/clock.js';
import { sniff, isSvgSafe } from '../utils/fileSniff.js';
import { contentDisposition, normalizeDisplayName } from '../utils/fileNames.js';
import { withPdfSlot } from '../utils/pdfSemaphore.js';
import { ok } from '../utils/respond.js';
import { sendLogo } from '../utils/sendLogo.js';
import { NO_UPDATE, updateWithRevision } from '../utils/revisionUpdate.js';
import { startupError } from '../utils/startupErrors.js';
import { loadOwnerView } from '../startup/serializers.js';

const DECK_FALLBACK_NAME = 'pitch-deck.pdf';
const LOGO_FALLBACK_NAME = 'logo';
const MAX_DECK_PAGES = 100;

const LOGO_TYPES = Object.freeze({
  png: { mimeType: 'image/png', ext: '.png' },
  webp: { mimeType: 'image/webp', ext: '.webp' },
  svg: { mimeType: 'image/svg+xml', ext: '.svg' },
});

async function loadOwnedStartup(ownerId) {
  const startup = await Startup.findOne({ ownerId });

  if (!startup) {
    throw startupError('STARTUP_NOT_FOUND');
  }

  return startup;
}

async function readStored(key, notFoundCode) {
  try {
    return await storage.read(key);
  } catch (error) {
    if (error?.code === 'ENOENT') {
      throw startupError(notFoundCode);
    }

    throw error;
  }
}

async function removeQuietly(key) {
  if (!key) return;

  try {
    await storage.remove(key);
  } catch {
    // Old-file cleanup is best-effort and must never fail the request.
  }
}

async function countPdfPages(buffer) {
  return withPdfSlot(async () => {
    const pdf = await PDFDocument.load(buffer);
    const pageCount = pdf.getPageCount();

    if (
      !Number.isInteger(pageCount) ||
      pageCount <= 0 ||
      pageCount > MAX_DECK_PAGES
    ) {
      throw new Error('Invalid page count');
    }

    return pageCount;
  });
}

export async function uploadDeck(req, res) {
  const startup = await loadOwnedStartup(req.user._id);

  if (sniff(req.file.buffer) !== 'pdf') {
    throw startupError('FILE_TYPE_INVALID');
  }

  let pageCount;

  try {
    pageCount = await countPdfPages(req.file.buffer);
  } catch {
    throw startupError('PDF_UNREADABLE', 'Upload an unprotected PDF.');
  }

  const originalName = normalizeDisplayName(
    req.file.originalname,
    DECK_FALLBACK_NAME
  );
  const uploadedAt = now();
  const saved = await storage.save(req.file.buffer, {
    kind: 'deck',
    ext: '.pdf',
  });

  const deck = {
    fileId: randomUUID(),
    originalName,
    sizeBytes: req.file.size,
    pageCount,
    storageKey: saved.key,
    uploadedAt,
  };

  let previousKey = null;
  let updated;

  try {
    updated = await updateWithRevision(
      startup._id,
      (id) => Startup.findById(id),
      (current) => {
        previousKey = current.deck?.storageKey ?? null;

        const set = {
          deck,
          'setup.lastSavedAt': now(),
        };

        if ((current.setup?.currentStep ?? 'upload') === 'processing') {
          set['setup.currentStep'] = 'upload';
        }

        return { $set: set };
      }
    );
  } catch (error) {
    // Never leave the newly uploaded bytes behind when the DB write fails.
    await removeQuietly(saved.key);
    throw error;
  }

  await removeQuietly(previousKey);
  await cancelActiveJob(startup._id);

  return ok(res, { startup: await loadOwnerView(updated, req.user) }, 201);
}

export async function deleteDeck(req, res) {
  const startup = await loadOwnedStartup(req.user._id);

  let previousKey = null;

  const updated = await updateWithRevision(
    startup._id,
    (id) => Startup.findById(id),
    (current) => {
      previousKey = current.deck?.storageKey ?? null;
      const processing =
        (current.setup?.currentStep ?? 'upload') === 'processing';

      if (!current.deck && !processing) {
        return NO_UPDATE;
      }

      const set = {
        deck: null,
        'setup.lastSavedAt': now(),
      };

      if (processing) {
        set['setup.currentStep'] = 'upload';
      }

      return { $set: set };
    }
  );

  await removeQuietly(previousKey);
  await cancelActiveJob(startup._id);

  return ok(res, { startup: await loadOwnerView(updated, req.user) });
}

export async function downloadDeck(req, res) {
  const startup = await loadOwnedStartup(req.user._id);

  if (!startup.deck) {
    throw startupError('DECK_NOT_FOUND');
  }

  const buffer = await readStored(startup.deck.storageKey, 'DECK_NOT_FOUND');
  const filename = normalizeDisplayName(
    startup.deck.originalName,
    DECK_FALLBACK_NAME
  );
  const disposition = req.query.inline === '1' ? 'inline' : 'attachment';

  res.set({
    'Content-Type': 'application/pdf',
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'private, no-store',
    'Content-Disposition': contentDisposition(disposition, filename),
  });

  return res.status(200).send(buffer);
}

export async function uploadLogo(req, res) {
  const startup = await loadOwnedStartup(req.user._id);
  const type = sniff(req.file.buffer);
  const definition = LOGO_TYPES[type];

  if (!definition) {
    throw startupError('FILE_TYPE_INVALID');
  }

  if (type === 'svg' && !isSvgSafe(req.file.buffer)) {
    throw startupError('LOGO_SVG_UNSAFE', 'Export a plain SVG.');
  }

  const originalName = normalizeDisplayName(
    req.file.originalname,
    LOGO_FALLBACK_NAME
  );
  const uploadedAt = now();
  const saved = await storage.save(req.file.buffer, {
    kind: 'logo',
    ext: definition.ext,
  });

  const logo = {
    fileId: randomUUID(),
    originalName,
    mimeType: definition.mimeType,
    sizeBytes: req.file.size,
    storageKey: saved.key,
    uploadedAt,
  };

  let previousKey = null;
  let updated;

  try {
    updated = await updateWithRevision(
      startup._id,
      (id) => Startup.findById(id),
      (current) => {
        previousKey = current.logo?.storageKey ?? null;

        return {
          $set: {
            logo,
            'setup.lastSavedAt': now(),
          },
        };
      }
    );
  } catch (error) {
    await removeQuietly(saved.key);
    throw error;
  }

  await removeQuietly(previousKey);

  return ok(res, { startup: await loadOwnerView(updated, req.user) }, 201);
}

export async function deleteLogo(req, res) {
  const startup = await loadOwnedStartup(req.user._id);

  let previousKey = null;

  const updated = await updateWithRevision(
    startup._id,
    (id) => Startup.findById(id),
    (current) => {
      previousKey = current.logo?.storageKey ?? null;

      if (!current.logo) {
        return NO_UPDATE;
      }

      return {
        $set: {
          logo: null,
          'setup.lastSavedAt': now(),
        },
      };
    }
  );

  await removeQuietly(previousKey);

  return ok(res, { startup: await loadOwnerView(updated, req.user) });
}

export async function getMyLogo(req, res) {
  const startup = await loadOwnedStartup(req.user._id);

  if (!startup.logo) {
    throw startupError('LOGO_NOT_FOUND');
  }

  return sendLogo(res, startup.logo);
}
