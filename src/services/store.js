const Database = require('better-sqlite3');
const path = require('path');
const logger = require('./logger');

const dbPath = process.env.DB_PATH || path.join(process.cwd(), 'audits.db');
const db = new Database(dbPath);

// Initialize schema
db.exec(`
  CREATE TABLE IF NOT EXISTS audits (
    id TEXT PRIMARY KEY,
    url TEXT NOT NULL,
    email TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    progress INTEGER DEFAULT 0,
    score INTEGER,
    payment_intent TEXT,
    created_at INTEGER NOT NULL,
    completed_at INTEGER,
    error TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_audits_status ON audits(status);
  CREATE INDEX IF NOT EXISTS idx_audits_created ON audits(created_at DESC);
`);

const stmts = {
  insert: db.prepare(`
    INSERT OR IGNORE INTO audits (id, url, email, status, progress, payment_intent, created_at)
    VALUES (?, ?, ?, 'pending', 0, ?, ?)
  `),
  update: db.prepare(`
    UPDATE audits SET status=?, progress=?, score=?, completed_at=?, error=? WHERE id=?
  `),
  get: db.prepare(`SELECT * FROM audits WHERE id=?`),
};

function createAudit(id, url, email, paymentIntent) {
  stmts.insert.run(id, url, email, paymentIntent || null, Date.now());
}

function updateAudit(id, { status, progress = 0, score = null, error = null }) {
  const completedAt = (status === 'complete' || status === 'failed') ? Date.now() : null;
  stmts.update.run(status, progress, score, completedAt, error, id);
}

function getAudit(id) {
  const row = stmts.get.get(id);
  if (!row) return null;
  return {
    ...row,
    createdAt: row.created_at ? new Date(row.created_at).toISOString() : null,
    completedAt: row.completed_at ? new Date(row.completed_at).toISOString() : null,
  };
}

module.exports = { createAudit, updateAudit, getAudit, db };
