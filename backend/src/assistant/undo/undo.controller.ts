import { Controller, HttpCode, Param, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiNoContentResponse, ApiQuery, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../../auth/current-user.decorator';
import type { Principal } from '../../auth/principal';
import { MembershipGuard } from '../../trips/membership.guard';
import { UndoService } from './undo.service';

/** Any member may undo any member's assistant request, as any member may edit the plan. */
@ApiTags('assistant')
@ApiBearerAuth()
@Controller('trips/:tripId/assistant-requests')
@UseGuards(MembershipGuard)
export class UndoController {
  constructor(private readonly undos: UndoService) {}

  @Post(':requestId/undo')
  @HttpCode(204)
  @ApiQuery({ name: 'confirm', required: false })
  @ApiNoContentResponse()
  undo(
    @CurrentUser() user: Principal,
    @Param('tripId') tripId: string,
    @Param('requestId') requestId: string,
    @Query('confirm') confirm: string | undefined,
  ): Promise<void> {
    return this.undos.undo(tripId, requestId, user.userId, confirm === 'true');
  }
}
