import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import { ERROR_CODES } from '@testmind/shared';
import type { Response } from 'express';
import { loadConfig } from '../config';
import { logger } from '../logger';
import { localizeErrorMessage, resolveRequestLocale } from './error-messages';
import { AppError } from './errors';
import type { RequestWithContext } from './request';

@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<RequestWithContext>();

    let status = HttpStatus.INTERNAL_SERVER_ERROR;
    let code: string = ERROR_CODES.INTERNAL_ERROR;
    let message = 'Internal server error';
    let details: unknown;

    if (exception instanceof AppError) {
      status = exception.status;
      code = exception.code;
      message = exception.message;
      details = exception.details;
    } else if (exception instanceof HttpException) {
      status = exception.getStatus();
      const body = exception.getResponse();
      if (typeof body === 'string') {
        message = body;
      } else if (body && typeof body === 'object') {
        const record = body as { message?: string | string[]; error?: string };
        message = Array.isArray(record.message)
          ? record.message.join(', ')
          : (record.message ?? exception.message);
      }
      code =
        status === 401
          ? ERROR_CODES.AUTH_REQUIRED
          : status === 403
            ? ERROR_CODES.FORBIDDEN
            : status === 404
              ? ERROR_CODES.NOT_FOUND
              : status === 409
                ? ERROR_CODES.CONFLICT
                : ERROR_CODES.VALIDATION_ERROR;
    }

    if (status >= 500) {
      logger.error({ err: exception, requestId: request.requestId }, 'unhandled error');
    } else {
      logger.warn(
        { code, requestId: request.requestId, path: request.url, status },
        'request failed',
      );
    }

    const locale = resolveRequestLocale(
      request.headers as Record<string, string | string[] | undefined>,
      loadConfig().defaultLocale,
    );

    response.status(status).json({
      error: {
        code,
        message: localizeErrorMessage(message, locale),
        ...(details !== undefined ? { details } : {}),
        requestId: request.requestId,
      },
    });
  }
}
