import { describe, expect, it } from 'vitest';
import { storage } from '../../src/services/storage/index.js';
import { isSvgSafe, sniff } from '../../src/utils/fileSniff.js';
import { withPdfSlot } from '../../src/utils/pdfSemaphore.js';
import {
  contentDisposition,
  normalizeDisplayName,
} from '../../src/utils/fileNames.js';
import {
  makeEncryptedPdf,
  makePdf,
  pngBuffer,
  svgBuffer,
  webpBuffer,
} from './files.helpers.js';

describe('Phase 3 local disk storage', () => {
  it('saves, reads, and removes a file with a random key', async () => {
    const payload = Buffer.from('phase-three-deck');
    const { key } = await storage.save(payload, { kind: 'deck', ext: '.pdf' });

    expect(key).toMatch(/^deck\/[0-9a-f-]{36}\.pdf$/);

    const readBack = await storage.read(key);
    expect(readBack.equals(payload)).toBe(true);

    await storage.remove(key);
    await expect(storage.read(key)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('does not throw when removing a missing file', async () => {
    const { key } = await storage.save(Buffer.from('x'), {
      kind: 'logo',
      ext: '.png',
    });

    await storage.remove(key);
    await expect(storage.remove(key)).resolves.toBeUndefined();
  });

  it('rejects keys containing traversal segments', async () => {
    for (const key of [
      '../escape.txt',
      'deck/../../escape.txt',
      'deck/./escape.txt',
      'deck//escape.txt',
      'deck\\..\\..\\escape.txt',
    ]) {
      await expect(storage.read(key)).rejects.toThrow('Invalid storage key');
      await expect(storage.remove(key)).rejects.toThrow('Invalid storage key');
    }
  });

  it('rejects absolute and foreign-kind keys', async () => {
    for (const key of [
      '/etc/passwd',
      'C:\\Windows\\win.ini',
      '\\\\server\\share\\file.pdf',
      'other/file.pdf',
      'deck',
    ]) {
      await expect(storage.read(key)).rejects.toThrow('Invalid storage key');
    }
  });

  it('never includes an original filename in the generated key', async () => {
    const { key } = await storage.save(Buffer.from('x'), {
      kind: 'deck',
      ext: '.pdf',
    });

    expect(key).not.toContain('secret-pitch');
    expect(key).toMatch(/^deck\/[0-9a-f-]{36}\.pdf$/);
  });
});

describe('Phase 3 byte sniffing', () => {
  it('detects PDF, PNG, WebP, and SVG bytes', async () => {
    expect(sniff(await makePdf(1))).toBe('pdf');
    expect(sniff(makeEncryptedPdf())).toBe('pdf');
    expect(sniff(pngBuffer())).toBe('png');
    expect(sniff(webpBuffer())).toBe('webp');
    expect(
      sniff(
        svgBuffer(
          '\uFEFF<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"></svg>'
        )
      )
    ).toBe('svg');
  });

  it('returns null for short or unknown bytes', () => {
    expect(sniff(Buffer.from('short'))).toBeNull();
    expect(sniff(Buffer.from('this is plain text, not a file'))).toBeNull();
    expect(sniff('not a buffer')).toBeNull();
  });
});

describe('Phase 3 SVG safety', () => {
  it('accepts a plain SVG', () => {
    expect(
      isSvgSafe(
        svgBuffer(
          '<svg xmlns="http://www.w3.org/2000/svg"><rect width="10" height="10"/></svg>'
        )
      )
    ).toBe(true);
  });

  it.each([
    ['script', '<svg><script>alert(1)</script></svg>'],
    ['onload', '<svg/onload=alert(1)>'],
    ['onclick', '<svg onclick="alert(1)"></svg>'],
    ['DOCTYPE', '<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN"><svg></svg>'],
    ['ENTITY', '<!ENTITY xxe SYSTEM "file:///etc/passwd"><svg></svg>'],
    ['foreignObject', '<svg><foreignObject></foreignObject></svg>'],
    ['external href', '<svg><image href="https://evil.example/x.png"/></svg>'],
    ['numeric entity', '<svg><text>&#x41;</text></svg>'],
    ['javascript URL', '<svg><a href="javascript:alert(1)"></a></svg>'],
    ['data html', '<svg><a href="data:text/html;base64,AAAA"></a></svg>'],
    ['style import', '<svg><style>@import url(https://evil.example/x.css);</style></svg>'],
  ])('rejects %s', (_name, svg) => {
    expect(isSvgSafe(svgBuffer(svg))).toBe(false);
  });
});

describe('Phase 3 PDF parse semaphore', () => {
  it('never runs more than two parses at once', async () => {
    let active = 0;
    let maxActive = 0;

    await Promise.all(
      Array.from({ length: 6 }, () =>
        withPdfSlot(async () => {
          active += 1;
          maxActive = Math.max(maxActive, active);
          await new Promise((resolve) => setTimeout(resolve, 20));
          active -= 1;
        })
      )
    );

    expect(maxActive).toBe(2);
  });

  it('releases its slot after a failure', async () => {
    await expect(
      withPdfSlot(async () => {
        throw new Error('parse failed');
      })
    ).rejects.toThrow('parse failed');

    await expect(
      Promise.all([withPdfSlot(async () => 1), withPdfSlot(async () => 2)])
    ).resolves.toEqual([1, 2]);
  });
});

describe('Phase 3 display filename normalization', () => {
  it('normalizes traversal names to their basename', () => {
    expect(normalizeDisplayName('../../etc/passwd.pdf', 'pitch-deck.pdf')).toBe(
      'passwd.pdf'
    );
    expect(normalizeDisplayName('..\\..\\logo.png', 'logo')).toBe('logo.png');
  });

  it('keeps Arabic names and normalizes Unicode to NFC', () => {
    const decomposed = 'عرض'.normalize('NFD');
    expect(normalizeDisplayName(decomposed + '.pdf', 'pitch-deck.pdf')).toBe(
      'عرض.pdf'
    );
  });

  it('removes control characters and collapses whitespace', () => {
    expect(normalizeDisplayName('  my\u0000   deck  .pdf  ', 'x')).toBe(
      'my deck .pdf'
    );
  });

  it('truncates to 120 characters and falls back when empty', () => {
    expect(normalizeDisplayName('a'.repeat(200), 'x')).toHaveLength(120);
    expect(normalizeDisplayName('\u0000   ', 'logo')).toBe('logo');
  });

  it('builds an RFC 5987 Content-Disposition value', () => {
    expect(contentDisposition('attachment', 'عرض.pdf')).toBe(
      "attachment; filename*=UTF-8''%D8%B9%D8%B1%D8%B6.pdf"
    );
    expect(contentDisposition('inline', "a'b.pdf")).toBe(
      "inline; filename*=UTF-8''a%27b.pdf"
    );
  });
});
