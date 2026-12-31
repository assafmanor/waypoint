import { Module } from '@nestjs/common';
import type { AssistantToolSource } from './assistant-tool';
import { McpController } from './mcp.controller';
import { ASSISTANT_TOOL_SOURCES, McpService } from './mcp.service';
import {
  AssistantConnectionsController,
  AssistantRequestsController,
} from './oauth/assistant-connections.controller';
import { AssistantConnectionsService } from './oauth/assistant-connections.service';
import { OAuthProviderService } from './oauth/oauth-provider.service';
import { OAuthController } from './oauth/oauth.controller';
import { AssistantReadTools } from './read/read-tools';
import { UndoModule } from './undo/undo.module';

@Module({
  imports: [UndoModule],
  controllers: [
    McpController,
    OAuthController,
    AssistantConnectionsController,
    AssistantRequestsController,
  ],
  providers: [
    OAuthProviderService,
    AssistantConnectionsService,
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
