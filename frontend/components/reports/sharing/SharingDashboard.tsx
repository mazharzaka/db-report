'use client';

import React, { useCallback, useEffect, useState } from 'react';
import {
  Handshake,
  RefreshCw,
  AlertCircle,
  Wallet,
  Percent,
  Building2,
  Receipt,
} from 'lucide-react';
import { ThemeToggle } from '@/components/dashboard/ThemeToggle';
import { FinancialDatePicker } from '@/components/ui/FinancialDatePicker';
import type { SharingReportResponse } from '@/types/sharing';
import { SharingSalesTable, fmtTruncMoney } from './SharingSalesTable';
import { SharingBlock1Table } from './SharingBlock1Table';
import { SharingSecondarySections } from './SharingSecondarySections';

function getTodayYmd(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function getYesterdayYmd(): string {
  const d = new Date();
  d.setDate(d.getDate() - 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

const EMPTY_DATA: SharingReportResponse = {
  success: true,
  meta: {
    startDate: '',
    endDate: '',
    executionTimeMs: 0,
    precision: 'DECIMAL(18,6)',
    roundingRule: 'trunc_2_decimals',
  },
  summary: {
    totalGrossSales: 0,
    totalActivityTax: 0,
    totalNetSales: 0,
    totalFixedDeductions: 0,
    totalPartnerShare: 0,
    totalDreamParkShare: 0,
  },
  records: [],
  secondarySections: {
    horrorCastle: { title: 'قلعة الرعب', status: 'placeholder', notes: '', items: [] },
    contracts: [],
    terms: [],
  },
};

export function SharingDashboard() {
  const [startDate, setStartDate] = useState<string>(getYesterdayYmd);
  const [endDate, setEndDate] = useState<string>(getTodayYmd);
  const [data, setData] = useState<SharingReportResponse>(EMPTY_DATA);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  const fetchReport = useCallback(
    async (sDate: string, eDate: string, bypassCache = false) => {
      setLoading(true);
      setError(null);
      try {
        const params = new URLSearchParams({
          startDate: sDate,
          endDate: eDate,
        });
        if (bypassCache) params.set('bypassCache', 'true');

        const res = await fetch(`/api/reports/sharing?${params.toString()}`);
        if (!res.ok) {
          throw new Error(`تعذر تحميل تقرير الشيرنج (HTTP ${res.status})`);
        }
        const json = (await res.json()) as SharingReportResponse;
        setData(json);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'حدث خطأ أثناء تحميل البيانات');
      } finally {
        setLoading(false);
      }
    },
    []
  );

  useEffect(() => {
    fetchReport(startDate, endDate, false);
  }, [startDate, endDate, fetchReport]);

  const { summary } = data;

  return (
    <div className="min-h-screen bg-slate-50/70 pb-12 dark:bg-[#09090b]" dir="rtl">
      {/* Top Teal Accent Header */}
      <header className="sticky top-0 z-30 border-b border-teal-200/70 bg-white/90 backdrop-blur-md dark:border-teal-900/40 dark:bg-[#0c0c0e]/90">
        <div className="mx-auto flex max-w-[1600px] flex-col gap-4 px-4 py-4 sm:px-6 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex items-center gap-3.5">
            <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-[#0d9488] text-white shadow-lg shadow-teal-500/30">
              <Handshake className="h-6 w-6" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-lg font-black tracking-tight text-slate-900 dark:text-white sm:text-xl">
                  شيرنج / Accruals — الأنشطة المشتركة
                </h1>
                <span className="rounded-md bg-teal-100 px-2 py-0.5 font-mono text-[11px] font-bold text-teal-800 dark:bg-teal-950/60 dark:text-teal-300">
                  Sharing
                </span>
              </div>
              <p className="mt-0.5 text-xs text-slate-500 dark:text-zinc-400">
                متابعة المبيعات، الضريبة، الخصومات الثابتة، وصافي حصة الشركاء ودريم بارك (معزول عن القطاعات 1-6)
              </p>
            </div>
          </div>

          {/* Controls */}
          <div className="flex flex-wrap items-center gap-2.5">
            <FinancialDatePicker
              startDate={startDate}
              endDate={endDate}
              onChange={(s, e) => {
                setStartDate(s);
                setEndDate(e);
              }}
            />
            <button
              type="button"
              onClick={() => fetchReport(startDate, endDate, true)}
              disabled={loading}
              className="inline-flex h-10 items-center gap-2 rounded-xl bg-[#0d9488] px-4 text-xs font-bold text-white shadow-sm transition hover:bg-teal-700 disabled:opacity-60"
            >
              <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
              <span>تحديث البيانات</span>
            </button>
            <ThemeToggle />
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-[1600px] space-y-6 px-4 pt-6 sm:px-6">
        {error && (
          <div className="flex items-center gap-3 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs font-bold text-rose-700 dark:border-rose-900/50 dark:bg-rose-950/30 dark:text-rose-300">
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {/* Core KPI Strip */}
        <section className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <div className="rounded-2xl border border-teal-200/80 bg-white p-4 shadow-sm dark:border-teal-900/40 dark:bg-zinc-900/80">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-slate-500 dark:text-zinc-400">
                إجمالي مبيعات الأنشطة
              </span>
              <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-teal-50 text-teal-700 dark:bg-teal-950/50 dark:text-teal-300">
                <Receipt className="h-4 w-4" />
              </span>
            </div>
            <div
              className="mt-2 font-mono tabular-nums text-xl font-black text-slate-900 dark:text-white"
              dir="ltr"
            >
              {fmtTruncMoney(summary.totalGrossSales)}
            </div>
          </div>

          <div className="rounded-2xl border border-teal-200/80 bg-white p-4 shadow-sm dark:border-teal-900/40 dark:bg-zinc-900/80">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-slate-500 dark:text-zinc-400">
                صافي المبيعات بعد الضريبة
              </span>
              <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-teal-50 text-teal-700 dark:bg-teal-950/50 dark:text-teal-300">
                <Percent className="h-4 w-4" />
              </span>
            </div>
            <div
              className="mt-2 font-mono tabular-nums text-xl font-black text-slate-900 dark:text-white"
              dir="ltr"
            >
              {fmtTruncMoney(summary.totalNetSales)}
            </div>
          </div>

          <div className="rounded-2xl border border-teal-200/80 bg-white p-4 shadow-sm dark:border-teal-900/40 dark:bg-zinc-900/80">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-slate-500 dark:text-zinc-400">
                إجمالي حصة الشركاء
              </span>
              <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-teal-50 text-teal-700 dark:bg-teal-950/50 dark:text-teal-300">
                <Wallet className="h-4 w-4" />
              </span>
            </div>
            <div
              className="mt-2 font-mono tabular-nums text-xl font-black text-teal-700 dark:text-teal-400"
              dir="ltr"
            >
              {fmtTruncMoney(summary.totalPartnerShare)}
            </div>
          </div>

          <div className="rounded-2xl border border-teal-300 bg-teal-600 p-4 text-white shadow-md shadow-teal-500/20 dark:border-teal-700 dark:bg-teal-700">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-teal-50">
                صافي حصة دريم بارك
              </span>
              <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-white/20 text-white">
                <Building2 className="h-4 w-4" />
              </span>
            </div>
            <div
              className="mt-2 font-mono tabular-nums text-xl font-black text-white"
              dir="ltr"
            >
              {fmtTruncMoney(summary.totalDreamParkShare)}
            </div>
          </div>
        </section>

        {/* Block 1 (A:J): Daily & Monthly Summary Table + Standalone Excel Export */}
        <SharingBlock1Table
          block1={data.block1}
          startDate={startDate}
          endDate={endDate}
          loading={loading}
        />

        {/* Primary Centerpiece: Main Sales & Sharing Table */}
        <SharingSalesTable
          records={data.records}
          summary={data.summary}
          loading={loading}
        />

        {/* Separate Secondary Sections: قلعة الرعب, العقود, الشروط */}
        <SharingSecondarySections sections={data.secondarySections} />
      </main>
    </div>
  );
}
