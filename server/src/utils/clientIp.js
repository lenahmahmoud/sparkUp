export const getClientIp = (req) => req?.socket?.remoteAddress ?? 'unknown';
