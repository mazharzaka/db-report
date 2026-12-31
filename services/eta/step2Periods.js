/**
 * دور الملف: تعريف فترات اليوم الأربعة (P1..P4) بتوقيت القاهرة، تحويلها إلى UTC مع مراعاة التوقيت الصيفي (DST)،
 * وإدارة آلة الحالات (State Machine) وقواعد إعادة المحاولة والقفل للخطوة 2.
 */

export const STEP2_PERIOD_DEFS = Object.freeze([
  { id: "P1", fromHour: 0, toHour: 9, label: "00:00–09:00" },
  { id: "P2", fromHour: 9, toHour: 13, label: "09:00–13:00" },
  { id: "P3", fromHour: 13, toHour: 17, label: "13:00–17:00" },
  { id: "P4", fromHour: 17, toHour: 24, label: "17:00–24:00" },
]);

function readPositiveIntEnv(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === null || String(raw).trim() === "") return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback;
}

export function getStep2Config() {
  return {
    tickMs: readPositiveIntEnv("STEP2_TICK_MS", 300_000),
    retryFastMin: readPositiveIntEnv("STEP2_RETRY_FAST_MIN", 15),
    fastAttempts: readPositiveIntEnv("STEP2_FAST_ATTEMPTS", 4),
    retrySlowMin: readPositiveIntEnv("STEP2_RETRY_SLOW_MIN", 60),
    graceMin: readPositiveIntEnv("STEP2_GRACE_MIN", 60),
    backfillDays: readPositiveIntEnv("STEP2_BACKFILL_DAYS", 4),
    lockTtlMin: readPositiveIntEnv("STEP2_LOCK_TTL_MIN", 10),
    lateNightThreshold: readPositiveIntEnv("STEP2_LATE_NIGHT_THRESHOLD", 5),
  };
}

const CAIRO_PARTS_FMT = new Intl.DateTimeFormat("en-US", {
  timeZone: "Africa/Cairo",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

function extractCairoParts(utcMs) {
  const parts = CAIRO_PARTS_FMT.formatToParts(new Date(utcMs));
  const map = {};
  for (const p of parts) {
    if (p.type !== "literal") map[p.type] = Number(p.value);
  }
  return {
    year: map.year,
    month: map.month,
    day: map.day,
    hour: map.hour === 24 ? 0 : map.hour,
    minute: map.minute,
    second: map.second,
  };
}

export function getCairoNowParts(nowMs = Date.now()) {
  const p = extractCairoParts(nowMs);
  const ymd = `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
  return { ...p, ymd };
}

export function getRecentCairoDates(days = 4, nowMs = Date.now()) {
  const { ymd } = getCairoNowParts(nowMs);
  const [y, m, d] = ymd.split("-").map(Number);
  const out = [];
  for (let i = 0; i < days; i++) {
    const dt = new Date(Date.UTC(y, m - 1, d - i));
    out.push(
      `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, "0")}-${String(
        dt.getUTCDate()
      ).padStart(2, "0")}`
    );
  }
  return out;
}

/**
 * تحويل تاريخ ووقت محلي بتوقيت القاهرة إلى Timestamp UTC بدقة مع مراعاة التوقيت الصيفي (DST).
 */
export function cairoLocalToUtcMs(ymd, hour, minute = 0, second = 0) {
  const [y, m, d] = String(ymd).trim().slice(0, 10).split("-").map(Number);
  const targetWallUtc = Date.UTC(y, m - 1, d, hour, minute, second);
  // First guess: Egypt standard time (UTC+2)
  let guess = targetWallUtc - 2 * 3600 * 1000;
  for (let i = 0; i < 2; i++) {
    const got = extractCairoParts(guess);
    const gotWallUtc = Date.UTC(got.year, got.month - 1, got.day, got.hour, got.minute, got.second);
    const diff = targetWallUtc - gotWallUtc;
    if (diff === 0) break;
    guess += diff;
  }
  return guess;
}

export function getPeriodDef(periodId) {
  return STEP2_PERIOD_DEFS.find((p) => p.id === periodId) || null;
}

export function getPeriodUtcBounds(ymd, periodId) {
  const def = getPeriodDef(periodId);
  if (!def) throw new Error(`Invalid periodId: ${periodId}`);
  const fromUtcMs = cairoLocalToUtcMs(ymd, def.fromHour, 0, 0);
  const toUtcMs = cairoLocalToUtcMs(ymd, def.toHour, 0, 0);
  const toInclusiveMs = toUtcMs - 1000;
  return {
    periodId: def.id,
    fromHour: def.fromHour,
    toHour: def.toHour,
    fromUtcMs,
    toUtcMs,
    dateTimeIssuedFrom: new Date(fromUtcMs).toISOString().replace(".000Z", "Z"),
    dateTimeIssuedTo: new Date(toInclusiveMs).toISOString().replace(".000Z", "Z"),
  };
}

export function getPeriodIdForTimeStr(invTimeStr) {
  const str = String(invTimeStr ?? "").trim();
  const match = str.match(/^(\d{1,2}):(\d{2})/);
  if (!match) return "P1";
  const hour = Number(match[1]);
  if (!Number.isFinite(hour) || hour < 0) return "P1";
  for (const def of STEP2_PERIOD_DEFS) {
    if (hour >= def.fromHour && hour < def.toHour) return def.id;
  }
  return "P4";
}

export function isLateNightTimeStr(invTimeStr) {
  const str = String(invTimeStr ?? "").trim();
  const match = str.match(/^(\d{1,2}):(\d{2})/);
  if (!match) return false;
  const hour = Number(match[1]);
  return Number.isFinite(hour) && hour >= 0 && hour < 4;
}

export function createInitialPeriods() {
  return STEP2_PERIOD_DEFS.map((def) => ({
    id: def.id,
    fromHour: def.fromHour,
    toHour: def.toHour,
    status: "PENDING",
    lastAttemptAt: null,
    lastSuccessAt: null,
    nextRetryAt: null,
    attemptCount: 0,
    lastError: null,
    posCount: 0,
    verifiedCount: 0,
    transientCount: 0,
    terminalCount: 0,
    lockedAt: null,
  }));
}

/**
 * تصنيف سبب عدم التحقق: مؤقت (transient) مثل timeout أو -2، أم نهائي (terminal) مثل رفض ETA أو غير موجودة.
 */
export function isTransientUnverifiedReceipt(receipt) {
  if (!receipt) return false;
  const httpStatus = Number(receipt.receiptDetailsHttpStatus);
  const subStatus = Number(receipt.submissionDetailsHttpStatus);
  if (httpStatus === -2 || httpStatus === 0 || httpStatus === 429 || httpStatus >= 500) return true;
  if (subStatus === -2 || subStatus === 429 || subStatus >= 500) return true;
  if (Number.isNaN(httpStatus) && !receipt.receiptDetailsHttpStatus) return true;
  return false;
}

export function computePeriodOutcome({
  prevPeriod,
  ymd,
  nowMs = Date.now(),
  posCount = 0,
  verifiedCount = 0,
  transientCount = 0,
  terminalCount = 0,
  errorMessage = null,
  config = getStep2Config(),
}) {
  const base = prevPeriod || createInitialPeriods().find((p) => p.id === "P1");
  const bounds = getPeriodUtcBounds(ymd, base.id);
  const nowIso = new Date(nowMs).toISOString();
  const graceMs = config.graceMin * 60 * 1000;
  const fastRetryMs = config.retryFastMin * 60 * 1000;
  const slowRetryMs = config.retrySlowMin * 60 * 1000;

  if (nowMs < bounds.fromUtcMs) {
    return {
      period: { ...base, status: "PENDING" },
      enteredHourlyMode: false,
      recovered: false,
    };
  }

  const pastGrace = nowMs >= bounds.toUtcMs + graceMs;
  const hasTransientFailure = Boolean(errorMessage) || transientCount > 0;

  if (!hasTransientFailure) {
    const wasWaitingOrRetrying = base.status === "WAITING" || Number(base.attemptCount || 0) > 0;
    const nextStatus = pastGrace ? "LOCKED" : "PARTIAL";
    const nextPeriod = {
      ...base,
      status: nextStatus,
      lastAttemptAt: nowIso,
      lastSuccessAt: nowIso,
      nextRetryAt: nextStatus === "LOCKED" ? null : new Date(nowMs + slowRetryMs).toISOString(),
      attemptCount: 0,
      lastError: null,
      posCount: Number(posCount || 0),
      verifiedCount: Number(verifiedCount || 0),
      transientCount: 0,
      terminalCount: Number(terminalCount || 0),
      lockedAt: nextStatus === "LOCKED" ? base.lockedAt || nowIso : null,
    };
    return {
      period: nextPeriod,
      enteredHourlyMode: false,
      recovered: wasWaitingOrRetrying,
    };
  }

  const nextAttemptCount = Number(base.attemptCount || 0) + 1;
  const inFastMode = nextAttemptCount <= config.fastAttempts;
  const nextStatus = inFastMode ? "PARTIAL" : "WAITING";
  const nextRetryAt = new Date(nowMs + (inFastMode ? fastRetryMs : slowRetryMs)).toISOString();

  const nextPeriod = {
    ...base,
    status: nextStatus,
    lastAttemptAt: nowIso,
    nextRetryAt,
    attemptCount: nextAttemptCount,
    lastError: errorMessage || `إيصالات معلقة مؤقتاً (${transientCount})`,
    posCount: Number(posCount || 0),
    verifiedCount: Number(verifiedCount || 0),
    transientCount: Number(transientCount || 0),
    terminalCount: Number(terminalCount || 0),
    lockedAt: null,
  };

  return {
    period: nextPeriod,
    enteredHourlyMode: base.status !== "WAITING" && nextStatus === "WAITING",
    recovered: false,
  };
}

export function computeDaySummaryFromPeriods(periods) {
  const list = Array.isArray(periods) ? periods : [];
  const allLocked = list.length === 4 && list.every((p) => p.status === "LOCKED");
  let lastSuccessAt = null;
  let lastAttemptAt = null;
  for (const p of list) {
    if (p.lastSuccessAt && (!lastSuccessAt || p.lastSuccessAt > lastSuccessAt)) {
      lastSuccessAt = p.lastSuccessAt;
    }
    if (p.lastAttemptAt && (!lastAttemptAt || p.lastAttemptAt > lastAttemptAt)) {
      lastAttemptAt = p.lastAttemptAt;
    }
  }
  return {
    status: allLocked ? "LOCKED" : "PARTIAL",
    lastSuccessAt,
    lastAttemptAt,
  };
}

export function getPeriodStatusLabelAr(period) {
  if (!period) return "";
  if (period.status === "WAITING") return "في انتظار استجابة ETA / تحتاج متابعة";
  if (period.status === "PARTIAL" && Number(period.attemptCount || 0) > 0) {
    return "جاري إعادة المحاولة تلقائياً";
  }
  if (period.status === "LOCKED") return "مكتمل ومقفل";
  if (period.status === "PENDING") return "لم تبدأ بعد";
  return "قيد التشغيل";
}
