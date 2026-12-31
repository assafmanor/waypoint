import {
  All,
  CanActivate,
  Controller,
  Get,
  Injectable,
  NotFoundException,
  PayloadTooLargeException,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { Public } from '../../auth/public.decorator';
import { assistantAccess } from '../assistant-access';
import { protectedResourceMetadata } from './oauth-metadata';
import { OAuthProviderService } from './oauth-provider.service';

/** Registering is open to anyone and stores a row, so what one caller can store is bounded. */
const MAX_REGISTRATION_LENGTH = 5_000;

@Injectable()
export class AssistantAccessOnGuard implements CanActivate {
  canActivate(): boolean {
    if (assistantAccess() === 'off') throw new NotFoundException();
    return true;
  }
}

/** The addresses assistants use to sign in. The library answers all but the first. */
@ApiExcludeController()
@Public()
@UseGuards(AssistantAccessOnGuard)
@Controller()
export class OAuthController {
  constructor(private readonly oauth: OAuthProviderService) {}

  @Get(['.well-known/oauth-protected-resource', '.well-known/oauth-protected-resource/mcp'])
  protectedResource() {
    return protectedResourceMetadata();
  }

  @Post('oauth/register')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  register(@Req() req: Request, @Res() res: Response) {
    if (JSON.stringify(req.body ?? {}).length > MAX_REGISTRATION_LENGTH) {
      throw new PayloadTooLargeException();
    }
    // Said out loud, or the library issues a secret that its own token address then refuses.
    if (req.body && typeof req.body === 'object') req.body.token_endpoint_auth_method ??= 'none';
    return this.oauth.handle(req, res);
  }

  // Each one stores a waiting request and may fetch the assistant's document.
  @Get('oauth/auth')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  authorize(@Req() req: Request, @Res() res: Response) {
    return this.oauth.handle(req, res);
  }

  @All([
    '.well-known/oauth-authorization-server',
    '.well-known/openid-configuration',
    'oauth/*path',
  ])
  handle(@Req() req: Request, @Res() res: Response) {
    return this.oauth.handle(req, res);
  }
}
