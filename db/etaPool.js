/**
 * دور الملف: إدارة مجمع اتصال مستقل (Singleton sql.ConnectionPool) لقاعدة بيانات الضرائب المحلية (ETA_WEB_Dream_park) بوضع القراءة فقط.
 * المدخلات: إعدادات الاتصال (etaDbConfig) من config/env.js.
 * المخرجات: دوال (getEtaPool, createEtaRequest) وكائن (sql) دون التأثير على مجمع التقارير الرئيسي.
 */

import sql from "mssql";
import { etaDbConfig } from "../config/env.js";

let etaPoolInstance = null;
let etaConnectingPromise = null;

/**
 * استرجاع مجمع الاتصال المستقل بقاعدة بيانات الضرائب المحلية (Read-Only).
 * @returns {Promise<sql.ConnectionPool>}
 */
export async function getEtaPool() {
  if (etaPoolInstance && etaPoolInstance.connected) {
    return etaPoolInstance;
  }

  if (etaConnectingPromise) {
    return etaConnectingPromise;
  }

  if (!etaDbConfig.server || !etaDbConfig.user || !etaDbConfig.password) {
    const err = new Error("إعدادات الاتصال بقاعدة بيانات الضرائب المحلية غير مكتملة.");
    err.statusCode = 500;
    throw err;
  }

  etaConnectingPromise = (async () => {
    try {
      if (etaPoolInstance && !etaPoolInstance.connected) {
        try {
          await etaPoolInstance.close();
        } catch (_) {}
        etaPoolInstance = null;
      }

      const pool = new sql.ConnectionPool(etaDbConfig);
      await pool.connect();

      pool.on("error", (err) => {
        console.error("[ETA SQL Pool Error] خطأ غير متوقع في مجمع اتصال الضرائب:", err.message);
        etaPoolInstance = null;
      });

      etaPoolInstance = pool;
      return etaPoolInstance;
    } catch (err) {
      etaPoolInstance = null;
      throw new Error(
        `تعذر الاتصال بقاعدة بيانات الضرائب المحلية: ${err.message}`
      );
    } finally {
      etaConnectingPromise = null;
    }
  })();

  return etaConnectingPromise;
}

/**
 * إنشاء طلب SQL مضبوط المهلة الزمنية لقاعدة بيانات الضرائب.
 */
export function createEtaRequest(pool, timeoutMs = etaDbConfig.requestTimeout) {
  const req = pool.request();
  req.timeout = timeoutMs;
  return req;
}

export { sql };
