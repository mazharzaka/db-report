'use client';

import React, { useCallback, useEffect, useState } from 'react';
import {
  Handshake,
  RefreshCw,
  AlertCircle,
  Wallet,
  Scale,
  Building2,
  ChevronLeft,
} from 'lucide-react';
import { ThemeToggle } from '@/components/dashboard/ThemeToggle';
import { FinancialDatePicker } from '@/components/ui/FinancialDatePicker';
import type { SharingReportResponse } from '@/types/sharing';
import { fmtTruncMoney } from './SharingSalesTable';
import { SharingBlock1Table } from './SharingBlock1Table';
import { ItemSalesGroupPanel } from '@/components/reports/ItemSalesGroupPanel';

function getTodayYmd(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function getMonthStartYmd(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  return `${y}-${m}-01`;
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
  const [startDate, setStartDate] = useState<string>(getMonthStartYmd);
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
    <div
      className="relative min-h-screen bg-slate-50 text-slate-900 selection:bg-sky-500/20 selection:text-sky-700 dark:bg-[#09090b] dark:text-white dark:selection:bg-sky-400/20 dark:selection:text-sky-300"
      dir="rtl"
    >
      {/* Institutional Dream Park Background Watermark */}
      <div className="pointer-events-none fixed inset-0 z-0 flex items-center justify-center overflow-hidden opacity-[0.03] select-none print:opacity-[0.05] dark:opacity-[0.035]">
        <img
          src="/dreampark-logo.png"
          alt=""
          className="w-[740px] max-w-[85vw] object-contain filter grayscale contrast-150"
        />
      </div>

      <div className="relative z-10 mx-auto max-w-[1680px] space-y-6 p-4 sm:p-6 lg:p-8">
        {/* ---------- Header ---------- */}
        <header className="space-y-4">
          <div className="flex items-center justify-between">
            <nav
              className="flex items-center gap-1.5 text-sm text-slate-500 dark:text-zinc-400"
              aria-label="breadcrumb"
            >
              <span className="font-medium text-slate-700 dark:text-zinc-300">
                منظومة العمليات والتحليلات
              </span>
              <ChevronLeft className="h-3.5 w-3.5" />
              <span className="font-bold text-sky-600 dark:text-sky-400">
                الشيرنج 2026
              </span>
              <span className="rounded-full bg-sky-100 px-2 py-0.5 font-mono text-[11px] font-bold text-sky-700 dark:bg-sky-950/60 dark:text-sky-300">
                Sharing
              </span>
            </nav>

            <div className="flex items-center gap-2 print:hidden">
              <ThemeToggle />
            </div>
          </div>

          {/* Top Hero Banner Panel (Sky / Baby Blue Identity) */}
          <div className="relative overflow-hidden rounded-2xl border border-sky-200/80 bg-gradient-to-l from-sky-100/70 via-white to-sky-50/50 p-5 shadow-sm backdrop-blur-md transition-all duration-300 dark:border-sky-900/50 dark:from-sky-950/50 dark:via-zinc-900/80 dark:to-zinc-900/60 sm:p-6">
            <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
              <div className="flex items-center gap-3.5">
                <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-white/90 p-1.5 shadow-sm ring-1 ring-sky-900/10 dark:bg-zinc-900/90 dark:ring-sky-400/20">
                  <img
                    src="/dreampark-logo.png"
                    alt="Dream Park"
                    className="h-full w-auto object-contain drop-shadow"
                  />
                </div>
                <div>
                  <div className="flex flex-wrap items-center gap-2.5">
                    <h1 className="text-2xl font-extrabold tracking-tight text-slate-900 dark:text-white sm:text-3xl">
                      إيرادات ومبيعات الشيرنج
                    </h1>
                    <div className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-2.5 py-1 text-xs font-bold text-white shadow-2xs dark:bg-sky-500 dark:text-slate-950">
                      <Handshake className="h-4 w-4" />
                      <span>الأنشطة المشتركة</span>
                      <span className="font-mono text-[10px] opacity-85">(Accruals)</span>
                    </div>
                  </div>
                  <p className="mt-1 text-xs font-medium text-slate-600 dark:text-zinc-300 sm:text-sm">
                    متابعة المبيعات اليومية، الضريبة، وصافي حصة الشركاء ودريم بارك
                  </p>
                </div>
              </div>

              {/* Date Filter & Refresh Controls */}
              <div className="flex flex-wrap items-center gap-2 print:hidden">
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
                  title="تحديث البيانات"
                  className="inline-flex h-10 items-center gap-1.5 rounded-lg bg-sky-600 px-4 text-xs font-bold text-white shadow-sm shadow-sky-500/20 transition hover:bg-sky-700 active:scale-95 disabled:opacity-50 dark:bg-sky-500 dark:text-slate-950 dark:hover:bg-sky-400"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
                  <span>تحديث</span>
                </button>
              </div>
            </div>
          </div>
        </header>

        {/* ---------- Error Alert ---------- */}
        {error && (
          <div
            role="alert"
            className="flex items-center gap-3 rounded-2xl border border-rose-200 bg-rose-50 p-4 text-sm font-medium text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300"
          >
            <AlertCircle className="h-5 w-5 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {/* ---------- Section 1: 4 Core KPI Summary Cards ---------- */}
        <section className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4 break-inside-avoid">
          {/* Card 1: إجمالي المبيعات */}
          <div className="flex flex-col justify-between rounded-xl border border-t-2 border-sky-200/80 border-t-sky-500 bg-sky-50/40 p-5 shadow-sm ring-1 ring-sky-500/10 backdrop-blur-md transition hover:border-sky-300 dark:border-sky-900/50 dark:border-t-sky-400 dark:bg-sky-950/20 dark:ring-sky-400/10">
            <div className="flex items-start justify-between">
              <div>
                <span className="text-sm font-bold text-slate-800 dark:text-zinc-100">
                  إجمالي المبيعات
                </span>
                <p className="mt-0.5 text-xs text-slate-500 dark:text-zinc-400">
                  Gross Sales (شامل الضريبة)
                </p>
              </div>
              <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-sky-500/15 text-sky-600 shadow-2xs dark:bg-sky-500/20 dark:text-sky-400">
                <span className="text-sm font-black tracking-tight select-none" aria-hidden="true">
                  ج.م
                </span>
              </div>
            </div>

            <div className="mt-4 flex items-baseline justify-between gap-2">
              <div
                className="font-mono text-2xl font-extrabold tracking-tight tabular-nums text-zinc-900 dark:text-white sm:text-3xl"
                dir="ltr"
              >
                {fmtTruncMoney(summary.totalGrossSales)}
              </div>
              <span className="rounded-full bg-sky-100 px-2.5 py-0.5 text-xs font-semibold text-sky-700 dark:bg-sky-900/50 dark:text-sky-300">
                الإجمالي
              </span>
            </div>

            <div className="mt-3 flex items-center justify-between border-t border-sky-100/80 pt-2.5 text-xs text-slate-500 dark:border-sky-900/40 dark:text-zinc-400">
              <span>إجمالي الـ 6 أنشطة</span>
              <span className="font-mono tabular-nums" dir="ltr">
                {startDate} → {endDate}
              </span>
            </div>
          </div>

          {/* Card 2: صافي المبيعات بعد الضريبة */}
          <div className="flex flex-col justify-between rounded-xl border border-t-2 border-emerald-200/80 border-t-emerald-500 bg-emerald-50/50 p-5 shadow-sm ring-1 ring-emerald-500/10 backdrop-blur-md transition hover:border-emerald-300 dark:border-emerald-900/40 dark:border-t-emerald-400 dark:bg-emerald-950/20 dark:ring-emerald-400/10">
            <div className="flex items-start justify-between">
              <div>
                <span className="text-sm font-bold text-slate-800 dark:text-zinc-100">
                  صافي المبيعات بعد الضريبة
                </span>
                <p className="mt-0.5 text-xs text-slate-500 dark:text-zinc-400">
                  Net Sales (Total - Tax)
                </p>
              </div>
              <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-emerald-500/10 text-emerald-600 shadow-2xs dark:bg-emerald-500/20 dark:text-emerald-400">
                <Scale className="h-5 w-5" />
              </div>
            </div>

            <div className="mt-4 flex items-baseline justify-between gap-2">
              <div
                className="font-mono text-2xl font-extrabold tracking-tight tabular-nums text-zinc-900 dark:text-white sm:text-3xl"
                dir="ltr"
              >
                {fmtTruncMoney(summary.totalNetSales)}
              </div>
              <span className="rounded-full bg-emerald-100/80 px-2.5 py-0.5 text-xs font-semibold text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300">
                صافي
              </span>
            </div>

            <div className="mt-3 flex items-center justify-between border-t border-emerald-100/80 pt-2.5 text-xs text-slate-500 dark:border-emerald-900/30 dark:text-zinc-400">
              <span>إجمالي الضريبة المخصومة</span>
              <span className="font-mono tabular-nums" dir="ltr">
                {fmtTruncMoney(summary.totalActivityTax)}
              </span>
            </div>
          </div>

          {/* Card 3: حصة الشركاء */}
          <div className="flex flex-col justify-between rounded-xl border border-t-2 border-amber-200/80 border-t-amber-500 bg-amber-50/50 p-5 shadow-sm ring-1 ring-amber-500/10 backdrop-blur-md transition hover:border-amber-300 dark:border-amber-900/40 dark:border-t-amber-400 dark:bg-amber-950/20 dark:ring-amber-400/10">
            <div className="flex items-start justify-between">
              <div>
                <span className="text-sm font-bold text-slate-800 dark:text-zinc-100">
                  حصة الشركاء
                </span>
                <p className="mt-0.5 text-xs text-slate-500 dark:text-zinc-400">
                  Total Partner Share
                </p>
              </div>
              <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-amber-500/10 text-amber-600 shadow-2xs dark:bg-amber-500/20 dark:text-amber-400">
                <Wallet className="h-5 w-5" />
              </div>
            </div>

            <div className="mt-4 flex items-baseline justify-between gap-2">
              <div
                className="font-mono text-2xl font-extrabold tracking-tight tabular-nums text-zinc-900 dark:text-white sm:text-3xl"
                dir="ltr"
              >
                {fmtTruncMoney(summary.totalPartnerShare)}
              </div>
              <span className="rounded-full bg-amber-100/80 px-2.5 py-0.5 text-xs font-semibold text-amber-700 dark:bg-amber-900/40 dark:text-amber-300">
                الشركاء
              </span>
            </div>

            <div className="mt-3 flex items-center justify-between border-t border-amber-100/80 pt-2.5 text-xs text-slate-500 dark:border-amber-900/30 dark:text-zinc-400">
              <span>مستحقات الشركاء وفق العقود</span>
              <span className="font-mono tabular-nums">
                {summary.totalGrossSales > 0
                  ? `${((summary.totalPartnerShare / summary.totalGrossSales) * 100).toFixed(1)}%`
                  : '0.0%'}
              </span>
            </div>
          </div>

          {/* Card 4: حصة دريم بارك */}
          <div className="flex flex-col justify-between rounded-xl border border-t-2 border-sky-300/90 border-t-sky-600 bg-sky-100/60 p-5 shadow-sm ring-1 ring-sky-500/15 backdrop-blur-md transition hover:border-sky-400 dark:border-sky-800/70 dark:border-t-sky-400 dark:bg-sky-950/35 dark:ring-sky-400/15">
            <div className="flex items-start justify-between">
              <div>
                <span className="text-sm font-bold text-slate-800 dark:text-zinc-100">
                  حصة دريم بارك
                </span>
                <p className="mt-0.5 text-xs text-slate-500 dark:text-zinc-400">
                  Net Dream Park Share
                </p>
              </div>
              <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-sky-600 text-white shadow-2xs dark:bg-sky-500 dark:text-slate-950">
                <Building2 className="h-5 w-5" />
              </div>
            </div>

            <div className="mt-4 flex items-baseline justify-between gap-2">
              <div
                className="font-mono text-2xl font-extrabold tracking-tight tabular-nums text-sky-950 dark:text-white sm:text-3xl"
                dir="ltr"
              >
                {fmtTruncMoney(summary.totalDreamParkShare)}
              </div>
              <span className="rounded-full bg-sky-200/80 px-2.5 py-0.5 text-xs font-semibold text-sky-900 dark:bg-sky-900/60 dark:text-sky-200">
                دريم بارك
              </span>
            </div>

            <div className="mt-3 flex items-center justify-between border-t border-sky-200/70 pt-2.5 text-xs text-slate-600 dark:border-sky-900/50 dark:text-zinc-300">
              <span>صافي عائد دريم بارك</span>
              <span className="font-mono tabular-nums">
                {summary.totalGrossSales > 0
                  ? `${((summary.totalDreamParkShare / summary.totalGrossSales) * 100).toFixed(1)}%`
                  : '0.0%'}
              </span>
            </div>
          </div>
        </section>

        {/* ---------- Section 2: Main Daily Sharing Table ---------- */}
        <SharingBlock1Table
          block1={data.block1}
          startDate={startDate}
          endDate={endDate}
          loading={loading}
        />

        {/* ---------- Section 3: Item Sales Group ---------- */}
        <ItemSalesGroupPanel
          startDate={startDate}
          endDate={endDate}
          scope="sharing"
        />
      </div>
    </div>
  );
}