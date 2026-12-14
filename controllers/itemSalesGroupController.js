/**
 * دور الملف: متحكم طلبات Item Sales Group الموحد لجميع الصفحات الـ 8.
 */

import { ItemSalesGroupService } from "../services/itemSalesGroupService.js";
import { getTodayDateString, getYesterdayDateString } from "../utils/dateUtils.js";

export async function handleItemSalesGroup(req, res, next) {
  try {
    const t0 = Date.now();
    const { startDate, endDate, scope, subGroup, bypassCache, refresh } = req.query;

    const shouldBypassCache =
      refresh === "1" ||
      refresh === "true" ||
      bypassCache === "1" ||
      bypassCache === "true";

    const data = await ItemSalesGroupService.getItemSalesGroup({
      startDate: startDate ? String(startDate).trim() : getYesterdayDateString(),
      endDate: endDate ? String(endDate).trim() : getTodayDateString(),
      scope: scope ? String(scope).trim() : "caravans",
      subGroup: subGroup ? String(subGroup).trim() : "",
      bypassCache: shouldBypassCache,
    });

    const isFromCache = Boolean(data?.meta?.cached);
    res.setHeader("X-Response-Time-Ms", String(Date.now() - t0));
    res.setHeader("X-Cache-Status", isFromCache ? "HIT" : "MISS");
    return res.json(data);
  } catch (err) {
    return next(err);
  }
}
