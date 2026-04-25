import { Injectable, Logger } from '@nestjs/common';
import { HttpService } from '@nestjs/axios';
import { firstValueFrom } from 'rxjs';

export interface HcmSubmitPayload {
  employeeId: string;
  locationId: string;
  startDate: string;
  endDate: string;
  daysRequested: number;
}

export interface HcmSubmitResponse {
  hcmReferenceId: string;
  status: string;
}

export interface HcmBalanceResponse {
  employeeId: string;
  locationId: string;
  availableDays: number;
  usedDays: number;
}

@Injectable()
export class HcmClient {
  private readonly logger = new Logger(HcmClient.name);
  private readonly baseUrl: string;

  constructor(private readonly httpService: HttpService) {
    this.baseUrl = process.env.HCM_BASE_URL || 'http://localhost:4000';
  }

  async submitRequest(payload: HcmSubmitPayload): Promise<HcmSubmitResponse> {
    try {
      const response = await firstValueFrom(
        this.httpService.post(`${this.baseUrl}/hcm/requests`, payload, {
          headers: { 'x-api-key': process.env.HCM_API_KEY },
          timeout: 5000,
        })
      );
      return response.data;
    } catch (error) {
      this.logger.error(`HCM submitRequest failed: ${error.message}`);
      throw error;
    }
  }

  async getBalance(employeeId: string, locationId: string): Promise<HcmBalanceResponse> {
    try {
      const response = await firstValueFrom(
        this.httpService.get(`${this.baseUrl}/hcm/balances/${employeeId}/${locationId}`, {
          headers: { 'x-api-key': process.env.HCM_API_KEY },
          timeout: 5000,
        })
      );
      return response.data;
    } catch (error) {
      this.logger.error(`HCM getBalance failed: ${error.message}`);
      throw error;
    }
  }
}
