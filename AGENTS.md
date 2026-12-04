# My dividend — Agent Rules

Read [BRIEF.md](./BRIEF.md) before designing or changing features (Single Source of Truth for architecture, schema, and specs). Historical development notes belong in [CHANGELOG.md](./CHANGELOG.md).

## 1. Communication & Verification Protocol
- **Explicit Scope**: State clearly what you are going to do before doing it, and strictly NEVER exceed what was requested or stated (ห้ามทำเกินกว่าที่บอกโดยเด็ดขาด).
- **Ask, Don't Guess**: If requirements are unclear, ambiguous, or missing, ask the user first. Never guess, fabricate answers, or claim file paths, symbols, behaviors, or test results without direct evidence from files read or command output.
- **New Files**: Explain any file you create in one sentence.

## 2. Positioning, Stack & Commands
- **App Positioning**: Dividend Tracker & Holding app for Buy & Hold investors (not a high-frequency trading journal).
- **Stack**: Expo SDK 58 + React Native + TypeScript + Supabase (PostgreSQL, Auth, Edge Functions). Read versioned Expo docs (`https://docs.expo.dev/versions/v58.0.0/`) before writing Expo-specific code.
- **Run App**: Always start Expo in tunnel mode (`node ./node_modules/expo/bin/cli start --tunnel --go --web`) due to network AP isolation.
- **Run Tests**: Execute `npm test` to run TypeScript compilation plus the automated suites in `scripts/` (`test_dividend_logic.js`, `test_security_hardening.js`, `test_performance_scenarios.js`).

## 3. Database, Security & Data Precision
- **Financial Precision**: All monetary amounts, prices, FX rates, and share counts MUST use `NUMERIC(15, 4)` (`dividend_schedules.dpu` uses `NUMERIC(15, 6)`, never `FLOAT` or `REAL`).
- **Row Level Security (RLS)**: Every Supabase table MUST have RLS enabled. Enforce `auth.uid() = user_id` on user data (`portfolio_snapshots` revokes `anon`); keep `thai_funds_catalog` client read-only (`SELECT` only, synced server-side via service role).
- **Secrets Hygiene**: Never hardcode or commit keys/URLs (keep client values in `.env`, and `SEC_API_KEY` strictly in server-side Supabase Secrets).
- **Edge Proxy & Anti-Spam**: Keep `supabase/functions/stock-proxy/index.ts` Fail-Closed (`401` on invalid auth) with sliding-window rate limiting and `sync-funds` cooldown. Keep `android.allowBackup: false` in `app.json`. Use exact `.eq('symbol', ...)` queries (never `.ilike()`), enforce CSV import bounds (`MAX_CSV_IMPORT_ROWS = 500`, 30-char symbol cap), and preserve `trg_check_transaction_rate_limit`.
- **CSV Safety**: Sanitize exported CSV values against formula injection (`sanitizeCsvField`) and unescape cleanly on import (`csvService.ts`).

## 4. Architecture & UI Standards
- **Modularity & UI Kit**: Keep screens/forms modular (e.g., `CashAssetForm.tsx`, `HeroNetWorthCard.tsx`, `UpcomingPaydayRadar.tsx`). Follow Calm Mint design tokens in `src/theme/tokens.ts` and primitives in `src/components/ui/` (avoid duplicate `fontWeight` with custom `NotoSansThai` font families).
- **Safe Area & Charts**: Always import `SafeAreaView` and `SafeAreaProvider` from `react-native-safe-area-context` (never `react-native`). Charts (`react-native-gifted-charts`) require `expo-linear-gradient` and `react-native-svg`.
- **State & Navigation**: Keep `Dashboard`, `Portfolio`, and `AssetsScreen` mounted in `App.tsx` (`display: 'flex' | 'none'`) and synchronize cross-tab updates via `portfolioEvents` (`eventService.ts`).
- **Offline & Auth Hygiene**: Maintain Stale-While-Revalidate caching (`portfolioCacheService.ts`), guard offline writes, and clear portfolio/snapshot caches plus display names on sign-out (`authService.ts`).
- **Notifications**: Isolate Expo Go from standalone builds via `isRunningInExpoGo` in `notificationService.ts`; keep `syncAllUpcomingXdReminders` and cleanup on deletion/exit (`cancelRemindersForSymbol`).

## 5. Financial & Market Domain Invariants
- **Soft Deletes**: Filter active views defensively with `.filter((a) => !a.is_archived)`, while preserving `is_archived: true` assets in Transaction History (`transactions` join) and lifetime received dividends (`returnService.ts`).
- **DCA & Splits**: Maintain unique holdings by `(symbol, asset_type)` (`assetConsolidationService.ts`); preserve multi-buy `transactions` lots (lock aggregate edits in `EditAssetModal.tsx` when `txCount > 1`). On stock splits (`splitService.ts`), adjust `transaction_date < split.date`, divide `dividend_schedules.dpu` via `calculateSplitAdjustedScheduleDpu` (`NUMERIC(15, 6)`) for `xd_date < split.date || is_projected` (maintaining post-split parity while protecting already post-split confirmed payouts), and persist `assets.last_split_date`.
- **Multi-Currency & Routing**: Store `dpu` in the asset's native currency; lock realized foreign FX via `dividend_schedules.received_fx_rate` (`autoLockPastForeignDividendRates`). Resolve currency DB-first (`currencyService.ts`, `.BK` routing in `stockService.ts`) without static ticker lists overriding DB `currency`.
- **Cash, Funds & Yield Isolation**: Use `taxService.ts` (`detectCashFrequency` via median month gaps) for bank deposits; use SEC Fund Check + Open API v2 with `thai_funds_catalog` (`fundService.ts`, THB-only, detecting dividend cadence via `analyzeFundDividendItems` median month gaps) for Thai mutual funds. Isolate `CASH` from `STOCKS`/`FUNDS` in `benchmarkService.ts`, and exclude `is_special` dividends from regular yield and rolling 12M schedule renewal (`rollExpiredDividendSchedulesIfNeeded` uses +1 Year Roll & trailing 365-day count).
- **Timezones & Fallbacks**: Always use `getLocalDateString()` (`src/utils/dateUtils.ts`) instead of `toISOString().split('T')[0]`. Apply `AbortController` timeouts on market fetch fallbacks and verify `successfulFetchCount` before marking daily sync complete (`priceSyncService.ts`). For confirmed payouts (`is_projected === false`) with `eligibleShares <= 0`, fall back to `payment_date` shares / `net_shares`.

## 6. Legal & Git Hygiene
- Keep `LICENSE` at the repository root only; never add license headers inside source files.
- Keep local design bundles/prototypes excluded in `.gitignore` (`calm-bundle/`, `docs/calm/`, `*.html`).
