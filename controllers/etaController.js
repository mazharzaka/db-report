/**
 * دور الملف: متحكم مسارات ETA Guardian يربط طلبات HTTP بطبقة الخدمات (services/eta/etaService.js).
 * المدخلات: طلبات Express المحققة عبر middlewares/etaValidator.js.
 * المخرجات: استجابات JSON منظمة أو تمرير الأخطاء إلى errorHandler المركزي.
 */

import {
  getEtaErrors,
  dryRunFixReceipt,
  resubmitSingleReceipt,
  searchLiveReceipts,
} from "../services/eta/etaService.js";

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
