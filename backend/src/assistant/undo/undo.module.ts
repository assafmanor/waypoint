import { Module } from '@nestjs/common';
import { SyncModule } from '../../sync/sync.module';
import { MembershipGuard } from '../../trips/membership.guard';
import { UndoController } from './undo.controller';
import { UndoService } from './undo.service';

@Module({
  imports: [SyncModule],
  controllers: [UndoController],
  providers: [UndoService, MembershipGuard],
  exports: [UndoService],
})
export class UndoModule {}
