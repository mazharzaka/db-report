/**
 * دور الملف: خدمة تقارير دريم زو (Dream Zoo) — الاعتماد الحصري على كاش السيستم.
 *
 * منطق الحسابات والتقسيمات (DECIMAL(18, 6) + قطع عند رقمين عشريين Math.trunc):
 * 1. الكاش من [dbo].[Pos_item_post] (ISNULL(Void_item, 0) = 0 AND Branch_Code = 117):
 *    - كود 228 (تذكرة 30): 10 لـ Dream Park / 20 لـ ZOO (نسبة 10 : 20)
 *    - كود 204 (تذكرة 20): 5 لـ Dream Park / 15 لـ ZOO (نسبة 5 : 15)
 *    - كود 227 (تذكرة 25): 10 لـ Dream Park / 15 لـ ZOO (نسبة 10 : 15)
 * 2. الضريبة والصافي:
 *    - Gross = Cash Dream Park + Cash ZOO
 *    - VAT (14/114) = Gross * 14 / 114
 *    - Net = Gross - VAT
 */

import { getPool, sql, createRequest } from "../db/sqlPool.js";
import { getTodayDateString, getYesterdayDateString, normalizeDateRange } from "../utils/dateUtils.js";
import { getCachedReport, setCachedReport } from "../utils/cache.js";

const SCALE = 1_000_000n;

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

function trunc2FromScaled6(scaled) {
  const truncatedCents = scaled / 10_000n;
  return Number(truncatedCents) / 100;
}

const CASH_CODES = ["228", "204", "227"];

async function fetchZooPosCashRows(startDate, endDateNextDay) {
  try {
    const pool = await getPool();
    const req = createRequest(pool, 30000);
    req.input("startDate", sql.Date, startDate);
    req.input("endDateNextDay", sql.Date, endDateNextDay);
    const res = await req.query(`
      SELECT
        CONVERT(VARCHAR(10), CAST(p.[Doc_Date] AS DATE), 23) AS [period],
        CAST(p.[item_Code] AS VARCHAR(50)) AS [itemCode],
        CAST(SUM(ISNULL(p.[Item_Qunt], 0)) AS DECIMAL(18, 6)) AS [qty]
      FROM [dbo].[Pos_item_post] p WITH (NOLOCK)
      WHERE ISNULL(p.[Void_item], 0) = 0
        AND CAST(p.[Branch_Code] AS INT) = 117
        AND p.[Doc_Date] >= @startDate
        AND p.[Doc_Date] < @endDateNextDay
        AND CAST(p.[item_Code] AS VARCHAR(50)) IN (${CASH_CODES.map((c) => `'${c}'`).join(",")})
      GROUP BY CAST(p.[Doc_Date] AS DATE), CAST(p.[item_Code] AS VARCHAR(50));
    `);
    return res.recordset || [];
  } catch (err) {
    console.warn("[ZooReportService] Pos_item_post query failed:", err.message);
    return [];
  }
}

function getOrCreateDay(map, date) {
  if (!map.has(date)) {
    map.set(date, {
      date,
      qty30_228: 0n,
      qty20_204: 0n,
      qty25_227: 0n,
    });
  }
  return map.get(date);
}

const calcVat14 = (scaled) => (scaled * 14n) / 114n;

export const ZooReportService = {
  async getZooReport({ startDate, endDate, bypassCache = false } = {}) {
    const t0 = Date.now();
    const { startDate: sDate, endDate: eDate, endDateNextDay } = normalizeDateRange(
      startDate || getYesterdayDateString(),
      endDate || getTodayDateString()
    );

    const cacheKey = `zoo_cash_report_${sDate}_${eDate}`;
    if (!bypassCache) {
      const cached = getCachedReport(cacheKey);
      if (cached) {
        return { ...cached, meta: { ...cached.meta, cached: true } };
      }
    }

    const posRows = await fetchZooPosCashRows(sDate, endDateNextDay);
    const dayMap = new Map();

    for (const r of posRows) {
      const day = getOrCreateDay(dayMap, r.period);
      const code = String(r.itemCode || "").trim();
      const qtyScaled = toScaled6(r.qty);

      if (code === "228") {
        day.qty30_228 += qtyScaled;
      } else if (code === "204") {
        day.qty20_204 += qtyScaled;
      } else if (code === "227") {
        day.qty25_227 += qtyScaled;
      }
    }

    const sortedDates = Array.from(dayMap.keys()).sort();
    let totCashDream = 0n;
    let totCashZoo = 0n;
    let totGross = 0n;
    let totVatDream = 0n;
    let totVatZoo = 0n;
    let totVatAll = 0n;
    let totNetDream = 0n;
    let totNetZoo = 0n;
    let totNetAll = 0n;

    const rows = sortedDates.map((date) => {
      const d = dayMap.get(date);
      const cashDreamScaled = d.qty30_228 * 10n + d.qty20_204 * 5n + d.qty25_227 * 10n;
      const cashZooScaled = d.qty30_228 * 20n + d.qty20_204 * 15n + d.qty25_227 * 15n;
      const grossScaled = cashDreamScaled + cashZooScaled;

      const vatDreamScaled = calcVat14(cashDreamScaled);
      const vatZooScaled = calcVat14(cashZooScaled);
      const vatTotalScaled = calcVat14(grossScaled);

      const netDreamScaled = cashDreamScaled - vatDreamScaled;
      const netZooScaled = cashZooScaled - vatZooScaled;
      const netTotalScaled = grossScaled - vatTotalScaled;

      totCashDream += cashDreamScaled;
      totCashZoo += cashZooScaled;
      totGross += grossScaled;
      totVatDream += vatDreamScaled;
      totVatZoo += vatZooScaled;
      totVatAll += vatTotalScaled;
      totNetDream += netDreamScaled;
      totNetZoo += netZooScaled;
      totNetAll += netTotalScaled;

      return {
        date,
        cashDreamPark: trunc2FromScaled6(cashDreamScaled),
        cashZoo: trunc2FromScaled6(cashZooScaled),
        grossRevenue: trunc2FromScaled6(grossScaled),
        vatDreamPark: trunc2FromScaled6(vatDreamScaled),
        vatZoo: trunc2FromScaled6(vatZooScaled),
        vatTotal: trunc2FromScaled6(vatTotalScaled),
        netDreamPark: trunc2FromScaled6(netDreamScaled),
        netZoo: trunc2FromScaled6(netZooScaled),
        netTotal: trunc2FromScaled6(netTotalScaled),
        breakdown: {
          qty30_228: trunc2FromScaled6(d.qty30_228),
          qty20_204: trunc2FromScaled6(d.qty20_204),
          qty25_227: trunc2FromScaled6(d.qty25_227),
        },
      };
    });

    const result = {
      success: true,
      meta: {
        startDate: sDate,
        endDate: eDate,
        executionTimeMs: Date.now() - t0,
        cached: false,
        precision: "DECIMAL(18,6)",
        roundingRule: "trunc_2_decimals",
      },
      table1: {
        rows,
        totals: {
          cashDreamPark: trunc2FromScaled6(totCashDream),
          cashZoo: trunc2FromScaled6(totCashZoo),
          grossRevenue: trunc2FromScaled6(totGross),
          vatDreamPark: trunc2FromScaled6(totVatDream),
          vatZoo: trunc2FromScaled6(totVatZoo),
          vatTotal: trunc2FromScaled6(totVatAll),
          netDreamPark: trunc2FromScaled6(totNetDream),
          netZoo: trunc2FromScaled6(totNetZoo),
          netTotal: trunc2FromScaled6(totNetAll),
        },
      },
    };

    setCachedReport(cacheKey, result);
    return result;
  },
};
