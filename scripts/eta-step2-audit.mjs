/**
 * Read-only Step 2 Discovery Audit Script for ETA Guardian.
 * Strictly read-only: zero SQL writes, zero ETA receipt POST submissions, zero .env edits, zero secrets logged/exported.
 *
 * Usage:
 *   node scripts/eta-step2-audit.mjs --date=2026-12-28
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { etaConfig } from "../config/env.js";
import { getEtaPool, createEtaRequest, sql } from "../db/etaPool.js";
import { getPool, createRequest } from "../db/sqlPool.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, "..");

const ETA_TIMEOUT_MS = 10_000;
const HIGHLIGHT_BRANCH_CODES = [1, 2, 5, 11];

function parseTargetDateArg() {
  const arg = process.argv.find((a) => a.startsWith("--date="));
  const val = arg ? arg.slice("--date=".length).trim() : "2026-12-28";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(val)) {
    throw new Error(`Invalid --date value "${val}". Expected YYYY-MM-DD.`);
  }
  return val;
}

function addDaysYmd(ymd, deltaDays) {
  const [y, m, d] = ymd.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  return dt.toISOString().slice(0, 10);
}

function cleanField(val) {
  return String(val ?? "").replace(/[\r\n]+/g, " ").trim();
}

function round2(val) {
  return Math.round((Number(val) || 0) * 100) / 100;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function normalizePosSerial(branchCode, rawSerial) {
  const cleaned = cleanField(rawSerial);
  if (Number(branchCode) === 1024 && cleaned === "2UA1130XHO") {
    return "2UA1130XH0";
  }
  return cleaned;
}

function parseReceiptNumber(receiptNumber) {
  const raw = cleanField(receiptNumber);
  const match = raw.match(/^(.+?)_(\d+)_(\d{4}-\d{2}-\d{2})_(\d+)$/);
  if (!match) {
    return { raw, prefix: null, branchCode: null, receiptDate: null, docNo: null };
  }
  return {
    raw,
    prefix: match[1],
    branchCode: Number(match[2]),
    receiptDate: match[3],
    docNo: match[4],
  };
}

function formatBranchDisplayName(aname, ename) {
  const a = cleanField(aname);
  const e = cleanField(ename);
  if (a && e && a !== e && /[\u0600-\u06FF]/.test(a) && !/[\u0600-\u06FF]/.test(e)) {
    return `${e} (${a})`;
  }
  return a || e;
}

function toCairoDateYmd(isoStr) {
  const ms = Date.parse(String(isoStr ?? ""));
  if (Number.isNaN(ms)) return null;
  const cairo = new Date(ms + 2 * 60 * 60 * 1000);
  return cairo.toISOString().slice(0, 10);
}

function parseRetryAfterMs(headerVal) {
  if (!headerVal) return 0;
  const seconds = Number(headerVal);
  if (Number.isFinite(seconds) && seconds > 0) {
    return Math.min(30_000, Math.round(seconds * 1000));
  }
  const dateMs = Date.parse(headerVal);
  if (!Number.isNaN(dateMs)) {
    return Math.min(30_000, Math.max(0, dateMs - Date.now()));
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

async function fetchWithRetry(url, options = {}, maxRetries = 1) {
  const backoffs = [1000];
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), ETA_TIMEOUT_MS);
    try {
      const res = await fetch(url, { ...options, signal: controller.signal });
      const retryable = [429, 502, 503, 504].includes(res.status);
      if (!retryable || attempt === maxRetries) {
        return res;
      }
      const retryAfterMs = res.status === 429 ? parseRetryAfterMs(res.headers.get("retry-after")) : 0;
      await sleep(Math.max(backoffs[attempt] ?? 4000, retryAfterMs));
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

async function getEtaToken() {
  if (!etaConfig.clientId || !etaConfig.clientSecret) {
    throw new Error("Missing ETA_CLIENT_ID or ETA_CLIENT_SECRET in environment.");
  }
  const body = new URLSearchParams({
    grant_type: "client_credentials",
    client_id: etaConfig.clientId,
    client_secret: etaConfig.clientSecret,
    scope: "InvoicingAPI",
  });
  const res = await fetchWithRetry(etaConfig.tokenUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      posserial: etaConfig.posSerial,
      pososversion: "windows",
    },
    body: body.toString(),
  });
  if (!res.ok) {
    throw new Error(`ETA token request failed with HTTP ${res.status}`);
  }
  const data = await res.json();
  if (!data?.access_token) {
    throw new Error("ETA token response did not include access_token.");
  }
  return data.access_token;
}

async function etaGetJson(token, pathWithQuery, maxRetries = 1) {
  const res = await fetchWithRetry(
    `${etaConfig.baseUrl}${pathWithQuery}`,
    {
      method: "GET",
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/json",
      },
    },
    maxRetries
  );
  const json = await res.json().catch(() => null);
  return { ok: res.ok, status: res.status, json };
}

function parseLocalErrDetails(rawDetails) {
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

function parseLocalErrJsonMeta(rawJson) {
  const raw = String(rawJson ?? "").trim();
  if (!raw) return { totalAmount: null, posSerial: null, dateTimeIssued: null };
  try {
    const parsed = JSON.parse(raw);
    const rec = Array.isArray(parsed?.receipts) && parsed.receipts.length > 0 ? parsed.receipts[0] : parsed;
    const totalAmount =
      rec?.totalAmount !== undefined && rec?.totalAmount !== null ? Number(rec.totalAmount) : null;
    const posSerial = cleanField(rec?.seller?.deviceSerialNumber) || null;
    const dateTimeIssued = cleanField(rec?.header?.dateTimeIssued) || null;
    return { totalAmount, posSerial, dateTimeIssued };
  } catch {
    return { totalAmount: null, posSerial: null, dateTimeIssued: null };
  }
}

function normalizeEtaErrors(rawErrors) {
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

function resolveBranchCode(receiptNumber, posSerialNumber, branchCodesBySerial) {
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

async function fetchSearchWindow(token, label, fromIso, toIso, maxPages = 25) {
  const receipts = [];
  const metaList = [];
  let totalPages = 1;
  for (let pageNo = 1; pageNo <= totalPages && pageNo <= maxPages; pageNo++) {
    if (pageNo > 1) await sleep(200);
    const params = new URLSearchParams({
      DateTimeIssuedFrom: fromIso,
      DateTimeIssuedTo: toIso,
      PageNo: String(pageNo),
      PageSize: "100",
    });
    const res = await etaGetJson(token, `/api/v1/receipts/search?${params.toString()}`);
    if (res.status === 404) break;
    if (!res.ok) {
      console.warn(`[Warn] ETA search ${label} page ${pageNo} returned HTTP ${res.status}; continuing with UUID backfill.`);
      break;
    }
    const pageReceipts = Array.isArray(res.json?.receipts) ? res.json.receipts : [];
    receipts.push(...pageReceipts);
    if (res.json?.metadata) {
      metaList.push({ pageNo, ...res.json.metadata, returnedCount: pageReceipts.length });
      totalPages = Math.max(1, Number(res.json.metadata.totalPages ?? 1));
    } else {
      break;
    }
  }
  return { label, fromIso, toIso, rawCount: receipts.length, metadataPages: metaList, receipts };
}

function incCounter(map, key, by = 1) {
  if (!key) return;
  map.set(key, (map.get(key) || 0) + by);
}

function sortedCounterArray(map, limit = 10) {
  return Array.from(map.entries())
    .map(([code, count]) => ({ code, count }))
    .sort((a, b) => b.count - a.count || a.code.localeCompare(b.code))
    .slice(0, limit);
}

async function main() {
  const targetDate = parseTargetDateArg();
  const prevDate = addDaysYmd(targetDate, -1);
  const from3d = addDaysYmd(targetDate, -2);
  const nextDate = addDaysYmd(targetDate, 1);

  console.log(`[Step 2 Audit] Starting READ-ONLY audit for ${targetDate} (3-day local err: ${from3d}..${targetDate})`);

  // --- Stage 1: Branch & POS Metadata ---
  const [etaPool, mainPool] = await Promise.all([getEtaPool(), getPool()]);

  const [branchsRes, pcPosRes] = await Promise.all([
    createRequest(mainPool).query(`
      SELECT Code AS branchCode, Aname AS aname, EName AS ename
      FROM dbo.Branchs WITH (NOLOCK)
      WHERE Code IS NOT NULL;
    `),
    createEtaRequest(etaPool).query(`
      SELECT Branch_Code AS branchCode, pc_name AS pcName, posserial, stop, [type]
      FROM dbo.PC_Pos WITH (NOLOCK)
      ORDER BY CASE WHEN (stop = 0 OR stop IS NULL) THEN 0 ELSE 1 END, id ASC;
    `),
  ]);

  const branchNameByCode = new Map();
  for (const r of branchsRes.recordset || []) {
    const code = Number(r.branchCode);
    const name = formatBranchDisplayName(r.aname, r.ename);
    if (name && !branchNameByCode.has(code)) {
      branchNameByCode.set(code, name);
    }
  }

  const branchCodesBySerial = new Map();
  const posSerialsByBranch = new Map();
  for (const r of pcPosRes.recordset || []) {
    if (r.branchCode === null || r.branchCode === undefined) continue;
    const code = Number(r.branchCode);
    const pcName = cleanField(r.pcName);
    if (pcName && !branchNameByCode.has(code)) {
      branchNameByCode.set(code, pcName);
    }
    const rawSerial = cleanField(r.posserial);
    const normSerial = normalizePosSerial(code, rawSerial);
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
    if (code === null || code === undefined) return "Unknown";
    return branchNameByCode.get(Number(code)) || `Branch ${code}`;
  };

  // --- Stage 2: Local SQL receipts_err (3-day) & receipts (targetDate + recent window) ---
  const err3dReq = createEtaRequest(etaPool);
  err3dReq.input("from3d", sql.Date, from3d);
  err3dReq.input("nextDate", sql.Date, nextDate);

  const errTargetReq = createEtaRequest(etaPool);
  errTargetReq.input("targetDate", sql.Date, targetDate);
  errTargetReq.input("nextDate", sql.Date, nextDate);

  const errTargetFallbackDetailsReq = createEtaRequest(etaPool);
  errTargetFallbackDetailsReq.input("targetDate", sql.Date, targetDate);
  errTargetFallbackDetailsReq.input("nextDate", sql.Date, nextDate);

  const recTargetReq = createEtaRequest(etaPool);
  recTargetReq.input("targetDate", sql.Date, targetDate);
  recTargetReq.input("nextDate", sql.Date, nextDate);

  const recRecentReq = createEtaRequest(etaPool);
  recRecentReq.input("from3d", sql.Date, from3d);
  recRecentReq.input("afterNext", sql.Date, addDaysYmd(targetDate, 2));

  const errRecentLookupReq = createEtaRequest(etaPool);
  errRecentLookupReq.input("from3d", sql.Date, from3d);
  errRecentLookupReq.input("afterNext", sql.Date, addDaysYmd(targetDate, 2));

  const [err3dRes, errTargetRes, errTargetNonEmptyRes, recTargetRes, recRecentRes, errRecentLookupRes] =
    await Promise.all([
      err3dReq.query(`
        SELECT
          CONVERT(varchar(10), e.[Date], 23) AS errDate,
          e.Branch_Code AS branchCode,
          e.Doc_no_ETA AS docNoEta,
          CAST(e.details AS nvarchar(max)) AS details,
          CASE WHEN EXISTS (
            SELECT 1 FROM dbo.receipts r WITH (NOLOCK)
            WHERE r.Doc_no_ETA = e.Doc_no_ETA
          ) THEN 1 ELSE 0 END AS inLocalReceipts
        FROM dbo.receipts_err e WITH (NOLOCK)
        WHERE e.[Date] >= @from3d AND e.[Date] < @nextDate;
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
            CAST([JSON] AS nvarchar(max)) AS rawJson,
            ROW_NUMBER() OVER (PARTITION BY Doc_no_ETA ORDER BY id DESC) AS rn,
            COUNT(*) OVER (PARTITION BY Doc_no_ETA) AS attempts
          FROM dbo.receipts_err WITH (NOLOCK)
          WHERE [Date] >= @targetDate AND [Date] < @nextDate
        )
        SELECT *
        FROM Ranked
        WHERE rn = 1
        ORDER BY branchCode, docNoEta;
      `),
      errTargetFallbackDetailsReq.query(`
        WITH NonEmpty AS (
          SELECT
            Doc_no_ETA AS docNoEta,
            CAST(details AS nvarchar(max)) AS details,
            ROW_NUMBER() OVER (PARTITION BY Doc_no_ETA ORDER BY id DESC) AS rn
          FROM dbo.receipts_err WITH (NOLOCK)
          WHERE [Date] >= @targetDate AND [Date] < @nextDate
            AND details IS NOT NULL AND DATALENGTH(details) > 0
        )
        SELECT docNoEta, details
        FROM NonEmpty
        WHERE rn = 1;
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
      recRecentReq.query(`
        SELECT
          CONVERT(varchar(10), [Date], 23) AS recDate,
          Branch_Code AS branchCode,
          Doc_no_ETA AS docNoEta,
          uuid,
          details
        FROM dbo.receipts WITH (NOLOCK)
        WHERE [Date] >= @from3d AND [Date] < @afterNext;
      `),
      errRecentLookupReq.query(`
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
          WHERE [Date] >= @from3d AND [Date] < @afterNext
        )
        SELECT errDate, branchCode, docNoEta, uuid, submissionId, details
        FROM Ranked
        WHERE rn = 1;
      `),
    ]);

  // 3-day summary aggregation
  const err3dByDate = new Map();
  const err3dByDateBranch = new Map();
  for (const row of err3dRes.recordset || []) {
    const d = cleanField(row.errDate);
    const bCode = row.branchCode !== null && row.branchCode !== undefined ? Number(row.branchCode) : null;
    const doc = cleanField(row.docNoEta);
    const parsedErr = parseLocalErrDetails(row.details);
    const inRec = Boolean(row.inLocalReceipts);

    if (!err3dByDate.has(d)) {
      err3dByDate.set(d, {
        date: d,
        totalRows: 0,
        uniqueDocsSet: new Set(),
        uniqueDocsInLocalReceipts: new Set(),
        errorCodeCounts: new Map(),
      });
    }
    const dayObj = err3dByDate.get(d);
    dayObj.totalRows += 1;
    if (doc) {
      dayObj.uniqueDocsSet.add(doc);
      if (inRec) dayObj.uniqueDocsInLocalReceipts.add(doc);
    }
    for (const c of parsedErr.errorCodes) incCounter(dayObj.errorCodeCounts, c);

    const dbKey = `${d}::${bCode ?? "null"}`;
    if (!err3dByDateBranch.has(dbKey)) {
      err3dByDateBranch.set(dbKey, {
        date: d,
        branchCode: bCode,
        branchName: getBranchName(bCode),
        totalRows: 0,
        uniqueDocsSet: new Set(),
        uniqueDocsInLocalReceipts: new Set(),
        errorCodeCounts: new Map(),
      });
    }
    const dbObj = err3dByDateBranch.get(dbKey);
    dbObj.totalRows += 1;
    if (doc) {
      dbObj.uniqueDocsSet.add(doc);
      if (inRec) dbObj.uniqueDocsInLocalReceipts.add(doc);
    }
    for (const c of parsedErr.errorCodes) incCounter(dbObj.errorCodeCounts, c);
  }

  const localReceiptsErr3DaySummary = {
    fromDate: from3d,
    toDate: targetDate,
    byDate: Array.from(err3dByDate.values())
      .sort((a, b) => b.date.localeCompare(a.date))
      .map((d) => ({
        date: d.date,
        totalRows: d.totalRows,
        uniqueDocs: d.uniqueDocsSet.size,
        uniqueDocsInLocalReceipts: d.uniqueDocsInLocalReceipts.size,
        errorCodes: sortedCounterArray(d.errorCodeCounts, 15),
      })),
    byDateAndBranch: Array.from(err3dByDateBranch.values())
      .sort((a, b) => b.date.localeCompare(a.date) || (a.branchCode ?? 9999) - (b.branchCode ?? 9999))
      .map((x) => ({
        date: x.date,
        branchCode: x.branchCode,
        branchName: x.branchName,
        totalRows: x.totalRows,
        uniqueDocs: x.uniqueDocsSet.size,
        uniqueDocsInLocalReceipts: x.uniqueDocsInLocalReceipts.size,
        errorCodes: sortedCounterArray(x.errorCodeCounts, 10),
      })),
  };

  // Fallback non-empty details map for targetDate
  const nonEmptyDetailsByDoc = new Map();
  for (const r of errTargetNonEmptyRes.recordset || []) {
    nonEmptyDetailsByDoc.set(cleanField(r.docNoEta), r.details);
  }

  // Local accepted sets
  const localTargetByBranchCount = new Map();
  const localRecByDocNoEta = new Map();
  const localRecByUuid = new Map();
  for (const r of recTargetRes.recordset || []) {
    const bCode = r.branchCode !== null && r.branchCode !== undefined ? Number(r.branchCode) : null;
    if (bCode !== null) incCounter(localTargetByBranchCount, bCode);
  }
  for (const r of recRecentRes.recordset || []) {
    const doc = cleanField(r.docNoEta);
    const uuid = cleanField(r.uuid).toLowerCase();
    const recInfo = {
      recDate: cleanField(r.recDate),
      branchCode: r.branchCode !== null && r.branchCode !== undefined ? Number(r.branchCode) : null,
      docNoEta: doc,
      uuid: cleanField(r.uuid),
    };
    if (doc) localRecByDocNoEta.set(doc, recInfo);
    if (uuid) localRecByUuid.set(uuid, recInfo);
  }

  // Recent local errors index for cross-checking ETA Invalid receipts
  const localErrByDocNoEta = new Map();
  const localErrByUuid = new Map();
  for (const r of errRecentLookupRes.recordset || []) {
    const doc = cleanField(r.docNoEta);
    const uuid = cleanField(r.uuid).toLowerCase();
    const parsedErr = parseLocalErrDetails(r.details);
    const info = {
      errDate: cleanField(r.errDate),
      branchCode: r.branchCode !== null && r.branchCode !== undefined ? Number(r.branchCode) : null,
      docNoEta: doc,
      uuid: cleanField(r.uuid),
      submissionId: cleanField(r.submissionId),
      errorCodes: parsedErr.errorCodes,
      errorMessage: parsedErr.errorMessage,
    };
    if (doc) localErrByDocNoEta.set(doc, info);
    if (uuid) localErrByUuid.set(uuid, info);
  }

  // --- Stage 3: Live ETA Read-Only Fetch ---
  console.log(`[Stage 2] SQL done: localReceipts(${targetDate})=${(recTargetRes.recordset || []).length}, localErrTarget=${(errTargetRes.recordset || []).length}`);
  const token = await getEtaToken();

  // Window A: Exact Cairo UTC+2 day (prevDate 22:00Z .. targetDate 21:59:59Z)
  // Window B: Early UTC hours of nextDate (targetDate 22:00Z .. nextDate 06:00:00Z)
  const windowA = await fetchSearchWindow(
    token,
    "cairo_day",
    `${prevDate}T22:00:00Z`,
    `${targetDate}T21:59:59Z`
  );
  await sleep(250);
  const windowB = await fetchSearchWindow(
    token,
    "early_next_day_utc",
    `${targetDate}T22:00:00Z`,
    `${nextDate}T06:00:00Z`
  );
  console.log(`[Stage 3a] ETA search done: windowA=${windowA.rawCount}, windowB=${windowB.rawCount}`);

  // Deduplicate by uuid (fallback receiptNumber)
  const allValidByUuid = new Map();
  for (const r of [...windowA.receipts, ...windowB.receipts]) {
    const key = cleanField(r.uuid).toLowerCase() || cleanField(r.receiptNumber);
    if (key && !allValidByUuid.has(key)) {
      allValidByUuid.set(key, r);
    }
  }

  const windowBInspection = [];
  const validForTargetDate = [];
  const excludedFromTargetDate = [];
  const otherStatusInSearch = [];

  for (const r of allValidByUuid.values()) {
    const issued = cleanField(r.dateTimeIssued);
    const issuedUtcDate = issued.slice(0, 10);
    const issuedCairoDate = toCairoDateYmd(issued);
    const parsedNum = parseReceiptNumber(r.receiptNumber);
    const bCode = resolveBranchCode(r.receiptNumber, r.posSerialNumber, branchCodesBySerial);

    const isInWindowB = issued >= `${targetDate}T22:00:00Z` && issued <= `${nextDate}T06:00:00Z`;
    if (isInWindowB) {
      windowBInspection.push({
        receiptNumber: cleanField(r.receiptNumber),
        uuid: cleanField(r.uuid),
        branchCode: bCode,
        branchName: getBranchName(bCode),
        dateTimeIssued: issued,
        issuedUtcDate,
        issuedCairoDate,
        receiptNumberDate: parsedNum.receiptDate,
        totalAmount: Number(r.totalAmount ?? 0),
        status: cleanField(r.status),
      });
    }

    if (cleanField(r.status).toLowerCase() !== "valid") {
      otherStatusInSearch.push({
        receiptNumber: cleanField(r.receiptNumber),
        uuid: cleanField(r.uuid),
        dateTimeIssued: issued,
        status: cleanField(r.status),
      });
    }

    // Group strictly by dateTimeIssued:
    // Include Cairo day (prevDate 22:00Z .. targetDate 21:59:59Z),
    // AND if a receipt sits in targetDate 22:00Z..23:59:59Z with receiptNumber date == targetDate, include it too and log it.
    const matchesCairoDay = issuedCairoDate === targetDate;
    const matchesLateUtcSameBusinessDate =
      issuedUtcDate === targetDate &&
      issued >= `${targetDate}T22:00:00Z` &&
      parsedNum.receiptDate === targetDate;

    if (matchesCairoDay || matchesLateUtcSameBusinessDate) {
      validForTargetDate.push({
        receiptNumber: cleanField(r.receiptNumber),
        docNo: parsedNum.docNo,
        uuid: cleanField(r.uuid),
        submissionUuid: cleanField(r.submissionUuid),
        branchCode: bCode,
        branchName: getBranchName(bCode),
        posSerialNumber: normalizePosSerial(bCode, r.posSerialNumber),
        submitterName: cleanField(r.submitterName),
        typeName: cleanField(r.typeName),
        dateTimeIssued: issued,
        dateTimeReceived: cleanField(r.dateTimeReceived),
        issuedUtcDate,
        issuedCairoDate,
        receiptNumberDate: parsedNum.receiptDate,
        includedVia: matchesCairoDay ? "cairo_day" : "utc_22_24_same_receipt_date",
        totalAmount: Number(r.totalAmount ?? 0),
        status: cleanField(r.status),
      });
    } else {
      excludedFromTargetDate.push({
        receiptNumber: cleanField(r.receiptNumber),
        dateTimeIssued: issued,
        issuedUtcDate,
        issuedCairoDate,
        receiptNumberDate: parsedNum.receiptDate,
      });
    }
  }

  // Fetch ALL Invalid submissions from last 30 days
  const invalidSubmissionsAll = [];
  let invMeta = null;
  let invTotalPages = 1;
  for (let p = 1; p <= invTotalPages && p <= 10; p++) {
    if (p > 1) await sleep(200);
    const res = await etaGetJson(
      token,
      `/api/v1/receiptsubmissions/recent?Status=Invalid&SortBy=DateTimeReceived&SortDir=Desc&PageNo=${p}&PageSize=50`
    );
    if (res.status === 404) break;
    if (!res.ok) {
      throw new Error(`ETA recent Invalid submissions page ${p} failed with HTTP ${res.status}`);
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

  // Inspect submissions received >= from3d (2026-12-26T00:00:00Z)
  const relevantInvSubs = invalidSubmissionsAll.filter(
    (s) => String(s.dateTimeReceived ?? "") >= `${from3d}T00:00:00Z`
  );

  const etaInvalidRecentWindow = [];
  const invalidSubmissionsDetailsFailed = [];
  for (let i = 0; i < relevantInvSubs.length; i++) {
    if (i > 0) await sleep(150);
    const sub = relevantInvSubs[i];
    let det = await etaGetJson(
      token,
      `/api/v1/receiptsubmissions/${encodeURIComponent(sub.submissionUuid)}/details?PageNo=1&PageSize=100`
    );
    if (det.status === 404) {
      await sleep(800);
      det = await etaGetJson(
        token,
        `/api/v1/receiptsubmissions/${encodeURIComponent(sub.submissionUuid)}/details?PageNo=1&PageSize=100`
      );
    }
    if (!det.ok) {
      console.warn(
        `[Warn] ETA submission details unavailable for ${sub.submissionUuid} (HTTP ${det.status}); recording in meta.invalidSubmissionsDetailsFailed`
      );
      invalidSubmissionsDetailsFailed.push({
        submissionUuid: cleanField(sub.submissionUuid),
        dateTimeReceived: cleanField(sub.dateTimeReceived),
        posSerialNumber: cleanField(sub.posSerialNumber),
        submitterName: cleanField(sub.submitterName),
        httpStatus: det.status,
      });
      continue;
    }
    const subReceipts = Array.isArray(det.json?.receipts) ? det.json.receipts : [];
    for (const r of subReceipts) {
      if (cleanField(r.status).toLowerCase() === "valid") continue;
      const parsedNum = parseReceiptNumber(r.receiptNumber);
      const posSerial = cleanField(r.deviceSerialNumber || sub.posSerialNumber);
      const bCode = resolveBranchCode(r.receiptNumber, posSerial, branchCodesBySerial);
      const issued = cleanField(r.dateTimeIssued);
      const recv = cleanField(r.dateTimeReceived || sub.dateTimeReceived);
      const uuid = cleanField(r.uuid);
      const docNoEta = cleanField(r.receiptNumber);
      const normErrors = normalizeEtaErrors(r.errors);

      // Cross-check against local SQL tables
      const localErrMatch =
        localErrByUuid.get(uuid.toLowerCase()) || localErrByDocNoEta.get(docNoEta) || null;
      const localRecMatch =
        localRecByUuid.get(uuid.toLowerCase()) || localRecByDocNoEta.get(docNoEta) || null;

      etaInvalidRecentWindow.push({
        receiptNumber: docNoEta,
        docNo: parsedNum.docNo,
        branchCode: bCode,
        branchName: getBranchName(bCode),
        posSerialNumber: normalizePosSerial(bCode, posSerial),
        submitterName: cleanField(sub.submitterName),
        uuid,
        submissionUuid: cleanField(sub.submissionUuid),
        dateTimeIssued: issued,
        issuedUtcDate: issued.slice(0, 10),
        issuedCairoDate: toCairoDateYmd(issued),
        receiptNumberDate: parsedNum.receiptDate,
        dateTimeReceived: recv,
        totalAmount: Number(r.totalAmount ?? 0),
        status: cleanField(r.status) || "Invalid",
        errors: normErrors,
        crossCheck: {
          foundInLocalReceiptsErr: Boolean(localErrMatch),
          localErrMatch: localErrMatch
            ? {
                errDate: localErrMatch.errDate,
                uuid: localErrMatch.uuid,
                errorCodes: localErrMatch.errorCodes,
                errorMessage: localErrMatch.errorMessage,
              }
            : null,
          foundInLocalReceiptsAcceptedTable: Boolean(localRecMatch),
          localReceiptsMatch: localRecMatch
            ? {
                recDate: localRecMatch.recDate,
                uuid: localRecMatch.uuid,
              }
            : null,
        },
      });
    }
  }

  console.log(
    `[Stage 3b] Invalid submissions done: checked=${relevantInvSubs.length}, extracted=${etaInvalidRecentWindow.length}, failed=${invalidSubmissionsDetailsFailed.length}`
  );

  // Strictly match ETA Invalid receipts to targetDate by dateTimeIssued
  const etaInvalidForTargetDate = etaInvalidRecentWindow.filter(
    (r) =>
      r.issuedCairoDate === targetDate ||
      (r.issuedUtcDate === targetDate && r.issuedCairoDate !== prevDate && r.receiptNumberDate === targetDate)
  );

  // Backfill any dbo.receipts rows dropped by ETA ELK partial-shard search pagination
  const seenValidUuids = new Set(validForTargetDate.map((r) => r.uuid.toLowerCase()).filter(Boolean));
  const seenValidDocs = new Set(validForTargetDate.map((r) => r.receiptNumber).filter(Boolean));
  const seenInvalidUuids = new Set(etaInvalidForTargetDate.map((r) => r.uuid.toLowerCase()).filter(Boolean));
  const seenInvalidDocs = new Set(etaInvalidForTargetDate.map((r) => r.receiptNumber).filter(Boolean));

  const missingLocalRows = (recTargetRes.recordset || []).filter((row) => {
    const uuidLower = cleanField(row.uuid).toLowerCase();
    const docNoEta = cleanField(row.docNoEta);
    if (uuidLower && (seenValidUuids.has(uuidLower) || seenInvalidUuids.has(uuidLower))) return false;
    if (docNoEta && (seenValidDocs.has(docNoEta) || seenInvalidDocs.has(docNoEta))) return false;
    return Boolean(uuidLower || docNoEta);
  });

  const elkSearchOmissionsBackfilled = [];
  const elkUnverifiedLocalReceipts = [];

  const CONCURRENCY = 6;
  let nextIdx = 0;
  let completed = 0;

  console.log(`[Stage 3c] Starting UUID backfill for ${missingLocalRows.length} ELK-omitted local receipts (concurrency=${CONCURRENCY})...`);

  async function backfillWorker() {
    while (true) {
      const idx = nextIdx++;
      if (idx >= missingLocalRows.length) break;
      const row = missingLocalRows[idx];
      const uuid = cleanField(row.uuid);
      const docNoEta = cleanField(row.docNoEta);
      const submissionId = cleanField(row.submissionId);
      const parsedNum = parseReceiptNumber(docNoEta);
      const bCodeLocal =
        row.branchCode !== null && row.branchCode !== undefined ? Number(row.branchCode) : parsedNum.branchCode;

      let receiptDetRes = { ok: false, status: 0, json: null };
      if (uuid) {
        try {
          receiptDetRes = await etaGetJson(token, `/api/v1/receipts/${encodeURIComponent(uuid)}/details`, 0);
          if (receiptDetRes.status === 429) {
            await sleep(1000);
            receiptDetRes = await etaGetJson(token, `/api/v1/receipts/${encodeURIComponent(uuid)}/details`, 0);
          }
        } catch {
          receiptDetRes = { ok: false, status: -1, json: null };
        }
      }

      if (receiptDetRes.ok && receiptDetRes.json?.receipt) {
        const rec = receiptDetRes.json.receipt;
        const rn = cleanField(rec.receiptNumber) || docNoEta;
        const parsedRn = parseReceiptNumber(rn);
        const posSerial = cleanField(rec.seller?.deviceSerialNumber || receiptDetRes.json.deviceSerialNumber);
        const bCode = resolveBranchCode(rn, posSerial, branchCodesBySerial) ?? bCodeLocal;
        const issued = cleanField(receiptDetRes.json.dateTimeIssued || rec.dateTimeIssued);
        const recv = cleanField(receiptDetRes.json.dateTimeReceived || rec.dateTimeReceived);
        const totalAmount = Number(rec.totalAmount ?? row.total ?? 0);
        const status = cleanField(rec.status) || (rec.longId ? "Valid" : "Unknown");
        const entry = {
          receiptNumber: rn,
          docNo: parsedRn.docNo || (row.docNo !== null && row.docNo !== undefined ? String(row.docNo) : null),
          uuid: cleanField(rec.uuid) || uuid,
          submissionUuid: cleanField(receiptDetRes.json.submissionUuid || submissionId),
          branchCode: bCode,
          branchName: getBranchName(bCode),
          posSerialNumber: normalizePosSerial(bCode, posSerial),
          submitterName: cleanField(receiptDetRes.json.submitterName),
          typeName: cleanField(rec.documentType?.receiptType),
          dateTimeIssued: issued,
          dateTimeReceived: recv,
          issuedUtcDate: issued.slice(0, 10),
          issuedCairoDate: toCairoDateYmd(issued),
          receiptNumberDate: parsedRn.receiptDate,
          includedVia: "uuid_details_backfill",
          totalAmount,
          status,
        };
        if (status.toLowerCase() === "valid") {
          validForTargetDate.push(entry);
          seenValidUuids.add(entry.uuid.toLowerCase());
          seenValidDocs.add(entry.receiptNumber);
        }
        elkSearchOmissionsBackfilled.push({
          receiptNumber: entry.receiptNumber,
          uuid: entry.uuid,
          submissionUuid: entry.submissionUuid,
          branchCode: entry.branchCode,
          branchName: entry.branchName,
          dateTimeIssued: entry.dateTimeIssued,
          totalAmount: round2(entry.totalAmount),
          status: entry.status,
          hasLongId: Boolean(rec.longId),
          source: "receipts_uuid_details",
        });
      } else {
        // Only fall back to submission details when receipt lookup returned HTTP 404 (possible Invalid receipt)
        let subDetRes = { ok: false, status: 0, json: null };
        let resolvedViaSub = false;
        if (receiptDetRes.status === 404 && submissionId) {
          try {
            subDetRes = await etaGetJson(
              token,
              `/api/v1/receiptsubmissions/${encodeURIComponent(submissionId)}/details?PageNo=1&PageSize=20`,
              0
            );
          } catch {
            subDetRes = { ok: false, status: -1, json: null };
          }
          if (subDetRes.ok && Array.isArray(subDetRes.json?.receipts)) {
            const matchedSubRec =
              subDetRes.json.receipts.find(
                (r) =>
                  (uuid && cleanField(r.uuid).toLowerCase() === uuid.toLowerCase()) ||
                  (docNoEta && cleanField(r.receiptNumber) === docNoEta)
              ) || subDetRes.json.receipts[0];
            if (matchedSubRec) {
              const rn = cleanField(matchedSubRec.receiptNumber) || docNoEta;
              const parsedRn = parseReceiptNumber(rn);
              const posSerial = cleanField(
                matchedSubRec.deviceSerialNumber || subDetRes.json.deviceSerialNumber
              );
              const bCode = resolveBranchCode(rn, posSerial, branchCodesBySerial) ?? bCodeLocal;
              const issued = cleanField(matchedSubRec.dateTimeIssued);
              const recv = cleanField(matchedSubRec.dateTimeReceived || subDetRes.json.dateTimeReceived);
              const recUuid = cleanField(matchedSubRec.uuid) || uuid;
              const status = cleanField(matchedSubRec.status) || "Unknown";

              if (status.toLowerCase() !== "valid") {
                const localErrMatch =
                  localErrByUuid.get(recUuid.toLowerCase()) || localErrByDocNoEta.get(rn) || null;
                const localRecMatch =
                  localRecByUuid.get(recUuid.toLowerCase()) || localRecByDocNoEta.get(rn) || null;
                etaInvalidForTargetDate.push({
                  receiptNumber: rn,
                  docNo: parsedRn.docNo,
                  branchCode: bCode,
                  branchName: getBranchName(bCode),
                  posSerialNumber: normalizePosSerial(bCode, posSerial),
                  submitterName: cleanField(subDetRes.json.submitterName),
                  uuid: recUuid,
                  submissionUuid: submissionId,
                  dateTimeIssued: issued,
                  issuedUtcDate: issued.slice(0, 10),
                  issuedCairoDate: toCairoDateYmd(issued),
                  receiptNumberDate: parsedRn.receiptDate,
                  dateTimeReceived: recv,
                  totalAmount: Number(matchedSubRec.totalAmount ?? row.total ?? 0),
                  status,
                  errors: normalizeEtaErrors(matchedSubRec.errors),
                  crossCheck: {
                    foundInLocalReceiptsErr: Boolean(localErrMatch),
                    localErrMatch: localErrMatch
                      ? {
                          errDate: localErrMatch.errDate,
                          uuid: localErrMatch.uuid,
                          errorCodes: localErrMatch.errorCodes,
                          errorMessage: localErrMatch.errorMessage,
                        }
                      : null,
                    foundInLocalReceiptsAcceptedTable: Boolean(localRecMatch),
                    localReceiptsMatch: localRecMatch
                      ? { recDate: localRecMatch.recDate, uuid: localRecMatch.uuid }
                      : null,
                  },
                });
                seenInvalidUuids.add(recUuid.toLowerCase());
                seenInvalidDocs.add(rn);
              } else {
                const entry = {
                  receiptNumber: rn,
                  docNo: parsedRn.docNo,
                  uuid: recUuid,
                  submissionUuid: submissionId,
                  branchCode: bCode,
                  branchName: getBranchName(bCode),
                  posSerialNumber: normalizePosSerial(bCode, posSerial),
                  submitterName: cleanField(subDetRes.json.submitterName),
                  typeName: cleanField(matchedSubRec.documentType),
                  dateTimeIssued: issued,
                  dateTimeReceived: recv,
                  issuedUtcDate: issued.slice(0, 10),
                  issuedCairoDate: toCairoDateYmd(issued),
                  receiptNumberDate: parsedRn.receiptDate,
                  includedVia: "submission_details_backfill",
                  totalAmount: Number(matchedSubRec.totalAmount ?? row.total ?? 0),
                  status: "Valid",
                };
                validForTargetDate.push(entry);
                seenValidUuids.add(entry.uuid.toLowerCase());
                seenValidDocs.add(entry.receiptNumber);
              }
              elkSearchOmissionsBackfilled.push({
                receiptNumber: rn,
                uuid: recUuid,
                submissionUuid: submissionId,
                branchCode: bCode,
                branchName: getBranchName(bCode),
                dateTimeIssued: issued,
                totalAmount: round2(matchedSubRec.totalAmount ?? row.total ?? 0),
                status,
                hasLongId: Boolean(matchedSubRec.longId),
                source: "submission_details_fallback",
              });
              resolvedViaSub = true;
            }
          }
        }
        if (!resolvedViaSub) {
          elkUnverifiedLocalReceipts.push({
            receiptNumber: docNoEta,
            uuid,
            submissionId,
            branchCode: bCodeLocal,
            branchName: getBranchName(bCodeLocal),
            receiptDetailsHttpStatus: receiptDetRes.status,
            submissionDetailsHttpStatus: subDetRes.status,
          });
        }
      }

      completed++;
      if (completed % 15 === 0 || completed === missingLocalRows.length) {
        console.log(`[Stage 3c] ${completed}/${missingLocalRows.length}...`);
      }
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(CONCURRENCY, missingLocalRows.length) }, () => backfillWorker())
  );

  console.log(
    `[Stage 3c] UUID backfill done: backfilled=${elkSearchOmissionsBackfilled.length}, unverified=${elkUnverifiedLocalReceipts.length}`
  );

  // Also check InProgress submissions received around targetDate .. nextDate+1
  const inProgressRecent = [];
  for (let p = 1; p <= 3; p++) {
    if (p > 1) await sleep(200);
    const res = await etaGetJson(
      token,
      `/api/v1/receiptsubmissions/recent?SortBy=DateTimeReceived&SortDir=Desc&PageNo=${p}&PageSize=100`
    );
    const subs = Array.isArray(res.json?.submissions) ? res.json.submissions : [];
    if (!subs.length) break;
    for (const s of subs) {
      if (
        cleanField(s.status) === "InProgress" &&
        String(s.dateTimeReceived ?? "") >= `${targetDate}T00:00:00Z`
      ) {
        inProgressRecent.push({
          submissionUuid: cleanField(s.submissionUuid),
          status: cleanField(s.status),
          dateTimeReceived: cleanField(s.dateTimeReceived),
          posSerialNumber: cleanField(s.posSerialNumber),
          submitterName: cleanField(s.submitterName),
          receiptsCount: Number(s.receiptsCount ?? 0),
        });
      }
    }
    const oldest = String(subs[subs.length - 1]?.dateTimeReceived ?? "");
    if (oldest < `${targetDate}T00:00:00Z`) break;
  }

  console.log(`[Stage 3d] InProgress scan done: count=${inProgressRecent.length}`);

  // --- Stage 4: Cross-Check local receipts_err for targetDate ---
  const validByReceiptNumber = new Map();
  for (const r of validForTargetDate) {
    validByReceiptNumber.set(r.receiptNumber, r);
  }
  const invalidByReceiptNumber = new Map();
  for (const r of etaInvalidForTargetDate) {
    invalidByReceiptNumber.set(r.receiptNumber, r);
  }

  const localErrCrossCheck = (errTargetRes.recordset || []).map((row) => {
    const docNoEta = cleanField(row.docNoEta);
    const parsedNum = parseReceiptNumber(docNoEta);
    const bCode = row.branchCode !== null && row.branchCode !== undefined ? Number(row.branchCode) : parsedNum.branchCode;
    const latestDetails = parseLocalErrDetails(row.details);
    const fallbackRawDetails = !latestDetails.hasDetails ? nonEmptyDetailsByDoc.get(docNoEta) : null;
    const effectiveDetails = latestDetails.hasDetails
      ? latestDetails
      : parseLocalErrDetails(fallbackRawDetails);
    const jsonMeta = parseLocalErrJsonMeta(row.rawJson);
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
    if (etaInvalidMatch) {
      statusOnEta = "ALSO_INVALID_ON_ETA_PORTAL";
    } else if (etaValidMatch) {
      statusOnEta = "RESOLVED_ON_ETA_VALID";
    }

    return {
      id: String(row.id),
      docNo: row.docNo !== null && row.docNo !== undefined ? String(row.docNo) : parsedNum.docNo,
      receiptNumber: docNoEta,
      branchCode: bCode,
      branchName: getBranchName(bCode),
      errDate: cleanField(row.errDate),
      uuid: cleanField(row.uuid),
      submissionId: cleanField(row.submissionId),
      documentType: cleanField(row.documentType),
      posSerial: jsonMeta.posSerial || (posSerialsByBranch.get(bCode) ? Array.from(posSerialsByBranch.get(bCode))[0] : null),
      dateTimeIssuedFromJson: jsonMeta.dateTimeIssued,
      totalAmount: totalAmount !== null ? round2(totalAmount) : null,
      attempts: Number(row.attempts ?? 1),
      latestRowHadEmptyDetails: !latestDetails.hasDetails,
      errorCodes: effectiveDetails.errorCodes,
      errorMessage: effectiveDetails.errorMessage,
      inLocalReceipts,
      statusOnEta,
      matchedEtaValidUuid: etaValidMatch?.uuid || null,
      matchedEtaValidIssued: etaValidMatch?.dateTimeIssued || null,
      matchedEtaInvalidUuid: etaInvalidMatch?.uuid || null,
    };
  });

  // --- Stage 5: Branch Aggregation ---
  const branchSet = new Set(HIGHLIGHT_BRANCH_CODES);
  for (const r of validForTargetDate) if (r.branchCode !== null) branchSet.add(r.branchCode);
  for (const r of etaInvalidForTargetDate) if (r.branchCode !== null) branchSet.add(r.branchCode);
  for (const r of localErrCrossCheck) if (r.branchCode !== null) branchSet.add(r.branchCode);
  for (const [bCode] of localTargetByBranchCount.entries()) branchSet.add(bCode);

  const branches = Array.from(branchSet)
    .sort((a, b) => a - b)
    .map((bCode) => {
      const bValid = validForTargetDate.filter((r) => r.branchCode === bCode);
      const bEtaInv = etaInvalidForTargetDate.filter((r) => r.branchCode === bCode);
      const bLocalErr = localErrCrossCheck.filter((r) => r.branchCode === bCode);

      const errorCounter = new Map();
      for (const inv of bEtaInv) {
        const codes = new Set(inv.errors.map((e) => e.code).filter(Boolean));
        for (const c of codes) incCounter(errorCounter, `ETA:${c}`);
      }
      for (const le of bLocalErr) {
        if (le.errorCodes.length === 0) {
          incCounter(errorCounter, "LOCAL_ERR:NO_DETAILS");
        } else {
          for (const c of le.errorCodes) incCounter(errorCounter, `LOCAL_ERR:${c}`);
        }
      }

      const serials = new Set(posSerialsByBranch.get(bCode) || []);
      for (const r of bValid) if (r.posSerialNumber) serials.add(r.posSerialNumber);
      for (const r of bEtaInv) if (r.posSerialNumber) serials.add(r.posSerialNumber);

      return {
        branchCode: bCode,
        branchName: getBranchName(bCode),
        isHighlightBranch: HIGHLIGHT_BRANCH_CODES.includes(bCode),
        posSerials: Array.from(serials),
        validCount: bValid.length,
        validTotal: round2(bValid.reduce((s, r) => s + Number(r.totalAmount || 0), 0)),
        localReceiptsCount: localTargetByBranchCount.get(bCode) || 0,
        etaInvalidCount: bEtaInv.length,
        etaInvalidTotal: round2(bEtaInv.reduce((s, r) => s + Number(r.totalAmount || 0), 0)),
        etaInvalidReceipts: bEtaInv.map((r) => ({
          docNo: r.docNo,
          receiptNumber: r.receiptNumber,
          uuid: r.uuid,
          submissionUuid: r.submissionUuid,
          dateTimeIssued: r.dateTimeIssued,
          totalAmount: round2(r.totalAmount),
          errors: r.errors,
          crossCheck: r.crossCheck,
        })),
        localErrUniqueCount: bLocalErr.length,
        localErrUnresolvedCount: bLocalErr.filter((e) => e.statusOnEta === "STILL_UNRESOLVED_SYNC_ERR").length,
        localErrResolvedCount: bLocalErr.filter((e) => e.statusOnEta === "RESOLVED_ON_ETA_VALID").length,
        localErrReceipts: bLocalErr.map((e) => ({
          docNo: e.docNo,
          receiptNumber: e.receiptNumber,
          uuid: e.uuid,
          totalAmount: e.totalAmount,
          attempts: e.attempts,
          errorCodes: e.errorCodes,
          errorMessage: e.errorMessage,
          statusOnEta: e.statusOnEta,
          inLocalReceipts: e.inLocalReceipts,
        })),
        topErrorCodes: sortedCounterArray(errorCounter, 10),
      };
    });

  const totals = {
    validCount: validForTargetDate.length,
    validTotal: round2(validForTargetDate.reduce((s, r) => s + Number(r.totalAmount || 0), 0)),
    localReceiptsCount: (recTargetRes.recordset || []).length,
    etaInvalidCount: etaInvalidForTargetDate.length,
    etaInvalidTotal: round2(etaInvalidForTargetDate.reduce((s, r) => s + Number(r.totalAmount || 0), 0)),
    etaInvalidRecentWindowCount: etaInvalidRecentWindow.length,
    localErrUniqueCount: localErrCrossCheck.length,
    localErrResolvedOnEtaValidCount: localErrCrossCheck.filter((e) => e.statusOnEta === "RESOLVED_ON_ETA_VALID").length,
    localErrStillUnresolvedCount: localErrCrossCheck.filter((e) => e.statusOnEta === "STILL_UNRESOLVED_SYNC_ERR").length,
    localErrAlsoInvalidOnEtaCount: localErrCrossCheck.filter((e) => e.statusOnEta === "ALSO_INVALID_ON_ETA_PORTAL").length,
    inProgressSubmissionsSinceTargetDate: inProgressRecent.length,
  };

  const report = {
    meta: {
      auditDate: targetDate,
      generatedAt: new Date().toISOString(),
      mode: "READ_ONLY",
      dateGroupingRule:
        "Strictly by dateTimeIssued: Cairo UTC+2 day (prevDate 22:00:00Z .. targetDate 21:59:59Z) plus any targetDate 22:00:00Z..23:59:59Z receipts whose receiptNumber embeds targetDate.",
      searchWindows: [
        { label: windowA.label, fromIso: windowA.fromIso, toIso: windowA.toIso, rawCount: windowA.rawCount, metadataPages: windowA.metadataPages },
        { label: windowB.label, fromIso: windowB.fromIso, toIso: windowB.toIso, rawCount: windowB.rawCount, metadataPages: windowB.metadataPages },
      ],
      dedupedSearchTotal: allValidByUuid.size,
      excludedOutsideTargetDateCount: excludedFromTargetDate.length,
      otherStatusInSearchCount: otherStatusInSearch.length,
      earlyNextDayUtcInspection: windowBInspection,
      invalidSubmissionsApiMeta: invMeta,
      invalidSubmissionsTotalFetched: invalidSubmissionsAll.length,
      invalidSubmissionsCheckedForDetails: relevantInvSubs.length,
      invalidSubmissionsDetailsFailedCount: invalidSubmissionsDetailsFailed.length,
      invalidSubmissionsDetailsFailed,
      inProgressSubmissionsSinceTargetDate: inProgressRecent,
      elkSearchOmissionsBackfilledCount: elkSearchOmissionsBackfilled.length,
      elkSearchOmissionsBackfilled,
      elkUnverifiedLocalReceiptsCount: elkUnverifiedLocalReceipts.length,
      elkUnverifiedLocalReceipts,
    },
    existingEndpointsAudit: {
      integratedInEtaServiceJs: [
        {
          endpoint: "GET /api/v1/receipts/search",
          status: "VALID_ONLY_ELK_SHARD_DROP_RISK",
          notes: "Ignores Status=Invalid and returns Valid receipts only. ETA ELK backend drops partial shards during pagination (e.g., PageSize=100 returned 98 + 39 = 137 of 153 on 2026-12-28). Backfill omissions via GET /api/v1/receipts/{uuid}/details.",
        },
        {
          endpoint: "GET /api/v1/receipts/recent",
          status: "BROKEN_FOR_INVALID_AND_PARTIAL_PAGES",
          notes: "Returns HTTP 500 ElkSystemError when Status=Invalid. Without Status filter, also suffers ELK partial pages (e.g., 99, 72, 90 out of 100 — only 118 of 153 receipts for 2026-12-28).",
        },
        {
          endpoint: "GET /api/v1/receiptsubmissions/recent?Status=Invalid",
          status: "WORKS_LAST_30_DAYS",
          notes: "Returns async Invalid submissions over last 1 month (maxRecordsCount=3000). Status=PartiallyValid returns HTTP 400.",
        },
        {
          endpoint: "GET /api/v1/receiptsubmissions/{submissionUuid}/details",
          status: "WORKS_FULL_ERRORS",
          notes: "Returns full per-receipt validation error tree (stepId, stepName, error.errorCode, error.innerError[].errorCode, error, errorAr).",
        },
      ],
      probedNotIntegrated: [
        {
          endpoint: "GET /api/v1/receipts/{uuid}/details",
          status: "WORKS_FOR_VALID_404_FOR_INVALID",
          notes: "Returns HTTP 200 with full receipt payload + longId for Valid receipts (ideal for backfilling ELK search dropouts). Returns HTTP 404 ReceiptNotFound for async Invalid receipts.",
        },
      ],
      portalCaptureNeededOnlyFor:
        "Historical async Invalid receipts older than 30 days (since receiptsubmissions/recent only returns 1 month of submissions).",
    },
    totals,
    branches,
    etaInvalidForTargetDate,
    etaInvalidRecentWindow,
    localReceiptsErr3DaySummary,
    localErrCrossCheck,
  };

  const outDir = path.join(ROOT_DIR, "tmp");
  fs.mkdirSync(outDir, { recursive: true });
  const outPath = path.join(outDir, `eta-step2-audit-${targetDate}.json`);
  fs.writeFileSync(outPath, JSON.stringify(report, null, 2), "utf8");

  console.log(`\nSaved JSON report to: ${outPath}`);
  console.log(`Totals (${targetDate}):`, JSON.stringify(totals, null, 2));

  console.log("\n=== Markdown Summary Table ===");
  console.log("| Branch_Code | Branch_Name | Valid_Count | Valid_Total | Invalid_Count | Invalid_Receipt_Numbers | Top_Error_Codes |");
  console.log("| ---: | --- | ---: | ---: | ---: | --- | --- |");
  for (const b of branches) {
    const invNums = b.etaInvalidReceipts.length
      ? b.etaInvalidReceipts.map((r) => r.receiptNumber).join(", ")
      : "—";
    const errCodes = b.topErrorCodes.length
      ? b.topErrorCodes.map((e) => `${e.code} (${e.count})`).join(", ")
      : "—";
    console.log(
      `| ${b.branchCode} | ${b.branchName} | ${b.validCount} | ${b.validTotal.toFixed(2)} | ${b.etaInvalidCount} | ${invNums} | ${errCodes} |`
    );
  }

  console.log("\n=== ELK Search Omissions Backfilled via UUID/Submission Details ===");
  console.log(`Backfilled: ${elkSearchOmissionsBackfilled.length}, Unverified: ${elkUnverifiedLocalReceipts.length}`);
  for (const b of elkSearchOmissionsBackfilled) {
    console.log(`  ${b.receiptNumber} | branch=${b.branchCode} | status=${b.status} | issued=${b.dateTimeIssued} | total=${b.totalAmount} | via=${b.source}`);
  }
  if (elkUnverifiedLocalReceipts.length > 0) {
    console.log("  UNVERIFIED:", JSON.stringify(elkUnverifiedLocalReceipts));
  }

  console.log("\n=== Window B (early UTC next day) inspection ===");
  console.log(JSON.stringify(windowBInspection));

  console.log("\n=== ETA Invalid Recent Window (2026-12-26..2026-12-29) ===");
  for (const inv of etaInvalidRecentWindow) {
    console.log(
      `  ${inv.receiptNumber} | branch=${inv.branchCode} | issued=${inv.dateTimeIssued} | recv=${inv.dateTimeReceived} | total=${inv.totalAmount} | errors=${inv.errors.map((e) => e.code).join(",")} | inLocalErr=${inv.crossCheck.foundInLocalReceiptsErr} | inLocalReceipts=${inv.crossCheck.foundInLocalReceiptsAcceptedTable}`
    );
  }

  console.log("\n=== Local receipts_err Cross-Check (2026-12-28) ===");
  for (const le of localErrCrossCheck) {
    console.log(
      `  ${le.receiptNumber} | branch=${le.branchCode} | attempts=${le.attempts} | total=${le.totalAmount} | codes=${le.errorCodes.join(",") || "NONE"} | emptyLatest=${le.latestRowHadEmptyDetails} | inLocalReceipts=${le.inLocalReceipts} | statusOnEta=${le.statusOnEta}`
    );
  }

  process.exit(0);
}

main().catch((err) => {
  console.error("[Step 2 Audit Error]", err.message);
  process.exit(1);
});
