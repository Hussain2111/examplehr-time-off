import { Injectable, BadRequestException } from '@nestjs/common';
import { BalanceService } from '../leave-balances/balance.service';
import { BatchSyncDto } from './dto/batch-sync.dto';

@Injectable()
export class SyncService {
  constructor(private readonly balanceService: BalanceService) {}

  async processBatch(dto: BatchSyncDto): Promise<{ updated: number; failed: number }> {
    if (!dto.records || dto.records.length === 0) {
      throw new BadRequestException('Batch sync payload must contain at least one record');
    }
    return this.balanceService.applyBatchSync(dto.records);
  }
}
