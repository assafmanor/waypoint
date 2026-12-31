import { Controller, Get } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { updatesSchema, type Updates } from '@waypoint/shared';
import { createZodDto, ZodSerializerDto } from 'nestjs-zod';
import { CurrentUser } from '../../auth/current-user.decorator';
import type { Principal } from '../../auth/principal';
import { UpdatesService } from './updates.service';

class UpdatesDto extends createZodDto(updatesSchema) {}

/** Under `me`, because one page covers every trip this person is in. */
@ApiTags('assistant')
@ApiBearerAuth()
@Controller('me/updates')
export class UpdatesController {
  constructor(private readonly updates: UpdatesService) {}

  @Get()
  @ApiOkResponse({ type: UpdatesDto })
  @ZodSerializerDto(UpdatesDto)
  read(@CurrentUser() user: Principal): Promise<Updates> {
    return this.updates.read(user.userId);
  }
}
