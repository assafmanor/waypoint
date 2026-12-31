import { All, BadRequestException, Controller, Req, Res, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { AssistantConnection } from '@prisma/client';
import type { Request, Response } from 'express';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { Public } from '../auth/public.decorator';
import { MINUTE_TTL_MS } from '../places/places-throttler.guard';
import { AssistantAuthGuard } from './assistant-auth.guard';
import { AssistantThrottlerGuard } from './assistant-throttler.guard';
import { McpService } from './mcp.service';

/** A request that `AssistantAuthGuard` let through. */
export type AssistantRequest = Request & { assistantConnection: AssistantConnection };

/** Only a backstop against a flood of bad tokens. The app's own 300 a minute would be shared
 *  by everybody whose assistant calls from the same address. */
const PER_IP_PER_MINUTE = 3000;

/** The one address people paste into their assistant (ADR-0245). MCP rather than REST, so it
 *  is not in the OpenAPI document. */
@ApiExcludeController()
@Public()
@Throttle({ default: { limit: PER_IP_PER_MINUTE, ttl: MINUTE_TTL_MS } })
@UseGuards(AssistantAuthGuard, AssistantThrottlerGuard)
@Controller('mcp')
export class McpController {
  constructor(private readonly mcp: McpService) {}

  @All()
  async handle(@Req() req: AssistantRequest, @Res() res: Response): Promise<void> {
    // A batch would count as one request against the person's limit. The standard dropped them.
    if (Array.isArray(req.body)) throw new BadRequestException('Batches are not supported');

    const gone = new AbortController();
    res.on('close', () => gone.abort());
    const headers = new Headers();
    for (const [name, value] of Object.entries(req.headers)) {
      // The token stops here: nothing behind this line needs it.
      if (name !== 'authorization' && name !== 'cookie' && typeof value === 'string') {
        headers.set(name, value);
      }
    }
    const answer = await this.mcp.handle(
      req.assistantConnection,
      new globalThis.Request(new URL(req.originalUrl, 'http://travelive'), {
        method: req.method,
        headers,
        signal: gone.signal,
      }),
      req.method === 'POST' ? req.body : undefined,
    );

    res.status(answer.status);
    answer.headers.forEach((value, name) => res.setHeader(name, value));
    res.setHeader('Cache-Control', 'no-store');
    if (!answer.body) {
      res.end();
      return;
    }
    // A person closing their assistant mid-answer is not an error.
    await pipeline(Readable.fromWeb(answer.body as never), res).catch(() => undefined);
  }
}
