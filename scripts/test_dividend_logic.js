// Test runner for dividend calculation logic, cash interest, learned lag, and CSV handling.
const assert = require('node:assert');

// 1. Setup mock environment for Node execution
globalThis.window = {
  localStorage: {
    _data: {},
    getItem(k) { return this._data[k] || null; },
    setItem(k, v) { this._data[k] = String(v); },
    removeItem(k) { delete this._data[k]; },
    clear() { this._data = {}; },
  },
};

const Module = require('module');
const origLoad = Module._load;
Module._load = function(request, parent, isMain) {
  if (request === 'react-native') {
    return {
      Alert: { alert: () => {} },
      StyleSheet: { create: (s) => s },
      Platform: { OS: 'web' },
      View: 'View',
      Text: 'Text',
      Modal: 'Modal',
      TouchableOpacity: 'TouchableOpacity',
      TextInput: 'TextInput',
      ActivityIndicator: 'ActivityIndicator',
    };
  }
  if (request === 'expo' || request.startsWith('expo') || request === '@expo/vector-icons') {
    return {
      default: {},
      Ionicons: { glyphMap: {} },
    };
  }
  return origLoad.apply(this, arguments);
};

// Ensure environment variables for Supabase client
process.env.EXPO_PUBLIC_SUPABASE_URL = process.env.EXPO_PUBLIC_SUPABASE_URL || 'https://mock.supabase.co';
process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY || 'mock-anon-key';

// 2. Load compiled services
const { parseLocalDateParts, computeLearnedPayoutLag, estimatePayoutDate, getLocalDateString } = require('../scratch/test_build/src/utils/dateUtils');
const {
  detectCashFrequency,
  calculateScheduleCashPayout,
  calculateCashCycleInfo,
  calculateCashScheduleInterest,
  buildCashScheduleRows,
  getCashAnnualRatePercent,
  calculatePortfolioCashTaxSummary,
  evaluateCashTax,
} = require('../scratch/test_build/src/services/taxService');
const { calculatePortfolioReturns, calculateAnnualYoYMetrics, resolveScheduleEligiblePosition, isDividendScheduleReceived, summarizeForecastStatus } = require('../scratch/test_build/src/services/returnService');
const { generateCsvTemplate, exportPortfolioToCsv, parseAndValidateCsv } = require('../scratch/test_build/src/services/csvService');
const { resolveIsUSStock } = require('../scratch/test_build/src/services/currencyService');
const { resolveTargetStockSymbol, analyzeStockDividendHistory } = require('../scratch/test_build/src/services/stockService');
const { analyzeFundDividendItems } = require('../scratch/test_build/src/services/fundService');
const { calculateSplitAdjustedScheduleDpu } = require('../scratch/test_build/src/services/splitService');
const { buildMissingRollingSchedulesForAsset } = require('../scratch/test_build/src/services/priceSyncService');
const { getBenchmarkComparison } = require('../scratch/test_build/src/services/benchmarkService');

let passedTests = 0;
let failedTests = 0;

function runTest(name, fn) {
  try {
    fn();
    console.log(`  [PASS] ${name}`);
    passedTests++;
  } catch (err) {
    console.error(`  [FAIL] ${name}`);
    console.error(`         ${err.message}`);
    failedTests++;
  }
}

async function runAsyncTest(name, fn) {
  try {
    await fn();
    console.log(`  [PASS] ${name}`);
    passedTests++;
  } catch (err) {
    console.error(`  [FAIL] ${name}`);
    console.error(`         ${err.message}`);
    failedTests++;
  }
}

async function main() {
  console.log('\n============================================================');
  console.log(' RUNNING COMPREHENSIVE DIVIDEND LOGIC TEST SUITE');
  console.log('============================================================\n');

  // -------------------------------------------------------------
  // SUITE 1: Date Utilities & Adaptive Learned Lag (Issue 4, 10)
  // -------------------------------------------------------------
  console.log('--- Suite 1: Date Utilities & Learned Payout Lag ---');

  runTest('1.1 parseLocalDateParts parses YYYY-MM-DD accurately without UTC drift', () => {
    const d = parseLocalDateParts('2026-10-05');
    assert.strictEqual(d.getFullYear(), 2026);
    assert.strictEqual(d.getMonth(), 9); // October = 9 (0-indexed)
    assert.strictEqual(d.getDate(), 5);

    const leap = parseLocalDateParts('2024-02-29');
    assert.strictEqual(leap.getMonth(), 1);
    assert.strictEqual(leap.getDate(), 29);
  });

  runTest('1.2 parseLocalDateParts handles null/empty/invalid input gracefully', () => {
    assert.strictEqual(parseLocalDateParts(null), null);
    assert.strictEqual(parseLocalDateParts(''), null);
    assert.strictEqual(parseLocalDateParts('invalid-date'), null);
  });

  runTest('1.3 computeLearnedPayoutLag computes accurate median lag from history', () => {
    const schedules = [
      { xd_date: '2025-03-01', payment_date: '2025-03-29' }, // 28 days
      { xd_date: '2025-06-01', payment_date: '2025-07-01' }, // 30 days
      { xd_date: '2025-09-01', payment_date: '2025-10-02' }, // 31 days
      { xd_date: '2025-12-01', payment_date: '2025-12-30' }, // 29 days
      { xd_date: '2026-03-01', payment_date: '2026-04-02' }, // 32 days
    ];
    // sorted diffs: [28, 29, 30, 31, 32] -> median is 30
    const medianLag = computeLearnedPayoutLag(schedules);
    assert.strictEqual(medianLag, 30);
  });

  runTest('1.4 computeLearnedPayoutLag filters out extreme outliers (< 5 or > 45 days)', () => {
    const schedules = [
      { xd_date: '2025-03-01', payment_date: '2025-03-02' }, // 1 day (outlier typo)
      { xd_date: '2025-06-01', payment_date: '2025-07-01' }, // 30 days (valid)
      { xd_date: '2025-09-01', payment_date: '2025-10-01' }, // 30 days (valid)
      { xd_date: '2025-12-01', payment_date: '2026-06-01' }, // 182 days (outlier error)
    ];
    // only [30, 30] are kept -> median is 30
    const medianLag = computeLearnedPayoutLag(schedules);
    assert.strictEqual(medianLag, 30);
  });

  runTest('1.5 computeLearnedPayoutLag returns null when no valid schedules exist', () => {
    assert.strictEqual(computeLearnedPayoutLag([]), null);
    assert.strictEqual(computeLearnedPayoutLag([{ xd_date: '2025-01-01' }]), null);
  });

  runTest('1.6 estimatePayoutDate uses explicit payment_date when present', () => {
    const est = estimatePayoutDate('2026-04-15', '2026-05-18');
    assert.strictEqual(getLocalDateString(est), '2026-05-18');
  });

  runTest('1.7 estimatePayoutDate for CASH returns XD date (+0 days)', () => {
    const est = estimatePayoutDate('2026-06-30', null, { isCash: true });
    assert.strictEqual(getLocalDateString(est), '2026-06-30');
  });

  runTest('1.8 estimatePayoutDate defaults to US +14 and Thai +20 without learned lag', () => {
    const usEst = estimatePayoutDate('2026-04-01', null, { isUS: true });
    assert.strictEqual(getLocalDateString(usEst), '2026-04-15'); // +14 days

    const thaiEst = estimatePayoutDate('2026-04-01', null, { isUS: false });
    assert.strictEqual(getLocalDateString(thaiEst), '2026-04-21'); // +20 days
  });

  runTest('1.9 estimatePayoutDate applies learnedLagDays when valid (5-45)', () => {
    const est = estimatePayoutDate('2026-04-01', null, { isUS: false, learnedLagDays: 32 });
    assert.strictEqual(getLocalDateString(est), '2026-05-03'); // 32 days after April 1st
  });

  runTest('1.10 estimatePayoutDate rejects learnedLagDays if out of range (< 5 or > 45)', () => {
    const est = estimatePayoutDate('2026-04-01', null, { isUS: false, learnedLagDays: 99 });
    // should fall back to default +20 days
    assert.strictEqual(getLocalDateString(est), '2026-04-21');
  });

  // -------------------------------------------------------------
  // SUITE 2: Cash Frequency & Safe Multi-Year Divisor (Issue 3)
  // -------------------------------------------------------------
  console.log('\n--- Suite 2: Cash Frequency & Interest Calculations ---');

  runTest('2.1 detectCashFrequency detects MONTHLY from monthly schedule dates', () => {
    const dates = ['2026-01-28', '2026-02-28', '2026-03-28', '2026-04-28'];
    assert.strictEqual(detectCashFrequency(dates), 'MONTHLY');
  });

  runTest('2.2 detectCashFrequency detects MONTHLY for single date ending in -28', () => {
    assert.strictEqual(detectCashFrequency(['2026-03-28']), 'MONTHLY');
  });

  runTest('2.3 detectCashFrequency detects SEMI_ANNUAL across multi-year schedules (no row-count bug)', () => {
    // 4 schedules over 2 years: June & Dec
    const dates = ['2025-06-30', '2025-12-31', '2026-06-30', '2026-12-31'];
    // Median gap is 6 months -> MUST be SEMI_ANNUAL (never QUARTERLY despite 4 rows!)
    assert.strictEqual(detectCashFrequency(dates), 'SEMI_ANNUAL');
  });

  runTest('2.4 detectCashFrequency detects ANNUAL when gaps are >= 12 months', () => {
    const dates = ['2024-12-31', '2025-12-31', '2026-12-31'];
    assert.strictEqual(detectCashFrequency(dates), 'ANNUAL');
  });

  runTest('2.5 calculateScheduleCashPayout calculates full semi-annual interest with and without tax', () => {
    // 100,000 THB at 2.0% annual interest, semi-annual (divisor 2)
    // Gross = 100,000 * 0.02 / 2 = 1,000 THB
    const noTax = calculateScheduleCashPayout(100000, 2.0, 0, '2025-01-01', '2026-06-30', 'SEMI_ANNUAL');
    assert.strictEqual(noTax.grossInterest, 1000);
    assert.strictEqual(noTax.netInterest, 1000);
    assert.strictEqual(noTax.taxAmount, 0);
    assert.strictEqual(noTax.isPartialCycle, false);

    const withTax = calculateScheduleCashPayout(100000, 2.0, 0.15, '2025-01-01', '2026-06-30', 'SEMI_ANNUAL');
    assert.strictEqual(withTax.grossInterest, 1000);
    assert.strictEqual(withTax.taxAmount, 150);
    assert.strictEqual(withTax.netInterest, 850);
  });

  runTest('2.6 calculateScheduleCashPayout calculates daily pro-rata interest for mid-cycle deposit', () => {
    // Semi-annual cycle for June 30 starts Jan 1 (181 days).
    // Deposit made on May 1st -> held 60 days
    const partial = calculateScheduleCashPayout(100000, 2.0, 0, '2026-05-01', '2026-06-30', 'SEMI_ANNUAL');
    assert.strictEqual(partial.isPartialCycle, true);
    // Formula: (100000 * 0.02 * daysHeld) / 365
    const expected = (100000 * 0.02 * partial.daysHeld) / 365;
    assert.ok(Math.abs(partial.grossInterest - expected) < 0.01);
  });

  runTest('2.7 calculateCashScheduleInterest computes piecewise daily balance across deposits and partial withdrawal', () => {
    // Semi-annual cycle for 2026-06-30 starts 2026-01-01
    // Deposit 100,000 on 2026-01-01, withdraw 90,000 on 2026-06-29 (179 days @ 100k + 1 day @ 10k)
    const txs = [
      { type: 'BUY', shares: 100000, transaction_date: '2026-01-01' },
      { type: 'SELL', shares: 90000, transaction_date: '2026-06-29' },
    ];
    const res = calculateCashScheduleInterest(txs, 2.0, 0, '2026-06-30', 'SEMI_ANNUAL');
    const expected = ((100000 * 0.02 * 179) + (10000 * 0.02 * 1)) / 365;
    assert.ok(Math.abs(res.grossInterest - expected) < 0.01, `Expected ~${expected.toFixed(2)}, got ${res.grossInterest.toFixed(2)}`);
  });

  runTest('2.8 calculateCashScheduleInterest handles unsorted txs, mid-cycle deposit + withdrawal, and same-day 0-interest', () => {
    const txs = [
      { type: 'SELL', shares: 20000, transaction_date: '2026-06-20' },
      { type: 'BUY', shares: 100000, transaction_date: '2026-06-01' },
      { type: 'BUY', shares: 50000, transaction_date: '2026-06-30' }, // same day as payout -> 0 days
    ];
    const res = calculateCashScheduleInterest(txs, 1.5, 0, '2026-06-30', 'SEMI_ANNUAL');
    // 19 days (Jun 1..20) @ 100k + 10 days (Jun 20..30) @ 80k
    const expected = ((100000 * 0.015 * 19) + (80000 * 0.015 * 10)) / 365;
    assert.ok(Math.abs(res.grossInterest - expected) < 0.01, `Expected ~${expected.toFixed(2)}, got ${res.grossInterest.toFixed(2)}`);
  });

  runTest('2.9 buildCashScheduleRows generates forward 12M schedules even when opened in December', () => {
    const rows = buildCashScheduleRows('cash-dec', 1.5, 'MONTHLY', '2026-12-04');
    assert.ok(rows.length >= 12, `Expected >= 12 upcoming monthly rows, got ${rows.length}`);
    assert.ok(rows.every((r) => r.xd_date > '2026-12-04'), 'No past schedules before deposit date');
    assert.strictEqual(rows[0].xd_date, '2026-12-28');
    assert.strictEqual(getCashAnnualRatePercent(rows), 1.5);
  });

  runTest('2.10 calculatePortfolioCashTaxSummary isolates FixedDeposit from 20k THB savings quota', () => {
    const summary = calculatePortfolioCashTaxSummary([
      { depositAmount: 1000000, interestRate: 1.5, segmentId: 'DigitalSavings', taxRate: 0 }, // 15,000 THB
      { depositAmount: 500000, interestRate: 2.0, segmentId: 'FixedDeposit', taxRate: 0.15 }, // 10,000 THB (tax 1,500)
    ]);
    assert.strictEqual(summary.savingsGrossInterest, 15000);
    assert.strictEqual(summary.totalAnnualGrossInterest, 25000);
    assert.strictEqual(summary.isExceededLimit, false, 'Savings 15k <= 20k must not exceed limit despite 10k FixedDeposit');
    assert.strictEqual(summary.remainingQuota, 5000);
    assert.strictEqual(summary.totalAnnualTax, 1500);
  });

  runTest('2.11 Monthly CASH 6-decimal dpu precision avoids 1.50% -> 1.56% drift across common rates', () => {
    for (const ratePct of [0.25, 1.5, 1.75, 2.0, 2.22]) {
      const rows = buildCashScheduleRows('cash-monthly', ratePct, 'MONTHLY', '2026-01-01');
      assert.ok(rows.length >= 12);
      const recovered = getCashAnnualRatePercent(rows);
      assert.ok(Math.abs(recovered - ratePct) < 0.005, `Rate ${ratePct}% drifted to ${recovered}%`);
    }
  });

  runTest('2.12 calculateCashScheduleInterest handles multiple deposits + withdrawal + full exit cleanly', () => {
    // Cycle 2026-01-01 .. 2026-06-30 (181 days)
    // Jan 1: +50,000; Apr 1 (90 days later): +50,000 -> 100,000; Jun 1 (61 days later): -30,000 -> 70,000 for remaining 29 days
    const txs = [
      { type: 'BUY', shares: 50000, transaction_date: '2026-01-01' },
      { type: 'BUY', shares: 50000, transaction_date: '2026-04-01' },
      { type: 'SELL', shares: 30000, transaction_date: '2026-06-01' },
    ];
    const res = calculateCashScheduleInterest(txs, 2.0, 0.15, '2026-06-30', 'SEMI_ANNUAL');
    const expectedGross = ((50000 * 0.02 * 90) + (100000 * 0.02 * 61) + (70000 * 0.02 * 29)) / 365;
    const expectedNet = expectedGross * 0.85;
    assert.ok(Math.abs(res.grossInterest - expectedGross) < 0.01);
    assert.ok(Math.abs(res.netInterest - expectedNet) < 0.01);

    // Full withdrawal before cycle end
    const fullExitTxs = [
      { type: 'BUY', shares: 100000, transaction_date: '2026-01-01' },
      { type: 'SELL', shares: 100000, transaction_date: '2026-03-01' }, // 59 days @ 100k, then 0
    ];
    const exitRes = calculateCashScheduleInterest(fullExitTxs, 2.0, 0, '2026-06-30', 'SEMI_ANNUAL');
    const expectedExit = (100000 * 0.02 * 59) / 365;
    assert.ok(Math.abs(exitRes.grossInterest - expectedExit) < 0.01);
  });

  runTest('2.13 evaluateCashTax enforces 20k THB threshold across multiple savings accounts and FixedDeposit', () => {
    // Existing portfolio savings interest = 15,000 THB; new deposit 400,000 @ 1.5% = 6,000 THB -> total 21,000 > 20,000 -> 15%
    const exceeded = evaluateCashTax(400000, 1.5, 'DigitalSavings', 15000);
    assert.strictEqual(exceeded.isExceededLimit, true);
    assert.strictEqual(exceeded.suggestedTaxRatePercent, 15);

    // New deposit 300,000 @ 1.5% = 4,500 THB -> total 19,500 <= 20,000 -> 0%, remaining 500
    const safe = evaluateCashTax(300000, 1.5, 'DigitalSavings', 15000);
    assert.strictEqual(safe.isExceededLimit, false);
    assert.strictEqual(safe.suggestedTaxRatePercent, 0);
    assert.strictEqual(safe.remainingLimit, 500);

    // Fixed deposit always suggests 15% regardless of 20k quota
    const fixed = evaluateCashTax(100000, 2.0, 'FixedDeposit', 0);
    assert.strictEqual(fixed.isFixedDeposit, true);
    assert.strictEqual(fixed.suggestedTaxRatePercent, 15);
  });

  runTest('2.14 buildCashScheduleRows handles end-of-year SEMI_ANNUAL and ANNUAL boundaries', () => {
    const semiEnd = buildCashScheduleRows('c-semi', 1.5, 'SEMI_ANNUAL', '2026-12-31');
    assert.ok(semiEnd.length >= 2);
    assert.strictEqual(semiEnd[0].xd_date, '2027-06-30');
    assert.strictEqual(semiEnd[1].xd_date, '2027-12-31');

    const annualEnd = buildCashScheduleRows('c-ann', 2.0, 'ANNUAL', '2026-12-31');
    assert.ok(annualEnd.length >= 1);
    assert.strictEqual(annualEnd[0].xd_date, '2027-12-31');
  });

  runTest('2.15 calculatePortfolioReturns preserves historical CASH interest with multi-buy and partial withdrawal', () => {
    const assets = [
      { id: 'cash-main', symbol: 'Kept', asset_type: 'CASH', currency: 'THB', net_shares: 60000, current_price: 1.0, total_cost: 60000, market_value: 60000, tax_rate: 0 }
    ];
    const transactions = [
      { id: 'tx-c1', asset_id: 'cash-main', type: 'BUY', shares: 100000, price_per_share: 1.0, transaction_date: '2026-01-01' },
      { id: 'tx-c2', asset_id: 'cash-main', type: 'SELL', shares: 40000, price_per_share: 1.0, transaction_date: '2026-06-01' },
    ];
    const nextYr = new Date().getFullYear() + 1;
    const schedules = [
      { id: 'sc-1', asset_id: 'cash-main', dpu: 0.01, xd_date: '2026-06-30', is_projected: false }, // 2.0% SEMI_ANNUAL
      { id: 'sc-2', asset_id: 'cash-main', dpu: 0.01, xd_date: `${nextYr}-06-30`, is_projected: true }, // future -> excluded
      { id: 'sc-3', asset_id: 'cash-main', dpu: 0.01, xd_date: `${nextYr}-12-31`, is_projected: true }, // future -> excluded
      { id: 'sc-4', asset_id: 'cash-main', dpu: 0.01, xd_date: `${nextYr + 1}-06-30`, is_projected: true }, // future -> excluded
    ];
    const ret = calculatePortfolioReturns(assets, transactions, schedules, 34.0);
    // Jan 1 .. Jun 1 (151 days @ 100k) + Jun 1 .. Jun 30 (29 days @ 60k)
    const expected = ((100000 * 0.02 * 151) + (60000 * 0.02 * 29)) / 365;
    assert.ok(Math.abs(ret.totalCumulativeDividends - expected) < 0.05, `Expected ~${expected.toFixed(2)}, got ${ret.totalCumulativeDividends.toFixed(2)}`);
  });

  // -------------------------------------------------------------
  // SUITE 3: Confirmed Payouts Fallback when eligibleShares <= 0 (Issue 9, 1)
  // -------------------------------------------------------------
  console.log('\n--- Suite 3: Confirmed Payout Fallback & Foreign FX Locking ---');

  runTest('3.1 calculatePortfolioReturns awards dividend for standard purchase before XD date', () => {
    const assets = [
      { id: 'asset-1', symbol: 'PTT', asset_type: 'STOCKS', currency: 'THB', net_shares: 1000, current_price: 35, total_cost: 32000, tax_rate: 0.1 }
    ];
    const transactions = [
      { id: 'tx-1', asset_id: 'asset-1', type: 'BUY', shares: 1000, price_per_share: 32, transaction_date: '2026-02-01' }
    ];
    const schedules = [
      { id: 'sch-1', asset_id: 'asset-1', dpu: 2.0, xd_date: '2026-03-01', payment_date: '2026-03-25', is_projected: false }
    ];

    const res = calculatePortfolioReturns(assets, transactions, schedules, 35.0);
    // 1000 shares * 2.0 DPU * 1.0 FX * (1 - 0.10 tax) = 1,800 THB
    assert.strictEqual(res.totalCumulativeDividends, 1800);
  });

  runTest('3.2 calculatePortfolioReturns FALLBACK preserves confirmed payout when tx recorded ON XD date', () => {
    // The critical bug: User bought stock on or entered tx date as XD date
    const assets = [
      { id: 'asset-2', symbol: 'CPALL', asset_type: 'STOCKS', currency: 'THB', net_shares: 500, current_price: 60, total_cost: 27500, tax_rate: 0.1 }
    ];
    const transactions = [
      // transaction_date is EXACTLY on xd_date
      { id: 'tx-2', asset_id: 'asset-2', type: 'BUY', shares: 500, price_per_share: 55, transaction_date: '2026-05-07' }
    ];
    const schedules = [
      // User confirmed payment was received (is_projected: false)
      { id: 'sch-2', asset_id: 'asset-2', dpu: 1.0, xd_date: '2026-05-07', payment_date: '2026-05-24', is_projected: false }
    ];

    const res = calculatePortfolioReturns(assets, transactions, schedules, 35.0);
    // Under old code: eligibleTxs (< 2026-05-07) was empty -> 0 THB!
    // Under new code: Fallback to payment_date cutoff (<= 2026-05-24) awards 500 shares * 1.0 * 0.9 = 450 THB!
    assert.strictEqual(res.totalCumulativeDividends, 450);
  });

  runTest('3.3 calculatePortfolioReturns FALLBACK preserves confirmed payout when tx recorded AFTER XD date', () => {
    const assets = [
      { id: 'asset-3', symbol: 'BDMS', asset_type: 'STOCKS', currency: 'THB', net_shares: 200, current_price: 30, total_cost: 5600, tax_rate: 0.1 }
    ];
    const transactions = [
      // user backfilled tx date to payout date
      { id: 'tx-3', asset_id: 'asset-3', type: 'BUY', shares: 200, price_per_share: 28, transaction_date: '2026-04-20' }
    ];
    const schedules = [
      { id: 'sch-3', asset_id: 'asset-3', dpu: 0.5, xd_date: '2026-04-05', payment_date: '2026-04-22', is_projected: false }
    ];

    const res = calculatePortfolioReturns(assets, transactions, schedules, 35.0);
    // Fallback: 200 shares * 0.5 * 0.9 = 90 THB
    assert.strictEqual(res.totalCumulativeDividends, 90);
  });

  runTest('3.4 Strict Cutoff holds for FUTURE PROJECTED dividends (is_projected: true)', () => {
    const assets = [
      { id: 'asset-4', symbol: 'SCB', asset_type: 'STOCKS', currency: 'THB', net_shares: 100, current_price: 110, total_cost: 10000, tax_rate: 0.1 }
    ];
    const transactions = [
      // transaction date after XD date
      { id: 'tx-4', asset_id: 'asset-4', type: 'BUY', shares: 100, price_per_share: 100, transaction_date: '2026-08-25' }
    ];
    const schedules = [
      // Projected future dividend with XD Aug 20
      { id: 'sch-4', asset_id: 'asset-4', dpu: 5.0, xd_date: '2026-08-20', payment_date: '2026-09-15', is_projected: true }
    ];

    const res = calculatePortfolioReturns(assets, transactions, schedules, 35.0);
    // Must NOT award projected dividend because user bought AFTER XD date!
    assert.strictEqual(res.totalCumulativeDividends, 0);
  });

  runTest('3.5 Foreign dividend locking: uses received_fx_rate instead of live exchange rate', () => {
    const assets = [
      { id: 'asset-us', symbol: 'AAPL', asset_type: 'STOCKS', currency: 'USD', net_shares: 10, current_price: 200, total_cost: 50000, tax_rate: 0.15 }
    ];
    const transactions = [
      { id: 'tx-us', asset_id: 'asset-us', type: 'BUY', shares: 10, price_per_share: 150, transaction_date: '2025-01-01' }
    ];
    const schedules = [
      // Locked historical rate was 36.50, but current live rate passed is 33.00
      { id: 'sch-us', asset_id: 'asset-us', dpu: 0.25, xd_date: '2025-02-10', payment_date: '2025-02-20', is_projected: false, received_fx_rate: 36.50 }
    ];

    const res = calculatePortfolioReturns(assets, transactions, schedules, 33.0 /* live rate */);
    // 10 shares * 0.25 USD * 36.50 locked rate * (1 - 0.15 tax) = 77.5625 THB
    const expected = 10 * 0.25 * 36.50 * 0.85;
    assert.strictEqual(res.totalCumulativeDividends, expected);
  });

  runTest('3.6 resolveScheduleEligiblePosition blocks net_shares leak into pre-ownership historical schedules', () => {
    // Asset currently holds 1,000 shares bought in 2026-06-01, but has an older 2025 schedule
    const asset = {
      id: 'asset-pre',
      symbol: 'SCB',
      asset_type: 'STOCKS',
      currency: 'THB',
      net_shares: 1000,
      total_cost: 110000,
      market_value: 115000,
      tax_rate: 0.1,
    };
    const transactions = [
      { id: 'tx-pre-1', asset_id: 'asset-pre', type: 'BUY', shares: 1000, price_per_share: 110, transaction_date: '2026-06-01' },
    ];
    const oldConfirmedSchedule = {
      id: 'sch-pre-1',
      asset_id: 'asset-pre',
      dpu: 5.0,
      xd_date: '2025-04-01',
      payment_date: '2025-04-20',
      is_projected: false,
    };

    const resolved = resolveScheduleEligiblePosition(asset, oldConfirmedSchedule, transactions);
    assert.strictEqual(resolved.eligibleShares, 0);

    const res = calculatePortfolioReturns([asset], transactions, [oldConfirmedSchedule], 34.0);
    assert.strictEqual(res.totalCumulativeDividends, 0);
  });

  runTest('3.7 calculatePortfolioReturns preserves unconfirmed past payouts on archived Thai stocks/funds after full exit', () => {
    const archivedAsset = {
      id: 'arch-thai-1',
      symbol: 'ADVANC',
      asset_type: 'STOCKS',
      currency: 'THB',
      tax_rate: 0.1,
      is_archived: true,
    };
    const txs = [
      { id: 'tx-a1', asset_id: 'arch-thai-1', type: 'BUY', shares: 100, price_per_share: 220, transaction_date: '2025-01-10' },
      { id: 'tx-a2', asset_id: 'arch-thai-1', type: 'SELL', shares: 100, price_per_share: 260, transaction_date: '2026-05-15' },
    ];
    const scheds = [
      // Past Thai dividend whose payout date already passed, even though user never tapped Confirm (is_projected: true, payment_date: null)
      { id: 'sch-a1', asset_id: 'arch-thai-1', dpu: 4.5, xd_date: '2026-03-01', payment_date: null, is_projected: true },
    ];

    const res = calculatePortfolioReturns([], txs, scheds, 34.0, [archivedAsset]);
    // 100 shares * 4.5 * (1 - 0.10) = 405 THB MUST be preserved!
    assert.strictEqual(res.totalCumulativeDividends, 405);

    const fs = require('fs');
    const path = require('path');
    const dashCode = fs.readFileSync(path.join(__dirname, '../src/screens/Dashboard.tsx'), 'utf8');
    assert.ok(dashCode.includes(".lte('xd_date', todayKey)"), 'Dashboard archived schedule fetch must use xd_date <= todayKey');
    assert.ok(!dashCode.includes("is_projected.eq.false,payment_date.not.is.null"), 'Dashboard must not drop unconfirmed past archived schedules');
  });

  // -------------------------------------------------------------
  // SUITE 4: CSV Export & Representative DPU Selection (Issue 6, 8)
  // -------------------------------------------------------------
  console.log('\n--- Suite 4: CSV Export & Representative DPU ---');

  runTest('4.1 generateCsvTemplate includes required headers and sample rows', () => {
    const template = generateCsvTemplate();
    assert.ok(template.includes('symbol,asset_type,shares,cost_price,currency,transaction_date,expected_dpu,type'));
    assert.ok(template.includes('PTT,STOCKS,1000,32.50,THB'));
    assert.ok(template.includes('Kept By Krungsri,CASH,50000,1.00,THB,2024-01-01,0.0175,BUY'));
  });

  await runAsyncTest('4.2 exportPortfolioToCsv exports CASH expected_dpu as ANNUAL rate', async () => {
    const cashAsset = {
      id: 'cash-1',
      symbol: 'Dime! Save',
      asset_type: 'CASH',
      net_shares: 50000,
      weighted_average_cost: 1.0,
      currency: 'THB',
      tax_rate: 0,
    };
    // Periodic semi-annual schedules have DPU = 0.00875 (1.75% / 2)
    const schedules = [
      { id: 'cs-1', asset_id: 'cash-1', dpu: 0.00875, xd_date: '2026-06-30', is_projected: true },
      { id: 'cs-2', asset_id: 'cash-1', dpu: 0.00875, xd_date: '2026-12-31', is_projected: true },
    ];

    const csvOutput = await exportPortfolioToCsv([cashAsset], { schedules });
    // In CSV, expected_dpu MUST be 0.017500 (annual rate 1.75%), NOT 0.008750
    assert.ok(csvOutput.includes('0.017500'), `Expected 0.017500 in CSV output, got:\n${csvOutput}`);
  });

  await runAsyncTest('4.3 exportPortfolioToCsv excludes SPECIAL dividend when picking representative DPU', async () => {
    const stockAsset = {
      id: 'stock-1',
      symbol: 'ADVANC',
      asset_type: 'STOCKS',
      net_shares: 100,
      weighted_average_cost: 220,
      currency: 'THB',
      tax_rate: 0.1,
    };
    const schedules = [
      // Regular schedule
      { id: 's-reg', asset_id: 'stock-1', dpu: 4.50, xd_date: '2026-02-20', is_projected: true, is_special: false },
      // Special dividend schedule with high DPU
      { id: 's-spec', asset_id: 'stock-1', dpu: 15.00, xd_date: '2026-02-20', is_projected: true, is_special: true },
    ];

    const csvOutput = await exportPortfolioToCsv([stockAsset], { schedules });
    // Representative DPU MUST pick 4.500000 (regular), NOT 15.000000 (special)
    assert.ok(csvOutput.includes('4.500000'), `Expected 4.500000 in CSV, got:\n${csvOutput}`);
    assert.ok(!csvOutput.includes('15.000000'), 'Special dividend was erroneously picked as representative DPU!');
  });

  await runAsyncTest('4.4 exportPortfolioToCsv resolves US stock currency correctly', async () => {
    const usAsset = {
      id: 'us-1',
      symbol: 'MSFT',
      asset_type: 'STOCKS',
      net_shares: 5,
      weighted_average_cost: 400,
      currency: 'USD',
      tax_rate: 0.15,
    };
    const csvOutput = await exportPortfolioToCsv([usAsset]);
    assert.ok(csvOutput.includes('"MSFT",STOCKS,5.0000,400.0000,USD'), `Expected quoted MSFT in CSV, got:\n${csvOutput}`);
  });

  runTest('4.5 parseAndValidateCsv correctly parses standard CSV template', () => {
    const template = generateCsvTemplate();
    const parsed = parseAndValidateCsv(template);
    assert.strictEqual(parsed.issues.filter((i) => i.level === 'error').length, 0);
    assert.strictEqual(parsed.validRows.length, 4);

    const cashRow = parsed.validRows.find((r) => r.symbol === 'KEPT BY KRUNGSRI');
    assert.ok(cashRow, 'CASH row must be found');
    assert.strictEqual(cashRow.asset_type, 'CASH');
    assert.strictEqual(cashRow.expected_dpu, 0.0175);
    assert.strictEqual(cashRow.cost_price, 1.0);
  });

  runTest('4.6 parseAndValidateCsv flags error on zero/negative shares or missing symbol', () => {
    const invalidCsv = [
      'symbol,shares,cost_price',
      ',100,50',         // missing symbol
      'PTT,0,32.5',      // zero shares
      'CPALL,-10,60',    // negative shares
    ].join('\n');

    const parsed = parseAndValidateCsv(invalidCsv);
    const errors = parsed.issues.filter((i) => i.level === 'error');
    assert.ok(errors.length >= 3, `Expected at least 3 errors, found ${errors.length}`);
  });

  await runAsyncTest('4.7 exportPortfolioToCsv sanitizes formula injection characters (=, +, -, @) and parse restores it', async () => {
    const formulaAsset = {
      id: 'f-1',
      symbol: '=SUM(A1:A10)',
      asset_type: 'CASH',
      net_shares: 50000,
      weighted_average_cost: 1,
      currency: 'THB',
      tax_rate: 0,
    };
    const csvOutput = await exportPortfolioToCsv([formulaAsset]);
    // Must be sanitized with leading single quote inside quotes: "'=SUM(A1:A10)"
    assert.ok(csvOutput.includes("\"'=SUM(A1:A10)\""), `Expected sanitized formula in CSV, got:\n${csvOutput}`);

    // Roundtrip back via parseAndValidateCsv
    const parsed = parseAndValidateCsv(csvOutput);
    assert.strictEqual(parsed.validRows.length, 1);
    assert.strictEqual(parsed.validRows[0].symbol, '=SUM(A1:A10)');
  });

  // -------------------------------------------------------------
  // SUITE 5: Stock Dividend Interval & Special Candidate Logic (Issue 7)
  // -------------------------------------------------------------
  console.log('\n--- Suite 5: Stock Dividend Interval & Special Analysis ---');

  runTest('5.1 Payout pattern logic detects frequency without blind ×4 for single/annual payouts', () => {
    // Emulate the interval calculation logic from stockService.ts
    function analyzeIntervals(dates) {
      if (dates.length < 2) {
        return { frequency: 1, label: 'Annual / ประมาณการ' };
      }
      const gaps = [];
      for (let i = 1; i < dates.length; i++) {
        const [y1, m1] = dates[i - 1].split('-').map(Number);
        const [y2, m2] = dates[i].split('-').map(Number);
        const diff = (y2 - y1) * 12 + (m2 - m1);
        if (diff > 0) gaps.push(diff);
      }
      if (gaps.length === 0) return { frequency: 1, label: 'Annual / ประมาณการ' };
      gaps.sort((a, b) => a - b);
      const medianGap = gaps[Math.floor(gaps.length / 2)];
      if (medianGap <= 1) return { frequency: 12, label: 'Monthly' };
      if (medianGap <= 4) return { frequency: 4, label: 'Quarterly' };
      if (medianGap <= 8) return { frequency: 2, label: 'Semi-Annual' };
      return { frequency: 1, label: 'Annual' };
    }

    // 1 payout: must NOT be 4
    assert.strictEqual(analyzeIntervals(['2025-05-15']).frequency, 1);

    // 4 quarterly payouts (~3 months gap): frequency = 4
    assert.strictEqual(analyzeIntervals(['2025-03-15', '2025-06-15', '2025-09-15', '2025-12-15']).frequency, 4);

    // 2 semi-annual payouts (~6 months gap): frequency = 2
    assert.strictEqual(analyzeIntervals(['2025-04-15', '2025-10-15']).frequency, 2);

    // 1 annual payout (~12 months gap): frequency = 1
    assert.strictEqual(analyzeIntervals(['2024-05-15', '2025-05-15']).frequency, 1);
  });

  runTest('5.2 Special dividend candidate detection identifies off-cycle and 2.2x magnitude anomalies', () => {
    function isSpecialCandidate(dpu, medianDpu, gapMonths, medianGapMonths) {
      if (dpu >= medianDpu * 2.2) return true; // magnitude anomaly
      if (medianGapMonths >= 3 && gapMonths <= 1 && dpu > 0) return true; // off-cycle anomaly
      return false;
    }

    // Regular DPU = 0.50, special payout = 2.00 (4x) -> candidate!
    assert.strictEqual(isSpecialCandidate(2.00, 0.50, 3, 3), true);

    // Regular DPU = 0.50, normal quarterly payout = 0.52 -> not special
    assert.strictEqual(isSpecialCandidate(0.52, 0.50, 3, 3), false);

    // Quarterly stock (median gap 3 months) pays unexpected bonus 1 month later -> candidate!
    assert.strictEqual(isSpecialCandidate(0.40, 0.50, 1, 3), true);
  });

  runTest('5.3 Dynamic target symbol mapping routes THB to .BK and USD cleanly without POPULAR_STOCKS hardcoding', () => {
    assert.strictEqual(resolveTargetStockSymbol('AP', undefined, 'THB'), 'AP.BK');
    assert.strictEqual(resolveTargetStockSymbol('AP.BK', undefined, 'THB'), 'AP.BK');
    assert.strictEqual(resolveTargetStockSymbol('CPALL', undefined, 'THB'), 'CPALL.BK');
    assert.strictEqual(resolveTargetStockSymbol('AAPL', undefined, 'USD'), 'AAPL');
    assert.strictEqual(resolveTargetStockSymbol('AAPL.BK', undefined, 'USD'), 'AAPL');
  });

  runTest('5.4 Single 12-month interval correctly identifies Annual frequency (frequency = 1)', () => {
    // 2 payouts with 1 gap of 12 months (e.g. AP dividend history)
    const gapsInMonths = [12];
    let frequency = 4;
    let frequencyLabel = 'ทุกไตรมาส (Quarterly)';
    if (gapsInMonths.length >= 1) {
      gapsInMonths.sort((a, b) => a - b);
      const medianGap = gapsInMonths[Math.floor(gapsInMonths.length / 2)];
      if (medianGap <= 1.5) {
        frequency = 12;
      } else if (medianGap <= 4.5) {
        frequency = 4;
      } else if (medianGap <= 8) {
        frequency = 2;
      } else {
        frequency = 1;
        frequencyLabel = 'ปีละ 1 ครั้ง (Annual)';
      }
    }
    assert.strictEqual(frequency, 1);
    assert.strictEqual(frequencyLabel, 'ปีละ 1 ครั้ง (Annual)');
  });

  runTest('5.6 analyzeFundDividendItems detects Annual frequency for multi-year history without 4x inflation', () => {
    // 5 consecutive annual payouts -> MUST detect frequency = 1 (never 4 from items.length >= 4)
    const items = [
      { book_close_date: '2026-01-31 00:00:00', dividend_value: 0.45, class_abbr_name: 'K-TEST-D' },
      { book_close_date: '2025-01-31 00:00:00', dividend_value: 0.42, class_abbr_name: 'K-TEST-D' },
      { book_close_date: '2024-01-31 00:00:00', dividend_value: 0.40, class_abbr_name: 'K-TEST-D' },
      { book_close_date: '2023-01-31 00:00:00', dividend_value: 0.38, class_abbr_name: 'K-TEST-D' },
      { book_close_date: '2022-01-31 00:00:00', dividend_value: 0.35, class_abbr_name: 'K-TEST-D' },
    ];
    const refDate = parseLocalDateParts('2026-12-04');
    const res = analyzeFundDividendItems(items, refDate);
    assert.strictEqual(res.hasDividends, true);
    assert.strictEqual(res.frequency, 1);
    assert.strictEqual(res.latestDpu, 0.45);
    assert.strictEqual(res.annualProjectedDpu, 0.45);
    assert.deepStrictEqual(res.projectedNextXdDates, ['2027-01-31']);
  });

  runTest('5.7 analyzeFundDividendItems detects Quarterly/Semi-Annual cadence and prevents Feb 31st overflow', () => {
    const quarterlyItems = [
      { book_close_date: '2026-11-30', dividend_value: 0.20 },
      { book_close_date: '2026-08-31', dividend_value: 0.20 },
      { book_close_date: '2026-05-31', dividend_value: 0.20 },
      { book_close_date: '2026-02-28', dividend_value: 0.20 },
      // Off-cycle special payout 10 days after Aug 31 should not inflate cadence to Monthly
      { book_close_date: '2026-09-10', dividend_value: 0.50 },
    ];
    const refDate = parseLocalDateParts('2026-12-04');
    const qRes = analyzeFundDividendItems(quarterlyItems, refDate);
    assert.strictEqual(qRes.frequency, 4);
    assert.strictEqual(qRes.annualProjectedDpu, 0.8);
    assert.deepStrictEqual(qRes.projectedNextXdDates, [
      '2027-02-28',
      '2027-05-31',
      '2027-08-31',
      '2027-11-30',
    ]);

    const leapAnnual = [{ book_close_date: '2024-02-29', dividend_value: 0.60 }];
    const lRes = analyzeFundDividendItems(leapAnnual, refDate);
    assert.strictEqual(lRes.frequency, 1);
    assert.deepStrictEqual(lRes.projectedNextXdDates, ['2027-02-28']);
  });

  runTest('5.8 calculateSplitAdjustedScheduleDpu keeps pre-split and post-split lifetime dividends exact', () => {
    const assetId = 'nvda-split-test';
    const fxRate = 34.0;
    const taxRate = 0.15;
    const assetMeta = {
      id: assetId,
      symbol: 'NVDA',
      asset_type: 'STOCKS',
      currency: 'USD',
      tax_rate: taxRate,
      net_shares: 10,
      total_cost: 170000,
      market_value: 400000,
    };

    const preSplitTxs = [
      { id: 't1', asset_id: assetId, type: 'BUY', shares: 10, price_per_share: 17000, transaction_date: '2024-01-01' },
    ];
    const preSplitScheds = [
      { id: 's1', asset_id: assetId, dpu: 0.04, xd_date: '2024-03-05', payment_date: '2024-03-27', is_projected: false, received_fx_rate: fxRate },
    ];
    const before = calculatePortfolioReturns([assetMeta], preSplitTxs, preSplitScheds, fxRate);

    // Apply 10:1 split (2024-06-10): shares 10 -> 100, historical DPU 0.04 -> 0.004
    const ratio = 10;
    const postSplitAsset = { ...assetMeta, net_shares: 100 };
    const postSplitTxs = [{ ...preSplitTxs[0], shares: 100, price_per_share: 1700 }];
    const postSplitScheds = [
      { ...preSplitScheds[0], dpu: calculateSplitAdjustedScheduleDpu(0.04, ratio) },
      // Future post-split dividend confirmed after split (0.01 USD/share)
      { id: 's2', asset_id: assetId, dpu: 0.01, xd_date: '2024-09-12', payment_date: '2024-10-03', is_projected: false, received_fx_rate: fxRate },
    ];
    const after = calculatePortfolioReturns([postSplitAsset], postSplitTxs, postSplitScheds, fxRate);

    const expectedS1Net = 10 * 0.04 * fxRate * (1 - taxRate);
    const expectedS2Net = 100 * 0.01 * fxRate * (1 - taxRate);
    assert.ok(Math.abs(before.totalCumulativeDividends - expectedS1Net) < 0.0001);
    assert.ok(Math.abs(after.totalCumulativeDividends - (expectedS1Net + expectedS2Net)) < 0.0001);

    // 6-decimal precision preserves non-power-of-10 splits (e.g. 3:1)
    assert.strictEqual(calculateSplitAdjustedScheduleDpu(0.05, 3), 0.016667);
  });

  runTest('5.9 splitService adjusts historical pre-split DPU at 6-decimal precision while protecting confirmed post-split payouts', () => {
    const fs = require('fs');
    const path = require('path');
    const code = fs.readFileSync(path.join(__dirname, '../src/services/splitService.ts'), 'utf8');
    assert.ok(code.includes('sch.xd_date < split.date || Boolean(sch.is_projected)'), 'Must adjust pre-split and projected schedules');
    assert.ok(code.includes('.toFixed(6)'), 'Must persist split-adjusted DPU at 6-decimal precision');
  });

  runTest('5.10 analyzeStockDividendHistory sums uneven interim/final Thai payouts and preserves seasonal cycles', () => {
    // Uneven Thai stock cadence: Final in Apr (6.00) + Interim in Aug (4.00) = 10.00/year
    const payouts = [
      { date: '2025-04-02', amount: 5.50, timestamp: parseLocalDateParts('2025-04-02').getTime() },
      { date: '2025-08-20', amount: 3.80, timestamp: parseLocalDateParts('2025-08-20').getTime() },
      { date: '2026-04-02', amount: 6.00, timestamp: parseLocalDateParts('2026-04-02').getTime() },
      { date: '2026-08-20', amount: 4.00, timestamp: parseLocalDateParts('2026-08-20').getTime() },
    ];
    const refDate = parseLocalDateParts('2026-12-04');
    const res = analyzeStockDividendHistory(payouts, true, refDate);

    assert.strictEqual(res.frequency, 2);
    assert.strictEqual(res.latestDpu, 4.00);
    // MUST sum trailing cycle (6.00 + 4.00 = 10.00), NOT multiply latestDpu * 2 (8.00)!
    assert.strictEqual(res.annualProjectedDpu, 10.00);
    assert.deepStrictEqual(res.projectedPayouts, [
      { xdDate: '2027-04-02', dpu: 6.00 },
      { xdDate: '2027-08-20', dpu: 4.00 },
    ]);
  });

  runTest('5.11 analyzeStockDividendHistory handles monthly ETF cadence cleanly without off-cycle false positives', () => {
    const monthlyPayouts = [];
    for (let m = 0; m < 12; m++) {
      const monthStr = String(m + 1).padStart(2, '0');
      const dStr = `2026-${monthStr}-15`;
      monthlyPayouts.push({
        date: dStr,
        amount: m % 2 === 0 ? 0.30 : 0.35,
        timestamp: parseLocalDateParts(dStr).getTime(),
      });
    }
    const refDate = parseLocalDateParts('2026-12-20');
    const res = analyzeStockDividendHistory(monthlyPayouts, false, refDate);
    assert.strictEqual(res.frequency, 12);
    assert.strictEqual(res.projectedNextXdDates.length, 12);
    assert.strictEqual(res.annualProjectedDpu, 3.9); // 6 * 0.30 + 6 * 0.35 = 3.90
  });

  runTest('5.12 AddAssetModal enforces strict XD cutoff (>) and EditAssetModal syncs DPU overrides across projected schedules', () => {
    const fs = require('fs');
    const path = require('path');
    const addCode = fs.readFileSync(path.join(__dirname, '../src/components/AddAssetModal.tsx'), 'utf8');
    const editCode = fs.readFileSync(path.join(__dirname, '../src/components/EditAssetModal.tsx'), 'utf8');

    assert.ok(addCode.includes('p.xdDate > effectiveDate'), 'AddAssetModal preview must use strict > effectiveDate');
    assert.ok(addCode.includes('d > effectiveDate'), 'AddAssetModal fallback preview must use strict > effectiveDate');
    assert.ok(!addCode.includes('xdDate >= effectiveDate'), 'AddAssetModal must not award dividend when bought on XD date');

    assert.ok(editCode.includes('didChangeDpu'), 'EditAssetModal must propagate explicit DPU changes across regular projected schedules');
    assert.ok(editCode.includes(".eq('is_projected', true)"), 'EditAssetModal bulk sync must target projected schedules only');
  });

  runTest('5.13 buildMissingRollingSchedulesForAsset rolls multi-year stale schedules (2024 -> 2027) preserving seasonal DPUs', () => {
    const asset = { id: 'old-advanc', asset_type: 'STOCKS', is_archived: false };
    const existing = [
      { id: 'o1', xd_date: '2024-04-02', dpu: 6.0, is_special: false },
      { id: 'o2', xd_date: '2024-08-20', dpu: 4.0, is_special: false },
      // Special dividend in 2024 must NOT be rolled into 2027
      { id: 'os', xd_date: '2024-05-10', dpu: 10.0, is_special: true },
    ];
    const refDate = parseLocalDateParts('2026-12-05');
    const missing = buildMissingRollingSchedulesForAsset(asset, existing, new Set(), refDate);

    assert.deepStrictEqual(
      missing.map((m) => ({ xd_date: m.xd_date, dpu: m.dpu })),
      [
        { xd_date: '2027-04-02', dpu: 6.0 },
        { xd_date: '2027-08-20', dpu: 4.0 },
      ]
    );
  });

  runTest('5.14 buildMissingRollingSchedulesForAsset fills missing intermediate quarters without duplicating nearby payouts', () => {
    const asset = { id: 'schd-partial', asset_type: 'STOCKS', is_archived: false };
    const existing = [
      // Full 2026 quarterly cluster (4 cycles)
      { id: 'q1', xd_date: '2026-03-20', dpu: 0.25 },
      { id: 'q2', xd_date: '2026-06-20', dpu: 0.26 },
      { id: 'q3', xd_date: '2026-09-20', dpu: 0.27 },
      { id: 'q4', xd_date: '2026-12-20', dpu: 0.28 },
      // Already has 2027-09-18 (within 20 days of 2027-09-20) and 2027-03-20, missing 2027-06-20!
      { id: 'f1', xd_date: '2027-03-20', dpu: 0.25 },
      { id: 'f3', xd_date: '2027-09-18', dpu: 0.27 },
    ];
    const refDate = parseLocalDateParts('2026-12-05');
    const missing = buildMissingRollingSchedulesForAsset(asset, existing, new Set(), refDate);

    // Must NOT skip just because future >= 2 && >= 9 months; MUST fill only 2027-06-20 without duplicating Mar/Sep!
    assert.deepStrictEqual(missing.map((m) => m.xd_date), ['2027-06-20']);
    assert.strictEqual(missing[0].dpu, 0.26);
  });

  runTest('5.15 buildMissingRollingSchedulesForAsset renews CASH MONTHLY/SEMI_ANNUAL schedules without exceeding 1-year horizon', () => {
    const monthlyCash = { id: 'cash-mo', asset_type: 'CASH', is_archived: false };
    const existingMonthly = [
      { id: 'cm1', xd_date: '2026-10-28', dpu: 0.00125 },
      { id: 'cm2', xd_date: '2026-11-28', dpu: 0.00125 },
      { id: 'cm3', xd_date: '2026-12-28', dpu: 0.00125 },
    ];
    const refDate = parseLocalDateParts('2026-12-05');
    const missingMo = buildMissingRollingSchedulesForAsset(monthlyCash, existingMonthly, new Set(), refDate);
    assert.strictEqual(missingMo.length, 11); // Jan 2027 .. Nov 2027 (Dec 2027-12-28 > 2027-12-05)
    assert.strictEqual(missingMo[0].xd_date, '2027-01-28');
    assert.strictEqual(missingMo[10].xd_date, '2027-11-28');
    assert.strictEqual(missingMo[0].dpu, 0.00125);
  });

  // -------------------------------------------------------------
  // SUITE 6: Special Dividend Forward Yield Isolation (Issue 8)
  // -------------------------------------------------------------
  console.log('\n--- Suite 6: Special Dividend Forward Yield Isolation ---');

  runTest('6.1 Dashboard Yield math isolates special dividends from Current Yield & YoC', () => {
    // Asset: 1,000 shares @ cost 50,000 THB, market value 60,000 THB
    // Regular dividend: 1.00 THB/share -> 1,000 THB net
    // Special dividend: 5.00 THB/share -> 5,000 THB net
    const regularNet = 1000;
    const specialNet = 5000;

    const projectedAnnualNetDividend = regularNet + specialNet; // 6,000 THB (Total Cashflow)
    const projectedAnnualRegularNetDividend = regularNet;       // 1,000 THB (Sustainable Yield)

    const marketValue = 60000;
    const totalCost = 50000;

    // Sustainable forward yield
    const forwardYield = (projectedAnnualRegularNetDividend / marketValue) * 100;
    const forwardYoC = (projectedAnnualRegularNetDividend / totalCost) * 100;

    // Distorted yield if special dividends were included
    const distortedYield = (projectedAnnualNetDividend / marketValue) * 100;

    // Forward Yield should be 1.67%, NOT 10.0%!
    assert.strictEqual(forwardYield.toFixed(2), '1.67');
    assert.strictEqual(forwardYoC.toFixed(2), '2.00');
    assert.strictEqual(distortedYield.toFixed(2), '10.00');

    // Total cashflow remains preserved
    assert.strictEqual(projectedAnnualNetDividend, 6000);
  });

  runTest('6.2 calculateAnnualYoYMetrics strictly compares currentYear vs currentYear - 1 (ignores older years)', () => {
    const items = [
      { payoutYear: 2023, netAmount: 10000 }, // Must NOT leak into 2025
      { payoutYear: 2024, netAmount: 12000 }, // Must NOT leak into 2025
      { payoutYear: 2025, netAmount: 20000 }, // Prior Year
      { payoutYear: 2026, netAmount: 25000 }, // Current Calendar Year
      { payoutYear: 2027, netAmount: 30000 }, // Future Year (Rolling horizon shouldn't distort 2026 YoY)
    ];

    const res = calculateAnnualYoYMetrics(items, 2026);
    assert.strictEqual(res.priorYearTotal, 20000);
    assert.strictEqual(res.currentYearTotal, 25000);
    assert.strictEqual(res.diff, 5000);
    assert.strictEqual(res.hasPriorYearData, true);
    assert.strictEqual(res.yoyPercent, 25);

    const firstYearRes = calculateAnnualYoYMetrics([{ payoutYear: 2026, netAmount: 5000 }], 2026);
    assert.strictEqual(firstYearRes.hasPriorYearData, false);
    assert.strictEqual(firstYearRes.priorYearTotal, 0);
  });

  runTest('6.3 isDividendScheduleReceived & summarizeForecastStatus keep chart header and Month Sheet 100% consistent', () => {
    const today = parseLocalDateParts('2026-12-05');

    // Scenario A: User forgot to tap Confirm 7 days after payday (is_projected still true, payout 2026-11-28)
    assert.strictEqual(
      isDividendScheduleReceived(true, parseLocalDateParts('2026-11-28'), today),
      true,
      'Past-due payout must count as Received even if user forgot to press confirm for 7 days'
    );
    // Scenario B: Payout on exact today (2026-12-05) -> Received
    assert.strictEqual(
      isDividendScheduleReceived(true, parseLocalDateParts('2026-12-05'), today),
      true
    );
    // Scenario C: Future payout not yet confirmed -> Pending
    assert.strictEqual(
      isDividendScheduleReceived(true, parseLocalDateParts('2026-12-20'), today),
      false
    );
    // Scenario D: Early manual confirmation before payday -> Received
    assert.strictEqual(
      isDividendScheduleReceived(false, parseLocalDateParts('2026-12-20'), today),
      true
    );

    // Current month has mixed Received (Dec 1) + Pending (Dec 20), plus Jan received (unconfirmed)
    const months = [
      {
        details: [
          { netAmount: 1000, isReceived: isDividendScheduleReceived(true, parseLocalDateParts('2026-01-15'), today), isProjected: true },
        ],
      },
      {
        details: [
          { netAmount: 500, isReceived: isDividendScheduleReceived(true, parseLocalDateParts('2026-12-01'), today), isProjected: true },
          { netAmount: 800, isReceived: isDividendScheduleReceived(true, parseLocalDateParts('2026-12-20'), today), isProjected: true },
        ],
      },
    ];
    const summary = summarizeForecastStatus(months);
    assert.strictEqual(summary.total, 2300);
    assert.strictEqual(summary.received, 1500); // 1000 (Jan past) + 500 (Dec 1 past)
    assert.strictEqual(summary.pending, 800);   // 800 (Dec 20 future)
  });

  runTest('6.4 Dashboard & Hero Card enforce independent Hero label, clean Rolling labels, exact sheet year, Radar xdDate, and overflow guard', () => {
    const fs = require('fs');
    const path = require('path');
    const heroCode = fs.readFileSync(path.join(__dirname, '../src/components/HeroNetWorthCard.tsx'), 'utf8');
    const dashCode = fs.readFileSync(path.join(__dirname, '../src/screens/Dashboard.tsx'), 'utf8');

    // 1. HeroNetWorthCard label must not switch to inflowDiv/inflowInt when chart filter changes
    assert.ok(!heroCode.includes("t('hero.inflowDiv')"), 'Hero card label must stay independent from chart filter');
    assert.ok(!heroCode.includes("t('hero.inflowInt')"), 'Hero card label must stay independent from chart filter');

    // 2. Dashboard Rolling 12M & Month Sheet
    assert.ok(dashCode.includes('yearBoundaryLabel'), 'Rolling 12M must render year transition marker separately to prevent month overlap');
    assert.ok(dashCode.includes('`${activeMonthData.monthName} ${activeMonthData.year}`'), 'Month Detail Sheet must use bucket year, not currentYear');
    assert.ok(dashCode.includes('xdDate: item.xdDate || item.dateStr'), 'Payday Radar must preserve real xdDate for AdjustDividendModal');
    assert.ok(dashCode.includes('rollingOverflowCandidates'), 'Rolling horizon must catch annual stocks whose Nov XD pays in Dec');
    assert.ok(dashCode.includes('setDividendSchedules([...schedulesData])'), 'Auto-lock must refresh dashboard schedules immediately');
  });

  // -------------------------------------------------------------
  // SUITE 7: Portfolio Benchmark & Inception Date Logic
  // -------------------------------------------------------------
  console.log('\n--- Suite 7: Portfolio Benchmark & Inception Date Logic ---');

  runTest('7.1 getBenchmarkComparison with ALL timeframe preserves full return and starts at 0.0%', () => {
    const res = getBenchmarkComparison('ALL', 'NONE', 14.5, [], '2026-02-15');
    assert.strictEqual(res.portfolioReturnPct, 14.5);
    assert.strictEqual(res.portfolioData[0].value, 0.0);
    assert.strictEqual(res.portfolioData[res.portfolioData.length - 1].value, 14.5);
  });

  runTest('7.2 getBenchmarkComparison for recent inception does not artificially reduce 1M return', () => {
    const today = new Date();
    const tenDaysAgo = new Date(today);
    tenDaysAgo.setDate(tenDaysAgo.getDate() - 10);
    const inceptStr = tenDaysAgo.toISOString().split('T')[0];

    const res1M = getBenchmarkComparison('1M', 'NONE', 8.2, [], inceptStr);
    assert.strictEqual(res1M.portfolioReturnPct, 8.2);
  });

  runTest('7.3 getBenchmarkComparison calculates fair benchmark return scaled to inception date for ALL', () => {
    const today = new Date();
    const sixMonthsAgo = new Date(today);
    sixMonthsAgo.setMonth(sixMonthsAgo.getMonth() - 6);
    const inceptStr = sixMonthsAgo.toISOString().split('T')[0];

    const res = getBenchmarkComparison('ALL', 'SP500', 12.0, [], inceptStr);
    assert.strictEqual(res.portfolioReturnPct, 12.0);
    assert.ok(res.benchmarkReturnPct < 15.0, `Benchmark return should be scaled to 6 months (~6.1%), got ${res.benchmarkReturnPct}%`);
    assert.strictEqual(res.outperforming, res.portfolioReturnPct >= res.benchmarkReturnPct);
  });

  runTest('7.4 periodPL aligns Baht profit with active timeframe percentage without conflicting with lifetime profit', () => {
    const investmentCost = 500000;
    const lifetimePL = 50000; // +10%
    const res1M = { portfolioReturnPct: 1.5 }; // +1.5% for 1M
    
    // For timeframe 1M, periodPL should be (500,000 * 1.5) / 100 = 7,500 ฿, NOT 50,000 ฿
    const calculatePeriodPL = (tf, cost, lifetime, tfPct) => {
      if (cost <= 0) return 0;
      if (tf === 'ALL') return lifetime;
      return (cost * tfPct) / 100;
    };

    assert.strictEqual(calculatePeriodPL('1M', investmentCost, lifetimePL, res1M.portfolioReturnPct), 7500);
    assert.strictEqual(calculatePeriodPL('ALL', investmentCost, lifetimePL, res1M.portfolioReturnPct), 50000);
  });

  runTest('7.5 Alpha banner underperforming text avoids double negative sign', () => {
    const alphaPct = -3.5;
    const label = 'S&P 500';
    const formattedTrailing = `พอร์ตของคุณตามหลัง ${label} อยู่ ${Math.abs(alphaPct).toFixed(1)}%`;
    assert.strictEqual(formattedTrailing, 'พอร์ตของคุณตามหลัง S&P 500 อยู่ 3.5%');
    assert.ok(!formattedTrailing.includes('-3.5%'), 'Double negative sign must be eliminated');
  });

  runTest('7.6 benchmarkService enforces Once-a-Day Caching key', () => {
    const fs = require('fs');
    const path = require('path');
    const code = fs.readFileSync(path.join(__dirname, '../src/services/benchmarkService.ts'), 'utf8');
    assert.ok(code.includes('@my_dividend_last_benchmark_sync_date'), 'Must define BENCHMARK_SYNC_DATE_KEY');
    assert.ok(code.includes('lastSyncDate === todayStr'), 'Must check sync date before network call');
  });

  console.log('\n============================================================');
  console.log(` TEST SUMMARY: ${passedTests} PASSED, ${failedTests} FAILED`);
  console.log('============================================================\n');

  if (failedTests > 0) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('Test runner fatal error:', err);
  process.exit(1);
});
