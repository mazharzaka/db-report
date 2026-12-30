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
import { getStep2PortalAudit } from "./services/eta/etaService.js";
import { readStep2DayCache, writeSyncMeta } from "./services/eta/step2Cache.js";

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

// 5. Lightweight Hourly Read-Only Step 2 Background Sync
const STEP2_SYNC_STARTUP_DELAY_MS = 60_000;
const STEP2_SYNC_INTERVAL_MS = 60 * 60 * 1000;
let isSyncRunning = false;

function getLast4CairoDates() {
  const cairoNowMs = Date.now() + 2 * 60 * 60 * 1000;
  const dates = [];
  for (let offset = 0; offset < 4; offset++) {
    const dt = new Date(cairoNowMs - offset * 24 * 60 * 60 * 1000);
    dates.push(dt.toISOString().slice(0, 10));
  }
  return dates;
}

async function runStep2HourlySync() {
  if (isSyncRunning) return;
  isSyncRunning = true;
  let hadUpstreamError = false;
  let lastError = null;

  try {
    writeSyncMeta({ isRunning: true });
    const dates = getLast4CairoDates();
    let madeCall = false;

    for (const date of dates) {
      const existing = readStep2DayCache(date);
      if (existing?.status === "LOCKED") {
        continue;
      }
      if (madeCall) {
        await new Promise((resolve) => setTimeout(resolve, 400));
      }
      madeCall = true;
      try {
        const res = await getStep2PortalAudit({
          date,
          force: true,
          fromBackgroundSync: true,
        });
        if (res?.meta?.etaUpstreamError) {
          hadUpstreamError = true;
          lastError = res.meta.etaUpstreamError.message || "ETA unreachable";
        }
      } catch (err) {
        hadUpstreamError = true;
        lastError = err instanceof Error ? err.message : String(err);
      }
    }
  } finally {
    isSyncRunning = false;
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
  setTimeout(() => {
    void runStep2HourlySync();
    setInterval(() => {
      void runStep2HourlySync();
    }, STEP2_SYNC_INTERVAL_MS);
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
