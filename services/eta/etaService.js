/**
 * دور الملف: طبقة الخدمات الرئيسية لمنظومة ETA Guardian (استعلام الأخطاء SARGable، معاينة الإصلاح، إعادة إرسال إيصال واحد، والبحث المباشر في ETA).
 * المدخلات: معاملات الفلترة والترقيم ومعرف الإيصال المفرد.
 * المخرجات: نتائج منظمة دون تعديل الجداول القديمة (WITH (NOLOCK)) ودون تسريب أي أسرار أو توكنات.
 */

import { etaConfig } from "../../config/env.js";
import { getEtaPool, createEtaRequest, sql } from "../../db/etaPool.js";
import { normalizeDateRange } from "../../utils/dateUtils.js";
import { analyzeAndDryRunFix } from "./etaAutoFixer.js";
import { computeEtaReceiptUuid } from "./etaReceiptUuid.js";
import { getResubmittedIds, recordResubmittedReceipt } from "./etaResubmitStore.js";

let tokenCache = null;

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
