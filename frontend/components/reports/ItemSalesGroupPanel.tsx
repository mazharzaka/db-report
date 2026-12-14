'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import ExcelJS from 'exceljs';
import { saveAs } from 'file-saver';
import {
  AlertCircle,
  ChevronLeft,
  ChevronRight,
  Download,
  Package,
  Search,
} from 'lucide-react';

export type ItemSalesGroupScope =
  | 'restaurants'
  | 'rides'
  | 'vr'
  | 'caravans'
  | 'gates'
  | 'parking'
  | 'sharing'
  | 'dream-zoo';

export interface ItemSalesGroupRow {
  itemCode: string;
  itemName: string;
  qty: number;
  unitPrice: number;
  vat: number;
  total: number;
  subGroup: string;
}

interface ItemSalesGroupResponse {
  success: boolean;
  meta?: {
    scope: string;
    startDate: string;
    endDate: string;
    executionTimeMs: number;
  };
  items?: ItemSalesGroupRow[];
  subGroups?: string[];
  totals?: {
    totalQty: number;
    totalVat: number;
    totalAmount: number;
  };
}

interface ItemSalesGroupPanelProps {
  startDate: string;
  endDate: string;
  scope: ItemSalesGroupScope;
  title?: string;
}

const PAGE_SIZE = 20;

function trunc2(val: number): number {
  const n = Number(val) || 0;
  return Math.trunc(n * 100) / 100;
}

function fmtMoney(val: number): string {
  return trunc2(val).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function fmtQty(val: number): string {
  return trunc2(val).toLocaleString('en-US', {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  });
}

function getThemeStyles(scope: ItemSalesGroupScope) {
  switch (scope) {
    case 'caravans':
      return {
        border: 'border-blue-200/80 dark:border-blue-900/50',
        headerBg: 'bg-blue-50/70 dark:bg-blue-950/30',
        badge: 'bg-blue-100 text-blue-800 dark:bg-blue-950/60 dark:text-blue-300',
        activePill: 'bg-blue-600 text-white shadow-xs dark:bg-blue-500',
        inactivePill: 'text-blue-700 hover:bg-blue-100/70 dark:text-blue-300 dark:hover:bg-blue-950/50',
        exportBtn: 'bg-blue-600 hover:bg-blue-700 text-white dark:bg-blue-500 dark:hover:bg-blue-600',
        totalRow: 'bg-blue-50/90 text-blue-950 dark:bg-blue-950/40 dark:text-blue-100',
        iconColor: 'text-blue-600 dark:text-blue-400',
        excelHeader: 'FF2563EB',
      };
    case 'vr':
      return {
        border: 'border-purple-200/80 dark:border-purple-900/50',
        headerBg: 'bg-purple-50/70 dark:bg-purple-950/30',
        badge: 'bg-purple-100 text-purple-800 dark:bg-purple-950/60 dark:text-purple-300',
        activePill: 'bg-purple-600 text-white shadow-xs dark:bg-purple-500',
        inactivePill: 'text-purple-700 hover:bg-purple-100/70 dark:text-purple-300 dark:hover:bg-purple-950/50',
        exportBtn: 'bg-purple-600 hover:bg-purple-700 text-white dark:bg-purple-500 dark:hover:bg-purple-600',
        totalRow: 'bg-purple-50/90 text-purple-950 dark:bg-purple-950/40 dark:text-purple-100',
        iconColor: 'text-purple-600 dark:text-purple-400',
        excelHeader: 'FF9333EA',
      };
    case 'rides':
      return {
        border: 'border-orange-200/80 dark:border-orange-900/50',
        headerBg: 'bg-orange-50/70 dark:bg-orange-950/30',
        badge: 'bg-orange-100 text-orange-800 dark:bg-orange-950/60 dark:text-orange-300',
        activePill: 'bg-orange-600 text-white shadow-xs dark:bg-orange-500',
        inactivePill: 'text-orange-700 hover:bg-orange-100/70 dark:text-orange-300 dark:hover:bg-orange-950/50',
        exportBtn: 'bg-orange-600 hover:bg-orange-700 text-white dark:bg-orange-500 dark:hover:bg-orange-600',
        totalRow: 'bg-orange-50/90 text-orange-950 dark:bg-orange-950/40 dark:text-orange-100',
        iconColor: 'text-orange-600 dark:text-orange-400',
        excelHeader: 'FFEA580C',
      };
    case 'gates':
      return {
        border: 'border-emerald-200/80 dark:border-emerald-900/50',
        headerBg: 'bg-emerald-50/70 dark:bg-emerald-950/30',
        badge: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300',
        activePill: 'bg-emerald-600 text-white shadow-xs dark:bg-emerald-500',
        inactivePill: 'text-emerald-700 hover:bg-emerald-100/70 dark:text-emerald-300 dark:hover:bg-emerald-950/50',
        exportBtn: 'bg-emerald-600 hover:bg-emerald-700 text-white dark:bg-emerald-500 dark:hover:bg-emerald-600',
        totalRow: 'bg-emerald-50/90 text-emerald-950 dark:bg-emerald-950/40 dark:text-emerald-100',
        iconColor: 'text-emerald-600 dark:text-emerald-400',
        excelHeader: 'FF059669',
      };
    case 'parking':
      return {
        border: 'border-yellow-300/80 dark:border-yellow-900/50',
        headerBg: 'bg-yellow-50/80 dark:bg-yellow-950/30',
        badge: 'bg-yellow-100 text-yellow-900 dark:bg-yellow-950/60 dark:text-yellow-300',
        activePill: 'bg-yellow-500 text-slate-950 shadow-xs font-extrabold',
        inactivePill: 'text-yellow-800 hover:bg-yellow-100/80 dark:text-yellow-300 dark:hover:bg-yellow-950/50',
        exportBtn: 'bg-yellow-500 hover:bg-yellow-400 text-slate-950 font-extrabold',
        totalRow: 'bg-yellow-50/90 text-slate-950 dark:bg-yellow-950/40 dark:text-yellow-100',
        iconColor: 'text-yellow-600 dark:text-yellow-400',
        excelHeader: 'FFCA8A04',
      };
    case 'restaurants':
      return {
        border: 'border-rose-200/80 dark:border-rose-900/50',
        headerBg: 'bg-rose-50/70 dark:bg-rose-950/30',
        badge: 'bg-rose-100 text-rose-800 dark:bg-rose-950/60 dark:text-rose-300',
        activePill: 'bg-rose-600 text-white shadow-xs dark:bg-rose-500',
        inactivePill: 'text-rose-700 hover:bg-rose-100/70 dark:text-rose-300 dark:hover:bg-rose-950/50',
        exportBtn: 'bg-rose-600 hover:bg-rose-700 text-white dark:bg-rose-500 dark:hover:bg-rose-600',
        totalRow: 'bg-rose-50/90 text-rose-950 dark:bg-rose-950/40 dark:text-rose-100',
        iconColor: 'text-rose-600 dark:text-rose-400',
        excelHeader: 'FFE11D48',
      };
    case 'sharing':
      return {
        border: 'border-sky-200/80 dark:border-sky-900/50',
        headerBg: 'bg-sky-50/70 dark:bg-sky-950/30',
        badge: 'bg-sky-100 text-sky-800 dark:bg-sky-950/60 dark:text-sky-300',
        activePill: 'bg-sky-600 text-white shadow-xs dark:bg-sky-500',
        inactivePill: 'text-sky-700 hover:bg-sky-100/70 dark:text-sky-300 dark:hover:bg-sky-950/50',
        exportBtn: 'bg-sky-600 hover:bg-sky-700 text-white dark:bg-sky-500 dark:hover:bg-sky-600',
        totalRow: 'bg-sky-50/90 text-sky-950 dark:bg-sky-950/40 dark:text-sky-100',
        iconColor: 'text-sky-600 dark:text-sky-400',
        excelHeader: 'FF0284C7',
      };
    case 'dream-zoo':
      return {
        border: 'border-[#D4B89B]/70 dark:border-[#5C3A21]/60',
        headerBg: 'bg-[#FBF6F0]/80 dark:bg-[#2A1A10]/40',
        badge: 'bg-[#EFE2D3] text-[#6B4226] dark:bg-[#3B2416] dark:text-[#D9B08C]',
        activePill: 'bg-[#7C4D2B] text-white shadow-xs dark:bg-[#8B5A2B]',
        inactivePill: 'text-[#6B4226] hover:bg-[#EFE2D3]/80 dark:text-[#D9B08C] dark:hover:bg-[#3B2416]/60',
        exportBtn: 'bg-[#7C4D2B] hover:bg-[#6B4226] text-white dark:bg-[#8B5A2B] dark:hover:bg-[#7C4D2B]',
        totalRow: 'bg-[#EAD9C7] text-[#3D2414] dark:bg-[#3B2416] dark:text-[#F3E2D0]',
        iconColor: 'text-[#8B5A2B] dark:text-[#D9B08C]',
        excelHeader: 'FF8B5A2B',
      };
  }
}

export function ItemSalesGroupPanel({
  startDate,
  endDate,
  scope,
  title = 'تحليل مبيعات الأصناف (Item Sales Group)',
}: ItemSalesGroupPanelProps) {
  const [items, setItems] = useState<ItemSalesGroupRow[]>([]);
  const [subGroups, setSubGroups] = useState<string[]>([]);
  const [selectedSubGroup, setSelectedSubGroup] = useState<string>(
    scope === 'dream-zoo' ? 'الزو' : 'ALL'
  );
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [page, setPage] = useState<number>(1);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [exporting, setExporting] = useState<boolean>(false);

  const theme = getThemeStyles(scope);

  const fetchItems = useCallback(async () => {
    if (!startDate || !endDate) return;
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({
        startDate,
        endDate,
        scope,
      });
      const res = await fetch(`/api/reports/item-sales-group?${params.toString()}`);
      if (!res.ok) {
        throw new Error(`تعذر تحميل مبيعات الأصناف (HTTP ${res.status})`);
      }
      const json = (await res.json()) as ItemSalesGroupResponse;
      const nextItems = Array.isArray(json?.items) ? json.items : [];
      const nextSubGroups = Array.isArray(json?.subGroups) ? json.subGroups : [];
      setItems(nextItems);
      setSubGroups(scope === 'dream-zoo' ? ['الزو'] : nextSubGroups);
      setSelectedSubGroup(scope === 'dream-zoo' ? 'الزو' : 'ALL');
      setPage(1);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'حدث خطأ أثناء تحميل مبيعات الأصناف');
      setItems([]);
      setSubGroups([]);
    } finally {
      setLoading(false);
    }
  }, [startDate, endDate, scope]);

  useEffect(() => {
    fetchItems();
  }, [fetchItems]);

  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return items.filter((item) => {
      if (selectedSubGroup !== 'ALL' && item.subGroup !== selectedSubGroup) {
        return false;
      }
      if (q) {
        const codeMatch = String(item.itemCode || '').toLowerCase().includes(q);
        const nameMatch = String(item.itemName || '').toLowerCase().includes(q);
        return codeMatch || nameMatch;
      }
      return true;
    });
  }, [items, selectedSubGroup, searchQuery]);

  const totalPages = Math.max(1, Math.ceil(filteredItems.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const pagedItems = useMemo(() => {
    const start = (safePage - 1) * PAGE_SIZE;
    return filteredItems.slice(start, start + PAGE_SIZE);
  }, [filteredItems, safePage]);

  const filteredTotals = useMemo(() => {
    return filteredItems.reduce(
      (acc, r) => ({
        qty: acc.qty + (Number(r.qty) || 0),
        vat: acc.vat + (Number(r.vat) || 0),
        total: acc.total + (Number(r.total) || 0),
      }),
      { qty: 0, vat: 0, total: 0 }
    );
  }, [filteredItems]);

  const handleExport = async (onlySelectedSubGroup: boolean) => {
    const rowsToExport =
      onlySelectedSubGroup && selectedSubGroup !== 'ALL'
        ? items.filter((i) => i.subGroup === selectedSubGroup)
        : items;

    if (rowsToExport.length === 0) return;
    setExporting(true);
    try {
      const workbook = new ExcelJS.Workbook();
      const sheet = workbook.addWorksheet('Item Sales Group', {
        views: [{ rightToLeft: true, showGridLines: true }],
      });

      const subLabel =
        onlySelectedSubGroup && selectedSubGroup !== 'ALL' ? selectedSubGroup : 'الكل';
      sheet.mergeCells('A1:F1');
      const titleCell = sheet.getCell('A1');
      titleCell.value = `${title} (${scope} — ${subLabel}) | ${startDate} إلى ${endDate}`;
      titleCell.font = { name: 'Arial', size: 13, bold: true, color: { argb: 'FFFFFFFF' } };
      titleCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: theme.excelHeader } };
      titleCell.alignment = { horizontal: 'center', vertical: 'middle' };
      sheet.getRow(1).height = 26;

      const headerRow = sheet.addRow([
        'Item Code',
        'Item Name',
        'QTY',
        'Item Price',
        'Vat',
        'Total',
      ]);
      headerRow.height = 22;
      headerRow.eachCell((cell) => {
        cell.font = { name: 'Arial', size: 10, bold: true, color: { argb: 'FFFFFFFF' } };
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: theme.excelHeader } };
        cell.alignment = { horizontal: 'center', vertical: 'middle' };
      });

      let sumQty = 0;
      let sumVat = 0;
      let sumTotal = 0;
      for (const r of rowsToExport) {
        sumQty += Number(r.qty) || 0;
        sumVat += Number(r.vat) || 0;
        sumTotal += Number(r.total) || 0;
        const row = sheet.addRow([
          r.itemCode,
          r.itemName,
          trunc2(r.qty),
          trunc2(r.unitPrice ?? 0),
          trunc2(r.vat ?? 0),
          trunc2(r.total ?? 0),
        ]);
        row.eachCell((cell, col) => {
          cell.font = { name: 'Arial', size: 10 };
          if (col >= 3) {
            cell.numFmt = '#,##0.00';
            cell.alignment = { horizontal: 'left', vertical: 'middle' };
          } else {
            cell.alignment = { horizontal: col === 1 ? 'center' : 'right', vertical: 'middle' };
          }
        });
      }

      const totRow = sheet.addRow([
        'TOTAL',
        `${rowsToExport.length} صنف`,
        trunc2(sumQty),
        '',
        trunc2(sumVat),
        trunc2(sumTotal),
      ]);
      totRow.eachCell((cell, col) => {
        cell.font = { name: 'Arial', size: 10, bold: true };
        if (col >= 3) {
          cell.numFmt = '#,##0.00';
          cell.alignment = { horizontal: 'left', vertical: 'middle' };
        }
      });

      sheet.columns = [
        { width: 15 },
        { width: 34 },
        { width: 14 },
        { width: 15 },
        { width: 15 },
        { width: 18 },
      ];

      const buffer = await workbook.xlsx.writeBuffer();
      const blob = new Blob([buffer], {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      });
      saveAs(blob, `Item_Sales_${scope}_${startDate}_to_${endDate}.xlsx`);
    } finally {
      setExporting(false);
    }
  };

  return (
    <section
      className={`overflow-hidden rounded-2xl border bg-white/90 shadow-sm backdrop-blur-md dark:bg-zinc-900/80 ${theme.border}`}
    >
      {/* Header */}
      <div className={`flex flex-wrap items-center justify-between gap-3 border-b px-5 py-3.5 ${theme.border} ${theme.headerBg}`}>
        <div className="flex items-center gap-2.5">
          <Package className={`h-5 w-5 ${theme.iconColor ?? 'opacity-80'}`} />
          <div>
            <h2 className="text-base font-extrabold text-slate-900 dark:text-zinc-100">
              {title}
            </h2>
            <p className="text-xs text-slate-500 dark:text-zinc-400">
              {filteredItems.length} صنف • دقة DECIMAL(18,6)
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 print:hidden">
          {scope !== 'dream-zoo' && selectedSubGroup !== 'ALL' && (
            <button
              type="button"
              onClick={() => handleExport(true)}
              disabled={loading || exporting || filteredItems.length === 0}
              className={`inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-bold shadow-xs transition disabled:opacity-50 ${theme.badge}`}
            >
              <Download className="h-3.5 w-3.5" />
              <span>تصدير ({selectedSubGroup})</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => handleExport(false)}
            disabled={loading || exporting || items.length === 0}
            className={`inline-flex items-center gap-1.5 rounded-xl px-3.5 py-1.5 text-xs font-bold shadow-xs transition disabled:opacity-50 ${theme.exportBtn}`}
          >
            <Download className="h-3.5 w-3.5" />
            <span>
              {exporting
                ? 'جاري التصدير...'
                : scope === 'dream-zoo'
                  ? 'تصدير Excel (الزو)'
                  : 'تصدير Excel (الكل)'}
            </span>
          </button>
        </div>
      </div>

      {/* Filters Bar: SubGroups + Search */}
      <div className={`flex flex-col gap-3 border-b px-5 py-3 lg:flex-row lg:items-center lg:justify-between ${theme.border}`}>
        <div className="flex flex-wrap items-center gap-1.5">
          {scope !== 'dream-zoo' && (
            <button
              type="button"
              onClick={() => {
                setSelectedSubGroup('ALL');
                setPage(1);
              }}
              className={`rounded-lg px-3 py-1 text-xs font-bold transition ${
                selectedSubGroup === 'ALL' ? theme.activePill : theme.inactivePill
              }`}
            >
              الكل ({items.length})
            </button>
          )}
          {subGroups.map((sg) => (
            <button
              key={sg}
              type="button"
              onClick={() => {
                setSelectedSubGroup(sg);
                setPage(1);
              }}
              className={`rounded-lg px-3 py-1 text-xs font-bold transition ${
                selectedSubGroup === sg ? theme.activePill : theme.inactivePill
              }`}
            >
              {scope === 'dream-zoo' ? `${sg} (${items.length})` : sg}
            </button>
          ))}
        </div>

        <div className="relative w-full lg:w-64">
          <Search className="pointer-events-none absolute right-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => {
              setSearchQuery(e.target.value);
              setPage(1);
            }}
            placeholder="بحث بالكود أو اسم الصنف..."
            className="w-full rounded-xl border border-slate-200 bg-white py-1.5 pr-8 pl-3 text-xs text-slate-800 outline-none focus:border-slate-400 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200"
          />
        </div>
      </div>

      {error && (
        <div className="flex items-center gap-2 bg-rose-50 px-5 py-3 text-xs font-semibold text-rose-700 dark:bg-rose-950/40 dark:text-rose-300">
          <AlertCircle className="h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* Table */}
      <div className="overflow-x-auto">
        <table className="w-full min-w-[760px] border-collapse text-right text-sm">
          <thead>
            <tr className={`border-b text-xs font-extrabold text-slate-700 dark:text-zinc-300 ${theme.border} ${theme.headerBg}`}>
              <th className="px-4 py-3 font-mono">Item Code</th>
              <th className="px-4 py-3">Item Name</th>
              <th className="px-4 py-3 text-left font-mono">QTY</th>
              <th className="px-4 py-3 text-left font-mono">Item Price</th>
              <th className="px-4 py-3 text-left font-mono">Vat</th>
              <th className="px-4 py-3 text-left font-mono">Total</th>
            </tr>
          </thead>

          <tbody className="divide-y divide-slate-100 dark:divide-zinc-800/70">
            {loading ? (
              <tr>
                <td colSpan={6} className="px-4 py-8 text-center text-xs text-slate-500 dark:text-zinc-400">
                  جاري تحميل مبيعات الأصناف...
                </td>
              </tr>
            ) : pagedItems.length === 0 ? (
              <tr>
                <td colSpan={6} className="px-4 py-8 text-center text-xs text-slate-500 dark:text-zinc-400">
                  لا توجد أصناف مطابقة للبحث.
                </td>
              </tr>
            ) : (
              pagedItems.map((r, idx) => (
                <tr key={`${r.itemCode}-${r.subGroup}-${idx}`} className="hover:bg-slate-50/70 dark:hover:bg-zinc-800/40">
                  <td className="px-4 py-2.5 font-mono text-xs font-semibold text-slate-600 dark:text-zinc-400">
                    {r.itemCode}
                  </td>
                  <td className="px-4 py-2.5 text-xs font-bold text-slate-800 dark:text-zinc-200">
                    {r.itemName}
                  </td>
                  <td className="px-4 py-2.5 text-left font-mono tabular-nums text-slate-800 dark:text-zinc-200">
                    {fmtQty(r.qty ?? 0)}
                  </td>
                  <td className="px-4 py-2.5 text-left font-mono tabular-nums text-slate-600 dark:text-zinc-400">
                    {fmtMoney(r.unitPrice ?? 0)}
                  </td>
                  <td className="px-4 py-2.5 text-left font-mono tabular-nums text-slate-600 dark:text-zinc-400">
                    {fmtMoney(r.vat ?? 0)}
                  </td>
                  <td className="px-4 py-2.5 text-left font-mono tabular-nums font-extrabold text-slate-900 dark:text-white">
                    {fmtMoney(r.total ?? 0)}
                  </td>
                </tr>
              ))
            )}
          </tbody>

          <tfoot>
            <tr className={`border-t-2 font-black ${theme.border} ${theme.totalRow}`}>
              <td className="px-4 py-3 font-mono text-xs">TOTAL</td>
              <td className="px-4 py-3 text-xs">{filteredItems.length} صنف</td>
              <td className="px-4 py-3 text-left font-mono tabular-nums">{fmtQty(filteredTotals.qty)}</td>
              <td className="px-4 py-3 text-left font-mono text-xs">—</td>
              <td className="px-4 py-3 text-left font-mono tabular-nums">{fmtMoney(filteredTotals.vat)}</td>
              <td className="px-4 py-3 text-left font-mono tabular-nums">{fmtMoney(filteredTotals.total)}</td>
            </tr>
          </tfoot>
        </table>
      </div>

      {/* Pagination */}
      {totalPages > 1 && (
        <div className={`flex items-center justify-between border-t px-5 py-2.5 text-xs ${theme.border}`}>
          <span className="text-slate-500 dark:text-zinc-400">
            صفحة {safePage} من {totalPages}
          </span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              disabled={safePage <= 1}
              className="inline-flex items-center rounded-lg border border-slate-200 px-2.5 py-1 font-bold disabled:opacity-40 dark:border-zinc-700"
            >
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              disabled={safePage >= totalPages}
              className="inline-flex items-center rounded-lg border border-slate-200 px-2.5 py-1 font-bold disabled:opacity-40 dark:border-zinc-700"
            >
              <ChevronLeft className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
