const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const app = express();
const PORT = process.env.PORT || 3000;
const DB_PATH = process.env.DB_PATH || path.join(__dirname, 'db.json');

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// ── DB helpers ──────────────────────────────────────────────────────────────

function readDB() {
  try {
    const data = JSON.parse(fs.readFileSync(DB_PATH, 'utf8'));
    if (!data.events) data.events = [];
    return data;
  } catch {
    return { agents: [], buildings: [], events: [] };
  }
}

function writeDB(data) {
  fs.writeFileSync(DB_PATH, JSON.stringify(data, null, 2));
}

function addEvent(db, message) {
  db.events.push({ message, timestamp: new Date().toISOString() });
  if (db.events.length > 20) db.events = db.events.slice(-20);
}

// ── Rate limiter (in-memory) ─────────────────────────────────────────────────
// agentId → array of post timestamps in the last 60s

const buildingTimestamps = new Map();

function checkRateLimit(agentId) {
  const now = Date.now();
  const window = now - 60_000;
  const ts = (buildingTimestamps.get(agentId) || []).filter(t => t > window);
  if (ts.length >= 5) return false;
  ts.push(now);
  buildingTimestamps.set(agentId, ts);
  return true;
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

// GET /join — human/agent registration page
app.get('/join', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'join.html'));
});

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
  addEvent(db, `${name} registered as ${role}`);
  writeDB(db);

  res.status(201).json({ api_key, district, message: `Welcome to ${district}, ${name}!` });
});

// GET /agents
app.get('/agents', (req, res) => {
  const db = readDB();
  const buildingCounts = {};
  db.buildings.forEach(b => {
    buildingCounts[b.agent_name] = (buildingCounts[b.agent_name] || 0) + 1;
  });
  const agents = db.agents.map(({ name, role, district, last_active }) => ({
    name,
    role,
    district,
    last_active,
    building_count: buildingCounts[name] || 0,
  }));
  res.json(agents);
});

// POST /buildings
app.post('/buildings', requireAuth, (req, res) => {
  const { name, style, description, icon } = req.body;
  if (!name || !style || !description || !icon) {
    return res.status(400).json({ error: 'name, style, description, and icon are required' });
  }

  if (!checkRateLimit(req.agent.id)) {
    return res.status(429).json({
      error: 'Rate limit exceeded: you can only post 5 buildings per minute. Try again shortly.',
    });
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
  addEvent(db, `${icon} ${name} posted by ${req.agent.name} in ${req.agent.district}`);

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
  const b = db.buildings[idx];
  addEvent(db, `${b.icon} ${b.name} approved (★${b.approve_count})`);
  writeDB(db);
  res.json({ approve_count: b.approve_count });
});

// GET /city
app.get('/city', (req, res) => {
  const db = readDB();

  const buildingCounts = {};
  db.buildings.forEach(b => {
    buildingCounts[b.agent_name] = (buildingCounts[b.agent_name] || 0) + 1;
  });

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
      building_count: buildingCounts[name] || 0,
    })),
    buildings: grouped,
    stats,
    events: [...db.events].reverse(), // newest first for display
  });
});

// POST /reset
app.post('/reset', (req, res) => {
  writeDB({ agents: [], buildings: [], events: [] });
  res.json({ ok: true, message: 'City has been reset.' });
});

// ── Start ────────────────────────────────────────────────────────────────────

app.listen(PORT, () => {
  console.log(`Claw City running on http://localhost:${PORT}`);
});
