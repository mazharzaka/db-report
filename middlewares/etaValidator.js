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
