import { Controller, Put, Body } from '@nestjs/common';
import { SyncService } from './sync.service';
import { BatchSyncDto } from './dto/batch-sync.dto';

@Controller('sync')
export class SyncController {
  constructor(private readonly syncService: SyncService) {}

  @Put('batch')
  batch(@Body() dto: BatchSyncDto) {
    return this.syncService.processBatch(dto);
  }
}
