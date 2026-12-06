import { promises as fs } from 'node:fs';
import path from 'node:path';
import request from 'supertest';
import { PDFDocument } from 'pdf-lib';
import app from '../../src/index.js';
import { env } from '../../src/config/env.js';
import { CLIENT_URL } from '../helpers.js';

export async function makePdf(pageCount = 2) {
  const doc = await PDFDocument.create();

  for (let index = 0; index < pageCount; index += 1) {
    doc.addPage([200, 200]);
  }

  return Buffer.from(await doc.save());
}

/**
 * A minimal PDF whose trailer declares an /Encrypt dictionary. pdf-lib refuses
 * to load it unless ignoreEncryption is passed, which is exactly the behavior
 * the deck endpoint must reject.
 */
export function makeEncryptedPdf() {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>',
    '<< /Filter /Standard /V 1 /R 2 /O <00000000000000000000000000000000> /U <00000000000000000000000000000000> /P -1 >>',
  ];

  let pdf = '%PDF-1.4\n';
  const offsets = [];

  objects.forEach((body, index) => {
    offsets.push(pdf.length);
    pdf += `${index + 1} 0 obj\n${body}\nendobj\n`;
  });

  const xrefStart = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;

  for (const offset of offsets) {
    pdf += `${String(offset).padStart(10, '0')} 00000 n \n`;
  }

  pdf +=
    `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Encrypt 4 0 R >>\n` +
    `startxref\n${xrefStart}\n%%EOF\n`;

  return Buffer.from(pdf, 'latin1');
}

const PNG_SIGNATURE = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
]);

export function pngBuffer(totalBytes = 64) {
  return Buffer.concat([PNG_SIGNATURE, Buffer.alloc(Math.max(4, totalBytes - 8), 1)]);
}

export function webpBuffer() {
  const buffer = Buffer.alloc(32, 0);
  buffer.write('RIFF', 0, 'latin1');
  buffer.writeUInt32LE(24, 4);
  buffer.write('WEBP', 8, 'latin1');
  return buffer;
}

export function svgBuffer(svg) {
  return Buffer.from(svg, 'utf8');
}

export function uploadRequest({
  url,
  cookie,
  origin = CLIENT_URL,
  field = 'file',
  buffer,
  filename = 'file.bin',
  contentType,
  extraFields = [],
}) {
  let req = request(app).post(url);

  if (origin) req = req.set('origin', origin);
  if (cookie) req = req.set('cookie', cookie);

  for (const [name, value] of extraFields) {
    req = req.field(name, value);
  }

  if (buffer !== undefined) {
    req = contentType
      ? req.attach(field, buffer, { filename, contentType })
      : req.attach(field, buffer, filename);
  }

  return req;
}

export function emptyMultipartRequest({ url, cookie, origin = CLIENT_URL }) {
  const boundary = '----sparkup-empty-boundary';

  return request(app)
    .post(url)
    .set('origin', origin)
    .set('cookie', cookie)
    .set('content-type', `multipart/form-data; boundary=${boundary}`)
    .send(`--${boundary}--\r\n`);
}

export function storedPath(key) {
  return path.resolve(env.UPLOAD_DIR, key);
}

export async function storedExists(key) {
  try {
    await fs.access(storedPath(key));
    return true;
  } catch {
    return false;
  }
}

export async function listStored(kind) {
  try {
    return await fs.readdir(path.join(env.UPLOAD_DIR, kind));
  } catch (error) {
    if (error?.code === 'ENOENT') return [];
    throw error;
  }
}
