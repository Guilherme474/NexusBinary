"use strict";

const assert = require("node:assert/strict");
const { createSharedState, SCHEMA_SQL } = require("./shared-state");

class MockClient {
  constructor(pool) { this.pool = pool; }
  async query(sql, params = []) { return this.pool.query(sql, params); }
  release() {}
}
class MockPool {
  constructor() {
    this.calls = [];
    this.leaseAvailable = true;
    this.loseSnapshotLease = false;
    this.snapshot = null;
  }
  async query(sql, params = []) {
    this.calls.push({ sql, params });
    if (sql.includes("INSERT INTO nexus_worker_leases")) {
      return { rows: this.leaseAvailable ? [{ owner_id: params[1], fencing_token: 7, lease_until: new Date() }] : [] };
    }
    if (sql.includes("UPDATE nexus_worker_leases") && sql.includes("RETURNING lease_until")) {
      return { rows: [{ lease_until: new Date() }] };
    }
    if (sql.includes("UPDATE nexus_worker_leases") && sql.includes("RETURNING lease_key")) {
      return { rows: [{ lease_key: params[0] }] };
    }
    if (sql.includes("INSERT INTO nexus_runtime_state")) {
      if (this.loseSnapshotLease) return { rows: [] };
      this.snapshot = JSON.parse(params[2]);
      return { rows: [{ revision: "3", updated_at: new Date() }] };
    }
    if (sql.includes("SELECT revision, fencing_token, payload")) {
      return { rows: this.snapshot ? [{ revision: "3", fencing_token: "7", payload: this.snapshot, updated_at: new Date() }] : [] };
    }
    if (sql.includes("INSERT INTO nexus_worker_commands")) {
      return { rows: [{ id: "42", created_at: new Date() }] };
    }
    if (sql.includes("SELECT 1 FROM nexus_worker_leases")) return { rows: [{ "?column?": 1 }] };
    if (sql.includes("SELECT id, command_type, payload, requested_by")) {
      return { rows: [{ id: "42", command_type: "refresh_history", payload: { timeframe: "M1" }, requested_by: "admin" }] };
    }
    if (sql.includes("UPDATE nexus_worker_commands") && sql.includes("RETURNING id")) {
      return { rows: [{ id: params[0] }] };
    }
    return { rows: [] };
  }
  async connect() { return new MockClient(this); }
  async end() {}
}

(async () => {
  assert.equal(SCHEMA_SQL.length, 4);
  const pool = new MockPool();
  const shared = createSharedState({ pool, ownerId: "worker-test", leaseMs: 12000 });

  await shared.init();
  assert.equal(pool.calls.filter(x => x.sql.startsWith("CREATE")).length, 4);

  const lease = await shared.acquireLease();
  assert.equal(lease.ownerId, "worker-test");
  assert.equal(lease.fencingToken, 7);
  assert.equal(shared.hasLease, true);

  assert.equal(await shared.renewLease(), true);
  const saved = await shared.saveSnapshot({ engines: { M1: { status: "idle" } }, history: [] });
  assert.equal(saved.revision, 3);
  assert.deepEqual((await shared.loadSnapshot()).payload, { engines: { M1: { status: "idle" } }, history: [] });

  const command = await shared.enqueueCommand("refresh_history", { timeframe: "M1" }, "admin");
  assert.equal(command.id, 42);
  const claimed = await shared.claimNextCommand();
  assert.equal(claimed.id, 42);
  assert.equal(claimed.type, "refresh_history");
  assert.equal(await shared.completeCommand(42, { accepted: true }), true);

  pool.loseSnapshotLease = true;
  await assert.rejects(() => shared.saveSnapshot({ history: [] }), /worker_lease_lost/);
  assert.equal(shared.hasLease, false);
  assert.equal(await shared.releaseLease(), false);
  await shared.close();

  const unavailablePool = new MockPool();
  unavailablePool.leaseAvailable = false;
  const contender = createSharedState({ pool: unavailablePool, ownerId: "contender" });
  assert.equal(await contender.acquireLease(), null);
  assert.equal(contender.hasLease, false);
  await contender.close();

  process.stdout.write("shared-state tests passed\n");
})().catch(error => {
  process.stderr.write(String(error.stack || error) + "\n");
  process.exitCode = 1;
});
