# Changelog

All notable changes, architectural milestones, and security hardening updates for **My dividend** are documented in this file. Historical development logs were extracted from `BRIEF.md` to keep the main specification focused on current system architecture.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

---

## [Unreleased]

### Added
- **Database Migration (`012_dividend_schedules_dpu_precision.sql`)**: Widened `dividend_schedules.dpu` from `NUMERIC(15, 4)` to `NUMERIC(15, 6)` so 6-decimal monthly deposit interest rates (e.g., `1.5% / 12 = 0.001250`) persist without rounding truncation.
- **Cash Interest & Tax Helpers (`src/services/taxService.ts`)**: Added `getCashAnnualRatePercent`, `buildCashScheduleRows`, `calculateCashScheduleInterest` (piecewise daily-balance accrual across deposits and `SELL` withdrawals), `fetchExistingPortfolioSavingsInterest`, and `savingsGrossInterest` in `PortfolioCashTaxSummary`.
- **Dividend Calculation & Forecasting Helpers**: Added `calculateSplitAdjustedScheduleDpu` (`splitService.ts`), `analyzeFundDividendItems` (`fundService.ts`), `buildCycleMatchedDividendProjection` / `resolveCadenceFromGaps` / `analyzeStockDividendHistory` (`stockService.ts`), `buildMissingRollingSchedulesForAsset` (`priceSyncService.ts`), and `resolveScheduleEligiblePosition` / `calculateAnnualYoYMetrics` / `isDividendScheduleReceived` / `summarizeForecastStatus` (`returnService.ts`).
- **Automated Test Coverage (`scripts/test_dividend_logic.js`)**: Added test cases `2.7`–`2.15` (cash daily accrual, 6-decimal rates, December rolling, 20,000 THB quota isolation), `3.6`–`3.7` (pre-ownership fallback guard, archived Thai payout preservation), `5.6`–`5.15` (multi-year annual funds, split-adjusted DPU parity, uneven interim/final stock cycles, monthly ETFs, strict XD cutoff & multi-schedule `EditAssetModal` sync, multi-year schedule rolling & intermediate quarter filling), and `6.2`–`6.4` (calendar-year YoY metrics, 7-day unconfirmed received/pending parity, Dashboard & Hero independence invariants), achieving `63/63` in the dividend logic suite and `107/107` total across all suites.

### Fixed
- **Dashboard Forecast Consistency, Rolling 12M & Bilingual Layout (`Dashboard.tsx`, `HeroNetWorthCard.tsx`, `UpcomingPaydayRadar.tsx`, `Pill.tsx`, `priceSyncService.ts`, `returnService.ts`)**:
  - Kept `HeroNetWorthCard` title and total cashflow figures strictly independent (`hero.inflowAll`) from the bar chart's `inflowFilter` dropdown.
  - Unified Received vs. Pending classification (`isDividendScheduleReceived` + `summarizeForecastStatus`) across chart header metrics, Rolling 12M, and the Month Detail Sheet (`payoutDate <= today` or `is_projected === false`), eliminating mismatches when users forget to confirm payouts manually.
  - Fixed overlapping `'27` month labels on the Rolling 12M X-axis by showing a crisp year-boundary marker at January (`yearBoundaryLabel`) above the chart, fixed the Month Detail Sheet header to render the true `monthName year`, and captured annual stocks whose XD falls within 365 days even when payday shifts into month `+12`.
  - Upgraded `rollExpiredDividendSchedulesIfNeeded` (`buildMissingRollingSchedulesForAsset`) to roll multi-year stale schedules (`2024 -> 2027`), fill missing intermediate quarters, and run cleanly on Dashboard load even when `LAST_SYNC_DATE_KEY` matches today; also refreshed Dashboard state immediately when `autoLockPastForeignDividendRates` locks FX rates (`lockedCount > 0`).
  - Preserved real `xdDate` on Payday Radar `[ เงินเข้า ]` (`PAY`) cards when opening `AdjustDividendModal`, increased Dashboard `sectionHeader` top clearance (`22px`) below Hero Card's 6px hard shadow, and added flex-wrap spacing (`flex: 1, flexShrink: 1` titles + `flexShrink: 0` `Pill`) so TH and EN headers never collide.
- **Stock Split Historical DPU Parity (`src/services/splitService.ts`)**: Updated `applySplitAdjustment` to divide `dividend_schedules.dpu` via `calculateSplitAdjustedScheduleDpu` (`NUMERIC(15, 6)`) for pre-split (`xd_date < split.date`) and projected (`is_projected === true`) schedules while protecting already post-split confirmed payouts (`xd_date >= split.date && !is_projected`), preventing post-split share multiplication from inflating historical dividends in `returnService.ts` and `Dashboard.tsx`.
- **Mutual Fund & Uneven Stock Dividend Forecasting (`fundService.ts`, `stockService.ts`, `AddAssetModal.tsx`)**:
  - Replaced row-count-based frequency guessing (`items.length >= 4`) in `fetchFundDividendAnalysis` with trailing 3-year median/average month-gap analysis (`analyzeFundDividendItems` / `resolveCadenceFromGaps`), preventing annual funds from being misclassified as quarterly (4x inflation).
  - Distinguished uneven Thai semi-annual payouts (e.g., Apr/Aug 4+8 month gaps) from quarterly cycles, relaxed burst filtering (`< 20` days) so monthly ETFs are preserved, and summed full trailing 12-month regular cycles with Same-Month +12M `projectedPayouts` rolling (`buildCycleMatchedDividendProjection`) instead of multiplying `latestDpu * frequency`.
  - Updated `AddAssetModal.tsx` preview and schedule creation to preserve seasonal uneven `projectedPayouts` DPUs and apply strict `xdDate > effectiveDate` XD cutoff parity (`transaction_date < xd_date`).
- **YoY Comparison, Schedule Editing, Cutoff Guard & Archived Payout Preservation**:
  - Updated `Dashboard.tsx` and `HeroNetWorthCard.tsx` (`calculateAnnualYoYMetrics`) to compare `currentYear` strictly against `currentYear - 1` (removing `|| diffPay < -365` multi-year accumulation into prior-year totals).
  - Updated `EditAssetModal.tsx` to select the nearest upcoming regular `is_projected` schedule instead of `divData[0]`, protect historical confirmed payouts from overwrites, and propagate explicit `expectedDpu` overrides across all regular `is_projected` cycles at 6-decimal precision.
  - Guarded `resolveScheduleEligiblePosition` (`returnService.ts` / `Dashboard.tsx`) so confirmed payout fallback never falls back to current `net_shares` when transaction history exists and shows 0 shares at payout cutoff, and updated `Dashboard.tsx` archived schedule loading to `.lte('xd_date', todayKey)` so unconfirmed past Thai stock/fund payouts remain preserved after 100% exit.
- **Bank Deposit Interest & Payout Schedule Engine**:
  - Updated `Dashboard.tsx` and `returnService.ts` to compute `CASH` projected and realized interest with `calculateCashScheduleInterest`, and excluded `CASH` assets from duplicate `[ XD ]` badges on Upcoming Payday Radar.
  - Updated `AddAssetModal.tsx`, `EditAssetModal.tsx`, and `csvService.ts` to generate 12+ months of forward schedules via `buildCashScheduleRows`, detect frequency via `detectCashFrequency` in `EditAssetModal.tsx`, and fix `parseLocalDateParts` + same-day payout boundaries in `CashAssetForm.tsx`.
  - Updated `priceSyncService.ts` (`rollExpiredDividendSchedulesIfNeeded`) to auto-renew `CASH` schedules across `MONTHLY`, `SEMI_ANNUAL`, and `ANNUAL` cycles without doubling `ANNUAL` payouts or falling back to `asset.current_price`.
- **Portfolio-Wide 20,000 THB Tax Quota & Rate Display**:
  - Passed existing savings interest via `fetchExistingPortfolioSavingsInterest` in `AddAssetModal.tsx` / `EditAssetModal.tsx` / `CashAssetForm.tsx` (`evaluateCashTax`), and fixed empty `CASH` tax fallback to `0` in `EditAssetModal.tsx`.
  - Updated `CategoryBreakdownModal.tsx` (`calculatePortfolioCashTaxSummary` + `getAssetSector` + `getCashAnnualRatePercent`) to exclude `FixedDeposit` from the 20,000 THB savings threshold.
  - Updated `AssetsScreen.tsx`, `AssetSparklineCard.tsx`, and `historyService.ts` to compute and render `cashInterestRatePercent` from `dividend_schedules` instead of `asset.current_price` (`100.00% p.a.` bug).

### Changed
- **Calm Mint Brand Icon & Splash Refresh (2026-12-04)**: Replaced app icons (`icon.png`, `android-icon-foreground.png`, `splash-icon.png`, `play-store-icon-512.png`, `favicon.png`) with the Calm Mint sprout-on-coin design and aligned `adaptiveIcon` and `expo-splash-screen` backgrounds to `#EAF3EE` in `app.json`.
- **Release Config, Privacy Web Page & Documentation Sync**:
  - Updated `app.json` (`versionCode: 10`), refreshed `docs/index.html` with Calm Mint styling and updated `PRIVACY_POLICY.md` / `README.md` (`SEC Open API` + public market data wording, migration `012`, data deletion SLA `7–14` business days, and GitHub Pages links).
  - Updated `BRIEF.md` (`§4.1`, `§4.2`, `§4.2.1`, `§4.2.2`, `§4.3.1`, `§4.7`, `§4.12.2`, `§4.15`, `§4.19`, `§4.21`, `§5.2`, `§6`) and `AGENTS.md` (`§3`, `§5`) to reflect split-adjusted DPU parity (`NUMERIC(15, 6)`), month-gap mutual fund cadence, uneven payout cycles, calendar-year YoY comparison, multi-year schedule rolling, strict XD cutoffs, and `107` total automated tests; streamlined historical release logs into `CHANGELOG.md`.

---

## [2026-11-25] — Expo SDK 58 & Bilingual Support (`th` / `en`)

### Added
- **Zero-Dependency i18n Engine (`src/i18n/`)**: Added type-checked Thai and English dictionaries (`th.ts`, `en.ts`), pure TypeScript translation store (`core.ts` persisted via `@my_dividend_language`), Buddhist Era / Gregorian date formatters (`formatDisplayDate`, `formatCalendarMonthYear`), and `LanguageProvider` / `useTranslation()` (`index.tsx`).
- **In-App Language Switchers**: Added `[ TH | EN ]` switcher on `AuthScreen.tsx` and a Settings sheet (`settings-outline`) on `Dashboard.tsx` for instant cross-screen language switching without restarting.

### Changed
- **Expo SDK 58 Upgrade**: Upgraded to `expo@^58.0.0`, `react@19.3.0`, `react-native@0.88.1`, and aligned Expo dependencies (`expo-notifications`, `expo-splash-screen`, `expo-status-bar`, `react-native-svg`).
- **Config & Layout Polish**: Removed deprecated top-level `splash` and `android.splash` fields from `app.json` (preserving splash configuration via `expo-splash-screen` plugin), updated `Modal.onRequestClose` return types in `AddAssetModal.tsx`, and refined English header typography/tabs in `AssetsScreen.tsx`.

---

## [2026-10-20] — Calm Mint Design System Rollout & Android Release Prep (`versionCode: 9`)

### Added
- **Calm Mint Design System (`src/theme/tokens.ts`, `src/components/ui/`)**: Introduced centralized tokens (`colors`, `radii`, `borderWidth`, hard shadows), Google Fonts stack (`BricolageGrotesque`, `JetBrainsMono`, `NotoSansThai`), and reusable UI Kit primitives (`Card`, `Pill`, `CapsuleButton`, `HardShadow`, `DashedDivider`, `SheetFrame`, `CalmText`).
- **In-App Sign-Up Verification Banner (`AuthScreen.tsx`)**: Added a 2-second Calm Mint status banner with tap-to-dismiss before transitioning to the Sign In tab, paired with concise bilingual email guidance alerts.

### Changed
- **100% Calm Mint Rollout (Phases 1–8)**: Restyled all screens (`Dashboard`, `Portfolio`, `AssetsScreen`, `AuthScreen`) and modals (`AddAssetModal`, `EditAssetModal`, `SellAssetModal`, `EditTransactionModal`, `CalendarPickerModal`, `SectorPickerModal`, `ImportCsvModal`, `AdjustDividendModal`, `AnnualComparisonSheet`, `GoalSettingsModal`, `CategoryBreakdownModal`, `OfflineNoticeToast`).
- **XD Reminder Formatting (`notificationService.ts`)**: Switched XD notification prefix from bell emoji to Calm Mint star symbol (`✦ [Symbol]`).
- **Android Build Optimization (`app.json`)**: Enabled `enableMinifyInReleaseBuilds` and `enableShrinkResourcesInReleaseBuilds` (R8 DEX optimization) with Hermes/React Native ProGuard keep rules and bumped `versionCode` to `9`.
- **Git Hygiene (`.gitignore`)**: Excluded local design bundles and HTML prototypes (`calm-bundle/`, `docs/calm/`, `*.html`) from Git tracking.

### Fixed
- Eliminated splash screen corner artifacts using full-bleed `assets/splash-icon.png` matching the configured splash background.

---

## [2026-10-09] — Security Hardening, Anti-Spam Guards & Test Suites

### Added
- **Multi-Decade DCA Anti-Spam Velocity Guard (`011_anti_spam_velocity_guard.sql`)**: Added PostgreSQL trigger `trg_check_transaction_rate_limit` capping transaction inserts at 500 per 24 hours per user without lifetime caps.
- **CSV Import Bounds (`csvService.ts`)**: Added `MAX_CSV_IMPORT_ROWS = 500` and 30-character symbol truncation.
- **Automated Test Suites (`scripts/`)**: Expanded automated verification across `test_dividend_logic.js`, `test_security_hardening.js`, and `test_performance_scenarios.js` runnable via `npm test`.

### Security
- **PostgREST Wildcard Injection Mitigation**: Replaced `.ilike('symbol', ...)` with exact `.eq('symbol', ...)` in `AddAssetModal.tsx` and `csvService.ts`.
- **Edge Function Rate Limiting (`supabase/functions/stock-proxy/index.ts`)**: Added an in-memory sliding-window rate limiter (100 req/min per client returning HTTP `429` + `Retry-After`) and a 5-minute cooldown on `sync-funds`.
- **Backup Protection (`app.json`)**: Enforced `android.allowBackup: false`.

---

## [2026-10-05 – 2026-10-07] — Dividend Calculation Integrity, SEC Fund Check & SELL Engine

### Added
- **Asset Selling & Cash Withdrawal Engine (`SellAssetModal.tsx`)**: Added `SELL` / `WITHDRAW` support with 25%–100% quick presets, over-sell validation, pro-rata `weighted_average_cost` preservation via `view_asset_summary`, and auto-archiving on 100% exit.
- **Foreign Dividend FX Locking (`008_add_received_fx_rate_to_dividend_schedules.sql`, `priceSyncService.ts`)**: Added `received_fx_rate` persistence on confirmation and automated `autoLockPastForeignDividendRates` on payday.
- **Learned Payday Lag & Special Dividend Isolation**: Added `computeLearnedPayoutLag` (5–45 day asset-specific median lag), `is_special` isolation from regular forward yields and rolling schedules, confirmed payout `payment_date` share fallback (`returnService.ts`), and median-gap `detectCashFrequency` (`taxService.ts`).

### Changed
- **Dual-Layer Thai Mutual Fund NAV (`fundService.ts`, `stock-proxy`)**: Integrated SEC Fund Check API (`web-fct-api.sec.or.th`) with browser-emulation headers, Buddhist Era date parsing, hyphen/class-suffix normalization, direct client fallback, and SEC Open API v2 secondary fallback.
- **Dynamic Currency-First Routing (`currencyService.ts`, `stockService.ts`)**: Removed static ticker override lists (`KNOWN_US_SYMBOLS` / `POPULAR_STOCKS` routing dependency), prioritized DB `currency`, applied `.BK` SET routing, and fixed single-interval (annual) dividend frequency detection over 5-year history.
- **Portfolio Donut Chart Polish (`Portfolio.tsx`)**: Implemented Single Minor Callout Suppression and refined minor segment grouping.

### Security
- **Fail-Closed Proxy Auth Guard (`stock-proxy`)**: Replaced legacy bypasses with strict key + cryptographic Supabase Auth JWT verification (`/auth/v1/user`), returning HTTP `401` on invalid credentials.
- **RLS Hardening (`009_harden_rls_policies.sql`, `010_secure_thai_funds_catalog.sql`)**: Restricted `thai_funds_catalog` to client read-only `SELECT` (server-side service-role sync only) and revoked `anon` access on `portfolio_snapshots`.
- **CSV Formula Sanitization (`csvService.ts`)**: Escaped leading formula characters (`=`, `+`, `-`, `@`, `\t`, `\r`) on export and unescaped cleanly on import.

---

## [2026-09-30 – 2026-10-01] — Authentication, Cloud Persistence, EAS Build & Store Compliance

### Added
- **User Authentication & Profile UX (`AuthScreen.tsx`, `authService.ts`, `userService.ts`)**: Added email/password sign-in/up, password recovery with 60s cooldown, duplicate email recovery guidance, keyboard-safe forms, dynamic time-of-day greetings, and full cache clearance on sign-out.
- **Daily Portfolio Snapshots & Cloud Split Tracking (`007_portfolio_snapshots_and_splits.sql`)**: Added `portfolio_snapshots` for authentic trajectory plotting (`benchmarkService.ts`) and `assets.last_split_date` to prevent duplicate multi-device stock split prompts (`splitService.ts`).
- **Rolling Schedule Auto-Renewal & Event Bus (`priceSyncService.ts`, `eventService.ts`)**: Added Same-Month Next-Year (+1 Year Roll) with trailing 365-day frequency guard (`rollExpiredDividendSchedulesIfNeeded`) and `portfolioEvents` for zero-reload cross-tab syncing.
- **EAS Build & Legal Files (`eas.json`, `LICENSE`, `PRIVACY_POLICY.md`, `THIRD_PARTY_LICENSES.md`, `LICENSE_AUDIT.md`, `README.md`)**: Configured APK/AAB EAS profiles, MIT License, and Google Play Privacy Policy.

### Security
- **Zero Client Secret Exposure**: Removed hardcoded credentials from `src/lib/supabase.ts`, `src/services/proxyClient.ts`, and `eas.json`; moved `SEC_API_KEY` exclusively to Supabase Edge Function Secrets.

---

## [2026-09-17 – 2026-09-28] — Core App Foundation, Forecasting & Market Integrations

### Added
- **Database & Schema (`supabase/migrations/`)**: Created `assets`, `transactions` (with `CHECK (shares >= 0)`), `dividend_schedules`, `view_asset_summary`, `thai_funds_catalog` (`006`), and unified schema migrations (`005`) with `NUMERIC(15, 4)` precision and RLS policies.
- **Core Tracking & Forecasting (`Dashboard.tsx`, `Portfolio.tsx`, `AssetsScreen.tsx`)**: Built 3-tab persistent navigation (`Overview`, `Portfolio`, `Holdings`), 12-month net dividend/interest chart (Calendar Year + Rolling 12M, cross-year `YYYY-MM` isolation, strict `transaction_date < xd_date` cutoff), 30-day Payday Radar with 1-click confirmation, and passive income goal tracker (`GoalSettingsModal.tsx`).
- **Asset & Market Engines**: Implemented US/Thai stock search & quotes (`stockService.ts`), Thai mutual fund catalog, share class badges (`🟡 D` / `⚪ A` / `🟣 SSF/RMF`), and SEC Open API v2 integration (`fundService.ts`), bank deposit pro-rata interest & 20,000 THB tax exemption engine (`CashAssetForm.tsx`, `taxService.ts`), multi-DCA lot consolidation & non-destructive editing (`assetConsolidationService.ts`, `EditAssetModal.tsx`, `EditTransactionModal.tsx`), 7-day sparklines with Once-a-Day EOD caching (`historyService.ts`), and CSV bulk import/export (`csvService.ts`, `ImportCsvModal.tsx`).
- **Benchmark & Offline Resiliency**: Added `SET`, `S&P 500`, and `NASDAQ` benchmark comparison (`benchmarkService.ts` excluding `CASH`), Offline-First SWR cache (`portfolioCacheService.ts`, `OfflineNoticeToast.tsx`), and Privacy Mode masking (`privacyService.ts`).
- **XD Local Notifications & Stability**: Built `notificationService.ts` (1 day before XD at 08:30 AM, Expo Go runtime isolation via `isRunningInExpoGo`, `scripts/patch-expo-notifications.js`), timezone-safe `getLocalDateString()` (`src/utils/dateUtils.ts`), and `AbortController` timeouts on market fetch fallbacks.
