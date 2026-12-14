"use client";

import React, { Suspense } from "react";
import {
  AlertCircle,
  BarChart3,
  ChevronLeft,
  ChevronDown,
  Receipt,
  Percent,
  FileSpreadsheet,
  Printer,
  RefreshCw,
  Scale,
  LogOut,
} from "lucide-react";
import { ThemeToggle } from "@/components/dashboard/ThemeToggle";
import { Card } from "@/components/ui/Card";
import { Segmented } from "@/components/ui/Segmented";
import { CaravanFiltersToolbar } from "@/components/reports/caravans/CaravanFiltersToolbar";
import { CaravanGrid } from "@/components/reports/caravans/CaravanGrid";
import { InvoicesTable } from "@/components/reports/caravans/InvoicesTable";
import { VoidsAlertWidget } from "@/components/reports/caravans/VoidsAlertWidget";
import { ParkMap } from "@/components/reports/caravans/ParkMap";
import {
  DuelCard,
  TopItemsWidget,
} from "@/components/reports/caravans/OperationalWidgets";
import { VisitorOutletPerformanceRow } from "@/components/reports/caravans/VisitorOutletPerformanceRow";
import { BranchComparisonChart } from "@/components/reports/caravans/BranchComparisonChart";
import {
  GateCategoryComparisonChart,
  type GateCategoryMetric,
} from "@/components/reports/caravans/GateCategoryComparisonChart";
import { PeriodComparisonDashboard } from "@/components/reports/caravans/PeriodComparisonDashboard";
import { SplashScreen } from "@/components/reports/caravans/SplashScreen";
import { PrintConfigModal } from "@/components/reports/caravans/PrintConfigModal";
import { ItemSalesPerformance } from "@/components/reports/caravans/ItemSalesPerformance";
import { RevenueTrendChart, Money } from "@/components/reports/caravans/charts";
import {
  ExecutiveKpisSection,
  KPIsSkeleton,
} from "@/components/reports/caravans/ExecutiveKpisSection";
import { DailyRevenueMatrix } from "@/components/reports/caravans/DailyRevenueMatrix";
import { ItemSalesGroupPanel, type ItemSalesGroupScope } from "@/components/reports/ItemSalesGroupPanel";

const SECTOR_TYPE_TO_SCOPE: Record<number, ItemSalesGroupScope> = {
  1: "restaurants",
  2: "rides",
  3: "vr",
  4: "caravans",
  5: "gates",
  6: "parking",
};
import { GateAdjustmentsModal } from "@/components/reports/caravans/GateAdjustmentsModal";
import { useSectorDashboard } from "@/hooks/useSectorDashboard";
import { type SectorConfig, SECTOR_ICONS } from "@/config/sectorsConfig";

interface SectorDashboardProps {
  sector: SectorConfig;
}

export function SectorDashboard({ sector }: SectorDashboardProps) {
  const dash = useSectorDashboard(sector);
  const SectorIcon = SECTOR_ICONS[sector.iconName];
  const [rideStatusFilter, setRideStatusFilter] = React.useState<
    "active" | "inactive" | "all"
  >("all");
  const [drawerOpen, setDrawerOpen] = React.useState(false);
  const [isGateAdjustmentsOpen, setIsGateAdjustmentsOpen] = React.useState(false);
  const [gateCategoryMetric, setGateCategoryMetric] =
    React.useState<GateCategoryMetric>("revenue");

  const totalVisitors = React.useMemo(() => {
    if (sector.type === 5) {
      const sumTickets = Number((dash.summary as any)?.totalTicketSold);
      if (Number.isFinite(sumTickets) && sumTickets > 0) return sumTickets;
      return (dash.records || []).reduce(
        (acc, r) => acc + (Number((r as any).totalTicketSold ?? r.cover) || 0),
        0,
      );
    }
    return Number(dash.guests) || 0;
  }, [sector.type, dash.summary, dash.records, dash.guests]);

  // Dynamic calculations for the 3 Core KPI Cards based on currently displayed rows
  const financialTotals = React.useMemo(() => {
    if (sector.type === 5) {
      if (dash.summary) {
        const sum = dash.summary as any;
        const total = Number(sum.totalTicketRev ?? sum.totalSales ?? 0) || 0;
        const hasNet = sum.netRevenue !== undefined && sum.netRevenue !== null;
        const hasVat = sum.totalVat !== undefined && sum.totalVat !== null;
        const net = hasNet ? (Number(sum.netRevenue) || 0) : 0;
        const vat = hasVat ? (Number(sum.totalVat) || 0) : 0;
        return { total, net, retail: net, vat };
      }

      let total = 0;
      let net = 0;
      let vat = 0;
      (dash.records || []).forEach((r) => {
        const rec = r as any;
        total += Number(rec.totalTicketRev ?? rec.total ?? 0) || 0;
        net += Number(rec.netRevenue ?? 0) || 0;
        vat += Number(rec.totalVat ?? rec.salesTax ?? 0) || 0;
      });
      return { total, net, retail: net, vat };
    }
    let rawTotal = 0;
    (dash.records || []).forEach((r) => {
      const cash = Number(r.cash) || 0;
      const visa = Number(r.visa) || 0;
      const cobone = Number((r as any).cobone) || 0;
      const cl = Number(r.creditLine ?? (r as any).cl) || 0;
      const paymentSum = cash + visa + cobone + cl;
      const rowSum =
        Number((r as any).totalTicketRev ?? r.total) || paymentSum;
      rawTotal += rowSum;
    });

    const roundedTotal = Math.round((rawTotal + Number.EPSILON) * 100) / 100;
    const net = roundedTotal / 1.14;
    const vat = roundedTotal - net;

    return { total: roundedTotal, net, retail: net, vat };
  }, [dash.records, dash.summary, sector.type]);

  // Memoized fallback for top items & duel from branch records when item-level POS data is absent
  const effectiveTopItems = React.useMemo(() => {
    const list =
      dash.topItems.length > 0 ? dash.topItems : (dash.itemsData?.topItems ?? []);
    if (list.length > 0) return list;
    if (!dash.records || dash.records.length === 0) return [];
    const branchMap = new Map<string, { name: string; revenue: number; qty: number }>();
    for (const r of dash.records) {
      const code = String(r.branchCode || r.name || "");
      if (!code) continue;
      const existing = branchMap.get(code) || {
        name: r.name || code,
        revenue: 0,
        qty: 0,
      };
      existing.revenue += Number(r.total) || 0;
      existing.qty += Number(r.cover || 1) || 0;
      branchMap.set(code, existing);
    }
    const totalRev =
      Array.from(branchMap.values()).reduce((sum, b) => sum + b.revenue, 0) || 1;
    return Array.from(branchMap.entries())
      .map(([code, b]) => ({
        itemCode: code,
        itemName: b.name,
        revenue: b.revenue,
        qty: b.qty,
        share: Math.round((b.revenue / totalRev) * 1000) / 10,
        category: "BRANCH",
        unitPrice: b.qty > 0 ? Math.round(b.revenue / b.qty) : b.revenue,
      }))
      .sort((a, b) => b.revenue - a.revenue)
      .slice(0, 5);
  }, [dash.topItems, dash.itemsData?.topItems, dash.records]);

  const effectiveDuel = React.useMemo(() => {
    if (dash.itemsData?.duel) return dash.itemsData.duel;
    if (!effectiveTopItems || effectiveTopItems.length < 2) return null;
    const [first, second] = effectiveTopItems;
    const pairRev = first.revenue + second.revenue || 1;
    return {
      a: {
        branchCode: first.itemCode,
        name: first.itemName,
        revenue: first.revenue,
        orders: first.qty,
        avgTicket: first.qty > 0 ? Math.round(first.revenue / first.qty) : first.revenue,
        signature: null,
        share: Math.round((first.revenue / pairRev) * 1000) / 10,
      },
      b: {
        branchCode: second.itemCode,
        name: second.itemName,
        revenue: second.revenue,
        orders: second.qty,
        avgTicket: second.qty > 0 ? Math.round(second.revenue / second.qty) : second.revenue,
        signature: null,
        share: Math.round((second.revenue / pairRev) * 1000) / 10,
      },
    };
  }, [dash.itemsData?.duel, effectiveTopItems]);

  // Unauthenticated screen guard
  if (dash.isAuthorized === null || !dash.isAuthorized) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-100 dark:bg-[#09090b]">
        <div className="flex flex-col items-center gap-3">
          <img
            src="/dreampark-logo.png"
            alt="Dream Park"
            className="h-10 w-auto object-contain animate-pulse"
          />
          <span className="text-xs font-semibold text-slate-500 dark:text-zinc-400">
            جاري التحقق من الصلاحيات والبيانات...
          </span>
        </div>
      </div>
    );
  }

  return (
    <div className="relative min-h-screen bg-slate-50 text-slate-900 selection:bg-orange-500/20 selection:text-orange-600 dark:bg-[#09090b] dark:text-white dark:selection:bg-orange-500/20 dark:selection:text-orange-400">
      {/* 1. Splash Screen with Dream Park Theming */}
      <SplashScreen isLoading={dash.loading} minDurationMs={1200} />

      {/* 2. Institutional Dream Park Background Watermark */}
      <div className="pointer-events-none fixed inset-0 z-0 flex items-center justify-center opacity-[0.03] select-none overflow-hidden print:opacity-[0.05] dark:opacity-[0.035]">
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
              <span className={`font-bold ${sector.theme.accentText}`}>
                {sector.breadcrumb} 2026
              </span>
              <span className="rounded-full bg-slate-200/70 px-2 py-0.5 text-[11px] font-mono font-bold text-slate-700 dark:bg-zinc-800 dark:text-zinc-300">
                {sector.badge}
              </span>
            </nav>

            {/* User Session & Theme Controls */}
            <div className="flex items-center gap-2 print:hidden">
              <div className="hidden items-center gap-2 rounded-lg border border-slate-200/80 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 shadow-sm ring-1 ring-slate-900/5 dark:border-zinc-800/80 dark:bg-zinc-900/60 dark:ring-white/10 dark:text-zinc-300 sm:flex">
                <span className="h-2 w-2 rounded-full bg-emerald-500" />
                <span>المستخدم:</span>
                <strong className="font-semibold text-slate-900 dark:text-white font-mono">
                  {dash.authUser}
                </strong>
              </div>

              <button
                type="button"
                onClick={dash.handleSignOut}
                title="تسجيل الخروج من النظام"
                className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-200/80 bg-white px-3 text-xs font-semibold text-rose-600 shadow-sm ring-1 ring-slate-900/5 transition hover:bg-rose-50 hover:border-rose-300 dark:border-zinc-800/80 dark:bg-zinc-900/60 dark:ring-white/10 dark:text-rose-400 dark:hover:bg-rose-950/30 dark:hover:border-rose-900/50 active:scale-95"
              >
                <LogOut className="h-4 w-4" />
                <span className="hidden sm:inline">تسجيل الخروج</span>
              </button>

              <ThemeToggle />
            </div>
          </div>

          {/* Top Sector Evaluation / Hero Banner Panel */}
          <div
            className={`relative overflow-hidden rounded-2xl border p-5 sm:p-6 shadow-sm backdrop-blur-md transition-all duration-300 ${sector.theme.bannerGradient}`}
          >
            <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
              <div className="flex flex-wrap items-center gap-3">
                <div className="flex items-center gap-3.5">
                  <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-white/90 p-1.5 shadow-sm ring-1 ring-slate-900/5 dark:bg-zinc-900/90 dark:ring-white/10">
                    <img
                      src="/dreampark-logo.png"
                      alt="Dream Park"
                      className="h-full w-auto object-contain drop-shadow"
                    />
                  </div>
                  <div>
                    <div className="flex flex-wrap items-center gap-2.5">
                      <h1 className="text-2xl font-extrabold text-slate-900 dark:text-white sm:text-3xl tracking-tight">
                        {sector.pageTitle}
                      </h1>
                      {SectorIcon && (
                        <div
                          className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-bold shadow-2xs ${sector.theme.pillBg}`}
                        >
                          <SectorIcon className="h-4 w-4" />
                          <span>{sector.label}</span>
                          <span className="font-mono text-[10px] opacity-80">
                            ({sector.badge})
                          </span>
                        </div>
                      )}
                    </div>
                    <p className="text-xs sm:text-sm text-slate-600 dark:text-zinc-300 mt-1 font-medium">
                      {sector.description}
                    </p>
                  </div>
                </div>

                {/* Executive Print Report Header */}
                <div className="hidden print:flex print:w-full print:items-center print:justify-between print:border-b-2 print:border-black print:pb-2 print:pt-1 print:mb-2">
                  <div className="flex items-center gap-3">
                    <img
                      src="/dreampark-logo.png"
                      alt="Dream Park"
                      className="h-9 w-auto object-contain"
                    />
                    <div>
                      <h2 className="text-lg font-black text-black">
                        دريم بارك — تقرير إيرادات ومبيعات {sector.label}
                      </h2>
                      <p className="text-[11px] font-semibold text-black mt-0.5">
                        الفترة: {dash.start} إلى {dash.end} • النطاق:{" "}
                        {dash.topScopeLabel}
                      </p>
                    </div>
                  </div>
                  <div
                    className="text-left text-[10px] font-semibold text-black"
                    dir="ltr"
                  >
                    <div>
                      تاريخ الطباعة: {new Date().toLocaleDateString("en-GB")}{" "}
                      {new Date().toLocaleTimeString("en-GB", {
                        hour: "2-digit",
                        minute: "2-digit",
                      })}
                    </div>
                    <div>المستخدم: {dash.authUser || "admin"}</div>
                  </div>
                </div>

              </div>

              {/* Actions & Mode Switcher */}
              <div className="flex flex-wrap items-center gap-2 print:hidden">
                <div className="inline-flex rounded-lg border border-slate-200/80 bg-white/80 p-1 ring-1 ring-slate-900/5 dark:border-zinc-800/80 dark:bg-zinc-900/60 dark:ring-white/10 backdrop-blur-xs">
                  <button
                    type="button"
                    onClick={() => dash.setViewMode("standard")}
                    className={`flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-bold transition ${dash.viewMode === "standard"
                      ? `${sector.theme.btnActive} shadow-sm border border-slate-200/80 dark:border-zinc-800`
                      : "text-slate-600 hover:text-slate-900 dark:text-zinc-400 dark:hover:text-zinc-300"
                      }`}
                  >
                    <BarChart3 className="h-3.5 w-3.5" />
                    <span>التقرير القياسي</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => dash.setViewMode("comparison")}
                    className={`flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-bold transition ${dash.viewMode === "comparison"
                      ? `${sector.theme.btnActive} shadow-sm border border-slate-200/80 dark:border-zinc-800`
                      : "text-slate-600 hover:text-slate-900 dark:text-zinc-400 dark:hover:text-zinc-300"
                      }`}
                  >
                    <Scale className="h-3.5 w-3.5" />
                    <span>مقارنة فترتين</span>
                  </button>
                </div>

                <button
                  type="button"
                  onClick={() => dash.triggerRefresh(true)}
                  disabled={dash.loading || dash.comparisonLoading}
                  title="تحديث البيانات"
                  aria-label="تحديث"
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-200/80 bg-white/80 px-3 text-xs font-semibold text-slate-700 shadow-sm ring-1 ring-slate-900/5 transition hover:bg-slate-50 hover:text-slate-900 dark:border-zinc-800/80 dark:bg-zinc-900/60 dark:ring-white/10 dark:text-zinc-300 dark:hover:bg-zinc-800 dark:hover:text-white disabled:opacity-50 active:scale-95 backdrop-blur-xs"
                >
                  <RefreshCw
                    className={`h-3.5 w-3.5 ${dash.loading || dash.comparisonLoading ? "animate-spin" : ""}`}
                  />
                  <span>تحديث</span>
                </button>
                <button
                  type="button"
                  onClick={dash.exportExcel}
                  className={`inline-flex h-9 items-center gap-1.5 rounded-lg ${sector.theme.btnPrimary} px-3 text-xs font-semibold shadow-sm transition active:scale-95`}
                >
                  <FileSpreadsheet className="h-4 w-4" />
                  تصدير Excel
                </button>
                <button
                  type="button"
                  onClick={() => dash.setPrintModalOpen(true)}
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-200/80 bg-white/80 px-3 text-xs font-semibold text-slate-700 shadow-sm ring-1 ring-slate-900/5 transition hover:bg-slate-50 dark:border-zinc-800/80 dark:bg-zinc-900/60 dark:ring-white/10 dark:text-zinc-300 dark:hover:bg-zinc-800 active:scale-95 backdrop-blur-xs"
                >
                  <Printer className="h-4 w-4" />
                  طباعة
                </button>
              </div>
            </div>
          </div>

          {/* ---------- Filter Toolbar ---------- */}
          <CaravanFiltersToolbar
            sectorType={sector.type}
            sectorLabel={sector.label}
            viewMode={dash.viewMode}
            facilityType={dash.facilityType}
            onFacilityTypeChange={dash.setFacilityType}
            rideStatusFilter={rideStatusFilter}
            onRideStatusFilterChange={setRideStatusFilter}
            branchOptions={dash.branchOptions}
            selectedBranches={dash.selected}
            onSelectedBranchesChange={dash.setSelected}
            granularity={dash.granularity}
            onGranularityChange={dash.setGranularity}
            preset={dash.preset}
            onApplyPreset={dash.applyPreset}
            startDate={dash.start}
            endDate={dash.end}
            onDateChange={dash.handleDateChange}
            isLoading={dash.isLoading}
            compPreset={dash.compPreset}
            onApplyCompPreset={dash.applyCompPreset}
            compStartA={dash.compStartA}
            compEndA={dash.compEndA}
            onCompRangeAChange={(s, e) => {
              dash.setComparisonData(null);
              dash.setCompStartA(s);
              dash.setCompEndA(e);
              dash.setCompPreset("custom");
            }}
            compStartB={dash.compStartB}
            compEndB={dash.compEndB}
            onCompRangeBChange={(s, e) => {
              dash.setComparisonData(null);
              dash.setCompStartB(s);
              dash.setCompEndB(e);
              dash.setCompPreset("custom");
            }}
            comparisonLoading={dash.comparisonLoading}
            onOpenGateAdjustments={() => setIsGateAdjustmentsOpen(true)}
          />
        </header>

        {/* ---------- Error Alerts ---------- */}
        {dash.error && (
          <div
            role="alert"
            className="flex items-center gap-3 rounded-2xl border border-rose-200 bg-rose-50 p-4 text-sm font-medium text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300"
          >
            <AlertCircle className="h-5 w-5 shrink-0" />
            {dash.error}
          </div>
        )}

        {dash.comparisonError && dash.viewMode === "comparison" && (
          <div
            role="alert"
            className="flex items-center gap-3 rounded-2xl border border-rose-200 bg-rose-50 p-4 text-sm font-medium text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300"
          >
            <AlertCircle className="h-5 w-5 shrink-0" />
            {dash.comparisonError}
          </div>
        )}

        {/* ========================================================================= */}
        {/* VIEW MODE 1: PERIOD-OVER-PERIOD COMPARISON                                */}
        {/* ========================================================================= */}
        {dash.viewMode === "comparison" ? (
          <div className="space-y-6">
            <PeriodComparisonDashboard
              data={dash.comparisonData}
              loading={dash.comparisonLoading}
              scopeLabel={dash.topScopeLabel}
            />

            <div
              className={`break-inside-avoid ${!dash.printConfig.itemsPerformance ? "print:hidden" : ""}`}
            >
              <ItemSalesPerformance
                startDate={dash.compStartA}
                endDate={dash.compEndA}
                prevStartDate={dash.compStartB}
                prevEndDate={dash.compEndB}
                selectedBranches={dash.effectiveBranches}
              />
            </div>

            <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm dark:border-white/5 dark:bg-[#18181b] print:hidden">
              <div className="mb-4">
                <h3 className="text-base font-bold text-slate-900 dark:text-white">
                  خريطة المنافذ — انقر للمقارنة الفردية
                </h3>
                <p className="mt-0.5 text-xs text-slate-500 dark:text-zinc-400">
                  اضغط على أي منفذ لعزل ومقارنة أدائه بين الفترتين A و B فورياً
                </p>
              </div>
              <ParkMap
                outlets={
                  dash.outlets.length > 0
                    ? dash.outlets
                    : (dash.itemsData?.allOutlets ??
                      dash.itemsData?.outlets ??
                      [])
                }
                selected={dash.selected}
                onSelect={dash.selectFromMap}
              />
            </section>
          </div>
        ) : (
          /* ========================================================================= */
          /* VIEW MODE 2: STANDARD OPERATIONAL REPORT                                 */
          /* ========================================================================= */
          <div className="space-y-6">
            {/* --------------------------------------------------------------------- */}
            {/* TOP KPI CARDS: 3 STANDALONE EQUAL FINANCIAL METRICS (Dynamic Calculation) */}
            {/* --------------------------------------------------------------------- */}
            <div className="grid grid-cols-1 gap-4 md:grid-cols-3 break-inside-avoid">
              {/* Card 1: Total Revenue (شامل الضريبة) */}
              <div
                className={`flex flex-col justify-between rounded-xl p-5 shadow-sm backdrop-blur-md transition border-t-2 border ${sector.theme.kpiCard.cardBorder} ${sector.theme.kpiCard.cardBg} ring-1 ${sector.theme.kpiCard.cardRing} ${sector.theme.kpiCard.cardHover} ${sector.theme.borderAccent}`}
              >
                <div className="flex items-start justify-between">
                  <div>
                    <span className="text-sm font-bold text-slate-800 dark:text-zinc-100">
                      إجمالي الإيرادات (شامل الضريبة)
                    </span>
                    <p className="mt-0.5 text-xs text-slate-500 dark:text-zinc-400">
                      Total Sales = Cash &amp; Visa &amp; CL
                    </p>
                  </div>
                  <div
                    className={`flex h-11 w-11 items-center justify-center rounded-xl shadow-2xs ${sector.theme.iconBox}`}
                  >
                    <span className="text-sm font-black tracking-tight select-none" aria-hidden="true">
                      ج.م
                    </span>
                  </div>
                </div>

                <div className="mt-4 flex items-baseline justify-between gap-2">
                  <div
                    className="text-3xl font-extrabold tracking-tight font-mono tabular-nums text-zinc-900 dark:text-white"
                    dir="ltr"
                  >
                    <Money
                      value={financialTotals.total}
                      symbolClassName="text-sm opacity-60 font-normal mr-1.5 select-none"
                    />
                  </div>
                  <span
                    className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${sector.theme.kpiCard.badge}`}
                  >
                    الإجمالي
                  </span>
                </div>

                <div
                  className={`mt-3 flex items-center justify-between border-t pt-2.5 text-xs text-slate-500 dark:text-zinc-400 ${sector.theme.kpiCard.divider}`}
                >
                  <span>محسوب وفق المنافذ المعروضة</span>
                  <span className="font-mono tabular-nums">
                    {dash.records.length} سجل
                  </span>
                </div>
              </div>

              {/* Card 2: Net Sales (الصافي) */}
              <div className="flex flex-col justify-between rounded-xl p-5 shadow-sm backdrop-blur-md transition border-t-2 border border-emerald-200/80 bg-emerald-50/50 ring-1 ring-emerald-500/10 hover:border-emerald-300 dark:border-emerald-900/40 dark:bg-emerald-950/20 dark:ring-emerald-400/10 border-t-emerald-500 dark:border-t-emerald-400">
                <div className="flex items-start justify-between">
                  <div>
                    <span className="text-sm font-bold text-slate-800 dark:text-zinc-100">
                      الصافي (Net Sales)
                    </span>
                    <p className="mt-0.5 text-xs text-slate-500 dark:text-zinc-400">
                      {sector.type === 5 ? "Total - Actual VAT (14% & 5%)" : "Retail (Total / 1.14)"}
                    </p>
                  </div>
                  <div className="flex h-11 w-11 items-center justify-center rounded-xl shadow-2xs bg-emerald-500/10 text-emerald-600 dark:bg-emerald-500/20 dark:text-emerald-400">
                    <Scale className="h-5 w-5" />
                  </div>
                </div>

                <div className="mt-4 flex items-baseline justify-between gap-2">
                  <div
                    className="text-3xl font-extrabold tracking-tight font-mono tabular-nums text-zinc-900 dark:text-white"
                    dir="ltr"
                  >
                    <Money
                      value={financialTotals.retail}
                      symbolClassName="text-sm opacity-60 font-normal mr-1.5 select-none"
                    />
                  </div>
                  <span className="rounded-full px-2.5 py-0.5 text-xs font-semibold bg-emerald-100/80 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300">
                    قبل الضريبة
                  </span>
                </div>

                <div className="mt-3 flex items-center justify-between border-t pt-2.5 text-xs text-slate-500 dark:text-zinc-400 border-emerald-100/80 dark:border-emerald-900/30">
                  <span>صافي الدخل التشغيلي للمبيعات</span>
                  <span className="font-mono tabular-nums">
                    {sector.type === 5
                      ? `${financialTotals.total > 0 ? ((financialTotals.retail / financialTotals.total) * 100).toFixed(1) : "0.0"}%`
                      : "87.7%"}
                  </span>
                </div>
              </div>

              {/* Card 3: VAT (ضريبة القيمة المضافة) */}
              <div className="flex flex-col justify-between rounded-xl p-5 shadow-sm backdrop-blur-md transition border-t-2 border border-amber-200/80 bg-amber-50/50 ring-1 ring-amber-500/10 hover:border-amber-300 dark:border-amber-900/40 dark:bg-amber-950/20 dark:ring-amber-400/10 border-t-amber-500 dark:border-t-amber-400">
                <div className="flex items-start justify-between">
                  <div>
                    <span className="text-sm font-bold text-slate-800 dark:text-zinc-100">
                      {sector.type === 5 ? "ضريبة القيمة المضافة (14% & 5%)" : "ضريبة القيمة المضافة (VAT 14%)"}
                    </span>
                    <p className="mt-0.5 text-xs text-slate-500 dark:text-zinc-400">
                      Total - Net
                    </p>
                  </div>
                  <div className="flex h-11 w-11 items-center justify-center rounded-xl shadow-2xs bg-amber-500/10 text-amber-600 dark:bg-amber-500/20 dark:text-amber-400">
                    <Percent className="h-5 w-5" />
                  </div>
                </div>

                <div className="mt-4 flex items-baseline justify-between gap-2">
                  <div
                    className="text-3xl font-extrabold tracking-tight font-mono tabular-nums text-zinc-900 dark:text-white"
                    dir="ltr"
                  >
                    <Money
                      value={financialTotals.vat}
                      symbolClassName="text-sm opacity-60 font-normal mr-1.5 select-none"
                    />
                  </div>
                  <span className="rounded-full px-2.5 py-0.5 text-xs font-semibold bg-amber-100/80 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300">
                    {sector.type === 5 ? "ضريبة مستحقة" : "14% مستحقة"}
                  </span>
                </div>

                <div className="mt-3 flex items-center justify-between border-t pt-2.5 text-xs text-slate-500 dark:text-zinc-400 border-amber-100/80 dark:border-amber-900/30">
                  <span>الضريبة المحصلة للإقرار المالي</span>
                  <span className="font-mono tabular-nums">{sector.type === 5 ? "14% / 5%" : "14%"}</span>
                </div>
              </div>
            </div>

            {/* --------------------------------------------------------------------- */}
            {/* UPPER FOLD: VISITOR SPENDING BEHAVIOR (Promoted for Gates)            */}
            {/* --------------------------------------------------------------------- */}
            {sector.type === 5 && (
              <div className="break-inside-avoid">
                <VisitorOutletPerformanceRow
                  totalRevenue={financialTotals.total}
                  records={dash.records}
                  guests={totalVisitors}
                  spendPerGuest={
                    totalVisitors > 0 ? financialTotals.total / totalVisitors : dash.spendPerGuest
                  }
                  summary={dash.summary}
                  loading={dash.loading}
                  sectorType={sector.type}
                />
              </div>
            )}

            {/* --------------------------------------------------------------------- */}
            {/* DAILY REVENUE MATRIX (Excel-Like Dynamic Pivot)                       */}
            {/* --------------------------------------------------------------------- */}
            <div className="break-inside-avoid">
              <DailyRevenueMatrix
                rows={dash.records}
                loading={dash.loading}
                facilityType={dash.facilityType}
                onFacilityTypeChange={dash.setFacilityType}
                rideStatusFilter={rideStatusFilter}
                onRideStatusFilterChange={setRideStatusFilter}
                startDate={dash.start}
                endDate={dash.end}
                sectorType={sector.type}
                sectorLabel={sector.label}
                sectorId={sector.id}
                sectorTheme={sector.theme}
                granularity={dash.granularity}
              />
            </div>

            {/* Item Sales Group */}
            <ItemSalesGroupPanel
              startDate={dash.start}
              endDate={dash.end}
              scope={SECTOR_TYPE_TO_SCOPE[sector.type] ?? "caravans"}
            />

            {/* --------------------------------------------------------------------- */}
            {/* ROW 1: DYNAMICS (Branch Comparison & Conditional Revenue Trend)       */}
            {/* --------------------------------------------------------------------- */}
            {(() => {
              const isSingleDay = dash.start === dash.end;

              return (
                <div
                  className={`grid grid-cols-1 gap-4 transition-opacity lg:grid-cols-12 break-inside-avoid ${dash.loading ? "opacity-60" : ""
                    } ${!dash.printConfig.charts ? "print:hidden" : ""}`}
                >
                  <Card
                    className={
                      isSingleDay
                        ? "col-span-full lg:col-span-12"
                        : "col-span-12 lg:col-span-6"
                    }
                    title={
                      sector.type === 5
                        ? "مقارنة فئات التذاكر والعروض"
                        : `مقارنة أداء منافذ ${sector.label}`
                    }
                    subtitle={
                      sector.type === 5
                        ? `توزيع فئات التذاكر حسب ${
                            gateCategoryMetric === "revenue"
                              ? "الإيراد (ج.م)"
                              : gateCategoryMetric === "tickets"
                                ? "عدد التذاكر"
                                : "متوسط سعر التذكرة"
                          }`
                        : isSingleDay
                          ? `جميع منافذ القطاع (${dash.comparisonStats.length} منفذ) مرتبة حسب ${dash.barMetric === "revenue"
                            ? "الإجمالي الشامل"
                            : "عدد العمليات"
                          }`
                          : `أعلى ${Math.min(
                            dash.comparisonStats.length,
                            10,
                          )} منافذ مرتبة حسب ${dash.barMetric === "revenue"
                            ? "الإجمالي الشامل"
                            : "عدد العمليات"
                          }`
                    }
                    action={
                      sector.type === 5 ? (
                        <Segmented
                          options={[
                            { id: "revenue", label: "الإيراد (ج.م)" },
                            { id: "tickets", label: "عدد التذاكر" },
                            { id: "avgPrice", label: "متوسط السعر" },
                          ]}
                          value={gateCategoryMetric}
                          onChange={setGateCategoryMetric}
                        />
                      ) : (
                        <Segmented
                          options={[
                            { id: "revenue", label: "الإجمالي الشامل" },
                            { id: "orders", label: "عدد الشيكات" },
                          ]}
                          value={dash.barMetric}
                          onChange={dash.setBarMetric}
                        />
                      )
                    }
                  >
                    <div className="h-[360px]" dir="ltr">
                      {sector.type === 5 ? (
                        <GateCategoryComparisonChart
                          summary={dash.summary}
                          records={dash.records}
                          metric={gateCategoryMetric}
                        />
                      ) : dash.comparisonStats.length > 0 ? (
                        <BranchComparisonChart
                          stats={dash.comparisonStats}
                          metric={dash.barMetric}
                          isSingleDay={isSingleDay}
                          chartHex={sector.theme.chartHex}
                        />
                      ) : (
                        <div className="flex h-full items-center justify-center text-sm text-zinc-400">
                          لا توجد بيانات
                        </div>
                      )}
                    </div>
                  </Card>

                  {!isSingleDay && (
                    <Card
                      className="col-span-12 lg:col-span-6"
                      title="اتجاه الإيرادات عبر الوقت"
                      subtitle="مسار المبيعات مقسّماً (الإجمالي الشامل، النقدية، الفيزا)"
                    >
                      <div className="h-[360px]" dir="ltr">
                        <RevenueTrendChart
                          points={dash.trend}
                          startDate={dash.start}
                          endDate={dash.end}
                        />
                      </div>
                    </Card>
                  )}
                </div>
              );
            })()}

            {/* --------------------------------------------------------------------- */}
            {/* ROW 3: FINANCIAL CONTROL (Active Voids Alert & Master Ledger)         */}
            {/* --------------------------------------------------------------------- */}
            {sector.type !== 5 && (
              <div
                className={`space-y-4 print:space-y-3 print:break-inside-auto ${!dash.printConfig.table ? "print:hidden" : ""
                  }`}
              >
                {/* Active Voids Alert Widget */}
                <VoidsAlertWidget rows={dash.records} />

                {/* Master Financial Ledger */}
                <CaravanGrid
                  rows={dash.records}
                  showPeriod={dash.granularity !== "summary"}
                  loading={dash.loading}
                  singularLabel={sector.singularLabel}
                  pluralLabel={sector.pluralLabel}
                  sectorType={sector.type}
                />
              </div>
            )}

            {/* --------------------------------------------------------------------- */}
            {/* ROW 4: COLLAPSIBLE ANALYTICAL DRAWER (Lazy-Mounted on Open)           */}
            {/* --------------------------------------------------------------------- */}
            <div className="rounded-xl border border-slate-200/80 bg-white p-6 shadow-sm ring-1 ring-slate-900/5 backdrop-blur-md transition-all duration-200 dark:border-zinc-800/80 dark:bg-zinc-900/60 dark:ring-white/10 print:hidden">
              <button
                type="button"
                onClick={() => setDrawerOpen((o) => !o)}
                aria-expanded={drawerOpen}
                className="flex w-full cursor-pointer items-center justify-between text-right text-base font-bold text-slate-800 dark:text-zinc-200 select-none"
              >
                <div className="flex items-center gap-3">
                  <div
                    className={`flex h-9 w-9 items-center justify-center rounded-lg ${sector.theme.iconBox}`}
                  >
                    <BarChart3 className="h-4 w-4" />
                  </div>
                  <div>
                    <span className="text-base font-bold text-slate-900 dark:text-white">
                      تحليلات تشغيلية متقدمة
                    </span>
                    <p className="text-xs font-normal text-slate-500 dark:text-zinc-400 mt-0.5">
                      مؤشرات حجم النشاط، أداء الأصناف، والمقارنات التفصيلية
                    </p>
                  </div>
                </div>
                <div
                  className={`flex items-center gap-2 text-xs font-semibold text-slate-500 group-open:${sector.theme.accentText} dark:text-zinc-400`}
                >
                  <span className="hidden sm:inline">عرض / إخفاء</span>
                  <ChevronDown className="h-5 w-5 transition-transform duration-300 group-open:rotate-180" />
                </div>
              </button>

              {drawerOpen && (
                <div className="mt-6 space-y-6 border-t border-slate-100 pt-6 dark:border-zinc-800/80">
                  {/* 1. Top Macro KPIs (الكميات، الزوار/المنافذ، والمرتجعات) */}
                  <div className="break-inside-avoid">
                    <Suspense fallback={<KPIsSkeleton />}>
                      <ExecutiveKpisSection
                        startDate={dash.start}
                        endDate={dash.end}
                        selectedBranches={dash.effectiveBranches}
                        summary={dash.summary}
                        trend={dash.trend}
                        records={dash.records}
                        guests={dash.guests}
                        refreshTick={dash.refreshTick}
                        sectorType={sector.type}
                      />
                    </Suspense>
                  </div>

                  {/* 2. Spend Behavior & Operational Efficiency (Non-Gates; Gates is promoted above) */}
                  {sector.type !== 5 && (
                    <div className="break-inside-avoid">
                      <VisitorOutletPerformanceRow
                        totalRevenue={dash.summary?.totalSales ?? 0}
                        records={dash.records}
                        guests={dash.guests}
                        spendPerGuest={dash.spendPerGuest}
                        summary={dash.summary}
                        loading={dash.loading}
                        sectorType={sector.type}
                      />
                    </div>
                  )}

                  {dash.itemsError && (
                    <div
                      role="alert"
                      className="flex items-center gap-3 rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm font-medium text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300"
                    >
                      <AlertCircle className="h-5 w-5 shrink-0" />
                      تحليلات الأصناف غير متاحة: {dash.itemsError}
                    </div>
                  )}

                  {/* 2. Best & Worst Sellers (الأفضل مبيعاً والراكد) */}
                  <div className="break-inside-avoid">
                    <TopItemsWidget
                      items={effectiveTopItems}
                      slowItems={
                        dash.slowItems.length > 0
                          ? dash.slowItems
                          : (dash.itemsData?.slowItems ?? [])
                      }
                      mode={dash.itemMode}
                      onModeChange={dash.setItemMode}
                      metric={dash.itemMetric}
                      onMetricChange={dash.setItemMetric}
                      scopeLabel={dash.topScopeLabel}
                      loading={dash.itemsLoading}
                      sectorType={sector.type}
                    />
                  </div>

                  {/* 3. Item Sales Analysis (تحليل مبيعات الأصناف - ABC Classification) */}
                  <div className="break-inside-avoid">
                    <ItemSalesPerformance
                      startDate={dash.start}
                      endDate={dash.end}
                      selectedBranches={dash.effectiveBranches}
                      sectorType={sector.type}
                    />
                  </div>

                  {/* 4. Duel Card & 2D Interactive Map */}
                  <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
                    <div className="lg:col-span-12 xl:col-span-5">
                      <DuelCard
                        duel={effectiveDuel}
                        loading={dash.itemsLoading}
                        sectorType={sector.type}
                      />
                    </div>
                    <div className="lg:col-span-12 xl:col-span-7">
                      <section className="rounded-xl border border-slate-200/80 bg-slate-50/50 p-5 shadow-2xs ring-1 ring-slate-900/5 backdrop-blur-md dark:border-zinc-800/80 dark:bg-zinc-900/40 dark:ring-white/10">
                        <div className="mb-4">
                          <h3 className="text-base font-bold text-slate-900 dark:text-white">
                            خريطة المحلات ونشاط المبيعات
                          </h3>
                          <p className="mt-0.5 text-xs text-slate-500 dark:text-zinc-400">
                            اللون يعبّر عن سرعة المبيعات — انقر على منفذ لتصفية
                            البيانات
                          </p>
                        </div>
                        <ParkMap
                          outlets={
                            dash.outlets.length > 0
                              ? dash.outlets
                              : (dash.itemsData?.allOutlets ??
                                dash.itemsData?.outlets ??
                                [])
                          }
                          selected={dash.selected}
                          onSelect={dash.selectFromMap}
                        />
                      </section>
                    </div>
                  </div>

                  {/* 5. Invoices Ledger */}
                  <div className="break-inside-avoid">
                    <InvoicesTable
                      invoices={
                        dash.invoicesData.length > 0
                          ? dash.invoicesData
                          : undefined
                      }
                      loading={dash.loading}
                    />
                  </div>
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Modular Print Configuration Modal */}
      <PrintConfigModal
        isOpen={dash.printModalOpen}
        onClose={() => dash.setPrintModalOpen(false)}
        config={dash.printConfig}
        onChange={dash.setPrintConfig}
        onPrint={dash.handlePrint}
      />

      {/* External Gate Sales Adjustments Modal (SectorType = 5) */}
      {sector.type === 5 && (
        <GateAdjustmentsModal
          isOpen={isGateAdjustmentsOpen}
          onClose={() => setIsGateAdjustmentsOpen(false)}
          onSaved={() => dash.triggerRefresh()}
          currentDate={dash.start}
        />
      )}
    </div>
  );
}

export default SectorDashboard;
