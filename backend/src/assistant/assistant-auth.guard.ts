import {
  CanActivate,
  ExecutionContext,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import type { Response } from 'express';
import { assistantAccess } from './assistant-access';

/**
 * Who may reach the assistant address (ADR-0245). Refuses everyone until assistant sign-in is
 * built. The route is `@Public()`, which only means the app's own guard stays out of it: an
 * app token or the `DEV_AUTH` bypass must never work here.
 */
@Injectable()
export class AssistantAuthGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    if (assistantAccess() === 'off') throw new NotFoundException();
    context.switchToHttp().getResponse<Response>().setHeader('WWW-Authenticate', 'Bearer');
    throw new UnauthorizedException('Assistant sign-in required');
  }
}
