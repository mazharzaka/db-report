/**
 * دور الملف: حساب المعرف الفريد الرسمي لإيصالات الضرائب الإلكترونية (ETA e-Receipt v1.2 SHA-256 header.uuid).
 * المدخلات: كائن الإيصال بصيغة JSON.
 * المخرجات: سلسلة Hex بحروف صغيرة ناتجة عن التمثيل القياسي (Canonicalization) + SHA-256.
 */

import crypto from "crypto";

/**
 * Canonicalizes an ETA e-Receipt v1.2 object according to the official ETA
 * serialization specification:
 * - Object property names are uppercased and wrapped in double quotes.
 * - Array properties emit the uppercased property name before the array and
 *   before each element.
 * - Primitive values are converted to strings and wrapped in double quotes.
 */
function serializeEtaToken(value) {
  if (value === null || value === undefined) {
    return "";
  }

  if (typeof value !== "object") {
    return `"${String(value)}"`;
  }

  let out = "";
  for (const [key, propVal] of Object.entries(value)) {
    if (propVal === undefined || propVal === null) {
      continue;
    }
    const upperKey = key.toUpperCase();
    if (Array.isArray(propVal)) {
      out += `"${upperKey}"`;
      for (const item of propVal) {
        out += `"${upperKey}"`;
        out += serializeEtaToken(item);
      }
    } else {
      out += `"${upperKey}"`;
      out += serializeEtaToken(propVal);
    }
  }
  return out;
}

/**
 * Computes the official ETA e-Receipt v1.2 SHA-256 `header.uuid` (lowercase hex).
 * Accepts either a single receipt object or a `{ receipts: [receipt] }` payload.
 * Clears `header.uuid` on a cloned copy before canonicalizing.
 */
export function computeEtaReceiptUuid(receiptJson) {
  const cloned = JSON.parse(JSON.stringify(receiptJson));
  const receipt =
    Array.isArray(cloned.receipts) && cloned.receipts.length > 0
      ? cloned.receipts[0]
      : cloned;

  if (receipt.header && typeof receipt.header === "object") {
    receipt.header.uuid = "";
  }

  const canonical = serializeEtaToken(receipt);
  return crypto.createHash("sha256").update(canonical, "utf8").digest("hex");
}
