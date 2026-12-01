import request from 'supertest';
import app from '../src/index.js';

export const CLIENT_URL = 'http://localhost:5173';

const hasHeader = (headers, name) =>
  Object.keys(headers).some((key) => key.toLowerCase() === name);

const MUTATING = new Set(['post', 'put', 'patch', 'delete']);

function send(method, url, body, options = {}) {
  const { headers = {}, skip = [] } = options;
  const finalHeaders = { ...headers };

  if (MUTATING.has(method)) {
    if (!skip.includes('origin') && !hasHeader(finalHeaders, 'origin')) {
      finalHeaders.origin = CLIENT_URL;
    }
    if (!skip.includes('content-type') && !hasHeader(finalHeaders, 'content-type')) {
      finalHeaders['content-type'] = 'application/json';
    }
  }

  let req = request(app)[method](url);
  for (const [key, value] of Object.entries(finalHeaders)) {
    req = req.set(key, value);
  }
  if (body !== undefined) req = req.send(body);
  return req;
}

export const api = () => ({
  get: (url, options) => send('get', url, undefined, options),
  post: (url, body = {}, options) => send('post', url, body, options),
  put: (url, body = {}, options) => send('put', url, body, options),
  patch: (url, body = {}, options) => send('patch', url, body, options),
  delete: (url, body = undefined, options) => send('delete', url, body, options),
});
