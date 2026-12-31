import { Module } from '@nestjs/common';
import type { AssistantToolSource } from './assistant-tool';
import { McpController } from './mcp.controller';
import { ASSISTANT_TOOL_SOURCES, McpService } from './mcp.service';
import { AssistantReadTools } from './read/read-tools';

@Module({
  controllers: [McpController],
  providers: [
    McpService,
    AssistantReadTools,
    {
      provide: ASSISTANT_TOOL_SOURCES,
      useFactory: (...sources: AssistantToolSource[]) => sources,
      inject: [AssistantReadTools],
    },
  ],
})
export class AssistantModule {}
