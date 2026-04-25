# ExampleHR — Time-Off Microservice

A NestJS microservice for managing employee time-off requests and maintaining leave balance integrity with an external HCM system (e.g. Workday).

---

## Prerequisites

- Node.js 18+
- npm

---

## Setup

```bash
# Install dependencies
npm install

# Copy environment config
cp .env.example .env   # or edit .env directly

# Seed the database with test employees and balances
node seed.js

# Start the mock HCM server (in a separate terminal)
npm run mock-hcm

# Start the microservice
npm run start:dev
```

The microservice runs on **port 3000**.  
The mock HCM server runs on **port 4000**.

---

## Environment Variables

| Variable        | Default                    | Description                        |
|-----------------|----------------------------|------------------------------------|
| `PORT`          | `3000`                     | Microservice port                  |
| `DB_PATH`       | `./data/timeoff.sqlite`    | SQLite database file path          |
| `HCM_BASE_URL`  | `http://localhost:4000`    | Base URL of the HCM server         |
| `HCM_API_KEY`   | `mock-hcm-secret`          | API key sent to HCM on every call  |

---

## API Reference

### Balances

| Method | Path                        | Description                          |
|--------|-----------------------------|--------------------------------------|
| GET    | `/balances/:employeeId`     | Get all leave balances for employee  |

### Requests

| Method | Path                          | Description                        |
|--------|-------------------------------|------------------------------------|
| POST   | `/requests`                   | Submit a time-off request          |
| GET    | `/requests/employee/:employeeId` | List all requests for employee  |
| GET    | `/requests/:id`               | Get a single request by ID         |
| PATCH  | `/requests/:id/approve`       | Manager approves a request         |
| PATCH  | `/requests/:id/deny`          | Manager denies a request           |

### Sync

| Method | Path          | Description                              |
|--------|---------------|------------------------------------------|
| PUT    | `/sync/batch` | Receive batch balance update from HCM    |

---

## Example Requests

### Submit a time-off request
```bash
curl -X POST http://localhost:3000/requests \
  -H "Content-Type: application/json" \
  -d '{
    "employeeId": "emp-001",
    "locationId": "loc-uk",
    "startDate": "2025-06-01",
    "endDate": "2025-06-05",
    "daysRequested": 5
  }'
```

### Approve a request
```bash
curl -X PATCH http://localhost:3000/requests/{id}/approve
```

### Deny a request
```bash
curl -X PATCH http://localhost:3000/requests/{id}/deny \
  -H "Content-Type: application/json" \
  -d '{ "rejectionReason": "Team at minimum coverage during this period" }'
```

### Batch sync from HCM
```bash
curl -X PUT http://localhost:3000/sync/batch \
  -H "Content-Type: application/json" \
  -d '{
    "records": [
      {
        "employeeId": "emp-001",
        "locationId": "loc-uk",
        "availableDays": 18,
        "usedDays": 2,
        "syncType": "scheduled_sync",
        "triggeredBy": "hcm-batch-job"
      }
    ]
  }'
```

---

## Mock HCM Server

The mock HCM server simulates Workday behaviour for development and testing.

### Control Endpoints (no auth required)

```bash
# Reset all balances and config to defaults
curl -X POST http://localhost:4000/control/reset

# Force all HCM calls to return 500
curl -X POST http://localhost:4000/control/config \
  -H "Content-Type: application/json" \
  -d '{ "forceError": true }'

# Simulate a work anniversary bonus (without notifying our service)
curl -X POST http://localhost:4000/control/anniversary \
  -H "Content-Type: application/json" \
  -d '{ "employeeId": "emp-001", "locationId": "loc-uk", "bonusDays": 5 }'

# Seed a custom balance
curl -X POST http://localhost:4000/control/seed \
  -H "Content-Type: application/json" \
  -d '{ "employeeId": "emp-003", "locationId": "loc-uk", "availableDays": 10, "usedDays": 0 }'
```

---

## Running Tests

```bash
# Run all tests
npm test

# Run with coverage report
npm run test:cov
```

Coverage report is generated in the `/coverage` directory.

---

## Project Structure

```
src/
├── employees/
│   └── entities/employee.entity.ts
├── leave-balances/
│   ├── entities/
│   │   ├── leave-balance.entity.ts
│   │   └── balance-sync-log.entity.ts
│   ├── balance.controller.ts
│   ├── balance.service.ts
│   └── balance.module.ts
├── requests/
│   ├── dto/
│   │   ├── create-request.dto.ts
│   │   └── deny-request.dto.ts
│   ├── entities/time-off-request.entity.ts
│   ├── request.controller.ts
│   ├── request.service.ts
│   └── request.module.ts
├── sync/
│   ├── dto/batch-sync.dto.ts
│   ├── sync.controller.ts
│   ├── sync.service.ts
│   └── sync.module.ts
├── hcm/
│   ├── hcm.client.ts
│   └── hcm.module.ts
├── app.module.ts
└── main.ts
mock-hcm/
└── server.js
seed.js
```

---

## Architecture Decisions

See the full Technical Requirements Document (TRD) for detailed rationale on all design decisions including:

- Local-first validation strategy
- Balance as a cache, not a source of truth
- Idempotency via HCM reference ID
- State machine for request lifecycle
- Why SQLite is appropriate for this scope

---
