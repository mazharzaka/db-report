'use client';

import React, { useMemo, useState } from 'react';
import ExcelJS from 'exceljs';
import { saveAs } from 'file-saver';
import { ArrowUpDown, FileSpreadsheet, Table2 } from 'lucide-react';
import type { SharingBlock1Data } from '@/types/sharing';

interface SharingBlock1TableProps {
  block1?: SharingBlock1Data;
  startDate: string;
  endDate: string;
  loading?: boolean;
}

const round2 = (n: number) => {
  const x = Number(n) || 0;
  return Math.round((x + Number.EPSILON) * 100) / 100;
};

const NUM_FMT = new Intl.NumberFormat('en-US', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

function fmtCleanMoney(n: number): string {
  const val = Number(n) || 0;
  return NUM_FMT.format(val);
}

export function SharingBlock1Table({
  block1,
  startDate,
  endDate,
  loading = false,
}: SharingBlock1TableProps) {
  const [sortOrder, setSortOrder] = useState<'asc' | 'desc'>('asc');
  const [exporting, setExporting] = useState(false);

  const columns = useMemo(
    () => (block1?.columns || []).filter((c) => c.key !== 'i_dream'),
    [block1?.columns]
  );

  const dailyRows = useMemo(() => {
    const rows = [...(block1?.dailyRows || [])];
    rows.sort((a, b) =>
      sortOrder === 'asc'
        ? a.date.localeCompare(b.date)
        : b.date.localeCompare(a.date)
    );
    return rows;
  }, [block1?.dailyRows, sortOrder]);

  const computed = useMemo(() => {
    const totals: Record<string, number> = {};
    const tax: Record<string, number> = {};
    const vat: Record<string, number> = {};
    const net: Record<string, number> = {};
    const partnerShare: Record<string, number> = {};
    const countOfTicket: Record<string, number> = {};
    const companyShare: Record<string, number> = {};
    const expencesAsContract: Record<string, number> = {};

    for (const col of columns) {
      totals[col.key] = 0;
      countOfTicket[col.key] = block1?.summary?.countOfTicket?.[col.key] || 0;
    }

    const effectiveRows = dailyRows.map((r) => {
      const vals: Record<string, number> = {};
      let rowTotal = 0;
      for (const col of columns) {
        const v = round2(r.values[col.key] || 0);
        vals[col.key] = v;
        totals[col.key] = round2(totals[col.key] + v);
        rowTotal = round2(rowTotal + v);
      }
      return { date: r.date, values: vals, rowTotal };
    });

    for (const col of columns) {
      const tot = totals[col.key];
      const tVal = col.taxRate ? round2(tot * col.taxRate) : 0;
      const netVal = round2(tot - tVal);

      let pShare = 0;
      if (col.key === 'funny_slides') {
        pShare = round2(tot * 0.5 - tVal);
      } else if (col.key === 'mohmmod') {
        pShare = round2(tot * 0.4 - tVal);
      } else if (col.key === 'horrors_citadel' || col.key === 'lazer_zoon') {
        pShare = round2((tot - tVal) * 0.5);
      } else if (col.key === 'horse') {
        pShare = round2((tot - tVal) * 0.4);
      } else if (col.key === 'dream_zoo') {
        pShare = round2(tot * 0.6);
      } else {
        pShare = round2((netVal * col.partnerSharePct) / 100);
      }

      const vatVal = col.key === 'dream_zoo' ? round2((pShare * 14) / 114) : 0;
      const cShare = 0;

      tax[col.key] = tVal;
      vat[col.key] = vatVal;
      net[col.key] = netVal;
      partnerShare[col.key] = pShare;
      companyShare[col.key] = cShare;
      expencesAsContract[col.key] = round2(pShare - cShare);
    }

    const grandTotal = round2(Object.values(totals).reduce((a, b) => a + b, 0));

    return {
      effectiveRows,
      totals,
      tax,
      vat,
      net,
      partnerShare,
      countOfTicket,
      companyShare,
      expencesAsContract,
      grandTotal,
    };
  }, [block1, columns, dailyRows]);

  const handleExportBlock1Excel = async () => {
    if (!columns.length) return;
    try {
      setExporting(true);
      const wb = new ExcelJS.Workbook();
      wb.creator = 'Dream Park ERP';
      wb.created = new Date();

      // Sky / Baby Blue Palette for Excel
      const SKY_DARK = 'FF0284C7';   // sky-600
      const SKY_LIGHT = 'FFE0F2FE';  // sky-100
      const SKY_SOFT = 'FFBAE6FD';   // sky-200
      const AMBER_SOFT = 'FFFEF3C7'; // amber-100

      const ws = wb.addWorksheet('Sharing Daily Report', {
        views: [{ rightToLeft: false, state: 'frozen', ySplit: 2 }],
        properties: { tabColor: { argb: SKY_DARK } },
      });

      const headers = ['Date', ...columns.map((c) => c.label), 'Total'];
      ws.mergeCells(1, 1, 1, headers.length);
      const titleCell = ws.getCell(1, 1);
      titleCell.value = `Sharing / Accruals — (${startDate} إلى ${endDate})`;
      titleCell.font = { name: 'Times New Roman', size: 13, bold: true, color: { argb: 'FFFFFFFF' } };
      titleCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: SKY_DARK } };
      titleCell.alignment = { horizontal: 'center', vertical: 'middle' };
      ws.getRow(1).height = 30;

      const hRow = ws.addRow(headers);
      hRow.height = 28;
      hRow.eachCell((cell) => {
        cell.font = { name: 'Times New Roman', size: 11, bold: true, color: { argb: 'FF0C4A6E' } };
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: SKY_LIGHT } };
        cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
        cell.border = {
          top: { style: 'thin', color: { argb: 'FF0284C7' } },
          bottom: { style: 'thin', color: { argb: 'FF0284C7' } },
          left: { style: 'thin', color: { argb: 'FF7DD3FC' } },
          right: { style: 'thin', color: { argb: 'FF7DD3FC' } },
        };
      });

      const startDataRow = 3;
      computed.effectiveRows.forEach((r, idx) => {
        const excelRowNum = startDataRow + idx;
        const lastActLetter = ws.getColumn(1 + columns.length).letter;
        const vals: (string | number | { formula: string; result?: number })[] = [r.date];
        for (const col of columns) {
          vals.push(r.values[col.key] || 0);
        }
        vals.push({ formula: `SUM(B${excelRowNum}:${lastActLetter}${excelRowNum})`, result: r.rowTotal });
        const row = ws.addRow(vals);
        row.height = 22;
        row.eachCell((cell, colNumber) => {
          cell.font = { name: 'Times New Roman', size: 11, bold: colNumber === 1 || colNumber === headers.length };
          if (colNumber > 1) {
            cell.numFmt = '#,##0.00';
            cell.alignment = { horizontal: 'right', vertical: 'middle' };
          } else {
            cell.alignment = { horizontal: 'center', vertical: 'middle' };
          }
          cell.border = {
            top: { style: 'thin', color: { argb: 'FFCBD5E1' } },
            bottom: { style: 'thin', color: { argb: 'FFCBD5E1' } },
            left: { style: 'thin', color: { argb: 'FFCBD5E1' } },
            right: { style: 'thin', color: { argb: 'FFCBD5E1' } },
          };
        });
      });

      const endDataRow = Math.max(startDataRow, startDataRow + computed.effectiveRows.length - 1);
      const totalRowNum = endDataRow + 1;
      const taxRowNum = endDataRow + 2;
      const vatRowNum = endDataRow + 3;
      const netRowNum = endDataRow + 4;
      const partnerRowNum = endDataRow + 5;
      const ticketRowNum = endDataRow + 6;
      const companyRowNum = endDataRow + 7;

      const addSummaryFormulaRow = (
        label: string,
        buildFormula: (colIdx: number, letter: string) => { formula: string; result?: number } | number,
        fillHex?: string
      ) => {
        const vals: (string | number | { formula: string; result?: number })[] = [label];
        let rowSum = 0;
        for (let i = 0; i < columns.length; i++) {
          const letter = ws.getColumn(2 + i).letter;
          const cellVal = buildFormula(i, letter);
          rowSum += typeof cellVal === 'number' ? cellVal : cellVal.result ?? 0;
          vals.push(cellVal);
        }
        rowSum = round2(rowSum);
        const lastActLetter = ws.getColumn(1 + columns.length).letter;
        const curRowNum = ws.rowCount + 1;
        vals.push({ formula: `SUM(B${curRowNum}:${lastActLetter}${curRowNum})`, result: rowSum });
        const row = ws.addRow(vals);
        row.height = 24;
        row.eachCell((cell, colNumber) => {
          cell.font = { name: 'Times New Roman', size: 11, bold: true };
          if (fillHex) {
            cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: fillHex } };
          }
          if (colNumber > 1) {
            cell.numFmt = '#,##0.00';
            cell.alignment = { horizontal: 'right', vertical: 'middle' };
          } else {
            cell.alignment = { horizontal: 'center', vertical: 'middle' };
          }
          cell.border = {
            top: { style: 'thin', color: { argb: 'FF0284C7' } },
            bottom: { style: 'thin', color: { argb: 'FF0284C7' } },
            left: { style: 'thin', color: { argb: 'FF7DD3FC' } },
            right: { style: 'thin', color: { argb: 'FF7DD3FC' } },
          };
        });
      };

      addSummaryFormulaRow(
        'Total',
        (i, letter) => ({
          formula: `SUM(${letter}${startDataRow}:${letter}${endDataRow})`,
          result: computed.totals[columns[i].key] || 0,
        }),
        SKY_LIGHT
      );
      addSummaryFormulaRow(
        'Tax',
        (i, letter) =>
          columns[i].taxRate
            ? {
              formula: `ROUND(${letter}${totalRowNum}*${columns[i].taxRate},2)`,
              result: computed.tax[columns[i].key],
            }
            : 0
      );
      addSummaryFormulaRow(
        'Vat',
        (i, letter) =>
          columns[i].key === 'dream_zoo'
            ? {
              formula: `ROUND(${letter}${partnerRowNum}*14/114,2)`,
              result: computed.vat[columns[i].key],
            }
            : 0
      );
      addSummaryFormulaRow('Net After Tax', (i, letter) => ({
        formula: `${letter}${totalRowNum}-${letter}${taxRowNum}`,
        result: computed.net[columns[i].key],
      }));
      addSummaryFormulaRow(
        'Partner Share %60+%50+%40',
        (i, letter) => {
          const key = columns[i].key;
          let formula = `ROUND((${letter}${totalRowNum}-${letter}${taxRowNum})*${columns[i].partnerSharePct}/100,2)`;
          if (key === 'funny_slides') {
            formula = `ROUND(${letter}${totalRowNum}*0.5-${letter}${taxRowNum},2)`;
          } else if (key === 'mohmmod') {
            formula = `ROUND(${letter}${totalRowNum}*0.4-${letter}${taxRowNum},2)`;
          } else if (key === 'horrors_citadel' || key === 'lazer_zoon') {
            formula = `ROUND((${letter}${totalRowNum}-${letter}${taxRowNum})*0.5,2)`;
          } else if (key === 'horse') {
            formula = `ROUND((${letter}${totalRowNum}-${letter}${taxRowNum})*0.4,2)`;
          } else if (key === 'dream_zoo') {
            formula = `ROUND(${letter}${totalRowNum}*0.6,2)`;
          }
          return {
            formula,
            result: computed.partnerShare[key],
          };
        },
        AMBER_SOFT
      );
      addSummaryFormulaRow('Count Of Ticket', (i) => computed.countOfTicket[columns[i].key] || 0);
      addSummaryFormulaRow('Company Share', (i) => computed.companyShare[columns[i].key] || 0);
      addSummaryFormulaRow(
        'Expences As Contract',
        (i, letter) => ({
          formula: `${letter}${partnerRowNum}-${letter}${companyRowNum}`,
          result: computed.expencesAsContract[columns[i].key],
        }),
        SKY_SOFT
      );
      void vatRowNum;
      void netRowNum;
      void ticketRowNum;

      ws.columns = headers.map((_, i) => ({ width: i === 0 ? 15 : 18 }));

      const buffer = await wb.xlsx.writeBuffer();
      saveAs(
        new Blob([buffer], {
          type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        }),
        `Sharing_Report_${startDate}_to_${endDate}.xlsx`
      );
    } finally {
      setExporting(false);
    }
  };

  if (!block1 && !loading) return null;

  return (
    <div className="space-y-4 rounded-xl border border-sky-200/80 border-t-2 border-t-sky-500 bg-white p-5 shadow-sm ring-1 ring-sky-500/10 backdrop-blur-md dark:border-sky-900/50 dark:border-t-sky-400 dark:bg-zinc-900/75 dark:ring-sky-400/10">
      {/* Matrix Header & Controls Toolbar */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-lg font-extrabold text-slate-900 dark:text-white sm:text-xl">
            التفصيل اليومي لإيرادات الشيرنج
          </h2>
          <p className="mt-0.5 text-xs font-medium text-slate-500 dark:text-zinc-400 sm:text-sm">
            من فترة{' '}
            <span className="font-mono font-bold text-sky-700 dark:text-sky-300" dir="ltr">
              {startDate}
            </span>{' '}
            إلى{' '}
            <span className="font-mono font-bold text-sky-700 dark:text-sky-300" dir="ltr">
              {endDate}
            </span>{' '}
            • {columns.length} أنشطة مشتركة (جميع القيم بالجنيه المصري)
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 print:hidden">
          <button
            type="button"
            onClick={() => setSortOrder((s) => (s === 'asc' ? 'desc' : 'asc'))}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-200/90 bg-white px-3 text-xs font-bold text-slate-700 shadow-2xs transition hover:border-sky-300 hover:bg-sky-50/50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:border-sky-500/50 dark:hover:bg-sky-950/30"
          >
            <ArrowUpDown className="h-3.5 w-3.5 text-sky-600 dark:text-sky-400" />
            <span>{sortOrder === 'asc' ? 'الأقدم أولاً' : 'الأحدث أولاً'}</span>
          </button>

          <button
            type="button"
            onClick={handleExportBlock1Excel}
            disabled={loading || exporting || columns.length === 0}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-sky-600 px-4 text-xs font-bold text-white shadow-sm shadow-sky-500/20 transition hover:bg-sky-700 active:scale-95 disabled:opacity-50 dark:bg-sky-500 dark:hover:bg-sky-400 dark:text-slate-950"
          >
            <FileSpreadsheet className="h-4 w-4" />
            <span>{exporting ? 'جاري التصدير...' : 'تصدير Excel'}</span>
          </button>
        </div>
      </div>

      {/* Table Area */}
      {loading ? (
        <div className="space-y-2 rounded-lg border border-sky-200/70 p-4 dark:border-zinc-800">
          {Array.from({ length: 6 }).map((_, i) => (
            <div
              key={i}
              className="h-10 w-full animate-pulse rounded-md bg-slate-100 dark:bg-zinc-800/70"
            />
          ))}
        </div>
      ) : (
        <div className="relative max-h-[720px] overflow-x-auto rounded-lg border border-sky-200/90 shadow-2xs dark:border-zinc-800">
          <table className="w-full border-collapse text-right text-sm" dir="rtl">
            <thead className="sticky top-0 z-10 border-b border-sky-200 bg-sky-50 text-sky-950 dark:border-sky-900/60 dark:bg-sky-950/60 dark:text-sky-100">
              <tr>
                <th className="whitespace-nowrap border-l border-sky-200/70 px-4 py-3.5 text-center text-sm font-extrabold dark:border-sky-900/50">
                  التاريخ (Date)
                </th>
                {columns.map((col) => (
                  <th
                    key={col.key}
                    className="whitespace-nowrap border-l border-sky-200/70 px-4 py-3.5 text-center text-sm font-extrabold dark:border-sky-900/50"
                  >
                    <div>{col.label}</div>
                    <div className="mt-0.5 text-xs font-semibold text-sky-700/80 dark:text-sky-300/80">
                      شريك {col.partnerSharePct}%
                    </div>
                  </th>
                ))}
                <th className="whitespace-nowrap bg-sky-100/90 px-4 py-3.5 text-center text-sm font-black text-sky-950 dark:bg-sky-900/60 dark:text-white">
                  الإجمالي
                </th>
              </tr>
            </thead>

            <tbody className="divide-y divide-slate-200 font-mono text-sm font-semibold tabular-nums tracking-tight dark:divide-zinc-800/90">
              {computed.effectiveRows.length === 0 ? (
                <tr>
                  <td
                    colSpan={columns.length + 2}
                    className="py-12 text-center font-sans text-sm font-medium text-slate-500 dark:text-zinc-400"
                  >
                    <div className="flex items-center justify-center gap-2">
                      <Table2 className="h-4 w-4" />
                      <span>لا توجد بيانات متاحة للفترة المحددة</span>
                    </div>
                  </td>
                </tr>
              ) : (
                computed.effectiveRows.map((r) => (
                  <tr
                    key={r.date}
                    className="transition-colors hover:bg-sky-50/60 dark:hover:bg-sky-950/25"
                  >
                    <td
                      className="whitespace-nowrap border-l border-slate-200/70 px-4 py-3 text-center font-bold text-slate-800 dark:border-zinc-800 dark:text-zinc-100"
                      dir="ltr"
                    >
                      {r.date}
                    </td>
                    {columns.map((col) => {
                      const val = r.values[col.key] || 0;
                      const isZero = val === 0;
                      return (
                        <td
                          key={col.key}
                          className={`whitespace-nowrap border-l border-slate-200/70 px-4 py-3 text-center dark:border-zinc-800 ${isZero
                            ? 'text-slate-300 dark:text-zinc-600 font-normal'
                            : 'text-slate-800 dark:text-zinc-100'
                            }`}
                          dir="ltr"
                        >
                          {isZero ? '0.00' : fmtCleanMoney(val)}
                        </td>
                      );
                    })}
                    <td
                      className="whitespace-nowrap bg-sky-50/70 px-4 py-3 text-center text-[15px] font-black text-sky-900 dark:bg-sky-950/35 dark:text-sky-200"
                      dir="ltr"
                    >
                      {fmtCleanMoney(r.rowTotal)}
                    </td>
                  </tr>
                ))
              )}
            </tbody>

            {columns.length > 0 && (
              <tfoot className="divide-y divide-slate-200 border-t-2 border-sky-400 bg-slate-50/95 font-mono text-sm font-bold tabular-nums dark:divide-zinc-800 dark:border-sky-500/60 dark:bg-zinc-900/95">
                <tr className="bg-sky-100/80 text-sky-950 dark:bg-sky-950/60 dark:text-white">
                  <td className="whitespace-nowrap border-l border-sky-200/80 px-4 py-3 text-center font-sans font-extrabold dark:border-sky-900/50">
                    Total
                  </td>
                  {columns.map((col) => (
                    <td
                      key={col.key}
                      className="whitespace-nowrap border-l border-sky-200/80 px-4 py-3 text-center dark:border-sky-900/50"
                      dir="ltr"
                    >
                      {fmtCleanMoney(computed.totals[col.key] || 0)}
                    </td>
                  ))}
                  <td
                    className="whitespace-nowrap bg-sky-200/70 px-4 py-3 text-center text-base font-black text-sky-950 dark:bg-sky-900/70 dark:text-white"
                    dir="ltr"
                  >
                    {fmtCleanMoney(computed.grandTotal)}
                  </td>
                </tr>

                <tr>
                  <td className="whitespace-nowrap border-l border-slate-200 px-4 py-2.5 text-center font-sans dark:border-zinc-800">
                    Tax
                  </td>
                  {columns.map((col) => (
                    <td
                      key={col.key}
                      className="whitespace-nowrap border-l border-slate-200 px-4 py-2.5 text-center dark:border-zinc-800"
                      dir="ltr"
                    >
                      {fmtCleanMoney(computed.tax[col.key] || 0)}
                    </td>
                  ))}
                  <td className="whitespace-nowrap bg-sky-50/60 px-4 py-2.5 text-center dark:bg-sky-950/30" dir="ltr">
                    {fmtCleanMoney(Object.values(computed.tax).reduce((a, b) => a + b, 0))}
                  </td>
                </tr>

                <tr>
                  <td className="whitespace-nowrap border-l border-slate-200 px-4 py-2.5 text-center font-sans dark:border-zinc-800">
                    Vat
                  </td>
                  {columns.map((col) => (
                    <td
                      key={col.key}
                      className="whitespace-nowrap border-l border-slate-200 px-4 py-2.5 text-center dark:border-zinc-800"
                      dir="ltr"
                    >
                      {fmtCleanMoney(computed.vat[col.key] || 0)}
                    </td>
                  ))}
                  <td className="whitespace-nowrap bg-sky-50/60 px-4 py-2.5 text-center dark:bg-sky-950/30" dir="ltr">
                    {fmtCleanMoney(Object.values(computed.vat).reduce((a, b) => a + b, 0))}
                  </td>
                </tr>

                <tr>
                  <td className="whitespace-nowrap border-l border-slate-200 px-4 py-2.5 text-center font-sans dark:border-zinc-800">
                    Net After Tax
                  </td>
                  {columns.map((col) => (
                    <td
                      key={col.key}
                      className="whitespace-nowrap border-l border-slate-200 px-4 py-2.5 text-center dark:border-zinc-800"
                      dir="ltr"
                    >
                      {fmtCleanMoney(computed.net[col.key] || 0)}
                    </td>
                  ))}
                  <td className="whitespace-nowrap bg-sky-50/60 px-4 py-2.5 text-center dark:bg-sky-950/30" dir="ltr">
                    {fmtCleanMoney(Object.values(computed.net).reduce((a, b) => a + b, 0))}
                  </td>
                </tr>

                <tr className="bg-amber-50/80 text-amber-900 dark:bg-amber-950/30 dark:text-amber-300">
                  <td className="whitespace-nowrap border-l border-amber-200/70 px-4 py-3 text-center font-sans font-extrabold dark:border-amber-900/40">
                    Partner Share %60+%50+%40
                  </td>
                  {columns.map((col) => (
                    <td
                      key={col.key}
                      className="whitespace-nowrap border-l border-amber-200/70 px-4 py-3 text-center dark:border-amber-900/40"
                      dir="ltr"
                    >
                      {fmtCleanMoney(computed.partnerShare[col.key] || 0)}
                    </td>
                  ))}
                  <td
                    className="whitespace-nowrap bg-amber-100/80 px-4 py-3 text-center text-base font-black dark:bg-amber-950/50"
                    dir="ltr"
                  >
                    {fmtCleanMoney(Object.values(computed.partnerShare).reduce((a, b) => a + b, 0))}
                  </td>
                </tr>

                <tr>
                  <td className="whitespace-nowrap border-l border-slate-200 px-4 py-2.5 text-center font-sans dark:border-zinc-800">
                    Count Of Ticket
                  </td>
                  {columns.map((col) => (
                    <td
                      key={col.key}
                      className="whitespace-nowrap border-l border-slate-200 px-4 py-2.5 text-center dark:border-zinc-800"
                      dir="ltr"
                    >
                      {computed.countOfTicket[col.key] || 0}
                    </td>
                  ))}
                  <td className="whitespace-nowrap bg-sky-50/60 px-4 py-2.5 text-center dark:bg-sky-950/30" dir="ltr">
                    {Object.values(computed.countOfTicket).reduce((a, b) => a + b, 0)}
                  </td>
                </tr>

                <tr>
                  <td className="whitespace-nowrap border-l border-slate-200 px-4 py-2.5 text-center font-sans dark:border-zinc-800">
                    Company Share
                  </td>
                  {columns.map((col) => (
                    <td
                      key={col.key}
                      className="whitespace-nowrap border-l border-slate-200 px-4 py-2.5 text-center dark:border-zinc-800"
                      dir="ltr"
                    >
                      {fmtCleanMoney(computed.companyShare[col.key] || 0)}
                    </td>
                  ))}
                  <td className="whitespace-nowrap bg-sky-50/60 px-4 py-2.5 text-center dark:bg-sky-950/30" dir="ltr">
                    {fmtCleanMoney(Object.values(computed.companyShare).reduce((a, b) => a + b, 0))}
                  </td>
                </tr>

                <tr className="bg-sky-100/90 text-sky-950 dark:bg-sky-900/40 dark:text-sky-100">
                  <td className="whitespace-nowrap border-l border-sky-200/80 px-4 py-3 text-center font-sans font-extrabold dark:border-sky-800">
                    Expences As Contract
                  </td>
                  {columns.map((col) => (
                    <td
                      key={col.key}
                      className="whitespace-nowrap border-l border-sky-200/80 px-4 py-3 text-center dark:border-sky-800"
                      dir="ltr"
                    >
                      {fmtCleanMoney(computed.expencesAsContract[col.key] || 0)}
                    </td>
                  ))}
                  <td
                    className="whitespace-nowrap bg-sky-200/80 px-4 py-3 text-center text-base font-black dark:bg-sky-800/70 dark:text-white"
                    dir="ltr"
                  >
                    {fmtCleanMoney(Object.values(computed.expencesAsContract).reduce((a, b) => a + b, 0))}
                  </td>
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      )}

      {/* Accounting Footnote */}
      <div className="flex flex-col items-center justify-between gap-2 rounded-md bg-sky-50/60 p-3 text-xs font-medium text-slate-600 dark:bg-sky-950/20 dark:text-zinc-300 sm:flex-row">
        <span>
          عرض <strong>{computed.effectiveRows.length}</strong> يوم — الحسابات مطابقة لشيت التسويات التعاقدي (6 أنشطة)
        </span>
        <span className="font-mono text-sm font-black text-sky-700 dark:text-sky-300" dir="ltr">
          Total: {fmtCleanMoney(computed.grandTotal)} EGP
        </span>
      </div>
    </div>
  );
}