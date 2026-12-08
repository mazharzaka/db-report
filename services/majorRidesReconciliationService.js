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
const TIERS_TTL_MS = 60 * 1000;
let majorRidesCatalogCache = null;
const inflightCatalogRequests = new Map();
const dailyRideTiersCache = new Map();
const inflightTierRequests = new Map();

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

function inferDefaultPayType(itemName, stats) {
  const n = normalizeText(itemName);
  if (n.includes("كوبون") || n.includes("cobone") || n.includes("coupon")) return "كوبون";
  if (n.includes("ديبوزيت") || n.includes("deposit")) return "ديبوزيت";
  if (
    n.includes("عاملين") ||
    n.includes("شركات") ||
    n.includes("بنك") ||
    n.includes("تامين") ||
    n.includes("بترول") ||
    n.includes("بتروجلف") ||
    n.includes("جابكو") ||
    n.includes("انربك") ||
    n.includes("طلباتي") ||
    n.includes("استبدال")
  ) {
    return "C/L";
  }
  if (stats) {
    const cobone = stats.coboneQty || 0;
    const cl = stats.clQty || 0;
    const visa = stats.visaQty || 0;
    const cash = stats.cashQty || 0;
    if (cobone > 0 && cobone >= cl && cobone >= visa && cobone >= cash) return "كوبون";
    if (cl > cash && cl >= visa && cl > 0) return "C/L";
    if (visa > cash && visa > cl && visa > 0) return "فيزا";
  }
  return "كاش";
}

/**
 * جلب كتالوج أصناف الألعاب الكبرى (Type 2) مرتباً حسب المبيعات الفعلية في POS_Sub_post مع استنتاج نوع التحصيل.
 */
export async function fetchMajorRidesCatalog({
  bypassCache = false,
  startDate = null,
  endDate = null,
} = {}) {
  const cacheKey = `${startDate || "default"}_${endDate || "default"}`;
  if (
    !bypassCache &&
    majorRidesCatalogCache &&
    majorRidesCatalogCache.key === cacheKey &&
    Date.now() < majorRidesCatalogCache.expiresAt
  ) {
    return majorRidesCatalogCache.items;
  }

  if (!bypassCache && inflightCatalogRequests.has(cacheKey)) {
    return inflightCatalogRequests.get(cacheKey);
  }

  const loadPromise = (async () => {
    try {
      const pool = await getPool();
      const branchTypeMap = await getBranchTypeMap(pool);
      const targetBranchCodes = resolveItemLevelBranchCodes(branchTypeMap, 2);

      if (!targetBranchCodes.length) {
        return [];
      }

      const catalogBranches = targetBranchCodes.includes(102)
        ? targetBranchCodes
        : [...targetBranchCodes, 102];

      const req = createRequest(pool);
      const ph = bindIntList(req, "mc", catalogBranches);

      const salesReq = createRequest(pool);
      const salesPh = bindIntList(salesReq, "sc", catalogBranches);
      let dateFilter = `sp.[Doc_Date] >= DATEADD(DAY, -90, GETDATE())`;
      let coboneDateFilter = `pc.[Doc_Date] >= DATEADD(DAY, -90, GETDATE())`;
      if (startDate && endDate) {
        const normalized = normalizeDateRange(startDate, endDate);
        salesReq.input("sDate", normalized.startDate);
        salesReq.input("eDate", normalized.endDate);
        dateFilter = `sp.[Doc_Date] >= @sDate AND sp.[Doc_Date] <= @eDate`;
        coboneDateFilter = `pc.[Doc_Date] >= @sDate AND pc.[Doc_Date] <= @eDate`;
      }

      const [res, salesRes] = await Promise.all([
        req.query(`
          SELECT
            it.[BranchCode] AS [Branch_Code],
            it.[Group_code],
            CAST(it.[code] AS VARCHAR(50)) AS [item_Code],
            it.[name_a] AS [item_name],
            gi.[name_a] AS [Groupitem_name],
            LTRIM(RTRIM(CAST(ISNULL(it.[unit_code], '1') AS NVARCHAR(50)))) AS [UnitCode],
            ROUND(ISNULL(it.[SALPrice], 0) * (1.0 + ISNULL(it.[Sels_Tax], 0) / 100.0), 2) AS [CatalogPrice]
          FROM [dbo].[items] it WITH (NOLOCK)
          LEFT JOIN [dbo].[Groupitem] gi WITH (NOLOCK)
            ON gi.[code] = it.[Group_code] AND gi.[Branch_Code] = it.[BranchCode]
          WHERE it.[BranchCode] IN (${ph})
            AND ISNULL(it.[Stopitem], 0) = 0
            AND ISNULL(it.[SALPrice], 0) > 0
          ORDER BY it.[name_a];
        `),
        salesReq
          .query(`
            SELECT
              CAST(sp.[item_Code] AS VARCHAR(50)) AS [item_Code],
              sp.[item_name],
              SUM(CAST(ISNULL(sp.[Item_Qunt], 0) AS INT)) AS [soldQty],
              SUM(CASE WHEN ISNULL(cb.[CoboneCount], 0) > 0 THEN CAST(ISNULL(sp.[Item_Qunt], 0) AS INT) ELSE 0 END) AS [coboneQty],
              SUM(CASE WHEN ISNULL(cb.[CoboneCount], 0) = 0 AND ISNULL(pp.[C/L], 0) > 0 AND ISNULL(pp.[C/L], 0) >= ISNULL(pp.[Cash], 0) AND ISNULL(pp.[C/L], 0) >= (ISNULL(pp.[Visa], 0) + ISNULL(pp.[Visa2], 0) + ISNULL(pp.[Visa3], 0)) THEN CAST(ISNULL(sp.[Item_Qunt], 0) AS INT) ELSE 0 END) AS [clQty],
              SUM(CASE WHEN ISNULL(cb.[CoboneCount], 0) = 0 AND (ISNULL(pp.[Visa], 0) + ISNULL(pp.[Visa2], 0) + ISNULL(pp.[Visa3], 0)) > 0 AND (ISNULL(pp.[Visa], 0) + ISNULL(pp.[Visa2], 0) + ISNULL(pp.[Visa3], 0)) > ISNULL(pp.[Cash], 0) AND (ISNULL(pp.[Visa], 0) + ISNULL(pp.[Visa2], 0) + ISNULL(pp.[Visa3], 0)) > ISNULL(pp.[C/L], 0) THEN CAST(ISNULL(sp.[Item_Qunt], 0) AS INT) ELSE 0 END) AS [visaQty],
              SUM(CASE WHEN ISNULL(cb.[CoboneCount], 0) = 0 AND ISNULL(pp.[Cash], 0) > 0 AND ISNULL(pp.[Cash], 0) >= (ISNULL(pp.[Visa], 0) + ISNULL(pp.[Visa2], 0) + ISNULL(pp.[Visa3], 0)) AND ISNULL(pp.[Cash], 0) >= ISNULL(pp.[C/L], 0) THEN CAST(ISNULL(sp.[Item_Qunt], 0) AS INT) ELSE 0 END) AS [cashQty]
            FROM [dbo].[POS_Sub_post] sp WITH (NOLOCK)
            INNER JOIN [dbo].[POS_Post] pp WITH (NOLOCK)
              ON sp.[Doc_NO] = pp.[Doc_NO] AND sp.[ID_Pos] = pp.[id_pos]
              AND sp.[Branch_Code] = pp.[Branch_Code] AND sp.[Doc_Date] = pp.[Doc_Date]
            LEFT JOIN (
              SELECT
                pc.[Doc_NO],
                pc.[ID_Pos],
                pc.[Branch_Code],
                pc.[Doc_Date],
                SUM(ISNULL(pc.[Cobone_Count], 0)) AS [CoboneCount]
              FROM [dbo].[POS_Cobone_post] pc WITH (NOLOCK)
              WHERE ${coboneDateFilter}
                AND pc.[Branch_Code] IN (${salesPh})
              GROUP BY pc.[Doc_NO], pc.[ID_Pos], pc.[Branch_Code], pc.[Doc_Date]
            ) cb
              ON cb.[Doc_NO] = sp.[Doc_NO] AND cb.[ID_Pos] = sp.[ID_Pos]
              AND cb.[Branch_Code] = sp.[Branch_Code] AND cb.[Doc_Date] = sp.[Doc_Date]
            WHERE ${dateFilter}
              AND sp.[Branch_Code] IN (${salesPh})
              AND ISNULL(sp.[Void_item], 0) = 0 AND pp.[Officer] = 0
            GROUP BY CAST(sp.[item_Code] AS VARCHAR(50)), sp.[item_name];
          `)
          .catch(() => ({ recordset: [] })),
      ]);

    const salesStatsMap = new Map();
    for (const sr of salesRes?.recordset || []) {
      const code = String(sr.item_Code || "").trim();
      const name = String(sr.item_name || "").trim();
      const key = `${code}\u0000${name}`;
      const cur = salesStatsMap.get(key) || { soldQty: 0, coboneQty: 0, clQty: 0, visaQty: 0, cashQty: 0 };
      cur.soldQty += Number(sr.soldQty) || 0;
      cur.coboneQty += Number(sr.coboneQty) || 0;
      cur.clQty += Number(sr.clQty) || 0;
      cur.visaQty += Number(sr.visaQty) || 0;
      cur.cashQty += Number(sr.cashQty) || 0;
      salesStatsMap.set(key, cur);
    }

    const catalogMap = new Map();
    for (const row of res.recordset || []) {
      const bCode = Number(row.Branch_Code);
      const bType = branchTypeMap.get(bCode) ?? 2;
      if (bCode === 102) {
        const gCode = Number(row.Group_code);
        const gLow = String(row.Groupitem_name ?? "").toLowerCase();
        if (bType === 2 || bType === 3) continue;
        if (gCode !== 3 && !gLow.includes("gold")) continue;
      }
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
      const rideColumn = matchMajorRideColumn(itemName, routed.gameCode);
      if (!rideColumn) continue;

      const unitCode = String(row.UnitCode || "1").trim() || "1";
      const key = `${rideColumn}\u0000${itemCode}\u0000${itemName}`;
      const stats = salesStatsMap.get(`${itemCode}\u0000${itemName}`);

      if (!catalogMap.has(key)) {
        catalogMap.set(key, {
          branchCode: String(bCode),
          itemCode,
          itemName,
          gameCode: routed.gameCode,
          gameName: routed.gameName,
          rideColumn,
          unitCode,
          unitName: "تذكرة",
          unitPrice: price,
          soldQty: stats?.soldQty || 0,
          defaultPayType: inferDefaultPayType(itemName, stats),
        });
      }
    }

    const isSecondaryPromoName = (name) =>
      /بتروجلف|جنوب الواد|بترول|شرك|شركات|عاملين|استبدال|سييب|خصم|مجامله|مجاملة|جروب|\blg\b|بدل|بدر الدين|offer|compo|silver|family|تامين|تأمين|ايجار|إيجار|مرافق/i.test(
        String(name || "")
      );

    const items = [...catalogMap.values()].sort((a, b) => {
      const idxA = MAJOR_RIDE_COLUMNS.indexOf(a.rideColumn);
      const idxB = MAJOR_RIDE_COLUMNS.indexOf(b.rideColumn);
      if (idxA !== idxB) return idxA - idxB;
      if ((b.soldQty || 0) !== (a.soldQty || 0)) return (b.soldQty || 0) - (a.soldQty || 0);
      const secA = isSecondaryPromoName(a.itemName) ? 1 : 0;
      const secB = isSecondaryPromoName(b.itemName) ? 1 : 0;
      if (secA !== secB) return secA - secB;
      const pref50A = a.unitPrice === 50 ? 0 : 1;
      const pref50B = b.unitPrice === 50 ? 0 : 1;
      if (pref50A !== pref50B) return pref50A - pref50B;
      return a.unitPrice - b.unitPrice || a.itemName.localeCompare(b.itemName, "ar");
    });
      majorRidesCatalogCache = { key: cacheKey, items, expiresAt: Date.now() + CATALOG_TTL_MS };
      return items;
    } catch (err) {
      console.warn("[MajorRidesReconciliation] Catalog query fallback:", err.message);
      return [];
    } finally {
      inflightCatalogRequests.delete(cacheKey);
    }
  })();

  inflightCatalogRequests.set(cacheKey, loadPromise);
  return loadPromise;
}

export function parsePriceTierExpression(expr) {
  if (expr === null || expr === undefined) return null;
  const raw = String(expr).trim().replace(/^=/, "").replace(/\s+/g, "");
  if (!raw) return null;

  // تحويل الطرح إلى جمع بإشارة سالبة لتسهيل التقسيم
  const normalized = raw.replace(/-/g, "+-");
  const parts = normalized.split("+").filter(Boolean);
  if (parts.length === 0) return null;

  const tiers = new Map();
  const termsByPrice = new Map();
  const terms = [];
  let constantDelta = 0;
  let total = 0;

  for (const part of parts) {
    const mulMatch = part.match(/^(-?\d+(?:\.\d+)?)\*(\d+(?:\.\d+)?)$/);
    if (mulMatch) {
      const qty = Number(mulMatch[1]);
      const price = round2(Number(mulMatch[2]));
      if (!Number.isFinite(qty) || !Number.isFinite(price) || price <= 0) return null;
      tiers.set(price, round2((tiers.get(price) || 0) + qty));
      if (!termsByPrice.has(price)) termsByPrice.set(price, []);
      termsByPrice.get(price).push(qty);
      terms.push({ qty, price });
      total = round2(total + qty * price);
    } else if (/^-?\d+(?:\.\d+)?$/.test(part)) {
      const val = Number(part);
      if (!Number.isFinite(val)) return null;
      constantDelta = round2(constantDelta + val);
      total = round2(total + val);
    } else {
      return null;
    }
  }

  return { tiers, termsByPrice, terms, constantDelta, total: round2(total) };
}

/**
 * تجميع فئات الأسعار والكميات والأصناف المباعة يومياً لكل لعبة لبناء معادلة =qty*price+... ومطابقة الفروق على مستوى الفئة السعرية.
 */
async function fetchDailyRidePriceTiers({ startDate, endDate, bypassCache = false }) {
  const tierKey = `${startDate}_${endDate}`;
  if (!bypassCache) {
    const cached = dailyRideTiersCache.get(tierKey);
    if (cached && Date.now() < cached.expiresAt) {
      return cached.data;
    }
    if (inflightTierRequests.has(tierKey)) {
      return inflightTierRequests.get(tierKey);
    }
  }

  const tierPromise = (async () => {
    try {
      const pool = await getPool();
      const branchTypeMap = await getBranchTypeMap(pool);
      const targetBranchCodes = resolveItemLevelBranchCodes(branchTypeMap, 2);
      if (!targetBranchCodes.length) return { tierMap: new Map(), itemTierMap: new Map() };

      const branches = targetBranchCodes.includes(102)
        ? targetBranchCodes
        : [...targetBranchCodes, 102];

      const req = createRequest(pool);
      req.input("sDate", startDate);
      req.input("eDate", endDate);
      const ph = bindIntList(req, "tb", branches);

      const res = await req.query(`
        SELECT
          CONVERT(VARCHAR(10), sp.[Doc_Date], 120) AS [Period],
          sp.[Branch_Code],
          it.[Group_code],
          CAST(sp.[item_Code] AS VARCHAR(50)) AS [item_Code],
          sp.[item_name],
          gi.[name_a] AS [Groupitem_name],
          SUM(CAST(ISNULL(sp.[Item_Qunt], 0) AS INT)) AS [Qty],
          SUM(CASE WHEN ISNULL(cb.[CoboneCount], 0) > 0 THEN CAST(ISNULL(sp.[Item_Qunt], 0) AS INT) ELSE 0 END) AS [coboneQty],
          SUM(CASE WHEN ISNULL(cb.[CoboneCount], 0) = 0 AND ISNULL(pp.[C/L], 0) > 0 AND ISNULL(pp.[C/L], 0) >= ISNULL(pp.[Cash], 0) AND ISNULL(pp.[C/L], 0) >= (ISNULL(pp.[Visa], 0) + ISNULL(pp.[Visa2], 0) + ISNULL(pp.[Visa3], 0)) THEN CAST(ISNULL(sp.[Item_Qunt], 0) AS INT) ELSE 0 END) AS [clQty],
          SUM(CASE WHEN ISNULL(cb.[CoboneCount], 0) = 0 AND (ISNULL(pp.[Visa], 0) + ISNULL(pp.[Visa2], 0) + ISNULL(pp.[Visa3], 0)) > 0 AND (ISNULL(pp.[Visa], 0) + ISNULL(pp.[Visa2], 0) + ISNULL(pp.[Visa3], 0)) > ISNULL(pp.[Cash], 0) AND (ISNULL(pp.[Visa], 0) + ISNULL(pp.[Visa2], 0) + ISNULL(pp.[Visa3], 0)) > ISNULL(pp.[C/L], 0) THEN CAST(ISNULL(sp.[Item_Qunt], 0) AS INT) ELSE 0 END) AS [visaQty],
          SUM(CASE WHEN ISNULL(cb.[CoboneCount], 0) = 0 AND ISNULL(pp.[Cash], 0) > 0 AND ISNULL(pp.[Cash], 0) >= (ISNULL(pp.[Visa], 0) + ISNULL(pp.[Visa2], 0) + ISNULL(pp.[Visa3], 0)) AND ISNULL(pp.[Cash], 0) >= ISNULL(pp.[C/L], 0) THEN CAST(ISNULL(sp.[Item_Qunt], 0) AS INT) ELSE 0 END) AS [cashQty],
          ROUND(ISNULL(sp.[Item_Price], 0) * (1.0 + ISNULL(sp.[item_Sels_Tax_P], 0) / 100.0), 2) AS [GrossUnitPrice]
        FROM [dbo].[POS_Sub_post] sp WITH (NOLOCK)
        INNER JOIN [dbo].[POS_Post] pp WITH (NOLOCK)
          ON sp.[Doc_NO] = pp.[Doc_NO] AND sp.[ID_Pos] = pp.[id_pos]
          AND sp.[Branch_Code] = pp.[Branch_Code] AND sp.[Doc_Date] = pp.[Doc_Date]
        LEFT JOIN (
          SELECT
            pc.[Doc_NO],
            pc.[ID_Pos],
            pc.[Branch_Code],
            pc.[Doc_Date],
            SUM(ISNULL(pc.[Cobone_Count], 0)) AS [CoboneCount]
          FROM [dbo].[POS_Cobone_post] pc WITH (NOLOCK)
          WHERE pc.[Doc_Date] >= @sDate AND pc.[Doc_Date] <= @eDate
            AND pc.[Branch_Code] IN (${ph})
          GROUP BY pc.[Doc_NO], pc.[ID_Pos], pc.[Branch_Code], pc.[Doc_Date]
        ) cb
          ON cb.[Doc_NO] = sp.[Doc_NO] AND cb.[ID_Pos] = sp.[ID_Pos]
          AND cb.[Branch_Code] = sp.[Branch_Code] AND cb.[Doc_Date] = sp.[Doc_Date]
        LEFT JOIN [dbo].[items] it WITH (NOLOCK)
          ON it.[code] = sp.[item_Code] AND it.[BranchCode] = sp.[Branch_Code]
        LEFT JOIN [dbo].[Groupitem] gi WITH (NOLOCK)
          ON gi.[code] = it.[Group_code] AND gi.[Branch_Code] = it.[BranchCode]
        WHERE sp.[Doc_Date] >= @sDate AND sp.[Doc_Date] <= @eDate
          AND sp.[Branch_Code] IN (${ph})
          AND ISNULL(sp.[Void_item], 0) = 0 AND pp.[Officer] = 0
        GROUP BY
          CONVERT(VARCHAR(10), sp.[Doc_Date], 120),
          sp.[Branch_Code],
          it.[Group_code],
          CAST(sp.[item_Code] AS VARCHAR(50)),
          sp.[item_name],
          gi.[name_a],
          ROUND(ISNULL(sp.[Item_Price], 0) * (1.0 + ISNULL(sp.[item_Sels_Tax_P], 0) / 100.0), 2);
      `);

    const tierMap = new Map();
    const itemTierMap = new Map();
    for (const row of res.recordset || []) {
      const date = String(row.Period || "").trim();
      const bCode = Number(row.Branch_Code);
      const bType = branchTypeMap.get(bCode) ?? 2;
      if (bCode === 102) {
        const gCode = Number(row.Group_code);
        const gLow = String(row.Groupitem_name ?? "").toLowerCase();
        if (bType === 2 || bType === 3) continue;
        if (gCode !== 3 && !gLow.includes("gold")) continue;
      }
      const routed = routeItemToSectorAndGame({
        branchCode: bCode,
        branchType: bType,
        groupCode: row.Group_code,
        itemCode: row.item_Code,
        groupName: row.Groupitem_name,
        itemName: row.item_name,
      });
      if (routed.targetSector !== 2) continue;
      const rideCol = matchMajorRideColumn(row.item_name || routed.gameName, routed.gameCode);
      if (!rideCol) continue;

      const qty = Number(row.Qty) || 0;
      const unitPrice = round2(row.GrossUnitPrice);
      if (qty === 0 || unitPrice <= 0) continue;

      if (!tierMap.has(date)) tierMap.set(date, new Map());
      const rideTiers = tierMap.get(date);
      if (!rideTiers.has(rideCol)) rideTiers.set(rideCol, new Map());
      const priceMap = rideTiers.get(rideCol);
      priceMap.set(unitPrice, (priceMap.get(unitPrice) || 0) + qty);

      if (!itemTierMap.has(date)) itemTierMap.set(date, new Map());
      const rItems = itemTierMap.get(date);
      if (!rItems.has(rideCol)) rItems.set(rideCol, new Map());
      const pItems = rItems.get(rideCol);
      if (!pItems.has(unitPrice)) pItems.set(unitPrice, []);
      pItems.get(unitPrice).push({
        itemCode: String(row.item_Code || "").trim(),
        itemName: String(row.item_name || "").trim(),
        qty,
        unitPrice,
        payType: inferDefaultPayType(row.item_name, {
          coboneQty: Number(row.coboneQty) || 0,
          clQty: Number(row.clQty) || 0,
          visaQty: Number(row.visaQty) || 0,
          cashQty: Number(row.cashQty) || 0,
        }),
      });
    }

      const data = { tierMap, itemTierMap };
      dailyRideTiersCache.set(tierKey, { data, expiresAt: Date.now() + TIERS_TTL_MS });
      return data;
    } catch (err) {
      console.warn("[MajorRidesReconciliation] Price tier query fallback:", err.message);
      return { tierMap: new Map(), itemTierMap: new Map() };
    } finally {
      inflightTierRequests.delete(tierKey);
    }
  })();

  inflightTierRequests.set(tierKey, tierPromise);
  return tierPromise;
}

function buildEgpSettlementRow({
  id,
  date,
  systemTotal,
  manualTotal,
  difference,
  amount,
  rideName = "",
  note = "",
}) {
  const signedAmount = round2(difference < 0 ? -Math.abs(amount) : Math.abs(amount));
  const directionLabel = difference >= 0 ? "زيادة خزنة" : "عجز خزنة";
  return {
    id,
    date,
    systemTotal,
    manualTotal,
    difference,
    itemCode: "EGP",
    itemName: rideName ? `تسوية بالجنيه — ${rideName}` : `تسوية بالجنيه (${directionLabel})`,
    unitCode: "EGP",
    unitName: "جنيه",
    quantity: signedAmount,
    unitPrice: 1,
    total: signedAmount,
    payType: "كاش",
    suggestionNote: note || `${directionLabel}: ${Math.abs(signedAmount).toFixed(2)} ج.م`,
    isSuggestion: true,
    reviewStatus: "draft_review",
  };
}

function suggestTicketBreakdown({ absDifference, rideName = "", dayRides = [], catalog = [] }) {
  const normRide = normalizeText(rideName);

  const buildSplitResult = (price, itemCode, itemName, unitCode, unitName) => {
    const wholeUnits = Math.floor(absDifference / price);
    const remainder = round2(absDifference - wholeUnits * price);
    if (wholeUnits >= 1) {
      const ticketsTotal = round2(wholeUnits * price);
      return {
        itemCode,
        itemName,
        unitCode,
        unitName,
        suggestedPrice: price,
        suggestedQty: wholeUnits,
        suggestedTotal: ticketsTotal,
        remainderEgp: remainder > 0.01 ? remainder : 0,
        suggestionNote:
          remainder > 0.01
            ? `${wholeUnits} تذكرة × ${price} = ${ticketsTotal} + متبقي ${remainder} ج.م`
            : `${wholeUnits} تذكرة × ${price} = ${ticketsTotal}`,
      };
    }
    return null;
  };

  // 1. مطابقة مباشرة باسم اللعبة في مبيعات اليوم أو الكتالوج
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
      const split = buildSplitResult(
        priceCandidate,
        matchedCatalog?.itemCode || matchedDayRide?.branchCode || "",
        matchedCatalog?.itemName || matchedDayRide?.name || rideName,
        matchedCatalog?.unitCode || "1",
        matchedCatalog?.unitName || "تذكرة"
      );
      if (split) return split;
    }
  }

  // 2. تجميع كل الأصناف المرشحة وإعطاء الأولوية القصوى للقسمة التامة بدون باقي (مثلاً 200 / 50 = 4)
  const candidates = [];
  const seenCand = new Set();
  for (const c of catalog) {
    if (c.unitPrice > 0) {
      const key = `${c.itemCode}\u0000${c.unitPrice}`;
      if (seenCand.has(key)) continue;
      seenCand.add(key);
      candidates.push({
        price: round2(c.unitPrice),
        itemCode: c.itemCode,
        itemName: c.itemName,
        unitCode: c.unitCode || "1",
        unitName: c.unitName || "تذكرة",
        sourcePriority: 1,
      });
    }
  }
  for (const r of dayRides) {
    if (r.avgTicket > 0) {
      const key = `${r.branchCode}\u0000${round2(r.avgTicket)}`;
      if (seenCand.has(key)) continue;
      seenCand.add(key);
      candidates.push({
        price: round2(r.avgTicket),
        itemCode: r.branchCode,
        itemName: r.name,
        unitCode: "1",
        unitName: "تذكرة",
        sourcePriority: 2,
      });
    }
  }

  const exactMatches = [];
  let best = null;
  let bestRemainder = Infinity;

  for (const cand of candidates) {
    if (cand.price <= 0 || cand.price > absDifference + 0.01) continue;
    const wholeQty = Math.floor((absDifference + 0.001) / cand.price);
    if (wholeQty < 1) continue;
    const remainder = round2(Math.abs(absDifference - wholeQty * cand.price));
    if (remainder < 0.01) {
      exactMatches.push({ ...cand, qty: wholeQty });
    }
    if (remainder < bestRemainder) {
      bestRemainder = remainder;
      best = cand;
    }
  }

  if (exactMatches.length > 0) {
    // ترتيب التطابقات التامة: أولوية للكتالوج ثم الكمية الأقرب للواقع (بدون تضخم كبير)
    exactMatches.sort((a, b) => a.sourcePriority - b.sourcePriority || a.qty - b.qty);
    const chosen = exactMatches[0];
    const total = round2(chosen.qty * chosen.price);
    return {
      itemCode: chosen.itemCode || "",
      itemName: chosen.itemName || "",
      unitCode: chosen.unitCode || "1",
      unitName: chosen.unitName || "تذكرة",
      suggestedPrice: chosen.price,
      suggestedQty: chosen.qty,
      suggestedTotal: total,
      remainderEgp: 0,
      suggestionNote: `مطابقة تامة: ${chosen.qty} × ${chosen.price} = ${total} ج.م`,
    };
  }

  if (best) {
    const split = buildSplitResult(
      best.price,
      best.itemCode || "",
      best.itemName || "",
      best.unitCode || "1",
      best.unitName || "تذكرة"
    );
    if (split) return split;
  }

  // 3. في حال عدم توفر تذكرة أصغر من الفرق: تسوية كاملة بالجنيه بدون صفرية
  return {
    itemCode: "EGP",
    itemName: rideName ? `تسوية بالجنيه — ${rideName}` : "تسوية بالجنيه",
    unitCode: "EGP",
    unitName: "جنيه",
    suggestedPrice: 1,
    suggestedQty: absDifference,
    suggestedTotal: absDifference,
    remainderEgp: 0,
    suggestionNote: `فرق غير قابل للتجزئة على سعر تذكرة — تسوية مباشرة بالجنيه (${absDifference} ج.م)`,
  };
}

const AMBIGUITY_QTY_DISTANCE_THRESHOLD = 3;

function formatAmbiguousCandidateLabel(c) {
  const name = String(c.itemName || "").trim();
  const code = String(c.itemCode || "").trim();
  if (name && code) return `${name} (كود ${code})`;
  return name || code || "صنف غير مسمى";
}

function resolveTierItemVariances({
  date,
  rideCol,
  unitPrice,
  sysQty,
  manQty,
  manTermQtys = [],
  soldList = [],
  catMatches = [],
  explicitItemCode = "",
  explicitPayType = "",
}) {
  const mergedSysMap = new Map();
  for (const it of soldList) {
    const code = String(it.itemCode || "").trim();
    const name = String(it.itemName || "").trim();
    const k = `${code}\u0000${name}`;
    const cur = mergedSysMap.get(k);
    if (cur) {
      cur.qty = round2(cur.qty + (Number(it.qty) || 0));
    } else {
      mergedSysMap.set(k, {
        itemCode: code,
        itemName: name,
        qty: round2(Number(it.qty) || 0),
        unitPrice,
        payType: it.payType || "كاش",
      });
    }
  }

  const sysItems = [...mergedSysMap.values()].sort((a, b) => {
    if ((b.qty || 0) !== (a.qty || 0)) return (b.qty || 0) - (a.qty || 0);
    const nA = Number(a.itemCode);
    const nB = Number(b.itemCode);
    if (Number.isFinite(nA) && Number.isFinite(nB) && nA !== nB) return nA - nB;
    return a.itemCode.localeCompare(b.itemCode);
  });

  const buildTierRow = ({
    chosenSold,
    chosenCat,
    sysBaseQty,
    manTargetQty,
    diffQty,
    isAmbiguous,
    ambiguousCandidates = [],
    rowIdx = 0,
  }) => {
    const tierDiff = round2(diffQty * unitPrice);
    const itemCode = chosenSold?.itemCode || chosenCat?.itemCode || "";
    const itemName = chosenSold?.itemName || chosenCat?.itemName || `${rideCol} (${unitPrice})`;
    const payType = explicitPayType || chosenSold?.payType || chosenCat?.defaultPayType || "كاش";
    const matchedCatalog =
      catMatches.find((c) => c.itemCode === itemCode && c.itemName === itemName) ||
      catMatches.find((c) => c.itemCode === itemCode) ||
      chosenCat;

    const baseNote = `فئة ${unitPrice} ج.م: ${diffQty > 0 ? "+" : ""}${diffQty} × ${unitPrice} = ${tierDiff} ج.م (${payType})`;
    const candText = ambiguousCandidates.map(formatAmbiguousCandidateLabel).join(" أو ");
    const suggestionNote = isAmbiguous
      ? `مراجعة مطلوبة — محتمل: ${candText} | ${baseNote}`
      : baseNote;

    const suffix = rowIdx > 0 ? `__${itemCode || rowIdx}` : "";
    return {
      id: `${date}__${rideCol}__${unitPrice}${suffix}`,
      date,
      rideColumn: rideCol,
      systemTotal: round2(sysBaseQty * unitPrice),
      manualTotal: round2(manTargetQty * unitPrice),
      difference: tierDiff,
      itemCode,
      itemName,
      unitCode: matchedCatalog?.unitCode || "1",
      unitName: matchedCatalog?.unitName || "تذكرة",
      quantity: diffQty,
      unitPrice,
      total: tierDiff,
      payType,
      isAmbiguous,
      ambiguousCandidates,
      candidateCount: isAmbiguous ? ambiguousCandidates.length : 1,
      suggestionNote,
      isSuggestion: true,
      reviewStatus: isAmbiguous ? "needs_review" : "draft_review",
    };
  };

  const netDiffQty = round2(manQty - sysQty);

  // 0. تحديد صريح بكود الصنف أو تطابق فريد لقناة الدفع
  if (explicitItemCode) {
    if (Math.abs(netDiffQty) < 0.001) return [];
    const explicitSold = sysItems.find((it) => it.itemCode === explicitItemCode) || null;
    const explicitCat = catMatches.find((c) => String(c.itemCode || "").trim() === explicitItemCode) || null;
    if (explicitSold || explicitCat) {
      return [
        buildTierRow({
          chosenSold: explicitSold,
          chosenCat: explicitCat || catMatches[0],
          sysBaseQty: sysQty,
          manTargetQty: manQty,
          diffQty: netDiffQty,
          isAmbiguous: false,
        }),
      ];
    }
  }

  if (explicitPayType) {
    const payMatched = sysItems.filter((it) => it.payType === explicitPayType);
    if (payMatched.length === 1) {
      if (Math.abs(netDiffQty) < 0.001) return [];
      return [
        buildTierRow({
          chosenSold: payMatched[0],
          chosenCat: catMatches[0],
          sysBaseQty: sysQty,
          manTargetQty: manQty,
          diffQty: netDiffQty,
          isAmbiguous: false,
        }),
      ];
    }
  }

  // 1. صنف وحيد أو عدم وجود مبيعات سيستم لهذه الفئة
  if (sysItems.length <= 1) {
    if (Math.abs(netDiffQty) < 0.001) return [];
    if (sysItems.length === 1) {
      return [
        buildTierRow({
          chosenSold: sysItems[0],
          chosenCat: catMatches[0],
          sysBaseQty: sysQty,
          manTargetQty: manQty,
          diffQty: netDiffQty,
          isAmbiguous: false,
        }),
      ];
    }
    const uniqueCats = [];
    const seenCats = new Set();
    for (const c of catMatches) {
      const k = `${c.itemCode || ""}\u0000${c.itemName || ""}`;
      if (!seenCats.has(k)) {
        seenCats.add(k);
        uniqueCats.push(c);
      }
    }
    const isAmbig = uniqueCats.length > 1;
    const cands = isAmbig
      ? uniqueCats.map((c) => ({ itemCode: c.itemCode, itemName: c.itemName, systemQty: 0 }))
      : [];
    return [
      buildTierRow({
        chosenSold: null,
        chosenCat: uniqueCats[0],
        sysBaseQty: 0,
        manTargetQty: manQty,
        diffQty: netDiffQty,
        isAmbiguous: isAmbig,
        ambiguousCandidates: cands,
      }),
    ];
  }

  // 2. عدة أصناف بنفس السعر على نفس اليوم واللعبة:
  // Step A: استبعاد البنود المتطابقة تماماً (diff === 0)
  const remainingSys = [...sysItems];
  const remainingMan = manTermQtys.length > 0 ? [...manTermQtys] : [manQty];
  const tiedEliminatedSys = [];

  const distinctManQtys = [...new Set(remainingMan.map((q) => round2(q)))];
  for (const q of distinctManQtys) {
    const sysMatches = remainingSys.filter((s) => Math.abs(s.qty - q) < 0.001);
    const manMatchesCount = remainingMan.filter((m) => Math.abs(m - q) < 0.001).length;
    if (sysMatches.length > 0 && manMatchesCount > 0) {
      const elimCount = Math.min(sysMatches.length, manMatchesCount);
      if (sysMatches.length > manMatchesCount) {
        tiedEliminatedSys.push(...sysMatches);
      }
      let removedSys = 0;
      for (let i = remainingSys.length - 1; i >= 0 && removedSys < elimCount; i--) {
        if (Math.abs(remainingSys[i].qty - q) < 0.001) {
          remainingSys.splice(i, 1);
          removedSys++;
        }
      }
      let removedMan = 0;
      for (let i = remainingMan.length - 1; i >= 0 && removedMan < elimCount; i--) {
        if (Math.abs(remainingMan[i] - q) < 0.001) {
          remainingMan.splice(i, 1);
          removedMan++;
        }
      }
    }
  }

  if (remainingMan.length === 0 && remainingSys.length === 0) {
    return [];
  }

  // حالة إدخال رقم إجمالي مدمج واحد لكل الفئة السعرية (مثل =22*40 بدلاً من تفصيل البنود)
  if (manTermQtys.length === 1 && remainingMan.length === 1 && remainingSys.length > 1) {
    const m0 = remainingMan[0];
    const distToSum = Math.abs(m0 - sysQty);
    const minDistToSingle = Math.min(...remainingSys.map((s) => Math.abs(m0 - s.qty)));
    if (distToSum < minDistToSingle) {
      if (Math.abs(netDiffQty) < 0.001) return [];
      const cands = sysItems.map((s) => ({
        itemCode: s.itemCode,
        itemName: s.itemName,
        systemQty: s.qty,
      }));
      return [
        buildTierRow({
          chosenSold: sysItems[0],
          chosenCat: catMatches[0],
          sysBaseQty: sysQty,
          manTargetQty: manQty,
          diffQty: netDiffQty,
          isAmbiguous: true,
          ambiguousCandidates: cands,
        }),
      ];
    }
  }

  // Step B & C: مطابقة أقرب كمية (Nearest-Quantity) + حارس الالتباس (فرق المسافة <= 3 تذاكر)
  const ambiguityPool = [];
  const seenPool = new Set();
  for (const s of [...remainingSys, ...tiedEliminatedSys]) {
    const k = `${s.itemCode}\u0000${s.itemName}`;
    if (!seenPool.has(k)) {
      seenPool.add(k);
      ambiguityPool.push(s);
    }
  }

  const availSys = [...remainingSys];
  const availMan = [...remainingMan];
  const outRows = [];

  while (availMan.length > 0 && availSys.length > 0) {
    let bestMIdx = 0;
    let bestSIdx = 0;
    let bestPairDist = Infinity;

    for (let mi = 0; mi < availMan.length; mi++) {
      for (let si = 0; si < availSys.length; si++) {
        const d = Math.abs(availMan[mi] - availSys[si].qty);
        if (d < bestPairDist) {
          bestPairDist = d;
          bestMIdx = mi;
          bestSIdx = si;
        }
      }
    }

    const mVal = availMan.splice(bestMIdx, 1)[0];
    const chosen = availSys.splice(bestSIdx, 1)[0];

    const ranked = ambiguityPool
      .map((s) => ({ ...s, dist: Math.abs(mVal - s.qty) }))
      .sort((a, b) => a.dist - b.dist);
    const minDist = ranked[0]?.dist ?? 0;
    const competing = ranked.filter((c) => c.dist - minDist <= AMBIGUITY_QTY_DISTANCE_THRESHOLD);
    const isAmbiguous = competing.length >= 2;
    const ambiguousCandidates = isAmbiguous
      ? competing.map((c) => ({
          itemCode: c.itemCode,
          itemName: c.itemName,
          systemQty: c.qty,
        }))
      : [];

    const pairDiffQty = round2(mVal - chosen.qty);
    if (Math.abs(pairDiffQty) >= 0.001) {
      outRows.push(
        buildTierRow({
          chosenSold: chosen,
          chosenCat: catMatches[0],
          sysBaseQty: chosen.qty,
          manTargetQty: mVal,
          diffQty: pairDiffQty,
          isAmbiguous,
          ambiguousCandidates,
          rowIdx: outRows.length,
        })
      );
    }
  }

  for (const leftoverSys of availSys) {
    const pairDiffQty = round2(-leftoverSys.qty);
    if (Math.abs(pairDiffQty) >= 0.001) {
      outRows.push(
        buildTierRow({
          chosenSold: leftoverSys,
          chosenCat: catMatches[0],
          sysBaseQty: leftoverSys.qty,
          manTargetQty: 0,
          diffQty: pairDiffQty,
          isAmbiguous: false,
          rowIdx: outRows.length,
        })
      );
    }
  }

  for (const leftoverMan of availMan) {
    if (Math.abs(leftoverMan) >= 0.001) {
      const ranked = ambiguityPool
        .map((s) => ({ ...s, dist: Math.abs(leftoverMan - s.qty) }))
        .sort((a, b) => a.dist - b.dist);
      const chosen = ranked[0] || sysItems[0];
      const minDist = ranked[0]?.dist ?? 0;
      const competing = ranked.filter((c) => c.dist - minDist <= AMBIGUITY_QTY_DISTANCE_THRESHOLD);
      const isAmbiguous = competing.length >= 2;
      const ambiguousCandidates = isAmbiguous
        ? competing.map((c) => ({
            itemCode: c.itemCode,
            itemName: c.itemName,
            systemQty: c.qty,
          }))
        : [];
      outRows.push(
        buildTierRow({
          chosenSold: chosen,
          chosenCat: catMatches[0],
          sysBaseQty: 0,
          manTargetQty: leftoverMan,
          diffQty: round2(leftoverMan),
          isAmbiguous,
          ambiguousCandidates,
          rowIdx: outRows.length,
        })
      );
    }
  }

  return outRows;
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
  settlementMode = "egp",
  bypassCache = false,
  systemDailyOverride = null,
  catalogOverride = null,
  tierDataOverride = null,
}) {
  const { startDate: sDate, endDate: eDate } = normalizeDateRange(startDate, endDate);
  const tol = Math.max(0, Number(tolerance) || 0);
  const mode = settlementMode === "tickets" ? "tickets" : "egp";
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

  const [catalog, tierData] = await Promise.all([
    catalogOverride !== null ? Promise.resolve(catalogOverride) : fetchMajorRidesCatalog({ bypassCache, startDate: sDate, endDate: eDate }),
    tierDataOverride !== null
      ? Promise.resolve(tierDataOverride)
      : systemDailyOverride
        ? Promise.resolve({ tierMap: new Map(), itemTierMap: new Map() })
        : fetchDailyRidePriceTiers({ startDate: sDate, endDate: eDate, bypassCache }),
  ]);
  const tierMap = tierData.tierMap || new Map();
  const itemTierMap = tierData.itemTierMap || new Map();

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
    const rideCol = matchMajorRideColumn(rec.name, rec.branchCode);
    if (rideCol) {
      bucket.rides[rideCol] = round2(bucket.rides[rideCol] + recTotal);
      bucket.totalRev = round2(
        MAJOR_RIDE_COLUMNS.reduce((acc, col) => acc + (bucket.rides[col] || 0), 0)
      );
      bucket.dayRides.push({
        branchCode: String(rec.branchCode || ""),
        name: String(rec.name || ""),
        total: round2(recTotal),
        cover: recCover,
        avgTicket: recCover > 0 ? round2(recTotal / recCover) : round2(rec.avgTicket || 0),
      });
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
    } else if (rideCol) {
      bucket.cash = round2(bucket.cash + (Number(rec.cash) || 0));
      bucket.visa = round2(bucket.visa + (Number(rec.visa) || 0));
      bucket.cl = round2(bucket.cl + (Number(rec.creditLine) || 0));
    }
  }

  // 2. تجميع الكاش/المانيوال حسب اليوم ضمن النطاق المحدد فقط (مع دعم تفصيل الألعاب ومعادلات الفئات السعرية)
  const manualByDate = new Map();
  for (const entry of manualEntries || []) {
    const d = normalizeReconciliationDate(entry?.date, fallbackYear);
    if (!d || d < sDate || d > eDate) continue;

    const formulaRaw = entry.manualFormula ?? entry.formula ?? null;
    const parsedFormula = formulaRaw ? parsePriceTierExpression(formulaRaw) : null;
    const rawAmount = entry.manualTotal ?? entry.manualCash ?? entry.amount;
    const amount =
      rawAmount !== undefined && rawAmount !== null && String(rawAmount).trim() !== ""
        ? Number(rawAmount)
        : parsedFormula
          ? parsedFormula.total
          : NaN;
    if (!Number.isFinite(amount)) continue;

    let mBucket = manualByDate.get(d);
    if (!mBucket) {
      mBucket = { total: 0, rideNames: [], rideEntries: [] };
      manualByDate.set(d, mBucket);
    }
    mBucket.total = round2(mBucket.total + amount);
    const rName = entry.rideCol || entry.rideColumn || entry.rideName;
    if (rName && String(rName).trim()) {
      const matchedCol = matchMajorRideColumn(String(rName).trim(), String(rName).trim()) || String(rName).trim();
      mBucket.rideNames.push(matchedCol);
      mBucket.rideEntries.push({
        rideCol: matchedCol,
        amount: round2(amount),
        parsedFormula,
        itemCode: entry.itemCode ? String(entry.itemCode).trim() : "",
        payType: entry.payType ? String(entry.payType).trim() : "",
      });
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

    const rideFormulas = {};
    const rideItemTerms = {};
    const dayTierMap = tierMap.get(date);
    const dayItemTierMap = itemTierMap.get(date);
    for (const col of MAJOR_RIDE_COLUMNS) {
      const expectedTotal = round2(sys.rides[col] || 0);
      if (expectedTotal === 0) continue;

      const rideItemsByPrice = dayItemTierMap?.get(col);
      if (rideItemsByPrice && rideItemsByPrice.size > 0) {
        const mergedByItem = new Map();
        for (const [unitPrice, list] of rideItemsByPrice.entries()) {
          for (const it of list || []) {
            const qty = Number(it.qty) || 0;
            if (qty === 0 || unitPrice <= 0) continue;
            const code = String(it.itemCode || "").trim();
            const name = String(it.itemName || "").trim();
            const key = `${code}\u0000${unitPrice}`;
            const cur = mergedByItem.get(key);
            if (cur) {
              cur.qty = round2(cur.qty + qty);
              cur.subtotal = round2(cur.qty * unitPrice);
            } else {
              const catMatch = catalog.find(
                (c) => c.rideColumn === col && c.itemCode === code && Math.abs(c.unitPrice - unitPrice) < 0.01
              );
              mergedByItem.set(key, {
                itemCode: code,
                itemName: name || catMatch?.itemName || `${col} (${unitPrice})`,
                unitCode: catMatch?.unitCode || "1",
                unitName: catMatch?.unitName || "تذكرة",
                qty,
                unitPrice,
                subtotal: round2(qty * unitPrice),
                payType: it.payType || catMatch?.defaultPayType || "كاش",
              });
            }
          }
        }

        const orderedItems = [...mergedByItem.values()].sort((a, b) => {
          if (Math.abs(b.subtotal) !== Math.abs(a.subtotal)) {
            return Math.abs(b.subtotal) - Math.abs(a.subtotal);
          }
          if (b.unitPrice !== a.unitPrice) return b.unitPrice - a.unitPrice;
          const numA = Number(a.itemCode);
          const numB = Number(b.itemCode);
          if (Number.isFinite(numA) && Number.isFinite(numB) && numA !== numB) {
            return numA - numB;
          }
          return a.itemCode.localeCompare(b.itemCode);
        });

        if (orderedItems.length > 0) {
          rideItemTerms[col] = orderedItems.map((it, idx) => ({
            termIndex: idx + 1,
            itemCode: it.itemCode,
            itemName: it.itemName,
            unitCode: it.unitCode,
            unitName: it.unitName,
            qty: it.qty,
            unitPrice: it.unitPrice,
            payType: it.payType,
          }));
          const terms = orderedItems.map((t) => `${t.qty}*${t.unitPrice}`);
          const formulaSum = round2(orderedItems.reduce((acc, t) => acc + t.subtotal, 0));
          const delta = round2(expectedTotal - formulaSum);
          if (Math.abs(delta) >= 0.01) {
            terms.push(delta > 0 ? `+${delta}` : `${delta}`);
          }
          let expr = terms[0];
          for (let i = 1; i < terms.length; i++) {
            expr += terms[i].startsWith("+") || terms[i].startsWith("-") ? terms[i] : `+${terms[i]}`;
          }
          rideFormulas[col] = expr;
          continue;
        }
      }

      const priceMap = dayTierMap?.get(col);
      if (!priceMap) continue;
      const tiers = [...priceMap.entries()]
        .map(([unitPrice, qty]) => ({ unitPrice, qty, subtotal: round2(unitPrice * qty) }))
        .sort((a, b) => Math.abs(b.subtotal) - Math.abs(a.subtotal) || b.unitPrice - a.unitPrice);
      if (tiers.length === 0) continue;
      const terms = tiers.map((t) => `${t.qty}*${t.unitPrice}`);
      const formulaSum = round2(tiers.reduce((acc, t) => acc + t.subtotal, 0));
      const delta = round2(expectedTotal - formulaSum);
      if (Math.abs(delta) >= 0.01) {
        terms.push(delta > 0 ? `+${delta}` : `${delta}`);
      }
      let expr = terms[0];
      for (let i = 1; i < terms.length; i++) {
        expr += terms[i].startsWith("+") || terms[i].startsWith("-") ? terms[i] : `+${terms[i]}`;
      }
      rideFormulas[col] = expr;
    }

    systemBreakdownRows.push({
      date,
      rides: sys.rides,
      rideFormulas,
      rideItemTerms,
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

    // مقارنة تفصيلية على مستوى الفئات السعرية (qty * unitPrice) عند توفر معادلات/مدخلات على مستوى اللعبة
    let handledByTierDiff = false;
    if (manBucket.rideEntries.length > 0 && dayTierMap) {
      const tierSettlements = [];
      for (const rEntry of manBucket.rideEntries) {
        const rideCol = rEntry.rideCol;
        const sysPriceMap = dayTierMap.get(rideCol);
        const sysRideTotal = round2(sys.rides[rideCol] || 0);
        const rideDiff = round2(rEntry.amount - sysRideTotal);
        if (Math.abs(rideDiff) <= tol) continue;

        if (rEntry.parsedFormula && sysPriceMap) {
          const manTiers = rEntry.parsedFormula.tiers;
          const allPrices = [...new Set([...sysPriceMap.keys(), ...manTiers.keys()])].sort((a, b) => b - a);
          const dayRideItems = itemTierMap.get(date)?.get(rideCol);

          for (const unitPrice of allPrices) {
            const sysQty = sysPriceMap.get(unitPrice) || 0;
            const manQty = manTiers.get(unitPrice) || 0;
            const manTermQtys = rEntry.parsedFormula.termsByPrice?.get(unitPrice) || [];
            const soldList = dayRideItems?.get(unitPrice) || [];
            const catMatches = catalog.filter(
              (c) => c.rideColumn === rideCol && Math.abs(c.unitPrice - unitPrice) < 0.01
            );

            const resolvedRows = resolveTierItemVariances({
              date,
              rideCol,
              unitPrice,
              sysQty,
              manQty,
              manTermQtys,
              soldList,
              catMatches,
              explicitItemCode: rEntry.itemCode || "",
              explicitPayType: rEntry.payType || "",
            });
            if (resolvedRows.length > 0) {
              tierSettlements.push(...resolvedRows);
            }
          }
        }
      }
      if (tierSettlements.length > 0) {
        settlementRows.push(...tierSettlements);
        handledByTierDiff = true;
      }
    }

    if (!handledByTierDiff) {
      const rideLabel = manBucket.rideNames.length === 1 ? manBucket.rideNames[0] : "";
      if (mode === "egp") {
        settlementRows.push(
          buildEgpSettlementRow({
            id: date,
            date,
            systemTotal: sys.totalRev,
            manualTotal,
            difference,
            amount: absDiff,
            rideName: rideLabel,
          })
        );
      } else {
        const suggestion = suggestTicketBreakdown({
          absDifference: absDiff,
          rideName: rideLabel,
          dayRides: sys.dayRides,
          catalog,
        });

        const signFactor = difference < 0 ? -1 : 1;
        const signedQty = round2(suggestion.suggestedQty * signFactor);
        const signedTotal = round2(suggestion.suggestedTotal * signFactor);

        const matchedCatalogItem = catalog.find(
          (c) => c.itemCode === suggestion.itemCode && c.itemName === suggestion.itemName
        );
        const resolvedPayType = matchedCatalogItem?.defaultPayType || "كاش";

        settlementRows.push({
          id: date,
          date,
          rideColumn: rideLabel || undefined,
          systemTotal: sys.totalRev,
          manualTotal,
          difference,
          itemCode: suggestion.itemCode,
          itemName: suggestion.itemName,
          unitCode: suggestion.unitCode,
          unitName: suggestion.unitName,
          quantity: signedQty,
          unitPrice: suggestion.suggestedPrice,
          total: signedTotal,
          payType: resolvedPayType,
          suggestionNote: suggestion.suggestionNote,
          isSuggestion: true,
          reviewStatus: "draft_review",
        });

        if (suggestion.remainderEgp && suggestion.remainderEgp > 0.01) {
          settlementRows.push(
            buildEgpSettlementRow({
              id: `${date}__egp`,
              date,
              systemTotal: sys.totalRev,
              manualTotal,
              difference,
              amount: suggestion.remainderEgp,
              rideName: rideLabel,
              note: `متبقي فرق غير قابل للتجزئة: ${difference < 0 ? "-" : "+"}${suggestion.remainderEgp} ج.م`,
            })
          );
        }
      }
    }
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
