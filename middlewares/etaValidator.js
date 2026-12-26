/**
 * دور الملف: التحقق من صحة مدخلات طلبات ETA Guardian (معرف الإيصال id، صيغة التواريخ from/to، ومعاملات الترقيم والفلترة).
 * المدخلات: كائن طلب Express (req.query / req.body).
 * المخرجات: تمرير الطلب الصالح أو إرجاع استجابة 400 واضحة لمنع الاستعلامات غير الصالحة.
 */

const ISO_DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

function isValidIsoDate(val) {
  if (typeof val !== "string" || !ISO_DATE_REGEX.test(val.trim())) {
    return false;
  }
  const [y, m, d] = val.trim().split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    !Number.isNaN(dt.getTime()) &&
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

export function validateEtaReceiptId(req, res, next) {
  const rawId = req.body?.id;
  const idStr = rawId !== undefined && rawId !== null ? String(rawId).trim() : "";

  if (!idStr || !/^\d+$/.test(idStr)) {
    return res.status(400).json({ error: "معرف الصف (id) غير صالح." });
  }

  req.etaReceiptId = idStr;
  return next();
}

export function validateEtaErrorsQuery(req, res, next) {
  const { from, to, type, branch, pageNo, pageSize } = req.query;

  if (from && !isValidIsoDate(String(from))) {
    return res.status(400).json({ error: "صيغة تاريخ البداية (from) غير صالحة. المتوقع YYYY-MM-DD." });
  }
  if (to && !isValidIsoDate(String(to))) {
    return res.status(400).json({ error: "صيغة تاريخ النهاية (to) غير صالحة. المتوقع YYYY-MM-DD." });
  }
  if (from && to && String(from).trim() > String(to).trim()) {
    return res.status(400).json({ error: "تاريخ البداية يجب أن يكون قبل أو يساوي تاريخ النهاية." });
  }
  if (branch && !/^\d+$/.test(String(branch).trim())) {
    return res.status(400).json({ error: "كود الفرع (branch) يجب أن يكون رقماً صحيحاً." });
  }
  if (type) {
    const upperType = String(type).trim().toUpperCase();
    if (!["SC", "SR", "SN", "ALL"].includes(upperType)) {
      return res.status(400).json({ error: "نوع الإيصال (type) غير صالح." });
    }
  }
  if (pageNo !== undefined && (!/^\d+$/.test(String(pageNo)) || Number(pageNo) < 1)) {
    return res.status(400).json({ error: "رقم الصفحة (pageNo) غير صالح." });
  }
  if (
    pageSize !== undefined &&
    (!/^\d+$/.test(String(pageSize)) || Number(pageSize) < 1 || Number(pageSize) > 200)
  ) {
    return res.status(400).json({ error: "حجم الصفحة (pageSize) يجب أن يكون بين 1 و 200." });
  }

  return next();
}

export function validateEtaReceiptsQuery(req, res, next) {
  const { from, to, pageNo, pageSize } = req.query;

  if (from && !isValidIsoDate(String(from))) {
    return res.status(400).json({ error: "صيغة تاريخ البداية (from) غير صالحة. المتوقع YYYY-MM-DD." });
  }
  if (to && !isValidIsoDate(String(to))) {
    return res.status(400).json({ error: "صيغة تاريخ النهاية (to) غير صالحة. المتوقع YYYY-MM-DD." });
  }
  if (from && to && String(from).trim() > String(to).trim()) {
    return res.status(400).json({ error: "تاريخ البداية يجب أن يكون قبل أو يساوي تاريخ النهاية." });
  }
  if (pageNo !== undefined && (!/^\d+$/.test(String(pageNo)) || Number(pageNo) < 1)) {
    return res.status(400).json({ error: "رقم الصفحة (pageNo) غير صالح." });
  }
  if (
    pageSize !== undefined &&
    (!/^\d+$/.test(String(pageSize)) || Number(pageSize) < 1 || Number(pageSize) > 200)
  ) {
    return res.status(400).json({ error: "حجم الصفحة (pageSize) يجب أن يكون بين 1 و 200." });
  }

  return next();
}

export function validateEtaReceiptLookupQuery(req, res, next) {
  const raw = req.query?.receiptNumber;
  const receiptNumber = raw !== undefined && raw !== null ? String(raw).trim() : "";

  if (!receiptNumber || receiptNumber.length > 120) {
    return res.status(400).json({ error: "رقم الإيصال (receiptNumber) مطلوب ويجب أن يكون صالحاً." });
  }

  req.etaReceiptNumber = receiptNumber;
  return next();
}

export function validateEtaBranchReconciliationQuery(req, res, next) {
  const rawDate = req.query?.date;
  const rawFrom = req.query?.fromDate;
  const rawTo = req.query?.toDate;
  const rawBranch = req.query?.branchCode;

  if (rawDate !== undefined && String(rawDate).trim() !== "" && !isValidIsoDate(String(rawDate))) {
    return res.status(400).json({ error: "صيغة التاريخ (date) غير صالحة. المتوقع YYYY-MM-DD." });
  }
  if (rawFrom !== undefined && String(rawFrom).trim() !== "" && !isValidIsoDate(String(rawFrom))) {
    return res.status(400).json({ error: "صيغة تاريخ البداية (fromDate) غير صالحة. المتوقع YYYY-MM-DD." });
  }
  if (rawTo !== undefined && String(rawTo).trim() !== "" && !isValidIsoDate(String(rawTo))) {
    return res.status(400).json({ error: "صيغة تاريخ النهاية (toDate) غير صالحة. المتوقع YYYY-MM-DD." });
  }
  if (rawFrom && rawTo && String(rawFrom).trim() > String(rawTo).trim()) {
    return res.status(400).json({ error: "تاريخ البداية يجب أن يكون قبل أو يساوي تاريخ النهاية." });
  }
  if (
    rawBranch !== undefined &&
    String(rawBranch).trim() !== "" &&
    String(rawBranch).trim().toLowerCase() !== "all" &&
    !/^\d+$/.test(String(rawBranch).trim())
  ) {
    return res.status(400).json({ error: "كود الفرع (branchCode) غير صالح." });
  }
  return next();
}

export function validateEtaAllReceiptsQuery(req, res, next) {
  const { status, date, page, pageSize } = req.query;

  if (status !== undefined && String(status).trim() !== "") {
    const normalized = String(status).trim().toLowerCase();
    if (!["all", "valid", "invalid"].includes(normalized)) {
      return res.status(400).json({ error: "قيمة الحالة (status) يجب أن تكون all أو Valid أو Invalid." });
    }
  }
  if (date !== undefined && String(date).trim() !== "" && !isValidIsoDate(String(date))) {
    return res.status(400).json({ error: "صيغة التاريخ (date) غير صالحة. المتوقع YYYY-MM-DD." });
  }
  if (page !== undefined && (!/^\d+$/.test(String(page)) || Number(page) < 1)) {
    return res.status(400).json({ error: "رقم الصفحة (page) غير صالح." });
  }
  if (
    pageSize !== undefined &&
    (!/^\d+$/.test(String(pageSize)) || Number(pageSize) < 1 || Number(pageSize) > 100)
  ) {
    return res.status(400).json({ error: "حجم الصفحة (pageSize) يجب أن يكون بين 1 و 100." });
  }

  return next();
}
