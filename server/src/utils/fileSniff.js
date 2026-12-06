const SVG_DENY = [
  /<\s*script/i,
  /<\s*foreignObject/i,
  /<\s*iframe/i,
  /<\s*object/i,
  /<\s*embed/i,
  /<\s*audio/i,
  /<\s*video/i,
  /<\s*animate/i,
  /<\s*image[^>]+href\s*=\s*["']?data:/i,
  /<\s*set[\s>]/i,
  /<\s*handler/i,
  /<\s*link/i,
  /<\s*meta/i,
  /<\s*style[^>]*>[^<]*@import/i,
  /<!\s*ENTITY/i,
  /<!\s*DOCTYPE/i,
  /[\s/\"'`]on[a-z]+\s*=/i,
  /&#x?[0-9a-f]+;/i,
  /javascript\s*:/i,
  /vbscript\s*:/i,
  /data\s*:\s*text\/html/i,
  /(?:xlink:)?href\s*=\s*["']?\s*(?!#)[^"'\s>]/i,
  /url\(\s*["']?\s*(?!#)(?:https?:|\/\/|data:|javascript:)/i,
];

export function sniff(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null;

  if (buf.subarray(0, 5).toString('latin1') === '%PDF-') {
    return 'pdf';
  }

  if (
    buf
      .subarray(0, 8)
      .equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  ) {
    return 'png';
  }

  if (
    buf.subarray(0, 4).toString('latin1') === 'RIFF' &&
    buf.subarray(8, 12).toString('latin1') === 'WEBP'
  ) {
    return 'webp';
  }

  const head = buf
    .subarray(0, 512)
    .toString('utf8')
    .replace(/^\uFEFF/, '')
    .trimStart()
    .toLowerCase();

  if (
    head.startsWith('<svg') ||
    (head.startsWith('<?xml') && head.includes('<svg'))
  ) {
    return 'svg';
  }

  return null;
}

export function isSvgSafe(buf) {
  const s = buf.toString('utf8');
  return !SVG_DENY.some((re) => re.test(s));
}
