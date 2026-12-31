import { Module } from '@nestjs/common';
import { McpController } from './mcp.controller';
import { AssistantWriteModule } from './write/assistant-write.module';

@Module({ imports: [AssistantWriteModule], controllers: [McpController] })
export class AssistantModule {}
