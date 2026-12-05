import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { SafeAreaView } from 'react-native-safe-area-context';
import Svg, { Line, Rect, Text as SvgText, G } from 'react-native-svg';
import { Card } from '../components/ui/Card';
import { Pill } from '../components/ui/Pill';
import { CalmText } from '../components/ui/CalmText';
import { SheetFrame } from '../components/ui/SheetFrame';
import { DashedDivider } from '../components/ui/DashedDivider';
import { CapsuleButton } from '../components/ui/CapsuleButton';
import { colors, fonts, chartColors, trend } from '../theme/tokens';
import { useTranslation, getShortMonthNames, Language } from '../i18n';
import {
  ScrollView,
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  RefreshControl,
  ActivityIndicator,
  Dimensions,
  Alert,
  Modal,
  Platform,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { supabase } from '../lib/supabase';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { AssetSummary, Transaction, DividendSchedule, AssetType } from '../types/database';
import { AddAssetModal } from '../components/AddAssetModal';
import { EditAssetModal } from '../components/EditAssetModal';
import { CategoryBreakdownModal } from '../components/CategoryBreakdownModal';
import { GoalSettingsModal, GOAL_STORAGE_KEY, GOAL_PRESETS } from '../components/GoalSettingsModal';
import { UpcomingPaydayRadar, UpcomingSchedule, ClosestSchedule } from '../components/UpcomingPaydayRadar';
import { HeroNetWorthCard } from '../components/HeroNetWorthCard';
import { AdjustDividendModal, AdjustDividendTarget, getSpecialScheduleIds } from '../components/AdjustDividendModal';
import { AnnualComparisonSheet, PriorYearDividendItem } from '../components/AnnualComparisonSheet';

import { getAllAssetCurrencies, getCachedExchangeRate, resolveIsUSStock } from '../services/currencyService';
import { calculateCashScheduleInterest, detectCashFrequency } from '../services/taxService';
import { consolidateDuplicateAssets } from '../services/assetConsolidationService';
import { usePrivacyMode } from '../services/privacyService';
import { ensureAuthenticated, signOut } from '../services/authService';
import { getTimeGreeting, getUserDisplayName } from '../services/userService';
import { syncDailyPricesIfNeeded, autoLockPastForeignDividendRates, rollExpiredDividendSchedulesIfNeeded } from '../services/priceSyncService';
import { cleanOrphanedReminders, syncAllUpcomingXdReminders, checkAndPromptNotificationPermission } from '../services/notificationService';
import { calculatePortfolioReturns, calculateAnnualYoYMetrics, resolveScheduleEligiblePosition, isDividendScheduleReceived, summarizeForecastStatus, AnnualYoYInput } from '../services/returnService';
import { getCachedPortfolio, savePortfolioCache, notifyOffline } from '../services/portfolioCacheService';
import { getLocalDateString, parseLocalDateParts, estimatePayoutDate, computeLearnedPayoutLag } from '../utils/dateUtils';
import { portfolioEvents } from '../services/eventService';
import { recordDailyPortfolioSnapshot } from '../services/benchmarkService';

interface MonthlyPayoutItem {
  monthIndex: number;
  monthName: string;
  year: number;
  yearBoundaryLabel?: string;
  amount: number;
  isPast?: boolean;
  isCurrent?: boolean;
  details: {
    scheduleId: string;
    assetId: string;
    symbol: string;
    dpu: number;
    currency?: 'THB' | 'USD';
    shares: number;
    netAmount: number;
    xdDate: string;
    paymentDate?: string;
    isInterest: boolean;
    taxRate: number;
    isProjected: boolean;
    isReceived: boolean;
    isSpecial?: boolean;
    daysInfo?: string;
    isPartialCycle?: boolean;
  }[];
}

interface CategoryStats {
  type: 'STOCKS' | 'FUNDS' | 'CASH';
  label: string;
  icon: keyof typeof Ionicons.glyphMap;
  color: string;
  bgColor: string;
  marketValue: number;
  totalCost: number;
  unrealizedPL: number;
  unrealizedPLPercent: number;
  count: number;
  allocationPercent: number;
}

interface DashboardProps {
  onNavigateToPortfolio?: (category?: 'ALL' | AssetType) => void;
  onNavigateToAssets?: (view?: 'HOLDINGS' | 'TRANSACTIONS', category?: 'ALL' | AssetType) => void;
}

export const Dashboard: React.FC<DashboardProps> = ({
  onNavigateToPortfolio,
  onNavigateToAssets,
}) => {
  const [assets, setAssets] = useState<AssetSummary[]>([]);
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [dividendSchedules, setDividendSchedules] = useState<DividendSchedule[]>([]);
  const [archivedAssets, setArchivedAssets] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [selectedMonth, setSelectedMonth] = useState<number | null>(null);
  const [selectedAssetForEdit, setSelectedAssetForEdit] = useState<AssetSummary | null>(null);
  const [isEditModalVisible, setIsEditModalVisible] = useState(false);
  const [selectedCategoryForBreakdown, setSelectedCategoryForBreakdown] = useState<CategoryStats | null>(null);
  const [isCategoryModalVisible, setIsCategoryModalVisible] = useState(false);
  const [inflowFilter, setInflowFilter] = useState<'ALL' | 'DIVIDENDS' | 'INTEREST'>('ALL');
  const [selectedYear, setSelectedYear] = useState<number | 'ROLLING'>(new Date().getFullYear());
  const [isInflowFilterModalVisible, setIsInflowFilterModalVisible] = useState<boolean>(false);
  const [isYearPickerModalVisible, setIsYearPickerModalVisible] = useState<boolean>(false);
  const [exchangeRate, setExchangeRate] = useState<number>(34.00);
  const [currencyMap, setCurrencyMap] = useState<Record<string, 'THB' | 'USD'>>({});
  const { isPrivate: isPrivateMode, toggle: togglePrivateMode } = usePrivacyMode();
  const [monthlyGoal, setMonthlyGoal] = useState<number>(3000);
  const [isGoalModalVisible, setIsGoalModalVisible] = useState<boolean>(false);
  const [selectedScheduleForAdjust, setSelectedScheduleForAdjust] = useState<AdjustDividendTarget | null>(null);
  const [isAdjustModalVisible, setIsAdjustModalVisible] = useState<boolean>(false);
  const [specialScheduleIds, setSpecialScheduleIds] = useState<Set<string>>(new Set());
  const [isAnnualComparisonVisible, setIsAnnualComparisonVisible] = useState<boolean>(false);
  const [isSettingsModalVisible, setIsSettingsModalVisible] = useState<boolean>(false);
  const [userDisplayName, setUserDisplayName] = useState<string>('Investor');

  const { language, setLanguage, t } = useTranslation();
  const MONTH_NAMES = useMemo(() => getShortMonthNames(language), [language]);
  const timeGreeting = getTimeGreeting();

  const handleSignOut = useCallback(() => {
    Alert.alert(
      t('settings.signOutTitle'),
      t('settings.signOutConfirm'),
      [
        { text: t('common.cancel'), style: 'cancel' },
        {
          text: t('settings.signOutBtn'),
          style: 'destructive',
          onPress: async () => {
            try {
              setIsSettingsModalVisible(false);
              await signOut();
            } catch (err: any) {
              Alert.alert(t('common.error'), err.message || t('settings.signOutError'));
            }
          },
        },
      ]
    );
  }, [t]);

  const isUSStock = useCallback((item: AssetSummary): boolean => {
    return resolveIsUSStock(item, currencyMap);
  }, [currencyMap]);

  const availableYears = useMemo(() => {
    const yearsSet = new Set<number>();
    const cYear = new Date().getFullYear();
    yearsSet.add(cYear - 1);
    yearsSet.add(cYear);
    yearsSet.add(cYear + 1);

    dividendSchedules.forEach((s) => {
      if (s.payment_date) {
        const y = parseInt(s.payment_date.slice(0, 4), 10);
        if (!isNaN(y) && y >= 2000 && y <= 2100) yearsSet.add(y);
      }
      if (s.xd_date) {
        const y = parseInt(s.xd_date.slice(0, 4), 10);
        if (!isNaN(y) && y >= 2000 && y <= 2100) yearsSet.add(y);
      }
    });

    transactions.forEach((t) => {
      if (t.transaction_date) {
        const y = parseInt(t.transaction_date.slice(0, 4), 10);
        if (!isNaN(y) && y >= 2000 && y <= 2100) yearsSet.add(y);
      }
    });

    return Array.from(yearsSet).sort((a, b) => b - a);
  }, [dividendSchedules, transactions]);

  const handlePrevYear = useCallback(() => {
    const cYear = new Date().getFullYear();
    setSelectedYear((prev) => {
      if (prev === 'ROLLING') return cYear - 1;
      return prev - 1;
    });
    setSelectedMonth(null);
  }, []);

  const handleNextYear = useCallback(() => {
    const cYear = new Date().getFullYear();
    setSelectedYear((prev) => {
      if (prev === 'ROLLING') return cYear + 1;
      return prev + 1;
    });
    setSelectedMonth(null);
  }, []);

  const loadData = useCallback(async (forceSync = false) => {
    try {
      // 0. Fetch user display name
      getUserDisplayName().then((name) => setUserDisplayName(name));

      // 0. Instant offline cache restore for 0ms cold-start display
      const cached = await getCachedPortfolio();
      if (cached && cached.assets.length > 0) {
        setAssets(cached.assets);
        if (cached.transactions && cached.transactions.length > 0) {
          setTransactions(cached.transactions);
        }
        if (cached.dividendSchedules && cached.dividendSchedules.length > 0) {
          setDividendSchedules(cached.dividendSchedules);
        }
        if (cached.exchangeRate > 0) {
          setExchangeRate(cached.exchangeRate);
        }
        setLoading(false);
      }

      await ensureAuthenticated();

      // 0.1 Auto-consolidate any duplicate assets if present
      await consolidateDuplicateAssets();

      // 1. Fetch assets summary view
      const { data: summaryData, error: summaryError } = await supabase
        .from('view_asset_summary')
        .select('*')
        .order('created_at', { ascending: false });

      if (summaryError) {
        throw summaryError;
      }

      let loadedAssets = ((summaryData as AssetSummary[]) || []).filter((a) => !a.is_archived);

      // 1.1 Sync daily prices if new day or forced by pull-to-refresh; also ensure 12M rolling schedules exist
      if (loadedAssets.length > 0) {
        try {
          const pricesUpdated = await syncDailyPricesIfNeeded(loadedAssets, forceSync, 'DASHBOARD');
          if (pricesUpdated) {
            const { data: refreshedSummary, error: refreshedErr } = await supabase
              .from('view_asset_summary')
              .select('*')
              .order('created_at', { ascending: false });
            if (!refreshedErr && refreshedSummary) {
              loadedAssets = ((refreshedSummary as AssetSummary[]) || []).filter((a) => !a.is_archived);
            }
          } else {
            await rollExpiredDividendSchedulesIfNeeded(loadedAssets);
          }
        } catch (syncErr) {
          console.warn('Sync prices failed, continuing with loaded assets:', syncErr);
        }
      }

      setAssets(loadedAssets);

      // 1.2 Fetch archived assets to ensure lifetime cumulative dividends remain preserved
      let archivedAssetsList: any[] = [];
      try {
        const { data: archivedData } = await supabase
          .from('assets')
          .select('id, symbol, asset_type, currency, tax_rate, is_archived')
          .eq('is_archived', true);
        if (archivedData && Array.isArray(archivedData)) {
          archivedAssetsList = archivedData;
        }
      } catch {
        // ignore
      }
      setArchivedAssets(archivedAssetsList);

      const activeAssetIds = loadedAssets.map((a) => a.id).filter(Boolean);
      const allAssetIds = [...activeAssetIds, ...archivedAssetsList.map((a) => a.id).filter(Boolean)];
      let txDataResult: Transaction[] = [];
      let schedulesData: DividendSchedule[] = [];

      if (allAssetIds.length > 0) {
        // 2. Fetch transactions for active & archived assets for accurate XD cutoff calculations
        const { data: txData, error: txError } = await supabase
          .from('transactions')
          .select('id, asset_id, type, shares, price_per_share, transaction_date')
          .in('asset_id', allAssetIds)
          .order('transaction_date', { ascending: true });

        if (!txError && txData) {
          txDataResult = txData as Transaction[];
          setTransactions(txDataResult);
        }

        // 3. Fetch dividend schedules for active assets (with resilient fallback)
        if (activeAssetIds.length > 0) {
          const { data: divData, error: divError } = await supabase
            .from('dividend_schedules')
            .select('*')
            .in('asset_id', activeAssetIds)
            .order('xd_date', { ascending: true });

          if (!divError && divData) {
            schedulesData = divData as DividendSchedule[];
          } else {
            const { data: fallbackDiv } = await supabase
              .from('dividend_schedules')
              .select('id, asset_id, dpu, xd_date, payment_date, is_projected')
              .in('asset_id', activeAssetIds)
              .order('xd_date', { ascending: true });

            if (fallbackDiv) {
              schedulesData = (fallbackDiv as DividendSchedule[]) || [];
            }
          }
        }

        // Fetch past schedules (xd_date <= today) for archived assets to preserve lifetime cumulative dividends,
        // including Thai stocks/funds whose payout date already passed without manual confirmation
        if (archivedAssetsList.length > 0) {
          try {
            const archivedIds = archivedAssetsList.map((a) => a.id);
            const todayKey = getLocalDateString();
            const { data: archivedSchedules, error: archErr } = await supabase
              .from('dividend_schedules')
              .select('*')
              .in('asset_id', archivedIds)
              .lte('xd_date', todayKey);

            if (!archErr && archivedSchedules && archivedSchedules.length > 0) {
              schedulesData = [...schedulesData, ...(archivedSchedules as DividendSchedule[])];
            } else if (archErr) {
              const { data: fallbackArch } = await supabase
                .from('dividend_schedules')
                .select('id, asset_id, dpu, xd_date, payment_date, is_projected')
                .in('asset_id', archivedIds)
                .lte('xd_date', todayKey);
              if (fallbackArch && fallbackArch.length > 0) {
                schedulesData = [...schedulesData, ...(fallbackArch as DividendSchedule[])];
              }
            }
          } catch {
            // ignore
          }
        }
        setDividendSchedules(schedulesData);

      } else {
        setTransactions([]);
        setDividendSchedules([]);
      }

      // 4. Fetch live exchange rate, local currency settings, and special schedules
      const [rate, currencies, specialIds] = await Promise.all([
        getCachedExchangeRate(),
        getAllAssetCurrencies(),
        getSpecialScheduleIds(),
      ]);
      setExchangeRate(rate);
      setCurrencyMap(currencies);
      setSpecialScheduleIds(specialIds);

      // Auto-lock past foreign dividend schedules if any reached payday and reflect immediately in UI & cache
      if (loadedAssets.length > 0 && schedulesData.length > 0 && rate > 0) {
        const lockedCount = await autoLockPastForeignDividendRates(loadedAssets, schedulesData, rate).catch(() => 0);
        if (lockedCount > 0) {
          setDividendSchedules([...schedulesData]);
        }
      }

      // Save fresh snapshot into local cache for offline viewing
      await savePortfolioCache({
        assets: loadedAssets,
        transactions: txDataResult,
        dividendSchedules: schedulesData,
        exchangeRate: rate,
      });

      // Clean orphaned reminders for archived/deleted assets and sync upcoming XD reminders
      cleanOrphanedReminders(loadedAssets)
        .then(() => syncAllUpcomingXdReminders())
        .then(() => checkAndPromptNotificationPermission())
        .catch(() => {});
    } catch (err: any) {
      console.warn('Dashboard loadData catch:', err?.message || err);
      // Notify user via offline toast if network request failed
      notifyOffline(t('offline.defaultNotice'));
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    loadData();

    // Load monthly passive income goal
    const loadGoal = async () => {
      try {
        const saved = await AsyncStorage.getItem(GOAL_STORAGE_KEY);
        if (saved) {
          const val = parseFloat(saved);
          if (!isNaN(val) && val > 0) {
            setMonthlyGoal(val);
          }
        }
      } catch (e) {
        console.warn('Failed to load goal from AsyncStorage', e);
      }
    };
    loadGoal();

    const unsubscribe = portfolioEvents.subscribe((meta) => {
      if (meta?.source === 'DASHBOARD') return;
      loadData();
    });
    return () => {
      unsubscribe();
    };
  }, [loadData]);

  const onRefresh = () => {
    setRefreshing(true);
    loadData(true);
  };

  // --- Calculations ---

  // Portfolio Totals
  const totalMarketValue = assets.reduce((sum, item) => sum + (Number(item.market_value) || 0), 0);
  const totalCost = assets.reduce((sum, item) => sum + (Number(item.total_cost) || 0), 0);
  const totalUnrealizedPL = totalMarketValue - totalCost;
  const totalUnrealizedPLPercent = totalCost > 0 ? (totalUnrealizedPL / totalCost) * 100 : 0;

  // บันทึก Snapshot มูลค่าและผลตอบแทนพอร์ตลงทุนประจำวัน (เฉพาะ STOCKS & FUNDS) ลงตาราง portfolio_snapshots บน Cloud
  useEffect(() => {
    const invAssets = assets.filter((a) => a.asset_type !== 'CASH');
    const invMVal = invAssets.reduce((sum, item) => sum + (Number(item.market_value) || 0), 0);
    const invCost = invAssets.reduce((sum, item) => sum + (Number(item.total_cost) || 0), 0);
    const invPL = invMVal - invCost;
    const invPLPercent = invCost > 0 ? (invPL / invCost) * 100 : 0;

    if (invCost > 0 || invMVal > 0) {
      recordDailyPortfolioSnapshot(invMVal, invCost, invPL, invPLPercent);
    }
  }, [assets]);

  // Realized Dividends & Total Return Metrics
  const returnMetrics = calculatePortfolioReturns(
    assets,
    transactions,
    dividendSchedules,
    exchangeRate,
    archivedAssets,
    currencyMap
  );

  // Category Breakdown
  const categories: CategoryStats[] = [
    {
      type: 'STOCKS',
      label: t('dashboard.catStocks'),
      icon: 'trending-up',
      color: '#2563EB',
      bgColor: '#EFF6FF',
      marketValue: 0,
      totalCost: 0,
      unrealizedPL: 0,
      unrealizedPLPercent: 0,
      count: 0,
      allocationPercent: 0,
    },
    {
      type: 'FUNDS',
      label: t('dashboard.catFunds'),
      icon: 'pie-chart',
      color: '#7C3AED',
      bgColor: '#F5F3FF',
      marketValue: 0,
      totalCost: 0,
      unrealizedPL: 0,
      unrealizedPLPercent: 0,
      count: 0,
      allocationPercent: 0,
    },
    {
      type: 'CASH',
      label: t('dashboard.catCash'),
      icon: 'wallet',
      color: '#059669',
      bgColor: '#ECFDF5',
      marketValue: 0,
      totalCost: 0,
      unrealizedPL: 0,
      unrealizedPLPercent: 0,
      count: 0,
      allocationPercent: 0,
    },
  ];

  assets.forEach((asset) => {
    const cat = categories.find((c) => c.type === asset.asset_type);
    if (cat) {
      cat.marketValue += Number(asset.market_value) || 0;
      cat.totalCost += Number(asset.total_cost) || 0;
      cat.unrealizedPL += Number(asset.unrealized_pl) || 0;
      cat.count += 1;
    }
  });

  categories.forEach((cat) => {
    cat.allocationPercent = totalMarketValue > 0 ? (cat.marketValue / totalMarketValue) * 100 : 0;
    cat.unrealizedPLPercent = cat.totalCost > 0 ? (cat.unrealizedPL / cat.totalCost) * 100 : 0;
  });

  // Dividend Forecasting Engine (Rolling 12-Month & Selected Year Horizon) with Strict XD Cutoff Logic
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const currentYear = today.getFullYear();
  const currentCalMonth = today.getMonth();

  // 1. Rolling 12M index map (Strict forward horizon for HeroNetWorthCard & Category run-rate)
  const rollingMonthKeyToIndex = new Map<string, number>();
  for (let i = 0; i < 12; i++) {
    const bucketDate = new Date(currentYear, currentCalMonth + i, 1);
    const bYear = bucketDate.getFullYear();
    const bMonth = bucketDate.getMonth();
    const bKey = `${bYear}-${String(bMonth + 1).padStart(2, '0')}`;
    rollingMonthKeyToIndex.set(bKey, i);
  }

  // 2. Active Forecast index map (Selected Calendar Year Jan-Dec or Rolling 12M)
  const isRollingView = selectedYear === 'ROLLING';
  const targetYearNum = typeof selectedYear === 'number' ? selectedYear : currentYear;

  const monthlyForecasts: MonthlyPayoutItem[] = [];
  const forecastMonthKeyToIndex = new Map<string, number>();

  const todayKey = getLocalDateString(today);
  const oneYearAheadDate = new Date(today);
  oneYearAheadDate.setFullYear(today.getFullYear() + 1);
  const oneYearAheadKey = getLocalDateString(oneYearAheadDate);

  for (let i = 0; i < 12; i++) {
    let bYear: number;
    let bMonth: number;
    let displayName: string;
    let yearBoundaryLabel: string | undefined;
    let isPast = false;
    let isCurrent = false;

    if (isRollingView) {
      const bucketDate = new Date(currentYear, currentCalMonth + i, 1);
      bYear = bucketDate.getFullYear();
      bMonth = bucketDate.getMonth();
      // ใช้ชื่อเดือนสั้นอย่างเดียวบนแกน X เพื่อไม่ให้ตัวอักษรชนกัน และติดป้ายปีเฉพาะเดือน ม.ค. ที่ข้ามปี
      displayName = MONTH_NAMES[bMonth];
      if (bYear !== currentYear && bMonth === 0 && i > 0) {
        yearBoundaryLabel = `'${String(bYear).slice(-2)}`;
      }
      isCurrent = i === 0;
      isPast = false;
    } else {
      bYear = targetYearNum;
      bMonth = i;
      displayName = MONTH_NAMES[bMonth];
      if (targetYearNum < currentYear) {
        isPast = true;
      } else if (targetYearNum === currentYear) {
        if (bMonth < currentCalMonth) isPast = true;
        else if (bMonth === currentCalMonth) isCurrent = true;
      }
    }

    const bKey = `${bYear}-${String(bMonth + 1).padStart(2, '0')}`;
    forecastMonthKeyToIndex.set(bKey, i);
    monthlyForecasts.push({
      monthIndex: i,
      monthName: displayName,
      year: bYear,
      yearBoundaryLabel,
      amount: 0,
      isPast,
      isCurrent,
      details: [],
    });
  }

  let projectedAnnualNetDividend = 0;
  let projectedAnnualRegularNetDividend = 0;
  const annualInflowByCategory: Record<AssetType, number> = {
    STOCKS: 0,
    FUNDS: 0,
    CASH: 0,
  };
  const annualInflowByAsset: Record<string, number> = {};
  const assetsWithRollingPayout = new Set<string>();
  const rollingOverflowCandidates: {
    assetId: string;
    assetType: AssetType;
    netDividend: number;
    isSpecialItem: boolean;
  }[] = [];

  // Upcoming Paydays Radar & Annual Dividend Tracking
  const yoyInputs: AnnualYoYInput[] = [];
  const priorYearDetails: PriorYearDividendItem[] = [];

  const upcomingList: UpcomingSchedule[] = [];
  let nextClosestSchedule: ClosestSchedule | null = null;
  let minFutureDiffDays = Infinity;
  const seenScheduleKeys = new Set<string>();
  const learnedLagByAsset = new Map<string, number | null>();

  dividendSchedules.forEach((schedule) => {
    // Deduplicate identical schedules if any
    const schedKey = `${schedule.asset_id}_${schedule.xd_date}_${schedule.payment_date || ''}`;
    if (seenScheduleKeys.has(schedKey)) return;
    seenScheduleKeys.add(schedKey);

    const parentAsset = assets.find((a) => a.id === schedule.asset_id);
    if (!parentAsset) return;

    const isCashAsset = parentAsset.asset_type === 'CASH';
    const isUS = isUSStock(parentAsset);

    const { eligibleShares, effectiveTxs } = resolveScheduleEligiblePosition(
      parentAsset,
      schedule,
      transactions
    );

    if (eligibleShares <= 0) return;

    const taxRate = parentAsset.tax_rate !== undefined && parentAsset.tax_rate !== null
      ? Number(parentAsset.tax_rate)
      : (isCashAsset ? 0 : isUS ? 0.1500 : 0.1000);
    const dpu = Number(schedule.dpu) || 0;

    let netDividend = 0;
    let daysInfo: string | undefined = undefined;
    let isPartialCycle = false;

    if (isCashAsset) {
      // Find interest frequency by schedule dates
      const assetSchedules = dividendSchedules.filter((s) => s.asset_id === schedule.asset_id);
      const freq = detectCashFrequency(assetSchedules.map((s) => s.xd_date));
      const divisor = freq === 'MONTHLY' ? 12 : freq === 'SEMI_ANNUAL' ? 2 : 1;
      const annualRatePct = dpu * divisor * 100;

      const res = calculateCashScheduleInterest(
        effectiveTxs,
        annualRatePct,
        taxRate,
        schedule.xd_date,
        freq,
        eligibleShares
      );

      if (res.netInterest <= 0) return;
      netDividend = res.netInterest;
      isPartialCycle = res.isPartialCycle;
      daysInfo = res.isPartialCycle ? res.daysLabel : t('dashboard.fullCycle');
    } else {
      // Live Floating FX for foreign assets: convert native DPU to current THB
      // If payment has already been confirmed and has a locked received_fx_rate, use it!
      const isConfirmed = schedule.is_projected === false;
      const effectiveRate = isUS
        ? isConfirmed && Number(schedule.received_fx_rate) > 0
          ? Number(schedule.received_fx_rate)
          : exchangeRate > 0
          ? exchangeRate
          : 1.0
        : 1.0;
      netDividend = eligibleShares * dpu * effectiveRate * (1 - taxRate);
    }

    if (netDividend <= 0) return;

    const isSpecialItem = schedule.is_special || specialScheduleIds.has(schedule.id);

    let learnedLag = learnedLagByAsset.get(schedule.asset_id);
    if (learnedLag === undefined) {
      const assetScheds = dividendSchedules.filter((s) => s.asset_id === schedule.asset_id);
      learnedLag = isCashAsset ? null : computeLearnedPayoutLag(assetScheds);
      learnedLagByAsset.set(schedule.asset_id, learnedLag);
    }

    const xdDateObj = parseLocalDateParts(schedule.xd_date);
    const payoutDateObj = estimatePayoutDate(schedule.xd_date, schedule.payment_date, {
      isCash: isCashAsset,
      isUS,
      learnedLagDays: learnedLag,
    });
    if (!payoutDateObj) return;

    const isEstimatedPayout = !schedule.payment_date && !isCashAsset;

    const itemYear = payoutDateObj.getFullYear();
    const targetMonth = payoutDateObj.getMonth();
    const diffPay = Math.ceil((payoutDateObj.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));

    // 1. Strictly Calendar Year YoY Accumulation (currentYear vs currentYear - 1 only)
    if (itemYear === currentYear || itemYear === currentYear - 1) {
      yoyInputs.push({ payoutYear: itemYear, netAmount: netDividend });
    }
    if (itemYear === currentYear - 1) {
      priorYearDetails.push({
        scheduleId: schedule.id,
        assetId: schedule.asset_id,
        symbol: parentAsset.symbol,
        dpu,
        currency: isCashAsset ? 'THB' : isUS ? 'USD' : 'THB',
        shares: eligibleShares,
        netAmount: netDividend,
        xdDate: schedule.xd_date,
        paymentDate: schedule.payment_date || getLocalDateString(payoutDateObj),
        isInterest: isCashAsset,
        taxRate,
        isSpecial: isSpecialItem,
      });
    }

    const payoutMonthKey = `${payoutDateObj.getFullYear()}-${String(payoutDateObj.getMonth() + 1).padStart(2, '0')}`;
    const itemIsReceived = isDividendScheduleReceived(schedule.is_projected, payoutDateObj, today);

    // 2. Rolling 12-Month Inflow for Portfolio Hero Net Worth & Category Cards (Strict XD Cutoff)
    const rollingIndex = rollingMonthKeyToIndex.get(payoutMonthKey);
    if (rollingIndex !== undefined) {
      assetsWithRollingPayout.add(parentAsset.id);
      annualInflowByCategory[parentAsset.asset_type] += netDividend;
      annualInflowByAsset[parentAsset.id] = (annualInflowByAsset[parentAsset.id] || 0) + netDividend;
      projectedAnnualNetDividend += netDividend;
      if (!isSpecialItem) {
        projectedAnnualRegularNetDividend += netDividend;
      }
    } else if (
      schedule.xd_date >= todayKey &&
      schedule.xd_date <= oneYearAheadKey &&
      payoutDateObj.getTime() > today.getTime()
    ) {
      // เผื่อหุ้นจ่ายปีละครั้งที่วัน XD อยู่ใน 365 วันข้างหน้า แต่วันจ่ายเงิน (+14/+20 วัน) ล้นไปเดือนที่ 13
      rollingOverflowCandidates.push({
        assetId: parentAsset.id,
        assetType: parentAsset.asset_type,
        netDividend,
        isSpecialItem,
      });
    }

    // 3. Active Cashflow Forecast Chart Data (Selected Calendar Year Jan-Dec or Rolling 12M)
    const forecastIndex = forecastMonthKeyToIndex.get(payoutMonthKey);
    if (forecastIndex !== undefined) {
      const matchesFilter =
        inflowFilter === 'ALL' ||
        (inflowFilter === 'DIVIDENDS' && !isCashAsset) ||
        (inflowFilter === 'INTEREST' && isCashAsset);

      if (matchesFilter) {
        monthlyForecasts[forecastIndex].amount += netDividend;
        monthlyForecasts[forecastIndex].details.push({
          scheduleId: schedule.id,
          assetId: schedule.asset_id,
          symbol: parentAsset.symbol,
          dpu,
          currency: isCashAsset ? 'THB' : isUS ? 'USD' : 'THB',
          shares: eligibleShares,
          netAmount: netDividend,
          xdDate: schedule.xd_date,
          paymentDate: schedule.payment_date || getLocalDateString(payoutDateObj),
          isInterest: isCashAsset,
          taxRate,
          isProjected: schedule.is_projected !== false,
          isReceived: itemIsReceived,
          isSpecial: isSpecialItem,
          daysInfo,
          isPartialCycle,
        });
      }
    }

    // 3. Upcoming Payday Radar (Events in next 30 days)
    // Check XD Event (only for STOCKS/FUNDS; CASH deposits have no Ex-Dividend cutoff date)
    if (xdDateObj && !isCashAsset) {
      const diffXd = Math.ceil((xdDateObj.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));
      if (diffXd >= 0 && diffXd <= 30) {
        upcomingList.push({
          scheduleId: schedule.id,
          assetId: schedule.asset_id,
          symbol: parentAsset.symbol,
          assetType: parentAsset.asset_type,
          dateStr: schedule.xd_date,
          xdDate: schedule.xd_date,
          diffDays: diffXd,
          amount: netDividend,
          isInterest: isCashAsset,
          typeLabel: 'XD',
          dpu,
          shares: eligibleShares,
          currency: isCashAsset ? 'THB' : isUS ? 'USD' : 'THB',
          taxRate,
          isProjected: schedule.is_projected !== false,
          isSpecial: isSpecialItem,
          dateDisplay: `${xdDateObj.getDate()} ${MONTH_NAMES[xdDateObj.getMonth()]}`,
        });
      }
    }

    // Check Payout Event (Payment date or estimated payout in next 30 days or recent 1 day past)
    if (diffPay >= -1 && diffPay <= 30) {
      const pDay = payoutDateObj.getDate();
      const pMonth = MONTH_NAMES[payoutDateObj.getMonth()];
      const dateDisplay = isEstimatedPayout ? `~${pDay} ${pMonth}` : `${pDay} ${pMonth}`;

      upcomingList.push({
        scheduleId: schedule.id,
        assetId: schedule.asset_id,
        symbol: parentAsset.symbol,
        assetType: parentAsset.asset_type,
        dateStr: schedule.payment_date || getLocalDateString(payoutDateObj),
        xdDate: schedule.xd_date,
        diffDays: diffPay,
        amount: netDividend,
        isInterest: isCashAsset,
        typeLabel: 'PAY',
        dpu,
        shares: eligibleShares,
        currency: isCashAsset ? 'THB' : isUS ? 'USD' : 'THB',
        taxRate,
        isProjected: schedule.is_projected !== false,
        isSpecial: isSpecialItem,
        isEstimatedDate: isEstimatedPayout,
        dateDisplay,
      });
    } else if (diffPay > 30 && diffPay < minFutureDiffDays) {
      minFutureDiffDays = diffPay;
      nextClosestSchedule = {
        symbol: parentAsset.symbol,
        daysText: t('dashboard.inDays', { days: diffPay }),
        amount: netDividend,
      };
    }
  });

  // นับรวมหุ้น/กองทุนที่ไม่มีงวดจ่ายใน 12 ช่องเดือนปฏิทิน แต่วัน XD อยู่ใน 365 วันข้างหน้าแล้ววันจ่ายล้นไปต้นเดือนที่ 13
  for (const cand of rollingOverflowCandidates) {
    if (assetsWithRollingPayout.has(cand.assetId)) continue;
    assetsWithRollingPayout.add(cand.assetId);
    annualInflowByCategory[cand.assetType] += cand.netDividend;
    annualInflowByAsset[cand.assetId] = (annualInflowByAsset[cand.assetId] || 0) + cand.netDividend;
    projectedAnnualNetDividend += cand.netDividend;
    if (!cand.isSpecialItem) {
      projectedAnnualRegularNetDividend += cand.netDividend;
    }
  }

  upcomingList.sort((a, b) => a.diffDays - b.diffDays);

  const yoyMetrics = calculateAnnualYoYMetrics(yoyInputs, currentYear);
  const priorYearTotalNetDividend = yoyMetrics.priorYearTotal;
  const currentCalendarYearNetDividend = yoyMetrics.currentYearTotal;

  // Dual Yield & Inflow Metrics (Using regular sustainable dividends for accurate Yield & YoC)
  const portfolioCurrentYield = totalMarketValue > 0 ? (projectedAnnualRegularNetDividend / totalMarketValue) * 100 : 0;
  const portfolioYoC = totalCost > 0 ? (projectedAnnualRegularNetDividend / totalCost) * 100 : 0;
  const monthlyAvgInflow = projectedAnnualNetDividend / 12;

  // Passive Income Goal Calculations
  const goalProgressPercent = monthlyGoal > 0 ? Math.min(100, (monthlyAvgInflow / monthlyGoal) * 100) : 0;
  const goalRemaining = Math.max(0, monthlyGoal - monthlyAvgInflow);
  const currentGoalPreset = GOAL_PRESETS.find((p) => p.amount === monthlyGoal);

  // Privacy Mode Money Formatter Helper
  const formatMoney = (amount: number, digits: number = 2): string => {
    if (isPrivateMode) return '฿••••••';
    return `฿${amount.toLocaleString('th-TH', { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
  };

  // 1-Click Payday Confirmation Handler
  const handleConfirmPayment = (item: UpcomingSchedule) => {
    const scheduleId = item.scheduleId;
    if (!scheduleId) return;
    const amountStr =
      item.currency === 'USD' && item.shares && item.dpu !== undefined
        ? `$${(item.shares * item.dpu * (1 - (item.taxRate || 0))).toFixed(2)} (~${formatMoney(item.amount)})`
        : formatMoney(item.amount);
    Alert.alert(
      t('dashboard.confirmPayTitle'),
      t('dashboard.confirmPayMsg', { amount: amountStr, symbol: item.symbol }),
      [
        { text: t('common.cancel'), style: 'cancel' },
        {
          text: t('dashboard.confirmPayBtn'),
          onPress: async () => {
            try {
              const todayStr = getLocalDateString();
              const updatePayload: any = {
                payment_date: todayStr,
                is_projected: false,
              };
              if (item.currency === 'USD' && exchangeRate > 0) {
                updatePayload.received_fx_rate = exchangeRate;
              }
              let { error } = await supabase
                .from('dividend_schedules')
                .update(updatePayload)
                .eq('id', scheduleId);

              if (error && (error.message?.includes('received_fx_rate') || error.code === '42703' || error.message?.includes('schema cache'))) {
                delete updatePayload.received_fx_rate;
                const retry = await supabase
                  .from('dividend_schedules')
                  .update(updatePayload)
                  .eq('id', scheduleId);
                error = retry.error;
              }

              if (error) throw error;
              loadData(true);
            } catch (err: any) {
              Alert.alert(t('common.error'), err.message || t('dashboard.confirmPayErr'));
            }
          },
        },
      ]
    );
  };

  // Max value for bar chart normalization
  const maxMonthlyAmount = Math.max(...monthlyForecasts.map((m) => m.amount), 1);

  // Selected Forecast Year Summary Metrics (แยกตามสถานะจริงของแต่ละรายการ ให้ตรงกับ Sheet รายเดือน)
  const forecastSummary = summarizeForecastStatus(monthlyForecasts);
  const forecastYearTotal = forecastSummary.total;
  const forecastYearReceived = forecastSummary.received;
  const forecastYearPending = forecastSummary.pending;
  const forecastMonthlyAvg = forecastYearTotal / 12;

  // Current month index (0 = Jan, 11 = Dec)
  const currentMonthIndex = new Date().getMonth();

  // Active selected month details
  const activeMonthData = selectedMonth !== null ? monthlyForecasts[selectedMonth] : null;

  const fallbackClosest: ClosestSchedule | null = nextClosestSchedule;

  return (
    <SafeAreaView style={styles.container}>
      <ScrollView
        contentContainerStyle={styles.scrollContainer}
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor="#059669" />
        }
      >
        {/* Header Title & Settings Button */}
        <View style={styles.topHeader}>
          <View style={styles.headerTitleCol}>
            <CalmText variant="display" size={36}>My Dividend</CalmText>
            <CalmText variant="monoRegular" size={12} color={colors.muted} style={{ marginTop: 2 }}>
              {timeGreeting.greeting}, {userDisplayName} {timeGreeting.icon}
            </CalmText>
          </View>
          <TouchableOpacity
            style={styles.headerExitBtn}
            onPress={() => setIsSettingsModalVisible(true)}
            activeOpacity={0.7}
            accessibilityLabel={t('settings.openSettingsAccessibility')}
          >
            <Ionicons name="settings-outline" size={22} color={colors.ink} />
          </TouchableOpacity>
        </View>

        {/* 1. Header: Total Portfolio Value & Dual Yield Highlight */}
        <HeroNetWorthCard
          totalMarketValue={totalMarketValue}
          totalCost={totalCost}
          totalUnrealizedPL={totalUnrealizedPL}
          totalUnrealizedPLPercent={totalUnrealizedPLPercent}
          totalDividendsReceived={returnMetrics.totalCumulativeDividends}
          totalReturn={returnMetrics.totalReturn}
          totalReturnPercent={returnMetrics.totalReturnPercent}
          projectedAnnualNetDividend={projectedAnnualNetDividend}
          portfolioCurrentYield={portfolioCurrentYield}
          portfolioYoC={portfolioYoC}
          monthlyAvgInflow={monthlyAvgInflow}
          inflowFilter={inflowFilter}
          isPrivateMode={isPrivateMode}
          onTogglePrivateMode={togglePrivateMode}
          currentYearAnnualNetDividend={currentCalendarYearNetDividend}
          priorYearAnnualNetDividend={priorYearTotalNetDividend}
          onOpenAnnualComparison={() => setIsAnnualComparisonVisible(true)}
          formatMoney={formatMoney}
        />

        {/* 2. Category Cards: Stocks, Funds, Cash/Savings */}
        <View style={styles.sectionHeader}>
          <View style={styles.sectionHeaderLeft}>
            <CalmText variant="bodyBold" size={16} color={colors.ink}>{t('dashboard.sectionAllocationTitle')}</CalmText>
            <CalmText variant="monoRegular" size={12} color={colors.muted} style={{ marginTop: 2 }}>{t('dashboard.sectionAllocationSub')}</CalmText>
          </View>
          {onNavigateToPortfolio && (
            <Pill
              kind="ink"
              size="md"
              label={t('dashboard.viewFullPortfolio')}
              onPress={() => onNavigateToPortfolio('ALL')}
            />
          )}
        </View>

        <View style={styles.categoryCardsContainer}>
          {categories.map((cat) => {
            const catChartColor =
              cat.type === 'STOCKS'
                ? chartColors.stocks
                : cat.type === 'FUNDS'
                ? chartColors.funds
                : chartColors.cash;
            const plTrend = trend(cat.unrealizedPL);
            const plGlyph = plTrend.glyph ? `${plTrend.glyph} ` : '';

            return (
              <Card
                key={cat.type}
                shadow="md"
                padding={14}
                onPress={() => {
                  setSelectedCategoryForBreakdown(cat);
                  setIsCategoryModalVisible(true);
                }}
              >
                {/* Row 1: Left has Icon + Title + Count. Right has P/L badge + Allocation % + Chevron */}
                <View style={styles.categoryHeader}>
                  <View style={styles.categoryHeaderLeft}>
                    <View style={[styles.categoryIconCircle, { backgroundColor: catChartColor }]}>
                      <Ionicons name={cat.icon} size={14} color={colors.ink} />
                    </View>
                    <CalmText variant="bodyBold" size={13} color={colors.ink} numberOfLines={1} style={{ flexShrink: 1 }}>{cat.label}</CalmText>
                    <CalmText variant="monoRegular" size={11} color={colors.muted}>({cat.count})</CalmText>
                  </View>
                  <View style={styles.categoryHeaderRightRow}>
                    <CalmText variant="mono" size={12} color={plTrend.color}>
                      {plGlyph}{cat.unrealizedPL >= 0 ? '+' : ''}{cat.unrealizedPLPercent.toFixed(1)}%
                    </CalmText>
                    <Pill kind="outline" size="sm" label={`${cat.allocationPercent.toFixed(1)}%`} />
                    <Ionicons name="chevron-forward" size={13} color={colors.ink} />
                  </View>
                </View>

                {/* Row 2: Left has Market Value. Right has Inflow / Yield */}
                <View style={styles.categoryValueRow}>
                  <CalmText
                    variant="display"
                    size={26}
                    color={colors.ink}
                    numberOfLines={1}
                    adjustsFontSizeToFit={true}
                    minimumFontScale={0.75}
                    style={{ flexShrink: 0, maxWidth: '58%' }}
                  >
                    {formatMoney(cat.marketValue)}
                  </CalmText>
                  <View style={styles.categoryInflowRow}>
                    <Ionicons
                      name={cat.type === 'CASH' ? 'wallet-outline' : 'leaf-outline'}
                      size={12}
                      color={colors.ink}
                    />
                    <CalmText
                      variant="monoRegular"
                      size={11}
                      color={colors.ink}
                      numberOfLines={1}
                      ellipsizeMode="tail"
                    >
                      {cat.type === 'CASH'
                        ? t('dashboard.catInterestYear', { amount: formatMoney(annualInflowByCategory.CASH, 0) })
                        : t('dashboard.catDividendYear', { amount: formatMoney(cat.type === 'STOCKS' ? annualInflowByCategory.STOCKS : annualInflowByCategory.FUNDS, 0) })}
                    </CalmText>
                  </View>
                </View>

                {/* Progress bar */}
                <View style={styles.progressBarBackground}>
                  <View
                    style={[
                      styles.progressBarFill,
                      {
                        width: `${Math.min(100, Math.max(0, cat.allocationPercent))}%`,
                        backgroundColor: catChartColor,
                      },
                    ]}
                  />
                </View>
              </Card>
            );
          })}
        </View>

        {/* 3. Dividend & Interest Forecast Chart: Monthly Bar Chart (Jan - Dec) */}
        <View style={styles.sectionHeader}>
          <View style={styles.sectionHeaderLeft}>
            <CalmText variant="bodyBold" size={16} color={colors.ink}>
              {inflowFilter === 'ALL'
                ? t('dashboard.sectionForecastAll')
                : inflowFilter === 'DIVIDENDS'
                ? t('dashboard.sectionForecastDividends')
                : t('dashboard.sectionForecastInterest')}
            </CalmText>
            <CalmText variant="monoRegular" size={12} color={colors.muted} style={{ marginTop: 2 }}>
              {t('dashboard.sectionForecastSub')}
            </CalmText>
          </View>
          <Pill kind="outline" size="sm" label={t('dashboard.xdCutoffBadge')} />
        </View>

        {/* Mini Payday Radar (Events in next 30 days) */}
        <UpcomingPaydayRadar
          upcomingList={upcomingList}
          fallbackClosest={fallbackClosest}
          formatMoney={formatMoney}
          onConfirmPayment={handleConfirmPayment}
          onSelectSchedule={(item) => {
            if (!item.scheduleId || !item.assetId) return;
            setSelectedScheduleForAdjust({
              scheduleId: item.scheduleId,
              assetId: item.assetId,
              symbol: item.symbol,
              dpu: item.dpu || 0,
              shares: item.shares || 0,
              netAmount: item.amount,
              xdDate: item.xdDate || item.dateStr,
              isInterest: item.isInterest,
              currency: item.isInterest ? 'THB' : (item.currency || 'THB'),
              taxRate: item.taxRate || 0,
              isProjected: item.isProjected ?? true,
              exchangeRate,
            });
            setIsAdjustModalVisible(true);
          }}
        />

        {/* Section Title */}
        <CalmText
          variant="display"
          size={24}
          color={colors.ink}
          style={{ marginBottom: 12 }}
        >
          {t('dashboard.chartSectionTitle')}
        </CalmText>

        {/* Unified Filter Bar: Left Inflow Dropdown + Right Year Selector */}
        <View style={styles.forecastFilterRow}>
          {/* Left: Dropdown for Inflow Filter */}
          <Pill
            kind="outline"
            size="md"
            label={
              inflowFilter === 'ALL'
                ? t('dashboard.filterAllShort')
                : inflowFilter === 'DIVIDENDS'
                ? t('dashboard.filterDivShort')
                : t('dashboard.filterIntShort')
            }
            onPress={() => setIsInflowFilterModalVisible(true)}
          />

          {/* Right: Year Selector with Prev/Next arrows */}
          <View style={styles.yearSelectorContainer}>
            <TouchableOpacity
              style={styles.yearArrowBtn}
              onPress={handlePrevYear}
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              activeOpacity={0.6}
            >
              <Ionicons name="chevron-back" size={15} color={colors.ink} />
            </TouchableOpacity>

            <Pill
              kind="outline"
              size="md"
              label={
                selectedYear === 'ROLLING'
                  ? t('dashboard.rolling12mLabel')
                  : selectedYear === currentYear
                  ? t('dashboard.yearCurrentLabel', { year: selectedYear })
                  : t('dashboard.yearLabel', { year: selectedYear })
              }
              onPress={() => setIsYearPickerModalVisible(true)}
            />

            <TouchableOpacity
              style={styles.yearArrowBtn}
              onPress={handleNextYear}
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              activeOpacity={0.6}
            >
              <Ionicons name="chevron-forward" size={15} color={colors.ink} />
            </TouchableOpacity>
          </View>
        </View>

        <View style={{ marginBottom: 20 }}>
          <Card shadow="md" padding={16}>
            {forecastYearTotal === 0 ? (
              <View style={styles.emptyChartBox}>
                <Ionicons name="bar-chart-outline" size={40} color={colors.divider} />
                <CalmText variant="bodyBold" size={15} color={colors.ink} style={{ marginTop: 8, textAlign: 'center' }}>
                  {selectedYear === 'ROLLING'
                    ? t('dashboard.emptyChartRollingTitle')
                    : t('dashboard.emptyChartYearTitle', { year: selectedYear })}
                </CalmText>
                <CalmText variant="monoRegular" size={11} color={colors.muted} style={{ marginTop: 4, textAlign: 'center' }}>
                  {selectedYear === 'ROLLING' || selectedYear === currentYear
                    ? t('dashboard.emptyChartAddSub')
                    : t('dashboard.emptyChartYearSub')}
                </CalmText>
              </View>
            ) : (
              <>
                {/* Year Summary Header Row matching 03-chart-12m.html */}
                <View style={styles.chartHeaderRow}>
                  <View style={{ flex: 1 }}>
                    <CalmText
                      variant="monoRegular"
                      size={11}
                      color={colors.ink}
                      style={{ letterSpacing: 0.5, marginBottom: 2 }}
                    >
                      {selectedYear === 'ROLLING'
                        ? t('dashboard.chartRollingSub')
                        : t('dashboard.chartYearTotalSub', { year: selectedYear })}
                    </CalmText>
                    <CalmText
                      variant="display"
                      size={40}
                      color={colors.ink}
                      style={{ lineHeight: 44 }}
                    >
                      {formatMoney(forecastYearTotal)}
                    </CalmText>
                  </View>
                  <Pill
                    kind="ink"
                    size="md"
                    label={t('dashboard.chartMonthlyAvg', { amount: formatMoney(forecastMonthlyAvg) })}
                  />
                </View>

                {/* Subrow for Received vs Pending breakdown */}
                <View style={styles.chartBreakdownRow}>
                  <View style={styles.chartBreakdownItem}>
                    <View style={styles.squareReceived} />
                    <CalmText variant="mono" size={11} color={colors.ink}>
                      {t('dashboard.chartReceived', { amount: formatMoney(forecastYearReceived) })}
                    </CalmText>
                  </View>
                  <View style={styles.chartBreakdownItem}>
                    <View style={styles.squareProjected} />
                    <CalmText variant="mono" size={11} color={colors.ink}>
                      {t('dashboard.chartPending', { amount: formatMoney(forecastYearPending) })}
                    </CalmText>
                  </View>
                </View>

                {/* Dashed Divider before chart */}
                <DashedDivider color={colors.shadow} marginVertical={10} />

                {/* Svg Bar Chart View matching 03-chart-12m.html */}
                <View style={styles.chartSvgContainer}>
                  <Svg viewBox="0 0 326 244" width="100%" height={244}>
                    {/* Horizontal Dashed Gridlines */}
                    <Line
                      x1="0"
                      x2="326"
                      y1="120.6"
                      y2="120.6"
                      stroke={colors.shadow}
                      strokeWidth="1.5"
                      strokeDasharray="5, 5"
                    />
                    <Line
                      x1="0"
                      x2="326"
                      y1="51.1"
                      y2="51.1"
                      stroke={colors.shadow}
                      strokeWidth="1.5"
                      strokeDasharray="5, 5"
                    />

                    {/* Solid Baseline 2px across all 12 bars */}
                    <Line
                      x1="0"
                      x2="326"
                      y1="190"
                      y2="190"
                      stroke={colors.ink}
                      strokeWidth="2"
                    />

                    {/* 12 Months Columns */}
                    {monthlyForecasts.map((item, i) => {
                      const colX = 4.5 + i * 27;
                      const colCenter = colX + 9;
                      const isCurrent = item.isCurrent;
                      const isPast = item.isPast;
                      const isSelected = selectedMonth === item.monthIndex;
                      const hasPayout = item.amount > 0;
                      const ratio =
                        hasPayout && maxMonthlyAmount > 0
                          ? Math.min(1, Math.max(0.08, item.amount / maxMonthlyAmount))
                          : 0;
                      const maxBarH = 150;
                      const barH = hasPayout ? Math.max(16, ratio * maxBarH) : 4;
                      const barY = 190 - barH;

                      const displayAmount = isPrivateMode
                        ? '••••'
                        : item.amount >= 1000
                        ? `${(item.amount / 1000).toFixed(item.amount >= 10000 ? 0 : 1)}k`
                        : item.amount.toFixed(0);

                      return (
                        <G key={item.monthIndex}>
                          {/* Current Month Background Capsule Rail */}
                          {isCurrent && (
                            <Rect
                              x={colX - 3}
                              y={24}
                              width={24}
                              height={166}
                              rx={12}
                              fill="#D5E6DC"
                            />
                          )}

                          {/* Selected Month Indicator Outline (when user tapped this month) */}
                          {isSelected && !isCurrent && (
                            <Rect
                              x={colX - 2}
                              y={barY - 2}
                              width={22}
                              height={barH + 4}
                              rx={8}
                              fill="none"
                              stroke={colors.accent}
                              strokeWidth="2"
                              strokeDasharray="3, 2"
                            />
                          )}

                          {/* Bar Graphic */}
                          {hasPayout ? (
                            isCurrent ? (
                              <Rect
                                x={colX}
                                y={barY}
                                width={18}
                                height={barH}
                                rx={6}
                                fill={colors.accent}
                                stroke={colors.ink}
                                strokeWidth="2.5"
                              />
                            ) : isPast ? (
                              <Rect
                                x={colX}
                                y={barY}
                                width={18}
                                height={barH}
                                rx={6}
                                fill={colors.ink}
                                stroke={colors.ink}
                                strokeWidth="2"
                              />
                            ) : (
                              <Rect
                                x={colX}
                                y={barY}
                                width={18}
                                height={barH}
                                rx={6}
                                fill={colors.projected}
                                stroke={colors.ink}
                                strokeWidth="2"
                                strokeDasharray="4, 3"
                              />
                            )
                          ) : (
                            <Rect
                              x={colX}
                              y={188}
                              width={18}
                              height={2}
                              rx={1}
                              fill={colors.shadow}
                            />
                          )}

                          {/* Amount on top of bar */}
                          {hasPayout && (
                            <SvgText
                              x={colCenter}
                              y={barY - 6}
                              textAnchor="middle"
                              fill={colors.ink}
                              fontFamily={fonts.mono}
                              fontSize={10}
                              fontWeight="700"
                            >
                              {displayAmount}
                            </SvgText>
                          )}

                          {/* Year Boundary Marker for Rolling 12M (shown cleanly above the baseline/bars without touching month labels) */}
                          {item.yearBoundaryLabel && (
                            <G>
                              <Line
                                x1={colX - 4.5}
                                x2={colX - 4.5}
                                y1={6}
                                y2={190}
                                stroke={colors.shadow}
                                strokeWidth="1.2"
                                strokeDasharray="3, 3"
                              />
                              <Rect
                                x={colX - 2}
                                y={4}
                                width={24}
                                height={15}
                                rx={7.5}
                                fill={colors.track}
                                stroke={colors.ink}
                                strokeWidth="1.2"
                              />
                              <SvgText
                                x={colX + 10}
                                y={14.5}
                                textAnchor="middle"
                                fill={colors.ink}
                                fontFamily={fonts.mono}
                                fontSize={8.5}
                                fontWeight="700"
                              >
                                {item.yearBoundaryLabel}
                              </SvgText>
                            </G>
                          )}

                          {/* Month Name below baseline */}
                          <SvgText
                            x={colCenter}
                            y={212}
                            textAnchor="middle"
                            fill={colors.ink}
                            fontFamily={isCurrent || isSelected ? fonts.thaiBold : fonts.thai}
                            fontSize={10.5}
                            fontWeight={isCurrent || isSelected ? '700' : '500'}
                          >
                            {item.monthName}
                          </SvgText>

                          {/* ▲ Now Capsule Badge */}
                          {isCurrent && (
                            <>
                              <Rect
                                x={colX - 13}
                                y={220}
                                width={44}
                                height={18}
                                rx={9}
                                fill={colors.ink}
                              />
                              <SvgText
                                x={colCenter}
                                y={233}
                                textAnchor="middle"
                                fill={colors.accent}
                                fontFamily={fonts.mono}
                                fontSize={10}
                                fontWeight="700"
                              >
                                ▲ Now
                              </SvgText>
                            </>
                          )}
                        </G>
                      );
                    })}
                  </Svg>

                  {/* Transparent Touchable Columns for 100% reliable tap handling */}
                  <View style={StyleSheet.absoluteFill} pointerEvents="box-none">
                    <View style={{ flex: 1, flexDirection: 'row' }}>
                      {monthlyForecasts.map((item) => {
                        const isSelected = selectedMonth === item.monthIndex;
                        return (
                          <TouchableOpacity
                            key={item.monthIndex}
                            style={{ flex: 1, height: '100%' }}
                            activeOpacity={0.6}
                            onPress={() => setSelectedMonth(isSelected ? null : item.monthIndex)}
                            accessibilityLabel={t('dashboard.chartBarAccessibility', { month: item.monthName, amount: formatMoney(item.amount) })}
                          />
                        );
                      })}
                    </View>
                  </View>
                </View>

                {/* Hint below chart */}
                <CalmText
                  variant="monoRegular"
                  size={11}
                  color={colors.muted}
                  style={{ textAlign: 'center', marginTop: 8 }}
                >
                  {t('dashboard.chartHintTap')}
                </CalmText>
              </>
            )}
          </Card>
        </View>

        {/* Minimal Passive Income Goal Card */}
        <Card shadow="md" padding={14} style={{ marginTop: 16, marginBottom: 16 }}>
          <View style={styles.goalHeaderRow}>
            <View style={styles.goalTitleLeft}>
              <View style={styles.goalIconCircle}>
                <Ionicons name="flag" size={16} color={colors.ink} />
              </View>
              <View style={{ flex: 1 }}>
                <CalmText variant="bodyBold" size={14} color={colors.ink}>
                  {currentGoalPreset ? t(currentGoalPreset.labelKey) : t('dashboard.goalCardFallbackTitle')}
                </CalmText>
                <CalmText variant="monoRegular" size={12} color={colors.muted} numberOfLines={1} ellipsizeMode="tail">
                  {t('dashboard.goalProgressSummary', { achieved: formatMoney(monthlyAvgInflow, 0), goal: formatMoney(monthlyGoal, 0) })}
                </CalmText>
              </View>
            </View>
            <TouchableOpacity
              style={styles.goalSettingsBtn}
              onPress={() => setIsGoalModalVisible(true)}
              activeOpacity={0.7}
              accessibilityLabel={t('dashboard.goalSettingsAccessibility')}
            >
              <Ionicons name="settings-outline" size={18} color={colors.ink} />
            </TouchableOpacity>
          </View>

          {/* Progress bar */}
          <View style={styles.goalProgressBarBg}>
            <View
              style={[
                styles.goalProgressBarFill,
                { width: `${Math.min(100, goalProgressPercent)}%` },
              ]}
            />
          </View>

          <View style={styles.goalFooterRow}>
            <CalmText variant="mono" size={12} color={colors.ink}>
              {t('dashboard.goalPercentDone', { percent: goalProgressPercent.toFixed(1) })}
            </CalmText>
            <CalmText
              variant="monoRegular"
              size={12}
              color={colors.muted}
              numberOfLines={1}
              ellipsizeMode="tail"
              style={{ flexShrink: 1, textAlign: 'right' }}
            >
              {goalProgressPercent >= 100
                ? t('dashboard.goalReached')
                : t('dashboard.goalRemaining', { amount: formatMoney(goalRemaining, 0) })}
            </CalmText>
          </View>
        </Card>

        <View style={styles.bottomSpacer} />
      </ScrollView>

      {/* 5. Integrate Step 4: Add Asset FAB & Modal */}
      <AddAssetModal onSuccess={loadData} />

      {/* 6. Edit & Delete Asset Modal */}
      <EditAssetModal
        visible={isEditModalVisible}
        asset={selectedAssetForEdit}
        onClose={() => {
          setIsEditModalVisible(false);
          setSelectedAssetForEdit(null);
        }}
        onSuccess={() => {
          loadData();
        }}
        onNavigateToTransactions={() => {
          onNavigateToAssets?.('TRANSACTIONS', selectedAssetForEdit?.asset_type);
        }}
      />

      {/* 7. Category Breakdown & Segment Pie Chart Modal */}
      <CategoryBreakdownModal
        visible={isCategoryModalVisible}
        categoryType={selectedCategoryForBreakdown?.type ?? null}
        categoryLabel={selectedCategoryForBreakdown?.label ?? ''}
        categoryColor={selectedCategoryForBreakdown?.color ?? '#059669'}
        categoryIcon={selectedCategoryForBreakdown?.icon ?? 'pie-chart'}
        assets={assets}
        dividendSchedules={dividendSchedules}
        onClose={() => {
          setIsCategoryModalVisible(false);
          setSelectedCategoryForBreakdown(null);
        }}
        onEditAsset={(asset) => {
          setSelectedAssetForEdit(asset);
          setIsEditModalVisible(true);
        }}
      />

      {/* 8. Goal Settings Modal */}
      <GoalSettingsModal
        visible={isGoalModalVisible}
        currentGoal={monthlyGoal}
        onClose={() => setIsGoalModalVisible(false)}
        onSave={(newGoal) => setMonthlyGoal(newGoal)}
      />

      {/* 9. Adjust Dividend Payout Modal */}
      <AdjustDividendModal
        visible={isAdjustModalVisible}
        target={selectedScheduleForAdjust}
        onClose={() => {
          setIsAdjustModalVisible(false);
          setSelectedScheduleForAdjust(null);
        }}
        onSuccess={() => {
          loadData(true);
        }}
      />

      {/* 10. Annual YoY Comparison & Historical Breakdown Sheet */}
      <AnnualComparisonSheet
        visible={isAnnualComparisonVisible}
        onClose={() => setIsAnnualComparisonVisible(false)}
        currentYear={currentYear}
        currentYearTotal={currentCalendarYearNetDividend}
        priorYearTotal={priorYearTotalNetDividend}
        priorYearItems={priorYearDetails}
        formatMoney={formatMoney}
      />

      {/* 11. Modal: กรองประเภทกระแสเงินสด */}
      <Modal
        visible={isInflowFilterModalVisible}
        transparent
        animationType="slide"
        onRequestClose={() => setIsInflowFilterModalVisible(false)}
      >
        <SheetFrame
          title={t('dashboard.inflowModalTitle')}
          onClose={() => setIsInflowFilterModalVisible(false)}
        >
          <View style={styles.pickerOptionsList}>
            {[
              {
                label: t('dashboard.inflowAllTitle'),
                sublabel: t('dashboard.inflowAllSub'),
                value: 'ALL',
                icon: 'wallet-outline',
                color: chartColors.stocks,
              },
              {
                label: t('dashboard.inflowDivTitle'),
                sublabel: t('dashboard.inflowDivSub'),
                value: 'DIVIDENDS',
                icon: 'trending-up-outline',
                color: chartColors.stocks,
              },
              {
                label: t('dashboard.inflowIntTitle'),
                sublabel: t('dashboard.inflowIntSub'),
                value: 'INTEREST',
                icon: 'cash-outline',
                color: chartColors.cash,
              },
            ].map((opt) => {
              const isSelected = inflowFilter === opt.value;
              return (
                <TouchableOpacity
                  key={opt.value}
                  style={[styles.pickerOptionItem, isSelected && styles.pickerOptionItemSelected]}
                  onPress={() => {
                    setInflowFilter(opt.value as any);
                    setIsInflowFilterModalVisible(false);
                    setSelectedMonth(null);
                  }}
                  activeOpacity={0.7}
                >
                  <View style={styles.pickerOptionLeft}>
                    <View style={[styles.pickerIconCircle, { backgroundColor: isSelected ? colors.ink : colors.track }]}>
                      <Ionicons name={opt.icon as any} size={16} color={isSelected ? colors.accent : colors.ink} />
                    </View>
                    <View>
                      <CalmText variant="bodyBold" size={13} color={colors.ink}>
                        {opt.label}
                      </CalmText>
                      <CalmText variant="monoRegular" size={11} color={colors.muted}>
                        {opt.sublabel}
                      </CalmText>
                    </View>
                  </View>
                  {isSelected ? (
                    <Ionicons name="checkmark-circle" size={20} color={colors.gainOnLight} />
                  ) : (
                    <View style={styles.pickerUncheckedCircle} />
                  )}
                </TouchableOpacity>
              );
            })}
          </View>
        </SheetFrame>
      </Modal>

      {/* 12. Modal: เลือกปีแสดงผล */}
      <Modal
        visible={isYearPickerModalVisible}
        transparent
        animationType="slide"
        onRequestClose={() => setIsYearPickerModalVisible(false)}
      >
        <SheetFrame
          title={t('dashboard.yearModalTitle')}
          onClose={() => setIsYearPickerModalVisible(false)}
        >
          <ScrollView style={{ maxHeight: 320 }} showsVerticalScrollIndicator={false}>
            <View style={styles.pickerOptionsList}>
              {availableYears.map((yr) => {
                const isSelected = selectedYear === yr;
                const isCurYear = yr === currentYear;
                const badgeText = isCurYear
                  ? t('dashboard.yearThis')
                  : yr === currentYear - 1
                  ? t('dashboard.yearLast')
                  : yr === currentYear + 1
                  ? t('dashboard.yearNext')
                  : null;

                return (
                  <TouchableOpacity
                    key={yr}
                    style={[styles.pickerOptionItem, isSelected && styles.pickerOptionItemSelected]}
                    onPress={() => {
                      setSelectedYear(yr);
                      setIsYearPickerModalVisible(false);
                      setSelectedMonth(null);
                    }}
                    activeOpacity={0.7}
                  >
                    <View style={styles.pickerOptionLeft}>
                      <View
                        style={[
                          styles.pickerIconCircle,
                          { backgroundColor: isSelected ? colors.ink : colors.track },
                        ]}
                      >
                        <Ionicons
                          name="calendar"
                          size={16}
                          color={isSelected ? colors.accent : colors.ink}
                        />
                      </View>
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                        <CalmText
                          variant="mono"
                          size={14}
                          color={colors.ink}
                        >
                          {t('dashboard.yearModalLabel', { year: yr })}
                        </CalmText>
                        {badgeText && (
                          <Pill
                            kind={isCurYear ? 'accent' : 'outline'}
                            size="sm"
                            label={badgeText}
                          />
                        )}
                      </View>
                    </View>
                    {isSelected ? (
                      <Ionicons name="checkmark-circle" size={20} color={colors.gainOnLight} />
                    ) : (
                      <View style={styles.pickerUncheckedCircle} />
                    )}
                  </TouchableOpacity>
                );
              })}

              {/* Option: Rolling 12M */}
              <TouchableOpacity
                style={[
                  styles.pickerOptionItem,
                  selectedYear === 'ROLLING' && styles.pickerOptionItemSelected,
                ]}
                onPress={() => {
                  setSelectedYear('ROLLING');
                  setIsYearPickerModalVisible(false);
                  setSelectedMonth(null);
                }}
                activeOpacity={0.7}
              >
                <View style={styles.pickerOptionLeft}>
                  <View style={[styles.pickerIconCircle, { backgroundColor: selectedYear === 'ROLLING' ? colors.ink : colors.track }]}>
                    <Ionicons name="repeat-outline" size={16} color={selectedYear === 'ROLLING' ? colors.accent : colors.ink} />
                  </View>
                  <View>
                    <CalmText
                      variant="bodyBold"
                      size={13}
                      color={colors.ink}
                    >
                      {t('dashboard.rolling12mOption')}
                    </CalmText>
                    <CalmText variant="monoRegular" size={11} color={colors.muted}>
                      {t('dashboard.rolling12mSub')}
                    </CalmText>
                  </View>
                </View>
                {selectedYear === 'ROLLING' ? (
                  <Ionicons name="checkmark-circle" size={20} color={colors.gainOnLight} />
                ) : (
                  <View style={styles.pickerUncheckedCircle} />
                )}
              </TouchableOpacity>
            </View>
          </ScrollView>
        </SheetFrame>
      </Modal>

      {/* 13. Modal: รายละเอียดปันผลรายเดือน */}
      <Modal
        visible={selectedMonth !== null && !!activeMonthData && activeMonthData.amount > 0}
        transparent
        animationType="slide"
        onRequestClose={() => setSelectedMonth(null)}
      >
        <SheetFrame
          title={
            activeMonthData
              ? `${activeMonthData.monthName} ${activeMonthData.year}`
              : ''
          }
          onClose={() => setSelectedMonth(null)}
        >
          {activeMonthData && (
            <View>
              {activeMonthData.isCurrent && (
                <View style={{ marginTop: 4, marginBottom: 2 }}>
                  <Pill kind="accent" size="sm" label={t('dashboard.monthSheetCurrentPill')} />
                </View>
              )}

              {/* Subheader: Month Total Amount & Received vs Pending */}
              <View style={styles.monthSheetSubheaderRow}>
                <CalmText variant="display" size={36} color={colors.ink}>
                  {formatMoney(activeMonthData.amount)}
                </CalmText>
                <CalmText variant="monoRegular" size={11} color={colors.ink}>
                  {(() => {
                    const received = activeMonthData.details
                      .filter((d) => d.isReceived)
                      .reduce((sum, d) => sum + d.netAmount, 0);
                    const pending = activeMonthData.details
                      .filter((d) => !d.isReceived)
                      .reduce((sum, d) => sum + d.netAmount, 0);
                    if (received > 0 && pending > 0) {
                      return t('dashboard.monthSheetRecAndPend', { received: formatMoney(received), pending: formatMoney(pending) });
                    } else if (received > 0) {
                      return t('dashboard.monthSheetAllRec', { received: formatMoney(received) });
                    } else {
                      return t('dashboard.monthSheetPending', { pending: formatMoney(pending) });
                    }
                  })()}
                </CalmText>
              </View>

              <DashedDivider color={colors.shadow} marginVertical={8} />

              {/* List of items */}
              <ScrollView style={{ maxHeight: 360 }} showsVerticalScrollIndicator={false}>
                {activeMonthData.details.map((d, idx) => (
                  <View key={idx}>
                    {idx > 0 && <DashedDivider color={colors.shadow} marginVertical={4} />}
                    <TouchableOpacity
                      style={styles.monthSheetItemRow}
                      activeOpacity={0.7}
                      onPress={() => {
                        setSelectedScheduleForAdjust({
                          scheduleId: d.scheduleId,
                          assetId: d.assetId,
                          symbol: d.symbol,
                          dpu: d.dpu,
                          shares: d.shares,
                          netAmount: d.netAmount,
                          xdDate: d.xdDate,
                          isInterest: d.isInterest,
                          currency: d.currency,
                          taxRate: d.taxRate,
                          isProjected: d.isProjected,
                          exchangeRate,
                        });
                        setIsAdjustModalVisible(true);
                      }}
                    >
                      <View style={{ flex: 1, paddingRight: 12 }}>
                        <CalmText variant="mono" size={16} color={colors.ink}>
                          {d.symbol}
                        </CalmText>
                        <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6, marginTop: 4 }}>
                          <Pill
                            kind={d.isInterest ? 'outline' : 'accent'}
                            size="sm"
                            label={d.isInterest ? t('dashboard.tagInterest') : t('dashboard.tagDividend')}
                          />
                          {d.isSpecial && (
                            <Pill kind="dashed" size="sm" label={t('dashboard.tagSpecial')} />
                          )}
                          {d.isReceived ? (
                            <Pill kind="ink" size="sm" label={t('dashboard.tagReceived')} />
                          ) : (
                            <Pill kind="outline" size="sm" label={t('dashboard.tagPending')} />
                          )}
                          {d.isInterest && d.daysInfo ? (
                            <Pill kind="outline" size="sm" label={d.isPartialCycle ? `🕒 ${d.daysInfo}` : d.daysInfo} />
                          ) : null}
                        </View>
                        <CalmText variant="monoRegular" size={11} color={colors.muted} style={{ marginTop: 4 }}>
                          {d.isInterest
                            ? t('dashboard.monthSheetDepositDetail', { amount: formatMoney(d.shares, 0), date: d.xdDate })
                            : t('dashboard.monthSheetShareDetail', {
                                shares: isPrivateMode ? '••••' : d.shares.toLocaleString(),
                                dpu: `${d.currency === 'USD' ? '$' : '฿'}${d.dpu.toFixed(4)}`,
                                date: d.xdDate,
                              })}
                        </CalmText>
                      </View>

                      <View style={{ alignItems: 'flex-end', flexDirection: 'row', gap: 8 }}>
                        <View style={{ alignItems: 'flex-end' }}>
                          <CalmText variant="mono" size={15} color={colors.ink}>
                            {formatMoney(d.netAmount)}
                          </CalmText>
                          {d.currency === 'USD' && (
                            <CalmText variant="monoRegular" size={11} color={colors.muted}>
                              {isPrivateMode ? '$••••' : `$${(d.shares * d.dpu * (1 - (d.taxRate || 0))).toFixed(2)}`}
                            </CalmText>
                          )}
                        </View>
                        <Ionicons name="chevron-forward" size={18} color={colors.ink} />
                      </View>
                    </TouchableOpacity>
                  </View>
                ))}
              </ScrollView>

              {/* Hint below list */}
              <CalmText
                variant="monoRegular"
                size={11}
                color={colors.muted}
                style={{ textAlign: 'center', marginTop: 12 }}
              >
                {t('dashboard.monthSheetHint')}
              </CalmText>
            </View>
          )}
        </SheetFrame>
      </Modal>

      {/* 14. Modal: Settings (Language Switcher & Sign Out) */}
      <Modal
        visible={isSettingsModalVisible}
        transparent
        animationType="slide"
        onRequestClose={() => setIsSettingsModalVisible(false)}
      >
        <SheetFrame
          title={t('settings.title')}
          onClose={() => setIsSettingsModalVisible(false)}
        >
          <CalmText variant="monoRegular" size={12} color={colors.muted} style={{ marginBottom: 14 }}>
            {t('settings.subtitle')}
          </CalmText>

          <View style={styles.settingsSectionCard}>
            <View style={{ marginBottom: 10 }}>
              <CalmText variant="bodyBold" size={14} color={colors.ink}>
                {t('settings.languageLabel')}
              </CalmText>
              <CalmText variant="monoRegular" size={11} color={colors.muted} style={{ marginTop: 2 }}>
                {t('settings.languageSub')}
              </CalmText>
            </View>

            <View style={styles.pickerOptionsList}>
              {([
                { code: 'th' as Language, label: t('settings.thaiOption'), flag: '🇹🇭' },
                { code: 'en' as Language, label: t('settings.englishOption'), flag: '🇬🇧' },
              ]).map((langOpt) => {
                const isSelected = language === langOpt.code;
                return (
                  <TouchableOpacity
                    key={langOpt.code}
                    style={[styles.pickerOptionItem, isSelected && styles.pickerOptionItemSelected]}
                    onPress={() => setLanguage(langOpt.code)}
                    activeOpacity={0.7}
                  >
                    <View style={styles.pickerOptionLeft}>
                      <View style={[styles.pickerIconCircle, { backgroundColor: isSelected ? colors.ink : colors.track }]}>
                        <CalmText variant="mono" size={14} color={isSelected ? colors.accent : colors.ink}>
                          {langOpt.flag}
                        </CalmText>
                      </View>
                      <CalmText variant="bodyBold" size={14} color={colors.ink}>
                        {langOpt.label}
                      </CalmText>
                    </View>
                    {isSelected ? (
                      <Ionicons name="checkmark-circle" size={20} color={colors.gainOnLight} />
                    ) : (
                      <View style={styles.pickerUncheckedCircle} />
                    )}
                  </TouchableOpacity>
                );
              })}
            </View>
          </View>

          <DashedDivider color={colors.shadow} marginVertical={14} />

          <View>
            <CalmText variant="monoRegular" size={11} color={colors.muted} style={{ marginBottom: 8 }}>
              {t('settings.accountSection')}
            </CalmText>
            <TouchableOpacity
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 8,
                minHeight: 46,
                borderRadius: 999,
                borderWidth: 2,
                borderColor: colors.lossOnLight,
                backgroundColor: colors.surface,
                paddingHorizontal: 16,
              }}
              onPress={handleSignOut}
              activeOpacity={0.75}
              accessibilityRole="button"
              accessibilityLabel={t('settings.signOutBtn')}
            >
              <Ionicons name="log-out-outline" size={18} color={colors.lossOnLight} />
              <CalmText variant="mono" size={12} color={colors.lossOnLight}>
                {t('settings.signOutBtn')}
              </CalmText>
            </TouchableOpacity>
          </View>
        </SheetFrame>
      </Modal>
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.bg,
  },
  scrollContainer: {
    paddingHorizontal: 16,
    paddingTop: 12,
    paddingBottom: 40,
  },
  topHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 16,
    paddingHorizontal: 4,
  },
  headerTitleCol: {
    flex: 1,
    paddingRight: 12,
  },
  screenTitle: {
    fontSize: 26,
    fontWeight: '800',
    color: '#0F172A',
    letterSpacing: -0.5,
  },
  screenSubtitle: {
    fontSize: 13,
    color: '#64748B',
    marginTop: 2,
    fontWeight: '500',
  },
  headerExitBtn: {
    width: 46,
    height: 46,
    borderRadius: 999,
    backgroundColor: colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 2,
    borderColor: colors.ink,
  },
  headerRightActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  headerActionBtn: {
    padding: 8,
    borderRadius: 12,
    backgroundColor: '#ECFDF5',
  },
  headerActionBtnActive: {
    backgroundColor: '#D1FAE5',
  },
  profitText: {
    color: '#059669',
  },
  lossText: {
    color: '#DC2626',
  },
  sectionHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 12,
    marginBottom: 12,
    marginTop: 22,
    paddingHorizontal: 4,
  },
  sectionHeaderLeft: {
    flex: 1,
    flexShrink: 1,
  },
  sectionTitle: {
    fontSize: 17,
    fontFamily: fonts.thaiBold,
    color: colors.ink,
  },
  sectionSubtitle: {
    fontSize: 12,
    fontFamily: fonts.thai,
    color: colors.muted,
    marginTop: 2,
  },
  badgeXD: {
    backgroundColor: '#F1F5F9',
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 8,
  },
  badgeXDText: {
    fontSize: 11,
    fontWeight: '600',
    color: '#475569',
  },
  categoryCardsContainer: {
    flexDirection: 'column',
    gap: 12,
    marginBottom: 16,
  },
  categoryCard: {
    backgroundColor: colors.surface,
  },
  categoryHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 8,
    marginBottom: 4,
  },
  categoryHeaderLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flexShrink: 1,
  },
  categoryIconCircle: {
    width: 24,
    height: 24,
    borderRadius: 6,
    borderWidth: 1.5,
    borderColor: colors.ink,
    justifyContent: 'center',
    alignItems: 'center',
  },
  categoryHeaderRight: {
    paddingHorizontal: 6,
    paddingVertical: 2,
  },
  categoryAllocationText: {
    fontSize: 11,
    fontFamily: fonts.mono,
    color: colors.ink,
  },
  categoryTitle: {
    fontSize: 13,
    color: colors.ink,
    fontFamily: fonts.thaiBold,
  },
  categoryValueRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'baseline',
    marginTop: 4,
    marginBottom: 8,
    gap: 8,
  },
  categoryValue: {
    fontSize: 26,
    fontFamily: fonts.display,
    color: colors.ink,
  },
  categoryFooter: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 8,
  },
  categoryAssetCount: {
    fontSize: 11,
    color: colors.muted,
    fontFamily: fonts.mono,
  },
  categoryPL: {
    fontSize: 11,
    fontFamily: fonts.mono,
  },
  progressBarBackground: {
    height: 12,
    borderWidth: 2,
    borderColor: colors.ink,
    borderRadius: 999,
    backgroundColor: colors.track,
    overflow: 'hidden',
  },
  progressBarFill: {
    height: '100%',
    borderRadius: 999,
  },
  chartCard: {
    backgroundColor: colors.surface,
  },
  chartHeaderRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 10,
    marginBottom: 12,
  },
  chartHeaderLeft: {
    flex: 1,
  },
  chartHeaderTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  chartCardTitle: {
    fontSize: 13,
    fontFamily: fonts.thaiBold,
    color: colors.ink,
  },
  yearTagPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
  },
  yearTagPillCurrent: {},
  yearTagPillDefault: {},
  yearTagText: {
    fontSize: 10,
    fontFamily: fonts.mono,
  },
  yearTagTextCurrent: {
    color: colors.ink,
  },
  yearTagTextDefault: {
    color: colors.muted,
  },
  chartTotalRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-end',
    marginBottom: 6,
  },
  chartBreakdownRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    marginTop: 8,
    marginBottom: 6,
    flexWrap: 'wrap',
  },
  chartBreakdownItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  squareReceived: {
    width: 14,
    height: 14,
    borderRadius: 4,
    backgroundColor: colors.ink,
  },
  squareProjected: {
    width: 14,
    height: 14,
    borderRadius: 4,
    backgroundColor: colors.projected,
    borderWidth: 2,
    borderColor: colors.ink,
    borderStyle: 'dashed',
  },
  emptyChartBox: {
    paddingVertical: 32,
    alignItems: 'center',
    justifyContent: 'center',
  },
  emptyChartText: {
    fontSize: 15,
    fontWeight: '700',
    color: '#475569',
    marginTop: 10,
  },
  emptyChartSubtext: {
    fontSize: 12,
    color: '#94A3B8',
    marginTop: 4,
    textAlign: 'center',
    paddingHorizontal: 20,
  },
  chartSvgContainer: {
    width: '100%',
    aspectRatio: 326 / 244,
    position: 'relative',
  },
  monthSheetSubheaderRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'baseline',
    marginTop: 6,
    marginBottom: 4,
  },
  monthSheetItemRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 10,
    minHeight: 48,
  },
  assetCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 18,
    padding: 16,
    marginBottom: 12,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    elevation: 1,
    shadowColor: '#000000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.04,
    shadowRadius: 4,
  },
  assetHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
  },
  assetSymbol: {
    fontSize: 18,
    fontWeight: '800',
    color: '#0F172A',
  },
  assetSymbolContainer: {
    flex: 1,
  },
  assetSymbolTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  editBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    backgroundColor: '#ECFDF5',
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: '#A7F3D0',
  },
  editBadgeText: {
    fontSize: 10,
    fontWeight: '700',
    color: '#059669',
  },
  usBadge: {
    backgroundColor: '#EFF6FF',
    borderWidth: 1,
    borderColor: '#BFDBFE',
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
  },
  usBadgeText: {
    fontSize: 10,
    fontWeight: '700',
    color: '#1D4ED8',
  },
  assetTagRow: {
    flexDirection: 'row',
    gap: 6,
    marginTop: 4,
  },
  assetTypeTag: {
    fontSize: 11,
    fontWeight: '700',
    color: '#059669',
    backgroundColor: '#ECFDF5',
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 6,
  },
  assetSharesTag: {
    fontSize: 11,
    fontWeight: '500',
    color: '#64748B',
    backgroundColor: '#F1F5F9',
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 6,
  },
  assetValueCol: {
    alignItems: 'flex-end',
  },
  assetMarketValue: {
    fontSize: 17,
    fontWeight: '800',
    color: '#0F172A',
  },
  assetPL: {
    fontSize: 12,
    fontWeight: '600',
    marginTop: 2,
  },
  assetFooter: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginTop: 12,
    paddingTop: 10,
    borderTopWidth: 1,
    borderTopColor: '#F1F5F9',
  },
  assetFooterText: {
    fontSize: 12,
    color: '#64748B',
  },
  loadingBox: {
    paddingVertical: 30,
    alignItems: 'center',
    justifyContent: 'center',
  },
  loadingText: {
    fontSize: 13,
    color: '#64748B',
    marginTop: 8,
  },
  emptyCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 20,
    padding: 30,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    marginBottom: 20,
  },
  emptyTitle: {
    fontSize: 16,
    fontWeight: '700',
    color: '#334155',
    marginTop: 12,
  },
  emptySubtitle: {
    fontSize: 13,
    color: '#94A3B8',
    marginTop: 4,
    textAlign: 'center',
    paddingHorizontal: 20,
  },
  bottomSpacer: {
    height: 60,
  },
  forecastFilterRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 8,
    marginBottom: 12,
  },
  filterDropdownBtn: {},
  filterDropdownText: {},
  yearSelectorContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  yearArrowBtn: {
    paddingHorizontal: 8,
    paddingVertical: 6,
    borderRadius: 999,
  },
  yearDisplayBtn: {},
  yearDisplayText: {},
  pickerOptionsList: {
    paddingVertical: 4,
    gap: 6,
  },
  pickerOptionItem: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 10,
    paddingHorizontal: 12,
    borderRadius: 14,
  },
  pickerOptionItemSelected: {
    backgroundColor: colors.bg,
    borderWidth: 1.5,
    borderColor: colors.ink,
  },
  pickerOptionLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    flex: 1,
  },
  pickerIconCircle: {
    width: 36,
    height: 36,
    borderRadius: 10,
    borderWidth: 1.5,
    borderColor: colors.ink,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pickerOptionLabel: {
    fontSize: 14,
    fontFamily: fonts.thaiBold,
    color: colors.ink,
  },
  pickerOptionLabelSelected: {
    color: colors.ink,
  },
  pickerOptionSublabel: {
    fontSize: 11,
    color: colors.muted,
    fontFamily: fonts.thai,
    marginTop: 2,
  },
  pickerUncheckedCircle: {
    width: 20,
    height: 20,
    borderRadius: 10,
    borderWidth: 1.5,
    borderColor: colors.shadow,
  },
  yearBadgePill: {
    paddingHorizontal: 6,
    paddingVertical: 1.5,
    borderRadius: 6,
  },
  yearBadgePillCurrent: {
    backgroundColor: '#ECFDF5',
  },
  yearBadgePillDefault: {
    backgroundColor: '#F1F5F9',
  },
  yearBadgeText: {
    fontSize: 10,
    fontWeight: '700',
  },
  yearBadgeTextCurrent: {
    color: '#059669',
  },
  yearBadgeTextDefault: {
    color: '#64748B',
  },
  categoryHeaderRightRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  tapToPieBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    paddingHorizontal: 5,
    paddingVertical: 1.5,
    borderRadius: 4,
  },
  tapToPieText: {
    fontSize: 9,
    fontWeight: '700',
  },
  seeAllBtn: {
    paddingVertical: 4,
    paddingHorizontal: 8,
  },
  seeAllBtnText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#059669',
  },
  categoryInflowRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    flexShrink: 1,
    justifyContent: 'flex-end',
  },
  categoryInflowText: {
    fontSize: 11,
    lineHeight: 15,
    fontWeight: '600',
  },
  goalHeaderRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  goalTitleLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    flex: 1,
  },
  goalIconCircle: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: colors.accent,
    borderWidth: 1.5,
    borderColor: colors.ink,
    alignItems: 'center',
    justifyContent: 'center',
  },
  goalSettingsBtn: {
    padding: 6,
  },
  goalProgressBarBg: {
    height: 12,
    backgroundColor: colors.track,
    borderRadius: 999,
    borderWidth: 2,
    borderColor: colors.ink,
    overflow: 'hidden',
    marginTop: 14,
    marginBottom: 8,
  },
  goalProgressBarFill: {
    height: '100%',
    backgroundColor: colors.accent,
    borderRadius: 999,
  },
  goalFooterRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 8,
  },
  topAssetRightSub: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginTop: 2,
  },
  topAssetYoCBadge: {
    backgroundColor: '#ECFDF5',
    paddingHorizontal: 6,
    paddingVertical: 1,
    borderRadius: 4,
  },
  topAssetYoCText: {
    fontSize: 10,
    fontWeight: '700',
    color: '#059669',
  },
  settingsSectionCard: {
    marginTop: 4,
  },
});

export default Dashboard;
