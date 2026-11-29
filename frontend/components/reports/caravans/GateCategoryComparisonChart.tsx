'use client';

import React, { useMemo } from 'react';
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  Cell,
} from 'recharts';
import { fmtMoney, fmtInt } from './charts';

export type GateCategoryMetric = 'revenue' | 'tickets' | 'avgPrice';

interface GateCategoryComparisonChartProps {
  summary?: Record<string, any> | null;
  records?: any[];
  metric: GateCategoryMetric;
}

interface CategoryDatum {
  key: string;
  label: string;
  revenue: number;
  tickets: number;
  avgPrice: number;
  revShare: number;
  ticketShare: number;
  color: string;
}

const CATEGORY_DEFS = [
  { key: 'sm', label: 'المجموعات (S&M)', revField: 'smRev', qtyField: 'smSold', color: '#059669' },
  { key: 'promotion', label: 'العروض الترويجية', revField: 'promoRev', qtyField: 'promoSold', color: '#0ea5e9' },
  { key: 'silver', label: 'تذاكر سيلفر', revField: 'silverRev', qtyField: 'silverSold', color: '#6366f1' },
  { key: 'family', label: 'تذاكر عائلية', revField: 'familyRev', qtyField: 'familySold', color: '#f59e0b' },
  { key: 'golden', label: 'تذاكر جولدن', revField: 'goldenRev', qtyField: 'goldenSold', color: '#eab308' },
  { key: 'silver_combo', label: 'سيلفر كومبو', revField: 'silverComboRev', qtyField: 'silverComboSold', color: '#8b5cf6' },
  { key: 'bg', label: 'تذاكر العاملين', revField: 'bgRev', qtyField: 'bgSold', color: '#64748b' },
] as const;

export function GateCategoryComparisonChart({
  summary,
  records = [],
  metric,
}: GateCategoryComparisonChartProps) {
  const data = useMemo<CategoryDatum[]>(() => {
    const totals: Record<string, { rev: number; qty: number }> = {};
    for (const def of CATEGORY_DEFS) {
      totals[def.key] = { rev: 0, qty: 0 };
    }

    if (records && records.length > 0) {
      for (const r of records) {
        for (const def of CATEGORY_DEFS) {
          totals[def.key].rev += Number(r[def.revField]) || 0;
          totals[def.key].qty += Number(r[def.qtyField]) || 0;
        }
        // Include familyPlus & familyPlusPartner in Family
        totals.family.rev += (Number(r.familyPlusRev) || 0) + (Number(r.familyPlusPartnerRev) || 0);
        totals.family.qty += (Number(r.familyPlusSold) || 0) + (Number(r.familyPlusPartnerSold) || 0);
      }
    } else if (summary) {
      for (const def of CATEGORY_DEFS) {
        totals[def.key].rev = Number(summary[def.revField]) || 0;
        totals[def.key].qty = Number(summary[def.qtyField]) || 0;
      }
    }

    const sumRev = Object.values(totals).reduce((s, v) => s + v.rev, 0) || 1;
    const sumQty = Object.values(totals).reduce((s, v) => s + v.qty, 0) || 1;

    return CATEGORY_DEFS.map((def) => {
      const rev = Math.round(totals[def.key].rev * 100) / 100;
      const tickets = Math.round(totals[def.key].qty);
      const avgPrice = tickets > 0 ? Math.round((rev / tickets) * 100) / 100 : 0;
      return {
        key: def.key,
        label: def.label,
        revenue: rev,
        tickets,
        avgPrice,
        revShare: Math.round((rev / sumRev) * 1000) / 10,
        ticketShare: Math.round((tickets / sumQty) * 1000) / 10,
        color: def.color,
      };
    })
      .filter((d) => d.revenue > 0 || d.tickets > 0)
      .sort((a, b) => b[metric] - a[metric]);
  }, [records, summary, metric]);

  if (data.length === 0) {
    return (
      <div className="flex h-full items-center justify-center text-sm text-zinc-400">
        لا توجد بيانات لفئات التذاكر
      </div>
    );
  }

  const formatYAxis = (v: number) => {
    if (metric === 'avgPrice') return `${v}`;
    if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(1)}M`;
    if (v >= 1_000) return `${(v / 1_000).toFixed(0)}k`;
    return String(v);
  };

  return (
    <ResponsiveContainer width="100%" height="100%">
      <BarChart
        data={data}
        layout="vertical"
        margin={{ top: 10, right: 24, left: 10, bottom: 10 }}
      >
        <CartesianGrid strokeDasharray="3 3" horizontal={false} stroke="#e2e8f0" opacity={0.4} />
        <XAxis
          type="number"
          tickFormatter={formatYAxis}
          tick={{ fontSize: 11, fill: '#64748b' }}
          axisLine={false}
          tickLine={false}
        />
        <YAxis
          type="category"
          dataKey="label"
          width={125}
          tick={{ fontSize: 12, fontWeight: 600, fill: '#475569' }}
          axisLine={false}
          tickLine={false}
        />
        <Tooltip
          cursor={{ fill: 'rgba(148, 163, 184, 0.08)' }}
          content={({ active, payload }) => {
            if (!active || !payload || !payload.length) return null;
            const d = payload[0].payload as CategoryDatum;
            return (
              <div
                dir="rtl"
                className="rounded-xl border border-slate-200 bg-white/95 p-3 shadow-lg backdrop-blur-md dark:border-zinc-700 dark:bg-zinc-900/95 text-xs space-y-1.5 min-w-[205px]"
              >
                <div className="flex items-center gap-2 border-b border-slate-100 pb-1.5 dark:border-zinc-800">
                  <span className="h-2.5 w-2.5 rounded-full shrink-0" style={{ backgroundColor: d.color }} />
                  <span className="font-bold text-slate-900 dark:text-white">{d.label}</span>
                </div>
                <div className="flex items-center justify-between gap-4">
                  <span className="text-slate-500 dark:text-zinc-400">الإيراد:</span>
                  <span className="font-mono font-bold text-emerald-600 dark:text-emerald-400" dir="ltr">
                    {fmtMoney(d.revenue)} ج.م ({d.revShare}%)
                  </span>
                </div>
                <div className="flex items-center justify-between gap-4">
                  <span className="text-slate-500 dark:text-zinc-400">عدد التذاكر:</span>
                  <span className="font-mono font-bold text-slate-800 dark:text-zinc-200" dir="ltr">
                    {fmtInt(d.tickets)} ({d.ticketShare}%)
                  </span>
                </div>
                <div className="flex items-center justify-between gap-4">
                  <span className="text-slate-500 dark:text-zinc-400">متوسط السعر:</span>
                  <span className="font-mono font-bold text-indigo-600 dark:text-indigo-400" dir="ltr">
                    {fmtMoney(d.avgPrice)} ج.م
                  </span>
                </div>
              </div>
            );
          }}
        />
        <Bar dataKey={metric} radius={[0, 6, 6, 0]} barSize={24}>
          {data.map((entry) => (
            <Cell key={entry.key} fill={entry.color} />
          ))}
        </Bar>
      </BarChart>
    </ResponsiveContainer>
  );
}
