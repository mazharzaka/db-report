'use client';

import React from 'react';
import { fmtMoney } from '../charts';
import type { RestaurantBranchRow, CalcMode } from './matrixConstants';

interface RestaurantMatrixRowsProps {
  effectiveGranularity: 'summary' | 'month' | 'day';
  restaurantData: {
    summaryBranches: RestaurantBranchRow[];
    monthGroups: { monthKey: string; monthLabel: string; food: number; beverage: number; other: number; total: number; cash: number; visa: number; cobone: number; cl: number; branches: RestaurantBranchRow[] }[];
    dayGroups: { date: string; food: number; beverage: number; other: number; total: number; cash: number; visa: number; cobone: number; cl: number; branches: RestaurantBranchRow[] }[];
  } | null;
  restaurantColumns?: RestaurantBranchRow[];
  paginatedDayGroups: { date: string; food: number; beverage: number; other: number; total: number; cash: number; visa: number; cobone: number; cl: number; branches: RestaurantBranchRow[] }[];
  totalTableCols: number;
  calcMode: CalcMode;
  // Backward compatibility optional props
  expandedMonths?: Set<string>;
  expandedDays?: Set<string>;
  allDaysExpanded?: boolean;
  handleToggleMonth?: (monthKey: string) => void;
  handleToggleDay?: (date: string) => void;
}

export const RestaurantMatrixRows = React.memo(function RestaurantMatrixRows({
  restaurantData,
  restaurantColumns = [],
  totalTableCols,
}: RestaurantMatrixRowsProps) {
  const rowsList =
    restaurantColumns.length > 0
      ? restaurantColumns
      : restaurantData?.summaryBranches || [];
  if (rowsList.length === 0) {
    return (
      <tr>
        <td
          colSpan={totalTableCols}
          className="py-12 text-center text-slate-500 text-sm font-sans font-medium"
        >
          لا توجد بيانات مطاعم للفترة المحددة
        </td>
      </tr>
    );
  }

  const fmt = (v: number) => fmtMoney(v);

  return (
    <>
      {rowsList.map((b, idx) => {
        const isEvenRow = idx % 2 === 0;
        const varianceVal = Number(b.variance) || 0;
        const varianceCls =
          Math.abs(varianceVal) >= 0.01
            ? 'text-amber-700 dark:text-amber-300 font-bold'
            : 'text-slate-500 dark:text-zinc-400';

        return (
          <tr
            key={`rest_row_${b.branchCode}`}
            className={`border-b border-slate-200/80 dark:border-zinc-800/80 transition-colors ${
              isEvenRow
                ? 'bg-white dark:bg-zinc-900'
                : 'bg-slate-50/70 dark:bg-zinc-800/30'
            } hover:bg-rose-50/40 dark:hover:bg-rose-950/20`}
          >
            {/* 1. Name */}
            <td className="sticky right-0 z-10 px-4 py-3.5 text-right font-sans text-[15px] font-bold text-slate-800 dark:text-zinc-100 min-w-[205px] whitespace-nowrap bg-white dark:bg-zinc-900 border-e-2 border-slate-200 dark:border-zinc-800 shadow-[1px_0_0_0_rgba(0,0,0,0.05)]">
              <div className="flex items-center justify-between gap-2">
                <span className={b.isActive ? '' : 'text-slate-400 dark:text-zinc-500'}>
                  {b.displayName || b.name}
                </span>
                <span
                  className={`inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-bold ${
                    b.isActive
                      ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-500/20 dark:text-emerald-300'
                      : 'bg-slate-100 text-slate-500 dark:bg-zinc-800 dark:text-zinc-400'
                  }`}
                >
                  {b.isActive ? 'نشط' : 'غير نشط'}
                </span>
              </div>
            </td>
            {/* 2. Food */}
            <td className="px-3.5 py-3.5 text-left font-mono text-[15px] font-semibold tabular-nums whitespace-nowrap border-e border-slate-200/60 dark:border-zinc-800/60 text-slate-700 dark:text-zinc-300">
              {fmt(b.food || 0)}
            </td>
            {/* 3. Beverage */}
            <td className="px-3.5 py-3.5 text-left font-mono text-[15px] font-semibold tabular-nums whitespace-nowrap border-e border-slate-200/60 dark:border-zinc-800/60 text-slate-700 dark:text-zinc-300">
              {fmt(b.beverage || 0)}
            </td>
            {/* 4. Other */}
            <td className="px-3.5 py-3.5 text-left font-mono text-[15px] font-semibold tabular-nums whitespace-nowrap border-e border-slate-200/60 dark:border-zinc-800/60 text-slate-700 dark:text-zinc-300">
              {fmt(b.other || 0)}
            </td>
            {/* 5. Service */}
            <td className="px-3.5 py-3.5 text-left font-mono text-[15px] font-semibold tabular-nums whitespace-nowrap border-e border-slate-200/60 dark:border-zinc-800/60 text-slate-700 dark:text-zinc-300">
              {fmt(b.serviceCharge || 0)}
            </td>
            {/* 6. VAT */}
            <td className="px-3.5 py-3.5 text-left font-mono text-[15px] font-semibold tabular-nums whitespace-nowrap border-e border-slate-200/60 dark:border-zinc-800/60 text-slate-700 dark:text-zinc-300">
              {fmt(b.salesTax || 0)}
            </td>
            {/* 7. Total */}
            <td className="px-4 py-3.5 text-left font-mono text-base font-extrabold tabular-nums whitespace-nowrap bg-rose-50/70 text-rose-950 dark:text-rose-100 dark:bg-rose-500/20 border-e-2 border-rose-300 dark:border-rose-700">
              {fmt(b.total || 0)}
            </td>
            {/* 8. Cash */}
            <td className="px-3.5 py-3.5 text-left font-mono text-[15px] font-bold tabular-nums whitespace-nowrap bg-emerald-50/50 text-emerald-900 dark:bg-emerald-500/10 dark:text-emerald-300 border-e border-slate-200 dark:border-zinc-800">
              {fmt(b.cash || 0)}
            </td>
            {/* 9. Discount */}
            <td className="px-3.5 py-3.5 text-left font-mono text-[15px] font-semibold tabular-nums whitespace-nowrap text-rose-700 dark:text-rose-300 border-e border-slate-200 dark:border-zinc-800">
              {fmt(b.discount || 0)}
            </td>
            {/* 10. C/L */}
            <td className="px-3.5 py-3.5 text-left font-mono text-[15px] font-bold tabular-nums whitespace-nowrap bg-amber-50/50 text-amber-900 dark:bg-amber-500/10 dark:text-amber-300 border-e border-slate-200 dark:border-zinc-800">
              {fmt(b.cl || 0)}
            </td>
            {/* 11. Visa */}
            <td className="px-3.5 py-3.5 text-left font-mono text-[15px] font-bold tabular-nums whitespace-nowrap bg-blue-50/50 text-blue-900 dark:bg-blue-500/10 dark:text-blue-300 border-e border-slate-200 dark:border-zinc-800">
              {fmt(b.visa || 0)}
            </td>
            {/* 12. Vodafone Cash */}
            <td className="px-3.5 py-3.5 text-left font-mono text-[15px] font-bold tabular-nums whitespace-nowrap bg-red-50/50 text-red-900 dark:bg-red-500/10 dark:text-red-300 border-e border-slate-200 dark:border-zinc-800">
              {fmt(b.vodafoneCash || 0)}
            </td>
            {/* 13. Cobone */}
            <td className="px-3.5 py-3.5 text-left font-mono text-[15px] font-bold tabular-nums whitespace-nowrap bg-purple-50/50 text-purple-900 dark:bg-purple-500/10 dark:text-purple-300 border-e border-slate-200 dark:border-zinc-800">
              {fmt(b.cobone || 0)}
            </td>
            {/* 14. -/+ */}
            <td
              className={`px-3.5 py-3.5 text-left font-mono text-[15px] tabular-nums whitespace-nowrap ${varianceCls}`}
            >
              {fmt(varianceVal)}
            </td>
          </tr>
        );
      })}
    </>
  );
});
