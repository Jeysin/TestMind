import { randomUUID } from 'node:crypto';
import { Injectable, type NestMiddleware } from '@nestjs/common';
import type { NextFunction, Response } from 'express';
import { metrics, normalizeMetricPath } from '../infra/metrics/metrics';
import { logger } from '../logger';
import type { RequestWithContext } from './request';

@Injectable()
export class RequestContextMiddleware implements NestMiddleware {
  use(request: RequestWithContext, response: Response, next: NextFunction): void {
    const headerValue = request.headers['x-request-id'];
    const requestId = typeof headerValue === 'string' && headerValue ? headerValue : randomUUID();
    request.requestId = requestId;
    response.setHeader('x-request-id', requestId);
    const startedAt = Date.now();
    metrics.addGauge('http_requests_in_flight', {}, 1, 'In-flight HTTP requests');

    let finalized = false;
    const finalize = () => {
      if (finalized) return;
      finalized = true;
      const durationMs = Date.now() - startedAt;
      const route = normalizeMetricPath(request.originalUrl ?? request.url ?? '/');
      const method = request.method;
      const status = response.statusCode;
      metrics.addGauge('http_requests_in_flight', {}, -1);
      metrics.inc(
        'http_requests_total',
        { method, route, status },
        1,
        'Total HTTP requests processed by the server',
      );
      metrics.observeHistogram(
        'http_request_duration_seconds',
        { method, route },
        durationMs / 1000,
        undefined,
        'HTTP request duration in seconds',
      );
      logger.info(
        {
          requestId,
          method,
          path: request.originalUrl,
          statusCode: status,
          durationMs,
          userId: request.auth?.user.id,
        },
        'request completed',
      );
    };

    response.on('finish', finalize);
    response.on('close', finalize);

    next();
  }
}
