import { Module } from '@nestjs/common';
import { ApprovalsModule } from './approvals/approvals.module';
import { BookingToolsService } from './approvals/booking-tools.service';
import type { AssistantToolSource } from './assistant-tool';
import { DocumentToolsService } from './documents/document-tools.service';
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
import { UpdatesModule } from './updates/updates.module';
import { AssistantWriteModule } from './write/assistant-write.module';
import { DescribePlacesService } from './write/describe-places.service';
import { ListToolsService } from './write/list-tools.service';
import { PlanToolsService } from './write/plan-tools.service';
import { TripToolsService } from './write/trip-tools.service';
import { UndoToolService } from './write/undo-tool.service';

@Module({
  imports: [UndoModule, UpdatesModule, AssistantWriteModule, ApprovalsModule],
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
    DocumentToolsService,
    {
      provide: ASSISTANT_TOOL_SOURCES,
      useFactory: (...sources: AssistantToolSource[]) => sources,
      inject: [
        AssistantReadTools,
        DocumentToolsService,
        PlanToolsService,
        ListToolsService,
        DescribePlacesService,
        TripToolsService,
        UndoToolService,
        BookingToolsService,
      ],
    },
  ],
})
export class AssistantModule {}
