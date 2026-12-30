/**
 * Read-only 30-day Step 2 Discovery Audit Script (2026-11-30 .. 2026-12-30).
 * Strictly READ-ONLY: zero ETA receipt submissions/POSTs, zero SQL writes, zero .env edits, zero secrets logged/exported.
 *
 * Usage:
 *   node scripts/eta-step2-audit-30d.mjs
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

const FROM_DATE = "2026-11-30";
const TO_DATE = "2026-12-30";
const TO_NEXT_DATE = "2026-12-31";
const CROSS_CHECK_FROM_DATE = "2026-11-28";

const REQUEST_TIMEOUT_MS = 15_000;
const DELAY_BETWEEN_CALLS_MS = 400;
const MAX_RETRIES = 2; // 3 total attempts
const RETRY_BACKOFF_MS = 2_000;

const httpTelemetry = [];

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function cleanField(val) {
  return String(val ?? "").replace(/[\r\n]+/g, " ").trim();
}

function round2(val) {
  return Math.round((Number(val) || 0) * 100) / 100;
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

function parseRetryAfterMs(headerVal) {
  if (!headerVal) return 0;
  const seconds = Number(headerVal);
  if (Number.isFinite(seconds) && seconds > 0) {
    return Math.min(15_000, Math.round(seconds * 1000));
  }
  return 0;
}

function classifyNetworkError(err) {
  if (err?.name === "AbortError") return "timeout";
  const code = err?.cause?.code || err?.code || "";
  if (code === "UND_ERR_CONNECT_TIMEOUT" || code === "ETIMEDOUT") return "timeout";
  if (code === "UND_ERR_SOCKET" || code === "ECONNRESET") return "socket_error";
  const msg = `${String(err?.message ?? "")} ${String(err?.cause?.message ?? "")}`;
  if (msg.includes("other side closed") || msg.includes("ECONNRESET")) return "socket_error";
  if (msg.includes("timeout")) return "timeout";
  return "network_error";
}

function isRetryableStatus(status) {
  return [404, 429, 500, 502, 503, 504].includes(status);
}

async function getEtaTokenWithRetry() {
  if (!etaConfig.clientId || !etaConfig.clientSecret) {
    throw new Error("Missing ETA_CLIENT_ID or ETA_CLIENT_SECRET in environment.");
  }
  const body = new URLSearchParams({
    grant_type: "client_credentials",
    client_id: etaConfig.clientId,
    client_secret: etaConfig.clientSecret,
    scope: "InvoicingAPI",
  });

  for (let attempt = 1; attempt <= MAX_RETRIES + 1; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const res = await fetch(etaConfig.tokenUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          posserial: etaConfig.posSerial,
          pososversion: "windows",
        },
        body: body.toString(),
        signal: controller.signal,
      });
      if (res.ok) {
        const data = await res.json();
        if (!data?.access_token) throw new Error("Missing access_token in response");
        return data.access_token;
      }
      if (!isRetryableStatus(res.status) || attempt > MAX_RETRIES) {
        throw new Error(`ETA token request failed with HTTP ${res.status}`);
      }
      console.warn(`[Token] Attempt ${attempt} returned HTTP ${res.status}; retrying in ${RETRY_BACKOFF_MS}ms...`);
    } catch (err) {
      if (attempt > MAX_RETRIES) {
        throw err;
      }
      console.warn(`[Token] Attempt ${attempt} failed (${classifyNetworkError(err)}); retrying in ${RETRY_BACKOFF_MS}ms...`);
    } finally {
      clearTimeout(timer);
    }
    await sleep(RETRY_BACKOFF_MS);
  }
  throw new Error("ETA token acquisition failed after retries.");
}

async function trackedEtaGet(token, label, pathWithQuery, extraMeta = {}) {
  const attempts = [];
  let finalOk = false;
  let finalStatus = 0;
  let finalJson = null;

  for (let attemptNo = 1; attemptNo <= MAX_RETRIES + 1; attemptNo++) {
    const t0 = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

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
      const durationMs = Date.now() - t0;
      const json = await res.json().catch(() => null);
      finalStatus = res.status;

      if (res.ok) {
        finalOk = true;
        finalJson = json;
        attempts.push({ attemptNo, status: res.status, errorType: null, durationMs });
        break;
      }

      const errorType =
        res.status === 500
          ? "http_500"
          : res.status === 429
            ? "http_429"
            : res.status === 404
              ? "http_404"
              : res.status >= 500
                ? `http_${res.status}`
                : `http_${res.status}`;
      attempts.push({ attemptNo, status: res.status, errorType, durationMs });

      if (!isRetryableStatus(res.status) || attemptNo > MAX_RETRIES) {
        finalJson = json;
        break;
      }

      const waitMs =
        res.status === 429
          ? Math.max(RETRY_BACKOFF_MS, parseRetryAfterMs(res.headers.get("retry-after")))
          : RETRY_BACKOFF_MS;
      clearTimeout(timer);
      await sleep(waitMs);
    } catch (err) {
      const durationMs = Date.now() - t0;
      const errorType = classifyNetworkError(err);
      finalStatus = -1;
      attempts.push({ attemptNo, status: -1, errorType, durationMs });

      if (attemptNo > MAX_RETRIES) {
        break;
      }
      clearTimeout(timer);
      await sleep(RETRY_BACKOFF_MS);
    } finally {
      clearTimeout(timer);
    }
  }

  const recoveredOnAttempt = finalOk && attempts.length > 1 ? attempts.length : null;
  const permanentlyFailed = !finalOk;

  httpTelemetry.push({
    label,
    ...extraMeta,
    ok: finalOk,
    finalStatus,
    attemptCount: attempts.length,
    recoveredOnAttempt,
    permanentlyFailed,
    attempts,
  });

  return {
    ok: finalOk,
    status: finalStatus,
    json: finalJson,
    attempts,
    recoveredOnAttempt,
    permanentlyFailed,
  };
}

function summarizeTelemetry(records) {
  let succeededAttempt1 = 0;
  let failedAttempt1Total = 0;
  let failedAttempt1Http500 = 0;
  let failedAttempt1TimeoutOrSocket = 0;
  let failedAttempt1Http404 = 0;
  let failedAttempt1Http429 = 0;
  let failedAttempt1Other = 0;
  let recoveredOnRetry1 = 0; // attempt 2
  let recoveredOnRetry2 = 0; // attempt 3
  let permanentlyFailedCount = 0;

  for (const r of records) {
    const first = r.attempts[0];
    if (first && first.errorType === null) {
      succeededAttempt1 += 1;
    } else if (first) {
      failedAttempt1Total += 1;
      if (first.errorType === "http_500") failedAttempt1Http500 += 1;
      else if (first.errorType === "timeout" || first.errorType === "socket_error" || first.errorType === "network_error") {
        failedAttempt1TimeoutOrSocket += 1;
      } else if (first.errorType === "http_404") failedAttempt1Http404 += 1;
      else if (first.errorType === "http_429") failedAttempt1Http429 += 1;
      else failedAttempt1Other += 1;
    }

    if (r.recoveredOnAttempt === 2) recoveredOnRetry1 += 1;
    else if (r.recoveredOnAttempt === 3) recoveredOnRetry2 += 1;
    else if (r.permanentlyFailed) permanentlyFailedCount += 1;
  }

  return {
    totalRequests: records.length,
    succeededAttempt1,
    failedAttempt1Total,
    failedAttempt1Breakdown: {
      http500: failedAttempt1Http500,
      timeoutOrSocket: failedAttempt1TimeoutOrSocket,
      http404: failedAttempt1Http404,
      http429: failedAttempt1Http429,
      other: failedAttempt1Other,
    },
    recoveredOnRetry1,
    recoveredOnRetry2,
    transientFlakesRecovered: recoveredOnRetry1 + recoveredOnRetry2,
    permanentlyFailedCount,
  };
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

async function main() {
  console.log(`[30d Audit] Starting strictly READ-ONLY audit (${FROM_DATE} .. ${TO_DATE})`);

  const [etaPool, mainPool] = await Promise.all([getEtaPool(), getPool()]);

  // Stage 1: Branch & POS Metadata + SQL Cross-check sets
  const [branchsRes, pcPosRes, localRecCrossRes, rawErrCountRes, dedupErrRes, fallbackErrRes] =
    await Promise.all([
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
      createEtaRequest(etaPool)
        .input("fromCross", sql.Date, CROSS_CHECK_FROM_DATE)
        .input("toNext", sql.Date, TO_NEXT_DATE)
        .query(`
          SELECT
            CONVERT(varchar(10), [Date], 23) AS recDate,
            Doc_no_ETA AS docNoEta,
            uuid
          FROM dbo.receipts WITH (NOLOCK)
          WHERE [Date] >= @fromCross AND [Date] < @toNext;
        `),
      createEtaRequest(etaPool)
        .input("fromDate", sql.Date, FROM_DATE)
        .input("toNext", sql.Date, TO_NEXT_DATE)
        .query(`
          SELECT COUNT(*) AS totalRawRows
          FROM dbo.receipts_err WITH (NOLOCK)
          WHERE [Date] >= @fromDate AND [Date] < @toNext;
        `),
      createEtaRequest(etaPool, 60_000)
        .input("fromDate", sql.Date, FROM_DATE)
        .input("toNext", sql.Date, TO_NEXT_DATE)
        .query(`
          WITH Ranked AS (
            SELECT
              id,
              Doc_no_ETA AS docNoEta,
              CONVERT(varchar(10), [Date], 23) AS errDate,
              Branch_Code AS branchCode,
              uuid,
              Total AS total,
              CAST(details AS nvarchar(max)) AS details,
              ROW_NUMBER() OVER (PARTITION BY Doc_no_ETA ORDER BY id DESC) AS rn,
              COUNT(*) OVER (PARTITION BY Doc_no_ETA) AS attempts
            FROM dbo.receipts_err WITH (NOLOCK)
            WHERE [Date] >= @fromDate AND [Date] < @toNext
          )
          SELECT
            r.id,
            r.docNoEta,
            r.errDate,
            r.branchCode,
            r.uuid,
            r.total,
            r.details,
            r.attempts,
            CASE WHEN EXISTS (
              SELECT 1 FROM dbo.receipts rec WITH (NOLOCK)
              WHERE rec.Doc_no_ETA = r.docNoEta
            ) THEN 1 ELSE 0 END AS inLocalReceipts
          FROM Ranked r
          WHERE r.rn = 1
          ORDER BY r.errDate DESC, r.branchCode, r.docNoEta;
        `),
      createEtaRequest(etaPool, 60_000)
        .input("fromDate", sql.Date, FROM_DATE)
        .input("toNext", sql.Date, TO_NEXT_DATE)
        .query(`
          WITH NonEmpty AS (
            SELECT
              Doc_no_ETA AS docNoEta,
              CAST(details AS nvarchar(max)) AS details,
              ROW_NUMBER() OVER (PARTITION BY Doc_no_ETA ORDER BY id DESC) AS rn
            FROM dbo.receipts_err WITH (NOLOCK)
            WHERE [Date] >= @fromDate AND [Date] < @toNext
              AND details IS NOT NULL AND DATALENGTH(details) > 0
          )
          SELECT docNoEta, details
          FROM NonEmpty
          WHERE rn = 1;
        `),
    ]);

  console.log(
    `[SQL] Done: localReceipts(crossCheck)=${localRecCrossRes.recordset.length}, errRawRows=${rawErrCountRes.recordset[0]?.totalRawRows ?? 0}, errUniqueDocs=${dedupErrRes.recordset.length}`
  );

  const branchNameByCode = new Map();
  for (const r of branchsRes.recordset || []) {
    const code = Number(r.branchCode);
    const name = formatBranchDisplayName(r.aname, r.ename);
    if (name && !branchNameByCode.has(code)) branchNameByCode.set(code, name);
  }
  const branchCodesBySerial = new Map();
  for (const r of pcPosRes.recordset || []) {
    if (r.branchCode === null || r.branchCode === undefined) continue;
    const code = Number(r.branchCode);
    const pcName = cleanField(r.pcName);
    if (pcName && !branchNameByCode.has(code)) branchNameByCode.set(code, pcName);
    const rawSerial = cleanField(r.posserial);
    const normSerial = normalizePosSerial(code, rawSerial);
    for (const s of [normSerial, rawSerial]) {
      if (!s) continue;
      const upper = s.toUpperCase();
      if (!branchCodesBySerial.has(upper)) branchCodesBySerial.set(upper, []);
      if (!branchCodesBySerial.get(upper).includes(code)) branchCodesBySerial.get(upper).push(code);
    }
  }
  const getBranchName = (code) => {
    if (code === null || code === undefined) return "Unknown";
    return branchNameByCode.get(Number(code)) || `Branch ${code}`;
  };

  // Cross-check lookup sets for Portal Invalid receipts
  const localRecDocSet = new Set();
  const localRecUuidSet = new Set();
  for (const r of localRecCrossRes.recordset || []) {
    const doc = cleanField(r.docNoEta);
    const u = cleanField(r.uuid).toLowerCase();
    if (doc) localRecDocSet.add(doc);
    if (u) localRecUuidSet.add(u);
  }

  const nonEmptyDetailsByDoc = new Map();
  for (const r of fallbackErrRes.recordset || []) {
    nonEmptyDetailsByDoc.set(cleanField(r.docNoEta), r.details);
  }

  const localErrDocSet = new Set();
  const localErrUuidSet = new Set();
  for (const r of dedupErrRes.recordset || []) {
    const doc = cleanField(r.docNoEta);
    const u = cleanField(r.uuid).toLowerCase();
    if (doc) localErrDocSet.add(doc);
    if (u) localErrUuidSet.add(u);
  }

  // Stage 2: Full 30-Day Async Invalid Portal Audit (sequential, concurrency=1, 400ms delay)
  const token = await getEtaTokenWithRetry();
  console.log("[ETA] OAuth token acquired cleanly.");

  const invalidSubs = [];
  let recentMeta = null;
  let totalPages = 1;

  for (let p = 1; p <= totalPages && p <= 20; p++) {
    if (p > 1) await sleep(DELAY_BETWEEN_CALLS_MS);
    const res = await trackedEtaGet(
      token,
      "submissions_recent",
      `/api/v1/receiptsubmissions/recent?Status=Invalid&SortBy=DateTimeReceived&SortDir=Desc&PageNo=${p}&PageSize=50`,
      { pageNo: p }
    );
    console.log(`[Recent] Page ${p} -> HTTP ${res.status} (attempts=${res.attempts.length})`);
    if (!res.ok) {
      throw new Error(`GET /api/v1/receiptsubmissions/recent failed on page ${p} (HTTP ${res.status})`);
    }
    const list = Array.isArray(res.json?.submissions) ? res.json.submissions : [];
    invalidSubs.push(...list);
    if (res.json?.metadata) {
      recentMeta = res.json.metadata;
      totalPages = Math.max(1, Number(res.json.metadata.totalPages ?? 1));
    } else {
      break;
    }
  }

  // Deduplicate submissions by submissionUuid
  const subMap = new Map();
  for (const s of invalidSubs) {
    const id = cleanField(s.submissionUuid);
    if (id && !subMap.has(id)) subMap.set(id, s);
  }
  const uniqueSubs = Array.from(subMap.values()).sort((a, b) =>
    String(b.dateTimeReceived ?? "").localeCompare(String(a.dateTimeReceived ?? ""))
  );
  console.log(`[Recent] Unique Invalid submissions fetched: ${uniqueSubs.length} (API metadata totalCount=${recentMeta?.totalCount ?? "?"})`);

  const portalInvalidReceipts = [];
  const permanentlyFailedSubmissions = [];

  for (let i = 0; i < uniqueSubs.length; i++) {
    await sleep(DELAY_BETWEEN_CALLS_MS);
    const sub = uniqueSubs[i];
    const subUuid = cleanField(sub.submissionUuid);
    const res = await trackedEtaGet(
      token,
      "submission_details",
      `/api/v1/receiptsubmissions/${encodeURIComponent(subUuid)}/details?PageNo=1&PageSize=100`,
      { submissionUuid: subUuid }
    );
    console.log(
      `[Details] ${i + 1}/${uniqueSubs.length} ${subUuid} -> HTTP ${res.status} (attempts=${res.attempts.length}${res.recoveredOnAttempt ? `, recovered#${res.recoveredOnAttempt}` : ""})`
    );

    if (!res.ok) {
      permanentlyFailedSubmissions.push({
        submissionUuid: subUuid,
        dateTimeReceived: cleanField(sub.dateTimeReceived),
        submitterName: cleanField(sub.submitterName),
        posSerialNumber: cleanField(sub.posSerialNumber),
        receiptsCount: Number(sub.receiptsCount ?? 0),
        finalStatus: res.status,
        attempts: res.attempts,
      });
      continue;
    }

    const receipts = Array.isArray(res.json?.receipts) ? res.json.receipts : [];
    for (const r of receipts) {
      if (cleanField(r.status).toLowerCase() === "valid") continue;
      const docNoEta = cleanField(r.receiptNumber);
      const parsedNum = parseReceiptNumber(docNoEta);
      const posSerial = cleanField(r.deviceSerialNumber || sub.posSerialNumber);
      const bCode = resolveBranchCode(docNoEta, posSerial, branchCodesBySerial);
      const uuid = cleanField(r.uuid);
      const normErrors = normalizeEtaErrors(r.errors);

      const inLocalReceipts =
        (uuid && localRecUuidSet.has(uuid.toLowerCase())) || (docNoEta && localRecDocSet.has(docNoEta));
      const inLocalReceiptsErr =
        (uuid && localErrUuidSet.has(uuid.toLowerCase())) || (docNoEta && localErrDocSet.has(docNoEta));

      portalInvalidReceipts.push({
        dateTimeIssued: cleanField(r.dateTimeIssued),
        dateTimeReceived: cleanField(r.dateTimeReceived || sub.dateTimeReceived),
        issuedDate: cleanField(r.dateTimeIssued).slice(0, 10),
        branchCode: bCode,
        branchName: getBranchName(bCode),
        posSerialNumber: normalizePosSerial(bCode, posSerial),
        submitterName: cleanField(sub.submitterName),
        receiptNumber: docNoEta,
        docNo: parsedNum.docNo,
        uuid,
        submissionUuid: subUuid,
        totalAmount: Number(r.totalAmount ?? 0),
        status: cleanField(r.status) || "Invalid",
        errors: normErrors,
        errorCodes: [...new Set(normErrors.map((e) => e.code).filter(Boolean))],
        inLocalReceipts: Boolean(inLocalReceipts),
        inLocalReceiptsErr: Boolean(inLocalReceiptsErr),
      });
    }
  }

  portalInvalidReceipts.sort((a, b) =>
    String(b.dateTimeIssued || b.dateTimeReceived).localeCompare(String(a.dateTimeIssued || a.dateTimeReceived))
  );

  // Stage 3: HTTP 500 Reliability Analysis
  const telemetryOverall = summarizeTelemetry(httpTelemetry);
  const telemetryRecent = summarizeTelemetry(
    httpTelemetry.filter((t) => t.label === "submissions_recent")
  );
  const telemetryDetails = summarizeTelemetry(
    httpTelemetry.filter((t) => t.label === "submission_details")
  );

  // Stage 4: Local dbo.receipts_err 30-day aggregation
  const totalRawRows = Number(rawErrCountRes.recordset[0]?.totalRawRows ?? 0);
  const localErrByCodeMap = new Map();
  const localErrByBranchMap = new Map();
  const unresolvedDocs = [];
  let retriedAndInLocalReceiptsCount = 0;
  let unresolvedNotInLocalReceiptsCount = 0;

  for (const row of dedupErrRes.recordset || []) {
    const docNoEta = cleanField(row.docNoEta);
    const parsedNum = parseReceiptNumber(docNoEta);
    const bCode =
      row.branchCode !== null && row.branchCode !== undefined
        ? Number(row.branchCode)
        : parsedNum.branchCode;
    const attempts = Number(row.attempts ?? 1);
    const inLocalReceipts = Boolean(row.inLocalReceipts);
    if (inLocalReceipts) retriedAndInLocalReceiptsCount += 1;
    else unresolvedNotInLocalReceiptsCount += 1;

    const latestDetails = parseLocalErrDetails(row.details);
    const effectiveDetails = latestDetails.hasDetails
      ? latestDetails
      : parseLocalErrDetails(nonEmptyDetailsByDoc.get(docNoEta));
    const codes = effectiveDetails.errorCodes.length > 0 ? effectiveDetails.errorCodes : ["NO_DETAILS"];

    for (const c of codes) {
      if (!localErrByCodeMap.has(c)) {
        localErrByCodeMap.set(c, { code: c, uniqueDocs: 0, unresolvedCount: 0, retriedCount: 0, rawAttempts: 0 });
      }
      const entry = localErrByCodeMap.get(c);
      entry.uniqueDocs += 1;
      entry.rawAttempts += attempts;
      if (inLocalReceipts) entry.retriedCount += 1;
      else entry.unresolvedCount += 1;
    }

    const bKey = bCode ?? -1;
    if (!localErrByBranchMap.has(bKey)) {
      localErrByBranchMap.set(bKey, {
        branchCode: bCode,
        branchName: getBranchName(bCode),
        uniqueDocs: 0,
        unresolvedCount: 0,
        retriedCount: 0,
        rawAttempts: 0,
        codeCounts: new Map(),
      });
    }
    const bEntry = localErrByBranchMap.get(bKey);
    bEntry.uniqueDocs += 1;
    bEntry.rawAttempts += attempts;
    if (inLocalReceipts) bEntry.retriedCount += 1;
    else bEntry.unresolvedCount += 1;
    for (const c of codes) {
      bEntry.codeCounts.set(c, (bEntry.codeCounts.get(c) || 0) + 1);
    }

    if (!inLocalReceipts) {
      unresolvedDocs.push({
        errDate: cleanField(row.errDate),
        branchCode: bCode,
        branchName: getBranchName(bCode),
        receiptNumber: docNoEta,
        uuid: cleanField(row.uuid),
        totalAmount: row.total !== null && row.total !== undefined ? round2(row.total) : null,
        attempts,
        errorCodes: codes,
        errorMessage: effectiveDetails.errorMessage,
      });
    }
  }

  const localErrByCode = Array.from(localErrByCodeMap.values()).sort(
    (a, b) => b.uniqueDocs - a.uniqueDocs || a.code.localeCompare(b.code)
  );
  const localErrByBranch = Array.from(localErrByBranchMap.values())
    .map((b) => ({
      branchCode: b.branchCode,
      branchName: b.branchName,
      uniqueDocs: b.uniqueDocs,
      unresolvedCount: b.unresolvedCount,
      retriedCount: b.retriedCount,
      rawAttempts: b.rawAttempts,
      topErrorCodes: Array.from(b.codeCounts.entries())
        .map(([code, count]) => ({ code, count }))
        .sort((a, b) => b.count - a.count),
    }))
    .sort((a, b) => b.unresolvedCount - a.unresolvedCount || b.uniqueDocs - a.uniqueDocs);

  // Portal Async error code aggregation
  const portalErrByCodeMap = new Map();
  for (const inv of portalInvalidReceipts) {
    const codes = inv.errorCodes.length > 0 ? inv.errorCodes : ["UNKNOWN"];
    for (const c of codes) {
      if (!portalErrByCodeMap.has(c)) {
        portalErrByCodeMap.set(c, {
          code: c,
          uniqueReceipts: 0,
          falselyInLocalReceiptsCount: 0,
          totalAmount: 0,
        });
      }
      const entry = portalErrByCodeMap.get(c);
      entry.uniqueReceipts += 1;
      if (inv.inLocalReceipts) entry.falselyInLocalReceiptsCount += 1;
      entry.totalAmount += Number(inv.totalAmount || 0);
    }
  }
  const portalErrByCode = Array.from(portalErrByCodeMap.values())
    .map((e) => ({ ...e, totalAmount: round2(e.totalAmount) }))
    .sort((a, b) => b.uniqueReceipts - a.uniqueReceipts || a.code.localeCompare(b.code));

  const summaryByErrorCode = [
    ...portalErrByCode.map((e) => ({
      errorCode: e.code,
      source: "Portal Async (ETA)",
      uniqueReceipts: e.uniqueReceipts,
      unresolvedCount: e.uniqueReceipts,
      inLocalReceiptsNote: `${e.falselyInLocalReceiptsCount}/${e.uniqueReceipts} falsely in dbo.receipts`,
    })),
    ...localErrByCode.map((e) => ({
      errorCode: e.code,
      source: "Local Sync (receipts_err)",
      uniqueReceipts: e.uniqueDocs,
      unresolvedCount: e.unresolvedCount,
      inLocalReceiptsNote: `${e.retriedCount} retried/in dbo.receipts, ${e.unresolvedCount} unresolved`,
    })),
  ];

  const report = {
    meta: {
      fromDate: FROM_DATE,
      toDate: TO_DATE,
      generatedAt: new Date().toISOString(),
      mode: "READ_ONLY",
      concurrency: 1,
      delayBetweenCallsMs: DELAY_BETWEEN_CALLS_MS,
      maxRetries: MAX_RETRIES,
      retryBackoffMs: RETRY_BACKOFF_MS,
      requestTimeoutMs: REQUEST_TIMEOUT_MS,
      invalidSubmissionsApiMeta: recentMeta,
      uniqueInvalidSubmissionsCount: uniqueSubs.length,
    },
    totals: {
      portalInvalidSubmissionsFetched: uniqueSubs.length,
      portalInvalidSubmissionsSucceeded: uniqueSubs.length - permanentlyFailedSubmissions.length,
      portalInvalidSubmissionsPermanentlyFailed: permanentlyFailedSubmissions.length,
      portalInvalidReceiptsCount: portalInvalidReceipts.length,
      portalInvalidReceiptsTotalAmount: round2(
        portalInvalidReceipts.reduce((s, r) => s + Number(r.totalAmount || 0), 0)
      ),
      portalInvalidFalselyInLocalReceiptsCount: portalInvalidReceipts.filter((r) => r.inLocalReceipts).length,
      localErrRawRows: totalRawRows,
      localErrUniqueDocs: dedupErrRes.recordset.length,
      localErrRetriedInLocalReceiptsCount: retriedAndInLocalReceiptsCount,
      localErrUnresolvedNotInLocalReceiptsCount: unresolvedNotInLocalReceiptsCount,
    },
    summaryByErrorCode,
    portalErrByCode,
    portalInvalidReceipts,
    httpReliability: {
      overall: telemetryOverall,
      submissionsRecent: telemetryRecent,
      submissionDetails: telemetryDetails,
      permanentlyFailedSubmissions,
      telemetry: httpTelemetry,
    },
    localReceiptsErr30d: {
      totalRawRows,
      uniqueDocs: dedupErrRes.recordset.length,
      retriedAndInLocalReceiptsCount,
      unresolvedNotInLocalReceiptsCount,
      byErrorCode: localErrByCode,
      byBranch: localErrByBranch,
      unresolvedDocs,
    },
  };

  const outDir = path.join(ROOT_DIR, "tmp");
  fs.mkdirSync(outDir, { recursive: true });
  const outPath = path.join(outDir, "eta-step2-audit-last-30-days.json");
  fs.writeFileSync(outPath, JSON.stringify(report, null, 2), "utf8");

  console.log(`\nSaved JSON report to: ${outPath}`);
  console.log("Totals:", JSON.stringify(report.totals, null, 2));

  console.log("\n=== TABLE 1: Summary by Error Code ===");
  console.log("| Error_Code | Source | Unique_Receipts | Unresolved | Notes |");
  console.log("| --- | --- | ---: | ---: | --- |");
  for (const row of summaryByErrorCode) {
    console.log(`| ${row.errorCode} | ${row.source} | ${row.uniqueReceipts} | ${row.unresolvedCount} | ${row.inLocalReceiptsNote} |`);
  }

  console.log("\n=== TABLE 2: All Portal Invalid Receipts ===");
  console.log("| Date | Branch | Receipt Number | Total | Errors | In dbo.receipts? |");
  console.log("| --- | --- | --- | ---: | --- | --- |");
  for (const r of portalInvalidReceipts) {
    const errText = r.errors.map((e) => `${e.code || e.errorCode}: ${e.message}`).join("; ") || "—";
    console.log(
      `| ${r.issuedDate || r.dateTimeIssued.slice(0, 10)} | ${r.branchCode ?? "?"} (${r.branchName}) | ${r.receiptNumber} | ${r.totalAmount} | ${errText} | ${r.inLocalReceipts ? "YES (false positive)" : "NO"} |`
    );
  }

  console.log("\n=== TABLE 3: HTTP 500 Retry Stats ===");
  console.log("| Endpoint | Total | Ok_Attempt_1 | Fail_Attempt_1 | 500_A1 | Timeout/Sock_A1 | 404_A1 | Recovered_R2 | Recovered_R3 | Permanently_Failed |");
  console.log("| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |");
  for (const [name, s] of [
    ["ALL", telemetryOverall],
    ["submissions/recent", telemetryRecent],
    ["submissions/{id}/details", telemetryDetails],
  ]) {
    console.log(
      `| ${name} | ${s.totalRequests} | ${s.succeededAttempt1} | ${s.failedAttempt1Total} | ${s.failedAttempt1Breakdown.http500} | ${s.failedAttempt1Breakdown.timeoutOrSocket} | ${s.failedAttempt1Breakdown.http404} | ${s.recoveredOnRetry1} | ${s.recoveredOnRetry2} | ${s.permanentlyFailedCount} |`
    );
  }

  if (permanentlyFailedSubmissions.length > 0) {
    console.log("\nPermanently Failed Submissions:", JSON.stringify(permanentlyFailedSubmissions));
  }

  console.log("\n=== Local receipts_err by Branch (Top 15 / with unresolved) ===");
  for (const b of localErrByBranch.slice(0, 20)) {
    console.log(
      `  Branch ${b.branchCode} (${b.branchName}): unique=${b.uniqueDocs}, unresolved=${b.unresolvedCount}, retried=${b.retriedCount}, codes=${b.topErrorCodes.map((x) => `${x.code}(${x.count})`).join(",")}`
    );
  }

  process.exit(0);
}

main().catch((err) => {
  console.error("[30d Audit Error]", err.message);
  process.exit(1);
});
