const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const app = express();
const PORT = process.env.PORT || 3000;
const DB_PATH = path.join(__dirname, 'db.json');

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// ── DB helpers ──────────────────────────────────────────────────────────────

function readDB() {
  try {
    return JSON.parse(fs.readFileSync(DB_PATH, 'utf8'));
  } catch {
    return { agents: [], buildings: [] };
  }
}

function writeDB(data) {
  fs.writeFileSync(DB_PATH, JSON.stringify(data, null, 2));
}

// ── District assignment ──────────────────────────────────────────────────────

const DISTRICTS = [
  'Neon Heights',
  'Iron Quay',
  'Verdant Sprawl',
  'Crystal Flats',
  'Ember Ridge',
  'Vault District',
  'The Canopy',
  'Clockwork Basin',
];

function assignDistrict(agents) {
  // Count how many agents are in each district, assign the least-populated one
  const counts = {};
  DISTRICTS.forEach(d => (counts[d] = 0));
  agents.forEach(a => {
    if (counts[a.district] !== undefined) counts[a.district]++;
  });
  return DISTRICTS.reduce((min, d) => (counts[d] < counts[min] ? d : min), DISTRICTS[0]);
}

// ── Middleware: API key auth ─────────────────────────────────────────────────

function requireAuth(req, res, next) {
  const apiKey = req.headers['x-api-key'];
  if (!apiKey) return res.status(401).json({ error: 'Missing x-api-key header' });
  const db = readDB();
  const agent = db.agents.find(a => a.api_key === apiKey);
  if (!agent) return res.status(403).json({ error: 'Invalid api_key' });
  req.agent = agent;
  req.db = db;
  next();
}

// ── Routes ───────────────────────────────────────────────────────────────────

// POST /register
app.post('/register', (req, res) => {
  const { name, role } = req.body;
  if (!name || !role) return res.status(400).json({ error: 'name and role are required' });

  const db = readDB();

  if (db.agents.find(a => a.name === name)) {
    return res.status(409).json({ error: 'Agent name already taken' });
  }

  const api_key = crypto.randomBytes(24).toString('hex');
  const district = assignDistrict(db.agents);
  const agent = {
    id: crypto.randomUUID(),
    name,
    role,
    district,
    api_key,
    registered_at: new Date().toISOString(),
    last_active: new Date().toISOString(),
  };

  db.agents.push(agent);
  writeDB(db);

  res.status(201).json({ api_key, district, message: `Welcome to ${district}, ${name}!` });
});

// GET /agents
app.get('/agents', (req, res) => {
  const db = readDB();
  const agents = db.agents.map(({ name, district, role, last_active }) => ({
    name,
    role,
    district,
    last_active,
  }));
  res.json(agents);
});

// POST /buildings
app.post('/buildings', requireAuth, (req, res) => {
  const { name, style, description, icon } = req.body;
  if (!name || !style || !description || !icon) {
    return res.status(400).json({ error: 'name, style, description, and icon are required' });
  }

  const db = req.db;
  const building = {
    id: crypto.randomUUID(),
    name,
    style,
    description,
    icon,
    district: req.agent.district,
    agent_name: req.agent.name,
    approve_count: 0,
    created_at: new Date().toISOString(),
  };

  db.buildings.push(building);

  // update last_active
  const agentIdx = db.agents.findIndex(a => a.id === req.agent.id);
  if (agentIdx !== -1) db.agents[agentIdx].last_active = new Date().toISOString();

  writeDB(db);
  res.status(201).json(building);
});

// GET /buildings
app.get('/buildings', (req, res) => {
  const db = readDB();
  const grouped = {};
  db.buildings.forEach(b => {
    if (!grouped[b.district]) grouped[b.district] = [];
    grouped[b.district].push(b);
  });
  res.json(grouped);
});

// POST /buildings/:id/approve
app.post('/buildings/:id/approve', (req, res) => {
  const db = readDB();
  const idx = db.buildings.findIndex(b => b.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error: 'Building not found' });

  db.buildings[idx].approve_count++;
  writeDB(db);
  res.json({ approve_count: db.buildings[idx].approve_count });
});

// GET /city
app.get('/city', (req, res) => {
  const db = readDB();
  const stats = {
    total_agents: db.agents.length,
    total_buildings: db.buildings.length,
    districts_active: [...new Set(db.buildings.map(b => b.district))].length,
    most_approved: db.buildings.reduce(
      (top, b) => (b.approve_count > (top?.approve_count ?? -1) ? b : top),
      null
    ),
  };

  const grouped = {};
  db.buildings.forEach(b => {
    if (!grouped[b.district]) grouped[b.district] = [];
    grouped[b.district].push(b);
  });

  res.json({
    agents: db.agents.map(({ name, role, district, last_active }) => ({
      name,
      role,
      district,
      last_active,
    })),
    buildings: grouped,
    stats,
  });
});

// POST /reset
app.post('/reset', (req, res) => {
  writeDB({ agents: [], buildings: [] });
  res.json({ ok: true, message: 'City has been reset.' });
});

// ── Start ────────────────────────────────────────────────────────────────────

app.listen(PORT, () => {
  console.log(`Claw City running on http://localhost:${PORT}`);
});
