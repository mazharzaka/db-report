/**
 * دور الملف: نقطة التشغيل الرئيسية لخادم Express (أقل من 100 سطر) تربط الإعدادات والضغط والمسارات ومعالج الأخطاء.
 * المدخلات: إعدادات البيئة (config/env.js)، الراوتس (routes/reportRoutes.js)، والـ Middlewares.
 * المخرجات: خادم HTTP/IIS Named Pipe جاهز لاستقبال الطلبات مع تهيئة اتصال SQL Server عند البدء.
 */

import express from "express";
import cors from "cors";
import path from "path";
import { fileURLToPath } from "url";
import { env } from "./config/env.js";
import { getPool } from "./db/sqlPool.js";
import { compressionMiddleware } from "./middlewares/compression.js";
import { errorHandler } from "./middlewares/errorHandler.js";
import reportRoutes from "./routes/reportRoutes.js";
import etaRoutes from "./routes/etaRoutes.js";
import { fetchStep2Period, getPosPeriodCountsForDate } from "./services/eta/etaService.js";
import {
  readStep2DayCache,
  readSyncMeta,
  writeSyncMeta,
  acquireStep2Lock,
  refreshStep2LockHeartbeat,
  releaseStep2Lock,
  reopenPeriodForCountChange,
  addNotification,
} from "./services/eta/step2Cache.js";
import {
  STEP2_PERIOD_DEFS,
  getStep2Config,
  getRecentCairoDates,
  getPeriodUtcBounds,
} from "./services/eta/step2Periods.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();

// 1. Core Middlewares (CORS, Gzip Compression, Body Parsers, Static Assets)
app.use(cors({
  exposedHeaders: ['X-Response-Time-Ms', 'X-Cache-Status']
}));
app.use(compressionMiddleware());
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(express.static(path.join(__dirname, "public")));

// 2. Modular API Routes
app.use(reportRoutes);
app.use(etaRoutes);

// 3. Static SPA Fallbacks
app.get("/", (_req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

app.get("/login", (_req, res) => {
  res.sendFile(path.join(__dirname, "public", "login", "index.html"));
});

app.get(["/reports/*", "/reports", "/reports/caravans"], (_req, res) => {
  res.redirect("/");
});

// 4. Centralized Error Handler
app.use(errorHandler);

// 5. Lightweight Period-Based Read-Only Step 2 Background Sync (CONCURRENCY = 1)
const STEP2_SYNC_STARTUP_DELAY_MS = 60_000;
let isSyncRunning = false;

function selectNextStep2Target(dates, nowMs, cfg) {
  const slowMs = cfg.retrySlowMin * 60 * 1000;
  const dueRetries = [];
  const currentOngoing = [];
  const backfillCandidates = [];

  for (const date of dates) {
    const dayCache = readStep2DayCache(date);
    const isV2 = dayCache && !dayCache.isLegacy && Array.isArray(dayCache.periods);

    if (!isV2) {
      // Legacy or missing day: pick first started period (newest period first or P1..P4)
      for (const def of STEP2_PERIOD_DEFS) {
        const bounds = getPeriodUtcBounds(date, def.id);
        if (nowMs >= bounds.fromUtcMs) {
          backfillCandidates.push({ date, periodId: def.id, reason: "backfill_v2" });
          break;
        }
      }
      continue;
    }

    for (const p of dayCache.periods) {
      if (p.status === "LOCKED") continue;
      const bounds = getPeriodUtcBounds(date, p.id);
      if (nowMs < bounds.fromUtcMs) continue; // Future PENDING period

      const nextRetryMs = p.nextRetryAt ? Date.parse(p.nextRetryAt) : NaN;
      if ((p.status === "PARTIAL" || p.status === "WAITING") && !Number.isNaN(nextRetryMs) && nowMs >= nextRetryMs) {
        dueRetries.push({ date, periodId: p.id, reason: "due_retry" });
        continue;
      }

      const isOngoing = nowMs >= bounds.fromUtcMs && nowMs < bounds.toUtcMs;
      const lastAttMs = p.lastAttemptAt ? Date.parse(p.lastAttemptAt) : NaN;
      if (isOngoing && (Number.isNaN(lastAttMs) || nowMs - lastAttMs >= slowMs)) {
        currentOngoing.push({ date, periodId: p.id, reason: "ongoing_period" });
        continue;
      }

      if (p.status === "PENDING" || !p.lastAttemptAt) {
        backfillCandidates.push({ date, periodId: p.id, reason: "backfill_pending" });
      }
    }
  }

  return dueRetries[0] || currentOngoing[0] || backfillCandidates[0] || null;
}

async function runHourlyPosCountRecheck(dates48h, cfg) {
  const meta = readSyncMeta();
  const lastCheckMs = meta.lastCountCheckAt ? Date.parse(meta.lastCountCheckAt) : NaN;
  if (!Number.isNaN(lastCheckMs) && Date.now() - lastCheckMs < 60 * 60 * 1000) {
    return;
  }

  for (const date of dates48h) {
    try {
      const { periodCounts, lateNightCount } = await getPosPeriodCountsForDate(date);
      if (lateNightCount > cfg.lateNightThreshold) {
        addNotification({
          type: "LATE_NIGHT_ALERT",
          date,
          periodId: "P1",
          message: `تنبيه: تم رصد ${lateNightCount} فواتير بعد منتصف الليل (00:00–03:59) في يوم ${date}`,
        });
      }
      const dayCache = readStep2DayCache(date);
      if (dayCache && !dayCache.isLegacy && Array.isArray(dayCache.periods)) {
        for (const p of dayCache.periods) {
          if (p.status === "LOCKED" && Number(p.posCount || 0) !== Number(periodCounts[p.id] || 0)) {
            reopenPeriodForCountChange(date, p.id, periodCounts[p.id] || 0);
          }
        }
      }
    } catch (err) {
      console.warn(`[Step2 CountCheck] ${date} skipped: ${err?.message || err}`);
    }
  }

  writeSyncMeta({ lastCountCheckAt: new Date().toISOString() });
}

async function runStep2Tick() {
  if (isSyncRunning) return;
  const cfg = getStep2Config();
  const lock = acquireStep2Lock(cfg.lockTtlMin);
  if (!lock.acquired) return;

  isSyncRunning = true;
  const heartbeatTimer = setInterval(() => {
    refreshStep2LockHeartbeat();
  }, 60_000);

  let hadUpstreamError = false;
  let lastError = null;

  try {
    writeSyncMeta({ isRunning: true });
    const nowMs = Date.now();
    const dates = getRecentCairoDates(cfg.backfillDays, nowMs);

    await runHourlyPosCountRecheck(dates.slice(0, 2), cfg);

    const target = selectNextStep2Target(dates, nowMs, cfg);
    if (target) {
      try {
        const res = await fetchStep2Period(target.date, target.periodId, { nowMs });
        if (res?.record?.lastAttemptStatus === "ETA_UNREACHABLE") {
          hadUpstreamError = true;
          lastError = res.outcome?.period?.lastError || "ETA unreachable";
        }
      } catch (err) {
        hadUpstreamError = true;
        lastError = err instanceof Error ? err.message : String(err);
      }
    }
  } finally {
    clearInterval(heartbeatTimer);
    isSyncRunning = false;
    releaseStep2Lock();
    try {
      writeSyncMeta({
        lastSyncRunAt: new Date().toISOString(),
        syncStatus: hadUpstreamError ? "ETA_UNREACHABLE" : "OK",
        isRunning: false,
        lastError,
      });
    } catch (metaErr) {
      console.warn(`[Step2 Sync] Failed to write sync-meta.json: ${metaErr.message}`);
    }
  }
}

function startStep2BackgroundSync() {
  const { tickMs } = getStep2Config();
  setTimeout(() => {
    void runStep2Tick();
    setInterval(() => {
      void runStep2Tick();
    }, tickMs);
  }, STEP2_SYNC_STARTUP_DELAY_MS);
}

// 6. Start Server (Supports Standalone TCP & Windows IIS / iisnode Named Pipe)
const PORT = env.port;
const isNamedPipe =
  typeof PORT === "string" &&
  (PORT.startsWith("\\\\.\\pipe\\") || Number.isNaN(Number(PORT)));

async function onServerListening(modeLabel) {
  console.log(`\n🚀 Dream Park Financial Reporting Service (${modeLabel})`);
  console.log(`📍 Listening on: ${PORT}`);
  try {
    await getPool();
  } catch (err) {
    console.warn(`[Startup Warning] Initial DB connection check: ${err.message}`);
  }
  startStep2BackgroundSync();
}

if (isNamedPipe) {
  app.listen(PORT, () => onServerListening("IIS Named Pipe Mode"));
} else {
  const numericPort = parseInt(PORT, 10);
  app.listen(numericPort, "0.0.0.0", () => onServerListening(`TCP Port ${numericPort}`));
}
