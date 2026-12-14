const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHistoryRowRemoval } = require('./history-row-removal');

const rowEpoch = r => Number(r?.entryAt || 0);
const dateKeyOf = e => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(e));
const at = (d, hhmm) => Date.parse(`${d}T${hhmm}:00-03:00`);
const row = (id, d, hhmm, asset, direction, result, extra = {}) => ({
  id, asset, direction, timeframe: 'M1', isOtc: asset.endsWith('-OTC'), result, entryAt: at(d, hhmm),
  direct: { entryAt: at(d, hhmm), result }, ...extra
});
const T = [
  { time: '00:48', asset: 'CAD/JPY-OTC', direction: 'PUT', timeframe: 'M1', market: 'OTC', result: 'LOSS' },
  { time: '00:36', asset: 'AUD/NZD-OTC', direction: 'CALL', timeframe: 'M1', market: 'OTC', result: 'LOSS' },
  { time: '00:24', asset: 'AUD/CAD-OTC', direction: 'PUT', timeframe: 'M1', market: 'OTC', result: 'LOSS' }
];
const D = '2026-11-29';
const baseRows = () => [
  row('a', D, '00:48', 'CAD/JPY-OTC', 'PUT', 'LOSS'),
  row('b', D, '00:44', 'EUR/USD-OTC', 'CALL', 'WIN_DIRECT'),
  row('c', D, '00:36', 'AUD/NZD-OTC', 'CALL', 'LOSS'),
  row('d', D, '00:24', 'AUD/CAD-OTC', 'PUT', 'LOSS'),
  row('e', D, '00:48', 'CAD/JPY', 'PUT', 'LOSS'),                       // regular market, same minute
  row('f', D, '00:48', 'CAD/JPY-OTC', 'CALL', 'LOSS'),                   // other direction
  row('g', D, '00:48', 'CAD/JPY-OTC', 'PUT', 'WIN_G1'),                  // other result
  { ...row('h', D, '00:48', 'CAD/JPY-OTC', 'PUT', 'LOSS'), timeframe: 'M5', direct: { entryAt: at(D, '00:48'), timeframe: 'M5' } }, // M5
  row('i', '2026-11-28', '00:48', 'CAD/JPY-OTC', 'PUT', 'LOSS')            // other day: must not match
];

function setup(rows, mem = []) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rowrem-'));
  const hist = path.join(dir, 'history-daily'); fs.mkdirSync(hist);
  const file = path.join(hist, D + '.json');
  fs.writeFileSync(file, JSON.stringify(rows, null, 2));
  let t = 1000;
  const svc = createHistoryRowRemoval({ dataDir: dir, historyDir: hist, rowEpoch, dateKeyOf, now: () => ++t, log: { log() {} } });
  return { dir, file, svc, mem };
}
let n = 0; const ok = (name, fn) => { fn(); n++; };

ok('explicit DRAW is not masked by MG1 status and PENDING remains pending', () => {
  const { svc } = setup([
    { ...row('draw', D, '00:10', 'EUR/USD-OTC', 'CALL', 'DRAW'), status: 'MG1' },
    { ...row('pending', D, '00:11', 'EUR/GBP-OTC', 'PUT', 'PENDING'), status: 'DIRECT' }
  ]);
  assert.equal(svc.describe({ ...row('draw', D, '00:10', 'EUR/USD-OTC', 'CALL', 'DRAW'), status: 'MG1' }).result, 'DRAW');
  assert.equal(svc.describe({ ...row('pending', D, '00:11', 'EUR/GBP-OTC', 'PUT', 'PENDING'), status: 'DIRECT' }).result, 'PENDING');
});

ok('dry run matches exactly three, changes nothing', () => {
  const { svc, file } = setup(baseRows());
  const before = fs.readFileSync(file);
  const out = svc.run({ date: D, targets: T, strict: true });
  assert.equal(out.status, 'planned'); assert.deepEqual(out.removedIds, ['a', 'c', 'd']);
  assert.ok(out.targets.every(t => t.count === 1));
  assert.deepEqual(fs.readFileSync(file), before);
});

ok('apply removes only the three, preserves every other row byte-for-byte, backs up and audits', () => {
  const { svc, file, dir } = setup(baseRows());
  const before = fs.readFileSync(file); const rowsBefore = JSON.parse(before);
  const out = svc.run({ date: D, targets: T, apply: true, strict: true, actor: 'test' });
  assert.equal(out.status, 'removed'); assert.equal(out.removedFromFile, 3);
  const after = JSON.parse(fs.readFileSync(file));
  assert.deepEqual(after, rowsBefore.filter(r => !['a', 'c', 'd'].includes(r.id)));
  assert.equal(after.length, rowsBefore.length - 3);
  const backup = path.join(dir, 'history-row-removal-backups', out.backupFile);
  assert.deepEqual(fs.readFileSync(backup), before);
  const audit = fs.readFileSync(path.join(dir, 'history-row-removal-audit.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
  assert.equal(audit.length, 1); assert.deepEqual(audit[0].removedIds, ['a', 'c', 'd']); assert.equal(audit[0].actor, 'test');
});

ok('idempotent: second run removes nothing and writes nothing', () => {
  const { svc, file } = setup(baseRows());
  svc.run({ date: D, targets: T, apply: true, strict: true });
  const once = fs.readFileSync(file);
  const again = svc.run({ date: D, targets: T, apply: true, strict: false });
  assert.equal(again.status, 'already_removed'); assert.equal(again.applied, false);
  assert.deepEqual(fs.readFileSync(file), once);
  assert.equal(svc.run({ date: D, targets: T, apply: true, strict: true }).status, 'not_found');
});

ok('duplicate exact match blocks everything', () => {
  const { svc, file } = setup([...baseRows(), row('a2', D, '00:48', 'CAD/JPY-OTC', 'PUT', 'LOSS')]);
  const before = fs.readFileSync(file);
  const out = svc.run({ date: D, targets: T, apply: true, strict: true });
  assert.equal(out.status, 'blocked'); assert.equal(out.reason, 'ambiguity'); assert.equal(out.applied, false);
  assert.deepEqual(fs.readFileSync(file), before);
});

ok('strict mode blocks partial match; non-strict removes the present ones', () => {
  const rows = baseRows().filter(r => r.id !== 'd');
  const { svc, file } = setup(rows);
  const before = fs.readFileSync(file);
  assert.equal(svc.run({ date: D, targets: T, apply: true, strict: true }).status, 'blocked');
  assert.deepEqual(fs.readFileSync(file), before);
  assert.equal(svc.run({ date: D, targets: T, apply: true, strict: false }).removedIds.length, 2);
});

ok('duplicate id in file and rows without id block', () => {
  const dup = setup([...baseRows(), row('a', D, '00:10', 'X/Y-OTC', 'CALL', 'WIN_DIRECT')]);
  assert.equal(dup.svc.run({ date: D, targets: T, apply: true, strict: true }).status, 'blocked');
  const noid = setup([...baseRows(), { ...row('z', D, '00:36', 'AUD/NZD-OTC', 'CALL', 'LOSS'), id: undefined }]);
  assert.equal(noid.svc.run({ date: D, targets: T, apply: true, strict: true }).status, 'blocked');
});

ok('memory-only duplicate with a different id blocks; same id is removed from memory list result', () => {
  const memDup = [row('m1', D, '00:48', 'CAD/JPY-OTC', 'PUT', 'LOSS')];
  const { svc, file } = setup(baseRows());
  const before = fs.readFileSync(file);
  assert.equal(svc.run({ date: D, targets: T, apply: true, strict: true, memoryRows: memDup }).status, 'blocked');
  assert.deepEqual(fs.readFileSync(file), before);
  const same = svc.run({ date: D, targets: T, apply: true, strict: true, memoryRows: baseRows() });
  assert.equal(same.status, 'removed');
});

ok('id constraint, invalid input and other day are refused', () => {
  const { svc, file } = setup(baseRows());
  const before = fs.readFileSync(file);
  assert.equal(svc.run({ date: D, targets: [{ ...T[0], id: 'wrong' }], apply: true }).status, 'already_removed');
  assert.equal(svc.run({ date: D, targets: [{ ...T[0], direction: '' }], apply: true }).reason, 'target_incomplete');
  assert.equal(svc.run({ date: D, targets: [], apply: true }).reason, 'targets_invalid');
  assert.equal(svc.run({ date: '2026-11-28', targets: T, apply: true, strict: true }).status, 'not_found');
  assert.equal(svc.run({ date: 'x', targets: T, apply: true }).reason, 'date_invalid');
  assert.deepEqual(fs.readFileSync(file), before);
});

console.log(`history-row-removal tests passed (${n})`);
