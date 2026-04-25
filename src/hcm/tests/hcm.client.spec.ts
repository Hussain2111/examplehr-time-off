import { Test, TestingModule } from '@nestjs/testing';
import { HttpService } from '@nestjs/axios';
import { HcmClient } from '../hcm.client';
import { of, throwError } from 'rxjs';
import { AxiosResponse } from 'axios';

const mockHttpService = () => ({
  post: jest.fn(),
  get: jest.fn(),
});

const makeAxiosResponse = (data: any): AxiosResponse => ({
  data,
  status: 200,
  statusText: 'OK',
  headers: {},
  config: { headers: {} } as any,
});

describe('HcmClient', () => {
  let client: HcmClient;
  let httpService: ReturnType<typeof mockHttpService>;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        HcmClient,
        { provide: HttpService, useFactory: mockHttpService },
      ],
    }).compile();

    client = module.get<HcmClient>(HcmClient);
    httpService = module.get(HttpService);

    process.env.HCM_BASE_URL = 'http://localhost:4000';
    process.env.HCM_API_KEY = 'mock-hcm-secret';
  });

  // ── submitRequest ─────────────────────────────────────────────

  describe('submitRequest', () => {
    const payload = {
      employeeId: 'emp-001',
      locationId: 'loc-uk',
      startDate: '2025-06-01',
      endDate: '2025-06-05',
      daysRequested: 5,
    };

    it('returns hcmReferenceId on successful submission', async () => {
      const hcmResponse = { hcmReferenceId: 'HCM-abc123', status: 'accepted' };
      httpService.post.mockReturnValue(of(makeAxiosResponse(hcmResponse)));

      const result = await client.submitRequest(payload);

      expect(result.hcmReferenceId).toBe('HCM-abc123');
      expect(result.status).toBe('accepted');
    });

    it('calls the correct HCM endpoint with the correct payload', async () => {
      httpService.post.mockReturnValue(of(makeAxiosResponse({ hcmReferenceId: 'HCM-xyz', status: 'accepted' })));

      await client.submitRequest(payload);

      expect(httpService.post).toHaveBeenCalledWith(
        'http://localhost:4000/hcm/requests',
        payload,
        expect.objectContaining({
          headers: expect.objectContaining({ 'x-api-key': 'mock-hcm-secret' }),
          timeout: 5000,
        }),
      );
    });

    it('throws when HCM returns an error', async () => {
      httpService.post.mockReturnValue(throwError(() => new Error('HCM connection refused')));

      await expect(client.submitRequest(payload)).rejects.toThrow('HCM connection refused');
    });

    it('throws when HCM times out', async () => {
      httpService.post.mockReturnValue(throwError(() => new Error('timeout of 5000ms exceeded')));

      await expect(client.submitRequest(payload)).rejects.toThrow('timeout of 5000ms exceeded');
    });
  });

  // ── getBalance ────────────────────────────────────────────────

  describe('getBalance', () => {
    it('returns balance data for a valid employee and location', async () => {
      const balanceResponse = {
        employeeId: 'emp-001',
        locationId: 'loc-uk',
        availableDays: 20,
        usedDays: 0,
      };
      httpService.get.mockReturnValue(of(makeAxiosResponse(balanceResponse)));

      const result = await client.getBalance('emp-001', 'loc-uk');

      expect(result.employeeId).toBe('emp-001');
      expect(result.locationId).toBe('loc-uk');
      expect(result.availableDays).toBe(20);
    });

    it('calls the correct HCM endpoint with employee and location IDs', async () => {
      httpService.get.mockReturnValue(of(makeAxiosResponse({
        employeeId: 'emp-001',
        locationId: 'loc-uk',
        availableDays: 20,
        usedDays: 0,
      })));

      await client.getBalance('emp-001', 'loc-uk');

      expect(httpService.get).toHaveBeenCalledWith(
        'http://localhost:4000/hcm/balances/emp-001/loc-uk',
        expect.objectContaining({
          headers: expect.objectContaining({ 'x-api-key': 'mock-hcm-secret' }),
          timeout: 5000,
        }),
      );
    });

    it('throws when HCM returns an error on balance fetch', async () => {
      httpService.get.mockReturnValue(throwError(() => new Error('HCM unavailable')));

      await expect(client.getBalance('emp-001', 'loc-uk')).rejects.toThrow('HCM unavailable');
    });

    it('throws when employee or location not found in HCM', async () => {
      httpService.get.mockReturnValue(throwError(() => new Error('Request failed with status code 404')));

      await expect(client.getBalance('emp-unknown', 'loc-unknown')).rejects.toThrow('404');
    });
  });
});