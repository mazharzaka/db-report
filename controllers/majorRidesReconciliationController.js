/**
 * دور الملف: متحكم طلبات مطابقة الألعاب الكبرى يوم بيوم (Major Rides Day-by-Day Reconciliation).
 * المدخلات: طلبات HTTP لجلب كتالوج الألعاب الكبرى أو تنفيذ المقارنة اليومية.
 * المخرجات: استجابات JSON منظمة للمحاسب دون المساس بمسارات القطاعات (1-6).
 */

import {
  fetchMajorRidesCatalog,
  compareMajorRidesDayByDay,
} from "../services/majorRidesReconciliationService.js";

export async function handleMajorRidesCatalog(req, res, next) {
  try {
    const bypassCache = req.query.refresh === "1" || req.query.bypassCache === "true";
    const startDate = req.query.startDate ? String(req.query.startDate).trim() : null;
    const endDate = req.query.endDate ? String(req.query.endDate).trim() : null;
    const items = await fetchMajorRidesCatalog({ bypassCache, startDate, endDate });
    return res.json({
      success: true,
      count: items.length,
      items,
    });
  } catch (err) {
    return next(err);
  }
}

export async function handleMajorRidesCompare(req, res, next) {
  try {
    const t0 = Date.now();
    const {
      startDate = "2026-11-01",
      endDate = "2026-11-30",
      manualEntries = [],
      tolerance = 0.5,
      settlementMode = "egp",
      bypassCache = false,
    } = req.body || {};

    if (!Array.isArray(manualEntries)) {
      return res.status(400).json({
        success: false,
        message: "يجب إرسال مصفوفة manualEntries صالحة للمطابقة اليومية.",
      });
    }

    const result = await compareMajorRidesDayByDay({
      startDate: String(startDate).trim(),
      endDate: String(endDate).trim(),
      manualEntries,
      tolerance,
      settlementMode: settlementMode === "tickets" ? "tickets" : "egp",
      bypassCache: Boolean(bypassCache),
    });

    res.setHeader("X-Response-Time-Ms", String(Date.now() - t0));
    return res.json(result);
  } catch (err) {
    return next(err);
  }
}
