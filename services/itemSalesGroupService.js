/**
 * دور الملف: خدمة موحدة لجلب تجميع مبيعات الأصناف (Item Sales Group) لجميع الصفحات الـ 8.
 * يستخرج التصنيفات الفرعية (subGroups) ديناميكياً من الأصناف النشطة فقط (qty > 0 أو total > 0 مع Void_item = 0)
 * بدقة DECIMAL(18, 6) وقطع رقمين عشريين (Math.trunc).
 */

import { getPool, sql, createRequest } from "../db/sqlPool.js";
import { getTodayDateString, getYesterdayDateString, normalizeDateRange } from "../utils/dateUtils.js";
import { routeItemToSectorAndGame } from "./sectorRouting.js";

const SCALE = 1_000_000n;
const CACHE_TTL_MS = 45_000;
const memoryCache = new Map();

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

function normalizeScope(raw) {
  const s = String(raw || "caravans").trim().toLowerCase();
  const map = {
    "1": "restaurants",
    restaurants: "restaurants",
    "2": "rides",
    rides: "rides",
    "3": "vr",
    vr: "vr",
    "4": "caravans",
    caravans: "caravans",
    "5": "gates",
    gates: "gates",
    "6": "parking",
    parking: "parking",
    sharing: "sharing",
    "dream-zoo": "dream-zoo",
    zoo: "dream-zoo",
  };
  return map[s] || "caravans";
}

function buildScopeWhere(scope) {
  switch (scope) {
    case "restaurants":
      return "b.[Type] = 1 AND CAST(p.[Branch_Code] AS INT) <> 14";
    case "rides":
      return "((b.[Type] IN (2, 3) AND CAST(p.[Branch_Code] AS INT) NOT IN (12, 13, 14, 1019, 1020, 1026, 1028)) OR (CAST(p.[Branch_Code] AS INT) = 102 AND (ISNULL(it.[Group_code], 0) = 3 OR gi.[name_a] LIKE N'%gold%')))";
    case "vr":
      return "b.[Type] IN (2, 3) AND CAST(p.[Branch_Code] AS INT) NOT IN (12, 13, 14, 117, 1019, 1020, 1026, 1028)";
    case "caravans":
      return "b.[Type] = 4 AND CAST(p.[Branch_Code] AS INT) NOT IN (12, 13, 14, 1019, 1020, 1026, 1028)";
    case "gates":
      return "CAST(p.[Branch_Code] AS INT) IN (101, 102, 103, 104)";
    case "parking":
      return "(b.[Type] = 6 OR CAST(p.[Branch_Code] AS INT) IN (118, 120))";
    case "sharing":
      return "CAST(p.[Branch_Code] AS INT) IN (115, 4, 14, 113, 117)";
    case "dream-zoo":
      return "CAST(p.[Branch_Code] AS INT) = 117";
    default:
      return "b.[Type] = 4";
  }
}

function resolveDynamicSubGroup(scope, row) {
  const branchCode = Number(row.branchCode);
  const branchType = Number(row.branchType);
  const groupCode = Number(row.groupCode);
  const itemCode = String(row.itemCode ?? "").trim();
  const groupName = String(row.groupName ?? "").trim();
  const branchName = String(row.branchName ?? "").trim();
  const itemName = String(row.itemName ?? "").trim();

  if (scope === "rides" || scope === "vr" || scope === "parking") {
    if (scope === "vr") {
      const vrLow = `${itemName} ${groupName} ${branchName}`.toLowerCase();
      if (branchCode === 117 || groupCode === 21 || vrLow.includes("zoo") || vrLow.includes("الزو")) {
        return null;
      }
    }
    const targetSec = scope === "rides" ? 2 : scope === "vr" ? 3 : 6;
    const routed = routeItemToSectorAndGame({
      branchCode,
      branchType,
      groupCode,
      itemCode,
      groupName,
      itemName,
    });
    if (routed.targetSector !== targetSec) return null;
    if (scope === "vr") {
      const routedName = String(routed.gameName || "").toLowerCase();
      if (routedName.includes("zoo") || routedName.includes("الزو")) return null;
    }
    if (scope === "rides") {
      const low = `${itemName} ${groupName}`.toLowerCase();
      if (low.includes("سيلفر تيكت 4") || low.includes("silver ticket 4")) return null;
    }
    return String(routed.gameName || groupName || branchName || "عام").trim();
  }

  if (scope === "dream-zoo") {
    const low = `${itemName} ${groupName}`.toLowerCase();
    if (
      low.includes("خيل") ||
      low.includes("horse") ||
      low.includes("ديسكفري") ||
      low.includes("discovery")
    ) {
      return null;
    }
    if (groupCode === 21 || low.includes("الزو") || low.includes("zoo")) {
      return "الزو";
    }
    return null;
  }

  return branchName || groupName || "عام";
}

export const ItemSalesGroupService = {
  async getItemSalesGroup({ startDate, endDate, scope = "caravans", subGroup = "", bypassCache = false } = {}) {
    const t0 = Date.now();
    const normScope = normalizeScope(scope);
    const normSubGroup = String(subGroup || "").trim();
    const { startDate: sDate, endDate: eDate, endDateNextDay } = normalizeDateRange(
      startDate || getYesterdayDateString(),
      endDate || getTodayDateString()
    );

    const cacheKey = `${normScope}__${sDate}__${eDate}__${normSubGroup}`;
    if (!bypassCache) {
      const hit = memoryCache.get(cacheKey);
      if (hit && Date.now() < hit.expiresAt) {
        return {
          ...hit.data,
          meta: { ...hit.data.meta, cached: true, executionTimeMs: Date.now() - t0 },
        };
      }
    }

    const pool = await getPool();
    const req = createRequest(pool, 45000);
    req.input("startDate", sql.Date, sDate);
    req.input("endDateNextDay", sql.Date, endDateNextDay);

    const scopeWhere = buildScopeWhere(normScope);

    const res = await req.query(`
      SELECT
        CAST(p.[Branch_Code] AS INT) AS [branchCode],
        ISNULL(b.[Type], 0) AS [branchType],
        ISNULL(b.[Aname], N'') AS [branchName],
        ISNULL(it.[Group_code], 0) AS [groupCode],
        ISNULL(gi.[name_a], N'') AS [groupName],
        CAST(p.[item_Code] AS VARCHAR(50)) AS [itemCode],
        MAX(ISNULL(p.[item_name], it.[name_a])) AS [itemName],
        CAST(SUM(ISNULL(p.[Item_Qunt], 0)) AS DECIMAL(18, 6)) AS [qty],
        CAST(AVG(ISNULL(p.[Item_Price], 0) * (1.0 + ISNULL(p.[item_Sels_Tax_P], 0) / 100.0)) AS DECIMAL(18, 6)) AS [unitPrice],
        CAST(SUM(ISNULL(p.[Item_Qunt], 0) * ISNULL(p.[Item_Price], 0) * (ISNULL(p.[item_Sels_Tax_P], 0) / 100.0)) AS DECIMAL(18, 6)) AS [vat],
        CAST(SUM(ISNULL(p.[Item_Qunt], 0) * ISNULL(p.[Item_Price], 0) * (1.0 + ISNULL(p.[item_Sels_Tax_P], 0) / 100.0)) AS DECIMAL(18, 6)) AS [total]
      FROM [dbo].[Pos_item_post] p WITH (NOLOCK)
      LEFT JOIN [dbo].[Branchs] b WITH (NOLOCK)
        ON b.[Code] = p.[Branch_Code]
      LEFT JOIN [dbo].[items] it WITH (NOLOCK)
        ON it.[code] = p.[item_Code] AND it.[BranchCode] = p.[Branch_Code]
      LEFT JOIN [dbo].[Groupitem] gi WITH (NOLOCK)
        ON gi.[code] = it.[Group_code] AND gi.[Branch_Code] = it.[BranchCode]
      WHERE ISNULL(p.[Void_item], 0) = 0
        AND p.[Doc_Date] >= @startDate
        AND p.[Doc_Date] < @endDateNextDay
        AND (${scopeWhere})
      GROUP BY
        CAST(p.[Branch_Code] AS INT),
        ISNULL(b.[Type], 0),
        ISNULL(b.[Aname], N''),
        ISNULL(it.[Group_code], 0),
        ISNULL(gi.[name_a], N''),
        CAST(p.[item_Code] AS VARCHAR(50))
      HAVING SUM(ISNULL(p.[Item_Qunt], 0)) > 0
         OR SUM(ISNULL(p.[Item_Qunt], 0) * ISNULL(p.[Item_Price], 0)) > 0;
    `);

    const rows = Array.isArray(res?.recordset) ? res.recordset : [];
    const groupedMap = new Map();
    const activeSubGroupsSet = new Set();

    for (const r of rows) {
      const qScaled = toScaled6(r.qty);
      const tScaled = toScaled6(r.total);
      if (qScaled <= 0n && tScaled <= 0n) continue;

      const sg = resolveDynamicSubGroup(normScope, r);
      if (!sg) continue;

      activeSubGroupsSet.add(sg);
      if (normSubGroup && sg !== normSubGroup) continue;

      const iCode = String(r.itemCode ?? "").trim();
      const iName = String(r.itemName ?? "").trim();
      const key = `${sg}\u0000${iCode}`;
      let acc = groupedMap.get(key);
      if (!acc) {
        acc = {
          itemCode: iCode,
          itemName: iName,
          subGroup: sg,
          qtyScaled: 0n,
          unitPriceScaled: toScaled6(r.unitPrice),
          vatScaled: 0n,
          totalScaled: 0n,
        };
        groupedMap.set(key, acc);
      }
      acc.qtyScaled += qScaled;
      acc.vatScaled += toScaled6(r.vat);
      acc.totalScaled += tScaled;
    }

    let totalQtyScaled = 0n;
    let totalVatScaled = 0n;
    let totalAmountScaled = 0n;

    const items = Array.from(groupedMap.values())
      .sort((a, b) => (b.totalScaled > a.totalScaled ? 1 : b.totalScaled < a.totalScaled ? -1 : 0))
      .map((acc) => {
        totalQtyScaled += acc.qtyScaled;
        totalVatScaled += acc.vatScaled;
        totalAmountScaled += acc.totalScaled;

        const avgUnitScaled =
          acc.qtyScaled > 0n ? (acc.totalScaled * SCALE) / acc.qtyScaled : (acc.unitPriceScaled ?? 0n);

        return {
          itemCode: acc.itemCode,
          itemName: acc.itemName,
          qty: trunc2FromScaled6(acc.qtyScaled),
          unitPrice: trunc2FromScaled6(avgUnitScaled),
          vat: trunc2FromScaled6(acc.vatScaled),
          total: trunc2FromScaled6(acc.totalScaled),
          subGroup: acc.subGroup,
        };
      });

    const data = {
      success: true,
      meta: {
        scope: normScope,
        subGroup: normSubGroup || null,
        startDate: sDate,
        endDate: eDate,
        executionTimeMs: Date.now() - t0,
        cached: false,
        precision: "DECIMAL(18,6)",
        roundingRule: "trunc_2_decimals",
      },
      items,
      subGroups: Array.from(activeSubGroupsSet).sort((a, b) => a.localeCompare(b, "ar")),
      totals: {
        totalQty: trunc2FromScaled6(totalQtyScaled),
        totalVat: trunc2FromScaled6(totalVatScaled),
        totalAmount: trunc2FromScaled6(totalAmountScaled),
      },
    };

    memoryCache.set(cacheKey, { data, expiresAt: Date.now() + CACHE_TTL_MS });
    return data;
  },
};
