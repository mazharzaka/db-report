'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Database,
  Eye,
  FileSpreadsheet,
  Globe,
  RefreshCw,
  Search,
  Send,
  ShieldCheck,
  Wrench,
  X,
  XCircle,
} from 'lucide-react';
import type {
  AutoFixResult,
  AvailablePosDevice,
} from '@/src/modules/eta/types';

type ReceiptCategory = 'SC' | 'SR' | 'SN';
type ViewMode = 'eta' | 'errors';

interface ReceiptRow {
  id: string;
  dateTime: string;
  posBranch: string;
  posSerial: string;
  receiptType: ReceiptCategory;
  totalAmount: number;
  status: 'valid' | 'rejected';
}

interface ErrorRow {
  id: string;
  docNoEta: string;
  date: string;
  branchCode: number | null;
  documentType: ReceiptCategory;
  total: number;
  vat: number;
  net: number;
  details: string;
  uuid: string;
  submissionId: string;
}

interface LiveApiReceipt {
  receiptNumber?: string;
  id?: string;
  internalID?: string;
  dateTimeIssued?: string;
  date?: string;
  posSerialNumber?: string;
  posSerial?: string;
  submitterName?: string;
  posName?: string;
  branchName?: string;
  typeName?: string;
  receiptType?: string;
  typeCode?: string;
  totalAmount?: number;
  total?: number;
  status?: string;
}

const RECEIPT_TYPE_LABELS: Record<ReceiptCategory, string> = {
  SC: 'المطاعم والكافيهات (SC)',
  SR: 'الكرافانات والتجزئة (SR)',
  SN: 'التذاكر والترفيه (SN)',
};

function getTodayYmd(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function getWeekAgoYmd(): string {
  const now = new Date();
  now.setDate(now.getDate() - 7);
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function formatEgp(amount: number): string {
  return amount.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function splitDateTime(value: string): { date: string; time: string } {
  if (!value) return { date: '—', time: '' };
  if (value.includes('T')) {
    const [d, t] = value.split('T');
    return { date: d, time: t.slice(0, 8).replace('Z', '') };
  }
  const parts = value.trim().split(' ');
  return { date: parts[0] || '—', time: parts[1] ?? '' };
}

function normalizeReceiptCategory(raw?: string): ReceiptCategory {
  const upper = (raw ?? '').trim().toUpperCase();
  if (upper === 'SC' || upper === 'SR' || upper === 'SN') {
    return upper;
  }
  return 'SN';
}

function formatEtaErrorDetails(rawDetails: string): string {
  const trimmed = rawDetails.trim();
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) {
    return trimmed;
  }
  try {
    const parsed = JSON.parse(trimmed) as {
      error?: {
        message?: string;
        details?: Array<{ code?: string; message?: string; target?: string }>;
      };
      message?: string;
    };
    const inner = parsed.error?.details;
    if (Array.isArray(inner) && inner.length > 0) {
      return inner
        .map((d) =>
          d.code ? `[${d.code}] ${d.message ?? ''}` : d.message ?? ''
        )
        .filter(Boolean)
        .join(' | ');
    }
    return parsed.error?.message || parsed.message || trimmed;
  } catch {
    return trimmed;
  }
}

export default function EtaGuardianPage() {
  const [fromDate, setFromDate] = useState<string>(getWeekAgoYmd);
  const [toDate, setToDate] = useState<string>(getTodayYmd);
  const [posFilter, setPosFilter] = useState<string>('all');
  const [typeFilter, setTypeFilter] = useState<'all' | ReceiptCategory>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'Valid' | 'Invalid'>('all');
  const [viewMode, setViewMode] = useState<ViewMode>('eta');

  // Live ETA state
  const [rows, setRows] = useState<ReceiptRow[]>([]);
  const [availablePos, setAvailablePos] = useState<AvailablePosDevice[]>([]);
  const [etaTotalCount, setEtaTotalCount] = useState<number>(0);
  const [etaTotalPages, setEtaTotalPages] = useState<number>(1);
  const [etaPageNo, setEtaPageNo] = useState<number>(1);

  // Local SQL Errors state
  const [errorRows, setErrorRows] = useState<ErrorRow[]>([]);
  const [errorsTotalCount, setErrorsTotalCount] = useState<number>(0);
  const [errorsTotalPages, setErrorsTotalPages] = useState<number>(1);
  const [errorsPageNo, setErrorsPageNo] = useState<number>(1);

  const [pageSize, setPageSize] = useState<number>(50);
  const [loadingEta, setLoadingEta] = useState<boolean>(true);
  const [loadingErrors, setLoadingErrors] = useState<boolean>(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [dryRunLoadingId, setDryRunLoadingId] = useState<string | null>(null);
  const [expandedDryRunId, setExpandedDryRunId] = useState<string | null>(null);
  const [dryRunResults, setDryRunResults] = useState<
    Record<string, AutoFixResult & { submitted?: boolean; error?: string }>
  >({});
  const [resubmitLoadingId, setResubmitLoadingId] = useState<string | null>(null);
  const [resubmitResults, setResubmitResults] = useState<
    Record<
      string,
      {
        submitted: boolean;
        status?: number;
        submissionId?: string;
        acceptedDocuments?: unknown[];
        rejectedDocuments?: unknown[];
        newUuid?: string;
        docNoEta?: string;
        usedFallbackBranch?: number | null;
        error?: string;
      }
    >
  >({});

  const handleDryRunFix = useCallback(
    async (rowId: string) => {
      if (expandedDryRunId === rowId && dryRunResults[rowId]) {
        setExpandedDryRunId(null);
        return;
      }

      setExpandedDryRunId(rowId);
      if (dryRunResults[rowId]) return;

      setDryRunLoadingId(rowId);
      try {
        const res = await fetch('/api/eta/dry-run-fix', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: rowId }),
        });
        const payload = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(
            payload?.error ||
              payload?.message ||
              `تعذر تشغيل معاينة الإصلاح (رمز ${res.status}).`
          );
        }
        setDryRunResults((prev) => ({
          ...prev,
          [rowId]: payload,
        }));
      } catch (err) {
        const msg =
          err instanceof Error ? err.message : 'تعذر تشغيل معاينة الإصلاح.';
        setDryRunResults((prev) => ({
          ...prev,
          [rowId]: {
            fixable: false,
            rule: 'UNKNOWN',
            explanationAr: msg,
            error: msg,
          },
        }));
      } finally {
        setDryRunLoadingId(null);
      }
    },
    [dryRunResults, expandedDryRunId]
  );

  const loadEtaReceipts = useCallback(async () => {
    if (!fromDate || !toDate || fromDate > toDate) {
      setLoadingEta(false);
      setErrorMessage(
        !fromDate || !toDate
          ? 'يرجى تحديد تاريخ البداية وتاريخ النهاية.'
          : 'تاريخ البداية يجب أن يكون قبل أو يساوي تاريخ النهاية.'
      );
      return;
    }

    setLoadingEta(true);
    setErrorMessage(null);
    try {
      const params = new URLSearchParams();
      if (fromDate) params.set('from', fromDate);
      if (toDate) params.set('to', toDate);
      if (posFilter !== 'all') params.set('pos', posFilter);
      if (typeFilter !== 'all') params.set('type', typeFilter);
      if (statusFilter === 'Valid') params.set('status', 'Valid');
      params.set('pageNo', String(etaPageNo));
      params.set('pageSize', String(pageSize));

      const response = await fetch(`/api/eta/receipts?${params.toString()}`, {
        cache: 'no-store',
      });

      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(
          payload?.error ||
            payload?.message ||
            `تعذر تحميل الإيصالات من منظومة الضرائب (رمز ${response.status}).`
        );
      }

      const rawList: LiveApiReceipt[] = Array.isArray(payload)
        ? payload
        : payload.receipts ?? payload.data ?? payload.result ?? [];

      const mapped: ReceiptRow[] = rawList.map((item, index) => {
        const serial = String(item.posSerialNumber ?? item.posSerial ?? '');
        const branch = String(
          item.branchName ??
            item.posName ??
            item.submitterName ??
            serial ??
            'نقطة بيع دريم بارك'
        );
        const isInvalid =
          String(item.status ?? '').trim().toLowerCase() === 'invalid' ||
          String(item.status ?? '').trim().toLowerCase() === 'rejected';
        return {
          id: String(item.receiptNumber ?? item.id ?? item.internalID ?? `REC-${index + 1}`),
          dateTime: String(item.dateTimeIssued ?? item.date ?? ''),
          posBranch: branch,
          posSerial: serial,
          receiptType: normalizeReceiptCategory(
            item.typeName ?? item.receiptType ?? item.typeCode
          ),
          totalAmount: Number(item.totalAmount ?? item.total ?? 0),
          status: isInvalid ? 'rejected' : 'valid',
        };
      });

      setRows(mapped);
      setEtaTotalCount(Number(payload?.metadata?.totalCount ?? mapped.length));
      setEtaTotalPages(Math.max(1, Number(payload?.metadata?.totalPages ?? 1)));

      const incomingPos: AvailablePosDevice[] = Array.isArray(payload?.availablePos)
        ? payload.availablePos
        : [];
      if (incomingPos.length > 0) {
        setAvailablePos((prev) => {
          const map = new Map<string, AvailablePosDevice>();
          for (const d of prev) {
            if (d.posSerialNumber) map.set(d.posSerialNumber, d);
          }
          for (const d of incomingPos) {
            if (d.posSerialNumber) map.set(d.posSerialNumber, d);
          }
          return Array.from(map.values()).sort((a, b) =>
            a.submitterName.localeCompare(b.submitterName)
          );
        });
      }
    } catch (err) {
      setRows([]);
      setEtaTotalCount(0);
      setEtaTotalPages(1);
      setErrorMessage(
        err instanceof Error
          ? err.message
          : 'حدث خطأ أثناء الاتصال بمنظومة الضرائب الإلكترونية.'
      );
    } finally {
      setLoadingEta(false);
    }
  }, [fromDate, toDate, posFilter, typeFilter, statusFilter, etaPageNo, pageSize]);

  const loadSqlErrors = useCallback(async () => {
    if (!fromDate || !toDate || fromDate > toDate) {
      setLoadingErrors(false);
      setErrorMessage(
        !fromDate || !toDate
          ? 'يرجى تحديد تاريخ البداية وتاريخ النهاية.'
          : 'تاريخ البداية يجب أن يكون قبل أو يساوي تاريخ النهاية.'
      );
      return;
    }

    setLoadingErrors(true);
    setErrorMessage(null);
    try {
      const params = new URLSearchParams();
      if (fromDate) params.set('from', fromDate);
      if (toDate) params.set('to', toDate);
      if (typeFilter !== 'all') params.set('type', typeFilter);
      params.set('pageNo', String(errorsPageNo));
      params.set('pageSize', String(pageSize));

      const response = await fetch(`/api/eta/errors?${params.toString()}`, {
        cache: 'no-store',
      });

      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(
          payload?.error ||
            payload?.message ||
            `تعذر تحميل سجل الأخطاء المحلي (رمز ${response.status}).`
        );
      }

      const list: ErrorRow[] = Array.isArray(payload?.errors)
        ? payload.errors.map((item: Record<string, unknown>) => ({
            id: String(item.id ?? ''),
            docNoEta: String(item.docNoEta ?? ''),
            date: String(item.date ?? ''),
            branchCode: item.branchCode !== null ? Number(item.branchCode) : null,
            documentType: normalizeReceiptCategory(String(item.documentType ?? 'SN')),
            total: Number(item.total ?? 0),
            vat: Number(item.vat ?? 0),
            net: Number(item.net ?? 0),
            details: String(item.details ?? ''),
            uuid: String(item.uuid ?? ''),
            submissionId: String(item.submissionId ?? ''),
          }))
        : [];

      setErrorRows(list);
      setErrorsTotalCount(Number(payload?.metadata?.totalCount ?? list.length));
      setErrorsTotalPages(Math.max(1, Number(payload?.metadata?.totalPages ?? 1)));
    } catch (err) {
      setErrorRows([]);
      setErrorsTotalCount(0);
      setErrorsTotalPages(1);
      setErrorMessage(
        err instanceof Error
          ? err.message
          : 'تعذر قراءة سجل الأخطاء من قاعدة البيانات المحلية.'
      );
    } finally {
      setLoadingErrors(false);
    }
  }, [fromDate, toDate, typeFilter, errorsPageNo, pageSize]);

  const handleResubmitReceipt = useCallback(
    async (rowId: string) => {
      setResubmitLoadingId(rowId);
      try {
        const res = await fetch('/api/eta/resubmit', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: rowId }),
        });
        const payload = await res.json().catch(() => ({}));
        if (!res.ok) {
          setResubmitResults((prev) => ({
            ...prev,
            [rowId]: {
              submitted: Boolean(payload?.submitted),
              status: res.status,
              submissionId: payload?.submissionId,
              acceptedDocuments: payload?.acceptedDocuments,
              rejectedDocuments: payload?.rejectedDocuments,
              newUuid: payload?.newUuid,
              docNoEta: payload?.docNoEta,
              error:
                payload?.error ||
                payload?.message ||
                `تعذر إعادة إرسال الإيصال (رمز ${res.status}).`,
            },
          }));
          return;
        }

        setResubmitResults((prev) => ({
          ...prev,
          [rowId]: payload,
        }));

        const acceptedCount = Array.isArray(payload?.acceptedDocuments)
          ? payload.acceptedDocuments.length
          : 0;
        const rejectedCount = Array.isArray(payload?.rejectedDocuments)
          ? payload.rejectedDocuments.length
          : 0;
        if (acceptedCount > 0 && rejectedCount === 0) {
          void loadSqlErrors();
        }
      } catch (err) {
        setResubmitResults((prev) => ({
          ...prev,
          [rowId]: {
            submitted: false,
            error:
              err instanceof Error
                ? err.message
                : 'تعذر إعادة إرسال الإيصال للضرائب.',
          },
        }));
      } finally {
        setResubmitLoadingId(null);
      }
    },
    [loadSqlErrors]
  );

  const dateRangeError = useMemo(() => {
    if (!fromDate || !toDate) return 'يرجى تحديد تاريخ البداية وتاريخ النهاية.';
    if (fromDate > toDate) return 'تاريخ البداية يجب أن يكون قبل أو يساوي تاريخ النهاية.';
    return null;
  }, [fromDate, toDate]);

  useEffect(() => {
    if (dateRangeError) {
      setLoadingEta(false);
      return;
    }
    const timer = setTimeout(() => {
      void loadEtaReceipts();
    }, 350);
    return () => clearTimeout(timer);
  }, [loadEtaReceipts, dateRangeError]);

  useEffect(() => {
    if (dateRangeError) {
      setLoadingErrors(false);
      return;
    }
    const timer = setTimeout(() => {
      void loadSqlErrors();
    }, 350);
    return () => clearTimeout(timer);
  }, [loadSqlErrors, dateRangeError]);

  const handleRefresh = useCallback(() => {
    if (dateRangeError) {
      setErrorMessage(dateRangeError);
      return;
    }
    void loadEtaReceipts();
    void loadSqlErrors();
  }, [loadEtaReceipts, loadSqlErrors, dateRangeError]);

  const isLoading = viewMode === 'eta' ? loadingEta : loadingErrors;

  const kpis = useMemo(() => {
    const pageTotalValue = rows.reduce((sum, r) => sum + r.totalAmount, 0);
    const validCount = rows.filter((r) => r.status === 'valid').length;
    return {
      totalEtaCount: etaTotalCount,
      pageTotalValue,
      validCount,
      reviewCount: errorsTotalCount,
    };
  }, [rows, etaTotalCount, errorsTotalCount]);

  const filteredEtaRows = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter(
      (row) =>
        row.id.toLowerCase().includes(q) ||
        row.posBranch.toLowerCase().includes(q) ||
        row.posSerial.toLowerCase().includes(q) ||
        row.dateTime.toLowerCase().includes(q)
    );
  }, [rows, searchQuery]);

  const filteredErrorRows = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return errorRows;
    return errorRows.filter(
      (row) =>
        row.docNoEta.toLowerCase().includes(q) ||
        row.date.toLowerCase().includes(q) ||
        String(row.branchCode ?? '').includes(q) ||
        row.details.toLowerCase().includes(q)
    );
  }, [errorRows, searchQuery]);

  const currentPage = viewMode === 'eta' ? etaPageNo : errorsPageNo;
  const currentTotalPages = viewMode === 'eta' ? etaTotalPages : errorsTotalPages;
  const currentTotalCount = viewMode === 'eta' ? etaTotalCount : errorsTotalCount;

  return (
    <div dir="rtl" className="min-h-screen p-6 md:p-8 max-w-7xl mx-auto space-y-6">
      {/* Header & Filters */}
      <header className="flex flex-col gap-4 border-b border-slate-200 dark:border-zinc-800 pb-5">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2.5">
              <ShieldCheck className="h-6 w-6 text-slate-700 dark:text-zinc-200" />
              <h1 className="text-xl md:text-2xl font-bold text-slate-900 dark:text-zinc-100">
                مراقبة ومطابقة الإيصالات الإلكترونية (ETA)
              </h1>
            </div>
            <p className="text-sm text-slate-500 dark:text-zinc-400">
              متابعة حالة الإيصالات المسجلة على منظومة الضرائب ومطابقتها مع نقاط البيع — دريم بارك
            </p>
          </div>

          <button
            type="button"
            onClick={handleRefresh}
            disabled={isLoading}
            className="inline-flex h-9 items-center gap-2 rounded-lg border border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-4 text-xs font-semibold text-slate-800 dark:text-zinc-100 hover:bg-slate-50 dark:hover:bg-zinc-800 disabled:opacity-50 transition-colors self-start lg:self-auto"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${isLoading ? 'animate-spin' : ''}`} />
            تحديث
          </button>
        </div>

        {/* Date Range & Filter Bar */}
        <div className="flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-2 text-xs font-medium text-slate-600 dark:text-zinc-400">
            <span>من</span>
            <input
              type="date"
              value={fromDate}
              onChange={(e) => {
                setFromDate(e.target.value);
                setEtaPageNo(1);
                setErrorsPageNo(1);
              }}
              className="h-9 rounded-lg border border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-3 text-xs font-medium text-slate-800 dark:text-zinc-200 tabular-nums focus:outline-none focus:border-slate-400 dark:focus:border-zinc-500"
            />
          </label>

          <label className="flex items-center gap-2 text-xs font-medium text-slate-600 dark:text-zinc-400">
            <span>إلى</span>
            <input
              type="date"
              value={toDate}
              onChange={(e) => {
                setToDate(e.target.value);
                setEtaPageNo(1);
                setErrorsPageNo(1);
              }}
              className="h-9 rounded-lg border border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-3 text-xs font-medium text-slate-800 dark:text-zinc-200 tabular-nums focus:outline-none focus:border-slate-400 dark:focus:border-zinc-500"
            />
          </label>

          <label className="flex items-center gap-2 text-xs font-medium text-slate-600 dark:text-zinc-400">
            <span>الجهاز / نقطة البيع</span>
            <select
              value={posFilter}
              disabled={viewMode === 'errors'}
              onChange={(e) => {
                setPosFilter(e.target.value);
                setEtaPageNo(1);
              }}
              className="h-9 rounded-lg border border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-3 text-xs font-medium text-slate-800 dark:text-zinc-200 focus:outline-none focus:border-slate-400 disabled:opacity-50"
            >
              <option value="all">كل الأجهزة</option>
              {availablePos.map((dev) => (
                <option key={dev.posSerialNumber} value={dev.posSerialNumber}>
                  {dev.submitterName} ({dev.posSerialNumber})
                </option>
              ))}
            </select>
          </label>

          <label className="flex items-center gap-2 text-xs font-medium text-slate-600 dark:text-zinc-400">
            <span>النوع</span>
            <select
              value={typeFilter}
              onChange={(e) => {
                setTypeFilter(e.target.value as 'all' | ReceiptCategory);
                setEtaPageNo(1);
                setErrorsPageNo(1);
              }}
              className="h-9 rounded-lg border border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-3 text-xs font-medium text-slate-800 dark:text-zinc-200 focus:outline-none focus:border-slate-400"
            >
              <option value="all">كل الأنواع</option>
              <option value="SC">المطاعم والكافيهات (SC)</option>
              <option value="SR">الكرافانات والتجزئة (SR)</option>
              <option value="SN">التذاكر والترفيه (SN)</option>
            </select>
          </label>

          <label className="flex items-center gap-2 text-xs font-medium text-slate-600 dark:text-zinc-400">
            <span>الحالة</span>
            <select
              value={statusFilter}
              onChange={(e) => {
                const val = e.target.value as 'all' | 'Valid' | 'Invalid';
                setStatusFilter(val);
                if (val === 'Invalid') {
                  setViewMode('errors');
                  setErrorsPageNo(1);
                } else {
                  setViewMode('eta');
                  setEtaPageNo(1);
                }
              }}
              className="h-9 rounded-lg border border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-3 text-xs font-medium text-slate-800 dark:text-zinc-200 focus:outline-none focus:border-slate-400"
            >
              <option value="all">كل الحالات</option>
              <option value="Valid">مقبول (Valid)</option>
              <option value="Invalid">مرفوض / غير صالح (Invalid)</option>
            </select>
          </label>
        </div>
      </header>

      {(dateRangeError || errorMessage) && (
        <div
          role="alert"
          className="rounded-xl border border-rose-300 dark:border-rose-900/60 bg-rose-50 dark:bg-rose-950/40 px-4 py-3 text-sm font-medium text-rose-800 dark:text-rose-300 flex items-center gap-2.5"
        >
          <XCircle className="h-4 w-4 shrink-0" />
          <span>{dateRangeError || errorMessage}</span>
        </div>
      )}

      {/* Top KPI Cards */}
      <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <KpiCard
          title="إجمالي الإيصالات على الضرائب"
          value={kpis.totalEtaCount.toLocaleString('en-US')}
          subtitle={`الصفحة الحالية: ${rows.length} إيصال`}
          icon={<FileSpreadsheet className="h-4 w-4 text-slate-500 dark:text-zinc-400" />}
        />

        <KpiCard
          title="إجمالي القيمة (ج.م)"
          value={formatEgp(kpis.pageTotalValue)}
          subtitle="إجمالي الصفحة الحالية — جنيه مصري"
          icon={<span className="text-xs font-bold text-slate-500 dark:text-zinc-400">EGP</span>}
        />

        <KpiCard
          title="الإيصالات المقبولة (Valid)"
          value={kpis.validCount.toLocaleString('en-US')}
          subtitle="مقبولة في الصفحة الحالية"
          tone="emerald"
          icon={<CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />}
        />

        <KpiCard
          title="حالات تحتاج مراجعة"
          value={kpis.reviewCount.toLocaleString('en-US')}
          subtitle="إجمالي المرفوض والأخطاء للفترة المحددة"
          tone={kpis.reviewCount > 0 ? 'rose' : 'neutral'}
          icon={
            <AlertTriangle
              className={`h-4 w-4 ${
                kpis.reviewCount > 0
                  ? 'text-rose-600 dark:text-rose-400'
                  : 'text-slate-400'
              }`}
            />
          }
        />
      </section>

      {/* View Mode Segmented Toggle */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex rounded-xl border border-slate-200 dark:border-zinc-800 bg-slate-100/70 dark:bg-zinc-900 p-1">
          <button
            type="button"
            onClick={() => {
              setViewMode('eta');
              if (statusFilter === 'Invalid') setStatusFilter('all');
            }}
            className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-xs font-semibold transition-colors ${
              viewMode === 'eta'
                ? 'bg-white dark:bg-zinc-800 text-slate-900 dark:text-zinc-100 border border-slate-200/80 dark:border-zinc-700'
                : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-200'
            }`}
          >
            <Globe className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
            <span>المقبولة (ETA مباشر)</span>
            <span className="rounded-full bg-slate-100 dark:bg-zinc-950 px-2 py-0.5 font-mono text-[11px] tabular-nums text-slate-700 dark:text-zinc-300">
              {etaTotalCount.toLocaleString('en-US')}
            </span>
          </button>

          <button
            type="button"
            onClick={() => {
              setViewMode('errors');
              setStatusFilter('Invalid');
            }}
            className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-xs font-semibold transition-colors ${
              viewMode === 'errors'
                ? 'bg-white dark:bg-zinc-800 text-rose-800 dark:text-rose-300 border border-rose-200 dark:border-rose-900/60'
                : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-200'
            }`}
          >
            <Database className="h-3.5 w-3.5 text-rose-600 dark:text-rose-400" />
            <span>المرفوضة والأخطاء (SQL محلي)</span>
            <span className="rounded-full bg-rose-50 dark:bg-rose-950/60 px-2 py-0.5 font-mono text-[11px] tabular-nums text-rose-700 dark:text-rose-300">
              {errorsTotalCount.toLocaleString('en-US')}
            </span>
          </button>
        </div>
      </div>

      {/* Table Section */}
      <section className="rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 overflow-hidden">
        {/* Local Search Toolbar */}
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 p-4 border-b border-slate-200 dark:border-zinc-800">
          <div className="relative flex-1 max-w-sm">
            <Search className="h-4 w-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={
                viewMode === 'eta'
                  ? 'بحث سريع برقم الإيصال أو اسم نقطة البيع...'
                  : 'بحث برقم الإيصال، رقم الفرع، أو سبب الرفض...'
              }
              className="h-9 w-full rounded-lg border border-slate-200 dark:border-zinc-700 bg-slate-50 dark:bg-zinc-950 pr-9 pl-3 text-xs text-slate-800 dark:text-zinc-200 placeholder:text-slate-400 focus:outline-none focus:border-slate-400 dark:focus:border-zinc-500"
            />
          </div>

          <div className="text-xs text-slate-500 dark:text-zinc-400 font-mono tabular-nums">
            إجمالي النتائج: {currentTotalCount.toLocaleString('en-US')}
          </div>
        </div>

        {/* Data Table */}
        <div className="overflow-x-auto">
          {viewMode === 'eta' ? (
            <table className="w-full text-right text-sm">
              <thead className="bg-slate-50 dark:bg-zinc-950/60 text-xs font-semibold text-slate-500 dark:text-zinc-400 border-b border-slate-200 dark:border-zinc-800">
                <tr>
                  <th className="px-4 py-3.5">رقم الإيصال</th>
                  <th className="px-4 py-3.5">التاريخ والوقت</th>
                  <th className="px-4 py-3.5">نقطة البيع / الفرع</th>
                  <th className="px-4 py-3.5">نوع الإيصال</th>
                  <th className="px-4 py-3.5 text-left">الإجمالي (ج.م)</th>
                  <th className="px-4 py-3.5">الحالة</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-zinc-800/80">
                {filteredEtaRows.length === 0 ? (
                  <tr>
                    <td
                      colSpan={6}
                      className="px-4 py-10 text-center text-sm text-slate-500 dark:text-zinc-400"
                    >
                      {loadingEta
                        ? 'جاري تحميل الإيصالات من منظومة الضرائب...'
                        : 'لا توجد إيصالات مطابقة لمعايير البحث الحالية.'}
                    </td>
                  </tr>
                ) : (
                  filteredEtaRows.map((row) => {
                    const dt = splitDateTime(row.dateTime);
                    return (
                      <tr
                        key={row.id}
                        className="hover:bg-slate-50/60 dark:hover:bg-zinc-800/30 transition-colors"
                      >
                        <td className="px-4 py-4 font-mono text-sm font-semibold text-slate-900 dark:text-zinc-100 tabular-nums">
                          {row.id}
                        </td>
                        <td className="px-4 py-4 tabular-nums">
                          <div className="space-y-0.5">
                            <div className="font-mono text-sm font-semibold text-slate-800 dark:text-zinc-200">
                              {dt.date}
                            </div>
                            {dt.time && (
                              <div className="font-mono text-xs text-slate-500 dark:text-zinc-400">
                                {dt.time}
                              </div>
                            )}
                          </div>
                        </td>
                        <td className="px-4 py-4">
                          <div className="text-sm font-bold text-slate-900 dark:text-zinc-100">
                            {row.posBranch}
                          </div>
                          {row.posSerial && (
                            <div className="text-xs font-mono text-slate-500 dark:text-zinc-400 mt-0.5">
                              {row.posSerial}
                            </div>
                          )}
                        </td>
                        <td className="px-4 py-4 text-xs text-slate-700 dark:text-zinc-300">
                          <span className="inline-flex rounded-md border border-slate-200 dark:border-zinc-700 bg-slate-50 dark:bg-zinc-800/70 px-2.5 py-1 font-medium">
                            {RECEIPT_TYPE_LABELS[row.receiptType]}
                          </span>
                        </td>
                        <td className="px-4 py-4 text-left font-mono text-sm font-semibold text-slate-900 dark:text-zinc-100 tabular-nums">
                          {formatEgp(row.totalAmount)}
                        </td>
                        <td className="px-4 py-4">
                          <span
                            className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium ${
                              row.status === 'valid'
                                ? 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-400 dark:border-emerald-900/60'
                                : 'bg-rose-100/90 text-rose-800 border-rose-300 font-semibold dark:bg-rose-950/70 dark:text-rose-300 dark:border-rose-800'
                            }`}
                          >
                            {row.status === 'valid' ? (
                              <>
                                <CheckCircle2 className="h-3.5 w-3.5" />
                                <span>مقبول (Valid)</span>
                              </>
                            ) : (
                              <>
                                <XCircle className="h-3.5 w-3.5 text-rose-700 dark:text-rose-300" />
                                <span>مرفوض / غير صالح (Invalid)</span>
                              </>
                            )}
                          </span>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          ) : (
            <table className="w-full text-right text-sm">
              <thead className="bg-slate-50 dark:bg-zinc-950/60 text-xs font-semibold text-slate-500 dark:text-zinc-400 border-b border-slate-200 dark:border-zinc-800">
                <tr>
                  <th className="px-4 py-3.5">رقم الإيصال</th>
                  <th className="px-4 py-3.5">التاريخ</th>
                  <th className="px-4 py-3.5">كود الفرع</th>
                  <th className="px-4 py-3.5">نوع الإيصال</th>
                  <th className="px-4 py-3.5 text-left">الإجمالي (ج.م)</th>
                  <th className="px-4 py-3.5">سبب الرفض من الضرائب</th>
                  <th className="px-4 py-3.5 text-center">معاينة الإصلاح</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-zinc-800/80">
                {filteredErrorRows.length === 0 ? (
                  <tr>
                    <td
                      colSpan={7}
                      className="px-4 py-10 text-center text-sm text-slate-500 dark:text-zinc-400"
                    >
                      {loadingErrors
                        ? 'جاري تحميل سجل الأخطاء من قاعدة البيانات المحلية...'
                        : 'لا توجد إيصالات مرفوضة في الفترة المحددة.'}
                    </td>
                  </tr>
                ) : (
                  filteredErrorRows.map((row) => {
                    const dryRun = dryRunResults[row.id];
                    const resubmit = resubmitResults[row.id];
                    const isExpanded = expandedDryRunId === row.id;
                    const isChecking = dryRunLoadingId === row.id;
                    const isResubmitting = resubmitLoadingId === row.id;

                    return (
                      <React.Fragment key={row.id}>
                        <tr className="hover:bg-rose-50/30 dark:hover:bg-rose-950/10 transition-colors">
                          <td className="px-4 py-4 font-mono text-sm font-semibold text-slate-900 dark:text-zinc-100 tabular-nums">
                            {row.docNoEta}
                          </td>
                          <td className="px-4 py-4 font-mono text-sm font-semibold text-slate-800 dark:text-zinc-200 tabular-nums">
                            {row.date || '—'}
                          </td>
                          <td className="px-4 py-4 font-mono text-sm font-bold text-slate-900 dark:text-zinc-100 tabular-nums">
                            {row.branchCode !== null ? `فرع ${row.branchCode}` : '—'}
                          </td>
                          <td className="px-4 py-4 text-xs text-slate-700 dark:text-zinc-300">
                            <span className="inline-flex rounded-md border border-slate-200 dark:border-zinc-700 bg-slate-50 dark:bg-zinc-800/70 px-2.5 py-1 font-medium">
                              {RECEIPT_TYPE_LABELS[row.documentType]}
                            </span>
                          </td>
                          <td className="px-4 py-4 text-left font-mono text-sm font-semibold text-slate-900 dark:text-zinc-100 tabular-nums">
                            {formatEgp(row.total)}
                          </td>
                          <td className="px-4 py-4 max-w-md">
                            <div className="inline-flex items-start gap-2 rounded-lg border border-rose-300 dark:border-rose-800 bg-rose-100/80 dark:bg-rose-950/60 px-3 py-1.5 text-xs font-semibold text-rose-800 dark:text-rose-300">
                              <XCircle className="h-3.5 w-3.5 shrink-0 mt-0.5 text-rose-700 dark:text-rose-300" />
                              <span className="break-words">
                                {formatEtaErrorDetails(row.details)}
                              </span>
                            </div>
                          </td>
                          <td className="px-4 py-4 text-center">
                            <button
                              type="button"
                              onClick={() => void handleDryRunFix(row.id)}
                              disabled={isChecking}
                              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-3 py-1.5 text-xs font-semibold text-slate-700 dark:text-zinc-200 hover:bg-slate-50 dark:hover:bg-zinc-800 disabled:opacity-50 transition-colors"
                            >
                              {isChecking ? (
                                <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                              ) : (
                                <Eye className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                              )}
                              <span>معاينة الإصلاح (Dry-Run)</span>
                            </button>
                          </td>
                        </tr>

                        {isExpanded && (
                          <tr className="bg-slate-50/80 dark:bg-zinc-950/60">
                            <td colSpan={7} className="px-4 py-4">
                              {isChecking && !dryRun ? (
                                <div className="flex items-center gap-2 text-xs text-slate-600 dark:text-zinc-400">
                                  <RefreshCw className="h-4 w-4 animate-spin" />
                                  <span>جاري تحليل بيانات الإيصال وتجهيز معاينة الإصلاح...</span>
                                </div>
                              ) : dryRun ? (
                                <div
                                  dir="rtl"
                                  className="rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-4 space-y-3"
                                >
                                  <div className="flex flex-wrap items-center justify-between gap-2">
                                    <div className="flex flex-wrap items-center gap-2">
                                      <span className="inline-flex items-center gap-1 rounded-md border border-slate-300 dark:border-zinc-700 bg-slate-100 dark:bg-zinc-800 px-2.5 py-1 font-mono text-xs font-bold text-slate-800 dark:text-zinc-200">
                                        <Wrench className="h-3 w-3" />
                                        {dryRun.rule}
                                      </span>
                                      {dryRun.subGroupLabelAr && (
                                        <span className="inline-flex items-center rounded-md border border-indigo-200 bg-indigo-50 px-2.5 py-1 text-xs font-semibold text-indigo-800 dark:border-indigo-900/60 dark:bg-indigo-950/40 dark:text-indigo-300">
                                          {dryRun.subGroupLabelAr}
                                        </span>
                                      )}
                                      <span
                                        className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-semibold ${
                                          dryRun.fixable
                                            ? 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-400'
                                            : 'border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-300'
                                        }`}
                                      >
                                        {dryRun.fixable ? (
                                          <>
                                            <CheckCircle2 className="h-3.5 w-3.5" />
                                            <span>جاهز للتصحيح الأوتوماتيك</span>
                                          </>
                                        ) : (
                                          <>
                                            <AlertTriangle className="h-3.5 w-3.5" />
                                            <span>يحتاج مراجعة (بيانات ناقصة)</span>
                                          </>
                                        )}
                                      </span>
                                      <span className="text-[11px] text-slate-500 dark:text-zinc-400">
                                        وضع المعاينة فقط — لم يتم الإرسال للضرائب
                                      </span>
                                    </div>
                                    <button
                                      type="button"
                                      onClick={() => setExpandedDryRunId(null)}
                                      className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs text-slate-500 hover:bg-slate-100 dark:text-zinc-400 dark:hover:bg-zinc-800"
                                    >
                                      <X className="h-3.5 w-3.5" />
                                      <span>إغلاق</span>
                                    </button>
                                  </div>

                                  <p className="text-xs leading-relaxed text-slate-700 dark:text-zinc-300">
                                    {dryRun.explanationAr}
                                  </p>

                                  {dryRun.before && dryRun.after && (
                                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                                      <div className="rounded-lg border border-rose-200 dark:border-rose-900/50 bg-rose-50/60 dark:bg-rose-950/20 p-3">
                                        <div className="text-[11px] font-bold text-rose-700 dark:text-rose-400 mb-1.5">
                                          قبل (Before)
                                        </div>
                                        <pre
                                          dir="ltr"
                                          className="text-xs font-mono text-slate-800 dark:text-zinc-200 whitespace-pre-wrap break-all"
                                        >
                                          {JSON.stringify(dryRun.before, null, 2)}
                                        </pre>
                                      </div>
                                      <div className="rounded-lg border border-emerald-200 dark:border-emerald-900/50 bg-emerald-50/60 dark:bg-emerald-950/20 p-3">
                                        <div className="text-[11px] font-bold text-emerald-700 dark:text-emerald-400 mb-1.5">
                                          بعد (After)
                                        </div>
                                        <pre
                                          dir="ltr"
                                          className="text-xs font-mono text-slate-800 dark:text-zinc-200 whitespace-pre-wrap break-all"
                                        >
                                          {JSON.stringify(dryRun.after, null, 2)}
                                        </pre>
                                      </div>
                                    </div>
                                  )}

                                  {Array.isArray(dryRun.failingItems) &&
                                    dryRun.failingItems.length > 0 && (
                                      <div className="rounded-lg border border-amber-200 dark:border-amber-900/50 bg-amber-50/50 dark:bg-amber-950/20 p-3 space-y-2">
                                        <div className="text-xs font-bold text-amber-800 dark:text-amber-300">
                                          البنود التي تحتاج استكمال بيانات:
                                        </div>
                                        <ul className="space-y-1.5 text-xs text-slate-700 dark:text-zinc-300">
                                          {dryRun.failingItems.map((item, idx) => (
                                            <li
                                              key={`${item.internalCode}-${idx}`}
                                              className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1 rounded border border-amber-200/70 dark:border-amber-900/40 bg-white/80 dark:bg-zinc-900/80 px-3 py-2"
                                            >
                                              <div>
                                                <span className="font-mono font-semibold text-slate-900 dark:text-zinc-100">
                                                  #{item.internalCode || '—'}
                                                </span>{' '}
                                                <span className="font-medium">
                                                  {item.description || 'بدون وصف'}
                                                </span>
                                              </div>
                                              <span className="text-amber-800 dark:text-amber-300 font-medium">
                                                {item.issue}
                                              </span>
                                            </li>
                                          ))}
                                        </ul>
                                      </div>
                                    )}

                                  <div className="pt-2 border-t border-slate-200 dark:border-zinc-800 flex flex-wrap items-center justify-between gap-3">
                                    <div className="flex flex-wrap items-center gap-3">
                                      <button
                                        type="button"
                                        onClick={() => void handleResubmitReceipt(row.id)}
                                        disabled={isResubmitting}
                                        className="inline-flex items-center gap-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 px-4 py-2 text-xs font-semibold text-white disabled:opacity-50 transition-colors"
                                      >
                                        {isResubmitting ? (
                                          <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                                        ) : (
                                          <Send className="h-3.5 w-3.5" />
                                        )}
                                        <span>إعادة إرسال الإيصال للضرائب (تجربة آمنة)</span>
                                      </button>

                                      {row.branchCode !== null &&
                                        [3, 120, 1024, 1027, 1029].includes(row.branchCode) && (
                                          <span className="inline-flex items-center gap-1.5 rounded-md border border-amber-300 bg-amber-50 px-2.5 py-1 text-xs font-semibold text-amber-800 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-300">
                                            <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                                            <span>تنبيه: توكن هذا الفرع قد يحتاج تجديد على البورتال</span>
                                          </span>
                                        )}
                                    </div>
                                  </div>

                                  {resubmit && (
                                    <div
                                      className={`rounded-lg border p-3 text-xs space-y-2 ${
                                        resubmit.error ||
                                        (resubmit.rejectedDocuments?.length ?? 0) > 0
                                          ? 'border-rose-200 bg-rose-50/70 text-rose-900 dark:border-rose-900/50 dark:bg-rose-950/30 dark:text-rose-200'
                                          : 'border-emerald-200 bg-emerald-50/70 text-emerald-900 dark:border-emerald-900/50 dark:bg-emerald-950/30 dark:text-emerald-200'
                                      }`}
                                    >
                                      {resubmit.error && (
                                        <div className="font-semibold">{resubmit.error}</div>
                                      )}
                                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 font-mono text-[11px]">
                                        <div>
                                          <span className="font-bold">submissionId:</span>{' '}
                                          {resubmit.submissionId || '—'}
                                        </div>
                                        <div className="break-all">
                                          <span className="font-bold">newUuid:</span>{' '}
                                          {resubmit.newUuid || '—'}
                                        </div>
                                        {resubmit.usedFallbackBranch !== undefined &&
                                          resubmit.usedFallbackBranch !== null && (
                                            <div className="sm:col-span-2 text-indigo-700 dark:text-indigo-300 font-sans font-semibold">
                                              تم استخدام توكن فرع بديل بنفس الرقم التسلسلي: فرع{' '}
                                              {resubmit.usedFallbackBranch}
                                            </div>
                                          )}
                                      </div>
                                      <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                                        <div>
                                          <div className="font-bold mb-1">
                                            acceptedDocuments ({resubmit.acceptedDocuments?.length ?? 0})
                                          </div>
                                          <pre
                                            dir="ltr"
                                            className="text-[11px] font-mono whitespace-pre-wrap break-all bg-white/70 dark:bg-zinc-900/70 rounded p-2"
                                          >
                                            {JSON.stringify(resubmit.acceptedDocuments ?? [], null, 2)}
                                          </pre>
                                        </div>
                                        <div>
                                          <div className="font-bold mb-1">
                                            rejectedDocuments ({resubmit.rejectedDocuments?.length ?? 0})
                                          </div>
                                          <pre
                                            dir="ltr"
                                            className="text-[11px] font-mono whitespace-pre-wrap break-all bg-white/70 dark:bg-zinc-900/70 rounded p-2"
                                          >
                                            {JSON.stringify(resubmit.rejectedDocuments ?? [], null, 2)}
                                          </pre>
                                        </div>
                                      </div>
                                    </div>
                                  )}
                                </div>
                              ) : null}
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    );
                  })
                )}
              </tbody>
            </table>
          )}
        </div>

        {/* Server-backed Pagination Footer */}
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 px-4 py-3 border-t border-slate-200 dark:border-zinc-800 text-xs text-slate-500 dark:text-zinc-400">
          <div className="flex items-center gap-2">
            <span>
              عرض{' '}
              <strong className="font-mono text-slate-800 dark:text-zinc-200 tabular-nums">
                {viewMode === 'eta' ? filteredEtaRows.length : filteredErrorRows.length}
              </strong>{' '}
              من أصل{' '}
              <strong className="font-mono text-slate-800 dark:text-zinc-200 tabular-nums">
                {currentTotalCount.toLocaleString('en-US')}
              </strong>{' '}
              إيصال
            </span>

            <select
              value={pageSize}
              onChange={(e) => {
                setPageSize(Number(e.target.value));
                setEtaPageNo(1);
                setErrorsPageNo(1);
              }}
              aria-label="عدد الصفوف في الصفحة"
              className="h-7 rounded border border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2 text-xs text-slate-700 dark:text-zinc-200 tabular-nums"
            >
              <option value={25}>25 / صفحة</option>
              <option value={50}>50 / صفحة</option>
              <option value={100}>100 / صفحة</option>
            </select>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                if (viewMode === 'eta') setEtaPageNo((p) => Math.max(1, p - 1));
                else setErrorsPageNo((p) => Math.max(1, p - 1));
              }}
              disabled={currentPage <= 1 || isLoading}
              className="inline-flex h-8 items-center gap-1 rounded-lg border border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2.5 text-xs font-medium text-slate-700 dark:text-zinc-200 hover:bg-slate-50 dark:hover:bg-zinc-800 disabled:opacity-40"
            >
              <ChevronRight className="h-3.5 w-3.5" />
              السابق
            </button>

            <span className="font-mono tabular-nums px-2">
              صفحة {currentPage} من {currentTotalPages}
            </span>

            <button
              type="button"
              onClick={() => {
                if (viewMode === 'eta')
                  setEtaPageNo((p) => Math.min(etaTotalPages, p + 1));
                else setErrorsPageNo((p) => Math.min(errorsTotalPages, p + 1));
              }}
              disabled={currentPage >= currentTotalPages || isLoading}
              className="inline-flex h-8 items-center gap-1 rounded-lg border border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2.5 text-xs font-medium text-slate-700 dark:text-zinc-200 hover:bg-slate-50 dark:hover:bg-zinc-800 disabled:opacity-40"
            >
              التالي
              <ChevronLeft className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </section>
    </div>
  );
}

function KpiCard({
  title,
  value,
  subtitle,
  icon,
  tone = 'neutral',
}: {
  title: string;
  value: string;
  subtitle: string;
  icon: React.ReactNode;
  tone?: 'neutral' | 'emerald' | 'rose';
}) {
  const accentBorder =
    tone === 'emerald'
      ? 'border-emerald-200 dark:border-emerald-900/50'
      : tone === 'rose'
        ? 'border-rose-200 dark:border-rose-900/50'
        : 'border-slate-200 dark:border-zinc-800';

  const valueColor =
    tone === 'emerald'
      ? 'text-emerald-700 dark:text-emerald-400'
      : tone === 'rose'
        ? 'text-rose-700 dark:text-rose-400'
        : 'text-slate-900 dark:text-zinc-100';

  return (
    <div
      className={`rounded-xl border ${accentBorder} bg-white dark:bg-zinc-900 p-5 flex flex-col justify-between gap-3`}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-semibold text-slate-500 dark:text-zinc-400">
          {title}
        </span>
        {icon}
      </div>
      <div className={`text-2xl md:text-3xl font-bold font-mono tabular-nums ${valueColor}`}>
        {value}
      </div>
      <div className="text-xs text-slate-500 dark:text-zinc-400 tabular-nums">
        {subtitle}
      </div>
    </div>
  );
}
