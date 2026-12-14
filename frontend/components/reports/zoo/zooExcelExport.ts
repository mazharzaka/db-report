import ExcelJS from 'exceljs';
import { saveAs } from 'file-saver';
import type { ZooCalcMode, ZooReportResponse } from '@/types/zoo';

function trunc2(val: number): number {
  const n = Number(val) || 0;
  return Math.trunc(n * 100) / 100;
}

export async function exportZooPromotionToExcel(
  data: ZooReportResponse,
  calcMode: ZooCalcMode = 'gross'
) {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'Dream Park — Dream Zoo Reporting';
  workbook.created = new Date();

  const sheet = workbook.addWorksheet('Dream Zoo', {
    views: [{ rightToLeft: true, showGridLines: true }],
    pageSetup: {
      paperSize: 9,
      orientation: 'landscape',
      fitToPage: true,
      fitToWidth: 1,
      fitToHeight: 0,
    },
  });

  const modeLabel =
    calcMode === 'vat' ? 'VAT 14/114' : calcMode === 'net' ? 'Net Revenue' : 'Gross Cash';

  sheet.mergeCells('A1:D1');
  const titleCell = sheet.getCell('A1');
  titleCell.value = `دريم زو (Dream Zoo) — ${modeLabel} | ${data.meta.startDate} إلى ${data.meta.endDate}`;
  titleCell.font = { name: 'Arial', size: 14, bold: true, color: { argb: 'FFFFFFFF' } };
  titleCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF5C3A21' } };
  titleCell.alignment = { horizontal: 'center', vertical: 'middle' };
  sheet.getRow(1).height = 28;

  const headers =
    calcMode === 'vat'
      ? ['التاريخ', 'ضريبة دريم بارك (VAT)', 'ضريبة زو (VAT)', 'إجمالي الضريبة (Total VAT)']
      : calcMode === 'net'
        ? ['التاريخ', 'صافي دريم بارك (Net)', 'صافي زو (Net)', 'إجمالي الصافي (Total Net)']
        : ['التاريخ', 'كاش دريم بارك (Gross)', 'كاش زو (Gross)', 'إجمالي الكاش الشامل (Total Gross)'];

  const headerRow = sheet.addRow(headers);
  headerRow.height = 24;
  headerRow.eachCell((cell) => {
    cell.font = { name: 'Arial', size: 11, bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF8B5A2B' } };
    cell.alignment = { horizontal: 'center', vertical: 'middle' };
    cell.border = {
      top: { style: 'thin', color: { argb: 'FFCBD5E1' } },
      bottom: { style: 'thin', color: { argb: 'FFCBD5E1' } },
      left: { style: 'thin', color: { argb: 'FFCBD5E1' } },
      right: { style: 'thin', color: { argb: 'FFCBD5E1' } },
    };
  });

  const numFmt = '#,##0.00';
  const rows = Array.isArray(data?.table1?.rows) ? data.table1.rows : [];

  const pick = (r: {
    cashDreamPark?: number;
    cashZoo?: number;
    grossRevenue?: number;
    vatDreamPark?: number;
    vatZoo?: number;
    vatTotal?: number;
    netDreamPark?: number;
    netZoo?: number;
    netTotal?: number;
  }) => {
    if (calcMode === 'vat') {
      return [trunc2(r.vatDreamPark ?? 0), trunc2(r.vatZoo ?? 0), trunc2(r.vatTotal ?? 0)];
    }
    if (calcMode === 'net') {
      return [trunc2(r.netDreamPark ?? 0), trunc2(r.netZoo ?? 0), trunc2(r.netTotal ?? 0)];
    }
    return [trunc2(r.cashDreamPark ?? 0), trunc2(r.cashZoo ?? 0), trunc2(r.grossRevenue ?? 0)];
  };

  for (const r of rows) {
    const row = sheet.addRow([r.date, ...pick(r)]);
    row.eachCell((cell, colNumber) => {
      cell.font = { name: 'Arial', size: 10 };
      if (colNumber >= 2) {
        cell.numFmt = numFmt;
        cell.alignment = { horizontal: 'left', vertical: 'middle' };
      } else {
        cell.alignment = { horizontal: 'center', vertical: 'middle' };
      }
    });
  }

  const t = data?.table1?.totals;
  if (t) {
    const totalRow = sheet.addRow(['TOTAL', ...pick(t)]);
    totalRow.height = 22;
    totalRow.eachCell((cell, colNumber) => {
      cell.font = { name: 'Arial', size: 10, bold: true, color: { argb: 'FFFFFFFF' } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF5C3A21' } };
      if (colNumber >= 2) {
        cell.numFmt = numFmt;
        cell.alignment = { horizontal: 'left', vertical: 'middle' };
      } else {
        cell.alignment = { horizontal: 'center', vertical: 'middle' };
      }
    });
  }

  sheet.columns = [
    { width: 15 },
    { width: 22 },
    { width: 20 },
    { width: 24 },
  ];

  const buffer = await workbook.xlsx.writeBuffer();
  const blob = new Blob([buffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  saveAs(blob, `Dream_Zoo_${calcMode}_${data.meta.startDate}_to_${data.meta.endDate}.xlsx`);
}
