import { All, Controller, Req, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { createGatewayState, dispatchRequest } from '@testmind/stub-gateway';
import type { Request, Response } from 'express';
import { Public } from '../../common/auth.decorators';
import { DoublesService } from './doubles.service';

const MAX_BODY_BYTES = 1024 * 1024;

function readRawBody(req: Request): Promise<string | undefined> {
  if (req.readableEnded) return Promise.resolve(undefined);
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size <= MAX_BODY_BYTES) chunks.push(chunk);
    });
    req.on('end', () =>
      resolve(chunks.length > 0 ? Buffer.concat(chunks).toString('utf8') : undefined),
    );
    req.on('error', () => resolve(undefined));
  });
}

/**
 * Public stub endpoints addressed by SUT base-URL overrides:
 *   /api/stub/:projectId/:slug[/...]
 * No authentication required because the SUT calls these endpoints as an external dependency.
 */
@ApiTags('stub')
@Controller('stub')
export class StubController {
  private readonly state = createGatewayState();

  constructor(private readonly doubles: DoublesService) {}

  @Public()
  @All(':projectId/:slug')
  async handleRoot(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.handle(req, res, String(req.params.projectId));
  }

  @Public()
  @All(':projectId/:slug/*rest')
  async handleNested(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.handle(req, res, String(req.params.projectId));
  }

  private async handle(req: Request, res: Response, projectId: string): Promise<void> {
    try {
      const doubles = await this.doubles.compileGatewayConfig(projectId);
      const rawBody = req.body === undefined ? await readRawBody(req) : undefined;
      const result = await dispatchRequest({
        doubles,
        state: this.state,
        method: req.method,
        url: req.originalUrl || req.url,
        host: String(req.headers.host ?? ''),
        headers: req.headers as Record<string, string | string[] | undefined>,
        ...(req.body !== undefined ? { body: req.body } : {}),
        ...(rawBody !== undefined ? { rawBody } : {}),
      });
      if (!result.matched || !result.outcome) {
        res.status(404).json({
          error: 'double_not_found',
          message: '未找到匹配的依赖替身（可能尚未批准或已归档）',
        });
        return;
      }
      const { response, event } = result.outcome;
      await this.doubles.recordEvent(projectId, event).catch(() => undefined);
      res
        .status(response.status)
        .set({ ...response.headers, 'x-testmind-double': event.doubleSlug ?? '' })
        .send(
          typeof response.body === 'string'
            ? response.body
            : response.body === undefined || response.body === null
              ? ''
              : JSON.stringify(response.body),
        );
    } catch {
      if (!res.headersSent) {
        res.status(500).json({ error: 'gateway_error', message: '依赖替身调用失败' });
      }
    }
  }
}
