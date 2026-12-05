'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { saveAs } from 'file-saver';
import {
  FerrisWheel,
  Upload,
  FileSpreadsheet,
  CheckCircle2,
  AlertTriangle,
  Download,
  RefreshCw,
  ClipboardPaste,
  Calendar,
  Save,
  Landmark,
} from 'lucide-react';
import { ThemeToggle } from '@/components/dashboard/ThemeToggle';
import { FinancialDatePicker } from '@/components/ui/FinancialDatePicker';
import { getSectorTheme } from '@/lib/sectorTheme';
import {
  buildThreeSheetReconciliationWorkbook,
  DailyReconciliationRow,
  ManualInputEntry,
  parseDelimitedManualText,
  parseManualWorkbookBuffer,
  round2,
  SettlementSheetRow,
  SystemBreakdownRow,
} from '@/lib/reconciliationWorkbook';

interface CompareResponse {
  success: boolean;
  meta: {
    startDate: string;
    endDate: string;
    tolerance: number;
    totalDaysEvaluated: number;
  };
  summary: {
    totalDaysEvaluated: number;
    matchedDaysCount: number;
    discrepancyDaysCount: number;
    totalSystemAmount: number;
    totalManualAmount: number;
    totalVarianceAmount: number;
    settlementRowsCount: number;
  };
  rideColumns: string[];
  systemBreakdownRows: SystemBreakdownRow[];
  dailyComparisons: DailyReconciliationRow[];
  settlementRows: SettlementSheetRow[];
}

const fmtMoney = (n: number) =>
  new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n || 0);

export function MajorRidesReconciliationDashboard() {
  const [startDate, setStartDate] = useState('2026-11-01');
  const [endDate, setEndDate] = useState('2026-11-30');
  const [tolerance, setTolerance] = useState(0.5);
  const [pasteText, setPasteText] = useState('');
  const [dailyCashMap, setDailyCashMap] = useState<Record<string, string>>({});
  const [hasUnsavedCashEdits, setHasUnsavedCashEdits] = useState(false);
  const [lastSavedAt, setLastSavedAt] = useState<string | null>(null);
  const [result, setResult] = useState<CompareResponse | null>(null);
  const [rows, setRows] = useState<SettlementSheetRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sourceLabel, setSourceLabel] = useState<string>('إدخال يدوي مباشر أو استيراد شيت');

  const buildManualEntriesFromMap = useCallback((cashMap: Record<string, string>): ManualInputEntry[] => {
    const entries: ManualInputEntry[] = [];
    for (const [date, raw] of Object.entries(cashMap)) {
      const trimmed = raw.trim();
      if (trimmed === '') continue;
      const num = Number(trimmed.replace(/,/g, ''));
      if (Number.isFinite(num)) {
        entries.push({ date, manualTotal: num });
      }
    }
    return entries.sort((a, b) => a.date.localeCompare(b.date));
  }, []);

  const runCompare = useCallback(
    async ({
      sDate = startDate,
      eDate = endDate,
      cashMap = dailyCashMap,
      tol = tolerance,
      markSaved = false,
    }: {
      sDate?: string;
      eDate?: string;
      cashMap?: Record<string, string>;
      tol?: number;
      markSaved?: boolean;
    } = {}): Promise<{
      systemBreakdown: SystemBreakdownRow[];
      rideColumns: string[];
      daily: DailyReconciliationRow[];
      settlement: SettlementSheetRow[];
    } | null> => {
      setLoading(true);
      setError(null);
      try {
        const manualEntries = buildManualEntriesFromMap(cashMap);
        const res = await fetch('/api/reports/rides-reconciliation/compare', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            startDate: sDate,
            endDate: eDate,
            manualEntries,
            tolerance: tol,
          }),
        });
        const json = (await res.json()) as CompareResponse & { message?: string };
        if (!res.ok || !json.success) {
          throw new Error(json.message || `خطأ في الخادم (${res.status})`);
        }
        setResult(json);

        // الحفاظ على تعديلات المحاسب في الشيت التالت للأيام التي لم يتغير فرقها
        const prevByDate = new Map(rows.map((r) => [r.date, r]));
        const nextSettlement = (json.settlementRows || []).map((incoming) => {
          const existing = prevByDate.get(incoming.date);
          if (existing && Math.abs(existing.difference - incoming.difference) < 0.01) {
            return {
              ...incoming,
              itemCode: existing.itemCode,
              itemName: existing.itemName,
              unitCode: existing.unitCode,
              unitName: existing.unitName,
              quantity: existing.quantity,
              unitPrice: existing.unitPrice,
              total: existing.total,
            };
          }
          return incoming;
        });

        setRows(nextSettlement);

        if (markSaved) {
          setHasUnsavedCashEdits(false);
          setLastSavedAt(
            new Date().toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
          );
        }

        return {
          systemBreakdown: json.systemBreakdownRows || [],
          rideColumns: json.rideColumns || [],
          daily: json.dailyComparisons || [],
          settlement: nextSettlement,
        };
      } catch (err) {
        setError(err instanceof Error ? err.message : 'تعذر تنفيذ المطابقة اليومية');
        return null;
      } finally {
        setLoading(false);
      }
    },
    [startDate, endDate, dailyCashMap, tolerance, buildManualEntriesFromMap, rows]
  );

  // تحميل تقرير الأساس (الألعاب الكبرى) تلقائياً عند فتح الصفحة
  useEffect(() => {
    runCompare({ sDate: startDate, eDate: endDate, cashMap: {}, tol: tolerance });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const mergeEntriesIntoCashMap = (parsed: ManualInputEntry[]) => {
    const totalsByDate = new Map<string, number>();
    for (const item of parsed) {
      totalsByDate.set(item.date, round2((totalsByDate.get(item.date) || 0) + item.manualTotal));
    }
    setDailyCashMap((prev) => {
      const next = { ...prev };
      for (const [d, amt] of totalsByDate.entries()) {
        next[d] = String(amt);
      }
      return next;
    });
    setHasUnsavedCashEdits(true);
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setError(null);
    const fallbackYear = Number(startDate.slice(0, 4)) || 2026;

    try {
      const lower = file.name.toLowerCase();
      if (lower.endsWith('.csv') || lower.endsWith('.tsv') || lower.endsWith('.txt')) {
        const text = await file.text();
        const parsed = parseDelimitedManualText(text, fallbackYear);
        mergeEntriesIntoCashMap(parsed);
        setSourceLabel(`${file.name} (${parsed.length} صف)`);
        return;
      }

      if (lower.endsWith('.xlsx')) {
        const buf = await file.arrayBuffer();
        const { entries, sheetName } = await parseManualWorkbookBuffer(buf, { fallbackYear });
        mergeEntriesIntoCashMap(entries);
        setSourceLabel(`${file.name} — شيت "${sheetName}" (${entries.length} صف)`);
        return;
      }

      throw new Error(
        'ملفات .xls الثنائية القديمة يُفضّل حفظها كـ .xlsx أو .csv، أو لصق الصفوف مباشرة في مربع اللصق أدناه.'
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر قراءة الملف');
    }
  };

  const handleParsePaste = () => {
    setError(null);
    const parsed = parseDelimitedManualText(pasteText, Number(startDate.slice(0, 4)) || 2026);
    if (parsed.length === 0) {
      setError('لم يتم التعرف على صفوف صالحة (تأكد من وجود التاريخ والمبلغ في كل سطر).');
      return;
    }
    mergeEntriesIntoCashMap(parsed);
    setSourceLabel(`بيانات ملصوقة (${parsed.length} صف)`);
  };

  const handleDailyCashInput = (date: string, val: string) => {
    setDailyCashMap((prev) => ({ ...prev, [date]: val }));
    setHasUnsavedCashEdits(true);
  };

  const handleSaveAndPushToThirdSheet = () => {
    runCompare({
      sDate: startDate,
      eDate: endDate,
      cashMap: dailyCashMap,
      tol: tolerance,
      markSaved: true,
    });
  };

  // زر واحد موحّد: يحفظ/يحدّث المطابقة ثم يولّد ويصدّر الـ 3 شيتات معاً (System + Manual + Settlement)
  const handleGenerateAndExportAllSheets = async () => {
    let systemBreakdownData = result?.systemBreakdownRows || [];
    let rideColumnsData = result?.rideColumns || [];
    let dailyData = result?.dailyComparisons || [];
    let settlementData = rows;

    if (hasUnsavedCashEdits || !result) {
      const synced = await runCompare({
        sDate: startDate,
        eDate: endDate,
        cashMap: dailyCashMap,
        tol: tolerance,
        markSaved: true,
      });
      if (!synced) return;
      systemBreakdownData = synced.systemBreakdown;
      rideColumnsData = synced.rideColumns;
      dailyData = synced.daily;
      settlementData = synced.settlement;
    }

    const theme = getSectorTheme(2);
    const buffer = await buildThreeSheetReconciliationWorkbook({
      systemBreakdownRows: systemBreakdownData,
      rideColumns: rideColumnsData,
      dailyRows: dailyData,
      settlementRows: settlementData,
      dailyCashMap,
      tolerance,
      startDate,
      endDate,
      excelTheme: theme.excel,
    });

    saveAs(
      new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }),
      `مطابقة_الألعاب_الكبرى_${startDate}_إلى_${endDate}.xlsx`
    );
  };

  const updateRowField = (id: string, patch: Partial<SettlementSheetRow>) => {
    setRows((prev) =>
      prev.map((r) => {
        if (r.id !== id) return r;
        const next = { ...r, ...patch };
        next.total = round2(Number(next.quantity || 0) * Number(next.unitPrice || 0));
        return next;
      })
    );
  };

  const settlementSum = useMemo(
    () => rows.reduce((acc, r) => acc + (Number(r.total) || 0), 0),
    [rows]
  );

  const liveCashCount = useMemo(
    () => buildManualEntriesFromMap(dailyCashMap).length,
    [dailyCashMap, buildManualEntriesFromMap]
  );

  return (
    <div dir="rtl" className="min-h-screen bg-slate-50 text-slate-900 dark:bg-[#09090b] dark:text-zinc-100 p-4 md:p-6 space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm dark:border-zinc-800 dark:bg-zinc-900/70">
        <div className="flex items-center gap-3">
          <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-orange-500/15 text-orange-600 dark:text-orange-400">
            <FerrisWheel className="h-6 w-6" />
          </div>
          <div>
            <h1 className="text-xl font-black">مطابقة الألعاب الكبرى يوم بيوم</h1>
            <p className="text-xs text-slate-500 dark:text-zinc-400">
              System (إجمالي الألعاب الكبرى) + Manual (الكاش والخزنة) ← Settlement (الشيت التالت للفروق فقط)
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => runCompare({ sDate: startDate, eDate: endDate, cashMap: dailyCashMap, tol: tolerance })}
            disabled={loading}
            className="inline-flex items-center gap-2 rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-bold text-slate-700 shadow-xs hover:bg-slate-100 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>تحديث الألعاب الكبرى</span>
          </button>

          <button
            type="button"
            onClick={handleGenerateAndExportAllSheets}
            disabled={loading || (!result && !hasUnsavedCashEdits)}
            className="inline-flex items-center gap-2 rounded-xl bg-emerald-600 px-5 py-2.5 text-xs font-bold text-white shadow-sm hover:bg-emerald-700 disabled:opacity-40"
          >
            <Download className="h-4 w-4" />
            <span>توليد وتصدير ملف المطابقة (3 شيتات .xlsx)</span>
          </button>

          <ThemeToggle />
        </div>
      </div>

      {/* Controls & Input Source */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <div className="lg:col-span-6 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm dark:border-zinc-800 dark:bg-zinc-900/70 space-y-4">
          <div className="flex items-center gap-2 text-sm font-bold text-orange-600 dark:text-orange-400">
            <Calendar className="h-4 w-4" />
            <span>نطاق المطابقة وهامش التطابق</span>
          </div>

          <FinancialDatePicker
            startDate={startDate}
            endDate={endDate}
            onChange={(s, e) => {
              setStartDate(s);
              setEndDate(e);
              runCompare({ sDate: s, eDate: e, cashMap: dailyCashMap, tol: tolerance });
            }}
            disabled={loading}
            sectorType={2}
          />

          <label className="text-xs space-y-1 block">
            <span className="text-slate-500 dark:text-zinc-400">هامش التطابق (ج.م) — ما دونه يُعتبر مطابقاً ويُستبعد</span>
            <input
              type="number"
              step="0.1"
              min="0"
              value={tolerance}
              onChange={(e) => setTolerance(Number(e.target.value) || 0)}
              className="w-40 rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-mono text-sm dark:border-zinc-700 dark:bg-zinc-950"
            />
          </label>

          <div className="flex flex-wrap items-center gap-2 pt-1">
            <label className="inline-flex cursor-pointer items-center gap-2 rounded-xl border border-orange-300 bg-orange-50 px-3.5 py-2 text-xs font-bold text-orange-700 hover:bg-orange-100 dark:border-orange-800 dark:bg-orange-950/40 dark:text-orange-300">
              <Upload className="h-4 w-4" />
              <span>استيراد شيت (.xlsx / .csv)</span>
              <input type="file" accept=".xlsx,.csv,.tsv,.txt" onChange={handleFileUpload} className="hidden" />
            </label>
            <span className="text-xs text-slate-500 dark:text-zinc-400">{sourceLabel}</span>
          </div>
        </div>

        <div className="lg:col-span-6 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm dark:border-zinc-800 dark:bg-zinc-900/70 space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 text-sm font-bold">
              <ClipboardPaste className="h-4 w-4 text-orange-500" />
              <span>لصق سريع لصفوف الكاش / المانيوال</span>
            </div>
            <button
              type="button"
              onClick={handleParsePaste}
              className="rounded-lg bg-slate-800 px-3 py-1.5 text-xs font-bold text-white hover:bg-slate-700 dark:bg-zinc-700"
            >
              توزيع على الأيام
            </button>
          </div>
          <textarea
            rows={3}
            value={pasteText}
            onChange={(e) => setPasteText(e.target.value)}
            placeholder={'مثال:\n2026-11-01\t45200\n2026-11-02\t38900'}
            className="w-full rounded-xl border border-slate-300 bg-slate-50 p-3 font-mono text-xs dark:border-zinc-700 dark:bg-zinc-950"
          />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs text-slate-500 dark:text-zinc-400">
              أيام الكاش المدخلة: <strong>{liveCashCount}</strong>
            </span>
            <button
              type="button"
              onClick={handleSaveAndPushToThirdSheet}
              disabled={loading}
              className="inline-flex items-center gap-2 rounded-xl bg-orange-600 px-5 py-2 text-xs font-bold text-white shadow-sm hover:bg-orange-700 disabled:opacity-50"
            >
              <Save className="h-4 w-4" />
              <span>{loading ? 'جاري التحديث...' : 'حفظ وتحديث التسوية ← الشيت التالت'}</span>
            </button>
          </div>
        </div>
      </div>

      {error && (
        <div className="flex items-center gap-2 rounded-xl border border-rose-300 bg-rose-50 p-3 text-sm font-semibold text-rose-700 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-300">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* Summary Cards */}
      {result && (
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
          <div className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900/70">
            <div className="text-xs text-slate-500">أيام الألعاب الكبرى</div>
            <div className="mt-1 text-2xl font-black">{result.summary.totalDaysEvaluated}</div>
          </div>
          <div className="rounded-2xl border border-emerald-200 bg-emerald-50/70 p-4 dark:border-emerald-900/60 dark:bg-emerald-950/20">
            <div className="flex items-center gap-1 text-xs text-emerald-700 dark:text-emerald-400">
              <CheckCircle2 className="h-3.5 w-3.5" />
              <span>أيام مطابقة (تم استبعادها)</span>
            </div>
            <div className="mt-1 text-2xl font-black text-emerald-700 dark:text-emerald-400">
              {result.summary.matchedDaysCount}
            </div>
          </div>
          <div className="rounded-2xl border border-amber-200 bg-amber-50/70 p-4 dark:border-amber-900/60 dark:bg-amber-950/20">
            <div className="flex items-center gap-1 text-xs text-amber-700 dark:text-amber-400">
              <AlertTriangle className="h-3.5 w-3.5" />
              <span>أيام بها فروق (بالشيت التالت)</span>
            </div>
            <div className="mt-1 text-2xl font-black text-amber-700 dark:text-amber-400">
              {result.summary.discrepancyDaysCount}
            </div>
          </div>
          <div className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900/70">
            <div className="text-xs text-slate-500">إجمالي الشيت التالت</div>
            <div className="mt-1 text-2xl font-black text-orange-600 dark:text-orange-400">
              {fmtMoney(settlementSum)} ج.م
            </div>
          </div>
        </div>
      )}

      {/* Section 2: Day-by-Day Cash / Treasury Table */}
      {result && (
        <div className="rounded-2xl border border-slate-200 bg-white shadow-sm dark:border-zinc-800 dark:bg-zinc-900/70 overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 p-4 dark:border-zinc-800">
            <div className="flex items-center gap-2">
              <Landmark className="h-5 w-5 text-orange-500" />
              <div>
                <h2 className="font-bold text-sm">جدول الكاش / الخزنة يوم بيوم</h2>
                <p className="text-[11px] text-slate-500 dark:text-zinc-400">
                  أدخل رصيد الكاش / الخزنة لكل يوم ثم اضغط &quot;حفظ وتحديث التسوية&quot;
                  {lastSavedAt ? ` — آخر حفظ: ${lastSavedAt}` : ''}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2">
              {hasUnsavedCashEdits && (
                <span className="rounded-full bg-amber-100 px-2.5 py-1 text-[11px] font-bold text-amber-700 dark:bg-amber-950/60 dark:text-amber-300">
                  تعديلات غير محفوظة
                </span>
              )}
              <button
                type="button"
                onClick={handleSaveAndPushToThirdSheet}
                disabled={loading}
                className="inline-flex items-center gap-1.5 rounded-xl bg-orange-600 px-4 py-2 text-xs font-bold text-white hover:bg-orange-700 disabled:opacity-50"
              >
                <Save className="h-3.5 w-3.5" />
                <span>حفظ وتحديث التسوية</span>
              </button>
            </div>
          </div>

          {result.dailyComparisons.length === 0 ? (
            <div className="p-6 text-center text-sm text-slate-500">
              لا توجد بيانات للألعاب الكبرى في النطاق المحدد.
            </div>
          ) : (
            <div className="overflow-x-auto max-h-[380px]">
              <table className="w-full text-right text-xs">
                <thead className="sticky top-0 z-10 bg-slate-100 text-slate-600 dark:bg-zinc-800 dark:text-zinc-300">
                  <tr>
                    <th className="p-3">التاريخ</th>
                    <th className="p-3">CASH</th>
                    <th className="p-3">VISA</th>
                    <th className="p-3">COPON / C.L</th>
                    <th className="p-3">TOTAL REV (السيستم)</th>
                    <th className="p-3">Paid Rides / الخزنة (المانيوال)</th>
                    <th className="p-3">الفرق</th>
                    <th className="p-3">الحالة</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-zinc-800">
                  {result.dailyComparisons.map((d) => {
                    const rawVal = dailyCashMap[d.date] ?? '';
                    const hasTyped = rawVal.trim() !== '' && Number.isFinite(Number(rawVal.replace(/,/g, '')));
                    const liveManual = hasTyped ? Number(rawVal.replace(/,/g, '')) : null;
                    const liveDiff = liveManual !== null ? round2(liveManual - d.systemTotal) : 0;
                    const isMatched = liveManual !== null && Math.abs(liveDiff) <= tolerance;

                    return (
                      <tr key={d.date} className="hover:bg-slate-50/80 dark:hover:bg-zinc-800/40">
                        <td className="p-2.5 font-mono font-bold whitespace-nowrap" dir="ltr">
                          {d.date}
                        </td>
                        <td className="p-2.5 font-mono tabular-nums text-slate-600 dark:text-zinc-400">
                          {fmtMoney(d.systemCash)}
                        </td>
                        <td className="p-2.5 font-mono tabular-nums text-slate-600 dark:text-zinc-400">
                          {fmtMoney(d.systemVisa)}
                        </td>
                        <td className="p-2.5 font-mono tabular-nums text-slate-600 dark:text-zinc-400">
                          {fmtMoney(d.systemCl)}
                        </td>
                        <td className="p-2.5 font-mono tabular-nums font-bold">
                          {fmtMoney(d.systemTotal)}
                        </td>
                        <td className="p-2">
                          <input
                            type="number"
                            step="0.01"
                            dir="ltr"
                            value={rawVal}
                            placeholder="أدخل المبلغ"
                            onChange={(e) => handleDailyCashInput(d.date, e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                e.preventDefault();
                                handleSaveAndPushToThirdSheet();
                              }
                            }}
                            className="w-32 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs font-bold tabular-nums outline-none focus:border-orange-500 dark:border-zinc-700 dark:bg-zinc-950"
                          />
                        </td>
                        <td
                          className={`p-2.5 font-mono tabular-nums font-bold ${
                            liveManual === null
                              ? 'text-slate-400 dark:text-zinc-500'
                              : isMatched
                                ? 'text-emerald-600 dark:text-emerald-400'
                                : liveDiff > 0
                                  ? 'text-amber-600 dark:text-amber-400'
                                  : 'text-rose-600 dark:text-rose-400'
                          }`}
                          dir="ltr"
                        >
                          {liveManual === null
                            ? '—'
                            : isMatched
                              ? '0.00'
                              : `${liveDiff > 0 ? '+' : ''}${fmtMoney(liveDiff)}`}
                        </td>
                        <td className="p-2.5">
                          {liveManual === null ? (
                            <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-bold text-slate-600 dark:bg-zinc-800 dark:text-zinc-400">
                              بانتظار الإدخال
                            </span>
                          ) : isMatched ? (
                            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-bold text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
                              <CheckCircle2 className="h-3 w-3" />
                              مطابق (مستبعد)
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-bold text-amber-700 dark:bg-amber-950/60 dark:text-amber-300">
                              <AlertTriangle className="h-3 w-3" />
                              يوجد فرق
                            </span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Section 3: Settlement Sheet (الشيت التالت - الأعمدة السبعة المطلوبة فقط) */}
      {result && (
        <div className="rounded-2xl border border-slate-200 bg-white shadow-sm dark:border-zinc-800 dark:bg-zinc-900/70 overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 p-4 dark:border-zinc-800">
            <div className="flex items-center gap-2">
              <FileSpreadsheet className="h-5 w-5 text-orange-500" />
              <div>
                <h2 className="font-bold text-sm">الشيت التالت — بنود التسوية (الفروق غير الصفرية فقط)</h2>
                <p className="text-[11px] text-slate-500 dark:text-zinc-400">
                  الأعمدة القياسية: كود الصنف، اسم الصنف، كود الوحدة، الوحده، الكمية، السعر، الاجمالي
                </p>
              </div>
            </div>
          </div>

          {rows.length === 0 ? (
            <div className="p-8 text-center text-sm text-emerald-600 dark:text-emerald-400 font-semibold">
              لا توجد فروق فعلية للتسوية في النطاق المحدد (الأيام المدخلة مطابقة أو بانتظار إدخال الكاش).
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-right text-xs">
                <thead className="bg-slate-100 text-slate-600 dark:bg-zinc-800/80 dark:text-zinc-300">
                  <tr>
                    <th className="p-3">التاريخ</th>
                    <th className="p-3">الفرق</th>
                    <th className="p-3">كود الصنف</th>
                    <th className="p-3">اسم الصنف</th>
                    <th className="p-3">كود الوحدة</th>
                    <th className="p-3">الوحده</th>
                    <th className="p-3">الكمية</th>
                    <th className="p-3">السعر</th>
                    <th className="p-3">الاجمالي</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-zinc-800">
                  {rows.map((r) => (
                    <tr key={r.id} className="hover:bg-slate-50/80 dark:hover:bg-zinc-800/40">
                      <td className="p-2.5 font-mono font-semibold whitespace-nowrap" dir="ltr">
                        {r.date}
                      </td>
                      <td
                        className={`p-2.5 font-mono tabular-nums font-bold ${
                          r.difference > 0 ? 'text-amber-600' : 'text-rose-600'
                        }`}
                        dir="ltr"
                      >
                        {r.difference > 0 ? '+' : ''}
                        {fmtMoney(r.difference)}
                      </td>
                      <td className="p-2">
                        <input
                          value={r.itemCode}
                          placeholder="كود الصنف"
                          onChange={(e) => updateRowField(r.id, { itemCode: e.target.value })}
                          className="w-24 rounded border border-slate-300 px-2 py-1 font-mono dark:border-zinc-700 dark:bg-zinc-950"
                        />
                      </td>
                      <td className="p-2 min-w-[180px]">
                        <input
                          value={r.itemName}
                          placeholder="اسم الصنف"
                          onChange={(e) => updateRowField(r.id, { itemName: e.target.value })}
                          className="w-full rounded border border-slate-300 px-2 py-1 dark:border-zinc-700 dark:bg-zinc-950"
                        />
                      </td>
                      <td className="p-2">
                        <input
                          value={r.unitCode}
                          onChange={(e) => updateRowField(r.id, { unitCode: e.target.value })}
                          className="w-16 rounded border border-slate-300 px-2 py-1 font-mono dark:border-zinc-700 dark:bg-zinc-950"
                        />
                      </td>
                      <td className="p-2">
                        <input
                          value={r.unitName}
                          onChange={(e) => updateRowField(r.id, { unitName: e.target.value })}
                          className="w-20 rounded border border-slate-300 px-2 py-1 dark:border-zinc-700 dark:bg-zinc-950"
                        />
                      </td>
                      <td className="p-2">
                        <input
                          type="number"
                          step="0.01"
                          value={r.quantity}
                          onChange={(e) => updateRowField(r.id, { quantity: Number(e.target.value) || 0 })}
                          className="w-20 rounded border border-slate-300 px-2 py-1 font-mono dark:border-zinc-700 dark:bg-zinc-950"
                        />
                      </td>
                      <td className="p-2">
                        <input
                          type="number"
                          step="0.01"
                          value={r.unitPrice}
                          onChange={(e) => updateRowField(r.id, { unitPrice: Number(e.target.value) || 0 })}
                          className="w-20 rounded border border-slate-300 px-2 py-1 font-mono dark:border-zinc-700 dark:bg-zinc-950"
                        />
                      </td>
                      <td className="p-2.5 font-mono tabular-nums font-bold text-slate-900 dark:text-white">
                        {fmtMoney(r.total)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
