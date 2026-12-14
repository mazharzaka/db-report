'use client';

import React from 'react';
import type { ZooCalcMode, ZooPromotionRow, ZooPromotionSummaryRow } from '@/types/zoo';

export function fmtTruncMoney(val: number): string {
  const n = Number(val) || 0;
  const truncated = Math.trunc(n * 100) / 100;
  return truncated.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

const EMPTY_TOTALS: ZooPromotionSummaryRow = {
  cashDreamPark: 0,
  cashZoo: 0,
  grossRevenue: 0,
  vatDreamPark: 0,
  vatZoo: 0,
  vatTotal: 0,
  netDreamPark: 0,
  netZoo: 0,
  netTotal: 0,
};

const MODE_LABELS: Record<
  ZooCalcMode,
  {
    subtitle: string;
    colDream: string;
    colZoo: string;
    colTotal: string;
  }
> = {
  gross: {
    subtitle: 'الإجمالي الشامل (Gross Cash)',
    colDream: 'كاش دريم بارك (Gross)',
    colZoo: 'كاش زو (Gross)',
    colTotal: 'إجمالي الكاش الشامل (Total Gross)',
  },
  vat: {
    subtitle: 'ضريبة القيمة المضافة (VAT 14/114)',
    colDream: 'ضريبة دريم بارك (VAT)',
    colZoo: 'ضريبة زو (VAT)',
    colTotal: 'إجمالي الضريبة (Total VAT)',
  },
  net: {
    subtitle: 'صافي الإيراد (Net Revenue)',
    colDream: 'صافي دريم بارك (Net)',
    colZoo: 'صافي زو (Net)',
    colTotal: 'إجمالي الصافي (Total Net)',
  },
};

function pickModeValues(
  row: ZooPromotionRow | ZooPromotionSummaryRow,
  mode: ZooCalcMode
): { dream: number; zoo: number; total: number } {
  if (mode === 'vat') {
    return {
      dream: row?.vatDreamPark ?? 0,
      zoo: row?.vatZoo ?? 0,
      total: row?.vatTotal ?? 0,
    };
  }
  if (mode === 'net') {
    return {
      dream: row?.netDreamPark ?? 0,
      zoo: row?.netZoo ?? 0,
      total: row?.netTotal ?? 0,
    };
  }
  return {
    dream: row?.cashDreamPark ?? 0,
    zoo: row?.cashZoo ?? 0,
    total: row?.grossRevenue ?? 0,
  };
}

interface ZooPromotionTableProps {
  rows: ZooPromotionRow[];
  totals: ZooPromotionSummaryRow;
  calcMode: ZooCalcMode;
  loading?: boolean;
}

export function ZooPromotionTable({
  rows,
  totals,
  calcMode,
  loading = false,
}: ZooPromotionTableProps) {
  const safeRows = Array.isArray(rows) ? rows : [];
  const safeTotals = totals ?? EMPTY_TOTALS;
  const labels = MODE_LABELS[calcMode] ?? MODE_LABELS.gross;
  const totalVals = pickModeValues(safeTotals, calcMode);

  return (
    <div className="overflow-hidden rounded-2xl border border-[#D4B89B]/70 bg-white/90 shadow-sm backdrop-blur-md dark:border-[#5C3A21]/60 dark:bg-zinc-900/80">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#E5D3C0]/80 bg-[#FBF6F0]/80 px-5 py-3.5 dark:border-[#5C3A21]/50 dark:bg-[#2A1A10]/40">
        <div>
          <h2 className="text-base font-extrabold text-slate-900 dark:text-zinc-100">
            جدول الإيرادات اليومية — دريم زو (Dream Zoo)
          </h2>
          <p className="text-xs text-slate-500 dark:text-zinc-400">
            كاش السيستم فقط • {labels.subtitle}
          </p>
        </div>
        <span className="rounded-lg bg-[#EFE2D3] px-2.5 py-1 font-mono text-[11px] font-bold text-[#6B4226] dark:bg-[#3B2416] dark:text-[#D9B08C]">
          Read-Only • DECIMAL(18,6) • Math.trunc
        </span>
      </div>

      <div className="border-b border-[#E5D3C0]/70 bg-[#F5ECE2]/60 px-5 py-2.5 text-xs font-semibold text-[#5C3A21] dark:border-[#5C3A21]/40 dark:bg-[#24160D]/60 dark:text-[#E6C7A8]">
        <span className="font-extrabold">معادلة الاحتساب: </span>
        <span className="font-mono">
          توزيع الأكواد (228: 10/20 | 204: 5/15 | 227: 10/15) • VAT = Gross × 14/114 • Net = Gross - VAT
        </span>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full min-w-[680px] border-collapse text-right text-sm">
          <thead>
            <tr className="border-b border-[#D4B89B]/70 bg-[#F5ECE2] text-xs font-extrabold text-[#4A2C18] dark:border-[#5C3A21]/60 dark:bg-[#2E1C11]/70 dark:text-[#E6C7A8]">
              <th className="px-4 py-3.5">التاريخ</th>
              <th className="px-4 py-3.5 text-left font-mono">{labels.colDream}</th>
              <th className="px-4 py-3.5 text-left font-mono">{labels.colZoo}</th>
              <th className="px-4 py-3.5 text-left font-mono">{labels.colTotal}</th>
            </tr>
          </thead>

          <tbody className="divide-y divide-slate-100 dark:divide-zinc-800/70">
            {loading ? (
              <tr>
                <td colSpan={4} className="px-4 py-10 text-center text-sm text-slate-500 dark:text-zinc-400">
                  جاري تحميل بيانات دريم زو...
                </td>
              </tr>
            ) : safeRows.length === 0 ? (
              <tr>
                <td colSpan={4} className="px-4 py-10 text-center text-sm text-slate-500 dark:text-zinc-400">
                  لا توجد حركات كاش مسجلة في الفترة المحددة.
                </td>
              </tr>
            ) : (
              safeRows.map((r) => {
                const vals = pickModeValues(r, calcMode);
                return (
                  <tr
                    key={r.date}
                    className="transition-colors hover:bg-[#FBF6F0] dark:hover:bg-[#2A1A10]/30"
                  >
                    <td className="px-4 py-3 font-mono text-xs font-semibold text-slate-700 dark:text-zinc-300">
                      {r.date}
                    </td>
                    <td className="px-4 py-3 text-left font-mono text-base font-extrabold text-slate-900 dark:text-white">
                      {fmtTruncMoney(vals.dream)}
                    </td>
                    <td className="px-4 py-3 text-left font-mono text-base font-extrabold text-[#6B4226] dark:text-[#E6C7A8]">
                      {fmtTruncMoney(vals.zoo)}
                    </td>
                    <td className="px-4 py-3 text-left font-mono text-base font-black text-[#4A2C18] dark:text-[#F3E2D0]">
                      {fmtTruncMoney(vals.total)}
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>

          <tfoot>
            <tr className="border-t-2 border-[#C8A682]/80 bg-[#EAD9C7] font-black text-[#3D2414] dark:border-[#6B4226]/70 dark:bg-[#3B2416] dark:text-[#F3E2D0]">
              <td className="px-4 py-3.5">TOTAL</td>
              <td className="px-4 py-3.5 text-left font-mono text-lg">{fmtTruncMoney(totalVals.dream)}</td>
              <td className="px-4 py-3.5 text-left font-mono text-lg">{fmtTruncMoney(totalVals.zoo)}</td>
              <td className="px-4 py-3.5 text-left font-mono text-lg">{fmtTruncMoney(totalVals.total)}</td>
            </tr>
          </tfoot>
        </table>
      </div>
    </div>
  );
}
