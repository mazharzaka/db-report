import { useMemo } from 'react';
import type { CaravanRecord } from '@/types/reports';
import {
  type MatrixRowItem,
  type MatrixColumn,
  type MatrixRowData,
  type CalcMode,
  type RideStatusFilter,
  type RestaurantBranchRow,
  type OthColumnDef,
  CARAVAN_DISPLAY_NAMES,
  VGAMES_DISPLAY_NAMES,
  VGAMES_SECTOR_ORDER,
  PAID_RIDES_DISPLAY_NAMES,
  PAID_RIDES_SECTOR_ORDER,
  PAID_RIDES_INACTIVE_CODES,
  CARAVAN_SECTOR_ORDER,
  RESTAURANT_DISPLAY_NAMES,
  OTH_SECTOR_COLUMNS,
} from './matrixConstants';

export interface UseMatrixAggregationParams {
  rows?: (CaravanRecord | MatrixRowItem)[];
  sectorType?: number;
  effectiveRideStatusFilter?: RideStatusFilter;
  calcMode?: CalcMode;
  sortOrder?: 'asc' | 'desc';
  granularity?: 'summary' | 'month' | 'day' | 'total';
}

export function useMatrixAggregation({
  rows = [],
  sectorType = 4,
  effectiveRideStatusFilter = 'all',
  calcMode = 'total',
  sortOrder = 'asc',
  granularity,
}: UseMatrixAggregationParams) {
  const isRestaurants = sectorType === 1;

  // 1. Effective Granularity
  const effectiveGranularity = useMemo<'summary' | 'month' | 'day'>(() => {
    if (granularity === 'total') return 'summary';
    if (granularity === 'summary' || granularity === 'month' || granularity === 'day') return granularity;
    const sample = rows[0];
    if (!sample || !('period' in sample) || !sample.period) return 'summary';
    if (String(sample.period).length === 7) return 'month';
    return 'day';
  }, [granularity, rows]);

  // 2. Dedicated F&B Processor for Restaurants (sectorType === 1)
  const restaurantData = useMemo(() => {
    if (sectorType !== 1) return null;

    let rawTotalFoodScaled = 0;
    let rawTotalBeverageScaled = 0;
    let rawTotalOtherScaled = 0;
    let rawTotalFoodNetScaled = 0;
    let rawTotalBeverageNetScaled = 0;
    let rawTotalOtherNetScaled = 0;
    let rawTotalServiceScaled = 0;
    let rawTotalSalesTaxScaled = 0;
    let rawTotalSalesScaled = 0;
    let rawTotalCashScaled = 0;
    let rawTotalDiscountScaled = 0;
    let rawTotalCLScaled = 0;
    let rawTotalVisaScaled = 0;
    let rawTotalVodafoneCashScaled = 0;
    let rawTotalCoboneScaled = 0;
    let rawTotalVarianceScaled = 0;

    const branchSummaryMap = new Map<string, {
      branchCode: string;
      name: string;
      food: number;
      beverage: number;
      other: number;
      foodNet: number;
      beverageNet: number;
      otherNet: number;
      serviceCharge: number;
      salesTax: number;
      total: number;
      cash: number;
      discount: number;
      cl: number;
      visa: number;
      vodafoneCash: number;
      cobone: number;
      variance: number;
    }>();

    const monthMap = new Map<string, {
      period: string;
      branches: Map<string, {
        branchCode: string;
        name: string;
        food: number;
        beverage: number;
        other: number;
        foodNet: number;
        beverageNet: number;
        otherNet: number;
        total: number;
        cash: number;
        visa: number;
        cobone: number;
        cl: number;
      }>;
    }>();

    const dayMap = new Map<string, {
      date: string;
      branches: Map<string, {
        branchCode: string;
        name: string;
        food: number;
        beverage: number;
        other: number;
        foodNet: number;
        beverageNet: number;
        otherNet: number;
        total: number;
        cash: number;
        visa: number;
        cobone: number;
        cl: number;
      }>;
    }>();

    rows.forEach((r) => {
      const rawPeriod = ('period' in r && r.period ? r.period : ('date' in r && r.date ? r.date : '')).trim();
      const branchCode = String(r.branchCode || '').trim();
      const branchName = r.name || `منفذ ${branchCode}`;

      // Exclude Canteen (Branch 14) and Touky's Island from Restaurants sector
      if (
        branchCode === '14' ||
        branchName.includes('كانتين') ||
        branchName.toLowerCase().includes('canteen') ||
        branchName.toLowerCase().includes('touky')
      ) {
        return;
      }
      const food = Number((r as any).food) || 0;
      const beverage = Number((r as any).beverage) || 0;
      const other = Number((r as any).other) || 0;
      const foodNet = (r as any).foodNet != null ? Number((r as any).foodNet) : food / 1.14;
      const beverageNet = (r as any).beverageNet != null ? Number((r as any).beverageNet) : beverage / 1.14;
      const otherNet = (r as any).otherNet != null ? Number((r as any).otherNet) : other / 1.14;
      const serviceCharge = Number((r as any).serviceCharge) || 0;
      const salesTax = Number((r as any).salesTax) || 0;
      const cash = Number(r.cash) || 0;
      const discount = Number((r as any).discount) || 0;
      const cl = Number(r.creditLine ?? (r as any).cl) || 0;
      const visa = Number(r.visa) || 0;
      const vodafoneCash = Number((r as any).vodafoneCash) || 0;
      const cobone = Number((r as any).cobone) || 0;
      const rawTotal = Number(r.total) || 0;
      const paymentsSum = cash + visa + vodafoneCash + cobone + cl;
      const total = Math.abs(paymentsSum) > 0.0001 ? paymentsSum : rawTotal;
      const variance = (r as any).variance != null ? Number((r as any).variance) || 0 : paymentsSum - total;

      rawTotalFoodScaled += Math.round(food * 10000);
      rawTotalBeverageScaled += Math.round(beverage * 10000);
      rawTotalOtherScaled += Math.round(other * 10000);
      rawTotalFoodNetScaled += Math.round(foodNet * 10000);
      rawTotalBeverageNetScaled += Math.round(beverageNet * 10000);
      rawTotalOtherNetScaled += Math.round(otherNet * 10000);
      rawTotalServiceScaled += Math.round(serviceCharge * 10000);
      rawTotalSalesTaxScaled += Math.round(salesTax * 10000);
      rawTotalSalesScaled += Math.round(total * 10000);
      rawTotalCashScaled += Math.round(cash * 10000);
      rawTotalDiscountScaled += Math.round(discount * 10000);
      rawTotalCLScaled += Math.round(cl * 10000);
      rawTotalVisaScaled += Math.round(visa * 10000);
      rawTotalVodafoneCashScaled += Math.round(vodafoneCash * 10000);
      rawTotalCoboneScaled += Math.round(cobone * 10000);
      rawTotalVarianceScaled += Math.round(variance * 10000);

      // Summary
      if (!branchSummaryMap.has(branchCode)) {
        branchSummaryMap.set(branchCode, {
          branchCode,
          name: branchName,
          food: 0,
          beverage: 0,
          other: 0,
          foodNet: 0,
          beverageNet: 0,
          otherNet: 0,
          serviceCharge: 0,
          salesTax: 0,
          total: 0,
          cash: 0,
          discount: 0,
          cl: 0,
          visa: 0,
          vodafoneCash: 0,
          cobone: 0,
          variance: 0,
        });
      }
      const bs = branchSummaryMap.get(branchCode)!;
      bs.food += food;
      bs.beverage += beverage;
      bs.other += other;
      bs.foodNet += foodNet;
      bs.beverageNet += beverageNet;
      bs.otherNet += otherNet;
      bs.serviceCharge += serviceCharge;
      bs.salesTax += salesTax;
      bs.total += total;
      bs.cash += cash;
      bs.discount += discount;
      bs.cl += cl;
      bs.visa += visa;
      bs.vodafoneCash += vodafoneCash;
      bs.cobone += cobone;
      bs.variance += variance;

      // Month
      const monthKey = rawPeriod.length >= 7 ? rawPeriod.slice(0, 7) : 'غير محدد';
      if (!monthMap.has(monthKey)) {
        monthMap.set(monthKey, { period: monthKey, branches: new Map() });
      }
      const mEntry = monthMap.get(monthKey)!;
      if (!mEntry.branches.has(branchCode)) {
        mEntry.branches.set(branchCode, {
          branchCode,
          name: branchName,
          food: 0,
          beverage: 0,
          other: 0,
          foodNet: 0,
          beverageNet: 0,
          otherNet: 0,
          total: 0,
          cash: 0,
          visa: 0,
          cobone: 0,
          cl: 0,
        });
      }
      const mb = mEntry.branches.get(branchCode)!;
      mb.food += food;
      mb.beverage += beverage;
      mb.other += other;
      mb.foodNet += foodNet;
      mb.beverageNet += beverageNet;
      mb.otherNet += otherNet;
      mb.total += total;
      mb.cash += cash;
      mb.visa += visa;
      mb.cobone += cobone;
      mb.cl += cl;

      // Day
      const dayKey = rawPeriod || 'غير محدد';
      if (!dayMap.has(dayKey)) {
        dayMap.set(dayKey, { date: dayKey, branches: new Map() });
      }
      const dEntry = dayMap.get(dayKey)!;
      if (!dEntry.branches.has(branchCode)) {
        dEntry.branches.set(branchCode, {
          branchCode,
          name: branchName,
          food: 0,
          beverage: 0,
          other: 0,
          foodNet: 0,
          beverageNet: 0,
          otherNet: 0,
          total: 0,
          cash: 0,
          visa: 0,
          cobone: 0,
          cl: 0,
        });
      }
      const db = dEntry.branches.get(branchCode)!;
      db.food += food;
      db.beverage += beverage;
      db.other += other;
      db.foodNet += foodNet;
      db.beverageNet += beverageNet;
      db.otherNet += otherNet;
      db.total += total;
      db.cash += cash;
      db.visa += visa;
      db.cobone += cobone;
      db.cl += cl;
    });

    const transformBranch = (b: {
      branchCode: string;
      name: string;
      food: number;
      beverage: number;
      other: number;
      foodNet: number;
      beverageNet: number;
      otherNet: number;
      serviceCharge?: number;
      salesTax?: number;
      total: number;
      cash: number;
      discount?: number;
      cl: number;
      visa: number;
      vodafoneCash?: number;
      cobone: number;
      variance?: number;
    }): RestaurantBranchRow => {
      const baseExtras = {
        isActive: Math.abs(b.total) > 0.0001,
        serviceCharge: b.serviceCharge ?? 0,
        salesTax: b.salesTax ?? 0,
        discount: b.discount ?? 0,
        vodafoneCash: b.vodafoneCash ?? 0,
        variance: b.variance ?? 0,
      };
      if (calcMode === 'erp') {
        return {
          branchCode: b.branchCode,
          name: b.name,
          displayName: RESTAURANT_DISPLAY_NAMES[b.branchCode] || b.name,
          food: b.foodNet,
          beverage: b.beverageNet,
          other: b.otherNet,
          foodNet: b.foodNet,
          beverageNet: b.beverageNet,
          otherNet: b.otherNet,
          ...baseExtras,
          total: b.total, // Exact Gross
          cash: b.cash,
          visa: b.visa,
          cobone: b.cobone,
          cl: b.cl,
        };
      }
      if (calcMode === 'net') {
        const f = b.foodNet;
        const bev = b.beverageNet;
        const oth = b.otherNet;
        const tot = f + bev + oth;
        return {
          branchCode: b.branchCode,
          name: b.name,
          displayName: RESTAURANT_DISPLAY_NAMES[b.branchCode] || b.name,
          food: f,
          beverage: bev,
          other: oth,
          foodNet: f,
          beverageNet: bev,
          otherNet: oth,
          ...baseExtras,
          total: tot,
          cash: b.cash,
          visa: b.visa,
          cobone: b.cobone,
          cl: b.cl,
        };
      }
      if (calcMode === 'vat') {
        const fVat = b.food - b.foodNet;
        const bevVat = b.beverage - b.beverageNet;
        const othVat = b.other - b.otherNet;
        const totVat = fVat + bevVat + othVat;
        return {
          branchCode: b.branchCode,
          name: b.name,
          displayName: RESTAURANT_DISPLAY_NAMES[b.branchCode] || b.name,
          food: fVat,
          beverage: bevVat,
          other: othVat,
          foodNet: b.foodNet,
          beverageNet: b.beverageNet,
          otherNet: b.otherNet,
          ...baseExtras,
          total: totVat,
          cash: b.cash,
          visa: b.visa,
          cobone: b.cobone,
          cl: b.cl,
        };
      }
      // 'gross' or 'total'
      return {
        branchCode: b.branchCode,
        name: b.name,
        displayName: RESTAURANT_DISPLAY_NAMES[b.branchCode] || b.name,
        food: b.food,
        beverage: b.beverage,
        other: b.other,
        foodNet: b.foodNet,
        beverageNet: b.beverageNet,
        otherNet: b.otherNet,
        ...baseExtras,
        total: b.total,
        cash: b.cash,
        visa: b.visa,
        cobone: b.cobone,
        cl: b.cl,
      };
    };

    const summaryBranches: RestaurantBranchRow[] = Array.from(branchSummaryMap.values())
      .map(transformBranch)
      .sort((a, b) => (sortOrder === 'asc' ? a.total - b.total : b.total - a.total));

    const monthGroups = Array.from(monthMap.entries())
      .map(([monthKey, m]) => {
        const bList: RestaurantBranchRow[] = Array.from(m.branches.values())
          .map(transformBranch)
          .sort((a, b) => b.total - a.total);

        return {
          monthKey,
          monthLabel: monthKey,
          food: bList.reduce((s, b) => s + b.food, 0),
          beverage: bList.reduce((s, b) => s + b.beverage, 0),
          other: bList.reduce((s, b) => s + b.other, 0),
          total: bList.reduce((s, b) => s + b.total, 0),
          cash: bList.reduce((s, b) => s + b.cash, 0),
          visa: bList.reduce((s, b) => s + b.visa, 0),
          cobone: bList.reduce((s, b) => s + b.cobone, 0),
          cl: bList.reduce((s, b) => s + b.cl, 0),
          branches: bList,
        };
      })
      .sort((a, b) => {
        const cmp = a.monthKey.localeCompare(b.monthKey);
        return sortOrder === 'asc' ? cmp : -cmp;
      });

    const dayGroups = Array.from(dayMap.entries())
      .map(([dateKey, d]) => {
        const bList: RestaurantBranchRow[] = Array.from(d.branches.values())
          .map(transformBranch)
          .sort((a, b) => b.total - a.total);

        return {
          date: dateKey,
          food: bList.reduce((s, b) => s + b.food, 0),
          beverage: bList.reduce((s, b) => s + b.beverage, 0),
          other: bList.reduce((s, b) => s + b.other, 0),
          total: bList.reduce((s, b) => s + b.total, 0),
          cash: bList.reduce((s, b) => s + b.cash, 0),
          visa: bList.reduce((s, b) => s + b.visa, 0),
          cobone: bList.reduce((s, b) => s + b.cobone, 0),
          cl: bList.reduce((s, b) => s + b.cl, 0),
          branches: bList,
        };
      })
      .sort((a, b) => {
        const cmp = a.date.localeCompare(b.date);
        return sortOrder === 'asc' ? cmp : -cmp;
      });

    const rawTotalFood = rawTotalFoodScaled / 10000;
    const rawTotalBeverage = rawTotalBeverageScaled / 10000;
    const rawTotalOther = rawTotalOtherScaled / 10000;
    const rawTotalFoodNet = rawTotalFoodNetScaled / 10000;
    const rawTotalBeverageNet = rawTotalBeverageNetScaled / 10000;
    const rawTotalOtherNet = rawTotalOtherNetScaled / 10000;
    const rawTotalSales = rawTotalSalesScaled / 10000;
    const rawTotalCash = rawTotalCashScaled / 10000;
    const rawTotalVisa = rawTotalVisaScaled / 10000;
    const rawTotalCobone = rawTotalCoboneScaled / 10000;
    const rawTotalCL = rawTotalCLScaled / 10000;

    const round2 = (val: number) => Math.round((val + Number.EPSILON) * 100) / 100;
    let grandFood = round2(rawTotalFood);
    let grandBeverage = round2(rawTotalBeverage);
    let grandOther = round2(rawTotalOther);
    let grandTotal = round2(rawTotalSales);
    const grandCash = round2(rawTotalCash);
    const grandVisa = round2(rawTotalVisa);
    const grandCobone = round2(rawTotalCobone);
    const grandCL = round2(rawTotalCL);

    if (calcMode === 'erp') {
      grandFood = round2(rawTotalFoodNet);
      grandBeverage = round2(rawTotalBeverageNet);
      grandOther = round2(rawTotalOtherNet);
      grandTotal = round2(rawTotalSales); // Exact Gross Total
    } else if (calcMode === 'net') {
      grandFood = round2(rawTotalFoodNet);
      grandBeverage = round2(rawTotalBeverageNet);
      grandOther = round2(rawTotalOtherNet);
      grandTotal = round2(rawTotalFoodNet + rawTotalBeverageNet + rawTotalOtherNet);
    } else if (calcMode === 'vat') {
      const vFood = rawTotalFood - rawTotalFoodNet;
      const vBev = rawTotalBeverage - rawTotalBeverageNet;
      const vOth = rawTotalOther - rawTotalOtherNet;
      grandFood = round2(vFood);
      grandBeverage = round2(vBev);
      grandOther = round2(vOth);
      grandTotal = round2(vFood + vBev + vOth);
    }

    const grandService = round2(rawTotalServiceScaled / 10000);
    const grandSalesTax = round2(rawTotalSalesTaxScaled / 10000);
    const grandDiscount = round2(rawTotalDiscountScaled / 10000);
    const grandVodafoneCash = round2(rawTotalVodafoneCashScaled / 10000);
    const grandVariance = round2(rawTotalVarianceScaled / 10000);

    return {
      grandFood,
      grandBeverage,
      grandOther,
      grandService,
      grandSalesTax,
      grandTotal,
      grandCash,
      grandDiscount,
      grandCL,
      grandVisa,
      grandVodafoneCash,
      grandCobone,
      grandVariance,
      summaryBranches,
      monthGroups,
      dayGroups,
    };
  }, [rows, sectorType, calcMode, sortOrder]);

  // 3. Stage 1: Raw Pivot & Grouping
  const aggregatedData = useMemo(() => {
    if (sectorType === 5) {
      return {
        cols: [] as MatrixColumn[],
        dateMap: new Map<string, Map<string, { cash: number; visa: number; cl: number; rawTotal: number }>>(),
        datePaymentMap: new Map<string, { cash: number; visa: number; cl: number; total: number; cashVisa: number }>(),
        dateFbMap: new Map<string, { food: number; beverage: number; other: number; cost: number }>(),
        rawDates: (rows as any[]).map((r) => r.date || r.period),
      };
    }

    const colMap = new Map<string, string>();
    const branchTotals = new Map<string, number>();
    const dateMap = new Map<
      string,
      Map<string, { cash: number; visa: number; cl: number; rawTotal: number }>
    >();
    const datePaymentMap = new Map<
      string,
      { cash: number; visa: number; cl: number; total: number; cashVisa: number }
    >();
    const dateFbMap = new Map<
      string,
      { food: number; beverage: number; other: number; cost: number }
    >();

    rows.forEach((r) => {
      const rawDate = 'date' in r && r.date ? r.date : r.period;
      const dateKey = (rawDate || 'غير محدد').trim();
      let branchKey = String(r.branchCode || '').trim();
      let branchName =
        sectorType === 3
          ? VGAMES_DISPLAY_NAMES[branchKey] || r.name || `لعبة ${branchKey}`
          : sectorType === 2
            ? PAID_RIDES_DISPLAY_NAMES[branchKey] || r.name || `لعبة ${branchKey}`
            : CARAVAN_DISPLAY_NAMES[branchKey] || r.name || `منفذ ${branchKey}`;

      if (sectorType === 6) {
        const bCode = branchKey.toLowerCase();
        const bName = String(r.name || '').trim().toLowerCase();
        const normAr = bName.replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه');

        if (OTH_SECTOR_COLUMNS.some((c) => c.id === bCode) || bCode === 'unmapped') {
          branchKey = bCode;
        } else if (bCode === '120' || normAr.includes('ملاكي') || normAr.includes('تاكس') || (bName.includes('parking') && !bName.includes('bus') && !normAr.includes('باص'))) {
          branchKey = 'parking_private';
        } else if (bName.includes('buses') || normAr.includes('باص') || normAr.includes('اتوبيس') || normAr.includes('ميكروباص')) {
          branchKey = 'parking_buses';
        } else if (bCode.includes('mask') || bName.includes('mask') || normAr.includes('ماسك') || normAr.includes('محمود')) {
          branchKey = 'mask';
        } else if (bCode === '118' || normAr.includes('امانات') || normAr.includes('امانه') || normAr.includes('خزنه') || normAr.includes('خازين') || normAr.includes('لوكر') || bName.includes('lock')) {
          branchKey = 'locker';
        } else if (bName.includes('g.deposit') || normAr.includes('تامين')) {
          branchKey = 'g_deposit';
        } else if (bCode.includes('g_and_r') || bName.includes('g&r') || bName.includes('car ')) {
          branchKey = 'g_and_r';
        } else if (bCode.includes('telephon') || normAr.includes('تليفون') || bName.includes('telephon')) {
          branchKey = 'telephon';
        } else if (bName.includes('net coffee') || normAr.includes('نت كافيه')) {
          branchKey = 'net_coffee';
        }
        const othCol = OTH_SECTOR_COLUMNS.find((c) => c.id === branchKey);
        branchName = othCol ? othCol.header : (r.name || branchKey);
      }

      if (branchKey && !colMap.has(branchKey)) {
        colMap.set(branchKey, branchName);
      }

      const cash = Number(r.cash) || 0;
      const visa = Number(r.visa) || 0;
      const cl = Number(r.creditLine ?? (r as any).cl) || 0;
      const rawTotal = Number(r.total) || 0;
      const itemBaseTotal = Math.abs(cash + visa + cl) > 0.0001 ? (cash + visa + cl) : rawTotal;

      branchTotals.set(branchKey, (branchTotals.get(branchKey) || 0) + itemBaseTotal);

      if (sectorType === 1) {
        const curFb = dateFbMap.get(dateKey) || { food: 0, beverage: 0, other: 0, cost: 0 };
        curFb.food += Number((r as any).food) || 0;
        curFb.beverage += Number((r as any).beverage) || 0;
        curFb.other += Number((r as any).other) || 0;
        curFb.cost += Number((r as any).cost) || 0;
        dateFbMap.set(dateKey, curFb);
      }

      if (
        (r as any).dailyCash !== undefined ||
        (r as any).dailyVisa !== undefined ||
        (r as any).dailyCl !== undefined ||
        (r as any).dailyTotal !== undefined
      ) {
        if (!datePaymentMap.has(dateKey)) {
          const dCash = Number((r as any).dailyCash) || 0;
          const dVisa = Number((r as any).dailyVisa) || 0;
          const dCl = Number((r as any).dailyCl) || 0;
          const dTot = Number((r as any).dailyTotal) || (dCash + dVisa + dCl);
          datePaymentMap.set(dateKey, {
            cash: dCash,
            visa: dVisa,
            cl: dCl,
            total: dTot,
            cashVisa: dCash + dVisa,
          });
        }
      }

      if (!dateMap.has(dateKey)) {
        dateMap.set(
          dateKey,
          new Map<string, { cash: number; visa: number; cl: number; rawTotal: number }>()
        );
      }

      const branchValues = dateMap.get(dateKey)!;

      if (sectorType === 6 && (r as any).values && typeof (r as any).values === 'object') {
        OTH_SECTOR_COLUMNS.forEach((col) => {
          const colVal = Number((r as any).values[col.id]) || 0;
          if (Math.abs(colVal) > 0.0001) {
            const cur = branchValues.get(col.id) || { cash: 0, visa: 0, cl: 0, rawTotal: 0 };
            branchValues.set(col.id, {
              cash: cur.cash + colVal,
              visa: cur.visa,
              cl: cur.cl,
              rawTotal: cur.rawTotal + colVal,
            });
            if (col.id !== branchKey) {
              branchTotals.set(col.id, (branchTotals.get(col.id) || 0) + colVal);
            }
          }
        });
      } else {
        const currentVal = branchValues.get(branchKey) || {
          cash: 0,
          visa: 0,
          cl: 0,
          rawTotal: 0,
        };
        branchValues.set(branchKey, {
          cash: currentVal.cash + cash,
          visa: currentVal.visa + visa,
          cl: currentVal.cl + cl,
          rawTotal: currentVal.rawTotal + itemBaseTotal,
        });
      }
    });

    if (sectorType === 2 && (effectiveRideStatusFilter === 'all' || effectiveRideStatusFilter === 'inactive')) {
      PAID_RIDES_SECTOR_ORDER.forEach((code) => {
        if (!colMap.has(code)) {
          colMap.set(code, PAID_RIDES_DISPLAY_NAMES[code] || `لعبة ${code}`);
        }
      });
    }

    let cols: MatrixColumn[] = Array.from(colMap.entries())
      .map(([branchCode, name]) => ({ branchCode, name }))
      .sort((a, b) => {
        if (sectorType === 4) {
          const idxA = CARAVAN_SECTOR_ORDER.indexOf(a.branchCode);
          const idxB = CARAVAN_SECTOR_ORDER.indexOf(b.branchCode);
          if (idxA !== -1 && idxB !== -1) return idxA - idxB;
          if (idxA !== -1) return -1;
          if (idxB !== -1) return 1;
        }
        if (sectorType === 3) {
          const idxA = VGAMES_SECTOR_ORDER.indexOf(a.branchCode);
          const idxB = VGAMES_SECTOR_ORDER.indexOf(b.branchCode);
          if (idxA !== -1 && idxB !== -1) return idxA - idxB;
          if (idxA !== -1) return -1;
          if (idxB !== -1) return 1;
        }
        if (sectorType === 2) {
          const idxA = PAID_RIDES_SECTOR_ORDER.indexOf(a.branchCode);
          const idxB = PAID_RIDES_SECTOR_ORDER.indexOf(b.branchCode);
          if (idxA !== -1 && idxB !== -1) return idxA - idxB;
          if (idxA !== -1) return -1;
          if (idxB !== -1) return 1;
        }
        const numA = Number(a.branchCode);
        const numB = Number(b.branchCode);
        if (!isNaN(numA) && !isNaN(numB)) {
          return numA - numB;
        }
        return a.branchCode.localeCompare(b.branchCode);
      });

    if (sectorType === 2) {
      cols = cols.filter((c) => PAID_RIDES_SECTOR_ORDER.includes(c.branchCode));
      if (effectiveRideStatusFilter === 'active') {
        cols = cols.filter((c) => {
          const isInactiveListed = PAID_RIDES_INACTIVE_CODES.has(c.branchCode);
          const hasRev = (branchTotals.get(c.branchCode) || 0) > 0;
          return hasRev && !isInactiveListed;
        });
      } else if (effectiveRideStatusFilter === 'inactive') {
        cols = cols.filter((c) => {
          const isInactiveListed = PAID_RIDES_INACTIVE_CODES.has(c.branchCode);
          const hasRev = (branchTotals.get(c.branchCode) || 0) > 0;
          return isInactiveListed || !hasRev;
        });
      }
    }

    if (sectorType === 6) {
      cols = OTH_SECTOR_COLUMNS.map((c) => ({
        branchCode: c.id,
        name: c.header,
      }));
      if ((branchTotals.get('unmapped') || 0) > 0.0001) {
        cols.push({ branchCode: 'unmapped', name: 'Unmapped' });
      }
      if (effectiveRideStatusFilter === 'active') {
        cols = cols.filter((c) => (branchTotals.get(c.branchCode) || 0) > 0.0001);
      }
    }

    return {
      cols,
      dateMap,
      datePaymentMap,
      dateFbMap,
      rawDates: Array.from(dateMap.keys()),
    };
  }, [rows, sectorType, effectiveRideStatusFilter]);

  // 4. Stage 2: Dynamic Metric Projection & Aggregate Totals
  const {
    columns,
    matrixRows,
    columnTotals,
    grandTotal,
    grandCash,
    grandVisa,
    grandCoupons,
    grandCashVisa,
    grandFood,
    grandBeverage,
    grandOther,
    grandCost,
  } = useMemo(() => {
    if (sectorType === 5) {
      const GATE_BLENDED_VAT_RATE =
        (0.515 * 0.14) / 1.14 + (0.285 * 0.05) / 1.05;
      const r2 = (val: number) => Math.round((val + Number.EPSILON) * 100) / 100;
      const applyGateCalcMode = (
        grossAmount: number,
        vatRatio: number,
        mode: CalcMode
      ) => {
        const gross = r2(Number(grossAmount) || 0);
        if (mode === 'vat') return r2(gross * vatRatio);
        if (mode === 'net') return r2(gross - r2(gross * vatRatio));
        return gross;
      };

      const sortedRows = [...(rows as any[])]
        .sort((a, b) => {
          const dateA = a.date || a.period || '';
          const dateB = b.date || b.period || '';
          const cmp = dateA.localeCompare(dateB);
          return sortOrder === 'asc' ? cmp : -cmp;
        })
        .map((r) => {
          if (calcMode !== 'net' && calcMode !== 'vat') return r;

          const rowGross = Number(r.totalTicketRev) || 0;
          const rowVat = Number(r.totalVat);
          const vatRatio =
            rowGross > 0 && Number.isFinite(rowVat) && rowVat >= 0
              ? rowVat / rowGross
              : GATE_BLENDED_VAT_RATE;

          return {
            ...r,
            silverRev: applyGateCalcMode(r.silverRev, vatRatio, calcMode),
            goldenRev: applyGateCalcMode(r.goldenRev, vatRatio, calcMode),
            silverComboRev: applyGateCalcMode(r.silverComboRev, vatRatio, calcMode),
            familyRev: applyGateCalcMode(r.familyRev, vatRatio, calcMode),
            smRev: applyGateCalcMode(r.smRev, vatRatio, calcMode),
            promoRev: applyGateCalcMode(r.promoRev, vatRatio, calcMode),
            bgRev: applyGateCalcMode(r.bgRev, vatRatio, calcMode),
            totalTicketRev: applyGateCalcMode(r.totalTicketRev, vatRatio, calcMode),
            grr: applyGateCalcMode(r.grr, vatRatio, calcMode),
            cash: applyGateCalcMode(r.cash, vatRatio, calcMode),
            visa: applyGateCalcMode(r.visa, vatRatio, calcMode),
            cl: applyGateCalcMode(r.cl, vatRatio, calcMode),
          };
        });

      let rawOverallTotalScaled = 0;
      let rawOverallNetScaled = 0;
      let rawOverallVatScaled = 0;
      let rawOverallCashScaled = 0;
      let rawOverallVisaScaled = 0;
      let rawOverallCouponsScaled = 0;

      sortedRows.forEach((r) => {
        rawOverallTotalScaled += Math.round((Number(r.totalTicketRev) || 0) * 10000);
        rawOverallNetScaled += Math.round((Number(r.netRevenue) || 0) * 10000);
        rawOverallVatScaled += Math.round((Number(r.totalVat) || 0) * 10000);
        rawOverallCashScaled += Math.round((Number(r.cash) || 0) * 10000);
        rawOverallVisaScaled += Math.round((Number(r.visa) || 0) * 10000);
        rawOverallCouponsScaled += Math.round((Number(r.cl) || 0) * 10000);
      });

      const rawOverallTotal = rawOverallTotalScaled / 10000;
      const rawOverallNet = rawOverallNetScaled / 10000;
      const rawOverallVat = rawOverallVatScaled / 10000;
      const rawOverallCash = rawOverallCashScaled / 10000;
      const rawOverallVisa = rawOverallVisaScaled / 10000;
      const rawOverallCoupons = rawOverallCouponsScaled / 10000;

      const selectedGrandTotal =
        calcMode === 'net'
          ? rawOverallNet
          : calcMode === 'vat'
            ? rawOverallVat
            : rawOverallTotal;

      return {
        columns: [] as MatrixColumn[],
        matrixRows: sortedRows,
        columnTotals: {} as Record<string, number>,
        grandTotal: r2(selectedGrandTotal),
        grandCash: r2(rawOverallCash),
        grandVisa: r2(rawOverallVisa),
        grandCoupons: r2(rawOverallCoupons),
        grandCashVisa: r2(rawOverallCash + rawOverallVisa),
        grandFood: 0,
        grandBeverage: 0,
        grandOther: 0,
        grandCost: 0,
      };
    }

    const { cols, dateMap, datePaymentMap, dateFbMap, rawDates } = aggregatedData;

    const dates = [...rawDates].sort((a, b) => {
      const cmp = a.localeCompare(b);
      return sortOrder === 'asc' ? cmp : -cmp;
    });

    const rawColTotalsScaled: Record<string, number> = {};
    cols.forEach((c) => {
      rawColTotalsScaled[c.branchCode] = 0;
    });

    let rawOverallTotalScaled = 0;
    let rawOverallCashScaled = 0;
    let rawOverallVisaScaled = 0;
    let rawOverallCouponsScaled = 0;
    let rawOverallFoodScaled = 0;
    let rawOverallBeverageScaled = 0;
    let rawOverallOtherScaled = 0;
    let rawOverallCostScaled = 0;

    const applyCalcMode = (val: number, mode: CalcMode) => {
      if (mode === 'net') return val / 1.14;
      if (mode === 'vat') return val - val / 1.14;
      return val;
    };

    const mRows = dates.map((date) => {
      const branchValues = dateMap.get(date);
      const values: Record<string, number> = {};
      let rawDailyTotal = 0;
      let rawDailyCash = 0;
      let rawDailyVisa = 0;
      let rawDailyCoupons = 0;

      cols.forEach((col) => {
        const item = branchValues?.get(col.branchCode) || {
          cash: 0,
          visa: 0,
          cl: 0,
          rawTotal: 0,
        };

        const itemCash = item.cash;
        const itemVisa = item.visa;
        const itemCl = item.cl;
        const itemBaseTotal =
          Math.abs(itemCash + itemVisa + itemCl) > 0.0001
            ? itemCash + itemVisa + itemCl
            : item.rawTotal;

        const val = applyCalcMode(itemBaseTotal, calcMode);

        values[col.branchCode] = val;
        rawDailyTotal += itemBaseTotal;
        if (!datePaymentMap.has(date)) {
          rawDailyCash += itemCash;
          rawDailyVisa += itemVisa;
          rawDailyCoupons += itemCl;
        }

        rawColTotalsScaled[col.branchCode] = (rawColTotalsScaled[col.branchCode] || 0) + Math.round(itemBaseTotal * 10000);
      });

      if (datePaymentMap.has(date)) {
        const dPay = datePaymentMap.get(date)!;
        rawDailyCash = dPay.cash;
        rawDailyVisa = dPay.visa;
        rawDailyCoupons = dPay.cl;
      }

      if (sectorType === 6) {
        const rawValOf = (k: string) => {
          const it = branchValues?.get(k);
          if (!it) return 0;
          const sumPay = it.cash + it.visa + it.cl;
          return Math.abs(sumPay) > 0.0001 ? sumPay : it.rawTotal;
        };

        if (datePaymentMap.has(date)) {
          const dPay = datePaymentMap.get(date)!;
          rawDailyCash = dPay.cash;
          rawDailyVisa = dPay.visa;
          rawDailyCoupons = dPay.cl;
        } else {
          rawDailyCash =
            rawValOf('parking_private') +
            rawValOf('parking_buses') +
            rawValOf('mask') +
            rawValOf('telephon') +
            rawValOf('g_and_r') +
            rawValOf('net_coffee') +
            rawValOf('locker') +
            rawValOf('unmapped');
          rawDailyCoupons = rawValOf('tel_accrual') + rawValOf('sh_ov');
          rawDailyVisa = 0;
        }
      }

      const rowTotal = applyCalcMode(rawDailyTotal, calcMode);
      const rowCash = applyCalcMode(rawDailyCash, calcMode);
      const rowVisa = applyCalcMode(rawDailyVisa, calcMode);
      const rowCoupons = applyCalcMode(rawDailyCoupons, calcMode);
      const rowCashVisa = rowCash + rowVisa;

      rawOverallTotalScaled += Math.round(rawDailyTotal * 10000);
      rawOverallCashScaled += Math.round(rawDailyCash * 10000);
      rawOverallVisaScaled += Math.round(rawDailyVisa * 10000);
      rawOverallCouponsScaled += Math.round(rawDailyCoupons * 10000);

      const fb = dateFbMap?.get(date) || { food: 0, beverage: 0, other: 0, cost: 0 };
      const rowFood = applyCalcMode(fb.food, calcMode);
      const rowBeverage = applyCalcMode(fb.beverage, calcMode);
      const rowOther = applyCalcMode(fb.other, calcMode);
      const rowCost = applyCalcMode(fb.cost, calcMode);

      rawOverallFoodScaled += Math.round(fb.food * 10000);
      rawOverallBeverageScaled += Math.round(fb.beverage * 10000);
      rawOverallOtherScaled += Math.round(fb.other * 10000);
      rawOverallCostScaled += Math.round(fb.cost * 10000);

      return {
        date,
        values,
        rowTotal,
        rowCash,
        rowVisa,
        rowCoupons,
        rowCashVisa,
        food: rowFood,
        beverage: rowBeverage,
        other: rowOther,
        cost: rowCost,
      };
    });

    const r2 = (val: number) => Math.round((val + Number.EPSILON) * 100) / 100;

    const colTotalsAcc: Record<string, number> = {};
    cols.forEach((c) => {
      const rawColTot = (rawColTotalsScaled[c.branchCode] || 0) / 10000;
      colTotalsAcc[c.branchCode] = r2(applyCalcMode(rawColTot, calcMode));
    });

    const rawOverallTotal = rawOverallTotalScaled / 10000;
    const rawOverallCash = rawOverallCashScaled / 10000;
    const rawOverallVisa = rawOverallVisaScaled / 10000;
    const rawOverallCoupons = rawOverallCouponsScaled / 10000;
    const rawOverallFood = rawOverallFoodScaled / 10000;
    const rawOverallBeverage = rawOverallBeverageScaled / 10000;
    const rawOverallOther = rawOverallOtherScaled / 10000;
    const rawOverallCost = rawOverallCostScaled / 10000;

    const grandTotalVal = r2(applyCalcMode(rawOverallTotal, calcMode));
    const grandCashVal = r2(applyCalcMode(rawOverallCash, calcMode));
    const grandVisaVal = r2(applyCalcMode(rawOverallVisa, calcMode));
    const grandCouponsVal = r2(applyCalcMode(rawOverallCoupons, calcMode));
    const grandCashVisaVal = r2(grandCashVal + grandVisaVal);

    return {
      columns: cols,
      matrixRows: mRows,
      columnTotals: colTotalsAcc,
      grandTotal: grandTotalVal,
      grandCash: grandCashVal,
      grandVisa: grandVisaVal,
      grandCoupons: grandCouponsVal,
      grandCashVisa: grandCashVisaVal,
      grandFood: r2(applyCalcMode(rawOverallFood, calcMode)),
      grandBeverage: r2(applyCalcMode(rawOverallBeverage, calcMode)),
      grandOther: r2(applyCalcMode(rawOverallOther, calcMode)),
      grandCost: r2(applyCalcMode(rawOverallCost, calcMode)),
    };
  }, [aggregatedData, sortOrder, calcMode, rows, sectorType]);

  // 5. Gate Totals (Type 5)
  const gateTotals = useMemo(() => {
    if (sectorType !== 5) return null;
    let silverRevScaled = 0, goldenRevScaled = 0, silverComboRevScaled = 0, familyRevScaled = 0;
    let smRevScaled = 0, promoRevScaled = 0, bgRevScaled = 0;
    let totalTicketRevScaled = 0, grrScaled = 0, cashScaled = 0, visaScaled = 0, clScaled = 0;
    let entranceGrossScaled = 0, theaterGrossScaled = 0, taftafGrossScaled = 0;
    let totalVatScaled = 0, netRevenueScaled = 0;
    let stdEntranceGrossScaled = 0, stdTheaterGrossScaled = 0, stdTaftafGrossScaled = 0;
    let stdTotalVatScaled = 0, stdNetRevenueScaled = 0;
    let silverSold = 0, goldenSold = 0, silverComboSold = 0, familySold = 0;
    let smSold = 0, smFree = 0, promoSold = 0, bgVouchers = 0;
    let totalTicketSold = 0, totalFree = 0;

    matrixRows.forEach((r: any) => {
      silverRevScaled += Math.round((Number(r.silverRev) || 0) * 10000);
      silverSold += Number(r.silverSold) || 0;
      goldenRevScaled += Math.round((Number(r.goldenRev) || 0) * 10000);
      goldenSold += Number(r.goldenSold) || 0;
      silverComboRevScaled += Math.round((Number(r.silverComboRev) || 0) * 10000);
      silverComboSold += Number(r.silverComboSold) || 0;
      familyRevScaled += Math.round((Number(r.familyRev) || 0) * 10000);
      familySold += Number(r.familySold) || 0;
      smRevScaled += Math.round((Number(r.smRev) || 0) * 10000);
      smSold += Number(r.smSold) || 0;
      smFree += Number(r.smFree) || 0;
      promoRevScaled += Math.round((Number(r.promoRev) || 0) * 10000);
      promoSold += Number(r.promoSold) || 0;
      bgRevScaled += Math.round((Number(r.bgRev) || 0) * 10000);
      bgVouchers += Number(r.bgVouchers || (r.bgRev > 0 ? 1 : 0)) || 0;
      totalTicketRevScaled += Math.round((Number(r.totalTicketRev) || 0) * 10000);
      totalTicketSold += Number(r.totalTicketSold) || 0;
      totalFree += Number(r.totalFree) || 0;
      grrScaled += Math.round((Number(r.grr) || 0) * 10000);
      cashScaled += Math.round((Number(r.cash) || 0) * 10000);
      visaScaled += Math.round((Number(r.visa) || 0) * 10000);
      clScaled += Math.round((Number(r.cl) || 0) * 10000);
      entranceGrossScaled += Math.round((Number(r.entranceGross) || 0) * 10000);
      theaterGrossScaled += Math.round((Number(r.theaterGross) || 0) * 10000);
      taftafGrossScaled += Math.round((Number(r.taftafGross) || 0) * 10000);
      totalVatScaled += Math.round((Number(r.totalVat) || 0) * 10000);
      netRevenueScaled += Math.round((Number(r.netRevenue) || 0) * 10000);
      stdEntranceGrossScaled += Math.round((Number(r.stdEntranceGross) || 0) * 10000);
      stdTheaterGrossScaled += Math.round((Number(r.stdTheaterGross) || 0) * 10000);
      stdTaftafGrossScaled += Math.round((Number(r.stdTaftafGross) || 0) * 10000);
      stdTotalVatScaled += Math.round((Number(r.stdTotalVat) || 0) * 10000);
      stdNetRevenueScaled += Math.round((Number(r.stdNetRevenue) || 0) * 10000);
    });

    const r2 = (scaled: number) => Math.round(((scaled / 10000) + Number.EPSILON) * 100) / 100;

    return {
      silverRev: r2(silverRevScaled), silverSold,
      goldenRev: r2(goldenRevScaled), goldenSold,
      silverComboRev: r2(silverComboRevScaled), silverComboSold,
      familyRev: r2(familyRevScaled), familySold,
      smRev: r2(smRevScaled), smSold, smFree,
      promoRev: r2(promoRevScaled), promoSold,
      bgRev: r2(bgRevScaled), bgVouchers,
      totalTicketRev: r2(totalTicketRevScaled), totalTicketSold, totalFree,
      grr: r2(grrScaled),
      cash: r2(cashScaled), visa: r2(visaScaled), cl: r2(clScaled),
      entranceGross: r2(entranceGrossScaled), theaterGross: r2(theaterGrossScaled), taftafGross: r2(taftafGrossScaled),
      totalVat: r2(totalVatScaled), netRevenue: r2(netRevenueScaled),
      stdEntranceGross: r2(stdEntranceGrossScaled), stdTheaterGross: r2(stdTheaterGrossScaled), stdTaftafGross: r2(stdTaftafGrossScaled),
      stdTotalVat: r2(stdTotalVatScaled), stdNetRevenue: r2(stdNetRevenueScaled),
    };
  }, [matrixRows, sectorType]);

  // 6. Header Groups for Type 6 (OTH)
  const othHeaderGroups = useMemo(() => {
    if (sectorType !== 6) return [];
    const groups: {
      parentHeader: string | null;
      colSpan: number;
      subColumns: OthColumnDef[];
    }[] = [];

    let currentGroup: {
      parentHeader: string | null;
      colSpan: number;
      subColumns: OthColumnDef[];
    } | null = null;

    columns.forEach((col) => {
      const othDef = OTH_SECTOR_COLUMNS.find((c) => c.id === col.branchCode);
      const parentHeader = othDef?.parentHeader ?? null;

      if (parentHeader) {
        if (currentGroup && currentGroup.parentHeader === parentHeader) {
          currentGroup.colSpan++;
          currentGroup.subColumns.push(othDef!);
        } else {
          currentGroup = {
            parentHeader,
            colSpan: 1,
            subColumns: [othDef!],
          };
          groups.push(currentGroup);
        }
      } else {
        currentGroup = {
          parentHeader: null,
          colSpan: 1,
          subColumns: [othDef || { id: col.branchCode, header: col.name, parentHeader: null, width: 16 }],
        };
        groups.push(currentGroup);
      }
    });

    return groups;
  }, [sectorType, columns]);

  const isTwoRowHeader =
    sectorType === 5 ||
    (sectorType === 6 && othHeaderGroups.some((g) => g.parentHeader !== null));

  const restaurantColumns = useMemo<RestaurantBranchRow[]>(() => {
    if (!isRestaurants || !restaurantData) return [];
    let list = restaurantData.summaryBranches.filter(
      (b) =>
        b.branchCode !== '14' &&
        !b.displayName.includes('كانتين') &&
        !b.displayName.toLowerCase().includes('canteen') &&
        !b.displayName.toLowerCase().includes('touky')
    );
    if (effectiveRideStatusFilter === 'active') {
      list = list.filter((b) => Math.abs(b.total) > 0.0001);
    }
    return list;
  }, [isRestaurants, restaurantData, effectiveRideStatusFilter]);

  const totalTableCols = useMemo(() => {
    if (isRestaurants) {
      return 14;
    }
    if (sectorType === 5) {
      return 29;
    }
    if (sectorType === 6) {
      return 1 + columns.length + 5;
    }
    const outletsCount = columns.length;
    return 1 + outletsCount + (calcMode === 'vat' ? 1 : 4);
  }, [columns, calcMode, isRestaurants, sectorType, restaurantColumns.length]);

  return {
    isRestaurants,
    effectiveGranularity,
    restaurantData,
    restaurantColumns,
    columns,
    matrixRows,
    columnTotals,
    grandTotal,
    grandCash,
    grandVisa,
    grandCobone: isRestaurants ? (restaurantData?.grandCobone || 0) : 0,
    grandService: isRestaurants ? (restaurantData?.grandService || 0) : 0,
    grandSalesTax: isRestaurants ? (restaurantData?.grandSalesTax || 0) : 0,
    grandDiscount: isRestaurants ? (restaurantData?.grandDiscount || 0) : 0,
    grandVodafoneCash: isRestaurants ? (restaurantData?.grandVodafoneCash || 0) : 0,
    grandVariance: isRestaurants ? (restaurantData?.grandVariance || 0) : 0,
    grandCoupons,
    grandCashVisa,
    grandFood,
    grandBeverage,
    grandOther,
    grandCost,
    gateTotals,
    othHeaderGroups,
    isTwoRowHeader,
    totalTableCols,
  };
}
