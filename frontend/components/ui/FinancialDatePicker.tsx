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

interface SegmentedDateInputProps {
  value: string;
  disabled?: boolean;
  minYear: number;
  maxYear: number;
  labelPrefix: string;
  containerRef?: React.RefObject<HTMLDivElement>;
  externalDayRef?: React.RefObject<HTMLInputElement>;
  externalYearRef?: React.RefObject<HTMLInputElement>;
  onDraftChange: (nextYmd: string) => void;
  onCommit: (nextYmd: string, closePopover: boolean, triggerFetch: boolean) => boolean;
  onOpenCalendar: () => void;
  onTabForwardFromYear?: () => void;
  onTabBackwardFromDay?: () => void;
}

function SegmentedDateInput({
  value,
  disabled = false,
  minYear,
  maxYear,
  labelPrefix,
  containerRef,
  externalDayRef,
  externalYearRef,
  onDraftChange,
  onCommit,
  onOpenCalendar,
  onTabForwardFromYear,
  onTabBackwardFromDay,
}: SegmentedDateInputProps) {
  const groupRef = useRef<HTMLDivElement>(null);
  const internalYearRef = useRef<HTMLInputElement>(null);
  const monthRef = useRef<HTMLInputElement>(null);
  const internalDayRef = useRef<HTMLInputElement>(null);

  const yearRef = externalYearRef ?? internalYearRef;
  const dayRef = externalDayRef ?? internalDayRef;

  const [yr, setYr] = useState<string>(() => value.split('-')[0] || '');
  const [mo, setMo] = useState<string>(() => value.split('-')[1] || '');
  const [dy, setDy] = useState<string>(() => value.split('-')[2] || '');

  // Live refs prevent stale state reads during synchronous blur/auto-advance
  const yrValRef = useRef<string>(yr);
  const moValRef = useRef<string>(mo);
  const dyValRef = useRef<string>(dy);

  const setSegments = (nextYr: string, nextMo: string, nextDy: string) => {
    yrValRef.current = nextYr;
    moValRef.current = nextMo;
    dyValRef.current = nextDy;
    setYr(nextYr);
    setMo(nextMo);
    setDy(nextDy);
  };

  // Sync from parent prop when none of the 3 segments has focus
  useEffect(() => {
    const activeEl = typeof document !== 'undefined' ? document.activeElement : null;
    const isFocusedHere =
      activeEl === yearRef.current ||
      activeEl === monthRef.current ||
      activeEl === dayRef.current;

    if (!isFocusedHere) {
      const [y = '', m = '', d = ''] = (value || '').split('-');
      setSegments(y, m, d);
    }
  }, [value, yearRef, dayRef]);

  const padSegment = (val: string) => (val.length === 1 && val !== '0' ? `0${val}` : val);

  const handleSegmentChange = (seg: 'yr' | 'mo' | 'dy', raw: string) => {
    const maxLen = seg === 'yr' ? 4 : 2;
    const digits = raw.replace(/\D/g, '').slice(0, maxLen);

    const nextYr = seg === 'yr' ? digits : yrValRef.current;
    const nextMo = seg === 'mo' ? digits : moValRef.current;
    const nextDy = seg === 'dy' ? digits : dyValRef.current;

    if (seg === 'dy') {
      dyValRef.current = digits;
      setDy(digits);
      if (digits.length === 2) {
        requestAnimationFrame(() => {
          monthRef.current?.focus();
          monthRef.current?.select();
        });
      }
    } else if (seg === 'mo') {
      moValRef.current = digits;
      setMo(digits);
      if (digits.length === 2) {
        requestAnimationFrame(() => {
          yearRef.current?.focus();
          yearRef.current?.select();
        });
      }
    } else {
      yrValRef.current = digits;
      setYr(digits);
    }

    if (nextYr.length === 4 && nextMo.length === 2 && nextDy.length === 2) {
      onDraftChange(`${nextYr}-${nextMo}-${nextDy}`);
    }
  };

  const handleSegmentBlur = (seg: 'yr' | 'mo' | 'dy', e: React.FocusEvent<HTMLInputElement>) => {
    const curYr = yrValRef.current;
    const curMo = moValRef.current;
    const curDy = dyValRef.current;

    const paddedMo = padSegment(curMo);
    const paddedDy = padSegment(curDy);

    if (seg === 'mo' && paddedMo !== curMo) {
      moValRef.current = paddedMo;
      setMo(paddedMo);
    }
    if (seg === 'dy' && paddedDy !== curDy) {
      dyValRef.current = paddedDy;
      setDy(paddedDy);
    }

    // If focus stays inside the 3 segments, update draft without committing yet
    if (e.relatedTarget && groupRef.current?.contains(e.relatedTarget as Node)) {
        if (curYr.length === 4 && paddedMo.length === 2 && paddedDy.length === 2) {
          onDraftChange(`${curYr}-${paddedMo}-${paddedDy}`);
        }
        return;
      }

      // Focus left this 3-segment input: pad & sync draft; only trigger API fetch if focus left the entire picker
      if (paddedMo !== curMo) {
        moValRef.current = paddedMo;
        setMo(paddedMo);
      }
      if (paddedDy !== curDy) {
        dyValRef.current = paddedDy;
        setDy(paddedDy);
      }

        const staysInsidePicker = Boolean(
          e.relatedTarget && containerRef?.current?.contains(e.relatedTarget as Node)
        );
        const assembled = `${curYr}-${paddedMo}-${paddedDy}`;

        if (curYr.length === 4 && paddedMo.length === 2 && paddedDy.length === 2) {
          const ok = onCommit(assembled, false, !staysInsidePicker);
          if (!ok) {
            const [y = '', m = '', d = ''] = (value || '').split('-');
            setSegments(y, m, d);
          }
        } else {
          const [y = '', m = '', d = ''] = (value || '').split('-');
          setSegments(y, m, d);
        }
      };

      const stepSegment = (seg: 'yr' | 'mo' | 'dy', delta: 1 | -1) => {
        const fallbackNow = new Date();
        const curYr = yrValRef.current;
        const curMo = moValRef.current;
        const curDy = dyValRef.current;

        const curY = curYr.length === 4 ? Number(curYr) : fallbackNow.getFullYear();
        const curM = curMo.length >= 1 ? Math.min(12, Math.max(1, Number(curMo))) : fallbackNow.getMonth() + 1;
        const curD = curDy.length >= 1 ? Math.max(1, Number(curDy)) : fallbackNow.getDate();

        let nextY = curY;
        let nextM = curM;
        let nextD = curD;

        if (seg === 'dy') {
          const maxD = new Date(curY, curM, 0).getDate();
          nextD = ((Math.min(curD, maxD) - 1 + delta + maxD) % maxD) + 1;
        } else if (seg === 'mo') {
          nextM = ((curM - 1 + delta + 12) % 12) + 1;
          const maxD = new Date(curY, nextM, 0).getDate();
          nextD = Math.min(curD, maxD);
        } else {
          nextY = Math.min(maxYear, Math.max(minYear, curY + delta));
          const maxD = new Date(nextY, curM, 0).getDate();
          nextD = Math.min(curD, maxD);
        }

        const nextYrStr = String(nextY);
        const nextMoStr = String(nextM).padStart(2, '0');
        const nextDyStr = String(nextD).padStart(2, '0');

        setSegments(nextYrStr, nextMoStr, nextDyStr);
        onDraftChange(`${nextYrStr}-${nextMoStr}-${nextDyStr}`);

        requestAnimationFrame(() => {
          const targetRef = seg === 'dy' ? dayRef : seg === 'mo' ? monthRef : yearRef;
          targetRef.current?.select();
        });
      };

      const handleSegmentKeyDown = (seg: 'yr' | 'mo' | 'dy', e: React.KeyboardEvent<HTMLInputElement>) => {
        const input = e.currentTarget;
        const val = input.value;
        const atStart = input.selectionStart === 0 && input.selectionEnd === 0;
        const atEnd = input.selectionStart === val.length && input.selectionEnd === val.length;

        const curYr = yrValRef.current;
        const curMo = moValRef.current;
        const curDy = dyValRef.current;

        if (e.key === 'Tab') {
          const finalMo = padSegment(curMo);
          const finalDy = padSegment(curDy);
          if (finalMo !== curMo) {
            moValRef.current = finalMo;
            setMo(finalMo);
          }
          if (finalDy !== curDy) {
            dyValRef.current = finalDy;
            setDy(finalDy);
          }

          if (!e.shiftKey) {
            // Forward Tab: DD -> MM -> YYYY -> Next Input's DD (deferred fetch)
            if (seg === 'dy') {
              e.preventDefault();
              monthRef.current?.focus();
              monthRef.current?.select();
            } else if (seg === 'mo') {
              e.preventDefault();
              yearRef.current?.focus();
              yearRef.current?.select();
            } else if (seg === 'yr' && onTabForwardFromYear) {
              e.preventDefault();
                if (curYr.length === 4 && finalMo.length === 2 && finalDy.length === 2) {
                  onCommit(`${curYr}-${finalMo}-${finalDy}`, false, false);
                }
                onTabForwardFromYear();
              }
            } else {
              // Backward Shift+Tab: Next DD -> Prev YYYY -> MM -> DD (deferred fetch)
              if (seg === 'yr') {
                e.preventDefault();
                monthRef.current?.focus();
                monthRef.current?.select();
              } else if (seg === 'mo') {
                e.preventDefault();
                dayRef.current?.focus();
                dayRef.current?.select();
              } else if (seg === 'dy' && onTabBackwardFromDay) {
                e.preventDefault();
                  if (curYr.length === 4 && finalMo.length === 2 && finalDy.length === 2) {
                    onCommit(`${curYr}-${finalMo}-${finalDy}`, false, false);
                  }
                  onTabBackwardFromDay();
                }
              }
              return;
            }

            if (e.key === 'Enter') {
              e.preventDefault();
              const finalMo = padSegment(curMo);
              const finalDy = padSegment(curDy);
              if (finalMo !== curMo) {
                moValRef.current = finalMo;
                setMo(finalMo);
              }
              if (finalDy !== curDy) {
                dyValRef.current = finalDy;
                setDy(finalDy);
              }
              const assembled = `${curYr}-${finalMo}-${finalDy}`;
              const ok = onCommit(assembled, true, true);
              if (!ok) {
                const [y = '', m = '', d = ''] = (value || '').split('-');
                setSegments(y, m, d);
              }
              return;
            }

            if (e.altKey && e.key === 'ArrowDown') {
              e.preventDefault();
              onOpenCalendar();
              return;
            }

            if (e.key === 'ArrowUp') {
              e.preventDefault();
              stepSegment(seg, 1);
              return;
            }

            if (e.key === 'ArrowDown') {
              e.preventDefault();
              stepSegment(seg, -1);
              return;
            }

            if (e.key === 'ArrowRight' && atEnd) {
              e.preventDefault();
              if (seg === 'yr') {
                monthRef.current?.focus();
                monthRef.current?.select();
              } else if (seg === 'mo') {
                dayRef.current?.focus();
                dayRef.current?.select();
              }
              return;
            }

            if (e.key === 'ArrowLeft' && atStart) {
              e.preventDefault();
              if (seg === 'dy') {
                monthRef.current?.focus();
                monthRef.current?.select();
              } else if (seg === 'mo') {
                yearRef.current?.focus();
                yearRef.current?.select();
              }
              return;
            }

            if (e.key === 'Backspace' && val.length === 0) {
              e.preventDefault();
              if (seg === 'dy') {
                monthRef.current?.focus();
              } else if (seg === 'mo') {
                yearRef.current?.focus();
              }
            }
          };

          const handlePaste = (e: React.ClipboardEvent<HTMLInputElement>) => {
            const text = e.clipboardData.getData('text').trim();
            const match = text.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
            if (!match) return;
            e.preventDefault();
            const nextYr = match[1];
            const nextMo = match[2].padStart(2, '0');
            const nextDy = match[3].padStart(2, '0');
            setYr(nextYr);
            setMo(nextMo);
            setDy(nextDy);
            onDraftChange(`${nextYr}-${nextMo}-${nextDy}`);
          };

          const segmentClass =
            'bg-transparent text-center tabular-nums tracking-tight font-extrabold text-sm sm:text-base text-slate-900 dark:text-white outline-none placeholder:text-slate-400 dark:placeholder:text-zinc-600 disabled:cursor-not-allowed selection:bg-orange-200 dark:selection:bg-orange-500/40';

          return (
            <div
              ref={groupRef}
              dir="ltr"
              className="inline-flex items-center font-mono"
              onPaste={handlePaste}
            >
              <input
                ref={yearRef}
                type="text"
                inputMode="numeric"
                maxLength={4}
                disabled={disabled}
                value={yr}
                onChange={(e) => handleSegmentChange('yr', e.target.value)}
                onBlur={(e) => handleSegmentBlur('yr', e)}
                onKeyDown={(e) => handleSegmentKeyDown('yr', e)}
                placeholder="YYYY"
                aria-label={`${labelPrefix} - السنة`}
                className={`w-[2.5rem] ${segmentClass}`}
              />
              <span className="select-none font-extrabold text-slate-400 dark:text-zinc-500 px-[1px]">-</span>
              <input
                ref={monthRef}
                type="text"
                inputMode="numeric"
                maxLength={2}
                disabled={disabled}
                value={mo}
                onChange={(e) => handleSegmentChange('mo', e.target.value)}
                onBlur={(e) => handleSegmentBlur('mo', e)}
                onKeyDown={(e) => handleSegmentKeyDown('mo', e)}
                placeholder="MM"
                aria-label={`${labelPrefix} - الشهر`}
                className={`w-[1.45rem] ${segmentClass}`}
              />
              <span className="select-none font-extrabold text-slate-400 dark:text-zinc-500 px-[1px]">-</span>
              <input
                ref={dayRef}
                type="text"
                inputMode="numeric"
                maxLength={2}
                disabled={disabled}
                value={dy}
                onChange={(e) => handleSegmentChange('dy', e.target.value)}
                onBlur={(e) => handleSegmentBlur('dy', e)}
                onKeyDown={(e) => handleSegmentKeyDown('dy', e)}
                placeholder="DD"
                aria-label={`${labelPrefix} - اليوم`}
                className={`w-[1.45rem] ${segmentClass}`}
              />
            </div>
          );
        }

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
          const startDayRef = useRef<HTMLInputElement>(null);
          const startYearRef = useRef<HTMLInputElement>(null);
          const endDayRef = useRef<HTMLInputElement>(null);
          const endYearRef = useRef<HTMLInputElement>(null);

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
            const isEditingInside = Boolean(activeEl && containerRef.current?.contains(activeEl));

            if (!activePicker && !isEditingInside) {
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

          // Live draft update from segmented input (when all 3 segments are complete)
          const handleSegmentedDraft = (field: 'start' | 'end', nextYmd: string) => {
            if (field === 'start') {
              setDraftStart(nextYmd);
            } else {
              setDraftEnd(nextYmd);
            }

            const check = isValidCalendarDate(nextYmd, minYear, maxYear);
            if (!check.valid) {
              setErrorMessage(check.reason || 'تاريخ غير صحيح');
              return;
            }

            if (field === 'end' && nextYmd < draftStart) {
              setErrorMessage('تاريخ النهاية لا يمكن أن يسبق تاريخ البداية');
              return;
            }

            setErrorMessage(null);
            if (activePicker === field) {
              updateCalendarView(nextYmd);
            }
          };

          // Commit segmented input on Enter, Tab, or Blur (only triggers onChange when triggerFetch is true)
          const commitSegmentedInput = (
            field: 'start' | 'end',
            nextYmd: string,
    closePopover = false,
            triggerFetch = true
          ): boolean => {
            const check = isValidCalendarDate(nextYmd, minYear, maxYear);

            if (!check.valid) {
              setErrorMessage(check.reason || 'صيغة التاريخ غير صحيحة (YYYY-MM-DD)');
              if (field === 'start') setDraftStart(startDate);
              else setDraftEnd(endDate);
              return false;
            }

            if (field === 'start') {
              const baseEnd = isValidCalendarDate(draftEnd, minYear, maxYear).valid ? draftEnd : endDate;
              const nextEnd = nextYmd > baseEnd ? nextYmd : baseEnd;
              setDraftStart(nextYmd);
              setDraftEnd(nextEnd);
              setErrorMessage(null);
              if (closePopover) setActivePicker(null);
                if (triggerFetch && (nextYmd !== startDate || nextEnd !== endDate)) {
                  onChange(nextYmd, nextEnd);
                }
                return true;
              } else {
                const baseStart = isValidCalendarDate(draftStart, minYear, maxYear).valid ? draftStart : startDate;
                if (nextYmd < baseStart) {
                  setErrorMessage('تاريخ النهاية لا يمكن أن يسبق تاريخ البداية');
                  setDraftEnd(endDate);
                  return false;
                }
                setDraftEnd(nextYmd);
                setErrorMessage(null);
                if (closePopover) setActivePicker(null);
                  if (triggerFetch && (baseStart !== startDate || nextYmd !== endDate)) {
                    onChange(baseStart, nextYmd);
                  }
                  return true;
                }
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
                        onMouseDown={(e) => {
                          if (isTriggerDisabled) return;
                          const target = e.target as HTMLElement;
                          if (target.closest('button') || target.tagName === 'INPUT') return;
                          e.preventDefault();
                          startDayRef.current?.focus();
                          startDayRef.current?.select();
                        }}
                        className={`flex items-center gap-2 rounded-lg border-2 px-3 py-1.5 font-mono transition shadow-sm cursor-text ${activePicker === 'start'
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
                        <SegmentedDateInput
                          value={draftStart}
                          disabled={isTriggerDisabled}
                          minYear={minYear}
                          maxYear={maxYear}
                          labelPrefix="تاريخ البداية"
                          containerRef={containerRef}
                          externalDayRef={startDayRef}
                          externalYearRef={startYearRef}
                          onDraftChange={(val) => handleSegmentedDraft('start', val)}
                          onCommit={(val, close, fetch) => commitSegmentedInput('start', val, close, fetch)}
                          onOpenCalendar={() => openPicker('start')}
                          onTabForwardFromYear={() => {
                            endDayRef.current?.focus();
                            endDayRef.current?.select();
                          }}
                        />
                      </div>

                      {/* Arrow Separator Icon (Highly visible, distinct arrow in RTL layout) */}
                      <ArrowLeft className="w-5 h-5 text-slate-500 dark:text-zinc-400 select-none shrink-0" strokeWidth={2.5} />

                      {/* Input 2: End Date (إلى تاريخ) */}
                      <div
                        onMouseDown={(e) => {
                          if (isTriggerDisabled) return;
                          const target = e.target as HTMLElement;
                          if (target.closest('button') || target.tagName === 'INPUT') return;
                          e.preventDefault();
                          endDayRef.current?.focus();
                          endDayRef.current?.select();
                        }}
                        className={`flex items-center gap-2 rounded-lg border-2 px-3 py-1.5 font-mono transition shadow-sm cursor-text ${activePicker === 'end'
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
                        <SegmentedDateInput
                          value={draftEnd}
                          disabled={isTriggerDisabled}
                          minYear={minYear}
                          maxYear={maxYear}
                          labelPrefix="تاريخ النهاية"
                          containerRef={containerRef}
                          externalDayRef={endDayRef}
                          externalYearRef={endYearRef}
                          onDraftChange={(val) => handleSegmentedDraft('end', val)}
                          onCommit={(val, close, fetch) => commitSegmentedInput('end', val, close, fetch)}
                          onOpenCalendar={() => openPicker('end')}
                          onTabBackwardFromDay={() => {
                            startYearRef.current?.focus();
                            startYearRef.current?.select();
                          }}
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
