/**
 * دور الملف: طبقة الخدمات الرئيسية لمنظومة ETA Guardian (استعلام الأخطاء SARGable، معاينة الإصلاح، إعادة إرسال إيصال واحد، والبحث المباشر في ETA).
 * المدخلات: معاملات الفلترة والترقيم ومعرف الإيصال المفرد.
 * المخرجات: نتائج منظمة دون تعديل الجداول القديمة (WITH (NOLOCK)) ودون تسريب أي أسرار أو توكنات.
 */

import ExcelJS from "exceljs";
import { etaConfig } from "../../config/env.js";
import { getEtaPool, createEtaRequest, sql } from "../../db/etaPool.js";
import { getPool, createRequest } from "../../db/sqlPool.js";
import { normalizeDateRange, getTodayDateString } from "../../utils/dateUtils.js";
import { analyzeAndDryRunFix } from "./etaAutoFixer.js";
import { computeEtaReceiptUuid } from "./etaReceiptUuid.js";
import {
  getResubmittedIds,
  getResubmittedReceipts,
  getResubmittedByDocNo,
  recordResubmittedReceipt,
} from "./etaResubmitStore.js";

let tokenCache = null;

const LIVE_CACHE_TTL_MS = 60 * 1000;
const ETA_FETCH_TIMEOUT_MS = 30 * 1000;
const etaLiveCache = new Map();
const etaInFlight = new Map();

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseRetryAfterMs(headerVal) {
  if (!headerVal) return 0;
  const seconds = Number(headerVal);
  if (Number.isFinite(seconds) && seconds > 0) {
    return Math.min(30000, Math.round(seconds * 1000));
  }
  const dateMs = Date.parse(headerVal);
  if (!Number.isNaN(dateMs)) {
    return Math.min(30000, Math.max(0, dateMs - Date.now()));
  }
  return 0;
}

function isRetryableNetworkError(err) {
  const code = err?.cause?.code || err?.code || "";
  const msg = `${String(err?.message ?? "")} ${String(err?.cause?.message ?? "")}`;
  return (
    err?.name === "AbortError" ||
    code === "UND_ERR_CONNECT_TIMEOUT" ||
    code === "UND_ERR_SOCKET" ||
    code === "ECONNRESET" ||
    code === "ETIMEDOUT" ||
    msg.includes("UND_ERR_CONNECT_TIMEOUT") ||
    msg.includes("UND_ERR_SOCKET") ||
    msg.includes("other side closed") ||
    msg.includes("ECONNRESET") ||
    msg.includes("ETIMEDOUT")
  );
}

/**
 * استدعاء ETA API مع مهلة 30 ثانية وإعادة محاولة تلقائية (1s, 2s, 4s) عند 429 / 502-504 / انقطاع الشبكة.
 */
async function etaFetchWithRetry(url, options = {}, maxRetries = 3) {
  const backoffs = [1000, 2000, 4000];

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), ETA_FETCH_TIMEOUT_MS);

    try {
      const response = await fetch(url, {
        ...options,
        cache: "no-store",
        signal: controller.signal,
      });

      const isRetryableStatus =
        response.status === 429 ||
        response.status === 502 ||
        response.status === 503 ||
        response.status === 504;

      if (!isRetryableStatus || attempt === maxRetries) {
        return response;
      }

      const retryAfterMs =
        response.status === 429
          ? parseRetryAfterMs(response.headers.get("retry-after"))
          : 0;
      const waitMs = Math.max(backoffs[attempt] ?? 4000, retryAfterMs);
      await sleep(waitMs);
    } catch (err) {
      if (!isRetryableNetworkError(err) || attempt === maxRetries) {
        throw err;
      }
      await sleep(backoffs[attempt] ?? 4000);
    } finally {
      clearTimeout(timer);
    }
  }
}

async function withLiveCacheAndDedup(cacheKey, fn) {
  const cached = etaLiveCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.value;
  }
  if (etaInFlight.has(cacheKey)) {
    return etaInFlight.get(cacheKey);
  }

  const promise = (async () => {
    const value = await fn();
    etaLiveCache.set(cacheKey, {
      expiresAt: Date.now() + LIVE_CACHE_TTL_MS,
      value,
    });
    return value;
  })().finally(() => {
    etaInFlight.delete(cacheKey);
  });

  etaInFlight.set(cacheKey, promise);
  return promise;
}

function cleanField(val) {
  return String(val ?? "").replace(/[\r\n]+/g, "").trim();
}

function normalizeBranchPosSerial(branchCode, rawSerial) {
  const cleaned = cleanField(rawSerial);
  // Confirmed O vs 0 typo in dbo.PC_Pos for Branch 1024 (DP-TOYS)
  if (Number(branchCode) === 1024 && cleaned === "2UA1130XHO") {
    return "2UA1130XH0";
  }
  return cleaned;
}

function parseAmountsFromJson(rawJson) {
  if (typeof rawJson !== "string" || !rawJson.trim()) {
    return { total: null, vat: null, net: null };
  }
  try {
    const parsed = JSON.parse(rawJson);
    const rec = parsed.receipts?.[0];
    if (!rec) return { total: null, vat: null, net: null };
    const vat =
      rec.taxTotals?.reduce((sum, t) => sum + Number(t.amount ?? 0), 0) ?? null;
    return {
      total: rec.totalAmount !== undefined ? Number(rec.totalAmount) : null,
      vat,
      net: rec.netAmount !== undefined ? Number(rec.netAmount) : null,
    };
  } catch {
    return { total: null, vat: null, net: null };
  }
}

export async function getResubmittedList() {
  return getResubmittedReceipts();
}

export function parseReceiptNumber(receiptNumber) {
  const raw = String(receiptNumber ?? "").trim();
  const match = raw.match(/^(.+?)_(\d+)_(\d{4}-\d{2}-\d{2})_(\d+)$/);
  if (!match) {
    return {
      raw,
      prefix: null,
      branchCode: null,
      date: null,
      sequence: null,
    };
  }
  return {
    raw,
    prefix: match[1],
    branchCode: Number(match[2]),
    date: match[3],
    sequence: Number(match[4]),
  };
}

/**
 * البحث الشامل عن إيصال محدد بالرقم (Doc_no_ETA) عبر SQL المحلي (للقراءة فقط) وسجل الإرسال وواجهة الضرائب.
 */
export async function lookupReceiptByNumber(receiptNumber) {
  const target = String(receiptNumber ?? "").trim();
  const parsed = parseReceiptNumber(target);
  const pool = await getEtaPool();

  const [acceptedRes, errorRes, resubmittedRecord] = await Promise.all([
    createEtaRequest(pool)
      .input("receiptNumber", sql.NVarChar(120), target)
      .query(`
        SELECT TOP 1
          id,
          Doc_no AS docNo,
          Doc_no_ETA AS docNoEta,
          CONVERT(varchar(10), [Date], 23) AS [date],
          Branch_Code AS branchCode,
          documentType,
          Total AS total,
          Vat AS vat,
          Net AS net,
          uuid,
          details
        FROM dbo.receipts WITH (NOLOCK)
        WHERE Doc_no_ETA = @receiptNumber
        ORDER BY id DESC;
      `),
    createEtaRequest(pool)
      .input("receiptNumber", sql.NVarChar(120), target)
      .query(`
        SELECT TOP 1
          id,
          Doc_no_ETA AS docNoEta,
          CONVERT(varchar(10), [Date], 23) AS [date],
          Branch_Code AS branchCode,
          documentType,
          Total AS total,
          Vat AS vat,
          Net AS net,
          details,
          uuid,
          submissionId,
          COUNT(*) OVER () AS attempts
        FROM dbo.receipts_err WITH (NOLOCK)
        WHERE Doc_no_ETA = @receiptNumber
        ORDER BY id DESC;
      `),
    getResubmittedByDocNo(target),
  ]);

  const accRow = acceptedRes.recordset[0] || null;
  const errRow = errorRes.recordset[0] || null;

  const localAccepted = accRow
    ? {
        id: String(accRow.id ?? ""),
        docNo: String(accRow.docNo ?? ""),
        docNoEta: String(accRow.docNoEta ?? ""),
        date: String(accRow.date ?? ""),
        branchCode: accRow.branchCode !== null ? Number(accRow.branchCode) : null,
        documentType: String(accRow.documentType ?? ""),
        total: Number(accRow.total ?? 0),
        vat: Number(accRow.vat ?? 0),
        net: Number(accRow.net ?? 0),
        uuid: String(accRow.uuid ?? ""),
        details: String(accRow.details ?? "").trim(),
      }
    : null;

  const localError = errRow
    ? {
        id: String(errRow.id ?? ""),
        docNoEta: String(errRow.docNoEta ?? ""),
        date: String(errRow.date ?? ""),
        branchCode: errRow.branchCode !== null ? Number(errRow.branchCode) : null,
        documentType: String(errRow.documentType ?? ""),
        total: Number(errRow.total ?? 0),
        vat: Number(errRow.vat ?? 0),
        net: Number(errRow.net ?? 0),
        details: String(errRow.details ?? "").trim(),
        uuid: String(errRow.uuid ?? ""),
        submissionId: String(errRow.submissionId ?? ""),
        attempts: Number(errRow.attempts ?? 1),
      }
    : null;

  let etaLiveStatus = null;
  try {
    const token = await getCachedEtaAccessToken();
    const params = new URLSearchParams({
      FreeText: target,
      PageNo: "1",
      PageSize: "20",
    });
    if (parsed.date) {
      params.set("DateTimeIssuedFrom", `${parsed.date}T00:00:00Z`);
      params.set("DateTimeIssuedTo", `${parsed.date}T23:59:59Z`);
    }

    const etaRes = await fetch(
      `${etaConfig.baseUrl}/api/v1/receipts/search?${params.toString()}`,
      {
        method: "GET",
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/json",
        },
        cache: "no-store",
      }
    );

    if (etaRes.ok) {
      const etaJson = await etaRes.json().catch(() => ({}));
      const list = Array.isArray(etaJson.receipts) ? etaJson.receipts : [];
      const exactMatch =
        list.find((r) => cleanField(r.receiptNumber) === target) || null;
      etaLiveStatus = {
        found: Boolean(exactMatch),
        httpStatus: etaRes.status,
        receipt: exactMatch
          ? {
              receiptNumber: exactMatch.receiptNumber,
              uuid: exactMatch.uuid,
              submissionUuid: exactMatch.submissionUuid,
              dateTimeIssued: exactMatch.dateTimeIssued,
              totalAmount: exactMatch.totalAmount,
              status: exactMatch.status,
              posSerialNumber: exactMatch.posSerialNumber,
            }
          : null,
      };
    } else {
      etaLiveStatus = {
        found: false,
        httpStatus: etaRes.status,
        error: `استعلام الضرائب أعاد رمز ${etaRes.status}`,
      };
    }
  } catch (err) {
    etaLiveStatus = {
      found: false,
      error: err instanceof Error ? err.message : "تعذر الاستعلام المباشر من الضرائب.",
    };
  }

  return {
    parsed,
    localAccepted,
    localError,
    resubmittedRecord,
    etaLiveStatus,
  };
}

function getShortErrorReason(rawDetails) {
  const text = String(rawDetails ?? "").trim();
  if (!text) return "سبب غير محدد";
  if (
    text.includes("CF317") ||
    text.includes("seller device serial is different from the issuer device serial")
  ) {
    return "اختلاف الرقم التسلسلي للجهاز (CF317)";
  }
  if (
    text.includes("CF311") ||
    text.includes("Document issuance date time is in the future")
  ) {
    return "توقيت الإصدار في المستقبل (CF311)";
  }
  if (text.includes("ArrayItemNotValid") || text.includes("Validation Error")) {
    return "بيانات صنف ناقصة أو غير صالحة";
  }
  return text.length > 60 ? `${text.slice(0, 60)}...` : text;
}

function getCairoYesterdayYmd() {
  const cairoNowMs = Date.now() + 2 * 60 * 60 * 1000;
  const yesterday = new Date(cairoNowMs - 24 * 60 * 60 * 1000);
  return yesterday.toISOString().slice(0, 10);
}

async function searchEtaReceiptsByCairoRange({ fromDate, toDate, pageNo = 1, pageSize = 100 }) {
  const token = await getCachedEtaAccessToken();
  const { dateTimeIssuedFrom } = toCairoUtcBounds(fromDate);
  const { dateTimeIssuedTo } = toCairoUtcBounds(toDate);
  const params = new URLSearchParams({
    DateTimeIssuedFrom: dateTimeIssuedFrom,
    DateTimeIssuedTo: dateTimeIssuedTo,
    PageNo: String(Math.max(1, Number(pageNo) || 1)),
    PageSize: String(Math.min(100, Math.max(1, Number(pageSize) || 100))),
  });

  const response = await etaFetchWithRetry(
    `${etaConfig.baseUrl}/api/v1/receipts/search?${params.toString()}`,
    {
      method: "GET",
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/json",
      },
    }
  );

  if (response.status === 404) {
    return { receipts: [], metadata: { totalCount: 0, totalPages: 1 }, httpStatus: 404 };
  }
  if (!response.ok) {
    const err = new Error(`تعذر البحث في إيصالات الضرائب (رمز ${response.status}).`);
    err.statusCode = 502;
    throw err;
  }

  const data = await response.json().catch(() => ({}));
  return {
    receipts: Array.isArray(data.receipts) ? data.receipts : [],
    metadata: data.metadata ?? null,
    httpStatus: response.status,
  };
}

async function fetchAllEtaAcceptedForRange(fromDate, toDate, maxPages = 25) {
  const first = await searchEtaReceiptsByCairoRange({
    fromDate,
    toDate,
    pageNo: 1,
    pageSize: 100,
  });

  const all = [...(first.receipts || [])];
  const totalPages = Math.min(
    maxPages,
    Math.max(1, Number(first.metadata?.totalPages ?? 1))
  );

  for (let p = 2; p <= totalPages; p++) {
    await sleep(300);
    const res = await searchEtaReceiptsByCairoRange({
      fromDate,
      toDate,
      pageNo: p,
      pageSize: 100,
    });
    all.push(...(res.receipts || []));
  }

  const deduped = new Map();
  for (const r of all) {
    const key = cleanField(r.receiptNumber) || cleanField(r.uuid);
    if (key && !deduped.has(key)) {
      deduped.set(key, r);
    }
  }
  return Array.from(deduped.values());
}

function resolveEtaBranchCode(receipt, branchBySerial) {
  const parsed = parseReceiptNumber(receipt?.receiptNumber);
  if (parsed.branchCode !== null && Number.isInteger(parsed.branchCode)) {
    return parsed.branchCode;
  }
  const serial = cleanField(receipt?.posSerialNumber).toUpperCase();
  if (serial && branchBySerial.has(serial)) {
    return branchBySerial.get(serial);
  }
  return null;
}

/**
 * قائمة الفروع الموحدة (بدون تكرار) من PC_Pos و POS_Post لقائمة الفلترة.
 */
export async function getEtaBranchFilters() {
  const [etaPool, mainPool] = await Promise.all([getEtaPool(), getPool()]);

  const [pcPosRes, posBranchRes] = await Promise.all([
    createEtaRequest(etaPool).query(`
      SELECT Branch_Code AS branchCode, pc_name AS branchName, stop
      FROM dbo.PC_Pos WITH (NOLOCK)
      ORDER BY CASE WHEN (stop = 0 OR stop IS NULL) THEN 0 ELSE 1 END, id ASC;
    `),
    createRequest(mainPool)
      .query(`
        SELECT DISTINCT Branch_Code AS branchCode
        FROM dbo.POS_Post WITH (NOLOCK)
        WHERE Branch_Code IS NOT NULL;
      `)
      .catch(() => ({ recordset: [] })),
  ]);

  const branchMap = new Map();
  for (const r of pcPosRes.recordset || []) {
    if (r.branchCode === null || r.branchCode === undefined) continue;
    const code = Number(r.branchCode);
    const name = cleanField(r.branchName) || `فرع ${code}`;
    if (!branchMap.has(code)) {
      branchMap.set(code, { branchCode: code, branchName: name });
    }
  }

  for (const r of posBranchRes.recordset || []) {
    if (r.branchCode === null || r.branchCode === undefined) continue;
    const code = Number(r.branchCode);
    if (!branchMap.has(code)) {
      branchMap.set(code, { branchCode: code, branchName: `فرع ${code}` });
    }
  }

  const branches = Array.from(branchMap.values()).sort(
    (a, b) => a.branchCode - b.branchCode
  );
  return { branches };
}

function toCairoDisplayDateTime(isoStr) {
  if (!isoStr) return "";
  const ms = Date.parse(String(isoStr));
  if (Number.isNaN(ms)) return String(isoStr).slice(0, 19).replace("T", " ");
  const cairo = new Date(ms + 2 * 60 * 60 * 1000);
  return cairo.toISOString().slice(0, 19).replace("T", " ");
}

/**
 * مطابقة الإيصالات على مستوى كل فرع لنطاق تاريخ محدد (POS_Post مقابل بورتال الضرائب المباشر ETA Live) بصف واحد فقط لكل فرع.
 */
export async function getBranchReconciliation(input = {}) {
  const opts = typeof input === "string" ? { date: input } : (input || {});
  const yesterday = getCairoYesterdayYmd();
  const rawFrom = opts.fromDate || opts.date || yesterday;
  const rawTo = opts.toDate || opts.date || rawFrom;

  const { startDate, endDate, endDateNextDay } = normalizeDateRange(rawFrom, rawTo);
  const { dateTimeIssuedFrom } = toCairoUtcBounds(startDate);
  const { dateTimeIssuedTo } = toCairoUtcBounds(endDate);

  const filterBranchCode =
    opts.branchCode !== undefined &&
    opts.branchCode !== null &&
    String(opts.branchCode).trim() !== "" &&
    String(opts.branchCode).trim().toLowerCase() !== "all"
      ? Number(opts.branchCode)
      : null;

  const cacheKey = `branch-recon:${startDate}:${endDate}:${filterBranchCode ?? "all"}`;
  return withLiveCacheAndDedup(cacheKey, async () => {
    const [etaPool, mainPool] = await Promise.all([getEtaPool(), getPool()]);

    const posReq = createRequest(mainPool);
    posReq.input("fromStart", sql.Date, startDate);
    posReq.input("toNextDay", sql.Date, endDateNextDay);

    const [posRes, pcPosRes] = await Promise.all([
      posReq
        .query(`
          SELECT
            Branch_Code AS branchCode,
            Doc_NO AS docNo,
            CONVERT(varchar(10), Doc_Date, 23) AS docDate,
            CONVERT(varchar(8), Inv_Time, 108) AS invTime,
            ISNULL(TotalInv, 0) AS netAmount,
            ISNULL(Sels_Tax, 0) + ISNULL(serves_tax, 0) + ISNULL(ENTtax, 0) AS taxAmount,
            ISNULL(NetOfInv, 0) AS totalAmount,
            Mac_name AS terminal,
            user_w AS cashier
          FROM dbo.POS_Post WITH (NOLOCK)
          WHERE Doc_Date >= @fromStart AND Doc_Date < @toNextDay
            AND (Void IS NULL OR Void <> 1)
          ORDER BY Doc_Date DESC, Doc_NO DESC;
        `)
        .catch(() => ({ recordset: [] })),
      createEtaRequest(etaPool).query(`
        SELECT Branch_Code AS branchCode, pc_name AS pcName, posserial, stop
        FROM dbo.PC_Pos WITH (NOLOCK)
        ORDER BY CASE WHEN (stop = 0 OR stop IS NULL) THEN 0 ELSE 1 END, id ASC;
      `),
    ]);

    // Sequential ETA calls to avoid triggering 429 rate limits
    const etaAcceptedRaw = await fetchAllEtaAcceptedForRange(startDate, endDate);
    const etaInvalidRes = await getInvalidSubmissionsFromEta({
      fromDate: startDate,
      toDate: endDate,
      pageNo: 1,
      pageSize: 50,
    });

  const nameByBranch = new Map();
  const branchBySerial = new Map();
  for (const r of pcPosRes.recordset || []) {
    if (r.branchCode === null || r.branchCode === undefined) continue;
    const code = Number(r.branchCode);
    const name = cleanField(r.pcName);
    const serial = cleanField(r.posserial).toUpperCase();
    if (name && !nameByBranch.has(code)) {
      nameByBranch.set(code, name);
    }
    if (serial && !branchBySerial.has(serial)) {
      branchBySerial.set(serial, code);
    }
  }

  const branchMap = new Map();
  const getOrInit = (code) => {
    const num = Number(code);
    if (!branchMap.has(num)) {
      branchMap.set(num, {
        branchCode: num,
        branchName: nameByBranch.get(num) || `فرع ${num}`,
        posCount: 0,
        acceptedCount: 0,
        rejectedCount: 0,
        diff: 0,
        status: "ok",
        rejectedReceipts: [],
        problemReceipts: [],
      });
    }
    return branchMap.get(num);
  };

  const posRows = posRes.recordset || [];
  const posRowByKey = new Map();
  for (const r of posRows) {
    if (r.branchCode === null || r.branchCode === undefined) continue;
    const bCode = Number(r.branchCode);
    const entry = getOrInit(bCode);
    entry.posCount += 1;
    const key = `${bCode}::${cleanField(r.docDate)}::${cleanField(r.docNo)}`;
    posRowByKey.set(key, r);
  }

  const acceptedKeys = new Set();
  for (const r of etaAcceptedRaw) {
    const branchCode = resolveEtaBranchCode(r, branchBySerial);
    const bCode = branchCode ?? 0;
    const entry = getOrInit(bCode);
    if (branchCode === null) entry.branchName = "غير محدد";
    entry.acceptedCount += 1;

    const parsed = parseReceiptNumber(r.receiptNumber);
    if (parsed.sequence !== null && parsed.date) {
      acceptedKeys.add(`${bCode}::${parsed.date}::${parsed.sequence}`);
    }
  }

  const seenInvalid = new Map();
  for (const r of etaInvalidRes.receipts || []) {
    const ts = String(r.dateTimeIssued || r.dateTimeReceived || "");
    if (ts && (ts < dateTimeIssuedFrom || ts > dateTimeIssuedTo)) continue;
    const key = cleanField(r.receiptNumber) || cleanField(r.uuid);
    if (key && !seenInvalid.has(key)) {
      seenInvalid.set(key, r);
    }
  }

  const rejectedKeys = new Set();
  for (const r of seenInvalid.values()) {
    const branchCode = resolveEtaBranchCode(r, branchBySerial);
    const bCode = branchCode ?? 0;
    const entry = getOrInit(bCode);
    if (branchCode === null) entry.branchName = "غير محدد";

    const reasonText =
      (r.errors || [])
        .map((e) => (e?.code ? `[${e.code}] ${e.message || ""}` : e?.message || ""))
        .filter(Boolean)
        .join(" | ") || "مرفوض من الضرائب";

    const receiptNum = cleanField(r.receiptNumber) || cleanField(r.uuid);
    const parsed = parseReceiptNumber(receiptNum);
    let matchedPos = null;
    if (parsed.sequence !== null && parsed.date) {
      const posKey = `${bCode}::${parsed.date}::${parsed.sequence}`;
      rejectedKeys.add(posKey);
      matchedPos = posRowByKey.get(posKey) || null;
    }

    entry.rejectedReceipts.push({
      docNoEta: receiptNum,
      reason: reasonText,
    });

    entry.problemReceipts.push({
      docNo: parsed.sequence !== null ? String(parsed.sequence) : receiptNum,
      receiptNumber: receiptNum,
      date: toCairoDisplayDateTime(r.dateTimeIssued || r.dateTimeReceived),
      totalAmount: Number(r.totalAmount ?? matchedPos?.totalAmount ?? 0),
      netAmount: matchedPos ? Number(matchedPos.netAmount ?? 0) : null,
      taxAmount: matchedPos ? Number(matchedPos.taxAmount ?? 0) : null,
      cashier: matchedPos ? cleanField(matchedPos.cashier) || null : null,
      terminal:
        (matchedPos ? cleanField(matchedPos.terminal) : "") ||
        cleanField(r.posSerialNumber) ||
        null,
      type: "rejected",
      statusLabel: "مرفوض من الضرائب",
      reason: reasonText,
    });
  }

  for (const r of posRows) {
    if (r.branchCode === null || r.branchCode === undefined) continue;
    const bCode = Number(r.branchCode);
    const posKey = `${bCode}::${cleanField(r.docDate)}::${cleanField(r.docNo)}`;
    if (acceptedKeys.has(posKey) || rejectedKeys.has(posKey)) continue;

    const entry = getOrInit(bCode);
    const grossTotal = Number(r.totalAmount || r.netAmount || 0);
    entry.problemReceipts.push({
      docNo: cleanField(r.docNo),
      receiptNumber: null,
      date: r.invTime ? `${cleanField(r.docDate)} ${cleanField(r.invTime)}` : cleanField(r.docDate),
      totalAmount: grossTotal,
      netAmount: Number(r.netAmount ?? 0),
      taxAmount: Number(r.taxAmount ?? 0),
      cashier: cleanField(r.cashier) || null,
      terminal: cleanField(r.terminal) || null,
      type: "missing",
      statusLabel: "لم يُرسل / غير موجود على البورتال",
      reason: "الفاتورة موجودة في POS_Post ولم تصل لبورتال الضرائب",
    });
  }

  let branches = Array.from(branchMap.values())
    .map((entry) => {
      entry.rejectedCount = entry.rejectedReceipts.length;
      entry.diff = entry.posCount - entry.acceptedCount;
      if (entry.rejectedCount > 0 || entry.diff > 0) {
        entry.status = "missing";
      } else if (entry.diff < 0) {
        entry.status = "eta_extra";
      } else {
        entry.status = "ok";
      }

      entry.problemReceipts.sort((a, b) => {
        if (a.type !== b.type) return a.type === "rejected" ? -1 : 1;
        return String(b.date ?? "").localeCompare(String(a.date ?? ""));
      });

      return entry;
    })
    .sort((a, b) => {
      const rank = (s) => (s === "missing" ? 0 : s === "eta_extra" ? 1 : 2);
      if (rank(a.status) !== rank(b.status)) return rank(a.status) - rank(b.status);
      return (
        b.rejectedCount - a.rejectedCount ||
        Math.abs(b.diff) - Math.abs(a.diff) ||
        a.branchCode - b.branchCode
      );
    });

  if (filterBranchCode !== null && Number.isInteger(filterBranchCode)) {
    branches = branches.filter((b) => b.branchCode === filterBranchCode);
  }

  const totalPos = branches.reduce((s, b) => s + b.posCount, 0);
  const totalAccepted = branches.reduce((s, b) => s + b.acceptedCount, 0);
  const totalRejected = branches.reduce((s, b) => s + b.rejectedCount, 0);
  const duplicateBranchesFound =
    branches.length - new Set(branches.map((b) => b.branchCode)).size;

    return {
      date: startDate,
      fromDate: startDate,
      toDate: endDate,
      branches,
      meta: {
        fromDate: startDate,
        toDate: endDate,
        source: "eta_live",
        totalPos,
        totalAccepted,
        totalRejected,
        duplicateBranchesFound,
      },
    };
  });
}

/**
 * استعلام سجل الأخطاء من dbo.receipts_err (للقراءة فقط WITH (NOLOCK)) بنطاق تاريخ SARGable وترقيم SQL.
 */
export async function getEtaErrors({
  from = null,
  to = null,
  type = null,
  branch = null,
  pageNo = 1,
  pageSize = 50,
}) {
  const safePageNo = Math.max(1, Number(pageNo) || 1);
  const safePageSize = Math.min(200, Math.max(1, Number(pageSize) || 50));
  const offset = (safePageNo - 1) * safePageSize;

  const docType = type && ["SC", "SR", "SN"].includes(type) ? type : null;
  const branchCode = branch !== null && branch !== undefined ? Number(branch) : null;

  let fromStart = null;
  let toNextDay = null;
  if (from && to && String(from).trim() > String(to).trim()) {
    const err = new Error("تاريخ البداية يجب أن يكون قبل أو يساوي تاريخ النهاية.");
    err.statusCode = 400;
    throw err;
  }
  if (from || to) {
    const range = normalizeDateRange(from || "2000-01-01", to || "2099-12-31");
    if (from) fromStart = range.startDate;
    if (to) toNextDay = range.endDateNextDay;
  }

  const resubmittedIds = await getResubmittedIds();
  const safeExcludeIds = Array.from(resubmittedIds).filter((id) => /^\d+$/.test(id));

  const whereClauses = ["details IS NOT NULL AND DATALENGTH(details) > 0"];

  if (safeExcludeIds.length > 0) {
    const excludedList = safeExcludeIds.join(",");
    whereClauses.push(
      `id NOT IN (${excludedList}) AND Doc_no_ETA NOT IN (SELECT Doc_no_ETA FROM dbo.receipts_err WITH (NOLOCK) WHERE id IN (${excludedList}))`
    );
  }
  if (fromStart) whereClauses.push("[Date] >= @fromStart");
  if (toNextDay) whereClauses.push("[Date] < @toNextDay");
  if (docType) whereClauses.push("documentType = @docType");
  if (branchCode !== null && Number.isInteger(branchCode)) {
    whereClauses.push("Branch_Code = @branchCode");
  }

  const whereSql = `WHERE ${whereClauses.join(" AND ")}`;
  const pool = await getEtaPool();

  const bindParams = (req) => {
    if (fromStart) req.input("fromStart", sql.Date, fromStart);
    if (toNextDay) req.input("toNextDay", sql.Date, toNextDay);
    if (docType) req.input("docType", sql.VarChar(10), docType);
    if (branchCode !== null && Number.isInteger(branchCode)) {
      req.input("branchCode", sql.Int, branchCode);
    }
    return req;
  };

  const countQuery = `
    SELECT COUNT(DISTINCT Doc_no_ETA) AS totalCount
    FROM dbo.receipts_err WITH (NOLOCK)
    ${whereSql};
  `;

  const dataQuery = `
    WITH RankedErrors AS (
      SELECT
        id,
        Doc_no_ETA AS docNoEta,
        CONVERT(varchar(10), [Date], 23) AS [date],
        Branch_Code AS branchCode,
        documentType,
        Total AS total,
        Vat AS vat,
        Net AS net,
        details,
        uuid,
        submissionId,
        [JSON] AS rawJson,
        ROW_NUMBER() OVER (PARTITION BY Doc_no_ETA ORDER BY id DESC) AS rn,
        COUNT(*) OVER (PARTITION BY Doc_no_ETA) AS attempts
      FROM dbo.receipts_err WITH (NOLOCK)
      ${whereSql}
    )
    SELECT
      id,
      docNoEta,
      [date],
      branchCode,
      documentType,
      total,
      vat,
      net,
      details,
      uuid,
      submissionId,
      rawJson,
      attempts
    FROM RankedErrors
    WHERE rn = 1
    ORDER BY id DESC
    OFFSET @offset ROWS FETCH NEXT @pageSize ROWS ONLY;
  `;

  const dataReq = bindParams(createEtaRequest(pool));
  dataReq.input("offset", sql.Int, offset);
  dataReq.input("pageSize", sql.Int, safePageSize);

  const [countRes, dataRes] = await Promise.all([
    bindParams(createEtaRequest(pool)).query(countQuery),
    dataReq.query(dataQuery),
  ]);

  const totalCount = Number(countRes.recordset[0]?.totalCount ?? 0);
  const totalPages = Math.max(1, Math.ceil(totalCount / safePageSize));

  const errors = dataRes.recordset.map((row) => {
    const jsonAmounts = parseAmountsFromJson(row.rawJson);
    const total =
      row.total !== null && row.total !== undefined
        ? Number(row.total)
        : (jsonAmounts.total ?? 0);
    const vat =
      row.vat !== null && row.vat !== undefined
        ? Number(row.vat)
        : (jsonAmounts.vat ?? 0);
    const net =
      row.net !== null && row.net !== undefined
        ? Number(row.net)
        : (jsonAmounts.net ?? 0);

    return {
      id: String(row.id ?? ""),
      docNoEta: String(row.docNoEta ?? ""),
      date: String(row.date ?? ""),
      branchCode: row.branchCode !== null ? Number(row.branchCode) : null,
      documentType: String(row.documentType ?? "SN"),
      total,
      vat,
      net,
      details: String(row.details ?? "").trim(),
      uuid: String(row.uuid ?? ""),
      submissionId: String(row.submissionId ?? ""),
      attempts: Number(row.attempts ?? 1),
    };
  });

  return {
    errors,
    metadata: {
      totalCount,
      totalPages,
      pageNo: safePageNo,
      pageSize: safePageSize,
    },
  };
}

async function fetchSingleErrorRow(pool, rowId) {
  const res = await createEtaRequest(pool)
    .input("rowId", sql.BigInt, Number(rowId))
    .query(`
      SELECT TOP 1
        id,
        Doc_no_ETA AS docNoEta,
        Branch_Code AS branchCode,
        documentType,
        CAST(details AS nvarchar(max)) AS details,
        CAST([JSON] AS nvarchar(max)) AS rawJson
      FROM dbo.receipts_err WITH (NOLOCK)
      WHERE id = @rowId;
    `);
  return res.recordset[0] || null;
}

async function fetchActivePosForBranch(pool, branchCode, documentType, includeSecrets = false) {
  const columns = includeSecrets
    ? "posserial, client_id, client_secret, pososversion"
    : "posserial";
  const res = await createEtaRequest(pool)
    .input("branchCode", sql.Int, branchCode)
    .input("docType", sql.VarChar(10), documentType)
    .query(`
      SELECT TOP 1 ${columns}
      FROM dbo.PC_Pos WITH (NOLOCK)
      WHERE Branch_Code = @branchCode
        AND (stop = 0 OR stop IS NULL)
      ORDER BY CASE WHEN [type] = @docType THEN 0 ELSE 1 END, id ASC;
    `);
  return res.recordset[0] || null;
}

async function fetchSiblingPosBySerial(pool, posSerial, excludeBranchCode) {
  const res = await createEtaRequest(pool)
    .input("excludeBranchCode", sql.Int, excludeBranchCode)
    .query(`
      SELECT id, Branch_Code, posserial, client_id, client_secret, pososversion
      FROM dbo.PC_Pos WITH (NOLOCK)
      WHERE (stop = 0 OR stop IS NULL)
        AND Branch_Code <> @excludeBranchCode
      ORDER BY id ASC;
    `);
  return (res.recordset || []).filter(
    (r) => cleanField(r.posserial) === posSerial
  );
}

async function requestBranchToken({ clientId, clientSecret, posSerial, posOsVersion }) {
  const tokenBody = new URLSearchParams({
    grant_type: "client_credentials",
    client_id: clientId,
    client_secret: clientSecret,
    scope: "InvoicingAPI",
  });

  const tokenRes = await fetch(etaConfig.tokenUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      posserial: posSerial,
      pososversion: posOsVersion,
    },
    body: tokenBody.toString(),
    cache: "no-store",
  });

  if (tokenRes.ok) {
    const tokenPayload = await tokenRes.json().catch(() => ({}));
    return {
      ok: true,
      status: tokenRes.status,
      errorCode: null,
      accessToken: tokenPayload?.access_token || null,
    };
  }

  const errPayload = await tokenRes.json().catch(() => ({}));
  return {
    ok: false,
    status: tokenRes.status,
    errorCode: String(errPayload?.error ?? ""),
    accessToken: null,
  };
}

/**
 * معاينة التصحيح الحتمي (Dry-Run) لإيصال واحد دون أي إرسال أو تعديل.
 */
export async function dryRunFixReceipt(idStr) {
  const pool = await getEtaPool();
  const row = await fetchSingleErrorRow(pool, idStr);

  if (!row) {
    const err = new Error("لم يتم العثور على الإيصال المطلوب في سجل الأخطاء.");
    err.statusCode = 404;
    throw err;
  }

  const branchCode =
    row.branchCode !== null && row.branchCode !== undefined
      ? Number(row.branchCode)
      : null;
  const documentType = String(row.documentType ?? "");

  let pcPosSerial;
  if (branchCode !== null) {
    const posRow = await fetchActivePosForBranch(pool, branchCode, documentType, false);
    const cleaned = normalizeBranchPosSerial(branchCode, posRow?.posserial);
    if (cleaned) pcPosSerial = cleaned;
  }

  const result = analyzeAndDryRunFix({
    docNoEta: String(row.docNoEta ?? ""),
    branchCode,
    documentType,
    details: String(row.details ?? ""),
    rawJson: String(row.rawJson ?? ""),
    pcPosSerial,
  });

  return {
    id: String(row.id ?? idStr),
    docNoEta: String(row.docNoEta ?? ""),
    branchCode,
    documentType,
    submitted: false,
    dryRun: true,
    ...result,
  };
}

/**
 * إعادة إرسال إيصال واحد فقط بعد تصحيحه وتجديد header.uuid باستخدام بيانات PC_Pos للفرع.
 */
export async function resubmitSingleReceipt(idStr) {
  const pool = await getEtaPool();
  const row = await fetchSingleErrorRow(pool, idStr);

  if (!row) {
    return {
      statusCode: 404,
      body: { submitted: false, error: "لم يتم العثور على الإيصال المطلوب في سجل الأخطاء." },
    };
  }

  const docNoEta = String(row.docNoEta ?? "");
  const branchCode =
    row.branchCode !== null && row.branchCode !== undefined
      ? Number(row.branchCode)
      : null;
  const documentType = String(row.documentType ?? "");

  if (branchCode === null) {
    return {
      statusCode: 400,
      body: { submitted: false, error: "الإيصال لا يحتوي على كود فرع (Branch_Code) للربط مع PC_Pos." },
    };
  }

  let pcPos = await fetchActivePosForBranch(pool, branchCode, documentType, true);
  let pcPosSerial = pcPos ? normalizeBranchPosSerial(branchCode, pcPos.posserial) : "";
  let clientId = pcPos ? cleanField(pcPos.client_id) : "";
  let clientSecret = pcPos ? cleanField(pcPos.client_secret) : "";
  let posOsVersion = pcPos ? (cleanField(pcPos.pososversion) || "windows") : "windows";
  let usedFallbackBranch = null;

  if (!pcPos) {
    let receiptDeviceSerial = "";
    try {
      const parsedRaw = JSON.parse(String(row.rawJson ?? ""));
      const recObj =
        Array.isArray(parsedRaw?.receipts) && parsedRaw.receipts.length > 0
          ? parsedRaw.receipts[0]
          : parsedRaw;
      receiptDeviceSerial = cleanField(recObj?.seller?.deviceSerialNumber);
    } catch {
      receiptDeviceSerial = "";
    }

    if (receiptDeviceSerial) {
      const siblings = await fetchSiblingPosBySerial(pool, receiptDeviceSerial, branchCode);
      for (const sib of siblings) {
        const sibSerial = normalizeBranchPosSerial(sib.Branch_Code, sib.posserial);
        const sibClientId = cleanField(sib.client_id);
        const sibClientSecret = cleanField(sib.client_secret);
        const sibOsVersion = cleanField(sib.pososversion) || "windows";
        if (!sibSerial || !sibClientId || !sibClientSecret) continue;

        pcPos = sib;
        pcPosSerial = sibSerial;
        clientId = sibClientId;
        clientSecret = sibClientSecret;
        posOsVersion = sibOsVersion;
        usedFallbackBranch = Number(sib.Branch_Code);
        break;
      }
    }

    if (!pcPos) {
      return {
        statusCode: 400,
        body: {
          submitted: false,
          error: `لا يوجد جهاز مفعل (stop = 0) في جدول PC_Pos للفرع ${branchCode} أو للرقم التسلسلي ${receiptDeviceSerial || "غير معروف"}.`,
        },
      };
    }
  }

  if (!pcPosSerial || !clientId || !clientSecret) {
    return {
      statusCode: 400,
      body: {
        submitted: false,
        error: `بيانات اعتماد جهاز PC_Pos للفرع ${branchCode} غير مكتملة.`,
      },
    };
  }

  const fixResult = analyzeAndDryRunFix({
    docNoEta,
    branchCode,
    documentType,
    details: String(row.details ?? ""),
    rawJson: String(row.rawJson ?? ""),
    pcPosSerial,
  });

  let basePayload = fixResult.patchedJson;
  if (!basePayload) {
    const rawJsonStr = String(row.rawJson ?? "").trim();
    if (!rawJsonStr) {
      return {
        statusCode: 400,
        body: {
          submitted: false,
          error: "لا يوجد ملف JSON مخزن لهذا الإيصال في قاعدة البيانات.",
          ...fixResult,
        },
      };
    }
    try {
      basePayload = JSON.parse(rawJsonStr);
    } catch {
      return {
        statusCode: 400,
        body: {
          submitted: false,
          error: "تعذر قراءة بنية JSON الخاصة بالإيصال بشكل سليم.",
          ...fixResult,
        },
      };
    }
  }

  // Request fresh branch-specific token (never log or return clientSecret / accessToken)
  let tokenAttempt = await requestBranchToken({
    clientId,
    clientSecret,
    posSerial: pcPosSerial,
    posOsVersion,
  });

  if (
    !tokenAttempt.ok &&
    tokenAttempt.status === 400 &&
    (tokenAttempt.errorCode === "invalid_client" ||
      tokenAttempt.errorCode === "unauthorized_client")
  ) {
    const excludeBranch = usedFallbackBranch !== null ? usedFallbackBranch : branchCode;
    const siblings = await fetchSiblingPosBySerial(pool, pcPosSerial, excludeBranch);
    for (const sib of siblings) {
      const sibClientId = cleanField(sib.client_id);
      const sibClientSecret = cleanField(sib.client_secret);
      const sibOsVersion = cleanField(sib.pososversion) || "windows";
      if (!sibClientId || !sibClientSecret) continue;

      const sibAttempt = await requestBranchToken({
        clientId: sibClientId,
        clientSecret: sibClientSecret,
        posSerial: pcPosSerial,
        posOsVersion: sibOsVersion,
      });

      if (sibAttempt.ok && sibAttempt.accessToken) {
        tokenAttempt = sibAttempt;
        usedFallbackBranch = Number(sib.Branch_Code);
        console.info(
          `[ETA Resubmit] Token fallback succeeded for branch ${branchCode} using fallbackBranchCode=${usedFallbackBranch} (posserial: ${pcPosSerial})`
        );
        break;
      }
    }
  }

  if (!tokenAttempt.ok) {
    return {
      statusCode: 502,
      body: {
        submitted: false,
        error: `فشل استخراج توكن الضرائب للفرع ${branchCode} (رمز ${tokenAttempt.status}${tokenAttempt.errorCode ? ` - ${tokenAttempt.errorCode}` : ""}).`,
      },
    };
  }

  const accessToken = tokenAttempt.accessToken;
  if (!accessToken) {
    return {
      statusCode: 502,
      body: {
        submitted: false,
        error: "استجابة توكن الضرائب لم تحتوي على access_token.",
      },
    };
  }

  const patchedPayload = JSON.parse(JSON.stringify(basePayload));
  const receiptObj =
    Array.isArray(patchedPayload.receipts) && patchedPayload.receipts.length > 0
      ? patchedPayload.receipts[0]
      : patchedPayload;

  if (
    Number(branchCode) === 1024 &&
    receiptObj?.seller &&
    typeof receiptObj.seller === "object"
  ) {
    receiptObj.seller.deviceSerialNumber = pcPosSerial;
  }

  const newUuid = computeEtaReceiptUuid(receiptObj);
  if (receiptObj.header && typeof receiptObj.header === "object") {
    receiptObj.header.uuid = newUuid;
  }

  const submitRes = await fetch(`${etaConfig.baseUrl}/api/v1.0/receiptsubmissions`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify({ receipts: [receiptObj] }),
    cache: "no-store",
  });

  const submitJson = await submitRes.json().catch(() => ({}));
  const submissionId = String(submitJson.submissionId ?? "");
  const acceptedDocuments = Array.isArray(submitJson.acceptedDocuments)
    ? submitJson.acceptedDocuments
    : [];
  const rejectedDocuments = Array.isArray(submitJson.rejectedDocuments)
    ? submitJson.rejectedDocuments
    : [];

  if (
    submitRes.ok &&
    acceptedDocuments.length > 0 &&
    rejectedDocuments.length === 0
  ) {
    await recordResubmittedReceipt({
      id: String(idStr),
      docNoEta,
      branchCode,
      newUuid,
      submissionId,
      resubmittedAt: new Date().toISOString(),
    });
  }

  return {
    statusCode: submitRes.ok ? 200 : submitRes.status,
    body: {
      submitted: true,
      status: submitRes.status,
      submissionId,
      acceptedDocuments,
      rejectedDocuments,
      newUuid,
      docNoEta,
      usedFallbackBranch,
      ...(submitRes.ok ? {} : { etaError: submitJson.error ?? submitJson }),
    },
  };
}

async function getCachedEtaAccessToken() {
  const { tokenUrl, clientId, clientSecret, posSerial } = etaConfig;
  if (!clientId || !clientSecret) {
    const err = new Error("بيانات اعتماد ETA_CLIENT_ID أو ETA_CLIENT_SECRET غير مكتملة.");
    err.statusCode = 500;
    throw err;
  }

  const cacheKey = `${clientId}:${posSerial}`;
  const now = Date.now();
  if (
    tokenCache &&
    tokenCache.cacheKey === cacheKey &&
    now < tokenCache.expiresAtMs - 60_000
  ) {
    return tokenCache.accessToken;
  }

  const body = new URLSearchParams({
    grant_type: "client_credentials",
    client_id: clientId,
    client_secret: clientSecret,
    scope: "InvoicingAPI",
  });

  const response = await fetch(tokenUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      posserial: posSerial,
      pososversion: "windows",
    },
    body: body.toString(),
    cache: "no-store",
  });

  if (!response.ok) {
    tokenCache = null;
    const err = new Error(`تعذر الحصول على توكن الضرائب (رمز ${response.status}).`);
    err.statusCode = 502;
    throw err;
  }

  const data = await response.json();
  tokenCache = {
    accessToken: data.access_token,
    expiresAtMs: now + (data.expires_in ?? 3600) * 1000,
    cacheKey,
  };

  return tokenCache.accessToken;
}

function toIsoUtcStart(value) {
  if (!value) return undefined;
  const trimmed = String(value).trim();
  if (!trimmed) return undefined;
  return trimmed.includes("T") ? trimmed : `${trimmed}T00:00:00Z`;
}

function toIsoUtcEnd(value) {
  if (!value) return undefined;
  const trimmed = String(value).trim();
  if (!trimmed) return undefined;
  return trimmed.includes("T") ? trimmed : `${trimmed}T23:59:59Z`;
}

function extractAvailablePos(receipts) {
  const seen = new Map();
  for (const r of receipts) {
    const posSerialNumber = String(r.posSerialNumber ?? "").trim();
    const submitterName = String(r.submitterName ?? "").trim();
    if (!posSerialNumber && !submitterName) continue;
    const key = `${posSerialNumber}::${submitterName}`;
    if (!seen.has(key)) {
      seen.set(key, {
        submitterName: submitterName || posSerialNumber,
        posSerialNumber,
      });
    }
  }
  return Array.from(seen.values()).sort((a, b) =>
    a.submitterName.localeCompare(b.submitterName)
  );
}

/**
 * البحث المباشر عن الإيصالات في منظومة الضرائب الإلكترونية.
 */
export async function searchLiveReceipts(filters = {}) {
  if (
    filters.from &&
    filters.to &&
    String(filters.from).trim().slice(0, 10) > String(filters.to).trim().slice(0, 10)
  ) {
    const err = new Error("تاريخ البداية يجب أن يكون قبل أو يساوي تاريخ النهاية.");
    err.statusCode = 400;
    throw err;
  }

  const token = await getCachedEtaAccessToken();
  const baseParams = new URLSearchParams();

  const fromIso = toIsoUtcStart(filters.from);
  const toIso = toIsoUtcEnd(filters.to);
  const pageNo = Math.max(1, Number(filters.pageNo) || 1);
  const pageSize = Math.min(200, Math.max(1, Number(filters.pageSize) || 100));
  const posFilter = String(filters.posSerial ?? "").trim();
  const typeFilter = filters.typeName;
  const statusFilter = filters.status;

  if (fromIso) baseParams.set("DateTimeIssuedFrom", fromIso);
  if (toIso) baseParams.set("DateTimeIssuedTo", toIso);
  if (posFilter && posFilter.toLowerCase() !== "all") {
    baseParams.set("PosSerialNumber", posFilter);
  }
  if (typeFilter && typeFilter !== "all") {
    baseParams.set("DocumentTypeCode", typeFilter);
  }
  if (statusFilter && statusFilter.toLowerCase() !== "all") {
    baseParams.set("Status", statusFilter);
  }

  baseParams.set("PageNo", String(pageNo));
  baseParams.set("PageSize", String(pageSize));

  const response = await fetch(
    `${etaConfig.baseUrl}/api/v1/receipts/search?${baseParams.toString()}`,
    {
      method: "GET",
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/json",
      },
      cache: "no-store",
    }
  );

  if (!response.ok) {
    const err = new Error(`تعذر الاتصال بمنظومة الضرائب الإلكترونية (رمز ${response.status}).`);
    err.statusCode = 502;
    throw err;
  }

  const raw = await response.json();
  let receipts = Array.isArray(raw.receipts) ? raw.receipts : [];

  if (statusFilter && statusFilter.toLowerCase() !== "all") {
    const filtered = receipts.filter(
      (r) => String(r.status ?? "").toLowerCase() === statusFilter.toLowerCase()
    );
    return {
      receipts: filtered,
      metadata: {
        ...(raw.metadata ?? {}),
        totalCount:
          filtered.length === receipts.length
            ? (raw.metadata?.totalCount ?? filtered.length)
            : filtered.length,
      },
      availablePos: extractAvailablePos(filtered),
    };
  }

  receipts = receipts.sort((a, b) =>
    String(b.dateTimeIssued ?? "").localeCompare(String(a.dateTimeIssued ?? ""))
  );

  return {
    receipts,
    metadata: raw.metadata,
    availablePos: extractAvailablePos(receipts),
  };
}

/**
 * استرجاع تفاصيل الإرسال من نقطة /api/v1/receiptsubmissions/{submissionUuid}/details.
 */
export async function getSubmissionDetails(submissionUuid, pageNo = 1, pageSize = 50, status = null) {
  const token = await getCachedEtaAccessToken();
  const params = new URLSearchParams({
    PageNo: String(Math.max(1, Number(pageNo) || 1)),
    PageSize: String(Math.min(100, Math.max(1, Number(pageSize) || 50))),
  });
  if (status) {
    params.set("Status", status);
  }
  const url = `${etaConfig.baseUrl}/api/v1/receiptsubmissions/${encodeURIComponent(submissionUuid)}/details?${params.toString()}`;
  const response = await etaFetchWithRetry(url, {
    method: "GET",
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/json",
    },
  });

  if (!response.ok) {
    return { ok: false, status: response.status, receipts: [] };
  }
  const data = await response.json().catch(() => ({}));
  return {
    ok: true,
    status: response.status,
    receipts: Array.isArray(data.receipts) ? data.receipts : [],
  };
}

function normalizeEtaStepErrors(rawErrors) {
  if (!Array.isArray(rawErrors)) return [];
  const out = [];
  for (const step of rawErrors) {
    if (step?.message || step?.code) {
      out.push({ code: step.code || "", message: step.message || "" });
      continue;
    }
    const errObj = step?.error;
    if (!errObj) continue;
    if (Array.isArray(errObj.innerError) && errObj.innerError.length > 0) {
      for (const inner of errObj.innerError) {
        out.push({
          code: String(inner.errorCode ?? errObj.errorCode ?? ""),
          message: String(inner.errorAr || inner.error || ""),
        });
      }
    } else {
      out.push({
        code: String(errObj.errorCode ?? ""),
        message: String(errObj.errorAr || errObj.error || ""),
      });
    }
  }
  return out.filter((e) => e.message || e.code);
}

/**
 * جلب الإيصالات المرفوضة فعلياً من /api/v1/receiptsubmissions/recent?Status=Invalid مع تفاصيلها.
 */
async function getInvalidSubmissionsFromEta({
  date = null,
  fromDate = null,
  toDate = null,
  pageNo = 1,
  pageSize = 50,
} = {}) {
  const token = await getCachedEtaAccessToken();
  const params = new URLSearchParams({
    Status: "Invalid",
    SortBy: "DateTimeReceived",
    SortDir: "Desc",
    PageNo: String(Math.max(1, Number(pageNo) || 1)),
    PageSize: String(Math.min(50, Math.max(1, Number(pageSize) || 50))),
  });

  const response = await etaFetchWithRetry(
    `${etaConfig.baseUrl}/api/v1/receiptsubmissions/recent?${params.toString()}`,
    {
      method: "GET",
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/json",
      },
    }
  );

  if (response.status === 404) {
    return { receipts: [], totalSubmissions: 0 };
  }
  if (!response.ok) {
    return { receipts: [], totalSubmissions: 0 };
  }

  const data = await response.json().catch(() => ({}));
  let subs = Array.isArray(data.submissions) ? data.submissions : [];

  const rangeStart = fromDate || date;
  const rangeEnd = toDate || date;
  if (rangeStart && rangeEnd && subs.length > 0) {
    const { dateTimeIssuedFrom } = toCairoUtcBounds(rangeStart);
    const [y, m, d] = String(rangeEnd).trim().slice(0, 10).split("-").map(Number);
    const nextDt = new Date(Date.UTC(y, m - 1, d + 1));
    const nextBounds = `${nextDt.getUTCFullYear()}-${String(nextDt.getUTCMonth() + 1).padStart(2, "0")}-${String(nextDt.getUTCDate()).padStart(2, "0")}T22:00:00Z`;
    subs = subs.filter((s) => {
      const rec = String(s.dateTimeReceived ?? "");
      return rec >= dateTimeIssuedFrom && rec <= nextBounds;
    });
  }

  const allReceipts = [];
  for (let i = 0; i < subs.length; i++) {
    if (i > 0) await sleep(150);
    const sub = subs[i];
    const det = await getSubmissionDetails(sub.submissionUuid, 1, 20, "Invalid");
    for (const r of det.receipts || []) {
      allReceipts.push({
        receiptNumber: String(r.receiptNumber ?? ""),
        uuid: String(r.uuid ?? ""),
        submissionUuid: String(sub.submissionUuid ?? ""),
        dateTimeIssued: String(r.dateTimeIssued ?? sub.dateTimeReceived ?? ""),
        dateTimeReceived: String(sub.dateTimeReceived ?? ""),
        totalAmount: Number(r.totalAmount ?? 0),
        status: String(r.status ?? "Invalid"),
        posSerialNumber: String(sub.posSerialNumber ?? ""),
        source: "eta_live",
        errors: normalizeEtaStepErrors(r.errors),
      });
    }
  }

  return {
    receipts: allReceipts,
    totalSubmissions: Number(data.metadata?.totalCount ?? subs.length),
  };
}

function toCairoUtcBounds(dateStr) {
  const cleanDate = String(dateStr ?? "").trim().slice(0, 10);
  const [y, m, d] = cleanDate.split("-").map(Number);
  const prevDt = new Date(Date.UTC(y, m - 1, d - 1));
  const prevYmd = `${prevDt.getUTCFullYear()}-${String(prevDt.getUTCMonth() + 1).padStart(2, "0")}-${String(prevDt.getUTCDate()).padStart(2, "0")}`;
  return {
    dateTimeIssuedFrom: `${prevYmd}T22:00:00Z`,
    dateTimeIssuedTo: `${cleanDate}T21:59:59Z`,
  };
}

async function searchEtaReceiptsByCairoDate({ date, pageNo = 1, pageSize = 100 }) {
  const token = await getCachedEtaAccessToken();
  const { dateTimeIssuedFrom, dateTimeIssuedTo } = toCairoUtcBounds(date);
  const params = new URLSearchParams({
    DateTimeIssuedFrom: dateTimeIssuedFrom,
    DateTimeIssuedTo: dateTimeIssuedTo,
    PageNo: String(Math.max(1, Number(pageNo) || 1)),
    PageSize: String(Math.min(100, Math.max(1, Number(pageSize) || 100))),
  });

  const response = await etaFetchWithRetry(
    `${etaConfig.baseUrl}/api/v1/receipts/search?${params.toString()}`,
    {
      method: "GET",
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/json",
      },
    }
  );

  if (response.status === 404) {
    return { receipts: [], metadata: { totalCount: 0, totalPages: 1 }, httpStatus: 404 };
  }
  if (!response.ok) {
    const err = new Error(`تعذر البحث في إيصالات الضرائب (رمز ${response.status}).`);
    err.statusCode = 502;
    throw err;
  }

  const data = await response.json().catch(() => ({}));
  return {
    receipts: Array.isArray(data.receipts) ? data.receipts : [],
    metadata: data.metadata ?? null,
    httpStatus: response.status,
  };
}

async function getLocalUnresolvedErrorsForDate(dateStr) {
  const targetDate = dateStr ? String(dateStr).trim().slice(0, 10) : getTodayDateString();
  const { startDate, endDateNextDay } = normalizeDateRange(targetDate, targetDate);

  const [etaPool, resubmittedList] = await Promise.all([
    getEtaPool(),
    getResubmittedReceipts(),
  ]);

  const resubmittedDocNos = new Set(
    resubmittedList.map((r) => cleanField(r.docNoEta)).filter(Boolean)
  );

  const req = createEtaRequest(etaPool);
  req.input("fromStart", sql.Date, startDate);
  req.input("toNextDay", sql.Date, endDateNextDay);

  const res = await req.query(`
    WITH RankedErr AS (
      SELECT
        id,
        Doc_no_ETA AS docNoEta,
        CONVERT(varchar(10), [Date], 23) AS [date],
        Branch_Code AS branchCode,
        Total AS total,
        details,
        uuid,
        submissionId,
        ROW_NUMBER() OVER (PARTITION BY Doc_no_ETA ORDER BY id DESC) AS rn
      FROM dbo.receipts_err WITH (NOLOCK)
      WHERE [Date] >= @fromStart AND [Date] < @toNextDay
        AND details IS NOT NULL AND DATALENGTH(details) > 0
        AND Doc_no_ETA NOT IN (
          SELECT DISTINCT Doc_no_ETA
          FROM dbo.receipts WITH (NOLOCK)
          WHERE [Date] >= @fromStart AND [Date] < @toNextDay
            AND Doc_no_ETA IS NOT NULL
        )
    )
    SELECT id, docNoEta, [date], branchCode, total, details, uuid, submissionId
    FROM RankedErr
    WHERE rn = 1
    ORDER BY id DESC;
  `);

  return (res.recordset || [])
    .filter((r) => {
      const doc = cleanField(r.docNoEta);
      return doc && !resubmittedDocNos.has(doc);
    })
    .map((r) => ({
      receiptNumber: cleanField(r.docNoEta),
      uuid: cleanField(r.uuid),
      submissionUuid: cleanField(r.submissionId),
      dateTimeIssued: String(r.date ?? startDate),
      totalAmount: Number(r.total ?? 0),
      status: "Invalid",
      posSerialNumber: "",
      branchCode: r.branchCode !== null && r.branchCode !== undefined ? Number(r.branchCode) : null,
      source: "local_err",
      errors: [{ message: getShortErrorReason(r.details) }],
    }));
}

/**
 * استعلام الإيصالات الحديثة من نقطة /api/v1/receipts/recent حسب الحالة (Valid / Invalid / الكل).
 */
export async function getRecentReceiptsByStatus({
  status = null,
  pageNo = 1,
  pageSize = 100,
} = {}) {
  const token = await getCachedEtaAccessToken();
  const safePageNo = Math.max(1, Number(pageNo) || 1);
  const safePageSize = Math.min(100, Math.max(1, Number(pageSize) || 100));

  const params = new URLSearchParams({
    PageNo: String(safePageNo),
    PageSize: String(safePageSize),
  });
  if (status && status !== "all") {
    params.set("Status", status);
  }
  if (status !== "Invalid") {
    params.set("Direction", "Submitted");
  }

  const response = await etaFetchWithRetry(
    `${etaConfig.baseUrl}/api/v1/receipts/recent?${params.toString()}`,
    {
      method: "GET",
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/json",
      },
    }
  );

  // ETA returns 404 when Status=Invalid has no matching recent records
  if (response.status === 404) {
    return {
      receipts: [],
      metadata: { totalCount: 0, totalPages: 1 },
      httpStatus: 404,
    };
  }

  if (!response.ok) {
    const err = new Error(`تعذر جلب الإيصالات الحديثة من الضرائب (رمز ${response.status}).`);
    err.statusCode = 502;
    throw err;
  }

  const data = await response.json().catch(() => ({}));
  return {
    receipts: Array.isArray(data.receipts) ? data.receipts : [],
    metadata: data.metadata ?? null,
    httpStatus: response.status,
  };
}

/**
 * توحيد جلب جميع الإيصالات الحية من ETA (Valid + Invalid) مع حساب الإحصائيات والفلترة بالتاريخ (توقيت القاهرة UTC+2).
 */
export async function getAllEtaReceipts({
  status = "all",
  date = null,
  page = 1,
  pageSize = 100,
  includeLocalErr = false,
} = {}) {
  const safePage = Math.max(1, Number(page) || 1);
  const safePageSize = Math.min(100, Math.max(1, Number(pageSize) || 100));
  const cleanDate = date ? String(date).trim().slice(0, 10) : null;
  const shouldIncludeLocalErr = includeLocalErr === true;

  const cacheKey = `all-receipts:${status}:${cleanDate ?? "recent"}:${safePage}:${safePageSize}:${shouldIncludeLocalErr}`;
  return withLiveCacheAndDedup(cacheKey, async () => {
    const needValid = status === "all" || status === "Valid";
    const needInvalid = status === "all" || status === "Invalid";

    const validRes = needValid
      ? cleanDate
        ? await searchEtaReceiptsByCairoDate({ date: cleanDate, pageNo: safePage, pageSize: safePageSize })
        : await getRecentReceiptsByStatus({ status: "Valid", pageNo: safePage, pageSize: safePageSize })
      : { receipts: [], metadata: null };

    const invalidEtaRes = needInvalid
      ? await getInvalidSubmissionsFromEta({ date: cleanDate, pageNo: 1, pageSize: 50 })
      : { receipts: [], totalSubmissions: 0 };

    const localErrList =
      needInvalid && shouldIncludeLocalErr
        ? await getLocalUnresolvedErrorsForDate(cleanDate || getTodayDateString())
        : [];

  let etaInvalid = invalidEtaRes.receipts || [];
  if (cleanDate && etaInvalid.length > 0) {
    const { dateTimeIssuedFrom, dateTimeIssuedTo } = toCairoUtcBounds(cleanDate);
    etaInvalid = etaInvalid.filter((r) => {
      const ts = String(r.dateTimeIssued || r.dateTimeReceived || "");
      return ts >= dateTimeIssuedFrom && ts <= dateTimeIssuedTo;
    });
  }

  const etaValid = (validRes.receipts || []).map((r) => ({ ...r, source: "eta_live" }));

  const seenInvalidNumbers = new Set(
    etaInvalid.map((r) => cleanField(r.receiptNumber)).filter(Boolean)
  );
  const mergedLocalErr = localErrList.filter(
    (r) => !seenInvalidNumbers.has(cleanField(r.receiptNumber))
  );

  const combined = [...etaInvalid, ...mergedLocalErr, ...etaValid].sort((a, b) =>
    String(b.dateTimeIssued ?? "").localeCompare(String(a.dateTimeIssued ?? ""))
  );

  let valid = 0;
  let invalid = 0;
  let other = 0;

  const receipts = combined.map((r) => {
    const st = String(r.status ?? "").trim();
    const stLower = st.toLowerCase();
    if (stLower === "valid") valid++;
    else if (stLower === "invalid" || stLower === "rejected") invalid++;
    else other++;

    const parsedNum = parseReceiptNumber(r.receiptNumber);

    return {
      receiptNumber: String(r.receiptNumber ?? ""),
      uuid: String(r.uuid ?? ""),
      submissionUuid: String(r.submissionUuid ?? ""),
      dateTimeIssued: String(r.dateTimeIssued ?? ""),
      totalAmount: Number(r.totalAmount ?? 0),
      status: st || "Unknown",
      posSerialNumber: String(r.posSerialNumber ?? ""),
      branchCode: r.branchCode ?? parsedNum.branchCode ?? null,
      source: r.source || "eta_live",
      errors: Array.isArray(r.errors) ? r.errors : r.errors ? [r.errors] : [],
    };
  });

  const metadata = {
    validTotalCount: Number(validRes.metadata?.totalCount ?? etaValid.length),
    invalidTotalCount: etaInvalid.length + mergedLocalErr.length,
    totalPages: Number(validRes.metadata?.totalPages ?? 1),
    pageNo: safePage,
    pageSize: safePageSize,
  };

    return {
      receipts,
      counts: {
        valid,
        invalid,
        other,
        total: receipts.length,
      },
      metadata,
    };
  });
}

/**
 * تصدير الإيصالات المرفوضة (ETA Live + SQL المحلي) ليوم محدد بصيغة Excel (.xlsx).
 */
export async function exportInvalidReceiptsExcel(dateStr, includeLocalErr = false) {
  const targetDate = dateStr ? String(dateStr).trim().slice(0, 10) : getTodayDateString();
  const data = await getAllEtaReceipts({
    status: "Invalid",
    date: targetDate,
    page: 1,
    pageSize: 100,
    includeLocalErr: includeLocalErr === true,
  });

  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("الإيصالات المرفوضة", {
    views: [{ rightToLeft: true }],
  });

  sheet.columns = [
    { header: "رقم الإيصال (Doc_no_ETA)", key: "receiptNumber", width: 30 },
    { header: "الفرع (Branch_Code)", key: "branchCode", width: 16 },
    { header: "التاريخ", key: "date", width: 22 },
    { header: "الإجمالي", key: "totalAmount", width: 16 },
    { header: "المصدر (ETA Live / SQL Err)", key: "source", width: 22 },
    { header: "سبب الرفض", key: "reason", width: 48 },
    { header: "UUID", key: "uuid", width: 66 },
  ];

  const headerRow = sheet.getRow(1);
  headerRow.font = { bold: true };
  headerRow.alignment = { vertical: "middle", horizontal: "center" };

  for (const r of data.receipts) {
    const reasonText =
      (r.errors || [])
        .map((e) => (e?.code ? `[${e.code}] ${e.message || e.error || ""}` : e?.message || e?.error || ""))
        .filter(Boolean)
        .join(" | ") || "—";

    sheet.addRow({
      receiptNumber: r.receiptNumber,
      branchCode: r.branchCode !== null && r.branchCode !== undefined ? r.branchCode : "—",
      date: r.dateTimeIssued ? String(r.dateTimeIssued).slice(0, 19).replace("T", " ") : targetDate,
      totalAmount: Number(r.totalAmount ?? 0),
      source: r.source === "local_err" ? "SQL Err" : "ETA Live",
      reason: reasonText,
      uuid: r.uuid || "—",
    });
  }

  return {
    workbook,
    filename: `eta-invalid-${targetDate}.xlsx`,
  };
}
