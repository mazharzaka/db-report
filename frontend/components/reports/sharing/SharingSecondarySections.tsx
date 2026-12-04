'use client';

import React from 'react';
import { Ghost, FileText, ShieldCheck, AlertCircle } from 'lucide-react';
import { Card } from '@/components/ui/Card';
import type { SharingSecondarySectionsData } from '@/types/sharing';
import { fmtTruncMoney, fmtTruncPct } from './SharingSalesTable';

interface SharingSecondarySectionsProps {
  sections: SharingSecondarySectionsData;
}

export function SharingSecondarySections({ sections }: SharingSecondarySectionsProps) {
  const { horrorCastle, contracts, terms } = sections;

  return (
    <div className="space-y-6">
      {/* قسم مستقل: قلعة الرعب */}
      <Card
        title={horrorCastle.title || 'قلعة الرعب'}
        subtitle={horrorCastle.notes || 'متابعة بنود وتسويات قلعة الرعب بشكل منفصل عن جدول المبيعات الرئيسي'}
        action={
          <span className="inline-flex items-center gap-1.5 rounded-lg border border-teal-200 bg-teal-50 px-2.5 py-1 text-[11px] font-bold text-teal-700 dark:border-teal-800 dark:bg-teal-950/40 dark:text-teal-300">
            <Ghost className="h-3.5 w-3.5" />
            <span>{horrorCastle.status === 'active' ? 'مفعل' : 'قسم منفصل — قيد المطابقة'}</span>
          </span>
        }
        className="border-t-2 border-t-teal-500/60"
      >
        {horrorCastle.items.length === 0 ? (
          <div className="flex items-center gap-2 rounded-xl border border-dashed border-slate-200 bg-slate-50/70 p-4 text-xs text-slate-500 dark:border-zinc-800 dark:bg-zinc-950/40 dark:text-zinc-400">
            <AlertCircle className="h-4 w-4 shrink-0 text-teal-600" />
            <span>لا توجد بنود مضافة لقلعة الرعب حالياً لحين اعتماد الشيت المرجعي.</span>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
            {horrorCastle.items.map((item) => (
              <div
                key={item.id}
                className="rounded-xl border border-slate-200/80 bg-slate-50/60 p-4 dark:border-zinc-800 dark:bg-zinc-950/50"
              >
                <div className="flex items-start justify-between gap-2">
                  <h4 className="text-sm font-bold text-slate-900 dark:text-white">{item.label}</h4>
                  <span className="rounded-md bg-amber-100 px-2 py-0.5 text-[10px] font-bold text-amber-800 dark:bg-amber-950/50 dark:text-amber-300">
                    {item.status}
                  </span>
                </div>
                <div className="mt-3 grid grid-cols-3 gap-2 text-[11px]">
                  <div>
                    <span className="block text-slate-400">الشريك</span>
                    <span className="font-mono tabular-nums font-bold text-teal-700 dark:text-teal-400" dir="ltr">
                      {fmtTruncPct(item.partnerSharePct)}
                    </span>
                  </div>
                  <div>
                    <span className="block text-slate-400">دريم بارك</span>
                    <span className="font-mono tabular-nums font-bold text-slate-800 dark:text-zinc-200" dir="ltr">
                      {fmtTruncPct(item.dreamParkSharePct)}
                    </span>
                  </div>
                  <div>
                    <span className="block text-slate-400">خصم ثابت</span>
                    <span className="font-mono tabular-nums font-bold text-rose-600 dark:text-rose-400" dir="ltr">
                      {fmtTruncMoney(item.fixedDeduction)}
                    </span>
                  </div>
                </div>
                {item.notes && (
                  <p className="mt-2.5 text-[11px] leading-relaxed text-slate-500 dark:text-zinc-400">
                    {item.notes}
                  </p>
                )}
              </div>
            ))}
          </div>
        )}
      </Card>

      {/* قسم العقود وقسم الشروط جنباً إلى جنب */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        {/* العقود */}
        <Card
          title="ملخص العقود والاتفاقيات"
          subtitle="نسب المشاركة والخصومات الثابتة المعتمدة لكل شريك"
          action={
            <span className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-teal-50 text-teal-700 dark:bg-teal-950/50 dark:text-teal-300">
              <FileText className="h-4 w-4" />
            </span>
          }
        >
          {contracts.length === 0 ? (
            <p className="text-xs text-slate-500 dark:text-zinc-400">
              لم يتم إدراج عقود حتى الآن.
            </p>
          ) : (
            <div className="space-y-3">
              {contracts.map((cnt) => (
                <div
                  key={cnt.id}
                  className="rounded-xl border border-slate-200/80 bg-slate-50/50 p-3.5 dark:border-zinc-800 dark:bg-zinc-950/40"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <div className="text-sm font-bold text-slate-900 dark:text-white">
                        {cnt.activityName}
                      </div>
                      <div className="text-xs text-slate-500 dark:text-zinc-400">
                        {cnt.partnerName} — {cnt.contractType}
                      </div>
                    </div>
                    <span className="rounded-md bg-teal-100 px-2 py-0.5 text-[10px] font-bold text-teal-800 dark:bg-teal-950/60 dark:text-teal-300">
                      {cnt.status}
                    </span>
                  </div>
                  <div className="mt-3 flex flex-wrap items-center gap-4 text-[11px] text-slate-600 dark:text-zinc-300">
                    <span>
                      الفترة:{' '}
                      <span className="font-mono tabular-nums" dir="ltr">
                        {cnt.startDate} → {cnt.endDate}
                      </span>
                    </span>
                    <span>
                      الشريك:{' '}
                      <span className="font-mono tabular-nums font-bold text-teal-700 dark:text-teal-400" dir="ltr">
                        {fmtTruncPct(cnt.partnerSharePct)}
                      </span>
                    </span>
                    <span>
                      دريم بارك:{' '}
                      <span className="font-mono tabular-nums font-bold" dir="ltr">
                        {fmtTruncPct(cnt.dreamParkSharePct)}
                      </span>
                    </span>
                  </div>
                  {cnt.notes && (
                    <p className="mt-2 text-[11px] text-slate-500 dark:text-zinc-400">{cnt.notes}</p>
                  )}
                </div>
              ))}
            </div>
          )}
        </Card>

        {/* الشروط والضوابط */}
        <Card
          title="الشروط والضوابط المحاسبية"
          subtitle="القواعد المطبقة على حسابات الضريبة والخصومات والتقريب"
          action={
            <span className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-teal-50 text-teal-700 dark:bg-teal-950/50 dark:text-teal-300">
              <ShieldCheck className="h-4 w-4" />
            </span>
          }
        >
          {terms.length === 0 ? (
            <p className="text-xs text-slate-500 dark:text-zinc-400">
              لا توجد شروط مسجلة حالياً.
            </p>
          ) : (
            <div className="space-y-3">
              {terms.map((term) => (
                <div
                  key={term.id}
                  className="rounded-xl border border-slate-200/80 bg-slate-50/50 p-3.5 dark:border-zinc-800 dark:bg-zinc-950/40"
                >
                  <div className="flex items-center justify-between gap-2">
                    <h4 className="text-xs font-bold text-slate-900 dark:text-white">
                      {term.title}
                    </h4>
                    <span className="rounded-md bg-slate-200/70 px-2 py-0.5 text-[10px] font-semibold text-slate-700 dark:bg-zinc-800 dark:text-zinc-300">
                      {term.category}
                    </span>
                  </div>
                  <p className="mt-1.5 text-[11px] leading-relaxed text-slate-600 dark:text-zinc-400">
                    {term.description}
                  </p>
                </div>
              ))}
            </div>
          )}
        </Card>
      </div>
    </div>
  );
}
