'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Building2,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  Copy,
  Download,
  FileSpreadsheet,
  Globe,
  RefreshCw,
  Search,
  ShieldCheck,
  X,
  XCircle,
} from 'lucide-react';

type ActiveTab = 'live' | 'branches';
type StatusFilter = 'all' | 'Valid' | 'Invalid';

interface LiveReceiptRow {
  receiptNumber: string;
  uuid: string;
  submissionUuid: string;
  dateTimeIssued: string;
  totalAmount: number;
  status: string;
  posSerialNumber: string;
  branchCode?: number | null;
  source?: 'eta_live' | 'local_err';
  errors: Array<{ code?: string; message?: string; error?: string }>;
}

interface BranchFilterOption {
  branchCode: number;
  branchName: string;
}

interface ProblemReceiptItem {
  docNo: string;
  receiptNumber: string | null;
  date: string;
  totalAmount: number;
  netAmount: number | null;
  taxAmount: number | null;
  cashier: string | null;
  terminal: string | null;
  type: 'rejected' | 'missing';
  statusLabel: string;
  reason: string;
}

interface BranchReconRow {
  branchCode: number;
  branchName: string;
  posCount: number;
  acceptedCount: number;
  rejectedCount: number;
  diff: number;
  status: 'ok' | 'missing' | 'eta_extra';
  rejectedReceipts: Array<{ docNoEta: string; reason: string }>;
  problemReceipts?: ProblemReceiptItem[];
}

function getTodayYmd(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function getYesterdayYmd(): string {
  const now = new Date();
  now.setDate(now.getDate() - 1);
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

function formatDateTime(iso: string): string {
  if (!iso) return '—';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso;
  return dt.toLocaleString('en-GB', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function truncateId(val?: string, head = 10, tail = 6): string {
  if (!val) return '—';
  if (val.length <= head + tail + 3) return val;
  return `${val.slice(0, head)}...${val.slice(-tail)}`;
}

function formatErrors(errors: LiveReceiptRow['errors']): string {
  if (!Array.isArray(errors) || errors.length === 0) return '—';
  return errors
    .map((e) => {
      const msg = e.message || e.error || '';
      return e.code ? `[${e.code}] ${msg}` : msg;
    })
    .filter(Boolean)
    .join(' | ') || '—';
}

function CopyableUuid({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);

  if (!value) return <span className="text-xs text-slate-400">—</span>;

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // clipboard unavailable
    }
  };

  return (
    <span className="inline-flex items-center gap-1.5 font-mono text-xs text-slate-700 dark:text-zinc-300">
      <span dir="ltr" title={value}>
        {truncateId(value)}
      </span>
      <button
        type="button"
        onClick={() => void handleCopy()}
        title="نسخ المعرف"
        className="inline-flex items-center justify-center rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-zinc-800 dark:hover:text-zinc-200 transition-colors"
      >
        {copied ? (
          <Check className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
        ) : (
          <Copy className="h-3.5 w-3.5" />
        )}
      </button>
    </span>
  );
}

export default function EtaReconciliationPage() {
  const [activeTab, setActiveTab] = useState<ActiveTab>('live');

  // Live ETA receipts state
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [liveDate, setLiveDate] = useState<string>('');
  const [includeLocalErr, setIncludeLocalErr] = useState<boolean>(false);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [liveReceipts, setLiveReceipts] = useState<LiveReceiptRow[]>([]);
  const [counts, setCounts] = useState<{
    valid: number;
    invalid: number;
    other: number;
    total: number;
  }>({ valid: 0, invalid: 0, other: 0, total: 0 });
  const [loadingLive, setLoadingLive] = useState<boolean>(true);
  const [liveError, setLiveError] = useState<string | null>(null);

  // Branch reconciliation state
  const [branchFromDate, setBranchFromDate] = useState<string>(getYesterdayYmd);
  const [branchToDate, setBranchToDate] = useState<string>(getYesterdayYmd);
  const [selectedBranchCode, setSelectedBranchCode] = useState<string>('all');
  const [branchOptions, setBranchOptions] = useState<BranchFilterOption[]>([]);
  const [branches, setBranches] = useState<BranchReconRow[]>([]);
  const [loadingBranches, setLoadingBranches] = useState<boolean>(true);
  const [branchError, setBranchError] = useState<string | null>(null);
  const [expandedBranchCode, setExpandedBranchCode] = useState<number | null>(null);
  const [copiedBranchKey, setCopiedBranchKey] = useState<string | null>(null);
  const [modalBranch, setModalBranch] = useState<BranchReconRow | null>(null);

  const handleCopyProblems = async (
    branchCode: number,
    mode: 'details' | 'ids',
    items: ProblemReceiptItem[]
  ) => {
    const text =
      mode === 'details'
        ? items
            .map((p) => `${p.docNo}\t${p.totalAmount.toFixed(2)}\t${p.reason}`)
            .join('\n')
        : items.map((p) => p.docNo).join('\n');
    try {
      await navigator.clipboard.writeText(text);
      const key = `${branchCode}-${mode}`;
      setCopiedBranchKey(key);
      setTimeout(() => setCopiedBranchKey(null), 1500);
    } catch {
      // clipboard unavailable
    }
  };

  const loadLiveReceipts = useCallback(async () => {
    setLoadingLive(true);
    setLiveError(null);
    try {
      const params = new URLSearchParams({
        status: statusFilter,
        page: '1',
        pageSize: '100',
      });
      if (liveDate) params.set('date', liveDate);
      if (includeLocalErr) params.set('includeLocalErr', 'true');

      const res = await fetch(`/api/eta/all-receipts?${params.toString()}`, {
        cache: 'no-store',
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(
          payload?.error ||
            payload?.message ||
            `تعذر تحميل الإيصالات الحية من الضرائب (رمز ${res.status}).`
        );
      }

      setLiveReceipts(Array.isArray(payload?.receipts) ? payload.receipts : []);
      setCounts({
        valid: Number(payload?.counts?.valid ?? 0),
        invalid: Number(payload?.counts?.invalid ?? 0),
        other: Number(payload?.counts?.other ?? 0),
        total: Number(payload?.counts?.total ?? 0),
      });
    } catch (err) {
      setLiveReceipts([]);
      setCounts({ valid: 0, invalid: 0, other: 0, total: 0 });
      setLiveError(
        err instanceof Error ? err.message : 'تعذر تحميل الإيصالات من الضرائب.'
      );
    } finally {
      setLoadingLive(false);
    }
  }, [statusFilter, liveDate, includeLocalErr]);

  const loadBranchFilters = useCallback(async () => {
    try {
      const res = await fetch('/api/eta/filters', { cache: 'no-store' });
      const payload = await res.json().catch(() => ({}));
      if (res.ok && Array.isArray(payload?.branches)) {
        setBranchOptions(payload.branches);
      }
    } catch {
      // ignore filter load errors
    }
  }, []);

  const loadBranchReconciliation = useCallback(async () => {
    if (!branchFromDate || !branchToDate) return;
    if (branchFromDate > branchToDate) {
      setBranchError('تاريخ البداية يجب أن يكون قبل أو يساوي تاريخ النهاية.');
      setBranches([]);
      setLoadingBranches(false);
      return;
    }

    setLoadingBranches(true);
    setBranchError(null);
    try {
      const params = new URLSearchParams({
        fromDate: branchFromDate,
        toDate: branchToDate,
      });
      if (selectedBranchCode && selectedBranchCode !== 'all') {
        params.set('branchCode', selectedBranchCode);
      }

      const res = await fetch(`/api/eta/branch-reconciliation?${params.toString()}`, {
        cache: 'no-store',
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(
          payload?.error ||
            payload?.message ||
            `تعذر تحميل مطابقة الفروع (رمز ${res.status}).`
        );
      }
      setBranches(Array.isArray(payload?.branches) ? payload.branches : []);
    } catch (err) {
      setBranches([]);
      setBranchError(
        err instanceof Error ? err.message : 'تعذر تحميل مطابقة الفروع.'
      );
    } finally {
      setLoadingBranches(false);
    }
  }, [branchFromDate, branchToDate, selectedBranchCode]);

  useEffect(() => {
    void loadBranchFilters();
  }, [loadBranchFilters]);

  useEffect(() => {
    void loadLiveReceipts();
  }, [loadLiveReceipts]);

  useEffect(() => {
    void loadBranchReconciliation();
  }, [loadBranchReconciliation]);

  const handleRefresh = useCallback(() => {
    void loadLiveReceipts();
    void loadBranchReconciliation();
  }, [loadLiveReceipts, loadBranchReconciliation]);

  const filteredLiveReceipts = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return liveReceipts;
    return liveReceipts.filter(
      (r) =>
        r.receiptNumber.toLowerCase().includes(q) ||
        r.uuid.toLowerCase().includes(q) ||
        r.posSerialNumber.toLowerCase().includes(q)
    );
  }, [liveReceipts, searchQuery]);

  const sortedBranches = useMemo(() => {
    return [...branches].sort((a, b) => {
      if (a.status !== b.status) {
        return a.status === 'missing' ? -1 : 1;
      }
      return Math.abs(b.diff) - Math.abs(a.diff) || a.branchCode - b.branchCode;
    });
  }, [branches]);

  const isRefreshing = loadingLive || loadingBranches;

  return (
    <div dir="rtl" className="min-h-screen p-6 md:p-8 max-w-7xl mx-auto space-y-6">
      {/* Header */}
      <header className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 border-b border-slate-200 dark:border-zinc-800 pb-5">
        <div className="space-y-1">
          <div className="flex items-center gap-2.5">
            <ShieldCheck className="h-6 w-6 text-slate-700 dark:text-zinc-200" />
            <h1 className="text-xl md:text-2xl font-bold text-slate-900 dark:text-zinc-100">
              المطابقة الشاملة لإيصالات الضرائب (Live & POS)
            </h1>
          </div>
          <p className="text-sm text-slate-500 dark:text-zinc-400">
            متابعة الإيصالات الحية على منظومة الضرائب ومطابقة أعداد الفروع مع نقاط البيع — دريم بارك
          </p>
        </div>

        <button
          type="button"
          onClick={handleRefresh}
          disabled={isRefreshing}
          className="inline-flex h-9 items-center gap-2 rounded-lg border border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-4 text-xs font-semibold text-slate-800 dark:text-zinc-100 hover:bg-slate-50 dark:hover:bg-zinc-800 disabled:opacity-50 transition-colors self-start sm:self-auto"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${isRefreshing ? 'animate-spin' : ''}`} />
          تحديث
        </button>
      </header>

      {/* Top 3 Summary Cards */}
      <section className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <SummaryCard
          title="إجمالي الإيصالات (الضرائب لايف)"
          value={counts.total.toLocaleString('en-US')}
          subtitle={liveDate ? `تاريخ ${liveDate}` : 'أحدث الإيصالات المرسلة'}
          icon={<FileSpreadsheet className="h-4 w-4 text-slate-500 dark:text-zinc-400" />}
        />

        <SummaryCard
          title="المقبول (Valid)"
          value={counts.valid.toLocaleString('en-US')}
          subtitle="إيصالات مقبولة على منظومة الضرائب"
          tone="emerald"
          icon={<CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />}
        />

        <SummaryCard
          title="المرفوض (Invalid)"
          value={counts.invalid.toLocaleString('en-US')}
          subtitle="إيصالات مرفوضة على منظومة الضرائب"
          tone={counts.invalid > 0 ? 'rose' : 'neutral'}
          icon={
            <AlertTriangle
              className={`h-4 w-4 ${
                counts.invalid > 0
                  ? 'text-rose-600 dark:text-rose-400'
                  : 'text-slate-400'
              }`}
            />
          }
        />
      </section>

      {/* Two Clean Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex rounded-xl border border-slate-200 dark:border-zinc-800 bg-slate-100/80 dark:bg-zinc-900 p-1">
          <button
            type="button"
            onClick={() => setActiveTab('live')}
            className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-xs font-semibold transition-colors ${
              activeTab === 'live'
                ? 'bg-white dark:bg-zinc-800 text-slate-900 dark:text-zinc-100 border border-slate-200/80 dark:border-zinc-700'
                : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-200'
            }`}
          >
            <Globe className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
            <span>إيصالات الضرائب مباشر (الكل / Valid / Invalid)</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('branches')}
            className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-xs font-semibold transition-colors ${
              activeTab === 'branches'
                ? 'bg-white dark:bg-zinc-800 text-slate-900 dark:text-zinc-100 border border-slate-200/80 dark:border-zinc-700'
                : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-200'
            }`}
          >
            <Building2 className="h-3.5 w-3.5 text-slate-600 dark:text-zinc-300" />
            <span>مطابقة الفروع (POS vs ETA)</span>
          </button>
        </div>
      </div>

      {/* Tab Content */}
      {activeTab === 'live' ? (
        <section className="rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 overflow-hidden">
          {/* Toolbar */}
          <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3 p-4 border-b border-slate-200 dark:border-zinc-800">
            <div className="flex flex-wrap items-center gap-2">
              {(
                [
                  { id: 'all', label: 'الكل' },
                  { id: 'Valid', label: 'مقبول Valid' },
                  { id: 'Invalid', label: 'مرفوض Invalid' },
                ] as const
              ).map((btn) => (
                <button
                  key={btn.id}
                  type="button"
                  onClick={() => setStatusFilter(btn.id)}
                  className={`h-9 rounded-lg px-3.5 text-xs font-semibold border transition-colors ${
                    statusFilter === btn.id
                      ? 'border-slate-900 bg-slate-900 text-white dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-900'
                      : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800'
                  }`}
                >
                  {btn.label}
                </button>
              ))}

              <div className="flex items-center gap-1.5">
                <input
                  type="date"
                  value={liveDate}
                  onChange={(e) => setLiveDate(e.target.value)}
                  className="h-9 rounded-lg border border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-3 text-xs font-medium text-slate-800 dark:text-zinc-200 tabular-nums focus:outline-none focus:border-slate-400"
                />
                {liveDate && (
                  <button
                    type="button"
                    onClick={() => setLiveDate('')}
                    className="h-9 rounded-lg border border-slate-200 dark:border-zinc-700 px-2.5 text-xs text-slate-600 dark:text-zinc-300 hover:bg-slate-50 dark:hover:bg-zinc-800"
                  >
                    كل الأيام
                  </button>
                )}

                <a
                  href={`/api/eta/export-invalid?date=${encodeURIComponent(liveDate || getTodayYmd())}${includeLocalErr ? '&includeLocalErr=true' : ''}`}
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50 dark:bg-emerald-950/40 px-3 text-xs font-semibold text-emerald-800 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-900/50 transition-colors"
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>تحميل المرفوض Excel</span>
                </a>
              </div>

              <label className="inline-flex items-center gap-2 text-xs text-slate-600 dark:text-zinc-400 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={includeLocalErr}
                  onChange={(e) => setIncludeLocalErr(e.target.checked)}
                  className="h-3.5 w-3.5 rounded border-slate-300 text-slate-900 focus:ring-0"
                />
                <span>تضمين أخطاء SQL المحلي (receipts_err)</span>
              </label>
            </div>

            <div className="relative flex-1 max-w-sm">
              <Search className="h-4 w-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="بحث برقم الإيصال أو المعرف (UUID)..."
                className="h-9 w-full rounded-lg border border-slate-200 dark:border-zinc-700 bg-slate-50 dark:bg-zinc-950 pr-9 pl-3 text-xs text-slate-800 dark:text-zinc-200 placeholder:text-slate-400 focus:outline-none focus:border-slate-400"
              />
            </div>
          </div>

          {liveError && (
            <div className="m-4 rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-xs font-medium text-rose-800 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-300 flex items-center gap-2">
              <XCircle className="h-4 w-4 shrink-0" />
              <span>{liveError}</span>
            </div>
          )}

          <div className="overflow-x-auto">
            <table className="w-full text-right text-sm">
              <thead className="bg-slate-50 dark:bg-zinc-950/60 text-xs font-semibold text-slate-500 dark:text-zinc-400 border-b border-slate-200 dark:border-zinc-800">
                <tr>
                  <th className="px-4 py-3.5">رقم الإيصال</th>
                  <th className="px-4 py-3.5">تاريخ الإصدار</th>
                  <th className="px-4 py-3.5 text-left">الإجمالي (ج.م)</th>
                  <th className="px-4 py-3.5">الحالة</th>
                  <th className="px-4 py-3.5">المعرف (UUID)</th>
                  <th className="px-4 py-3.5">سبب الرفض</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-zinc-800/80">
                {filteredLiveReceipts.length === 0 ? (
                  <tr>
                    <td
                      colSpan={6}
                      className="px-4 py-12 text-center text-sm text-slate-500 dark:text-zinc-400"
                    >
                      {loadingLive
                        ? 'جاري تحميل الإيصالات من منظومة الضرائب...'
                        : 'لا توجد إيصالات مطابقة لمعايير البحث الحالية.'}
                    </td>
                  </tr>
                ) : (
                  filteredLiveReceipts.map((row) => {
                    const isValid = row.status.toLowerCase() === 'valid';
                    const isInvalid =
                      row.status.toLowerCase() === 'invalid' ||
                      row.status.toLowerCase() === 'rejected';
                    return (
                      <tr
                        key={`${row.uuid}-${row.receiptNumber}`}
                        className="hover:bg-slate-50/70 dark:hover:bg-zinc-800/30 transition-colors"
                      >
                        <td className="px-4 py-4 font-mono text-sm font-semibold text-slate-900 dark:text-zinc-100 tabular-nums">
                          {row.receiptNumber || '—'}
                        </td>
                        <td className="px-4 py-4 font-mono text-xs text-slate-700 dark:text-zinc-300 tabular-nums">
                          {formatDateTime(row.dateTimeIssued)}
                        </td>
                        <td className="px-4 py-4 text-left font-mono text-sm font-semibold text-slate-900 dark:text-zinc-100 tabular-nums">
                          {formatEgp(row.totalAmount)}
                        </td>
                        <td className="px-4 py-4">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span
                              className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-semibold ${
                                isValid
                                  ? 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-400'
                                  : isInvalid
                                    ? 'border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-300'
                                    : 'border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-300'
                              }`}
                            >
                              {isValid ? 'Valid' : row.status}
                            </span>
                            {isInvalid && row.source && (
                              <span className="inline-flex items-center rounded border border-slate-200 dark:border-zinc-700 bg-slate-100 dark:bg-zinc-800 px-1.5 py-0.5 text-[10px] font-semibold text-slate-600 dark:text-zinc-300">
                                {row.source === 'local_err' ? 'SQL محلي' : 'ETA'}
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="px-4 py-4">
                          <CopyableUuid value={row.uuid} />
                        </td>
                        <td className="px-4 py-4 text-xs text-rose-700 dark:text-rose-300 max-w-xs break-words">
                          {isInvalid ? formatErrors(row.errors) : '—'}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </section>
      ) : (
        <section className="rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-3 p-4 border-b border-slate-200 dark:border-zinc-800">
            <div className="flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                onClick={() => {
                  const y = getYesterdayYmd();
                  setBranchFromDate(y);
                  setBranchToDate(y);
                }}
                className={`h-9 rounded-lg border px-3 text-xs font-semibold transition-colors ${
                  branchFromDate === getYesterdayYmd() && branchToDate === getYesterdayYmd()
                    ? 'border-slate-900 bg-slate-900 text-white dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-900'
                    : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800'
                }`}
              >
                أمس
              </button>

              <button
                type="button"
                onClick={() => {
                  const t = getTodayYmd();
                  setBranchFromDate(t);
                  setBranchToDate(t);
                }}
                className={`h-9 rounded-lg border px-3 text-xs font-semibold transition-colors ${
                  branchFromDate === getTodayYmd() && branchToDate === getTodayYmd()
                    ? 'border-slate-900 bg-slate-900 text-white dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-900'
                    : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800'
                }`}
              >
                اليوم
              </button>

              <label className="flex items-center gap-1.5 text-xs font-medium text-slate-600 dark:text-zinc-400">
                <span>من</span>
                <input
                  type="date"
                  value={branchFromDate}
                  onChange={(e) => setBranchFromDate(e.target.value)}
                  className="h-9 rounded-lg border border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2.5 text-xs font-medium text-slate-800 dark:text-zinc-200 tabular-nums focus:outline-none focus:border-slate-400"
                />
              </label>

              <label className="flex items-center gap-1.5 text-xs font-medium text-slate-600 dark:text-zinc-400">
                <span>إلى</span>
                <input
                  type="date"
                  value={branchToDate}
                  onChange={(e) => setBranchToDate(e.target.value)}
                  className="h-9 rounded-lg border border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2.5 text-xs font-medium text-slate-800 dark:text-zinc-200 tabular-nums focus:outline-none focus:border-slate-400"
                />
              </label>

              <label className="flex items-center gap-1.5 text-xs font-medium text-slate-600 dark:text-zinc-400">
                <span>الفرع</span>
                <select
                  value={selectedBranchCode}
                  onChange={(e) => setSelectedBranchCode(e.target.value)}
                  className="h-9 rounded-lg border border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2.5 text-xs font-medium text-slate-800 dark:text-zinc-200 focus:outline-none focus:border-slate-400"
                >
                  <option value="all">كل الفروع</option>
                  {branchOptions.map((opt) => (
                    <option key={opt.branchCode} value={String(opt.branchCode)}>
                      {opt.branchName} ({opt.branchCode})
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <div className="flex flex-wrap items-center gap-3 text-xs text-slate-500 dark:text-zinc-400">
              <span className="inline-flex items-center gap-1.5 rounded-md border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50 dark:bg-emerald-950/40 px-2.5 py-1 font-semibold text-emerald-800 dark:text-emerald-300">
                المقبول والمرفوض من بورتال الضرائب مباشرة (ETA Live)
              </span>
              <span className="font-mono tabular-nums">
                إجمالي الفروع: {sortedBranches.length}
              </span>
            </div>
          </div>

          {branchError && (
            <div className="m-4 rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-xs font-medium text-rose-800 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-300 flex items-center gap-2">
              <XCircle className="h-4 w-4 shrink-0" />
              <span>{branchError}</span>
            </div>
          )}

          <div className="overflow-x-auto">
            <table className="w-full text-right text-sm">
              <thead className="bg-slate-50 dark:bg-zinc-950/60 text-xs font-semibold text-slate-500 dark:text-zinc-400 border-b border-slate-200 dark:border-zinc-800">
                <tr>
                  <th className="px-4 py-3.5">الفرع</th>
                  <th className="px-4 py-3.5 text-center">إيصالات الـ POS</th>
                  <th className="px-4 py-3.5 text-center">المقبول (ETA)</th>
                  <th className="px-4 py-3.5 text-center">المرفوض</th>
                  <th className="px-4 py-3.5 text-center">الفرق</th>
                  <th className="px-4 py-3.5">الحالة</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-zinc-800/80">
                {sortedBranches.length === 0 ? (
                  <tr>
                    <td
                      colSpan={6}
                      className="px-4 py-12 text-center text-sm text-slate-500 dark:text-zinc-400"
                    >
                      {loadingBranches
                        ? 'جاري حساب مطابقة الفروع...'
                        : 'لا توجد بيانات فروع لهذا التاريخ.'}
                    </td>
                  </tr>
                ) : (
                  sortedBranches.map((b) => {
                    const isOk = b.status === 'ok';
                    const isExtra = b.status === 'eta_extra';
                    const problems = Array.isArray(b.problemReceipts) ? b.problemReceipts : [];
                    const isExpanded = expandedBranchCode === b.branchCode;
                    const problemTotalValue = problems.reduce(
                      (sum, item) => sum + Number(item.totalAmount ?? 0),
                      0
                    );

                    return (
                      <React.Fragment key={b.branchCode}>
                        <tr
                          onClick={() =>
                            problems.length > 0 &&
                            setExpandedBranchCode((prev) =>
                              prev === b.branchCode ? null : b.branchCode
                            )
                          }
                          className={`transition-colors ${
                            problems.length > 0
                              ? 'cursor-pointer hover:bg-slate-50/80 dark:hover:bg-zinc-800/40'
                              : 'hover:bg-slate-50/50 dark:hover:bg-zinc-800/20'
                          }`}
                        >
                          <td className="px-4 py-4">
                            <div className="flex items-center gap-2">
                              {problems.length > 0 &&
                                (isExpanded ? (
                                  <ChevronDown className="h-4 w-4 text-slate-400 shrink-0" />
                                ) : (
                                  <ChevronLeft className="h-4 w-4 text-slate-400 shrink-0" />
                                ))}
                              <div>
                                <div className="font-semibold text-slate-900 dark:text-zinc-100">
                                  {b.branchName}
                                </div>
                                <div className="text-xs font-mono text-slate-500 dark:text-zinc-400 tabular-nums">
                                  كود {b.branchCode}
                                </div>
                              </div>
                            </div>
                          </td>
                          <td className="px-4 py-4 text-center font-mono font-semibold text-slate-800 dark:text-zinc-200 tabular-nums">
                            {b.posCount.toLocaleString('en-US')}
                          </td>
                          <td className="px-4 py-4 text-center font-mono font-semibold text-emerald-700 dark:text-emerald-400 tabular-nums">
                            {b.acceptedCount.toLocaleString('en-US')}
                          </td>
                          <td
                            className="px-4 py-4 text-center font-mono font-semibold text-rose-700 dark:text-rose-400 tabular-nums"
                            onClick={(e) => {
                              if (b.rejectedCount > 0) e.stopPropagation();
                            }}
                          >
                            {b.rejectedCount > 0 ? (
                              <button
                                type="button"
                                onClick={() => setModalBranch(b)}
                                className="inline-flex items-center gap-1 rounded-md border border-rose-200 dark:border-rose-900/60 bg-rose-50 dark:bg-rose-950/40 px-2 py-0.5 text-xs font-semibold text-rose-700 dark:text-rose-300 hover:bg-rose-100 dark:hover:bg-rose-900/50 transition-colors"
                              >
                                <span>{b.rejectedCount.toLocaleString('en-US')}</span>
                                <span className="font-sans text-[11px] underline">تفاصيل</span>
                              </button>
                            ) : (
                              b.rejectedCount.toLocaleString('en-US')
                            )}
                          </td>
                          <td className="px-4 py-4 text-center font-mono font-semibold text-slate-800 dark:text-zinc-200 tabular-nums">
                            {b.diff.toLocaleString('en-US')}
                          </td>
                          <td className="px-4 py-4">
                            <span
                              className={`inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-xs font-semibold ${
                                isOk
                                  ? 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-400'
                                  : isExtra
                                    ? 'border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-300'
                                    : 'border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-300'
                              }`}
                            >
                              {isOk
                                ? '✓ تمام'
                                : isExtra
                                  ? `+ زيادة ETA (${Math.abs(b.diff)})`
                                  : `! ناقص ${Math.max(Math.abs(b.diff), b.rejectedCount)}`}
                            </span>
                          </td>
                        </tr>

                        {isExpanded && problems.length > 0 && (
                          <tr className="bg-slate-50/70 dark:bg-zinc-950/50">
                            <td colSpan={6} className="px-4 py-4">
                              <div className="rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-4 space-y-3">
                                {/* Summary Bar & Copy Actions */}
                                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 dark:border-zinc-800 pb-3">
                                  <div className="flex flex-wrap items-center gap-4 text-xs">
                                    <span className="text-slate-600 dark:text-zinc-300">
                                      إجمالي عدد الشيكات المعلّقة:{' '}
                                      <strong className="font-mono text-slate-900 dark:text-zinc-100 tabular-nums">
                                        {problems.length.toLocaleString('en-US')}
                                      </strong>
                                    </span>
                                    <span className="text-slate-600 dark:text-zinc-300">
                                      إجمالي قيمتها بالجنيه:{' '}
                                      <strong className="font-mono text-slate-900 dark:text-zinc-100 tabular-nums">
                                        {formatEgp(problemTotalValue)} ج.م
                                      </strong>
                                    </span>
                                  </div>

                                  <div className="flex flex-wrap items-center gap-2">
                                    <button
                                      type="button"
                                      onClick={() =>
                                        void handleCopyProblems(
                                          b.branchCode,
                                          'details',
                                          problems
                                        )
                                      }
                                      className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-3 text-xs font-semibold text-slate-700 dark:text-zinc-200 hover:bg-slate-50 dark:hover:bg-zinc-800 transition-colors"
                                    >
                                      {copiedBranchKey === `${b.branchCode}-details` ? (
                                        <Check className="h-3.5 w-3.5 text-emerald-600" />
                                      ) : (
                                        <Copy className="h-3.5 w-3.5" />
                                      )}
                                      <span>نسخ التفاصيل</span>
                                    </button>

                                    <button
                                      type="button"
                                      onClick={() =>
                                        void handleCopyProblems(
                                          b.branchCode,
                                          'ids',
                                          problems
                                        )
                                      }
                                      className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-3 text-xs font-semibold text-slate-700 dark:text-zinc-200 hover:bg-slate-50 dark:hover:bg-zinc-800 transition-colors"
                                    >
                                      {copiedBranchKey === `${b.branchCode}-ids` ? (
                                        <Check className="h-3.5 w-3.5 text-emerald-600" />
                                      ) : (
                                        <Copy className="h-3.5 w-3.5" />
                                      )}
                                      <span>نسخ أرقام الإيصالات</span>
                                    </button>
                                  </div>
                                </div>

                                {/* Dense Problem Receipts Table */}
                                <div className="overflow-x-auto">
                                  <table className="w-full text-right text-xs">
                                    <thead className="bg-slate-50 dark:bg-zinc-950/60 text-slate-500 dark:text-zinc-400 border-b border-slate-200 dark:border-zinc-800">
                                      <tr>
                                        <th className="px-3 py-2.5">رقم الـ POS (Doc_NO)</th>
                                        <th className="px-3 py-2.5">التاريخ والوقت</th>
                                        <th className="px-3 py-2.5 text-left">الصافي</th>
                                        <th className="px-3 py-2.5 text-left">الضريبة</th>
                                        <th className="px-3 py-2.5 text-left">الإجمالي</th>
                                        <th className="px-3 py-2.5">الكاشير/الجهاز</th>
                                        <th className="px-3 py-2.5">الحالة</th>
                                        <th className="px-3 py-2.5">سبب الرفض / الملاحظة</th>
                                      </tr>
                                    </thead>
                                    <tbody className="divide-y divide-slate-100 dark:divide-zinc-800/80">
                                      {problems.map((p, idx) => (
                                        <tr
                                          key={`${p.docNo}-${p.date}-${idx}`}
                                          className="hover:bg-slate-50/70 dark:hover:bg-zinc-800/30"
                                        >
                                          <td className="px-3 py-2.5 font-mono font-semibold text-slate-900 dark:text-zinc-100 tabular-nums">
                                            {p.docNo || '—'}
                                          </td>
                                          <td className="px-3 py-2.5 font-mono text-slate-700 dark:text-zinc-300 tabular-nums whitespace-nowrap">
                                            {p.date || '—'}
                                          </td>
                                          <td className="px-3 py-2.5 text-left font-mono text-slate-700 dark:text-zinc-300 tabular-nums">
                                            {p.netAmount !== null ? formatEgp(p.netAmount) : '—'}
                                          </td>
                                          <td className="px-3 py-2.5 text-left font-mono text-slate-700 dark:text-zinc-300 tabular-nums">
                                            {p.taxAmount !== null ? formatEgp(p.taxAmount) : '—'}
                                          </td>
                                          <td className="px-3 py-2.5 text-left font-mono font-semibold text-slate-900 dark:text-zinc-100 tabular-nums">
                                            {formatEgp(p.totalAmount)}
                                          </td>
                                          <td className="px-3 py-2.5 text-slate-600 dark:text-zinc-300">
                                            {[p.cashier, p.terminal].filter(Boolean).join(' / ') || '—'}
                                          </td>
                                          <td className="px-3 py-2.5 whitespace-nowrap">
                                            <span
                                              className={`inline-flex rounded border px-2 py-0.5 text-[11px] font-semibold ${
                                                p.type === 'rejected'
                                                  ? 'border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-300'
                                                  : 'border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-300'
                                              }`}
                                            >
                                              {p.statusLabel}
                                            </span>
                                          </td>
                                          <td className="px-3 py-2.5 text-slate-700 dark:text-zinc-300 max-w-xs break-words">
                                            {p.reason}
                                          </td>
                                        </tr>
                                      ))}
                                    </tbody>
                                  </table>
                                </div>
                              </div>
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* Rejected Receipts Modal */}
      {modalBranch && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          onClick={() => setModalBranch(null)}
        >
          <div
            className="w-full max-w-2xl rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-5 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-slate-200 dark:border-zinc-800 pb-3">
              <div>
                <h2 className="text-sm font-bold text-slate-900 dark:text-zinc-100">
                  الإيصالات المرفوضة — {modalBranch.branchName} (كود {modalBranch.branchCode})
                </h2>
                <p className="text-xs text-slate-500 dark:text-zinc-400">
                  من {branchFromDate} إلى {branchToDate}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setModalBranch(null)}
                className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 dark:text-zinc-400 dark:hover:bg-zinc-800"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="max-h-80 overflow-y-auto space-y-2">
              {modalBranch.rejectedReceipts.map((rec, idx) => (
                <div
                  key={`${rec.docNoEta}-${idx}`}
                  className="rounded-lg border border-rose-200 dark:border-rose-900/60 bg-rose-50/60 dark:bg-rose-950/20 p-3 space-y-1"
                >
                  <div className="font-mono text-xs font-bold text-slate-900 dark:text-zinc-100">
                    {rec.docNoEta}
                  </div>
                  <div className="text-xs text-rose-800 dark:text-rose-300 break-words">
                    {rec.reason}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function SummaryCard({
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
      className={`rounded-xl border ${accentBorder} bg-white dark:bg-zinc-900 p-6 flex flex-col justify-between gap-3`}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-semibold text-slate-500 dark:text-zinc-400">
          {title}
        </span>
        {icon}
      </div>
      <div className={`text-3xl font-bold font-mono tabular-nums ${valueColor}`}>
        {value}
      </div>
      <div className="text-xs text-slate-500 dark:text-zinc-400">{subtitle}</div>
    </div>
  );
}
