export interface SharingActivityRecord {
  id: string;
  activityName: string;
  partnerName: string;
  branchCode: string | null;
  grossSales: number;
  activityTaxRate: number;
  activityTaxAmount: number;
  netSales: number;
  partnerSharePct: number;
  dreamParkSharePct: number;
  fixedDeduction: number;
  partnerShareAmount: number;
  dreamParkShareAmount: number;
  isPlaceholder: boolean;
  notes: string | null;
}

export interface SharingSummary {
  totalGrossSales: number;
  totalActivityTax: number;
  totalNetSales: number;
  totalFixedDeductions: number;
  totalPartnerShare: number;
  totalDreamParkShare: number;
}

export interface HorrorCastleItem {
  id: string;
  label: string;
  branchCode: string | null;
  partnerSharePct: number;
  dreamParkSharePct: number;
  fixedDeduction: number;
  status: string;
  notes?: string;
}

export interface SharingContractItem {
  id: string;
  partnerName: string;
  activityName: string;
  contractType: string;
  startDate: string;
  endDate: string;
  partnerSharePct: number;
  dreamParkSharePct: number;
  fixedDeduction: number;
  status: string;
  notes?: string;
}

export interface SharingTermItem {
  id: string;
  title: string;
  category: string;
  description: string;
}

export interface SharingSecondarySectionsData {
  horrorCastle: {
    title: string;
    status: string;
    notes: string;
    items: HorrorCastleItem[];
  };
  contracts: SharingContractItem[];
  terms: SharingTermItem[];
}

export interface SharingBlock1Column {
  key: string;
  label: string;
  sectorType: number | null;
  branchCode: string | null;
  partnerSharePct: number;
  dreamParkSharePct: number;
  taxRate: number;
  source: 'sql' | 'manual';
}

export interface SharingBlock1DailyRow {
  date: string;
  values: Record<string, number>;
  covers: Record<string, number>;
  rowTotal: number;
}

export interface SharingBlock1Data {
  columns: SharingBlock1Column[];
  dailyRows: SharingBlock1DailyRow[];
  summary: {
    totals: Record<string, number>;
    tax: Record<string, number>;
    vat: Record<string, number>;
    partnerShare: Record<string, number>;
    countOfTicket: Record<string, number>;
    companyShare: Record<string, number>;
    expencesAsContract: Record<string, number>;
  };
}

export interface SharingReportResponse {
  success: boolean;
  meta: {
    startDate: string;
    endDate: string;
    executionTimeMs: number;
    precision: string;
    roundingRule: string;
    dbSynced?: boolean;
    cached?: boolean;
  };
  summary: SharingSummary;
  records: SharingActivityRecord[];
  block1?: SharingBlock1Data;
  secondarySections: SharingSecondarySectionsData;
}
