// บริการคำนวณและดึงข้อมูลผลตอบแทนเปรียบเทียบระหว่างพอร์ตการลงทุนกับดัชนีตลาดชั้นนำ (SET, S&P 500, NASDAQ) ตามช่วงเวลา
import AsyncStorage from '@react-native-async-storage/async-storage';
import { AssetSummary } from '../types/database';
import { invokeStockProxy } from './proxyClient';
import { supabase } from '../lib/supabase';
import { getLocalDateString } from '../utils/dateUtils';
import { translate } from '../i18n/core';

export type BenchmarkType = 'NONE' | 'SET' | 'SP500' | 'NASDAQ';
export type TimeframeType = '1M' | '3M' | '6M' | '1Y' | 'ALL';

export interface ChartPoint {
  value: number;
  label?: string;
  dataPointText?: string;
}

export interface BenchmarkComparisonResult {
  portfolioData: ChartPoint[];
  benchmarkData: ChartPoint[];
  portfolioReturnPct: number;
  benchmarkReturnPct: number;
  alphaPct: number;
  benchmarkName: string;
  outperforming: boolean;
  isLive?: boolean;
}

export const BENCHMARKS: { id: BenchmarkType; label: string; shortLabel: string; name: string; color: string; icon: string; symbol: string }[] = [
  { id: 'NONE', label: 'พอร์ตเดี่ยว', shortLabel: 'พอร์ตเดี่ยว', name: 'ไม่เปรียบเทียบ', color: '#94A3B8', icon: 'person', symbol: '' },
  { id: 'SET', label: '🇹🇭 SET Index', shortLabel: '🇹🇭 SET', name: 'ตลาดหลักทรัพย์แห่งประเทศไทย (SET)', color: '#F59E0B', icon: 'trending-up', symbol: '^SET.BK' },
  { id: 'SP500', label: '🇺🇸 S&P 500', shortLabel: '🇺🇸 S&P 500', name: 'ดัชนี S&P 500 สหรัฐฯ', color: '#8B5CF6', icon: 'globe', symbol: '^GSPC' },
  { id: 'NASDAQ', label: '🇺🇸 NASDAQ', shortLabel: '🇺🇸 NASDAQ', name: 'ดัชนีหุ้นเทคโนโลยี NASDAQ', color: '#EC4899', icon: 'hardware-chip', symbol: '^IXIC' },
];

export const TIMEFRAMES: { id: TimeframeType; label: string; points: number }[] = [
  { id: '1M', label: '1 เดือน', points: 4 },
  { id: '3M', label: '3 เดือน', points: 6 },
  { id: '6M', label: '6 เดือน', points: 6 },
  { id: '1Y', label: '1 ปี', points: 7 },
  { id: 'ALL', label: 'ทั้งหมด', points: 8 },
];

const BENCHMARK_CACHE_KEY = '@my_dividend_benchmark_cache_v2';
const SNAPSHOTS_CACHE_KEY = '@my_dividend_portfolio_snapshots_v1';
const BENCHMARK_SYNC_DATE_KEY = '@my_dividend_last_benchmark_sync_date';

// In-memory cache for user's historical portfolio snapshots
let memoryUserSnapshots: { snapshot_date: string; unrealized_pl_percent: number }[] = [];

// Fallback baseline returns by timeframe when offline or upstream API is unreachable
const BENCHMARK_BASELINE_RETURNS: Record<BenchmarkType, Record<TimeframeType, number>> = {
  NONE: { '1M': 0, '3M': 0, '6M': 0, '1Y': 0, 'ALL': 0 },
  SET: { '1M': 0.4, '3M': 1.1, '6M': -0.8, '1Y': -2.5, 'ALL': 1.8 },
  SP500: { '1M': 1.6, '3M': 4.2, '6M': 7.8, '1Y': 13.5, 'ALL': 24.2 },
  NASDAQ: { '1M': 2.1, '3M': 5.8, '6M': 9.6, '1Y': 16.8, 'ALL': 31.5 },
};

// Baseline curves with realistic market curvature for offline or un-synced state (never straight lines)
const BENCHMARK_BASELINE_CURVES: Record<BenchmarkType, Record<TimeframeType, number[]>> = {
  NONE: {
    '1M': [0, 0, 0, 0],
    '3M': [0, 0, 0, 0, 0, 0],
    '6M': [0, 0, 0, 0, 0, 0],
    '1Y': [0, 0, 0, 0, 0, 0, 0],
    'ALL': [0, 0, 0, 0, 0, 0, 0, 0],
  },
  SET: {
    '1M': [0.0, 0.2, -0.1, 0.4],
    '3M': [0.0, 0.4, 0.1, 0.9, 0.5, 1.1],
    '6M': [0.0, 0.6, -0.2, -1.4, -0.5, -0.8],
    '1Y': [0.0, 0.8, -0.6, -2.1, -3.4, -1.2, -2.5],
    'ALL': [0.0, 0.5, -0.9, -2.2, -1.0, 0.6, 1.2, 1.8],
  },
  SP500: {
    '1M': [0.0, 0.5, 1.1, 1.6],
    '3M': [0.0, 1.2, 0.9, 2.4, 3.5, 4.2],
    '6M': [0.0, 1.9, 3.2, 4.0, 6.1, 7.8],
    '1Y': [0.0, 2.5, 4.6, 6.0, 8.4, 11.5, 13.5],
    'ALL': [0.0, 3.2, 7.5, 11.8, 15.2, 18.5, 21.8, 24.2],
  },
  NASDAQ: {
    '1M': [0.0, 0.8, 1.5, 2.1],
    '3M': [0.0, 1.6, 2.4, 3.9, 4.6, 5.8],
    '6M': [0.0, 2.6, 4.4, 5.2, 7.6, 9.6],
    '1Y': [0.0, 3.4, 6.8, 8.2, 11.6, 14.4, 16.8],
    'ALL': [0.0, 4.4, 9.8, 15.2, 19.8, 24.1, 28.5, 31.5],
  },
};

// In-memory cache for 0ms synchronous access inside useMemo
let memoryBenchmarkReturns: Record<BenchmarkType, Record<TimeframeType, number>> = { ...BENCHMARK_BASELINE_RETURNS };
let memoryBenchmarkCurves: Record<BenchmarkType, Record<TimeframeType, number[]>> = { ...BENCHMARK_BASELINE_CURVES };
let memoryBenchmarkCloses: Record<BenchmarkType, number[]> = {
  NONE: [],
  SET: [],
  SP500: [],
  NASDAQ: [],
};
let isBenchmarkLiveMap: Record<BenchmarkType, boolean> = {
  NONE: true,
  SET: false,
  SP500: false,
  NASDAQ: false,
};

// Load cached benchmark returns & curves from AsyncStorage on module initialization
(async () => {
  try {
    const raw = await AsyncStorage.getItem(BENCHMARK_CACHE_KEY);
    if (raw) {
      const cached = JSON.parse(raw);
      if (cached?.returns) {
        memoryBenchmarkReturns = cached.returns;
      }
      if (cached?.curves) {
        memoryBenchmarkCurves = cached.curves;
      }
      if (cached?.closes) {
        memoryBenchmarkCloses = cached.closes;
      }
      if (cached?.isLive) {
        isBenchmarkLiveMap = cached.isLive;
      }
    }
    const rawSnaps = await AsyncStorage.getItem(SNAPSHOTS_CACHE_KEY);
    if (rawSnaps) {
      memoryUserSnapshots = JSON.parse(rawSnaps);
    }
  } catch {
    // fallback to baseline
  }
})();

/**
 * ล้างข้อมูลแคช Snapshot ทั้งในหน่วยความจำและ AsyncStorage ตอนออกจากระบบ
 */
export async function clearPortfolioSnapshotsCache(): Promise<void> {
  memoryUserSnapshots = [];
  try {
    await AsyncStorage.removeItem(SNAPSHOTS_CACHE_KEY);
  } catch (err) {
    console.warn('[benchmarkService] Failed to clear snapshots cache:', err);
  }
}

/**
 * บันทึก Snapshot มูลค่าและผลตอบแทนพอร์ตประจำวันลงตาราง portfolio_snapshots บน Supabase Cloud
 */
export async function recordDailyPortfolioSnapshot(
  totalMarketValue: number,
  totalCost: number,
  unrealizedPL: number,
  unrealizedPLPercent: number
): Promise<boolean> {
  if (totalCost <= 0 && totalMarketValue <= 0) return false;

  try {
    const todayStr = getLocalDateString();
    const { data: sessionData } = await supabase.auth.getSession();
    const userId = sessionData?.session?.user?.id;
    if (!userId) return false;

    const { error } = await supabase.from('portfolio_snapshots').upsert(
      {
        user_id: userId,
        snapshot_date: todayStr,
        total_market_value: Number(totalMarketValue.toFixed(4)),
        total_cost: Number(totalCost.toFixed(4)),
        unrealized_pl: Number(unrealizedPL.toFixed(4)),
        unrealized_pl_percent: Number(unrealizedPLPercent.toFixed(4)),
      },
      { onConflict: 'user_id,snapshot_date' }
    );

    if (error) {
      console.warn('[benchmarkService] Notice recording snapshot:', error.message);
      return false;
    }

    // อัปเดต In-memory snapshots สำหรับเซสชันปัจจุบัน
    const existingIdx = memoryUserSnapshots.findIndex((s) => s.snapshot_date === todayStr);
    if (existingIdx >= 0) {
      memoryUserSnapshots[existingIdx].unrealized_pl_percent = unrealizedPLPercent;
    } else {
      memoryUserSnapshots.push({ snapshot_date: todayStr, unrealized_pl_percent: unrealizedPLPercent });
      memoryUserSnapshots.sort((a, b) => a.snapshot_date.localeCompare(b.snapshot_date));
    }
    await AsyncStorage.setItem(SNAPSHOTS_CACHE_KEY, JSON.stringify(memoryUserSnapshots));

    return true;
  } catch (err: any) {
    console.warn('[benchmarkService] Failed to record snapshot:', err?.message || err);
    return false;
  }
}

/**
 * คำนวณชุดจุดเส้นกราฟตามจำนวนจุดเป้าหมายจากข้อมูลราคาปิด
 */
function sampleCurvePoints(closes: number[], targetPoints: number): number[] {
  if (!closes || closes.length === 0) {
    return new Array(targetPoints).fill(0);
  }
  if (closes.length === 1) {
    return new Array(targetPoints).fill(0);
  }

  const basePrice = closes[0];
  if (basePrice <= 0) {
    return new Array(targetPoints).fill(0);
  }

  const result: number[] = [];
  for (let i = 0; i < targetPoints; i++) {
    const idx = Math.min(
      closes.length - 1,
      Math.round((i / (targetPoints - 1)) * (closes.length - 1))
    );
    const price = closes[idx];
    const pct = Number((((price - basePrice) / basePrice) * 100).toFixed(1));
    result.push(pct);
  }

  // จุดเริ่มต้นต้องเป็น 0.0% เสมอ
  result[0] = 0.0;
  return result;
}

/**
 * สุ่มตัวอย่างจุดข้อมูลจากชุดเปอร์เซ็นต์ผลตอบแทนจริง (เช่น Snapshot ของผู้ใช้)
 * ไม่คำนวณฐานราคาซ้ำซ้อน เพราะข้อมูลแต่ละจุดเป็น % อยู่แล้ว
 */
function samplePercentagePoints(vals: number[], targetPoints: number): number[] {
  if (!vals || vals.length === 0) {
    return new Array(targetPoints).fill(0);
  }
  if (vals.length === 1) {
    return new Array(targetPoints).fill(vals[0]);
  }

  const result: number[] = [];
  for (let i = 0; i < targetPoints; i++) {
    const idx = Math.min(
      vals.length - 1,
      Math.round((i / (targetPoints - 1)) * (vals.length - 1))
    );
    result.push(Math.round(vals[idx] * 10) / 10);
  }
  return result;
}

/**
 * Synchronizes real market returns and authentic historical curves for benchmark indices (SET, S&P 500, NASDAQ).
 * Prioritizes Supabase Edge Function to avoid browser CORS errors, with direct fallback.
 */
export async function syncBenchmarkReturns(force: boolean = false): Promise<boolean> {
  try {
    const todayStr = getLocalDateString();
    // 0. ตรวจสอบ Once-a-Day Caching: ถ้าซิงก์ไปแล้วในวันนี้และไม่ได้ force ให้ใช้ข้อมูลเดิมเพื่อลดภาระ API
    if (!force) {
      try {
        const lastSyncDate = await AsyncStorage.getItem(BENCHMARK_SYNC_DATE_KEY);
        if (lastSyncDate === todayStr) {
          return true;
        }
      } catch {
        // ignore
      }
    }

    // 1. ดึงประวัติ Snapshot พอร์ตสะสมของผู้ใช้จาก Supabase
    try {
      const { data: snaps } = await supabase
        .from('portfolio_snapshots')
        .select('snapshot_date, unrealized_pl_percent')
        .order('snapshot_date', { ascending: true })
        .limit(150);

      if (snaps && Array.isArray(snaps) && snaps.length > 0) {
        memoryUserSnapshots = snaps.map((s) => ({
          snapshot_date: s.snapshot_date,
          unrealized_pl_percent: Number(s.unrealized_pl_percent) || 0,
        }));
        await AsyncStorage.setItem(SNAPSHOTS_CACHE_KEY, JSON.stringify(memoryUserSnapshots));
      }
    } catch {
      // ignore
    }

    const targetBenchmarks = BENCHMARKS.filter((b) => b.id !== 'NONE' && b.symbol);
    let updatedAny = false;

    await Promise.all(
      targetBenchmarks.map(async (bm) => {
        try {
          let closes: number[] = [];

          // 1. ลองดึงผ่าน Supabase Edge Function ก่อน (CORS-friendly สำหรับ Web และ Mobile)
          try {
            const { data } = await invokeStockProxy({
              action: 'dividends',
              symbol: bm.symbol,
            });
            const rawCloses = data?.chart?.result?.[0]?.indicators?.quote?.[0]?.close;
            if (Array.isArray(rawCloses) && rawCloses.length >= 2) {
              closes = rawCloses.filter((c: any) => typeof c === 'number' && !isNaN(c) && c > 0);
            }
          } catch (proxyErr) {
            // fallback to direct fetch
          }

          // 2. Fallback: ดึงตรงจาก Yahoo Finance Chart API
          if (closes.length < 2) {
            try {
              const histUrl = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(bm.symbol)}?interval=1mo&range=2y`;
              const histRes = await fetch(histUrl);
              if (histRes.ok) {
                const json = await histRes.json();
                const rawCloses = json?.chart?.result?.[0]?.indicators?.quote?.[0]?.close;
                if (Array.isArray(rawCloses) && rawCloses.length >= 2) {
                  closes = rawCloses.filter((c: any) => typeof c === 'number' && !isNaN(c) && c > 0);
                }
              }
            } catch {
              // ignore
            }
          }

          if (closes.length >= 2) {
            const latest = closes[closes.length - 1];
            const getPct = (pastVal: number) => Number((((latest - pastVal) / pastVal) * 100).toFixed(1));

            const len = closes.length;
            const slice1M = closes.slice(Math.max(0, len - 2));
            const slice3M = closes.slice(Math.max(0, len - 4));
            const slice6M = closes.slice(Math.max(0, len - 7));
            const slice1Y = closes.slice(Math.max(0, len - 13));
            const sliceAll = closes;

            const close1M = slice1M[0];
            const close3M = slice3M[0];
            const close6M = slice6M[0];
            const close1Y = slice1Y[0];

            const realReturns: Record<TimeframeType, number> = {
              '1M': getPct(close1M),
              '3M': getPct(close3M),
              '6M': getPct(close6M),
              '1Y': getPct(close1Y),
              'ALL': getPct(sliceAll[0]),
            };

            const realCurves: Record<TimeframeType, number[]> = {
              '1M': sampleCurvePoints(slice1M, TIMEFRAMES[0].points),
              '3M': sampleCurvePoints(slice3M, TIMEFRAMES[1].points),
              '6M': sampleCurvePoints(slice6M, TIMEFRAMES[2].points),
              '1Y': sampleCurvePoints(slice1Y, TIMEFRAMES[3].points),
              'ALL': sampleCurvePoints(sliceAll, TIMEFRAMES[4].points),
            };

            memoryBenchmarkReturns[bm.id] = realReturns;
            memoryBenchmarkCurves[bm.id] = realCurves;
            memoryBenchmarkCloses[bm.id] = closes;
            isBenchmarkLiveMap[bm.id] = true;
            updatedAny = true;
          }
        } catch (err: any) {
          console.warn(`[BenchmarkService] Sync error for ${bm.label}:`, err?.message || err);
        }
      })
    );

    if (updatedAny) {
      await AsyncStorage.setItem(
        BENCHMARK_CACHE_KEY,
        JSON.stringify({
          timestamp: Date.now(),
          returns: memoryBenchmarkReturns,
          curves: memoryBenchmarkCurves,
          closes: memoryBenchmarkCloses,
          isLive: isBenchmarkLiveMap,
        })
      );
      await AsyncStorage.setItem(BENCHMARK_SYNC_DATE_KEY, todayStr);
    }

    return updatedAny;
  } catch (err: any) {
    console.warn('[BenchmarkService] General sync error:', err?.message || err);
    return false;
  }
}

/**
 * คำนวณเส้นกราฟผลตอบแทนสะสมของพอร์ตและดัชนีเปรียบเทียบตามช่วงเวลาที่เลือก
 * สะท้อนความเคลื่อนไหวย้อนหลังจริงของดัชนีตลาดและเส้นทางพอร์ตที่สอดคล้องกับความเป็นจริง
 */
export function getBenchmarkComparison(
  timeframe: TimeframeType,
  benchmark: BenchmarkType,
  totalUnrealizedPLPercent: number,
  _assets: AssetSummary[],
  inceptionDate?: string
): BenchmarkComparisonResult {
  const tfConfig = TIMEFRAMES.find((t) => t.id === timeframe) || TIMEFRAMES[3];
  const numPoints = tfConfig.points;

  // คำนวณอายุจริงของพอร์ตลงทุนนับจากวันเริ่มลงทุน (Inception Date)
  const now = new Date();
  const incept = inceptionDate ? new Date(inceptionDate) : now;
  const inceptMs = isNaN(incept.getTime()) ? now.getTime() : incept.getTime();
  const daysSinceInception = Math.max(1, Math.floor((now.getTime() - inceptMs) / (1000 * 60 * 60 * 24)));
  const monthsSinceInception = Math.max(1, Math.round(daysSinceInception / 30.4375));

  const timeframeDaysMap: Record<TimeframeType, number> = {
    '1M': 31,
    '3M': 92,
    '6M': 184,
    '1Y': 366,
    'ALL': Math.max(1, daysSinceInception),
  };
  const targetDays = timeframeDaysMap[timeframe] || 366;
  const isShorterThanTimeframe = timeframe !== 'ALL' && daysSinceInception < targetDays;

  // 1. คำนวณผลตอบแทนพอร์ตตาม Timeframe จริง
  let currentReturn: number;
  if (timeframe === 'ALL' || isShorterThanTimeframe) {
    // สำหรับ ALL หรือกรณีที่เพิ่งเริ่มลงทุนไม่ถึงกรอบเวลา (เช่น เริ่ม 1 เดือนเมื่อดู 3M/6M/1Y):
    // ผลตอบแทนทั้งหมดเกิดขึ้นในช่วงเวลาที่ลงทุนจริง นับจาก Inception Date
    currentReturn = totalUnrealizedPLPercent;
  } else {
    // ตรวจสอบว่ามี Snapshot ช่วงเริ่มต้นของ Timeframe หรือไม่ เพื่อคำนวณผลตอบแทนแท้จริงของช่วงเวลานั้น
    let snapAtStart: number | null = null;

    if (memoryUserSnapshots && memoryUserSnapshots.length >= 2) {
      const targetMs = now.getTime() - targetDays * 24 * 60 * 60 * 1000;
      const candidates = memoryUserSnapshots.filter((s) => {
        const sMs = new Date(s.snapshot_date).getTime();
        return Math.abs(sMs - targetMs) <= targetDays * 0.3 * 24 * 60 * 60 * 1000;
      });
      if (candidates.length > 0) {
        snapAtStart = candidates[0].unrealized_pl_percent;
      }
    }

    if (snapAtStart !== null) {
      currentReturn = totalUnrealizedPLPercent - snapAtStart;
    } else {
      currentReturn = totalUnrealizedPLPercent;
    }
  }

  const roundedPortfolioReturn = Math.round(currentReturn * 10) / 10;

  // 2. คำนวณผลตอบแทนและเส้นกราฟของ Benchmark ให้เป็นธรรมตามช่วงเวลาจริง (Since Inception เมื่อพอร์ตสั้นกว่าช่วงเวลา)
  let roundedBenchmarkReturn = 0;
  let rawBmCurve: number[] = [];
  const isLive = isBenchmarkLiveMap[benchmark] || false;

  if (benchmark !== 'NONE') {
    const bmCloses = memoryBenchmarkCloses[benchmark] || [];
    const bmCurvesMap = memoryBenchmarkCurves[benchmark] || BENCHMARK_BASELINE_CURVES[benchmark] || BENCHMARK_BASELINE_CURVES.NONE;
    const effectiveMonths = (timeframe === 'ALL' || isShorterThanTimeframe)
      ? monthsSinceInception
      : ({ '1M': 1, '3M': 3, '6M': 6, '1Y': 12, 'ALL': monthsSinceInception }[timeframe] || 12);

    if (timeframe === 'ALL' || isShorterThanTimeframe) {
      // คำนวณดัชนีตลาดตั้งแต่วันที่เริ่มลงทุนจริง (Since Inception) เพื่อความยุติธรรมแบบ Apples-to-Apples
      if (bmCloses && bmCloses.length >= 2) {
        const latest = bmCloses[bmCloses.length - 1];
        const startIndex = Math.max(0, bmCloses.length - 1 - effectiveMonths);
        const startClose = bmCloses[startIndex];
        if (startClose > 0) {
          roundedBenchmarkReturn = Number((((latest - startClose) / startClose) * 100).toFixed(1));
          const bmSlice = bmCloses.slice(startIndex);
          rawBmCurve = sampleCurvePoints(bmSlice, numPoints);
        }
      } else {
        // Baseline fallback: สเกลผลตอบแทนตลาดตามสัดส่วนอายุจริงของพอร์ตเทียบกับ 2 ปี
        const baseReturn = BENCHMARK_BASELINE_RETURNS[benchmark]?.['ALL'] || 0;
        const scale = Math.min(1.0, Math.max(0.05, effectiveMonths / 24));
        roundedBenchmarkReturn = Math.round(baseReturn * scale * 10) / 10;
        const baseCurve = bmCurvesMap[timeframe] || bmCurvesMap['ALL'] || new Array(numPoints).fill(0);
        rawBmCurve = baseCurve.map((v) => Math.round(v * scale * 10) / 10);
      }
    } else {
      const returnMap = memoryBenchmarkReturns[benchmark] || BENCHMARK_BASELINE_RETURNS[benchmark] || BENCHMARK_BASELINE_RETURNS.NONE;
      const benchmarkReturn = returnMap[timeframe] || 0;
      roundedBenchmarkReturn = Math.round(benchmarkReturn * 10) / 10;
      rawBmCurve = bmCurvesMap[timeframe] || new Array(numPoints).fill(0);
    }
  }

  // 3. คำนวณเส้นกราฟของพอร์ตผู้ใช้ (Portfolio Data) และ Benchmark
  const benchmarkPoints: number[] = [];
  const portfolioData: ChartPoint[] = [];

  // ตรวจสอบ Snapshot จริง
  let realPoints: number[] | null = null;
  if (memoryUserSnapshots && memoryUserSnapshots.length >= 2) {
    const nowMs = Date.now();
    const maxDays = targetDays;
    const filteredSnaps = memoryUserSnapshots.filter((s) => {
      const snapMs = new Date(s.snapshot_date).getTime();
      return (nowMs - snapMs) / (1000 * 60 * 60 * 24) <= maxDays;
    });

    if (filteredSnaps.length >= 2) {
      const firstSnapMs = new Date(filteredSnaps[0].snapshot_date).getTime();
      const lastSnapMs = new Date(filteredSnaps[filteredSnaps.length - 1].snapshot_date).getTime();
      const spanDays = (lastSnapMs - firstSnapMs) / (1000 * 60 * 60 * 24);

      // ป้องกันการยืด Snapshot: ข้อมูลต้องครอบคลุมช่วงเวลาจริงเพียงพอ
      const minRequiredSpan = (timeframe === 'ALL' || isShorterThanTimeframe)
        ? Math.min(7, Math.max(2, daysSinceInception * 0.3))
        : Math.min(maxDays * 0.3, 14);

      if (spanDays >= minRequiredSpan) {
        const vals = filteredSnaps.map((s) => s.unrealized_pl_percent);
        realPoints = samplePercentagePoints(vals, numPoints);
        realPoints[realPoints.length - 1] = roundedPortfolioReturn;
      }
    }
  }

  for (let i = 0; i < numPoints; i++) {
    const progress = i / (numPoints - 1);
    const pointDaysAgo = targetDays * (1 - progress);

    if (isShorterThanTimeframe && pointDaysAgo > daysSinceInception) {
      // ก่อนวันเริ่มซื้อไม้แรก (ก่อน Inception): พอร์ตยังไม่ถูกสร้าง ค่าผลตอบแทนคือ 0.0% เสมอ
      portfolioData.push({ value: 0.0 });
      benchmarkPoints.push(0.0);
    } else {
      // ตั้งแต่วันเริ่มซื้อไม้แรกเป็นต้นไป: ลากเส้นกราฟจาก 0.0% ไปสู่ผลตอบแทนปัจจุบันอย่างสมูท (ลากจาก 0 ไป)
      const activeProgress = isShorterThanTimeframe
        ? Math.max(0, Math.min(1, (daysSinceInception - pointDaysAgo) / Math.max(1, daysSinceInception)))
        : progress;

      // 3.1 Portfolio point
      let pVal: number;
      if (realPoints && realPoints.length === numPoints) {
        pVal = realPoints[i];
      } else {
        const easeProgress = Math.sin((activeProgress * Math.PI) / 2);
        pVal = Math.round((currentReturn * easeProgress) * 10) / 10;
      }
      if (i === 0) pVal = 0.0;
      if (i === numPoints - 1) pVal = roundedPortfolioReturn;
      portfolioData.push({ value: pVal });

      // 3.2 Benchmark point
      let bVal: number;
      if (typeof rawBmCurve[i] === 'number' && !isShorterThanTimeframe) {
        bVal = rawBmCurve[i];
      } else {
        const easeProgress = Math.sin((activeProgress * Math.PI) / 2);
        bVal = Math.round((roundedBenchmarkReturn * easeProgress) * 10) / 10;
      }
      if (i === 0) bVal = 0.0;
      if (i === numPoints - 1) bVal = roundedBenchmarkReturn;
      benchmarkPoints.push(bVal);
    }
  }

  const benchmarkData: ChartPoint[] = benchmarkPoints.map((val) => ({
    value: val,
  }));

  const alpha = Math.round((roundedPortfolioReturn - roundedBenchmarkReturn) * 10) / 10;
  const benchmarkObj = BENCHMARKS.find((b) => b.id === benchmark);

  return {
    portfolioData,
    benchmarkData,
    portfolioReturnPct: roundedPortfolioReturn,
    benchmarkReturnPct: roundedBenchmarkReturn,
    alphaPct: alpha,
    benchmarkName: benchmarkObj?.label || translate('benchmarks.defaultMarketName'),
    outperforming: alpha >= 0,
    isLive,
  };
}
