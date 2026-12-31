/**
 * دور الملف: تخزين مؤقت (Cache) يومي لنتائج فحص البورتال (الخطوة 2) بنظام الفترات (Schema v2)،
 * مع كتابة ذرية (Atomic) وإعادة محاولة على أخطاء Windows EPERM، وقفل ملف (.sync.lock)، وإشعارات (notifications.json).
 */

import fs from "fs";
import path from "path";
import crypto from "crypto";
import { fileURLToPath } from "url";
import {
  createInitialPeriods,
  computePeriodOutcome,
  computeDaySummaryFromPeriods,
  getPeriodIdForTimeStr,
  getStep2Config,
} from "./step2Periods.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const CACHE_DIR = path.resolve(__dirname, "../../cache/step2");
const SYNC_META_PATH = path.join(CACHE_DIR, "sync-meta.json");
const LOCK_FILE_PATH = path.join(CACHE_DIR, ".sync.lock");
const NOTIFICATIONS_PATH = path.join(CACHE_DIR, "notifications.json");
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function ensureCacheDir() {
  fs.mkdirSync(CACHE_DIR, { recursive: true });
}

function getDayFilePath(date) {
  const clean = String(date ?? "").trim().slice(0, 10);
  if (!ISO_DATE_RE.test(clean)) {
    throw new Error(`Invalid Step 2 cache date: ${date}`);
  }
  return path.join(CACHE_DIR, `step2-${clean}.json`);
}

function readJsonSafe(filePath) {
  try {
    if (!fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, "utf8");
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

function sleepSync(ms) {
  try {
    const sab = new SharedArrayBuffer(4);
    const view = new Int32Array(sab);
    Atomics.wait(view, 0, 0, ms);
  } catch {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      // Fallback spin wait
    }
  }
}

function writeJsonAtomic(filePath, payload) {
  ensureCacheDir();
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2), "utf8");
  const maxAttempts = 3;
  try {
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        fs.renameSync(tmpPath, filePath);
        return;
      } catch (err) {
        const retryable = err && (err.code === "EPERM" || err.code === "EBUSY" || err.code === "EACCES");
        if (!retryable || attempt === maxAttempts) {
          throw err;
        }
        sleepSync(50 * attempt);
      }
    }
  } finally {
    if (fs.existsSync(tmpPath)) {
      try {
        fs.unlinkSync(tmpPath);
      } catch {
        // Ignore cleanup failure
      }
    }
  }
}

function round2(n) {
  return Math.round(Number(n || 0) * 100) / 100;
}

function hasStep2DataChanged(prevData, nextData) {
  if (!prevData || !nextData) return true;
  const pt = prevData.totals || {};
  const nt = nextData.totals || {};
  const keys = [
    "validCount",
    "validTotal",
    "localReceiptsCount",
    "invalidCount",
    "invalidTotal",
    "unverifiedLocalCount",
    "localErrCount",
    "localErrResolvedCount",
    "localErrUnresolvedCount",
  ];
  for (const k of keys) {
    if (Number(pt[k] ?? 0) !== Number(nt[k] ?? 0)) {
      return true;
    }
  }
  const pb = Array.isArray(prevData.branches) ? prevData.branches : [];
  const nb = Array.isArray(nextData.branches) ? nextData.branches : [];
  if (pb.length !== nb.length) return true;

  const prevByCode = new Map(pb.map((b) => [b.branchCode, b]));
  for (const b of nb) {
    const oldB = prevByCode.get(b.branchCode);
    if (!oldB) return true;
    if (
      oldB.validCount !== b.validCount ||
      oldB.invalidCount !== b.invalidCount ||
      oldB.unverifiedLocalCount !== b.unverifiedLocalCount ||
      oldB.localErrResolvedCount !== b.localErrResolvedCount ||
      oldB.localErrUnresolvedCount !== b.localErrUnresolvedCount
    ) {
      return true;
    }
  }
  return false;
}

// ============================================================================
// File Lock (.sync.lock) with 10-min TTL & Heartbeat
// ============================================================================

export function acquireStep2Lock(ttlMin = getStep2Config().lockTtlMin) {
  ensureCacheDir();
  const ttlMs = Math.max(1, Number(ttlMin || 10)) * 60 * 1000;
  const nowMs = Date.now();
  const payload = {
    pid: process.pid,
    startedAt: new Date(nowMs).toISOString(),
    heartbeatAt: new Date(nowMs).toISOString(),
  };

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = fs.openSync(LOCK_FILE_PATH, "wx");
      try {
        fs.writeFileSync(fd, JSON.stringify(payload, null, 2), "utf8");
      } finally {
        fs.closeSync(fd);
      }
      return { acquired: true, lockPath: LOCK_FILE_PATH };
    } catch (err) {
      if (!err || err.code !== "EEXIST") {
        return { acquired: false, error: err?.message || String(err) };
      }
      const existing = readJsonSafe(LOCK_FILE_PATH);
      const hbMs = existing?.heartbeatAt ? Date.parse(existing.heartbeatAt) : NaN;
      const isStale = !existing || Number.isNaN(hbMs) || nowMs - hbMs >= ttlMs;
      if (isStale && attempt === 0) {
        try {
          fs.unlinkSync(LOCK_FILE_PATH);
          continue;
        } catch {
          return { acquired: false, reason: "LOCK_HELD" };
        }
      }
      return { acquired: false, reason: "LOCK_HELD", holder: existing };
    }
  }
  return { acquired: false, reason: "LOCK_HELD" };
}

export function refreshStep2LockHeartbeat() {
  const existing = readJsonSafe(LOCK_FILE_PATH);
  if (!existing || Number(existing.pid) !== process.pid) return false;
  try {
    writeJsonAtomic(LOCK_FILE_PATH, {
      ...existing,
      heartbeatAt: new Date().toISOString(),
    });
    return true;
  } catch {
    return false;
  }
}

export function releaseStep2Lock() {
  try {
    const existing = readJsonSafe(LOCK_FILE_PATH);
    if (!existing || Number(existing.pid) === process.pid) {
      if (fs.existsSync(LOCK_FILE_PATH)) fs.unlinkSync(LOCK_FILE_PATH);
    }
  } catch {
    // Ignore release errors
  }
}

// ============================================================================
// Notifications (notifications.json) — last 100 events, hourly dedupe, read/unread
// ============================================================================

export function readNotifications() {
  const raw = readJsonSafe(NOTIFICATIONS_PATH);
  const list = Array.isArray(raw?.notifications) ? raw.notifications : [];
  const unreadCount = list.filter((n) => !n.read).length;
  return { notifications: list, unreadCount };
}

export function addNotification({ type, date, periodId = null, message }) {
  const nowIso = new Date().toISOString();
  const hourKey = nowIso.slice(0, 13);
  const dedupeKey = `${type}::${date}::${periodId || ""}::${hourKey}`;

  const { notifications } = readNotifications();
  if (notifications.some((n) => n.dedupeKey === dedupeKey)) {
    return { added: false, notifications };
  }

  const entry = {
    id: crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    type,
    date,
    periodId: periodId || null,
    message,
    createdAt: nowIso,
    read: false,
    dedupeKey,
  };

  const nextList = [entry, ...notifications].slice(0, 100);
  writeJsonAtomic(NOTIFICATIONS_PATH, { notifications: nextList });
  return { added: true, entry, notifications: nextList };
}

export function markNotificationsRead(ids = null) {
  const { notifications } = readNotifications();
  const idSet = Array.isArray(ids) && ids.length > 0 ? new Set(ids.map(String)) : null;
  let changed = false;
  const nextList = notifications.map((n) => {
    if (n.read) return n;
    if (!idSet || idSet.has(String(n.id))) {
      changed = true;
      return { ...n, read: true };
    }
    return n;
  });
  if (changed) {
    writeJsonAtomic(NOTIFICATIONS_PATH, { notifications: nextList });
  }
  return {
    notifications: nextList,
    unreadCount: nextList.filter((n) => !n.read).length,
  };
}

// ============================================================================
// Sync Meta & Manual Refresh Cooldown
// ============================================================================

export function readSyncMeta() {
  const existing = readJsonSafe(SYNC_META_PATH);
  return {
    lastSyncRunAt: existing?.lastSyncRunAt ?? null,
    syncStatus: existing?.syncStatus ?? "IDLE",
    isRunning: Boolean(existing?.isRunning),
    lastError: existing?.lastError ?? null,
    lastManualRefreshAt: existing?.lastManualRefreshAt ?? null,
    lastCountCheckAt: existing?.lastCountCheckAt ?? null,
  };
}

export function writeSyncMeta(patch = {}) {
  const current = readSyncMeta();
  const next = {
    lastSyncRunAt: patch.lastSyncRunAt !== undefined ? patch.lastSyncRunAt : current.lastSyncRunAt,
    syncStatus: patch.syncStatus !== undefined ? patch.syncStatus : current.syncStatus,
    isRunning: patch.isRunning !== undefined ? Boolean(patch.isRunning) : current.isRunning,
    lastError: patch.lastError !== undefined ? patch.lastError : current.lastError,
    lastManualRefreshAt:
      patch.lastManualRefreshAt !== undefined ? patch.lastManualRefreshAt : current.lastManualRefreshAt,
    lastCountCheckAt:
      patch.lastCountCheckAt !== undefined ? patch.lastCountCheckAt : current.lastCountCheckAt,
  };
  writeJsonAtomic(SYNC_META_PATH, next);
  return next;
}

export function checkManualRefreshCooldown(cooldownMs = 60_000) {
  const meta = readSyncMeta();
  if (!meta.lastManualRefreshAt) return { allowed: true, retryAfterSec: 0 };
  const elapsed = Date.now() - Date.parse(meta.lastManualRefreshAt);
  if (Number.isNaN(elapsed) || elapsed >= cooldownMs) {
    return { allowed: true, retryAfterSec: 0 };
  }
  const retryAfterSec = Math.ceil((cooldownMs - elapsed) / 1000);
  return { allowed: false, retryAfterSec };
}

// ============================================================================
// Day Cache Read / Legacy / V2 Period Merge
// ============================================================================

export function readStep2DayCache(date) {
  try {
    const filePath = getDayFilePath(date);
    const parsed = readJsonSafe(filePath);
    if (!parsed || !parsed.data) return null;
    // Self-heal: migrate a flat/legacy file to v2 (P1..P4) on first read
    if (!parsed.schemaVersion || Number(parsed.schemaVersion) < 2 || !Array.isArray(parsed.periods)) {
      parsed.schemaVersion = 2;
      parsed.periods = createInitialPeriods();
      try {
        writeJsonAtomic(filePath, parsed);
      } catch {
        // non-fatal
      }
    }
    const isLegacy = !parsed.schemaVersion || Number(parsed.schemaVersion) < 2 || !Array.isArray(parsed.periods);
    return {
      ...parsed,
      isLegacy,
      lastSuccessAt: parsed.lastSuccessAt ?? (parsed.status === "LOCKED" ? parsed.updatedAt : null),
    };
  } catch {
    return null;
  }
}

export function acknowledgeStep2DayUpdate(date) {
  try {
    const filePath = getDayFilePath(date);
    const existing = readJsonSafe(filePath);
    if (!existing || !existing.data) return null;
    if (!existing.hasNewUpdate) return existing;
    const updated = {
      ...existing,
      hasNewUpdate: false,
    };
    writeJsonAtomic(filePath, updated);
    return updated;
  } catch {
    return null;
  }
}

export function resetPeriodAttempts(date, periodId) {
  const filePath = getDayFilePath(date);
  const existing = readJsonSafe(filePath);
  if (!existing || !Array.isArray(existing.periods)) return null;
  const periods = existing.periods.map((p) =>
    p.id === periodId
      ? { ...p, attemptCount: 0, nextRetryAt: null }
      : p
  );
  const next = { ...existing, periods };
  writeJsonAtomic(filePath, next);
  return next;
}

export function reopenPeriodForCountChange(date, periodId, newPosCount) {
  const filePath = getDayFilePath(date);
  const existing = readJsonSafe(filePath);
  if (!existing || !Array.isArray(existing.periods)) return null;
  const periods = existing.periods.map((p) =>
    p.id === periodId
      ? {
          ...p,
          status: "PARTIAL",
          attemptCount: 0,
          nextRetryAt: new Date().toISOString(),
          lockedAt: null,
          posCount: Number(newPosCount || 0),
        }
      : p
  );
  const summary = computeDaySummaryFromPeriods(periods);
  const next = {
    ...existing,
    status: summary.status,
    periods,
  };
  writeJsonAtomic(filePath, next);
  return next;
}

function rebuildBranchesAndTotalsFromBranches(branchesList, prevDataMeta = {}) {
  const sortedBranches = [...branchesList].sort((a, b) => {
    if ((b.invalidCount > 0) !== (a.invalidCount > 0)) return b.invalidCount - a.invalidCount;
    if ((b.unverifiedLocalCount > 0) !== (a.unverifiedLocalCount > 0)) {
      return b.unverifiedLocalCount - a.unverifiedLocalCount;
    }
    if ((b.localErrUnresolvedCount || 0) !== (a.localErrUnresolvedCount || 0)) {
      return (b.localErrUnresolvedCount || 0) - (a.localErrUnresolvedCount || 0);
    }
    if ((b.localErrCount || 0) !== (a.localErrCount || 0)) {
      return (b.localErrCount || 0) - (a.localErrCount || 0);
    }
    return a.branchCode - b.branchCode;
  });

  const totals = {
    validCount: sortedBranches.reduce((s, b) => s + Number(b.validCount || 0), 0),
    validTotal: round2(sortedBranches.reduce((s, b) => s + Number(b.validTotal || 0), 0)),
    localReceiptsCount: sortedBranches.reduce((s, b) => s + Number(b.localReceiptsCount || 0), 0),
    invalidCount: sortedBranches.reduce((s, b) => s + Number(b.invalidCount || 0), 0),
    invalidTotal: round2(sortedBranches.reduce((s, b) => s + Number(b.invalidTotal || 0), 0)),
    extraEtaCount: sortedBranches.reduce((s, b) => s + Number(b.extraEtaCount || 0), 0),
    unverifiedLocalCount: sortedBranches.reduce((s, b) => s + Number(b.unverifiedLocalCount || 0), 0),
    localErrCount: sortedBranches.reduce((s, b) => s + Number(b.localErrCount || 0), 0),
    localErrResolvedCount: sortedBranches.reduce((s, b) => s + Number(b.localErrResolvedCount || 0), 0),
    localErrUnresolvedCount: sortedBranches.reduce((s, b) => s + Number(b.localErrUnresolvedCount || 0), 0),
  };

  return {
    totals,
    branches: sortedBranches,
    meta: {
      ...prevDataMeta,
      unverifiedLocalCount: totals.unverifiedLocalCount,
    },
  };
}

function mergePeriodBranches(existingBranches, periodBranches, periodId) {
  const byBranch = new Map();

  // Keep receipts from OTHER periods
  for (const b of existingBranches || []) {
    const keepInv = (b.invalidReceipts || []).filter((r) => (r.periodId || "P1") !== periodId);
    const keepUnv = (b.unverifiedLocalReceipts || []).filter((r) => (r.periodId || "P1") !== periodId);
    const keepErr = (b.localErrReceipts || []).filter((r) => (r.periodId || "P1") !== periodId);
    const keepUnm = (b.unmatchedEtaReceipts || []).filter((r) => (r.periodId || "P1") !== periodId);
    const periodStats = { ...(b._periodStats || {}) };
    delete periodStats[periodId];

    byBranch.set(b.branchCode, {
      ...b,
      invalidReceipts: keepInv,
      unmatchedEtaReceipts: keepUnm,
      unverifiedLocalReceipts: keepUnv,
      localErrReceipts: keepErr,
      _periodStats: periodStats,
    });
  }

  // Merge new receipts from THIS period
  for (const pb of periodBranches || []) {
    const existing = byBranch.get(pb.branchCode) || {
      branchCode: pb.branchCode,
      branchName: pb.branchName,
      invalidReceipts: [],
      unverifiedLocalReceipts: [],
      localErrReceipts: [],
      unmatchedEtaReceipts: [],
      _periodStats: {},
    };

    const tagInv = (pb.invalidReceipts || []).map((r) => ({ ...r, periodId }));
    const tagUnv = (pb.unverifiedLocalReceipts || []).map((r) => ({ ...r, periodId }));
    const tagErr = (pb.localErrReceipts || []).map((r) => ({ ...r, periodId }));
    const tagUnm = (pb.unmatchedEtaReceipts || []).map((r) => ({ ...r, periodId }));

    existing.branchName = pb.branchName || existing.branchName;
    existing.invalidReceipts = [...existing.invalidReceipts, ...tagInv];
    existing.unverifiedLocalReceipts = [...existing.unverifiedLocalReceipts, ...tagUnv];
    existing.localErrReceipts = [...existing.localErrReceipts, ...tagErr];
    existing.unmatchedEtaReceipts = [...(existing.unmatchedEtaReceipts || []), ...tagUnm];
    existing._periodStats[periodId] = {
      validCount: Number(pb.validCount || 0),
      validTotal: Number(pb.validTotal || 0),
      localReceiptsCount: Number(pb.localReceiptsCount || 0),
      // [uuid, amount] pairs: enables day-level uuid dedup across P1..P4
      validItems: Array.isArray(pb.validItems) ? pb.validItems : null,
    };
    byBranch.set(pb.branchCode, existing);
  }

  const merged = [];
  for (const b of byBranch.values()) {
    const statsList = Object.values(b._periodStats || {});
    // Day-level dedup of VALID receipts by uuid (periods without validItems fall back to their counts)
    const validByUuid = new Map();
    let legacyValidCount = 0;
    let legacyValidTotal = 0;
    for (const st of statsList) {
      if (Array.isArray(st.validItems)) {
        for (const [u, amt] of st.validItems) {
          const k = String(u || "").toLowerCase();
          if (k) {
            if (!validByUuid.has(k)) validByUuid.set(k, Number(amt || 0));
          } else {
            legacyValidCount += 1;
            legacyValidTotal += Number(amt || 0);
          }
        }
      } else {
        legacyValidCount += Number(st.validCount || 0);
        legacyValidTotal += Number(st.validTotal || 0);
      }
    }
    const validCount = validByUuid.size + legacyValidCount;
    const validTotal = round2(
      Array.from(validByUuid.values()).reduce((s, v) => s + v, 0) + legacyValidTotal
    );
    const localReceiptsCount = statsList.reduce((s, st) => s + Number(st.localReceiptsCount || 0), 0);

    // Day-level dedup of INVALID receipts by uuid; a uuid already counted as valid is not also invalid
    const seenInvUuids = new Set();
    b.invalidReceipts = b.invalidReceipts.filter((r) => {
      const k = String(r.uuid || "").toLowerCase();
      if (!k) return true;
      if (seenInvUuids.has(k) || validByUuid.has(k)) return false;
      seenInvUuids.add(k);
      return true;
    });
    const unmSeen = new Set();
    const unmatchedEtaReceipts = (b.unmatchedEtaReceipts || []).filter((r) => {
      const k = String(r.uuid || "").toLowerCase();
      if (!k) return true;
      if (unmSeen.has(k)) return false;
      unmSeen.add(k);
      return true;
    });
    const extraEtaCount = unmatchedEtaReceipts.length;

    const invalidCount = b.invalidReceipts.length;
    const invalidTotal = round2(
      b.invalidReceipts.reduce((s, r) => s + Number(r.totalAmount || 0), 0)
    );
    const unverifiedLocalCount = b.unverifiedLocalReceipts.length;
    const localErrCount = b.localErrReceipts.length;
    const localErrResolvedCount = b.localErrReceipts.filter(
      (le) => le.statusOnEta === "RESOLVED_ON_ETA_VALID"
    ).length;
    const localErrUnresolvedCount = b.localErrReceipts.filter(
      (le) => le.statusOnEta === "STILL_UNRESOLVED_SYNC_ERR"
    ).length;

    const errorCounter = new Map();
    for (const inv of b.invalidReceipts) {
      const codes = new Set((inv.errors || []).map((e) => e.code).filter(Boolean));
      for (const c of codes) {
        const k = `ETA::${c}`;
        const prevEntry = errorCounter.get(k);
        errorCounter.set(k, { code: c, source: "ETA", count: (prevEntry?.count || 0) + 1 });
      }
    }
    for (const le of b.localErrReceipts) {
      const codes = Array.isArray(le.errorCodes) && le.errorCodes.length > 0 ? le.errorCodes : ["NO_DETAILS"];
      for (const c of codes) {
        const k = `LOCAL_ERR::${c}`;
        const prevEntry = errorCounter.get(k);
        errorCounter.set(k, { code: c, source: "LOCAL_ERR", count: (prevEntry?.count || 0) + 1 });
      }
    }
    const topErrorCodes = Array.from(errorCounter.values()).sort(
      (a, b2) =>
        (a.source === "ETA" ? 0 : 1) - (b2.source === "ETA" ? 0 : 1) ||
        b2.count - a.count ||
        a.code.localeCompare(b2.code)
    );

    if (
      validCount === 0 &&
      extraEtaCount === 0 &&
      localReceiptsCount === 0 &&
      invalidCount === 0 &&
      unverifiedLocalCount === 0 &&
      localErrCount === 0
    ) {
      continue;
    }

    merged.push({
      branchCode: b.branchCode,
      branchName: b.branchName,
      validCount,
      validTotal,
      localReceiptsCount,
      invalidCount,
      invalidTotal,
      unverifiedLocalCount,
      localErrCount,
      localErrResolvedCount,
      localErrUnresolvedCount,
      topErrorCodes,
      extraEtaCount,
      unmatchedEtaReceipts,
      invalidReceipts: b.invalidReceipts,
      unverifiedLocalReceipts: b.unverifiedLocalReceipts,
      localErrReceipts: b.localErrReceipts,
      _periodStats: b._periodStats,
    });
  }

  return merged;
}

/**
 * حفظ نتيجة فحص فترة واحدة (P1..P4) داخل ملف اليوم بنظام Schema v2.
 */
export function saveStep2PeriodResult(
  date,
  periodId,
  periodAuditResult,
  {
    posCount = 0,
    verifiedCount = 0,
    transientCount = 0,
    terminalCount = 0,
    errorMessage = null,
    nowMs = Date.now(),
  } = {}
) {
  const cleanDate = String(date).trim().slice(0, 10);
  const filePath = getDayFilePath(cleanDate);
  const existing = readJsonSafe(filePath);
  const isV2 = existing && Number(existing.schemaVersion) >= 2 && Array.isArray(existing.periods);
  const prevPeriods = isV2 ? existing.periods : createInitialPeriods();
  const prevPeriod = prevPeriods.find((p) => p.id === periodId) || createInitialPeriods().find((p) => p.id === periodId);

  const outcome = computePeriodOutcome({
    prevPeriod,
    ymd: cleanDate,
    nowMs,
    posCount,
    verifiedCount,
    transientCount,
    terminalCount,
    errorMessage,
  });

  const nextPeriods = prevPeriods.map((p) => (p.id === periodId ? outcome.period : p));
  const summary = computeDaySummaryFromPeriods(nextPeriods);
  const nowIso = new Date(nowMs).toISOString();

  let nextData;
  if (periodAuditResult && !errorMessage) {
    const existingBranches = isV2 ? existing.data?.branches || [] : [];
    const mergedBranches = mergePeriodBranches(existingBranches, periodAuditResult.branches || [], periodId);
    const rebuilt = rebuildBranchesAndTotalsFromBranches(mergedBranches, {
      ...(isV2 ? existing.data?.meta : {}),
      ...(periodAuditResult.meta || {}),
      etaUpstreamError: null,
    });
    nextData = {
      date: cleanDate,
      ...rebuilt,
    };

    // Monotonic equilibrium lock: once valid+invalid === local and nothing unverified,
    // never regress verified counts unless the local count grew (reopen upward only).
    const pt = isV2 ? existing.data?.totals : null;
    if (pt) {
      const prevVerified = Number(pt.validCount || 0) + Number(pt.invalidCount || 0);
      const prevLocal = Number(pt.localReceiptsCount || 0);
      const prevEquilibrium =
        prevLocal > 0 && prevVerified === prevLocal && Number(pt.unverifiedLocalCount || 0) === 0;
      const nt = nextData.totals;
      const nextVerified = Number(nt.validCount || 0) + Number(nt.invalidCount || 0);
      const nextLocal = Number(nt.localReceiptsCount || 0);
      if (prevEquilibrium && nextLocal <= prevLocal && nextVerified < prevVerified) {
        nextData = {
          ...existing.data,
          meta: { ...(existing.data.meta || {}), lockedRegressionBlockedAt: nowIso },
        };
      }
    }
  } else if (isV2 && existing.data) {
    nextData = {
      ...existing.data,
      meta: {
        ...(existing.data.meta || {}),
        etaUpstreamError: periodAuditResult?.meta?.etaUpstreamError || {
          message: errorMessage || "ETA upstream error",
        },
      },
    };
  } else {
    nextData = periodAuditResult || {
      date: cleanDate,
      totals: {
        validCount: 0,
        validTotal: 0,
        localReceiptsCount: 0,
        invalidCount: 0,
        invalidTotal: 0,
        unverifiedLocalCount: 0,
        localErrCount: 0,
        localErrResolvedCount: 0,
        localErrUnresolvedCount: 0,
      },
      branches: [],
      meta: {
        etaUpstreamError: errorMessage ? { message: errorMessage } : null,
      },
    };
  }

  const record = {
    schemaVersion: 2,
    date: cleanDate,
    status: summary.status,
    updatedAt: nowIso,
    lastAttemptAt: summary.lastAttemptAt || nowIso,
    lastSuccessAt: summary.lastSuccessAt,
    lastAttemptStatus: errorMessage ? "ETA_UNREACHABLE" : "OK",
    hasNewUpdate: isV2 ? Boolean(existing?.hasNewUpdate) : false,
    periods: nextPeriods,
    data: nextData,
  };

  writeJsonAtomic(filePath, record);

  if (outcome.enteredHourlyMode) {
    addNotification({
      type: "HOURLY_MODE",
      date: cleanDate,
      periodId,
      message: `الفترة ${periodId} (${cleanDate}) دخلت وضع المتابعة كل ساعة بعد 4 محاولات فاشلة`,
    });
  }
  if (outcome.recovered) {
    addNotification({
      type: "RECOVERED",
      date: cleanDate,
      periodId,
      message: `تم استعادة ونجاح مزامنة الفترة ${periodId} (${cleanDate})`,
    });
  }

  return { record, outcome };
}

/**
 * حفظ نتيجة فحص يوم واحد (للتوافق الخلفي مع المسار القديم عند الطلب المباشر بدون فترات).
 */
export function saveStep2DayResult(date, auditResult, { markNewUpdateIfChanged = false } = {}) {
  const filePath = getDayFilePath(date);
  const existing = readJsonSafe(filePath);
  const nowIso = new Date().toISOString();
  const hasUpstreamError = Boolean(auditResult?.meta?.etaUpstreamError);

  // Safety rule: NEVER overwrite a previously valid cached file when ETA is unreachable
  if (hasUpstreamError && existing && existing.data) {
    const preserved = {
      ...existing,
      lastAttemptAt: nowIso,
      lastAttemptStatus: "ETA_UNREACHABLE",
    };
    writeJsonAtomic(filePath, preserved);
    return { record: preserved, preservedPrevious: true, changed: false };
  }

  const unverifiedCount = Number(
    auditResult?.totals?.unverifiedLocalCount ?? auditResult?.meta?.unverifiedLocalCount ?? 0
  );
  const nextStatus = !hasUpstreamError && unverifiedCount === 0 ? "LOCKED" : "PARTIAL";

  // Monotonic guard: a partial/in-progress full-day save must never lower verified counts
  let dataToSave = auditResult;
  const pt = existing?.data?.totals;
  const nt = auditResult?.totals;
  if (pt && nt && unverifiedCount > 0) {
    const prevVerified = Number(pt.validCount || 0) + Number(pt.invalidCount || 0);
    const nextVerified = Number(nt.validCount || 0) + Number(nt.invalidCount || 0);
    if (nextVerified < prevVerified && Number(nt.localReceiptsCount || 0) <= Number(pt.localReceiptsCount || 0)) {
      dataToSave = {
        ...existing.data,
        meta: { ...(existing.data.meta || {}), partialRegressionBlockedAt: nowIso },
      };
    }
  }

  const changed =
    markNewUpdateIfChanged && existing && existing.data
      ? hasStep2DataChanged(existing.data, auditResult)
      : false;

  const hasNewUpdate = markNewUpdateIfChanged
    ? changed || Boolean(existing?.hasNewUpdate)
    : false;

  const hadV2 = existing && Number(existing.schemaVersion) >= 2 && Array.isArray(existing.periods);
  const record = {
    // ALWAYS keep the v2 shape (schemaVersion + P1..P4), never write a flat/legacy object
    schemaVersion: 2,
    periods: hadV2 ? existing.periods : createInitialPeriods(),
    date: String(date).trim().slice(0, 10),
    status: nextStatus,
    updatedAt: nowIso,
    lastAttemptAt: nowIso,
    lastSuccessAt: !hasUpstreamError ? nowIso : existing?.lastSuccessAt ?? null,
    lastAttemptStatus: hasUpstreamError ? "ETA_UNREACHABLE" : "OK",
    hasNewUpdate,
    data: dataToSave,
  };

  writeJsonAtomic(filePath, record);
  return { record, preservedPrevious: false, changed };
}

/**
 * دمج نتائج إعادة الفحص المستهدف (uuids) في ملف الكاش اليومي إن وُجد.
 */
export function mergeTargetedRecheckIntoCache(date, payload) {
  let filePath;
  try {
    filePath = getDayFilePath(date);
  } catch {
    return null;
  }

  const existing = readJsonSafe(filePath);
  if (!existing || !existing.data) return null;

  const nowIso = new Date().toISOString();
  const resolvedValid = Array.isArray(payload?.resolvedValid) ? payload.resolvedValid : [];
  const resolvedInvalid = Array.isArray(payload?.resolvedInvalid) ? payload.resolvedInvalid : [];
  const stillUnverified = Array.isArray(payload?.stillUnverified) ? payload.stillUnverified : [];
  const chunkUpstreamError = payload?.meta?.etaUpstreamError ?? null;

  if (resolvedValid.length === 0 && resolvedInvalid.length === 0) {
    if (chunkUpstreamError) {
      const preserved = {
        ...existing,
        lastAttemptAt: nowIso,
        lastAttemptStatus: "ETA_UNREACHABLE",
      };
      writeJsonAtomic(filePath, preserved);
      return preserved;
    }
    return existing;
  }

  const validByUuid = new Map(resolvedValid.map((v) => [String(v.uuid || "").toLowerCase(), v]));
  const invalidByUuid = new Map(resolvedInvalid.map((inv) => [String(inv.uuid || "").toLowerCase(), inv]));
  const stillByUuid = new Map(stillUnverified.map((s) => [String(s.uuid || "").toLowerCase(), s]));

  const prev = existing.data;
  const updatedBranches = (Array.isArray(prev.branches) ? prev.branches : [])
    .map((branch) => {
      const matchedValid = [];
      const matchedInvalid = [];
      const remainingUnverified = [];

      for (const unv of branch.unverifiedLocalReceipts || []) {
        const key = String(unv.uuid || "").toLowerCase();
        const vMatch = validByUuid.get(key);
        const invMatch = invalidByUuid.get(key);
        if (vMatch) {
          matchedValid.push(vMatch);
        } else if (invMatch) {
          matchedInvalid.push(invMatch);
        } else {
          remainingUnverified.push(stillByUuid.get(key) || unv);
        }
      }

      if (matchedValid.length === 0 && matchedInvalid.length === 0) {
        return {
          ...branch,
          unverifiedLocalReceipts: remainingUnverified,
          unverifiedLocalCount: remainingUnverified.length,
        };
      }

      const existingInvUuids = new Set(
        (branch.invalidReceipts || []).map((r) => String(r.uuid || "").toLowerCase())
      );
      const newInvalidReceipts = [
        ...(branch.invalidReceipts || []),
        ...matchedInvalid.filter((r) => !existingInvUuids.has(String(r.uuid || "").toLowerCase())),
      ];

      const addedValidTotal = matchedValid.reduce((sum, v) => sum + Number(v.totalAmount || 0), 0);
      const newValidReceiptNumbers = new Set(matchedValid.map((v) => v.receiptNumber));
      const newInvalidReceiptNumbers = new Set(matchedInvalid.map((v) => v.receiptNumber));

      const updatedLocalErrReceipts = (branch.localErrReceipts || []).map((le) => {
        if (newInvalidReceiptNumbers.has(le.receiptNumber)) {
          return { ...le, statusOnEta: "ALSO_INVALID_ON_ETA_PORTAL" };
        }
        if (newValidReceiptNumbers.has(le.receiptNumber)) {
          return { ...le, statusOnEta: "RESOLVED_ON_ETA_VALID" };
        }
        return le;
      });

      const errorCounter = new Map();
      for (const inv of newInvalidReceipts) {
        const codes = new Set((inv.errors || []).map((e) => e.code).filter(Boolean));
        for (const c of codes) {
          const k = `ETA::${c}`;
          const prevEntry = errorCounter.get(k);
          errorCounter.set(k, { code: c, source: "ETA", count: (prevEntry?.count || 0) + 1 });
        }
      }
      for (const le of updatedLocalErrReceipts) {
        const codes = Array.isArray(le.errorCodes) && le.errorCodes.length > 0 ? le.errorCodes : ["NO_DETAILS"];
        for (const c of codes) {
          const k = `LOCAL_ERR::${c}`;
          const prevEntry = errorCounter.get(k);
          errorCounter.set(k, { code: c, source: "LOCAL_ERR", count: (prevEntry?.count || 0) + 1 });
        }
      }
      const topErrorCodes = Array.from(errorCounter.values()).sort(
        (a, b) =>
          (a.source === "ETA" ? 0 : 1) - (b.source === "ETA" ? 0 : 1) ||
          b.count - a.count ||
          a.code.localeCompare(b.code)
      );

      return {
        ...branch,
        validCount: Number(branch.validCount || 0) + matchedValid.length,
        validTotal: round2(Number(branch.validTotal || 0) + addedValidTotal),
        invalidCount: newInvalidReceipts.length,
        invalidTotal: round2(
          newInvalidReceipts.reduce((sum, inv) => sum + Number(inv.totalAmount || 0), 0)
        ),
        invalidReceipts: newInvalidReceipts,
        unverifiedLocalCount: remainingUnverified.length,
        unverifiedLocalReceipts: remainingUnverified,
        localErrReceipts: updatedLocalErrReceipts,
        localErrResolvedCount: updatedLocalErrReceipts.filter(
          (le) => le.statusOnEta === "RESOLVED_ON_ETA_VALID"
        ).length,
        localErrUnresolvedCount: updatedLocalErrReceipts.filter(
          (le) => le.statusOnEta === "STILL_UNRESOLVED_SYNC_ERR"
        ).length,
        topErrorCodes,
      };
    })
    .sort((a, b) => {
      if ((b.invalidCount > 0) !== (a.invalidCount > 0)) return b.invalidCount - a.invalidCount;
      if ((b.unverifiedLocalCount > 0) !== (a.unverifiedLocalCount > 0)) {
        return b.unverifiedLocalCount - a.unverifiedLocalCount;
      }
      if (b.localErrUnresolvedCount !== a.localErrUnresolvedCount) {
        return b.localErrUnresolvedCount - a.localErrUnresolvedCount;
      }
      if (b.localErrCount !== a.localErrCount) return b.localErrCount - a.localErrCount;
      return a.branchCode - b.branchCode;
    });

  const nextTotals = {
    validCount: updatedBranches.reduce((s, b) => s + Number(b.validCount || 0), 0),
    validTotal: round2(updatedBranches.reduce((s, b) => s + Number(b.validTotal || 0), 0)),
    localReceiptsCount: Number(prev.totals?.localReceiptsCount || 0),
    invalidCount: updatedBranches.reduce((s, b) => s + Number(b.invalidCount || 0), 0),
    invalidTotal: round2(updatedBranches.reduce((s, b) => s + Number(b.invalidTotal || 0), 0)),
    unverifiedLocalCount: updatedBranches.reduce((s, b) => s + Number(b.unverifiedLocalCount || 0), 0),
    localErrCount: updatedBranches.reduce((s, b) => s + Number(b.localErrCount || 0), 0),
    localErrResolvedCount: updatedBranches.reduce(
      (s, b) => s + Number(b.localErrResolvedCount || 0),
      0
    ),
    localErrUnresolvedCount: updatedBranches.reduce(
      (s, b) => s + Number(b.localErrUnresolvedCount || 0),
      0
    ),
  };

  const nextUpstreamError =
    chunkUpstreamError !== null
      ? chunkUpstreamError
      : nextTotals.unverifiedLocalCount === 0
        ? null
        : prev.meta?.etaUpstreamError ?? null;

  const mergedData = {
    ...prev,
    totals: nextTotals,
    branches: updatedBranches,
    meta: {
      ...(prev.meta || {}),
      backfilledCount:
        Number(prev.meta?.backfilledCount || 0) + resolvedValid.length + resolvedInvalid.length,
      unverifiedLocalCount: nextTotals.unverifiedLocalCount,
      etaUpstreamError: nextUpstreamError,
    },
  };

  const nextStatus =
    !nextUpstreamError && nextTotals.unverifiedLocalCount === 0 ? "LOCKED" : "PARTIAL";

  const updatedRecord = {
    ...existing,
    schemaVersion: 2,
    periods:
      Number(existing.schemaVersion) >= 2 && Array.isArray(existing.periods)
        ? existing.periods
        : createInitialPeriods(),
    status: nextStatus,
    updatedAt: nowIso,
    lastAttemptAt: nowIso,
    lastSuccessAt: !chunkUpstreamError ? nowIso : existing.lastSuccessAt ?? null,
    lastAttemptStatus: chunkUpstreamError ? "ETA_UNREACHABLE" : "OK",
    data: mergedData,
  };

  writeJsonAtomic(filePath, updatedRecord);
  return updatedRecord;
}
