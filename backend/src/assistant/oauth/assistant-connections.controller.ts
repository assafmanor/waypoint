import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  Param,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import {
  assistantConnectionSchema,
  assistantPermissionRequestSchema,
  assistantRedirectSchema,
  grantAssistantSchema,
  type AssistantConnection,
  type AssistantPermissionRequest,
  type AssistantRedirect,
  type GrantAssistantInput,
} from '@waypoint/shared';
import type { Request, Response } from 'express';
import { createZodDto, ZodSerializerDto } from 'nestjs-zod';
import { CurrentUser } from '../../auth/current-user.decorator';
import type { Principal } from '../../auth/principal';
import { ZodValidationPipe } from '../../common/zod-validation.pipe';
import { ApprovalsService } from '../approvals/approvals.service';
import { AssistantConnectionsService } from './assistant-connections.service';
import { AssistantAccessOnGuard } from './oauth.controller';

class AssistantConnectionDto extends createZodDto(assistantConnectionSchema) {}
class PermissionRequestDto extends createZodDto(assistantPermissionRequestSchema) {}
class GrantAssistantDto extends createZodDto(grantAssistantSchema) {}
class AssistantRedirectDto extends createZodDto(assistantRedirectSchema) {}

/** Listing and disconnecting work whatever `ASSISTANT_ACCESS` says. */
@ApiTags('assistants')
@ApiBearerAuth()
@Controller('me/assistants')
export class AssistantConnectionsController {
  constructor(
    private readonly connections: AssistantConnectionsService,
    private readonly approvals: ApprovalsService,
  ) {}

  @Get()
  @ApiOkResponse({ type: [AssistantConnectionDto] })
  @ZodSerializerDto([AssistantConnectionDto])
  async list(@CurrentUser() user: Principal): Promise<AssistantConnection[]> {
    const [connections, waiting] = await Promise.all([
      this.connections.list(user.userId),
      this.approvals.waitingByConnection(user.userId),
    ]);
    return connections.map((row) => ({ ...row, waiting: waiting.get(row.id) ?? 0 }));
  }

  @Delete(':id')
  @HttpCode(204)
  disconnect(@CurrentUser() user: Principal, @Param('id') id: string): Promise<void> {
    return this.connections.disconnect(user.userId, id);
  }
}

/** The permission page. The path is also the cookie's: see `ASSISTANT_REQUESTS_PATH`. */
@ApiTags('assistants')
@ApiBearerAuth()
@UseGuards(AssistantAccessOnGuard)
@Controller('me/assistant-requests')
export class AssistantRequestsController {
  constructor(private readonly connections: AssistantConnectionsService) {}

  @Get(':requestId')
  @Header('Cache-Control', 'no-store')
  @ApiOkResponse({ type: PermissionRequestDto })
  @ZodSerializerDto(PermissionRequestDto)
  get(
    @Param('requestId') id: string,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AssistantPermissionRequest> {
    return this.connections.getRequest(req, res, id);
  }

  @Post(':requestId/grant')
  @HttpCode(200)
  @ApiOkResponse({ type: AssistantRedirectDto })
  @ZodSerializerDto(AssistantRedirectDto)
  async grant(
    @CurrentUser() user: Principal,
    @Param('requestId') id: string,
    @Body(new ZodValidationPipe(grantAssistantSchema)) body: GrantAssistantDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AssistantRedirect> {
    const input = body as GrantAssistantInput;
    return { redirectUrl: await this.connections.grant(req, res, id, user.userId, input) };
  }

  @Post(':requestId/decline')
  @HttpCode(200)
  @ApiOkResponse({ type: AssistantRedirectDto })
  @ZodSerializerDto(AssistantRedirectDto)
  async decline(
    @Param('requestId') id: string,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AssistantRedirect> {
    return { redirectUrl: await this.connections.decline(req, res, id) };
  }
}
