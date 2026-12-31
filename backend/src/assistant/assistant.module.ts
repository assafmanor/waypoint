import { Module } from '@nestjs/common';
import { McpController } from './mcp.controller';
import { UndoModule } from './undo/undo.module';

@Module({ imports: [UndoModule], controllers: [McpController] })
export class AssistantModule {}
