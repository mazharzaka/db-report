'use client';

import React, { useState, useEffect, useRef, useMemo } from 'react';
import {
  Calendar as CalendarIcon,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  CalendarDays,
  AlertCircle,
  X,
  ArrowLeft,
} from 'lucide-react';
import { getSectorTheme } from '@/lib/sectorTheme';

interface DateRangeProps {
  startDate: string; // YYYY-MM-DD
  endDate: string;   // YYYY-MM-DD
  onChange: (start: string, end: string) => void;
  label?: string;
  minYear?: number;
  maxYear?: number;
  disabled?: boolean;
  showQuickPresets?: boolean;
  sectorType?: number;
}

const MONTH_NAMES_AR = [
  'يناير (01)',
  'فبراير (02)',
  'مارس (03)',
  'أبريل (04)',
  'مايو (05)',
  'يونيو (06)',
  'يوليو (07)',
  'أغسطس (08)',
  'سبتمبر (09)',
  'أكتوبر (10)',
  'نوفمبر (11)',
  'ديسمبر (12)',
];

const WEEKDAY_NAMES_AR = ['سبت', 'أحد', 'إثن', 'ثلا', 'أرب', 'خمي', 'جمع'];

const ymd = (d: Date): string => {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
};

const isValidCalendarDate = (
  s: string,
  minYear: number,
  maxYear: number
): { valid: boolean; reason?: string } => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    return { valid: false, reason: 'صيغة التاريخ يجب أن تكون YYYY-MM-DD' };
  }
  const [y, m, d] = s.split('-').map(Number);
  if (y < minYear || y > maxYear) {
    return { valid: false, reason: `السنة يجب أن تكون بين ${minYear} و ${maxYear}` };
  }
  if (m < 1 || m > 12) {
    return { valid: false, reason: 'رقم الشهر غير صحيح' };
  }
  const dt = new Date(y, m - 1, d);
  if (dt.getFullYear() !== y || dt.getMonth() !== m - 1 || dt.getDate() !== d) {
    return { valid: false, reason: 'اليوم غير موجود في هذا الشهر' };
  }
  return { valid: true };
};

const parseDate = (s: string): Date => {
  if (!s || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return new Date();
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  return Number.isNaN(dt.getTime()) ? new Date() : dt;
};

const addDaysToYmd = (dateStr: string, deltaDays: number): string => {
  const dt = parseDate(dateStr);
  dt.setDate(dt.getDate() + deltaDays);
  return ymd(dt);
};

export function FinancialDatePicker({
  startDate,
  endDate,
  onChange,
  label,
  minYear = 2020,
  maxYear = 2035,
  disabled = false,
  showQuickPresets = false,
  sectorType = 4,
}: DateRangeProps) {
  // Active calendar popover: 'start' | 'end' | null
  const [activePicker, setActivePicker] = useState<'start' | 'end' | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const startInputRef = useRef<HTMLInputElement>(null);
  const endInputRef = useRef<HTMLInputElement>(null);

  // Sector visual theme
  const theme = useMemo(() => getSectorTheme(sectorType), [sectorType]);

  // Internal Draft State for direct typing & popover selection
  const [draftStart, setDraftStart] = useState<string>(startDate);
  const [draftEnd, setDraftEnd] = useState<string>(endDate);

  // Validation Error Message
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // Month & Year state for the currently active calendar
  const [viewYear, setViewYear] = useState<number>(() => {
    return parseDate(startDate || ymd(new Date())).getFullYear();
  });
  const [viewMonth, setViewMonth] = useState<number>(() => {
    return parseDate(startDate || ymd(new Date())).getMonth();
  });

  // Sync internal drafts whenever parent props change (when not actively editing)
  useEffect(() => {
    const activeEl = typeof document !== 'undefined' ? document.activeElement : null;
    const isTypingInInputs =
      activeEl === startInputRef.current || activeEl === endInputRef.current;

    if (!activePicker && !isTypingInInputs) {
      setDraftStart(startDate);
      setDraftEnd(endDate);
      setErrorMessage(null);
    }
  }, [startDate, endDate, activePicker]);

  // Update month & year view whenever the active picker opens or switches
  const updateCalendarView = (dateStr: string) => {
    const check = isValidCalendarDate(dateStr, minYear, maxYear);
    const d = check.valid ? parseDate(dateStr) : new Date();
    setViewYear(d.getFullYear());
    setViewMonth(d.getMonth());
  };

  const openPicker = (type: 'start' | 'end') => {
    if (disabled && !activePicker) return;
    setActivePicker(type);
    setErrorMessage(null);
    updateCalendarView(type === 'start' ? draftStart : draftEnd);
  };

  // Click outside or Escape listener
  useEffect(() => {
    if (!activePicker) return;
    const handleOutsideClick = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        const sOk = isValidCalendarDate(draftStart, minYear, maxYear).valid;
        const eOk = isValidCalendarDate(draftEnd, minYear, maxYear).valid;
        if (sOk && eOk && draftStart <= draftEnd) {
          if (draftStart !== startDate || draftEnd !== endDate) {
            onChange(draftStart, draftEnd);
          }
        } else {
          setDraftStart(startDate);
          setDraftEnd(endDate);
        }
        setActivePicker(null);
        setErrorMessage(null);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setActivePicker(null);
        setErrorMessage(null);
      }
    };
    document.addEventListener('mousedown', handleOutsideClick);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleOutsideClick);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [activePicker, draftStart, draftEnd, startDate, endDate, minYear, maxYear, onChange]);

  // Safe Year Increment / Decrement
  const decrementYear = (e: React.MouseEvent) => {
    e.stopPropagation();
    setViewYear((prev) => Math.max(minYear, prev - 1));
  };

  const incrementYear = (e: React.MouseEvent) => {
    e.stopPropagation();
    setViewYear((prev) => Math.min(maxYear, prev + 1));
  };

  const prevMonth = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (viewMonth === 0) {
      setViewMonth(11);
      setViewYear((prev) => Math.max(minYear, prev - 1));
    } else {
      setViewMonth((prev) => prev - 1);
    }
  };

  const nextMonth = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (viewMonth === 11) {
      setViewMonth(0);
      setViewYear((prev) => Math.min(maxYear, prev + 1));
    } else {
      setViewMonth((prev) => prev + 1);
    }
  };

  // Generate calendar days for view
  const calendarDays = useMemo(() => {
    const firstDayOfMonth = new Date(viewYear, viewMonth, 1);
    const lastDayOfMonth = new Date(viewYear, viewMonth + 1, 0);
    const totalDays = lastDayOfMonth.getDate();

    // Arabic week starts Saturday (index 6 in standard JS)
    const startDayIndex = (firstDayOfMonth.getDay() + 1) % 7;
    const days: { dateStr: string; dayNum: number; isCurrentMonth: boolean }[] = [];

    // Prev month padding
    const prevMonthLastDate = new Date(viewYear, viewMonth, 0).getDate();
    for (let i = startDayIndex - 1; i >= 0; i--) {
      const d = prevMonthLastDate - i;
      const prevM = viewMonth === 0 ? 11 : viewMonth - 1;
      const prevY = viewMonth === 0 ? viewYear - 1 : viewYear;
      days.push({
        dateStr: ymd(new Date(prevY, prevM, d)),
        dayNum: d,
        isCurrentMonth: false,
      });
    }

    // Current month days
    for (let d = 1; d <= totalDays; d++) {
      days.push({
        dateStr: ymd(new Date(viewYear, viewMonth, d)),
        dayNum: d,
        isCurrentMonth: true,
      });
    }

    // Next month padding to complete grid
    const remaining = (7 - (days.length % 7)) % 7;
    for (let d = 1; d <= remaining; d++) {
      const nextM = viewMonth === 11 ? 0 : viewMonth + 1;
      const nextY = viewMonth === 11 ? viewYear + 1 : viewYear;
      days.push({
        dateStr: ymd(new Date(nextY, nextM, d)),
        dayNum: d,
        isCurrentMonth: false,
      });
    }

    return days;
  }, [viewYear, viewMonth]);

  // Direct Single-Click Day Selection: immediately commits the chosen boundary and closes
  const handleSelectDay = (dateStr: string) => {
    setErrorMessage(null);

    if (activePicker === 'start') {
      const nextEnd = dateStr > draftEnd ? dateStr : draftEnd;
      setDraftStart(dateStr);
      setDraftEnd(nextEnd);
      setActivePicker(null);
      if (dateStr !== startDate || nextEnd !== endDate) {
        onChange(dateStr, nextEnd);
      }
    } else if (activePicker === 'end') {
      if (dateStr < draftStart) {
        setErrorMessage('تاريخ النهاية لا يمكن أن يسبق تاريخ البداية');
        return;
      }
      setDraftEnd(dateStr);
      setActivePicker(null);
      if (draftStart !== startDate || dateStr !== endDate) {
        onChange(draftStart, dateStr);
      }
    }
  };

  // Direct Manual Typing in Start / End Inputs
  const handleDirectInputChange = (field: 'start' | 'end', raw: string) => {
    const cleaned = raw.replace(/[^\d-]/g, '').slice(0, 10);
    if (field === 'start') {
      setDraftStart(cleaned);
    } else {
      setDraftEnd(cleaned);
    }

    if (cleaned.length < 10) {
      setErrorMessage(null);
      return;
    }

    const check = isValidCalendarDate(cleaned, minYear, maxYear);
    if (!check.valid) {
      setErrorMessage(check.reason || 'تاريخ غير صحيح');
      return;
    }

    if (field === 'end' && cleaned < draftStart) {
      setErrorMessage('تاريخ النهاية لا يمكن أن يسبق تاريخ البداية');
      return;
    }

    setErrorMessage(null);
    if (activePicker === field) {
      updateCalendarView(cleaned);
    }
  };

  // Commit manual input on Enter or Blur
  const commitDirectInput = (field: 'start' | 'end', closePopover = false) => {
    const val = (field === 'start' ? draftStart : draftEnd).trim();
    const check = isValidCalendarDate(val, minYear, maxYear);

    if (!check.valid) {
      setErrorMessage(check.reason || 'صيغة التاريخ غير صحيحة (YYYY-MM-DD)');
      if (field === 'start') setDraftStart(startDate);
      else setDraftEnd(endDate);
      return false;
    }

    if (field === 'start') {
      const baseEnd = isValidCalendarDate(draftEnd, minYear, maxYear).valid ? draftEnd : endDate;
      const nextEnd = val > baseEnd ? val : baseEnd;
      setDraftStart(val);
      setDraftEnd(nextEnd);
      setErrorMessage(null);
      if (closePopover) setActivePicker(null);
      if (val !== startDate || nextEnd !== endDate) {
        onChange(val, nextEnd);
      }
      return true;
    } else {
      const baseStart = isValidCalendarDate(draftStart, minYear, maxYear).valid ? draftStart : startDate;
      if (val < baseStart) {
        setErrorMessage('تاريخ النهاية لا يمكن أن يسبق تاريخ البداية');
        setDraftEnd(endDate);
        return false;
      }
      setDraftEnd(val);
      setErrorMessage(null);
      if (closePopover) setActivePicker(null);
      if (baseStart !== startDate || val !== endDate) {
        onChange(baseStart, val);
      }
      return true;
    }
  };

  const handleDirectInputKeyDown = (
    field: 'start' | 'end',
    e: React.KeyboardEvent<HTMLInputElement>
  ) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      commitDirectInput(field, true);
    } else if (e.key === 'ArrowDown' && !activePicker) {
      e.preventDefault();
      openPicker(field);
    }
  };

  const handleDirectInputBlur = (
    field: 'start' | 'end',
    e: React.FocusEvent<HTMLInputElement>
  ) => {
    // Do not revert/commit if focus moved to another element inside this picker (e.g., calendar button or day)
    if (e.relatedTarget && containerRef.current?.contains(e.relatedTarget as Node)) {
      return;
    }
    commitDirectInput(field, false);
  };

  // Keyboard arrow navigation inside the calendar days grid (RTL: Left = +1 day, Right = -1 day)
  const handleGridDayKeyDown = (
    dateStr: string,
    e: React.KeyboardEvent<HTMLButtonElement>
  ) => {
    let delta = 0;
    if (e.key === 'ArrowLeft') delta = 1;
    else if (e.key === 'ArrowRight') delta = -1;
    else if (e.key === 'ArrowDown') delta = 7;
    else if (e.key === 'ArrowUp') delta = -7;
    else return;

    e.preventDefault();
    const nextDateStr = addDaysToYmd(dateStr, delta);
    if (activePicker === 'end' && nextDateStr < draftStart) return;

    const nextDate = parseDate(nextDateStr);
    if (nextDate.getFullYear() < minYear || nextDate.getFullYear() > maxYear) return;

    if (nextDate.getFullYear() !== viewYear || nextDate.getMonth() !== viewMonth) {
      setViewYear(nextDate.getFullYear());
      setViewMonth(nextDate.getMonth());
    }

    requestAnimationFrame(() => {
      const btn = gridRef.current?.querySelector<HTMLButtonElement>(
        `button[data-date="${nextDateStr}"]`
      );
      btn?.focus();
    });
  };

  // Compact Quick Shortcuts inside Popover for the active boundary
  const applyBoundaryShortcut = (shortcut: 'today' | 'month_start' | 'month_end') => {
    let target = '';
    if (shortcut === 'today') {
      target = ymd(new Date());
    } else if (shortcut === 'month_start') {
      target = ymd(new Date(viewYear, viewMonth, 1));
    } else {
      target = ymd(new Date(viewYear, viewMonth + 1, 0));
    }
    handleSelectDay(target);
  };

  // Quick Preset Handlers (Instant Complete Range)
  const applyPreset = (preset: 'yesterday' | 'today' | 'this_month' | 'last_month' | 'this_quarter' | 'this_year') => {
    const now = new Date();
    let s = '';
    let e = '';

    if (preset === 'yesterday') {
      const y = new Date();
      y.setDate(y.getDate() - 1);
      s = ymd(y);
      e = ymd(y);
    } else if (preset === 'today') {
      s = ymd(now);
      e = ymd(now);
    } else if (preset === 'this_month') {
      const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
      s = ymd(startOfMonth);
      e = ymd(now);
    } else if (preset === 'this_quarter') {
      const currentQuarter = Math.floor(now.getMonth() / 3);
      const startOfQuarter = new Date(now.getFullYear(), currentQuarter * 3, 1);
      s = ymd(startOfQuarter);
      e = ymd(now);
    } else if (preset === 'this_year') {
      const startOfYear = new Date(now.getFullYear(), 0, 1);
      s = ymd(startOfYear);
      e = ymd(now);
    } else if (preset === 'last_month') {
      const startOfLastMonth = new Date(now.getFullYear(), now.getMonth() - 1, 1);
      const endOfLastMonth = new Date(now.getFullYear(), now.getMonth(), 0);
      s = ymd(startOfLastMonth);
      e = ymd(endOfLastMonth);
    }

    setDraftStart(s);
    setDraftEnd(e);
    setActivePicker(null);
    setErrorMessage(null);
    onChange(s, e);
  };

  const yearOptions = useMemo(() => {
    const list: number[] = [];
    for (let y = minYear; y <= maxYear; y++) list.push(y);
    return list;
  }, [minYear, maxYear]);

  // Loading State Protection: Only disable trigger buttons when no picker is actively open
  const isTriggerDisabled = disabled && activePicker === null;

  return (
    <div ref={containerRef} className="relative flex flex-wrap items-center gap-2">
      {/* Optional Label */}
      {label && (
        <span className="text-xs font-bold text-slate-600 dark:text-zinc-400 select-none">
          {label}:
        </span>
      )}

      {/* 1st: Quick Selectors (الفلاتر السريعة) */}
      {showQuickPresets && (
        <div className="flex items-center gap-1">
          <button
            type="button"
            disabled={isTriggerDisabled}
            onClick={() => applyPreset('yesterday')}
            className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-semibold text-slate-700 transition hover:border-orange-400 hover:bg-orange-50 hover:text-orange-700 dark:border-white/5 dark:bg-[#09090b] dark:text-zinc-300 dark:hover:border-orange-500/40 dark:hover:bg-orange-500/10 dark:hover:text-orange-300 disabled:opacity-50"
          >
            الأمس
          </button>
          <button
            type="button"
            disabled={isTriggerDisabled}
            onClick={() => applyPreset('today')}
            className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-semibold text-slate-700 transition hover:border-orange-400 hover:bg-orange-50 hover:text-orange-700 dark:border-white/5 dark:bg-[#09090b] dark:text-zinc-300 dark:hover:border-orange-500/40 dark:hover:bg-orange-500/10 dark:hover:text-orange-300 disabled:opacity-50"
          >
            اليوم
          </button>
          <button
            type="button"
            disabled={isTriggerDisabled}
            onClick={() => applyPreset('this_month')}
            className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-semibold text-slate-700 transition hover:border-orange-400 hover:bg-orange-50 hover:text-orange-700 dark:border-white/5 dark:bg-[#09090b] dark:text-zinc-300 dark:hover:border-orange-500/40 dark:hover:bg-orange-500/10 dark:hover:text-orange-300 disabled:opacity-50"
          >
            الشهر الحالي
          </button>
          <button
            type="button"
            disabled={isTriggerDisabled}
            onClick={() => applyPreset('this_quarter')}
            className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-semibold text-slate-700 transition hover:border-orange-400 hover:bg-orange-50 hover:text-orange-700 dark:border-white/5 dark:bg-[#09090b] dark:text-zinc-300 dark:hover:border-orange-500/40 dark:hover:bg-orange-500/10 dark:hover:text-orange-300 disabled:opacity-50"
          >
            الربع الحالي
          </button>
          <button
            type="button"
            disabled={isTriggerDisabled}
            onClick={() => applyPreset('this_year')}
            className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-semibold text-slate-700 transition hover:border-orange-400 hover:bg-orange-50 hover:text-orange-700 dark:border-white/5 dark:bg-[#09090b] dark:text-zinc-300 dark:hover:border-orange-500/40 dark:hover:bg-orange-500/10 dark:hover:text-orange-300 disabled:opacity-50"
          >
            السنة الحالية
          </button>
        </div>
      )}

      {/* Date Range Inputs: Direct manual typing + calendar trigger, high-contrast */}
      <div className="flex flex-col gap-1">
        <div className="flex items-center gap-2.5">
          {/* Input 1: Start Date (من تاريخ) */}
          <div
            className={`flex items-center gap-2 rounded-lg border-2 px-3 py-1.5 font-mono transition shadow-sm ${activePicker === 'start'
                ? theme.calendarActiveTrigger
                : 'border-slate-300 bg-white text-slate-900 focus-within:border-slate-500 hover:border-slate-400 dark:border-zinc-600 dark:bg-zinc-900 dark:text-zinc-100 dark:hover:border-zinc-500'
              } ${isTriggerDisabled ? 'opacity-50 cursor-not-allowed' : ''}`}
          >
            <button
              type="button"
              disabled={isTriggerDisabled}
              onClick={() => (activePicker === 'start' ? setActivePicker(null) : openPicker('start'))}
              title="فتح تقويم تاريخ البداية"
              aria-label="فتح تقويم تاريخ البداية"
              className="rounded p-0.5 transition hover:bg-slate-100 dark:hover:bg-zinc-800 disabled:cursor-not-allowed"
            >
              <CalendarIcon className={`h-4 w-4 ${theme.calendarAccentText} shrink-0`} />
            </button>
            <span className="font-sans text-sm font-bold text-slate-700 dark:text-zinc-300 select-none">من :</span>
            <input
              ref={startInputRef}
              type="text"
              inputMode="numeric"
              dir="ltr"
              maxLength={10}
              disabled={isTriggerDisabled}
              value={draftStart}
              onChange={(e) => handleDirectInputChange('start', e.target.value)}
              onKeyDown={(e) => handleDirectInputKeyDown('start', e)}
              onBlur={(e) => handleDirectInputBlur('start', e)}
              placeholder="YYYY-MM-DD"
              aria-label="تاريخ البداية"
              className="w-[6.5rem] bg-transparent tabular-nums tracking-tight font-extrabold text-sm sm:text-base text-slate-900 dark:text-white outline-none placeholder:text-slate-400 dark:placeholder:text-zinc-600 disabled:cursor-not-allowed"
            />
          </div>

          {/* Arrow Separator Icon (Highly visible, distinct arrow in RTL layout) */}
          <ArrowLeft className="w-5 h-5 text-slate-500 dark:text-zinc-400 select-none shrink-0" strokeWidth={2.5} />

          {/* Input 2: End Date (إلى تاريخ) */}
          <div
            className={`flex items-center gap-2 rounded-lg border-2 px-3 py-1.5 font-mono transition shadow-sm ${activePicker === 'end'
                ? theme.calendarActiveTrigger
                : 'border-slate-300 bg-white text-slate-900 focus-within:border-slate-500 hover:border-slate-400 dark:border-zinc-600 dark:bg-zinc-900 dark:text-zinc-100 dark:hover:border-zinc-500'
              } ${isTriggerDisabled ? 'opacity-50 cursor-not-allowed' : ''}`}
          >
            <button
              type="button"
              disabled={isTriggerDisabled}
              onClick={() => (activePicker === 'end' ? setActivePicker(null) : openPicker('end'))}
              title="فتح تقويم تاريخ النهاية"
              aria-label="فتح تقويم تاريخ النهاية"
              className="rounded p-0.5 transition hover:bg-slate-100 dark:hover:bg-zinc-800 disabled:cursor-not-allowed"
            >
              <CalendarIcon className={`h-4 w-4 ${theme.calendarAccentText} shrink-0`} />
            </button>
            <span className="font-sans text-sm font-bold text-slate-700 dark:text-zinc-300 select-none">إلى :</span>
            <input
              ref={endInputRef}
              type="text"
              inputMode="numeric"
              dir="ltr"
              maxLength={10}
              disabled={isTriggerDisabled}
              value={draftEnd}
              onChange={(e) => handleDirectInputChange('end', e.target.value)}
              onKeyDown={(e) => handleDirectInputKeyDown('end', e)}
              onBlur={(e) => handleDirectInputBlur('end', e)}
              placeholder="YYYY-MM-DD"
              aria-label="تاريخ النهاية"
              className="w-[6.5rem] bg-transparent tabular-nums tracking-tight font-extrabold text-sm sm:text-base text-slate-900 dark:text-white outline-none placeholder:text-slate-400 dark:placeholder:text-zinc-600 disabled:cursor-not-allowed"
            />
          </div>
        </div>

        {/* Inline Validation Feedback when typing directly with popover closed */}
        {!activePicker && errorMessage && (
          <div
            role="alert"
            className="flex items-center gap-1.5 text-[11px] font-bold text-red-600 dark:text-red-400"
          >
            <AlertCircle className="h-3.5 w-3.5 shrink-0" />
            <span>{errorMessage}</span>
          </div>
        )}
      </div>

      {/* Popover Calendar */}
      {activePicker && (
        <div
          className="absolute top-full z-50 mt-2 w-[320px] rounded-2xl border border-slate-200 bg-white p-3.5 shadow-xl dark:border-white/10 dark:bg-[#18181b]"
          style={{ animation: 'fadeIn 0.15s ease-out', right: 0 }}
        >
          {/* Header Indicating EXACT Active Boundary & Step Hint */}
          <div className="mb-2.5 flex items-center justify-between border-b border-slate-100 pb-2 dark:border-white/5">
            <div className="flex items-center gap-1.5">
              <span className={`flex h-5 w-5 items-center justify-center rounded-full ${theme.calendarIconBg}`}>
                <CalendarDays className="h-3 w-3" />
              </span>
              <span className="text-xs font-bold text-slate-900 dark:text-white">
                {activePicker === 'start' ? (
                  <span>
                    تحديد تاريخ البداية <span className={`${theme.calendarAccentText} font-extrabold`}>(من)</span>
                  </span>
                ) : (
                  <span>
                    تحديد تاريخ النهاية <span className={`${theme.calendarAccentText} font-extrabold`}>(إلى)</span>
                  </span>
                )}
              </span>
            </div>
            <button
              type="button"
              onClick={() => {
                setActivePicker(null);
                setErrorMessage(null);
              }}
              className="text-[11px] font-semibold text-slate-400 hover:text-slate-600 dark:hover:text-zinc-300"
            >
              إغلاق
            </button>
          </div>

          {/* Validation Alert (Inline Toast) */}
          {errorMessage && (
            <div
              role="alert"
              className="mb-2.5 flex items-center justify-between gap-2 rounded-xl border border-red-200 bg-red-50 p-2 text-xs font-bold text-red-700 dark:border-red-900/40 dark:bg-red-950/40 dark:text-red-300"
            >
              <div className="flex items-center gap-1.5">
                <AlertCircle className="h-4 w-4 shrink-0 text-red-600 dark:text-red-400" />
                <span>{errorMessage}</span>
              </div>
              <button
                type="button"
                onClick={() => setErrorMessage(null)}
                aria-label="إغلاق التنبيه"
                className="rounded p-0.5 hover:bg-red-100 dark:hover:bg-red-900/50"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {/* Month & Year Steppers */}
          <div className="mb-3 flex items-center justify-between gap-1">
            <div className="flex items-center gap-0.5">
              <button
                type="button"
                onClick={decrementYear}
                title="السنة السابقة"
                className={`flex h-6 w-6 items-center justify-center rounded-lg border border-slate-200 bg-slate-50 text-slate-700 transition hover:bg-slate-200 ${theme.solidHover ? 'hover:opacity-90' : ''} dark:border-white/5 dark:bg-[#09090b] dark:text-zinc-300`}
              >
                <ChevronsRight className="h-3 w-3" />
              </button>
              <button
                type="button"
                onClick={prevMonth}
                title="الشهر السابق"
                className="flex h-6 w-6 items-center justify-center rounded-lg border border-slate-200 bg-slate-50 text-slate-700 transition hover:bg-slate-200 dark:border-white/5 dark:bg-[#09090b] dark:text-zinc-300"
              >
                <ChevronRight className="h-3 w-3" />
              </button>
            </div>

            <div className="flex items-center gap-1">
              <select
                value={viewMonth}
                onChange={(e) => setViewMonth(Number(e.target.value))}
                className={`rounded-lg border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-xs font-bold text-slate-800 outline-none ${theme.calendarFocusRing} dark:border-white/10 dark:bg-[#09090b] dark:text-zinc-200`}
              >
                {MONTH_NAMES_AR.map((m, idx) => (
                  <option key={idx} value={idx}>
                    {m}
                  </option>
                ))}
              </select>

              <select
                value={viewYear}
                onChange={(e) => setViewYear(Number(e.target.value))}
                className={`rounded-lg border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-xs font-mono font-bold text-slate-800 outline-none ${theme.calendarFocusRing} dark:border-white/10 dark:bg-[#09090b] dark:text-zinc-200`}
              >
                {yearOptions.map((y) => (
                  <option key={y} value={y}>
                    {y}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex items-center gap-0.5">
              <button
                type="button"
                onClick={nextMonth}
                title="الشهر القادم"
                className="flex h-6 w-6 items-center justify-center rounded-lg border border-slate-200 bg-slate-50 text-slate-700 transition hover:bg-slate-200 dark:border-white/5 dark:bg-[#09090b] dark:text-zinc-300"
              >
                <ChevronLeft className="h-3 w-3" />
              </button>
              <button
                type="button"
                onClick={incrementYear}
                title="السنة القادمة"
                className="flex h-6 w-6 items-center justify-center rounded-lg border border-slate-200 bg-slate-50 text-slate-700 transition hover:bg-slate-200 dark:border-white/5 dark:bg-[#09090b] dark:text-zinc-300"
              >
                <ChevronsLeft className="h-3 w-3" />
              </button>
            </div>
          </div>

          {/* Weekday Labels Header */}
          <div className="grid grid-cols-7 gap-1 text-center mb-1">
            {WEEKDAY_NAMES_AR.map((name, i) => (
              <span key={i} className="text-[10px] font-bold text-slate-400 dark:text-zinc-500 py-0.5">
                {name}
              </span>
            ))}
          </div>

          {/* Days Grid */}
          <div ref={gridRef} className="grid grid-cols-7 gap-1 text-center">
            {calendarDays.map((cell, idx) => {
              const isSelected =
                activePicker === 'start'
                  ? cell.dateStr === draftStart
                  : cell.dateStr === draftEnd;

              // Proactive Safeguard: In 'end' picker, disable dates strictly before draftStart
              const isImpossibleDate = activePicker === 'end' && cell.dateStr < draftStart;

              // Highlight range between draftStart and draftEnd for visual context
              const inDraftRange =
                cell.dateStr >= draftStart && cell.dateStr <= draftEnd;

              const isTodayCell = cell.dateStr === ymd(new Date());

              let cellStyle = 'text-slate-700 hover:bg-slate-100 dark:text-zinc-300 dark:hover:bg-white/5';

              if (!cell.isCurrentMonth) {
                cellStyle = 'text-slate-300 dark:text-zinc-600 hover:bg-slate-50 dark:hover:bg-white/5';
              }

              if (inDraftRange && !isSelected) {
                cellStyle = theme.calendarRangeBg;
              }

              if (isImpossibleDate) {
                cellStyle =
                  'text-slate-300 dark:text-zinc-700 opacity-25 cursor-not-allowed pointer-events-none line-through';
              }

              if (isSelected) {
                cellStyle = theme.calendarSelectedDay;
              }

              return (
                <button
                  key={idx}
                  type="button"
                  data-date={cell.dateStr}
                  disabled={isImpossibleDate}
                  onClick={() => handleSelectDay(cell.dateStr)}
                  onKeyDown={(e) => handleGridDayKeyDown(cell.dateStr, e)}
                  className={`h-7 w-full rounded-lg text-xs font-mono transition flex items-center justify-center relative focus:outline-none focus:ring-2 focus:ring-slate-400 dark:focus:ring-zinc-500 ${cellStyle}`}
                >
                  {cell.dayNum}
                  {isTodayCell && !isSelected && (
                    <span className={`absolute bottom-0.5 h-1 w-1 rounded-full ${theme.calendarTodayRing}`} />
                  )}
                </button>
              );
            })}
          </div>

          {/* Simple Quick Shortcuts for the active boundary */}
          <div className="mt-2.5 flex items-center justify-between gap-1.5 border-t border-slate-100 pt-2 dark:border-white/5">
            <button
              type="button"
              onClick={() => applyBoundaryShortcut('today')}
              className="flex-1 rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 text-[11px] font-bold text-slate-700 transition hover:bg-slate-100 dark:border-white/10 dark:bg-[#09090b] dark:text-zinc-300 dark:hover:bg-white/5"
            >
              اليوم
            </button>
            <button
              type="button"
              onClick={() => applyBoundaryShortcut('month_start')}
              className="flex-1 rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 text-[11px] font-bold text-slate-700 transition hover:bg-slate-100 dark:border-white/10 dark:bg-[#09090b] dark:text-zinc-300 dark:hover:bg-white/5"
            >
              أول الشهر
            </button>
            <button
              type="button"
              onClick={() => applyBoundaryShortcut('month_end')}
              className="flex-1 rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 text-[11px] font-bold text-slate-700 transition hover:bg-slate-100 dark:border-white/10 dark:bg-[#09090b] dark:text-zinc-300 dark:hover:bg-white/5"
            >
              آخر الشهر
            </button>
          </div>

          {/* Current Selection Footnote */}
          <div className="mt-1.5 text-[11px] text-slate-500 dark:text-zinc-400 flex items-center justify-between font-mono" dir="ltr">
            <span className="font-sans">النطاق المحدد:</span>
            <span className="font-bold text-slate-800 dark:text-zinc-200">
              {draftStart} → {draftEnd}
            </span>
          </div>
        </div>
      )}
    </div>
  );
}
