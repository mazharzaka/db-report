/**
 * دور الملف: خدمة مطابقة الألعاب الكبرى (Type 2 - Major Rides) يوم بيوم بين الكاش/الخزنة وتقرير السيستم.
 * المدخلات: نطاق التواريخ (startDate, endDate)، صفوف الإدخال اليدوي (manualEntries)، وهامش التطابق (tolerance).
 * المخرجات: تفصيل الألعاب الكبرى (14 لعبة + الإجمالي وطرق الدفع)، مطابقة الكاش/الخزنة يوم بيوم، وبنود الشيت التالت للفروق الفعلية فقط.
 */

import { getPool, createRequest, bindIntList } from "../db/sqlPool.js";
import { normalizeDateRange } from "../utils/dateUtils.js";
import { fetchItemLevelReportData } from "./itemLevelReportService.js";
import { getBranchTypeMap, resolveItemLevelBranchCodes, routeItemToSectorAndGame } from "./sectorRouting.js";

const round2 = (n) => Math.round(((Number(n) || 0) + Number.EPSILON) * 100) / 100;

const CATALOG_TTL_MS = 10 * 60 * 1000;
let majorRidesCatalogCache = null;

export const MAJOR_RIDE_COLUMNS = [
  "R.Coaster",
  "Rocket",
  "Simulator",
  "Golden",
  "Top Spin",
  "Go Kart",
  "7 D",
  "Discovery",
  "Horse",
  "Tornado",
  "Funny Slides",
  "Fire Brigade",
  "Super Spin",
  "Laser zone",
];

export const PAID_RIDES_BRANCH_TO_COLUMN = {
  "7": "R.Coaster",
  "16": "Rocket",
  simulator: "Simulator",
  golden: "Golden",
  topspin: "Top Spin",
  "8": "Go Kart",
  "4": "7 D",
  "1": "Discovery",
  "113": "Horse",
  "6": "Tornado",
  "115": "Funny Slides",
  fire: "Fire Brigade",
  "2": "Super Spin",
  "14": "Laser zone",
};

function normalizeText(text) {
  return String(text || "")
    .replace(/[\u064B-\u065F\u0640]/g, "")
    .replace(/[أإآ]/g, "ا")
    .replace(/[ة]/g, "ه")
    .replace(/[ى]/g, "ي")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

function matchMajorRideColumn(name, branchCode) {
  const bKey = String(branchCode || "").trim().toLowerCase();
  if (bKey && PAID_RIDES_BRANCH_TO_COLUMN[bKey]) {
    return PAID_RIDES_BRANCH_TO_COLUMN[bKey];
  }

  const n = normalizeText(`${name || ""} ${branchCode || ""}`);
  if (!n) return null;
  if (n.includes("coaster") || n.includes("كوستر") || n.includes("رولر") || n.includes("القطار")) return "R.Coaster";
  if (n.includes("rocket") || n.includes("روكيت") || n.includes("صاروخ")) return "Rocket";
  if (n.includes("simulator") || n.includes("سمليتور") || n.includes("سيموليتر") || n.includes("محاكي")) return "Simulator";
  if (n.includes("golden") || n.includes("جولدن")) return "Golden";
  if (n.includes("top spin") || n.includes("topspin") || n.includes("توب سبين") || n.includes("توب اسبين")) return "Top Spin";
  if (n.includes("go kart") || n.includes("gokart") || n.includes("كارت") || n.includes("سيارات")) return "Go Kart";
  if (n.includes("7d") || n.includes("7 d") || n.includes("7دي") || n.includes("7 دي")) return "7 D";
  if (n.includes("discovery") || n.includes("ديسكفري")) return "Discovery";
  if (n.includes("horse") || n.includes("حصان") || n.includes("خيول") || n.includes("خيل")) return "Horse";
  if (n.includes("tornado") || n.includes("تورنيدو")) return "Tornado";
  if (n.includes("funny") || n.includes("slide") || n.includes("فاني") || n.includes("زحاليق") || n.includes("سلايد")) return "Funny Slides";
  if (n.includes("fire") || n.includes("brigade") || n.includes("فاير") || n.includes("مطافي") || n.includes("اطفاء")) return "Fire Brigade";
  if (n.includes("super spin") || n.includes("superspin") || n.includes("سوبر سبين") || n.includes("سوبر اسبين")) return "Super Spin";
  if (n.includes("laser") || n.includes("ليزر")) return "Laser zone";
  return null;
}

/**
 * تطبيع التاريخ إلى YYYY-MM-DD من صيغ مختلفة (YYYY-MM-DD, DD/MM/YYYY, D/M/YYYY, Excel Serial).
 */
export function normalizeReconciliationDate(rawDate, fallbackYear = 2026) {
  if (rawDate === null || rawDate === undefined || rawDate === "") return null;

  if (typeof rawDate === "number" && Number.isFinite(rawDate) && rawDate > 25000) {
    const utcDays = Math.floor(rawDate - 25569);
    const d = new Date(utcDays * 86400 * 1000);
    if (!Number.isNaN(d.getTime())) {
      return d.toISOString().slice(0, 10);
    }
  }

  const str = String(rawDate).trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(str)) {
    return str.slice(0, 10);
  }

  const slashMatch = str.match(/^(\d{1,2})[\/\-](\d{1,2})(?:[\/\-](\d{2,4}))?$/);
  if (slashMatch) {
    const day = Number(slashMatch[1]);
    const month = Number(slashMatch[2]);
    let year = slashMatch[3] ? Number(slashMatch[3]) : fallbackYear;
    if (year < 100) year += 2000;
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
    }
  }

  const parsed = new Date(str);
  if (!Number.isNaN(parsed.getTime())) {
    return parsed.toISOString().slice(0, 10);
  }
  return null;
}

/**
 * جلب كتالوج أصناف الألعاب الكبرى (Type 2) للاستخدام عند الحاجة في المراحل القادمة.
 */
export async function fetchMajorRidesCatalog({ bypassCache = false } = {}) {
  if (!bypassCache && majorRidesCatalogCache && Date.now() < majorRidesCatalogCache.expiresAt) {
    return majorRidesCatalogCache.items;
  }

  try {
    const pool = await getPool();
    const branchTypeMap = await getBranchTypeMap(pool);
    const targetBranchCodes = resolveItemLevelBranchCodes(branchTypeMap, 2);

    if (!targetBranchCodes.length) {
      return [];
    }

    const req = createRequest(pool, 20000);
    const ph = bindIntList(req, "mc", targetBranchCodes);

    const res = await req.query(`
      SELECT
        it.[BranchCode] AS [Branch_Code],
        it.[Group_code],
        CAST(it.[code] AS VARCHAR(50)) AS [item_Code],
        it.[name_a] AS [item_name],
        gi.[name_a] AS [Groupitem_name],
        ISNULL(it.[Price], 0) AS [CatalogPrice]
      FROM [dbo].[items] it WITH (NOLOCK)
      LEFT JOIN [dbo].[Groupitem] gi WITH (NOLOCK)
        ON gi.[code] = it.[Group_code] AND gi.[Branch_Code] = it.[BranchCode]
      WHERE it.[BranchCode] IN (${ph})
        AND ISNULL(it.[Price], 0) > 0
      ORDER BY it.[name_a];
    `);

    const catalogMap = new Map();
    for (const row of res.recordset || []) {
      const bCode = Number(row.Branch_Code);
      const bType = branchTypeMap.get(bCode) ?? 2;
      const routed = routeItemToSectorAndGame({
        branchCode: bCode,
        branchType: bType,
        groupCode: row.Group_code,
        itemCode: row.item_Code,
        groupName: row.Groupitem_name,
        itemName: row.item_name,
      });

      if (routed.targetSector !== 2) continue;

      const itemCode = String(row.item_Code || routed.gameCode || "").trim();
      const itemName = String(row.item_name || routed.gameName || "").trim();
      const price = round2(row.CatalogPrice);
      const key = `${itemCode}\u0000${itemName}`;

      if (!catalogMap.has(key)) {
        catalogMap.set(key, {
          itemCode,
          itemName,
          gameCode: routed.gameCode,
          gameName: routed.gameName,
          unitCode: "1",
          unitName: "تذكرة",
          unitPrice: price,
        });
      }
    }

    const items = [...catalogMap.values()];
    majorRidesCatalogCache = { items, expiresAt: Date.now() + CATALOG_TTL_MS };
    return items;
  } catch (err) {
    console.warn("[MajorRidesReconciliation] Catalog query fallback:", err.message);
    return [];
  }
}

function suggestTicketBreakdown({ absDifference, rideName = "", dayRides = [], catalog = [] }) {
  const normRide = normalizeText(rideName);

  // 1. مطابقة مباشرة باسم اللعبة في مبيعات اليوم أو الكتالوج (مثلاً R.Coaster بسعر تذكرة 50 -> 50 * 20 = 1000)
  if (normRide) {
    const matchedDayRide = dayRides.find(
      (r) => normalizeText(r.name).includes(normRide) || normRide.includes(normalizeText(r.name))
    );
    const matchedCatalog = catalog.find(
      (c) =>
        normalizeText(c.itemName).includes(normRide) ||
        normalizeText(c.gameName).includes(normRide) ||
        normRide.includes(normalizeText(c.itemName))
    );

    const priceCandidate = round2(matchedCatalog?.unitPrice || matchedDayRide?.avgTicket || 0);
    if (priceCandidate > 0) {
      const qty = Math.max(0.01, round2(absDifference / priceCandidate));
      return {
        itemCode: matchedCatalog?.itemCode || matchedDayRide?.branchCode || "",
        itemName: matchedCatalog?.itemName || matchedDayRide?.name || rideName,
        unitCode: matchedCatalog?.unitCode || "1",
        unitName: matchedCatalog?.unitName || "تذكرة",
        suggestedPrice: priceCandidate,
        suggestedQty: qty,
        suggestedTotal: round2(qty * priceCandidate),
      };
    }
  }

  // 2. البحث عن أقرب سعر تذكرة من ألعاب اليوم أو الكتالوج يقبل القسمة على قيمة الفرق
  const candidates = [];
  for (const r of dayRides) {
    if (r.avgTicket > 0) {
      candidates.push({
        price: round2(r.avgTicket),
        itemCode: r.branchCode,
        itemName: r.name,
        unitCode: "1",
        unitName: "تذكرة",
      });
    }
  }
  for (const c of catalog) {
    if (c.unitPrice > 0) {
      candidates.push({
        price: round2(c.unitPrice),
        itemCode: c.itemCode,
        itemName: c.itemName,
        unitCode: c.unitCode || "1",
        unitName: c.unitName || "تذكرة",
      });
    }
  }

  let best = null;
  let bestRemainder = Infinity;
  for (const cand of candidates) {
    if (cand.price <= 0 || cand.price > absDifference * 2) continue;
    const roundedQty = Math.round(absDifference / cand.price);
    if (roundedQty < 1) continue;
    const remainder = Math.abs(absDifference - roundedQty * cand.price);
    if (remainder < bestRemainder) {
      bestRemainder = remainder;
      best = { ...cand, qty: roundedQty };
      if (remainder < 0.01) break;
    }
  }

  if (best) {
    const finalQty = bestRemainder < 0.05 ? best.qty : round2(absDifference / best.price);
    return {
      itemCode: best.itemCode || "",
      itemName: best.itemName || "",
      unitCode: best.unitCode || "1",
      unitName: best.unitName || "تذكرة",
      suggestedPrice: best.price,
      suggestedQty: finalQty,
      suggestedTotal: round2(finalQty * best.price),
    };
  }

  // 3. في حال عدم توفر سعر تذكرة: يترك صفراً للمراجعة اليدوية بدون قيم وهمية
  return {
    itemCode: "",
    itemName: rideName || "",
    unitCode: "1",
    unitName: "تذكرة",
    suggestedPrice: 0,
    suggestedQty: 0,
    suggestedTotal: 0,
  };
}

/**
 * مقارنة يوم بيوم بين الكاش/الخزنة وتقرير الألعاب الكبرى في السيستم (sectorType = 2).
 * تستبعد الأيام التي لم يُدخل لها كاش بعد والأيام المتطابقة، وتُخرج صفوف الشيت التالت للفروق الفعلية فقط.
 */
export async function compareMajorRidesDayByDay({
  startDate = "2026-11-01",
  endDate = "2026-11-30",
  manualEntries = [],
  tolerance = 0.5,
  bypassCache = false,
  systemDailyOverride = null,
  catalogOverride = null,
}) {
  const { startDate: sDate, endDate: eDate } = normalizeDateRange(startDate, endDate);
  const tol = Math.max(0, Number(tolerance) || 0);
  const fallbackYear = Number(sDate.slice(0, 4)) || 2026;

  let systemReport = systemDailyOverride;
  if (!systemReport) {
    systemReport = await fetchItemLevelReportData({
      startDate: sDate,
      endDate: eDate,
      granularity: "day",
      sectorType: 2,
    });
  }

  const catalog = catalogOverride ?? (await fetchMajorRidesCatalog({ bypassCache }));

  // 1. تجميع بيانات السيستم حسب اليوم مع تفصيل الـ 14 لعبة وطرق الدفع
  const systemByDate = new Map();
  for (const rec of systemReport?.records || []) {
    const d = normalizeReconciliationDate(rec.period, fallbackYear);
    if (!d || d < sDate || d > eDate) continue;

    let bucket = systemByDate.get(d);
    if (!bucket) {
      const rides = {};
      for (const col of MAJOR_RIDE_COLUMNS) rides[col] = 0;
      bucket = {
        date: d,
        rides,
        dayRides: [],
        totalRev: 0,
        cash: 0,
        visa: 0,
        cl: 0,
        hasDailyPay: false,
      };
      systemByDate.set(d, bucket);
    }

    const recTotal = Number(rec.total) || 0;
    const recCover = Number(rec.cover) || 0;
    bucket.totalRev = round2(bucket.totalRev + recTotal);
    bucket.dayRides.push({
      branchCode: String(rec.branchCode || ""),
      name: String(rec.name || ""),
      total: round2(recTotal),
      cover: recCover,
      avgTicket: recCover > 0 ? round2(recTotal / recCover) : round2(rec.avgTicket || 0),
    });

    const rideCol = matchMajorRideColumn(rec.name, rec.branchCode);
    if (rideCol) {
      bucket.rides[rideCol] = round2(bucket.rides[rideCol] + recTotal);
    }

    if (
      rec.dailyCash !== undefined ||
      rec.dailyVisa !== undefined ||
      rec.dailyCL !== undefined
    ) {
      if (!bucket.hasDailyPay) {
        bucket.cash = round2(Number(rec.dailyCash) || 0);
        bucket.visa = round2(Number(rec.dailyVisa) || 0);
        bucket.cl = round2(Number(rec.dailyCL) || 0);
        bucket.hasDailyPay = true;
      }
    } else {
      bucket.cash = round2(bucket.cash + (Number(rec.cash) || 0));
      bucket.visa = round2(bucket.visa + (Number(rec.visa) || 0));
      bucket.cl = round2(bucket.cl + (Number(rec.creditLine) || 0));
    }
  }

  // 2. تجميع الكاش/المانيوال حسب اليوم ضمن النطاق المحدد فقط
  const manualByDate = new Map();
  for (const entry of manualEntries || []) {
    const d = normalizeReconciliationDate(entry?.date, fallbackYear);
    if (!d || d < sDate || d > eDate) continue;

    const amount = Number(entry.manualTotal ?? entry.manualCash ?? entry.amount ?? 0);
    if (!Number.isFinite(amount)) continue;

    let mBucket = manualByDate.get(d);
    if (!mBucket) {
      mBucket = { total: 0, rideNames: [] };
      manualByDate.set(d, mBucket);
    }
    mBucket.total = round2(mBucket.total + amount);
    if (entry.rideName && String(entry.rideName).trim()) {
      mBucket.rideNames.push(String(entry.rideName).trim());
    }
  }

  // 3. بناء قائمة التواريخ المرتبة ضمن النطاق للمقارنة يوم بيوم
  const sortedDates = [...new Set([...systemByDate.keys(), ...manualByDate.keys()])].sort();

  const systemBreakdownRows = [];
  const dailyComparisons = [];
  const settlementRows = [];
  let matchedDaysCount = 0;
  let discrepancyDaysCount = 0;
  let totalSystemAmount = 0;
  let totalManualAmount = 0;
  let totalVarianceAmount = 0;

  for (const date of sortedDates) {
    const sys = systemByDate.get(date) || {
      date,
      rides: Object.fromEntries(MAJOR_RIDE_COLUMNS.map((c) => [c, 0])),
      dayRides: [],
      totalRev: 0,
      cash: 0,
      visa: 0,
      cl: 0,
    };

    systemBreakdownRows.push({
      date,
      rides: sys.rides,
      totalRev: sys.totalRev,
      cash: sys.cash,
      visa: sys.visa,
      cl: sys.cl,
    });

    const hasManualEntry = manualByDate.has(date);
    const manBucket = hasManualEntry ? manualByDate.get(date) : null;
    const manualTotal = manBucket ? manBucket.total : null;
    totalSystemAmount = round2(totalSystemAmount + sys.totalRev);

    if (!hasManualEntry || manualTotal === null) {
      dailyComparisons.push({
        date,
        systemTotal: sys.totalRev,
        systemCash: sys.cash,
        systemVisa: sys.visa,
        systemCl: sys.cl,
        manualTotal: null,
        hasManualEntry: false,
        difference: 0,
        status: "pending_entry",
      });
      continue;
    }

    totalManualAmount = round2(totalManualAmount + manualTotal);
    const difference = round2(manualTotal - sys.totalRev);
    const absDiff = round2(Math.abs(difference));
    const isMatched = absDiff <= tol;

    if (isMatched) {
      matchedDaysCount++;
      dailyComparisons.push({
        date,
        systemTotal: sys.totalRev,
        systemCash: sys.cash,
        systemVisa: sys.visa,
        systemCl: sys.cl,
        manualTotal,
        hasManualEntry: true,
        difference: 0,
        status: "matched",
      });
      continue;
    }

    discrepancyDaysCount++;
    totalVarianceAmount = round2(totalVarianceAmount + difference);

    dailyComparisons.push({
      date,
      systemTotal: sys.totalRev,
      systemCash: sys.cash,
      systemVisa: sys.visa,
      systemCl: sys.cl,
      manualTotal,
      hasManualEntry: true,
      difference,
      status: difference > 0 ? "manual_higher" : "system_higher",
    });

    const rideLabel = manBucket.rideNames.length === 1 ? manBucket.rideNames[0] : "";
    const suggestion = suggestTicketBreakdown({
      absDifference: absDiff,
      rideName: rideLabel,
      dayRides: sys.dayRides,
      catalog,
    });

    settlementRows.push({
      id: date,
      date,
      systemTotal: sys.totalRev,
      manualTotal,
      difference,
      itemCode: suggestion.itemCode,
      itemName: suggestion.itemName,
      unitCode: suggestion.unitCode,
      unitName: suggestion.unitName,
      quantity: suggestion.suggestedQty,
      unitPrice: suggestion.suggestedPrice,
      total: suggestion.suggestedTotal,
      isSuggestion: true,
      reviewStatus: "draft_review",
    });
  }

  return {
    success: true,
    meta: {
      sector: "major_rides",
      sectorType: 2,
      startDate: sDate,
      endDate: eDate,
      tolerance: tol,
      totalDaysEvaluated: sortedDates.length,
    },
    summary: {
      totalDaysEvaluated: sortedDates.length,
      matchedDaysCount,
      discrepancyDaysCount,
      totalSystemAmount,
      totalManualAmount,
      totalVarianceAmount,
      settlementRowsCount: settlementRows.length,
    },
    rideColumns: MAJOR_RIDE_COLUMNS,
    systemBreakdownRows,
    dailyComparisons,
    settlementRows,
  };
}
