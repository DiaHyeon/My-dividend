// บริการซิงค์และอัปเดตราคาตลาดประจำวัน (Daily Market Price Sync) สำหรับหุ้นและกองทุนรวม พร้อมระบบต่ออายุรอบเงินปันผลอัตโนมัติ (Rolling Schedules)
import AsyncStorage from '@react-native-async-storage/async-storage';
import { supabase } from '../lib/supabase';
import { AssetSummary, DividendSchedule } from '../types/database';
import { fetchStockPrice } from './stockService';
import { fetchFundNav } from './fundService';
import { getAssetCurrency, getCachedExchangeRate, resolveIsUSStock } from './currencyService';
import { clear7DayHistoryCache } from './historyService';
import { getLocalDateString, parseLocalDateParts, estimatePayoutDate, computeLearnedPayoutLag } from '../utils/dateUtils';
import { detectCashFrequency } from './taxService';
import { getSpecialScheduleIds } from '../components/AdjustDividendModal';
import { portfolioEvents, PortfolioEventSource } from './eventService';

const LAST_SYNC_DATE_KEY = '@my_dividend_last_price_sync_date';

// Shared in-flight promise so concurrent callers await the same sync run instead of returning false early
let activeSyncPromise: Promise<boolean> | null = null;
let activeSyncForce = false;

/**
 * บวกเดือนอย่างปลอดภัยโดยไม่เกิดปัญหา 31st-day overflow
 */
function addMonthsSafe(dateStr: string, months: number): string {
  const parts = dateStr.split('-').map(Number);
  if (parts.length < 3 || isNaN(parts[0])) return dateStr;
  const [y, m, d] = parts;
  let targetYear = y;
  let targetMonth = m - 1 + months;
  targetYear += Math.floor(targetMonth / 12);
  targetMonth = ((targetMonth % 12) + 12) % 12;
  const maxDays = new Date(targetYear, targetMonth + 1, 0).getDate();
  const safeDay = Math.min(d, maxDays);
  return `${targetYear}-${String(targetMonth + 1).padStart(2, '0')}-${String(safeDay).padStart(2, '0')}`;
}

/**
 * Checks whether prices have already been synchronized today.
 */
export async function hasSyncedToday(): Promise<boolean> {
  try {
    const lastSyncDate = await AsyncStorage.getItem(LAST_SYNC_DATE_KEY);
    return lastSyncDate === getLocalDateString();
  } catch {
    return false;
  }
}

export interface RollingScheduleCandidate {
  asset_id: string;
  dpu: number;
  xd_date: string;
  is_projected: boolean;
}

/**
 * คำนวณรอบปันผล/ดอกเบี้ย 12 เดือนข้างหน้าที่ขาดหายสำหรับสินทรัพย์ 1 ตัว (Exported for unit testing)
 * - รองรับกรณีตารางเก่าใน DB ค้างอยู่เกิน 1 ปี (Roll วนทีละ +12 เดือนจนถึงช่วง 12 เดือนข้างหน้า)
 * - เติมรอบปกติที่ขาดระหว่างทางสำหรับหุ้นจ่ายหลายงวดต่อปี โดยไม่สร้างซ้ำในเดือน/ช่วง 20 วันเดียวกัน
 */
export function buildMissingRollingSchedulesForAsset(
  asset: Pick<AssetSummary, 'id' | 'asset_type' | 'is_archived'>,
  existingList: { id?: string; xd_date: string; dpu?: number | null; is_special?: boolean | null }[],
  specialIds: Set<string> = new Set(),
  referenceDate: Date = new Date()
): RollingScheduleCandidate[] {
  if (!asset?.id || asset.is_archived) return [];

  const today = new Date(
    referenceDate.getFullYear(),
    referenceDate.getMonth(),
    referenceDate.getDate()
  );
  const todayKey = getLocalDateString(today);
  const oneYearAhead = new Date(today);
  oneYearAhead.setFullYear(today.getFullYear() + 1);
  const oneYearAheadKey = getLocalDateString(oneYearAhead);
  const nineMonthsAheadTime = new Date(today.getFullYear(), today.getMonth() + 9, 1).getTime();

  const isSpecialSched = (s: any) => Boolean(s?.is_special) || (s?.id ? specialIds.has(s.id) : false);
  const sortedList = [...existingList].sort((a, b) => (a.xd_date || '').localeCompare(b.xd_date || ''));
  const regularList = sortedList.filter((s) => Number(s.dpu) > 0 && !isSpecialSched(s));

  const futureRegular = regularList.filter((s) => s.xd_date >= todayKey && s.xd_date <= oneYearAheadKey);
  const pastRegular = regularList.filter((s) => s.xd_date <= todayKey);

  // ยึดชุดรอบปกติล่าสุดจากประวัติที่ผ่านมาแล้ว (pastRegular) เป็นหลัก เพื่อไม่ให้รอบอนาคตที่มีอยู่บางส่วนมาบดบังไตรมาสที่ขาดหาย
  const anchorRecord =
    pastRegular.length > 0
      ? pastRegular[pastRegular.length - 1]
      : regularList[regularList.length - 1];
  const anchorCutoff = anchorRecord
    ? (() => {
        const d = parseLocalDateParts(anchorRecord.xd_date) || new Date(today);
        d.setDate(d.getDate() - 350);
        return getLocalDateString(d);
      })()
    : '';
  const recentCluster = anchorRecord
    ? regularList.filter((s) => s.xd_date >= anchorCutoff && s.xd_date <= anchorRecord.xd_date)
    : [];
  const latestExisting = regularList[regularList.length - 1];

  // สำหรับ CASH หรือกรณีมีตารางครบ 12 เดือนข้างหน้าแล้ว สามารถข้ามได้ทันที
  if (asset.asset_type === 'CASH') {
    const hasCashLate = futureRegular.some((s) => {
      const d = parseLocalDateParts(s.xd_date);
      return d ? d.getTime() >= nineMonthsAheadTime : false;
    });
    const cashFreq = detectCashFrequency(sortedList.map((s) => s.xd_date));
    const expectedCash = cashFreq === 'MONTHLY' ? 12 : cashFreq === 'SEMI_ANNUAL' ? 2 : 1;
    if (hasCashLate && futureRegular.length >= expectedCash) {
      return [];
    }
  }

  const newItems: RollingScheduleCandidate[] = [];
  const existingDates = new Set(sortedList.map((s) => s.xd_date));
  const coveredTimestamps: number[] = regularList
    .filter((s) => s.xd_date >= todayKey)
    .map((s) => parseLocalDateParts(s.xd_date)?.getTime() || 0)
    .filter((t) => t > 0);

  const hasConflictNearby = (dateStr: string): boolean => {
    if (existingDates.has(dateStr)) return true;
    const t = parseLocalDateParts(dateStr)?.getTime();
    if (!t) return false;
    return coveredTimestamps.some((ct) => Math.abs(ct - t) < 20 * 86400000);
  };

  if (asset.asset_type === 'CASH') {
    const cashFreq = detectCashFrequency(sortedList.map((s) => s.xd_date));
    const divisor = cashFreq === 'MONTHLY' ? 12 : cashFreq === 'SEMI_ANNUAL' ? 2 : 1;
    const currentYear = today.getFullYear();
    const candidateDates: string[] = [];

    if (cashFreq === 'MONTHLY') {
      for (const yr of [currentYear, currentYear + 1]) {
        for (let m = 0; m < 12; m++) {
          candidateDates.push(`${yr}-${String(m + 1).padStart(2, '0')}-28`);
        }
      }
    } else if (cashFreq === 'SEMI_ANNUAL') {
      for (const yr of [currentYear, currentYear + 1]) {
        candidateDates.push(`${yr}-06-30`, `${yr}-12-31`);
      }
    } else {
      for (const yr of [currentYear, currentYear + 1]) {
        candidateDates.push(`${yr}-12-31`);
      }
    }

    const validCashScheds = sortedList.filter((s) => Number(s.dpu) > 0);
    const prevSched = validCashScheds[validCashScheds.length - 1];
    const defaultAnnualRate = 0.015;
    const dpuToUse = prevSched
      ? Number(prevSched.dpu)
      : Number((defaultAnnualRate / divisor).toFixed(6));

    for (const cDate of candidateDates) {
      if (cDate >= todayKey && cDate <= oneYearAheadKey && !existingDates.has(cDate)) {
        newItems.push({
          asset_id: asset.id,
          dpu: dpuToUse,
          xd_date: cDate,
          is_projected: true,
        });
        existingDates.add(cDate);
      }
    }
    return newItems;
  }

  // สำหรับ STOCKS และ FUNDS
  if (regularList.length === 0) return [];
  const latestDpu = Number(latestExisting.dpu);

  // กลยุทธ์ที่ 1 (Multi-Year Same-Month Roll):
  // ดึงรอบปกติจากชุด 13 เดือนล่าสุดของข้อมูลที่มีอยู่ แล้ว Roll ทีละ +12 เดือนจนเข้ามาอยู่ใน [todayKey, oneYearAheadKey]
  let generatedAny = false;
  for (const seedSched of recentCluster) {
    let rolledDate = addMonthsSafe(seedSched.xd_date, 12);
    let yearGuard = 0;
    while (rolledDate < todayKey && yearGuard < 10) {
      yearGuard++;
      rolledDate = addMonthsSafe(rolledDate, 12);
    }

    if (rolledDate >= todayKey && rolledDate <= oneYearAheadKey && !hasConflictNearby(rolledDate)) {
      newItems.push({
        asset_id: asset.id,
        dpu: Number(seedSched.dpu) > 0 ? Number(seedSched.dpu) : latestDpu,
        xd_date: rolledDate,
        is_projected: true,
      });
      existingDates.add(rolledDate);
      const rolledTs = parseLocalDateParts(rolledDate)?.getTime();
      if (rolledTs) coveredTimestamps.push(rolledTs);
      generatedAny = true;
    }
  }

  // กลยุทธ์ที่ 2 (Fallback กรณีมีประวัติแค่งวดเดียว หรือยังไม่มีรอบพอใน 12 เดือนข้างหน้า)
  const totalFutureRegular = futureRegular.length + newItems.length;
  if (!generatedAny && totalFutureRegular === 0) {
    const oneYearAgoDate = new Date(today);
    oneYearAgoDate.setFullYear(today.getFullYear() - 1);
    const oneYearAgoKey = getLocalDateString(oneYearAgoDate);

    const trailingScheds = regularList.filter((s) => s.xd_date >= oneYearAgoKey && s.xd_date <= todayKey);
    const trailingCount = trailingScheds.length;

    const stepMonths =
      trailingCount >= 10 ? 1 : trailingCount >= 3 ? 3 : trailingCount >= 2 ? 6 : 12;

    let currentDateStr = latestExisting.xd_date;
    let guard = 0;
    while (guard < 36) {
      guard++;
      currentDateStr = addMonthsSafe(currentDateStr, stepMonths);
      if (currentDateStr > oneYearAheadKey) break;

      if (currentDateStr >= todayKey && !hasConflictNearby(currentDateStr)) {
        newItems.push({
          asset_id: asset.id,
          dpu: latestDpu,
          xd_date: currentDateStr,
          is_projected: true,
        });
        existingDates.add(currentDateStr);
        coveredTimestamps.push(new Date(currentDateStr).getTime());
      }
    }
  }

  return newItems;
}

/**
 * ตรวจสอบและต่ออายุรอบเงินปันผล/ดอกเบี้ย 12 เดือนล่วงหน้า (Rolling Dividend Schedule Generator)
 * ป้องกันปัญหารอบปันผลหมดอายุกลายเป็น 0 เมื่อเวลาผ่านไปข้ามปี
 */
export async function rollExpiredDividendSchedulesIfNeeded(assets: AssetSummary[]): Promise<number> {
  const activeAssets = assets.filter((a) => a.id && !a.is_archived);
  if (activeAssets.length === 0) return 0;

  try {
    const specialIds = await getSpecialScheduleIds().catch(() => new Set<string>());

    const activeAssetIds = activeAssets.map((a) => a.id);
    const { data: allSchedules, error } = await supabase
      .from('dividend_schedules')
      .select('*')
      .in('asset_id', activeAssetIds)
      .order('xd_date', { ascending: true });

    if (error || !allSchedules) {
      return 0;
    }

    const schedulesByAsset = new Map<string, any[]>();
    allSchedules.forEach((s) => {
      const list = schedulesByAsset.get(s.asset_id) || [];
      list.push(s);
      schedulesByAsset.set(s.asset_id, list);
    });

    const newSchedulesToInsert: RollingScheduleCandidate[] = [];
    const today = new Date();

    for (const asset of activeAssets) {
      const existingList = schedulesByAsset.get(asset.id) || [];
      const missing = buildMissingRollingSchedulesForAsset(asset, existingList, specialIds, today);
      if (missing.length > 0) {
        newSchedulesToInsert.push(...missing);
      }
    }

    if (newSchedulesToInsert.length > 0) {
      const { error: insertErr } = await supabase
        .from('dividend_schedules')
        .insert(newSchedulesToInsert);

      if (insertErr) {
        console.warn('[RollingSchedules] Failed to insert rolling schedules:', insertErr.message);
        return 0;
      }
      return newSchedulesToInsert.length;
    }

    return 0;
  } catch (err: any) {
    console.warn('[RollingSchedules] Error during rolling schedules check:', err?.message || err);
    return 0;
  }
}

/**
 * Synchronizes latest market prices and NAVs for active holdings.
 * - Runs automatically on first app open of the day (once-a-day).
 * - Runs on-demand when user pulls to refresh (force = true).
 * - Updates Supabase `assets.current_price` so SQL view `view_asset_summary` re-computes all metrics.
 * - Checks and rolls forward expired dividend schedules.
 * 
 * @returns boolean indicating whether any asset price or schedule was updated in the database.
 */
export async function syncDailyPricesIfNeeded(
  assets: AssetSummary[],
  force: boolean = false,
  source?: PortfolioEventSource
): Promise<boolean> {
  if (!assets || assets.length === 0) {
    return false;
  }

  // Wait for any in-flight sync instead of returning false early, so all mounted tabs get the updated result
  if (activeSyncPromise) {
    if (force && !activeSyncForce) {
      await activeSyncPromise;
    } else {
      return await activeSyncPromise;
    }
  }

  activeSyncForce = force;
  let runPromise!: Promise<boolean>;
  runPromise = runDailyPriceSync(assets, force, source).finally(() => {
    if (activeSyncPromise === runPromise) {
      activeSyncPromise = null;
      activeSyncForce = false;
    }
  });
  activeSyncPromise = runPromise;

  return await runPromise;
}

async function runDailyPriceSync(
  assets: AssetSummary[],
  force: boolean,
  source?: PortfolioEventSource
): Promise<boolean> {
  const todayKey = getLocalDateString();

  // If not forced and already synced today, skip external network calls
  if (!force) {
    try {
      const lastSync = await AsyncStorage.getItem(LAST_SYNC_DATE_KEY);
      if (lastSync === todayKey) {
        return false;
      }
    } catch {
      // Proceed on cache read error
    }
  }

  try {
    if (force) {
      await clear7DayHistoryCache();
    }

    // 1. Fetch current exchange rate for US stock conversions
    let fxRate = await getCachedExchangeRate();
    if (!fxRate || fxRate <= 0) {
      fxRate = 34.0;
    }

    // Filter to active non-CASH assets (CASH deposits maintain constant 1.0000 unit base)
    const eligibleAssets = assets.filter(
      (a) => a.id && a.symbol && a.asset_type !== 'CASH' && !a.is_archived
    );

    let priceUpdates: { id: string; symbol: string; newPriceTHB: number }[] = [];
    let successfulFetchCount = 0;

    if (eligibleAssets.length > 0) {
      // 2. Fetch latest quotes in small batches with gentle throttling to protect upstream APIs against rate limits (HTTP 429)
      const BATCH_SIZE = 3;

      for (let i = 0; i < eligibleAssets.length; i += BATCH_SIZE) {
        const batch = eligibleAssets.slice(i, i + BATCH_SIZE);

        await Promise.all(
          batch.map(async (asset) => {
            try {
              const rawSymbol = asset.symbol.trim().toUpperCase();

              if (asset.asset_type === 'STOCKS') {
                const currency = await getAssetCurrency(
                  asset.id,
                  asset.symbol,
                  asset.tax_rate,
                  asset.asset_type,
                  asset.currency
                );
                const rawMarketPrice = await fetchStockPrice(rawSymbol, undefined, currency);
                if (rawMarketPrice !== null && !isNaN(rawMarketPrice) && rawMarketPrice > 0) {
                  successfulFetchCount++;
                  const priceTHB = currency === 'USD' ? rawMarketPrice * fxRate : rawMarketPrice;
                  const roundedTHB = Number(priceTHB.toFixed(4));

                  const oldPrice = Number(asset.current_price) || 0;
                  // Check if price changed by more than 0.0001
                  if (Math.abs(roundedTHB - oldPrice) > 0.0001) {
                    priceUpdates.push({
                      id: asset.id,
                      symbol: rawSymbol,
                      newPriceTHB: roundedTHB,
                    });
                  }
                }
              } else if (asset.asset_type === 'FUNDS') {
                const navResult = await fetchFundNav(undefined, rawSymbol);
                if (navResult && !isNaN(navResult.latestNav) && navResult.latestNav > 0) {
                  successfulFetchCount++;
                  const roundedTHB = Number(navResult.latestNav.toFixed(4));
                  const oldPrice = Number(asset.current_price) || 0;

                  if (Math.abs(roundedTHB - oldPrice) > 0.0001) {
                    priceUpdates.push({
                      id: asset.id,
                      symbol: rawSymbol,
                      newPriceTHB: roundedTHB,
                    });
                  }
                }
              }
            } catch (assetErr: any) {
              console.warn(`Price sync notice for ${asset.symbol}:`, assetErr?.message || assetErr);
            }
          })
        );

        // Brief delay between batches to respect upstream API rate limits
        if (i + BATCH_SIZE < eligibleAssets.length) {
          await new Promise((resolve) => setTimeout(resolve, 150));
        }
      }

      // 3. Batch update changed assets in Supabase
      if (priceUpdates.length > 0) {
        await Promise.all(
          priceUpdates.map(async (u) => {
            const { error } = await supabase
              .from('assets')
              .update({ current_price: u.newPriceTHB })
              .eq('id', u.id);

            if (error) {
              console.warn(`Failed to update price for ${u.symbol}:`, error.message);
            }
          })
        );
      }
    }

    // 4. Auto-roll expired dividend schedules for all active assets
    let schedulesRolledCount = 0;
    try {
      schedulesRolledCount = await rollExpiredDividendSchedulesIfNeeded(assets);
    } catch (schedErr) {
      console.warn('Roll expired dividend schedules notice:', schedErr);
    }

    // 4.1 Auto-lock past foreign dividend schedules FX rates for unconfirmed payouts
    try {
      const activeList = assets.filter((a) => a.id && !a.is_archived);
      const activeIds = activeList.map((a) => a.id).filter(Boolean);
      if (activeIds.length > 0) {
        const { data: allSchedules } = await supabase
          .from('dividend_schedules')
          .select('*')
          .in('asset_id', activeIds);
        if (allSchedules && allSchedules.length > 0) {
          await autoLockPastForeignDividendRates(activeList, allSchedules as DividendSchedule[], fxRate);
        }
      }
    } catch (fxErr) {
      console.warn('Auto-lock foreign dividend rates notice:', fxErr);
    }

    // 5. Record successful sync date for today only if at least one quote succeeded or no eligible assets
    if (successfulFetchCount > 0 || eligibleAssets.length === 0) {
      await AsyncStorage.setItem(LAST_SYNC_DATE_KEY, todayKey);
    }

    const hasUpdates = priceUpdates.length > 0 || schedulesRolledCount > 0;
    if (hasUpdates && source) {
      portfolioEvents.emitRefresh({ source, forcePrices: force });
    }

    return hasUpdates;
  } catch (err: any) {
    console.warn('Daily price sync execution failed:', err?.message || err);
    return false;
  }
}

/**
 * ตรวจสอบและ Auto-Lock อัตราแลกเปลี่ยน (received_fx_rate) สำหรับเงินปันผลต่างประเทศที่ถึงวันจ่ายเงินแล้ว
 * ป้องกันยอดเงินปันผลในอดีตผันผวนตามค่าเงินบาทในอนาคต หากผู้ใช้ไม่ได้กดปุ่มยืนยันด้วยตนเอง
 */
export async function autoLockPastForeignDividendRates(
  assets: AssetSummary[],
  schedules: DividendSchedule[],
  exchangeRate: number
): Promise<number> {
  if (!exchangeRate || exchangeRate <= 0) return 0;

  const today = new Date();
  today.setHours(0, 0, 0, 0);

  const schedulesByAsset = new Map<string, DividendSchedule[]>();
  schedules.forEach((s) => {
    const list = schedulesByAsset.get(s.asset_id) || [];
    list.push(s);
    schedulesByAsset.set(s.asset_id, list);
  });

  const assetMap = new Map<string, AssetSummary>();
  assets.forEach((a) => assetMap.set(a.id, a));

  const toLock: { schedule: DividendSchedule; lockedRate: number }[] = [];
  const lockedRate = Number(exchangeRate.toFixed(4));

  for (const s of schedules) {
    const parentAsset = assetMap.get(s.asset_id);
    if (!parentAsset) continue;

    const isUS = resolveIsUSStock(parentAsset);
    if (!isUS) continue;

    // ถ้ามีการล็อกเรทแล้ว ไม่ต้องล็อกซ้ำ
    if (s.received_fx_rate && Number(s.received_fx_rate) > 0) continue;

    const assetScheds = schedulesByAsset.get(s.asset_id) || [];
    const learnedLag = computeLearnedPayoutLag(assetScheds);
    const payoutDateObj = estimatePayoutDate(s.xd_date, s.payment_date, {
      isUS: true,
      learnedLagDays: learnedLag,
    });
    if (!payoutDateObj) continue;
    payoutDateObj.setHours(0, 0, 0, 0);

    // ถ้าวันจ่ายเงินผ่านไปแล้ว (<= today) ให้ Auto-Lock เรท
    if (payoutDateObj.getTime() <= today.getTime()) {
      toLock.push({ schedule: s, lockedRate });
    }
  }

  if (toLock.length === 0) return 0;

  let lockedCount = 0;
  for (const item of toLock) {
    try {
      const { error } = await supabase
        .from('dividend_schedules')
        .update({
          received_fx_rate: item.lockedRate,
          is_projected: false,
        })
        .eq('id', item.schedule.id);

      if (!error) {
        item.schedule.received_fx_rate = item.lockedRate;
        item.schedule.is_projected = false;
        lockedCount++;
      }
    } catch {
      // ignore
    }
  }

  return lockedCount;
}
