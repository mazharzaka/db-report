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
      secondarySections: config.secondarySections,
    };

    setCachedReport(cacheKey, eDate, payload);
    return payload;
  }
}
