'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Bell,
  Building2,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  Copy,
  Eye,
  FileSpreadsheet,
  Globe,
  RefreshCw,
  Send,
  ShieldCheck,
  X,
  XCircle,
} from 'lucide-react';

type ActiveTab = 'branches' | 'step2' | 'updates';

interface Step2PeriodStatus {
  id: 'P1' | 'P2' | 'P3' | 'P4' | string;
  fromHour: number;
  toHour: number;
  status: 'PENDING' | 'PARTIAL' | 'WAITING' | 'LOCKED';
  lastAttemptAt: string | null;
  lastSuccessAt: string | null;
  nextRetryAt: string | null;
  attemptCount: number;
  lastError: string | null;
  posCount: number;
  verifiedCount: number;
  transientCount: number;
  terminalCount: number;
  lockedAt: string | null;
}

interface Step2NotificationItem {
  id: string;
  type: 'HOURLY_MODE' | 'LATE_NIGHT_ALERT' | 'RECOVERED' | string;
  date: string;
  periodId: string | null;
  message: string;
  createdAt: string;
  read: boolean;
}

interface Step2AuditErrorItem {
  stepId: string | null;
  stepName: string | null;
  stepNameAr: string | null;
  errorCode: string | null;
  code: string | null;
  message: string;
  messageAr: string;
}

interface Step2InvalidReceipt {
  docNo: string | null;
  receiptNumber: string;
  branchCode: number | null;
  posSerialNumber: string;
  uuid: string;
  submissionUuid: string;
  dateTimeIssued: string;
  dateTimeReceived: string;
  totalAmount: number;
  status: string;
  errors: Step2AuditErrorItem[];
  inLocalReceipts: boolean;
  inLocalReceiptsErr: boolean;
}

interface Step2UnverifiedLocalReceipt {
  docNo: string | null;
  receiptNumber: string;
  uuid: string;
  submissionId: string;
  branchCode: number | null;
  branchName: string;
  totalAmount: number | null;
  receiptDetailsHttpStatus: number;
  submissionDetailsHttpStatus: number;
  inLocalReceipts: boolean;
}

interface Step2LocalErrReceipt {
  docNo: string | null;
  receiptNumber: string;
  branchCode: number | null;
  uuid: string;
  dateTimeIssued: string;
  totalAmount: number | null;
  attempts: number;
  errorCodes: string[];
  errorMessage: string;
  statusOnEta: 'RESOLVED_ON_ETA_VALID' | 'ALSO_INVALID_ON_ETA_PORTAL' | 'STILL_UNRESOLVED_SYNC_ERR';
  inLocalReceipts: boolean;
}

interface Step2BranchRow {
  branchCode: number;
  branchName: string;
  posSerials: string[];
  validCount: number;
  validTotal: number;
  localReceiptsCount: number;
  invalidCount: number;
  invalidTotal: number;
  invalidReceipts: Step2InvalidReceipt[];
  unverifiedLocalCount: number;
  unverifiedLocalReceipts: Step2UnverifiedLocalReceipt[];
  localErrCount: number;
  localErrResolvedCount: number;
  localErrUnresolvedCount: number;
  localErrReceipts: Step2LocalErrReceipt[];
  topErrorCodes: Array<{ code: string; source: 'ETA' | 'LOCAL_ERR'; count: number }>;
}

interface Step2AuditResponse {
  date: string;
  totals: {
    validCount: number;
    validTotal: number;
    localReceiptsCount: number;
    invalidCount: number;
    invalidTotal: number;
    unverifiedLocalCount: number;
    localErrCount: number;
    localErrResolvedCount: number;
    localErrUnresolvedCount: number;
  };
  branches: Step2BranchRow[];
  meta: {
    mode: string;
    source: string;
    searchCountBeforeBackfill: number;
    elkOmittedRowsAttempted: number;
    backfilledCount: number;
    unverifiedLocalCount: number;
    invalidSubmissionsChecked: number;
    invalidSubmissionsDetailsFailed: Array<{
      submissionUuid: string;
      dateTimeReceived: string;
      posSerialNumber: string;
      httpStatus: number;
    }>;
    httpTelemetry?: {
      totalCalls: number;
      http500Count: number;
      timeoutOrSocketCount: number;
      recoveredOnRetryCount: number;
    };
    validCacheHits?: number;
    durationMs?: number;
    etaUpstreamError?: Step2UpstreamError | null;
    cache?: {
      hit: boolean;
      status: 'LOCKED' | 'PARTIAL';
      schemaVersion?: number;
      isLegacy?: boolean;
      updatedAt: string | null;
      lastAttemptAt?: string | null;
      lastSuccessAt?: string | null;
      lastAttemptStatus?: string | null;
      hasNewUpdate: boolean;
      lastSyncRunAt: string | null;
      syncStatus: string;
      periods?: Step2PeriodStatus[] | null;
    };
    windowLimitNote: string;
  };
}

interface Step2UpstreamError {
  endpoint: string;
  status: number;
  message: string;
  failures?: Array<{ endpoint: string; status: number; message: string }>;
}

interface Step2TargetedRecheckValidItem {
  docNo: string | null;
  receiptNumber: string;
  branchCode: number | null;
  branchName: string;
  posSerialNumber: string;
  uuid: string;
  submissionUuid: string;
  dateTimeIssued: string;
  totalAmount: number;
  status: string;
}

interface Step2TargetedRecheckResponse {
  date: string;
  targetedRecheck: boolean;
  requestedUuidsCount: number;
  resolvedValid: Step2TargetedRecheckValidItem[];
  resolvedInvalid: Step2InvalidReceipt[];
  stillUnverified: Step2UnverifiedLocalReceipt[];
  meta: {
    mode: string;
    recheckedCount: number;
    resolvedValidCount: number;
    resolvedInvalidCount: number;
    stillUnverifiedCount: number;
    validCacheHits?: number;
    durationMs?: number;
    etaUpstreamError?: Step2UpstreamError | null;
    httpTelemetry: {
      totalCalls: number;
      http500Count: number;
      timeoutOrSocketCount: number;
      recoveredOnRetryCount: number;
    };
  };
}

interface BranchFilterOption {
  branchCode: number;
  branchName: string;
  isExcludedZeroReceipt?: boolean;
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
  isExcludedZeroReceipt?: boolean;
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

interface CheckBeforeRetryItem {
  docNo: string;
  docDate: string;
  dateStr: string;
  netAmount: number;
  taxAmount: number;
  totalAmount: number;
  cashier: string | null;
  terminal: string | null;
  status: 'EXISTS_ON_ETA_LIVE' | 'REJECTED_CF317' | 'REJECTED_OTHER' | 'MISSING_EVERYWHERE';
  errorCode: string | null;
  errorDetails: string | null;
  diagnosis: string;
  matchedLive: {
    receiptNumber: string;
    uuid: string;
    dateTimeIssued: string;
    totalAmount: number;
    posSerialNumber: string;
  } | null;
}

interface CheckBeforeRetryResult {
  branchCode: number;
  branchName: string;
  fromDate: string;
  toDate: string;
  summary: {
    totalMissing: number;
    excludedOnLiveCount: number;
    rejectedCount: number;
    cf317Count: number;
    otherRejectedCount: number;
    readyToSendCount: number;
  };
  banner: string;
  items: CheckBeforeRetryItem[];
}

interface SafeRetryResult {
  branchCode: number;
  branchName: string;
  dryRun: boolean;
  totalTargeted: number;
  acceptedCount: number;
  rejectedCount: number;
  results: Array<{
    docNo: string;
    docDate: string;
    receiptNumber?: string;
    uuid?: string;
    submissionId?: string;
    totalAmount?: number;
    status: string;
    message?: string;
    reason?: string;
  }>;
}

export default function EtaReconciliationPage() {
  const [activeTab, setActiveTab] = useState<ActiveTab>('branches');

  // Step 2 Portal Audit state (strictly read-only)
  const [step2Date, setStep2Date] = useState<string>(getYesterdayYmd);
  const [step2Data, setStep2Data] = useState<Step2AuditResponse | null>(null);
  const [loadingStep2, setLoadingStep2] = useState<boolean>(false);
  const [step2Error, setStep2Error] = useState<string | null>(null);
  const [step2ModalBranch, setStep2ModalBranch] = useState<Step2BranchRow | null>(null);
  const [recheckingUnverified, setRecheckingUnverified] = useState<boolean>(false);
  const [recheckProgress, setRecheckProgress] = useState<{ done: number; total: number } | null>(null);
  const [recheckFeedback, setRecheckFeedback] = useState<string | null>(null);
  const [notifications, setNotifications] = useState<Step2NotificationItem[]>([]);
  const [unreadCount, setUnreadCount] = useState<number>(0);
  const [loadingNotifications, setLoadingNotifications] = useState<boolean>(false);
  const [refreshCooldownSec, setRefreshCooldownSec] = useState<number>(0);
  const [periodStatusData, setPeriodStatusData] = useState<{
    isLegacy: boolean;
    lastSuccessAt: string | null;
    periods: Step2PeriodStatus[] | null;
  } | null>(null);

  // Branch reconciliation state
  const [branchFromDate, setBranchFromDate] = useState<string>(getYesterdayYmd);
  const [branchToDate, setBranchToDate] = useState<string>(getYesterdayYmd);
  const [selectedBranchCode, setSelectedBranchCode] = useState<string>('all');
  const [branchOptions, setBranchOptions] = useState<BranchFilterOption[]>([]);
  const [branches, setBranches] = useState<BranchReconRow[]>([]);
  const [showExcludedBranches, setShowExcludedBranches] = useState<boolean>(false);
  const [loadingBranches, setLoadingBranches] = useState<boolean>(true);
  const [branchError, setBranchError] = useState<string | null>(null);
  const [expandedBranchCode, setExpandedBranchCode] = useState<number | null>(null);
  const [copiedBranchKey, setCopiedBranchKey] = useState<string | null>(null);
  const [modalBranch, setModalBranch] = useState<BranchReconRow | null>(null);

  // Check, Diagnose & Safe Retry modal state
  const [retryModalBranch, setRetryModalBranch] = useState<BranchReconRow | null>(null);
  const [checkLoading, setCheckLoading] = useState<boolean>(false);
  const [checkError, setCheckError] = useState<string | null>(null);
  const [checkResult, setCheckResult] = useState<CheckBeforeRetryResult | null>(null);
  const [dryRunMode, setDryRunMode] = useState<boolean>(true);
  const [sendLoading, setSendLoading] = useState<boolean>(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [sendResult, setSendResult] = useState<SafeRetryResult | null>(null);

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

  const loadStep2Audit = useCallback(async (force = false) => {
    if (!step2Date) return;
    setLoadingStep2(true);
    setStep2Error(null);
    setRecheckFeedback(null);
    setRecheckProgress(null);
    try {
      const qs = new URLSearchParams({ date: step2Date });
      if (force) qs.set('force', '1');
      const res = await fetch(
        `/api/eta-reconciliation/step2-audit?${qs.toString()}`,
        { cache: 'no-store' }
      );
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(
          payload?.error ||
          payload?.message ||
          `تعذر تنفيذ فحص البورتال (رمز ${res.status}).`
        );
      }
      const typed = payload as Step2AuditResponse;
      setStep2Data(typed);
      if (!force && typed?.meta?.cache?.hasNewUpdate) {
        void fetch(
          `/api/eta-reconciliation/step2-audit?date=${encodeURIComponent(step2Date)}&ack=1`,
          { cache: 'no-store' }
        ).catch(() => { });
      }
    } catch (err) {
      setStep2Data(null);
      setStep2Error(
        err instanceof Error ? err.message : 'تعذر تنفيذ فحص البورتال.'
      );
    } finally {
      setLoadingStep2(false);
    }
  }, [step2Date]);

  const mergeStep2RecheckChunk = useCallback(
    (
      prev: Step2AuditResponse,
      payload: Partial<Step2TargetedRecheckResponse>,
      modalBranchCode: number | null
    ): { nextData: Step2AuditResponse; syncedModalBranch: Step2BranchRow | null } => {
      const resolvedValid = Array.isArray(payload.resolvedValid) ? payload.resolvedValid : [];
      const resolvedInvalid = Array.isArray(payload.resolvedInvalid) ? payload.resolvedInvalid : [];
      const stillUnverified = Array.isArray(payload.stillUnverified) ? payload.stillUnverified : [];

      const validByUuid = new Map<string, Step2TargetedRecheckValidItem>();
      for (const v of resolvedValid) validByUuid.set(v.uuid.toLowerCase(), v);

      const invalidByUuid = new Map<string, Step2InvalidReceipt>();
      for (const inv of resolvedInvalid) invalidByUuid.set(inv.uuid.toLowerCase(), inv);

      const stillByUuid = new Map<string, Step2UnverifiedLocalReceipt>();
      for (const s of stillUnverified) stillByUuid.set(s.uuid.toLowerCase(), s);

      const round2Local = (n: number) => Math.round(n * 100) / 100;
      let syncedModalBranch: Step2BranchRow | null = null;

      const updatedBranches = prev.branches
        .map((branch) => {
          const matchedValid: Step2TargetedRecheckValidItem[] = [];
          const matchedInvalid: Step2InvalidReceipt[] = [];
          const remainingUnverified: Step2UnverifiedLocalReceipt[] = [];

          for (const unv of branch.unverifiedLocalReceipts) {
            const key = (unv.uuid || '').toLowerCase();
            const vMatch = validByUuid.get(key);
            const invMatch = invalidByUuid.get(key);
            if (vMatch) {
              matchedValid.push(vMatch);
            } else if (invMatch) {
              matchedInvalid.push(invMatch);
            } else {
              const updatedUnv = stillByUuid.get(key);
              remainingUnverified.push(updatedUnv || unv);
            }
          }

          if (matchedValid.length === 0 && matchedInvalid.length === 0) {
            const refreshed: Step2BranchRow = {
              ...branch,
              unverifiedLocalReceipts: remainingUnverified,
              unverifiedLocalCount: remainingUnverified.length,
            };
            if (modalBranchCode === branch.branchCode) syncedModalBranch = refreshed;
            return refreshed;
          }

          const existingInvUuids = new Set(branch.invalidReceipts.map((r) => r.uuid.toLowerCase()));
          const newInvalidReceipts = [
            ...branch.invalidReceipts,
            ...matchedInvalid.filter((r) => !existingInvUuids.has(r.uuid.toLowerCase())),
          ];

          const addedValidTotal = matchedValid.reduce((sum, v) => sum + Number(v.totalAmount || 0), 0);
          const newValidReceiptNumbers = new Set(matchedValid.map((v) => v.receiptNumber));
          const newInvalidReceiptNumbers = new Set(matchedInvalid.map((v) => v.receiptNumber));

          const updatedLocalErrReceipts: Step2LocalErrReceipt[] = branch.localErrReceipts.map((le) => {
            if (newInvalidReceiptNumbers.has(le.receiptNumber)) {
              return { ...le, statusOnEta: 'ALSO_INVALID_ON_ETA_PORTAL' };
            }
            if (newValidReceiptNumbers.has(le.receiptNumber)) {
              return { ...le, statusOnEta: 'RESOLVED_ON_ETA_VALID' };
            }
            return le;
          });

          const errorCounter = new Map<string, { code: string; source: 'ETA' | 'LOCAL_ERR'; count: number }>();
          for (const inv of newInvalidReceipts) {
            const codes = new Set(inv.errors.map((e) => e.code).filter(Boolean) as string[]);
            for (const c of codes) {
              const k = `ETA::${c}`;
              const prevEntry = errorCounter.get(k);
              errorCounter.set(k, { code: c, source: 'ETA', count: (prevEntry?.count || 0) + 1 });
            }
          }
          for (const le of updatedLocalErrReceipts) {
            const codes = le.errorCodes.length > 0 ? le.errorCodes : ['NO_DETAILS'];
            for (const c of codes) {
              const k = `LOCAL_ERR::${c}`;
              const prevEntry = errorCounter.get(k);
              errorCounter.set(k, { code: c, source: 'LOCAL_ERR', count: (prevEntry?.count || 0) + 1 });
            }
          }
          const topErrorCodes = Array.from(errorCounter.values()).sort(
            (a, b) =>
              (a.source === 'ETA' ? 0 : 1) - (b.source === 'ETA' ? 0 : 1) ||
              b.count - a.count ||
              a.code.localeCompare(b.code)
          );

          const updatedBranch: Step2BranchRow = {
            ...branch,
            validCount: branch.validCount + matchedValid.length,
            validTotal: round2Local(branch.validTotal + addedValidTotal),
            invalidCount: newInvalidReceipts.length,
            invalidTotal: round2Local(
              newInvalidReceipts.reduce((sum, inv) => sum + Number(inv.totalAmount || 0), 0)
            ),
            invalidReceipts: newInvalidReceipts,
            unverifiedLocalCount: remainingUnverified.length,
            unverifiedLocalReceipts: remainingUnverified,
            localErrReceipts: updatedLocalErrReceipts,
            localErrResolvedCount: updatedLocalErrReceipts.filter(
              (le) => le.statusOnEta === 'RESOLVED_ON_ETA_VALID'
            ).length,
            localErrUnresolvedCount: updatedLocalErrReceipts.filter(
              (le) => le.statusOnEta === 'STILL_UNRESOLVED_SYNC_ERR'
            ).length,
            topErrorCodes,
          };

          if (modalBranchCode === branch.branchCode) syncedModalBranch = updatedBranch;
          return updatedBranch;
        })
        .sort((a, b) => {
          if ((b.invalidCount > 0) !== (a.invalidCount > 0)) return b.invalidCount - a.invalidCount;
          if ((b.unverifiedLocalCount > 0) !== (a.unverifiedLocalCount > 0)) {
            return b.unverifiedLocalCount - a.unverifiedLocalCount;
          }
          if (b.localErrUnresolvedCount !== a.localErrUnresolvedCount) {
            return b.localErrUnresolvedCount - a.localErrUnresolvedCount;
          }
          if (b.localErrCount !== a.localErrCount) return b.localErrCount - a.localErrCount;
          return a.branchCode - b.branchCode;
        });

      const nextTotals = {
        validCount: updatedBranches.reduce((s, b) => s + b.validCount, 0),
        validTotal: round2Local(updatedBranches.reduce((s, b) => s + b.validTotal, 0)),
        localReceiptsCount: prev.totals.localReceiptsCount,
        invalidCount: updatedBranches.reduce((s, b) => s + b.invalidCount, 0),
        invalidTotal: round2Local(updatedBranches.reduce((s, b) => s + b.invalidTotal, 0)),
        unverifiedLocalCount: updatedBranches.reduce((s, b) => s + b.unverifiedLocalCount, 0),
        localErrCount: updatedBranches.reduce((s, b) => s + b.localErrCount, 0),
        localErrResolvedCount: updatedBranches.reduce((s, b) => s + b.localErrResolvedCount, 0),
        localErrUnresolvedCount: updatedBranches.reduce((s, b) => s + b.localErrUnresolvedCount, 0),
      };

      const chunkUpstreamError = payload.meta?.etaUpstreamError ?? null;
      const nextUpstreamError =
        chunkUpstreamError !== null
          ? chunkUpstreamError
          : nextTotals.unverifiedLocalCount === 0
            ? null
            : prev.meta.etaUpstreamError ?? null;

      return {
        nextData: {
          ...prev,
          totals: nextTotals,
          branches: updatedBranches,
          meta: {
            ...prev.meta,
            backfilledCount: prev.meta.backfilledCount + resolvedValid.length + resolvedInvalid.length,
            unverifiedLocalCount: nextTotals.unverifiedLocalCount,
            etaUpstreamError: nextUpstreamError,
          },
        },
        syncedModalBranch,
      };
    },
    []
  );

  const handleRecheckUnverified = useCallback(async () => {
    if (!step2Data || recheckingUnverified) return;
    const uuidSet = new Set<string>();
    const uuids: string[] = [];
    for (const b of step2Data.branches) {
      for (const item of b.unverifiedLocalReceipts) {
        const u = (item.uuid || '').trim();
        if (u && !uuidSet.has(u.toLowerCase())) {
          uuidSet.add(u.toLowerCase());
          uuids.push(u);
        }
      }
    }
    if (uuids.length === 0) return;

    const CHUNK_SIZE = 5;
    const auditDate = step2Data.date;
    const modalCode = step2ModalBranch?.branchCode ?? null;

    setRecheckingUnverified(true);
    setStep2Error(null);
    setRecheckFeedback(null);
    setRecheckProgress({ done: 0, total: uuids.length });

    let totalResolvedValid = 0;
    let totalResolvedInvalid = 0;
    let totalProcessed = 0;
    let stoppedByError = false;

    try {
      for (let offset = 0; offset < uuids.length; offset += CHUNK_SIZE) {
        const chunk = uuids.slice(offset, offset + CHUNK_SIZE);
        const res = await fetch(
          `/api/eta-reconciliation/step2-audit?date=${encodeURIComponent(auditDate)}&uuids=${encodeURIComponent(chunk.join(','))}`,
          { cache: 'no-store' }
        );
        const payload = (await res.json().catch(() => ({}))) as Partial<Step2TargetedRecheckResponse> & {
          error?: string;
          message?: string;
        };
        if (!res.ok) {
          setStep2Error(
            payload?.message ||
            payload?.error ||
            `تعذر إعادة فحص الإيصالات غير المتحققة (رمز ${res.status}).`
          );
          stoppedByError = true;
          break;
        }

        const chunkValid = Array.isArray(payload.resolvedValid) ? payload.resolvedValid : [];
        const chunkInvalid = Array.isArray(payload.resolvedInvalid) ? payload.resolvedInvalid : [];
        totalResolvedValid += chunkValid.length;
        totalResolvedInvalid += chunkInvalid.length;
        totalProcessed = Math.min(offset + chunk.length, uuids.length);

        let updatedModal: Step2BranchRow | null = null;
        setStep2Data((prev) => {
          if (!prev) return prev;
          const merged = mergeStep2RecheckChunk(prev, payload, modalCode);
          updatedModal = merged.syncedModalBranch;
          return merged.nextData;
        });
        if (updatedModal) {
          setStep2ModalBranch(updatedModal);
        }

        setRecheckProgress({ done: totalProcessed, total: uuids.length });

        if (payload.meta?.etaUpstreamError) {
          const up = payload.meta.etaUpstreamError;
          setStep2Error(
            `بوابة الضرائب (ETA) لا تستجيب حالياً (${up.endpoint} — ${up.status === -1 ? 'انقطاع/مهلة' : `HTTP ${up.status}`}: ${up.message}). تم إيقاف باقي الدفعات مؤقتاً.`
          );
          stoppedByError = true;
          break;
        }
      }

      const remainingApprox = uuids.length - totalResolvedValid - totalResolvedInvalid;
      setRecheckFeedback(
        `تم فحص ${totalProcessed} / ${uuids.length}: Valid +${totalResolvedValid} | Invalid +${totalResolvedInvalid} | متبقي غير متحقق: ${Math.max(0, remainingApprox)}${stoppedByError ? ' (توقف مؤقت)' : ''}`
      );
    } catch (err) {
      setStep2Error(
        err instanceof Error ? err.message : 'تعذر إعادة فحص الإيصالات غير المتحققة.'
      );
    } finally {
      setRecheckingUnverified(false);
      setRecheckProgress(null);
    }
  }, [step2Data, recheckingUnverified, step2ModalBranch, mergeStep2RecheckChunk]);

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

  const loadNotifications = useCallback(async () => {
    setLoadingNotifications(true);
    try {
      const res = await fetch('/api/eta-reconciliation/notifications', { cache: 'no-store' });
      const payload = await res.json().catch(() => ({}));
      if (res.ok) {
        setNotifications(Array.isArray(payload.notifications) ? payload.notifications : []);
        setUnreadCount(Number(payload.unreadCount || 0));
      }
    } finally {
      setLoadingNotifications(false);
    }
  }, []);

  const handleMarkNotificationsRead = useCallback(async (ids: string[] | null = null) => {
    try {
      const res = await fetch('/api/eta-reconciliation/notifications/read', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(ids ? { ids } : {}),
      });
      const payload = await res.json().catch(() => ({}));
      if (res.ok) {
        setNotifications(Array.isArray(payload.notifications) ? payload.notifications : []);
        setUnreadCount(Number(payload.unreadCount || 0));
      }
    } catch {
      // ignore
    }
  }, []);

  const loadStep2PeriodStatus = useCallback(async (targetDate: string) => {
    if (!targetDate) return;
    try {
      const res = await fetch(
        `/api/eta-reconciliation/step2-status?date=${encodeURIComponent(targetDate)}`,
        { cache: 'no-store' }
      );
      const payload = await res.json().catch(() => ({}));
      if (res.ok) {
        setPeriodStatusData({
          isLegacy: Boolean(payload.isLegacy),
          lastSuccessAt: payload.lastSuccessAt ?? null,
          periods: Array.isArray(payload.periods) ? payload.periods : null,
        });
      }
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    if (refreshCooldownSec <= 0) return;
    const t = setInterval(() => {
      setRefreshCooldownSec((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => clearInterval(t);
  }, [refreshCooldownSec]);

  useEffect(() => {
    void loadNotifications();
  }, [loadNotifications]);

  useEffect(() => {
    if (activeTab === 'step2') {
      void loadStep2Audit();
      void loadStep2PeriodStatus(step2Date);
    } else if (activeTab === 'updates') {
      void loadNotifications();
    }
  }, [activeTab, step2Date, loadStep2Audit, loadStep2PeriodStatus, loadNotifications]);

  useEffect(() => {
    void loadBranchReconciliation();
  }, [loadBranchReconciliation]);

  const handleManualStep2Refresh = useCallback(
    async (periodId?: string) => {
      if (refreshCooldownSec > 0) return;
      setLoadingStep2(true);
      setStep2Error(null);
      try {
        const res = await fetch('/api/eta-reconciliation/step2-refresh', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ date: step2Date, ...(periodId ? { periodId } : {}) }),
        });
        const payload = await res.json().catch(() => ({}));
        if (res.status === 429) {
          setRefreshCooldownSec(Number(payload.retryAfterSec || 60));
          setStep2Error(payload.message || 'يرجى الانتظار دقيقة قبل التحديث اليدوي.');
          return;
        }
        if (!res.ok) {
          throw new Error(payload?.message || `فشل التحديث (${res.status})`);
        }
        setRefreshCooldownSec(60);
        await Promise.all([loadStep2Audit(false), loadStep2PeriodStatus(step2Date), loadNotifications()]);
      } catch (err) {
        setStep2Error(err instanceof Error ? err.message : 'تعذر تنفيذ التحديث اليدوي.');
      } finally {
        setLoadingStep2(false);
      }
    },
    [refreshCooldownSec, step2Date, loadStep2Audit, loadStep2PeriodStatus, loadNotifications]
  );

  const handleRefresh = useCallback(() => {
    if (activeTab === 'step2') {
      void handleManualStep2Refresh();
    } else if (activeTab === 'updates') {
      void loadNotifications();
    } else {
      void loadBranchReconciliation();
    }
  }, [activeTab, handleManualStep2Refresh, loadNotifications, loadBranchReconciliation]);

const sortedBranches = useMemo(() => {
  return [...branches].sort((a, b) => {
    if (Boolean(a.isExcludedZeroReceipt) !== Boolean(b.isExcludedZeroReceipt)) {
      return a.isExcludedZeroReceipt ? 1 : -1;
    }
    if (a.status !== b.status) {
      return a.status === 'missing' ? -1 : 1;
    }
    return Math.abs(b.diff) - Math.abs(a.diff) || a.branchCode - b.branchCode;
  });
}, [branches]);

const excludedBranches = useMemo(
  () => sortedBranches.filter((b) => Boolean(b.isExcludedZeroReceipt)),
  [sortedBranches]
);

const activeBranches = useMemo(
  () => sortedBranches.filter((b) => !b.isExcludedZeroReceipt),
  [sortedBranches]
);

const visibleBranches = useMemo(() => {
  if (showExcludedBranches || (selectedBranchCode && selectedBranchCode !== 'all')) {
    return sortedBranches;
  }
  return activeBranches;
}, [showExcludedBranches, selectedBranchCode, sortedBranches, activeBranches]);

const activeMissingTotal = useMemo(
  () => activeBranches.reduce((sum, b) => sum + Math.max(0, b.diff), 0),
  [activeBranches]
);

const matchedActiveCount = useMemo(
  () => activeBranches.filter((b) => b.diff <= 0).length,
  [activeBranches]
);

const isStep2Unlocked =
  !loadingBranches && activeBranches.length > 0 && activeMissingTotal === 0;

const openCheckDiagnoseModal = useCallback(
  async (branch: BranchReconRow) => {
    setRetryModalBranch(branch);
    setCheckLoading(true);
    setCheckError(null);
    setCheckResult(null);
    setSendError(null);
    setSendResult(null);
    try {
      const res = await fetch('/api/eta-reconciliation/check-before-retry', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          branchCode: branch.branchCode,
          fromDate: branchFromDate,
          toDate: branchToDate,
        }),
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(payload?.error || payload?.message || `فشل الفحص (رمز ${res.status})`);
      }
      setCheckResult(payload as CheckBeforeRetryResult);
    } catch (err) {
      setCheckError(err instanceof Error ? err.message : 'تعذر إجراء فحص ما قبل الإرسال.');
    } finally {
      setCheckLoading(false);
    }
  },
  [branchFromDate, branchToDate]
);

const handleSafeRetrySend = useCallback(async () => {
  if (!retryModalBranch || !checkResult) return;
  setSendLoading(true);
  setSendError(null);
  setSendResult(null);
  try {
    const res = await fetch('/api/eta-reconciliation/safe-retry', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        branchCode: retryModalBranch.branchCode,
        fromDate: branchFromDate,
        toDate: branchToDate,
        dryRun: dryRunMode,
      }),
    });
    const payload = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(payload?.error || payload?.message || `فشل الإرسال (رمز ${res.status})`);
    }
    const typed = payload as SafeRetryResult;
    setSendResult(typed);
    if (!typed.dryRun && typed.acceptedCount > 0) {
      void loadBranchReconciliation();
    }
  } catch (err) {
    setSendError(err instanceof Error ? err.message : 'تعذر تنفيذ الإرسال الآمن.');
  } finally {
    setSendLoading(false);
  }
}, [retryModalBranch, checkResult, branchFromDate, branchToDate, dryRunMode, loadBranchReconciliation]);

const isRefreshing =
  activeTab === 'step2'
    ? loadingStep2
    : activeTab === 'updates'
      ? loadingNotifications
      : loadingBranches;
const totalPosAllActive = useMemo(
  () => activeBranches.reduce((sum, b) => sum + b.posCount, 0),
  [activeBranches]
);
const totalAcceptedAllActive = useMemo(
  () => activeBranches.reduce((sum, b) => sum + b.acceptedCount, 0),
  [activeBranches]
);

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
        disabled={isRefreshing || (activeTab === 'step2' && refreshCooldownSec > 0)}
        className="inline-flex h-9 items-center gap-2 rounded-lg border border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-4 text-xs font-semibold text-slate-800 dark:text-zinc-100 hover:bg-slate-50 dark:hover:bg-zinc-800 disabled:opacity-50 transition-colors self-start sm:self-auto"
      >
        <RefreshCw className={`h-3.5 w-3.5 ${isRefreshing ? 'animate-spin' : ''}`} />
        {activeTab === 'step2' && refreshCooldownSec > 0
          ? `تحديث (${refreshCooldownSec}ث)`
          : 'تحديث'}
      </button>
    </header>

    {/* Top 3 Summary Cards */}
    <section className="grid grid-cols-1 md:grid-cols-3 gap-4">
      {activeTab === 'step2' ? (
        <>
          <SummaryCard
            title="مقبول Valid (البورتال)"
            value={(step2Data?.totals.validCount ?? 0).toLocaleString('en-US')}
            subtitle={
              step2Data
                ? `${formatEgp(step2Data.totals.validTotal)} ج.م — تاريخ ${step2Data.date}${step2Data.meta.etaUpstreamError ? ' (ETA لا تستجيب — غير مكتمل)' : ''}`
                : loadingStep2
                  ? 'جاري فحص البورتال...'
                  : `تاريخ ${step2Date}`
            }
            tone={step2Data?.meta.etaUpstreamError ? 'neutral' : 'emerald'}
            icon={<CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />}
          />

          <SummaryCard
            title="مرفوض Invalid (البورتال)"
            value={(step2Data?.totals.invalidCount ?? 0).toLocaleString('en-US')}
            subtitle={
              step2Data
                ? `${formatEgp(step2Data.totals.invalidTotal)} ج.م — رفض غير متزامن${step2Data.meta.etaUpstreamError ? ' (ETA لا تستجيب — غير مكتمل)' : ' (Async)'}`
                : 'رفض غير متزامن من بورتال الضرائب'
            }
            tone={(step2Data?.totals.invalidCount ?? 0) > 0 ? 'rose' : 'neutral'}
            icon={
              <AlertTriangle
                className={`h-4 w-4 ${(step2Data?.totals.invalidCount ?? 0) > 0
                  ? 'text-rose-600 dark:text-rose-400'
                  : 'text-slate-400'
                  }`}
              />
            }
          />

          <SummaryCard
            title="أخطاء محلية سابقة (receipts_err)"
            value={(step2Data?.totals.localErrCount ?? 0).toLocaleString('en-US')}
            subtitle={
              step2Data
                ? `تم قبوله لاحقاً: ${step2Data.totals.localErrResolvedCount}${(step2Data.totals.unverifiedLocalCount ?? 0) > 0 ? ` | غير متحقق ELK: ${step2Data.totals.unverifiedLocalCount}` : ''}`
                : 'محاولات مرفوضة لحظياً (CF311 / CF317)'
            }
            tone={
              (step2Data?.totals.unverifiedLocalCount ?? 0) > 0
                ? 'neutral'
                : (step2Data?.totals.localErrUnresolvedCount ?? 0) > 0
                  ? 'rose'
                  : 'neutral'
            }
            icon={<FileSpreadsheet className="h-4 w-4 text-slate-500 dark:text-zinc-400" />}
          />
        </>
      ) : (
        <>
          <SummaryCard
            title="إيصالات نقاط البيع (POS)"
            value={totalPosAllActive.toLocaleString('en-US')}
            subtitle={`الفروع النشطة: ${activeBranches.length} (${branchFromDate === branchToDate ? branchFromDate : `${branchFromDate} → ${branchToDate}`})`}
            icon={<FileSpreadsheet className="h-4 w-4 text-slate-500 dark:text-zinc-400" />}
          />

          <SummaryCard
            title="المسجل محلياً (dbo.receipts)"
            value={totalAcceptedAllActive.toLocaleString('en-US')}
            subtitle="مطابقة أعداد الفروع مع نقاط البيع"
            tone="emerald"
            icon={<CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />}
          />

          <SummaryCard
            title="النواقص النشطة"
            value={activeMissingTotal.toLocaleString('en-US')}
            subtitle={
              isStep2Unlocked
                ? 'جميع الفروع النشطة مطابقة ✅'
                : 'فواتير POS لم تصل بعد إلى dbo.receipts'
            }
            tone={activeMissingTotal > 0 ? 'rose' : 'neutral'}
            icon={
              <AlertTriangle
                className={`h-4 w-4 ${activeMissingTotal > 0
                  ? 'text-rose-600 dark:text-rose-400'
                  : 'text-slate-400'
                  }`}
              />
            }
          />
        </>
      )}
    </section>

    {/* Two Clean Tabs */}
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="inline-flex rounded-xl border border-slate-200 dark:border-zinc-800 bg-slate-100/80 dark:bg-zinc-900 p-1">
        <button
          type="button"
          onClick={() => setActiveTab('branches')}
          className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-xs font-semibold transition-colors ${activeTab === 'branches'
            ? 'bg-white dark:bg-zinc-800 text-slate-900 dark:text-zinc-100 border border-slate-200/80 dark:border-zinc-700'
            : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-200'
            }`}
        >
          <Building2 className="h-3.5 w-3.5 text-slate-600 dark:text-zinc-300" />
          <span>الخطوة 1: مطابقة الفروع (POS vs ETA)</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('step2')}
          className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-xs font-semibold transition-colors ${activeTab === 'step2'
            ? 'bg-white dark:bg-zinc-800 text-slate-900 dark:text-zinc-100 border border-slate-200/80 dark:border-zinc-700'
            : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-200'
            }`}
        >
          <Globe className="h-3.5 w-3.5 text-slate-600 dark:text-zinc-300" />
          <span>الخطوة 2: فحص البورتال (Valid / Invalid)</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('updates')}
          className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-xs font-semibold transition-colors ${activeTab === 'updates'
            ? 'bg-white dark:bg-zinc-800 text-slate-900 dark:text-zinc-100 border border-slate-200/80 dark:border-zinc-700'
            : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-200'
            }`}
        >
          <Bell className="h-3.5 w-3.5 text-slate-600 dark:text-zinc-300" />
          <span>التحديثات والإشعارات</span>
          {unreadCount > 0 && (
            <span className="inline-flex min-w-5 h-5 items-center justify-center rounded-full bg-rose-600 px-1.5 text-[10px] font-bold text-white tabular-nums">
              {unreadCount}
            </span>
          )}
        </button>
      </div>

      <div className="flex items-center gap-2 text-xs">
        <span
          className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 font-semibold tabular-nums ${isStep2Unlocked
            ? 'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-300'
            : 'border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-300'
            }`}
        >
          <span>
            تقدم الخطوة 1: {matchedActiveCount} / {activeBranches.length} فرع مطابق
          </span>
          {isStep2Unlocked && <span>✅</span>}
        </span>
      </div>
    </div>

    {/* Tab Content */}
    {activeTab === 'step2' ? (
      <section className="rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 overflow-hidden">
        {/* Step 2 Toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-3 p-4 border-b border-slate-200 dark:border-zinc-800">
          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={() => setStep2Date(getYesterdayYmd())}
              className={`h-9 rounded-lg border px-3 text-xs font-semibold transition-colors ${step2Date === getYesterdayYmd()
                ? 'border-slate-900 bg-slate-900 text-white dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-900'
                : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800'
                }`}
            >
              أمس
            </button>

            <button
              type="button"
              onClick={() => setStep2Date(getTodayYmd())}
              className={`h-9 rounded-lg border px-3 text-xs font-semibold transition-colors ${step2Date === getTodayYmd()
                ? 'border-slate-900 bg-slate-900 text-white dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-900'
                : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800'
                }`}
            >
              اليوم
            </button>

            <label className="flex items-center gap-1.5 text-xs font-medium text-slate-600 dark:text-zinc-400">
              <span>تاريخ الإصدار</span>
              <input
                type="date"
                value={step2Date}
                onChange={(e) => setStep2Date(e.target.value)}
                className="h-9 rounded-lg border border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-3 text-xs font-medium text-slate-800 dark:text-zinc-200 tabular-nums focus:outline-none focus:border-slate-400"
              />
              {step2Data?.meta.cache?.hasNewUpdate && (
                <span
                  title="تم رصد تحديث جديد في الفحص التلقائي لهذا التاريخ"
                  className="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300"
                >
                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-500 animate-pulse" />
                  تحديث جديد
                </span>
              )}
            </label>

            <button
              type="button"
              onClick={() => void loadStep2Audit(true)}
              disabled={loadingStep2}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-3 text-xs font-semibold text-slate-700 dark:text-zinc-200 hover:bg-slate-50 dark:hover:bg-zinc-800 disabled:opacity-50 transition-colors"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loadingStep2 ? 'animate-spin' : ''}`} />
              <span>فحص التاريخ</span>
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            {(() => {
              const periods = periodStatusData?.periods ?? step2Data?.meta.cache?.periods ?? null;
              const isLegacy = periodStatusData?.isLegacy ?? step2Data?.meta.cache?.isLegacy ?? false;
              const lastSuccessAt =
                periodStatusData?.lastSuccessAt ?? step2Data?.meta.cache?.lastSuccessAt ?? null;
              return (
                <>
                  {isLegacy && !periods ? (
                    <span className="inline-flex items-center rounded-md border border-slate-200 dark:border-zinc-700 bg-slate-100 dark:bg-zinc-800 px-2.5 py-1 text-[11px] font-semibold text-slate-600 dark:text-zinc-300">
                      ملف قديم (بدون تقسيم فترات)
                    </span>
                  ) : periods ? (
                    <div className="flex flex-wrap items-center gap-1.5">
                      {periods.map((p) => {
                        const chipStyle =
                          p.status === 'LOCKED'
                            ? 'border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300'
                            : p.status === 'WAITING'
                              ? 'border-orange-300 bg-orange-50 text-orange-800 dark:border-orange-800 dark:bg-orange-950/50 dark:text-orange-300'
                              : p.status === 'PARTIAL'
                                ? 'border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-800 dark:bg-amber-950/50 dark:text-amber-300'
                                : 'border-slate-200 bg-slate-50 text-slate-500 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-400';
                        const statusTextAr =
                          p.status === 'WAITING'
                            ? 'في انتظار استجابة ETA / تحتاج متابعة'
                            : p.status === 'PARTIAL' && p.attemptCount > 0
                              ? 'جاري إعادة المحاولة تلقائياً'
                              : p.status === 'LOCKED'
                                ? 'مكتمل ومقفل'
                                : p.status === 'PENDING'
                                  ? 'لم تبدأ'
                                  : 'قيد التشغيل';
                        const tooltip = [
                          `${p.id} (${String(p.fromHour).padStart(2, '0')}–${String(p.toHour).padStart(2, '0')}): ${statusTextAr}`,
                          `المحاولات: ${p.attemptCount}`,
                          p.nextRetryAt ? `المحاولة القادمة: ${formatDateTime(p.nextRetryAt)}` : null,
                          p.terminalCount > 0 ? `أخطاء نهائية (terminal): ${p.terminalCount}` : null,
                          p.lastError ? `آخر خطأ: ${p.lastError}` : null,
                        ]
                          .filter(Boolean)
                          .join('\n');
                        return (
                          <span
                            key={p.id}
                            title={tooltip}
                            className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-semibold tabular-nums cursor-help ${chipStyle}`}
                          >
                            <span>{p.id}</span>
                            <span className="opacity-75">
                              {String(p.fromHour).padStart(2, '0')}–{String(p.toHour).padStart(2, '0')}
                            </span>
                          </span>
                        );
                      })}
                    </div>
                  ) : null}

                  {lastSuccessAt && (
                    <span className="inline-flex items-center gap-1 rounded-md border border-emerald-200/80 dark:border-emerald-900/60 bg-emerald-50/60 dark:bg-emerald-950/30 px-2.5 py-1 text-emerald-800 dark:text-emerald-300">
                      <span>آخر نجاح:</span>
                      <strong className="font-mono tabular-nums">{formatDateTime(lastSuccessAt)}</strong>
                    </span>
                  )}
                </>
              );
            })()}
            {step2Data?.meta.cache && (
              <span className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 dark:border-zinc-700 bg-slate-50 dark:bg-zinc-950/60 px-2.5 py-1 text-slate-600 dark:text-zinc-300">
                <span>
                  آخر تحديث تلقائي:{' '}
                  <strong className="font-mono tabular-nums text-slate-800 dark:text-zinc-100">
                    {step2Data.meta.cache.lastSyncRunAt
                      ? formatDateTime(step2Data.meta.cache.lastSyncRunAt)
                      : step2Data.meta.cache.updatedAt
                        ? formatDateTime(step2Data.meta.cache.updatedAt)
                        : '—'}
                  </strong>
                </span>
                <span className="text-slate-300 dark:text-zinc-700">|</span>
                <span
                  className={`font-semibold ${step2Data.meta.cache.syncStatus === 'ETA_UNREACHABLE'
                    ? 'text-rose-600 dark:text-rose-400'
                    : 'text-emerald-700 dark:text-emerald-400'
                    }`}
                >
                  {step2Data.meta.cache.syncStatus === 'ETA_UNREACHABLE'
                    ? 'بوابة الضرائب لم تستجب'
                    : 'سليم'}
                </span>
              </span>
            )}
            <span className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 dark:border-zinc-700 bg-slate-50 dark:bg-zinc-950/60 px-2.5 py-1 font-semibold text-slate-700 dark:text-zinc-300">
              وضع القراءة فقط — بدون إرسال أو تعديل
            </span>
            {step2Data && (
              <span className="font-mono text-slate-500 dark:text-zinc-400 tabular-nums">
                تعويض ELK: {step2Data.meta.backfilledCount} / {step2Data.meta.elkOmittedRowsAttempted}
              </span>
            )}
          </div>
        </div>

        {step2Error && (
          <div className="m-4 rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-xs font-medium text-rose-800 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-300 flex items-center gap-2">
            <XCircle className="h-4 w-4 shrink-0" />
            <span>{step2Error}</span>
          </div>
        )}

        {recheckFeedback && (
          <div className="m-4 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs font-medium text-emerald-800 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-300 flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            <span>{recheckFeedback}</span>
          </div>
        )}

        {step2Data?.meta.etaUpstreamError && (
          <div className="m-4 rounded-lg border border-rose-300 bg-rose-50 px-4 py-3 text-xs text-rose-900 dark:border-rose-800 dark:bg-rose-950/50 dark:text-rose-200 space-y-1">
            <div className="flex items-center gap-2 font-bold">
              <XCircle className="h-4 w-4 shrink-0 text-rose-600 dark:text-rose-400" />
              <span>بوابة الضرائب (ETA) لا تستجيب حالياً</span>
            </div>
            <div className="font-mono text-[11px] text-rose-800 dark:text-rose-300 break-words">
              {step2Data.meta.etaUpstreamError.endpoint} —{' '}
              {step2Data.meta.etaUpstreamError.status === -1
                ? 'انقطاع الاتصال / مهلة انتهت (Timeout)'
                : `HTTP ${step2Data.meta.etaUpstreamError.status}`}
              : {step2Data.meta.etaUpstreamError.message}
            </div>
            <div className="text-[11px] text-rose-800/90 dark:text-rose-300/90">
              الأرقام المعروضة أدناه غير مكتملة ولا تعني 0 Valid / 0 Invalid — يرجى إعادة المحاولة لاحقاً أو استخدام زر إعادة فحص الغير متحقق فقط.
            </div>
          </div>
        )}

        {step2Data &&
          ((step2Data.meta.unverifiedLocalCount ?? 0) > 0 ||
            (step2Data.meta.invalidSubmissionsDetailsFailed?.length ?? 0) > 0) && (
            <div className="m-4 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-xs font-medium text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-300 flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2">
                <AlertTriangle className="h-4 w-4 shrink-0" />
                <span>
                  {(step2Data.meta.unverifiedLocalCount ?? 0) > 0 &&
                    `تعذر التحقق المباشر من ${step2Data.meta.unverifiedLocalCount} إيصال محلي بسبب بطء/تقطع بوابة الضرائب (ELK). `}
                  {(step2Data.meta.invalidSubmissionsDetailsFailed?.length ?? 0) > 0 &&
                    `تعذر جلب تفاصيل ${step2Data.meta.invalidSubmissionsDetailsFailed.length} إرسال مرفوض.`}</span>
              </div>

              {(step2Data.meta.unverifiedLocalCount ?? 0) > 0 && (
                <button
                  type="button"
                  disabled={recheckingUnverified || loadingStep2}
                  onClick={() => void handleRecheckUnverified()}
                  className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-amber-300 bg-white px-3 text-xs font-semibold text-amber-900 hover:bg-amber-100 disabled:opacity-50 dark:border-amber-800 dark:bg-zinc-900 dark:text-amber-200 dark:hover:bg-amber-950/60 transition-colors"
                >
                  <RefreshCw
                    className={`h-3.5 w-3.5 ${recheckingUnverified ? 'animate-spin' : ''}`}
                  />
                  <span>
                    {recheckingUnverified && recheckProgress
                      ? `جاري الفحص: ${recheckProgress.done} / ${recheckProgress.total}`
                      : recheckingUnverified
                        ? 'جاري إعادة الفحص...'
                        : `إعادة فحص الغير متحقق فقط (${step2Data.meta.unverifiedLocalCount})`}
                  </span>
                </button>
              )}
            </div>
          )}

        <div className="overflow-x-auto">
          <table className="w-full text-right text-sm">
            <thead className="bg-slate-50 dark:bg-zinc-950/60 text-xs font-semibold text-slate-500 dark:text-zinc-400 border-b border-slate-200 dark:border-zinc-800">
              <tr>
                <th className="px-4 py-3.5">الفرع</th>
                <th className="px-4 py-3.5 text-center">Valid (العدد / الإجمالي)</th>
                <th className="px-4 py-3.5 text-center">Invalid على البورتال (العدد / الإجمالي)</th>
                <th className="px-4 py-3.5 text-center">أخطاء محلية سابقة (receipts_err)</th>
                <th className="px-4 py-3.5">الإجراء</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-zinc-800/80">
              {loadingStep2 ? (
                <tr>
                  <td
                    colSpan={5}
                    className="px-4 py-12 text-center text-sm text-slate-500 dark:text-zinc-400"
                  >
                    جاري فحص بورتال الضرائب (Valid / Async Invalid) ومطابقة السجلات المحلية ليوم {step2Date}...
                  </td>
                </tr>
              ) : !step2Data || step2Data.branches.length === 0 ? (
                <tr>
                  <td
                    colSpan={5}
                    className="px-4 py-12 text-center text-sm text-slate-500 dark:text-zinc-400"
                  >
                    لا توجد بيانات إيصالات لهذا التاريخ ({step2Date}).
                  </td>
                </tr>
              ) : (
                step2Data.branches.map((b) => {
                  const etaCodes = b.topErrorCodes.filter((e) => e.source === 'ETA');
                  const localCodes = b.topErrorCodes.filter((e) => e.source === 'LOCAL_ERR');
                  const hasDetails =
                    b.invalidCount > 0 || b.unverifiedLocalCount > 0 || b.localErrCount > 0;

                  return (
                    <tr
                      key={b.branchCode}
                      className="hover:bg-slate-50/70 dark:hover:bg-zinc-800/30 transition-colors"
                    >
                      <td className="px-4 py-4">
                        <div className="flex flex-wrap items-center gap-2 font-semibold text-slate-900 dark:text-zinc-100">
                          <span>{b.branchName}</span>
                          {b.unverifiedLocalCount > 0 && (
                            <span className="inline-flex items-center rounded border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-300">
                              غير متحقق: {b.unverifiedLocalCount}
                            </span>
                          )}
                        </div>
                        <div className="text-xs font-mono text-slate-500 dark:text-zinc-400 tabular-nums">
                          كود {b.branchCode}
                        </div>
                      </td>

                      <td className="px-4 py-4 text-center">
                        <div className="font-mono text-sm font-semibold text-emerald-700 dark:text-emerald-400 tabular-nums">
                          {b.validCount.toLocaleString('en-US')}
                        </div>
                        <div className="font-mono text-xs text-slate-500 dark:text-zinc-400 tabular-nums">
                          {formatEgp(b.validTotal)} ج.م
                        </div>
                      </td>

                      <td className="px-4 py-4 text-center">
                        {b.invalidCount > 0 ? (
                          <div className="flex flex-col items-center gap-1">
                            <span className="inline-flex items-center gap-1 rounded-md border border-rose-200 bg-rose-50 px-2.5 py-0.5 font-mono text-xs font-bold text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-300 tabular-nums">
                              {b.invalidCount} / {formatEgp(b.invalidTotal)} ج.م
                            </span>
                            {etaCodes.length > 0 && (
                              <div className="flex flex-wrap justify-center gap-1">
                                {etaCodes.map((ec) => (
                                  <span
                                    key={`eta-${ec.code}`}
                                    className="rounded border border-rose-200/80 bg-rose-50/70 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-rose-800 dark:border-rose-900/50 dark:bg-rose-950/30 dark:text-rose-300"
                                  >
                                    {ec.code} ({ec.count})
                                  </span>
                                ))}
                              </div>
                            )}
                          </div>
                        ) : (
                          <span className="font-mono text-xs text-slate-400">0</span>
                        )}
                      </td>

                      <td className="px-4 py-4 text-center">
                        {b.localErrCount > 0 ? (
                          <div className="flex flex-col items-center gap-1">
                            <span className="font-mono text-xs font-semibold text-slate-800 dark:text-zinc-200 tabular-nums">
                              {b.localErrCount}{' '}
                              <span className="text-[11px] font-normal text-slate-500 dark:text-zinc-400">
                                (تم قبول {b.localErrResolvedCount})
                              </span>
                            </span>
                            <div className="flex flex-wrap justify-center gap-1">
                              {localCodes.map((lc) => (
                                <span
                                  key={`local-${lc.code}`}
                                  className="rounded border border-slate-200 bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-slate-700 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-300"
                                >
                                  LOCAL_ERR:{lc.code} ({lc.count})
                                </span>
                              ))}
                            </div>
                          </div>
                        ) : (
                          <span className="font-mono text-xs text-slate-400">0</span>
                        )}
                      </td>

                      <td className="px-4 py-4">
                        {hasDetails ? (
                          <button
                            type="button"
                            onClick={() => setStep2ModalBranch(b)}
                            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-3 text-xs font-semibold text-slate-800 dark:text-zinc-100 hover:bg-slate-50 dark:hover:bg-zinc-800 transition-colors"
                          >
                            <Eye className="h-3.5 w-3.5" />
                            <span>عرض التفاصيل / الأسباب</span>
                          </button>
                        ) : (
                          <span className="inline-flex items-center gap-1 rounded-md border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-xs font-semibold text-emerald-700 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-400">
                            ✓ مطابق
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
        {step2Data?.meta.windowLimitNote && (
          <div className="border-t border-slate-200 dark:border-zinc-800 bg-slate-50/70 dark:bg-zinc-950/40 px-4 py-2.5 text-[11px] text-slate-500 dark:text-zinc-400">
            {step2Data.meta.windowLimitNote}
          </div>
        )}
      </section>
    ) : activeTab === 'updates' ? (
      <section className="rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 overflow-hidden">
        <div className="flex items-center justify-between gap-3 p-4 border-b border-slate-200 dark:border-zinc-800">
          <div className="flex items-center gap-2">
            <Bell className="h-4 w-4 text-slate-700 dark:text-zinc-300" />
            <h2 className="text-sm font-bold text-slate-900 dark:text-zinc-100">
              سجل التحديثات والإشعارات ({notifications.length})
            </h2>
          </div>
          {unreadCount > 0 && (
            <button
              type="button"
              onClick={() => void handleMarkNotificationsRead(null)}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-3 text-xs font-semibold text-slate-700 dark:text-zinc-200 hover:bg-slate-50 dark:hover:bg-zinc-800 transition-colors"
            >
              <Check className="h-3.5 w-3.5" />
              <span>تحديد الكل كمقروء</span>
            </button>
          )}
        </div>
        {notifications.length === 0 ? (
          <div className="p-10 text-center text-sm text-slate-500 dark:text-zinc-400">
            لا توجد إشعارات مسجلة حالياً.
          </div>
        ) : (
          <div className="divide-y divide-slate-200 dark:divide-zinc-800">
            {notifications.map((n) => (
              <div
                key={n.id}
                onClick={() => {
                  if (!n.read) void handleMarkNotificationsRead([n.id]);
                }}
                className={`flex items-start justify-between gap-4 px-4 py-3 text-xs transition-colors cursor-pointer ${n.read
                  ? 'bg-white dark:bg-zinc-900 text-slate-500 dark:text-zinc-400'
                  : 'bg-amber-50/50 dark:bg-amber-950/20 text-slate-900 dark:text-zinc-100 font-medium'
                  }`}
              >
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    {!n.read && <span className="h-2 w-2 rounded-full bg-rose-500 shrink-0" />}
                    <span className="font-mono text-[11px] px-1.5 py-0.5 rounded bg-slate-100 dark:bg-zinc-800 text-slate-700 dark:text-zinc-300">
                      {n.type}
                    </span>
                    <span>{n.message}</span>
                  </div>
                  <div className="text-[11px] text-slate-400 dark:text-zinc-500 font-mono tabular-nums">
                    {formatDateTime(n.createdAt)} — {n.date}
                    {n.periodId ? ` (${n.periodId})` : ''}
                  </div>
                </div>
                <span className="text-[11px] shrink-0">
                  {n.read ? 'مقروء' : 'جديد'}
                </span>
              </div>
            ))}
          </div>
        )}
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
              className={`h-9 rounded-lg border px-3 text-xs font-semibold transition-colors ${branchFromDate === getYesterdayYmd() && branchToDate === getYesterdayYmd()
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
              className={`h-9 rounded-lg border px-3 text-xs font-semibold transition-colors ${branchFromDate === getTodayYmd() && branchToDate === getTodayYmd()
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
                    {opt.branchName} ({opt.branchCode}){opt.isExcludedZeroReceipt ? ' — مستبعد' : ''}
                  </option>
                ))}
              </select>
            </label>

            {excludedBranches.length > 0 && (
              <label className="inline-flex h-9 cursor-pointer items-center gap-2 rounded-lg border border-slate-200 dark:border-zinc-700 bg-slate-50 dark:bg-zinc-900 px-3 text-xs font-medium text-slate-700 dark:text-zinc-300 hover:bg-slate-100 dark:hover:bg-zinc-800 transition-colors">
                <input
                  type="checkbox"
                  checked={showExcludedBranches}
                  onChange={(e) => setShowExcludedBranches(e.target.checked)}
                  className="h-3.5 w-3.5 rounded border-slate-300 text-slate-900 focus:ring-0"
                />
                <span>
                  عرض المستبعد ({excludedBranches.length})
                </span>
              </label>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-3 text-xs text-slate-500 dark:text-zinc-400">
            <span className="inline-flex items-center gap-1.5 rounded-md border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50 dark:bg-emerald-950/40 px-2.5 py-1 font-semibold text-emerald-800 dark:text-emerald-300">
              المطابقة المباشرة: POS_Post مقابل dbo.receipts (SQL)
            </span>
            <span className="font-mono tabular-nums">
              الفروع النشطة: {activeBranches.length} | الناقص النشط: {activeMissingTotal.toLocaleString('en-US')}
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
                <th className="px-4 py-3.5 text-center">المقبول (dbo.receipts)</th>
                <th className="px-4 py-3.5 text-center">الفرق</th>
                <th className="px-4 py-3.5">الحالة</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-zinc-800/80">
              {visibleBranches.length === 0 ? (
                <tr>
                  <td
                    colSpan={5}
                    className="px-4 py-12 text-center text-sm text-slate-500 dark:text-zinc-400"
                  >
                    {loadingBranches
                      ? 'جاري حساب مطابقة الفروع...'
                      : 'لا توجد بيانات فروع لهذا التاريخ.'}
                  </td>
                </tr>
              ) : (
                visibleBranches.map((b) => {
                  const isOk = b.status === 'ok';
                  const isExtra = b.status === 'eta_extra';
                  const isExcluded = Boolean(b.isExcludedZeroReceipt);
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
                        className={`transition-colors ${isExcluded ? 'opacity-75 bg-slate-50/40 dark:bg-zinc-900/40 ' : ''
                          }${problems.length > 0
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
                              <div className="flex flex-wrap items-center gap-2 font-semibold text-slate-900 dark:text-zinc-100">
                                <span>{b.branchName}</span>
                                {isExcluded && (
                                  <span className="inline-flex items-center rounded border border-slate-200 dark:border-zinc-700 bg-slate-100 dark:bg-zinc-800 px-1.5 py-0.5 text-[10px] font-medium text-slate-600 dark:text-zinc-300">
                                    مستبعد — 0 إيصال 2026 (للعرض فقط)
                                  </span>
                                )}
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
                        <td className="px-4 py-4 text-center font-mono font-semibold text-slate-800 dark:text-zinc-200 tabular-nums">
                          {b.diff.toLocaleString('en-US')}
                        </td>
                        <td className="px-4 py-4">
                          <div className="flex flex-wrap items-center gap-2">
                            <span
                              className={`inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-xs font-semibold ${isOk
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

                            {!isExcluded && b.diff > 0 && (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void openCheckDiagnoseModal(b);
                                }}
                                className="inline-flex h-7 items-center gap-1.5 rounded-lg border border-slate-900 bg-slate-900 px-2.5 text-[11px] font-semibold text-white hover:bg-slate-800 dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200 transition-colors"
                              >
                                <Send className="h-3 w-3" />
                                <span>فحص وإرسال الناقص</span>
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>

                      {isExpanded && problems.length > 0 && (
                        <tr className="bg-slate-50/70 dark:bg-zinc-950/50">
                          <td colSpan={5} className="px-4 py-4">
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
                                            className={`inline-flex rounded border px-2 py-0.5 text-[11px] font-semibold ${p.type === 'rejected'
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

    {/* Step 2 Read-Only Details / Reasons Modal */}
    {step2ModalBranch && (
      <div
        className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
        onClick={() => setStep2ModalBranch(null)}
      >
        <div
          dir="rtl"
          className="w-full max-w-5xl max-h-[90vh] flex flex-col rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 overflow-hidden"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="flex items-center justify-between border-b border-slate-200 dark:border-zinc-800 px-5 py-4">
            <div>
              <h2 className="text-sm font-bold text-slate-900 dark:text-zinc-100">
                تفاصيل وأسباب الفحص — {step2ModalBranch.branchName} (كود {step2ModalBranch.branchCode})
              </h2>
              <p className="text-xs text-slate-500 dark:text-zinc-400">
                تاريخ الإصدار: {step2Data?.date || step2Date} — وضع القراءة فقط (بدون إرسال أو تعديل)
              </p>
            </div>
            <button
              type="button"
              onClick={() => setStep2ModalBranch(null)}
              className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 dark:text-zinc-400 dark:hover:bg-zinc-800"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="flex-1 overflow-y-auto p-5 space-y-5">
            {/* Section A: Async Invalid on ETA Portal */}
            {step2ModalBranch.invalidReceipts.length > 0 && (
              <div className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-bold text-rose-700 dark:text-rose-300">
                    مرفوض على بورتال الضرائب (Async Invalid) — {step2ModalBranch.invalidReceipts.length} إيصال
                  </h3>
                  <span className="font-mono text-xs font-semibold text-rose-700 dark:text-rose-300 tabular-nums">
                    {formatEgp(step2ModalBranch.invalidTotal)} ج.م
                  </span>
                </div>
                <div className="overflow-x-auto rounded-lg border border-rose-200 dark:border-rose-900/60">
                  <table className="w-full text-right text-xs">
                    <thead className="bg-rose-50/70 dark:bg-rose-950/30 text-rose-900 dark:text-rose-200 border-b border-rose-200 dark:border-rose-900/60">
                      <tr>
                        <th className="px-3 py-2.5">رقم الإيصال</th>
                        <th className="px-3 py-2.5">UUID</th>
                        <th className="px-3 py-2.5">تاريخ الإصدار</th>
                        <th className="px-3 py-2.5 text-left">الإجمالي</th>
                        <th className="px-3 py-2.5">أخطاء ETA التفصيلية</th>
                        <th className="px-3 py-2.5">حالة dbo.receipts</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-rose-100 dark:divide-rose-900/40">
                      {step2ModalBranch.invalidReceipts.map((r) => (
                        <tr key={r.uuid || r.receiptNumber}>
                          <td className="px-3 py-2.5 font-mono font-semibold text-slate-900 dark:text-zinc-100 whitespace-nowrap">
                            {r.receiptNumber}
                          </td>
                          <td className="px-3 py-2.5">
                            <CopyableUuid value={r.uuid} />
                          </td>
                          <td className="px-3 py-2.5 font-mono text-slate-600 dark:text-zinc-300 whitespace-nowrap tabular-nums">
                            {formatDateTime(r.dateTimeIssued)}
                          </td>
                          <td className="px-3 py-2.5 text-left font-mono font-semibold text-slate-900 dark:text-zinc-100 tabular-nums whitespace-nowrap">
                            {formatEgp(r.totalAmount)}
                          </td>
                          <td className="px-3 py-2.5 text-rose-800 dark:text-rose-300 max-w-md break-words space-y-1">
                            {r.errors.length === 0 ? (
                              <span>—</span>
                            ) : (
                              r.errors.map((e, i) => (
                                <div key={`${e.code}-${i}`}>
                                  <span className="font-mono font-bold">
                                    [{e.code || e.errorCode || 'ETA'}]
                                  </span>{' '}
                                  <span>{e.messageAr || e.message}</span>
                                  {e.messageAr && e.message && (
                                    <span className="block text-[11px] text-slate-500 dark:text-zinc-400">
                                      {e.message}
                                    </span>
                                  )}
                                </div>
                              ))
                            )}
                          </td>
                          <td className="px-3 py-2.5 whitespace-nowrap">
                            {r.inLocalReceipts ? (
                              <span className="inline-flex items-center rounded border border-amber-300 bg-amber-50 px-2 py-0.5 text-[11px] font-semibold text-amber-900 dark:border-amber-800 dark:bg-amber-950/50 dark:text-amber-300">
                                ⚠️ موجود بالخطأ في dbo.receipts
                              </span>
                            ) : (
                              <span className="inline-flex items-center rounded border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] font-semibold text-slate-600 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-300">
                                غير موجود في dbo.receipts
                              </span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {/* Section B: Unverified local receipts (ELK timeout/error) */}
            {step2ModalBranch.unverifiedLocalReceipts.length > 0 && (
              <div className="space-y-2.5">
                <h3 className="text-xs font-bold text-amber-800 dark:text-amber-300">
                  إيصالات محلية تعذر التحقق منها (ELK Timeout / Error) — {step2ModalBranch.unverifiedLocalReceipts.length} إيصال
                </h3>
                <div className="overflow-x-auto rounded-lg border border-amber-200 dark:border-amber-900/60">
                  <table className="w-full text-right text-xs">
                    <thead className="bg-amber-50/70 dark:bg-amber-950/30 text-amber-900 dark:text-amber-200 border-b border-amber-200 dark:border-amber-900/60">
                      <tr>
                        <th className="px-3 py-2.5">رقم الإيصال</th>
                        <th className="px-3 py-2.5">UUID</th>
                        <th className="px-3 py-2.5 text-left">الإجمالي</th>
                        <th className="px-3 py-2.5">استجابة ETA</th>
                        <th className="px-3 py-2.5">dbo.receipts</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-amber-100 dark:divide-amber-900/40">
                      {step2ModalBranch.unverifiedLocalReceipts.map((r) => (
                        <tr key={r.uuid || r.receiptNumber}>
                          <td className="px-3 py-2.5 font-mono font-semibold text-slate-900 dark:text-zinc-100">
                            {r.receiptNumber}
                          </td>
                          <td className="px-3 py-2.5">
                            <CopyableUuid value={r.uuid} />
                          </td>
                          <td className="px-3 py-2.5 text-left font-mono font-semibold text-slate-900 dark:text-zinc-100 tabular-nums">
                            {r.totalAmount !== null ? formatEgp(r.totalAmount) : '—'}
                          </td>
                          <td className="px-3 py-2.5 font-mono text-[11px] text-amber-800 dark:text-amber-300">
                            receipt: {r.receiptDetailsHttpStatus === -2 ? 'BUDGET_EXCEEDED' : r.receiptDetailsHttpStatus === -1 ? 'TIMEOUT' : r.receiptDetailsHttpStatus}
                            {r.submissionDetailsHttpStatus !== 0
                              ? ` / sub: ${r.submissionDetailsHttpStatus === -2 ? 'BUDGET_EXCEEDED' : r.submissionDetailsHttpStatus === -1 ? 'TIMEOUT' : r.submissionDetailsHttpStatus}`
                              : ''}
                          </td>
                          <td className="px-3 py-2.5 whitespace-nowrap">
                            <span className="inline-flex rounded border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] font-semibold text-slate-700 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-300">
                              {r.inLocalReceipts ? 'موجود محلياً' : 'غير موجود'}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {/* Section C: Previous local sync errors (dbo.receipts_err) */}
            {step2ModalBranch.localErrReceipts.length > 0 && (
              <div className="space-y-2.5">
                <h3 className="text-xs font-bold text-slate-700 dark:text-zinc-200">
                  أخطاء محلية سابقة (dbo.receipts_err — رفض لحظي) — {step2ModalBranch.localErrReceipts.length} إيصال
                </h3>
                <div className="overflow-x-auto rounded-lg border border-slate-200 dark:border-zinc-800">
                  <table className="w-full text-right text-xs">
                    <thead className="bg-slate-50 dark:bg-zinc-950/60 text-slate-500 dark:text-zinc-400 border-b border-slate-200 dark:border-zinc-800">
                      <tr>
                        <th className="px-3 py-2.5">رقم الإيصال</th>
                        <th className="px-3 py-2.5">UUID</th>
                        <th className="px-3 py-2.5">تاريخ الإصدار</th>
                        <th className="px-3 py-2.5 text-left">الإجمالي</th>
                        <th className="px-3 py-2.5 text-center">المحاولات</th>
                        <th className="px-3 py-2.5">سبب الخطأ المحلي</th>
                        <th className="px-3 py-2.5">الحالة الآن / dbo.receipts</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-zinc-800/80">
                      {step2ModalBranch.localErrReceipts.map((r) => (
                        <tr key={r.receiptNumber}>
                          <td className="px-3 py-2.5 font-mono font-semibold text-slate-900 dark:text-zinc-100 whitespace-nowrap">
                            {r.receiptNumber}
                          </td>
                          <td className="px-3 py-2.5">
                            <CopyableUuid value={r.uuid} />
                          </td>
                          <td className="px-3 py-2.5 font-mono text-slate-600 dark:text-zinc-300 whitespace-nowrap tabular-nums">
                            {formatDateTime(r.dateTimeIssued)}
                          </td>
                          <td className="px-3 py-2.5 text-left font-mono font-semibold text-slate-900 dark:text-zinc-100 tabular-nums whitespace-nowrap">
                            {r.totalAmount !== null ? formatEgp(r.totalAmount) : '—'}
                          </td>
                          <td className="px-3 py-2.5 text-center font-mono text-slate-600 dark:text-zinc-300 tabular-nums">
                            {r.attempts}
                          </td>
                          <td className="px-3 py-2.5 text-slate-700 dark:text-zinc-300 max-w-sm break-words">
                            {r.errorCodes.length > 0 && (
                              <span className="font-mono font-bold text-slate-900 dark:text-zinc-100">
                                [{r.errorCodes.join(', ')}]
                              </span>
                            )}{' '}
                            <span>{r.errorMessage || 'بدون تفاصيل نصية'}</span>
                          </td>
                          <td className="px-3 py-2.5 whitespace-nowrap">
                            <div className="flex flex-col gap-1 items-start">
                              <span
                                className={`inline-flex rounded border px-2 py-0.5 text-[10px] font-semibold ${r.statusOnEta === 'RESOLVED_ON_ETA_VALID'
                                  ? 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-400'
                                  : 'border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-300'
                                  }`}
                              >
                                {r.statusOnEta === 'RESOLVED_ON_ETA_VALID'
                                  ? 'تم قبوله لاحقاً (Valid)'
                                  : r.statusOnEta === 'ALSO_INVALID_ON_ETA_PORTAL'
                                    ? 'مرفوض أيضاً على البورتال'
                                    : 'غير مؤكد على ETA بعد'}
                              </span>
                              <span className="text-[10px] text-slate-500 dark:text-zinc-400">
                                {r.inLocalReceipts ? 'موجود في dbo.receipts' : 'غير موجود في dbo.receipts'}
                              </span>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>

          <div className="flex items-center justify-end border-t border-slate-200 dark:border-zinc-800 px-5 py-3 bg-slate-50/70 dark:bg-zinc-950/40">
            <button
              type="button"
              onClick={() => setStep2ModalBranch(null)}
              className="h-9 rounded-lg border border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-4 text-xs font-semibold text-slate-700 dark:text-zinc-200 hover:bg-slate-50 dark:hover:bg-zinc-800"
            >
              إغلاق
            </button>
          </div>
        </div>
      </div>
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

    {/* Check, Diagnose & Safe Retry Modal */}
    {retryModalBranch && (
      <div
        className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
        onClick={() => setRetryModalBranch(null)}
      >
        <div
          dir="rtl"
          className="w-full max-w-4xl max-h-[90vh] flex flex-col rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 overflow-hidden"
          onClick={(e) => e.stopPropagation()}
        >
          {/* Modal Header */}
          <div className="flex items-center justify-between border-b border-slate-200 dark:border-zinc-800 px-5 py-4">
            <div>
              <h2 className="text-sm font-bold text-slate-900 dark:text-zinc-100">
                فحص وتشخيص وإرسال الناقص — {retryModalBranch.branchName} (كود {retryModalBranch.branchCode})
              </h2>
              <p className="text-xs text-slate-500 dark:text-zinc-400">
                النطاق: من {branchFromDate} إلى {branchToDate}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setRetryModalBranch(null)}
              className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 dark:text-zinc-400 dark:hover:bg-zinc-800"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {/* Modal Body */}
          <div className="flex-1 overflow-y-auto p-5 space-y-4">
            {checkLoading && (
              <div className="py-12 text-center text-sm text-slate-500 dark:text-zinc-400">
                جاري فحص الإيصالات المفقودة مقابل ETA Live وسجل الأخطاء (receipts_err)...
              </div>
            )}

            {checkError && (
              <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-xs font-medium text-rose-800 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-300">
                {checkError}
              </div>
            )}

            {checkResult && (
              <>
                {/* Stage A Banner */}
                <div className="rounded-lg border border-slate-200 dark:border-zinc-800 bg-slate-50 dark:bg-zinc-950/60 p-3.5 space-y-2">
                  <div className="text-xs font-semibold text-slate-900 dark:text-zinc-100">
                    {checkResult.banner}
                  </div>
                  <div className="flex flex-wrap items-center gap-2 text-[11px]">
                    <span className="rounded border border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2 py-0.5 font-mono">
                      إجمالي النواقص: {checkResult.summary.totalMissing}
                    </span>
                    <span className="rounded border border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-300 px-2 py-0.5 font-mono">
                      موجود Valid على المنظومة (مستثنى): {checkResult.summary.excludedOnLiveCount}
                    </span>
                    <span className="rounded border border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-300 px-2 py-0.5 font-mono">
                      مرفوض مسبقاً: {checkResult.summary.rejectedCount}
                    </span>
                    <span className="rounded border border-sky-200 bg-sky-50 text-sky-800 dark:border-sky-900/60 dark:bg-sky-950/40 dark:text-sky-300 px-2 py-0.5 font-mono font-semibold">
                      جاهز للإرسال الآمن: {checkResult.summary.readyToSendCount}
                    </span>
                  </div>
                </div>

                {/* Stage B Table */}
                <div className="overflow-x-auto rounded-lg border border-slate-200 dark:border-zinc-800">
                  <table className="w-full text-right text-xs">
                    <thead className="bg-slate-50 dark:bg-zinc-950/60 text-slate-500 dark:text-zinc-400 border-b border-slate-200 dark:border-zinc-800">
                      <tr>
                        <th className="px-3 py-2.5">Doc_NO</th>
                        <th className="px-3 py-2.5">التاريخ والوقت</th>
                        <th className="px-3 py-2.5 text-left">الإجمالي</th>
                        <th className="px-3 py-2.5">التصنيف</th>
                        <th className="px-3 py-2.5">التشخيص الدقيق</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-zinc-800/80">
                      {checkResult.items.map((item) => {
                        const badgeClass =
                          item.status === 'EXISTS_ON_ETA_LIVE'
                            ? 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-300'
                            : item.status === 'MISSING_EVERYWHERE'
                              ? 'border-sky-200 bg-sky-50 text-sky-800 dark:border-sky-900/60 dark:bg-sky-950/40 dark:text-sky-300'
                              : 'border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-300';

                        const statusLabel =
                          item.status === 'EXISTS_ON_ETA_LIVE'
                            ? 'موجود Valid (مستثنى)'
                            : item.status === 'REJECTED_CF317'
                              ? 'مرفوض (CF317)'
                              : item.status === 'REJECTED_OTHER'
                                ? `مرفوض (${item.errorCode || 'ETA'})`
                                : 'جاهز للإرسال الآمن';

                        return (
                          <tr key={`${item.docDate}-${item.docNo}`}>
                            <td className="px-3 py-2.5 font-mono font-semibold text-slate-900 dark:text-zinc-100 tabular-nums">
                              {item.docNo}
                            </td>
                            <td className="px-3 py-2.5 font-mono text-slate-600 dark:text-zinc-300 whitespace-nowrap tabular-nums">
                              {item.dateStr}
                            </td>
                            <td className="px-3 py-2.5 text-left font-mono font-semibold text-slate-900 dark:text-zinc-100 tabular-nums">
                              {formatEgp(item.totalAmount)}
                            </td>
                            <td className="px-3 py-2.5 whitespace-nowrap">
                              <span className={`inline-flex rounded border px-2 py-0.5 text-[11px] font-semibold ${badgeClass}`}>
                                {statusLabel}
                              </span>
                            </td>
                            <td className="px-3 py-2.5 text-slate-700 dark:text-zinc-300 max-w-md break-words">
                              <div>{item.diagnosis}</div>
                              {item.matchedLive && (
                                <div className="mt-0.5 font-mono text-[10px] text-emerald-700 dark:text-emerald-400">
                                  ETA: {item.matchedLive.receiptNumber} ({formatEgp(item.matchedLive.totalAmount)})
                                </div>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                {/* Stage C Send Results */}
                {sendError && (
                  <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-xs font-medium text-rose-800 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-300">
                    {sendError}
                  </div>
                )}

                {sendResult && (
                  <div className="rounded-lg border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/60 dark:bg-emerald-950/20 p-3.5 space-y-2">
                    <div className="text-xs font-bold text-slate-900 dark:text-zinc-100">
                      {sendResult.dryRun
                        ? `نتيجة المعاينة التجريبية (Dry-Run): ${sendResult.acceptedCount} جاهز من أصل ${sendResult.totalTargeted}`
                        : `نتيجة الإرسال الفعلي: مقبول ${sendResult.acceptedCount} | مرفوض ${sendResult.rejectedCount}`}
                    </div>
                    <div className="space-y-1 max-h-40 overflow-y-auto">
                      {sendResult.results.map((r) => (
                        <div
                          key={`${r.docDate}-${r.docNo}`}
                          className="flex flex-wrap items-center justify-between gap-2 rounded border border-slate-200/80 dark:border-zinc-800 bg-white dark:bg-zinc-900 px-3 py-1.5 text-xs"
                        >
                          <span className="font-mono font-semibold">
                            Doc #{r.docNo} ({r.receiptNumber || '—'})
                          </span>
                          <span
                            className={
                              r.status === 'accepted' || r.status === 'dry_run_ready'
                                ? 'font-semibold text-emerald-700 dark:text-emerald-400'
                                : 'font-semibold text-rose-700 dark:text-rose-400'
                            }
                          >
                            {r.message || r.reason || r.status}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </>
            )}
          </div>

          {/* Modal Footer (Stage C Controls) */}
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 dark:border-zinc-800 px-5 py-3.5 bg-slate-50/70 dark:bg-zinc-950/40">
            <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium text-slate-700 dark:text-zinc-300">
              <input
                type="checkbox"
                checked={dryRunMode}
                onChange={(e) => setDryRunMode(e.target.checked)}
                className="h-3.5 w-3.5 rounded border-slate-300 text-slate-900 focus:ring-0"
              />
              <span>وضع المعاينة التجريبية (Dry-Run — بدون إرسال فعلي)</span>
            </label>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setRetryModalBranch(null)}
                className="h-9 rounded-lg border border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-3.5 text-xs font-semibold text-slate-700 dark:text-zinc-200 hover:bg-slate-50 dark:hover:bg-zinc-800"
              >
                إغلاق
              </button>
              <button
                type="button"
                disabled={
                  checkLoading ||
                  sendLoading ||
                  !checkResult ||
                  checkResult.summary.readyToSendCount === 0
                }
                onClick={() => void handleSafeRetrySend()}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-slate-900 px-4 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-45 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200 transition-colors"
              >
                <Send className="h-3.5 w-3.5" />
                <span>
                  {sendLoading
                    ? 'جاري التنفيذ...'
                    : dryRunMode
                      ? `معاينة إرسال الجاهز فقط (${checkResult?.summary.readyToSendCount ?? 0})`
                      : `إرسال الجاهز فقط (${checkResult?.summary.readyToSendCount ?? 0})`}
                </span>
              </button>
            </div>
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
