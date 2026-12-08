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
  rideCol?: string;
  manualFormula?: string;
  itemCode?: string;
  payType?: string;
}

export interface RideItemTerm {
  termIndex: number;
  itemCode: string;
  itemName: string;
  unitCode: string;
  unitName: string;
  qty: number;
  unitPrice: number;
  payType: string;
}

export interface SystemBreakdownRow {
  date: string;
  rides: Record<string, number>;
  rideFormulas?: Record<string, string>;
  rideItemTerms?: Record<string, RideItemTerm[]>;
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

export interface CatalogItemEntry {
  itemCode: string;
  itemName: string;
  gameCode?: string;
  gameName?: string;
  rideColumn?: string;
  unitCode: string;
  unitName: string;
  unitPrice: number;
  soldQty?: number;
  defaultPayType?: string;
}

export interface RetailPaidRidesDayRow {
  date: string;
  rides: Record<string, number>;
  cash: number;
  cl: number;
  visa: number;
  deposit: number;
  total: number;
}

export interface RetailChargeDayRow {
  date: string;
  rideCharges: Record<string, { cl: number; deposit: number; visa: number }>;
  totalCl: number;
  totalDeposit: number;
  totalVisa: number;
  grandTotal: number;
}

export interface RetailWorkbookParseResult {
  paidRidesRows: RetailPaidRidesDayRow[];
  chargeRows: RetailChargeDayRow[];
  manualEntries: ManualInputEntry[];
}

export interface AmbiguousCandidateEntry {
  itemCode: string;
  itemName: string;
  systemQty: number;
}

export interface SettlementSheetRow {
  id: string;
  date: string;
  rideColumn?: string;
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
  payType?: string;
  suggestionNote?: string;
  isSuggestion?: boolean;
  isAmbiguous?: boolean;
  ambiguousCandidates?: AmbiguousCandidateEntry[];
  candidateCount?: number;
  reviewStatus?: 'draft_review' | 'needs_review' | 'approved';
}

export function formatDateDisplay(ymdStr: string): string {
  if (!ymdStr || !/^\d{4}-\d{2}-\d{2}$/.test(ymdStr)) return ymdStr || '';
  const [y, m, d] = ymdStr.split('-').map(Number);
  return `${d}/${m}/${y}`;
}

export interface ExcelThemeColors {
  tabColor: string;
  titleColor: string;
  headerFill: string;
  footerFill: string;
  footerFont: string;
}

const DEFAULT_EXCEL_THEME: ExcelThemeColors = {
  tabColor: 'FFF97316',
  titleColor: 'FF9A3412',
  headerFill: 'FFFFEDD5',
  footerFill: 'FFFDBA74',
  footerFont: 'FF7C2D12',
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
    let detectedRide: string | undefined;
    let detectedFormula: string | undefined;
    let detectedItemCode: string | undefined;
    let detectedPayType: string | undefined;

    for (const rawCol of cols) {
      const col = rawCol.trim().replace(/^"|"$/g, '');
      if (!col) continue;
      if (!detectedDate) {
        const d = normalizeCellDate(col, fallbackYear);
        if (d) {
          detectedDate = d;
          continue;
        }
      }
      if (!detectedFormula && (col.startsWith('=') || /^\d+(?:\.\d+)?\*\d+(?:\.\d+)?/.test(col))) {
        detectedFormula = col;
        continue;
      }
      if (!detectedPayType && /^(كاش|فيزا|C\/L|ديبوزيت|كوبون)$/i.test(col)) {
        detectedPayType = col;
        continue;
      }
      if (!detectedRide) {
        const rideMatch = MAJOR_RIDE_COLUMNS.find((r) => r.toLowerCase() === col.toLowerCase());
        if (rideMatch) {
          detectedRide = rideMatch;
          continue;
        }
      }
      const numVal = Number(col.replace(/,/g, ''));
      if (Number.isFinite(numVal)) {
        if (detectedRide && !detectedFormula && !detectedItemCode && cols.length >= 4) {
          detectedItemCode = col;
        } else if (detectedAmount === null) {
          detectedAmount = numVal;
        }
      }
    }

    if (detectedDate && (detectedAmount !== null || detectedFormula)) {
      entries.push({
        date: detectedDate,
        manualTotal: detectedAmount ?? (undefined as unknown as number),
        ...(detectedRide ? { rideCol: detectedRide } : {}),
        ...(detectedFormula ? { manualFormula: detectedFormula } : {}),
        ...(detectedItemCode ? { itemCode: detectedItemCode } : {}),
        ...(detectedPayType ? { payType: detectedPayType } : {}),
      });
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
  let dateColIdx = -1;
  let totalRevColIdx = -1;
  let cashColIdx = -1;
  let varianceColIdx = -1;

  targetSheet.eachRow((row) => {
    const vals = Array.isArray(row.values) ? row.values.slice(1) : [];
    const normalizedHeaders = vals.map((c) => String(c ?? '').trim().toUpperCase());

    if (
      dateColIdx === -1 &&
      (normalizedHeaders.includes('DATE') || normalizedHeaders.includes('التاريخ'))
    ) {
      dateColIdx = normalizedHeaders.findIndex((h) => h === 'DATE' || h === 'التاريخ');
      totalRevColIdx = normalizedHeaders.findIndex((h) => h === 'TOTAL REV');
      cashColIdx = normalizedHeaders.findIndex((h) => h === 'CASH');
      varianceColIdx = normalizedHeaders.findIndex((h) => h === 'الفرق');
      return;
    }

    const extractNum = (cell: unknown): number | null => {
      const raw =
        cell && typeof cell === 'object' && 'result' in cell
          ? (cell as { result: unknown }).result
          : cell;
      if (raw === null || raw === undefined || String(raw).trim() === '') return null;
      const num =
        typeof raw === 'number'
          ? raw
          : Number(String(raw).replace(/,/g, '').trim());
      return Number.isFinite(num) ? num : null;
    };

    if (dateColIdx >= 0) {
      const d = normalizeCellDate(vals[dateColIdx], fallbackYear);
      if (!d) return;
      const totVal = totalRevColIdx >= 0 ? extractNum(vals[totalRevColIdx]) : null;
      const cashVal = cashColIdx >= 0 ? extractNum(vals[cashColIdx]) : null;
      const chosen =
        totVal !== null && totVal > 0
          ? totVal
          : cashVal !== null
            ? cashVal
            : null;
      if (chosen !== null) {
        parsed.push({ date: d, manualTotal: chosen });
      }
      return;
    }

    let dateVal: string | null = null;
    let amountVal: number | null = null;

    for (let idx = 0; idx < vals.length; idx++) {
      if (idx === varianceColIdx) continue;
      const cell = vals[idx];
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
      const num = extractNum(cell);
      if (num !== null) {
        amountVal = num;
      }
    }

    if (dateVal && amountVal !== null) {
      parsed.push({ date: dateVal, manualTotal: amountVal });
    }
  });

  return { entries: parsed, sheetName: targetSheet.name };
}

/**
 * قراءة وتحليل شيتات Retail (`Paid Rides` و `P_ Rides Charge`) من ملف .xlsx لتحويلها إلى صفوف مطابقة يومية وتفصيل قنوات الدفع.
 */
export async function parseRetailWorkbookBuffer(
  buffer: ArrayBuffer,
  options: { fallbackYear?: number } = {}
): Promise<RetailWorkbookParseResult> {
  const { fallbackYear = 2026 } = options;
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer);

  const extractCellVal = (cell: unknown): unknown =>
    cell && typeof cell === 'object' && 'result' in cell
      ? (cell as { result: unknown }).result
      : cell;

  const toNum = (cell: unknown): number => {
    const raw = extractCellVal(cell);
    if (typeof raw === 'number' && Number.isFinite(raw)) return round2(raw);
    const n = Number(String(raw ?? '').replace(/,/g, '').trim());
    return Number.isFinite(n) ? round2(n) : 0;
  };

  const paidSheet = wb.worksheets.find((ws) => /paid\s*rides/i.test(ws.name));
  const chargeSheet = wb.worksheets.find((ws) => /p[_\s]*rides\s*charge/i.test(ws.name));

  const paidRidesRows: RetailPaidRidesDayRow[] = [];
  if (paidSheet) {
    let headerMap: Record<string, number> | null = null;
    paidSheet.eachRow((row) => {
      const vals = Array.isArray(row.values) ? row.values.slice(1) : [];
      const texts = vals.map((v) => String(extractCellVal(v) ?? '').trim());
      if (!headerMap) {
        if (texts.some((t) => /^date$/i.test(t) || /^total$/i.test(t) || /^cash$/i.test(t))) {
          headerMap = {};
          texts.forEach((t, idx) => {
            if (t) headerMap![t.toLowerCase()] = idx;
          });
        }
        return;
      }
      const dateIdx = headerMap['date'] ?? 0;
      const d = normalizeCellDate(extractCellVal(vals[dateIdx]), fallbackYear);
      if (!d) return;

      const rides: Record<string, number> = {};
      for (const col of MAJOR_RIDE_COLUMNS) {
        const idx = headerMap[col.toLowerCase()];
        if (idx !== undefined) rides[col] = toNum(vals[idx]);
      }
      const cash = headerMap['cash'] !== undefined ? toNum(vals[headerMap['cash']]) : 0;
      const cl = headerMap['c/l'] !== undefined ? toNum(vals[headerMap['c/l']]) : 0;
      const visa = headerMap['visa'] !== undefined ? toNum(vals[headerMap['visa']]) : 0;
      const deposit = headerMap['deposit'] !== undefined ? toNum(vals[headerMap['deposit']]) : 0;
      const total =
        headerMap['total'] !== undefined
          ? toNum(vals[headerMap['total']])
          : round2(cash + cl + visa + deposit);

      paidRidesRows.push({ date: d, rides, cash, cl, visa, deposit, total });
    });
  }

  const chargeRows: RetailChargeDayRow[] = [];
  if (chargeSheet) {
    let headerTexts: string[] = [];
    chargeSheet.eachRow((row) => {
      const vals = Array.isArray(row.values) ? row.values.slice(1) : [];
      const texts = vals.map((v) => String(extractCellVal(v) ?? '').trim());
      if (headerTexts.length === 0) {
        if (texts.some((t) => /^date$/i.test(t) || /t\.c\/l/i.test(t) || /t\.deposit/i.test(t))) {
          headerTexts = texts;
        }
        return;
      }
      const d = normalizeCellDate(extractCellVal(vals[0]), fallbackYear);
      if (!d) return;

      const rideCharges: Record<string, { cl: number; deposit: number; visa: number }> = {};
      let totalCl = 0;
      let totalDeposit = 0;
      let totalVisa = 0;
      let grandTotal = 0;

      headerTexts.forEach((h, idx) => {
        const low = h.toLowerCase();
        const val = toNum(vals[idx]);
        if (low === 't.c/l') totalCl = val;
        else if (low === 't.deposit') totalDeposit = val;
        else if (low === 'visa') totalVisa = val;
        else if (low === 'g.total') grandTotal = val;
        else if (val !== 0 && idx > 0) {
          const isDep = low.includes('deposit') || low.includes('dep');
          const isVisa = low.includes('visa');
          const cleanRide = h.replace(/\s*(deposit|dep|c\/l|visa)\s*/gi, '').trim() || h;
          if (!rideCharges[cleanRide]) rideCharges[cleanRide] = { cl: 0, deposit: 0, visa: 0 };
          if (isDep) rideCharges[cleanRide].deposit = round2(rideCharges[cleanRide].deposit + val);
          else if (isVisa) rideCharges[cleanRide].visa = round2(rideCharges[cleanRide].visa + val);
          else rideCharges[cleanRide].cl = round2(rideCharges[cleanRide].cl + val);
        }
      });

      chargeRows.push({ date: d, rideCharges, totalCl, totalDeposit, totalVisa, grandTotal });
    });
  }

  const manualEntries: ManualInputEntry[] = paidRidesRows.map((r) => ({
    date: r.date,
    manualTotal: r.total,
  }));

  return { paidRidesRows, chargeRows, manualEntries };
}

const THIN_BLACK_BORDER: Partial<ExcelJS.Borders> = {
  top: { style: 'thin', color: { argb: 'FF000000' } },
  bottom: { style: 'thin', color: { argb: 'FF000000' } },
  left: { style: 'thin', color: { argb: 'FF000000' } },
  right: { style: 'thin', color: { argb: 'FF000000' } },
};

const DOUBLE_BOTTOM_BLACK_BORDER: Partial<ExcelJS.Borders> = {
  top: { style: 'thin', color: { argb: 'FF000000' } },
  bottom: { style: 'double', color: { argb: 'FF000000' } },
  left: { style: 'thin', color: { argb: 'FF000000' } },
  right: { style: 'thin', color: { argb: 'FF000000' } },
};

function applyHeaderRowStyle(row: ExcelJS.Row, headerFill: string, height = 53.25) {
  row.height = height;
  row.eachCell((cell) => {
    cell.font = { name: 'Times New Roman', size: 13, bold: true, color: { argb: 'FF0F172A' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: headerFill } };
    cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    cell.border = THIN_BLACK_BORDER;
  });
}

async function applyDashboardBannerWithLogo(
  wb: ExcelJS.Workbook,
  ws: ExcelJS.Worksheet,
  title: string,
  colCount: number,
  titleColor: string
) {
  const row1 = ws.addRow([]);
  row1.height = 28;
  const row2 = ws.addRow([]);
  row2.height = 24;

  if (typeof fetch === 'function') {
    try {
      const logoRes = await fetch('/dreampark-logo.png');
      if (logoRes.ok) {
        const logoBuffer = await logoRes.arrayBuffer();
        const imageId = wb.addImage({
          buffer: logoBuffer,
          extension: 'png',
        });
        ws.addImage(imageId, {
          tl: { col: 0, row: 0 },
          ext: { width: 110, height: 48 },
        });
      }
    } catch {
      // تجاهل تعذر تحميل الشعار في بيئات الاختبار غير المتصفح
    }
  }

  if (colCount >= 3) {
    const titleEndCol = Math.min(colCount, 12);
    ws.mergeCells(1, 3, 2, titleEndCol);
    const titleCell = ws.getCell(1, 3);
    titleCell.value = title;
    titleCell.font = { name: 'Times New Roman', size: 15, bold: true, color: { argb: titleColor } };
    titleCell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
  } else {
    ws.mergeCells(1, 1, 2, colCount);
    const titleCell = ws.getCell(1, 1);
    titleCell.value = title;
    titleCell.font = { name: 'Times New Roman', size: 15, bold: true, color: { argb: titleColor } };
    titleCell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
  }
}

function appendTotalFooterAndSignature(
  ws: ExcelJS.Worksheet,
  startDataRow: number,
  endDataRow: number,
  totalColsCount: number,
  excelTheme: ExcelThemeColors,
  numericEndCol = totalColsCount
) {
  const footerData: (string | { formula: string } | number)[] = ['TOTAL'];
  for (let c = 2; c <= totalColsCount; c++) {
    if (c <= numericEndCol && endDataRow >= startDataRow) {
      const colLetter = ws.getColumn(c).letter;
      footerData.push({ formula: `SUM(${colLetter}${startDataRow}:${colLetter}${endDataRow})` });
    } else if (c <= numericEndCol) {
      footerData.push(0);
    } else {
      footerData.push('');
    }
  }

  const totalRow = ws.addRow(footerData);
  totalRow.height = 33.95;

  const footerDateCell = totalRow.getCell(1);
  footerDateCell.alignment = { vertical: 'middle', horizontal: 'center' };
  footerDateCell.font = {
    name: 'Times New Roman',
    size: 14,
    bold: true,
    color: { argb: excelTheme.footerFont },
  };
  footerDateCell.fill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: excelTheme.footerFill },
  };
  footerDateCell.border = DOUBLE_BOTTOM_BLACK_BORDER;

  for (let c = 2; c <= totalColsCount; c++) {
    const cell = totalRow.getCell(c);
    if (c <= numericEndCol) {
      cell.numFmt = '#,##0.00';
      cell.alignment = { vertical: 'middle', horizontal: 'right' };
    } else {
      cell.alignment = { vertical: 'middle', horizontal: 'center' };
    }
    cell.font = {
      name: 'Times New Roman',
      size: 14,
      bold: true,
      color: { argb: excelTheme.footerFont },
    };
    cell.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: excelTheme.footerFill },
    };
    cell.border = DOUBLE_BOTTOM_BLACK_BORDER;
  }

  const blankRow = ws.addRow([]);
  blankRow.height = 18;

  const signatureRow = ws.addRow(['INCOME AUDITOR']);
  signatureRow.height = 24;
  const sigCell = signatureRow.getCell(1);
  sigCell.font = { name: 'Times New Roman', size: 11, bold: true, color: { argb: 'FF0F172A' } };
  sigCell.alignment = { vertical: 'middle', horizontal: 'center' };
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
  catalogItems?: CatalogItemEntry[];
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
    catalog?: string;
  };
}): Promise<ArrayBuffer> {
  const {
    systemBreakdownRows,
    dailyRows,
    settlementRows,
    catalogItems = [],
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
  wb.calcProperties.fullCalcOnLoad = true;

  const periodSuffix = startDate && endDate ? ` — من ${formatDateDisplay(startDate)} إلى ${formatDateDisplay(endDate)}` : '';

  // =========================================================================
  // Sheet 1: إجمالي الألعاب الكبرى (Dashboard Export Style: LTR, Logo, Black Borders)
  // =========================================================================
  const s1Headers = ['Date', ...rideColumns, 'TOTAL REV', 'CASH', 'VISA', 'COPON / C.L'];
  const s1TotalRevCol = 2 + rideColumns.length; // Col P (16)
  const wsSystem = wb.addWorksheet(sheetNames.system || 'إجمالي الألعاب الكبرى', {
    views: [{ rightToLeft: false, state: 'frozen', ySplit: 3 }],
    properties: { tabColor: { argb: excelTheme.tabColor } },
  });
  await applyDashboardBannerWithLogo(
    wb,
    wsSystem,
    `إجمالي المبيعات (شامل الضريبة) - الألعاب الكبرى - جميع الألعاب${periodSuffix}`,
    s1Headers.length,
    excelTheme.titleColor
  );
  const s1HeaderRow = wsSystem.addRow(s1Headers);
  applyHeaderRowStyle(s1HeaderRow, excelTheme.headerFill, 53.25);

  const s1StartDataRow = 4;
  systemBreakdownRows.forEach((sRow) => {
    const vals: (string | number | { formula: string; result?: number })[] = [sRow.date];
    for (const col of rideColumns) {
      const val = round2(sRow.rides[col] ?? 0);
      const expr = sRow.rideFormulas?.[col];
      vals.push(expr ? { formula: expr, result: val } : val);
    }
    vals.push(sRow.totalRev, sRow.cash, sRow.visa, sRow.cl);

    const row = wsSystem.addRow(vals);
    row.height = 26.1;

    const dateCell = row.getCell(1);
    dateCell.alignment = { horizontal: 'center', vertical: 'middle' };
    dateCell.font = { name: 'Times New Roman', size: 12, bold: true, color: { argb: 'FF0F172A' } };
    dateCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF8FAFC' } };
    dateCell.border = THIN_BLACK_BORDER;

    for (let colNumber = 2; colNumber <= s1Headers.length; colNumber++) {
      const cell = row.getCell(colNumber);
      cell.numFmt = '#,##0.00';
      cell.alignment = { horizontal: 'right', vertical: 'middle' };
      cell.font = { name: 'Times New Roman', size: 12, bold: true, color: { argb: 'FF0F172A' } };
      cell.border = THIN_BLACK_BORDER;
      if (colNumber === s1TotalRevCol) {
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F5F9' } };
      }
    }
  });

  const s1EndDataRow = s1StartDataRow + systemBreakdownRows.length - 1;
  appendTotalFooterAndSignature(wsSystem, s1StartDataRow, s1EndDataRow, s1Headers.length, excelTheme);

  wsSystem.columns = s1Headers.map((h, i) => {
    if (i === 0) return { width: 16 };
    if (h === 'TOTAL REV') return { width: 20 };
    if (h === 'CASH' || h === 'VISA') return { width: 16 };
    if (h === 'COPON / C.L') return { width: 18 };
    return { width: 18 };
  });

  // =========================================================================
  // Sheet 2: الكاش والخزنة (Same LTR Grid A..S + Variance T..U, Logo, TOTAL Footer)
  // =========================================================================
  const systemSheetName = sheetNames.system || 'إجمالي الألعاب الكبرى';
  const s2Headers = [
    'Date',
    ...rideColumns,
    'TOTAL REV',
    'CASH',
    'VISA',
    'COPON / C.L',
    'الفرق',
    'الحالة',
  ];
  const s2TotalRevCol = 2 + rideColumns.length; // Col P (16)
  const wsManual = wb.addWorksheet(sheetNames.manual || 'الكاش والخزنة', {
    views: [{ rightToLeft: false, state: 'frozen', ySplit: 3 }],
    properties: { tabColor: { argb: excelTheme.tabColor } },
  });
  await applyDashboardBannerWithLogo(
    wb,
    wsManual,
    `جدول المطابقة اليدوية (الكاش / الخزنة) - الألعاب الكبرى${periodSuffix}`,
    s2Headers.length,
    excelTheme.titleColor
  );
  const s2HeaderRow = wsManual.addRow(s2Headers);
  applyHeaderRowStyle(s2HeaderRow, excelTheme.headerFill, 53.25);

  const lastRideColLetter = wsManual.getColumn(1 + rideColumns.length).letter; // 'O'
  const totalRevColLetter = wsManual.getColumn(s2TotalRevCol).letter; // 'P'
  const s2StartDataRow = 4;

  dailyRows.forEach((d, idx) => {
    const excelRowNum = s2StartDataRow + idx;
    const raw = dailyCashMap[d.date];
    const hasVal =
      raw !== undefined &&
      raw.trim() !== '' &&
      Number.isFinite(Number(raw.replace(/,/g, '')));
    const cashVal = hasVal ? Number(raw.replace(/,/g, '')) : d.manualTotal;
    const hasEntry = cashVal !== null && Number.isFinite(cashVal);

    const rowVals: (string | number | { formula: string } | null)[] = [d.date];
    for (let c = 0; c < rideColumns.length; c++) {
      rowVals.push(null);
    }

    // P: إذا تم إدخال خلايا الألعاب B..O يجمعها، وإلا يعرض إجمالي طرق الدفع Q..S حتى لا يظهر 0.00
    rowVals.push({
      formula: `IF(SUM(B${excelRowNum}:${lastRideColLetter}${excelRowNum})>0,SUM(B${excelRowNum}:${lastRideColLetter}${excelRowNum}),SUM(Q${excelRowNum}:S${excelRowNum}))`,
    });
    rowVals.push(hasEntry ? cashVal : null); // Q: CASH
    rowVals.push(null); // R: VISA
    rowVals.push(null); // S: COPON / C.L
    rowVals.push({
      formula: `IF(AND(COUNTA(B${excelRowNum}:${lastRideColLetter}${excelRowNum})=0,COUNTA(Q${excelRowNum}:S${excelRowNum})=0),"",${totalRevColLetter}${excelRowNum}-'${systemSheetName}'!${totalRevColLetter}${excelRowNum})`,
    }); // T: الفرق
    rowVals.push({
      formula: `IF(T${excelRowNum}="","",IF(ABS(T${excelRowNum})<=${tolerance},"مطابق","يوجد فرق"))`,
    }); // U: الحالة

    const row = wsManual.addRow(rowVals);
    row.height = 26.1;

    const dateCell = row.getCell(1);
    dateCell.alignment = { horizontal: 'center', vertical: 'middle' };
    dateCell.font = { name: 'Times New Roman', size: 12, bold: true, color: { argb: 'FF0F172A' } };
    dateCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF8FAFC' } };
    dateCell.border = THIN_BLACK_BORDER;

    for (let colNumber = 2; colNumber <= s2Headers.length; colNumber++) {
      const cell = row.getCell(colNumber);
      cell.font = { name: 'Times New Roman', size: 12, bold: true, color: { argb: 'FF0F172A' } };
      cell.border = THIN_BLACK_BORDER;
      if (colNumber <= s2Headers.length - 1) {
        cell.numFmt = '#,##0.00';
        cell.alignment = { horizontal: 'right', vertical: 'middle' };
      } else {
        cell.alignment = { horizontal: 'center', vertical: 'middle' };
      }
      if (colNumber === s2TotalRevCol) {
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F5F9' } };
      }
    }
  });

  const s2EndDataRow = s2StartDataRow + dailyRows.length - 1;
  appendTotalFooterAndSignature(
    wsManual,
    s2StartDataRow,
    s2EndDataRow,
    s2Headers.length,
    excelTheme,
    s2Headers.length - 1
  );

  wsManual.columns = s2Headers.map((h, i) => {
    if (i === 0) return { width: 16 };
    if (h === 'TOTAL REV') return { width: 20 };
    if (h === 'CASH' || h === 'VISA' || h === 'الفرق') return { width: 16 };
    if (h === 'COPON / C.L' || h === 'الحالة') return { width: 18 };
    return { width: 18 };
  });

  // =========================================================================
  // Sheet 4 (Hidden Reference): كتالوج الأصناف الحقيقي من الـ API مرتباً حسب اللعبة
  // =========================================================================
  const catalogSheetName = sheetNames.catalog || 'كتالوج الأصناف';
  const effectiveCatalogRaw: CatalogItemEntry[] = [...catalogItems];
  if (effectiveCatalogRaw.length === 0) {
    const seen = new Set<string>();
    for (const r of settlementRows) {
      if (!r.itemName || r.unitCode === 'EGP' || seen.has(r.itemName)) continue;
      seen.add(r.itemName);
      effectiveCatalogRaw.push({
        itemCode: r.itemCode,
        itemName: r.itemName,
        unitCode: r.unitCode || '1',
        unitName: r.unitName || 'تذكرة',
        unitPrice: r.unitPrice || 0,
        rideColumn: '',
      });
    }
  }

  // ترتيب الكتالوج حسب اللعبة مع إعطاء الأولوية القصوى للتذاكر القياسية النظيفة قبل أصناف الشركات/البترول/العروض
  const isSponsorOrPromoItem = (name: string) =>
    /بتروجلف|جنوب الواد|بترول|شرك|شركات|عاملين|استبدال|سييب|خصم|مجامله|مجاملة|جروب|\blg\b|بدل|بدر الدين|offer|compo|silver|family|تامين|تأمين|ايجار|إيجار|مرافق/i.test(
      String(name || '')
    );

  const effectiveCatalog = [...effectiveCatalogRaw]
    .filter((item) => Number(item.unitPrice) > 0)
    .sort((a, b) => {
    const rA = a.rideColumn || a.gameName || '';
    const rB = b.rideColumn || b.gameName || '';
    const idxA = rideColumns.indexOf(rA);
    const idxB = rideColumns.indexOf(rB);
    if (idxA !== -1 && idxB !== -1 && idxA !== idxB) return idxA - idxB;
    if (idxA !== -1 && idxB === -1) return -1;
    if (idxA === -1 && idxB !== -1) return 1;

    if ((b.soldQty || 0) !== (a.soldQty || 0)) return (b.soldQty || 0) - (a.soldQty || 0);

    const spA = isSponsorOrPromoItem(a.itemName) ? 1 : 0;
    const spB = isSponsorOrPromoItem(b.itemName) ? 1 : 0;
    if (spA !== spB) return spA - spB;

    const p50A = a.unitPrice === 50 ? 0 : 1;
    const p50B = b.unitPrice === 50 ? 0 : 1;
    if (p50A !== p50B) return p50A - p50B;

    return a.unitPrice - b.unitPrice || a.itemName.localeCompare(b.itemName, 'ar');
  });

  const catalogByRide = new Map<string, CatalogItemEntry[]>();
  for (const item of effectiveCatalog) {
    const rKey = item.rideColumn || item.gameName || '';
    if (!rKey) continue;
    const list = catalogByRide.get(rKey) || [];
    list.push(item);
    catalogByRide.set(rKey, list);
  }

  const wsCatalog = wb.addWorksheet(catalogSheetName, {
    state: 'hidden',
    views: [{ rightToLeft: true }],
  });
  const catHeaderRow = wsCatalog.addRow([
    'اسم الصنف',
    'كود الصنف',
    'كود الوحدة',
    'الوحده',
    'السعر',
    'اللعبة',
    'نوع التحصيل',
  ]);
  applyHeaderRowStyle(catHeaderRow, excelTheme.headerFill, 28);
  for (const item of effectiveCatalog) {
    wsCatalog.addRow([
      item.itemName,
      item.itemCode,
      item.unitCode || '1',
      item.unitName || 'تذكرة',
      round2(item.unitPrice),
      item.rideColumn || item.gameName || '',
      item.defaultPayType || 'كاش',
    ]);
  }
  wsCatalog.columns = [
    { width: 32 },
    { width: 16 },
    { width: 14 },
    { width: 14 },
    { width: 14 },
    { width: 18 },
    { width: 16 },
  ];

  const catEndRow = Math.max(2, 1 + effectiveCatalog.length);
  const hasCatalogData = effectiveCatalog.length > 0;
  const escFormulaStr = (s: string) => String(s || '').replace(/"/g, '""');

  // =========================================================================
  // Sheet 4B (Hidden Reference & Live Per-Term Variance Engine): خريطة_الأكواد
  // يربط كل بند (qty*price) في الشيت 1 بخلية الشيت 2 المقابلة عبر FORMULATEXT لفصل الفروق متعددة الأصناف في صفوف مستقلة
  // =========================================================================
  const manualSheetName = sheetNames.manual || 'الكاش والخزنة';
  const systemRowIndexByDate = new Map<string, number>();
  systemBreakdownRows.forEach((sRow, idx) => {
    systemRowIndexByDate.set(sRow.date, s1StartDataRow + idx);
  });
  const dailyRowIndexByDate = new Map<string, number>();
  dailyRows.forEach((d, idx) => {
    dailyRowIndexByDate.set(d.date, s2StartDataRow + idx);
  });
  const systemBreakdownByDate = new Map<string, SystemBreakdownRow>();
  systemBreakdownRows.forEach((sRow) => {
    systemBreakdownByDate.set(sRow.date, sRow);
  });

  const orderedDates =
    dailyRows.length > 0
      ? dailyRows.map((d) => d.date)
      : systemBreakdownRows.map((s) => s.date);

  const codeMapSheetName = 'خريطة_الأكواد';
  const wsCodeMap = wb.addWorksheet(codeMapSheetName, {
    state: 'hidden',
    views: [{ rightToLeft: true }],
  });
  wsCodeMap.addRow([
    'التاريخ', // A
    'اللعبة', // B
    'ترتيب_البند', // C
    'كود_الصنف', // D
    'اسم_الصنف', // E
    'كود_الوحدة', // F
    'الوحدة', // G
    'الكمية_الأساسية', // H
    'السعر', // I
    'نوع_التحصيل', // J
    'مرشحي_السعر', // K
    'نص_المعادلة', // L
    'البند_المستخرج', // M
    'كمية_يدوية', // N
    'سعر_يدوي', // O
    'وضع_الخلية', // P
    'فرق_البند', // Q
    'العداد', // R
    'الترتيب', // S
  ]);

  let codeMapCursor = 2;
  for (const date of orderedDates) {
    const s1RowNum = systemRowIndexByDate.get(date);
    const s2RowNum = dailyRowIndexByDate.get(date);
    if (s1RowNum === undefined || s2RowNum === undefined) continue;
    const sRow = systemBreakdownByDate.get(date);
    const dispDate = formatDateDisplay(date);

    for (let rIdx = 0; rIdx < rideColumns.length; rIdx++) {
      const col = rideColumns[rIdx];
      const excelColLetter = wsManual.getColumn(2 + rIdx).letter; // B..O
      const s1CellRef = `'${systemSheetName}'!${excelColLetter}${s1RowNum}`;
      const s2CellRef = `'${manualSheetName}'!${excelColLetter}${s2RowNum}`;

      const validTerms = (sRow?.rideItemTerms?.[col] || []).filter((t) => Number(t.unitPrice) > 0);
      const byPrice = new Map<number, RideItemTerm[]>();
      for (const t of validTerms) {
        const p = round2(t.unitPrice);
        const list = byPrice.get(p) || [];
        list.push(t);
        byPrice.set(p, list);
      }

      // نضيف بنود السيستم المرتبة + خانة إضافية واحدة (overflow / zero-base) لالتقاط أي بند إضافي أو خلية صفرية الأساس
      const cellSlots: Array<{
        termIndex: number;
        itemCode: string;
        itemName: string;
        unitCode: string;
        unitName: string;
        qty: number;
        unitPrice: number;
        payType: string;
        candidateWarning: string;
      }> = validTerms.map((t, idx) => {
        const p = round2(t.unitPrice);
        const samePriceGroup = byPrice.get(p) || [];
        const candidateWarning =
          samePriceGroup.length > 1
            ? `مراجعة مطلوبة — محتمل: ${samePriceGroup
                .map((x) => (x.itemCode ? `${x.itemName} (كود ${x.itemCode})` : x.itemName))
                .join(' أو ')}`
            : '';
        return {
          termIndex: idx + 1,
          itemCode: t.itemCode,
          itemName: t.itemName,
          unitCode: t.unitCode || '1',
          unitName: t.unitName || 'تذكرة',
          qty: t.qty,
          unitPrice: p,
          payType: t.payType || 'كاش',
          candidateWarning,
        };
      });

      cellSlots.push({
        termIndex: validTerms.length + 1,
        itemCode: '',
        itemName: '',
        unitCode: '1',
        unitName: 'تذكرة',
        qty: 0,
        unitPrice: 0,
        payType: 'كاش',
        candidateWarning: '',
      });

      const firstTermRow = codeMapCursor;
      for (const slot of cellSlots) {
        const mRow = codeMapCursor++;
        const formulaTextExpr = `IFERROR(SUBSTITUTE(SUBSTITUTE(_xlfn.FORMULATEXT(${s2CellRef}),"=","")," ",""),"")`;
        const signedNormExpr = `IF(LEFT(L${mRow},1)="-","-"&SUBSTITUTE(MID(L${mRow},2,999),"-","+-"),SUBSTITUTE(L${mRow},"-","+-"))`;
        const tokenExpr = `IF(L${mRow}="","",TRIM(MID(SUBSTITUTE(${signedNormExpr},"+",REPT(" ",250)),(C${mRow}-1)*250+1,250)))`;
        const manQtyExpr = `IF(M${mRow}="","",IFERROR(VALUE(LEFT(M${mRow},FIND("*",M${mRow})-1)),""))`;
        const manPriceExpr = `IF(M${mRow}="","",IFERROR(VALUE(MID(M${mRow},FIND("*",M${mRow})+1,99)),""))`;
        const cellModeExpr = `IF(COUNT(${s2CellRef})=0,"",IF(ISNUMBER(N$${firstTermRow}),"F","L"))`;
        const termDiffExpr = `IF(P${mRow}="",0,IF(P${mRow}="L",IF(C${mRow}=1,ROUND(${s2CellRef}-${s1CellRef},2),0),IF(M${mRow}="",ROUND(-H${mRow}*I${mRow},2),IF(ISNUMBER(N${mRow})*ISNUMBER(O${mRow})=0,IF(H${mRow}>0,IFERROR(ROUND(VALUE(M${mRow})-H${mRow}*I${mRow},2),0),0),IF(ABS(O${mRow}-I${mRow})<=0.001,ROUND((N${mRow}-H${mRow})*I${mRow},2),ROUND(N${mRow}*O${mRow}-H${mRow}*I${mRow},2))))))`;
        const counterExpr =
          mRow === 2
            ? `IF(ABS(Q2)>0.001,1,0)`
            : `R${mRow - 1}+IF(ABS(Q${mRow})>0.001,1,0)`;
        const rankExpr = `IF(ABS(Q${mRow})>0.001,R${mRow},0)`;

        wsCodeMap.addRow([
          dispDate,
          col,
          slot.termIndex,
          slot.itemCode,
          slot.itemName,
          slot.unitCode,
          slot.unitName,
          slot.qty,
          slot.unitPrice,
          slot.payType,
          slot.candidateWarning,
          { formula: formulaTextExpr },
          { formula: tokenExpr },
          { formula: manQtyExpr },
          { formula: manPriceExpr },
          { formula: cellModeExpr },
          { formula: termDiffExpr },
          { formula: counterExpr },
          { formula: rankExpr },
        ]);
      }
    }
  }
  const codeMapRowCount = Math.max(0, codeMapCursor - 2);
  const hasCodeMapData = codeMapRowCount > 0;
  const codeMapEndRow = Math.max(2, codeMapCursor - 1);

  // =========================================================================
  // Sheet 3: الشيت التالت - التسوية (صفوف مضغوطة تبدأ من الصف 2 وتترص تحت بعضها مباشرة)
  // =========================================================================
  const s3Headers = [
    'التاريخ',
    'اللعبة',
    'الفرق',
    'كود الصنف',
    'اسم الصنف',
    'كود الوحدة',
    'الوحده',
    'الكمية',
    'السعر',
    'الاجمالي',
    'ملاحظات',
    'نوع التحصيل',
  ];
  const wsSettlement = wb.addWorksheet(
    sheetNames.settlement || 'الشيت التالت - التسوية',
    {
      views: [{ rightToLeft: true, state: 'frozen', ySplit: 1 }],
      properties: { tabColor: { argb: excelTheme.tabColor } },
    }
  );
  const s3HeaderRow = wsSettlement.addRow(s3Headers);
  applyHeaderRowStyle(s3HeaderRow, excelTheme.headerFill, 32);

  // إذا وُجدت صفوف تسوية محسوبة (مثل الفروق متعددة الفئات السعرية)، تُعرض متراصة من الصف 2 مع المعادلات الحية؛ وإلا تُستخدم صفوف مراقبة الفروق الحية
  let s3LastDataRow = 1;
  if (settlementRows.length > 0) {
    settlementRows.forEach((sr, idx) => {
      const excelRowNum = 2 + idx;
      const isEgpRow = sr.unitCode === 'EGP' || sr.itemCode === 'EGP';
      const qtyFormula = `IF($C${excelRowNum}="","",IF($I${excelRowNum}<=0,0,TRUNC($C${excelRowNum}/$I${excelRowNum})))`;
      const totalFormula = `IF($C${excelRowNum}="","",$H${excelRowNum}*$I${excelRowNum})`;
      const notesFormula = `IF($C${excelRowNum}="","",IF($I${excelRowNum}<=0,"يرجى تحديد السعر",IF(MOD(ABS($C${excelRowNum}),$I${excelRowNum})=0,"مقفل بالكامل","متبقي "&ROUND(MOD(ABS($C${excelRowNum}),$I${excelRowNum}),2)&" جنيه")))`;
      const priceCellVal =
        hasCatalogData && !isEgpRow
          ? {
              formula: `IFERROR(INDEX('${catalogSheetName}'!$E$2:$E$${catEndRow},MATCH($E${excelRowNum},'${catalogSheetName}'!$A$2:$A$${catEndRow},0)),${sr.unitPrice})`,
              result: sr.unitPrice,
            }
          : sr.unitPrice;
      const codeCellVal =
        hasCatalogData && !isEgpRow
          ? {
              formula: `IFERROR(INDEX('${catalogSheetName}'!$B$2:$B$${catEndRow},MATCH($E${excelRowNum},'${catalogSheetName}'!$A$2:$A$${catEndRow},0)),"${escFormulaStr(sr.itemCode)}")`,
              result: sr.itemCode,
            }
          : sr.itemCode;

      const formattedAmbigNote =
        sr.isAmbiguous && sr.ambiguousCandidates && sr.ambiguousCandidates.length > 0 && !(sr.suggestionNote || '').includes('مراجعة مطلوبة')
          ? `مراجعة مطلوبة — محتمل: ${sr.ambiguousCandidates
              .map((c) => (c.itemCode ? `${c.itemName} (كود ${c.itemCode})` : c.itemName))
              .join(' أو ')}`
          : sr.suggestionNote;
      const notesCellVal = sr.isAmbiguous && formattedAmbigNote
        ? formattedAmbigNote
        : { formula: notesFormula, result: sr.suggestionNote || '' };

      const row = wsSettlement.addRow([
        formatDateDisplay(sr.date),
        sr.rideColumn || '',
        sr.difference,
        codeCellVal,
        sr.itemName,
        sr.unitCode || '1',
        sr.unitName || 'تذكرة',
        { formula: qtyFormula, result: sr.quantity },
        priceCellVal,
        { formula: totalFormula, result: sr.total },
        notesCellVal,
        sr.payType || 'كاش',
      ]);
      row.height = 22;

      if (hasCatalogData && sr.rideColumn) {
        row.getCell(5).dataValidation = {
          type: 'list',
          allowBlank: true,
          formulae: [
            `OFFSET('${catalogSheetName}'!$A$2,MATCH(B${excelRowNum},'${catalogSheetName}'!$F$2:$F$${catEndRow},0)-1,0,COUNTIF('${catalogSheetName}'!$F$2:$F$${catEndRow},B${excelRowNum}),1)`,
          ],
        };
      }
      row.getCell(12).dataValidation = {
        type: 'list',
        allowBlank: true,
        formulae: ['"كاش,فيزا,C/L,ديبوزيت,كوبون"'],
      };

      row.eachCell((cell, colNumber) => {
        cell.font = {
          name: 'Times New Roman',
          size: 11,
          bold: colNumber === 3 || colNumber === 10,
        };
        if (colNumber === 3) {
          cell.numFmt = '#,##0.00;-#,##0.00;""';
          cell.alignment = { horizontal: 'right', vertical: 'middle' };
        } else if (colNumber >= 8 && colNumber <= 10) {
          cell.numFmt = '#,##0.00';
          cell.alignment = { horizontal: 'right', vertical: 'middle' };
        } else {
          cell.alignment = { horizontal: 'center', vertical: 'middle' };
        }
        cell.border = THIN_BLACK_BORDER;
      });
    });
    s3LastDataRow = 1 + settlementRows.length;
  } else {
    // توليد صفوف تسوية مضغوطة تبدأ من الصف 2 (Row 2, 3, 4...) وتسحب كل بند فرق غير صفري من خريطة_الأكواد بالترتيب مباشرة
    const compactRowCount = codeMapRowCount > 0 ? Math.min(150, codeMapRowCount) : 0;
    const mapDateRange = `'${codeMapSheetName}'!$A$2:$A$${codeMapEndRow}`;
    const mapRideRange = `'${codeMapSheetName}'!$B$2:$B$${codeMapEndRow}`;
    const mapCodeRange = `'${codeMapSheetName}'!$D$2:$D$${codeMapEndRow}`;
    const mapNameRange = `'${codeMapSheetName}'!$E$2:$E$${codeMapEndRow}`;
    const mapUnitCodeRange = `'${codeMapSheetName}'!$F$2:$F$${codeMapEndRow}`;
    const mapUnitNameRange = `'${codeMapSheetName}'!$G$2:$G$${codeMapEndRow}`;
    const mapPriceRange = `'${codeMapSheetName}'!$I$2:$I$${codeMapEndRow}`;
    const mapPayRange = `'${codeMapSheetName}'!$J$2:$J$${codeMapEndRow}`;
    const mapCandNoteRange = `'${codeMapSheetName}'!$K$2:$K$${codeMapEndRow}`;
    const mapManPriceRange = `'${codeMapSheetName}'!$O$2:$O$${codeMapEndRow}`;
    const mapModeRange = `'${codeMapSheetName}'!$P$2:$P$${codeMapEndRow}`;
    const mapDiffRange = `'${codeMapSheetName}'!$Q$2:$Q$${codeMapEndRow}`;
    const mapRankRange = `'${codeMapSheetName}'!$S$2:$S$${codeMapEndRow}`;

    const catRideRange = `'${catalogSheetName}'!$F$2:$F$${catEndRow}`;
    const catPriceRange = `'${catalogSheetName}'!$E$2:$E$${catEndRow}`;
    const catNameRange = `'${catalogSheetName}'!$A$2:$A$${catEndRow}`;

    for (let i = 0; i < compactRowCount; i++) {
      const excelRowNum = 2 + i;
      const rankMatchExpr = `MATCH(ROW()-1,${mapRankRange},0)`;

      const dateFormula = `IFERROR(INDEX(${mapDateRange},${rankMatchExpr}),"")`;
      const rideFormula = `IFERROR(INDEX(${mapRideRange},${rankMatchExpr}),"")`;
      const varianceFormula = `IFERROR(INDEX(${mapDiffRange},${rankMatchExpr}),"")`;

      const directMapName = `INDEX(${mapNameRange},${rankMatchExpr})`;
      const directMapCode = `INDEX(${mapCodeRange},${rankMatchExpr})`;
      const directMapUnitCode = `INDEX(${mapUnitCodeRange},${rankMatchExpr})`;
      const directMapUnitName = `INDEX(${mapUnitNameRange},${rankMatchExpr})`;
      const directMapPrice = `INDEX(${mapPriceRange},${rankMatchExpr})`;
      const directMapManPrice = `INDEX(${mapManPriceRange},${rankMatchExpr})`;
      const directMapPay = `INDEX(${mapPayRange},${rankMatchExpr})`;
      const directMapMode = `INDEX(${mapModeRange},${rankMatchExpr})`;

      // عند تعديل بند المعادلة نفسه (وضع "F" وبند معروف بنفس السعر)، يُسحب اسم الصنف المباشر للبند؛ وعند الإدخال الإجمالي الخام ("L") أو إضافة بند جديد بسعر مختلف، يُطابق بالسعر
      const targetPriceExpr = `IF(ISNUMBER(${directMapManPrice}),${directMapManPrice},ABS($C${excelRowNum}))`;
      const exactCatPriceExpr = `LOOKUP(2,1/((${catRideRange}=$B${excelRowNum})*(${catPriceRange}=${targetPriceExpr})),${catNameRange})`;
      const divCatPriceExpr = `LOOKUP(2,1/((${catRideRange}=$B${excelRowNum})*(${catPriceRange}>0)*(${catPriceRange}<=ABS($C${excelRowNum}))*(MOD(ABS($C${excelRowNum}),${catPriceRange})=0)),${catNameRange})`;
      const fallbackCatRideExpr = `INDEX(${catNameRange},MATCH($B${excelRowNum},${catRideRange},0))`;
      const catalogNameFallback = hasCatalogData
        ? `IFERROR(${exactCatPriceExpr},IFERROR(${divCatPriceExpr},IFERROR(${fallbackCatRideExpr},"")))`
        : `""`;

      const mapExactPriceNameExpr = `LOOKUP(2,1/((${mapDateRange}=$A${excelRowNum})*(${mapRideRange}=$B${excelRowNum})*(${mapPriceRange}>0)*(${mapPriceRange}=${targetPriceExpr})),${mapNameRange})`;
      const mapDivisibleNameExpr = `LOOKUP(2,1/((${mapDateRange}=$A${excelRowNum})*(${mapRideRange}=$B${excelRowNum})*(${mapPriceRange}>0)*(${mapPriceRange}<=ABS($C${excelRowNum}))*(MOD(ABS($C${excelRowNum}),${mapPriceRange})=0)),${mapNameRange})`;
      const smartFallbackNameExpr = `IFERROR(${mapExactPriceNameExpr},IFERROR(${mapDivisibleNameExpr},${catalogNameFallback}))`;

      const useDirectTermCond = `(${directMapMode}="F")*(${directMapName}<>"")*IF(ISNUMBER(${directMapManPrice}),ABS(${directMapManPrice}-${directMapPrice})<=0.001,1)`;
      const itemNameFormula = hasCodeMapData
        ? `IF($C${excelRowNum}="","",IF(${useDirectTermCond}>0,${directMapName},${smartFallbackNameExpr}))`
        : `IF($C${excelRowNum}="","",${catalogNameFallback})`;

      const isSameAsDirectName = `($E${excelRowNum}=${directMapName})*(${directMapName}<>"")`;

      const catCodeLookup = hasCatalogData
        ? `IFERROR(INDEX('${catalogSheetName}'!$B$2:$B$${catEndRow},MATCH($E${excelRowNum},${catNameRange},0)),"")`
        : `""`;
      const itemCodeFormula = hasCodeMapData
        ? `IF($C${excelRowNum}="","",IF(${isSameAsDirectName}>0,${directMapCode},IFERROR(INDEX(${mapCodeRange},MATCH($E${excelRowNum},${mapNameRange},0)),${catCodeLookup})))`
        : `IF($C${excelRowNum}="","",${catCodeLookup})`;

      const catUnitCodeLookup = hasCatalogData
        ? `IFERROR(INDEX('${catalogSheetName}'!$C$2:$C$${catEndRow},MATCH($E${excelRowNum},${catNameRange},0)),"1")`
        : `"1"`;
      const unitCodeFormula = hasCodeMapData
        ? `IF($C${excelRowNum}="","",IF(${isSameAsDirectName}>0,${directMapUnitCode},IFERROR(INDEX(${mapUnitCodeRange},MATCH($E${excelRowNum},${mapNameRange},0)),${catUnitCodeLookup})))`
        : `IF($C${excelRowNum}="","",${catUnitCodeLookup})`;

      const catUnitNameLookup = hasCatalogData
        ? `IFERROR(INDEX('${catalogSheetName}'!$D$2:$D$${catEndRow},MATCH($E${excelRowNum},${catNameRange},0)),"تذكرة")`
        : `"تذكرة"`;
      const unitNameFormula = hasCodeMapData
        ? `IF($C${excelRowNum}="","",IF(${isSameAsDirectName}>0,${directMapUnitName},IFERROR(INDEX(${mapUnitNameRange},MATCH($E${excelRowNum},${mapNameRange},0)),${catUnitNameLookup})))`
        : `IF($C${excelRowNum}="","",${catUnitNameLookup})`;

      const catPriceLookup = hasCatalogData
        ? `IFERROR(INDEX(${catPriceRange},MATCH($E${excelRowNum},${catNameRange},0)),0)`
        : `0`;
      const unitPriceFormula = hasCodeMapData
        ? `IF($C${excelRowNum}="","",IF(${isSameAsDirectName}>0,${directMapPrice},IFERROR(INDEX(${mapPriceRange},MATCH($E${excelRowNum},${mapNameRange},0)),IF(${catPriceLookup}>0,${catPriceLookup},IF(ISNUMBER(${directMapManPrice}),${directMapManPrice},0)))))`
        : `IF($C${excelRowNum}="","",${catPriceLookup})`;

      const qtyFormula = `IF($C${excelRowNum}="","",IF($I${excelRowNum}<=0,0,TRUNC($C${excelRowNum}/$I${excelRowNum})))`;
      const totalFormula = `IF($C${excelRowNum}="","",$H${excelRowNum}*$I${excelRowNum})`;
      const baseNotesExpr = `IF($I${excelRowNum}<=0,"يرجى تحديد السعر",IF(MOD(ABS($C${excelRowNum}),$I${excelRowNum})=0,"مقفل بالكامل","متبقي "&ROUND(MOD(ABS($C${excelRowNum}),$I${excelRowNum}),2)&" جنيه"))`;
      const liveAmbigCandExpr = `IFERROR(LOOKUP(2,1/((${mapDateRange}=$A${excelRowNum})*(${mapRideRange}=$B${excelRowNum})*(${mapPriceRange}=$I${excelRowNum})),${mapCandNoteRange}),"مراجعة مطلوبة — عدة أصناف بنفس السعر")`;
      const notesFormula = hasCodeMapData
        ? `IF($C${excelRowNum}="","",IF(COUNTIFS(${mapDateRange},$A${excelRowNum},${mapRideRange},$B${excelRowNum},${mapPriceRange},$I${excelRowNum})>1,${liveAmbigCandExpr},${baseNotesExpr}))`
        : `IF($C${excelRowNum}="","",${baseNotesExpr})`;
      const catPayLookup = hasCatalogData
        ? `IFERROR(INDEX('${catalogSheetName}'!$G$2:$G$${catEndRow},MATCH($E${excelRowNum},${catNameRange},0)),"كاش")`
        : `"كاش"`;
      const payTypeFormula = hasCodeMapData
        ? `IF($C${excelRowNum}="","",IF(${isSameAsDirectName}>0,${directMapPay},IFERROR(INDEX(${mapPayRange},MATCH($E${excelRowNum},${mapNameRange},0)),${catPayLookup})))`
        : `IF($C${excelRowNum}="","",${catPayLookup})`;

      const row = wsSettlement.addRow([
        { formula: dateFormula },
        { formula: rideFormula },
        { formula: varianceFormula },
        { formula: itemCodeFormula },
        { formula: itemNameFormula },
        { formula: unitCodeFormula },
        { formula: unitNameFormula },
        { formula: qtyFormula },
        { formula: unitPriceFormula },
        { formula: totalFormula },
        { formula: notesFormula },
        { formula: payTypeFormula },
      ]);
      row.height = 22;

      if (hasCatalogData) {
        row.getCell(5).dataValidation = {
          type: 'list',
          allowBlank: true,
          formulae: [
            `OFFSET('${catalogSheetName}'!$A$2,MATCH(B${excelRowNum},'${catalogSheetName}'!$F$2:$F$${catEndRow},0)-1,0,COUNTIF('${catalogSheetName}'!$F$2:$F$${catEndRow},B${excelRowNum}),1)`,
          ],
        };
      }
      row.getCell(12).dataValidation = {
        type: 'list',
        allowBlank: true,
        formulae: ['"كاش,فيزا,C/L,ديبوزيت,كوبون"'],
      };

      row.eachCell((cell, colNumber) => {
        cell.font = {
          name: 'Times New Roman',
          size: 11,
          bold: colNumber === 3 || colNumber === 10,
        };
        if (colNumber === 3) {
          cell.numFmt = '#,##0.00;-#,##0.00;""';
          cell.alignment = { horizontal: 'right', vertical: 'middle' };
        } else if (colNumber >= 8 && colNumber <= 10) {
          cell.numFmt = '#,##0.00';
          cell.alignment = { horizontal: 'right', vertical: 'middle' };
        } else {
          cell.alignment = { horizontal: 'center', vertical: 'middle' };
        }
        cell.border = THIN_BLACK_BORDER;
      });
    }
    s3LastDataRow = 1 + compactRowCount;
  }
  if (s3LastDataRow >= 2) {
    wsSettlement.autoFilter = {
      from: { row: 1, column: 1 },
      to: { row: s3LastDataRow, column: s3Headers.length },
    };

    // تلوين الصف بالكامل بالأحمر الفاتح (#FDE8E8) ونص أحمر داكن (#9B1C1C) عند وجود "مراجعة مطلوبة"
    wsSettlement.addConditionalFormatting({
      ref: `A2:L${s3LastDataRow}`,
      rules: [
        {
          type: 'expression',
          formulae: ['ISNUMBER(SEARCH("مراجعة مطلوبة",$K2))'],
          priority: 1,
          style: {
            fill: {
              type: 'pattern',
              pattern: 'solid',
              bgColor: { argb: 'FFFDE8E8' },
            },
            font: { bold: true, color: { argb: 'FF9B1C1C' } },
          },
        },
      ],
    });

    wsSettlement.addConditionalFormatting({
      ref: `K2:K${s3LastDataRow}`,
      rules: [
        {
          type: 'containsText',
          operator: 'containsText',
          text: 'متبقي',
          priority: 2,
          style: {
            fill: { type: 'pattern', pattern: 'solid', bgColor: { argb: 'FFFEE2E2' } },
            font: { bold: true, color: { argb: 'FF991B1B' } },
          },
        },
      ],
    });

    const footerRow = wsSettlement.addRow([
      'TOTAL',
      '',
      { formula: `SUBTOTAL(9,C2:C${s3LastDataRow})` },
      '',
      '',
      '',
      '',
      { formula: `SUBTOTAL(9,H2:H${s3LastDataRow})` },
      '',
      { formula: `SUBTOTAL(9,J2:J${s3LastDataRow})` },
      '',
      '',
    ]);
    footerRow.height = 30;
    footerRow.eachCell((cell, colNumber) => {
      cell.font = {
        name: 'Times New Roman',
        size: 12,
        bold: true,
        color: { argb: excelTheme.footerFont },
      };
      cell.fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: excelTheme.footerFill },
      };
      cell.border = DOUBLE_BOTTOM_BLACK_BORDER;
      if (colNumber === 3 || colNumber === 8 || colNumber === 10) {
        cell.numFmt = '#,##0.00';
        cell.alignment = { horizontal: 'right', vertical: 'middle' };
      } else {
        cell.alignment = { horizontal: 'center', vertical: 'middle' };
      }
    });

    // ملخص التسويات حسب نوع التحصيل (SUMIF)
    wsSettlement.addRow([]);
    const sumHeader = wsSettlement.addRow(['ملخص قنوات التحصيل', 'إجمالي الفرق', 'إجمالي التسوية']);
    sumHeader.height = 24;
    sumHeader.eachCell((cell) => {
      cell.font = { name: 'Times New Roman', size: 11, bold: true, color: { argb: 'FF0F172A' } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: excelTheme.headerFill } };
      cell.alignment = { horizontal: 'center', vertical: 'middle' };
      cell.border = THIN_BLACK_BORDER;
    });
    const channels = ['كاش', 'فيزا', 'C/L', 'ديبوزيت', 'كوبون'];
    for (const ch of channels) {
      const chRow = wsSettlement.addRow([
        ch,
        { formula: `SUMIF($L$2:$L$${s3LastDataRow},"${ch}",$C$2:$C$${s3LastDataRow})` },
        { formula: `SUMIF($L$2:$L$${s3LastDataRow},"${ch}",$J$2:$J$${s3LastDataRow})` },
      ]);
      chRow.height = 22;
      chRow.eachCell((cell, colNumber) => {
        cell.font = { name: 'Times New Roman', size: 11, bold: colNumber === 1 };
        if (colNumber >= 2) {
          cell.numFmt = '#,##0.00';
          cell.alignment = { horizontal: 'right', vertical: 'middle' };
        } else {
          cell.alignment = { horizontal: 'center', vertical: 'middle' };
        }
        cell.border = THIN_BLACK_BORDER;
      });
    }
  }

  wsSettlement.columns = [
    { width: 14 },
    { width: 16 },
    { width: 15 },
    { width: 14 },
    { width: 32 },
    { width: 13 },
    { width: 13 },
    { width: 14 },
    { width: 14 },
    { width: 16 },
    { width: 34 },
    { width: 15 },
  ];

  return wb.xlsx.writeBuffer();
}
