# Changelog

All notable changes, architectural milestones, and security hardening updates for **My dividend** are documented in this file. Historical development logs were extracted from `BRIEF.md` to keep the main specification focused on current system architecture.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

---

## [Unreleased]

### Changed
- **Calm Mint Brand Icon & Splash Refresh (2026-12-04)**: Replaced app icons (`icon.png`, `android-icon-foreground.png`, `splash-icon.png`, `play-store-icon-512.png`, `favicon.png`) with the Calm Mint sprout-on-coin design and aligned `adaptiveIcon` and `expo-splash-screen` backgrounds to `#EAF3EE` in `app.json`.
- **AI Documentation Standards**: Streamlined `AGENTS.md` into a concise rulebook with explicit evidence-based / no-guessing rules and separated historical release logs into `CHANGELOG.md`.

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
