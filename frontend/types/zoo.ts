export type ZooCalcMode = 'gross' | 'vat' | 'net';

export interface ZooPromotionBreakdown {
  qty30_228: number;
  qty20_204: number;
  qty25_227: number;
}

export interface ZooPromotionRow {
  date: string;
  cashDreamPark: number;
  cashZoo: number;
  grossRevenue: number;
  vatDreamPark: number;
  vatZoo: number;
  vatTotal: number;
  netDreamPark: number;
  netZoo: number;
  netTotal: number;
  breakdown: ZooPromotionBreakdown;
}

export interface ZooPromotionSummaryRow {
  cashDreamPark: number;
  cashZoo: number;
  grossRevenue: number;
  vatDreamPark: number;
  vatZoo: number;
  vatTotal: number;
  netDreamPark: number;
  netZoo: number;
  netTotal: number;
}

export interface ZooReportResponse {
  success: boolean;
  meta: {
    startDate: string;
    endDate: string;
    executionTimeMs: number;
    cached?: boolean;
    precision: string;
    roundingRule: string;
  };
  table1: {
    rows: ZooPromotionRow[];
    totals: ZooPromotionSummaryRow;
  };
}
