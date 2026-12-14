'use strict';
// Restricted, audited removal of exact rows from a daily history file
// (history-daily/YYYY-MM-DD.json). Rows are global (not per user): a target is
// identified by date + local time + asset + direction + timeframe + market +
// result (and optionally id). Nothing is removed unless every target resolves
// without ambiguity. Re-running after a removal is a no-op.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const MAX_TARGETS = 10;
const TARGET_FIELDS = ['time', 'asset', 'direction', 'timeframe', 'market', 'result'];
const FINAL_RESULTS = ['PENDING', 'LOSS', 'WIN_DIRECT', 'WIN_G1', 'WIN_G2', 'DRAW'];
const sha256 = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const upper = v => String(v == null ? '' : v).trim().toUpperCase();
const assetKey = v => upper(v).replace(/[^A-Z0-9-]/g, '');

function createHistoryRowRemoval({ dataDir, historyDir, rowEpoch, dateKeyOf, now = Date.now, log = console }) {
  const backupDir = path.join(dataDir, 'history-row-removal-backups');
  const auditFile = path.join(dataDir, 'history-row-removal-audit.jsonl');

  const localTime = epoch => new Intl.DateTimeFormat('en-GB', {
    timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  }).format(new Date(epoch));

  function describe(row) {
    const epoch = rowEpoch(row);
    const asset = assetKey(row?.asset || row?.direct?.asset || row?.g1?.asset || row?.g2?.asset || row?.symbol || row?.pair);
    const market = upper(row?.market || row?.marketMode || row?.direct?.market || row?.direct?.marketMode || row?.g1?.market || row?.g2?.market);
    const isOtc = row?.isOtc === true || row?.direct?.isOtc === true || row?.g1?.isOtc === true || row?.g2?.isOtc === true || market.includes('OTC') || asset.endsWith('-OTC');
    return {
      id: row?.id == null ? null : String(row.id),
      date: epoch ? dateKeyOf(epoch) : '',
      time: epoch ? localTime(epoch) : '',
      asset,
      direction: upper(row?.direction || row?.direct?.direction),
      timeframe: upper(row?.timeframe || row?.direct?.timeframe || row?.g1?.timeframe || row?.g2?.timeframe || row?.interval || row?.profileKey || row?.profile || row?.engine || row?.engineKey),
      market: isOtc ? 'OTC' : 'REGULAR',
      result: (() => {
        // Check every independent status/result field; a generic status must not mask AGUARDANDO G1.
        const values = [
          row?.status, row?.stage, row?.state,
          row?.result, row?.finalResult, row?.canonicalResult,
          row?.direct?.status, row?.direct?.stage, row?.direct?.state,
          row?.direct?.result, row?.direct?.finalResult, row?.direct?.canonicalResult,
          row?.g1?.status, row?.g1?.stage, row?.g1?.state, row?.g1?.result, row?.g1?.finalResult, row?.g1?.canonicalResult,
          row?.g2?.status, row?.g2?.stage, row?.g2?.state, row?.g2?.result, row?.g2?.finalResult, row?.g2?.canonicalResult
        ].map(upper).filter(Boolean);
        const terminalRowResult = [row?.result, row?.finalResult].map(upper).find(v =>
          ["WIN", "WIN_DIRECT", "WIN_G1", "WIN_G2", "LOSS", "DRAW"].includes(v)
        );
        if (terminalRowResult) return terminalRowResult;
        const pending = new Set([
          "WAIT_G1", "WAITING_G1", "WAITING G1", "AGUARDANDO_G1",
          "AGUARDANDO G1", "MG1", "AWAITING_G1", "PENDING",
          "IN_PROGRESS", "EM_ANDAMENTO", "EM ANDAMENTO"
        ]);
        if (values.some(v => pending.has(v))) return "PENDING";
        return upper(row?.result || row?.finalResult || row?.canonicalResult || row?.direct?.result || row?.direct?.finalResult || row?.direct?.canonicalResult);
      })()
    };
  }

  function normalizeTargets(targets) {
    const fail = code => Object.assign(new Error(code), { code });
    if (!Array.isArray(targets) || !targets.length || targets.length > MAX_TARGETS) throw fail('targets_invalid');
    const out = targets.map(t => {
      const n = {};
      for (const f of TARGET_FIELDS) n[f] = f === 'asset' ? assetKey(t?.[f]) : upper(t?.[f]);
      if (!/^\d{2}:\d{2}$/.test(n.time) || !['CALL', 'PUT'].includes(n.direction) ||
          !['M1', 'M5'].includes(n.timeframe) || !['OTC', 'REGULAR'].includes(n.market) ||
          !n.asset || !FINAL_RESULTS.includes(n.result)) throw fail('target_incomplete');
      if (t?.id != null && String(t.id).trim()) n.id = String(t.id).trim();
      return n;
    });
    const keys = out.map(n => JSON.stringify(n));
    if (new Set(keys).size !== keys.length) throw fail('targets_duplicated');
    return out;
  }

  const matches = (d, date, t) => d.date === date && TARGET_FIELDS.every(f => d[f] === t[f]) && (!t.id || d.id === t.id);

  function readFile(file) {
    if (!fs.existsSync(file)) return { bytes: null, rows: [] };
    const bytes = fs.readFileSync(file);
    const rows = JSON.parse(bytes.toString('utf8'));
    if (!Array.isArray(rows)) throw Object.assign(new Error('history_file_not_array'), { code: 'history_file_not_array' });
    return { bytes, rows };
  }

  const brief = d => ({ id: d.id, time: d.time, asset: d.asset, direction: d.direction, timeframe: d.timeframe, market: d.market, result: d.result });

  /**
   * opts: { date, targets, apply, strict, actor, memoryRows }
   * status: planned | removed | already_removed | not_found | blocked
   */
  function run({ date, targets, apply = false, strict = false, actor = 'unknown', memoryRows = [] }) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date || ''))) return { ok: false, status: 'blocked', applied: false, reason: 'date_invalid' };
    let normalized;
    try { normalized = normalizeTargets(targets); }
    catch (e) { return { ok: false, status: 'blocked', applied: false, reason: e.code || 'targets_invalid' }; }

    const file = path.join(historyDir, date + '.json');
    let original;
    try { original = readFile(file); }
    catch (e) { return { ok: false, status: 'blocked', applied: false, reason: e.code || 'history_file_unreadable' }; }

    const fileDesc = original.rows.map(r => describe(r));
    const memRows = (Array.isArray(memoryRows) ? memoryRows : [])
      .filter(r => r && r.id != null && rowEpoch(r) && dateKeyOf(rowEpoch(r)) === date);
    const memDesc = memRows.map(r => describe(r));

    const problems = [];
    const claimed = new Map();
    const perTarget = normalized.map((target, ti) => {
      const fileHits = fileDesc.filter(d => matches(d, date, target));
      const memHits = memDesc.filter(d => matches(d, date, target));
      if (fileHits.some(d => d.id == null)) problems.push({ target: ti, problem: 'matching_row_without_id' });
      const ids = [...new Set([...fileHits, ...memHits].map(d => d.id).filter(Boolean))];
      for (const id of ids) {
        if (fileDesc.filter(d => d.id === id).length > 1) problems.push({ target: ti, problem: 'duplicate_id_in_file', id });
        if (claimed.has(id)) problems.push({ target: ti, problem: 'row_claimed_by_two_targets', id });
        claimed.set(id, ti);
      }
      const status = ids.length === 0 ? 'absent' : ids.length === 1 ? 'matched' : 'ambiguous';
      if (status === 'ambiguous') problems.push({ target: ti, problem: 'ambiguous', count: ids.length });
      return {
        target, status, count: ids.length, ids,
        rows: ids.map(id => brief(fileDesc.find(d => d.id === id) || memDesc.find(d => d.id === id)))
      };
    });

    // Neighbours (informational): nearest rows before/after each match in the same timeframe+market lane.
    const lanes = fileDesc.map((d, i) => ({ d, e: rowEpoch(original.rows[i]) }))
      .filter(x => x.d.date === date)
      .sort((a, b) => a.e - b.e || String(a.d.id).localeCompare(String(b.d.id)));
    for (const pt of perTarget) {
      const lane = lanes.filter(x => x.d.timeframe === pt.target.timeframe && x.d.market === pt.target.market);
      pt.neighbours = pt.ids.map(id => {
        const i = lane.findIndex(x => x.d.id === id);
        return i < 0 ? null : { before: lane[i - 1] ? brief(lane[i - 1].d) : null, after: lane[i + 1] ? brief(lane[i + 1].d) : null };
      });
    }

    const matched = perTarget.filter(p => p.status === 'matched').length;
    const absent = perTarget.filter(p => p.status === 'absent').length;
    const base = {
      date, file: path.basename(file), strict,
      fileRows: original.rows.length,
      fileSha256: original.bytes ? sha256(original.bytes) : null,
      targets: perTarget.map(({ ids, ...rest }) => rest)
    };
    if (problems.length) return { ...base, ok: false, status: 'blocked', applied: false, reason: 'ambiguity', problems };
    if (matched === 0) return { ...base, ok: !strict, status: strict ? 'not_found' : 'already_removed', applied: false, removedIds: [] };
    if (strict && absent > 0) return { ...base, ok: false, status: 'blocked', applied: false, reason: 'partial_match_strict', problems: [] };

    const removedIds = perTarget.filter(p => p.status === 'matched').map(p => p.ids[0]);
    if (!apply) return { ...base, ok: true, status: 'planned', applied: false, removedIds };

    // ---- apply: verified backup, write, re-read, audit ----
    const removeSet = new Set(removedIds);
    const removedFileRows = original.rows.filter(r => removeSet.has(String(r?.id)));
    const remaining = original.rows.filter(r => !removeSet.has(String(r?.id)));
    let backupFile = null, backupSha = null, afterSha = null;
    if (original.bytes) {
      fs.mkdirSync(backupDir, { recursive: true, mode: 0o700 });
      backupFile = path.join(backupDir, `${date}.${now()}.json`);
      fs.writeFileSync(backupFile, original.bytes, { flag: 'wx', mode: 0o600 });
      backupSha = sha256(fs.readFileSync(backupFile));
      if (backupSha !== base.fileSha256) throw new Error('backup_verification_failed');
      if (remaining.length !== original.rows.length - removedFileRows.length) throw new Error('remaining_count_mismatch');
      const tmp = file + '.rowremoval.tmp';
      fs.writeFileSync(tmp, JSON.stringify(remaining, null, 2));
      fs.renameSync(tmp, file);
      const verify = readFile(file);
      afterSha = sha256(verify.bytes);
      if (JSON.stringify(verify.rows) !== JSON.stringify(remaining)) throw new Error('post_write_verification_failed');
    }
    const result = {
      ...base, ok: true, status: 'removed', applied: true, removedIds,
      removedFromFile: removedFileRows.length, remainingFileRows: remaining.length,
      backupFile: backupFile ? path.basename(backupFile) : null, backupSha256: backupSha, fileSha256After: afterSha
    };
    fs.appendFileSync(auditFile, JSON.stringify({
      at: new Date(now()).toISOString(), actor, date, targets: normalized,
      removed: removedFileRows, removedIds, backupFile: result.backupFile, backupSha256: backupSha,
      beforeRows: original.rows.length, afterRows: remaining.length,
      fileSha256Before: base.fileSha256, fileSha256After: afterSha
    }) + '\n', { mode: 0o600 });
    log.log('NEXUS_HISTORY_ROW_REMOVAL', JSON.stringify({ date, actor, removedIds, removedFromFile: result.removedFromFile, remainingFileRows: result.remainingFileRows, backupFile: result.backupFile, backupSha256: backupSha, fileSha256Before: base.fileSha256, fileSha256After: afterSha }));
    return result;
  }

  return { run, describe, normalizeTargets, backupDir, auditFile };
}

module.exports = { createHistoryRowRemoval };
