import React from 'react';
import type { Metadata } from 'next';
import { ZooDashboard } from '@/components/reports/zoo/ZooDashboard';

export const metadata: Metadata = {
  title: 'دريم زو (Dream Zoo) — منظومة دريم بارك',
  description: 'تقرير إيرادات دريم زو وتوزيع حصص الكاش والآجل',
};

export default function ZooReportPage() {
  return <ZooDashboard />;
}
