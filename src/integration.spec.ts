import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { TypeOrmModule, getRepositoryToken } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import * as request from 'supertest';
import * as http from 'http';

// Import all entities
import { Employee } from './employees/entities/employee.entity';
import { LeaveBalance } from './leave-balances/entities/leave-balance.entity';
import { BalanceSyncLog } from './leave-balances/entities/balance-sync-log.entity';
import { TimeOffRequest, RequestStatus } from './requests/entities/time-off-request.entity';

// Import all modules
import { BalanceModule } from './leave-balances/balance.module';
import { RequestModule } from './requests/request.module';
import { SyncModule } from './sync/sync.module';
import { HcmModule } from './hcm/hcm.module';

// Mock HCM server
const mockHcmApp = require('../mock-hcm/server');

describe('Integration Tests — Full Request Lifecycle', () => {
  let app: INestApplication;
  let moduleFixture: TestingModule;
  let mockHcmServer: http.Server;
  let mockHcmBaseUrl: string;
  let dataSource: DataSource;
  let balanceRepo: Repository<LeaveBalance>;

  const empId = 'emp-int-001';
  const locationId = 'loc-uk';
  let requestId: string;

  beforeAll(async () => {
    // Start mock HCM on a random available port
    await new Promise<void>((resolve) => {
      mockHcmServer = mockHcmApp.listen(0, () => {
        const addr = mockHcmServer.address() as { port: number };
        mockHcmBaseUrl = `http://localhost:${addr.port}`;
        resolve();
      });
    });

    process.env.HCM_BASE_URL = mockHcmBaseUrl;
    process.env.HCM_API_KEY = 'mock-hcm-secret';

    moduleFixture = await Test.createTestingModule({
      imports: [
        TypeOrmModule.forRoot({
          type: 'better-sqlite3',
          database: ':memory:',
          entities: [Employee, LeaveBalance, BalanceSyncLog, TimeOffRequest],
          synchronize: true,
          logging: false,
        }),
        BalanceModule,
        RequestModule,
        SyncModule,
        HcmModule,
      ],
    }).compile();

    app = moduleFixture.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    await app.init();

    // Use DataSource class as token — correct for TypeORM v0.3
    dataSource = moduleFixture.get<DataSource>(DataSource);
    balanceRepo = moduleFixture.get<Repository<LeaveBalance>>(getRepositoryToken(LeaveBalance));

    // Seed test employee using raw query via DataSource
    await dataSource.query(
      `INSERT INTO employees (id, employee_code, full_name, email) VALUES (?, ?, ?, ?)`,
      [empId, 'EMP-INT-001', 'Integration Tester', 'int@example.com'],
    );

    // Seed leave balance
    await dataSource.query(
      `INSERT INTO leave_balances (id, employee_id, location_id, available_days, used_days, last_synced_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ['bal-int-001', empId, locationId, 20, 0, new Date().toISOString(), new Date().toISOString()],
    );

    // Seed mock HCM
    await fetch(`${mockHcmBaseUrl}/control/seed`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ employeeId: empId, locationId, availableDays: 20, usedDays: 0 }),
    });
  });

  afterAll(async () => {
    await app.close();
    await new Promise<void>((resolve) => mockHcmServer.close(() => resolve()));
  });

  beforeEach(async () => {
    // Reset mock HCM state and re-seed between tests
    await fetch(`${mockHcmBaseUrl}/control/reset`, { method: 'POST' });
    await fetch(`${mockHcmBaseUrl}/control/seed`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ employeeId: empId, locationId, availableDays: 20, usedDays: 0 }),
    });

    // Reset local balance to 20 before each test
    await balanceRepo.update(
      { employee_id: empId, location_id: locationId },
      { available_days: 20, used_days: 0 },
    );
  });

  // ── Balance endpoints ─────────────────────────────────────────

  describe('GET /balances/:employeeId', () => {
    it('returns balance records for a seeded employee', async () => {
      const res = await request(app.getHttpServer())
        .get(`/balances/${empId}`)
        .expect(200);

      expect(Array.isArray(res.body)).toBe(true);
      expect(res.body[0].employee_id).toBe(empId);
      expect(res.body[0].available_days).toBe(20);
    });

    it('returns 404 for unknown employee', async () => {
      await request(app.getHttpServer())
        .get('/balances/emp-does-not-exist')
        .expect(404);
    });
  });

  // ── Happy path ────────────────────────────────────────────────

  describe('POST /requests — happy path', () => {
    it('creates a PENDING request when balance is sufficient', async () => {
      const res = await request(app.getHttpServer())
        .post('/requests')
        .send({
          employeeId: empId,
          locationId,
          startDate: '2025-08-01',
          endDate: '2025-08-05',
          daysRequested: 5,
        })
        .expect(201);

      expect(res.body.status).toBe(RequestStatus.PENDING);
      expect(res.body.hcm_reference_id).toBeDefined();
      expect(res.body.hcm_reference_id).toMatch(/^HCM-/);
      requestId = res.body.id;
    });

    it('returns 422 when days requested exceeds available balance', async () => {
      await request(app.getHttpServer())
        .post('/requests')
        .send({
          employeeId: empId,
          locationId,
          startDate: '2025-08-01',
          endDate: '2025-08-30',
          daysRequested: 999,
        })
        .expect(422);
    });

    it('returns 400 when start date is after end date', async () => {
      await request(app.getHttpServer())
        .post('/requests')
        .send({
          employeeId: empId,
          locationId,
          startDate: '2025-08-10',
          endDate: '2025-08-01',
          daysRequested: 5,
        })
        .expect(422);
    });

    it('returns 400 when required fields are missing', async () => {
      await request(app.getHttpServer())
        .post('/requests')
        .send({ employeeId: empId })
        .expect(400);
    });

    it('returns 502 when HCM is unavailable', async () => {
      // Force HCM to error
      await fetch(`${mockHcmBaseUrl}/control/config`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ forceError: true }),
      });

      await request(app.getHttpServer())
        .post('/requests')
        .send({
          employeeId: empId,
          locationId,
          startDate: '2025-08-01',
          endDate: '2025-08-05',
          daysRequested: 5,
        })
        .expect(502);
    });
  });

  // ── Approval path ─────────────────────────────────────────────

  describe('PATCH /requests/:id/approve', () => {
    beforeEach(async () => {
      // Create a fresh pending request before each approval test
      const res = await request(app.getHttpServer())
        .post('/requests')
        .send({
          employeeId: empId,
          locationId,
          startDate: '2025-09-01',
          endDate: '2025-09-03',
          daysRequested: 3,
        });
      requestId = res.body.id;
    });

    it('full happy path — approve deducts balance and marks APPROVED', async () => {
      const res = await request(app.getHttpServer())
        .patch(`/requests/${requestId}/approve`)
        .expect(200);

      expect(res.body.status).toBe(RequestStatus.APPROVED);

      // Verify balance was actually deducted in the DB
      const balanceRes = await request(app.getHttpServer())
        .get(`/balances/${empId}`)
        .expect(200);

      const ukBalance = balanceRes.body.find((b: any) => b.location_id === locationId);
      expect(ukBalance.available_days).toBe(17); // 20 - 3
    });

    it('returns 409 when approving an already approved request', async () => {
      await request(app.getHttpServer())
        .patch(`/requests/${requestId}/approve`)
        .expect(200);

      // Second approval attempt
      await request(app.getHttpServer())
        .patch(`/requests/${requestId}/approve`)
        .expect(409);
    });

    it('returns 404 for nonexistent request', async () => {
      await request(app.getHttpServer())
        .patch('/requests/nonexistent-id/approve')
        .expect(404);
    });
  });

  // ── Denial path ───────────────────────────────────────────────

  describe('PATCH /requests/:id/deny', () => {
    beforeEach(async () => {
      const res = await request(app.getHttpServer())
        .post('/requests')
        .send({
          employeeId: empId,
          locationId,
          startDate: '2025-10-01',
          endDate: '2025-10-03',
          daysRequested: 3,
        });
      requestId = res.body.id;
    });

    it('full denial path — balance unchanged after denial', async () => {
      const balanceBefore = await request(app.getHttpServer())
        .get(`/balances/${empId}`)
        .expect(200);
      const daysBefore = balanceBefore.body.find((b: any) => b.location_id === locationId).available_days;

      await request(app.getHttpServer())
        .patch(`/requests/${requestId}/deny`)
        .send({ rejectionReason: 'Team at minimum coverage' })
        .expect(200);

      const balanceAfter = await request(app.getHttpServer())
        .get(`/balances/${empId}`)
        .expect(200);
      const daysAfter = balanceAfter.body.find((b: any) => b.location_id === locationId).available_days;

      expect(daysAfter).toBe(daysBefore); // balance must not change
    });

    it('returns 400 when rejection reason is missing', async () => {
      await request(app.getHttpServer())
        .patch(`/requests/${requestId}/deny`)
        .send({})
        .expect(400);
    });

    it('returns 409 when denying an already denied request', async () => {
      await request(app.getHttpServer())
        .patch(`/requests/${requestId}/deny`)
        .send({ rejectionReason: 'First denial' })
        .expect(200);

      await request(app.getHttpServer())
        .patch(`/requests/${requestId}/deny`)
        .send({ rejectionReason: 'Second denial attempt' })
        .expect(409);
    });
  });

  // ── Batch sync ────────────────────────────────────────────────

  describe('PUT /sync/batch', () => {
    it('updates local balance from HCM batch — simulates year-end reset', async () => {
      const res = await request(app.getHttpServer())
        .put('/sync/batch')
        .send({
          records: [{
            employeeId: empId,
            locationId,
            availableDays: 25,
            usedDays: 0,
            syncType: 'year_end_reset',
            triggeredBy: 'hcm-scheduler',
          }],
        })
        .expect(200);

      expect(res.body.updated).toBe(1);
      expect(res.body.failed).toBe(0);

      // Verify balance was updated
      const balanceRes = await request(app.getHttpServer())
        .get(`/balances/${empId}`)
        .expect(200);

      const ukBalance = balanceRes.body.find((b: any) => b.location_id === locationId);
      expect(ukBalance.available_days).toBe(25);
    });

    it('reports failed count when employee/location not found', async () => {
      const res = await request(app.getHttpServer())
        .put('/sync/batch')
        .send({
          records: [{
            employeeId: 'emp-unknown',
            locationId: 'loc-unknown',
            availableDays: 10,
            usedDays: 0,
            syncType: 'batch_sync',
            triggeredBy: 'hcm-batch-job',
          }],
        })
        .expect(200);

      expect(res.body.failed).toBe(1);
      expect(res.body.updated).toBe(0);
    });

    it('returns 400 when records array is empty', async () => {
      await request(app.getHttpServer())
        .put('/sync/batch')
        .send({ records: [] })
        .expect(400);
    });
  });

  // ── Request history ───────────────────────────────────────────

  describe('GET /requests/employee/:employeeId', () => {
    it('returns empty array when employee has no requests', async () => {
      const res = await request(app.getHttpServer())
        .get(`/requests/employee/emp-no-requests`)
        .expect(200);

      expect(res.body).toEqual([]);
    });

    it('returns requests for employee after submission', async () => {
      await request(app.getHttpServer())
        .post('/requests')
        .send({
          employeeId: empId,
          locationId,
          startDate: '2025-11-01',
          endDate: '2025-11-02',
          daysRequested: 2,
        });

      const res = await request(app.getHttpServer())
        .get(`/requests/employee/${empId}`)
        .expect(200);

      expect(Array.isArray(res.body)).toBe(true);
      expect(res.body.length).toBeGreaterThan(0);
    });
  });
});