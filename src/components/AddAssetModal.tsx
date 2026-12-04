import React, { useState } from 'react';
import {
  Modal,
  View,
  Text,
  TextInput,
  TouchableOpacity,
  Pressable,
  StyleSheet,
  ScrollView,
  KeyboardAvoidingView,
  Platform,
  ActivityIndicator,
  Alert,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { supabase } from '../lib/supabase';
import { Asset, AssetType } from '../types/database';
import { scheduleXdReminder } from '../services/notificationService';
import { searchStocks, fetchStockPrice, fetchExchangeRate, fetchDividendAnalysis, StockSuggestion, DividendAnalysis } from '../services/stockService';
import { searchThaiFunds, fetchFundNav, fetchFundDividendAnalysis, FundSuggestion, POPULAR_THAI_FUNDS, fetchFundCategory, detectFundClass, syncFundsCatalogIfNeeded } from '../services/fundService';
import { getSectorsForType, detectSector, setAssetSector, getSectorDefinition } from '../services/sectorService';
import {
  evaluateCashTax,
  calculateAnnualGrossInterest,
  buildCashScheduleRows,
  fetchExistingPortfolioSavingsInterest,
} from '../services/taxService';
import { setAssetCurrency, saveTransactionCurrencyMeta } from '../services/currencyService';
import { ensureAuthenticated } from '../services/authService';
import { CashAssetForm } from './CashAssetForm';
import { CalendarPickerModal } from './CalendarPickerModal';
import { SectorPickerModal } from './SectorPickerModal';
import { getLocalDateString } from '../utils/dateUtils';
import { portfolioEvents } from '../services/eventService';
import { colors, borderWidth, radii, fonts, minHitSize } from '../theme/tokens';
import { DashedDivider } from './ui/DashedDivider';
import { useTranslation, formatDisplayDate, localizeFrequencyLabel } from '../i18n';

interface AddAssetModalProps {
  visible?: boolean;
  onClose?: () => void;
  onSuccess?: () => void;
  showFAB?: boolean;
}

const ASSET_TYPES: { label: string; shortLabel: string; value: AssetType; icon: keyof typeof Ionicons.glyphMap }[] = [
  { label: 'หุ้น (STOCKS)', shortLabel: 'หุ้น', value: 'STOCKS', icon: 'trending-up' },
  { label: 'กองทุน (FUNDS)', shortLabel: 'กองทุน', value: 'FUNDS', icon: 'pie-chart' },
  { label: 'เงินฝาก (CASH)', shortLabel: 'เงินฝาก', value: 'CASH', icon: 'wallet-outline' },
];

export const AddAssetModal: React.FC<AddAssetModalProps> = ({
  visible: controlledVisible,
  onClose: controlledOnClose,
  onSuccess,
  showFAB = true,
}) => {
  const { language, t } = useTranslation();
  const [internalVisible, setInternalVisible] = useState(false);
  const isVisible = controlledVisible !== undefined ? controlledVisible : internalVisible;

  const [assetType, setAssetType] = useState<AssetType>('STOCKS');
  const [symbol, setSymbol] = useState('');
  const [shares, setShares] = useState('');
  const [costPrice, setCostPrice] = useState('');
  const [currentPrice, setCurrentPrice] = useState('');
  const [expectedDpu, setExpectedDpu] = useState('');
  const [xdDate, setXdDate] = useState(() => {
    const nextMonth = new Date();
    nextMonth.setDate(nextMonth.getDate() + 30);
    return getLocalDateString(nextMonth);
  });
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [suggestions, setSuggestions] = useState<(StockSuggestion | FundSuggestion)[]>([]);
  const [showSuggestions, setShowSuggestions] = useState(false);
  const [isFetchingPrice, setIsFetchingPrice] = useState(false);
  const [priceNote, setPriceNote] = useState('');
  const [currency, setCurrency] = useState<'THB' | 'USD'>('THB');
  const [exchangeRate, setExchangeRate] = useState('34.00');
  const [isFetchingRate, setIsFetchingRate] = useState(false);
  const [dividendAnalysis, setDividendAnalysis] = useState<DividendAnalysis | null>(null);
  const [isFetchingDividends, setIsFetchingDividends] = useState(false);
  const [taxRatePercent, setTaxRatePercent] = useState('10');
  const [selectedSector, setSelectedSector] = useState<string>('Technology');
  const [depositAmount, setDepositAmount] = useState<string>('');
  const [interestRate, setInterestRate] = useState<string>('1.5');
  const [interestFrequency, setInterestFrequency] = useState<'MONTHLY' | 'SEMI_ANNUAL' | 'ANNUAL'>('MONTHLY');
  const [isAutoCashTax, setIsAutoCashTax] = useState(true);
  const [existingSavingsInterest, setExistingSavingsInterest] = useState<number>(0);
  const [depositDate, setDepositDate] = useState<string>(() => getLocalDateString());
  const [purchaseDate, setPurchaseDate] = useState<string>(() => getLocalDateString());
  const [isCalendarVisible, setIsCalendarVisible] = useState(false);
  const [calendarTarget, setCalendarTarget] = useState<'purchaseDate' | 'xdDate'>('purchaseDate');
  const [isSectorPickerVisible, setIsSectorPickerVisible] = useState(false);
  const [isReviewVisible, setIsReviewVisible] = useState(false);

  // Existing Asset Detection State
  const [existingHolding, setExistingHolding] = useState<{
    id: string;
    shares: number;
    avgCost: number;
  } | null>(null);

  // Live Check: Check if asset already exists in portfolio
  React.useEffect(() => {
    const trimmed = symbol.trim().toUpperCase();
    if (!trimmed || trimmed.length < 2) {
      setExistingHolding(null);
      return;
    }

    let isMounted = true;
    const checkExisting = async () => {
      try {
        const { data, error } = await supabase
          .from('view_asset_summary')
          .select('id, net_shares, weighted_average_cost')
          .eq('symbol', trimmed)
          .eq('asset_type', assetType)
          .limit(1);

        if (isMounted) {
          if (!error && data && data.length > 0 && Number(data[0].net_shares) > 0) {
            setExistingHolding({
              id: data[0].id,
              shares: Number(data[0].net_shares),
              avgCost: Number(data[0].weighted_average_cost) || 0,
            });
          } else {
            setExistingHolding(null);
          }
        }
      } catch {
        if (isMounted) setExistingHolding(null);
      }
    };

    const timer = setTimeout(checkExisting, 350);
    return () => {
      isMounted = false;
      clearTimeout(timer);
    };
  }, [symbol, assetType]);

  // Load existing portfolio savings interest when in CASH mode for 20k THB tax quota evaluation
  React.useEffect(() => {
    let mounted = true;
    if (isVisible && assetType === 'CASH') {
      fetchExistingPortfolioSavingsInterest(existingHolding?.id).then((total) => {
        if (mounted) setExistingSavingsInterest(total);
      });
    }
    return () => {
      mounted = false;
    };
  }, [isVisible, assetType, existingHolding?.id]);

  // Auto-calculate tax rate for CASH when deposit amount, interest rate or segment changes
  React.useEffect(() => {
    if (assetType === 'CASH' && isAutoCashTax) {
      const dep = parseFloat(depositAmount) || 0;
      const rate = parseFloat(interestRate) || 0;
      const evalResult = evaluateCashTax(dep, rate, selectedSector, existingSavingsInterest);
      setTaxRatePercent(evalResult.suggestedTaxRatePercent.toString());
    }
  }, [assetType, depositAmount, interestRate, selectedSector, isAutoCashTax, existingSavingsInterest]);

  const handleOpen = () => {
    setInternalVisible(true);
  };

  const handleClose = () => {
    resetForm();
    if (controlledOnClose) {
      controlledOnClose();
    } else {
      setInternalVisible(false);
    }
  };

  const resetForm = (preserveAssetType: boolean = false) => {
    setSymbol('');
    setShares('');
    setCostPrice('');
    setCurrentPrice('');
    setExpectedDpu('');
    setExistingHolding(null);
    if (!preserveAssetType) {
      setAssetType('STOCKS');
    }
    setSuggestions([]);
    setShowSuggestions(false);
    setPriceNote('');
    setCurrency('THB');
    setDividendAnalysis(null);
    setIsFetchingDividends(false);
    setIsFetchingPrice(false);
    setTaxRatePercent(assetType === 'STOCKS' ? '10' : '0');
    setSelectedSector(assetType === 'FUNDS' ? 'ThaiEquity' : 'Technology');
    setDepositAmount('');
    setInterestRate('1.5');
    setInterestFrequency('MONTHLY');
    setIsAutoCashTax(true);
    setDepositDate(getLocalDateString());
    setPurchaseDate(getLocalDateString());
    const nextMonth = new Date();
    nextMonth.setDate(nextMonth.getDate() + 30);
    setXdDate(getLocalDateString(nextMonth));
    setIsCalendarVisible(false);
    setIsSectorPickerVisible(false);
    setIsReviewVisible(false);
  };

  const handleAssetTypeSelect = (newType: AssetType) => {
    if (newType === assetType) return;

    setAssetType(newType);

    // Completely clear all previous inputs so types never collide or mix
    setSymbol('');
    setShares('');
    setCostPrice('');
    setCurrentPrice('');
    setExpectedDpu('');
    setPriceNote('');
    setSuggestions([]);
    setShowSuggestions(false);
    setDividendAnalysis(null);
    setIsFetchingDividends(false);
    setIsFetchingPrice(false);

    // Reset default projected XD date
    const nextMonth = new Date();
    nextMonth.setDate(nextMonth.getDate() + 30);
    setXdDate(getLocalDateString(nextMonth));

    if (newType === 'CASH') {
      setCurrency('THB');
      setSelectedSector('DigitalSavings');
      setIsAutoCashTax(true);
      setDepositAmount('');
      setInterestRate('1.5');
      setInterestFrequency('MONTHLY');
      setDepositDate(getLocalDateString());
      const evalResult = evaluateCashTax(0, 1.5, 'DigitalSavings', existingSavingsInterest);
      setTaxRatePercent(evalResult.suggestedTaxRatePercent.toString());
    } else if (newType === 'FUNDS') {
      setCurrency('THB');
      setTaxRatePercent('10');
      setSelectedSector('Equity');
      syncFundsCatalogIfNeeded();
    } else {
      // STOCKS
      setCurrency('THB');
      setTaxRatePercent('10');
      setSelectedSector('Technology');
    }
  };

  // Live Dividend Preview Calculation
  const dividendPreview = React.useMemo(() => {
    const parsedS = parseFloat(shares) || 0;
    const parsedD = parseFloat(expectedDpu) || 0;
    const taxPct = parseFloat(taxRatePercent) || 0;
    const taxFactor = taxPct > 0 ? 1 - taxPct / 100 : 1;
    const currSym = currency === 'USD' ? '$' : '฿';

    if (parsedS <= 0 || parsedD <= 0) {
      return null;
    }

    // 1. Gross & Net per payout cycle
    const grossPerCycle = parsedS * parsedD;
    const netPerCycle = grossPerCycle * taxFactor;

    // 2. Frequency & Full Annual projection
    const freq =
      dividendAnalysis?.frequency ||
      dividendAnalysis?.projectedNextXdDates?.length ||
      1;
    const isCustomDpuOverride =
      !dividendAnalysis?.hasDividends ||
      Math.abs(parsedD - dividendAnalysis.latestDpu) > 0.0001;
    const annualDpu =
      !isCustomDpuOverride && dividendAnalysis?.annualProjectedDpu
        ? dividendAnalysis.annualProjectedDpu
        : parsedD * freq;
    const grossAnnual = parsedS * annualDpu;
    const netAnnual = grossAnnual * taxFactor;

    // 3. Purchase date & remaining cycles this year (Cutoff calculation)
    const effectiveDate =
      purchaseDate && purchaseDate.trim()
        ? purchaseDate.trim()
        : getLocalDateString();
    const purchaseYear = effectiveDate.substring(0, 4);

    let remainingRounds = 0;
    let remainingDates: string[] = [];
    let grossRemaining = 0;

    if (
      !isCustomDpuOverride &&
      dividendAnalysis?.projectedPayouts &&
      dividendAnalysis.projectedPayouts.length > 0
    ) {
      const matchingPayouts = dividendAnalysis.projectedPayouts.filter(
        (p) => p.xdDate > effectiveDate && p.xdDate.startsWith(purchaseYear)
      );
      remainingDates = matchingPayouts.map((p) => p.xdDate);
      remainingRounds = matchingPayouts.length;
      grossRemaining = matchingPayouts.reduce((sum, p) => sum + parsedS * p.dpu, 0);
    } else if (
      dividendAnalysis?.hasDividends &&
      dividendAnalysis.projectedNextXdDates?.length > 0
    ) {
      // Strict XD Cutoff: include only projected XD dates strictly after purchase date (transaction_date < xd_date)
      remainingDates = dividendAnalysis.projectedNextXdDates.filter(
        (d) => d > effectiveDate && d.startsWith(purchaseYear)
      );
      remainingRounds = remainingDates.length;
      grossRemaining = remainingRounds * grossPerCycle;
    } else if (xdDate) {
      // Single schedule
      const isEligible = xdDate > effectiveDate && xdDate.startsWith(purchaseYear);
      remainingRounds = isEligible ? 1 : 0;
      if (isEligible) remainingDates = [xdDate];
      grossRemaining = remainingRounds * grossPerCycle;
    }

    const netRemaining = grossRemaining * taxFactor;

    return {
      grossPerCycle,
      netPerCycle,
      freq,
      grossAnnual,
      netAnnual,
      remainingRounds,
      remainingDates,
      grossRemaining,
      netRemaining,
      currSym,
      taxPct,
      effectiveDate,
    };
  }, [shares, expectedDpu, taxRatePercent, currency, purchaseDate, dividendAnalysis, xdDate]);

  const refreshExchangeRate = async () => {
    setIsFetchingRate(true);
    const rate = await fetchExchangeRate();
    setExchangeRate(rate.toFixed(2));
    setIsFetchingRate(false);
  };

  const handleCurrencyChange = async (newCurr: 'THB' | 'USD') => {
    setCurrency(newCurr);
    if (newCurr === 'USD') {
      setTaxRatePercent('15');
      if (!exchangeRate || exchangeRate === '34.00') {
        await refreshExchangeRate();
      }
    } else if (newCurr === 'THB' && taxRatePercent === '15') {
      setTaxRatePercent('10');
    }
  };

  // Calendar picker actions
  const openCalendar = (target: 'purchaseDate' | 'xdDate') => {
    setCalendarTarget(target);
    setIsCalendarVisible(true);
  };

  const handleSelectCalendarDate = (isoDate: string) => {
    if (calendarTarget === 'purchaseDate') {
      setPurchaseDate(isoDate);
    } else {
      setXdDate(isoDate);
    }
    setIsCalendarVisible(false);
  };


  const handleSymbolChange = async (text: string) => {
    setSymbol(text);
    if (assetType === 'STOCKS' && text.trim().length >= 1) {
      const results = await searchStocks(text);
      setSuggestions(results);
      setShowSuggestions(results.length > 0);
      setSelectedSector(detectSector(text, 'STOCKS'));
    } else if (assetType === 'FUNDS') {
      const results = await searchThaiFunds(text);
      setSuggestions(results);
      setShowSuggestions(results.length > 0);
      setSelectedSector(detectSector(text, 'FUNDS'));
    } else if (assetType === 'CASH') {
      setSelectedSector(detectSector(text, 'CASH'));
    } else {
      setSuggestions([]);
      setShowSuggestions(false);
    }
  };

  const handleSelectSuggestion = async (item: StockSuggestion | FundSuggestion) => {
    setSymbol(item.symbol);
    setShowSuggestions(false);

    // FUNDS FLOW (Thai Mutual Funds via SEC)
    if (assetType === 'FUNDS' || ('amc' in item)) {
      const fundItem = item as FundSuggestion;
      const initialSector = fundItem.category || detectSector(fundItem.symbol, 'FUNDS');
      setSelectedSector(initialSector);
      setCurrency('THB');
      setTaxRatePercent('10');
      setIsFetchingPrice(true);
      setIsFetchingDividends(true);
      setDividendAnalysis(null);
      setPriceNote(t('addAsset.fetchingFundNav', { symbol: fundItem.symbol }));

      const [navResult, divAnalysis, secCategory] = await Promise.all([
        fetchFundNav(fundItem.projId, fundItem.symbol),
        fetchFundDividendAnalysis(fundItem.projId, fundItem.symbol),
        !fundItem.category ? fetchFundCategory(fundItem.symbol) : Promise.resolve(null),
      ]);

      const finalSector = secCategory || initialSector;
      setSelectedSector(finalSector);
      const catDef = getSectorDefinition(finalSector, 'FUNDS');
      const catLabel = language === 'en' ? catDef.enLabel : catDef.label;

      setIsFetchingPrice(false);
      setIsFetchingDividends(false);
      setDividendAnalysis(divAnalysis);

      const classMeta = detectFundClass(fundItem.symbol, fundItem.name);
      const classBadge = classMeta.isDividend
        ? t('addAsset.fundClassDivBadge')
        : classMeta.type === 'ACCUMULATION'
        ? t('addAsset.fundClassAccBadge')
        : classMeta.type === 'TAX_SAVING'
        ? t('addAsset.fundClassTaxBadge', { token: classMeta.tokenText })
        : `[${classMeta.label}]`;

      if (navResult && navResult.latestNav) {
        const navStr = navResult.latestNav.toFixed(4);
        setCurrentPrice(navStr);
        if (!costPrice.trim()) {
          setCostPrice(navStr);
        }
        setPriceNote(t('addAsset.fundNoteWithNav', {
          exchange: fundItem.exchange || fundItem.amc,
          classBadge,
          category: catLabel,
          nav: navStr,
          date: navResult.navDate ? ` (${navResult.navDate})` : '',
        }));
      } else {
        setPriceNote(t('addAsset.fundNoteNoNav', {
          exchange: fundItem.exchange || fundItem.amc,
          classBadge,
          category: catLabel,
          name: fundItem.name,
        }));
      }

      if (divAnalysis && divAnalysis.hasDividends) {
        setExpectedDpu(divAnalysis.latestDpu.toString());
        if (divAnalysis.projectedNextXdDates.length > 0) {
          setXdDate(divAnalysis.projectedNextXdDates[0]);
        }
      } else {
        setExpectedDpu('0');
      }
      return;
    }

    // STOCKS FLOW (US & Thai Stocks via Yahoo Finance)
    setSelectedSector(detectSector(item.symbol, 'STOCKS'));
    setIsFetchingPrice(true);
    setIsFetchingDividends(true);
    setDividendAnalysis(null);
    setPriceNote(t('addAsset.fetchingStockNote', { symbol: item.symbol }));

    if (item.market === 'US') {
      setCurrency('USD');
      setTaxRatePercent('15');
      refreshExchangeRate();
    } else {
      setCurrency('THB');
      setTaxRatePercent('10');
    }

    const stockItem = item as StockSuggestion;
    const selectedCurrency: 'THB' | 'USD' = stockItem.currency || (stockItem.market === 'US' ? 'USD' : 'THB');
    const [price, divAnalysis] = await Promise.all([
      fetchStockPrice(stockItem.symbol, stockItem.rawSymbol, selectedCurrency),
      fetchDividendAnalysis(stockItem.symbol, stockItem.rawSymbol, selectedCurrency),
    ]);

    setIsFetchingPrice(false);
    setIsFetchingDividends(false);
    setDividendAnalysis(divAnalysis);

    if (price !== null) {
      const priceStr = price.toString();
      setCurrentPrice(priceStr);
      if (!costPrice.trim()) {
        setCostPrice(priceStr);
      }
      setPriceNote(
        t('addAsset.stockNoteWithPrice', {
          flag: item.market === 'US' ? '🇺🇸' : '🇹🇭',
          exchange: item.exchange,
          curr: item.currency === 'USD' ? '$' : '฿',
          price: price.toFixed(2),
        })
      );
    } else {
      setPriceNote(`${item.market === 'US' ? '🇺🇸 ' + item.exchange : '🇹🇭 ' + item.exchange} • ${item.name}`);
    }

    if (divAnalysis.hasDividends) {
      setExpectedDpu(divAnalysis.latestDpu.toString());
      if (divAnalysis.projectedNextXdDates.length > 0) {
        setXdDate(divAnalysis.projectedNextXdDates[0]);
      }
    } else {
      setExpectedDpu('0');
    }
  };

  const handleOpenReview = () => {
    if (assetType === 'CASH') {
      const trimmedAccount = symbol.trim();
      const parsedDeposit = parseFloat(depositAmount);

      if (!trimmedAccount) {
        Alert.alert(t('common.incompleteData'), t('addAsset.errNoAccount'));
        return;
      }
      if (isNaN(parsedDeposit) || parsedDeposit <= 0) {
        Alert.alert(t('common.invalidData'), t('addAsset.errInvalidDeposit'));
        return;
      }
      setIsReviewVisible(true);
      return;
    }

    const trimmedSymbol = symbol.trim().toUpperCase();
    const parsedShares = parseFloat(shares);
    const parsedCostPrice = parseFloat(costPrice);
    const parsedCurrentPrice = currentPrice.trim() ? parseFloat(currentPrice) : parsedCostPrice;

    if (!trimmedSymbol) {
      Alert.alert(t('common.incompleteData'), t('addAsset.errNoSymbol'));
      return;
    }

    if (isNaN(parsedShares) || parsedShares <= 0) {
      Alert.alert(t('common.invalidData'), t('addAsset.errInvalidShares'));
      return;
    }

    if (isNaN(parsedCostPrice) || parsedCostPrice < 0) {
      Alert.alert(t('common.invalidData'), t('addAsset.errInvalidCost'));
      return;
    }

    if (isNaN(parsedCurrentPrice) || parsedCurrentPrice < 0) {
      Alert.alert(t('common.invalidData'), t('addAsset.errInvalidPrice'));
      return;
    }

    setIsReviewVisible(true);
  };

  const handleSubmit = async () => {
    // 1. CASH / BANK DEPOSIT SUBMIT FLOW
    if (assetType === 'CASH') {
      const trimmedAccount = symbol.trim();
      const parsedDeposit = parseFloat(depositAmount);
      const parsedRate = parseFloat(interestRate);

      if (!trimmedAccount) {
        Alert.alert(t('common.incompleteData'), t('addAsset.errNoAccount'));
        return;
      }
      if (isNaN(parsedDeposit) || parsedDeposit <= 0) {
        Alert.alert(t('common.invalidData'), t('addAsset.errInvalidDeposit'));
        return;
      }

      setIsSubmitting(true);
      try {
        await ensureAuthenticated();
        const taxRate = (parseFloat(taxRatePercent) || 0) / 100;

        // Check if cash account already exists
        const { data: existingCashAssets } = await supabase
          .from('assets')
          .select('*')
          .eq('symbol', trimmedAccount)
          .eq('asset_type', 'CASH')
          .eq('is_archived', false)
          .order('created_at', { ascending: true })
          .limit(1);

        let asset: Asset | null = existingCashAssets && existingCashAssets.length > 0 ? existingCashAssets[0] : null;
        const isExistingCash = !!asset;

        if (asset) {
          await supabase
            .from('assets')
            .update({ tax_rate: Number(taxRate.toFixed(4)) })
            .eq('id', asset.id);
        } else {
          // Insert into assets table
          const { data: newAsset, error: assetError } = await supabase
            .from('assets')
            .insert({
              symbol: trimmedAccount,
              asset_type: 'CASH',
              current_price: 1.0000,
              tax_rate: Number(taxRate.toFixed(4)),
              is_archived: false,
            })
            .select()
            .single();

          if (assetError || !newAsset) throw new Error(assetError?.message || t('addAsset.errSaveCash'));
          asset = newAsset;
        }

        // Insert into transactions table with resilient fallback for exchange_rate
        const todayDate = (depositDate && depositDate.trim()) || getLocalDateString();
        const txPayload: any = {
          asset_id: asset.id,
          type: 'BUY',
          shares: Number(parsedDeposit.toFixed(4)),
          price_per_share: 1.0000,
          transaction_date: todayDate,
          exchange_rate: 1.0000,
        };

        let { error: txError } = await supabase.from('transactions').insert(txPayload);
        if (txError && (txError.message?.includes('exchange_rate') || txError.code === '42703' || txError.message?.includes('schema cache'))) {
          // Fallback retry without exchange_rate column
          delete txPayload.exchange_rate;
          const retry = await supabase.from('transactions').insert(txPayload);
          txError = retry.error;
        }

        if (txError) throw new Error(txError.message || t('addAsset.errSaveCashTx'));


        // Insert interest schedules (clean previous projected schedules first if existing cash asset)
        if (!isNaN(parsedRate) && parsedRate > 0) {
          if (isExistingCash) {
            await supabase
              .from('dividend_schedules')
              .delete()
              .eq('asset_id', asset.id)
              .eq('is_projected', true);
          }

          const schedules = buildCashScheduleRows(asset.id, parsedRate, interestFrequency, todayDate);
          if (schedules.length > 0) {
            await supabase.from('dividend_schedules').insert(schedules);
          }
        }

        // Save sector & currency
        await setAssetSector(asset.id, selectedSector || 'DigitalSavings');
        await setAssetCurrency(asset.id, 'THB');

        const alertMsg = isExistingCash
          ? t('addAsset.successCashExisting', { account: trimmedAccount, amount: parsedDeposit.toLocaleString() })
          : t('addAsset.successCashNew', { account: trimmedAccount, amount: parsedDeposit.toLocaleString() });
        Alert.alert(t('common.success'), alertMsg);
        resetForm();
        handleClose();
        portfolioEvents.emitRefresh();
        onSuccess?.();
      } catch (err: any) {
        setIsReviewVisible(false);
        const isNetworkErr = err?.message?.toLowerCase().includes('network') ||
                             err?.message?.toLowerCase().includes('fetch') ||
                             err?.message?.toLowerCase().includes('connection');
        if (isNetworkErr) {
          Alert.alert(t('common.offlineMode'), t('offline.writeBlocked'));
        } else {
          Alert.alert(t('common.error'), err.message || t('addAsset.errSaveCash'));
        }
      } finally {
        setIsSubmitting(false);
      }
      return;
    }

    // 2. STOCKS & FUNDS SUBMIT FLOW
    const trimmedSymbol = symbol.trim().toUpperCase();
    const parsedShares = parseFloat(shares);
    const parsedCostPrice = parseFloat(costPrice);
    const parsedCurrentPrice = currentPrice.trim() ? parseFloat(currentPrice) : parsedCostPrice;
    const parsedDpu = expectedDpu.trim() ? parseFloat(expectedDpu) : 0;

    if (!trimmedSymbol) {
      Alert.alert(t('common.incompleteData'), t('addAsset.errNoSymbol'));
      return;
    }

    if (isNaN(parsedShares) || parsedShares <= 0) {
      Alert.alert(t('common.invalidData'), t('addAsset.errInvalidShares'));
      return;
    }

    if (isNaN(parsedCostPrice) || parsedCostPrice < 0) {
      Alert.alert(t('common.invalidData'), t('addAsset.errInvalidCost'));
      return;
    }

    if (isNaN(parsedCurrentPrice) || parsedCurrentPrice < 0) {
      Alert.alert(t('common.invalidData'), t('addAsset.errInvalidPrice'));
      return;
    }

    setIsSubmitting(true);

    try {
      await ensureAuthenticated();

      const rate = currency === 'USD' ? (parseFloat(exchangeRate) || 34.0) : 1.0;
      const convertedCostPrice = parsedCostPrice * rate;
      const convertedCurrentPrice = parsedCurrentPrice * rate;
      // DPU is persisted in the asset's native currency (USD for US stocks, THB otherwise) - never pre-converted

      const parsedTaxPercent = parseFloat(taxRatePercent);
      const calculatedTaxRate = isNaN(parsedTaxPercent) || parsedTaxPercent < 0
        ? (currency === 'USD' ? 0.1500 : 0.1000)
        : Number((parsedTaxPercent / 100).toFixed(4));

      // 1. Check if asset already exists in portfolio (non-archived)
      const { data: existingAssets } = await supabase
        .from('assets')
        .select('*')
        .eq('symbol', trimmedSymbol)
        .eq('asset_type', assetType)
        .eq('is_archived', false)
        .order('created_at', { ascending: true })
        .limit(1);

      let asset: Asset | null = existingAssets && existingAssets.length > 0 ? existingAssets[0] : null;
      const isExisting = !!asset;

      if (asset) {
        // Asset already exists: update latest current_price, tax_rate and currency
        const { data: updatedAsset, error: updateErr } = await supabase
          .from('assets')
          .update({
            currency: currency,
            current_price: Number(convertedCurrentPrice.toFixed(4)),
            tax_rate: calculatedTaxRate,
          })
          .eq('id', asset.id)
          .select()
          .single();

        if (!updateErr && updatedAsset) {
          asset = updatedAsset;
        }
      } else {
        // Insert new record to assets table (prices in THB for unified portfolio)
        const { data: newAsset, error: assetError } = await supabase
          .from('assets')
          .insert({
            symbol: trimmedSymbol,
            asset_type: assetType,
            currency: currency,
            current_price: Number(convertedCurrentPrice.toFixed(4)),
            tax_rate: calculatedTaxRate,
            is_archived: false,
          })
          .select()
          .single();

        if (assetError || !newAsset) {
          throw new Error(assetError?.message || t('addAsset.errSaveAsset'));
        }
        asset = newAsset;
      }

      // 2. Insert BUY record to transactions table with resilient fallback for exchange_rate
      const todayDate = getLocalDateString();
      const effectiveTxDate = purchaseDate && purchaseDate.trim() ? purchaseDate.trim() : todayDate;
      const txPayload: any = {
        asset_id: asset.id,
        type: 'BUY',
        shares: Number(parsedShares.toFixed(4)),
        price_per_share: Number(convertedCostPrice.toFixed(4)),
        transaction_date: effectiveTxDate,
        exchange_rate: Number(rate.toFixed(4)),
      };

      let { data: insertedTx, error: txError } = await supabase
        .from('transactions')
        .insert(txPayload)
        .select()
        .single();

      if (txError && (txError.message?.includes('exchange_rate') || txError.code === '42703' || txError.message?.includes('schema cache'))) {
        // Fallback retry without exchange_rate column
        delete txPayload.exchange_rate;
        const retry = await supabase
          .from('transactions')
          .insert(txPayload)
          .select()
          .single();
        insertedTx = retry.data;
        txError = retry.error;
      }

      if (txError) {
        throw new Error(txError.message || t('addAsset.errSaveBuyTx'));
      }


      if (insertedTx && insertedTx.id) {
        await saveTransactionCurrencyMeta(insertedTx.id, {
          originalPrice: parsedCostPrice,
          currency: currency,
          fxRate: parseFloat(exchangeRate) || 34.00,
          assetId: asset.id,
        });
      }

      // 3. Insert or update projected DPU to dividend_schedules if (STOCKS or FUNDS) and DPU > 0
      if ((assetType === 'STOCKS' || assetType === 'FUNDS') && parsedDpu > 0) {
        const targetXdDate = xdDate || effectiveTxDate;

        // Check if schedules already exist for this asset
        const { data: existingScheds } = await supabase
          .from('dividend_schedules')
          .select('id')
          .eq('asset_id', asset.id);

        const hasExisting = existingScheds && existingScheds.length > 0;

        const hasCycleMatchedPayouts = !!(
          dividendAnalysis?.hasDividends &&
          dividendAnalysis.projectedPayouts &&
          dividendAnalysis.projectedPayouts.length > 1 &&
          Math.abs(parsedDpu - dividendAnalysis.latestDpu) <= 0.0001
        );

        if (isExisting && hasExisting) {
          // Asset already has schedules. Do NOT duplicate schedules on DCA accumulation!
          // Preserve uneven seasonal schedules unless user explicitly overrode expectedDpu
          if (!hasCycleMatchedPayouts) {
            await supabase
              .from('dividend_schedules')
              .update({ dpu: Number(parsedDpu.toFixed(6)) })
              .eq('asset_id', asset.id)
              .eq('is_projected', true);
          }
        } else {
          if (hasCycleMatchedPayouts) {
            const schedules = dividendAnalysis!.projectedPayouts!.map((p) => ({
              asset_id: asset.id,
              dpu: Number(p.dpu.toFixed(6)),
              xd_date: p.xdDate,
              is_projected: true,
            }));

            const { error: divError } = await supabase.from('dividend_schedules').insert(schedules);
            if (divError) {
              console.warn('Dividend schedule multi-insert notice:', divError.message);
            } else {
              await scheduleXdReminder(trimmedSymbol, schedules[0].xd_date);
            }
          } else if (dividendAnalysis?.hasDividends && dividendAnalysis.projectedNextXdDates.length > 1) {
            // Multi-cycle projected schedule (quarterly / semi-annual)
            const schedules = dividendAnalysis.projectedNextXdDates.map((dateStr) => ({
              asset_id: asset.id,
              dpu: Number(parsedDpu.toFixed(6)),
              xd_date: dateStr,
              is_projected: true,
            }));

            const { error: divError } = await supabase.from('dividend_schedules').insert(schedules);
            if (divError) {
              console.warn('Dividend schedule multi-insert notice:', divError.message);
            } else {
              await scheduleXdReminder(trimmedSymbol, dividendAnalysis.projectedNextXdDates[0]);
            }
          } else {
            // Single schedule
            const { error: divError } = await supabase.from('dividend_schedules').insert({
              asset_id: asset.id,
              dpu: Number(parsedDpu.toFixed(4)),
              xd_date: targetXdDate,
              is_projected: true,
            });

            if (divError) {
              console.warn('Dividend schedule insert notice:', divError.message);
            } else {
              await scheduleXdReminder(trimmedSymbol, targetXdDate);
            }
          }
        }
      }

      // Save sector & currency
      const finalSector = selectedSector && selectedSector !== 'Other'
        ? selectedSector
        : detectSector(trimmedSymbol, assetType);
      await setAssetSector(asset.id, finalSector);
      await setAssetCurrency(asset.id, currency);

      const alertMsg = isExisting
        ? t('addAsset.successDca', { symbol: trimmedSymbol })
        : currency === 'USD'
        ? t('addAsset.successNewUsd', { symbol: trimmedSymbol, usd: parsedCostPrice.toFixed(2), thb: convertedCostPrice.toFixed(2), rate: rate.toFixed(2) })
        : t('addAsset.successNewThb', { symbol: trimmedSymbol });

      Alert.alert(t('common.success'), alertMsg);
      resetForm();
      handleClose();
      portfolioEvents.emitRefresh();
      onSuccess?.();
    } catch (err: any) {
      setIsReviewVisible(false);
      const isNetworkErr = err?.message?.toLowerCase().includes('network') ||
                           err?.message?.toLowerCase().includes('fetch') ||
                           err?.message?.toLowerCase().includes('connection');
      if (isNetworkErr) {
        Alert.alert(t('common.offlineMode'), t('offline.writeBlocked'));
      } else {
        Alert.alert(t('common.error'), err.message || t('addAsset.errSaveGeneric'));
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <>
      {showFAB && (
        <TouchableOpacity
          style={styles.fab}
          onPress={handleOpen}
          activeOpacity={0.85}
          accessibilityLabel={t('addAsset.fabAccessibility')}
        >
          <Ionicons name="add" size={28} color={colors.accent} />
        </TouchableOpacity>
      )}

      <Modal
        visible={isVisible}
        animationType="slide"
        transparent={true}
        onRequestClose={handleClose}
      >
        <KeyboardAvoidingView
          behavior={Platform.OS === 'android' ? 'height' : 'padding'}
          style={styles.modalOverlay}
        >
          <Pressable style={styles.backdropPressable} onPress={handleClose} accessibilityLabel={t('common.close')} />
          <View style={styles.sheetContainer}>
            {/* Grab handle */}
            <View style={styles.sheetHandle} />

            {/* Header */}
            <View style={styles.sheetHeader}>
              <View>
                <Text style={styles.sheetTitle}>{t('addAsset.title')}</Text>
                <Text style={styles.sheetSubtitle}>{t('addAsset.subtitle')}</Text>
              </View>
              <TouchableOpacity
                onPress={handleClose}
                style={styles.closeButton}
                activeOpacity={0.7}
                accessibilityRole="button"
                accessibilityLabel={t('common.close')}
              >
                <Ionicons name="close" size={20} color={colors.ink} />
              </TouchableOpacity>
            </View>

            <DashedDivider marginVertical={14} color={colors.shadow} />

            <ScrollView
              contentContainerStyle={styles.scrollContent}
              keyboardShouldPersistTaps="handled"
              showsVerticalScrollIndicator={false}
            >
              {/* Minimal Segmented Asset Type Selector */}
              <View style={styles.typeSegmentContainer}>
                {ASSET_TYPES.map((item) => {
                  const isSelected = assetType === item.value;
                  const shortLabel =
                    item.value === 'STOCKS'
                      ? t('portfolio.catStocksShort')
                      : item.value === 'FUNDS'
                      ? t('portfolio.catFundsShort')
                      : t('portfolio.catCashShort');
                  return (
                    <TouchableOpacity
                      key={item.value}
                      style={[styles.typeSegmentTab, isSelected && styles.typeSegmentTabSelected]}
                      onPress={() => handleAssetTypeSelect(item.value)}
                      activeOpacity={0.7}
                    >
                      <Ionicons
                        name={item.icon}
                        size={20}
                        color={isSelected ? colors.accent : colors.ink}
                      />
                      <Text style={[styles.typeSegmentText, isSelected && styles.typeSegmentTextSelected]}>
                        {shortLabel}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </View>

              {/* IF CASH: SHOW CASH & INTEREST FORM */}
              {existingHolding && assetType === 'CASH' && (
                <View style={styles.existingHoldingBanner}>
                  <View style={styles.existingHoldingHeader}>
                    <Ionicons name="layers" size={15} color="#2563EB" />
                    <Text style={styles.existingHoldingTitle}>
                      {t('addAsset.existingCashTitle', { amount: existingHolding.shares.toLocaleString() })}
                    </Text>
                  </View>
                  <Text style={styles.existingHoldingSubtitle}>
                    {t('addAsset.existingCashSubPrefix')}
                    <Text style={{ fontWeight: '700', color: '#1E40AF' }}>{t('addAsset.existingCashHighlight')}</Text>
                    {t('addAsset.existingCashSubSuffix')}
                  </Text>
                </View>
              )}
              {assetType === 'CASH' ? (
                <CashAssetForm
                  accountName={symbol}
                  onChangeAccountName={handleSymbolChange}
                  selectedSector={selectedSector}
                  onChangeSector={setSelectedSector}
                  depositAmount={depositAmount}
                  onChangeDepositAmount={setDepositAmount}
                  interestRate={interestRate}
                  onChangeInterestRate={setInterestRate}
                  interestFrequency={interestFrequency}
                  onChangeInterestFrequency={setInterestFrequency}
                  taxRatePercent={taxRatePercent}
                  onChangeTaxRatePercent={(rate) => {
                    setTaxRatePercent(rate);
                    setIsAutoCashTax(false);
                  }}
                  isAutoCashTax={isAutoCashTax}
                  onToggleAutoTax={() => {
                    const nextAuto = !isAutoCashTax;
                    setIsAutoCashTax(nextAuto);
                    if (nextAuto) {
                      const dep = parseFloat(depositAmount) || 0;
                      const rate = parseFloat(interestRate) || 0;
                      const evalResult = evaluateCashTax(dep, rate, selectedSector, existingSavingsInterest);
                      setTaxRatePercent(evalResult.suggestedTaxRatePercent.toString());
                    }
                  }}
                  depositDate={depositDate}
                  onChangeDepositDate={setDepositDate}
                  existingPortfolioInterest={existingSavingsInterest}
                />
              ) : (
                /* IF STOCKS OR FUNDS: SHOW STOCKS/FUNDS FORM */
                <View>
                  {/* Symbol with Suggestions */}
                  <View style={styles.symbolInputWrapper}>
                    <Text style={styles.label}>
                      {assetType === 'FUNDS' ? t('addAsset.fundSymbolLabel') : t('addAsset.stockSymbolLabel')}
                    </Text>
                    <View style={styles.symbolSearchContainer}>
                      <Ionicons name="search" size={20} color="#4F6B5C" style={styles.symbolSearchIcon} />
                      <TextInput
                        style={styles.symbolSearchInput}
                        value={symbol}
                        onChangeText={handleSymbolChange}
                        onFocus={() => {
                          if (assetType === 'STOCKS' && symbol.trim().length >= 1) {
                            searchStocks(symbol).then((res) => {
                              setSuggestions(res);
                              setShowSuggestions(res.length > 0);
                            });
                          } else if (assetType === 'FUNDS') {
                            searchThaiFunds(symbol).then((res) => {
                              setSuggestions(res);
                              setShowSuggestions(res.length > 0);
                            });
                          }
                        }}
                        onBlur={() => {
                          const clean = symbol.trim().toUpperCase();
                          if (clean && !isFetchingDividends && (!dividendAnalysis || !dividendAnalysis.hasDividends)) {
                            if (assetType === 'FUNDS') {
                              const matched = POPULAR_THAI_FUNDS.find(
                                (f) => f.symbol.toUpperCase() === clean
                              );
                              handleSelectSuggestion(
                                matched || {
                                  symbol: clean,
                                  rawSymbol: clean,
                                  name: clean,
                                  amc: t('addAsset.defaultThaiFundAmc'),
                                  exchange: 'SEC',
                                  market: 'TH',
                                  currency: 'THB',
                                  category: detectSector(clean, 'FUNDS'),
                                }
                              );
                            }
                          }
                        }}
                        placeholder={
                          assetType === 'FUNDS'
                            ? t('addAsset.fundSymbolPlaceholder')
                            : t('addAsset.stockSymbolPlaceholder')
                        }
                        placeholderTextColor="#4F6B5C"
                        autoCapitalize="characters"
                        autoCorrect={false}
                      />
                      {symbol.length > 0 && (
                        <TouchableOpacity
                          style={styles.symbolClearBtn}
                          onPress={() => resetForm(true)}
                          activeOpacity={0.7}
                          hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
                        >
                          <Ionicons name="close-circle" size={19} color="#4F6B5C" />
                        </TouchableOpacity>
                      )}
                    </View>

                    {/* Suggestions Dropdown */}
                    {showSuggestions && suggestions.length > 0 && (
                      <View style={styles.suggestionsContainer}>
                        <View style={styles.suggestionsHeader}>
                          <Text style={styles.suggestionsHeaderText}>
                            {assetType === 'FUNDS' ? t('addAsset.suggestFundsHeader') : t('addAsset.suggestStocksHeader')}
                          </Text>
                          <TouchableOpacity onPress={() => setShowSuggestions(false)}>
                            <Ionicons name="close-circle" size={16} color="#94A3B8" />
                          </TouchableOpacity>
                        </View>
                        {suggestions.map((item) => {
                          const isFund = assetType === 'FUNDS' || 'amc' in item;
                          const fundClass = isFund ? detectFundClass(item.symbol, item.name) : null;

                          return (
                            <TouchableOpacity
                              key={item.rawSymbol}
                              style={styles.suggestionItem}
                              onPress={() => handleSelectSuggestion(item)}
                              activeOpacity={0.7}
                            >
                              <View style={styles.suggestionLeft}>
                                <View style={styles.suggestionTitleRow}>
                                  <Text style={styles.suggestionSymbol}>{item.symbol}</Text>
                                  {fundClass && (
                                    <View
                                      style={[
                                        styles.fundClassToken,
                                        {
                                          backgroundColor: fundClass.tokenBg,
                                          borderColor: fundClass.tokenBorder,
                                        },
                                        fundClass.isDividend && styles.fundClassTokenDividend,
                                      ]}
                                    >
                                      <Text
                                        style={[
                                          styles.fundClassTokenText,
                                          { color: fundClass.tokenColor },
                                        ]}
                                      >
                                        {fundClass.tokenText}
                                      </Text>
                                    </View>
                                  )}
                                  {!isFund && <Text style={styles.suggestionExchange}>• {item.exchange}</Text>}
                                  {'category' in item && item.category ? (
                                    <View
                                      style={[
                                        styles.fundCatBadge,
                                        {
                                          backgroundColor:
                                            getSectorDefinition(item.category, 'FUNDS').color + '20',
                                        },
                                      ]}
                                    >
                                      <Text
                                        style={[
                                          styles.fundCatBadgeText,
                                          {
                                            color: getSectorDefinition(item.category, 'FUNDS').color,
                                          },
                                        ]}
                                      >
                                        {(language === 'en'
                                          ? getSectorDefinition(item.category, 'FUNDS').enLabel
                                          : getSectorDefinition(item.category, 'FUNDS').label
                                        ).split(' ')[0]}
                                      </Text>
                                    </View>
                                  ) : null}
                                </View>
                                <Text style={styles.suggestionName} numberOfLines={1}>
                                  {item.name}
                                </Text>
                              </View>
                              <View
                                style={[
                                  styles.marketBadge,
                                  item.market === 'US' ? styles.marketBadgeUS : styles.marketBadgeTH,
                                ]}
                              >
                                <Text
                                  style={[
                                    styles.marketBadgeText,
                                    item.market === 'US' ? styles.marketBadgeTextUS : styles.marketBadgeTextTH,
                                  ]}
                                >
                                  {item.market === 'US' ? `🇺🇸 ${item.exchange}` : `🇹🇭 ${item.exchange}`}
                                </Text>
                              </View>
                            </TouchableOpacity>
                          );
                        })}
                      </View>
                    )}
                  </View>

                  {/* Existing Holding / DCA Accumulation Notice */}
                  {existingHolding && (
                    <View style={styles.existingHoldingBanner}>
                      <View style={styles.existingHoldingHeader}>
                        <Ionicons name="layers" size={15} color="#2563EB" />
                        <Text style={styles.existingHoldingTitle}>
                          {t('addAsset.existingAssetTitle', { shares: existingHolding.shares.toLocaleString() })}
                        </Text>
                      </View>
                      <Text style={styles.existingHoldingSubtitle}>
                        {t('addAsset.existingAssetSubPrefix', { avgCost: existingHolding.avgCost.toFixed(2) })}
                        <Text style={{ fontWeight: '700', color: '#1E40AF' }}>{t('addAsset.existingAssetHighlight')}</Text>
                        {t('addAsset.existingAssetSubSuffix')}
                      </Text>
                    </View>
                  )}

                  {/* Segment / Category Selector for Stocks/Funds (Auto by default + Clickable badge) */}
                  <View style={styles.sectorHeaderRow}>
                    <Text style={styles.labelNoMargin}>
                      {assetType === 'FUNDS' ? t('addAsset.fundSegmentLabel') : t('addAsset.stockSegmentLabel')}
                    </Text>
                    {selectedSector ? (
                      <TouchableOpacity
                        style={styles.detectedSectorBadgeBtn}
                        onPress={() => setIsSectorPickerVisible(true)}
                        activeOpacity={0.7}
                        hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
                      >
                        <Text
                          style={styles.detectedSectorBadgeText}
                          numberOfLines={1}
                        >
                          {language === 'en'
                            ? getSectorDefinition(selectedSector, assetType).enLabel
                            : getSectorDefinition(selectedSector, assetType).label}
                        </Text>
                        <Ionicons
                          name="chevron-down"
                          size={16}
                          color={colors.ink}
                        />
                      </TouchableOpacity>
                    ) : null}
                  </View>

                  {/* Currency Selector (THB vs USD) */}
                  {assetType === 'STOCKS' && (
                    <>
                      <Text style={styles.label}>{t('addAsset.currencyLabel')}</Text>
                      <View style={styles.currencyToggleContainer}>
                        <TouchableOpacity
                          style={[styles.currencyBtn, currency === 'THB' && styles.currencyBtnActive]}
                          onPress={() => handleCurrencyChange('THB')}
                          activeOpacity={0.7}
                        >
                          <Text
                            style={[styles.currencyBtnText, currency === 'THB' && styles.currencyBtnTextActive]}
                            numberOfLines={1}
                            adjustsFontSizeToFit
                          >
                            {t('common.thbThaiLabel')}
                          </Text>
                        </TouchableOpacity>
                        <TouchableOpacity
                          style={[styles.currencyBtn, currency === 'USD' && styles.currencyBtnActive]}
                          onPress={() => handleCurrencyChange('USD')}
                          activeOpacity={0.7}
                        >
                          <Text
                            style={[styles.currencyBtnText, currency === 'USD' && styles.currencyBtnTextActive]}
                            numberOfLines={1}
                            adjustsFontSizeToFit
                          >
                            {t('common.usdThaiLabel')}
                          </Text>
                        </TouchableOpacity>
                      </View>

                      {/* USD Exchange Rate & Live Conversion Box */}
                      {currency === 'USD' && (
                        <View style={styles.usdExchangeBox}>
                          <View style={styles.usdExchangeHeader}>
                            <Ionicons name="swap-horizontal" size={16} color={colors.ink} />
                            <Text style={styles.usdExchangeTitle}>{t('addAsset.fxRateTitle')}</Text>
                            {isFetchingRate && <ActivityIndicator size="small" color={colors.ink} />}
                          </View>
                          <View style={styles.usdExchangeInputRow}>
                            <TextInput
                              style={styles.usdExchangeInput}
                              value={exchangeRate}
                              onChangeText={setExchangeRate}
                              keyboardType="decimal-pad"
                              placeholder="34.00"
                              placeholderTextColor={colors.muted}
                            />
                            <TouchableOpacity
                              style={styles.fetchRateBtn}
                              onPress={refreshExchangeRate}
                              disabled={isFetchingRate}
                              activeOpacity={0.7}
                            >
                              <Ionicons name="refresh" size={14} color={colors.ink} />
                              <Text style={styles.fetchRateBtnText}>{t('addAsset.fetchRateBtn')}</Text>
                            </TouchableOpacity>
                          </View>
                          {costPrice.trim() && !isNaN(parseFloat(costPrice)) ? (
                            <Text style={styles.usdConvertedHint}>
                              {t('addAsset.fxCostHint', { price: (parseFloat(costPrice) * (parseFloat(exchangeRate) || 34)).toFixed(2) })}
                              {shares.trim() && !isNaN(parseFloat(shares))
                                ? t('addAsset.fxTotalHint', { total: (parseFloat(shares) * parseFloat(costPrice) * (parseFloat(exchangeRate) || 34)).toLocaleString('th-TH', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) })
                                : ''}
                            </Text>
                          ) : null}
                        </View>
                      )}
                    </>
                  )}

                  {/* Row 1: Shares & Cost Price */}
                  <View style={styles.row}>
                    <View style={styles.flexHalf}>
                      <Text style={styles.labelCompact}>
                        {assetType === 'FUNDS' ? t('addAsset.unitsLabel') : t('addAsset.sharesLabel')}
                      </Text>
                      <TextInput
                        style={styles.input}
                        value={shares}
                        onChangeText={setShares}
                        placeholder="0.0000"
                        placeholderTextColor="#94A3B8"
                        keyboardType="decimal-pad"
                      />
                    </View>
                    <View style={styles.flexGap} />
                    <View style={styles.flexHalf}>
                      <Text style={styles.labelCompact}>
                        {assetType === 'FUNDS'
                          ? t('addAsset.costNavLabel')
                          : t('addAsset.costPriceLabel', { curr: currency === 'USD' ? '$' : '฿' })}
                      </Text>
                      <TextInput
                        style={styles.input}
                        value={costPrice}
                        onChangeText={setCostPrice}
                        placeholder="0.0000"
                        placeholderTextColor="#94A3B8"
                        keyboardType="decimal-pad"
                      />
                    </View>
                  </View>

                  {/* Row 2: Current Market Price & Purchase Date (with 📅 button) */}
                  <View style={styles.row}>
                    <View style={styles.flexHalf}>
                      <View style={styles.labelRowCompact}>
                        <Text style={styles.labelCompact}>
                          {assetType === 'FUNDS'
                            ? t('addAsset.latestNavLabel')
                            : t('addAsset.marketPriceLabel', { curr: currency === 'USD' ? '$' : '฿' })}
                        </Text>
                        {isFetchingPrice && <ActivityIndicator size="small" color="#059669" />}
                      </View>
                      <TextInput
                        style={styles.input}
                        value={currentPrice}
                        onChangeText={setCurrentPrice}
                        placeholder={assetType === 'FUNDS' ? t('addAsset.costNavPlaceholder') : t('addAsset.costPricePlaceholder')}
                        placeholderTextColor="#94A3B8"
                        keyboardType="decimal-pad"
                      />
                    </View>
                    <View style={styles.flexGap} />
                    <View style={styles.flexHalf}>
                      <View style={styles.labelRowCompact}>
                        <Text style={styles.labelCompact}>{t('addAsset.purchaseDateLabel')}</Text>
                        <Text style={styles.dateHintMini}>{t('addAsset.xdRightHint')}</Text>
                      </View>
                      <View style={styles.datePickerInputContainer}>
                        <TextInput
                          style={styles.datePickerInputField}
                          value={purchaseDate}
                          onChangeText={setPurchaseDate}
                          placeholder="YYYY-MM-DD"
                          placeholderTextColor="#94A3B8"
                        />
                        <TouchableOpacity
                          style={styles.datePickerIconButton}
                          onPress={() => openCalendar('purchaseDate')}
                          activeOpacity={0.7}
                          hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                        >
                          <Ionicons name="calendar-outline" size={18} color={colors.ink} />
                        </TouchableOpacity>
                      </View>
                    </View>
                  </View>

                  {priceNote ? (
                    <View style={styles.priceNoteRow}>
                      <Ionicons name="information-circle-outline" size={13} color="#059669" />
                      <Text style={styles.priceNoteText}>{priceNote}</Text>
                    </View>
                  ) : null}

                  {/* Conditional DPU field - for STOCKS & FUNDS */}
                  {(assetType === 'STOCKS' || assetType === 'FUNDS') && (
                    <View style={styles.dpuSectionCompact}>
                      {/* Row 3: Expected DPU & Expected XD Date (with 📅 button) */}
                      <View style={styles.row}>
                        <View style={styles.flexHalf}>
                          <Text style={styles.labelCompact}>
                            {t('addAsset.dpuPerShareLabel', { curr: currency === 'USD' ? '$' : '฿' })}
                          </Text>
                          <TextInput
                            style={styles.input}
                            value={expectedDpu}
                            onChangeText={setExpectedDpu}
                            placeholder="0.0000"
                            placeholderTextColor="#94A3B8"
                            keyboardType="decimal-pad"
                          />
                        </View>
                        <View style={styles.flexGap} />
                        <View style={styles.flexHalf}>
                          <Text style={styles.labelCompact}>{t('addAsset.xdDateLabel')}</Text>
                          <View style={styles.datePickerInputContainer}>
                            <TextInput
                              style={styles.datePickerInputField}
                              value={xdDate}
                              onChangeText={setXdDate}
                              placeholder="YYYY-MM-DD"
                              placeholderTextColor="#94A3B8"
                            />
                            <TouchableOpacity
                              style={styles.datePickerIconButton}
                              onPress={() => openCalendar('xdDate')}
                              activeOpacity={0.7}
                              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                            >
                              <Ionicons name="calendar-outline" size={18} color={colors.ink} />
                            </TouchableOpacity>
                          </View>
                        </View>
                      </View>

                      {/* Unified Smart Dividend Card */}
                      {dividendPreview ? (
                        <View style={styles.smartDivCard}>
                          <View style={styles.smartDivHeader}>
                            <View style={styles.smartDivHeaderLeft}>
                              <Ionicons name="calculator" size={15} color={colors.ink} />
                              <Text style={styles.smartDivTitle}>{t('addAsset.smartDivTitle')}</Text>
                            </View>
                            <View style={styles.smartDivBadge}>
                              <Text style={styles.smartDivBadgeText}>
                                {dividendAnalysis?.frequencyLabel
                                  ? localizeFrequencyLabel(dividendAnalysis.frequencyLabel, language)
                                  : t('addAsset.freqPerYear', { freq: dividendPreview.freq })}
                              </Text>
                            </View>
                          </View>

                          {/* Top Remaining Banner */}
                          <View style={styles.smartDivBanner}>
                            {dividendPreview.remainingRounds > 0 ? (
                              <>
                                <View style={styles.smartDivBannerRow}>
                                  <Text style={styles.smartDivBannerLabel}>
                                    {t('addAsset.remainingThisYear', { rounds: dividendPreview.remainingRounds })}
                                  </Text>
                                  <Text style={styles.smartDivBannerValue}>
                                    {dividendPreview.currSym}
                                    {dividendPreview.netRemaining.toLocaleString('th-TH', {
                                      minimumFractionDigits: 2,
                                      maximumFractionDigits: 2,
                                    })}
                                  </Text>
                                </View>
                                <Text style={styles.smartDivBannerSub}>
                                  {t('addAsset.beforeTaxSub', {
                                    amount: `${dividendPreview.currSym}${dividendPreview.grossRemaining.toLocaleString('th-TH', {
                                      minimumFractionDigits: 2,
                                      maximumFractionDigits: 2,
                                    })}`,
                                  })}
                                  {dividendPreview.taxPct > 0 ? t('addAsset.taxSubSuffix', { tax: dividendPreview.taxPct }) : ''}
                                </Text>
                              </>
                            ) : (
                              <View style={styles.smartDivPassedBox}>
                                <Ionicons name="time-outline" size={14} color={colors.muted} />
                                <Text style={styles.smartDivPassedText}>
                                  {t('addAsset.boughtAfterXd')}
                                </Text>
                              </View>
                            )}
                          </View>

                          {/* Mini Stats Strip */}
                          <View style={styles.smartDivStatsRow}>
                            <View style={styles.smartDivStatCol}>
                              <Text style={styles.smartDivStatLabel}>{t('addAsset.netPerCycle')}</Text>
                              <Text style={styles.smartDivStatValue}>
                                {dividendPreview.currSym}
                                {dividendPreview.netPerCycle.toLocaleString('th-TH', {
                                  minimumFractionDigits: 2,
                                  maximumFractionDigits: 2,
                                })}
                              </Text>
                            </View>
                            <View style={styles.smartDivDivider} />
                            <View style={styles.smartDivStatCol}>
                              <Text style={styles.smartDivStatLabel}>
                                {t('addAsset.fullYearForecast', { freq: dividendPreview.freq })}
                              </Text>
                              <Text style={styles.smartDivStatValue}>
                                {dividendPreview.currSym}
                                {dividendPreview.netAnnual.toLocaleString('th-TH', {
                                  minimumFractionDigits: 2,
                                  maximumFractionDigits: 2,
                                })}
                              </Text>
                            </View>
                          </View>
                        </View>
                      ) : dividendAnalysis && dividendAnalysis.hasDividends ? (
                        <View style={styles.smartDivCard}>
                          <View style={styles.smartDivHeader}>
                            <View style={styles.smartDivHeaderLeft}>
                              <Ionicons name="analytics-outline" size={15} color={colors.ink} />
                              <Text style={styles.smartDivTitle}>{t('addAsset.autoAnalysisTitle')}</Text>
                            </View>
                            <View style={styles.smartDivBadge}>
                              <Text style={styles.smartDivBadgeText}>{localizeFrequencyLabel(dividendAnalysis.frequencyLabel, language)}</Text>
                            </View>
                          </View>
                          <View style={styles.smartDivStatsRow}>
                            <View style={styles.smartDivStatCol}>
                              <Text style={styles.smartDivStatLabel}>{t('addAsset.latestPerShare')}</Text>
                              <Text style={styles.smartDivStatValue}>
                                {currency === 'USD' ? '$' : '฿'}{dividendAnalysis.latestDpu.toFixed(4)}
                              </Text>
                            </View>
                            <View style={styles.smartDivDivider} />
                            <View style={styles.smartDivStatCol}>
                              <Text style={styles.smartDivStatLabel}>{t('addAsset.annualProjected')}</Text>
                              <Text style={[styles.smartDivStatValue, { color: '#059669' }]}>
                                {currency === 'USD' ? '$' : '฿'}{dividendAnalysis.annualProjectedDpu.toFixed(4)}
                              </Text>
                            </View>
                          </View>
                        </View>
                      ) : null}

                      {/* Compact Withholding Tax Bar */}
                      <View style={styles.taxSectionCompact}>
                        <View style={styles.taxHeaderRowCompact}>
                          <View style={styles.taxHeaderLeftCompact}>
                            <Ionicons name="receipt-outline" size={13} color="#475569" />
                            <Text style={styles.labelCompact}>{t('addAsset.withholdingTaxLabel')}</Text>
                          </View>
                          <View style={styles.taxInputInlineWrapper}>
                            <TextInput
                              style={styles.taxInputInline}
                              value={taxRatePercent}
                              onChangeText={setTaxRatePercent}
                              placeholder="10"
                              placeholderTextColor="#94A3B8"
                              keyboardType="decimal-pad"
                            />
                            <Text style={styles.taxPercentSign}>%</Text>
                          </View>
                        </View>
                        <View style={styles.taxPillRowCompact}>
                          {[
                            { label: t('addAsset.taxPresetThai'), value: '10' },
                            { label: t('addAsset.taxPresetUs'), value: '15' },
                            { label: t('addAsset.taxPresetZero'), value: '0' },
                          ].map((pill) => (
                            <TouchableOpacity
                              key={pill.value}
                              style={[
                                styles.taxPillCompact,
                                taxRatePercent === pill.value && styles.taxPillCompactActive,
                              ]}
                              onPress={() => setTaxRatePercent(pill.value)}
                              activeOpacity={0.7}
                            >
                              <Text
                                style={[
                                  styles.taxPillCompactText,
                                  taxRatePercent === pill.value && styles.taxPillCompactTextActive,
                                ]}
                              >
                                {pill.label}
                              </Text>
                            </TouchableOpacity>
                          ))}
                        </View>
                      </View>
                    </View>
                  )}
                </View>
              )}

          {/* Submit Button */}
          <TouchableOpacity
            style={[styles.submitButton, isSubmitting && styles.submitButtonDisabled]}
            onPress={handleOpenReview}
            disabled={isSubmitting}
            activeOpacity={0.8}
          >
            {isSubmitting ? (
              <ActivityIndicator color={colors.accent} size="small" />
            ) : (
              <>
                <Ionicons name="checkmark-circle-outline" size={22} color={colors.accent} style={styles.submitIcon} />
                <Text style={styles.submitButtonText}>{t('addAsset.saveAssetBtn')}</Text>
              </>
            )}
          </TouchableOpacity>
        </ScrollView>
      </View>

      {/* Calendar Picker Modal Overlay */}
      <CalendarPickerModal
        visible={isCalendarVisible}
        target={calendarTarget}
        currentDate={calendarTarget === 'purchaseDate' ? purchaseDate : xdDate}
        title={calendarTarget === 'purchaseDate' ? t('calendar.titlePurchase') : t('calendar.titleXd')}
        onClose={() => setIsCalendarVisible(false)}
        onSelectDate={handleSelectCalendarDate}
      />

      {/* Sector / Segment Picker Modal */}
      <SectorPickerModal
        visible={isSectorPickerVisible}
        assetType={assetType}
        selectedSector={selectedSector}
        onSelectSector={(secId) => setSelectedSector(secId)}
        onClose={() => setIsSectorPickerVisible(false)}
      />

      {/* 4. Minimal Review & Confirmation Modal */}
      <Modal
        visible={isReviewVisible}
        transparent={true}
        animationType="fade"
        onRequestClose={() => { if (!isSubmitting) setIsReviewVisible(false); }}
      >
        <View style={styles.reviewModalOverlay}>
          <View style={styles.reviewCardContainer}>
            {/* Header */}
            <View style={styles.reviewHeader}>
              <View style={styles.reviewHeaderLeft}>
                <Ionicons name="shield-checkmark" size={20} color="#059669" />
                <Text style={styles.reviewTitle}>{t('addAsset.reviewTitle')}</Text>
              </View>
              <View style={[
                styles.reviewBadge,
                assetType === 'CASH'
                  ? styles.reviewBadgeCash
                  : existingHolding
                  ? styles.reviewBadgeDca
                  : styles.reviewBadgeBuy,
              ]}>
                <Text style={[
                  styles.reviewBadgeText,
                  assetType === 'CASH'
                    ? styles.reviewBadgeTextCash
                    : existingHolding
                    ? styles.reviewBadgeTextDca
                    : styles.reviewBadgeTextBuy,
                ]}>
                  {assetType === 'CASH' ? t('addAsset.reviewBadgeDeposit') : existingHolding ? t('addAsset.reviewBadgeDca') : t('addAsset.reviewBadgeBuy')}
                </Text>
              </View>
            </View>

            {/* Hero Value Highlight Box */}
            <View style={styles.reviewHeroBox}>
              <Text style={styles.reviewHeroLabel}>{t('addAsset.reviewTotalValue')}</Text>
              <Text style={styles.reviewHeroValue}>
                ฿{(
                  assetType === 'CASH'
                    ? (parseFloat(depositAmount) || 0)
                    : (parseFloat(shares) || 0) * (parseFloat(costPrice) || 0) * (currency === 'USD' ? (parseFloat(exchangeRate) || 34.0) : 1.0)
                ).toLocaleString('th-TH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
              </Text>
              {currency === 'USD' && assetType !== 'CASH' && (
                <Text style={styles.reviewHeroSub}>
                  ${((parseFloat(shares) || 0) * (parseFloat(costPrice) || 0)).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} {t('addAsset.reviewRateNote', { rate: (parseFloat(exchangeRate) || 34.0).toFixed(2) })}
                </Text>
              )}
            </View>

            {/* Minimal 4-Row Summary List */}
            <View style={styles.reviewList}>
              <View style={styles.reviewRow}>
                <Text style={styles.reviewRowLabel}>{t('addAsset.reviewAssetLabel')}</Text>
                <Text style={styles.reviewRowValBold}>
                  {assetType === 'CASH' ? symbol.trim() : symbol.trim().toUpperCase()}
                  <Text style={styles.reviewRowValSub}>
                    {' • '}{assetType === 'STOCKS' ? t('sparkline.stockBadge') : assetType === 'FUNDS' ? (
                      detectFundClass(symbol).isDividend ? t('addAsset.reviewFundDiv') : t('addAsset.reviewFundAcc')
                    ) : t('sparkline.cashBadge')}
                  </Text>
                </Text>
              </View>

              <View style={styles.reviewRow}>
                <Text style={styles.reviewRowLabel}>{assetType === 'CASH' ? t('addAsset.reviewDepositAmtLabel') : t('addAsset.reviewSharesLabel')}</Text>
                <Text style={styles.reviewRowValBold}>
                  {assetType === 'CASH'
                    ? `฿${(parseFloat(depositAmount) || 0).toLocaleString()} ${t('common.baht')}`
                    : `${(parseFloat(shares) || 0).toLocaleString()} ${t('common.shares')}`}
                </Text>
              </View>

              {assetType !== 'CASH' && (
                <View style={styles.reviewRow}>
                  <Text style={styles.reviewRowLabel}>{t('addAsset.reviewCostLabel')}</Text>
                  <Text style={styles.reviewRowValBold}>
                    {currency === 'USD'
                      ? `$${(parseFloat(costPrice) || 0).toFixed(2)} (~฿${((parseFloat(costPrice) || 0) * (parseFloat(exchangeRate) || 34.0)).toFixed(2)})`
                      : `฿${(parseFloat(costPrice) || 0).toFixed(2)} / ${t('common.shares')}`}
                  </Text>
                </View>
              )}

              <View style={styles.reviewRow}>
                <Text style={styles.reviewRowLabel}>{t('addAsset.reviewTxDateLabel')}</Text>
                <Text style={styles.reviewRowValBold}>
                  {formatDisplayDate(assetType === 'CASH' ? (depositDate || getLocalDateString()) : (purchaseDate || getLocalDateString()), language)}
                </Text>
              </View>

              {assetType === 'CASH' && (parseFloat(interestRate) || 0) > 0 && (
                <View style={styles.reviewRow}>
                  <Text style={styles.reviewRowLabel}>{t('addAsset.reviewInterestRateLabel')}</Text>
                  <Text style={styles.reviewRowValBold}>
                    {t('addAsset.reviewInterestVal', {
                      rate: (parseFloat(interestRate) || 0).toFixed(2),
                      freq: interestFrequency === 'MONTHLY' ? t('addAsset.reviewFreqMonthly') : interestFrequency === 'SEMI_ANNUAL' ? t('addAsset.reviewFreqSemi') : t('addAsset.reviewFreqAnnual'),
                    })}
                  </Text>
                </View>
              )}

              {assetType !== 'CASH' && (parseFloat(expectedDpu) || 0) > 0 && (
                <View style={styles.reviewRow}>
                  <Text style={styles.reviewRowLabel}>{t('addAsset.reviewProjectedDivLabel')}</Text>
                  <Text style={styles.reviewRowValBold}>
                    {currency === 'USD'
                      ? `$${(parseFloat(expectedDpu) || 0).toFixed(4)} (~฿${((parseFloat(expectedDpu) || 0) * (parseFloat(exchangeRate) || 34.0)).toFixed(2)})`
                      : `฿${(parseFloat(expectedDpu) || 0).toFixed(4)} / ${t('common.shares')}`}
                  </Text>
                </View>
              )}
            </View>

            {/* Actions: Edit (Back) vs Confirm (Save) */}
            <View style={styles.reviewActionsRow}>
              <TouchableOpacity
                style={styles.reviewCancelBtn}
                onPress={() => setIsReviewVisible(false)}
                disabled={isSubmitting}
                activeOpacity={0.7}
              >
                <Text style={styles.reviewCancelText}>{t('addAsset.reviewBackEdit')}</Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={[styles.reviewConfirmBtn, isSubmitting && styles.reviewConfirmBtnDisabled]}
                onPress={handleSubmit}
                disabled={isSubmitting}
                activeOpacity={0.8}
              >
                {isSubmitting ? (
                  <ActivityIndicator color="#FFFFFF" size="small" />
                ) : (
                  <>
                    <Ionicons name="checkmark-circle" size={18} color="#FFFFFF" />
                    <Text style={styles.reviewConfirmText}>{t('addAsset.reviewConfirmSave')}</Text>
                  </>
                )}
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>
    </KeyboardAvoidingView>
      </Modal>
    </>
  );
};

const styles = StyleSheet.create({
  fab: {
    position: 'absolute',
    bottom: 24,
    right: 24,
    width: 60,
    height: 60,
    borderRadius: 30,
    backgroundColor: colors.ink,
    borderWidth: 2,
    borderColor: colors.ink,
    justifyContent: 'center',
    alignItems: 'center',
    elevation: 6,
    shadowColor: colors.shadow,
    shadowOffset: { width: 4, height: 4 },
    shadowOpacity: 1,
    shadowRadius: 0,
    zIndex: 999,
  },
  modalOverlay: {
    flex: 1,
    backgroundColor: colors.scrim,
    justifyContent: 'flex-end',
  },
  backdropPressable: {
    flex: 1,
  },
  sheetContainer: {
    backgroundColor: colors.surface,
    borderTopWidth: borderWidth,
    borderColor: colors.ink,
    borderTopLeftRadius: radii.sheet,
    borderTopRightRadius: radii.sheet,
    maxHeight: '92%',
    paddingHorizontal: 20,
    paddingTop: 14,
    paddingBottom: Platform.OS === 'ios' ? 36 : 24,
  },
  sheetHandle: {
    width: 44,
    height: 5,
    borderRadius: 999,
    backgroundColor: colors.shadow,
    alignSelf: 'center',
    marginBottom: 12,
  },
  sheetHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  sheetTitle: {
    fontSize: 24,
    fontWeight: '700',
    fontFamily: fonts.thaiBold,
    color: colors.ink,
    lineHeight: 28,
  },
  sheetSubtitle: {
    fontSize: 13,
    fontFamily: fonts.thai,
    color: colors.muted,
    marginTop: 2,
  },
  closeButton: {
    width: minHitSize,
    height: minHitSize,
    borderRadius: 999,
    borderWidth,
    borderColor: colors.ink,
    backgroundColor: colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  scrollContent: {
    paddingBottom: 24,
  },
  label: {
    fontSize: 13,
    fontWeight: '600',
    color: '#334155',
    marginBottom: 6,
    marginTop: 10,
  },
  typeSegmentContainer: {
    flexDirection: 'row',
    backgroundColor: colors.surface,
    borderWidth: borderWidth,
    borderColor: colors.ink,
    borderRadius: 999,
    padding: 4,
    marginBottom: 16,
    gap: 4,
  },
  typeSegmentTab: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 44,
    borderRadius: 999,
    gap: 8,
    backgroundColor: 'transparent',
  },
  typeSegmentTabSelected: {
    backgroundColor: colors.ink,
  },
  typeSegmentText: {
    fontSize: 14,
    fontFamily: fonts.thaiBold,
    fontWeight: '700',
    color: colors.ink,
  },
  typeSegmentTextSelected: {
    color: colors.accent,
  },
  input: {
    backgroundColor: colors.surface,
    borderWidth: borderWidth,
    borderColor: colors.ink,
    borderRadius: 16,
    paddingHorizontal: 14,
    height: 48,
    fontSize: 15,
    fontFamily: fonts.mono,
    color: colors.ink,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  flexHalf: {
    flex: 1,
  },
  flexGap: {
    width: 12,
  },
  dpuSection: {
    marginTop: 12,
    padding: 14,
    backgroundColor: colors.surface,
    borderRadius: 16,
    borderWidth: borderWidth,
    borderColor: colors.ink,
  },
  dpuHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 4,
    gap: 6,
  },
  dpuSectionTitle: {
    fontSize: 14,
    fontWeight: '700',
    fontFamily: fonts.thaiBold,
    color: colors.ink,
  },
  submitButton: {
    backgroundColor: colors.ink,
    borderWidth: borderWidth,
    borderColor: colors.ink,
    borderRadius: 999,
    minHeight: 54,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 18,
    marginBottom: 8,
    gap: 10,
    elevation: 4,
    shadowColor: colors.shadow,
    shadowOffset: { width: 4, height: 4 },
    shadowOpacity: 1,
    shadowRadius: 0,
  },
  submitButtonDisabled: {
    opacity: 0.6,
  },
  submitIcon: {
    marginRight: 0,
  },
  submitButtonText: {
    color: colors.accent,
    fontSize: 16,
    fontFamily: fonts.thaiBold,
    fontWeight: '700',
  },
  symbolInputWrapper: {
    position: 'relative',
    zIndex: 50,
  },
  symbolSearchContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.surface,
    borderWidth: borderWidth,
    borderColor: colors.ink,
    borderRadius: 16,
    paddingHorizontal: 14,
    height: 48,
    marginBottom: 12,
  },
  symbolSearchIcon: {
    marginRight: 8,
  },
  symbolSearchInput: {
    flex: 1,
    fontSize: 15,
    fontFamily: fonts.thai,
    color: colors.ink,
    paddingVertical: 0,
    height: '100%',
  },
  symbolClearBtn: {
    padding: 4,
    marginLeft: 6,
  },
  suggestionsContainer: {
    backgroundColor: colors.surface,
    borderRadius: 16,
    borderWidth: borderWidth,
    borderColor: colors.ink,
    marginTop: 6,
    marginBottom: 8,
    paddingVertical: 4,
    elevation: 4,
    shadowColor: colors.shadow,
    shadowOffset: { width: 3, height: 3 },
    shadowOpacity: 1,
    shadowRadius: 0,
    zIndex: 100,
  },
  suggestionsHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderBottomWidth: 1,
    borderBottomColor: '#EAF3EE',
  },
  suggestionsHeaderText: {
    fontSize: 11,
    fontFamily: fonts.thaiBold,
    fontWeight: '700',
    color: colors.muted,
  },
  suggestionItem: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 10,
    paddingHorizontal: 14,
    borderBottomWidth: 1,
    borderBottomColor: '#EAF3EE',
  },
  suggestionLeft: {
    flex: 1,
    marginRight: 8,
  },
  suggestionSymbol: {
    fontSize: 15,
    fontFamily: fonts.mono,
    fontWeight: '700',
    color: colors.ink,
  },
  suggestionName: {
    fontSize: 12,
    color: '#64748B',
    marginTop: 1,
  },
  marketBadge: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
  },
  marketBadgeUS: {
    backgroundColor: '#EFF6FF',
  },
  marketBadgeTH: {
    backgroundColor: '#ECFDF5',
  },
  marketBadgeText: {
    fontSize: 11,
    fontWeight: '700',
  },
  marketBadgeTextUS: {
    color: '#2563EB',
  },
  marketBadgeTextTH: {
    color: '#059669',
  },
  currentPriceHeaderRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  fetchingPriceIndicator: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  fetchingPriceText: {
    fontSize: 11,
    color: '#059669',
  },
  priceNoteRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    marginTop: 4,
  },
  priceNoteText: {
    fontSize: 11,
    color: '#059669',
    fontWeight: '500',
  },
  suggestionTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  fundClassToken: {
    minWidth: 20,
    height: 20,
    borderRadius: 10,
    borderWidth: 1.2,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 4,
    marginLeft: 2,
    marginRight: 1,
  },
  fundClassTokenDividend: {
    shadowColor: '#F59E0B',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.25,
    shadowRadius: 2,
    elevation: 2,
  },
  fundClassTokenText: {
    fontSize: 10.5,
    fontWeight: '900',
    textAlign: 'center',
    includeFontPadding: false,
  },
  fundClassLabelMini: {
    fontSize: 10.5,
    fontWeight: '700',
    marginRight: 2,
  },
  suggestionExchange: {
    fontSize: 12,
    fontWeight: '600',
    color: '#64748B',
  },
  fundCatBadge: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
  },
  fundCatBadgeText: {
    fontSize: 10,
    fontWeight: '700',
  },
  sectorHeaderRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 8,
    marginTop: 6,
    gap: 8,
  },
  detectedSectorBadgeBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    minHeight: 44,
    paddingHorizontal: 14,
    borderRadius: 999,
    borderWidth: borderWidth,
    borderColor: colors.ink,
    backgroundColor: colors.surface,
    shadowColor: colors.shadow,
    shadowOffset: { width: 3, height: 3 },
    shadowOpacity: 1,
    shadowRadius: 0,
    elevation: 3,
    flexShrink: 1,
  },
  detectedSectorBadgeText: {
    fontSize: 13,
    fontFamily: fonts.thaiBold,
    fontWeight: '700',
    color: colors.ink,
    flexShrink: 1,
  },
  currencyToggleContainer: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 6,
    marginBottom: 14,
  },
  currencyBtn: {
    flex: 1,
    minHeight: 48,
    borderRadius: 999,
    backgroundColor: colors.surface,
    borderWidth: borderWidth,
    borderColor: colors.ink,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 8,
    paddingVertical: 6,
  },
  currencyBtnActive: {
    backgroundColor: colors.ink,
  },
  currencyBtnText: {
    fontSize: 13,
    fontFamily: fonts.thaiBold,
    fontWeight: '700',
    color: colors.ink,
  },
  currencyBtnTextActive: {
    color: colors.accent,
  },
  usdExchangeBox: {
    backgroundColor: '#EAF3EE',
    borderRadius: 18,
    padding: 14,
    marginTop: 4,
    marginBottom: 12,
    borderWidth: borderWidth,
    borderColor: colors.ink,
  },
  usdExchangeHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginBottom: 8,
  },
  usdExchangeTitle: {
    fontSize: 13,
    fontFamily: fonts.thaiBold,
    fontWeight: '700',
    color: colors.ink,
    flex: 1,
  },
  usdExchangeInputRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  usdExchangeInput: {
    flex: 1,
    backgroundColor: colors.surface,
    borderRadius: 14,
    borderWidth: borderWidth,
    borderColor: colors.ink,
    paddingHorizontal: 12,
    height: 44,
    fontSize: 15,
    fontFamily: fonts.mono,
    fontWeight: '700',
    color: colors.ink,
  },
  fetchRateBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: colors.surface,
    borderWidth: borderWidth,
    borderColor: colors.ink,
    shadowColor: colors.shadow,
    shadowOffset: { width: 2, height: 2 },
    shadowOpacity: 1,
    shadowRadius: 0,
    elevation: 2,
    paddingHorizontal: 14,
    height: 44,
    borderRadius: 999,
  },
  fetchRateBtnText: {
    fontSize: 12.5,
    fontFamily: fonts.thaiBold,
    fontWeight: '700',
    color: colors.ink,
  },
  usdConvertedHint: {
    fontSize: 12,
    fontFamily: fonts.mono,
    fontWeight: '600',
    color: colors.muted,
    marginTop: 8,
  },
  dpuHeaderLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  divHighlightCard: {
    backgroundColor: '#ECFDF5',
    borderRadius: 14,
    padding: 12,
    marginBottom: 12,
    borderWidth: 1,
    borderColor: '#A7F3D0',
  },
  divHighlightTop: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginBottom: 8,
  },
  divHighlightTitle: {
    fontSize: 12,
    fontWeight: '700',
    color: '#065F46',
    flex: 1,
  },
  divFreqBadge: {
    backgroundColor: '#D1FAE5',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
  },
  divFreqText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#047857',
  },
  divStatsGrid: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#FFFFFF',
    borderRadius: 10,
    paddingVertical: 8,
    paddingHorizontal: 12,
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  divStatBox: {
    flex: 1,
    alignItems: 'center',
  },
  divStatDivider: {
    width: 1,
    height: 24,
    backgroundColor: '#E2E8F0',
  },
  divStatLabel: {
    fontSize: 10,
    color: '#64748B',
    marginBottom: 2,
    fontWeight: '600',
  },
  divStatValue: {
    fontSize: 13,
    fontWeight: '700',
    color: '#0F172A',
  },
  divStatValueHighlight: {
    fontSize: 13,
    fontWeight: '800',
    color: '#059669',
  },
  divScheduleHint: {
    fontSize: 11,
    color: '#047857',
    marginTop: 8,
    lineHeight: 16,
  },
  nonDivCard: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
    backgroundColor: '#F1F5F9',
    borderRadius: 12,
    padding: 12,
    marginBottom: 12,
    borderWidth: 1,
    borderColor: '#CBD5E1',
  },
  nonDivTextCol: {
    flex: 1,
  },
  nonDivTitle: {
    fontSize: 12,
    fontWeight: '700',
    color: '#334155',
    marginBottom: 2,
  },
  nonDivDesc: {
    fontSize: 11,
    color: '#64748B',
    lineHeight: 15,
  },
  taxSection: {
    marginTop: 12,
    marginBottom: 4,
    backgroundColor: '#F8FAFC',
    borderRadius: 12,
    padding: 12,
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  taxHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 8,
  },
  taxHeaderLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  labelNoMargin: {
    fontSize: 13,
    fontWeight: '700',
    color: '#0F172A',
  },
  taxCurrentBadge: {
    backgroundColor: '#E0E7FF',
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 6,
  },
  taxCurrentBadgeText: {
    fontSize: 12,
    fontWeight: '800',
    color: '#3730A3',
  },
  taxPillRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
    marginBottom: 10,
  },
  taxPill: {
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#CBD5E1',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
  },
  taxPillActive: {
    backgroundColor: '#2563EB',
    borderColor: '#2563EB',
  },
  taxPillText: {
    fontSize: 11,
    fontWeight: '600',
    color: '#475569',
  },
  taxPillTextActive: {
    color: '#FFFFFF',
    fontWeight: '700',
  },
  taxHintText: {
    fontSize: 11,
    color: '#64748B',
    marginTop: 4,
    lineHeight: 15,
  },
  sectorChipsContainer: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    marginBottom: 14,
  },
  sectorChipsScroll: {
    marginBottom: 14,
  },
  sectorChip: {
    backgroundColor: '#F1F5F9',
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    marginRight: 6,
  },
  sectorChipText: {
    fontSize: 12,
    fontWeight: '600',
    color: '#475569',
  },
  sectorChipTextActive: {
    color: '#FFFFFF',
    fontWeight: '700',
  },
  frequencyRow: {
    flexDirection: 'row',
    gap: 6,
    marginBottom: 14,
  },
  frequencyBtn: {
    flex: 1,
    paddingVertical: 8,
    paddingHorizontal: 6,
    borderRadius: 8,
    backgroundColor: '#F1F5F9',
    alignItems: 'center',
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  frequencyBtnActive: {
    backgroundColor: '#059669',
    borderColor: '#059669',
  },
  frequencyBtnText: {
    fontSize: 11,
    fontWeight: '600',
    color: '#475569',
    textAlign: 'center',
  },
  frequencyBtnTextActive: {
    color: '#FFFFFF',
    fontWeight: '700',
  },
  cashPreviewCard: {
    backgroundColor: '#ECFDF5',
    borderRadius: 14,
    padding: 14,
    borderWidth: 1,
    borderColor: '#A7F3D0',
    marginTop: 4,
    marginBottom: 14,
    gap: 6,
  },
  cashPreviewHeaderRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 6,
    paddingBottom: 6,
    borderBottomWidth: 1,
    borderBottomColor: '#D1FAE5',
  },
  cashPreviewHeaderTitle: {
    fontSize: 13,
    fontWeight: '700',
    color: '#065F46',
  },
  taxStatusBadge: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
  },
  taxStatusBadgeFree: {
    backgroundColor: '#DCFCE7',
  },
  taxStatusBadgeTaxed: {
    backgroundColor: '#FEF3C7',
  },
  taxStatusBadgeText: {
    fontSize: 10,
    fontWeight: '700',
  },
  taxStatusBadgeFreeText: {
    color: '#15803D',
  },
  taxStatusBadgeTaxedText: {
    color: '#B45309',
  },
  cashPreviewRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  cashPreviewTotalRow: {
    paddingTop: 6,
    marginTop: 2,
    borderTopWidth: 1,
    borderTopColor: '#D1FAE5',
  },
  cashPreviewLabel: {
    fontSize: 12,
    color: '#065F46',
    fontWeight: '500',
  },
  cashPreviewHighlightLabel: {
    fontSize: 13,
    color: '#065F46',
    fontWeight: '700',
  },
  cashPreviewMuted: {
    fontSize: 12,
    color: '#475569',
    fontWeight: '600',
  },
  cashPreviewTax: {
    fontSize: 12,
    color: '#DC2626',
    fontWeight: '600',
  },
  cashPreviewHighlight: {
    fontSize: 17,
    fontWeight: '800',
    color: '#059669',
  },
  cashPreviewSub: {
    fontSize: 13,
    fontWeight: '700',
    color: '#047857',
  },
  cashTaxHeaderRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 6,
  },
  autoTaxToggleBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 6,
    backgroundColor: '#F1F5F9',
    gap: 4,
  },
  autoTaxToggleBtnActive: {
    backgroundColor: '#ECFDF5',
    borderWidth: 1,
    borderColor: '#A7F3D0',
  },
  autoTaxToggleText: {
    fontSize: 11,
    fontWeight: '600',
    color: '#64748B',
  },
  autoTaxToggleTextActive: {
    color: '#059669',
    fontWeight: '700',
  },
  taxAlertBox: {
    flexDirection: 'row',
    padding: 12,
    borderRadius: 10,
    marginBottom: 10,
    borderWidth: 1,
  },
  taxAlertBoxNormal: {
    backgroundColor: '#F0FDF4',
    borderColor: '#BBF7D0',
  },
  taxAlertBoxExceeded: {
    backgroundColor: '#FFFBEB',
    borderColor: '#FDE68A',
  },
  taxAlertTitle: {
    fontSize: 12,
    fontWeight: '700',
    marginBottom: 2,
  },
  taxAlertTitleNormal: {
    color: '#15803D',
  },
  taxAlertTitleExceeded: {
    color: '#B45309',
  },
  taxAlertDetail: {
    fontSize: 11,
    color: '#475569',
    lineHeight: 15,
  },
  taxAlertQuota: {
    fontSize: 11,
    fontWeight: '600',
    color: '#059669',
    marginTop: 4,
  },
  existingHoldingBanner: {
    backgroundColor: '#EFF6FF',
    borderRadius: 10,
    padding: 10,
    marginBottom: 12,
    borderWidth: 1,
    borderColor: '#BFDBFE',
  },
  existingHoldingHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginBottom: 3,
  },
  existingHoldingTitle: {
    fontSize: 12,
    fontWeight: '700',
    color: '#1E40AF',
  },
  existingHoldingSubtitle: {
    fontSize: 11,
    color: '#3B82F6',
    lineHeight: 16,
  },
  labelRowCompact: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 4,
  },
  labelCompact: {
    fontSize: 14,
    fontWeight: '700',
    fontFamily: fonts.thaiBold,
    color: colors.ink,
    marginBottom: 6,
  },
  dateHintMini: {
    fontFamily: fonts.mono,
    fontWeight: '700',
    fontSize: 11,
    color: '#1F7A52',
  },
  datePickerInputContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.surface,
    borderWidth: borderWidth,
    borderColor: colors.ink,
    borderRadius: 16,
    paddingHorizontal: 14,
    height: 48,
  },
  datePickerInputField: {
    flex: 1,
    fontSize: 15,
    fontFamily: fonts.mono,
    color: colors.ink,
    paddingVertical: 0,
    height: '100%',
  },
  datePickerIconButton: {
    padding: 4,
    marginLeft: 6,
  },
  dpuSectionCompact: {
    marginTop: 4,
  },
  smartDivCard: {
    backgroundColor: '#EAF3EE',
    borderRadius: 18,
    borderWidth: borderWidth,
    borderColor: colors.ink,
    padding: 12,
    marginTop: 10,
    marginBottom: 6,
  },
  smartDivHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 8,
  },
  smartDivHeaderLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  smartDivTitle: {
    fontSize: 13,
    fontFamily: fonts.thaiBold,
    fontWeight: '700',
    color: colors.ink,
  },
  smartDivBadge: {
    backgroundColor: colors.surface,
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: colors.ink,
  },
  smartDivBadgeText: {
    fontSize: 11,
    fontFamily: fonts.mono,
    fontWeight: '700',
    color: colors.ink,
  },
  smartDivBanner: {
    backgroundColor: colors.surface,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderWidth: 1,
    borderColor: colors.ink,
    marginBottom: 8,
  },
  smartDivBannerRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  smartDivBannerLabel: {
    fontSize: 12,
    fontFamily: fonts.thai,
    fontWeight: '600',
    color: colors.muted,
  },
  smartDivBannerValue: {
    fontSize: 16,
    fontFamily: fonts.mono,
    fontWeight: '700',
    color: colors.ink,
  },
  smartDivBannerSub: {
    fontSize: 11,
    fontFamily: fonts.mono,
    color: colors.muted,
    marginTop: 2,
  },
  smartDivPassedBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingVertical: 4,
  },
  smartDivPassedText: {
    fontSize: 12,
    fontFamily: fonts.thai,
    color: colors.muted,
  },
  smartDivStatsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 4,
  },
  smartDivStatCol: {
    flex: 1,
  },
  smartDivStatLabel: {
    fontSize: 11,
    fontFamily: fonts.thai,
    color: colors.muted,
    marginBottom: 2,
  },
  smartDivStatValue: {
    fontSize: 14,
    fontFamily: fonts.mono,
    fontWeight: '700',
    color: colors.ink,
  },
  smartDivDivider: {
    width: 1,
    height: 24,
    backgroundColor: colors.shadow,
    marginHorizontal: 8,
  },
  taxSectionCompact: {
    marginTop: 14,
    marginBottom: 6,
    backgroundColor: '#EAF3EE',
    borderRadius: 22,
    padding: 14,
    borderWidth: borderWidth,
    borderColor: colors.ink,
    gap: 12,
  },
  taxHeaderRowCompact: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  taxHeaderLeftCompact: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  taxInputInlineWrapper: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.surface,
    borderRadius: 16,
    borderWidth: borderWidth,
    borderColor: colors.ink,
    paddingHorizontal: 14,
    height: 44,
    gap: 6,
  },
  taxInputInline: {
    fontSize: 15,
    fontFamily: fonts.mono,
    fontWeight: '700',
    color: colors.ink,
    width: 32,
    textAlign: 'center',
    paddingVertical: 0,
  },
  taxPercentSign: {
    fontSize: 14,
    fontFamily: fonts.mono,
    fontWeight: '700',
    color: colors.ink,
  },
  taxPillRowCompact: {
    flexDirection: 'row',
    gap: 8,
  },
  taxPillCompact: {
    flex: 1,
    minHeight: 44,
    backgroundColor: colors.surface,
    borderWidth: borderWidth,
    borderColor: colors.ink,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
  },
  taxPillCompactActive: {
    backgroundColor: colors.ink,
  },
  taxPillCompactText: {
    fontSize: 12.5,
    fontFamily: fonts.thaiBold,
    fontWeight: '700',
    color: colors.ink,
    textAlign: 'center',
  },
  taxPillCompactTextActive: {
    color: colors.accent,
  },
  reviewModalOverlay: {
    flex: 1,
    backgroundColor: colors.scrim,
    justifyContent: 'center',
    alignItems: 'center',
    padding: 20,
  },
  reviewCardContainer: {
    width: '100%',
    maxWidth: 380,
    backgroundColor: colors.surface,
    borderRadius: 24,
    borderWidth: borderWidth,
    borderColor: colors.ink,
    padding: 20,
    shadowColor: colors.shadow,
    shadowOffset: { width: 4, height: 4 },
    shadowOpacity: 1,
    shadowRadius: 0,
    elevation: 8,
  },
  reviewHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 14,
    paddingBottom: 10,
    borderBottomWidth: 1,
    borderBottomColor: '#EAF3EE',
  },
  reviewHeaderLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
  },
  reviewTitle: {
    fontSize: 17,
    fontFamily: fonts.thaiBold,
    fontWeight: '700',
    color: colors.ink,
  },
  reviewBadge: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: colors.ink,
  },
  reviewBadgeBuy: {
    backgroundColor: colors.accent,
  },
  reviewBadgeDca: {
    backgroundColor: '#A9CDB9',
  },
  reviewBadgeCash: {
    backgroundColor: '#EAF3EE',
  },
  reviewBadgeText: {
    fontSize: 10.5,
    fontFamily: fonts.mono,
    fontWeight: '700',
  },
  reviewBadgeTextBuy: {
    color: colors.ink,
  },
  reviewBadgeTextDca: {
    color: colors.ink,
  },
  reviewBadgeTextCash: {
    color: colors.ink,
  },
  reviewHeroBox: {
    backgroundColor: '#EAF3EE',
    borderRadius: 18,
    borderWidth: borderWidth,
    borderColor: colors.ink,
    paddingVertical: 14,
    paddingHorizontal: 16,
    alignItems: 'center',
    marginBottom: 14,
  },
  reviewHeroLabel: {
    fontSize: 12,
    fontFamily: fonts.thai,
    fontWeight: '600',
    color: colors.muted,
    marginBottom: 4,
  },
  reviewHeroValue: {
    fontSize: 22,
    fontFamily: fonts.mono,
    fontWeight: '700',
    color: colors.ink,
  },
  reviewHeroSub: {
    fontSize: 12,
    fontFamily: fonts.mono,
    fontWeight: '600',
    color: colors.muted,
    marginTop: 2,
  },
  reviewList: {
    backgroundColor: colors.surface,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: '#EAF3EE',
    paddingHorizontal: 12,
    paddingVertical: 6,
    marginBottom: 18,
  },
  reviewRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 8,
    borderBottomWidth: 1,
    borderBottomColor: '#EAF3EE',
  },
  reviewRowLabel: {
    fontSize: 13,
    fontFamily: fonts.thai,
    color: colors.muted,
    fontWeight: '500',
  },
  reviewRowValBold: {
    fontSize: 13,
    fontFamily: fonts.mono,
    fontWeight: '700',
    color: colors.ink,
  },
  reviewRowValSub: {
    fontSize: 11,
    fontFamily: fonts.thai,
    fontWeight: '500',
    color: colors.muted,
  },
  reviewActionsRow: {
    flexDirection: 'row',
    gap: 10,
  },
  reviewCancelBtn: {
    flex: 1,
    backgroundColor: colors.surface,
    borderWidth: borderWidth,
    borderColor: colors.ink,
    borderRadius: 999,
    paddingVertical: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  reviewCancelText: {
    fontSize: 14,
    fontFamily: fonts.thaiBold,
    fontWeight: '700',
    color: colors.ink,
  },
  reviewConfirmBtn: {
    flex: 1.3,
    backgroundColor: colors.ink,
    borderWidth: borderWidth,
    borderColor: colors.ink,
    borderRadius: 999,
    paddingVertical: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    shadowColor: colors.shadow,
    shadowOffset: { width: 3, height: 3 },
    shadowOpacity: 1,
    shadowRadius: 0,
    elevation: 3,
  },
  reviewConfirmBtnDisabled: {
    opacity: 0.6,
  },
  reviewConfirmText: {
    fontSize: 14,
    fontFamily: fonts.thaiBold,
    fontWeight: '700',
    color: colors.accent,
  },
});



export default AddAssetModal;
