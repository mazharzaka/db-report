import React from 'react';
import type { Metadata } from 'next';
import { SharingDashboard } from '@/components/reports/sharing/SharingDashboard';

export const metadata: Metadata = {
  title: 'شيرنج / Accruals — منظومة دريم بارك',
  description: 'تقرير الأنشطة المشتركة والاستحقاقات وتوزيع حصص الشركاء ودريم بارك',
};

export default function SharingReportPage() {
  return <SharingDashboard />;
}
