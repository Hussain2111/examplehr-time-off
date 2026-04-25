import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { LeaveBalance } from './entities/leave-balance.entity';
import { BalanceSyncLog } from './entities/balance-sync-log.entity';
import { BatchSyncItemDto } from '../sync/dto/batch-sync.dto';

@Injectable()
export class BalanceService {
  constructor(
    @InjectRepository(LeaveBalance)
    private readonly balanceRepo: Repository<LeaveBalance>,
    @InjectRepository(BalanceSyncLog)
    private readonly syncLogRepo: Repository<BalanceSyncLog>,
  ) {}

  async getByEmployee(employeeId: string): Promise<LeaveBalance[]> {
    const balances = await this.balanceRepo.find({ where: { employee_id: employeeId } });
    if (!balances.length) {
      throw new NotFoundException(`No balance records found for employee ${employeeId}`);
    }
    return balances;
  }

  async getByEmployeeAndLocation(employeeId: string, locationId: string): Promise<LeaveBalance | null> {
    return this.balanceRepo.findOne({
      where: { employee_id: employeeId, location_id: locationId },
    });
  }

  async deductBalance(balance: LeaveBalance, days: number, triggeredBy: string): Promise<void> {
    const previous = balance.available_days;
    balance.available_days = parseFloat((previous - days).toFixed(4));
    balance.used_days = parseFloat((balance.used_days + days).toFixed(4));
    balance.last_synced_at = new Date();
    await this.balanceRepo.save(balance);

    await this.syncLogRepo.save(
      this.syncLogRepo.create({
        balance_id: balance.id,
        sync_type: 'request_approved',
        previous_days: previous,
        new_days: balance.available_days,
        triggered_by: triggeredBy,
      })
    );
  }

  async restoreBalance(balance: LeaveBalance, days: number, triggeredBy: string): Promise<void> {
    const previous = balance.available_days;
    balance.available_days = parseFloat((previous + days).toFixed(4));
    balance.used_days = parseFloat((balance.used_days - days).toFixed(4));
    await this.balanceRepo.save(balance);

    await this.syncLogRepo.save(
      this.syncLogRepo.create({
        balance_id: balance.id,
        sync_type: 'request_failed_rollback',
        previous_days: previous,
        new_days: balance.available_days,
        triggered_by: triggeredBy,
      })
    );
  }

  async applyBatchSync(records: BatchSyncItemDto[]): Promise<{ updated: number; failed: number }> {
    let updated = 0;
    let failed = 0;

    for (const record of records) {
      const balance = await this.balanceRepo.findOne({
        where: { employee_id: record.employeeId, location_id: record.locationId },
      });

      if (!balance) {
        failed++;
        continue;
      }

      const previous = balance.available_days;
      balance.available_days = record.availableDays;
      balance.used_days = record.usedDays;
      balance.last_synced_at = new Date();
      await this.balanceRepo.save(balance);

      await this.syncLogRepo.save(
        this.syncLogRepo.create({
          balance_id: balance.id,
          sync_type: record.syncType,
          previous_days: previous,
          new_days: record.availableDays,
          triggered_by: record.triggeredBy,
        })
      );

      updated++;
    }

    return { updated, failed };
  }
}
