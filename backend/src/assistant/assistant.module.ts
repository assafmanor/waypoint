import { Module } from '@nestjs/common';
import { McpController } from './mcp.controller';
import {
  AssistantConnectionsController,
  AssistantRequestsController,
} from './oauth/assistant-connections.controller';
import { AssistantConnectionsService } from './oauth/assistant-connections.service';
import { OAuthProviderService } from './oauth/oauth-provider.service';
import { OAuthController } from './oauth/oauth.controller';
import { UndoModule } from './undo/undo.module';

@Module({
  imports: [UndoModule],
  controllers: [
    McpController,
    OAuthController,
    AssistantConnectionsController,
    AssistantRequestsController,
  ],
  providers: [OAuthProviderService, AssistantConnectionsService],
})
export class AssistantModule {}
