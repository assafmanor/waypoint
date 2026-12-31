import { Module } from '@nestjs/common';
import { ApprovalsModule } from '../approvals/approvals.module';
import { UndoModule } from '../undo/undo.module';
import { UpdatesController } from './updates.controller';
import { UpdatesService } from './updates.service';

@Module({
  imports: [UndoModule, ApprovalsModule],
  controllers: [UpdatesController],
  providers: [UpdatesService],
})
export class UpdatesModule {}
