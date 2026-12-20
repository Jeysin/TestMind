import { Controller, Get, Headers, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { Public } from '../../common/auth.decorators';
import { loadConfig } from '../../config';
import { renderAllMetrics } from '../../infra/metrics/metrics';
import { QueueService } from '../../infra/queue/queue.service';

@ApiTags('observability')
@Controller('metrics')
export class MetricsController {
  private readonly config = loadConfig();

  constructor(private readonly queue: QueueService) {}

  @Public()
  @Get()
  async scrape(
    @Headers('authorization') authorization: string | undefined,
    @Res() response: Response,
  ) {
    if (this.config.metricsToken && authorization !== `Bearer ${this.config.metricsToken}`) {
      response.status(401).json({
        error: { code: 'AUTH_REQUIRED', message: 'Metrics token required' },
      });
      return;
    }
    const queueCounts = await this.queue.getJobCounts().catch(() => ({}));
    response.setHeader('content-type', 'text/plain; version=0.0.4; charset=utf-8');
    response.send(renderAllMetrics({ queueCounts }));
  }
}
