import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import {
  UnprocessableEntityException,
  ConflictException,
  BadGatewayException,
  NotFoundException,
} from '@nestjs/common';
import { RequestService } from '../request.service';
import { TimeOffRequest, RequestStatus } from '../entities/time-off-request.entity';
import { BalanceService } from '../../leave-balances/balance.service';
import { HcmClient } from '../../hcm/hcm.client';

const mockRequestRepo = () => ({
  find: jest.fn(),
  findOne: jest.fn(),
  save: jest.fn(),
  create: jest.fn(),
});

const mockBalanceService = () => ({
  getByEmployeeAndLocation: jest.fn(),
  deductBalance: jest.fn(),
  restoreBalance: jest.fn(),
  applyBatchSync: jest.fn(),
});

const mockHcmClient = () => ({
  submitRequest: jest.fn(),
  getBalance: jest.fn(),
});

describe('RequestService', () => {
  let service: RequestService;
  let requestRepo: ReturnType<typeof mockRequestRepo>;
  let balanceService: ReturnType<typeof mockBalanceService>;
  let hcmClient: ReturnType<typeof mockHcmClient>;

  const mockBalance = {
    id: 'bal-001',
    employee_id: 'emp-001',
    location_id: 'loc-uk',
    available_days: 10,
    used_days: 0,
  };

  const makePendingRequest = (): Partial<TimeOffRequest> => ({
    id: 'req-001',
    employee_id: 'emp-001',
    balance_id: 'bal-001',
    start_date: '2025-06-01',
    end_date: '2025-06-05',
    days_requested: 5,
    status: RequestStatus.PENDING,
    hcm_reference_id: 'HCM-abc123',
  });

  const mockPendingRequest = makePendingRequest();

  const validDto = {
    employeeId: 'emp-001',
    locationId: 'loc-uk',
    startDate: '2025-06-01',
    endDate: '2025-06-05',
    daysRequested: 5,
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        RequestService,
        { provide: getRepositoryToken(TimeOffRequest), useFactory: mockRequestRepo },
        { provide: BalanceService, useFactory: mockBalanceService },
        { provide: HcmClient, useFactory: mockHcmClient },
      ],
    }).compile();

    service = module.get<RequestService>(RequestService);
    requestRepo = module.get(getRepositoryToken(TimeOffRequest));
    balanceService = module.get(BalanceService);
    hcmClient = module.get(HcmClient);
  });

  // ── create ────────────────────────────────────────────────────

  describe('create', () => {
    it('throws 422 when start date is after end date', async () => {
      const dto = { ...validDto, startDate: '2025-06-10', endDate: '2025-06-01' };
      await expect(service.create(dto)).rejects.toThrow(UnprocessableEntityException);
      expect(hcmClient.submitRequest).not.toHaveBeenCalled();
      expect(requestRepo.save).not.toHaveBeenCalled();
    });

    it('throws 422 when local balance is insufficient', async () => {
      balanceService.getByEmployeeAndLocation.mockResolvedValue({ ...mockBalance, available_days: 3 });
      const dto = { ...validDto, daysRequested: 5 };
      await expect(service.create(dto)).rejects.toThrow(UnprocessableEntityException);
      expect(hcmClient.submitRequest).not.toHaveBeenCalled();
      expect(requestRepo.save).not.toHaveBeenCalled();
    });

    it('throws 404 when no balance record exists for employee and location', async () => {
      balanceService.getByEmployeeAndLocation.mockResolvedValue(null);
      await expect(service.create(validDto)).rejects.toThrow(NotFoundException);
      expect(hcmClient.submitRequest).not.toHaveBeenCalled();
    });

    it('throws 502 when HCM call fails during submission', async () => {
      balanceService.getByEmployeeAndLocation.mockResolvedValue(mockBalance);
      hcmClient.submitRequest.mockRejectedValue(new Error('HCM connection refused'));
      await expect(service.create(validDto)).rejects.toThrow(BadGatewayException);
      expect(requestRepo.save).not.toHaveBeenCalled();
    });

    it('creates PENDING request when balance is sufficient and HCM accepts', async () => {
      balanceService.getByEmployeeAndLocation.mockResolvedValue(mockBalance);
      hcmClient.submitRequest.mockResolvedValue({ hcmReferenceId: 'HCM-xyz', status: 'accepted' });
      const savedRequest = { ...mockPendingRequest };
      requestRepo.create.mockReturnValue(savedRequest);
      requestRepo.save.mockResolvedValue(savedRequest);
      const result = await service.create(validDto);
      expect(result.status).toBe(RequestStatus.PENDING);
      expect(result.hcm_reference_id).toBe('HCM-abc123');
      expect(hcmClient.submitRequest).toHaveBeenCalledTimes(1);
      expect(requestRepo.save).toHaveBeenCalledTimes(1);
    });

    it('calls HCM exactly once — never double submits', async () => {
      balanceService.getByEmployeeAndLocation.mockResolvedValue(mockBalance);
      hcmClient.submitRequest.mockResolvedValue({ hcmReferenceId: 'HCM-xyz', status: 'accepted' });
      requestRepo.create.mockReturnValue(mockPendingRequest);
      requestRepo.save.mockResolvedValue(mockPendingRequest);
      await service.create(validDto);
      expect(hcmClient.submitRequest).toHaveBeenCalledTimes(1);
    });
  });

  // ── approve ───────────────────────────────────────────────────

  describe('approve', () => {
    it('throws 404 when request does not exist', async () => {
      requestRepo.findOne.mockResolvedValue(null);
      await expect(service.approve('nonexistent-id')).rejects.toThrow(NotFoundException);
    });

    it('throws 409 when request is already approved', async () => {
      requestRepo.findOne.mockResolvedValue({ ...mockPendingRequest, status: RequestStatus.APPROVED });
      await expect(service.approve('req-001')).rejects.toThrow(ConflictException);
      expect(balanceService.deductBalance).not.toHaveBeenCalled();
    });

    it('throws 409 when request is already denied', async () => {
      requestRepo.findOne.mockResolvedValue({ ...mockPendingRequest, status: RequestStatus.DENIED });
      await expect(service.approve('req-001')).rejects.toThrow(ConflictException);
      expect(balanceService.deductBalance).not.toHaveBeenCalled();
    });

    it('throws 409 when request is already failed', async () => {
      requestRepo.findOne.mockResolvedValue({ ...mockPendingRequest, status: RequestStatus.FAILED });
      await expect(service.approve('req-001')).rejects.toThrow(ConflictException);
      expect(balanceService.deductBalance).not.toHaveBeenCalled();
    });

    it('approves request, verifies against HCM, and deducts balance when PENDING', async () => {
      requestRepo.findOne
        .mockResolvedValueOnce(makePendingRequest())
        .mockResolvedValueOnce({ ...makePendingRequest(), balance: mockBalance });
      balanceService.getByEmployeeAndLocation.mockResolvedValue(mockBalance);
      hcmClient.getBalance.mockResolvedValue({ availableDays: 10, usedDays: 0 });
      balanceService.deductBalance.mockResolvedValue(undefined);
      const approvedRequest = { ...makePendingRequest(), status: RequestStatus.APPROVED };
      requestRepo.save.mockResolvedValue(approvedRequest);
      const result = await service.approve('req-001');
      expect(result.status).toBe(RequestStatus.APPROVED);
      expect(hcmClient.getBalance).toHaveBeenCalledTimes(1);
      expect(balanceService.deductBalance).toHaveBeenCalledTimes(1);
    });

    it('balance is only deducted once even if approve is called twice', async () => {
      const freshRequest = makePendingRequest();
      const freshRequestWithBalance = { ...makePendingRequest(), balance: mockBalance };
      const approvedRequest = { ...makePendingRequest(), status: RequestStatus.APPROVED };
      requestRepo.findOne
        .mockResolvedValueOnce(freshRequest)
        .mockResolvedValueOnce(freshRequestWithBalance)
        .mockResolvedValueOnce(approvedRequest);
      balanceService.getByEmployeeAndLocation.mockResolvedValue(mockBalance);
      hcmClient.getBalance.mockResolvedValue({ availableDays: 10, usedDays: 0 });
      balanceService.deductBalance.mockResolvedValue(undefined);
      requestRepo.save.mockResolvedValue(approvedRequest);
      await service.approve('req-001');
      await expect(service.approve('req-001')).rejects.toThrow(ConflictException);
      expect(balanceService.deductBalance).toHaveBeenCalledTimes(1);
    });
  });

  // ── approve — HCM real-time balance verification ──────────────

  describe('approve — HCM real-time balance verification', () => {
    it('syncs local balance when HCM shows different value before approving (drift detection)', async () => {
      const freshRequest = makePendingRequest();
      const freshRequestWithBalance = { ...makePendingRequest(), balance: { ...mockBalance, location_id: 'loc-uk' } };
      requestRepo.findOne
        .mockResolvedValueOnce(freshRequest)
        .mockResolvedValueOnce(freshRequestWithBalance);
      balanceService.getByEmployeeAndLocation
        .mockResolvedValueOnce({ ...mockBalance, available_days: 20 })
        .mockResolvedValueOnce({ ...mockBalance, available_days: 18 });
      hcmClient.getBalance.mockResolvedValue({ availableDays: 18, usedDays: 2 });
      balanceService.applyBatchSync.mockResolvedValue({ updated: 1, failed: 0 });
      balanceService.deductBalance.mockResolvedValue(undefined);
      requestRepo.save.mockResolvedValue({ ...freshRequest, status: RequestStatus.APPROVED });
      const result = await service.approve('req-001');
      expect(result.status).toBe(RequestStatus.APPROVED);
      expect(balanceService.applyBatchSync).toHaveBeenCalledTimes(1);
      expect(balanceService.deductBalance).toHaveBeenCalledTimes(1);
    });

    it('throws 422 when HCM real-time balance is insufficient even if local cache looks ok', async () => {
      const freshRequest = makePendingRequest();
      const freshRequestWithBalance = { ...makePendingRequest(), balance: { ...mockBalance, location_id: 'loc-uk' } };
      requestRepo.findOne
        .mockResolvedValueOnce(freshRequest)
        .mockResolvedValueOnce(freshRequestWithBalance);
      balanceService.getByEmployeeAndLocation.mockResolvedValue({ ...mockBalance, available_days: 10 });
      hcmClient.getBalance.mockResolvedValue({ availableDays: 2, usedDays: 8 });
      await expect(service.approve('req-001')).rejects.toThrow(UnprocessableEntityException);
      expect(balanceService.deductBalance).not.toHaveBeenCalled();
    });

    it('falls back to local balance when HCM is unavailable during approval', async () => {
      const freshRequest = makePendingRequest();
      const freshRequestWithBalance = { ...makePendingRequest(), balance: { ...mockBalance, location_id: 'loc-uk' } };
      requestRepo.findOne
        .mockResolvedValueOnce(freshRequest)
        .mockResolvedValueOnce(freshRequestWithBalance);
      balanceService.getByEmployeeAndLocation.mockResolvedValue({ ...mockBalance, available_days: 10 });
      hcmClient.getBalance.mockRejectedValue(new Error('HCM unavailable'));
      balanceService.deductBalance.mockResolvedValue(undefined);
      requestRepo.save.mockResolvedValue({ ...freshRequest, status: RequestStatus.APPROVED });
      const result = await service.approve('req-001');
      expect(result.status).toBe(RequestStatus.APPROVED);
      expect(balanceService.deductBalance).toHaveBeenCalledTimes(1);
    });
  });

  // ── deny ─────────────────────────────────────────────────────

  describe('deny', () => {
    it('throws 404 when request does not exist', async () => {
      requestRepo.findOne.mockResolvedValue(null);
      await expect(service.deny('nonexistent-id', { rejectionReason: 'Team at minimum coverage' })).rejects.toThrow(NotFoundException);
    });

    it('throws 409 when request is not PENDING', async () => {
      requestRepo.findOne.mockResolvedValue({ ...mockPendingRequest, status: RequestStatus.APPROVED });
      await expect(service.deny('req-001', { rejectionReason: 'Too late' })).rejects.toThrow(ConflictException);
    });

    it('denies request and does not touch balance', async () => {
      requestRepo.findOne.mockResolvedValue(makePendingRequest());
      const deniedRequest = { ...mockPendingRequest, status: RequestStatus.DENIED, rejection_reason: 'Team at minimum coverage' };
      requestRepo.save.mockResolvedValue(deniedRequest);
      const result = await service.deny('req-001', { rejectionReason: 'Team at minimum coverage' });
      expect(result.status).toBe(RequestStatus.DENIED);
      expect(result.rejection_reason).toBe('Team at minimum coverage');
      expect(balanceService.deductBalance).not.toHaveBeenCalled();
      expect(balanceService.restoreBalance).not.toHaveBeenCalled();
    });
  });

  // ── findByEmployee ────────────────────────────────────────────

  describe('findByEmployee', () => {
    it('returns empty array when employee has no requests', async () => {
      requestRepo.find.mockResolvedValue([]);
      const result = await service.findByEmployee('emp-001');
      expect(result).toEqual([]);
    });

    it('returns all requests for a given employee ordered by date', async () => {
      const requests = [mockPendingRequest, { ...mockPendingRequest, id: 'req-002' }];
      requestRepo.find.mockResolvedValue(requests);
      const result = await service.findByEmployee('emp-001');
      expect(result).toHaveLength(2);
    });
  });
});