import {
  CanActivate,
  ExecutionContext,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import type { AssistantConnection } from '@prisma/client';
import type { Request, Response } from 'express';
import { assistantAccess } from './assistant-access';
import { AssistantConnectionsService } from './oauth/assistant-connections.service';
import { bearerChallenge } from './oauth/oauth-metadata';

/** `permissions` is already capped by `ASSISTANT_ACCESS`. */
export type AssistantRequest = Request & { assistantConnection: AssistantConnection };

/**
 * Who may reach the assistant address (ADR-0245): the holder of a live token from our own sign-in
 * server, whose connection was not disconnected. The route is `@Public()`, which only means the
 * app's own guard stays out of it: an app token or the `DEV_AUTH` bypass must never work here.
 *
 * It answers who, not what. Trips and permissions are checked by each tool.
 */
@Injectable()
export class AssistantAuthGuard implements CanActivate {
  constructor(private readonly connections: AssistantConnectionsService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (assistantAccess() === 'off') throw new NotFoundException();
    const http = context.switchToHttp();
    const req = http.getRequest<AssistantRequest>();

    const token = /^Bearer (\S+)$/i.exec(req.headers.authorization ?? '')?.[1];
    const connection = token && (await this.connections.authenticate(token));
    if (connection) {
      req.assistantConnection = connection;
      return true;
    }
    http
      .getResponse<Response>()
      .setHeader('WWW-Authenticate', bearerChallenge(token ? 'invalid_token' : undefined));
    throw new UnauthorizedException('Assistant sign-in required');
  }
}
