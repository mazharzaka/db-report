'use client';

import React, { useMemo, useState } from 'react';
import { Search, Table as TableIcon, Info } from 'lucide-react';
import type { SharingActivityRecord, SharingSummary } from '@/types/sharing';

interface SharingSalesTableProps {
  records: SharingActivityRecord[];
  summary: SharingSummary;
  loading: boolean;
}

const MONEY_FMT = new Intl.NumberFormat('en-US', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

export function trunc2(value: number): number {
  const num = Number(value) || 0;
  return Math.trunc(num * 100) / 100;
}

export function fmtTruncMoney(value: number): string {
  return `${MONEY_FMT.format(trunc2(value))} ج.م`;
}

export function fmtTruncPct(value: number): string {
  return `${MONEY_FMT.format(trunc2(value))}%`;
}

export function SharingSalesTable({
  records,
  summary,
  loading,
}: SharingSalesTableProps) {
  const [searchTerm, setSearchTerm] = useState('');

  const filteredRecords = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    if (!q) return records;
    return records.filter(
      (r) =>
        r.activityName.toLowerCase().includes(q) ||
        r.partnerName.toLowerCase().includes(q) ||
        (r.branchCode && r.branchCode.toLowerCase().includes(q))
    );
  }, [records, searchTerm]);

  return (
    <section className="overflow-hidden rounded-2xl border border-teal-200/80 bg-white shadow-sm dark:border-teal-900/50 dark:bg-zinc-900/80">
      {/* Header Toolbar */}
      <div className="flex flex-col gap-3 border-b border-slate-200/80 bg-teal-50/40 px-5 py-4 dark:border-zinc-800 dark:bg-teal-950/20 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-teal-600 text-white shadow-sm">
            <TableIcon className="h-5 w-5" />
          </div>
          <div>
            <h2 className="text-base font-black text-slate-900 dark:text-white">
              جدول المبيعات وتوزيع الشيرنج (البيان الرئيسي)
            </h2>
            <p className="text-xs text-slate-500 dark:text-zinc-400">
              تفاصيل مبيعات الأنشطة المشتركة، الضريبة، الخصومات الثابتة، وحصة كل طرف (القطع عند رقمين عشريين)
            </p>
          </div>
        </div>

        <div className="relative w-full sm:w-72">
          <Search className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input
            type="text"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            placeholder="بحث بالنشاط أو الشريك أو الكود..."
            className="w-full rounded-xl border border-slate-200 bg-white py-2 pr-9 pl-3 text-xs font-medium text-slate-800 outline-none transition focus:border-teal-500 focus:ring-2 focus:ring-teal-500/20 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
          />
        </div>
      </div>

      {/* Responsive Table */}
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-right text-xs">
          <thead>
            <tr className="border-b border-slate-200 bg-slate-50/90 text-[11px] font-bold text-slate-600 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300">
              <th className="whitespace-nowrap px-4 py-3.5">النشاط المشترك</th>
              <th className="whitespace-nowrap px-4 py-3.5">الشريك</th>
              <th className="whitespace-nowrap px-3 py-3.5 text-center">الكود</th>
              <th className="whitespace-nowrap px-4 py-3.5 text-left">إجمالي المبيعات</th>
              <th className="whitespace-nowrap px-4 py-3.5 text-left">ضريبة النشاط</th>
              <th className="whitespace-nowrap px-4 py-3.5 text-left">صافي المبيعات</th>
              <th className="whitespace-nowrap px-3 py-3.5 text-center">نسبة الشريك</th>
              <th className="whitespace-nowrap px-4 py-3.5 text-left">الخصم الثابت</th>
              <th className="whitespace-nowrap px-4 py-3.5 text-left text-teal-700 dark:text-teal-400">
                حصة الشريك
              </th>
              <th className="whitespace-nowrap px-4 py-3.5 text-left text-teal-800 dark:text-teal-300">
                حصة دريم بارك
              </th>
            </tr>
          </thead>

          <tbody className="divide-y divide-slate-100 dark:divide-zinc-800/80">
            {loading ? (
              <tr>
                <td colSpan={10} className="px-4 py-10 text-center text-sm text-slate-500 dark:text-zinc-400">
                  جاري تحميل بيانات الشيرنج والاستحقاقات...
                </td>
              </tr>
            ) : filteredRecords.length === 0 ? (
              <tr>
                <td colSpan={10} className="px-4 py-10 text-center text-sm text-slate-500 dark:text-zinc-400">
                  لا توجد بنود مطابقة للبحث في هذه الفترة.
                </td>
              </tr>
            ) : (
              filteredRecords.map((row) => (
                <tr
                  key={row.id}
                  className="transition-colors hover:bg-teal-50/40 dark:hover:bg-teal-950/20"
                >
                  <td className="px-4 py-3.5 font-bold text-slate-900 dark:text-zinc-100">
                    <div className="flex items-center gap-2">
                      <span>{row.activityName}</span>
                      {row.isPlaceholder && (
                        <span
                          title={row.notes || 'بند مبدئي بانتظار المطابقة'}
                          className="inline-flex items-center gap-1 rounded-md bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800 dark:bg-amber-950/60 dark:text-amber-300"
                        >
                          <Info className="h-3 w-3" />
                          قيد المطابقة
                        </span>
                      )}
                    </div>
                  </td>
                  <td className="whitespace-nowrap px-4 py-3.5 font-medium text-slate-700 dark:text-zinc-300">
                    {row.partnerName}
                  </td>
                  <td className="whitespace-nowrap px-3 py-3.5 text-center font-mono text-slate-500 dark:text-zinc-400">
                    {row.branchCode || '—'}
                  </td>
                  <td className="whitespace-nowrap px-4 py-3.5 text-left font-mono tabular-nums font-semibold text-slate-800 dark:text-zinc-200" dir="ltr">
                    {fmtTruncMoney(row.grossSales)}
                  </td>
                  <td className="whitespace-nowrap px-4 py-3.5 text-left font-mono tabular-nums text-slate-600 dark:text-zinc-400" dir="ltr">
                    {fmtTruncMoney(row.activityTaxAmount)}
                  </td>
                  <td className="whitespace-nowrap px-4 py-3.5 text-left font-mono tabular-nums font-bold text-slate-900 dark:text-white" dir="ltr">
                    {fmtTruncMoney(row.netSales)}
                  </td>
                  <td className="whitespace-nowrap px-3 py-3.5 text-center font-mono tabular-nums text-slate-700 dark:text-zinc-300" dir="ltr">
                    {fmtTruncPct(row.partnerSharePct)}
                  </td>
                  <td className="whitespace-nowrap px-4 py-3.5 text-left font-mono tabular-nums text-rose-600 dark:text-rose-400" dir="ltr">
                    {fmtTruncMoney(row.fixedDeduction)}
                  </td>
                  <td className="whitespace-nowrap px-4 py-3.5 text-left font-mono tabular-nums font-bold text-teal-700 dark:text-teal-400" dir="ltr">
                    {fmtTruncMoney(row.partnerShareAmount)}
                  </td>
                  <td className="whitespace-nowrap px-4 py-3.5 text-left font-mono tabular-nums font-black text-teal-800 dark:text-teal-300" dir="ltr">
                    {fmtTruncMoney(row.dreamParkShareAmount)}
                  </td>
                </tr>
              ))
            )}
          </tbody>

          <tfoot>
            <tr className="border-t-2 border-teal-500/40 bg-teal-50/70 text-xs font-black text-slate-900 dark:bg-teal-950/30 dark:text-white">
              <td colSpan={3} className="px-4 py-3.5">
                الإجمالي العام للأنشطة المشتركة
              </td>
              <td className="whitespace-nowrap px-4 py-3.5 text-left font-mono tabular-nums" dir="ltr">
                {fmtTruncMoney(summary.totalGrossSales)}
              </td>
              <td className="whitespace-nowrap px-4 py-3.5 text-left font-mono tabular-nums" dir="ltr">
                {fmtTruncMoney(summary.totalActivityTax)}
              </td>
              <td className="whitespace-nowrap px-4 py-3.5 text-left font-mono tabular-nums" dir="ltr">
                {fmtTruncMoney(summary.totalNetSales)}
              </td>
              <td className="px-3 py-3.5 text-center text-slate-400">—</td>
              <td className="whitespace-nowrap px-4 py-3.5 text-left font-mono tabular-nums text-rose-700 dark:text-rose-400" dir="ltr">
                {fmtTruncMoney(summary.totalFixedDeductions)}
              </td>
              <td className="whitespace-nowrap px-4 py-3.5 text-left font-mono tabular-nums text-teal-700 dark:text-teal-300" dir="ltr">
                {fmtTruncMoney(summary.totalPartnerShare)}
              </td>
              <td className="whitespace-nowrap px-4 py-3.5 text-left font-mono tabular-nums text-teal-900 dark:text-teal-200" dir="ltr">
                {fmtTruncMoney(summary.totalDreamParkShare)}
              </td>
            </tr>
          </tfoot>
        </table>
      </div>
    </section>
  );
}
