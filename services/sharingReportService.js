/**
 * دور الملف: خدمة تقارير الأنشطة المشتركة والاستحقاقات (شيرنج / Accruals) المعزولة بالكامل عن القطاعات الستة (1-6).
 * المدخلات: معاملات النطاق الزمني (startDate, endDate, bypassCache) وإعدادات العقود من data/sharing_contracts.json.
 * المخرجات: كائن التقرير المالي بدقة DECIMAL(18, 6) في الحسابات البينية والقطع عند رقمين عشريين (Math.trunc) للعرض.
 */

import fs from "fs/promises";
import path from "path";
import { fileURLToPath } from "url";
import { getPool, sql, createRequest, bindIntList } from "../db/sqlPool.js";
import { getTodayDateString, getYesterdayDateString, normalizeDateRange } from "../utils/dateUtils.js";
import { getCachedReport, setCachedReport } from "../utils/cache.js";
import { fetchItemLevelReportData } from "./itemLevelReportService.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const CONTRACTS_FILE = path.join(__dirname, "..", "data", "sharing_contracts.json");

const SCALE = 1_000_000n;
const HUNDRED_SCALE = 100_000_000n;

/**
 * تحويل رقم أو نص مالي إلى عدد صحيح مُقاس بـ 10^6 لمحاكاة DECIMAL(18, 6) بدون أخطاء الفاصلة العائمة.
 */
function toScaled6(value) {
  if (typeof value === "bigint") return value;
  const num = Number(value);
  if (!Number.isFinite(num)) return 0n;
  const str = num.toFixed(6);
  const negative = str.startsWith("-");
  const clean = negative ? str.slice(1) : str;
  const [intPart, fracPart = ""] = clean.split(".");
  const paddedFrac = (fracPart + "000000").slice(0, 6);
  const scaled = BigInt(intPart || "0") * SCALE + BigInt(paddedFrac);
  return negative ? -scaled : scaled;
}

/**
 * حساب نسبة مئوية من مبلغ مُقاس بـ 10^6 مع الحفاظ على دقة 6 علامات عشرية.
 */
function pctOfScaled6(amountScaled, pctValue) {
  const pctScaled = toScaled6(pctValue);
  return (amountScaled * pctScaled) / HUNDRED_SCALE;
}

/**
 * قطع القيمة المُقاسة بـ 10^6 عند رقمين عشريين فقط (Math.trunc semantics بدون تقريب).
 */
function trunc2FromScaled6(scaled) {
  const truncatedCents = scaled / 10_000n;
  return Number(truncatedCents) / 100;
}

async function loadSharingConfig() {
  try {
    const raw = await fs.readFile(CONTRACTS_FILE, "utf-8");
    const parsed = JSON.parse(raw);
    return {
      activities: Array.isArray(parsed.activities) ? parsed.activities : [],
      block1Activities: parsed.block1Activities || {},
      secondarySections: parsed.secondarySections || {
        horrorCastle: { title: "قلعة الرعب", status: "placeholder", notes: "", items: [] },
        contracts: [],
        terms: [],
      },
    };
  } catch (err) {
    console.warn("[SharingReportService] Failed to read sharing_contracts.json:", err.message);
    return {
      activities: [],
      secondarySections: {
        horrorCastle: { title: "قلعة الرعب", status: "placeholder", notes: "", items: [] },
        contracts: [],
        terms: [],
      },
    };
  }
}

async function fetchBranchGrossSalesMap(branchCodes, startDate, endDateNextDay) {
  const salesMap = new Map();
  if (!branchCodes.length) {
    return { salesMap, dbSynced: true };
  }

  try {
    const pool = await getPool();
    const req = createRequest(pool, 30000);
    req.input("startDate", sql.Date, startDate);
    req.input("endDateNextDay", sql.Date, endDateNextDay);
    const branchPh = bindIntList(req, "shBranch", branchCodes);

    const res = await req.query(`
      SELECT
        CAST([Branch_Code] AS INT) AS [branchCode],
        CAST(ISNULL(SUM(CAST([Net_Price] AS DECIMAL(18, 6))), 0) AS DECIMAL(18, 6)) AS [grossSales]
      FROM [dbo].[Pos_item_post] WITH (NOLOCK)
      WHERE [Post_Date] >= @startDate
        AND [Post_Date] < @endDateNextDay
        AND [Branch_Code] IN (${branchPh})
      GROUP BY CAST([Branch_Code] AS INT);
    `);

    for (const row of res.recordset || []) {
      const code = String(row.branchCode);
      salesMap.set(code, toScaled6(row.grossSales));
    }
    return { salesMap, dbSynced: true };
  } catch (err) {
    console.warn("[SharingReportService] DB query skipped/fallback:", err.message);
    return { salesMap, dbSynced: false };
  }
}

const BLOCK1_ACTIVITIES = [
  { key: "funny_slides", label: "Funny Slides", sectorType: 2, branchCode: "115", partnerSharePct: 50, dreamParkSharePct: 50, taxRate: 0.0712427219, source: "sql" },
  { key: "mohmmod", label: "Mohmmod", sectorType: 6, branchCode: "mask", partnerSharePct: 40, dreamParkSharePct: 60, taxRate: 0, source: "sql" },
  { key: "horrors_citadel", label: "7D - Horrors Citadel", sectorType: 2, branchCode: "4", partnerSharePct: 50, dreamParkSharePct: 50, taxRate: 0.1442388566, source: "sql" },
  { key: "dream_zoo", label: "DREAM ZOO", sectorType: null, branchCode: "117", partnerSharePct: 60, dreamParkSharePct: 40, taxRate: 0, source: "sql" },
  { key: "lazer_zoon", label: "Lazer Zoon", sectorType: 2, branchCode: "14", partnerSharePct: 50, dreamParkSharePct: 50, taxRate: 0.1422737317, source: "sql" },
  { key: "horse", label: "Horse", sectorType: 2, branchCode: "113", partnerSharePct: 40, dreamParkSharePct: 60, taxRate: 0.1401193380, source: "sql" },
];

const ZOO_ITEM_CODES = ["154", "165", "292", "205"];

const SETTLEMENT_ITEM_TO_ACTIVITY = new Map([
  ["46", "funny_slides"],
  ["8", "mohmmod"],
  ["17", "horrors_citadel"],
  ["41", "horrors_citadel"],
  ["180", "horrors_citadel"],
  ["45", "lazer_zoon"],
  ["53", "lazer_zoon"],
  ["44", "horse"],
  ["563", "horse"],
  ...ZOO_ITEM_CODES.map((code) => [code, "dream_zoo"]),
]);

function round2(n) {
  const x = Number(n) || 0;
  return Math.round((x + Math.sign(x) * 1e-9) * 100) / 100;
}

async function fetchZooDaily(startDate, endDate) {
  try {
    const pool = await getPool();
    const req = createRequest(pool, 30000);
    req.input("startDate", sql.Date, startDate);
    req.input("endDateNextDay", sql.Date, new Date(new Date(`${endDate}T00:00:00Z`).getTime() + 86400000).toISOString().slice(0, 10));
    const res = await req.query(`
      SELECT
        CONVERT(VARCHAR(10), CAST(p.[Doc_Date] AS DATE), 23) AS [period],
        CAST(SUM(ROUND(p.[Item_Price] * (1.0 + (ISNULL(NULLIF(p.[item_Sels_Tax_P], 0), 14.0) / 100.0)), 2) * ISNULL(p.[Item_Qunt], 0)) AS DECIMAL(18, 6)) AS [total],
        CAST(SUM(ISNULL(p.[Item_Qunt], 0)) AS DECIMAL(18, 2)) AS [cover]
      FROM [dbo].[Pos_item_post] p WITH (NOLOCK)
      WHERE ISNULL(p.[Void_item], 0) = 0
        AND p.[Doc_Date] >= @startDate AND p.[Doc_Date] < @endDateNextDay
        AND CAST(p.[Branch_Code] AS INT) = 117
        AND CAST(p.[item_Code] AS VARCHAR(50)) IN (${ZOO_ITEM_CODES.map((c) => `'${c}'`).join(",")})
      GROUP BY CAST(p.[Doc_Date] AS DATE);
    `);
    return res.recordset || [];
  } catch (err) {
    console.warn("[SharingReportService] Zoo query failed:", err.message);
    return [];
  }
}

async function fetchBlock1Settlements(startDate, endDate) {
  try {
    const pool = await getPool();
    const req = createRequest(pool, 30000);
    req.input("startDate", sql.Date, startDate);
    req.input("endDate", sql.Date, endDate);
    const res = await req.query(`
      SELECT
        CONVERT(VARCHAR(10), CAST(m.[Doc_Date] AS DATE), 23) AS [period],
        CAST(d.[Item_Code] AS VARCHAR(50)) AS [itemCode],
        SUM(ISNULL(d.[Item_Qunt], 0)) AS [cover],
        CAST(SUM(ISNULL(d.[Item_Qunt], 0) * ISNULL(d.[Item_Price], 0)) AS DECIMAL(18, 6)) AS [total]
      FROM [dbo].[receipts_Master] m WITH (NOLOCK)
      INNER JOIN [dbo].[receipts_Details] d WITH (NOLOCK)
        ON m.[Branch_Code] = d.[Branch_Code]
        AND m.[Stor_Code] = d.[Stor_Code]
        AND m.[Book_Code] = d.[Book_Code]
        AND m.[Doc_NO] = d.[Doc_NO]
      WHERE m.[Stor_Code] = 1001
        AND m.[Book_Code] = 2
        AND CAST(m.[Doc_Date] AS DATE) BETWEEN @startDate AND @endDate
      GROUP BY CAST(m.[Doc_Date] AS DATE), CAST(d.[Item_Code] AS VARCHAR(50));
    `);
    return res.recordset || [];
  } catch (err) {
    console.warn("[SharingReportService] Settlements query failed:", err.message);
    return [];
  }
}

async function buildBlock1Data(startDate, endDate) {
  const cfg = await loadSharingConfig();
  for (const act of BLOCK1_ACTIVITIES) {
    const o = cfg.block1Activities?.[act.key];
    if (!o) continue;
    if (Number.isFinite(Number(o.partnerSharePct))) act.partnerSharePct = Number(o.partnerSharePct);
    if (Number.isFinite(Number(o.dreamParkSharePct))) act.dreamParkSharePct = Number(o.dreamParkSharePct);
    if (Number.isFinite(Number(o.taxRate))) act.taxRate = Number(o.taxRate);
  }
  const [sec2Daily, sec6Daily, zooRows, settlementRows] = await Promise.all([
    fetchItemLevelReportData({ startDate, endDate, granularity: "day", sectorType: 2 }).catch(() => ({ records: [] })),
    fetchItemLevelReportData({ startDate, endDate, granularity: "day", sectorType: 6 }).catch(() => ({ records: [] })),
    fetchZooDaily(startDate, endDate),
    fetchBlock1Settlements(startDate, endDate),
  ]);

  const dateMap = new Map();
  const ensureDate = (d) => {
    if (!dateMap.has(d)) {
      const values = {};
      const covers = {};
      for (const act of BLOCK1_ACTIVITIES) {
        values[act.key] = 0;
        covers[act.key] = 0;
      }
      dateMap.set(d, { date: d, values, covers, rowTotal: 0 });
    }
    return dateMap.get(d);
  };

  for (const rec of sec2Daily?.records || []) {
    const d = String(rec.period || "").slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) continue;
    const act = BLOCK1_ACTIVITIES.find((a) => a.sectorType === 2 && a.branchCode === String(rec.branchCode));
    if (!act) continue;
    const bucket = ensureDate(d);
    const val = round2(rec.total || 0);
    bucket.values[act.key] = round2(bucket.values[act.key] + val);
    bucket.covers[act.key] += Number(rec.cover) || 0;
  }

  for (const rec of sec6Daily?.records || []) {
    const d = String(rec.period || "").slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) continue;
    const act = BLOCK1_ACTIVITIES.find((a) => a.sectorType === 6 && a.branchCode === String(rec.branchCode));
    if (!act) continue;
    const bucket = ensureDate(d);
    const val = round2(rec.total || 0);
    bucket.values[act.key] = round2(bucket.values[act.key] + val);
    bucket.covers[act.key] += Number(rec.cover) || 0;
  }

  for (const rec of zooRows) {
    const d = String(rec.period || "").slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) continue;
    const bucket = ensureDate(d);
    bucket.values.dream_zoo = round2(bucket.values.dream_zoo + round2(rec.total || 0));
    bucket.covers.dream_zoo += Number(rec.cover) || 0;
  }

  // sec2Daily و sec6Daily يتضمنان بالفعل تسويات receipts_Details؛ ندمج تسويات dream_zoo فقط ونسجل ملخص التسويات للشفافية
  const settlementsSummary = {};
  for (const act of BLOCK1_ACTIVITIES) {
    settlementsSummary[act.key] = 0;
  }
  for (const rec of settlementRows) {
    const actKey = SETTLEMENT_ITEM_TO_ACTIVITY.get(String(rec.itemCode || "").trim());
    if (!actKey) continue;
    const val = round2(rec.total || 0);
    settlementsSummary[actKey] = round2((settlementsSummary[actKey] || 0) + val);
    if (actKey === "dream_zoo") {
      const d = String(rec.period || "").slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) continue;
      const bucket = ensureDate(d);
      bucket.values.dream_zoo = round2(bucket.values.dream_zoo + val);
      bucket.covers.dream_zoo += Number(rec.cover) || 0;
    }
  }

  const dailyRows = [...dateMap.values()]
    .sort((a, b) => a.date.localeCompare(b.date))
    .map((r) => {
      let rowSumScaled = 0n;
      for (const act of BLOCK1_ACTIVITIES) {
        rowSumScaled += toScaled6(r.values[act.key] || 0);
      }
      return { ...r, rowTotal: trunc2FromScaled6(rowSumScaled) };
    });

  const totals = {};
  const tax = {};
  const vat = {};
  const net = {};
  const partnerShare = {};
  const countOfTicket = {};
  const companyShare = {};
  const expencesAsContract = {};

  for (const act of BLOCK1_ACTIVITIES) {
    let sumScaled = 0n;
    let ticketCnt = 0;
    for (const r of dailyRows) {
      sumScaled += toScaled6(r.values[act.key] || 0);
      ticketCnt += r.covers[act.key] || 0;
    }
    const tot = round2(Number(sumScaled) / 1_000_000);
    const taxVal = act.taxRate ? round2(tot * act.taxRate) : 0;
    const netVal = round2(tot - taxVal);

    let pShare = 0;
    if (act.key === "funny_slides") {
      pShare = round2(tot * 0.5 - taxVal);
    } else if (act.key === "mohmmod") {
      pShare = round2(tot * 0.4 - taxVal);
    } else if (act.key === "horrors_citadel" || act.key === "lazer_zoon") {
      pShare = round2((tot - taxVal) * 0.5);
    } else if (act.key === "horse") {
      pShare = round2((tot - taxVal) * 0.4);
    } else if (act.key === "dream_zoo") {
      pShare = round2(tot * 0.6);
    } else {
      pShare = round2((netVal * act.partnerSharePct) / 100);
    }

    const vatVal = act.key === "dream_zoo" ? round2((pShare * 14) / 114) : 0;
    const cShare = 0; // خصم شهري يدوي اختياري — الافتراضي 0

    totals[act.key] = tot;
    tax[act.key] = taxVal;
    vat[act.key] = vatVal;
    net[act.key] = netVal;
    partnerShare[act.key] = pShare;
    countOfTicket[act.key] = ticketCnt;
    companyShare[act.key] = cShare;
    expencesAsContract[act.key] = round2(pShare - cShare);
  }

  return {
    columns: BLOCK1_ACTIVITIES,
    dailyRows,
    summary: {
      totals,
      tax,
      vat,
      net,
      partnerShare,
      countOfTicket,
      companyShare,
      expencesAsContract,
      settlements: settlementsSummary,
    },
  };
}

export class SharingReportService {
  static async getSharingReport({
    startDate,
    endDate,
    bypassCache = false,
  } = {}) {
    const t0 = Date.now();
    const defaultStart = getYesterdayDateString();
    const defaultEnd = getTodayDateString();
    const { startDate: sDate, endDate: eDate, endDateNextDay } = normalizeDateRange(
      startDate || defaultStart,
      endDate || defaultEnd
    );

    const cacheKey = JSON.stringify(["sharing_v1", sDate, eDate]);
    if (!bypassCache) {
      const cached = getCachedReport(cacheKey);
      if (cached) {
        return {
          ...cached,
          meta: {
            ...cached.meta,
            cached: true,
            executionTimeMs: Date.now() - t0,
          },
        };
      }
    }

    const config = await loadSharingConfig();
    const numericBranchCodes = config.activities
      .map((a) => Number(a.branchCode))
      .filter((code) => Number.isInteger(code) && code > 0);

    const { salesMap, dbSynced } = await fetchBranchGrossSalesMap(
      [...new Set(numericBranchCodes)],
      sDate,
      endDateNextDay
    );

    let sumGross = 0n;
    let sumTax = 0n;
    let sumNet = 0n;
    let sumDeductions = 0n;
    let sumPartner = 0n;
    let sumDreamPark = 0n;

    const records = config.activities.map((act) => {
      const bCodeStr = act.branchCode !== null && act.branchCode !== undefined
        ? String(act.branchCode).trim()
        : null;

      const grossScaled = bCodeStr && salesMap.has(bCodeStr)
        ? salesMap.get(bCodeStr)
        : toScaled6(act.fallbackGrossSales ?? 0);

      const taxRate = Number(act.activityTaxRate) || 0;
      const partnerPct = Number(act.partnerSharePct) || 0;
      const dreamParkPct = Number(act.dreamParkSharePct) || 0;
      const fixedDeductionScaled = toScaled6(act.fixedDeduction ?? 0);

      // الضريبة: إذا كان المبلغ شامل الضريبة أو نسبة مباشرة على النشاط
      const taxAmountScaled = pctOfScaled6(grossScaled, taxRate);
      const netScaled = grossScaled - taxAmountScaled;
      const distributableScaled = netScaled - fixedDeductionScaled;

      const partnerShareScaled = pctOfScaled6(distributableScaled, partnerPct);
      const dreamParkShareScaled = pctOfScaled6(distributableScaled, dreamParkPct);

      sumGross += grossScaled;
      sumTax += taxAmountScaled;
      sumNet += netScaled;
      sumDeductions += fixedDeductionScaled;
      sumPartner += partnerShareScaled;
      sumDreamPark += dreamParkShareScaled;

      return {
        id: String(act.id || ""),
        activityName: String(act.activityName || ""),
        partnerName: String(act.partnerName || ""),
        branchCode: bCodeStr,
        grossSales: trunc2FromScaled6(grossScaled),
        activityTaxRate: trunc2FromScaled6(toScaled6(taxRate)),
        activityTaxAmount: trunc2FromScaled6(taxAmountScaled),
        netSales: trunc2FromScaled6(netScaled),
        partnerSharePct: trunc2FromScaled6(toScaled6(partnerPct)),
        dreamParkSharePct: trunc2FromScaled6(toScaled6(dreamParkPct)),
        fixedDeduction: trunc2FromScaled6(fixedDeductionScaled),
        partnerShareAmount: trunc2FromScaled6(partnerShareScaled),
        dreamParkShareAmount: trunc2FromScaled6(dreamParkShareScaled),
        isPlaceholder: Boolean(act.isPlaceholder),
        notes: act.notes ? String(act.notes) : null,
      };
    });

    const block1 = await buildBlock1Data(sDate, eDate);

    const payload = {
      success: true,
      meta: {
        startDate: sDate,
        endDate: eDate,
        executionTimeMs: Date.now() - t0,
        precision: "DECIMAL(18,6)",
        roundingRule: "trunc_2_decimals",
        dbSynced,
        cached: false,
      },
      summary: {
        totalGrossSales: trunc2FromScaled6(sumGross),
        totalActivityTax: trunc2FromScaled6(sumTax),
        totalNetSales: trunc2FromScaled6(sumNet),
        totalFixedDeductions: trunc2FromScaled6(sumDeductions),
        totalPartnerShare: trunc2FromScaled6(sumPartner),
        totalDreamParkShare: trunc2FromScaled6(sumDreamPark),
      },
      records,
      block1,
      secondarySections: config.secondarySections,
    };

    setCachedReport(cacheKey, eDate, payload);
    return payload;
  }
}
