'use client';

import React, { useCallback, useEffect, useState } from 'react';
import {
  RefreshCw,
  AlertCircle,
  Wallet,
  Scale,
  Building2,
  ChevronLeft,
  Download,
  TrendingUp,
} from 'lucide-react';
import { ThemeToggle } from '@/components/dashboard/ThemeToggle';
import { FinancialDatePicker } from '@/components/ui/FinancialDatePicker';
import type { ZooCalcMode, ZooReportResponse } from '@/types/zoo';
import { ZooEmblem } from './ZooEmblem';
import { ZooPromotionTable, fmtTruncMoney } from './ZooPromotionTable';
import { exportZooPromotionToExcel } from './zooExcelExport';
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

const EMPTY_SUMMARY = {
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

const EMPTY_DATA: ZooReportResponse = {
  success: true,
  meta: {
    startDate: '',
    endDate: '',
    executionTimeMs: 0,
    precision: 'DECIMAL(18,6)',
    roundingRule: 'trunc_2_decimals',
  },
  table1: {
    rows: [],
    totals: { ...EMPTY_SUMMARY },
  },
};

export function ZooDashboard() {
  const [startDate, setStartDate] = useState<string>(getMonthStartYmd);
  const [endDate, setEndDate] = useState<string>(getTodayYmd);
  const [data, setData] = useState<ZooReportResponse>(EMPTY_DATA);
  const [calcMode, setCalcMode] = useState<ZooCalcMode>('gross');
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [exporting, setExporting] = useState<boolean>(false);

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

        const res = await fetch(`/api/reports/zoo?${params.toString()}`);
        if (!res.ok) {
          throw new Error(`تعذر تحميل تقرير Dream Zoo (HTTP ${res.status})`);
        }
        const json = (await res.json()) as ZooReportResponse;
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

  const handleExport = async () => {
    setExporting(true);
    try {
      await exportZooPromotionToExcel(data, calcMode);
    } finally {
      setExporting(false);
    }
  };

  const table1 = data?.table1;
  const safeRows = Array.isArray(table1?.rows) ? table1.rows : [];
  const totals = table1?.totals ?? EMPTY_SUMMARY;

  const activeDreamTotal =
    calcMode === 'vat'
      ? totals.vatDreamPark ?? 0
      : calcMode === 'net'
        ? totals.netDreamPark ?? 0
        : totals.cashDreamPark ?? 0;

  const activeZooTotal =
    calcMode === 'vat'
      ? totals.vatZoo ?? 0
      : calcMode === 'net'
        ? totals.netZoo ?? 0
        : totals.cashZoo ?? 0;

  const activeGrandTotal =
    calcMode === 'vat'
      ? totals.vatTotal ?? 0
      : calcMode === 'net'
        ? totals.netTotal ?? 0
        : totals.grossRevenue ?? 0;

  const modeTitle =
    calcMode === 'vat' ? 'ضريبة 14/114' : calcMode === 'net' ? 'الصافي' : 'الشامل';

  return (
    <div
      className="relative min-h-screen bg-slate-50 text-slate-900 selection:bg-[#8B5A2B]/20 selection:text-[#6B4226] dark:bg-[#09090b] dark:text-white dark:selection:bg-[#C89B6E]/20 dark:selection:text-[#E6C7A8]"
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
              <span className="font-bold text-[#8B5A2B] dark:text-[#D9B08C]">
                دريم زو
              </span>
              <span className="rounded-full bg-[#EFE2D3] px-2 py-0.5 font-mono text-[11px] font-bold text-[#6B4226] dark:bg-[#3B2416] dark:text-[#D9B08C]">
                Dream Zoo
              </span>
            </nav>

            <div className="flex items-center gap-2 print:hidden">
              <ThemeToggle />
            </div>
          </div>

          {/* Top Hero Banner Panel (Bronze / Cocoa Identity) */}
          <div className="relative overflow-hidden rounded-2xl border border-[#D4B89B]/70 bg-gradient-to-l from-[#EFE2D3]/70 via-white to-[#FBF6F0]/60 p-5 shadow-sm backdrop-blur-md transition-all duration-300 dark:border-[#5C3A21]/60 dark:from-[#2E1C11]/60 dark:via-zinc-900/80 dark:to-zinc-900/60 sm:p-6">
            <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
              <div className="flex items-center gap-3.5">
                <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl border border-[#D4B89B]/80 bg-[#FBF6F0] shadow-sm dark:border-[#6B4226]/60 dark:bg-[#2A1A10]/80">
                  <ZooEmblem className="h-8 w-8" />
                </div>
                <div>
                  <h1 className="text-xl font-black tracking-tight text-slate-900 dark:text-white sm:text-2xl">
                    دريم زو — Dream Zoo
                  </h1>
                  <p className="mt-0.5 text-xs font-medium text-slate-600 dark:text-zinc-400 sm:text-sm">
                    تقرير الإيرادات اليومية وتوزيع حصص الكاش والآجل C/L بدقة DECIMAL(18,6)
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2.5 print:hidden">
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
                  className="inline-flex items-center gap-1.5 rounded-xl border border-[#C8A682]/80 bg-white px-3.5 py-2 text-xs font-bold text-[#6B4226] shadow-xs transition hover:bg-[#FBF6F0] disabled:opacity-50 dark:border-[#6B4226]/60 dark:bg-zinc-900 dark:text-[#D9B08C] dark:hover:bg-[#2A1A10]/60"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
                  <span>تحديث</span>
                </button>
                <button
                  type="button"
                  onClick={handleExport}
                  disabled={loading || exporting || safeRows.length === 0}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-[#7C4D2B] px-3.5 py-2 text-xs font-bold text-white shadow-sm transition hover:bg-[#6B4226] disabled:opacity-50 dark:bg-[#8B5A2B] dark:hover:bg-[#7C4D2B]"
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>{exporting ? 'جاري التصدير...' : 'تصدير Excel'}</span>
                </button>
              </div>
            </div>
          </div>
        </header>

        {error && (
          <div className="flex items-center gap-2.5 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm font-semibold text-rose-800 dark:border-rose-900/50 dark:bg-rose-950/40 dark:text-rose-200">
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {/* ---------- Calculation Mode Filter (معدل الاحتساب) ---------- */}
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#D4B89B]/70 bg-white/90 px-4 py-3 shadow-xs dark:border-[#5C3A21]/60 dark:bg-zinc-900/80 print:hidden">
          <span className="text-xs font-extrabold text-[#5C3A21] dark:text-[#E6C7A8]">
            معدل الاحتساب:
          </span>
          <div className="flex flex-wrap items-center gap-1.5 rounded-xl bg-[#F5ECE2] p-1 dark:bg-[#24160D]">
            {(
              [
                { id: 'gross', label: 'الإجمالي الشامل (Gross)' },
                { id: 'vat', label: 'ضريبة القيمة المضافة (VAT 14/114)' },
                { id: 'net', label: 'صافي الإيراد (Net)' },
              ] as const
            ).map((opt) => {
              const active = calcMode === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setCalcMode(opt.id)}
                  className={`rounded-lg px-3.5 py-1.5 text-xs font-bold transition-all ${
                    active
                      ? 'bg-[#7C4D2B] text-white shadow-sm dark:bg-[#8B5A2B]'
                      : 'text-[#6B4226] hover:bg-[#EFE2D3]/80 dark:text-[#D9B08C] dark:hover:bg-[#3B2416]/60'
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* ---------- KPI Cards ---------- */}
        <section className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <div className="rounded-2xl border border-[#D4B89B]/70 bg-white/90 p-5 shadow-xs dark:border-[#5C3A21]/60 dark:bg-zinc-900/80">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-slate-500 dark:text-zinc-400">
                دريم بارك ({modeTitle})
              </span>
              <Building2 className="h-4 w-4 text-[#8B5A2B] dark:text-[#D9B08C]" />
            </div>
            <div className="mt-2 font-mono text-3xl font-black text-slate-900 dark:text-white">
              {fmtTruncMoney(activeDreamTotal)}
            </div>
          </div>

          <div className="rounded-2xl border border-[#D4B89B]/70 bg-white/90 p-5 shadow-xs dark:border-[#5C3A21]/60 dark:bg-zinc-900/80">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-slate-500 dark:text-zinc-400">
                دريم زو ({modeTitle})
              </span>
              <Wallet className="h-4 w-4 text-[#8B5A2B] dark:text-[#D9B08C]" />
            </div>
            <div className="mt-2 font-mono text-3xl font-black text-[#6B4226] dark:text-[#E6C7A8]">
              {fmtTruncMoney(activeZooTotal)}
            </div>
          </div>

          <div className="rounded-2xl border border-[#D4B89B]/70 bg-white/90 p-5 shadow-xs dark:border-[#5C3A21]/60 dark:bg-zinc-900/80">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-slate-500 dark:text-zinc-400">
                الإجمالي ({modeTitle})
              </span>
              <TrendingUp className="h-4 w-4 text-[#8B5A2B] dark:text-[#D9B08C]" />
            </div>
            <div className="mt-2 font-mono text-3xl font-black text-[#4A2C18] dark:text-[#F3E2D0]">
              {fmtTruncMoney(activeGrandTotal)}
            </div>
          </div>

          <div className="rounded-2xl border border-[#D4B89B]/70 bg-white/90 p-5 shadow-xs dark:border-[#5C3A21]/60 dark:bg-zinc-900/80">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-slate-500 dark:text-zinc-400">
                إجمالي الصافي (Total Net Cash)
              </span>
              <Scale className="h-4 w-4 text-[#8B5A2B] dark:text-[#D9B08C]" />
            </div>
            <div className="mt-2 font-mono text-2xl font-black text-[#6B4226] dark:text-[#E6C7A8]">
              {fmtTruncMoney(totals.netTotal ?? 0)}
            </div>
          </div>
        </section>

        {/* ---------- Table 1: Dream Zoo Cash ---------- */}
        <ZooPromotionTable
          rows={safeRows}
          totals={totals}
          calcMode={calcMode}
          loading={loading}
        />

        {/* ---------- Item Sales Group ---------- */}
        <ItemSalesGroupPanel
          startDate={startDate}
          endDate={endDate}
          scope="dream-zoo"
        />
      </div>
    </div>
  );
}
