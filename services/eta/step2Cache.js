/**
 * دور الملف: تخزين مؤقت (Cache) يومي لنتائج فحص البورتال (الخطوة 2) في ملفات JSON ذرية (Atomic) للقراءة فقط.
 * المدخلات: تاريخ اليوم (YYYY-MM-DD) ونتائج فحص Step 2 أو نتائج إعادة الفحص المستهدف (UUIDs).
 * المخرجات: ملفات cache/step2/step2-YYYY-MM-DD.json وملف sync-meta.json لحالة المزامنة الساعية.
 */

import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const CACHE_DIR = path.resolve(__dirname, "../../cache/step2");
const SYNC_META_PATH = path.join(CACHE_DIR, "sync-meta.json");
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

function writeJsonAtomic(filePath, payload) {
  ensureCacheDir();
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2), "utf8");
  fs.renameSync(tmpPath, filePath);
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

export function readSyncMeta() {
  const existing = readJsonSafe(SYNC_META_PATH);
  return {
    lastSyncRunAt: existing?.lastSyncRunAt ?? null,
    syncStatus: existing?.syncStatus ?? "IDLE",
    isRunning: Boolean(existing?.isRunning),
    lastError: existing?.lastError ?? null,
  };
}

export function writeSyncMeta(patch = {}) {
  const current = readSyncMeta();
  const next = {
    lastSyncRunAt: patch.lastSyncRunAt !== undefined ? patch.lastSyncRunAt : current.lastSyncRunAt,
    syncStatus: patch.syncStatus !== undefined ? patch.syncStatus : current.syncStatus,
    isRunning: patch.isRunning !== undefined ? Boolean(patch.isRunning) : current.isRunning,
    lastError: patch.lastError !== undefined ? patch.lastError : current.lastError,
  };
  writeJsonAtomic(SYNC_META_PATH, next);
  return next;
}

export function readStep2DayCache(date) {
  try {
    const filePath = getDayFilePath(date);
    const parsed = readJsonSafe(filePath);
    if (!parsed || !parsed.data) return null;
    return parsed;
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

/**
 * حفظ نتيجة فحص يوم واحد مع تطبيق قاعدة الأمان:
 * إذا فشل الاتصال ببوابة الضرائب (etaUpstreamError)، لا يتم مسح أو استبدال أي كاش صالح سابق.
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

  const changed =
    markNewUpdateIfChanged && existing && existing.data
      ? hasStep2DataChanged(existing.data, auditResult)
      : false;

  const hasNewUpdate = markNewUpdateIfChanged
    ? changed || Boolean(existing?.hasNewUpdate)
    : false;

  const record = {
    date: String(date).trim().slice(0, 10),
    status: nextStatus,
    updatedAt: nowIso,
    lastAttemptAt: nowIso,
    lastAttemptStatus: hasUpstreamError ? "ETA_UNREACHABLE" : "OK",
    hasNewUpdate,
    data: auditResult,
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
    status: nextStatus,
    updatedAt: nowIso,
    lastAttemptAt: nowIso,
    lastAttemptStatus: chunkUpstreamError ? "ETA_UNREACHABLE" : "OK",
    data: mergedData,
  };

  writeJsonAtomic(filePath, updatedRecord);
  return updatedRecord;
}
