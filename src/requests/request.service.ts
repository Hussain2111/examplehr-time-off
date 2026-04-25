import {
  Injectable, NotFoundException, UnprocessableEntityException,
  ConflictException, BadGatewayException, Logger,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { TimeOffRequest, RequestStatus } from './entities/time-off-request.entity';
import { CreateRequestDto } from './dto/create-request.dto';
import { DenyRequestDto } from './dto/deny-request.dto';
import { BalanceService } from '../leave-balances/balance.service';
import { HcmClient } from '../hcm/hcm.client';

@Injectable()
export class RequestService {
  private readonly logger = new Logger(RequestService.name);

  constructor(
    @InjectRepository(TimeOffRequest)
    private readonly requestRepo: Repository<TimeOffRequest>,
    private readonly balanceService: BalanceService,
    private readonly hcmClient: HcmClient,
  ) {}

  async create(dto: CreateRequestDto): Promise<TimeOffRequest> {
    // 1. Validate date logic
    if (new Date(dto.startDate) > new Date(dto.endDate)) {
      throw new UnprocessableEntityException('startDate cannot be after endDate');
    }

    // 2. Check local balance — defensive validation, do not rely solely on HCM
    const balance = await this.balanceService.getByEmployeeAndLocation(
      dto.employeeId, dto.locationId,
    );

    if (!balance) {
      throw new NotFoundException(
        `No balance record found for employee ${dto.employeeId} at location ${dto.locationId}`,
      );
    }

    if (balance.available_days < dto.daysRequested) {
      throw new UnprocessableEntityException(
        `Insufficient balance. Available: ${balance.available_days}, Requested: ${dto.daysRequested}`,
      );
    }

    // 3. Submit to HCM
    let hcmReferenceId: string | null = null;
    try {
      const hcmResponse = await this.hcmClient.submitRequest({
        employeeId: dto.employeeId,
        locationId: dto.locationId,
        startDate: dto.startDate,
        endDate: dto.endDate,
        daysRequested: dto.daysRequested,
      });
      hcmReferenceId = hcmResponse.hcmReferenceId;
    } catch (error) {
      this.logger.error(`HCM rejected request: ${error.message}`);
      throw new BadGatewayException('HCM is unavailable or returned an unexpected error');
    }

    // 4. Persist as PENDING
    const request = this.requestRepo.create({
      employee_id: dto.employeeId,
      balance_id: balance.id,
      start_date: dto.startDate,
      end_date: dto.endDate,
      days_requested: dto.daysRequested,
      status: RequestStatus.PENDING,
      hcm_reference_id: hcmReferenceId,
    });

    return this.requestRepo.save(request);
  }

  async findByEmployee(employeeId: string): Promise<TimeOffRequest[]> {
    return this.requestRepo.find({
      where: { employee_id: employeeId },
      order: { created_at: 'DESC' },
    });
  }

  async findById(id: string): Promise<TimeOffRequest> {
    const request = await this.requestRepo.findOne({ where: { id } });
    if (!request) throw new NotFoundException(`Request ${id} not found`);
    return request;
  }

  async approve(id: string): Promise<TimeOffRequest> {
    const request = await this.findById(id);

    if (request.status !== RequestStatus.PENDING) {
      throw new ConflictException(`Request is ${request.status} and cannot be approved`);
    }

    const requestWithBalance = await this.requestRepo.findOne({ where: { id }, relations: ['balance'] });
    const locationId = requestWithBalance.balance.location_id;

    const balance = await this.balanceService.getByEmployeeAndLocation(
      request.employee_id,
      locationId,
    );

    // Use HCM real-time API to verify current balance before approving.
    // Local balance is a cache and may have drifted since the request was submitted
    // (e.g. a work anniversary bonus or year-end reset happened in HCM independently).
    // This is the defensive check the brief requires.
    try {
      const hcmBalance = await this.hcmClient.getBalance(request.employee_id, locationId);

      if (hcmBalance.availableDays < request.days_requested) {
        throw new UnprocessableEntityException(
          `HCM balance insufficient for approval. HCM shows ${hcmBalance.availableDays} available, request requires ${request.days_requested}`,
        );
      }

      // If HCM balance differs from local cache, sync first then deduct
      if (hcmBalance.availableDays !== balance.available_days) {
        this.logger.warn(
          `Balance drift detected for employee ${request.employee_id} at ${locationId}. ` +
          `Local: ${balance.available_days}, HCM: ${hcmBalance.availableDays}. Syncing before approval.`,
        );
        await this.balanceService.applyBatchSync([{
          employeeId: request.employee_id,
          locationId,
          availableDays: hcmBalance.availableDays,
          usedDays: hcmBalance.usedDays,
          syncType: 'pre_approval_sync',
          triggeredBy: `approve:${id}`,
        }]);
        const synced = await this.balanceService.getByEmployeeAndLocation(request.employee_id, locationId);
        await this.balanceService.deductBalance(synced, request.days_requested, `request:${id}`);
      } else {
        await this.balanceService.deductBalance(balance, request.days_requested, `request:${id}`);
      }
    } catch (error) {
      if (error instanceof UnprocessableEntityException) throw error;
      // HCM temporarily unavailable — fall back to local balance with a warning.
      // The brief acknowledges HCM may not always be available.
      this.logger.warn(`HCM getBalance unavailable during approval, using local balance: ${error.message}`);
      await this.balanceService.deductBalance(balance, request.days_requested, `request:${id}`);
    }

    request.status = RequestStatus.APPROVED;
    return this.requestRepo.save(request);
  }

  async deny(id: string, dto: DenyRequestDto): Promise<TimeOffRequest> {
    const request = await this.findById(id);

    if (request.status !== RequestStatus.PENDING) {
      throw new ConflictException(`Request is ${request.status} and cannot be denied`);
    }

    request.status = RequestStatus.DENIED;
    request.rejection_reason = dto.rejectionReason;
    return this.requestRepo.save(request);
  }
}