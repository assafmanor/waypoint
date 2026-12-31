import { Controller, Get, Header, HttpCode, Param, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { approvalViewSchema, type ApprovalView } from '@waypoint/shared';
import { createZodDto, ZodSerializerDto } from 'nestjs-zod';
import { CurrentUser } from '../../auth/current-user.decorator';
import type { Principal } from '../../auth/principal';
import { ApprovalsService } from './approvals.service';

class ApprovalViewDto extends createZodDto(approvalViewSchema) {}

/** The approval page (ADR-0245). Both answers return the request as it now stands. */
@ApiTags('assistants')
@ApiBearerAuth()
@Controller('me/assistant-approvals')
export class ApprovalsController {
  constructor(private readonly approvals: ApprovalsService) {}

  @Get(':id')
  @Header('Cache-Control', 'no-store')
  @ApiOkResponse({ type: ApprovalViewDto })
  @ZodSerializerDto(ApprovalViewDto)
  read(@CurrentUser() user: Principal, @Param('id') id: string): Promise<ApprovalView> {
    return this.approvals.read(user.userId, id);
  }

  @Post(':id/approve')
  @HttpCode(200)
  @ApiOkResponse({ type: ApprovalViewDto })
  @ZodSerializerDto(ApprovalViewDto)
  approve(@CurrentUser() user: Principal, @Param('id') id: string): Promise<ApprovalView> {
    return this.approvals.approve(user.userId, id, 'page');
  }

  @Post(':id/decline')
  @HttpCode(200)
  @ApiOkResponse({ type: ApprovalViewDto })
  @ZodSerializerDto(ApprovalViewDto)
  decline(@CurrentUser() user: Principal, @Param('id') id: string): Promise<ApprovalView> {
    return this.approvals.decline(user.userId, id, 'page');
  }
}
