/**
 * taxService.ts
 * บริการคำนวณและประเมินภาษีดอกเบี้ยเงินฝากธนาคารตามเกณฑ์ของกรมสรรพากร (เกณฑ์ยกเว้น 20,000 บาท/ปี)
 */

import { getLocalDateString, parseLocalDateParts } from '../utils/dateUtils';
import { translate, getLocaleCode } from '../i18n/core';
import { supabase } from '../lib/supabase';
import { getAssetSector } from './sectorService';

export const THAI_SAVINGS_TAX_FREE_LIMIT = 20000; // เกณฑ์ยกเว้นภาษีดอกเบี้ยเงินฝากออมทรัพย์ 20,000 บาทต่อปี
export const THAI_WITHHOLDING_TAX_RATE = 0.15; // อัตราภาษีหัก ณ ที่จ่าย 15%

export interface CashTaxEvaluation {
  depositAmount: number;
  interestRate: number;
  annualGrossInterest: number;
  isExceededLimit: boolean;
  suggestedTaxRatePercent: number; // 0 หรือ 15
  annualTaxAmount: number;
  annualNetInterest: number;
  remainingLimit: number;
  isFixedDeposit: boolean;
  explanation: string;
}

/**
 * คำนวณดอกเบี้ยรายปีจากเงินต้นและอัตราดอกเบี้ย
 */
export const calculateAnnualGrossInterest = (
  depositAmount: number,
  interestRatePercent: number
): number => {
  if (isNaN(depositAmount) || depositAmount <= 0 || isNaN(interestRatePercent) || interestRatePercent <= 0) {
    return 0;
  }
  return (depositAmount * interestRatePercent) / 100;
};

/**
 * ประเมินสถานะภาษีดอกเบี้ยเงินฝากสำหรับบัญชีเดียว
 */
export const evaluateCashTax = (
  depositAmount: number,
  interestRatePercent: number,
  segmentId: string = 'DigitalSavings',
  existingPortfolioInterest: number = 0
): CashTaxEvaluation => {
  const gross = calculateAnnualGrossInterest(depositAmount, interestRatePercent);
  const isFixedDeposit = segmentId === 'FixedDeposit';

  // กรณีเงินฝากประจำ: ปกติถูกหัก 15% ตั้งแต่บาทแรก เว้นแต่เป็นเงินฝากประจำปลอดภาษี 24/36 เดือน
  if (isFixedDeposit) {
    const taxAmount = gross * THAI_WITHHOLDING_TAX_RATE;
    return {
      depositAmount,
      interestRate: interestRatePercent,
      annualGrossInterest: gross,
      isExceededLimit: true,
      suggestedTaxRatePercent: 15,
      annualTaxAmount: taxAmount,
      annualNetInterest: gross - taxAmount,
      remainingLimit: 0,
      isFixedDeposit: true,
      explanation: translate('services.taxFixedExp'),
    };
  }

  // กรณีเงินฝากออมทรัพย์ทั่วไป และเงินฝากดิจิทัล (Digital Savings & Regular Savings)
  const totalCombinedInterest = gross + existingPortfolioInterest;
  const isExceeded = totalCombinedInterest > THAI_SAVINGS_TAX_FREE_LIMIT;

  if (isExceeded) {
    const taxAmount = gross * THAI_WITHHOLDING_TAX_RATE;
    const locale = getLocaleCode();
    const formattedGross = gross.toLocaleString(locale, { maximumFractionDigits: 2 });
    const formattedTotal = totalCombinedInterest.toLocaleString(locale, { maximumFractionDigits: 2 });
    const explanation = existingPortfolioInterest > 0 && gross <= THAI_SAVINGS_TAX_FREE_LIMIT
      ? translate('services.taxExceededPortfolioExp', { gross: formattedGross, total: formattedTotal })
      : translate('services.taxExceededSingleExp', { gross: formattedGross });

    return {
      depositAmount,
      interestRate: interestRatePercent,
      annualGrossInterest: gross,
      isExceededLimit: true,
      suggestedTaxRatePercent: 15,
      annualTaxAmount: taxAmount,
      annualNetInterest: gross - taxAmount,
      remainingLimit: 0,
      isFixedDeposit: false,
      explanation,
    };
  }

  // ไม่เกิน 20,000 บาท -> ได้รับยกเว้นภาษี (0%)
  const remaining = Math.max(0, THAI_SAVINGS_TAX_FREE_LIMIT - totalCombinedInterest);
  const formattedGross = gross.toLocaleString(getLocaleCode(), { maximumFractionDigits: 2 });
  return {
    depositAmount,
    interestRate: interestRatePercent,
    annualGrossInterest: gross,
    isExceededLimit: false,
    suggestedTaxRatePercent: 0,
    annualTaxAmount: 0,
    annualNetInterest: gross,
    remainingLimit: remaining,
    isFixedDeposit: false,
    explanation: translate('services.taxFreeExp', { gross: formattedGross }),
  };
};

/**
 * คำนวณสรุปโควตาดอกเบี้ยรวมทั้งพอร์ตสำหรับแสดงผลใน Category Breakdown Modal
 */
export interface PortfolioCashTaxSummary {
  totalDepositAmount: number;
  totalAnnualGrossInterest: number;
  savingsGrossInterest: number;
  totalAnnualTax: number;
  totalAnnualNetInterest: number;
  limitAmount: number;
  quotaUsedPercent: number;
  remainingQuota: number;
  isExceededLimit: boolean;
  savingsCount: number;
  fixedCount: number;
}

export const calculatePortfolioCashTaxSummary = (
  cashAssets: { depositAmount: number; interestRate: number; segmentId: string; taxRate: number }[]
): PortfolioCashTaxSummary => {
  let totalDepositAmount = 0;
  let totalAnnualGrossInterest = 0;
  let totalAnnualTax = 0;
  let totalAnnualNetInterest = 0;
  let savingsGrossInterest = 0;
  let savingsCount = 0;
  let fixedCount = 0;

  cashAssets.forEach((item) => {
    totalDepositAmount += item.depositAmount;
    const gross = (item.depositAmount * item.interestRate) / 100;
    totalAnnualGrossInterest += gross;

    if (item.segmentId === 'FixedDeposit') {
      fixedCount += 1;
    } else {
      savingsCount += 1;
      savingsGrossInterest += gross;
    }

    const tax = gross * (item.taxRate || 0);
    totalAnnualTax += tax;
    totalAnnualNetInterest += gross - tax;
  });

  const isExceededLimit = savingsGrossInterest > THAI_SAVINGS_TAX_FREE_LIMIT;
  const quotaUsedPercent = Math.min(
    100,
    THAI_SAVINGS_TAX_FREE_LIMIT > 0 ? (savingsGrossInterest / THAI_SAVINGS_TAX_FREE_LIMIT) * 100 : 0
  );
  const remainingQuota = Math.max(0, THAI_SAVINGS_TAX_FREE_LIMIT - savingsGrossInterest);

  return {
    totalDepositAmount,
    totalAnnualGrossInterest,
    savingsGrossInterest,
    totalAnnualTax,
    totalAnnualNetInterest,
    limitAmount: THAI_SAVINGS_TAX_FREE_LIMIT,
    quotaUsedPercent,
    remainingQuota,
    isExceededLimit,
    savingsCount,
    fixedCount,
  };
};

/**
 * คำนวณอัตราดอกเบี้ยต่อปี (%) ของบัญชีเงินฝากจากตารางงวด (ไม่ใช้ asset.current_price ที่เก็บเป็น 1.0000 บาท)
 */
export const getCashAnnualRatePercent = (
  schedules: { dpu?: number | string; xd_date?: string | null }[],
  fallbackRatePercent: number = 1.5
): number => {
  if (!schedules || schedules.length === 0) return fallbackRatePercent;
  const freq = detectCashFrequency(schedules.map((s) => s.xd_date));
  const divisor = freq === 'MONTHLY' ? 12 : freq === 'SEMI_ANNUAL' ? 2 : 1;
  const validScheds = schedules.filter((s) => Number(s.dpu) > 0);
  if (validScheds.length === 0) return fallbackRatePercent;
  const latestDpu = Number(validScheds[validScheds.length - 1].dpu);
  return Number((latestDpu * divisor * 100).toFixed(4));
};

/**
 * สร้างรายการงวดจ่ายดอกเบี้ยเงินฝากล่วงหน้าครอบคลุมอย่างน้อย 12 เดือนข้างหน้า
 * นับตั้งแต่วันฝาก (ไม่สร้างงวดย้อนหลังก่อนวันฝาก และรองรับการเปิดบัญชีช่วงปลายปี)
 */
export const buildCashScheduleRows = (
  assetId: string,
  annualInterestRatePercent: number,
  frequency: 'MONTHLY' | 'SEMI_ANNUAL' | 'ANNUAL' = 'SEMI_ANNUAL',
  referenceDateStr?: string
): { asset_id: string; dpu: number; xd_date: string; is_projected: boolean }[] => {
  if (isNaN(annualInterestRatePercent) || annualInterestRatePercent <= 0) return [];

  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const parsedRef = parseLocalDateParts(referenceDateStr);
  const startDate = parsedRef || today;
  const startDateStr = getLocalDateString(startDate);
  const startYear = startDate.getFullYear();
  const endYear = Math.max(startYear, today.getFullYear()) + 1;

  const oneYearFromToday = new Date(today);
  oneYearFromToday.setMonth(oneYearFromToday.getMonth() + 13);
  const horizonStr = getLocalDateString(oneYearFromToday);

  const annualDpu = annualInterestRatePercent / 100;
  const divisor = frequency === 'MONTHLY' ? 12 : frequency === 'SEMI_ANNUAL' ? 2 : 1;
  const dpu = Number((annualDpu / divisor).toFixed(6));

  const candidateDates: string[] = [];
  if (frequency === 'MONTHLY') {
    for (let yr = startYear; yr <= endYear; yr++) {
      for (let m = 0; m < 12; m++) {
        candidateDates.push(getLocalDateString(new Date(yr, m, 28)));
      }
    }
  } else if (frequency === 'SEMI_ANNUAL') {
    for (let yr = startYear; yr <= endYear; yr++) {
      candidateDates.push(`${yr}-06-30`, `${yr}-12-31`);
    }
  } else {
    for (let yr = startYear; yr <= endYear; yr++) {
      candidateDates.push(`${yr}-12-31`);
    }
  }

  const todayStr = getLocalDateString(today);
  const filtered = candidateDates.filter((d) => {
    if (d <= startDateStr) return false;
    if (frequency === 'ANNUAL') {
      // Ensure at least the next annual cycle is included even if > 13 months from today
      return d <= horizonStr || d <= `${today.getFullYear() + 1}-12-31`;
    }
    return d <= horizonStr;
  });

  // Fallback: guarantee at least one upcoming date after todayStr
  if (filtered.length === 0) {
    const nextValid = candidateDates.find((d) => d > todayStr);
    if (nextValid) filtered.push(nextValid);
  }

  return filtered.map((xd_date) => ({
    asset_id: assetId,
    dpu,
    xd_date,
    is_projected: true,
  }));
};

/**
 * ดึงยอดดอกเบี้ยต่อปีรวมของบัญชีออมทรัพย์เดิมในพอร์ต (ไม่รวม FixedDeposit และไม่รวมบัญชีที่กำลังแก้ไข/ฝากเพิ่ม)
 * เพื่อประเมินเกณฑ์ยกเว้นภาษี 20,000 บาท/ปี ให้สอดคล้องกับเกณฑ์กรมสรรพากร
 */
export const fetchExistingPortfolioSavingsInterest = async (
  excludeAssetId?: string
): Promise<number> => {
  try {
    const { data: cashAssets, error } = await supabase
      .from('view_asset_summary')
      .select('id, symbol, net_shares, market_value, is_archived')
      .eq('asset_type', 'CASH');

    if (error || !cashAssets || cashAssets.length === 0) return 0;

    const activeCash = cashAssets.filter(
      (a: any) => !a.is_archived && a.id && a.id !== excludeAssetId
    );
    if (activeCash.length === 0) return 0;

    const ids = activeCash.map((a: any) => a.id);
    const { data: schedules } = await supabase
      .from('dividend_schedules')
      .select('asset_id, dpu, xd_date')
      .in('asset_id', ids);

    let totalSavingsInterest = 0;
    for (const a of activeCash) {
      const sector = await getAssetSector(a.id, a.symbol, 'CASH');
      if (sector === 'FixedDeposit') continue;
      const principal = Number(a.net_shares ?? a.market_value) || 0;
      if (principal <= 0) continue;
      const assetScheds = (schedules || []).filter((s: any) => s.asset_id === a.id);
      const ratePct = getCashAnnualRatePercent(assetScheds, 1.5);
      totalSavingsInterest += calculateAnnualGrossInterest(principal, ratePct);
    }

    return totalSavingsInterest;
  } catch {
    return 0;
  }
};

/**
 * โครงสร้างข้อมูลรายละเอียดรอบการจ่ายดอกเบี้ยและจำนวนวันคำนวณจริง (Daily Accrual / Pro-Rata)
 */
export interface CashPayoutCycleInfo {
  cycleStartDate: string;
  cycleEndDate: string;
  daysInCycle: number;
  daysHeld: number;
  isPartialCycle: boolean;
  daysLabel: string;
}

/**
 * คำนวณวันเริ่มต้นรอบการจ่ายดอกเบี้ยตามความถี่ของบัญชี
 */
function getCashCycleStartDate(
  schedDate: Date,
  frequency: 'MONTHLY' | 'SEMI_ANNUAL' | 'ANNUAL'
): Date {
  const schedYear = schedDate.getFullYear();
  const schedMonth = schedDate.getMonth();

  if (frequency === 'SEMI_ANNUAL') {
    return schedMonth <= 5 ? new Date(schedYear, 0, 1) : new Date(schedYear, 6, 1);
  }
  if (frequency === 'MONTHLY') {
    return schedMonth === 0 ? new Date(schedYear - 1, 11, 28) : new Date(schedYear, schedMonth - 1, 28);
  }
  return new Date(schedYear, 0, 1);
}

/**
 * คำนวณช่วงรอบการจ่ายดอกเบี้ย (Cycle Period) และจำนวนวันจริงที่ฝาก
 */
export const calculateCashCycleInfo = (
  depositDateStr: string,
  scheduleDateStr: string,
  frequency: 'MONTHLY' | 'SEMI_ANNUAL' | 'ANNUAL' = 'SEMI_ANNUAL'
): CashPayoutCycleInfo => {
  const [sY, sM, sD] = (scheduleDateStr || '').split('T')[0].split('-').map(Number);
  const schedDate = new Date(sY, (sM || 1) - 1, sD || 1);
  const [dY, dM, dD] = (depositDateStr || '').split('T')[0].split('-').map(Number);
  const depDate = new Date(dY, (dM || 1) - 1, dD || 1);

  const cycleStart = getCashCycleStartDate(schedDate, frequency);

  const msPerDay = 1000 * 60 * 60 * 24;
  const cycleDays = Math.max(1, Math.round((schedDate.getTime() - cycleStart.getTime()) / msPerDay));

  // If deposit happened after cycleStart, it is a partial first cycle!
  if (depDate > cycleStart) {
    const diffTime = schedDate.getTime() - depDate.getTime();
    const daysHeld = Math.max(0, Math.round(diffTime / msPerDay));
    return {
      cycleStartDate: getLocalDateString(cycleStart),
      cycleEndDate: scheduleDateStr,
      daysInCycle: cycleDays,
      daysHeld,
      isPartialCycle: true,
      daysLabel: translate('services.cashDaysHeld', { days: daysHeld }),
    };
  }

  // Full standard cycle
  return {
    cycleStartDate: getLocalDateString(cycleStart),
    cycleEndDate: scheduleDateStr,
    daysInCycle: cycleDays,
    daysHeld: cycleDays,
    isPartialCycle: false,
    daysLabel: translate('services.cashFullCycle'),
  };
};

/**
 * คำนวณดอกเบี้ยรับสำหรับงวดนั้น ๆ รองรับทั้งรอบเต็มและรอบเฉลี่ยตามวันจริง (Pro-Rata / Daily Accrual)
 */
export interface ScheduleCashPayoutResult {
  grossInterest: number;
  taxAmount: number;
  netInterest: number;
  daysHeld: number;
  isPartialCycle: boolean;
  daysLabel: string;
}

export const calculateScheduleCashPayout = (
  depositAmount: number,
  annualInterestRatePercent: number,
  taxRate: number,
  depositDateStr: string,
  scheduleDateStr: string,
  frequency: 'MONTHLY' | 'SEMI_ANNUAL' | 'ANNUAL' = 'SEMI_ANNUAL'
): ScheduleCashPayoutResult => {
  if (isNaN(depositAmount) || depositAmount <= 0 || isNaN(annualInterestRatePercent) || annualInterestRatePercent <= 0) {
    return {
      grossInterest: 0,
      taxAmount: 0,
      netInterest: 0,
      daysHeld: 0,
      isPartialCycle: false,
      daysLabel: '-',
    };
  }

  const cycleInfo = calculateCashCycleInfo(depositDateStr, scheduleDateStr, frequency);

  let grossInterest = 0;
  if (cycleInfo.isPartialCycle) {
    // Formula ธนาคารไทย: (เงินต้น * ดอกเบี้ย% * จำนวนวัน) / 365
    grossInterest = (depositAmount * (annualInterestRatePercent / 100) * cycleInfo.daysHeld) / 365;
  } else {
    // Standard full period divisor
    const divisor = frequency === 'MONTHLY' ? 12 : frequency === 'SEMI_ANNUAL' ? 2 : 1;
    grossInterest = (depositAmount * (annualInterestRatePercent / 100)) / divisor;
  }

  const taxAmount = grossInterest * (taxRate || 0);
  const netInterest = Math.max(0, grossInterest - taxAmount);

  return {
    grossInterest,
    taxAmount,
    netInterest,
    daysHeld: cycleInfo.daysHeld,
    isPartialCycle: cycleInfo.isPartialCycle,
    daysLabel: cycleInfo.daysLabel,
  };
};

export interface CashLedgerTransaction {
  type: 'BUY' | 'SELL' | string;
  shares: number | string;
  transaction_date: string;
}

/**
 * คำนวณดอกเบี้ยรับของบัญชีเงินฝากจากรายการฝาก-ถอนแบบ Daily Balance (Piecewise Accrual)
 * รองรับทั้งยอดยกมาเต็มรอบ, การฝากเพิ่มหลายก้อนกลางรอบ, และการถอนเงินบางส่วนในงวดเดียวกัน
 */
export const calculateCashScheduleInterest = (
  txs: CashLedgerTransaction[],
  annualInterestRatePercent: number,
  taxRate: number,
  scheduleDateStr: string,
  frequency: 'MONTHLY' | 'SEMI_ANNUAL' | 'ANNUAL' = 'SEMI_ANNUAL',
  fallbackPrincipal: number = 0
): ScheduleCashPayoutResult => {
  if (isNaN(annualInterestRatePercent) || annualInterestRatePercent <= 0) {
    return {
      grossInterest: 0,
      taxAmount: 0,
      netInterest: 0,
      daysHeld: 0,
      isPartialCycle: false,
      daysLabel: '-',
    };
  }

  const cleanSchedDate = (scheduleDateStr || '').split('T')[0];
  const [sY, sM, sD] = cleanSchedDate.split('-').map(Number);
  if (!sY || !sM || !sD) {
    return { grossInterest: 0, taxAmount: 0, netInterest: 0, daysHeld: 0, isPartialCycle: false, daysLabel: '-' };
  }

  const schedDate = new Date(sY, sM - 1, sD);
  const cycleStart = getCashCycleStartDate(schedDate, frequency);
  const cycleStartStr = getLocalDateString(cycleStart);
  const annualRate = annualInterestRatePercent / 100;
  const divisor = frequency === 'MONTHLY' ? 12 : frequency === 'SEMI_ANNUAL' ? 2 : 1;
  const msPerDay = 1000 * 60 * 60 * 24;
  const cycleDays = Math.max(1, Math.round((schedDate.getTime() - cycleStart.getTime()) / msPerDay));

  if (!txs || txs.length === 0) {
    if (fallbackPrincipal > 0) {
      const grossInterest = (fallbackPrincipal * annualRate) / divisor;
      const taxAmount = grossInterest * (taxRate || 0);
      return {
        grossInterest,
        taxAmount,
        netInterest: Math.max(0, grossInterest - taxAmount),
        daysHeld: cycleDays,
        isPartialCycle: false,
        daysLabel: translate('services.cashFullCycle'),
      };
    }
    return { grossInterest: 0, taxAmount: 0, netInterest: 0, daysHeld: 0, isPartialCycle: false, daysLabel: '-' };
  }

  const sortedTxs = [...txs]
    .filter((t) => t.transaction_date && t.transaction_date.split('T')[0] <= cleanSchedDate)
    .sort((a, b) => a.transaction_date.localeCompare(b.transaction_date));

  let openingBalance = 0;
  const inCycleByDate = new Map<string, number>();

  sortedTxs.forEach((t) => {
    const txDate = t.transaction_date.split('T')[0];
    const amt = Number(t.shares) || 0;
    const delta = t.type === 'BUY' ? amt : -amt;

    if (txDate <= cycleStartStr) {
      openingBalance = Math.max(0, openingBalance + delta);
    } else {
      inCycleByDate.set(txDate, (inCycleByDate.get(txDate) || 0) + delta);
    }
  });

  // No deposits or withdrawals occurred inside (cycleStart, scheduleDate]
  if (inCycleByDate.size === 0) {
    if (openingBalance <= 0) {
      return { grossInterest: 0, taxAmount: 0, netInterest: 0, daysHeld: 0, isPartialCycle: false, daysLabel: '-' };
    }
    const grossInterest = (openingBalance * annualRate) / divisor;
    const taxAmount = grossInterest * (taxRate || 0);
    return {
      grossInterest,
      taxAmount,
      netInterest: Math.max(0, grossInterest - taxAmount),
      daysHeld: cycleDays,
      isPartialCycle: false,
      daysLabel: translate('services.cashFullCycle'),
    };
  }

  // Piecewise daily balance accrual across every deposit/withdrawal checkpoint
  let runningBalance = openingBalance;
  let cursorDate = cycleStart;
  let grossInterest = 0;
  let firstActiveDate: Date | null = openingBalance > 0 ? cycleStart : null;

  const sortedDates = Array.from(inCycleByDate.keys()).sort();
  for (const dateStr of sortedDates) {
    const [y, m, d] = dateStr.split('-').map(Number);
    const txDateObj = new Date(y, m - 1, d);
    const days = Math.max(0, Math.round((txDateObj.getTime() - cursorDate.getTime()) / msPerDay));

    if (runningBalance > 0 && days > 0) {
      grossInterest += (runningBalance * annualRate * days) / 365;
    }

    runningBalance = Math.max(0, runningBalance + (inCycleByDate.get(dateStr) || 0));
    if (!firstActiveDate && runningBalance > 0) {
      firstActiveDate = txDateObj;
    }
    cursorDate = txDateObj;
  }

  const tailDays = Math.max(0, Math.round((schedDate.getTime() - cursorDate.getTime()) / msPerDay));
  if (runningBalance > 0 && tailDays > 0) {
    grossInterest += (runningBalance * annualRate * tailDays) / 365;
  }

  const taxAmount = grossInterest * (taxRate || 0);
  const netInterest = Math.max(0, grossInterest - taxAmount);
  const daysHeld = firstActiveDate
    ? Math.max(0, Math.round((schedDate.getTime() - firstActiveDate.getTime()) / msPerDay))
    : 0;
  const isPartialCycle = openingBalance <= 0;

  return {
    grossInterest,
    taxAmount,
    netInterest,
    daysHeld,
    isPartialCycle,
    daysLabel: isPartialCycle
      ? translate('services.cashDaysHeld', { days: daysHeld })
      : translate('services.cashFullCycle'),
  };
};

/**
 * วิเคราะห์ความถี่ในการจ่ายดอกเบี้ยเงินฝาก (Frequency) จากระยะห่างของวันที่ (xd_date)
 * เพื่อป้องกันปัญหาตัวหารคำนวณดอกเบี้ยผิดพลาดจากจำนวนแถวสะสมข้ามปี
 */
export const detectCashFrequency = (
  xdDates: (string | undefined | null)[]
): 'MONTHLY' | 'SEMI_ANNUAL' | 'ANNUAL' => {
  const validDates = xdDates
    .filter((d): d is string => typeof d === 'string' && d.length >= 10)
    .map((d) => d.split('T')[0]);

  const uniqueSorted = Array.from(new Set(validDates)).sort();
  if (uniqueSorted.length < 2) {
    // หากมีแค่งวดเดียว ตรวจสอบว่าลงท้ายด้วยวันที่ 28 หรือไม่ (แพทเทิร์นเงินฝากดิจิทัลรายเดือน)
    if (uniqueSorted.length === 1 && uniqueSorted[0].endsWith('-28')) {
      return 'MONTHLY';
    }
    return 'SEMI_ANNUAL'; // ค่ามาตรฐานทั่วไปของเงินฝากธนาคารไทย (มิ.ย. / ธ.ค.)
  }

  const gapsInMonths: number[] = [];
  for (let i = 1; i < uniqueSorted.length; i++) {
    const [y1, m1] = uniqueSorted[i - 1].split('-').map(Number);
    const [y2, m2] = uniqueSorted[i].split('-').map(Number);
    const diff = (y2 - y1) * 12 + (m2 - m1);
    if (diff > 0) {
      gapsInMonths.push(diff);
    }
  }

  if (gapsInMonths.length === 0) return 'SEMI_ANNUAL';

  gapsInMonths.sort((a, b) => a - b);
  const median = gapsInMonths[Math.floor(gapsInMonths.length / 2)];

  if (median <= 1) return 'MONTHLY';
  if (median <= 6) return 'SEMI_ANNUAL';
  return 'ANNUAL';
};

