/**
 * دور الملف: مخزن JSON محلي لتتبع الإيصالات التي تمت إعادة إرسالها بنجاح دون تعديل قاعدة البيانات القديمة.
 * المدخلات: سجل الإيصال المُعاد إرساله (id, docNoEta, branchCode, newUuid, submissionId, resubmittedAt).
 * المخرجات: مجموعة المعرفات المُعاد إرسالها (getResubmittedIds) وحفظ السجلات في data/resubmitted_receipts.json.
 */

import fs from "fs/promises";
import path from "path";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const STORE_PATH = path.resolve(__dirname, "../../data/resubmitted_receipts.json");

async function readStore() {
  try {
    const raw = await fs.readFile(STORE_PATH, "utf8");
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

export async function getResubmittedIds() {
  const store = await readStore();
  const ids = new Set();
  for (const key of Object.keys(store)) {
    if (/^\d+$/.test(key)) {
      ids.add(key);
    }
  }
  return ids;
}

export async function getResubmittedReceipts() {
  const store = await readStore();
  return Object.values(store).sort((a, b) =>
    String(b?.resubmittedAt ?? "").localeCompare(String(a?.resubmittedAt ?? ""))
  );
}

export async function getResubmittedByDocNo(docNoEta) {
  const target = String(docNoEta ?? "").trim();
  if (!target) return null;
  const store = await readStore();
  const matches = Object.values(store).filter(
    (rec) => String(rec?.docNoEta ?? "").trim() === target
  );
  if (matches.length === 0) return null;
  matches.sort((a, b) =>
    String(b?.resubmittedAt ?? "").localeCompare(String(a?.resubmittedAt ?? ""))
  );
  return matches[0];
}

export async function recordResubmittedReceipt(record) {
  const store = await readStore();
  store[record.id] = record;
  await fs.mkdir(path.dirname(STORE_PATH), { recursive: true });
  await fs.writeFile(STORE_PATH, JSON.stringify(store, null, 2), "utf8");
}
