import { storage } from '../services/storage/index.js';
import { startupError } from './startupErrors.js';

/**
 * Reusable safe logo responder for owner and future public routes.
 * Storage keys and filesystem paths never reach response headers or bodies.
 */
export async function sendLogo(res, logo) {
  let buffer;

  try {
    buffer = await storage.read(logo.storageKey);
  } catch (error) {
    if (error?.code === 'ENOENT') {
      throw startupError('LOGO_NOT_FOUND');
    }

    throw error;
  }

  res.set({
    'Content-Type': logo.mimeType,
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'private, max-age=86400',
    'Content-Security-Policy':
      "default-src 'none'; style-src 'unsafe-inline'; sandbox",
    'Cross-Origin-Resource-Policy': 'same-site',
  });

  return res.status(200).send(buffer);
}
