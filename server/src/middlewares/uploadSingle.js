import multer from 'multer';
import { AppError } from '../utils/AppError.js';

export function uploadSingle(maxBytes) {
  const parse = multer({
    storage: multer.memoryStorage(),
    limits: {
      fileSize: maxBytes,
      files: 1,
      fields: 0,
      parts: 2,
    },
    defParamCharset: 'utf8',
  }).single('file');

  return function uploadSingleMiddleware(req, res, next) {
    parse(req, res, (error) => {
      if (error) return next(error);

      if (!req.file) {
        return next(new AppError(400, 'FILE_REQUIRED', 'A file is required'));
      }

      return next();
    });
  };
}
