import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { NotFoundException } from '@nestjs/common';
import { BalanceService } from '../balance.service';
import { LeaveBalance } from '../entities/leave-balance.entity';
import { BalanceSyncLog } from '../entities/balance-sync-log.entity';

const mockBalanceRepo = () => ({
  find: jest.fn(),
  findOne: jest.fn(),
  save: jest.fn(),
  create: jest.fn(),
});

const mockSyncLogRepo = () => ({
  save: jest.fn(),
  create: jest.fn(),
});

describe('BalanceService', () => {
  let service: BalanceService;
  let balanceRepo: ReturnType<typeof mockBalanceRepo>;
  let syncLogRepo: ReturnType<typeof mockSyncLogRepo>;

  const mockBalance: Partial<LeaveBalance> = {
    id: 'bal-001',
    employee_id: 'emp-001',
    location_id: 'loc-uk',
    available_days: 20,
    used_days: 0,
    last_synced_at: new Date(),
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        BalanceService,
        { provide: getRepositoryToken(LeaveBalance), useFactory: mockBalanceRepo },
        { provide: getRepositoryToken(BalanceSyncLog), useFactory: mockSyncLogRepo },
      ],
    }).compile();

    service = module.get<BalanceService>(BalanceService);
    balanceRepo = module.get(getRepositoryToken(LeaveBalance));
    syncLogRepo = module.get(getRepositoryToken(BalanceSyncLog));

    // Default: create passes through to the object
    syncLogRepo.create.mockImplementation((data) => data);
    syncLogRepo.save.mockResolvedValue({});
  });

  // ── getByEmployee ─────────────────────────────────────────────

  describe('getByEmployee', () => {
    it('returns balance records when employee exists', async () => {
      balanceRepo.find.mockResolvedValue([mockBalance]);

      const result = await service.getByEmployee('emp-001');

      expect(result).toHaveLength(1);
      expect(result[0].employee_id).toBe('emp-001');
    });

    it('throws 404 when no balance records found for employee', async () => {
      balanceRepo.find.mockResolvedValue([]);

      await expect(service.getByEmployee('emp-999')).rejects.toThrow(NotFoundException);
    });

    it('returns multiple balances for employee with multiple locations', async () => {
      const uaeBalance = { ...mockBalance, id: 'bal-002', location_id: 'loc-uae', available_days: 30 };
      balanceRepo.find.mockResolvedValue([mockBalance, uaeBalance]);

      const result = await service.getByEmployee('emp-001');

      expect(result).toHaveLength(2);
    });
  });

  // ── deductBalance ─────────────────────────────────────────────

  describe('deductBalance', () => {
    it('reduces available_days by the requested amount', async () => {
      const balance = { ...mockBalance, available_days: 20 } as LeaveBalance;
      balanceRepo.save.mockResolvedValue(balance);

      await service.deductBalance(balance, 5, 'request:req-001');

      expect(balance.available_days).toBe(15);
      expect(balance.used_days).toBe(5);
    });

    it('writes a sync log entry after deduction', async () => {
      const balance = { ...mockBalance, available_days: 20 } as LeaveBalance;
      balanceRepo.save.mockResolvedValue(balance);

      await service.deductBalance(balance, 5, 'request:req-001');

      expect(syncLogRepo.save).toHaveBeenCalledTimes(1);
      expect(syncLogRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({
          sync_type: 'request_approved',
          previous_days: 20,
          new_days: 15,
          triggered_by: 'request:req-001',
        }),
      );
    });

    it('handles partial day deductions correctly', async () => {
      const balance = { ...mockBalance, available_days: 10 } as LeaveBalance;
      balanceRepo.save.mockResolvedValue(balance);

      await service.deductBalance(balance, 0.5, 'request:req-001');

      expect(balance.available_days).toBe(9.5);
      expect(balance.used_days).toBe(0.5);
    });
  });

  // ── restoreBalance ────────────────────────────────────────────

  describe('restoreBalance', () => {
    it('restores available_days when a failed request is rolled back', async () => {
      const balance = { ...mockBalance, available_days: 15, used_days: 5 } as LeaveBalance;
      balanceRepo.save.mockResolvedValue(balance);

      await service.restoreBalance(balance, 5, 'rollback:req-001');

      expect(balance.available_days).toBe(20);
      expect(balance.used_days).toBe(0);
    });

    it('writes a sync log entry for the rollback', async () => {
      const balance = { ...mockBalance, available_days: 15, used_days: 5 } as LeaveBalance;
      balanceRepo.save.mockResolvedValue(balance);

      await service.restoreBalance(balance, 5, 'rollback:req-001');

      expect(syncLogRepo.save).toHaveBeenCalledTimes(1);
      expect(syncLogRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({
          sync_type: 'request_failed_rollback',
          previous_days: 15,
          new_days: 20,
        }),
      );
    });
  });

  // ── applyBatchSync ────────────────────────────────────────────

  describe('applyBatchSync', () => {
    const batchRecord = {
      employeeId: 'emp-001',
      locationId: 'loc-uk',
      availableDays: 18,
      usedDays: 2,
      syncType: 'scheduled_sync',
      triggeredBy: 'hcm-batch-job',
    };

    it('updates balance and writes sync log for each valid record', async () => {
      balanceRepo.findOne.mockResolvedValue({ ...mockBalance } as LeaveBalance);
      balanceRepo.save.mockResolvedValue({});

      const result = await service.applyBatchSync([batchRecord]);

      expect(result.updated).toBe(1);
      expect(result.failed).toBe(0);
      expect(balanceRepo.save).toHaveBeenCalledTimes(1);
      expect(syncLogRepo.save).toHaveBeenCalledTimes(1);
    });

    it('counts failed records when employee/location not found', async () => {
      balanceRepo.findOne.mockResolvedValue(null);

      const result = await service.applyBatchSync([batchRecord]);

      expect(result.updated).toBe(0);
      expect(result.failed).toBe(1);
      expect(balanceRepo.save).not.toHaveBeenCalled();
    });

    it('processes multiple records and reports correct counts', async () => {
      const ukBalance = { ...mockBalance } as LeaveBalance;
      const uaeBalance = { ...mockBalance, id: 'bal-002', location_id: 'loc-uae' } as LeaveBalance;

      balanceRepo.findOne
        .mockResolvedValueOnce(ukBalance)
        .mockResolvedValueOnce(uaeBalance)
        .mockResolvedValueOnce(null); // third record not found

      balanceRepo.save.mockResolvedValue({});

      const records = [
        batchRecord,
        { ...batchRecord, locationId: 'loc-uae' },
        { ...batchRecord, employeeId: 'emp-999' }, // will fail
      ];

      const result = await service.applyBatchSync(records);

      expect(result.updated).toBe(2);
      expect(result.failed).toBe(1);
    });

    it('writes the correct previous and new days in the sync log', async () => {
      const balance = { ...mockBalance, available_days: 20 } as LeaveBalance;
      balanceRepo.findOne.mockResolvedValue(balance);
      balanceRepo.save.mockResolvedValue({});

      await service.applyBatchSync([{ ...batchRecord, availableDays: 18 }]);

      expect(syncLogRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({
          previous_days: 20,
          new_days: 18,
          sync_type: 'scheduled_sync',
          triggered_by: 'hcm-batch-job',
        }),
      );
    });

    it('simulates HCM anniversary bonus — balance increases without our service initiating it', async () => {
      // This test documents the key architectural challenge:
      // HCM can increase balances independently (work anniversary, year-end reset).
      // Our batch sync must accept increases, not just decreases.
      const balance = { ...mockBalance, available_days: 15 } as LeaveBalance;
      balanceRepo.findOne.mockResolvedValue(balance);
      balanceRepo.save.mockResolvedValue({});

      const result = await service.applyBatchSync([
        { ...batchRecord, availableDays: 20, syncType: 'anniversary_bonus', triggeredBy: 'hcm-scheduler' },
      ]);

      expect(result.updated).toBe(1);
      expect(balance.available_days).toBe(20); // balance went UP
      expect(syncLogRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({
          sync_type: 'anniversary_bonus',
          previous_days: 15,
          new_days: 20,
        }),
      );
    });
  });
});
