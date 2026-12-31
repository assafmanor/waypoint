import { All, Controller, NotFoundException, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { Public } from '../auth/public.decorator';
import { AssistantAuthGuard } from './assistant-auth.guard';

/** The one address people paste into their assistant (ADR-0245). MCP rather than REST, so it
 *  is not in the OpenAPI document. */
@ApiExcludeController()
@Public()
@UseGuards(AssistantAuthGuard)
@Controller('mcp')
export class McpController {
  @All()
  handle(): never {
    throw new NotFoundException();
  }
}
