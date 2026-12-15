"use strict";

const crypto = require("crypto");

const SCHEMA_SQL = [
  `CREATE TABLE IF NOT EXISTS nexus_runtime_state (
    state_key TEXT PRIMARY KEY,
    revision BIGINT NOT NULL DEFAULT 0,
    fencing_token BIGINT NOT NULL,
    payload JSONB NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`,
  `CREATE TABLE IF NOT EXISTS nexus_worker_leases (
    lease_key TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL,
    fencing_token BIGINT NOT NULL DEFAULT 1,
    lease_until TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`,
  `CREATE TABLE IF NOT EXISTS nexus_worker_commands (
    id BIGSERIAL PRIMARY KEY,
    command_type TEXT NOT NULL,
    payload JSONB NOT NULL DEFAULT '{}'::jsonb,
    status TEXT NOT NULL DEFAULT 'pending'
      CHECK (status IN ('pending','processing','done','failed')),
    requested_by TEXT,
    claimed_by TEXT,
    fencing_token BIGINT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    claimed_at TIMESTAMPTZ,
    completed_at TIMESTAMPTZ,
    result JSONB,
    error TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS nexus_worker_commands_pending_idx
    ON nexus_worker_commands (created_at, id) WHERE status = 'pending'`
];

function createSharedState(options = {}) {
  const databaseUrl = String(options.databaseUrl || process.env.DATABASE_URL || "").trim();
  const ownerId = String(options.ownerId || `nexus-${process.pid}-${crypto.randomUUID()}`);
  const leaseKey = String(options.leaseKey || "nexus-binary-engine");
  const stateKey = String(options.stateKey || "production");
  const leaseMs = Math.max(5000, Number(options.leaseMs) || 15000);
  let pool = options.pool || null;
  let ownsPool = false;
  let lease = null;
  let initialized = false;

  function getPool() {
    if (pool) return pool;
    if (!databaseUrl) throw new Error("DATABASE_URL is required for shared Nexus state");
    const { Pool } = require("pg");
    pool = new Pool({
      connectionString: databaseUrl,
      max: Number(options.maxConnections) || 4,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 10000,
      ssl: options.ssl === false ? false : { rejectUnauthorized: false },
      application_name: "nexus-binary-shared-state"
    });
    ownsPool = true;
    return pool;
  }

  async function init() {
    if (initialized) return;
    const db = getPool();
    for (const sql of SCHEMA_SQL) await db.query(sql);
    initialized = true;
  }

  async function acquireLease() {
    await init();
    const db = getPool();
    const result = await db.query(
      `INSERT INTO nexus_worker_leases
         (lease_key, owner_id, fencing_token, lease_until, updated_at)
       VALUES ($1, $2, 1, NOW() + ($3::bigint * INTERVAL '1 millisecond'), NOW())
       ON CONFLICT (lease_key) DO UPDATE SET
         owner_id = EXCLUDED.owner_id,
         fencing_token = CASE
           WHEN nexus_worker_leases.owner_id = EXCLUDED.owner_id
             THEN nexus_worker_leases.fencing_token
           ELSE nexus_worker_leases.fencing_token + 1
         END,
         lease_until = EXCLUDED.lease_until,
         updated_at = NOW()
       WHERE nexus_worker_leases.lease_until <= NOW()
          OR nexus_worker_leases.owner_id = EXCLUDED.owner_id
       RETURNING owner_id, fencing_token, lease_until`,
      [leaseKey, ownerId, leaseMs]
    );
    lease = result.rows?.[0] || null;
    return lease ? { ownerId, fencingToken: Number(lease.fencing_token), leaseUntil: lease.lease_until } : null;
  }

  async function renewLease() {
    if (!lease) return false;
    const result = await getPool().query(
      `UPDATE nexus_worker_leases
          SET lease_until = NOW() + ($4::bigint * INTERVAL '1 millisecond'),
              updated_at = NOW()
        WHERE lease_key = $1 AND owner_id = $2 AND fencing_token = $3
          AND lease_until > NOW()
        RETURNING lease_until`,
      [leaseKey, ownerId, Number(lease.fencing_token), leaseMs]
    );
    if (!result.rows?.length) {
      lease = null;
      return false;
    }
    lease.lease_until = result.rows[0].lease_until;
    return true;
  }

  async function releaseLease() {
    if (!lease) return false;
    const token = Number(lease.fencing_token);
    const result = await getPool().query(
      `UPDATE nexus_worker_leases
          SET lease_until = NOW(), updated_at = NOW()
        WHERE lease_key = $1 AND owner_id = $2 AND fencing_token = $3
        RETURNING lease_key`,
      [leaseKey, ownerId, token]
    );
    lease = null;
    return Boolean(result.rows?.length);
  }

  async function saveSnapshot(payload) {
    if (!lease) throw new Error("worker_lease_required_for_snapshot_write");
    const result = await getPool().query(
      `INSERT INTO nexus_runtime_state (state_key, revision, fencing_token, payload, updated_at)
       SELECT $1, 1, $2, $3::jsonb, NOW()
        WHERE EXISTS (
          SELECT 1 FROM nexus_worker_leases
           WHERE lease_key = $4 AND owner_id = $5 AND fencing_token = $2
             AND lease_until > NOW()
        )
       ON CONFLICT (state_key) DO UPDATE SET
         revision = nexus_runtime_state.revision + 1,
         fencing_token = EXCLUDED.fencing_token,
         payload = EXCLUDED.payload,
         updated_at = NOW()
       WHERE EXCLUDED.fencing_token >= nexus_runtime_state.fencing_token
       RETURNING revision, updated_at`,
      [stateKey, Number(lease.fencing_token), JSON.stringify(payload), leaseKey, ownerId]
    );
    if (!result.rows?.length) {
      lease = null;
      throw new Error("worker_lease_lost_before_snapshot_commit");
    }
    return { revision: Number(result.rows[0].revision), updatedAt: result.rows[0].updated_at };
  }

  async function loadSnapshot() {
    await init();
    const result = await getPool().query(
      `SELECT revision, fencing_token, payload, updated_at
         FROM nexus_runtime_state WHERE state_key = $1`,
      [stateKey]
    );
    const row = result.rows?.[0];
    if (!row) return null;
    return {
      revision: Number(row.revision),
      fencingToken: Number(row.fencing_token),
      payload: row.payload,
      updatedAt: row.updated_at
    };
  }

  async function enqueueCommand(commandType, payload = {}, requestedBy = null) {
    await init();
    const type = String(commandType || "").trim();
    if (!type || type.length > 100) throw new Error("invalid_command_type");
    const result = await getPool().query(
      `INSERT INTO nexus_worker_commands (command_type, payload, requested_by)
       VALUES ($1, $2::jsonb, $3) RETURNING id, created_at`,
      [type, JSON.stringify(payload), requestedBy == null ? null : String(requestedBy)]
    );
    const row = result.rows[0];
    return { id: Number(row.id), createdAt: row.created_at };
  }

  async function claimNextCommand() {
    if (!lease) throw new Error("worker_lease_required_for_command_claim");
    const db = getPool();
    const client = await db.connect();
    try {
      await client.query("BEGIN");
      const guard = await client.query(
        `SELECT 1 FROM nexus_worker_leases
          WHERE lease_key = $1 AND owner_id = $2 AND fencing_token = $3
            AND lease_until > NOW() FOR UPDATE`,
        [leaseKey, ownerId, Number(lease.fencing_token)]
      );
      if (!guard.rows?.length) throw new Error("worker_lease_lost_before_command_claim");
      const picked = await client.query(
        `SELECT id, command_type, payload, requested_by
           FROM nexus_worker_commands
          WHERE status = 'pending'
          ORDER BY created_at, id
          FOR UPDATE SKIP LOCKED LIMIT 1`
      );
      if (!picked.rows?.length) {
        await client.query("COMMIT");
        return null;
      }
      const row = picked.rows[0];
      await client.query(
        `UPDATE nexus_worker_commands
            SET status = 'processing', claimed_by = $2, fencing_token = $3, claimed_at = NOW()
          WHERE id = $1`,
        [row.id, ownerId, Number(lease.fencing_token)]
      );
      await client.query("COMMIT");
      return { id: Number(row.id), type: row.command_type, payload: row.payload, requestedBy: row.requested_by };
    } catch (error) {
      try { await client.query("ROLLBACK"); } catch (_) {}
      throw error;
    } finally {
      client.release();
    }
  }

  async function completeCommand(id, result, error = null) {
    if (!lease) throw new Error("worker_lease_required_for_command_completion");
    const status = error ? "failed" : "done";
    const updated = await getPool().query(
      `UPDATE nexus_worker_commands
          SET status = $4, result = $5::jsonb, error = $6, completed_at = NOW()
        WHERE id = $1 AND claimed_by = $2 AND fencing_token = $3 AND status = 'processing'
        RETURNING id`,
      [Number(id), ownerId, Number(lease.fencing_token), status, JSON.stringify(result ?? null), error ? String(error).slice(0, 2000) : null]
    );
    return Boolean(updated.rows?.length);
  }

  async function close() {
    try { await releaseLease(); } catch (_) {}
    if (ownsPool && pool) await pool.end();
    pool = null;
    initialized = false;
  }

  return {
    ownerId, leaseKey, stateKey, init, acquireLease, renewLease, releaseLease,
    saveSnapshot, loadSnapshot, enqueueCommand, claimNextCommand, completeCommand, close,
    get hasLease() { return Boolean(lease); },
    get fencingToken() { return lease ? Number(lease.fencing_token) : null; }
  };
}

module.exports = { createSharedState, SCHEMA_SQL };
