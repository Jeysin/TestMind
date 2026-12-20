import { HttpStatus } from '@nestjs/common';
import { ERROR_CODES, type ErrorCode } from '@testmind/shared';

export class AppError extends Error {
  constructor(
    public readonly code: ErrorCode,
    message: string,
    public readonly status: number = HttpStatus.BAD_REQUEST,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = 'AppError';
  }
}

export function validationError(details: unknown, message = 'Validation failed'): AppError {
  return new AppError(ERROR_CODES.VALIDATION_ERROR, message, HttpStatus.BAD_REQUEST, details);
}

export function notFound(message = 'Resource not found'): AppError {
  return new AppError(ERROR_CODES.NOT_FOUND, message, HttpStatus.NOT_FOUND);
}

export function forbidden(message = 'Insufficient permissions'): AppError {
  return new AppError(ERROR_CODES.FORBIDDEN, message, HttpStatus.FORBIDDEN);
}

export function conflict(message: string): AppError {
  return new AppError(ERROR_CODES.CONFLICT, message, HttpStatus.CONFLICT);
}
