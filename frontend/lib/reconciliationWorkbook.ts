import ExcelJS from 'exceljs';

export const MAJOR_RIDE_COLUMNS = [
  'R.Coaster',
  'Rocket',
  'Simulator',
  'Golden',
  'Top Spin',
  'Go Kart',
  '7 D',
  'Discovery',
  'Horse',
  'Tornado',
  'Funny Slides',
  'Fire Brigade',
  'Super Spin',
  'Laser zone',
] as const;

export interface ManualInputEntry {
  date: string;
  manualTotal: number;
}

export interface SystemBreakdownRow {
  date: string;
  rides: Record<string, number>;
  totalRev: number;
  cash: number;
  visa: number;
  cl: number;
}

export interface DailyReconciliationRow {
  date: string;
  systemTotal: number;
  systemCash: number;
  systemVisa: number;
  systemCl: number;
  manualTotal: number | null;
  hasManualEntry: boolean;
  difference: number;
  status: 'matched' | 'manual_higher' | 'system_higher' | 'pending_entry';
}

export interface SettlementSheetRow {
  id: string;
  date: string;
  systemTotal: number;
  manualTotal: number;
  difference: number;
  itemCode: string;
  itemName: string;
  unitCode: string;
  unitName: string;
  quantity: number;
  unitPrice: number;
  total: number;
  isSuggestion?: boolean;
  reviewStatus?: 'draft_review' | 'approved';
}

export interface ExcelThemeColors {
  tabColor: string;
  titleColor: string;
  headerFill: string;
  footerFill: string;
  footerFont: string;
}

const DEFAULT_EXCEL_THEME: ExcelThemeColors = {
  tabColor: 'FFEA580C',
  titleColor: 'FF9A3412',
  headerFill: 'FFFFEDD5',
  footerFill: 'FF9A3412',
  footerFont: 'FFFFFFFF',
};

export const round2 = (n: number): number =>
  Math.round(((Number(n) || 0) + Number.EPSILON) * 100) / 100;

export function normalizeCellDate(raw: unknown, fallbackYear = 2026): string | null {
  if (raw === null || raw === undefined || raw === '') return null;
  if (raw instanceof Date && !Number.isNaN(raw.getTime())) {
    return raw.toISOString().slice(0, 10);
  }
  if (typeof raw === 'number' && raw > 25000) {
    const d = new Date(Math.floor(raw - 25569) * 86400 * 1000);
    if (!Number.isNaN(d.getTime())) return d.toISOString().slice(0, 10);
  }
  const s = String(raw).trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const m = s.match(/^(\d{1,2})[\/\-](\d{1,2})(?:[\/\-](\d{2,4}))?$/);
  if (m) {
    const day = Number(m[1]);
    const month = Number(m[2]);
    let year = m[3] ? Number(m[3]) : fallbackYear;
    if (year < 100) year += 2000;
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    }
  }
  return null;
}

export function parseDelimitedManualText(
  text: string,
  fallbackYear = 2026
): ManualInputEntry[] {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const entries: ManualInputEntry[] = [];

  for (const line of lines) {
    const cols = line.includes('\t') ? line.split('\t') : line.split(',');
    if (cols.length < 2) continue;

    let detectedDate: string | null = null;
    let detectedAmount: number | null = null;

    for (const rawCol of cols) {
      const col = rawCol.trim().replace(/^"|"$/g, '');
      if (!detectedDate) {
        const d = normalizeCellDate(col, fallbackYear);
        if (d) {
          detectedDate = d;
          continue;
        }
      }
      const numVal = Number(col.replace(/,/g, ''));
      if (col !== '' && Number.isFinite(numVal) && detectedAmount === null) {
        detectedAmount = numVal;
      }
    }

    if (detectedDate && detectedAmount !== null) {
      entries.push({ date: detectedDate, manualTotal: detectedAmount });
    }
  }
  return entries;
}

export async function parseManualWorkbookBuffer(
  buffer: ArrayBuffer,
  options: {
    fallbackYear?: number;
    sheetNamePattern?: RegExp;
  } = {}
): Promise<{ entries: ManualInputEntry[]; sheetName: string }> {
  const {
    fallbackYear = 2026,
    sheetNamePattern = /paid\s*rides|الالعاب|الألعاب|الكاش|الخزنة|manual/i,
  } = options;

  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer);
  const targetSheet =
    wb.worksheets.find((ws) => sheetNamePattern.test(ws.name)) || wb.worksheets[0];

  if (!targetSheet) {
    throw new Error('لم يتم العثور على ورقة عمل صالحة داخل الملف');
  }

  const parsed: ManualInputEntry[] = [];
  targetSheet.eachRow((row) => {
    const vals = Array.isArray(row.values) ? row.values.slice(1) : [];
    let dateVal: string | null = null;
    let amountVal: number | null = null;

    for (const cell of vals) {
      const raw =
        cell && typeof cell === 'object' && 'result' in cell
          ? (cell as { result: unknown }).result
          : cell;
      if (!dateVal) {
        const d = normalizeCellDate(raw, fallbackYear);
        if (d) {
          dateVal = d;
          continue;
        }
      }
      const num =
        typeof raw === 'number'
          ? raw
          : Number(String(raw ?? '').replace(/,/g, '').trim());
      if (
        raw !== null &&
        raw !== undefined &&
        String(raw).trim() !== '' &&
        Number.isFinite(num)
      ) {
        amountVal = num;
      }
    }

    if (dateVal && amountVal !== null) {
      parsed.push({ date: dateVal, manualTotal: amountVal });
    }
  });

  return { entries: parsed, sheetName: targetSheet.name };
}

function applyHeaderRowStyle(row: ExcelJS.Row, headerFill: string) {
  row.height = 24;
  row.eachCell((cell) => {
    cell.font = { name: 'Tahoma', size: 10, bold: true, color: { argb: 'FF0F172A' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: headerFill } };
    cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    cell.border = {
      top: { style: 'thin', color: { argb: 'FFCBD5E1' } },
      bottom: { style: 'medium', color: { argb: 'FF94A3B8' } },
      left: { style: 'thin', color: { argb: 'FFCBD5E1' } },
      right: { style: 'thin', color: { argb: 'FFCBD5E1' } },
    };
  });
}

function applyBannerRow(
  ws: ExcelJS.Worksheet,
  title: string,
  colCount: number,
  titleColor: string
) {
  ws.mergeCells(1, 1, 1, colCount);
  const titleCell = ws.getCell(1, 1);
  titleCell.value = title;
  titleCell.font = { name: 'Tahoma', size: 12, bold: true, color: { argb: 'FFFFFFFF' } };
  titleCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: titleColor } };
  titleCell.alignment = { horizontal: 'center', vertical: 'middle' };
  ws.getRow(1).height = 28;
}

/**
 * توليد ملف مطابقة موحّد من 3 شيتات متوافقة مع هوية وألوان Dream Park ERP:
 * 1. إجمالي الألعاب الكبرى (نفس أعمدة وتصميم تقرير الـ API)
 * 2. الكاش والخزنة (نفس التسلسل الزمني والهيكل، يبدأ فارغاً للإدخال اليدوي)
 * 3. الشيت التالت - التسوية (يبقى فارغاً تماماً عند عدم وجود إدخال يدوي أو فروق)
 */
export async function buildThreeSheetReconciliationWorkbook(params: {
  systemBreakdownRows: SystemBreakdownRow[];
  dailyRows: DailyReconciliationRow[];
  settlementRows: SettlementSheetRow[];
  dailyCashMap: Record<string, string>;
  tolerance: number;
  startDate?: string;
  endDate?: string;
  excelTheme?: ExcelThemeColors;
  rideColumns?: readonly string[];
  sheetNames?: {
    system?: string;
    manual?: string;
    settlement?: string;
  };
}): Promise<ArrayBuffer> {
  const {
    systemBreakdownRows,
    dailyRows,
    settlementRows,
    dailyCashMap,
    tolerance,
    startDate = '',
    endDate = '',
    excelTheme = DEFAULT_EXCEL_THEME,
    rideColumns = MAJOR_RIDE_COLUMNS,
    sheetNames = {},
  } = params;

  const wb = new ExcelJS.Workbook();
  wb.creator = 'Dream Park ERP';
  wb.created = new Date();

  const periodSuffix = startDate && endDate ? ` (${startDate} إلى ${endDate})` : '';

  // =========================================================================
  // Sheet 1: إجمالي الألعاب الكبرى (API Export Style & Branding)
  // =========================================================================
  const s1Headers = ['التاريخ', ...rideColumns, 'TOTAL REV', 'CASH', 'VISA', 'COPON / C.L'];
  const wsSystem = wb.addWorksheet(sheetNames.system || 'إجمالي الألعاب الكبرى', {
    views: [{ rightToLeft: true, state: 'frozen', ySplit: 2 }],
    properties: { tabColor: { argb: excelTheme.tabColor } },
  });
  applyBannerRow(
    wsSystem,
    `تقرير إيرادات الألعاب الكبرى${periodSuffix}`,
    s1Headers.length,
    excelTheme.titleColor
  );
  const s1HeaderRow = wsSystem.addRow(s1Headers);
  applyHeaderRowStyle(s1HeaderRow, excelTheme.headerFill);

  const s1Totals: Record<string, number> = { totalRev: 0, cash: 0, visa: 0, cl: 0 };
  for (const col of rideColumns) s1Totals[col] = 0;

  systemBreakdownRows.forEach((sRow, idx) => {
    const vals: (string | number)[] = [sRow.date];
    for (const col of rideColumns) {
      const v = round2(sRow.rides[col] ?? 0);
      s1Totals[col] = round2(s1Totals[col] + v);
      vals.push(v);
    }
    s1Totals.totalRev = round2(s1Totals.totalRev + sRow.totalRev);
    s1Totals.cash = round2(s1Totals.cash + sRow.cash);
    s1Totals.visa = round2(s1Totals.visa + sRow.visa);
    s1Totals.cl = round2(s1Totals.cl + sRow.cl);
    vals.push(sRow.totalRev, sRow.cash, sRow.visa, sRow.cl);

    const row = wsSystem.addRow(vals);
    row.eachCell((cell, colNumber) => {
      cell.font = { name: 'Tahoma', size: 10, bold: colNumber === 1 || colNumber === rideColumns.length + 2 };
      if (idx % 2 === 1) {
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF8FAFC' } };
      }
      if (colNumber > 1) {
        cell.numFmt = '#,##0.00';
        cell.alignment = { horizontal: 'right', vertical: 'middle' };
      } else {
        cell.alignment = { horizontal: 'center', vertical: 'middle' };
      }
      cell.border = {
        bottom: { style: 'thin', color: { argb: 'FFE2E8F0' } },
        left: { style: 'thin', color: { argb: 'FFE2E8F0' } },
        right: { style: 'thin', color: { argb: 'FFE2E8F0' } },
      };
    });
  });

  if (systemBreakdownRows.length > 0) {
    const footerVals: (string | number)[] = ['الإجمالي'];
    for (const col of rideColumns) footerVals.push(s1Totals[col]);
    footerVals.push(s1Totals.totalRev, s1Totals.cash, s1Totals.visa, s1Totals.cl);
    const footerRow = wsSystem.addRow(footerVals);
    footerRow.height = 24;
    footerRow.eachCell((cell, colNumber) => {
      cell.font = { name: 'Tahoma', size: 10, bold: true, color: { argb: excelTheme.footerFont } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: excelTheme.footerFill } };
      if (colNumber > 1) {
        cell.numFmt = '#,##0.00';
        cell.alignment = { horizontal: 'right', vertical: 'middle' };
      } else {
        cell.alignment = { horizontal: 'center', vertical: 'middle' };
      }
    });
  }
  wsSystem.columns.forEach((col, i) => {
    col.width = i === 0 ? 14 : 15;
  });

  // =========================================================================
  // Sheet 2: الكاش والخزنة (Same A..S Grid Coordinates, Empty Ride Cells, Row SUM)
  // =========================================================================
  const systemSheetName = sheetNames.system || 'إجمالي الألعاب الكبرى';
  const s2Headers = [
    'التاريخ',
    ...rideColumns,
    'TOTAL REV',
    'CASH',
    'VISA',
    'COPON / C.L',
    'الفرق',
    'الحالة',
  ];
  const wsManual = wb.addWorksheet(sheetNames.manual || 'الكاش والخزنة', {
    views: [{ rightToLeft: true, state: 'frozen', ySplit: 2 }],
    properties: { tabColor: { argb: excelTheme.tabColor } },
  });
  applyBannerRow(
    wsManual,
    `جدول المطابقة اليدوية (الكاش / الخزنة)${periodSuffix}`,
    s2Headers.length,
    excelTheme.titleColor
  );
  const s2HeaderRow = wsManual.addRow(s2Headers);
  applyHeaderRowStyle(s2HeaderRow, excelTheme.headerFill);

  const lastRideColLetter = wsManual.getColumn(1 + rideColumns.length).letter; // 'O' for 14 rides
  const totalRevColLetter = wsManual.getColumn(2 + rideColumns.length).letter; // 'P'

  dailyRows.forEach((d, idx) => {
    const excelRowNum = idx + 3; // Row 1 = Banner, Row 2 = Headers, Row 3+ = Dates
    const raw = dailyCashMap[d.date];
    const hasVal =
      raw !== undefined &&
      raw.trim() !== '' &&
      Number.isFinite(Number(raw.replace(/,/g, '')));
    const cashVal = hasVal ? Number(raw.replace(/,/g, '')) : d.manualTotal;
    const hasEntry = cashVal !== null && Number.isFinite(cashVal);

    // خلايا الألعاب (B..O) تبقى فارغة للإدخال اليدوي، و TOTAL REV (P) يحسب SUM تلقائياً عبر الصف
    const rowVals: (string | number | { formula: string } | null)[] = [d.date];
    for (let c = 0; c < rideColumns.length; c++) {
      rowVals.push(null);
    }

    rowVals.push({ formula: `SUM(B${excelRowNum}:${lastRideColLetter}${excelRowNum})` }); // P: TOTAL REV
    rowVals.push(hasEntry ? cashVal : null); // Q: CASH (متاح للإدخال أو من واجهة الكاش)
    rowVals.push(null); // R: VISA
    rowVals.push(null); // S: COPON / C.L
    rowVals.push({
      formula: `IF(AND(${totalRevColLetter}${excelRowNum}=0,COUNTA(Q${excelRowNum}:S${excelRowNum})=0),"",IF(${totalRevColLetter}${excelRowNum}>0,${totalRevColLetter}${excelRowNum},SUM(Q${excelRowNum}:S${excelRowNum}))-'${systemSheetName}'!${totalRevColLetter}${excelRowNum})`,
    }); // T: الفرق مقارنة بالخلية المقابلة في شيت السيستم
    rowVals.push({
      formula: `IF(T${excelRowNum}="","",IF(ABS(T${excelRowNum})<=${tolerance},"مطابق","يوجد فرق"))`,
    }); // U: الحالة

    const row = wsManual.addRow(rowVals);
    row.eachCell({ includeEmpty: true }, (cell, colNumber) => {
      cell.font = {
        name: 'Tahoma',
        size: 10,
        bold: colNumber === 1 || colNumber === 2 + rideColumns.length,
      };
      if (idx % 2 === 1) {
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF8FAFC' } };
      }
      if (colNumber >= 2 && colNumber <= s2Headers.length - 1) {
        cell.numFmt = '#,##0.00';
        cell.alignment = { horizontal: 'right', vertical: 'middle' };
      } else {
        cell.alignment = { horizontal: 'center', vertical: 'middle' };
      }
      cell.border = {
        bottom: { style: 'thin', color: { argb: 'FFE2E8F0' } },
        left: { style: 'thin', color: { argb: 'FFE2E8F0' } },
        right: { style: 'thin', color: { argb: 'FFE2E8F0' } },
      };
    });
  });

  wsManual.columns.forEach((col, i) => {
    col.width = i === 0 ? 14 : 15;
  });

  // =========================================================================
  // Sheet 3: الشيت التالت - التسوية (Empty when manual is empty or 0 variance)
  // =========================================================================
  const s3Headers = [
    'كود الصنف',
    'اسم الصنف',
    'كود الوحدة',
    'الوحده',
    'الكمية',
    'السعر',
    'الاجمالي',
  ];
  const wsSettlement = wb.addWorksheet(
    sheetNames.settlement || 'الشيت التالت - التسوية',
    {
      views: [{ rightToLeft: true, state: 'frozen', ySplit: 1 }],
      properties: { tabColor: { argb: excelTheme.tabColor } },
    }
  );
  const s3HeaderRow = wsSettlement.addRow(s3Headers);
  applyHeaderRowStyle(s3HeaderRow, excelTheme.headerFill);

  // يبقى الشيت التالت فارغاً تماماً في حال عدم وجود صفوف تسوية فعلية
  for (const r of settlementRows) {
    const row = wsSettlement.addRow([
      r.itemCode,
      r.itemName,
      r.unitCode,
      r.unitName,
      r.quantity,
      r.unitPrice,
      r.total,
    ]);
    row.eachCell((cell, colNumber) => {
      cell.font = { name: 'Tahoma', size: 10 };
      if (colNumber >= 5) {
        cell.numFmt = '#,##0.00';
        cell.alignment = { horizontal: 'right', vertical: 'middle' };
      } else {
        cell.alignment = { horizontal: 'center', vertical: 'middle' };
      }
    });
  }
  wsSettlement.columns = [
    { width: 16 },
    { width: 32 },
    { width: 14 },
    { width: 14 },
    { width: 14 },
    { width: 14 },
    { width: 16 },
  ];

  return wb.xlsx.writeBuffer();
}
