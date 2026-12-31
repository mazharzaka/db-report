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
import {
  readStep2DayCache,
  saveStep2DayResult,
  saveStep2PeriodResult,
  acknowledgeStep2DayUpdate,
  mergeTargetedRecheckIntoCache,
  readSyncMeta,
} from "./step2Cache.js";
import {
  getPeriodUtcBounds,
  getPeriodIdForTimeStr,
  isTransientUnverifiedReceipt,
} from "./step2Periods.js";

let tokenCache = null;

const LIVE_CACHE_TTL_MS = 60 * 1000;
const STEP2_VALID_UUID_CACHE_TTL_MS = 15 * 60 * 1000;
const ETA_FETCH_TIMEOUT_MS = 30 * 1000;
const etaLiveCache = new Map();
const etaInFlight = new Map();
const step2ValidUuidCache = new Map(); // lowercase uuid -> { receipt, expiresAt }

function getCachedValidReceipt(uuid) {
  const key = cleanField(uuid).toLowerCase();
  if (!key) return null;
  const entry = step2ValidUuidCache.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    step2ValidUuidCache.delete(key);
    return null;
  }
  return entry.receipt;
}

function setCachedValidReceipt(uuid, receipt) {
  const key = cleanField(uuid).toLowerCase();
  if (!key || !receipt) return;
  step2ValidUuidCache.set(key, {
    receipt,
    expiresAt: Date.now() + STEP2_VALID_UUID_CACHE_TTL_MS,
  });
}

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
async function etaFetchWithRetry(url, options = {}, maxRetries = 3, timeoutMs = ETA_FETCH_TIMEOUT_MS) {
  const backoffs = [1000, 2000, 4000];

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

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

async function withLiveCacheAndDedup(cacheKey, fn, { skipCacheIf } = {}) {
  const cached = etaLiveCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.value;
  }
  if (etaInFlight.has(cacheKey)) {
    return etaInFlight.get(cacheKey);
  }

  const promise = (async () => {
    const value = await fn();
    if (!skipCacheIf || !skipCacheIf(value)) {
      etaLiveCache.set(cacheKey, {
        expiresAt: Date.now() + LIVE_CACHE_TTL_MS,
        value,
      });
    }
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

const ZERO_RECEIPT_2026_BRANCH_CODES = new Set([14, 1004, 1027]);

function formatBranchDisplayName(aname, ename) {
  const a = cleanField(aname);
  const e = cleanField(ename);
  if (a && e && a !== e && /[\u0600-\u06FF]/.test(a) && !/[\u0600-\u06FF]/.test(e)) {
    return `${e} (${a})`;
  }
  return a || e;
}

async function buildBranchNameMap(mainPool, etaPool) {
  const [branchsRes, pcPosRes] = await Promise.all([
    createRequest(mainPool)
      .query(`
        SELECT Code AS branchCode, Aname AS aname, EName AS ename
        FROM dbo.Branchs WITH (NOLOCK)
        WHERE Code IS NOT NULL;
      `)
      .catch(() => ({ recordset: [] })),
    createEtaRequest(etaPool)
      .query(`
        SELECT Branch_Code AS branchCode, pc_name AS pcName, stop
        FROM dbo.PC_Pos WITH (NOLOCK)
        ORDER BY CASE WHEN (stop = 0 OR stop IS NULL) THEN 0 ELSE 1 END, id ASC;
      `)
      .catch(() => ({ recordset: [] })),
  ]);

  const nameByBranch = new Map();
  for (const r of branchsRes.recordset || []) {
    if (r.branchCode === null || r.branchCode === undefined) continue;
    const code = Number(r.branchCode);
    const name = formatBranchDisplayName(r.aname, r.ename);
    if (name && !nameByBranch.has(code)) {
      nameByBranch.set(code, name);
    }
  }

  for (const r of pcPosRes.recordset || []) {
    if (r.branchCode === null || r.branchCode === undefined) continue;
    const code = Number(r.branchCode);
    const name = cleanField(r.pcName);
    if (name && !nameByBranch.has(code)) {
      nameByBranch.set(code, name);
    }
  }

  return nameByBranch;
}

/**
 * قائمة الفروع الموحدة (بدون تكرار) من Branchs (أساسي) و PC_Pos و POS_Post لقائمة الفلترة.
 */
export async function getEtaBranchFilters() {
  const [etaPool, mainPool] = await Promise.all([getEtaPool(), getPool()]);

  const [nameByBranch, posBranchRes] = await Promise.all([
    buildBranchNameMap(mainPool, etaPool),
    createRequest(mainPool)
      .query(`
        SELECT DISTINCT Branch_Code AS branchCode
        FROM dbo.POS_Post WITH (NOLOCK)
        WHERE Branch_Code IS NOT NULL;
      `)
      .catch(() => ({ recordset: [] })),
  ]);

  const branchMap = new Map();
  for (const [code, name] of nameByBranch.entries()) {
    branchMap.set(code, {
      branchCode: code,
      branchName: name,
      isExcludedZeroReceipt: ZERO_RECEIPT_2026_BRANCH_CODES.has(code),
    });
  }

  for (const r of posBranchRes.recordset || []) {
    if (r.branchCode === null || r.branchCode === undefined) continue;
    const code = Number(r.branchCode);
    if (!branchMap.has(code)) {
      branchMap.set(code, {
        branchCode: code,
        branchName: `فرع ${code}`,
        isExcludedZeroReceipt: ZERO_RECEIPT_2026_BRANCH_CODES.has(code),
      });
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
 * مطابقة الإيصالات على مستوى كل فرع لنطاق تاريخ محدد (POS_Post مقابل dbo.receipts فقط) بصف واحد فقط لكل فرع.
 */
export async function getBranchReconciliation(input = {}) {
  const opts = typeof input === "string" ? { date: input } : (input || {});
  const yesterday = getCairoYesterdayYmd();
  const rawFrom = opts.fromDate || opts.date || yesterday;
  const rawTo = opts.toDate || opts.date || rawFrom;

  const { startDate, endDate, endDateNextDay } = normalizeDateRange(rawFrom, rawTo);

  const filterBranchCode =
    opts.branchCode !== undefined &&
    opts.branchCode !== null &&
    String(opts.branchCode).trim() !== "" &&
    String(opts.branchCode).trim().toLowerCase() !== "all"
      ? Number(opts.branchCode)
      : null;

  const hasBranchFilter = filterBranchCode !== null && Number.isInteger(filterBranchCode);
  const cacheKey = `branch-recon-sql:${startDate}:${endDate}:${filterBranchCode ?? "all"}`;

  return withLiveCacheAndDedup(cacheKey, async () => {
    const [etaPool, mainPool] = await Promise.all([getEtaPool(), getPool()]);

    const posReq = createRequest(mainPool);
    posReq.input("fromStart", sql.Date, startDate);
    posReq.input("toNextDay", sql.Date, endDateNextDay);
    if (hasBranchFilter) posReq.input("branchCode", sql.Int, filterBranchCode);

    const recReq = createEtaRequest(etaPool);
    recReq.input("fromStart", sql.Date, startDate);
    recReq.input("toNextDay", sql.Date, endDateNextDay);
    if (hasBranchFilter) recReq.input("branchCode", sql.Int, filterBranchCode);

    const [posRes, recRes, nameByBranch] = await Promise.all([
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
            ${hasBranchFilter ? "AND Branch_Code = @branchCode" : ""}
          ORDER BY Doc_Date DESC, Doc_NO DESC;
        `)
        .catch(() => ({ recordset: [] })),
      recReq.query(`
        SELECT DISTINCT
          Branch_Code AS branchCode,
          CONVERT(varchar(10), [Date], 23) AS docDate,
          Doc_no AS docNo
        FROM dbo.receipts WITH (NOLOCK)
        WHERE [Date] >= @fromStart AND [Date] < @toNextDay
          ${hasBranchFilter ? "AND Branch_Code = @branchCode" : ""};
      `),
      buildBranchNameMap(mainPool, etaPool),
    ]);

    const branchMap = new Map();
    const getOrInit = (code) => {
      const num = Number(code);
      if (!branchMap.has(num)) {
        branchMap.set(num, {
          branchCode: num,
          branchName: nameByBranch.get(num) || `فرع ${num}`,
          isExcludedZeroReceipt: ZERO_RECEIPT_2026_BRANCH_CODES.has(num),
          posCount: 0,
          acceptedCount: 0,
          rejectedCount: 0,
          diff: 0,
          status: "ok",
          rejectedReceipts: [],
          missingReceipts: [],
          problemReceipts: [],
        });
      }
      return branchMap.get(num);
    };

    const dedupPosMap = new Map();
    for (const r of posRes.recordset || []) {
      if (r.branchCode === null || r.branchCode === undefined) continue;
      const bCode = Number(r.branchCode);
      const key = `${bCode}::${cleanField(r.docDate)}::${cleanField(r.docNo)}`;
      if (!dedupPosMap.has(key)) {
        dedupPosMap.set(key, r);
        const entry = getOrInit(bCode);
        entry.posCount += 1;
      }
    }

    const acceptedKeys = new Set();
    for (const r of recRes.recordset || []) {
      if (r.branchCode === null || r.branchCode === undefined) continue;
      const bCode = Number(r.branchCode);
      const key = `${bCode}::${cleanField(r.docDate)}::${cleanField(r.docNo)}`;
      if (!acceptedKeys.has(key)) {
        acceptedKeys.add(key);
        const entry = getOrInit(bCode);
        entry.acceptedCount += 1;
      }
    }

    for (const [posKey, r] of dedupPosMap.entries()) {
      if (acceptedKeys.has(posKey)) continue;
      const bCode = Number(r.branchCode);
      const entry = getOrInit(bCode);
      const dateStr = r.invTime
        ? `${cleanField(r.docDate)} ${cleanField(r.invTime)}`
        : cleanField(r.docDate);
      const netAmount = Number(r.netAmount ?? 0);
      const taxAmount = Number(r.taxAmount ?? 0);
      const totalAmount = Number(r.totalAmount || r.netAmount || 0);
      const cashier = cleanField(r.cashier) || null;
      const terminal = cleanField(r.terminal) || null;
      const docNo = cleanField(r.docNo);

      entry.missingReceipts.push({
        docNo,
        date: dateStr,
        netAmount,
        taxAmount,
        totalAmount,
        cashier,
        terminal,
      });

      entry.problemReceipts.push({
        docNo,
        receiptNumber: null,
        date: dateStr,
        totalAmount,
        netAmount,
        taxAmount,
        cashier,
        terminal,
        type: "missing",
        statusLabel: "لم يُرسل / غير موجود في dbo.receipts",
        reason: "الفاتورة موجودة في POS_Post ولم تصل إلى dbo.receipts",
      });
    }

    let branches = Array.from(branchMap.values())
      .map((entry) => {
        entry.diff = entry.posCount - entry.acceptedCount;
        if (entry.diff === 0) {
          entry.status = "ok";
        } else if (entry.diff < 0) {
          entry.status = "eta_extra";
        } else {
          entry.status = "missing";
        }

        entry.missingReceipts.sort((a, b) =>
          String(b.date ?? "").localeCompare(String(a.date ?? ""))
        );
        entry.problemReceipts.sort((a, b) =>
          String(b.date ?? "").localeCompare(String(a.date ?? ""))
        );

        return entry;
      })
      .sort((a, b) => {
        const rank = (s) => (s === "missing" ? 0 : s === "eta_extra" ? 1 : 2);
        if (rank(a.status) !== rank(b.status)) return rank(a.status) - rank(b.status);
        return Math.abs(b.diff) - Math.abs(a.diff) || a.branchCode - b.branchCode;
      });

    if (hasBranchFilter) {
      branches = branches.filter((b) => b.branchCode === filterBranchCode);
    }

    const activeBranches = branches.filter((b) => !b.isExcludedZeroReceipt);
    const excludedBranches = branches.filter((b) => b.isExcludedZeroReceipt);

    const totalPos = activeBranches.reduce((s, b) => s + b.posCount, 0);
    const totalAccepted = activeBranches.reduce((s, b) => s + b.acceptedCount, 0);
    const totalMissing = activeBranches.reduce((s, b) => s + b.missingReceipts.length, 0);
    const excludedPosCount = excludedBranches.reduce((s, b) => s + b.posCount, 0);
    const excludedMissingCount = excludedBranches.reduce(
      (s, b) => s + b.missingReceipts.length,
      0
    );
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
        source: "local_sql",
        totalPos,
        totalAccepted,
        totalRejected: 0,
        totalMissing,
        excludedBranchesCount: excludedBranches.length,
        excludedPosCount,
        excludedMissingCount,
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

async function getCachedEtaAccessToken({ timeoutMs = ETA_FETCH_TIMEOUT_MS, maxRetries = 3 } = {}) {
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

  const response = await etaFetchWithRetry(
    tokenUrl,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        posserial: posSerial,
        pososversion: "windows",
      },
      body: body.toString(),
    },
    maxRetries,
    timeoutMs
  );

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

function addDaysYmd(ymd, deltaDays) {
  const [y, m, d] = String(ymd).split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  return dt.toISOString().slice(0, 10);
}

function toCairoIsoWindowMs(ymd, hour = 0, minute = 0, second = 0) {
  const [y, m, d] = String(ymd).split("-").map(Number);
  // Cairo is UTC+2 -> subtract 2h for UTC epoch ms
  return Date.UTC(y, m - 1, d, hour - 2, minute, second, 0);
}

function parseEtaErrDetails(detailsRaw) {
  const raw = String(detailsRaw ?? "").trim();
  if (!raw) return { code: null, message: "خطأ غير محدد في receipts_err" };
  try {
    const parsed = JSON.parse(raw);
    const errObj = parsed?.error || parsed;
    const list = Array.isArray(errObj?.details) ? errObj.details : [];
    if (list.length > 0) {
      const first = list[0];
      const code = cleanField(first?.code) || null;
      const msgParts = list
        .map((d) => [d?.code ? `[${d.code}]` : "", d?.message || "", d?.propertyPath ? `(${d.propertyPath})` : ""].filter(Boolean).join(" "))
        .filter(Boolean);
      return {
        code,
        message: msgParts.join(" | ") || String(errObj?.message || raw),
      };
    }
    return {
      code: cleanField(errObj?.code) || null,
      message: cleanField(errObj?.message) || raw,
    };
  } catch {
    const codeMatch = raw.match(/\b(CF\d+|CV\d+|ER\d+)\b/i);
    return {
      code: codeMatch ? codeMatch[1].toUpperCase() : null,
      message: raw.slice(0, 400),
    };
  }
}

async function fetchValidLiveReceiptsForWindow(fromDate, toDate) {
  const windowStartMs = toCairoIsoWindowMs(fromDate, 0, 0, 0);
  // Include early hours of toDate + 1 (until 06:00 Cairo) for Cairo UTC+2 cutoff
  const nextDayYmd = addDaysYmd(toDate, 1);
  const windowEndMs = toCairoIsoWindowMs(nextDayYmd, 6, 0, 0);
  const stopOlderMs = toCairoIsoWindowMs(addDaysYmd(fromDate, -1), 0, 0, 0);

  const collected = [];
  const maxPages = 8;

  for (let pageNo = 1; pageNo <= maxPages; pageNo++) {
    const res = await getRecentReceiptsByStatus({
      status: "Valid",
      pageNo,
      pageSize: 100,
    });
    const list = Array.isArray(res.receipts) ? res.receipts : [];
    if (list.length === 0) break;

    let oldestInPageMs = Infinity;
    for (const r of list) {
      const issuedMs = Date.parse(String(r.dateTimeIssued || r.dateTimeReceived || ""));
      if (!Number.isNaN(issuedMs)) {
        if (issuedMs < oldestInPageMs) oldestInPageMs = issuedMs;
        if (issuedMs >= windowStartMs && issuedMs <= windowEndMs) {
          collected.push({
            receiptNumber: cleanField(r.receiptNumber),
            uuid: cleanField(r.uuid),
            dateTimeIssued: String(r.dateTimeIssued || ""),
            issuedMs,
            totalAmount: Number(r.totalAmount ?? 0),
            posSerialNumber: cleanField(r.posSerialNumber),
            status: cleanField(r.status) || "Valid",
          });
        }
      }
    }

    const totalPages = Number(res.metadata?.totalPages ?? 1);
    if (pageNo >= totalPages || oldestInPageMs < stopOlderMs) {
      break;
    }
  }

  return collected;
}

/**
 * فحص ما قبل الإرسال (المرحلة A & B): مطابقة النواقص مع ETA_Live (Valid) ومع receipts_err بدون أي تعديل.
 */
export async function checkBeforeRetry({ branchCode, fromDate, toDate } = {}) {
  const bCode = Number(branchCode);
  if (!Number.isInteger(bCode) || bCode <= 0) {
    const err = new Error("كود الفرع (branchCode) غير صالح.");
    err.statusCode = 400;
    throw err;
  }

  const yesterday = getCairoYesterdayYmd();
  const rawFrom = fromDate || yesterday;
  const rawTo = toDate || rawFrom;
  const { startDate, endDate, endDateNextDay } = normalizeDateRange(rawFrom, rawTo);

  const [etaPool, mainPool] = await Promise.all([getEtaPool(), getPool()]);

  const posReq = createRequest(mainPool);
  posReq.input("branchCode", sql.Int, bCode);
  posReq.input("fromStart", sql.Date, startDate);
  posReq.input("toNextDay", sql.Date, endDateNextDay);

  const recReq = createEtaRequest(etaPool);
  recReq.input("branchCode", sql.Int, bCode);
  recReq.input("fromStart", sql.Date, startDate);
  recReq.input("toNextDay", sql.Date, endDateNextDay);

  const errReq = createEtaRequest(etaPool);
  errReq.input("branchCode", sql.Int, bCode);
  errReq.input("fromStart", sql.Date, startDate);
  errReq.input("toNextDay", sql.Date, endDateNextDay);

  const pcReq = createEtaRequest(etaPool);
  pcReq.input("branchCode", sql.Int, bCode);

  const [posRes, recRes, errRes, pcRes, nameByBranch, liveValidList] = await Promise.all([
    posReq.query(`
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
      WHERE Branch_Code = @branchCode
        AND Doc_Date >= @fromStart AND Doc_Date < @toNextDay
        AND (Void IS NULL OR Void <> 1)
      ORDER BY Doc_Date ASC, TRY_CAST(Doc_NO AS BIGINT) ASC, Doc_NO ASC;
    `).catch(async () => {
      // Fallback for SQL Server versions/rows without TRY_CAST ordering
      const r2 = createRequest(mainPool);
      r2.input("branchCode", sql.Int, bCode);
      r2.input("fromStart", sql.Date, startDate);
      r2.input("toNextDay", sql.Date, endDateNextDay);
      return r2.query(`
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
        WHERE Branch_Code = @branchCode
          AND Doc_Date >= @fromStart AND Doc_Date < @toNextDay
          AND (Void IS NULL OR Void <> 1);
      `);
    }),
    recReq.query(`
      SELECT DISTINCT
        CONVERT(varchar(10), [Date], 23) AS docDate,
        Doc_no AS docNo
      FROM dbo.receipts WITH (NOLOCK)
      WHERE Branch_Code = @branchCode
        AND [Date] >= @fromStart AND [Date] < @toNextDay;
    `),
    errReq.query(`
      SELECT
        id,
        Doc_no AS docNo,
        Doc_no_ETA AS docNoEta,
        CONVERT(varchar(10), [Date], 23) AS docDate,
        details
      FROM dbo.receipts_err WITH (NOLOCK)
      WHERE Branch_Code = @branchCode
        AND [Date] >= @fromStart AND [Date] < @toNextDay
      ORDER BY id DESC;
    `),
    pcReq.query(`
      SELECT id, code, pc_name, posserial, stop, type, Group_id
      FROM dbo.PC_Pos WITH (NOLOCK)
      WHERE Branch_Code = @branchCode
      ORDER BY CASE WHEN (stop = 0 OR stop IS NULL) THEN 0 ELSE 1 END, id ASC;
    `),
    buildBranchNameMap(mainPool, etaPool),
    fetchValidLiveReceiptsForWindow(startDate, endDate).catch(() => []),
  ]);

  const acceptedKeys = new Set(
    (recRes.recordset || []).map((r) => `${cleanField(r.docDate)}::${cleanField(r.docNo)}`)
  );

  // Deduplicate POS_Post missing docs
  const missingDocs = [];
  const seenMissing = new Set();
  for (const r of posRes.recordset || []) {
    const dDate = cleanField(r.docDate);
    const dNo = cleanField(r.docNo);
    const key = `${dDate}::${dNo}`;
    if (acceptedKeys.has(key) || seenMissing.has(key)) continue;
    seenMissing.add(key);
    missingDocs.push({
      docNo: dNo,
      docDate: dDate,
      invTime: cleanField(r.invTime),
      dateStr: r.invTime ? `${dDate} ${cleanField(r.invTime)}` : dDate,
      netAmount: Number(r.netAmount ?? 0),
      taxAmount: Number(r.taxAmount ?? 0),
      totalAmount: Number(r.totalAmount || r.netAmount || 0),
      cashier: cleanField(r.cashier) || null,
      terminal: cleanField(r.terminal) || null,
    });
  }

  // Collect all POS serials configured for this branch
  const pcRows = pcRes.recordset || [];
  const serialSet = new Set();
  for (const p of pcRows) {
    const rawS = cleanField(p.posserial).toLowerCase();
    const normS = normalizeBranchPosSerial(bCode, p.posserial).toLowerCase();
    if (rawS) serialSet.add(rawS);
    if (normS) serialSet.add(normS);
  }

  // Index receipts_err by docDate::docNo (latest error row wins)
  const errMap = new Map();
  for (const e of errRes.recordset || []) {
    const key = `${cleanField(e.docDate)}::${cleanField(e.docNo)}`;
    if (!errMap.has(key)) {
      errMap.set(key, e);
    }
  }

  const usedLiveUuids = new Set();
  const items = [];

  for (const m of missingDocs) {
    const docWindowStart = toCairoIsoWindowMs(m.docDate, 0, 0, 0);
    const docWindowEnd = toCairoIsoWindowMs(addDaysYmd(m.docDate, 1), 6, 0, 0);

    // 1) Match against ETA_Live Valid receipts by POS Serial + Date Window + Total Amount (±0.05)
    let matchedLive = null;
    for (const live of liveValidList) {
      if (usedLiveUuids.has(live.uuid)) continue;
      const liveSerial = live.posSerialNumber.toLowerCase();
      const serialMatches = serialSet.size === 0 || serialSet.has(liveSerial);
      if (!serialMatches) continue;
      if (live.issuedMs < docWindowStart || live.issuedMs > docWindowEnd) continue;
      if (Math.abs(live.totalAmount - m.totalAmount) <= 0.05) {
        matchedLive = live;
        usedLiveUuids.add(live.uuid);
        break;
      }
    }

    if (matchedLive) {
      items.push({
        ...m,
        status: "EXISTS_ON_ETA_LIVE",
        errorCode: null,
        errorDetails: null,
        diagnosis: "موجود فعلاً ومقبول (Valid) على منظومة الضرائب — مستثنى من الإرسال",
        matchedLive,
        errId: null,
      });
      continue;
    }

    // 2) Check receipts_err
    const errRow = errMap.get(`${m.docDate}::${m.docNo}`);
    if (errRow) {
      const parsedErr = parseEtaErrDetails(errRow.details);
      const isCf317 = parsedErr.code === "CF317";
      items.push({
        ...m,
        status: isCf317 ? "REJECTED_CF317" : "REJECTED_OTHER",
        errorCode: parsedErr.code || "ETA_ERR",
        errorDetails: parsedErr.message,
        diagnosis: isCf317
          ? "سيريال الجهاز غير مطابق (CF317) — راجع posserial في PC_Pos وطابقه بالبورتال قبل الإرسال"
          : parsedErr.message,
        matchedLive: null,
        errId: String(errRow.id),
      });
      continue;
    }

    // 3) Missing everywhere -> safe for retry
    items.push({
      ...m,
      status: "MISSING_EVERYWHERE",
      errorCode: null,
      errorDetails: null,
      diagnosis: "لم يُرسل من POS_Post — جاهز للإرسال الآمن",
      matchedLive: null,
      errId: null,
    });
  }

  const excludedOnLiveCount = items.filter((i) => i.status === "EXISTS_ON_ETA_LIVE").length;
  const cf317Count = items.filter((i) => i.status === "REJECTED_CF317").length;
  const otherRejectedCount = items.filter((i) => i.status === "REJECTED_OTHER").length;
  const rejectedCount = cf317Count + otherRejectedCount;
  const readyToSendCount = items.filter((i) => i.status === "MISSING_EVERYWHERE").length;
  const remainingCount = items.length - excludedOnLiveCount;

  const banner =
    excludedOnLiveCount > 0
      ? `تم استثناء ${excludedOnLiveCount} إيصال موجود فعلاً على المنظومة، والباقي ${remainingCount} يحتاجون إجراء`
      : `تم فحص ${items.length} إيصال مفقود — ${readyToSendCount} جاهز للإرسال الآمن${rejectedCount > 0 ? `، و${rejectedCount} مرفوض مسبقاً في سجل الأخطاء` : ""}`;

  return {
    branchCode: bCode,
    branchName: nameByBranch.get(bCode) || `فرع ${bCode}`,
    fromDate: startDate,
    toDate: endDate,
    pcPosSerials: pcRows.map((p) => ({
      pcName: cleanField(p.pc_name),
      posSerial: normalizeBranchPosSerial(bCode, p.posserial),
      rawPosSerial: cleanField(p.posserial),
      stop: Boolean(p.stop),
      groupId: cleanField(p.Group_id),
    })),
    summary: {
      totalMissing: items.length,
      excludedOnLiveCount,
      rejectedCount,
      cf317Count,
      otherRejectedCount,
      readyToSendCount,
    },
    banner,
    items,
  };
}

function round5(val) {
  return Math.round((Number(val) || 0) * 100000) / 100000;
}

function toEtaDateTimeIssuedZ(docDate, invTime) {
  // POS_Post Inv_Time is Cairo local time (UTC+2); convert to UTC Z string
  const [y, m, d] = String(docDate).split("-").map(Number);
  const [hh, mm, ss] = String(invTime || "12:00:00").split(":").map((n) => Number(n) || 0);
  const utcMs = Date.UTC(y, m - 1, d, hh - 2, mm, ss);
  return new Date(utcMs).toISOString().replace(/\.\d{3}Z$/, "Z");
}

function invalidateBranchReconCache() {
  for (const key of etaLiveCache.keys()) {
    if (key.startsWith("branch-recon-sql:")) {
      etaLiveCache.delete(key);
    }
  }
}

/**
 * المرحلة C: الإرسال الآمن للإيصالات المصنفة MISSING_EVERYWHERE فقط (يدعم dryRun: true للمعاينة).
 */
export async function safeRetryMissingReceipts({
  branchCode,
  fromDate,
  toDate,
  docNos = null,
  dryRun = true,
} = {}) {
  const bCode = Number(branchCode);
  const isDryRun = dryRun !== false;

  const checkResult = await checkBeforeRetry({ branchCode: bCode, fromDate, toDate });
  const requestedSet =
    Array.isArray(docNos) && docNos.length > 0
      ? new Set(docNos.map((d) => cleanField(d)))
      : null;

  const safeTargets = checkResult.items.filter(
    (item) =>
      item.status === "MISSING_EVERYWHERE" &&
      (!requestedSet || requestedSet.has(item.docNo))
  );

  if (safeTargets.length === 0) {
    return {
      branchCode: bCode,
      branchName: checkResult.branchName,
      dryRun: isDryRun,
      totalTargeted: 0,
      acceptedCount: 0,
      rejectedCount: 0,
      results: [],
      message: "لا توجد إيصالات جاهزة للإرسال الآمن (MISSING_EVERYWHERE).",
    };
  }

  const [etaPool, mainPool] = await Promise.all([getEtaPool(), getPool()]);
  const pcPos = await fetchActivePosForBranch(etaPool, bCode, "", true);
  if (!pcPos) {
    const err = new Error(`لا يوجد جهاز مفعل (stop = 0) في PC_Pos للفرع ${bCode}.`);
    err.statusCode = 400;
    throw err;
  }

  const pcPosSerial = normalizeBranchPosSerial(bCode, pcPos.posserial);
  const clientId = cleanField(pcPos.client_id);
  const clientSecret = cleanField(pcPos.client_secret);
  const posOsVersion = cleanField(pcPos.pososversion) || "windows";
  const receiptType = cleanField(pcPos.type) || "SC";

  if (!pcPosSerial || !clientId || !clientSecret) {
    const err = new Error(`بيانات اعتماد PC_Pos للفرع ${bCode} غير مكتملة.`);
    err.statusCode = 400;
    throw err;
  }

  // Load latest valid receipt template + default seller + ItemCode map from ETA_WEB_Dream_park
  const tplReq = createEtaRequest(etaPool);
  tplReq.input("branchCode", sql.Int, bCode);
  const [tplRes, etaBranchRes, etaItemsRes] = await Promise.all([
    tplReq.query(`
      SELECT TOP 1 uuid, [JSON]
      FROM dbo.receipts WITH (NOLOCK)
      WHERE Branch_Code = @branchCode
      ORDER BY id DESC;
    `),
    createEtaRequest(etaPool).query(`
      SELECT TOP 1 Name, BranchID, TaxRegistrationID, governate, regionCity, street, buildingNumber, ActivityCode
      FROM dbo.Branches WITH (NOLOCK)
      ORDER BY ID ASC;
    `),
    createEtaRequest(etaPool).query(`
      SELECT InternalCode, ItemCode, ItemType, unitType
      FROM dbo.Items WITH (NOLOCK);
    `),
  ]);

  let templateJson = null;
  let previousUUID = "";
  if (tplRes.recordset?.[0]) {
    previousUUID = cleanField(tplRes.recordset[0].uuid);
    try {
      const parsed = JSON.parse(String(tplRes.recordset[0].JSON || ""));
      templateJson = Array.isArray(parsed?.receipts) ? parsed.receipts[0] : parsed;
    } catch {
      templateJson = null;
    }
  }

  const etaBranch = etaBranchRes.recordset?.[0] || {};
  const defaultSeller = templateJson?.seller || {
    rin: cleanField(etaBranch.TaxRegistrationID) || "204978807",
    companyTradeName: cleanField(etaBranch.Name) || "مدينة دريم لاند للملاهي",
    branchCode: cleanField(etaBranch.BranchID) || "0",
    branchAddress: {
      country: "EG",
      governate: cleanField(etaBranch.governate) || "Giza",
      regionCity: cleanField(etaBranch.regionCity) || "Giza",
      street: cleanField(etaBranch.street) || "EG",
      buildingNumber: cleanField(etaBranch.buildingNumber) || "1",
      postalCode: "1",
      floor: "1",
      room: "1",
      landmark: "1",
      additionalInformation: "EG",
    },
    deviceSerialNumber: pcPosSerial,
    activityCode: cleanField(etaBranch.ActivityCode) || "5914",
  };
  defaultSeller.deviceSerialNumber = pcPosSerial;

  const itemCodeMap = new Map();
  for (const it of etaItemsRes.recordset || []) {
    const ic = cleanField(it.InternalCode);
    if (ic && cleanField(it.ItemCode)) {
      itemCodeMap.set(ic, {
        itemCode: cleanField(it.ItemCode),
        itemType: cleanField(it.ItemType) || "EGS",
        unitType: cleanField(it.unitType) || "EA",
      });
    }
  }

  let accessToken = null;
  if (!isDryRun) {
    const tokenAttempt = await requestBranchToken({
      clientId,
      clientSecret,
      posSerial: pcPosSerial,
      posOsVersion,
    });
    if (!tokenAttempt.ok || !tokenAttempt.accessToken) {
      const err = new Error(
        `فشل استخراج توكن الضرائب للفرع ${bCode} (رمز ${tokenAttempt.status}${tokenAttempt.errorCode ? ` - ${tokenAttempt.errorCode}` : ""}).`
      );
      err.statusCode = 502;
      throw err;
    }
    accessToken = tokenAttempt.accessToken;
  }

  const branchPrefix = cleanField(checkResult.branchName).replace(/[^A-Za-z0-9_-]/g, "") || `Branch${bCode}`;
  const results = [];
  let acceptedCount = 0;
  let rejectedCount = 0;

  for (const target of safeTargets) {
    const posHdrReq = createRequest(mainPool);
    posHdrReq.input("branchCode", sql.Int, bCode);
    posHdrReq.input("docDate", sql.Date, target.docDate);
    posHdrReq.input("docNo", sql.VarChar(50), target.docNo);

    const posItmReq = createRequest(mainPool);
    posItmReq.input("branchCode", sql.Int, bCode);
    posItmReq.input("docDate", sql.Date, target.docDate);
    posItmReq.input("docNo", sql.VarChar(50), target.docNo);

    const [hdrRes, itmRes] = await Promise.all([
      posHdrReq.query(`
        SELECT TOP 1
          Doc_NO, CONVERT(varchar(10), Doc_Date, 23) AS docDate,
          CONVERT(varchar(8), Inv_Time, 108) AS invTime,
          ISNULL(TotalInv, 0) AS TotalInv,
          ISNULL(Sels_Tax, 0) AS Sels_Tax,
          ISNULL(serves_tax, 0) AS serves_tax,
          ISNULL(ENTtax, 0) AS ENTtax,
          ISNULL(TotalDesc, 0) AS TotalDesc,
          ISNULL(NetOfInv, 0) AS NetOfInv,
          ISNULL(Cash, 0) AS Cash,
          ISNULL(Visa, 0) AS Visa
        FROM dbo.POS_Post WITH (NOLOCK)
        WHERE Branch_Code = @branchCode AND Doc_Date = @docDate AND Doc_NO = @docNo
          AND (Void IS NULL OR Void <> 1);
      `),
      posItmReq.query(`
        SELECT
          item_Code, item_name,
          ISNULL(Item_Qunt, 1) AS Item_Qunt,
          ISNULL(Item_Price, 0) AS Item_Price,
          ISNULL(TotalInv, 0) AS TotalInv,
          ISNULL(item_Sels_Tax, 0) AS item_Sels_Tax,
          ISNULL(item_Sels_Tax_P, 14) AS item_Sels_Tax_P,
          ISNULL(item_Serves_Tax, 0) AS item_Serves_Tax,
          ISNULL(ENTtax, 0) AS ENTtax,
          ISNULL(Disc_item_val, 0) AS Disc_item_val,
          ISNULL(NetOfInv, 0) AS NetOfInv
        FROM dbo.Pos_item_post WITH (NOLOCK)
        WHERE Branch_Code = @branchCode AND Doc_Date = @docDate AND Doc_NO = @docNo
          AND (Void_item IS NULL OR Void_item <> 1);
      `),
    ]);

    const hdr = hdrRes.recordset?.[0];
    if (!hdr) {
      results.push({
        docNo: target.docNo,
        docDate: target.docDate,
        status: "skipped",
        reason: "الفاتورة غير موجودة في POS_Post أو ملغاة.",
      });
      continue;
    }

    const lineRows = itmRes.recordset || [];
    const itemData = (lineRows.length > 0
      ? lineRows
      : [
          {
            item_Code: "2001",
            item_name: "F&B Item",
            Item_Qunt: 1,
            Item_Price: hdr.TotalInv,
            TotalInv: hdr.TotalInv,
            item_Sels_Tax: hdr.Sels_Tax,
            item_Sels_Tax_P: 14,
            item_Serves_Tax: hdr.serves_tax,
            ENTtax: hdr.ENTtax,
            Disc_item_val: hdr.TotalDesc,
            NetOfInv: hdr.NetOfInv,
          },
        ]
    ).map((it) => {
      const codeStr = cleanField(it.item_Code) || "2001";
      const mapped = itemCodeMap.get(codeStr);
      const qty = Math.max(0.00001, Number(it.Item_Qunt ?? 1));
      const unitPrice = round5(Number(it.Item_Price ?? 0));
      const totalSale = round5(qty * unitPrice);
      const discVal = round5(Number(it.Disc_item_val ?? 0));
      const netSale = round5(totalSale - discVal);
      const vatAmt = round5(Number(it.item_Sels_Tax ?? 0));
      const vatRate = Number(it.item_Sels_Tax_P ?? (vatAmt > 0 ? 14 : 0));
      const servAmt = round5(Number(it.item_Serves_Tax ?? 0));
      const entAmt = round5(Number(it.ENTtax ?? 0));
      const lineTotal = round5(netSale + vatAmt + servAmt + entAmt);

      const taxableItems = [];
      if (vatAmt > 0 || vatRate > 0) {
        taxableItems.push({
          taxType: "T1",
          amount: vatAmt,
          subType: "V009",
          rate: vatRate,
        });
      }
      if (servAmt > 0) {
        taxableItems.push({
          taxType: "T9",
          amount: servAmt,
          subType: "ST01",
          rate: 0,
        });
      }
      if (taxableItems.length === 0) {
        taxableItems.push({ taxType: "T1", amount: 0, subType: "V001", rate: 0 });
      }

      return {
        internalCode: codeStr,
        description: cleanField(it.item_name) || "Item",
        itemType: mapped?.itemType || "EGS",
        itemCode: mapped?.itemCode || "EG-204978807-2001",
        unitType: mapped?.unitType || "EA",
        quantity: round5(qty),
        unitPrice,
        netSale,
        totalSale,
        total: lineTotal,
        commercialDiscountData: discVal > 0 ? [{ amount: discVal, description: "Discount" }] : [],
        itemDiscountData: [],
        valueDifference: 0.0,
        taxableItems,
      };
    });

    const totalSales = round5(itemData.reduce((s, i) => s + i.totalSale, 0));
    const totalCommercialDiscount = round5(
      itemData.reduce((s, i) => s + i.commercialDiscountData.reduce((ds, d) => ds + d.amount, 0), 0)
    );
    const netAmount = round5(itemData.reduce((s, i) => s + i.netSale, 0));
    const totalT1 = round5(
      itemData.reduce(
        (s, i) => s + i.taxableItems.filter((t) => t.taxType === "T1").reduce((ts, t) => ts + t.amount, 0),
        0
      )
    );
    const totalT9 = round5(
      itemData.reduce(
        (s, i) => s + i.taxableItems.filter((t) => t.taxType === "T9").reduce((ts, t) => ts + t.amount, 0),
        0
      )
    );
    const totalAmount = round5(itemData.reduce((s, i) => s + i.total, 0));
    const receiptNumber = `${branchPrefix}_${bCode}_${target.docDate}_${target.docNo}`;

    const receiptObj = {
      header: {
        dateTimeIssued: toEtaDateTimeIssuedZ(hdr.docDate, hdr.invTime),
        receiptNumber,
        uuid: "",
        previousUUID,
        referenceOldUUID: "",
        currency: "EGP",
        exchangeRate: 0,
        orderdeliveryMode: "FC",
      },
      documentType: {
        receiptType,
        typeVersion: "1.2",
      },
      seller: defaultSeller,
      buyer: {
        type: "P",
        id: "",
        name: "Cash",
        mobileNumber: "",
        paymentNumber: "",
      },
      itemData,
      totalSales,
      totalCommercialDiscount,
      totalItemsDiscount: 0,
      extraReceiptDiscountData: [],
      netAmount,
      feesAmount: 0,
      totalAmount,
      taxTotals: [
        { taxType: "T1", amount: totalT1 },
        { taxType: "T9", amount: totalT9 },
      ],
      paymentMethod: Number(hdr.Visa ?? 0) > 0 && Number(hdr.Cash ?? 0) <= 0 ? "V" : "C",
      adjustment: 0,
    };

    const newUuid = computeEtaReceiptUuid(receiptObj);
    receiptObj.header.uuid = newUuid;

    if (isDryRun) {
      acceptedCount += 1;
      results.push({
        docNo: target.docNo,
        docDate: target.docDate,
        receiptNumber,
        uuid: newUuid,
        totalAmount,
        status: "dry_run_ready",
        message: "جاهز للإرسال (معاينة تجريبية Dry-Run — لم يتم الإرسال الفعلي)",
      });
      continue;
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
    const acceptedDocs = Array.isArray(submitJson.acceptedDocuments) ? submitJson.acceptedDocuments : [];
    const rejectedDocs = Array.isArray(submitJson.rejectedDocuments) ? submitJson.rejectedDocuments : [];

    if (submitRes.ok && acceptedDocs.length > 0 && rejectedDocs.length === 0) {
      acceptedCount += 1;
      previousUUID = newUuid;
      await recordResubmittedReceipt({
        id: `safe_${bCode}_${target.docDate}_${target.docNo}`,
        docNoEta: receiptNumber,
        branchCode: bCode,
        newUuid,
        submissionId,
        resubmittedAt: new Date().toISOString(),
      });
      results.push({
        docNo: target.docNo,
        docDate: target.docDate,
        receiptNumber,
        uuid: newUuid,
        submissionId,
        totalAmount,
        status: "accepted",
        message: "تم الإرسال ✅",
      });
    } else {
      rejectedCount += 1;
      const errMsg =
        rejectedDocs[0]?.error?.message ||
        submitJson?.error?.message ||
        `HTTP ${submitRes.status}`;
      results.push({
        docNo: target.docNo,
        docDate: target.docDate,
        receiptNumber,
        uuid: newUuid,
        submissionId,
        totalAmount,
        status: "rejected",
        message: errMsg,
      });
    }
  }

  if (!isDryRun && acceptedCount > 0) {
    invalidateBranchReconCache();
  }

  return {
    branchCode: bCode,
    branchName: checkResult.branchName,
    dryRun: isDryRun,
    totalTargeted: safeTargets.length,
    acceptedCount,
    rejectedCount,
    results,
  };
}

function round2(val) {
  return Math.round((Number(val) || 0) * 100) / 100;
}

function toCairoDateYmd(isoStr) {
  const ms = Date.parse(String(isoStr ?? ""));
  if (Number.isNaN(ms)) return null;
  const cairo = new Date(ms + 2 * 60 * 60 * 1000);
  return cairo.toISOString().slice(0, 10);
}

async function step2FetchJson(
  token,
  pathWithQuery,
  {
    timeoutMs = 15_000,
    maxRetries = 2,
    backoffMs = 2_000,
    retryOnTimeout = true,
    retry404 = false,
    retry500 = true,
    telemetry = null,
  } = {}
) {
  if (telemetry) telemetry.totalCalls += 1;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(`${etaConfig.baseUrl}${pathWithQuery}`, {
        method: "GET",
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/json",
        },
        cache: "no-store",
        signal: controller.signal,
      });
      const json = await res.json().catch(() => null);

      if (res.ok) {
        if (telemetry && attempt > 0) telemetry.recoveredOnRetryCount += 1;
        return { ok: res.ok, status: res.status, json };
      }

      if (telemetry && attempt === 0 && res.status === 500) {
        telemetry.http500Count += 1;
      }

      const shouldRetry =
        attempt < maxRetries &&
        (res.status === 429 ||
          res.status === 502 ||
          res.status === 503 ||
          res.status === 504 ||
          (retry404 && res.status === 404) ||
          (retry500 && res.status === 500));

      if (!shouldRetry) {
        return { ok: res.ok, status: res.status, json };
      }

      const waitMs =
        res.status === 429
          ? Math.max(backoffMs, parseRetryAfterMs(res.headers.get("retry-after")))
          : backoffMs;
      await sleep(waitMs);
    } catch (err) {
      if (telemetry && attempt === 0) telemetry.timeoutOrSocketCount += 1;
      if (attempt < maxRetries && retryOnTimeout && isRetryableNetworkError(err)) {
        await sleep(backoffMs);
        continue;
      }
      return { ok: false, status: -1, json: null };
    } finally {
      clearTimeout(timer);
    }
  }
  return { ok: false, status: -1, json: null };
}

function parseStep2LocalErrDetails(rawDetails) {
  const raw = String(rawDetails ?? "").trim();
  if (!raw) {
    return { errorCodes: [], errorMessage: "", hasDetails: false };
  }
  try {
    const parsed = JSON.parse(raw);
    const errObj = parsed?.error || parsed;
    const detailsArr = Array.isArray(errObj?.details) ? errObj.details : [];
    if (detailsArr.length > 0) {
      const codes = [...new Set(detailsArr.map((d) => cleanField(d?.code)).filter(Boolean))];
      const messages = detailsArr
        .map((d) => {
          const code = cleanField(d?.code);
          const msg = cleanField(d?.message);
          const prop = cleanField(d?.propertyPath);
          return [code ? `[${code}]` : "", msg, prop ? `(${prop})` : ""].filter(Boolean).join(" ");
        })
        .filter(Boolean);
      return {
        errorCodes: codes,
        errorMessage: messages.join(" | ") || cleanField(errObj?.message) || raw.slice(0, 300),
        hasDetails: true,
      };
    }
    const code = cleanField(errObj?.code);
    return {
      errorCodes: code ? [code] : [],
      errorMessage: cleanField(errObj?.message) || raw.slice(0, 300),
      hasDetails: true,
    };
  } catch {
    const matches = raw.match(/\b(CF\d+|CV\d+|ER\d+|Rule\d+)\b/gi) || [];
    const codes = [...new Set(matches.map((m) => m.toUpperCase()))];
    return {
      errorCodes: codes,
      errorMessage: raw.slice(0, 300),
      hasDetails: true,
    };
  }
}

function parseStep2LocalErrJsonMeta(rawJson) {
  const raw = String(rawJson ?? "").trim();
  if (!raw) return { totalAmount: null, posSerial: null, dateTimeIssued: null };
  try {
    const parsed = JSON.parse(raw);
    const rec =
      Array.isArray(parsed?.receipts) && parsed.receipts.length > 0 ? parsed.receipts[0] : parsed;
    const totalAmount =
      rec?.totalAmount !== undefined && rec?.totalAmount !== null ? Number(rec.totalAmount) : null;
    const posSerial = cleanField(rec?.seller?.deviceSerialNumber) || null;
    const dateTimeIssued = cleanField(rec?.header?.dateTimeIssued) || null;
    return { totalAmount, posSerial, dateTimeIssued };
  } catch {
    return { totalAmount: null, posSerial: null, dateTimeIssued: null };
  }
}

function normalizeStep2EtaErrors(rawErrors) {
  if (!Array.isArray(rawErrors)) return [];
  const out = [];
  for (const step of rawErrors) {
    const stepId = step?.stepId !== undefined ? String(step.stepId) : null;
    const stepName = cleanField(step?.stepName) || null;
    const stepNameAr = cleanField(step?.stepNameAr) || null;
    const errObj = step?.error;
    if (!errObj) {
      if (step?.code || step?.message) {
        out.push({
          stepId,
          stepName,
          stepNameAr,
          errorCode: cleanField(step.code) || null,
          code: cleanField(step.code) || null,
          message: cleanField(step.message) || "",
          messageAr: cleanField(step.messageAr) || "",
        });
      }
      continue;
    }
    const parentCode = cleanField(errObj.errorCode) || null;
    const inner = Array.isArray(errObj.innerError) ? errObj.innerError : [];
    if (inner.length > 0) {
      for (const item of inner) {
        out.push({
          stepId,
          stepName,
          stepNameAr,
          errorCode: parentCode,
          code: cleanField(item.errorCode) || parentCode,
          message: cleanField(item.error) || cleanField(errObj.error) || "",
          messageAr: cleanField(item.errorAr) || cleanField(errObj.errorAr) || "",
        });
      }
    } else {
      out.push({
        stepId,
        stepName,
        stepNameAr,
        errorCode: parentCode,
        code: parentCode,
        message: cleanField(errObj.error) || "",
        messageAr: cleanField(errObj.errorAr) || "",
      });
    }
  }
  return out;
}

function resolveStep2BranchCode(receiptNumber, posSerialNumber, branchCodesBySerial) {
  const parsed = parseReceiptNumber(receiptNumber);
  if (parsed.branchCode !== null && Number.isInteger(parsed.branchCode)) {
    return parsed.branchCode;
  }
  const serialKey = cleanField(posSerialNumber).toUpperCase();
  if (serialKey && branchCodesBySerial.has(serialKey)) {
    const codes = branchCodesBySerial.get(serialKey);
    if (codes.length > 0) return codes[0];
  }
  return null;
}

async function fetchStep2SearchWindow(
  token,
  fromIso,
  toIso,
  telemetry = null,
  maxPages = 25,
  {
    timeoutMs = 5_000,
    maxRetries = 1,
    backoffMs = 800,
    deadlineMs = Infinity,
    upstreamFailures = null,
  } = {}
) {
  const receipts = [];
  let totalPages = 1;
  for (let pageNo = 1; pageNo <= totalPages && pageNo <= maxPages; pageNo++) {
    const remainingMs = deadlineMs - Date.now();
    if (remainingMs <= 500) break;
    if (pageNo > 1) await sleep(400);
    const callTimeout = Math.max(500, Math.min(timeoutMs, remainingMs));
    const params = new URLSearchParams({
      DateTimeIssuedFrom: fromIso,
      DateTimeIssuedTo: toIso,
      PageNo: String(pageNo),
      PageSize: "100",
    });
    const res = await step2FetchJson(token, `/api/v1/receipts/search?${params.toString()}`, {
      timeoutMs: callTimeout,
      maxRetries: remainingMs > callTimeout + backoffMs ? maxRetries : 0,
      backoffMs,
      retryOnTimeout: true,
      retry500: true,
      telemetry,
    });
    if (res.status === 404) {
      break;
    }
    if (!res.ok) {
      if (Array.isArray(upstreamFailures)) {
        upstreamFailures.push({
          endpoint: "/api/v1/receipts/search",
          status: res.status,
          message:
            res.json?.message ||
            (res.status === -1 ? "Timeout or socket error" : `HTTP ${res.status}`),
        });
      }
      break;
    }
    const pageReceipts = Array.isArray(res.json?.receipts) ? res.json.receipts : [];
    receipts.push(...pageReceipts);
    if (res.json?.metadata) {
      totalPages = Math.max(1, Number(res.json.metadata.totalPages ?? 1));
    } else {
      break;
    }
  }
  return receipts;
}

/**
 * الخطوة 2 (للقراءة فقط): فحص بورتال الضرائب (Valid مقابل Async Invalid) ليوم محدد مع تنفيذ متسلسل (concurrency=1, 400ms delay, 2 retries)
 * أو إعادة فحص مستهدفة لمجموعة UUIDs فقط عبر معامل uuids.
 */
export async function getStep2PortalAudit({
  date = null,
  branchCode = null,
  uuids = null,
  force = false,
  ack = false,
  fromBackgroundSync = false,
} = {}) {
  const rawDate = date ? String(date).trim().slice(0, 10) : getCairoYesterdayYmd();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(rawDate)) {
    const err = new Error("صيغة التاريخ (date) غير صالحة. المتوقع YYYY-MM-DD.");
    err.statusCode = 400;
    throw err;
  }

  const filterBranchCode =
    branchCode !== undefined &&
    branchCode !== null &&
    String(branchCode).trim() !== "" &&
    String(branchCode).trim().toLowerCase() !== "all"
      ? Number(branchCode)
      : null;

  const hasBranchFilter = filterBranchCode !== null && Number.isInteger(filterBranchCode) && filterBranchCode > 0;

  // Parse optional targeted UUIDs list for fast re-check of unverifiedLocalReceipts only
  const rawUuidList = Array.isArray(uuids)
    ? uuids
    : typeof uuids === "string" && uuids.trim()
      ? uuids.split(",")
      : [];
  const seenReqUuids = new Set();
  const normalizedUuids = [];
  for (const item of rawUuidList) {
    const cleaned = cleanField(item);
    if (!/^[0-9a-fA-F-]{8,128}$/.test(cleaned)) continue;
    const key = cleaned.toLowerCase();
    if (seenReqUuids.has(key)) continue;
    seenReqUuids.add(key);
    normalizedUuids.push(cleaned);
    if (normalizedUuids.length >= 100) break;
  }

  // Targeted Re-Check Fast Path (bypasses full-day search & cache)
  if (normalizedUuids.length > 0) {
    const targetDate = rawDate;
    const nextDate = addDaysYmd(targetDate, 1);
    const fromWindow = addDaysYmd(targetDate, -2);
    const afterNext = addDaysYmd(targetDate, 2);

    const [etaPool, mainPool] = await Promise.all([getEtaPool(), getPool()]);
    const recTargetReq = createEtaRequest(etaPool);
    recTargetReq.input("targetDate", sql.Date, targetDate);
    recTargetReq.input("nextDate", sql.Date, nextDate);

    const errRecentReq = createEtaRequest(etaPool);
    errRecentReq.input("fromWindow", sql.Date, fromWindow);
    errRecentReq.input("afterNext", sql.Date, afterNext);

    const [nameByBranch, pcPosRes, recTargetRes, errRecentRes] = await Promise.all([
      buildBranchNameMap(mainPool, etaPool),
      createEtaRequest(etaPool).query(`
        SELECT Branch_Code AS branchCode, posserial
        FROM dbo.PC_Pos WITH (NOLOCK)
        ORDER BY CASE WHEN (stop = 0 OR stop IS NULL) THEN 0 ELSE 1 END, id ASC;
      `),
      recTargetReq.query(`
        SELECT
          Branch_Code AS branchCode,
          Doc_no AS docNo,
          Doc_no_ETA AS docNoEta,
          uuid,
          submissionId,
          Total AS total
        FROM dbo.receipts WITH (NOLOCK)
        WHERE [Date] >= @targetDate AND [Date] < @nextDate;
      `),
      errRecentReq.query(`
        SELECT DISTINCT Doc_no_ETA AS docNoEta, uuid
        FROM dbo.receipts_err WITH (NOLOCK)
        WHERE [Date] >= @fromWindow AND [Date] < @afterNext;
      `),
    ]);

    const branchCodesBySerial = new Map();
    for (const r of pcPosRes.recordset || []) {
      if (r.branchCode === null || r.branchCode === undefined) continue;
      const code = Number(r.branchCode);
      const rawSerial = cleanField(r.posserial);
      const normSerial = normalizeBranchPosSerial(code, rawSerial);
      for (const s of [normSerial, rawSerial]) {
        if (!s) continue;
        const upper = s.toUpperCase();
        if (!branchCodesBySerial.has(upper)) branchCodesBySerial.set(upper, []);
        if (!branchCodesBySerial.get(upper).includes(code)) {
          branchCodesBySerial.get(upper).push(code);
        }
      }
    }

    const getBranchName = (code) => {
      if (code === null || code === undefined) return "غير معروف";
      return nameByBranch.get(Number(code)) || `فرع ${code}`;
    };

    const localRowByUuid = new Map();
    for (const r of recTargetRes.recordset || []) {
      const u = cleanField(r.uuid).toLowerCase();
      if (u && seenReqUuids.has(u)) {
        localRowByUuid.set(u, r);
      }
    }

    const localErrDocSet = new Set();
    const localErrUuidSet = new Set();
    for (const r of errRecentRes.recordset || []) {
      const d = cleanField(r.docNoEta);
      const u = cleanField(r.uuid).toLowerCase();
      if (d) localErrDocSet.add(d);
      if (u) localErrUuidSet.add(u);
    }

    const recheckStartMs = Date.now();
    let tokenError = null;
    const token = await getCachedEtaAccessToken({ timeoutMs: 5_000, maxRetries: 1 }).catch(
      (err) => {
        tokenError = err;
        return null;
      }
    );
    const upstreamFailures = [];
    if (!token) {
      upstreamFailures.push({
        endpoint: "/connect/token",
        status: Number(tokenError?.statusCode) || -1,
        message: tokenError?.message || "ETA token request failed or timed out",
      });
    }
    const telemetry = {
      totalCalls: 0,
      http500Count: 0,
      timeoutOrSocketCount: 0,
      recoveredOnRetryCount: 0,
    };

    const resolvedValid = [];
    const resolvedInvalid = [];
    const stillUnverified = [];
    let validCacheHits = 0;
    let madeLiveCall = false;

    for (let i = 0; i < normalizedUuids.length; i++) {
      const targetUuid = normalizedUuids[i];
      const cached = getCachedValidReceipt(targetUuid);
      if (cached) {
        validCacheHits += 1;
        const row = localRowByUuid.get(targetUuid.toLowerCase()) || null;
        const bCode = cached.branchCode ?? (row?.branchCode !== null && row?.branchCode !== undefined ? Number(row.branchCode) : null);
        resolvedValid.push({
          docNo: cached.docNo ?? (row?.docNo !== null && row?.docNo !== undefined ? String(row.docNo) : null),
          receiptNumber: cached.receiptNumber || cleanField(row?.docNoEta),
          branchCode: bCode,
          branchName: getBranchName(bCode),
          posSerialNumber: cached.posSerialNumber || "",
          uuid: cached.uuid || targetUuid,
          submissionUuid: cached.submissionUuid || cleanField(row?.submissionId),
          dateTimeIssued: cached.dateTimeIssued || "",
          totalAmount: round2(cached.totalAmount ?? row?.total ?? 0),
          status: "Valid",
        });
        continue;
      }

      if (!token) {
        const row = localRowByUuid.get(targetUuid.toLowerCase()) || null;
        const docNoEta = cleanField(row?.docNoEta);
        const parsedNum = parseReceiptNumber(docNoEta);
        const bCodeLocal =
          row?.branchCode !== null && row?.branchCode !== undefined
            ? Number(row.branchCode)
            : parsedNum.branchCode;
        stillUnverified.push({
          docNo:
            parsedNum.docNo ||
            (row?.docNo !== null && row?.docNo !== undefined ? String(row.docNo) : null),
          receiptNumber: docNoEta || targetUuid,
          uuid: targetUuid,
          submissionId: cleanField(row?.submissionId),
          branchCode: bCodeLocal,
          branchName: getBranchName(bCodeLocal),
          totalAmount:
            row?.total !== null && row?.total !== undefined ? round2(row.total) : null,
          receiptDetailsHttpStatus: -1,
          submissionDetailsHttpStatus: 0,
          inLocalReceipts: Boolean(row),
        });
        continue;
      }

      if (madeLiveCall) await sleep(400);
      madeLiveCall = true;
      const row = localRowByUuid.get(targetUuid.toLowerCase()) || null;
      const docNoEta = cleanField(row?.docNoEta);
      const submissionId = cleanField(row?.submissionId);
      const parsedNum = parseReceiptNumber(docNoEta);
      const bCodeLocal =
        row?.branchCode !== null && row?.branchCode !== undefined
          ? Number(row.branchCode)
          : parsedNum.branchCode;

      const receiptDetRes = await step2FetchJson(
        token,
        `/api/v1/receipts/${encodeURIComponent(targetUuid)}/details`,
        {
          timeoutMs: 10_000,
          maxRetries: 2,
          backoffMs: 2_000,
          retryOnTimeout: true,
          retry500: true,
          telemetry,
        }
      );

      if (receiptDetRes.ok && receiptDetRes.json?.receipt) {
        const rec = receiptDetRes.json.receipt;
        const rn = cleanField(rec.receiptNumber) || docNoEta;
        const parsedRn = parseReceiptNumber(rn);
        const posSerial = cleanField(
          rec.seller?.deviceSerialNumber || receiptDetRes.json.deviceSerialNumber
        );
        const bCode = resolveStep2BranchCode(rn, posSerial, branchCodesBySerial) ?? bCodeLocal;
        const status = cleanField(rec.status) || (rec.longId ? "Valid" : "Unknown");
        if (status.toLowerCase() === "valid") {
          const validItem = {
            docNo:
              parsedRn.docNo ||
              (row?.docNo !== null && row?.docNo !== undefined ? String(row.docNo) : null),
            receiptNumber: rn,
            branchCode: bCode,
            branchName: getBranchName(bCode),
            posSerialNumber: normalizeBranchPosSerial(bCode, posSerial),
            uuid: cleanField(rec.uuid) || targetUuid,
            submissionUuid: cleanField(receiptDetRes.json.submissionUuid || submissionId),
            dateTimeIssued: cleanField(receiptDetRes.json.dateTimeIssued || rec.dateTimeIssued),
            totalAmount: round2(rec.totalAmount ?? row?.total ?? 0),
            status: "Valid",
          };
          setCachedValidReceipt(validItem.uuid, validItem);
          resolvedValid.push(validItem);
          continue;
        }
      }

      let subDetRes = { ok: false, status: 0, json: null };
      let resolvedViaSub = false;
      if ((receiptDetRes.status === 404 || receiptDetRes.status === 500) && submissionId) {
        await sleep(400);
        subDetRes = await step2FetchJson(
          token,
          `/api/v1/receiptsubmissions/${encodeURIComponent(submissionId)}/details?PageNo=1&PageSize=20`,
          {
            timeoutMs: 10_000,
            maxRetries: 2,
            backoffMs: 2_000,
            retryOnTimeout: true,
            retry404: true,
            retry500: true,
            telemetry,
          }
        );
        if (subDetRes.ok && Array.isArray(subDetRes.json?.receipts)) {
          const matched =
            subDetRes.json.receipts.find(
              (r) =>
                cleanField(r.uuid).toLowerCase() === targetUuid.toLowerCase() ||
                (docNoEta && cleanField(r.receiptNumber) === docNoEta)
            ) || subDetRes.json.receipts[0];
          if (matched) {
            const rn = cleanField(matched.receiptNumber) || docNoEta;
            const parsedRn = parseReceiptNumber(rn);
            const posSerial = cleanField(
              matched.deviceSerialNumber || subDetRes.json.deviceSerialNumber
            );
            const bCode = resolveStep2BranchCode(rn, posSerial, branchCodesBySerial) ?? bCodeLocal;
            const recUuid = cleanField(matched.uuid) || targetUuid;
            const status = cleanField(matched.status) || "Unknown";

            if (status.toLowerCase() !== "valid") {
              resolvedInvalid.push({
                docNo: parsedRn.docNo,
                receiptNumber: rn,
                branchCode: bCode,
                posSerialNumber: normalizeBranchPosSerial(bCode, posSerial),
                uuid: recUuid,
                submissionUuid: submissionId,
                dateTimeIssued: cleanField(matched.dateTimeIssued),
                dateTimeReceived: cleanField(
                  matched.dateTimeReceived || subDetRes.json.dateTimeReceived
                ),
                totalAmount: round2(matched.totalAmount ?? row?.total ?? 0),
                status,
                errors: normalizeStep2EtaErrors(matched.errors),
                inLocalReceipts: Boolean(row),
                inLocalReceiptsErr:
                  localErrUuidSet.has(recUuid.toLowerCase()) || localErrDocSet.has(rn),
              });
            } else {
              const validItem = {
                docNo: parsedRn.docNo,
                receiptNumber: rn,
                branchCode: bCode,
                branchName: getBranchName(bCode),
                posSerialNumber: normalizeBranchPosSerial(bCode, posSerial),
                uuid: recUuid,
                submissionUuid: submissionId,
                dateTimeIssued: cleanField(matched.dateTimeIssued),
                totalAmount: round2(matched.totalAmount ?? row?.total ?? 0),
                status: "Valid",
              };
              setCachedValidReceipt(validItem.uuid, validItem);
              resolvedValid.push(validItem);
            }
            resolvedViaSub = true;
          }
        }
      }

      if (!resolvedViaSub) {
        stillUnverified.push({
          docNo:
            parsedNum.docNo ||
            (row?.docNo !== null && row?.docNo !== undefined ? String(row.docNo) : null),
          receiptNumber: docNoEta || targetUuid,
          uuid: targetUuid,
          submissionId,
          branchCode: bCodeLocal,
          branchName: getBranchName(bCodeLocal),
          totalAmount:
            row?.total !== null && row?.total !== undefined ? round2(row.total) : null,
          receiptDetailsHttpStatus: receiptDetRes.status,
          submissionDetailsHttpStatus: subDetRes.status,
          inLocalReceipts: Boolean(row),
        });
      }
    }

    const durationMs = Date.now() - recheckStartMs;
    const etaUpstreamError =
      upstreamFailures.length > 0
        ? {
            endpoint: upstreamFailures[0].endpoint,
            status: upstreamFailures[0].status,
            message: upstreamFailures[0].message,
            failures: upstreamFailures,
          }
        : null;

    const targetedResult = {
      date: targetDate,
      targetedRecheck: true,
      requestedUuidsCount: normalizedUuids.length,
      resolvedValid,
      resolvedInvalid,
      stillUnverified,
      meta: {
        mode: "READ_ONLY",
        recheckedCount: normalizedUuids.length,
        resolvedValidCount: resolvedValid.length,
        resolvedInvalidCount: resolvedInvalid.length,
        stillUnverifiedCount: stillUnverified.length,
        validCacheHits,
        durationMs,
        elapsedMs: durationMs,
        etaUpstreamError,
        httpTelemetry: telemetry,
      },
    };

    if (!hasBranchFilter) {
      mergeTargetedRecheckIntoCache(targetDate, targetedResult);
    }

    return targetedResult;
  }

  // Cache-first fast path for full-day audit (unless ?force=1)
  if (!hasBranchFilter && !force) {
    let cachedDay = readStep2DayCache(rawDate);
    if (cachedDay && cachedDay.data) {
      if (ack && cachedDay.hasNewUpdate) {
        cachedDay = acknowledgeStep2DayUpdate(rawDate) || cachedDay;
      }
      const syncMeta = readSyncMeta();
      return {
        ...cachedDay.data,
        meta: {
          ...(cachedDay.data.meta || {}),
          cache: {
            hit: true,
            status: cachedDay.status,
            schemaVersion: cachedDay.schemaVersion || 1,
            isLegacy: Boolean(cachedDay.isLegacy),
            updatedAt: cachedDay.updatedAt,
            lastAttemptAt: cachedDay.lastAttemptAt,
            lastSuccessAt: cachedDay.lastSuccessAt ?? null,
            lastAttemptStatus: cachedDay.lastAttemptStatus,
            hasNewUpdate: Boolean(cachedDay.hasNewUpdate),
            lastSyncRunAt: syncMeta.lastSyncRunAt,
            syncStatus: syncMeta.syncStatus,
            periods: Array.isArray(cachedDay.periods) ? cachedDay.periods : null,
          },
        },
      };
    }
  }

  const cacheKey = `step2-portal-audit:${rawDate}:${hasBranchFilter ? filterBranchCode : "all"}`;
  if (force) {
    etaLiveCache.delete(cacheKey);
  }

  const freshResult = await withLiveCacheAndDedup(
    cacheKey,
    async () => {
    const auditStartMs = Date.now();
    const BACKFILL_BUDGET_MS = 15_000;
    const SEARCH_BUDGET_MS = 6_000;
    const OVERALL_SOFT_LIMIT_MS = 17_000;
    let validCacheHits = 0;
    const upstreamFailures = [];

    const targetDate = rawDate;
    const prevDate = addDaysYmd(targetDate, -1);
    const nextDate = addDaysYmd(targetDate, 1);
    const fromWindow = addDaysYmd(targetDate, -2);
    const afterNext = addDaysYmd(targetDate, 2);

    let tokenError = null;
    const [etaPool, mainPool, token] = await Promise.all([
      getEtaPool(),
      getPool(),
      getCachedEtaAccessToken({ timeoutMs: 5_000, maxRetries: 1 }).catch((err) => {
        tokenError = err;
        return null;
      }),
    ]);

    if (!token) {
      upstreamFailures.push({
        endpoint: "/connect/token",
        status: Number(tokenError?.statusCode) || -1,
        message: tokenError?.message || "ETA token request failed or timed out",
      });
    }

    // 1. Metadata & Local SQL queries (WITH (NOLOCK) strictly read-only)
    const recTargetReq = createEtaRequest(etaPool);
    recTargetReq.input("targetDate", sql.Date, targetDate);
    recTargetReq.input("nextDate", sql.Date, nextDate);
    if (hasBranchFilter) recTargetReq.input("branchCode", sql.Int, filterBranchCode);

    const recRecentReq = createEtaRequest(etaPool);
    recRecentReq.input("fromWindow", sql.Date, fromWindow);
    recRecentReq.input("afterNext", sql.Date, afterNext);

    const errTargetReq = createEtaRequest(etaPool);
    errTargetReq.input("targetDate", sql.Date, targetDate);
    errTargetReq.input("nextDate", sql.Date, nextDate);
    if (hasBranchFilter) errTargetReq.input("branchCode", sql.Int, filterBranchCode);

    const errFallbackReq = createEtaRequest(etaPool);
    errFallbackReq.input("targetDate", sql.Date, targetDate);
    errFallbackReq.input("nextDate", sql.Date, nextDate);
    if (hasBranchFilter) errFallbackReq.input("branchCode", sql.Int, filterBranchCode);

    const errRecentReq = createEtaRequest(etaPool);
    errRecentReq.input("fromWindow", sql.Date, fromWindow);
    errRecentReq.input("afterNext", sql.Date, afterNext);

    const [
      nameByBranch,
      pcPosRes,
      recTargetRes,
      recRecentRes,
      errTargetRes,
      errFallbackRes,
      errRecentRes,
    ] = await Promise.all([
      buildBranchNameMap(mainPool, etaPool),
      createEtaRequest(etaPool).query(`
        SELECT Branch_Code AS branchCode, pc_name AS pcName, posserial, stop, [type]
        FROM dbo.PC_Pos WITH (NOLOCK)
        ORDER BY CASE WHEN (stop = 0 OR stop IS NULL) THEN 0 ELSE 1 END, id ASC;
      `),
      recTargetReq.query(`
        SELECT
          Branch_Code AS branchCode,
          Doc_no AS docNo,
          Doc_no_ETA AS docNoEta,
          uuid,
          submissionId,
          Total AS total
        FROM dbo.receipts WITH (NOLOCK)
        WHERE [Date] >= @targetDate AND [Date] < @nextDate
          ${hasBranchFilter ? "AND Branch_Code = @branchCode" : ""};
      `),
      recRecentReq.query(`
        SELECT
          CONVERT(varchar(10), [Date], 23) AS recDate,
          Branch_Code AS branchCode,
          Doc_no_ETA AS docNoEta,
          uuid
        FROM dbo.receipts WITH (NOLOCK)
        WHERE [Date] >= @fromWindow AND [Date] < @afterNext;
      `),
      errTargetReq.query(`
        WITH Ranked AS (
          SELECT
            id,
            Doc_no AS docNo,
            Doc_no_ETA AS docNoEta,
            CONVERT(varchar(10), [Date], 23) AS errDate,
            Branch_Code AS branchCode,
            uuid,
            submissionId,
            Total AS total,
            documentType,
            CAST(details AS nvarchar(max)) AS details,
            CASE WHEN Total IS NULL THEN CAST([JSON] AS nvarchar(max)) ELSE NULL END AS rawJson,
            ROW_NUMBER() OVER (PARTITION BY Doc_no_ETA ORDER BY id DESC) AS rn,
            COUNT(*) OVER (PARTITION BY Doc_no_ETA) AS attempts
          FROM dbo.receipts_err WITH (NOLOCK)
          WHERE [Date] >= @targetDate AND [Date] < @nextDate
            ${hasBranchFilter ? "AND Branch_Code = @branchCode" : ""}
        )
        SELECT *
        FROM Ranked
        WHERE rn = 1
        ORDER BY branchCode, docNoEta;
      `),
      errFallbackReq.query(`
        WITH NonEmpty AS (
          SELECT
            Doc_no_ETA AS docNoEta,
            CAST(details AS nvarchar(max)) AS details,
            ROW_NUMBER() OVER (PARTITION BY Doc_no_ETA ORDER BY id DESC) AS rn
          FROM dbo.receipts_err WITH (NOLOCK)
          WHERE [Date] >= @targetDate AND [Date] < @nextDate
            AND details IS NOT NULL AND DATALENGTH(details) > 0
            ${hasBranchFilter ? "AND Branch_Code = @branchCode" : ""}
        )
        SELECT docNoEta, details
        FROM NonEmpty
        WHERE rn = 1;
      `),
      errRecentReq.query(`
        WITH Ranked AS (
          SELECT
            CONVERT(varchar(10), [Date], 23) AS errDate,
            Branch_Code AS branchCode,
            Doc_no_ETA AS docNoEta,
            uuid,
            submissionId,
            CAST(details AS nvarchar(max)) AS details,
            ROW_NUMBER() OVER (PARTITION BY Doc_no_ETA ORDER BY id DESC) AS rn
          FROM dbo.receipts_err WITH (NOLOCK)
          WHERE [Date] >= @fromWindow AND [Date] < @afterNext
        )
        SELECT errDate, branchCode, docNoEta, uuid, submissionId, details
        FROM Ranked
        WHERE rn = 1;
      `),
    ]);

    const branchCodesBySerial = new Map();
    const posSerialsByBranch = new Map();
    for (const r of pcPosRes.recordset || []) {
      if (r.branchCode === null || r.branchCode === undefined) continue;
      const code = Number(r.branchCode);
      const rawSerial = cleanField(r.posserial);
      const normSerial = normalizeBranchPosSerial(code, rawSerial);
      if (normSerial) {
        const upper = normSerial.toUpperCase();
        if (!branchCodesBySerial.has(upper)) branchCodesBySerial.set(upper, []);
        if (!branchCodesBySerial.get(upper).includes(code)) {
          branchCodesBySerial.get(upper).push(code);
        }
        if (!posSerialsByBranch.has(code)) posSerialsByBranch.set(code, new Set());
        posSerialsByBranch.get(code).add(normSerial);
      }
      if (rawSerial && rawSerial.toUpperCase() !== normSerial.toUpperCase()) {
        const upperRaw = rawSerial.toUpperCase();
        if (!branchCodesBySerial.has(upperRaw)) branchCodesBySerial.set(upperRaw, []);
        if (!branchCodesBySerial.get(upperRaw).includes(code)) {
          branchCodesBySerial.get(upperRaw).push(code);
        }
      }
    }

    const getBranchName = (code) => {
      if (code === null || code === undefined) return "غير معروف";
      return nameByBranch.get(Number(code)) || `فرع ${code}`;
    };

    const nonEmptyDetailsByDoc = new Map();
    for (const r of errFallbackRes.recordset || []) {
      nonEmptyDetailsByDoc.set(cleanField(r.docNoEta), r.details);
    }

    const localRecByDocNoEta = new Map();
    const localRecByUuid = new Map();
    for (const r of recRecentRes.recordset || []) {
      const doc = cleanField(r.docNoEta);
      const uuid = cleanField(r.uuid).toLowerCase();
      if (doc) localRecByDocNoEta.set(doc, r);
      if (uuid) localRecByUuid.set(uuid, r);
    }

    const localTargetByBranchCount = new Map();
    for (const r of recTargetRes.recordset || []) {
      if (r.branchCode === null || r.branchCode === undefined) continue;
      const bCode = Number(r.branchCode);
      localTargetByBranchCount.set(bCode, (localTargetByBranchCount.get(bCode) || 0) + 1);
    }

    const localErrByDocNoEta = new Map();
    const localErrByUuid = new Map();
    for (const r of errRecentRes.recordset || []) {
      const doc = cleanField(r.docNoEta);
      const uuid = cleanField(r.uuid).toLowerCase();
      const parsedErr = parseStep2LocalErrDetails(r.details);
      const info = {
        errDate: cleanField(r.errDate),
        docNoEta: doc,
        uuid: cleanField(r.uuid),
        errorCodes: parsedErr.errorCodes,
        errorMessage: parsedErr.errorMessage,
      };
      if (doc) localErrByDocNoEta.set(doc, info);
      if (uuid) localErrByUuid.set(uuid, info);
    }

    // 2. ETA Live Fetch (read-only, sequential concurrency=1, 400ms pacing, bounded from auditStartMs)
    const telemetry = {
      totalCalls: 0,
      http500Count: 0,
      timeoutOrSocketCount: 0,
      recoveredOnRetryCount: 0,
    };

    const searchSubWindows = [
      [`${prevDate}T22:00:00Z`, `${targetDate}T11:59:59Z`],
      [`${targetDate}T12:00:00Z`, `${targetDate}T15:59:59Z`],
      [`${targetDate}T16:00:00Z`, `${targetDate}T21:59:59Z`],
      [`${targetDate}T22:00:00Z`, `${nextDate}T06:00:00Z`],
    ];

    const searchDeadlineMs = Math.min(Date.now() + SEARCH_BUDGET_MS, auditStartMs + 11_000);
    const allValidByUuid = new Map();
    if (token) {
      for (let i = 0; i < searchSubWindows.length; i++) {
        if (Date.now() >= searchDeadlineMs - 500) break;
        if (i > 0) await sleep(400);
        const [fromIso, toIso] = searchSubWindows[i];
        const subReceipts = await fetchStep2SearchWindow(token, fromIso, toIso, telemetry, 25, {
          timeoutMs: 5_000,
          maxRetries: 1,
          backoffMs: 800,
          deadlineMs: searchDeadlineMs,
          upstreamFailures,
        });
        for (const r of subReceipts) {
          const key = cleanField(r.uuid).toLowerCase() || cleanField(r.receiptNumber);
          if (key && !allValidByUuid.has(key)) {
            allValidByUuid.set(key, r);
          }
        }
      }
    }

    const validForTargetDate = [];
    for (const r of allValidByUuid.values()) {
      const issued = cleanField(r.dateTimeIssued);
      const issuedUtcDate = issued.slice(0, 10);
      const issuedCairoDate = toCairoDateYmd(issued);
      const parsedNum = parseReceiptNumber(r.receiptNumber);
      const bCode = resolveStep2BranchCode(r.receiptNumber, r.posSerialNumber, branchCodesBySerial);

      const matchesCairoDay = issuedCairoDate === targetDate;
      const matchesLateUtcSameBusinessDate =
        issuedUtcDate === targetDate &&
        issued >= `${targetDate}T22:00:00Z` &&
        parsedNum.receiptDate === targetDate;

      if (!matchesCairoDay && !matchesLateUtcSameBusinessDate) continue;
      if (hasBranchFilter && bCode !== filterBranchCode) continue;

      const validEntry = {
        receiptNumber: cleanField(r.receiptNumber),
        docNo: parsedNum.docNo,
        uuid: cleanField(r.uuid),
        submissionUuid: cleanField(r.submissionUuid),
        branchCode: bCode,
        posSerialNumber: normalizeBranchPosSerial(bCode, r.posSerialNumber),
        dateTimeIssued: issued,
        totalAmount: Number(r.totalAmount ?? 0),
        status: cleanField(r.status) || "Valid",
        includedVia: matchesCairoDay ? "cairo_day" : "utc_22_24_same_receipt_date",
      };
      if (validEntry.status.toLowerCase() === "valid") {
        setCachedValidReceipt(validEntry.uuid, validEntry);
      }
      validForTargetDate.push(validEntry);
    }

    // 3. Async Invalid Submissions (last 30 days)
    const invalidSubmissionsAll = [];
    let invMeta = null;
    let invTotalPages = 1;
    if (token) {
      for (let p = 1; p <= invTotalPages && p <= 10; p++) {
        const invRemaining = auditStartMs + 15_000 - Date.now();
        if (invRemaining <= 500) break;
        await sleep(400);
        const res = await step2FetchJson(
          token,
          `/api/v1/receiptsubmissions/recent?Status=Invalid&SortBy=DateTimeReceived&SortDir=Desc&PageNo=${p}&PageSize=50`,
          {
            timeoutMs: Math.max(1_000, Math.min(4_500, invRemaining - 400)),
            maxRetries: invRemaining > 6_000 ? 1 : 0,
            backoffMs: 800,
            retryOnTimeout: invRemaining > 6_000,
            retry500: invRemaining > 6_000,
            telemetry,
          }
        );
        if (res.status === 404) break;
        if (!res.ok) {
          upstreamFailures.push({
            endpoint: "/api/v1/receiptsubmissions/recent",
            status: res.status,
            message:
              res.json?.message ||
              (res.status === -1 ? "Timeout or socket error" : `HTTP ${res.status}`),
          });
          break;
        }
        const subs = Array.isArray(res.json?.submissions) ? res.json.submissions : [];
        invalidSubmissionsAll.push(...subs);
        if (res.json?.metadata) {
          invMeta = res.json.metadata;
          invTotalPages = Math.max(1, Number(res.json.metadata.totalPages ?? 1));
        } else {
          break;
        }
      }
    }

    const relevantInvSubs = invalidSubmissionsAll.filter(
      (s) => String(s.dateTimeReceived ?? "") >= `${prevDate}T00:00:00Z`
    );

    const invalidReceiptsForDate = [];
    const invalidSubmissionsDetailsFailed = [];

    for (let i = 0; i < relevantInvSubs.length; i++) {
      const sub = relevantInvSubs[i];
      const invRemaining = auditStartMs + 15_000 - Date.now();
      if (invRemaining <= 500) {
        invalidSubmissionsDetailsFailed.push({
          submissionUuid: cleanField(sub.submissionUuid),
          dateTimeReceived: cleanField(sub.dateTimeReceived),
          posSerialNumber: cleanField(sub.posSerialNumber),
          httpStatus: -2,
        });
        continue;
      }
      await sleep(400);
      const det = await step2FetchJson(
        token,
        `/api/v1/receiptsubmissions/${encodeURIComponent(sub.submissionUuid)}/details?PageNo=1&PageSize=100`,
        {
          timeoutMs: Math.max(1_000, Math.min(4_500, invRemaining - 400)),
          maxRetries: invRemaining > 6_000 ? 1 : 0,
          backoffMs: 800,
          retryOnTimeout: invRemaining > 6_000,
          retry404: invRemaining > 6_000,
          retry500: invRemaining > 6_000,
          telemetry,
        }
      );
      if (!det.ok) {
        invalidSubmissionsDetailsFailed.push({
          submissionUuid: cleanField(sub.submissionUuid),
          dateTimeReceived: cleanField(sub.dateTimeReceived),
          posSerialNumber: cleanField(sub.posSerialNumber),
          httpStatus: det.status,
        });
        continue;
      }
      const subReceipts = Array.isArray(det.json?.receipts) ? det.json.receipts : [];
      for (const r of subReceipts) {
        if (cleanField(r.status).toLowerCase() === "valid") continue;
        const parsedNum = parseReceiptNumber(r.receiptNumber);
        const posSerial = cleanField(r.deviceSerialNumber || sub.posSerialNumber);
        const bCode = resolveStep2BranchCode(r.receiptNumber, posSerial, branchCodesBySerial);
        const issued = cleanField(r.dateTimeIssued);
        const issuedUtcDate = issued.slice(0, 10);
        const issuedCairoDate = toCairoDateYmd(issued);

        const matchesDate =
          issuedCairoDate === targetDate ||
          (issuedUtcDate === targetDate &&
            issuedCairoDate !== prevDate &&
            parsedNum.receiptDate === targetDate);
        if (!matchesDate) continue;
        if (hasBranchFilter && bCode !== filterBranchCode) continue;

        const uuid = cleanField(r.uuid);
        const docNoEta = cleanField(r.receiptNumber);
        const inLocalReceipts =
          localRecByUuid.has(uuid.toLowerCase()) || localRecByDocNoEta.has(docNoEta);
        const inLocalReceiptsErr =
          localErrByUuid.has(uuid.toLowerCase()) || localErrByDocNoEta.has(docNoEta);

        invalidReceiptsForDate.push({
          docNo: parsedNum.docNo,
          receiptNumber: docNoEta,
          branchCode: bCode,
          posSerialNumber: normalizeBranchPosSerial(bCode, posSerial),
          uuid,
          submissionUuid: cleanField(sub.submissionUuid),
          dateTimeIssued: issued,
          dateTimeReceived: cleanField(r.dateTimeReceived || sub.dateTimeReceived),
          totalAmount: round2(r.totalAmount ?? 0),
          status: cleanField(r.status) || "Invalid",
          errors: normalizeStep2EtaErrors(r.errors),
          inLocalReceipts,
          inLocalReceiptsErr,
        });
      }
    }

    // 4. UUID Backfill for ELK-omitted dbo.receipts rows (concurrency = 2 with timeout retry)
    const seenValidUuids = new Set(validForTargetDate.map((r) => r.uuid.toLowerCase()).filter(Boolean));
    const seenValidDocs = new Set(validForTargetDate.map((r) => r.receiptNumber).filter(Boolean));
    const seenInvalidUuids = new Set(
      invalidReceiptsForDate.map((r) => r.uuid.toLowerCase()).filter(Boolean)
    );
    const seenInvalidDocs = new Set(
      invalidReceiptsForDate.map((r) => r.receiptNumber).filter(Boolean)
    );

    const missingLocalRows = (recTargetRes.recordset || []).filter((row) => {
      const uuidLower = cleanField(row.uuid).toLowerCase();
      const docNoEta = cleanField(row.docNoEta);
      if (uuidLower && (seenValidUuids.has(uuidLower) || seenInvalidUuids.has(uuidLower))) {
        return false;
      }
      if (docNoEta && (seenValidDocs.has(docNoEta) || seenInvalidDocs.has(docNoEta))) {
        return false;
      }
      return Boolean(uuidLower || docNoEta);
    });

    const unverifiedLocalReceipts = [];
    let backfilledCount = 0;

    if (missingLocalRows.length > 0) {
      // Strictly sequential execution (CONCURRENCY = 1, 400ms pacing, 15s inline budget cap)
      const effectiveBackfillBudgetMs = Math.min(
        BACKFILL_BUDGET_MS,
        Math.max(0, auditStartMs + OVERALL_SOFT_LIMIT_MS - Date.now())
      );
      const backfillStartMs = Date.now();
      let madeBackfillCall = false;

      for (let idx = 0; idx < missingLocalRows.length; idx++) {
        const row = missingLocalRows[idx];
        const uuid = cleanField(row.uuid);
        const docNoEta = cleanField(row.docNoEta);
        const submissionId = cleanField(row.submissionId);
        const parsedNum = parseReceiptNumber(docNoEta);
        const bCodeLocal =
          row.branchCode !== null && row.branchCode !== undefined
            ? Number(row.branchCode)
            : parsedNum.branchCode;

        // Check in-memory per-UUID Valid cache BEFORE budget check and skip ETA network call
        const cachedValid = getCachedValidReceipt(uuid);
        if (cachedValid) {
          validCacheHits += 1;
          const validEntry = {
            receiptNumber: cachedValid.receiptNumber || docNoEta,
            docNo:
              cachedValid.docNo ||
              parsedNum.docNo ||
              (row.docNo !== null && row.docNo !== undefined ? String(row.docNo) : null),
            uuid: cachedValid.uuid || uuid,
            submissionUuid: cachedValid.submissionUuid || submissionId,
            branchCode: cachedValid.branchCode ?? bCodeLocal,
            posSerialNumber: cachedValid.posSerialNumber || "",
            dateTimeIssued: cachedValid.dateTimeIssued || "",
            totalAmount: Number(cachedValid.totalAmount ?? row.total ?? 0),
            status: "Valid",
            includedVia: "valid_uuid_cache",
          };
          validForTargetDate.push(validEntry);
          seenValidUuids.add(validEntry.uuid.toLowerCase());
          seenValidDocs.add(validEntry.receiptNumber);
          backfilledCount += 1;
          continue;
        }

        if (!token) {
          unverifiedLocalReceipts.push({
            docNo:
              parsedNum.docNo ||
              (row.docNo !== null && row.docNo !== undefined ? String(row.docNo) : null),
            receiptNumber: docNoEta,
            uuid,
            submissionId,
            branchCode: bCodeLocal,
            branchName: getBranchName(bCodeLocal),
            totalAmount: row.total !== null && row.total !== undefined ? round2(row.total) : null,
            receiptDetailsHttpStatus: -1,
            submissionDetailsHttpStatus: 0,
            inLocalReceipts: true,
          });
          continue;
        }

        const remainingMs = effectiveBackfillBudgetMs - (Date.now() - backfillStartMs);
        if (remainingMs <= 600) {
          unverifiedLocalReceipts.push({
            docNo:
              parsedNum.docNo ||
              (row.docNo !== null && row.docNo !== undefined ? String(row.docNo) : null),
            receiptNumber: docNoEta,
            uuid,
            submissionId,
            branchCode: bCodeLocal,
            branchName: getBranchName(bCodeLocal),
            totalAmount: row.total !== null && row.total !== undefined ? round2(row.total) : null,
            receiptDetailsHttpStatus: -2,
            submissionDetailsHttpStatus: 0,
            inLocalReceipts: true,
          });
          continue;
        }

        if (madeBackfillCall) await sleep(400);
        madeBackfillCall = true;

        const callTimeoutMs = Math.max(500, Math.min(5_000, remainingMs - 400));
        const callRetries = remainingMs > 7_000 ? 1 : 0;

        let receiptDetRes = { ok: false, status: 0, json: null };
        if (uuid) {
          receiptDetRes = await step2FetchJson(
            token,
            `/api/v1/receipts/${encodeURIComponent(uuid)}/details`,
            {
              timeoutMs: callTimeoutMs,
              maxRetries: callRetries,
              backoffMs: 1_000,
              retryOnTimeout: callRetries > 0,
              retry500: callRetries > 0,
              telemetry,
            }
          );
        }

        if (receiptDetRes.ok && receiptDetRes.json?.receipt) {
          const rec = receiptDetRes.json.receipt;
          const rn = cleanField(rec.receiptNumber) || docNoEta;
          const parsedRn = parseReceiptNumber(rn);
          const posSerial = cleanField(
            rec.seller?.deviceSerialNumber || receiptDetRes.json.deviceSerialNumber
          );
          const bCode = resolveStep2BranchCode(rn, posSerial, branchCodesBySerial) ?? bCodeLocal;
          const issued = cleanField(receiptDetRes.json.dateTimeIssued || rec.dateTimeIssued);
          const status = cleanField(rec.status) || (rec.longId ? "Valid" : "Unknown");
          const recUuid = cleanField(rec.uuid) || uuid;
          const totalAmount = Number(rec.totalAmount ?? row.total ?? 0);

          if (status.toLowerCase() === "valid") {
            const validEntry = {
              receiptNumber: rn,
              docNo:
                parsedRn.docNo ||
                (row.docNo !== null && row.docNo !== undefined ? String(row.docNo) : null),
              uuid: recUuid,
              submissionUuid: cleanField(receiptDetRes.json.submissionUuid || submissionId),
              branchCode: bCode,
              posSerialNumber: normalizeBranchPosSerial(bCode, posSerial),
              dateTimeIssued: issued,
              totalAmount,
              status,
              includedVia: "uuid_details_backfill",
            };
            setCachedValidReceipt(recUuid, validEntry);
            validForTargetDate.push(validEntry);
            seenValidUuids.add(recUuid.toLowerCase());
            seenValidDocs.add(rn);
            backfilledCount += 1;
            continue;
          }
        }

        let subDetRes = { ok: false, status: 0, json: null };
        let resolvedViaSub = false;
        const subRemainingMs = effectiveBackfillBudgetMs - (Date.now() - backfillStartMs);
        if (
          (receiptDetRes.status === 404 || receiptDetRes.status === 500) &&
          submissionId &&
          subRemainingMs > 1_000
        ) {
          await sleep(400);
          subDetRes = await step2FetchJson(
            token,
            `/api/v1/receiptsubmissions/${encodeURIComponent(submissionId)}/details?PageNo=1&PageSize=20`,
            {
              timeoutMs: Math.max(500, Math.min(5_000, subRemainingMs - 400)),
              maxRetries: subRemainingMs > 7_000 ? 1 : 0,
              backoffMs: 1_000,
              retryOnTimeout: subRemainingMs > 7_000,
              retry404: subRemainingMs > 7_000,
              retry500: subRemainingMs > 7_000,
              telemetry,
            }
          );
          if (subDetRes.ok && Array.isArray(subDetRes.json?.receipts)) {
            const matched =
              subDetRes.json.receipts.find(
                (r) =>
                  (uuid && cleanField(r.uuid).toLowerCase() === uuid.toLowerCase()) ||
                  (docNoEta && cleanField(r.receiptNumber) === docNoEta)
              ) || subDetRes.json.receipts[0];
            if (matched) {
              const rn = cleanField(matched.receiptNumber) || docNoEta;
              const parsedRn = parseReceiptNumber(rn);
              const posSerial = cleanField(
                matched.deviceSerialNumber || subDetRes.json.deviceSerialNumber
              );
              const bCode =
                resolveStep2BranchCode(rn, posSerial, branchCodesBySerial) ?? bCodeLocal;
              const recUuid = cleanField(matched.uuid) || uuid;
              const status = cleanField(matched.status) || "Unknown";

              if (status.toLowerCase() !== "valid") {
                invalidReceiptsForDate.push({
                  docNo: parsedRn.docNo,
                  receiptNumber: rn,
                  branchCode: bCode,
                  posSerialNumber: normalizeBranchPosSerial(bCode, posSerial),
                  uuid: recUuid,
                  submissionUuid: submissionId,
                  dateTimeIssued: cleanField(matched.dateTimeIssued),
                  dateTimeReceived: cleanField(
                    matched.dateTimeReceived || subDetRes.json.dateTimeReceived
                  ),
                  totalAmount: round2(matched.totalAmount ?? row.total ?? 0),
                  status,
                  errors: normalizeStep2EtaErrors(matched.errors),
                  inLocalReceipts: true,
                  inLocalReceiptsErr:
                    localErrByUuid.has(recUuid.toLowerCase()) || localErrByDocNoEta.has(rn),
                });
                seenInvalidUuids.add(recUuid.toLowerCase());
                seenInvalidDocs.add(rn);
              } else {
                const validEntry = {
                  receiptNumber: rn,
                  docNo: parsedRn.docNo,
                  uuid: recUuid,
                  submissionUuid: submissionId,
                  branchCode: bCode,
                  posSerialNumber: normalizeBranchPosSerial(bCode, posSerial),
                  dateTimeIssued: cleanField(matched.dateTimeIssued),
                  totalAmount: Number(matched.totalAmount ?? row.total ?? 0),
                  status: "Valid",
                  includedVia: "submission_details_backfill",
                };
                setCachedValidReceipt(recUuid, validEntry);
                validForTargetDate.push(validEntry);
                seenValidUuids.add(recUuid.toLowerCase());
                seenValidDocs.add(rn);
              }
              backfilledCount += 1;
              resolvedViaSub = true;
            }
          }
        }

        if (!resolvedViaSub) {
          unverifiedLocalReceipts.push({
            docNo:
              parsedNum.docNo ||
              (row.docNo !== null && row.docNo !== undefined ? String(row.docNo) : null),
            receiptNumber: docNoEta,
            uuid,
            submissionId,
            branchCode: bCodeLocal,
            branchName: getBranchName(bCodeLocal),
            totalAmount: row.total !== null && row.total !== undefined ? round2(row.total) : null,
            receiptDetailsHttpStatus: receiptDetRes.status,
            submissionDetailsHttpStatus: subDetRes.status,
            inLocalReceipts: true,
          });
        }
      }
    }

    // 5. Cross-check local dbo.receipts_err AFTER backfill
    const validByReceiptNumber = new Map();
    for (const r of validForTargetDate) validByReceiptNumber.set(r.receiptNumber, r);
    const invalidByReceiptNumber = new Map();
    for (const r of invalidReceiptsForDate) invalidByReceiptNumber.set(r.receiptNumber, r);

    const localErrCrossCheck = (errTargetRes.recordset || []).map((row) => {
      const docNoEta = cleanField(row.docNoEta);
      const parsedNum = parseReceiptNumber(docNoEta);
      const bCode =
        row.branchCode !== null && row.branchCode !== undefined
          ? Number(row.branchCode)
          : parsedNum.branchCode;
      const latestDetails = parseStep2LocalErrDetails(row.details);
      const fallbackRaw = !latestDetails.hasDetails ? nonEmptyDetailsByDoc.get(docNoEta) : null;
      const effectiveDetails = latestDetails.hasDetails
        ? latestDetails
        : parseStep2LocalErrDetails(fallbackRaw);
      const jsonMeta = parseStep2LocalErrJsonMeta(row.rawJson);
      const totalAmount =
        row.total !== null && row.total !== undefined
          ? Number(row.total)
          : jsonMeta.totalAmount !== null
            ? jsonMeta.totalAmount
            : null;

      const etaValidMatch = validByReceiptNumber.get(docNoEta) || null;
      const etaInvalidMatch = invalidByReceiptNumber.get(docNoEta) || null;
      const inLocalReceipts = localRecByDocNoEta.has(docNoEta);

      let statusOnEta = "STILL_UNRESOLVED_SYNC_ERR";
      if (etaInvalidMatch) statusOnEta = "ALSO_INVALID_ON_ETA_PORTAL";
      else if (etaValidMatch) statusOnEta = "RESOLVED_ON_ETA_VALID";

      return {
        docNo: row.docNo !== null && row.docNo !== undefined ? String(row.docNo) : parsedNum.docNo,
        receiptNumber: docNoEta,
        branchCode: bCode,
        uuid: cleanField(row.uuid),
        dateTimeIssued: jsonMeta.dateTimeIssued || targetDate,
        totalAmount: totalAmount !== null ? round2(totalAmount) : null,
        attempts: Number(row.attempts ?? 1),
        errorCodes: effectiveDetails.errorCodes,
        errorMessage: effectiveDetails.errorMessage,
        statusOnEta,
        inLocalReceipts,
      };
    });

    // 6. Per-branch aggregation
    const branchSet = new Set();
    for (const r of validForTargetDate) if (r.branchCode !== null) branchSet.add(r.branchCode);
    for (const r of invalidReceiptsForDate) if (r.branchCode !== null) branchSet.add(r.branchCode);
    for (const r of unverifiedLocalReceipts) if (r.branchCode !== null) branchSet.add(r.branchCode);
    for (const r of localErrCrossCheck) if (r.branchCode !== null) branchSet.add(r.branchCode);
    for (const [bCode] of localTargetByBranchCount.entries()) branchSet.add(bCode);

    const branches = Array.from(branchSet)
      .filter((bCode) => !hasBranchFilter || bCode === filterBranchCode)
      .map((bCode) => {
        const bValid = validForTargetDate.filter((r) => r.branchCode === bCode);
        const bInv = invalidReceiptsForDate.filter((r) => r.branchCode === bCode);
        const bUnv = unverifiedLocalReceipts.filter((r) => r.branchCode === bCode);
        const bErr = localErrCrossCheck.filter((r) => r.branchCode === bCode);

        const errorCounts = new Map();
        for (const inv of bInv) {
          const codes = new Set(inv.errors.map((e) => e.code).filter(Boolean));
          for (const c of codes) {
            const key = `ETA::${c}`;
            errorCounts.set(key, (errorCounts.get(key) || 0) + 1);
          }
        }
        for (const le of bErr) {
          const codes = le.errorCodes.length > 0 ? le.errorCodes : ["NO_DETAILS"];
          for (const c of codes) {
            const key = `LOCAL_ERR::${c}`;
            errorCounts.set(key, (errorCounts.get(key) || 0) + 1);
          }
        }

        const topErrorCodes = Array.from(errorCounts.entries())
          .map(([k, count]) => {
            const [source, code] = k.split("::");
            return { code, source, count };
          })
          .sort(
            (a, b) =>
              (a.source === "ETA" ? 0 : 1) - (b.source === "ETA" ? 0 : 1) ||
              b.count - a.count ||
              a.code.localeCompare(b.code)
          );

        const serials = new Set(posSerialsByBranch.get(bCode) || []);
        for (const r of bValid) if (r.posSerialNumber) serials.add(r.posSerialNumber);
        for (const r of bInv) if (r.posSerialNumber) serials.add(r.posSerialNumber);

        return {
          branchCode: bCode,
          branchName: getBranchName(bCode),
          posSerials: Array.from(serials),
          validCount: bValid.length,
          validTotal: round2(bValid.reduce((s, r) => s + Number(r.totalAmount || 0), 0)),
          localReceiptsCount: localTargetByBranchCount.get(bCode) || 0,
          invalidCount: bInv.length,
          invalidTotal: round2(bInv.reduce((s, r) => s + Number(r.totalAmount || 0), 0)),
          invalidReceipts: bInv,
          unverifiedLocalCount: bUnv.length,
          unverifiedLocalReceipts: bUnv,
          localErrCount: bErr.length,
          localErrResolvedCount: bErr.filter((e) => e.statusOnEta === "RESOLVED_ON_ETA_VALID")
            .length,
          localErrUnresolvedCount: bErr.filter((e) => e.statusOnEta === "STILL_UNRESOLVED_SYNC_ERR")
            .length,
          localErrReceipts: bErr,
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

    const totals = {
      validCount: validForTargetDate.length,
      validTotal: round2(validForTargetDate.reduce((s, r) => s + Number(r.totalAmount || 0), 0)),
      localReceiptsCount: (recTargetRes.recordset || []).length,
      invalidCount: invalidReceiptsForDate.length,
      invalidTotal: round2(
        invalidReceiptsForDate.reduce((s, r) => s + Number(r.totalAmount || 0), 0)
      ),
      unverifiedLocalCount: unverifiedLocalReceipts.length,
      localErrCount: localErrCrossCheck.length,
      localErrResolvedCount: localErrCrossCheck.filter(
        (e) => e.statusOnEta === "RESOLVED_ON_ETA_VALID"
      ).length,
      localErrUnresolvedCount: localErrCrossCheck.filter(
        (e) => e.statusOnEta === "STILL_UNRESOLVED_SYNC_ERR"
      ).length,
    };

    if (upstreamFailures.length === 0 && invalidSubmissionsDetailsFailed.length > 0) {
      const firstFail = invalidSubmissionsDetailsFailed[0];
      upstreamFailures.push({
        endpoint: `/api/v1/receiptsubmissions/${firstFail.submissionUuid}/details`,
        status: firstFail.httpStatus,
        message:
          firstFail.httpStatus === -1 || firstFail.httpStatus === -2
            ? "Timeout or budget exceeded while fetching invalid submission details"
            : `HTTP ${firstFail.httpStatus}`,
      });
    }

    const etaUpstreamError =
      upstreamFailures.length > 0
        ? {
            endpoint: upstreamFailures[0].endpoint,
            status: upstreamFailures[0].status,
            message: upstreamFailures[0].message,
            failures: upstreamFailures,
          }
        : null;

    const durationMs = Date.now() - auditStartMs;

    return {
      date: targetDate,
      totals,
      branches,
      meta: {
        mode: "READ_ONLY",
        source: "eta_portal_submissions_and_search_with_uuid_backfill",
        searchCountBeforeBackfill: allValidByUuid.size,
        elkOmittedRowsAttempted: missingLocalRows.length,
        backfilledCount,
        unverifiedLocalCount: unverifiedLocalReceipts.length,
        invalidSubmissionsMeta: invMeta,
        invalidSubmissionsChecked: relevantInvSubs.length,
        invalidSubmissionsDetailsFailed,
        validCacheHits,
        backfillBudgetMs: BACKFILL_BUDGET_MS,
        durationMs,
        elapsedMs: durationMs,
        etaUpstreamError,
        httpTelemetry: telemetry,
        windowLimitNote:
          "نقطة /api/v1/receiptsubmissions/recent تغطي آخر 30 يوماً فقط للإيصالات المرفوضة غير المتزامنة (Async Invalid).",
      },
    };
  },
  { skipCacheIf: (val) => Boolean(val?.meta?.etaUpstreamError) }
  );

  if (!hasBranchFilter) {
    const { record } = saveStep2DayResult(rawDate, freshResult, {
      markNewUpdateIfChanged: fromBackgroundSync,
    });
    const finalRecord =
      ack && record?.hasNewUpdate ? acknowledgeStep2DayUpdate(rawDate) || record : record;
    const syncMeta = readSyncMeta();
    return {
      ...freshResult,
      meta: {
        ...(freshResult.meta || {}),
        cache: {
          hit: false,
          status: finalRecord?.status || "PARTIAL",
          schemaVersion: finalRecord?.schemaVersion || 1,
          isLegacy: Boolean(finalRecord?.isLegacy),
          updatedAt: finalRecord?.updatedAt || null,
          lastAttemptAt: finalRecord?.lastAttemptAt || null,
          lastSuccessAt: finalRecord?.lastSuccessAt ?? null,
          lastAttemptStatus: finalRecord?.lastAttemptStatus || null,
          hasNewUpdate: Boolean(finalRecord?.hasNewUpdate),
          lastSyncRunAt: syncMeta.lastSyncRunAt,
          syncStatus: syncMeta.syncStatus,
          periods: Array.isArray(finalRecord?.periods) ? finalRecord.periods : null,
        },
      },
    };
  }

  return freshResult;
}

/**
 * استعلام خفيف (READ-ONLY WITH NOLOCK) لعدّ فواتير POS_Post حسب الفترات P1..P4
 * وحساب فواتير منتصف الليل (00:00–03:59) ليوم واحد.
 */
export async function getPosPeriodCountsForDate(date) {
  const targetDate = String(date ?? "").trim().slice(0, 10);
  const nextDate = addDaysYmd(targetDate, 1);
  const mainPool = await getPool();
  const req = createRequest(mainPool);
  req.input("targetDate", sql.Date, targetDate);
  req.input("nextDate", sql.Date, nextDate);

  const res = await req.query(`
    SELECT
      DATEPART(hour, Inv_Time) AS invHour,
      COUNT(*) AS cnt
    FROM dbo.POS_Post WITH (NOLOCK)
    WHERE Doc_Date >= @targetDate AND Doc_Date < @nextDate
      AND (Void IS NULL OR Void <> 1)
    GROUP BY DATEPART(hour, Inv_Time);
  `);

  const periodCounts = { P1: 0, P2: 0, P3: 0, P4: 0 };
  let lateNightCount = 0;

  for (const row of res.recordset || []) {
    const h = row.invHour === null || row.invHour === undefined ? 0 : Number(row.invHour);
    const cnt = Number(row.cnt || 0);
    if (h >= 0 && h < 4) lateNightCount += cnt;
    if (h >= 0 && h < 9) periodCounts.P1 += cnt;
    else if (h >= 9 && h < 13) periodCounts.P2 += cnt;
    else if (h >= 13 && h < 17) periodCounts.P3 += cnt;
    else periodCounts.P4 += cnt;
  }

  return { date: targetDate, periodCounts, lateNightCount };
}

/**
 * فحص فترة واحدة فقط (P1..P4) من اليوم (READ-ONLY ضد SQL Server وETA).
 * يتخطى الإيصالات المتحقق منها مسبقاً ويصنف غير المتحقق إلى مؤقت (transient) ونهائي (terminal).
 */
export async function fetchStep2Period(date, periodId, { nowMs = Date.now() } = {}) {
  const targetDate = String(date ?? "").trim().slice(0, 10);
  const bounds = getPeriodUtcBounds(targetDate, periodId);

  if (nowMs < bounds.fromUtcMs) {
    return { skipped: true, reason: "PENDING_FUTURE_PERIOD", date: targetDate, periodId };
  }

  const nextDate = addDaysYmd(targetDate, 1);
  const [etaPool, mainPool] = await Promise.all([getEtaPool(), getPool()]);

  // 1. Read POS_Post times for this date to map receipts accurately to P1..P4
  const posReq = createRequest(mainPool);
  posReq.input("targetDate", sql.Date, targetDate);
  posReq.input("nextDate", sql.Date, nextDate);

  const recReq = createEtaRequest(etaPool);
  recReq.input("targetDate", sql.Date, targetDate);
  recReq.input("nextDate", sql.Date, nextDate);

  const errReq = createEtaRequest(etaPool);
  errReq.input("targetDate", sql.Date, targetDate);
  errReq.input("nextDate", sql.Date, nextDate);

  const [nameByBranch, pcPosRes, posTimeRes, recRes, errRes] = await Promise.all([
    buildBranchNameMap(mainPool, etaPool),
    createEtaRequest(etaPool).query(`
      SELECT Branch_Code AS branchCode, posserial
      FROM dbo.PC_Pos WITH (NOLOCK)
      ORDER BY CASE WHEN (stop = 0 OR stop IS NULL) THEN 0 ELSE 1 END, id ASC;
    `),
    posReq
      .query(`
        SELECT
          Branch_Code AS branchCode,
          Doc_NO AS docNo,
          CONVERT(varchar(8), Inv_Time, 108) AS invTime
        FROM dbo.POS_Post WITH (NOLOCK)
        WHERE Doc_Date >= @targetDate AND Doc_Date < @nextDate
          AND (Void IS NULL OR Void <> 1);
      `)
      .catch(() => ({ recordset: [] })),
    recReq.query(`
      SELECT
        Branch_Code AS branchCode,
        Doc_no AS docNo,
        Doc_no_ETA AS docNoEta,
        uuid,
        submissionId,
        Total AS total,
        CONVERT(varchar(8), DTime, 108) AS dTimeStr
      FROM dbo.receipts WITH (NOLOCK)
      WHERE [Date] >= @targetDate AND [Date] < @nextDate;
    `),
    errReq.query(`
      WITH Ranked AS (
        SELECT
          Doc_no AS docNo,
          Doc_no_ETA AS docNoEta,
          Branch_Code AS branchCode,
          uuid,
          submissionId,
          Total AS total,
          CAST(details AS nvarchar(max)) AS details,
          CASE WHEN Total IS NULL THEN CAST([JSON] AS nvarchar(max)) ELSE NULL END AS rawJson,
          ROW_NUMBER() OVER (PARTITION BY Doc_no_ETA ORDER BY id DESC) AS rn,
          COUNT(*) OVER (PARTITION BY Doc_no_ETA) AS attempts
        FROM dbo.receipts_err WITH (NOLOCK)
        WHERE [Date] >= @targetDate AND [Date] < @nextDate
      )
      SELECT * FROM Ranked WHERE rn = 1;
    `),
  ]);

  const posTimeMap = new Map();
  let posCountInPeriod = 0;
  for (const r of posTimeRes.recordset || []) {
    const key = `${Number(r.branchCode)}::${String(r.docNo)}`;
    const t = cleanField(r.invTime);
    posTimeMap.set(key, t);
    if (getPeriodIdForTimeStr(t) === periodId) {
      posCountInPeriod += 1;
    }
  }

  const resolveRowPeriod = (branchCode, docNo, dTimeStr) => {
    const key = `${Number(branchCode)}::${String(docNo)}`;
    const invT = posTimeMap.get(key);
    if (invT) return getPeriodIdForTimeStr(invT);
    if (dTimeStr) return getPeriodIdForTimeStr(dTimeStr);
    return "P1";
  };

  const periodRecRows = (recRes.recordset || []).filter((r) =>
    resolveRowPeriod(r.branchCode, r.docNo, r.dTimeStr) === periodId
  );
  const periodErrRows = (errRes.recordset || []).filter((r) => {
    const jsonMeta = parseStep2LocalErrJsonMeta(r.rawJson);
    const t = posTimeMap.get(`${Number(r.branchCode)}::${String(r.docNo)}`) ||
      (jsonMeta.dateTimeIssued ? jsonMeta.dateTimeIssued.slice(11, 19) : "");
    return getPeriodIdForTimeStr(t) === periodId;
  });

  // 2. Empty period fast-path (no ETA calls!)
  if (posCountInPeriod === 0 && periodRecRows.length === 0 && periodErrRows.length === 0) {
    const emptyAudit = {
      date: targetDate,
      periodId,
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
      meta: { mode: "READ_ONLY", source: "empty_period_skip", etaUpstreamError: null },
    };
    const saved = saveStep2PeriodResult(targetDate, periodId, emptyAudit, {
      posCount: 0,
      verifiedCount: 0,
      transientCount: 0,
      terminalCount: 0,
      nowMs,
    });
    return { skipped: false, empty: true, ...saved };
  }

  // 3. Collect already-verified UUIDs from existing cache to avoid redundant ETA detail calls
  const existingDay = readStep2DayCache(targetDate);
  const alreadyVerifiedUuids = new Set();
  if (existingDay?.data?.branches) {
    for (const b of existingDay.data.branches) {
      for (const inv of b.invalidReceipts || []) {
        if (inv.uuid) alreadyVerifiedUuids.add(String(inv.uuid).toLowerCase());
      }
    }
  }

  const branchCodesBySerial = new Map();
  for (const r of pcPosRes.recordset || []) {
    if (r.branchCode === null || r.branchCode === undefined) continue;
    const code = Number(r.branchCode);
    const rawSerial = cleanField(r.posserial);
    const normSerial = normalizeBranchPosSerial(code, rawSerial);
    for (const s of [normSerial, rawSerial]) {
      if (!s) continue;
      const upper = s.toUpperCase();
      if (!branchCodesBySerial.has(upper)) branchCodesBySerial.set(upper, []);
      if (!branchCodesBySerial.get(upper).includes(code)) {
        branchCodesBySerial.get(upper).push(code);
      }
    }
  }

  const getBranchName = (code) => {
    if (code === null || code === undefined) return "غير معروف";
    return nameByBranch.get(Number(code)) || `فرع ${code}`;
  };

  let tokenError = null;
  const token = await getCachedEtaAccessToken({ timeoutMs: 5_000, maxRetries: 1 }).catch((err) => {
    tokenError = err;
    return null;
  });

  const telemetry = { timeoutOrSocketCount: 0, http5xxCount: 0, http429Count: 0 };
  const upstreamFailures = [];

  if (!token) {
    upstreamFailures.push({
      endpoint: "/connect/token",
      status: Number(tokenError?.statusCode) || -1,
      message: tokenError?.message || "تعذر الحصول على توكن بوابة الضرائب",
    });
  }

  // 4. ETA Search scoped strictly to this period's UTC bounds
  const searchReceipts = [];
  if (token) {
    let pageNo = 1;
    const maxPages = 10;
    while (pageNo <= maxPages) {
      const qs = new URLSearchParams({
        DateTimeIssuedFrom: bounds.dateTimeIssuedFrom,
        DateTimeIssuedTo: bounds.dateTimeIssuedTo,
        PageNo: String(pageNo),
        PageSize: "100",
      });
      const res = await step2FetchJson(token, `/api/v1/receipts/search?${qs.toString()}`, {
        timeoutMs: 12_000,
        maxRetries: 2,
        backoffMs: 1_500,
        retryOnTimeout: true,
        retry500: true,
        telemetry,
      });
      if (!res.ok) {
        upstreamFailures.push({
          endpoint: "/api/v1/receipts/search",
          status: res.status || -2,
          message: res.error || "ETA search failed",
        });
        break;
      }
      const list = Array.isArray(res.json?.receipts) ? res.json.receipts : [];
      searchReceipts.push(...list);
      const totalPages = Number(res.json?.metadata?.totalPages || 1);
      if (pageNo >= totalPages || list.length < 100) break;
      pageNo += 1;
      await sleep(300);
    }
  }

  const validForPeriod = [];
  const invalidForPeriod = [];
  const seenValidUuids = new Set();
  const seenInvalidUuids = new Set();

  // Period ownership per local uuid (POS time based) to avoid counting a receipt in 2 periods
  const localPeriodByUuid = new Map();
  for (const row of recRes.recordset || []) {
    const u = cleanField(row.uuid).toLowerCase();
    if (u) localPeriodByUuid.set(u, resolveRowPeriod(row.branchCode, row.docNo, row.dTimeStr));
  }
  const seenSearchUuids = new Set();
  const unmatchedEtaForPeriod = [];

  for (const r of searchReceipts) {
    const uuid = cleanField(r.uuid);
    if (uuid) {
      const lu = uuid.toLowerCase();
      if (seenSearchUuids.has(lu)) continue;
      seenSearchUuids.add(lu);
      const owner = localPeriodByUuid.get(lu);
      if (owner && owner !== periodId) continue; // belongs to another period
      if (!owner) {
        // ETA receipt whose uuid is NOT in local dbo.receipts (orphan / resent): track separately
        const urn = cleanField(r.receiptNumber);
        const uPosSerial = cleanField(r.posSerialNumber || r.deviceSerialNumber);
        const uCode = resolveStep2BranchCode(urn, uPosSerial, branchCodesBySerial);
        unmatchedEtaForPeriod.push({
          receiptNumber: urn,
          branchCode: uCode,
          branchName: getBranchName(uCode),
          uuid,
          submissionUuid: cleanField(r.submissionUuid),
          dateTimeIssued: cleanField(r.dateTimeIssued),
          totalAmount: round2(r.totalAmount ?? 0),
          status: cleanField(r.status) || "Valid",
          periodId,
        });
        continue;
      }
    }
    const rn = cleanField(r.receiptNumber);
    const parsedRn = parseReceiptNumber(rn);
    const posSerial = cleanField(r.posSerialNumber || r.deviceSerialNumber);
    const bCode = resolveStep2BranchCode(rn, posSerial, branchCodesBySerial);
    const status = cleanField(r.status) || "Valid";
    const itemBase = {
      docNo: parsedRn.docNo,
      receiptNumber: rn,
      branchCode: bCode,
      branchName: getBranchName(bCode),
      posSerialNumber: normalizeBranchPosSerial(bCode, posSerial),
      uuid,
      submissionUuid: cleanField(r.submissionUuid),
      dateTimeIssued: cleanField(r.dateTimeIssued),
      totalAmount: round2(r.totalAmount ?? 0),
      status,
      periodId,
    };

    if (status.toLowerCase() === "invalid") {
      if (uuid) seenInvalidUuids.add(uuid.toLowerCase());
      invalidForPeriod.push({
        ...itemBase,
        errors: normalizeStep2EtaErrors(r.errors),
      });
    } else {
      if (uuid) {
        seenValidUuids.add(uuid.toLowerCase());
        setCachedValidReceipt(uuid, itemBase);
      }
      validForPeriod.push(itemBase);
    }
  }

  // 5. Backfill only local rows in this period not yet seen and not already verified
  const unverifiedLocalReceipts = [];
  const missingLocalRows = periodRecRows.filter((row) => {
    const u = cleanField(row.uuid).toLowerCase();
    if (!u) return false;
    if (seenValidUuids.has(u) || seenInvalidUuids.has(u) || alreadyVerifiedUuids.has(u)) {
      return false;
    }
    return true;
  });

  const BACKFILL_BUDGET_MS = 15_000;
  const backfillStartMs = Date.now();
  let madeCall = false;

  for (const row of missingLocalRows) {
    const uuid = cleanField(row.uuid);
    const docNoEta = cleanField(row.docNoEta);
    const parsedNum = parseReceiptNumber(docNoEta);
    const bCodeLocal =
      row.branchCode !== null && row.branchCode !== undefined ? Number(row.branchCode) : parsedNum.branchCode;

    const cachedValid = getCachedValidReceipt(uuid);
    if (cachedValid) {
      validForPeriod.push({
        ...cachedValid,
        branchCode: cachedValid.branchCode ?? bCodeLocal,
        branchName: getBranchName(cachedValid.branchCode ?? bCodeLocal),
        periodId,
      });
      seenValidUuids.add(uuid.toLowerCase());
      continue;
    }

    if (!token || Date.now() - backfillStartMs >= BACKFILL_BUDGET_MS) {
      unverifiedLocalReceipts.push({
        docNo: parsedNum.docNo || (row.docNo !== null ? String(row.docNo) : null),
        receiptNumber: docNoEta,
        uuid,
        submissionId: cleanField(row.submissionId),
        branchCode: bCodeLocal,
        branchName: getBranchName(bCodeLocal),
        totalAmount: row.total !== null && row.total !== undefined ? round2(row.total) : null,
        receiptDetailsHttpStatus: -2,
        submissionDetailsHttpStatus: 0,
        inLocalReceipts: true,
        periodId,
      });
      continue;
    }

    if (madeCall) await sleep(400);
    madeCall = true;
    const detRes = await step2FetchJson(
      token,
      `/api/v1/receipts/${encodeURIComponent(uuid)}/details`,
      { timeoutMs: 10_000, maxRetries: 1, backoffMs: 1_500, retryOnTimeout: true, telemetry }
    );

    if (detRes.ok && detRes.json?.receipt) {
      const rec = detRes.json.receipt;
      const rn = cleanField(rec.receiptNumber) || docNoEta;
      const status = cleanField(rec.status) || (rec.longId ? "Valid" : "Invalid");
      const entry = {
        docNo: parsedNum.docNo || (row.docNo !== null ? String(row.docNo) : null),
        receiptNumber: rn,
        branchCode: bCodeLocal,
        branchName: getBranchName(bCodeLocal),
        posSerialNumber: normalizeBranchPosSerial(bCodeLocal, cleanField(rec.seller?.deviceSerialNumber)),
        uuid,
        submissionUuid: cleanField(detRes.json.submissionUuid || row.submissionId),
        dateTimeIssued: cleanField(detRes.json.dateTimeIssued || rec.dateTimeIssued),
        totalAmount: round2(rec.totalAmount ?? row.total ?? 0),
        status,
        periodId,
      };
      if (status.toLowerCase() === "invalid") {
        invalidForPeriod.push({ ...entry, errors: normalizeStep2EtaErrors(rec.errors) });
      } else {
        setCachedValidReceipt(uuid, entry);
        validForPeriod.push(entry);
      }
    } else {
      unverifiedLocalReceipts.push({
        docNo: parsedNum.docNo || (row.docNo !== null ? String(row.docNo) : null),
        receiptNumber: docNoEta,
        uuid,
        submissionId: cleanField(row.submissionId),
        branchCode: bCodeLocal,
        branchName: getBranchName(bCodeLocal),
        totalAmount: row.total !== null && row.total !== undefined ? round2(row.total) : null,
        receiptDetailsHttpStatus: detRes.status || -2,
        submissionDetailsHttpStatus: 0,
        inLocalReceipts: true,
        periodId,
      });
    }
  }

  // 6. Classify transient vs terminal unverified
  let transientCount = 0;
  let terminalCount = 0;
  for (const unv of unverifiedLocalReceipts) {
    if (isTransientUnverifiedReceipt(unv)) transientCount += 1;
    else terminalCount += 1;
  }

  // 7. Cross-check local receipts_err for this period
  const validByRn = new Map(validForPeriod.map((r) => [r.receiptNumber, r]));
  const invalidByRn = new Map(invalidForPeriod.map((r) => [r.receiptNumber, r]));
  const localErrForPeriod = periodErrRows.map((row) => {
    const docNoEta = cleanField(row.docNoEta);
    const parsedNum = parseReceiptNumber(docNoEta);
    const bCode = row.branchCode !== null && row.branchCode !== undefined ? Number(row.branchCode) : parsedNum.branchCode;
    const details = parseStep2LocalErrDetails(row.details);
    const jsonMeta = parseStep2LocalErrJsonMeta(row.rawJson);
    const totalAmount = row.total !== null && row.total !== undefined ? Number(row.total) : jsonMeta.totalAmount;
    let statusOnEta = "STILL_UNRESOLVED_SYNC_ERR";
    if (invalidByRn.has(docNoEta)) statusOnEta = "ALSO_INVALID_ON_ETA_PORTAL";
    else if (validByRn.has(docNoEta)) statusOnEta = "RESOLVED_ON_ETA_VALID";

    return {
      docNo: row.docNo !== null ? String(row.docNo) : parsedNum.docNo,
      receiptNumber: docNoEta,
      branchCode: bCode,
      uuid: cleanField(row.uuid),
      dateTimeIssued: jsonMeta.dateTimeIssued || targetDate,
      totalAmount: totalAmount !== null ? round2(totalAmount) : null,
      attempts: Number(row.attempts ?? 1),
      errorCodes: details.errorCodes,
      errorMessage: details.errorMessage,
      statusOnEta,
      inLocalReceipts: periodRecRows.some((r) => cleanField(r.docNoEta) === docNoEta),
      periodId,
    };
  });

  // 8. Build per-branch period breakdown
  const branchSet = new Set();
  for (const r of validForPeriod) if (r.branchCode !== null) branchSet.add(r.branchCode);
  for (const r of invalidForPeriod) if (r.branchCode !== null) branchSet.add(r.branchCode);
  for (const r of unverifiedLocalReceipts) if (r.branchCode !== null) branchSet.add(r.branchCode);
  for (const r of localErrForPeriod) if (r.branchCode !== null) branchSet.add(r.branchCode);
  for (const r of unmatchedEtaForPeriod) if (r.branchCode !== null && r.branchCode !== undefined) branchSet.add(r.branchCode);
  for (const r of periodRecRows) if (r.branchCode !== null) branchSet.add(Number(r.branchCode));

  const branches = Array.from(branchSet).map((bCode) => {
    const bValid = validForPeriod.filter((r) => r.branchCode === bCode);
    const bInv = invalidForPeriod.filter((r) => r.branchCode === bCode);
    const bUnv = unverifiedLocalReceipts.filter((r) => r.branchCode === bCode);
    const bErr = localErrForPeriod.filter((r) => r.branchCode === bCode);
    const bLocalCount = periodRecRows.filter((r) => Number(r.branchCode) === bCode).length;
    const bUnm = unmatchedEtaForPeriod.filter((r) => r.branchCode === bCode);

    return {
      branchCode: bCode,
      branchName: getBranchName(bCode),
      validCount: bValid.length,
      validItems: bValid.map((r) => [cleanField(r.uuid).toLowerCase(), Number(r.totalAmount || 0)]),
      extraEtaCount: bUnm.length,
      unmatchedEtaReceipts: bUnm,
      validTotal: round2(bValid.reduce((s, r) => s + Number(r.totalAmount || 0), 0)),
      localReceiptsCount: bLocalCount,
      invalidCount: bInv.length,
      invalidTotal: round2(bInv.reduce((s, r) => s + Number(r.totalAmount || 0), 0)),
      invalidReceipts: bInv,
      unverifiedLocalCount: bUnv.length,
      unverifiedLocalReceipts: bUnv,
      localErrCount: bErr.length,
      localErrResolvedCount: bErr.filter((e) => e.statusOnEta === "RESOLVED_ON_ETA_VALID").length,
      localErrUnresolvedCount: bErr.filter((e) => e.statusOnEta === "STILL_UNRESOLVED_SYNC_ERR").length,
      localErrReceipts: bErr,
    };
  });

  const errorMessage = upstreamFailures.length > 0 ? upstreamFailures[0].message : null;
  const periodAuditResult = {
    date: targetDate,
    periodId,
    branches,
    meta: {
      mode: "READ_ONLY",
      source: "step2_period_sync",
      etaUpstreamError: upstreamFailures.length > 0 ? upstreamFailures[0] : null,
      httpTelemetry: telemetry,
    },
  };

  const saved = saveStep2PeriodResult(targetDate, periodId, periodAuditResult, {
    posCount: posCountInPeriod,
    verifiedCount: validForPeriod.length + invalidForPeriod.length,
    transientCount,
    terminalCount,
    errorMessage,
    nowMs,
  });

  return { skipped: false, empty: false, ...saved };
}


