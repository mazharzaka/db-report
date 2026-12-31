/**
 * دور الملف: متحكم مسارات ETA Guardian يربط طلبات HTTP بطبقة الخدمات (services/eta/etaService.js).
 * المدخلات: طلبات Express المحققة عبر middlewares/etaValidator.js.
 * المخرجات: استجابات JSON منظمة أو تمرير الأخطاء إلى errorHandler المركزي.
 */

import {
  getEtaErrors,
  getResubmittedList,
  lookupReceiptByNumber,
  getEtaBranchFilters,
  getBranchReconciliation,
  checkBeforeRetry,
  safeRetryMissingReceipts,
  getStep2PortalAudit,
  fetchStep2Period,
  getAllEtaReceipts,
  exportInvalidReceiptsExcel,
  dryRunFixReceipt,
  resubmitSingleReceipt,
  searchLiveReceipts,
} from "../services/eta/etaService.js";
import {
  readStep2DayCache,
  readSyncMeta,
  writeSyncMeta,
  checkManualRefreshCooldown,
  resetPeriodAttempts,
  acquireStep2Lock,
  releaseStep2Lock,
  readNotifications,
  markNotificationsRead,
} from "../services/eta/step2Cache.js";
import {
  STEP2_PERIOD_DEFS,
  getStep2Config,
  getCairoNowParts,
  getPeriodUtcBounds,
} from "../services/eta/step2Periods.js";

export async function handleGetEtaErrors(req, res, next) {
  try {
    const from = req.query.from ? String(req.query.from).trim() : null;
    const to = req.query.to ? String(req.query.to).trim() : null;
    const typeRaw = req.query.type ? String(req.query.type).trim().toUpperCase() : null;
    const branchRaw = req.query.branch ? String(req.query.branch).trim() : null;
    const pageNo = req.query.pageNo ? Number(req.query.pageNo) : 1;
    const pageSize = req.query.pageSize ? Number(req.query.pageSize) : 50;

    const result = await getEtaErrors({
      from,
      to,
      type: typeRaw === "ALL" ? null : typeRaw,
      branch: branchRaw,
      pageNo,
      pageSize,
    });

    return res.status(200).json(result);
  } catch (err) {
    return next(err);
  }
}

export async function handleDryRunFix(req, res, next) {
  try {
    const idStr = req.etaReceiptId || String(req.body?.id ?? "").trim();
    const result = await dryRunFixReceipt(idStr);
    return res.status(200).json(result);
  } catch (err) {
    return next(err);
  }
}

export async function handleResubmitReceipt(req, res, next) {
  try {
    const idStr = req.etaReceiptId || String(req.body?.id ?? "").trim();
    const { statusCode, body } = await resubmitSingleReceipt(idStr);
    return res.status(statusCode).json(body);
  } catch (err) {
    return next(err);
  }
}

export async function handleGetResubmitted(_req, res, next) {
  try {
    const receipts = await getResubmittedList();
    return res.status(200).json({ receipts });
  } catch (err) {
    return next(err);
  }
}

export async function handleReceiptLookup(req, res, next) {
  try {
    const receiptNumber =
      req.etaReceiptNumber || String(req.query?.receiptNumber ?? "").trim();
    const result = await lookupReceiptByNumber(receiptNumber);
    return res.status(200).json(result);
  } catch (err) {
    return next(err);
  }
}

export async function handleGetEtaFilters(_req, res, next) {
  try {
    const result = await getEtaBranchFilters();
    return res.status(200).json(result);
  } catch (err) {
    return next(err);
  }
}

export async function handleBranchReconciliation(req, res, next) {
  try {
    const date = req.query?.date ? String(req.query.date).trim() : undefined;
    const fromDate = req.query?.fromDate ? String(req.query.fromDate).trim() : undefined;
    const toDate = req.query?.toDate ? String(req.query.toDate).trim() : undefined;
    const branchCode = req.query?.branchCode ? String(req.query.branchCode).trim() : undefined;
    const result = await getBranchReconciliation({ date, fromDate, toDate, branchCode });
    return res.status(200).json(result);
  } catch (err) {
    return next(err);
  }
}

export async function handleCheckBeforeRetry(req, res, next) {
  try {
    const { branchCode, fromDate, toDate } = req.body || {};
    const result = await checkBeforeRetry({ branchCode, fromDate, toDate });
    return res.status(200).json(result);
  } catch (err) {
    return next(err);
  }
}

export async function handleSafeRetry(req, res, next) {
  try {
    const { branchCode, fromDate, toDate, docNos, dryRun } = req.body || {};
    const result = await safeRetryMissingReceipts({
      branchCode,
      fromDate,
      toDate,
      docNos,
      dryRun: dryRun !== false,
    });
    return res.status(200).json(result);
  } catch (err) {
    return next(err);
  }
}

export async function handleStep2PortalAudit(req, res) {
  const reqStartMs = Date.now();
  const date = req.query?.date ? String(req.query.date).trim() : null;
  const branchCode = req.query?.branchCode ? String(req.query.branchCode).trim() : null;
  const uuids = req.query?.uuids ? String(req.query.uuids).trim() : null;
  const force =
    req.query?.force === "1" || String(req.query?.force ?? "").trim().toLowerCase() === "true";
  const ack =
    req.query?.ack === "1" || String(req.query?.ack ?? "").trim().toLowerCase() === "true";
  try {
    const result = await getStep2PortalAudit({ date, branchCode, uuids, force, ack });
    const durationMs = Date.now() - reqStartMs;
    const upErr = result?.meta?.etaUpstreamError;
    const cacheHit = result?.meta?.cache?.hit ?? false;
    console.info(
      `[step2-audit] date=${date || "default"} cacheHit=${cacheHit} force=${force} ack=${ack} uuids=${uuids ? uuids.split(",").filter(Boolean).length : 0} durationMs=${durationMs} etaUpstreamError=${upErr ? `${upErr.endpoint}:${upErr.status}` : "none"}`
    );
    return res.status(200).json(result);
  } catch (err) {
    console.error(
      `[step2-audit] FAILED date=${date || "default"} durationMs=${Date.now() - reqStartMs}`,
      err?.message || err
    );
    const statusCode =
      Number(err?.statusCode) >= 400 && Number(err?.statusCode) < 600
        ? Number(err.statusCode)
        : 500;
    return res.status(statusCode).json({
      error: "STEP2_AUDIT_FAILED",
      message: err instanceof Error ? err.message : "تعذر تنفيذ فحص البورتال (الخطوة 2).",
    });
  }
}

export async function handleGetAllEtaReceipts(req, res, next) {
  try {
    const rawStatus = req.query?.status ? String(req.query.status).trim().toLowerCase() : "all";
    const status =
      rawStatus === "valid" ? "Valid" : rawStatus === "invalid" ? "Invalid" : "all";
    const date = req.query?.date ? String(req.query.date).trim() : null;
    const page = req.query?.page ? Number(req.query.page) : 1;
    const pageSize = req.query?.pageSize ? Number(req.query.pageSize) : 100;
    const includeLocalErr =
      String(req.query?.includeLocalErr ?? "").trim().toLowerCase() === "true";

    const result = await getAllEtaReceipts({
      status,
      date,
      page,
      pageSize,
      includeLocalErr,
    });
    return res.status(200).json(result);
  } catch (err) {
    return next(err);
  }
}

export async function handleExportInvalidExcel(req, res, next) {
  try {
    const date = req.query?.date ? String(req.query.date).trim() : undefined;
    const includeLocalErr =
      String(req.query?.includeLocalErr ?? "").trim().toLowerCase() === "true";
    const { workbook, filename } = await exportInvalidReceiptsExcel(date, includeLocalErr);
    res.setHeader(
      "Content-Type",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    );
    res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
    await workbook.xlsx.write(res);
    return res.end();
  } catch (err) {
    return next(err);
  }
}

export async function handleGetEtaReceipts(req, res, next) {
  try {
    const from = req.query.from ? String(req.query.from).trim() : undefined;
    const to = req.query.to ? String(req.query.to).trim() : undefined;
    const posSerial = req.query.pos ? String(req.query.pos).trim() : undefined;
    const typeRaw = req.query.type ? String(req.query.type).trim().toUpperCase() : "all";
    const statusRaw = req.query.status ? String(req.query.status).trim().toLowerCase() : "all";
    const pageNo = req.query.pageNo ? Number(req.query.pageNo) : 1;
    const pageSize = req.query.pageSize ? Number(req.query.pageSize) : 100;

    const typeName = ["SC", "SR", "SN"].includes(typeRaw) ? typeRaw : "all";
    const status =
      statusRaw === "valid" ? "Valid" : statusRaw === "invalid" ? "Invalid" : "all";

    const data = await searchLiveReceipts({
      from,
      to,
      pageNo,
      pageSize,
      typeName,
      status,
      posSerial,
    });

    return res.status(200).json(data);
  } catch (err) {
    return next(err);
  }
}

export async function handleStep2PeriodStatus(req, res) {
  const date = req.query?.date
    ? String(req.query.date).trim().slice(0, 10)
    : getCairoNowParts().ymd;
  const cached = readStep2DayCache(date);
  const syncMeta = readSyncMeta();

  if (!cached) {
    return res.status(200).json({
      date,
      exists: false,
      isLegacy: false,
      status: "PENDING",
      lastSuccessAt: null,
      lastAttemptAt: null,
      periods: null,
      syncMeta,
    });
  }

  return res.status(200).json({
    date: cached.date || date,
    exists: true,
    schemaVersion: cached.schemaVersion || 1,
    isLegacy: Boolean(cached.isLegacy),
    status: cached.status || "PARTIAL",
    lastSuccessAt: cached.lastSuccessAt ?? null,
    lastAttemptAt: cached.lastAttemptAt ?? null,
    lastAttemptStatus: cached.lastAttemptStatus ?? null,
    periods: Array.isArray(cached.periods) ? cached.periods : null,
    syncMeta,
  });
}

export async function handleStep2ManualRefresh(req, res) {
  const cooldown = checkManualRefreshCooldown(60_000);
  if (!cooldown.allowed) {
    res.setHeader("Retry-After", String(cooldown.retryAfterSec));
    return res.status(429).json({
      error: "REFRESH_COOLDOWN",
      retryAfterSec: cooldown.retryAfterSec,
      message: `يرجى الانتظار ${cooldown.retryAfterSec} ثانية قبل إعادة التحديث اليدوي.`,
    });
  }

  const date = req.body?.date
    ? String(req.body.date).trim().slice(0, 10)
    : getCairoNowParts().ymd;
  const periodId = req.body?.periodId ? String(req.body.periodId).trim().toUpperCase() : null;

  const cfg = getStep2Config();
  const lock = acquireStep2Lock(cfg.lockTtlMin);
  if (!lock.acquired) {
    return res.status(409).json({
      error: "SYNC_IN_PROGRESS",
      message: "توجد عملية مزامنة جارية حالياً، يرجى المحاولة بعد قليل.",
    });
  }

  try {
    writeSyncMeta({ lastManualRefreshAt: new Date().toISOString(), isRunning: true });
    const nowMs = Date.now();
    const targetPeriods = periodId
      ? STEP2_PERIOD_DEFS.filter((p) => p.id === periodId)
      : STEP2_PERIOD_DEFS;

    if (targetPeriods.length === 0) {
      return res.status(400).json({ error: "INVALID_PERIOD", message: "الفترة المطلوبة غير صالحة." });
    }

    const results = [];
    for (const def of targetPeriods) {
      const bounds = getPeriodUtcBounds(date, def.id);
      if (nowMs < bounds.fromUtcMs) continue;
      resetPeriodAttempts(date, def.id);
      const r = await fetchStep2Period(date, def.id, { nowMs });
      results.push({ periodId: def.id, skipped: Boolean(r.skipped), empty: Boolean(r.empty) });
    }

    const updated = readStep2DayCache(date);
    return res.status(200).json({
      ok: true,
      date,
      refreshedPeriods: results,
      status: updated?.status || "PARTIAL",
      lastSuccessAt: updated?.lastSuccessAt ?? null,
      lastAttemptAt: updated?.lastAttemptAt ?? null,
      periods: Array.isArray(updated?.periods) ? updated.periods : null,
    });
  } catch (err) {
    return res.status(500).json({
      error: "STEP2_REFRESH_FAILED",
      message: err instanceof Error ? err.message : "تعذر تنفيذ التحديث اليدوي.",
    });
  } finally {
    releaseStep2Lock();
    writeSyncMeta({ isRunning: false });
  }
}

export async function handleGetStep2Notifications(_req, res) {
  const data = readNotifications();
  return res.status(200).json(data);
}

export async function handleMarkStep2NotificationsRead(req, res) {
  const ids = Array.isArray(req.body?.ids) ? req.body.ids : null;
  const data = markNotificationsRead(ids);
  return res.status(200).json(data);
}
