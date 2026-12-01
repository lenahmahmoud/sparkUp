import { AppError } from '../utils/AppError.js';

export const validate = (schema) => (req, res, next) => {
  const result = schema.safeParse(req.body ?? {});

  if (!result.success) {
    const details = {
      issues: result.error.issues.map((issue) => ({
        path: issue.path.join('.'),
        message: issue.message,
      })),
    };
    return next(
      new AppError(400, 'VALIDATION_ERROR', 'Validation failed', details)
    );
  }

  req.body = result.data;
  return next();
};
