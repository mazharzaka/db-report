/**
 * دور الملف: متحكم طلبات تقارير Dream Zoo.
 * المدخلات: طلبات HTTP (startDate, endDate, bypassCache / refresh).
 * المخرجات: استجابة JSON موحدة مع ترويسات زمن التنفيذ وحالة الكاش.
 */

import { ZooReportService } from "../services/zooReportService.js";
import { getTodayDateString, getYesterdayDateString } from "../utils/dateUtils.js";

export async function handleZooReport(req, res, next) {
  try {
    const t0 = Date.now();
    const { startDate, endDate, bypassCache, refresh } = req.query;

    const shouldBypassCache =
      refresh === "1" ||
      refresh === "true" ||
      bypassCache === "1" ||
      bypassCache === "true";

    const report = await ZooReportService.getZooReport({
      startDate: startDate ? String(startDate).trim() : getYesterdayDateString(),
      endDate: endDate ? String(endDate).trim() : getTodayDateString(),
      bypassCache: shouldBypassCache,
    });

    const isFromCache = Boolean(report?.meta?.cached);
    res.setHeader("X-Response-Time-Ms", String(Date.now() - t0));
    res.setHeader("X-Cache-Status", isFromCache ? "HIT" : "MISS");

    return res.json(report);
  } catch (err) {
    return next(err);
  }
}
