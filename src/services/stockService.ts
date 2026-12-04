export interface StockSuggestion {
  symbol: string;         // Clean symbol (e.g., 'PTT', 'MCD', 'TSM')
  rawSymbol: string;      // Exchange symbol (e.g., 'PTT.BK', 'MCD', 'TSM')
  name: string;           // Company name
  market: 'US' | 'TH';
  exchange: string;       // 'SET', 'NYSE', 'NASDAQ', etc.
  currency: 'THB' | 'USD';
}

import { invokeStockProxy } from './proxyClient';
import { getLocalDateString, parseLocalDateParts } from '../utils/dateUtils';
import { registerSymbolCurrency } from './currencyService';
import { translate } from '../i18n/core';

export function normalizeExchange(rawExch: string): string {
  const upper = (rawExch || '').toUpperCase();
  if (['NYQ', 'NYSE'].includes(upper)) return 'NYSE';
  if (['NMS', 'NGM', 'NCM', 'NAS', 'NASDAQ'].includes(upper)) return 'NASDAQ';
  if (['SET', 'BKK', 'MAI'].includes(upper)) return 'SET';
  if (['PCX', 'ARC', 'ASE', 'BATS', 'AMEX'].includes(upper)) return 'NYSE/AMEX';
  if (['PNK', 'OTC', 'OQX', 'OBB'].includes(upper)) return 'OTC';
  return upper || 'US';
}

// Preloaded popular stocks for instant 0ms autocomplete response
const POPULAR_STOCKS: StockSuggestion[] = [
  // Thai SET Stocks
  { symbol: 'PTT', rawSymbol: 'PTT.BK', name: 'PTT Public Company Limited', market: 'TH', exchange: 'SET', currency: 'THB' },
  { symbol: 'CPALL', rawSymbol: 'CPALL.BK', name: 'CP ALL Public Company Limited', market: 'TH', exchange: 'SET', currency: 'THB' },
  { symbol: 'BDMS', rawSymbol: 'BDMS.BK', name: 'Bangkok Dusit Medical Services', market: 'TH', exchange: 'SET', currency: 'THB' },
  { symbol: 'SCB', rawSymbol: 'SCB.BK', name: 'SCB X Public Company Limited', market: 'TH', exchange: 'SET', currency: 'THB' },
  { symbol: 'KBANK', rawSymbol: 'KBANK.BK', name: 'Kasikornbank Public Company Limited', market: 'TH', exchange: 'SET', currency: 'THB' },
  { symbol: 'AOT', rawSymbol: 'AOT.BK', name: 'Airports of Thailand', market: 'TH', exchange: 'SET', currency: 'THB' },
  { symbol: 'ADVANC', rawSymbol: 'ADVANC.BK', name: 'Advanced Info Service', market: 'TH', exchange: 'SET', currency: 'THB' },
  { symbol: 'DELTA', rawSymbol: 'DELTA.BK', name: 'Delta Electronics (Thailand)', market: 'TH', exchange: 'SET', currency: 'THB' },
  { symbol: 'GULF', rawSymbol: 'GULF.BK', name: 'Gulf Energy Development', market: 'TH', exchange: 'SET', currency: 'THB' },
  { symbol: 'TRUE', rawSymbol: 'TRUE.BK', name: 'True Corporation', market: 'TH', exchange: 'SET', currency: 'THB' },
  { symbol: 'BBL', rawSymbol: 'BBL.BK', name: 'Bangkok Bank', market: 'TH', exchange: 'SET', currency: 'THB' },
  { symbol: 'KTB', rawSymbol: 'KTB.BK', name: 'Krung Thai Bank', market: 'TH', exchange: 'SET', currency: 'THB' },
  { symbol: 'SCC', rawSymbol: 'SCC.BK', name: 'The Siam Cement Public Company Limited', market: 'TH', exchange: 'SET', currency: 'THB' },
  { symbol: 'BH', rawSymbol: 'BH.BK', name: 'Bumrungrad Hospital', market: 'TH', exchange: 'SET', currency: 'THB' },
  { symbol: 'INTUCH', rawSymbol: 'INTUCH.BK', name: 'Intouch Holdings', market: 'TH', exchange: 'SET', currency: 'THB' },
  { symbol: 'OR', rawSymbol: 'OR.BK', name: 'PTT Oil and Retail Business', market: 'TH', exchange: 'SET', currency: 'THB' },
  { symbol: 'CPN', rawSymbol: 'CPN.BK', name: 'Central Pattana', market: 'TH', exchange: 'SET', currency: 'THB' },
  { symbol: 'MINT', rawSymbol: 'MINT.BK', name: 'Minor International', market: 'TH', exchange: 'SET', currency: 'THB' },

  // US Stocks (S&P 500, NASDAQ, NYSE)
  { symbol: 'TSM', rawSymbol: 'TSM', name: 'Taiwan Semiconductor Manufacturing', market: 'US', exchange: 'NYSE', currency: 'USD' },
  { symbol: 'MCD', rawSymbol: 'MCD', name: "McDonald's Corporation", market: 'US', exchange: 'NYSE', currency: 'USD' },
  { symbol: 'AAPL', rawSymbol: 'AAPL', name: 'Apple Inc.', market: 'US', exchange: 'NASDAQ', currency: 'USD' },
  { symbol: 'MSFT', rawSymbol: 'MSFT', name: 'Microsoft Corporation', market: 'US', exchange: 'NASDAQ', currency: 'USD' },
  { symbol: 'NVDA', rawSymbol: 'NVDA', name: 'NVIDIA Corporation', market: 'US', exchange: 'NASDAQ', currency: 'USD' },
  { symbol: 'AMD', rawSymbol: 'AMD', name: 'Advanced Micro Devices, Inc.', market: 'US', exchange: 'NASDAQ', currency: 'USD' },
  { symbol: 'INTC', rawSymbol: 'INTC', name: 'Intel Corporation', market: 'US', exchange: 'NASDAQ', currency: 'USD' },
  { symbol: 'GOOGL', rawSymbol: 'GOOGL', name: 'Alphabet Inc.', market: 'US', exchange: 'NASDAQ', currency: 'USD' },
  { symbol: 'AMZN', rawSymbol: 'AMZN', name: 'Amazon.com Inc.', market: 'US', exchange: 'NASDAQ', currency: 'USD' },
  { symbol: 'META', rawSymbol: 'META', name: 'Meta Platforms Inc.', market: 'US', exchange: 'NASDAQ', currency: 'USD' },
  { symbol: 'TSLA', rawSymbol: 'TSLA', name: 'Tesla Inc.', market: 'US', exchange: 'NASDAQ', currency: 'USD' },
  { symbol: 'KO', rawSymbol: 'KO', name: 'The Coca-Cola Company', market: 'US', exchange: 'NYSE', currency: 'USD' },
  { symbol: 'PEP', rawSymbol: 'PEP', name: 'PepsiCo Inc.', market: 'US', exchange: 'NASDAQ', currency: 'USD' },
  { symbol: 'JNJ', rawSymbol: 'JNJ', name: 'Johnson & Johnson', market: 'US', exchange: 'NYSE', currency: 'USD' },
  { symbol: 'V', rawSymbol: 'V', name: 'Visa Inc.', market: 'US', exchange: 'NYSE', currency: 'USD' },
  { symbol: 'WMT', rawSymbol: 'WMT', name: 'Walmart Inc.', market: 'US', exchange: 'NYSE', currency: 'USD' },
  { symbol: 'COST', rawSymbol: 'COST', name: 'Costco Wholesale Corporation', market: 'US', exchange: 'NASDAQ', currency: 'USD' },
  { symbol: 'JPM', rawSymbol: 'JPM', name: 'JPMorgan Chase & Co.', market: 'US', exchange: 'NYSE', currency: 'USD' },
  { symbol: 'O', rawSymbol: 'O', name: 'Realty Income Corporation', market: 'US', exchange: 'NYSE', currency: 'USD' },
  { symbol: 'DIS', rawSymbol: 'DIS', name: 'The Walt Disney Company', market: 'US', exchange: 'NYSE', currency: 'USD' },
  { symbol: 'SCHD', rawSymbol: 'SCHD', name: 'Schwab U.S. Dividend Equity ETF', market: 'US', exchange: 'NYSE', currency: 'USD' },
  { symbol: 'SPY', rawSymbol: 'SPY', name: 'SPDR S&P 500 ETF Trust', market: 'US', exchange: 'NYSE', currency: 'USD' },
];

let popularRegistered = false;
function ensurePopularRegistered() {
  if (!popularRegistered) {
    popularRegistered = true;
    POPULAR_STOCKS.forEach((p) => {
      registerSymbolCurrency(p.symbol, p.currency);
      registerSymbolCurrency(p.rawSymbol, p.currency);
    });
  }
}

/**
 * Searches US and Thai stocks matching the query.
 * Combines instant local catalog matches with live search results.
 */
export async function searchStocks(query: string): Promise<StockSuggestion[]> {
  ensurePopularRegistered();
  const cleanQuery = query.trim().toUpperCase();
  if (!cleanQuery) return [];

  // 1. Immediate local matching:
  // Priority 1: Symbol starts with cleanQuery (e.g. typing 'A' -> AAPL, ADVANC, AOT, AMD, AMZN)
  const startsWithLocal = POPULAR_STOCKS.filter((item) =>
    item.symbol.toUpperCase().startsWith(cleanQuery)
  );

  // Priority 2: Only if query has at least 3 characters, allow substring in symbol or name
  const containsLocal =
    cleanQuery.length >= 3
      ? POPULAR_STOCKS.filter(
          (item) =>
            !item.symbol.toUpperCase().startsWith(cleanQuery) &&
            (item.symbol.toUpperCase().includes(cleanQuery) ||
              item.name.toUpperCase().includes(cleanQuery))
        )
      : [];

  const localMatches = [...startsWithLocal, ...containsLocal];

  // 2. Fetch live suggestions from Supabase Edge Function (CORS-friendly on web & mobile)
  let liveMatches: StockSuggestion[] = [];
  const isShortTicker = !cleanQuery.includes('.') && cleanQuery.length <= 10 && /^[A-Z0-9]+$/.test(cleanQuery);

  try {
    const searchPromises = [invokeStockProxy({ action: 'search', query: cleanQuery })];
    if (isShortTicker) {
      searchPromises.push(invokeStockProxy({ action: 'search', query: `${cleanQuery}.BK` }));
    }

    const searchResponses = await Promise.allSettled(searchPromises);
    const quotes: any[] = [];
    for (const res of searchResponses) {
      if (res.status === 'fulfilled' && res.value?.data?.quotes) {
        quotes.push(...res.value.data.quotes);
      }
    }

    for (const q of quotes) {
      const rawSym = (q.symbol || '').toUpperCase();
      const exch = (q.exchange || '').toUpperCase();
      const shortname = q.shortname || q.longname || rawSym;

      const isThai = exch === 'SET' || exch === 'BKK' || exch === 'MAI' || rawSym.endsWith('.BK');
      const isUS = [
        'NYQ', 'NMS', 'NGM', 'NCM', 'NAS', 'NYSE', 'NASDAQ',
        'BATS', 'ARC', 'ASE', 'PCX', 'PNK', 'OTC', 'OQX', 'OBB', 'IEX', 'AMEX',
      ].includes(exch);

      if (isThai || isUS) {
        const displaySymbol = isThai && rawSym.endsWith('.BK') ? rawSym.replace('.BK', '') : rawSym;
        const resolvedCurrency: 'THB' | 'USD' = isThai ? 'THB' : 'USD';
        registerSymbolCurrency(displaySymbol, resolvedCurrency);
        registerSymbolCurrency(rawSym, resolvedCurrency);
        liveMatches.push({
          symbol: displaySymbol,
          rawSymbol: rawSym,
          name: shortname,
          market: isThai ? 'TH' : 'US',
          exchange: normalizeExchange(exch),
          currency: resolvedCurrency,
        });
      }
    }
  } catch (err: any) {
    // Fallback directly to Yahoo search if edge function unreachable
    try {
      const urls = [
        `https://query1.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(cleanQuery)}&quotesCount=12&newsCount=0`,
      ];
      if (isShortTicker) {
        urls.push(
          `https://query1.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(cleanQuery + '.BK')}&quotesCount=6&newsCount=0`
        );
      }
      const fbResponses = await Promise.allSettled(urls.map((u) => fetch(u)));
      for (const fbRes of fbResponses) {
        if (fbRes.status === 'fulfilled' && fbRes.value.ok) {
          const fbData = await fbRes.value.json();
          const quotes = fbData.quotes || [];
          for (const q of quotes) {
            const rawSym = (q.symbol || '').toUpperCase();
            const exch = (q.exchange || '').toUpperCase();
            const isThai = exch === 'SET' || exch === 'BKK' || exch === 'MAI' || rawSym.endsWith('.BK');
            const isUS = [
              'NYQ', 'NMS', 'NGM', 'NCM', 'NAS', 'NYSE', 'NASDAQ',
              'BATS', 'ARC', 'ASE', 'PCX', 'PNK', 'OTC', 'OQX', 'OBB', 'IEX', 'AMEX',
            ].includes(exch);
            if (isThai || isUS) {
              liveMatches.push({
                symbol: isThai && rawSym.endsWith('.BK') ? rawSym.replace('.BK', '') : rawSym,
                rawSymbol: rawSym,
                name: q.shortname || rawSym,
                market: isThai ? 'TH' : 'US',
                exchange: normalizeExchange(exch),
                currency: isThai ? 'THB' : 'USD',
              });
            }
          }
        }
      }
    } catch {
      // ignore
    }
  }

  // 3. Deduplicate and separate into Priority Tiers:
  // Tier 1: symbol starts with cleanQuery
  // Tier 2: symbol or name contains cleanQuery (only if cleanQuery length >= 3)
  const seen = new Set<string>();
  const tier1StartsWith: StockSuggestion[] = [];
  const tier2Contains: StockSuggestion[] = [];

  for (const item of [...localMatches, ...liveMatches]) {
    if (!seen.has(item.rawSymbol)) {
      seen.add(item.rawSymbol);
      if (item.symbol.toUpperCase().startsWith(cleanQuery)) {
        tier1StartsWith.push(item);
      } else if (cleanQuery.length >= 3) {
        tier2Contains.push(item);
      }
    }
  }

  // Sort Tier 1: exact match first, then shorter symbol length, then alphabetical
  tier1StartsWith.sort((a, b) => {
    const aSym = a.symbol.toUpperCase();
    const bSym = b.symbol.toUpperCase();
    if (aSym === cleanQuery) return -1;
    if (bSym === cleanQuery) return 1;
    if (aSym.length !== bSym.length) {
      return aSym.length - bSym.length;
    }
    return aSym.localeCompare(bSym);
  });

  const combined = [...tier1StartsWith, ...tier2Contains];
  return combined.slice(0, 6);
}

/**
 * Resolves the target ticker symbol for market queries based on asset currency.
 * Thai assets (THB) are automatically mapped to the SET market (.BK suffix).
 */
export function resolveTargetStockSymbol(
  symbol: string,
  rawSymbol?: string,
  preferredCurrency?: 'THB' | 'USD'
): string {
  let target = (rawSymbol || symbol).trim().toUpperCase();

  // If explicitly specified as THB, ensure it targets Thailand SET (.BK)
  if (preferredCurrency === 'THB') {
    if (!target.endsWith('.BK') && !target.includes('=')) {
      return `${target.replace(/\.BK$/i, '')}.BK`;
    }
    return target;
  }

  // If explicitly specified as USD, ensure it targets US market
  if (preferredCurrency === 'USD') {
    return target.replace(/\.BK$/i, '');
  }

  // Fallback when currency not explicitly provided:
  if (target.endsWith('.BK')) return target;

  return target;
}

/**
 * Fetches the closing / current regular market price for a given stock.
 */
export async function fetchStockPrice(
  symbol: string,
  rawSymbol?: string,
  preferredCurrency?: 'THB' | 'USD'
): Promise<number | null> {
  const targetSymbol = resolveTargetStockSymbol(symbol, rawSymbol, preferredCurrency);

  // 1. Try fetching via Supabase Edge Function (works on Web & Mobile without CORS error)
  try {
    const { data: json } = await invokeStockProxy({ action: 'quote', symbol: targetSymbol });
    if (json) {
      const meta = json.chart?.result?.[0]?.meta;
      const currency = meta?.currency;
      if (preferredCurrency) {
        registerSymbolCurrency(targetSymbol, preferredCurrency);
        registerSymbolCurrency(symbol, preferredCurrency);
      } else if (currency === 'USD' || currency === 'THB') {
        registerSymbolCurrency(targetSymbol, currency);
        registerSymbolCurrency(symbol, currency);
      }
      const price = meta?.regularMarketPrice ?? meta?.chartPreviousClose ?? meta?.previousClose;

      if (price !== undefined && price !== null && !isNaN(price)) {
        return Number(Number(price).toFixed(4));
      }
    }
  } catch (err: any) {
    console.warn(`Edge function quote error for ${targetSymbol}:`, err.message);
  }

  // 2. Direct Yahoo Finance Chart fallback with 5000ms timeout guard
  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 5000);
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(targetSymbol)}?interval=1d&range=1d`;
    const response = await fetch(url, { signal: controller.signal });
    clearTimeout(timeoutId);

    if (response.ok) {
      const json = await response.json();
      const meta = json.chart?.result?.[0]?.meta;
      const currency = meta?.currency;
      if (preferredCurrency) {
        registerSymbolCurrency(targetSymbol, preferredCurrency);
        registerSymbolCurrency(symbol, preferredCurrency);
      } else if (currency === 'USD' || currency === 'THB') {
        registerSymbolCurrency(targetSymbol, currency);
        registerSymbolCurrency(symbol, currency);
      }
      const price = meta?.regularMarketPrice ?? meta?.chartPreviousClose ?? meta?.previousClose;

      if (price !== undefined && price !== null && !isNaN(price)) {
        return Number(Number(price).toFixed(4));
      }
    }
  } catch (err: any) {
    console.warn(`Direct quote fallback error for ${targetSymbol}:`, err?.message || err);
  }

  // 3. Fallback: If not found and doesn't end with .BK and preferredCurrency is not USD, try with .BK
  if (preferredCurrency !== 'USD' && !targetSymbol.endsWith('.BK') && !targetSymbol.includes('=')) {
    try {
      const bkPrice = await fetchStockPrice(`${targetSymbol}.BK`, undefined, 'THB');
      if (bkPrice !== null) return bkPrice;
    } catch {
      // ignore
    }
  }

  return null;
}

/**
 * Fetches the current live USD to THB exchange rate.
 * Defaults to 34.00 if unreachable.
 */
export async function fetchExchangeRate(): Promise<number> {
  try {
    const { data: json } = await invokeStockProxy({ action: 'quote', symbol: 'USDTHB=X' });
    if (json) {
      const meta = json.chart?.result?.[0]?.meta;
      const rate = meta?.regularMarketPrice ?? meta?.chartPreviousClose;
      if (rate && !isNaN(rate) && rate > 0) {
        return Number(Number(rate).toFixed(2));
      }
    }
  } catch (err: any) {
    console.warn('Exchange rate fetch error:', err.message);
  }

  return 34.00;
}

export interface DividendPayout {
  amount: number;
  date: string;
  timestamp: number;
}

export interface ProjectedDividendSchedule {
  xdDate: string;
  dpu: number;
}

export interface DividendAnalysis {
  hasDividends: boolean;
  latestDpu: number;               // Latest dividend amount per share
  annualProjectedDpu: number;      // Projected total annual dividend
  frequency: number;               // Payouts per year (e.g., 4 = quarterly, 2 = semi-annual, 12 = monthly)
  frequencyLabel: string;          // Human-readable frequency label
  lastXdDate: string | null;       // Most recent XD date ('YYYY-MM-DD')
  projectedNextXdDates: string[];  // Next projected XD dates for the upcoming 12 months
  projectedPayouts?: ProjectedDividendSchedule[]; // Cycle-matched XD dates and DPUs (for uneven payouts)
  rawHistory: DividendPayout[];
}

export function addMonthsSafeLocal(
  baseYear: number,
  baseMonth0: number,
  origDay: number,
  monthsToAdd: number
): Date {
  const totalMonth = baseMonth0 + monthsToAdd;
  const nextYear = baseYear + Math.floor(totalMonth / 12);
  const normMonth = ((totalMonth % 12) + 12) % 12;
  const maxDays = new Date(nextYear, normMonth + 1, 0).getDate();
  return new Date(nextYear, normMonth, Math.min(origDay, maxDays));
}

/**
 * Computes annual projected DPU and forward 12M schedules from regular payout history,
 * preserving seasonal uneven payouts (e.g., interim vs final) via same-month +12M rolling.
 */
export function buildCycleMatchedDividendProjection(
  validRegular: DividendPayout[],
  frequency: number,
  intervalMonths: number,
  referenceDate: Date = new Date()
): {
  latestDpu: number;
  annualProjectedDpu: number;
  projectedNextXdDates: string[];
  projectedPayouts: ProjectedDividendSchedule[];
} {
  const latest = validRegular[validRegular.length - 1];
  const latestDpu = Number(latest.amount.toFixed(4));
  const trailingCycle = validRegular.slice(-frequency);
  const spanDays =
    trailingCycle.length > 1
      ? (trailingCycle[trailingCycle.length - 1].timestamp - trailingCycle[0].timestamp) / 86400000
      : 0;

  const hasFullCycleRunRate =
    frequency > 1 && trailingCycle.length === frequency && spanDays <= 490;
  const annualProjectedDpu = hasFullCycleRunRate
    ? Number(trailingCycle.reduce((sum, p) => sum + p.amount, 0).toFixed(4))
    : Number((latestDpu * frequency).toFixed(4));

  const todayMidnight = new Date(
    referenceDate.getFullYear(),
    referenceDate.getMonth(),
    referenceDate.getDate()
  );

  // Strategy 1: Same-Month +12M cycle-matched rolling when a full annual set of distinct cycles exists
  if (frequency > 1 && trailingCycle.length === frequency && spanDays <= 355) {
    const rolled: ProjectedDividendSchedule[] = [];
    for (const p of trailingCycle) {
      const parsed = parseLocalDateParts(p.date);
      if (!parsed) continue;
      const bY = parsed.getFullYear();
      const bM = parsed.getMonth();
      const bD = parsed.getDate();
      let yearsToAdd = 1;
      let nextDate = addMonthsSafeLocal(bY, bM, bD, yearsToAdd * 12);
      let guard = 0;
      while (nextDate.getTime() <= todayMidnight.getTime() && guard < 20) {
        guard++;
        yearsToAdd++;
        nextDate = addMonthsSafeLocal(bY, bM, bD, yearsToAdd * 12);
      }
      rolled.push({
        xdDate: getLocalDateString(nextDate),
        dpu: Number(p.amount.toFixed(4)),
      });
    }
    rolled.sort((a, b) => a.xdDate.localeCompare(b.xdDate));
    const uniqueDates = new Set(rolled.map((r) => r.xdDate));
    if (uniqueDates.size === frequency) {
      return {
        latestDpu,
        annualProjectedDpu,
        projectedNextXdDates: rolled.map((r) => r.xdDate),
        projectedPayouts: rolled,
      };
    }
  }

  // Strategy 2: Overflow-safe fixed-interval stepping from lastXdDate
  const lastXdObj = parseLocalDateParts(latest.date) || new Date(latest.timestamp);
  const baseYear = lastXdObj.getFullYear();
  const baseMonth0 = lastXdObj.getMonth();
  const origDay = lastXdObj.getDate();

  let stepOffset = 0;
  let cursor = new Date(baseYear, baseMonth0, origDay);
  let guard = 0;
  while (cursor.getTime() <= todayMidnight.getTime() && guard < 240) {
    guard++;
    stepOffset += intervalMonths;
    cursor = addMonthsSafeLocal(baseYear, baseMonth0, origDay, stepOffset);
  }

  const maxCycles = Math.min(frequency, 12);
  const projectedPayouts: ProjectedDividendSchedule[] = [];
  for (let i = 0; i < maxCycles; i++) {
    const cycleDate = addMonthsSafeLocal(
      baseYear,
      baseMonth0,
      origDay,
      stepOffset + i * intervalMonths
    );
    projectedPayouts.push({
      xdDate: getLocalDateString(cycleDate),
      dpu: latestDpu,
    });
  }

  return {
    latestDpu,
    annualProjectedDpu,
    projectedNextXdDates: projectedPayouts.map((p) => p.xdDate),
    projectedPayouts,
  };
}

/**
 * Fetches historical dividend payouts from Yahoo Finance,
 * analyzes payout frequency, and calculates forward projected DPU & schedules.
 */
export async function fetchDividendAnalysis(
  symbol: string,
  rawSymbol?: string,
  preferredCurrency?: 'THB' | 'USD'
): Promise<DividendAnalysis> {
  const targetSymbol = resolveTargetStockSymbol(symbol, rawSymbol, preferredCurrency);

  const emptyResult: DividendAnalysis = {
    hasDividends: false,
    latestDpu: 0,
    annualProjectedDpu: 0,
    frequency: 0,
    frequencyLabel: translate('services.freqNoHistory'),
    lastXdDate: null,
    projectedNextXdDates: [],
    rawHistory: [],
  };

  let rawDividends: any = null;

  // 1. Try Supabase Edge Function (CORS-friendly for Web & Mobile)
  try {
    const { data: json } = await invokeStockProxy({ action: 'dividends', symbol: targetSymbol });
    if (json) {
      const meta = json?.chart?.result?.[0]?.meta;
      const currency = meta?.currency;
      if (preferredCurrency) {
        registerSymbolCurrency(targetSymbol, preferredCurrency);
        registerSymbolCurrency(symbol, preferredCurrency);
      } else if (currency === 'USD' || currency === 'THB') {
        registerSymbolCurrency(targetSymbol, currency);
        registerSymbolCurrency(symbol, currency);
      }
      rawDividends = json?.chart?.result?.[0]?.events?.dividends;
    }
  } catch (err: any) {
    console.warn(`Edge function dividend fetch notice for ${targetSymbol}:`, err.message);
  }

  // 2. Direct Yahoo Finance fallback (works natively on React Native) with 6000ms timeout guard
  if (!rawDividends) {
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 6000);
      const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(targetSymbol)}?interval=1mo&range=5y&events=div`;
      const response = await fetch(url, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
        },
        signal: controller.signal,
      });
      clearTimeout(timeoutId);

      if (response.ok) {
        const json = await response.json();
        const meta = json?.chart?.result?.[0]?.meta;
        const currency = meta?.currency;
        if (preferredCurrency) {
          registerSymbolCurrency(targetSymbol, preferredCurrency);
          registerSymbolCurrency(symbol, preferredCurrency);
        } else if (currency === 'USD' || currency === 'THB') {
          registerSymbolCurrency(targetSymbol, currency);
          registerSymbolCurrency(symbol, currency);
        }
        rawDividends = json?.chart?.result?.[0]?.events?.dividends;
      }
    } catch (err: any) {
      console.warn(`Direct dividend fetch fallback notice for ${targetSymbol}:`, err?.message || err);
    }
  }

  // If no dividend events recorded, check if it's a Thai stock that needs .BK suffix
  if (!rawDividends || Object.keys(rawDividends).length === 0) {
    if (preferredCurrency !== 'USD' && !targetSymbol.endsWith('.BK') && !targetSymbol.includes('=')) {
      try {
        const bkAnalysis = await fetchDividendAnalysis(`${targetSymbol}.BK`, undefined, 'THB');
        if (bkAnalysis && bkAnalysis.hasDividends) {
          return bkAnalysis;
        }
      } catch {
        // ignore
      }
    }
    return emptyResult;
  }

  // Parse and sort payouts descending (newest first)
  const payouts: DividendPayout[] = Object.values(rawDividends)
    .map((d: any) => {
      const ts = typeof d.date === 'number' ? d.date * 1000 : Date.now();
      const dateStr = getLocalDateString(new Date(ts));
      return {
        amount: Number(d.amount) || 0,
        timestamp: ts,
        date: dateStr,
      };
    })
    .filter((p) => p.amount > 0)
    .sort((a, b) => b.timestamp - a.timestamp);

  if (payouts.length === 0) {
    return emptyResult;
  }

  const isThai = targetSymbol.endsWith('.BK') || preferredCurrency === 'THB';
  return analyzeStockDividendHistory(payouts, isThai, new Date(), payouts);
}

/**
 * Resolves payout frequency and interval months from consecutive month-gap distributions,
 * distinguishing uneven Thai semi-annual payouts (e.g. Apr/Aug 4+8mo gaps) from true quarterly cycles.
 */
export function resolveCadenceFromGaps(
  gapSample: DividendPayout[],
  countInYear: number = 1,
  isThai: boolean = true
): { frequency: number; intervalMonths: number; frequencyLabel: string } {
  const gapsInMonths: number[] = [];
  for (let i = 1; i < gapSample.length; i++) {
    const d1 = parseLocalDateParts(gapSample[i - 1].date) || new Date(gapSample[i - 1].timestamp);
    const d2 = parseLocalDateParts(gapSample[i].date) || new Date(gapSample[i].timestamp);
    const mDiff = (d2.getFullYear() - d1.getFullYear()) * 12 + (d2.getMonth() - d1.getMonth());
    if (mDiff > 0) gapsInMonths.push(mDiff);
  }

  if (gapsInMonths.length >= 1) {
    const sorted = [...gapsInMonths].sort((a, b) => a - b);
    const medianGap = sorted[Math.floor(sorted.length / 2)];
    const avgGap = sorted.reduce((s, g) => s + g, 0) / sorted.length;

    if (medianGap <= 1.5) {
      return { frequency: 12, intervalMonths: 1, frequencyLabel: translate('services.freqMonthly') };
    }
    if (medianGap <= 3.5 || (medianGap <= 4.5 && avgGap <= 4.2)) {
      return { frequency: 4, intervalMonths: 3, frequencyLabel: translate('services.freqQuarterly') };
    }
    if (medianGap <= 8.5) {
      return { frequency: 2, intervalMonths: 6, frequencyLabel: translate('services.freqSemiAnnual') };
    }
    return { frequency: 1, intervalMonths: 12, frequencyLabel: translate('services.freqAnnual') };
  }

  if (countInYear >= 10) {
    return { frequency: 12, intervalMonths: 1, frequencyLabel: translate('services.freqMonthly') };
  }
  if (countInYear >= 3 && countInYear <= 5) {
    return { frequency: 4, intervalMonths: 3, frequencyLabel: translate('services.freqQuarterly') };
  }
  if (countInYear === 2) {
    return { frequency: 2, intervalMonths: 6, frequencyLabel: translate('services.freqSemiAnnual') };
  }
  return {
    frequency: 1,
    intervalMonths: 12,
    frequencyLabel: isThai ? translate('services.freqAnnual') : translate('services.freqAnnualEst'),
  };
}

/**
 * Analyzes dividend payout history for frequency, trailing-12M run-rate,
 * and cycle-matched forward schedules (exported for unit testing).
 */
export function analyzeStockDividendHistory(
  rawPayouts: DividendPayout[],
  isThai: boolean = false,
  referenceDate: Date = new Date(),
  rawHistoryDesc?: DividendPayout[],
  explicitLastXdDate?: string
): DividendAnalysis {
  if (!rawPayouts || rawPayouts.length === 0) {
    return {
      hasDividends: false,
      latestDpu: 0,
      annualProjectedDpu: 0,
      frequency: 0,
      frequencyLabel: translate('services.freqNoHistory'),
      lastXdDate: null,
      projectedNextXdDates: [],
      projectedPayouts: [],
      rawHistory: [],
    };
  }

  const allChrono = [...rawPayouts].sort((a, b) => a.timestamp - b.timestamp);
  const lastXdDate = explicitLastXdDate || allChrono[allChrono.length - 1].date;

  // Exclude magnitude outliers (>= 2.2x median) and redundant bursts (< 20 days apart without breaking monthly payers)
  const amounts = allChrono.map((p) => p.amount).sort((a, b) => a - b);
  const medianAmount = amounts[Math.floor(amounts.length / 2)];
  const nonOutliers =
    allChrono.length >= 4
      ? allChrono.filter((p) => p.amount < medianAmount * 2.2)
      : allChrono;
  const outlierSafe = nonOutliers.length >= 2 ? nonOutliers : allChrono;

  const regularPayouts: DividendPayout[] = [];
  for (const cur of outlierSafe) {
    const lastKept = regularPayouts[regularPayouts.length - 1];
    if (!lastKept || (cur.timestamp - lastKept.timestamp) / 86400000 >= 20) {
      regularPayouts.push(cur);
    }
  }

  const chrono = regularPayouts.length >= 2 ? regularPayouts : allChrono;

  // Focus on trailing 3 years from latest payout so ancient cadence changes do not skew frequency
  const threeYearsAgoTs = chrono[chrono.length - 1].timestamp - 3 * 366 * 86400000;
  const recentCandidates = chrono.filter((p) => p.timestamp >= threeYearsAgoTs);
  const gapSample = recentCandidates.length >= 2 ? recentCandidates : chrono;

  // Count in trailing 13 months
  const oneYearAgo = chrono[chrono.length - 1].timestamp - 395 * 86400000;
  const recentPayouts = chrono.filter((p) => p.timestamp >= oneYearAgo);
  const { frequency, intervalMonths, frequencyLabel } = resolveCadenceFromGaps(
    gapSample,
    recentPayouts.length,
    isThai
  );

  const projection = buildCycleMatchedDividendProjection(
    chrono,
    frequency,
    intervalMonths,
    referenceDate
  );

  return {
    hasDividends: true,
    latestDpu: projection.latestDpu,
    annualProjectedDpu: projection.annualProjectedDpu,
    frequency,
    frequencyLabel,
    lastXdDate,
    projectedNextXdDates: projection.projectedNextXdDates,
    projectedPayouts: projection.projectedPayouts,
    rawHistory: rawHistoryDesc || [...chrono].sort((a, b) => b.timestamp - a.timestamp),
  };
}
