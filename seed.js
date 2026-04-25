'use strict';

/**
 * Seed script — populates SQLite with employees and leave balances.
 * Run with: node seed.js
 */

const Database = require('better-sqlite3');
const { v4: uuidv4 } = require('uuid');
const path = require('path');
const fs = require('fs');

const DB_PATH = process.env.DB_PATH || './data/timeoff.sqlite';
const dbDir = path.dirname(path.resolve(DB_PATH));
if (!fs.existsSync(dbDir)) fs.mkdirSync(dbDir, { recursive: true });

const db = new Database(DB_PATH);

// Create tables if they don't exist (TypeORM synchronize handles this on app start,
// but we need them for the seed script to run standalone)
db.exec(`
  CREATE TABLE IF NOT EXISTS employees (
    id TEXT PRIMARY KEY,
    employee_code TEXT UNIQUE NOT NULL,
    full_name TEXT NOT NULL,
    email TEXT UNIQUE NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS leave_balances (
    id TEXT PRIMARY KEY,
    employee_id TEXT NOT NULL,
    location_id TEXT NOT NULL,
    available_days REAL DEFAULT 0,
    used_days REAL DEFAULT 0,
    last_synced_at DATETIME,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(employee_id, location_id)
  );

  CREATE TABLE IF NOT EXISTS balance_sync_logs (
    id TEXT PRIMARY KEY,
    balance_id TEXT NOT NULL,
    sync_type TEXT NOT NULL,
    previous_days REAL NOT NULL,
    new_days REAL NOT NULL,
    triggered_by TEXT,
    synced_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS time_off_requests (
    id TEXT PRIMARY KEY,
    employee_id TEXT NOT NULL,
    balance_id TEXT NOT NULL,
    start_date TEXT NOT NULL,
    end_date TEXT NOT NULL,
    days_requested REAL NOT NULL,
    status TEXT DEFAULT 'pending',
    hcm_reference_id TEXT,
    rejection_reason TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
`);

// ── Employees ────────────────────────────────────────────────────
const employees = [
  { id: 'emp-001', employee_code: 'EMP001', full_name: 'Sarah Johnson', email: 'sarah.johnson@example.com' },
  { id: 'emp-002', employee_code: 'EMP002', full_name: 'James Okafor',  email: 'james.okafor@example.com' },
  { id: 'emp-003', employee_code: 'EMP003', full_name: 'Priya Sharma',  email: 'priya.sharma@example.com' },
];

const insertEmployee = db.prepare(`
  INSERT OR IGNORE INTO employees (id, employee_code, full_name, email)
  VALUES (@id, @employee_code, @full_name, @email)
`);

for (const emp of employees) {
  insertEmployee.run(emp);
  console.log(`Employee seeded: ${emp.full_name} (${emp.id})`);
}

// ── Leave balances ───────────────────────────────────────────────
const balances = [
  { employee_id: 'emp-001', location_id: 'loc-uk',  available_days: 20, used_days: 0 },
  { employee_id: 'emp-001', location_id: 'loc-uae', available_days: 30, used_days: 0 },
  { employee_id: 'emp-002', location_id: 'loc-uk',  available_days: 5,  used_days: 15 },
  { employee_id: 'emp-003', location_id: 'loc-uk',  available_days: 12, used_days: 8 },
];

const insertBalance = db.prepare(`
  INSERT OR IGNORE INTO leave_balances (id, employee_id, location_id, available_days, used_days, last_synced_at)
  VALUES (@id, @employee_id, @location_id, @available_days, @used_days, @last_synced_at)
`);

for (const bal of balances) {
  insertBalance.run({ id: uuidv4(), ...bal, last_synced_at: new Date().toISOString() });
  console.log(`Balance seeded: ${bal.employee_id} @ ${bal.location_id} — ${bal.available_days} days`);
}

db.close();
console.log('\nSeed complete. Database ready.');
