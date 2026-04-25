'use strict';

const express = require('express');
const { v4: uuidv4 } = require('uuid');

const app = express();
app.use(express.json());

const PORT = process.env.MOCK_HCM_PORT || 4000;

// ── In-memory balance store ──────────────────────────────────────
// Seed with some test data. In tests this can be reset via the control endpoint.
let balances = {
  'emp-001:loc-uk': { employeeId: 'emp-001', locationId: 'loc-uk', availableDays: 20, usedDays: 0 },
  'emp-001:loc-uae': { employeeId: 'emp-001', locationId: 'loc-uae', availableDays: 30, usedDays: 0 },
  'emp-002:loc-uk': { employeeId: 'emp-002', locationId: 'loc-uk', availableDays: 5, usedDays: 15 },
};

// ── Configurable failure modes ───────────────────────────────────
let config = {
  forceError: false,       // force 500 on all requests
  forceTimeout: false,     // simulate network timeout
  rejectInsufficient: true // return 422 if HCM also detects insufficient balance
};

// ── Middleware: API key check ────────────────────────────────────
app.use((req, res, next) => {
  if (req.path.startsWith('/control')) return next(); // control endpoints are open
  const key = req.headers['x-api-key'];
  if (!key || key !== (process.env.HCM_API_KEY || 'mock-hcm-secret')) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  next();
});

// ── Control endpoints (test tooling only) ───────────────────────
// Reset state between tests
app.post('/control/reset', (req, res) => {
  balances = {
    'emp-001:loc-uk':  { employeeId: 'emp-001', locationId: 'loc-uk',  availableDays: 20, usedDays: 0 },
    'emp-001:loc-uae': { employeeId: 'emp-001', locationId: 'loc-uae', availableDays: 30, usedDays: 0 },
    'emp-002:loc-uk':  { employeeId: 'emp-002', locationId: 'loc-uk',  availableDays: 5,  usedDays: 15 },
  };
  config = { forceError: false, forceTimeout: false, rejectInsufficient: true };
  res.json({ message: 'Reset complete' });
});

// Configure failure modes
app.post('/control/config', (req, res) => {
  config = { ...config, ...req.body };
  res.json({ config });
});

// Seed a custom balance
app.post('/control/seed', (req, res) => {
  const { employeeId, locationId, availableDays, usedDays } = req.body;
  const key = `${employeeId}:${locationId}`;
  balances[key] = { employeeId, locationId, availableDays, usedDays };
  res.json({ seeded: balances[key] });
});

// Simulate a work anniversary — add bonus days without notifying our service
app.post('/control/anniversary', (req, res) => {
  const { employeeId, locationId, bonusDays } = req.body;
  const key = `${employeeId}:${locationId}`;
  if (!balances[key]) return res.status(404).json({ error: 'Balance not found' });
  balances[key].availableDays += bonusDays;
  res.json({ message: `Added ${bonusDays} bonus days`, balance: balances[key] });
});

// ── Real-time balance endpoint ───────────────────────────────────
app.get('/hcm/balances/:employeeId/:locationId', (req, res) => {
  if (config.forceTimeout) return; // drop connection
  if (config.forceError) return res.status(500).json({ error: 'HCM internal error' });

  const { employeeId, locationId } = req.params;
  const key = `${employeeId}:${locationId}`;
  const balance = balances[key];

  if (!balance) {
    return res.status(404).json({ error: `No balance found for ${employeeId} at ${locationId}` });
  }

  res.json(balance);
});

// ── Submit request endpoint ──────────────────────────────────────
app.post('/hcm/requests', (req, res) => {
  if (config.forceTimeout) return; // drop connection
  if (config.forceError) return res.status(500).json({ error: 'HCM internal error' });

  const { employeeId, locationId, daysRequested } = req.body;

  if (!employeeId || !locationId || !daysRequested) {
    return res.status(400).json({ error: 'Missing required fields: employeeId, locationId, daysRequested' });
  }

  const key = `${employeeId}:${locationId}`;
  const balance = balances[key];

  if (!balance) {
    return res.status(404).json({ error: `No balance record in HCM for ${employeeId} at ${locationId}` });
  }

  if (config.rejectInsufficient && balance.availableDays < daysRequested) {
    return res.status(422).json({
      error: 'Insufficient balance in HCM',
      available: balance.availableDays,
      requested: daysRequested,
    });
  }

  // HCM accepts the request but does NOT deduct on submission.
  // Deduction happens on approval. Submission is a reservation, not a deduction.

  const hcmReferenceId = `HCM-${uuidv4()}`;
  res.status(201).json({ hcmReferenceId, status: 'accepted' });
});

// ── Batch sync endpoint ──────────────────────────────────────────
// HCM sends full corpus of balances to our service
app.put('/hcm/batch', (req, res) => {
  if (config.forceTimeout) return;
  if (config.forceError) return res.status(500).json({ error: 'HCM internal error' });

  const records = req.body;
  if (!Array.isArray(records) || records.length === 0) {
    return res.status(400).json({ error: 'Expected a non-empty array of balance records' });
  }

  // Update internal state
  for (const record of records) {
    const key = `${record.employeeId}:${record.locationId}`;
    balances[key] = {
      employeeId: record.employeeId,
      locationId: record.locationId,
      availableDays: record.availableDays,
      usedDays: record.usedDays,
    };
  }

  res.json({ message: `Processed ${records.length} records` });
});

// ── Health check ─────────────────────────────────────────────────
app.get('/health', (req, res) => res.json({ status: 'ok', service: 'mock-hcm' }));

// Only auto-start when run directly (npm run mock-hcm)
// When required by tests, the caller controls the port via app.listen(0, ...)
if (require.main === module) {
  app.listen(PORT, () => {
    console.log(`Mock HCM server running on port ${PORT}`);
    console.log(`Control endpoints: POST /control/reset, POST /control/config, POST /control/seed`);
  });
}

module.exports = app; // exported for integration test use