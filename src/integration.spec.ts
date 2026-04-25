import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import * as request from 'supertest';
import * as http from 'http';

import { Employee } from './employees/entities/employee.entity';
import { LeaveBalance } from './leave-balances/entities/leave-balance.entity';
import { BalanceSyncLog } from './leave-balances/entities/balance-sync-log.entity';
import { TimeOffRequest, RequestStatus } from './requests/entities/time-off-request.entity';

import { BalanceModule } from './leave-balances/balance.module';
import { RequestModule } from './requests/request.module';
import { SyncModule } from './sync/sync.module';
import { HcmModule } from './hcm/hcm.module';

const mockHcmApp = require('../mock-hcm/server');

let app: INestApplication;
let moduleFixture: TestingModule;
let mockHcmServer: http.Server;
let mockHcmBaseUrl: string;
let dataSource: DataSource;
let idCounter = 0;

async function seedEmployee(availableDays = 20): Promise<{ empId: string; locationId: string }> {
  idCounter++;
  const empId = `emp-test-${idCounter}`;
  const locationId = 'loc-uk';

  await dataSource.query(
    `INSERT INTO employees (id, employee_code, full_name, email) VALUES (?, ?, ?, ?)`,
    [empId, `EMP-${idCounter}`, `Test Employee ${idCounter}`, `test${idCounter}@example.com`],
  );
  await dataSource.query(
    `INSERT INTO leave_balances (id, employee_id, location_id, available_days, used_days, last_synced_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [`bal-${idCounter}`, empId, locationId, availableDays, 0, new Date().toISOString(), new Date().toISOString()],
  );
  await fetch(`${mockHcmBaseUrl}/control/seed`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ employeeId: empId, locationId, availableDays, usedDays: 0 }),
  });

  return { empId, locationId };
}

beforeAll(async () => {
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

  dataSource = moduleFixture.get<DataSource>(DataSource);
});

afterAll(async () => {
  await app.close();
  await new Promise<void>((resolve) => mockHcmServer.close(() => resolve()));
});

beforeEach(async () => {
  await fetch(`${mockHcmBaseUrl}/control/reset`, { method: 'POST' });
});

describe('GET /balances/:employeeId', () => {
  it('returns balance records for a seeded employee', async () => {
    const { empId } = await seedEmployee(20);
    const res = await request(app.getHttpServer()).get(`/balances/${empId}`).expect(200);
    expect(Array.isArray(res.body)).toBe(true);
    expect(res.body[0].employee_id).toBe(empId);
    expect(res.body[0].available_days).toBe(20);
  });

  it('returns 404 for unknown employee', async () => {
    await request(app.getHttpServer()).get('/balances/emp-does-not-exist').expect(404);
  });
});

describe('POST /requests', () => {
  it('creates a PENDING request when balance is sufficient', async () => {
    const { empId, locationId } = await seedEmployee(20);
    const res = await request(app.getHttpServer())
      .post('/requests')
      .send({ employeeId: empId, locationId, startDate: '2025-08-01', endDate: '2025-08-05', daysRequested: 5 })
      .expect(201);
    expect(res.body.status).toBe(RequestStatus.PENDING);
    expect(res.body.hcm_reference_id).toMatch(/^HCM-/);
  });

  it('returns 422 when days requested exceeds available balance', async () => {
    const { empId, locationId } = await seedEmployee(3);
    await request(app.getHttpServer())
      .post('/requests')
      .send({ employeeId: empId, locationId, startDate: '2025-08-01', endDate: '2025-08-10', daysRequested: 10 })
      .expect(422);
  });

  it('returns 422 when start date is after end date', async () => {
    const { empId, locationId } = await seedEmployee(20);
    await request(app.getHttpServer())
      .post('/requests')
      .send({ employeeId: empId, locationId, startDate: '2025-08-10', endDate: '2025-08-01', daysRequested: 5 })
      .expect(422);
  });

  it('returns 400 when required fields are missing', async () => {
    const { empId } = await seedEmployee(20);
    await request(app.getHttpServer()).post('/requests').send({ employeeId: empId }).expect(400);
  });

  it('returns 502 when HCM is unavailable', async () => {
    const { empId, locationId } = await seedEmployee(20);
    await fetch(`${mockHcmBaseUrl}/control/config`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ forceError: true }),
    });
    await request(app.getHttpServer())
      .post('/requests')
      .send({ employeeId: empId, locationId, startDate: '2025-08-01', endDate: '2025-08-05', daysRequested: 5 })
      .expect(502);
  });

  it('does not create a DB record when local balance check fails', async () => {
    const { empId, locationId } = await seedEmployee(2);
    await request(app.getHttpServer())
      .post('/requests')
      .send({ employeeId: empId, locationId, startDate: '2025-08-01', endDate: '2025-08-05', daysRequested: 10 })
      .expect(422);
    const res = await request(app.getHttpServer()).get(`/requests/employee/${empId}`).expect(200);
    expect(res.body).toHaveLength(0);
  });
});

describe('PATCH /requests/:id/approve', () => {
  it('full happy path — approve deducts balance and marks APPROVED', async () => {
    const { empId, locationId } = await seedEmployee(20);
    const createRes = await request(app.getHttpServer())
      .post('/requests')
      .send({ employeeId: empId, locationId, startDate: '2025-09-01', endDate: '2025-09-03', daysRequested: 3 });
    const approveRes = await request(app.getHttpServer())
      .patch(`/requests/${createRes.body.id}/approve`).expect(200);
    expect(approveRes.body.status).toBe(RequestStatus.APPROVED);
    const balanceRes = await request(app.getHttpServer()).get(`/balances/${empId}`).expect(200);
    const balance = balanceRes.body.find((b: any) => b.location_id === locationId);
    expect(balance.available_days).toBe(17);
  });

  it('returns 409 and does not deduct balance twice on double approval', async () => {
    const { empId, locationId } = await seedEmployee(20);
    const createRes = await request(app.getHttpServer())
      .post('/requests')
      .send({ employeeId: empId, locationId, startDate: '2025-09-01', endDate: '2025-09-03', daysRequested: 3 });
    const requestId = createRes.body.id;
    await request(app.getHttpServer()).patch(`/requests/${requestId}/approve`).expect(200);
    await request(app.getHttpServer()).patch(`/requests/${requestId}/approve`).expect(409);
    const balanceRes = await request(app.getHttpServer()).get(`/balances/${empId}`).expect(200);
    const balance = balanceRes.body.find((b: any) => b.location_id === locationId);
    expect(balance.available_days).toBe(17); // not 14
  });

  it('returns 404 for nonexistent request', async () => {
    await request(app.getHttpServer()).patch('/requests/nonexistent-id/approve').expect(404);
  });
});

describe('PATCH /requests/:id/deny', () => {
  it('full denial path — balance is completely unchanged', async () => {
    const { empId, locationId } = await seedEmployee(20);
    const createRes = await request(app.getHttpServer())
      .post('/requests')
      .send({ employeeId: empId, locationId, startDate: '2025-10-01', endDate: '2025-10-03', daysRequested: 3 });
    await request(app.getHttpServer())
      .patch(`/requests/${createRes.body.id}/deny`)
      .send({ rejectionReason: 'Team at minimum coverage' }).expect(200);
    const balanceRes = await request(app.getHttpServer()).get(`/balances/${empId}`).expect(200);
    const balance = balanceRes.body.find((b: any) => b.location_id === locationId);
    expect(balance.available_days).toBe(20);
  });

  it('returns 400 when rejection reason is missing', async () => {
    const { empId, locationId } = await seedEmployee(20);
    const createRes = await request(app.getHttpServer())
      .post('/requests')
      .send({ employeeId: empId, locationId, startDate: '2025-10-01', endDate: '2025-10-03', daysRequested: 3 });
    await request(app.getHttpServer())
      .patch(`/requests/${createRes.body.id}/deny`).send({}).expect(400);
  });

  it('returns 409 when denying an already denied request', async () => {
    const { empId, locationId } = await seedEmployee(20);
    const createRes = await request(app.getHttpServer())
      .post('/requests')
      .send({ employeeId: empId, locationId, startDate: '2025-10-01', endDate: '2025-10-03', daysRequested: 3 });
    const requestId = createRes.body.id;
    await request(app.getHttpServer()).patch(`/requests/${requestId}/deny`).send({ rejectionReason: 'First' }).expect(200);
    await request(app.getHttpServer()).patch(`/requests/${requestId}/deny`).send({ rejectionReason: 'Second' }).expect(409);
  });
});

describe('PUT /sync/batch', () => {
  it('updates local balance — simulates HCM year-end reset', async () => {
    const { empId, locationId } = await seedEmployee(15);
    const res = await request(app.getHttpServer())
      .put('/sync/batch')
      .send({ records: [{ employeeId: empId, locationId, availableDays: 25, usedDays: 0, syncType: 'year_end_reset', triggeredBy: 'hcm-scheduler' }] })
      .expect(200);
    expect(res.body.updated).toBe(1);
    const balanceRes = await request(app.getHttpServer()).get(`/balances/${empId}`).expect(200);
    expect(balanceRes.body[0].available_days).toBe(25);
  });

  it('simulates work anniversary bonus — balance increases without our service initiating it', async () => {
    const { empId, locationId } = await seedEmployee(10);
    await request(app.getHttpServer())
      .put('/sync/batch')
      .send({ records: [{ employeeId: empId, locationId, availableDays: 15, usedDays: 0, syncType: 'anniversary_bonus', triggeredBy: 'hcm-scheduler' }] })
      .expect(200);
    const balanceRes = await request(app.getHttpServer()).get(`/balances/${empId}`).expect(200);
    expect(balanceRes.body[0].available_days).toBe(15);
  });

  it('reports failed count when employee or location not found', async () => {
    const res = await request(app.getHttpServer())
      .put('/sync/batch')
      .send({ records: [{ employeeId: 'emp-unknown', locationId: 'loc-unknown', availableDays: 10, usedDays: 0, syncType: 'batch_sync', triggeredBy: 'hcm' }] })
      .expect(200);
    expect(res.body.failed).toBe(1);
    expect(res.body.updated).toBe(0);
  });

  it('returns 400 when records array is empty', async () => {
    await request(app.getHttpServer()).put('/sync/batch').send({ records: [] }).expect(400);
  });
});

describe('GET /requests/employee/:employeeId', () => {
  it('returns empty array when employee has no requests', async () => {
    const { empId } = await seedEmployee(20);
    const res = await request(app.getHttpServer()).get(`/requests/employee/${empId}`).expect(200);
    expect(res.body).toEqual([]);
  });

  it('returns all requests for an employee in order', async () => {
    const { empId, locationId } = await seedEmployee(20);
    await request(app.getHttpServer()).post('/requests')
      .send({ employeeId: empId, locationId, startDate: '2025-11-01', endDate: '2025-11-02', daysRequested: 2 });
    await request(app.getHttpServer()).post('/requests')
      .send({ employeeId: empId, locationId, startDate: '2025-12-01', endDate: '2025-12-02', daysRequested: 2 });
    const res = await request(app.getHttpServer()).get(`/requests/employee/${empId}`).expect(200);
    expect(res.body).toHaveLength(2);
  });
});

describe('Approve — HCM real-time balance verification', () => {
  it('detects balance drift and syncs from HCM before approving', async () => {
    const { empId, locationId } = await seedEmployee(20);

    // Submit request while local balance is 20
    const createRes = await request(app.getHttpServer())
      .post('/requests')
      .send({ employeeId: empId, locationId, startDate: '2025-09-01', endDate: '2025-09-03', daysRequested: 3 });

    const requestId = createRes.body.id;

    // Simulate HCM work anniversary — HCM now has 25 days but our local cache still shows 20
    await fetch(`${mockHcmBaseUrl}/control/seed`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ employeeId: empId, locationId, availableDays: 25, usedDays: 0 }),
    });

    // Approve — service should detect drift, sync from HCM (25), then deduct 3
    await request(app.getHttpServer())
      .patch(`/requests/${requestId}/approve`)
      .expect(200);

    const balanceRes = await request(app.getHttpServer()).get(`/balances/${empId}`).expect(200);
    const balance = balanceRes.body.find((b: any) => b.location_id === locationId);
    expect(balance.available_days).toBe(22); // 25 (HCM truth) - 3 = 22, not 20 - 3 = 17
  });

  it('rejects approval when HCM real-time balance is insufficient despite local cache showing enough', async () => {
    const { empId, locationId } = await seedEmployee(20);

    const createRes = await request(app.getHttpServer())
      .post('/requests')
      .send({ employeeId: empId, locationId, startDate: '2025-09-01', endDate: '2025-09-03', daysRequested: 5 });

    const requestId = createRes.body.id;

    // HCM balance was reduced to 2 (manual correction) — local cache still shows 20
    await fetch(`${mockHcmBaseUrl}/control/seed`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ employeeId: empId, locationId, availableDays: 2, usedDays: 18 }),
    });

    await request(app.getHttpServer())
      .patch(`/requests/${requestId}/approve`)
      .expect(422);
  });
});
describe('GET /requests/:id', () => {
  it('returns a single request by ID', async () => {
    const { empId, locationId } = await seedEmployee(20);

    const createRes = await request(app.getHttpServer())
      .post('/requests')
      .send({ employeeId: empId, locationId, startDate: '2025-12-01', endDate: '2025-12-03', daysRequested: 2 });

    const requestId = createRes.body.id;

    const res = await request(app.getHttpServer())
      .get(`/requests/${requestId}`)
      .expect(200);

    expect(res.body.id).toBe(requestId);
    expect(res.body.status).toBe('pending');
  });

  it('returns 404 for a nonexistent request ID', async () => {
    await request(app.getHttpServer())
      .get('/requests/nonexistent-uuid')
      .expect(404);
  });
});

describe('GET /requests/:id', () => {
  it('returns a single request by ID', async () => {
    const { empId, locationId } = await seedEmployee(20);

    const createRes = await request(app.getHttpServer())
      .post('/requests')
      .send({ employeeId: empId, locationId, startDate: '2025-12-01', endDate: '2025-12-03', daysRequested: 2 });

    const requestId = createRes.body.id;

    const res = await request(app.getHttpServer())
      .get(`/requests/${requestId}`)
      .expect(200);

    expect(res.body.id).toBe(requestId);
    expect(res.body.status).toBe('pending');
  });

  it('returns 404 for a nonexistent request ID', async () => {
    await request(app.getHttpServer())
      .get('/requests/nonexistent-uuid')
      .expect(404);
  });
});


