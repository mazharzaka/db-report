'use client';

import React, { useMemo, useState } from 'react';
import ExcelJS from 'exceljs';
import { saveAs } from 'file-saver';
import { Download, Table2 } from 'lucide-react';
import { Card } from '@/components/ui/Card';
import type { SharingBlock1Data } from '@/types/sharing';
import { fmtTruncMoney } from './SharingSalesTable';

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

export function SharingBlock1Table({
  block1,
  startDate,
  endDate,
  loading = false,
}: SharingBlock1TableProps) {
  const [cellOverrides, setCellOverrides] = useState<Record<string, string>>({});
  const [taxOverrides, setTaxOverrides] = useState<Record<string, string>>({});
  const [companyShareOverrides, setCompanyShareOverrides] = useState<Record<string, string>>({});

  const columns = (block1?.columns || []).filter((c) => c.key !== 'i_dream');
  const dailyRows = block1?.dailyRows || [];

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
        const oKey = `${r.date}__${col.key}`;
        const raw = cellOverrides[oKey];
        const hasOvr = raw !== undefined && raw.trim() !== '' && Number.isFinite(Number(raw));
        const v = hasOvr ? round2(Number(raw)) : round2(r.values[col.key] || 0);
        vals[col.key] = v;
        totals[col.key] = round2(totals[col.key] + v);
        rowTotal = round2(rowTotal + v);
      }
      return { date: r.date, values: vals, rowTotal };
    });

    for (const col of columns) {
      const tot = totals[col.key];
      const rawTax = taxOverrides[col.key];
      const hasTaxOvr = rawTax !== undefined && rawTax.trim() !== '' && Number.isFinite(Number(rawTax));
      const tVal = hasTaxOvr
        ? round2(Number(rawTax))
        : col.taxRate
          ? round2(tot * col.taxRate)
          : 0;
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
      const rawComp = companyShareOverrides[col.key];
      const hasCompOvr = rawComp !== undefined && rawComp.trim() !== '' && Number.isFinite(Number(rawComp));
      const cShare = hasCompOvr ? round2(Number(rawComp)) : 0;

      tax[col.key] = tVal;
      vat[col.key] = vatVal;
      net[col.key] = netVal;
      partnerShare[col.key] = pShare;
      companyShare[col.key] = cShare;
      expencesAsContract[col.key] = round2(pShare - cShare);
    }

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
    };
  }, [block1, columns, dailyRows, cellOverrides, taxOverrides, companyShareOverrides]);

  const handleExportBlock1Excel = async () => {
    if (!columns.length) return;
    const wb = new ExcelJS.Workbook();
    wb.creator = 'Dream Park ERP';
    wb.created = new Date();

    const ws = wb.addWorksheet('Sharing Block 1 (A-J)', {
      views: [{ rightToLeft: false, state: 'frozen', ySplit: 2 }],
      properties: { tabColor: { argb: 'FF0D9488' } },
    });

    const headers = ['Date', ...columns.map((c) => c.label), 'Total'];
    ws.mergeCells(1, 1, 1, headers.length);
    const titleCell = ws.getCell(1, 1);
    titleCell.value = `Sharing / Accruals — Block 1 (A:J) (${startDate} إلى ${endDate})`;
    titleCell.font = { name: 'Times New Roman', size: 13, bold: true, color: { argb: 'FFFFFFFF' } };
    titleCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F766E' } };
    titleCell.alignment = { horizontal: 'center', vertical: 'middle' };
    ws.getRow(1).height = 28;

    const hRow = ws.addRow(headers);
    hRow.height = 28;
    hRow.eachCell((cell) => {
      cell.font = { name: 'Times New Roman', size: 11, bold: true, color: { argb: 'FF0F172A' } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFCCFBF1' } };
      cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
      cell.border = {
        top: { style: 'thin', color: { argb: 'FF000000' } },
        bottom: { style: 'thin', color: { argb: 'FF000000' } },
        left: { style: 'thin', color: { argb: 'FF000000' } },
        right: { style: 'thin', color: { argb: 'FF000000' } },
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
      void lastActLetter;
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
          top: { style: 'thin', color: { argb: 'FF000000' } },
          bottom: { style: 'thin', color: { argb: 'FF000000' } },
          left: { style: 'thin', color: { argb: 'FF000000' } },
          right: { style: 'thin', color: { argb: 'FF000000' } },
        };
      });
    };

    addSummaryFormulaRow(
      'Total',
      (i, letter) => ({
        formula: `SUM(${letter}${startDataRow}:${letter}${endDataRow})`,
        result: computed.totals[columns[i].key] || 0,
      }),
      'FFCCFBF1'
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
    addSummaryFormulaRow(
      'Net After Tax',
      (i, letter) => ({
        formula: `${letter}${totalRowNum}-${letter}${taxRowNum}`,
        result: computed.net[columns[i].key],
      })
    );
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
      'FFFEF3C7'
    );
    addSummaryFormulaRow(
      'Count Of Ticket',
      (i) => computed.countOfTicket[columns[i].key] || 0
    );
    addSummaryFormulaRow(
      'Company Share',
      (i) => computed.companyShare[columns[i].key] || 0
    );
    addSummaryFormulaRow(
      'Expences As Contract',
      (i, letter) => ({
        formula: `${letter}${partnerRowNum}-${letter}${companyRowNum}`,
        result: computed.expencesAsContract[columns[i].key],
      })
    );
    void vatRowNum;
    void netRowNum;

    ws.columns = headers.map((_, i) => ({ width: i === 0 ? 15 : 18 }));

    const buffer = await wb.xlsx.writeBuffer();
    saveAs(
      new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }),
      `Sharing_Block1_${startDate}_to_${endDate}.xlsx`
    );
    void ticketRowNum;
    void companyRowNum;
  };

  if (!block1) return null;

  return (
    <Card
      title="الجدول الأول (A:J) — المبيعات اليومية والملخص التعاقدي"
      subtitle="عرض يوم بيوم للأنشطة السبعة مع دعم التعديل اليدوي الفوري وتصدير Excel مستقل"
      action={
        <button
          type="button"
          onClick={handleExportBlock1Excel}
          disabled={loading || columns.length === 0}
          className="inline-flex items-center gap-2 rounded-xl bg-teal-600 px-4 py-2 text-xs font-bold text-white shadow-sm hover:bg-teal-700 disabled:opacity-50"
        >
          <Download className="h-4 w-4" />
          <span>تصدير الجدول الأول (A:J) Excel</span>
        </button>
      }
      className="border-t-2 border-t-teal-500/70"
    >
      <div className="overflow-x-auto">
        <table className="w-full text-right text-xs">
          <thead className="bg-teal-50 text-teal-900 dark:bg-teal-950/40 dark:text-teal-200">
            <tr>
              <th className="p-2.5 whitespace-nowrap">التاريخ (Date)</th>
              {columns.map((col) => (
                <th key={col.key} className="p-2.5 whitespace-nowrap text-center">
                  <div>{col.label}</div>
                  <div className="text-[10px] font-normal text-slate-500 dark:text-zinc-400">
                    شريك {col.partnerSharePct}% {col.source === 'manual' ? '(يدوي)' : ''}
                  </div>
                </th>
              ))}
              <th className="p-2.5 whitespace-nowrap text-center">الإجمالي</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 dark:divide-zinc-800">
            {computed.effectiveRows.map((r) => (
              <tr key={r.date} className="hover:bg-slate-50/70 dark:hover:bg-zinc-900/50">
                <td className="p-2 font-mono font-bold whitespace-nowrap" dir="ltr">
                  {r.date}
                </td>
                {columns.map((col) => {
                  const oKey = `${r.date}__${col.key}`;
                  const displayVal =
                    cellOverrides[oKey] !== undefined
                      ? cellOverrides[oKey]
                      : String(r.values[col.key] || 0);
                  return (
                    <td key={col.key} className="p-1.5 text-center">
                      <input
                        type="number"
                        step="0.01"
                        dir="ltr"
                        value={displayVal}
                        onChange={(e) =>
                          setCellOverrides((prev) => ({ ...prev, [oKey]: e.target.value }))
                        }
                        className="w-24 rounded border border-slate-200 bg-white px-2 py-1 text-right font-mono text-xs tabular-nums focus:border-teal-500 focus:outline-none dark:border-zinc-700 dark:bg-zinc-950"
                      />
                    </td>
                  );
                })}
                <td className="p-2 font-mono font-bold tabular-nums text-left" dir="ltr">
                  {fmtTruncMoney(r.rowTotal)}
                </td>
              </tr>
            ))}
          </tbody>
          <tfoot className="border-t-2 border-teal-500/40 bg-slate-50/90 font-bold dark:bg-zinc-900/70">
            <tr>
              <td className="p-2.5">Total</td>
              {columns.map((col) => (
                <td key={col.key} className="p-2.5 font-mono tabular-nums text-left" dir="ltr">
                  {fmtTruncMoney(computed.totals[col.key] || 0)}
                </td>
              ))}
              <td className="p-2.5 font-mono tabular-nums text-left text-teal-700 dark:text-teal-300" dir="ltr">
                {fmtTruncMoney(Object.values(computed.totals).reduce((a, b) => a + b, 0))}
              </td>
            </tr>
            <tr>
              <td className="p-2">Tax</td>
              {columns.map((col) => (
                <td key={col.key} className="p-1.5 text-center">
                  <input
                    type="number"
                    step="0.01"
                    dir="ltr"
                    value={
                      taxOverrides[col.key] !== undefined
                        ? taxOverrides[col.key]
                        : String(computed.tax[col.key] || 0)
                    }
                    onChange={(e) =>
                      setTaxOverrides((prev) => ({ ...prev, [col.key]: e.target.value }))
                    }
                    className="w-24 rounded border border-slate-300 bg-white px-2 py-1 text-right font-mono text-xs tabular-nums dark:border-zinc-700 dark:bg-zinc-950"
                  />
                </td>
              ))}
              <td className="p-2 font-mono tabular-nums text-left" dir="ltr">
                {fmtTruncMoney(Object.values(computed.tax).reduce((a, b) => a + b, 0))}
              </td>
            </tr>
            <tr>
              <td className="p-2.5">Vat</td>
              {columns.map((col) => (
                <td key={col.key} className="p-2.5 font-mono tabular-nums text-left" dir="ltr">
                  {fmtTruncMoney(computed.vat[col.key] || 0)}
                </td>
              ))}
              <td className="p-2.5 font-mono tabular-nums text-left" dir="ltr">
                {fmtTruncMoney(Object.values(computed.vat).reduce((a, b) => a + b, 0))}
              </td>
            </tr>
            <tr>
              <td className="p-2.5">Net After Tax</td>
              {columns.map((col) => (
                <td key={col.key} className="p-2.5 font-mono tabular-nums text-left" dir="ltr">
                  {fmtTruncMoney(computed.net[col.key] || 0)}
                </td>
              ))}
              <td className="p-2.5 font-mono tabular-nums text-left" dir="ltr">
                {fmtTruncMoney(Object.values(computed.net).reduce((a, b) => a + b, 0))}
              </td>
            </tr>
            <tr className="bg-amber-50/70 dark:bg-amber-950/20">
              <td className="p-2.5">Partner Share %60+%50+%40</td>
              {columns.map((col) => (
                <td key={col.key} className="p-2.5 font-mono tabular-nums text-left text-amber-700 dark:text-amber-300" dir="ltr">
                  {fmtTruncMoney(computed.partnerShare[col.key] || 0)}
                </td>
              ))}
              <td className="p-2.5 font-mono tabular-nums text-left text-amber-700 dark:text-amber-300" dir="ltr">
                {fmtTruncMoney(Object.values(computed.partnerShare).reduce((a, b) => a + b, 0))}
              </td>
            </tr>
            <tr>
              <td className="p-2.5">Count Of Ticket</td>
              {columns.map((col) => (
                <td key={col.key} className="p-2.5 font-mono tabular-nums text-left" dir="ltr">
                  {computed.countOfTicket[col.key] || 0}
                </td>
              ))}
              <td className="p-2.5 font-mono tabular-nums text-left" dir="ltr">
                {Object.values(computed.countOfTicket).reduce((a, b) => a + b, 0)}
              </td>
            </tr>
            <tr>
              <td className="p-2">Company Share </td>
              {columns.map((col) => (
                <td key={col.key} className="p-1.5 text-center">
                  <input
                    type="number"
                    step="0.01"
                    dir="ltr"
                    value={
                      companyShareOverrides[col.key] !== undefined
                        ? companyShareOverrides[col.key]
                        : String(computed.companyShare[col.key] || 0)
                    }
                    onChange={(e) =>
                      setCompanyShareOverrides((prev) => ({ ...prev, [col.key]: e.target.value }))
                    }
                    className="w-24 rounded border border-slate-300 bg-white px-2 py-1 text-right font-mono text-xs tabular-nums dark:border-zinc-700 dark:bg-zinc-950"
                  />
                </td>
              ))}
              <td className="p-2 font-mono tabular-nums text-left" dir="ltr">
                {fmtTruncMoney(Object.values(computed.companyShare).reduce((a, b) => a + b, 0))}
              </td>
            </tr>
            <tr className="bg-teal-50/70 dark:bg-teal-950/30">
              <td className="p-2.5">Expences As Contract</td>
              {columns.map((col) => (
                <td key={col.key} className="p-2.5 font-mono tabular-nums text-left text-teal-700 dark:text-teal-300" dir="ltr">
                  {fmtTruncMoney(computed.expencesAsContract[col.key] || 0)}
                </td>
              ))}
              <td className="p-2.5 font-mono tabular-nums text-left text-teal-700 dark:text-teal-300" dir="ltr">
                {fmtTruncMoney(Object.values(computed.expencesAsContract).reduce((a, b) => a + b, 0))}
              </td>
            </tr>
          </tfoot>
        </table>
      </div>
      {columns.length === 0 && (
        <div className="flex items-center gap-2 p-4 text-xs text-slate-500">
          <Table2 className="h-4 w-4" />
          <span>لا توجد بيانات متاحة للنطاق المحدد.</span>
        </div>
      )}
    </Card>
  );
}
