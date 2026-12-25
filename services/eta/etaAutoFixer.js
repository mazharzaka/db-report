/**
 * دور الملف: محرك التحليل والتصحيح الحتمي (Dry-Run) لإيصالات الضرائب المرفوضة (CF317, CF311, VALIDATION_ERROR).
 * المدخلات: بيانات الإيصال (docNoEta, branchCode, documentType, details, rawJson, pcPosSerial).
 * المخرجات: نتيجة الفحص والتصحيح المقترح (fixable, rule, subRule, before, after, patchedJson, failingItems).
 */

function getReceiptBody(payload) {
  if (Array.isArray(payload.receipts) && payload.receipts.length > 0) {
    return payload.receipts[0];
  }
  return payload;
}

function extractReferencedItemIndices(details) {
  const indices = new Set();
  const regex = /itemData\[(\d+)\]/g;
  let match = regex.exec(details);
  while (match !== null) {
    indices.add(Number(match[1]));
    match = regex.exec(details);
  }
  return Array.from(indices).sort((a, b) => a - b);
}

function diagnoseItemIssue(item) {
  const itemCode = typeof item.itemCode === "string" ? item.itemCode.trim() : "";
  const itemType = typeof item.itemType === "string" ? item.itemType.trim() : "";
  const unitType = typeof item.unitType === "string" ? item.unitType.trim() : "";
  const description = typeof item.description === "string" ? item.description.trim() : "";

  const issues = [];
  if (!itemCode) {
    issues.push(`كود الصنف (itemCode) فارغ${itemType ? ` لنوع ${itemType}` : ""}`);
  }
  if (!description) {
    issues.push("وصف الصنف (description) فارغ");
  }
  if (!unitType) {
    issues.push("وحدة القياس (unitType) فارغة");
  }

  return issues.length > 0
    ? issues.join(" — ")
    : "بيانات البند غير صالحة وفق قواعد التحقق (ArrayItemNotValid)";
}

/**
 * فحص الإيصال المرفوض وإرجاع معاينة قبل/بعد لقواعد الإصلاح المدعومة (CF317, CF311)
 * أو تشخيص البنود غير الصالحة للمراجعة اليدوية.
 */
export function analyzeAndDryRunFix(input) {
  const detailsText = (input.details ?? "").trim();

  if (!input.rawJson || !input.rawJson.trim()) {
    return {
      fixable: false,
      rule: "UNKNOWN",
      explanationAr:
        "لا يوجد ملف JSON مخزن لهذا الإيصال في قاعدة البيانات، لذا لا يمكن معاينة التصحيح.",
    };
  }

  let cloned;
  try {
    const parsed = JSON.parse(input.rawJson);
    cloned = JSON.parse(JSON.stringify(parsed));
  } catch {
    return {
      fixable: false,
      rule: "UNKNOWN",
      explanationAr: "تعذر قراءة بنية JSON الخاصة بالإيصال بشكل سليم.",
    };
  }

  const receipt = getReceiptBody(cloned);

  // Rule 1: CF317 — Classify into WHITESPACE (~75%), CASE_MISMATCH, or TOKEN_MISMATCH (~25%)
  if (
    detailsText.includes("CF317") ||
    detailsText.includes("seller device serial is different from the issuer device serial")
  ) {
    const origSerial = receipt?.seller?.deviceSerialNumber;
    const pcPosTarget =
      typeof input.pcPosSerial === "string" && input.pcPosSerial.trim()
        ? input.pcPosSerial.replace(/[\r\n]+/g, "").trim()
        : undefined;

    if (typeof origSerial === "string" && receipt.seller) {
      const hasHiddenWhitespace =
        origSerial !== origSerial.trim() || /[\r\n]/.test(origSerial);

      if (hasHiddenWhitespace) {
        const cleanedSerial = pcPosTarget ?? origSerial.replace(/[\r\n]+/g, "").trim();
        receipt.seller.deviceSerialNumber = cleanedSerial;
        return {
          fixable: true,
          rule: "CF317",
          subRule: "CF317_WHITESPACE",
          subGroupLabelAr: "CF317 (فئة ~75%: مسافات/سطر جديد مخفي)",
          explanationAr: pcPosTarget
            ? "تم رصد أحرف سطر جديد أو مسافات مخفية (\\r\\n أو مسافات زائدة) في الرقم التسلسلي لجهاز نقاط البيع. تم تنظيفه ومطابقته مع الرقم المسجل في PC_Pos."
            : "تم رصد أحرف سطر جديد أو مسافات مخفية (\\r\\n أو مسافات زائدة) في الرقم التسلسلي لجهاز نقاط البيع (seller.deviceSerialNumber). إزالتها تعيد مطابقة الرقم التسلسلي مع الجهاز المسجل.",
          before: { "seller.deviceSerialNumber": origSerial },
          after: { "seller.deviceSerialNumber": cleanedSerial },
          patchedJson: cloned,
        };
      }

      if (
        (pcPosTarget &&
          origSerial !== pcPosTarget &&
          origSerial.toLowerCase() === pcPosTarget.toLowerCase()) ||
        (!pcPosTarget && origSerial !== origSerial.toUpperCase())
      ) {
        const targetSerial = pcPosTarget ?? origSerial.toUpperCase();
        receipt.seller.deviceSerialNumber = targetSerial;
        return {
          fixable: true,
          rule: "CF317",
          subRule: "CF317_CASE_MISMATCH",
          subGroupLabelAr: "CF317 (فئة ~25% — فرع فرعي: اختلاف حالة الحروف)",
          explanationAr: pcPosTarget
            ? `تم رصد اختلاف في حالة الأحرف؛ تم ضبط الرقم التسلسلي ليطابق القيمة المسجلة تماماً في PC_Pos (${targetSerial}).`
            : "الرقم التسلسلي نظيف من المسافات لكنه يحتوي على أحرف صغيرة (lowercase). يُقترح تحويله إلى أحرف كبيرة (UPPERCASE) لمطابقة المسجل في منظومة الضرائب و PC_Pos.",
          before: { "seller.deviceSerialNumber": origSerial },
          after: { "seller.deviceSerialNumber": targetSerial },
          patchedJson: cloned,
        };
      }

      if (pcPosTarget) {
        receipt.seller.deviceSerialNumber = pcPosTarget;
        return {
          fixable: true,
          rule: "CF317",
          subRule: "CF317_TOKEN_MISMATCH",
          subGroupLabelAr: "CF317 (فئة ~25% — اختلاف توكن/جهاز)",
          explanationAr:
            "الرقم التسلسلي نظيف ومطابق لجدول PC_Pos؛ سيتم عند إعادة الإرسال استخراج توكن مستقل خاص بهذا الفرع والجهاز من PC_Pos لتفادي تعارض التوكن.",
          before: { "seller.deviceSerialNumber": origSerial },
          after: { "seller.deviceSerialNumber": pcPosTarget },
          patchedJson: cloned,
        };
      }

      return {
        fixable: false,
        rule: "CF317",
        subRule: "CF317_TOKEN_MISMATCH",
        subGroupLabelAr: "CF317 (فئة ~25% — اختلاف توكن/جهاز)",
        explanationAr:
          "الرقم التسلسلي نظيف وبالأحرف الكبيرة بالفعل؛ سبب الرفض يرجح أنه إصدار التوكن (client_id) برقم جهاز مختلف في الضرائب ويحتاج مراجعة إعدادات PC_Pos.",
        before: { "seller.deviceSerialNumber": origSerial },
        after: { "seller.deviceSerialNumber": origSerial },
      };
    }

    return {
      fixable: false,
      rule: "CF317",
      subRule: "CF317_TOKEN_MISMATCH",
      subGroupLabelAr: "CF317 (فئة ~25% — اختلاف توكن/جهاز)",
      explanationAr:
        "لم يتم العثور على الحقل seller.deviceSerialNumber داخل JSON الخاص بالإيصال.",
    };
  }

  // Rule 2: CF311 — Adjust future header.dateTimeIssued to safe UTC timestamp (now - 5 min)
  if (
    detailsText.includes("CF311") ||
    detailsText.includes("Document issuance date time is in the future")
  ) {
    const origIssued = receipt?.header?.dateTimeIssued;
    const origMs = typeof origIssued === "string" ? Date.parse(origIssued) : NaN;
    if (!Number.isNaN(origMs) && origMs > Date.now() && receipt.header) {
      const safeUtcIso = new Date(Date.now() - 5 * 60 * 1000)
        .toISOString()
        .replace(/\.\d{3}Z$/, "Z");
      receipt.header.dateTimeIssued = safeUtcIso;
      return {
        fixable: true,
        rule: "CF311",
        explanationAr:
          "تاريخ ووقت إصدار الإيصال (header.dateTimeIssued) يقع في المستقبل مقارنة بالتوقيت العالمي (UTC). تم ضبطه أوتوماتيكياً إلى توقيت آمن قبل 5 دقائق من الوقت الحالي.",
        before: { "header.dateTimeIssued": origIssued },
        after: { "header.dateTimeIssued": safeUtcIso },
        patchedJson: cloned,
      };
    }
    return {
      fixable: false,
      rule: "CF311",
      explanationAr:
        "تاريخ الإصدار المسجل في الإيصال لم يعد في المستقبل مقارنة بالوقت الحالي، أو تعذر تحليله.",
      before: { "header.dateTimeIssued": origIssued ?? null },
      after: { "header.dateTimeIssued": origIssued ?? null },
    };
  }

  // Rule 3: VALIDATION_ERROR — ArrayItemNotValid on itemData (never auto-patch)
  if (
    detailsText.includes("ArrayItemNotValid") ||
    detailsText.includes("Validation Error")
  ) {
    const items = Array.isArray(receipt?.itemData) ? receipt.itemData : [];
    const referenced = extractReferencedItemIndices(detailsText);
    const indicesToInspect =
      referenced.length > 0
        ? referenced.filter((i) => i >= 0 && i < items.length)
        : items.map((_, i) => i);

    const failingItems = indicesToInspect.map((idx) => {
      const item = items[idx] ?? {};
      return {
        index: idx,
        internalCode: String(item.internalCode ?? ""),
        description: String(item.description ?? ""),
        issue: diagnoseItemIssue(item),
      };
    });

    return {
      fixable: false,
      rule: "VALIDATION_ERROR",
      explanationAr:
        "رفضت مصلحة الضرائب بنوداً داخل الإيصال (ArrayItemNotValid) بسبب بيانات ناقصة أو غير صالحة (مثل غياب كود الصنف itemCode). لا يمكن الإصلاح الأوتوماتيك ويجب استكمال بيانات الصنف من نظام الكاشير.",
      failingItems,
    };
  }

  return {
    fixable: false,
    rule: "UNKNOWN",
    explanationAr:
      "نمط الخطأ غير مدعوم حالياً في أداة الإصلاح الأوتوماتيك ويحتاج مراجعة يدوية.",
  };
}
