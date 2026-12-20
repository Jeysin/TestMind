import { ERROR_CODES } from '@testmind/shared';
import type { ZodType } from 'zod';
import { AppError } from './errors';

export function parseInput<T>(schema: ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success) {
    throw new AppError(
      ERROR_CODES.VALIDATION_ERROR,
      'Validation failed',
      400,
      result.error.issues.map((issue) => ({
        path: issue.path.join('.'),
        message: issue.message,
      })),
    );
  }
  return result.data;
}
