import { Test, TestingModule } from '@nestjs/testing';
import { BadRequestException } from '@nestjs/common';
import { SyncService } from '../sync.service';
import { BalanceService } from '../../leave-balances/balance.service';

const mockBalanceService = () => ({
  applyBatchSync: jest.fn(),
});

describe('SyncService', () => {
  let service: SyncService;
  let balanceService: ReturnType<typeof mockBalanceService>;

  const validRecord = {
    employeeId: 'emp-001',
    locationId: 'loc-uk',
    availableDays: 18,
    usedDays: 2,
    syncType: 'scheduled_sync',
    triggeredBy: 'hcm-batch-job',
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        SyncService,
        { provide: BalanceService, useFactory: mockBalanceService },
      ],
    }).compile();

    service = module.get<SyncService>(SyncService);
    balanceService = module.get(BalanceService);
  });

  it('throws 400 when records array is empty', async () => {
    await expect(service.processBatch({ records: [] })).rejects.toThrow(BadRequestException);
    expect(balanceService.applyBatchSync).not.toHaveBeenCalled();
  });

  it('delegates to BalanceService when records are valid', async () => {
    balanceService.applyBatchSync.mockResolvedValue({ updated: 1, failed: 0 });

    const result = await service.processBatch({ records: [validRecord] });

    expect(balanceService.applyBatchSync).toHaveBeenCalledWith([validRecord]);
    expect(result).toEqual({ updated: 1, failed: 0 });
  });

  it('returns correct updated and failed counts from BalanceService', async () => {
    balanceService.applyBatchSync.mockResolvedValue({ updated: 3, failed: 1 });

    const result = await service.processBatch({ records: [validRecord, validRecord, validRecord, validRecord] });

    expect(result.updated).toBe(3);
    expect(result.failed).toBe(1);
  });
});
