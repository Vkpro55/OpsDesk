import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { extname } from 'node:path';
import type { NextFunction, Request, Response } from 'express';
import multer from 'multer';
import { config } from '../config/config.js';
import { AppError } from '../utils/errors.js';
import { logger } from '../utils/logger.js';

export const MAX_FILE_BYTES = 10 * 1024 * 1024;
export const MAX_FILES = 5;

// The extension decides the claimed type; the browser's mimetype is ignored.
// The attachment-processing job then checks the bytes really are that type.
export const TYPE_BY_EXTENSION: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.pdf': 'application/pdf',
  '.txt': 'text/plain',
};

export const claimedType = (name: string) => TYPE_BY_EXTENSION[extname(name).toLowerCase()];

const upload = multer({
  // Random names: nothing from the client reaches the file system path.
  storage: multer.diskStorage({
    destination: config.uploadDir,
    filename: (_req, _file, cb) => cb(null, randomUUID()),
  }),
  limits: { fileSize: MAX_FILE_BYTES, files: MAX_FILES, fields: 50, fieldSize: 64 * 1024 },
  defParamCharset: 'utf8',
  fileFilter: (_req, file, cb) => {
    if (claimedType(file.originalname)) return cb(null, true);
    cb(new AppError('UNSUPPORTED_FILE_TYPE', 400, 'Attach PNG, JPG, PDF or TXT files only.', { file: file.originalname }));
  },
});

const LIMIT_ERRORS: Record<string, AppError> = {
  LIMIT_FILE_SIZE: new AppError('FILE_TOO_LARGE', 413, 'Each file can be up to 10 MB.'),
  LIMIT_FILE_COUNT: new AppError('TOO_MANY_FILES', 400, `Attach up to ${MAX_FILES} files.`),
  LIMIT_UNEXPECTED_FILE: new AppError('TOO_MANY_FILES', 400, `Attach up to ${MAX_FILES} files, in the "files" field.`),
};

// Takes multipart requests (fields + up to 5 "files"); JSON requests pass through
// untouched. Files written for a request that then fails are deleted, so a
// rejected or rolled-back request leaves nothing on disk.
export function acceptFiles(req: Request, res: Response, next: NextFunction) {
  res.on('close', () => {
    const files = (req.files as Express.Multer.File[] | undefined) ?? [];
    if (!files.length || (res.writableFinished && res.statusCode < 400)) return;
    for (const f of files)
      rm(f.path, { force: true }).catch((err) => logger.error({ err, path: f.path }, 'could not delete upload'));
  });
  upload.array('files', MAX_FILES)(req, res, (err: unknown) => {
    if (err instanceof multer.MulterError) return next(LIMIT_ERRORS[err.code] ?? new AppError('BAD_UPLOAD', 400, err.message));
    next(err);
  });
}
