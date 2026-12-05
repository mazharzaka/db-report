import React from 'react';
import type { Metadata } from 'next';
import { MajorRidesReconciliationDashboard } from '@/components/reports/rides/MajorRidesReconciliationDashboard';

export const metadata: Metadata = {
  title: 'مطابقة الألعاب الكبرى يوم بيوم — منظومة دريم بارك',
  description: 'بروتوتايب مطابقة إيرادات الألعاب الكبرى يوم بيوم بين شيت المانيوال والسيستم وتوليد صفوف الشيت التالت',
};

export default function MajorRidesReconciliationPage() {
  return <MajorRidesReconciliationDashboard />;
}
