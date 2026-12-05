# Project Brief: My dividend
Technical specification and system architecture document for the My dividend application, serving as the Single Source of Truth for development on ANTIGRAVITY IDE.

---

## 1. Project Overview
- **Project Name**: My dividend
- **Target Platforms**: Android Mobile (tested and previewed via Expo Go) and Web Preview
- **Core Stack**: Expo SDK 58 (React Native 0.88.1, React 19.3.0), TypeScript, Supabase (PostgreSQL, Row Level Security)
- **Primary Goal**: A streamlined, minimalist Dividend Tracker & Holding application designed specifically for Buy & Hold investors, categorizing 3 primary asset classes (Stocks, Mutual Funds, Cash/Fixed Income). It features 12-month net dividend and interest forecasting after withholding tax with automated rolling schedule renewals, advance ex-dividend (XD) reminders, real-time cross-tab state synchronization, authentic benchmark performance comparisons, automated US and Thai (SET) stock lookups with latest closing prices, Thai mutual fund NAV and dividend history integration via SEC Open API v2, and dual-currency purchase recording (USD to THB real-time conversion).

---

## 2. Dependency Audit & Environment Status
| Library | Role & Functionality | Status |
| :--- | :--- | :--- |
| `@supabase/supabase-js` | Database, Authentication, and Edge Functions connectivity | [x] Installed & Active |
| `@react-native-async-storage/async-storage` | Local client storage for Auth sessions, Privacy Mode, and Goal settings | [x] Installed & Active |
| `expo-notifications` | Local notifications on Android (XD ex-dividend reminders) | [x] Installed & Active (with Expo Go patch) |
| `react-native-gifted-charts`, `react-native-svg` & `expo-linear-gradient` | Interactive Bar Charts, Area Sparklines, and Donut Pie Charts | [x] Installed & Active |
| `react-native-safe-area-context` | Screen notch and Safe Area management for Android & iOS | [x] Installed & Active |
| `@expo/vector-icons` | UI icons and Material Floating Action Button (Ionicons) | [x] Installed & Active |
| `@expo/ngrok` | Expo Tunnel proxy for previewing over office/institutional WiFi | [x] Installed & Active |
| `expo-document-picker` | Native file picker for CSV portfolio imports (Android & Web) | [x] Installed & Active |
| `papaparse` & `@types/papaparse` | Lightweight pure-JavaScript CSV parser | [x] Installed & Active |

### Environment Variables (.env)
```bash
EXPO_PUBLIC_SUPABASE_URL=https://your-project.supabase.co
EXPO_PUBLIC_SUPABASE_ANON_KEY=your-anon-key
# SEC_API_KEY is securely configured on Supabase Edge Function Secrets (never exposed to client bundle)
```

---

## 3. Database Architecture (Supabase PostgreSQL)
### Data Types & Constraints
- Financial figures, share quantities, and unit prices must strictly use `NUMERIC(15, 4)` (`dividend_schedules.dpu` uses `NUMERIC(15, 6)` per migration `012`). Never use `FLOAT` or `REAL` to prevent floating-point precision inaccuracies.
- The `transactions` table must include a `CHECK (shares >= 0)` constraint to prevent negative share balances.
- Soft Delete (`is_archived boolean default false`) is used instead of hard deletes to preserve historical dividend payment records.
- Every table has Row Level Security (RLS) enabled with policies strictly enforcing user data isolation (`auth.uid() = user_id`).

### Core Table Schemas
- `assets`: Manages asset master records
  - Fields: `id` (uuid, PK), `user_id` (uuid), `symbol` (text), `asset_type` (STOCKS | FUNDS | CASH), `sector` (text, default 'Other'), `currency` (text, default 'THB'), `current_price` (numeric(15,4)), `tax_rate` (numeric(15,4), default 0.1000), `last_split_date` (text, nullable), `is_archived` (boolean), `created_at` (timestamptz)
- `transactions`: Buy and deposit transaction logs
  - Fields: `id` (uuid, PK), `asset_id` (uuid, FK), `type` (BUY | SELL), `shares` (numeric(15,4)), `price_per_share` (numeric(15,4)), `transaction_date` (date), `exchange_rate` (numeric(15,4), default 1.0000)
  - Anti-Spam Velocity Guard: Trigger `trg_check_transaction_rate_limit` (`011_anti_spam_velocity_guard.sql`) limits transactions to 500 inserts per 24 hours per user without lifetime caps, protecting Supabase storage from automated spam while preserving unlimited multi-decade Buy & Hold DCA growth. Bulk CSV imports are similarly guarded by `MAX_CSV_IMPORT_ROWS = 500`.
- `dividend_schedules`: Dividend payment and projection schedules
  - Fields: `id` (uuid, PK), `asset_id` (uuid, FK), `dpu` (numeric(15,6)), `xd_date` (date), `payment_date` (date, nullable), `is_projected` (boolean), `is_special` (boolean, default false), `received_fx_rate` (numeric(15,4), nullable)
- `thai_funds_catalog`: Master catalog of all registered Thai mutual funds and share classes (5,790+ records from SEC Open API)
  - Fields: `id` (uuid, PK), `symbol` (text, unique), `name_th` (text), `name_en` (text), `amc_name` (text), `exchange` (text), `proj_id` (text), `category` (text), `created_at` (timestamptz), `updated_at` (timestamptz)
  - Indexes: B-Tree indexes on `symbol`, `name_th`, `amc_name`, `exchange`, and `proj_id` for instant sub-20ms multi-field search.
  - RLS: Strictly read-only (`SELECT`) for all clients (public, authenticated, anon); client `INSERT`, `UPDATE`, and `DELETE` are strictly prohibited (`010_secure_thai_funds_catalog.sql`); periodic catalog sync is executed securely via Supabase Edge Function `stock-proxy` using server-side `SUPABASE_SERVICE_ROLE_KEY` to guarantee complete immunity against catalog tampering.
- `portfolio_snapshots`: Daily portfolio valuation checkpoints for authentic performance curves over time
  - Fields: `id` (uuid, PK), `user_id` (uuid, FK), `snapshot_date` (date), `total_market_value` (numeric(15,4)), `total_cost` (numeric(15,4)), `unrealized_pl` (numeric(15,4)), `unrealized_pl_percent` (numeric(15,4)), `created_at` (timestamptz)
  - Constraint: `UNIQUE (user_id, snapshot_date)`
  - RLS: Enabled for authenticated user sessions, strictly enforcing `auth.uid() = user_id` with `anon` access revoked (`009_harden_rls_policies.sql`).
- `view_asset_summary` (SQL View): Automatically computes net remaining shares (`net_shares`), weighted average cost (`weighted_average_cost`), total market value (`market_value`), total cost basis (`total_cost`), and Unrealized P/L directly in the database engine.

---

## 4. Key Features & Implementation Details

### 4.1 Dashboard & Navigation Structure
- **Navigation Tabs**: Standardized international naming across the bottom navigation bar:
  - `Overview` (Dashboard screen): Streamlined minimal cashflow hub containing net worth hero card, compact 3-category summary cards, upcoming payday radar, annual cashflow bar chart with year selector and dropdown filter, and passive income goal card. Redundant bottom asset lists are omitted in favor of dedicated bottom tabs.
  - `Portfolio`: Portfolio asset allocation donut pie chart, sector breakdown, and cumulative performance benchmark comparison.
  - `Holdings`: Dedicated dual-view screen for holdings management with sparkline charts, and transaction history timeline with minimal dropdown filters.
- **Minimal Hero Net Worth Card (`HeroNetWorthCard.tsx`)**:
  - Compact FinTech aesthetic with ~30% height reduction (~110px saved).
  - Inline cashflow header pairing a 15px cash icon with right-aligned projected annual inflow.
  - Streamlined 38px 3-column dual yield subrow (`เฉลี่ยต่อเดือน`, `Current Yield`, `Yield on Cost 🚀`).
  - Zero-jitter layout guarantees with static top row labels, frameless Privacy Mode eye toggle, and stable `minHeight` bounds.
- **Compact Category Summary Cards**: Grouped into 3 distinct asset classes:
  - Stocks (`STOCKS` - Blue theme `#3B82F6`)
  - Mutual Funds (`FUNDS` - Purple theme `#8B5CF6`)
  - Digital Savings & Fixed Income (`CASH` - Emerald theme `#10B981`)
  - **Compact 2-Row Layout (~50% Height Reduction)**:
    - **Row 1**: Category icon (24px) + title + count `(X)` + P/L badge + Allocation % + subtle `chevron-forward` tap indicator (tap to open Segment breakdown modal).
    - **Row 2**: Total market value (left) + annual inflow & YoC/Yield (right).
    - **Row 3**: Slim 3px colored progress bar.
    - **Quick Portfolio Navigation & Bilingual Header Spacing**: Section headers enforce `22px` top clearance below card hard shadows (`HeroNetWorthCard` 6px shadow) with `flex: 1, flexShrink: 1` title wrapping alongside `flexShrink: 0` `Pill` buttons (`ดูพอร์ตเต็ม →` / `Full Portfolio →`, `XD Cutoff`) for collision-free TH/EN layout.

---

### 4.2 Dividend Forecasting Engine (Yearly Bar Chart & Rolling Horizon)
- **Year Selection & Rolling 12M Horizon**: Visualizes annual passive cashflow across 12 calendar months (Jan–Dec for selected calendar year), defaulting automatically to the current calendar year (`new Date().getFullYear()`) upon load with instant arrow navigation (`[ ‹ ] ปี 2026 (ปีนี้) [ › ]`) and quick modal picker, with full support for historical years, future projections, and Rolling 12-Month Forward Horizon (`Rolling 12M`).
- **Unified Single-Row Filter Bar**:
  - **Left**: Minimalist Dropdown button (`[ 🪙 ทั้งหมด ▾ ]` / `[ 📈 เฉพาะปันผล ▾ ]` / `[ 💵 เฉพาะดอกเบี้ย ▾ ]`) with bottom sheet modal picker and checkmarks.
  - **Right**: Compact Year Selector pill with prev/next arrows (`[ ‹ ]  ปี 2026 (ปีนี้)  [ › ]`) and tap-to-pick modal.
- **Cross-Year Collision & Double-Counting Elimination**: Each monthly bar maps strictly to a unique year-month key (`payoutMonthKey = YYYY-MM`), ensuring dividend distributions occurring in the same named month across different years never collide or inflate.
- **Status-Differentiated Bar Chart & Item-Level Received Parity**:
  - **Received Months (รับแล้ว)**: Deep emerald solid fill for past months with payouts.
  - **Current Month (เดือนปัจจุบัน)**: Accent mint bar inside track rail with `▲ Now` badge; Rolling 12M marks the January cross-year boundary cleanly above the chart (`'27`) without overlapping 27px month columns, and the Month Detail Sheet displays the bucket's exact `monthName year`.
  - **Projected Months (รอรับ/คาดการณ์)**: Soft dashed mint fill for upcoming future projections.
  - **Unified Received vs. Pending Criteria (`isDividendScheduleReceived`, `summarizeForecastStatus`)**: Treats each payout consistently as **Received** when manually confirmed (`is_projected === false`) OR once payday has arrived/passed (`payoutDate <= today`), keeping chart header totals (`รับแล้ว` • `รอรับ`), Rolling 12M, and inside-sheet item pills 100% synchronized.
  - **Rolling 12M Annual Overflow Inclusion**: Captures active annual assets whose XD date falls within 365 days ahead even when estimated payday shifts into month `+12` (when no other payout landed inside the 12 calendar buckets).
- **Net Dividend Formula**:
  $$\text{Net Inflow} = \text{Shares} \times \text{DPU} \times (1 - \text{tax\_rate})$$
  Taxes are calculated per asset (Thai stocks default to 10% `0.1000`, US stocks default to 15% `0.1500` under W-8BEN, Thai bank interest defaults to 0% or 15%, or custom user overrides).
- **Strict XD Cutoff Logic**: Includes only share lots acquired before the ex-dividend date (`transaction_date < xd_date`).
- **Interactive Inspection Modal**: Monthly bar selection opens a modal detailing individual paying assets for that specific month with clear badges (`[Dividend]` vs `[Interest]`, `[Received]`, `[Special]`) and tap-to-adjust integration.

---

### 4.2.1 Automated Dividend Forecasting & Non-Dividend Stocks
- **Automated Historical Analysis**: When selecting a stock in the Add Asset modal, `stockService.ts` queries historical dividend distributions via the Supabase Edge Function to determine:
  - **Latest DPU**: Automatically pre-fills as the default dividend per unit.
  - **Payment Frequency**: Analyzes whether the distribution is Quarterly (4x), Semi-annual (2x), or Monthly (12x).
  - **Annual Projected DPU**: Calculated by summing the full trailing 12-month cycle of regular payouts (`buildCycleMatchedDividendProjection`) to reflect uneven interim/final distributions accurately (falling back to $\text{Latest DPU} \times \text{Frequency}$ only when fewer than a full cycle of distributions exists).
  - **Multi-Cycle Schedule Creation**: Projects ex-dividend dates over the next 12 months using Same-Month +12M cycle-matched rolling (preserving seasonal calendar months and cycle-specific `projectedPayouts` DPU values when user keeps the auto-filled rate) and inserts them into `dividend_schedules`.
- **Purchase Date Input & Live Dividend Estimation Preview (`AddAssetModal.tsx`)**:
  - **Custom Purchase Date**: Explicit purchase date input (defaults to current date `YYYY-MM-DD`, freely editable) stored directly into `transactions.transaction_date`.
  - **Compact Minimal Form Layout (~25% Height Reduction)**:
    - **Row 1**: Shares & Cost Price in a side-by-side 50/50 split (`[จำนวนหุ้น] | [ราคาต้นทุน]`).
    - **Row 2**: Market Price & Purchase Date side-by-side (`[ราคาตลาด] | [วันที่เข้าซื้อ 📅]`).
    - **Row 3**: Expected DPU & Expected XD Date side-by-side (`[ปันผล/หุ้น] | [วัน XD คาดการณ์ 📅]`).
    - **Integrated Calendar Picker Overlay**: Built-in pure React Native modal calendar with month navigation and quick presets (`วันนี้`, `เมื่อวาน`, `ต้นเดือนนี้`, `1 สัปดาห์ก่อน` for purchases; `+30 วัน`, `+60 วัน`, `+90 วัน`, `สิ้นเดือนนี้` for XD dates).
    - **Unified Smart Dividend Card**: Merges historical analysis and forward-looking calculation into a single compact card with frequency badge, remaining payouts this year (strict XD cutoff), and full annual run-rate.
    - **Compact Withholding Tax Selector**: Inline percentage input (`[ 10 ] %`) paired with quick preset pills (`[ 10% หุ้นไทย ]  [ 15% US ]  [ 0% กองทุน/ยกเว้น ]`).
  - **Live Multiplier & Tax Deduction**: Multiplying total shares by DPU in real time, calculating gross and net payouts after withholding tax (10% Thai, 15% US, or custom).
  - **Remaining Payouts This Year (Strict XD Cutoff)**: Dynamically checks remaining projected XD dates in the purchase year that occur strictly after the purchase date (`transaction_date < xd_date`), matching `Dashboard.tsx` and `returnService.ts`. Payouts whose XD occurs on or prior to purchase are automatically excluded from the current year's expected total.
  - **Dual Perspective**: Highlights both "Remaining Payouts This Year" (actual cashflow expected for the rest of the year) and "Full Annual Run-Rate" (for complete subsequent cycles).
  - **Minimal Review & Confirmation Step before Saving**: Prior to executing the database write, a clean 2-second confirmation overlay displays the total investment volume (highlighted boldly), asset symbol, shares/deposit amount, price, transaction date, and projected dividend, with `[กลับไปแก้ไข]` and `[ยืนยันบันทึก]` buttons to prevent careless entry errors while maintaining a fast, frictionless flow.
- **Non-Dividend Paying Stocks (Growth Stocks)**:
  - Defaults DPU to `0.0000`.
  - Displays a clean informational badge: `ℹ️ No dividend distribution history (Growth / Non-dividend)`.
  - Tracks cost, current price, and unrealized gain/loss normally without generating empty dividend schedule clutter.

### 4.2.2 Dividend Calculation Integrity, FX Locking, and Learned Payday Radar
- **Foreign Dividend Currency Locking (`received_fx_rate`)**:
  - Persists `received_fx_rate` as `NUMERIC(15, 4)` in `dividend_schedules` when a foreign dividend is confirmed or reaches payday.
  - Eliminates live exchange rate fluctuations for past realized cashflow, ensuring lifetime cumulative dividends remain permanent and stable.
- **Payday Auto-Lock for Passive Investors (`autoLockPastForeignDividendRates`)**:
  - Automatically locks `received_fx_rate` using the day's exchange rate and sets `is_projected: false` during daily price sync and dashboard load when `payment_date <= today`, updating React state immediately when locks occur (`lockedCount > 0`) without requiring a manual refresh.
  - Guarantees authentic past cashflow retention without requiring manual confirmation clicks, while preserving full manual adjustment capabilities via `AdjustDividendModal.tsx`.
- **Adaptive Learned Payday Lag (`computeLearnedPayoutLag`)**:
  - Calculates asset-specific median lag between `xd_date` and `payment_date` (filtered to 5–45 days) from historical schedules.
  - Applies `learnedLagDays` to `estimatePayoutDate`, accurately reflecting real market behavior (e.g. Thai banks ~30 days, US ETFs ~7–14 days) instead of static hardcoded offsets.
- **Bank Deposit Interest Frequency Detection (`detectCashFrequency`)**:
  - Determines cash deposit interest frequency strictly by analyzing median month gaps between schedule dates (1mo = MONTHLY, 6mo = SEMI_ANNUAL, 12mo = ANNUAL).
  - Eliminates naive schedule row-counting bugs, preventing dividend inflation across multi-year schedules.
- **Special Dividend Forward Yield Isolation**:
  - Separates regular sustainable dividends (`projectedAnnualRegularNetDividend`) from one-off special dividends in `Dashboard.tsx` to maintain authentic forward Current Yield and Yield on Cost (YoC), while preserving total cashflow in annual forecasts.
  - Excludes `is_special: true` and AsyncStorage special IDs from rolling schedule generation (`rollExpiredDividendSchedulesIfNeeded`) and CSV representative DPU export.
- **Confirmed Dividend Fallback**:
  - Defensive fallback in `resolveScheduleEligiblePosition` (`returnService.ts`, shared with `Dashboard.tsx`) when `schedule.is_projected === false` and `eligibleShares <= 0`: falls back to shares held as of `payment_date` (or `net_shares` only when the asset has no transaction records) to prevent dropping verified edge-case payouts while never leaking current holdings into pre-ownership historical schedules.
  - For archived/fully-sold assets (`is_archived: true`), `Dashboard.tsx` loads all historical schedules (`xd_date <= today`) so past Thai stock and mutual fund payouts remain preserved in `returnService.ts` lifetime received dividends even if not manually confirmed prior to exit.
- **Live Market-Driven Currency Resolution & Foreign Dividend Integrity (`currencyService.ts`, `stockService.ts`)**:
  - Dynamically registers live market currency (`meta.currency === 'USD'`) directly from upstream Yahoo Finance API responses during quotes, dividend inquiries, and stock searches into a runtime symbol registry (`registerSymbolCurrency`).
  - Guarantees explicit `currency` persistence in `assets` table insert/update operations across `AddAssetModal.tsx`, `EditAssetModal.tsx`, and `csvService.ts`, preventing foreign assets from accidentally acquiring database default `'THB'`.
  - In `resolveIsUSStock`, prioritizes database-persisted `currency === 'USD'`, runtime live market metadata, international ticker conventions (no `.BK` suffix), and W-8BEN 15% tax rate fallback, eliminating reliance on static hardcoded lists while preventing stale default `'THB'` records from misclassifying foreign assets.
- **Dual-Currency Payday Radar & Confirmation Display (`UpcomingPaydayRadar.tsx`, `Dashboard.tsx`)**:
  - Upcoming Payday Radar displays foreign dividend amounts in native USD alongside estimated converted THB: `$USD (~฿THB)` (e.g. `$0.46 (~฿15.66)`), completely eliminating denomination ambiguity for global dividend investors.
  - One-click payday confirmation alerts (`handleConfirmPayment`) similarly display both native USD and estimated THB amounts.
- **Automated Regression & Security Test Suite**:
  - Automated unit, integration, and penetration test suite maintained in `scripts/test_dividend_logic.js` and `scripts/test_security_hardening.js` runnable via `npm test`, covering 63 test cases across date math, learned lag, fund cadence, uneven payout cycles, multi-year schedule rolling, YoY comparison, forecast status parity, stock splits, cash accrual, cutoff fallbacks, CSV formula sanitization roundtrips, forged JWT signature detection, and master fund catalog RLS tampering protection.

---

### 4.3 Automated Stock Lookup & Closing Prices (US & Thai Stocks)
- Handled by: `src/services/stockService.ts`
- **Supported Markets**: US Exchanges (NYSE, NASDAQ, AMEX) and Stock Exchange of Thailand (SET / BKK).
- **Dual-Engine Autocomplete**:
  - Instant 0ms built-in catalog for top traded stocks (PTT, CPALL, BDMS, SCB, KBANK, AOT, ADVANC, DELTA, GULF, TSM, MCD, AAPL, MSFT, NVDA, GOOGL, META, TSLA, SCHD, SPY, etc.).
  - Real-time search query via Supabase Edge Function `stock-proxy`.
  - Clearly displays ticker symbols, company names, and market badges: `[SET]`, `[NYSE]`, `[NASDAQ]`.
- **Auto Closing Price**: Automatically populates the current market price upon selecting a stock.
- **Smart Auto Segment Badge with On-Demand Picker**: Replaced the long horizontal scrollview of 10+ sector chips with a sleek, automated badge (`[ 💻 เทคโนโลยี ▾ ]`). Sectors are auto-detected by default; tapping the badge opens a unified modal picker with checkmarks for quick overrides only when needed, saving screen space and eliminating UI clutter.
- **Quick Search Clear & Form Reset**: Search input features an inline 'X' reset button (`close-circle`) when text is present. Tapping 'X' instantly clears the search query, suggestions, auto-filled prices, DPU, and holding state, allowing a fast, one-tap reset for the next asset without leaving the active category.
- **Unlisted & Custom Assets**: Users can freely enter custom ticker symbols and manual prices.

---

### 4.3.1 Thai Mutual Funds Engine (SEC Open API v2)
- Handled by: `src/services/fundService.ts`, `src/components/AddAssetModal.tsx`, `src/components/EditAssetModal.tsx`
- **Direct Integration**: Connected to the Securities and Exchange Commission of Thailand (SEC Thailand) via API v2.
- **0ms Catalog & Fast Multi-Source Search**:
  - **Supabase Indexed Database (`thai_funds_catalog`)**: Stores and indexes Thai mutual funds with B-Tree indexes on `symbol`, `name_th`, `amc_name`, `exchange`, and `proj_id` with Row Level Security (RLS) enabled.
  - **Full-Text Multi-Field Search**: Searches by ticker symbol (`K-USA`, `SCBDV`, `B-INNOTECH`, `KF-GTECH`), Thai name (*"ทศพล"*, *"หุ้นปันผล"*, *"เวียดนาม"*), or AMC name (*"กสิกร"*, *"บัวหลวง"*, *"ไทยพาณิชย์"*, *"กรุงศรี"*, *"วรรณ"*).
  - **Silent 30-Day Periodic Sync (`syncFundsCatalogIfNeeded`)**: Runs in the background without UI blocking every 30 days (`@mydividend_last_funds_catalog_sync`), triggering silent server-side master catalog sync via Edge Function (`action: 'sync-funds'`) using service role key, consuming minimal SEC API batch requests (<0.25% of single-day quota) with zero force-sync buttons to preserve a clean, minimalist UI.
  - **Resilient Fallback**: Seamlessly falls back to an expanded built-in catalog if the database is offline, and provides flexible on-demand SEC lookup for unlisted funds.
  - Distinct AMC badges: `[KAsset]`, `[SCBAM]`, `[BBLAM]`, `[KSAM]`, `[UOBAM]`, `[TISCO]`, `[KTAM]`, `[Principal]`, `[MFC]`, `[LHFund]`.
- **Auto NAV Fetching & Dual-Layer Engine**:
  - Automatically fetches the latest Net Asset Value per unit from the official SEC Thailand Fund Check API (`web-fct-api.sec.or.th`) with smart ticker normalization and Buddhist Era date conversion to ISO (`YYYY-MM-DD`).
  - Seamless dual-layer fallback: if proxy is unreachable or pending deployment, `fundService.ts` automatically executes a resilient direct client fallback to SEC Fund Check API with smart variants (no hyphens, base ticker), ensuring zero-downtime NAV updates.
  - Dynamically updates form labels to mutual fund terminology: *"Units"*, *"Cost NAV"*, and *"Latest NAV"*.
  - Calculates market value and unrealized profit/loss via SQL View `view_asset_summary`.
- **Fund Dividend History**:
  - Fetches historical DPU and book-closing dates from the SEC API with exact symbol matching to avoid incorrect share classes, analyzing payout cadence via median month-gap intervals (`analyzeFundDividendItems`, excluding <25-day off-cycle outliers) instead of naive row counts.
- **Auto Sector Detection**:
  - Evaluates the fund investment policy description (`policy_desc`) to assign standard sector tags (Equity, Fixed Income, Foreign/FIF, Mixed, Property, Commodity, Money Market).
- **Share Class Disambiguation UI & Gold Token 'D'**:
  - Automatically classifies mutual fund share classes via `detectFundClass` (`fundService.ts`):
    - **Dividend Class (`-D`, `-A(D)`, `ปันผล`)**: Marked with an elevated **Gold Token 'D'** (`🟡 D`) and gold label `ปันผล` with search priority.
    - **Accumulation Class (`-A`, `-A(A)`, `สะสมมูลค่า`)**: Marked with a subtle slate **'A' Token** (`⚪ A`) and `สะสมมูลค่า` label to prevent mistaking non-dividend growth classes.
    - **Tax-Deductible Class (`SSF`, `RMF`, `TESG`)**: Marked with a violet **Token** (`🟣 SSF` / `🟣 RMF`).
    - **Auto-Redemption Class (`-R`)**: Marked with an azure **'R' Token** (`🔵 R`).
  - Search results display class tokens side-by-side with AMC badges, and selected asset notes provide instant confirmation badges (`🟡 [Class D จ่ายปันผล]` vs `⚪ [Class A สะสมมูลค่า]`) before confirming transactions.
- **Clean State Switcher**:
  - Toggling between `STOCKS`, `FUNDS`, and `CASH` resets input fields to prevent state leakage.

---

### 4.4 USD Currency Support for Stocks
- Currency switch button (**THB / USD**) in Add and Edit Asset modals (exclusive to `STOCKS`; Thai Mutual Funds are locked strictly to `THB (฿)`).
- **USD Workflow**:
  - Real-time USD/THB exchange rate fetched via Edge Function (`USDTHB=X`).
  - Displays live conversion into Thai Baht as the user types the USD cost per share.
  - Stored in the database in Thai Baht (Base Currency) to maintain unified portfolio valuation.

---

### 4.5 Supabase Edge Function (`stock-proxy`) & Secure Proxy Client
- Resolves browser CORS limitations and acts as a hardened proxy for Yahoo Finance and SEC Open API requests.
- **Security Auth Guard**: Enforces strict API key / Bearer token validation matching server environment keys, paired with cryptographic verification of user session tokens via Supabase Auth API (`/auth/v1/user`) to reject unsigned, forged, or expired tokens (HTTP 401).
- **Client Helper (`proxyClient.ts`)**: Centralized service invoking `stock-proxy` with automatic `apikey` & `Authorization: Bearer <key>` header injection, strict 8-second request timeouts, and SDK fallback.
- Deployed as Supabase Edge Function
- Endpoint: `/functions/v1/stock-proxy`
- Supported Actions:
  1. `action: "search"`: US & Thai stock search.
  2. `action: "quote"`: Stock prices and FX rates (`USDTHB=X`).
  3. `action: "dividends"`: Stock dividend distribution history.
  4. `action: "fund-nav"`: Real-time mutual fund NAV from official SEC Thailand Fund Check API (`web-fct-api.sec.or.th`) with browser emulation headers, smart ticker normalization, BE to ISO date conversion, and SEC API v2 fallback.
  5. `action: "fund-dividends"`: Mutual fund dividend history from SEC API (`/v2/fund/daily-info/dividend-history`).
  6. `action: "history-7d"`: 7-day historical closing prices for sparkline area charts (`range=7d&interval=1d`).
  7. `action: "sync-funds"`: 30-day periodic synchronization of Thai mutual fund profiles from SEC Open API, persisting updates directly to `thai_funds_catalog` via server-side `SUPABASE_SERVICE_ROLE_KEY`.

---

### 4.6 Local Notifications (XD Ex-Dividend Reminders)
- Handled by: `src/services/notificationService.ts`
- **Zero-Configuration Full-Auto Automation**: Automatically schedules reminders 1 day prior to the ex-dividend date at 08:30 AM without manual user intervention.
- Dedicated Android Notification Channel: `xd-reminders` (High Importance, audio chime, and vibration).
- Notification message: `✦ [Symbol] ขึ้นเครื่องหมาย XD พรุ่งนี้! ถือหุ้นไว้เพื่อรับสิทธิเงินปันผล` (or English equivalent via `src/i18n/`)
- **Portfolio-wide Auto-Synchronization (`syncAllUpcomingXdReminders`)**: Automatically synchronizes and schedules unexpired upcoming XD dates for active assets on Dashboard load/pull-to-refresh and immediately after CSV bulk portfolio imports.
- **Hygiene & Single-Transaction Cleanup**: Cancels scheduled reminders on asset deletion and when archiving assets upon deleting their last transaction in `EditTransactionModal.tsx`.

---

### 4.7 Asset Editing & Soft Deletion
- Handled by: `src/components/EditAssetModal.tsx`
- Opened by tapping any holding card across the Dashboard or Holdings view.
- **Editable Parameters**:
  - Symbol and Asset Category (`STOCKS`, `FUNDS`, `CASH`).
  - Current Price with one-tap market refresh.
  - Shares held and average cost basis (adjusts transaction logs to refresh `view_asset_summary`).
  - Withholding tax rate override.
  - Projected DPU and upcoming ex-dividend date (selecting the nearest upcoming `is_projected` regular schedule and syncing explicit DPU overrides across all regular projected cycles at `NUMERIC(15, 6)` precision without overwriting historical paid dividends).
- **Soft Deletion**:
  - Distinct red trash icon and "Delete Asset from Portfolio" button.
  - Confirmation alert dialog to avoid accidental removals.
  - Updates `is_archived = true` in `assets`, removing it immediately from active views while preserving historical audit trails.

---

### 4.8 Segment Classification & Portfolio Allocation (Donut Pie Chart)
- Handled by: `src/components/CategoryBreakdownModal.tsx`, `src/screens/Portfolio.tsx`, `src/services/sectorService.ts`
- **Visual Presentation & White Callout Lines**:
  - High-contrast Donut Pie Chart rendered on a compact Calm Mint dark-ink card (`#123D2A`) with streamlined padding.
  - **Crisp White Callout Lines & Single Minor Suppression**: Elegant directional lines linking chart slices directly to percentage and name badges with compact standard dimensions (`length: 16`, `tailLength: 10`, `extraRadius: 48`). When viewing the entire portfolio (`activeCategoryFilter === 'ALL'`) where all 3 categories exist and minor adjacent categories (`fundsPct < 10 || cashPct < 10`) occupy narrow adjacent arcs, the chart automatically applies Single Minor Callout Suppression to hide the callout line of the smaller minor category (tie-breaker: hide Cash) to guarantee zero badge collision and zero off-screen penetration, while fully displaying all categories in the legend below.
  - **Context Isolation**: The bank interest quota meter is omitted from the portfolio allocation card and maintained strictly inside `CategoryBreakdownModal` for CASH details, keeping the allocation overview focused and compact.
  - **Minor Items Grouping (Option A)**:
    - Holdings or segments representing $\ge 6\%$ receive dedicated chart slices and callouts.
    - Holdings representing $< 6\%$ are bundled into a single slate-gray (`#64748B`) slice labeled **"Others"** with a single callout line, eliminating mobile layout overcrowding.
    - The bottom legend and asset breakdown list display 100% of individual assets.
- **Sector Taxonomies**:
  - **STOCKS (10 GICS Sectors)**: Technology, Energy, Financials, Healthcare, Consumer Staples, Consumer Discretionary, Industrials, Materials, Real Estate, Telecom, Other.
  - **FUNDS (7 AIMC Categories)**: Fixed Income, Equity, Mixed, Property & Infra, Commodity, Foreign (FIF), Money Market, Other.
  - **CASH (4 Deposit Types)**: Digital Savings, Fixed Deposit, General Savings, Other Accounts.

---

### 4.9 Cash & Interest Engine (Bank Deposits & Daily Accrual)
- Handled by: `src/services/taxService.ts`, `src/components/CashAssetForm.tsx`, `src/components/AddAssetModal.tsx`, `src/components/EditAssetModal.tsx`, `src/services/priceSyncService.ts`
- **Modular Sub-component**: Extracted into `CashAssetForm.tsx` to maintain clean separation from stock forms and enable instant reuse across Add and Edit modals.
- **Cash-Specific Fields**:
  - Renames ticker input to **"Account Name / Financial Institution"**.
  - Replaces share count with **"Deposit Amount (฿)"** and **"Interest Rate (% p.a.)"**.
  - **Interest Payout Frequencies**:
    1. Monthly (e.g., Dime!, Kept digital accounts)
    2. Semi-Annual (June and December - standard Thai bank cycle)
    3. Annual (December year-end)
  - **Deposit Date**: Records start date for accurate accrual calculations (`parseLocalDateParts` avoids UTC timezone shifts and respects same-day payout boundaries).
  - **Piecewise Daily Accrual & Pro-Rata Calculation**:
    - Accrues daily interest across every deposit (`BUY`) and withdrawal (`SELL`) balance segment using `calculateCashScheduleInterest`:
      $$\text{Segment Interest} = \frac{\text{Segment Principal} \times \text{Annual Rate} \times \text{Actual Days}}{365}$$
    - Used consistently across `Dashboard.tsx` (projected income) and `returnService.ts` (realized interest).
  - **Schedule Generation, Precision & Auto-Roll**:
    - `dividend_schedules.dpu` uses `NUMERIC(15, 6)` (`012_dividend_schedules_dpu_precision.sql`) to preserve 6-decimal monthly cash payout rates without truncation.
    - `buildCashScheduleRows` generates 12+ months of forward payout cycles from `deposit_date` (shared by `AddAssetModal.tsx`, `EditAssetModal.tsx`, and `csvService.ts` CSV import).
    - `EditAssetModal.tsx` detects true payout frequency (`detectCashFrequency`) and annual rate (`getCashAnnualRatePercent`) from `dividend_schedules` instead of assuming fixed `SEMI_ANNUAL` or falling back to `current_price`.
    - `priceSyncService.ts` (`rollExpiredDividendSchedulesIfNeeded`) renews expired cash schedules for all frequencies (`MONTHLY`, `SEMI_ANNUAL`, `ANNUAL`) without doubling `ANNUAL` payouts.
    - `AssetsScreen.tsx`, `AssetSparklineCard.tsx`, and `historyService.ts` render deposit rates (`cashInterestRatePercent`) from `getCashAnnualRatePercent`; `Dashboard.tsx` excludes `CASH` from duplicate `[ XD ]` badges on Upcoming Payday Radar.
  - **Database Persistence**:
    - Principal: Recorded as `current_price = 1.0000`, `shares = principal`, `price_per_share = 1.0000`, and `transaction_date = deposit_date` in `transactions` (Unrealized P/L = 0.00%).
    - Interest: Auto-generates `dividend_schedules` records to power the 12-month projection chart.

---

### 4.10 Multi-View Inflow Toggle on 12-Month Chart
- 3-way toggle filter placed above the 12-month cashflow chart on the Dashboard:
  1. **[ All ]**: Aggregates all incoming cashflows (Stock Dividends + Fund Dividends + Bank Interest).
  2. **[ Dividends Only ]**: Filters exclusively for stock and mutual fund distributions.
  3. **[ Interest Only ]**: Filters exclusively for bank deposit interest.
- Monthly itemized breakdown cards display clear badges: green `[Dividend]` and cyan `[Interest]`.

---

### 4.11 Thai Bank Interest Tax Engine (20,000 THB / Year Threshold)
- Handled by: `src/services/taxService.ts`, `src/components/CashAssetForm.tsx`, `src/components/AddAssetModal.tsx`, `src/components/EditAssetModal.tsx`, `src/components/CategoryBreakdownModal.tsx`
- **Thai Revenue Department Regulations**:
  - **Savings & Digital Savings Accounts**:
    - Cumulative annual interest across all banks $\le 20,000$ THB $\rightarrow$ **0% Tax Exempt**.
    - Cumulative annual interest $> 20,000$ THB $\rightarrow$ **15% Withholding Tax applied from the first Baht**.
  - **Fixed Deposit Accounts**: Subject to 15% withholding tax immediately (unless tax-free 24-36 month accounts) and excluded from the 20,000 THB cumulative savings limit.
- **Key Capabilities**:
  1. **Portfolio-Aware Auto-Tax Calculation**:
     - `fetchExistingPortfolioSavingsInterest` aggregates existing portfolio-wide savings interest and feeds it into `evaluateCashTax` across `AddAssetModal.tsx`, `EditAssetModal.tsx`, and `CashAssetForm.tsx` so multi-account deposits detect the cumulative 20,000 THB threshold accurately.
     - Auto-selects 0% if cumulative savings interest $\le 20,000$ THB (displaying remaining tax-free quota) and automatically switches to 15% with a warning badge once exceeded.
     - Supports manual tax rate overrides and previews Gross Interest, 15% Tax, and Net Inflow per payout cycle.
  2. **Tax-Free Interest Quota Meter**:
     - Visual meter inside `CategoryBreakdownModal.tsx` using `calculatePortfolioCashTaxSummary` (`getAssetSector` + `getCashAnnualRatePercent`) to track savings-only cumulative interest (`savingsGrossInterest`) against the 20,000 THB threshold while isolating `FixedDeposit` accounts.

---

### 4.12 Holdings & Transaction History Engine
- Handled by: `src/screens/AssetsScreen.tsx`, `src/components/AssetSparklineCard.tsx`, `src/services/historyService.ts`
- Accessible via the `Holdings` tab on the bottom navigation bar, or "View All" links from Overview and Portfolio.
- **Dual-View Switcher**:
  1. **[ 📦 Holdings View ]**:
     - Consolidates all current portfolio positions into a single dedicated screen, resolving endless vertical scrolling on Dashboard.
     - **Search Bar**: Instant filtering by ticker symbol or account name.
     - **Category Filter Pills**: Filter by `All`, `Stocks`, `Funds`, or `Cash`.
     - **Sort Options**: By Market Value, Gain (% Gain), Loss (% Loss), or Alphabetical (A-Z).
     - **Live Summary Banner**: Summarizes active filtered value and aggregate gain/loss.
     - **FinTech Sparkline Area Chart Cards (`AssetSparklineCard.tsx` & `historyService.ts`)**:
       - Premium FinTech card displaying a 7-day closing price trend line drawn with `react-native-svg` monotone splines and gradient area fill.
       - **Once-a-Day EOD Caching (16-24 hour end-of-day market cycle)** paired with 0ms in-memory cache and on-demand refresh (only refreshes on pull-to-refresh), reducing external API requests by over 95%.
  2. **[ 📜 Transaction History View ]**:
     - Historical timeline of all purchases and cash deposits, sorted chronologically from newest to oldest.
     - **Minimal Single-Row Dropdown Filter Bar**:
       - **Year Chip**: Taps open a bottom sheet modal selecting specific transaction years from the database (e.g., `All Years`, `2026`, `2025`).
       - **Month Chip**: Taps open a 12-month grid picker (Jan - Dec) or `All Months`.
       - **Type Chip**: Filters between `All Types`, `Buy (STOCKS/FUNDS)`, and `Deposit (CASH)`.
       - **Reset Chip**: Automatically appears when any filter is active for one-tap clearing.
     - **Search Bar & Volume Banner**: Instant text search and aggregate transaction volume for the selected period.

---

### 4.12.1 Automated Daily Market Price Sync & On-Demand Refresh Engine
- Handled by: `src/services/priceSyncService.ts`, `src/screens/AssetsScreen.tsx`, `src/screens/Dashboard.tsx`, `src/screens/Portfolio.tsx`
- **First Open of the Day Sync**:
  - Automatically evaluates `@my_dividend_last_price_sync_date` in AsyncStorage.
  - On the first app open of each calendar day, automatically fetches the latest regular market closing prices for US/Thai stocks (`fetchStockPrice`) and latest Net Asset Values for Thai mutual funds (`fetchFundNav`).
  - Converts US stock prices to base currency THB via live exchange rate (`getCachedExchangeRate`).
- **On-Demand Pull-to-Refresh Sync**:
  - When the user pulls down to refresh across `Holdings`, `Overview`, or `Portfolio`, forces a complete price re-fetch (`force = true`) and invalidates sparkline caches (`clear7DayHistoryCache`).
- **Database Persistence & Instant SQL Re-computation**:
  - Batch writes changed prices into `assets.current_price` in Supabase using `NUMERIC(15, 4)` precision.
  - SQL View `view_asset_summary` immediately recalculates `market_value`, `unrealized_pl`, and `unrealized_pl_percent` across the entire portfolio without requiring manual client recalculation.
- **Concurrency Protection**:
  - Employs an in-memory mutex lock (`isSyncInProgress`) preventing duplicate concurrent network sync executions when multiple screens load simultaneously.

---

### 4.12.2 Thai Mutual Funds & Server-Side SEC Open API Engine (สำนักงาน ก.ล.ต.)
- Handled by: `src/services/fundService.ts`, `supabase/functions/stock-proxy/index.ts`, `src/components/AddAssetModal.tsx`, `src/components/EditAssetModal.tsx`
- **Zero Client Secret Exposure (Server-Side Secrets)**:
  - `SEC_API_KEY` is hosted exclusively in **Supabase Edge Function Secrets** (`Deno.env.get("SEC_API_KEY")`).
  - No secret keys are stored in client `.env` files or compiled JavaScript bundles, eliminating all risks of credential leakage or APK reverse-engineering.
- **Fast ProjId Auto-Resolution & Timeout Guard**:
  - Automatically queries `/v2/fund/general-info/profiles` (200ms) to resolve the SEC project identifier (`proj_id`) before querying `/v2/fund/daily-info/nav`, preventing slow 15–20 second full-table scans when querying by ticker alone.
- **Instant NAV & Dividend Auto-Population**:
  - In `AddAssetModal.tsx`, selecting or typing a mutual fund automatically fetches the latest NAV (`last_val`) and update date (`nav_date`) from ก.ล.ต., pre-populating both `currentPrice` and default `costPrice`.
  - Automatically retrieves distribution events from `/v2/fund/daily-info/dividend-history`, analyzes payout frequency (Monthly, Quarterly, Semi-Annual, Annual) via trailing 3-year median month-gap intervals (`analyzeFundDividendItems`), and projects 12-month forward schedules anchored to the fund's latest historical XD date (`lastXdDate`) with overflow-safe local date arithmetic.
- **Share Class & Policy Auto-Detection**:
  - Disambiguates share classes with visual badges: Dividend (`🟡 D`), Accumulation (`⚪ A`), and Tax-Saving (`🟣 SSF/RMF/TESG`).
  - Automatically classifies investment segments (Equity, Fixed Income, Foreign, Property, Mixed) from fund policy and naming heuristics.
  - Locks currency to THB (฿) and hides redundant USD toggles, keeping the interface clean and tailored for Thai mutual fund investors.

---

### 4.13 Position Accumulation & DCA Consolidation Engine
- Handled by: `src/services/assetConsolidationService.ts`, `src/components/AddAssetModal.tsx`
- **Portfolio Model Rule**:
  - **Holdings View**: Each unique asset `(symbol, asset_type)` is displayed as **exactly 1 consolidated card**. Total units (`net_shares`) and weighted average cost (`weighted_average_cost`) are aggregated via `view_asset_summary`.
  - **Transaction History View**: Preserves individual buy orders and deposit dates separately.
- **Live DCA Detection in AddAssetModal**:
  - As the user types a symbol, the system checks for existing holdings in real time.
  - If found, displays a cyan hint banner: `💡 Position already in portfolio (X shares @ ฿Y) — This entry will be treated as an accumulation (DCA) purchase. Shares and cost basis will be automatically combined.`
  - Saves the entry under the existing `asset_id` as a new transaction row.
- **Automatic Duplicate Consolidation**:
  - `consolidateDuplicateAssets()` detects duplicate asset rows, merges transactions and dividend schedules under a primary asset, and archives duplicates. Runs automatically on screen focus.

---

### 4.13.1 Transaction Management, DCA Editing & Rubber Eraser Engine
- Handled by: `src/components/EditTransactionModal.tsx`, `src/screens/AssetsScreen.tsx`, `src/components/EditAssetModal.tsx`
- **Rationale**: While "My dividend" is intentionally designed as a Dividend & Cash Flow Holding app (not a high-frequency trading journal), investors require an intuitive "rubber eraser" to adjust DCA purchases, fix typos, modify historical buy prices/dates, and delete mistyped entries without breaking weighted average costs or dividend projections.
- **Key Features**:
  1. **Interactive Transaction Editing**: Tapping any transaction in the Transaction History tab opens `EditTransactionModal.tsx`.
  2. **Dual Currency Price Input**: For US stocks, users can enter cost prices in either USD or THB; the app automatically converts and stores in THB `NUMERIC(15, 4)` using real-time/cached exchange rates.
  3. **Built-in Pure RN Calendar**: Dates are selected via `CalendarPickerModal` with quick date presets.
  4. **Smart Single-Transaction Deletion**:
     - When deleting a transaction, the system checks whether other transactions exist for the parent asset.
     - If it is the **only remaining transaction** for that asset, deleting it automatically archives the asset (`is_archived: true`) so no empty 0-share ghost card clutters the Dashboard.
     - If multiple transactions exist, the specific transaction is deleted and `view_asset_summary` automatically recalculates `net_shares`, `total_cost`, and `weighted_average_cost`.
  5. **Safe Multi-DCA Asset Editing**: In `EditAssetModal.tsx`, when an asset contains multiple purchase transactions (`txCount > 1`), aggregate share count and cost basis inputs are strictly locked (`editable={false}` with visual lock badge `[ 🔒 DCA X ไม้ ]`) to prevent destructive lot collapsing, providing a direct 1-tap navigation row (`[ 🧾 มีประวัติซื้อสะสม X รายการ • ดูประวัติแต่ละไม้ › ]`) routing to Transaction History for safe individual lot adjustments.

---

### 4.13.2 Minimalist Asset Selling & Cash Withdrawal Engine (SELL & WITHDRAW)
- Handled by: `src/components/SellAssetModal.tsx`, `src/components/EditAssetModal.tsx`, `src/screens/AssetsScreen.tsx`, `src/components/EditTransactionModal.tsx`
- **Rationale**: To support realistic Buy & Hold portfolio rebalancing, asset trimming, and cash principal withdrawals without losing historical DCA buy records or corrupting cost basis calculations.
- **Key Features**:
  1. **Direct Access via Edit Modal**: Tapping an asset card opens `EditAssetModal.tsx`, featuring a dedicated secondary action button (`[ 📉 ขาย ]` for Stocks/Funds or `[ 💸 ถอน ]` for Cash deposits).
  2. **Minimalist Quick Presets**: Built-in 25%, 50%, 75%, and 100% (ทั้งหมด) preset pills for effortless calculation.
  3. **Strict Validation Guard**: Prevents over-selling (`sellShares <= net_shares`) with immediate red hint warnings and submit disabling.
  4. **Pro-Rata Average Cost & YoC Protection**: In accordance with SQL View `view_asset_summary`, recording a `SELL` transaction decreases `net_shares` while preserving authentic `weighted_average_cost` (`total_buy_cost / total_buy_shares`), keeping Yield on Cost (YoC) and remaining cost basis mathematically sound.
  5. **Auto-Archive on Full Exit (100%)**: Selling 100% of holdings automatically soft-deletes the asset (`is_archived: true`) and cancels pending XD reminders to prevent 0-share ghost cards.
  6. **Transparent Ledger Tracking & 100% Exit Preservation**: Records `type: 'SELL'` in `transactions`, appearing cleanly in Transaction History with `[ ขาย (SELL) ]` or `[ ถอนเงิน (WITHDRAW) ]` badges and filter support. In `AssetsScreen.tsx`, transaction history queries user transactions directly from `transactions` with joined asset metadata (`assets(id, symbol, asset_type, current_price, currency)`), ensuring that 100% sold-out or archived assets (`is_archived: true`, such as fully liquidated funds or stocks) remain permanently visible in the historical transaction timeline.
  7. **Dual-Currency USD/THB Input**: Supports minimal USD ($) and THB (฿) currency switching for US Stocks in `SellAssetModal.tsx`, providing live THB conversion preview and persisting original USD prices in transaction metadata.
  8. **Accurate Cash Withdrawal Interest**: Accounts for withdrawals by calculating subsequent period interest on net remaining principal (`eligibleShares = deposit - withdraw`) in `Dashboard.tsx` and `returnService.ts`.
  9. **Full Backup & Restore CSV Parity**: Includes `type` (BUY / SELL) in `exportPortfolioToCsv` and `parseAndValidateCsv`, ensuring 100% accurate portfolio recreation upon CSV restore.

---

### 4.14 Portfolio Performance & Benchmark Comparison Engine
- Handled by: `src/services/benchmarkService.ts`, `src/screens/Portfolio.tsx`
- **Dual Tab Switcher**:
  1. **[ 🥧 Allocation Tab ]**:
     - Features the high-contrast Donut Pie Chart prominently with asset filter buttons and top 3 holdings preview.
  2. **[ 📈 Performance Tab ]**:
     - **Performance Hero Card**: Highlights cumulative percentage return (`+14.8%`), net unrealized profit (฿), and total invested capital (หุ้น & กองทุน).
     - **Timeframe Selector**: `[ 1M | 3M | 6M | 1Y | ALL ]` positioned directly beneath the line chart card for seamless, intuitive thumb reach.
     - **TradingView / Google Finance Comparison Dropdown Pills**:
       - Replaces large separate benchmark selector boxes with minimal capsule pills directly above the chart:
         - **Primary Pill**: `[ 🟩 พอร์ตของคุณ (+X.X%) ]`
         - **Benchmark Dropdown Pill**: Defaults to `[ + เปรียบเทียบ ▾ ]`. Tapping opens a unified bottom sheet modal to select the target market index (`🇹🇭 SET Index`, `🇺🇸 S&P 500`, `🇺🇸 NASDAQ`). Once selected, cleanly transforms into `[ 🟠 ตลาด (+X.X%) ▾  ✕ ]` with one-tap clearing (`✕`) and instant switching.
      - **Google Finance Floor Timeline & Subtle Vertical Gridlines**: Month labels are placed in a dedicated floor row (`chartFloorTimelineRow`) at the bottom of the card, completely separated from the plotting canvas, with subtle vertical gridlines (`rgba(226, 232, 240, 0.75)`) rising directly from each month checkpoint across the chart.
      - **Dynamic Tight Y-Axis Bounds (Minimal Headroom ~8%)**: Automatically computes responsive headroom (~8%, min 0.5%) adapting to active timeframe data (1M, 3M, 6M, 1Y, ALL) so curves fill the chart naturally without wasteful space (e.g. for max 10%, ceiling stays at ~10-12%, never blowing up to 20%).
     - **Dual-Line Comparison Chart with Dynamic Safe Scale Bounds**:
       - Built on `react-native-gifted-charts`.
       - Real-time dynamic calculation of `maxValue`, `stepValue`, `noOfSections`, `mostNegativeValue`, and `overflowTop` across both datasets.
       - **Balanced Headroom Scaling (~8%)**: Evaluates section counts (2 to 5) and clean step intervals (0.2, 0.5, 1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10, 12, 15, 20, 25...) to provide tight, responsive headroom (~8%, min 0.5%) above peak data points. Curves never punch through the ceiling while avoiding excessive empty space above the graph.
       - Line 1: User Portfolio (Emerald `#10B981`, with subtle gradient area fill when uncompared).
       - Line 2: Selected Benchmark (Amber/Violet/Pink).
     - **Alpha / Outperformance Banner**: Dynamic summary card (e.g., `🎉 Outperforming S&P 500 by +3.5%` or `📊 Trailing benchmark by -1.2%`).
     - **Asset Return Ranking**: Ranked leaderboard of portfolio assets sorted from highest to lowest % gain (investment assets exclusively).
     - **Investment Isolation from Cash Deposits (Option A)**: In the Performance Tab, calculations for cumulative return, total invested cost, unrealized capital gain, benchmark curves (SET, S&P 500, NASDAQ), and the asset return ranking strictly isolate investment assets (STOCKS & FUNDS) from bank deposits (CASH). This eliminates return dilution (0% cash capital gain) and ensures fair, apple-to-apple equity index comparison. The Allocation Tab continues to display 100% of all asset classes.
     - **Daily Portfolio Snapshot Tracking & Authentic Trajectory (`portfolio_snapshots`)**:
       - Automatically records daily end-of-day portfolio valuation (`recordDailyPortfolioSnapshot` in `benchmarkService.ts`) on Dashboard/Portfolio calculation, tracking `total_market_value`, `total_cost`, `unrealized_pl`, and `unrealized_pl_percent` exclusively for investment assets (STOCKS & FUNDS) to maintain pure equity index parity.
      - **Authentic Inception Date & Dynamic Timeframe Alignment (Since Inception)**:
        - Automatically detects the user's authentic inception date (`inceptionDate`) from the first BUY transaction of investment assets (`transactions.transaction_date`).
        - For Timeframe `ALL`, evaluates strictly Since Inception: slices the benchmark market curve starting from the inception date rather than a fixed 2-year lookback for 100% fair apples-to-apples comparison, dynamically adapts `floorTimelineLabels` across the active year (e.g. `มี.ค. 26`, `พ.ค. 26`, `ส.ค. 26`, `ต.ค. 26`) eliminating phantom historical years (2023–2025 across ALL and 1Y), and enforces snapshot span validation preventing short 2-day snapshots from stretching across multi-year spans, while padding prior points with 0.0% and drawing curves smoothly from 0.0% starting at inceptionDate across 3M, 6M, and 1Y.
       - When historical snapshots exist ($\ge 2$ points within the active timeframe), plots the user's authentic portfolio trajectory rather than synthetic straight lines, transitioning seamlessly with beta correlation fallback when snapshots are not yet populated.

---

### 4.15 Minimal Hybrid Dashboard, Zero-Jitter Hero Card & Global Privacy Mode
- Handled by: `src/screens/Dashboard.tsx`, `src/services/privacyService.ts`, `src/components/GoalSettingsModal.tsx`
- **Dual Yield & Monthly Average**:
  - **Current Dividend Yield**: $\frac{\text{Projected Annual Net Inflow}}{\text{Total Market Value}} \times 100$
  - **Yield on Cost (YoC)**: $\frac{\text{Projected Annual Net Inflow}}{\text{Total Cost Basis}} \times 100$
  - **Monthly Average Inflow**: Displays estimated monthly net passive income (`~฿X/mo`).
- **Zero-Jitter Hero Card Architecture**:
  - Structured into 2 permanently stable rows:
    - **Top Row**: Static label `"Total Net Worth"` paired with a frameless eye toggle icon on the left, and the profit/loss badge `[ ▲ +12.34% ]` on the right. Anchoring the eye icon beside static text guarantees **0px horizontal shift under the user's finger during toggle**.
    - **Value Row**: 32px full-width Net Worth value with `numberOfLines={1}` and `minHeight: 40`.
    - **Dual Yield Subvalue**: Formatted strictly as `฿••••••` under Privacy Mode with `numberOfLines={1}` and `minHeight: 52` to eliminate text wrapping into 2 rows.
  - Replaces separate refresh buttons with standard mobile **Pull-to-Refresh**, keeping the header clean and uncluttered.
- **Global Privacy Mode & Comprehensive Masking**:
  - Persisted in AsyncStorage (`@my_dividend_privacy_mode`) and broadcasted via `privacyService.ts`.
  - Masks monetary values (`฿••••••`), deposit principals, and shares/units held (`•••• หุ้น` / `•••• หน่วย`) across all screens (Overview, Portfolio, Holdings, CategoryBreakdownModal, and Transaction History) to eliminate indirect net worth estimation via share counts, while keeping percentage and Yield on Cost ratios visible.
  - Interactive eye toggle buttons are consistently placed across Overview, Portfolio, and Holdings headers.
  - Hero card displays total portfolio expected annual cashflow independently from the 12-month chart's category dropdown (`inflowFilter`), keeping total inflow metrics (`กระแสเงินสดรับคาดการณ์/ปี`), `Yield`, and `YoC` unaffected when filtering the chart below.
  - **Upcoming Payday Radar**:
    - 30-day forward horizon radar banner positioned above the 12-month chart, tracking upcoming ex-dividend dates and payment events with distinct `[ วัน XD ]` and `[ เงินเข้า ]` badges (retaining each item's real `xdDate` when opening `AdjustDividendModal`), countdowns, and 1-click payment confirmation.
- **Minimal Passive Income Goal Card**:
  - Tracks monthly passive income progress against target levels (Level 1: Coffee ฿1,000, Level 2: Utilities ฿3,000, Level 3: Living ฿10,000, Level 4: Lean FIRE ฿30,000, or Custom).
  - Elegant progress bar with remaining shortfall calculator, managed via `GoalSettingsModal.tsx`.

---

### 4.16 CSV Bulk Portfolio Import & Full Backup Export Engine
- Handled by: `src/services/csvService.ts`, `src/components/ImportCsvModal.tsx`, `src/screens/AssetsScreen.tsx`
- **Access**: `[ 📥 Import CSV ]` and `[ 📤 Export ]` buttons in the header of the `Holdings` screen.
- **Portfolio CSV Full Backup & Restore Export**:
  - Exports portfolio at granular transaction level (`transactions`) preserving individual DCA purchase batches, transaction dates, and original native currency purchase prices (USD for US stocks, THB for Thai assets).
  - Preserves projected or adjusted `expected_dpu` and `tax_rate` per asset.
  - Symmetrical CSV format matching `parseAndValidateCsv` schema (`symbol,asset_type,shares,cost_price,currency,transaction_date,expected_dpu,tax_rate,type`), guaranteeing 100% full portfolio restoration via `ImportCsvModal`.
  - **OWASP CSV Formula Injection Sanitization**: Sanitizes exported fields (`sanitizeCsvField`) by prepending single quotes (`'`) to values starting with formula control characters (`=`, `+`, `-`, `@`, `\t`, `\r`), and safely unescapes them during import (`cleanSymbol`) to guarantee 100% roundtrip data fidelity while eliminating spreadsheet formula execution vulnerabilities.
  - **CSV Payload & Symbol Length Bounds**: Enforces `MAX_CSV_IMPORT_ROWS = 500` to prevent UI thread freezing and memory exhaustion during large file uploads, and truncates symbol names to 30 characters (`cleanSymbol.slice(0, 30)`) to guard against database text flooding attacks.
  - Supports automated web file download (`Blob` + auto-click) and native mobile sharing (`Share.share`).
- **Portfolio CSV Bulk Import**:
  - **Dual Import Modes**:
    1. File Picker: Upload `.csv` or `.txt` via `expo-document-picker`.
    2. Direct Text Paste: Paste CSV text copied from spreadsheets or notes.
  - **Smart Column Auto-Mapper**:
    - Flexible column name aliases (`symbol`/`หลักทรัพย์`, `shares`/`จำนวนหุ้น`, `cost_price`/`ต้นทุน`, `currency`, `transaction_date`).
    - Auto-detects asset types (`STOCKS`, `FUNDS`, `CASH`) and currency (`THB`/`USD`).
  - **Validation & Live Preview**:
    - Previews parsed rows with asset badges and line-number error validation.
  - **Automated Price & Dividend Creation**:
    - Automatically fetches latest closing prices and NAVs for imported assets lacking current price.
    - Automatically converts USD costs to THB.
    - Automatically generates 12-month dividend schedules and runs duplicate DCA consolidation.
  - **Template Download**: Sample CSV template download and copy option with clear column specifications.

---

### 4.17 Defensive Soft Delete & Data Safety Architecture
- Handled by: `src/screens/Dashboard.tsx`, `src/screens/Portfolio.tsx`, `src/screens/AssetsScreen.tsx`
- **Zero Data Leakage**: In addition to backend SQL view filtering, all client-side queries against `view_asset_summary` strictly enforce `.filter((a) => !a.is_archived)`.
- Prevents soft-deleted or archived assets and their historical records from inadvertently influencing net worth calculations, dividend projections, or visual listings.

---

### 4.18 Resilient Database Schema Fallback Architecture
- Handled by: `src/components/AddAssetModal.tsx`, `src/components/EditTransactionModal.tsx`, `src/components/AdjustDividendModal.tsx`, `src/services/csvService.ts`, `src/screens/Dashboard.tsx`
- **Graceful Zero-Crash Fallback**:
  - In environments where remote Supabase migrations (`002` through `005`) have not yet been applied, the application automatically catches missing column schema cache errors (e.g. `exchange_rate`, `is_special`, `currency`, `sector`) and retries the mutation or query instantly without the missing column.
  - For local UI states like special dividends (`is_special`), the app seamlessly pairs Supabase persistence with local `AsyncStorage` caching (`@my_dividend_special_schedules`), ensuring 100% feature availability and zero user-facing errors regardless of database migration status.
  - Provided idempotent migration script `supabase/migrations/005_unified_schema_update.sql` to cleanly add all required columns (`sector`, `currency`, `exchange_rate`, `is_special`) whenever database access is available.

---

### 4.19 Stock Split Adjustment Engine & Split-Adjusted DPU Parity
- Handled by: `src/services/splitService.ts`, `src/components/EditAssetModal.tsx`
- **Split-Adjusted Portfolio Parity (Post-Split Basis)**:
  - When applying a stock split adjustment (e.g., 1:10), `applySplitAdjustment` converts pre-split `transactions` (`transaction_date < split.date`) to post-split shares (`shares * split.ratio`) and cost (`price_per_share / split.ratio`) at `NUMERIC(15, 4)` precision.
  - To prevent historical received dividends in `returnService.ts` and `Dashboard.tsx` from inflating by `split.ratio` when post-split shares are multiplied by pre-split DPU, `calculateSplitAdjustedScheduleDpu` simultaneously divides `dividend_schedules.dpu` by `split.ratio` at `NUMERIC(15, 6)` precision for all pre-split (`xd_date < split.date`) and projected (`is_projected === true`) schedules, while preserving already post-split confirmed payouts (`xd_date >= split.date && !is_projected`).
  - Both historical realized payouts (`returnService.ts`) and forward forecasts (`Dashboard.tsx`) remain 100% mathematically consistent on a unified post-split basis.
- **Cloud Persistence & Multi-Device Split Synchronization (`assets.last_split_date`)**:
  - Applied stock split dates are persisted directly to Supabase Cloud via `assets.last_split_date` alongside local `AsyncStorage` caching.
  - Queries `last_split_date` from Cloud before prompting user, completely preventing re-prompting or duplicate split execution across multiple devices, Expo Go, or Web preview sessions.

---

### 4.20 Enhanced 30-Day Payday Radar & 1-Click Payment Confirmation
- Handled by: `src/components/UpcomingPaydayRadar.tsx`, `src/screens/Dashboard.tsx`
- **30-Day Forward Lookahead**: Expands the upcoming events window to 30 days, capturing both upcoming Ex-Dividend dates (`[ วัน XD ]`) and Payout dates (`[ เงินเข้า ]`).
- **Estimated Payout Dates**: Displays a tilde (`~D MMM`) when payment dates are forecasted based on asset-specific `computeLearnedPayoutLag` (5–45 days), falling back cleanly to standard settlement intervals (14 days for US stocks, 20 days for Thai assets) only when historical distribution schedules are not yet populated.
- **1-Click Payday Button (`[ ✓ เงินเข้าแล้ว ]`)**:
  - Automatically activates on the payment date (`diffDays <= 0`).
  - Tapping prompts a clean native confirmation dialog displaying the exact net inflow.
  - Upon confirmation, updates the schedule to `payment_date = today` and `is_projected = false` on Supabase, instantaneously converting projected cashflow into verified received dividends.

---

### 4.21 Annual YoY Dividend Comparison & Special Dividend Engine
- Handled by: `src/components/AnnualComparisonSheet.tsx`, `src/components/HeroNetWorthCard.tsx`, `src/components/AdjustDividendModal.tsx`, `src/screens/Dashboard.tsx`
- **Year-over-Year (YoY) Growth Highlight**:
  - Hero card displays a tappable pill badge (`+X.X% YoY` or `[ ✦ ปีแรก ]` if no prior history), computed via `calculateAnnualYoYMetrics` (`returnService.ts`).
  - Compares the active calendar year's dividends (`currentYear`, Jan–Dec) strictly against the immediately preceding calendar year (`currentYear - 1`), isolating older historical years (`currentYear - 2` and earlier) so multi-year holdings never inflate the prior-year baseline. Tapping opens `AnnualComparisonSheet` with full itemization.
- **Special Dividend Disambiguation**:
  - Payouts can be marked as "Special Dividend" (`is_special: true`) in `AdjustDividendModal`.
  - The Annual Comparison Sheet cleanly separates Regular Dividends from Special Dividends, explaining natural annual income fluctuations and preventing misleading yield distortions.
- **Calendar Year & Rolling 12M Dual Horizon**:
  - The 12-month bar chart defaults to the active calendar year (Jan–Dec) with full support for historical/future years, and provides a selectable `Rolling 12M` option in the Year Selector dropdown to ensure 4-quarter forecasts crossing calendar year boundaries can be inspected without premature truncation.

---

### 4.22 Offline-First Read Snapshot & Stale-While-Revalidate Engine
- Handled by: `src/services/portfolioCacheService.ts`, `src/components/OfflineNoticeToast.tsx`, `src/screens/Dashboard.tsx`, `src/screens/Portfolio.tsx`, `src/screens/AssetsScreen.tsx`
- **0ms Instant Cold-Start**:
  - On app launch, immediately loads the most recent portfolio snapshot (`assets`, `transactions`, `dividendSchedules`, `exchangeRate`) from local `AsyncStorage` (`@my_dividend_portfolio_cache_v1`).
  - Dashboard hero net worth, 12-month dividend cashflow chart, upcoming payday radar, and portfolio allocation render instantly at 0ms without blank loading spinners or network delays.
- **Stale-While-Revalidate (SWR)**:
  - While displaying cached data, the app silently re-queries Supabase in the background. Upon successful fetch, state is seamlessly refreshed and a new local snapshot is saved with defensive soft-delete filtering (`.filter((a) => !a.is_archived)`).
- **Subtle Contextual Offline Notice Toast (`OfflineNoticeToast.tsx`)**:
  - If a network failure occurs during initial load or pull-to-refresh, existing cached state is defensively preserved (never wiped or set to empty).
  - Displays a non-intrusive floating toast capsule above the bottom navigation bar with Ionicons `information-circle-outline`: `[ ⓘ ] เชื่อมต่อไม่ได้ · แสดงข้อมูลล่าสุดในเครื่อง`.
  - Automatically dismisses after 2.6 seconds with zero layout shifting (Zero-Jitter).
- **Offline Write Protection**:
  - In `AddAssetModal.tsx`, network connection failures during save attempts trigger an explicit Thai guidance alert (`Alert.alert('โหมดออฟไลน์', 'ไม่สามารถเชื่อมต่ออินเทอร์เน็ตได้ กรุณาเชื่อมต่อเครือข่ายก่อนบันทึกข้อมูล')`), preventing inconsistent partial offline records.

---

### 4.23 User Authentication, Portfolio Isolation & Dynamic Time-of-Day Greeting
- Handled by: `src/screens/AuthScreen.tsx`, `src/services/authService.ts`, `src/services/userService.ts`, `App.tsx`, `src/screens/Dashboard.tsx`
- **Absolute Portfolio Data Isolation (RLS)**:
  - Backed by Supabase PostgreSQL Row Level Security (RLS) policies checking `auth.uid() = user_id` across `assets`, `transactions`, and `dividend_schedules`.
  - Views (`view_asset_summary`) run with `security_invoker = true`, ensuring users can never inspect or modify assets belonging to other users.
- **Modern Authentication Flow (`AuthScreen.tsx`)**:
  - Calm Mint UI (`src/theme/tokens.ts`) with top-right `[ TH | EN ]` language toggle.
  - **Sign In**: Email & Password validation with password visibility toggle.
  - **Sign Up**: Custom Display Name input (`user_metadata.display_name`) + Email + Password.
  - **Forgot Password & 60s Anti-Spam Cooldown**: One-tap password reset request dispatching verification links to user's email via Supabase Auth (`resetPasswordForEmail`) with a 60-second client countdown timer disabling the submit button to prevent spam and rate-limit exhaustion.
  - **Smart Duplicate Email Guidance**: When sign-up detects an existing registered email, displays an interactive Thai alert dialog with a 1-tap "กู้คืนบัญชีนี้" action button that automatically switches to the recovery tab and pre-fills the email address for seamless account reclaiming.
  - **Keyboard Avoidance Architecture**: Eliminates vertical centering (`justifyContent: 'center'`) inside the ScrollView, applies a generous `paddingBottom: 160` scroll buffer, integrates `TouchableWithoutFeedback` for tap-outside keyboard dismissal, and sets `behavior="height"` with `keyboardVerticalOffset={24}` on Android, ensuring password fields and action buttons are never obscured.
  - **Offline Resilience & Network Guarding**: Detects offline/network failures during sign-in, sign-up, and password reset, displaying clear, non-technical Thai guidance alerts (`Alert.alert('โหมดออฟไลน์', ...)`) rather than generic error codes.
- **Hygiene & Cache Clearance on Sign Out**:
  - Tapping the right-aligned exit door button (`[ 🚪 ]` `log-out-outline`) prompts native confirmation dialog.
  - On sign-out, clears local AsyncStorage portfolio cache (`clearPortfolioCache()`), snapshot trajectory cache (`clearPortfolioSnapshotsCache()`), and stored display names, preventing subsequent device users from viewing previous portfolio snapshots during cold-start.
- **Dynamic English Time-of-Day Greeting (`userService.ts`)**:
  - Overview screen subtitle dynamically displays device time-based greetings:
    - `Good morning, [Name] ☀️` (05:00–11:59)
    - `Good afternoon, [Name] 🌤️` (12:00–16:59)
    - `Good evening, [Name] 🌙` (17:00–04:59)
  - Automatically loads custom display name, falling back to capitalized email prefix (e.g. `Somchai`) or `Investor`.

---

### 4.24 Calm Mint Design System & Bilingual Localization (`src/theme/`, `src/i18n/`)
- **Design Tokens (`src/theme/tokens.ts`)**: Single source of truth for the Calm Mint theme (`bg: #EAF3EE`, `surface: #FBFFFD`, `ink: #123D2A`, `accent: #6FCDA8`, `shadow: #A9CDB9`, `gainOnLight: #1F7A52`, `lossOnLight: #B4412D`, `borderWidth: 2`, pill/card/sheet radii, and crisp offset hard shadows).
- **Typography & UI Kit (`src/theme/useCalmFonts.ts`, `src/components/ui/`)**: Loads `BricolageGrotesque_800ExtraBold`, `JetBrainsMono_700Bold`/`500Medium`, and `NotoSansThai_500Medium`/`700Bold` (without duplicate `fontWeight`) paired with reusable primitives (`Card`, `Pill`, `CapsuleButton`, `HardShadow`, `DashedDivider`, `SheetFrame`, `CalmText`).
- **Zero-Dependency Bilingual i18n (`src/i18n/`)**:
  - `th.ts` & `en.ts`: Type-checked Thai and English translation dictionaries (`TranslationDictionary`).
  - `core.ts` & `index.tsx`: Persistent language selection (`@my_dividend_language` in AsyncStorage, defaulting to `'th'`), Gregorian (AD) vs. Buddhist Era (BE) date formatting, and instant cross-screen switching via `useTranslation()` from `AuthScreen` (`[ TH | EN ]`) or `Dashboard` Settings sheet.

---

## 5. Build, Security & Operational Architecture

*(Historical development notes and patch logs are archived in [CHANGELOG.md](./CHANGELOG.md).)*

### 5.1 Mobile Runtime, Safe Area & Network Mode
- **Expo Go Isolation (`notificationService.ts`, `scripts/patch-expo-notifications.js`)**: Evaluates `isRunningInExpoGo` via `expo-constants` so Expo Go safely skips native Android notification channels/scheduling (logging locally) while standalone builds activate full native `xd-reminders` scheduling (`postinstall` patch handles Expo Go warnings). `RootErrorBoundary` in `App.tsx` catches unexpected UI errors.
- **Safe Area & Charts**: Uses `SafeAreaProvider` and `SafeAreaView` strictly from `react-native-safe-area-context`, and pairs `react-native-gifted-charts` with `expo-linear-gradient` and `react-native-svg`.
- **Tunnel Mode Requirement**: Institutional WiFi networks with AP/Client Isolation require tunnel mode for device preview:
  ```bash
  node ./node_modules/expo/bin/cli start --tunnel --go --web
  ```
- **Upstream Timeouts & Sync Safety**: Market fetch fallbacks in `stockService.ts` and `fundService.ts` enforce 5–6s `AbortController` timeouts; `priceSyncService.ts` tracks `successfulFetchCount` so offline failures do not falsely lock `LAST_SYNC_DATE_KEY`.

### 5.2 Google Play Store & EAS Build Configuration (`app.json`, `eas.json`)
- **Identifiers & Release Build**: Android package `app.mydividend.portfolio`, iOS bundle ID `app.mydividend.portfolio`, `versionCode: 10`, deep-linking scheme `mydividend`, and EAS profiles (`preview` APK / `production` AAB).
- **DEX Optimization**: Enforces `enableMinifyInReleaseBuilds: true`, `enableShrinkResourcesInReleaseBuilds: true`, and React Native/Hermes ProGuard keep rules via `expo-build-properties`.
- **Branding & Splash Screen**: Uses Calm Mint sprout-on-coin icon assets (`icon.png`, transparent `android-icon-foreground.png`, `play-store-icon-512.png`, `favicon.png`) paired with `#EAF3EE` adaptive icon and `expo-splash-screen` (`splash-icon.png`) backgrounds for a seamless launch experience.
- **Permissions**: Declares `POST_NOTIFICATIONS`, `SCHEDULE_EXACT_ALARM`, `RECEIVE_BOOT_COMPLETED`, and `VIBRATE`, with interactive settings guidance (`Linking.openSettings()`) if denied.

### 5.3 Security, Key Hygiene & Anti-Spam Protections
- **Secrets Hygiene**: Client Supabase keys live strictly in `.env`; `SEC_API_KEY` lives strictly in Supabase Edge Function Secrets (`Deno.env.get("SEC_API_KEY")`). `android.allowBackup` is set to `false` in `app.json`.
- **Edge Function Auth & Rate Limiting (`supabase/functions/stock-proxy/index.ts`)**: Enforces Fail-Closed (`HTTP 401`) verification against server keys and `/auth/v1/user`, an in-memory sliding-window rate limiter (`100` req / `60s` per client returning `HTTP 429`), and a 5-minute cooldown on `sync-funds`.
- **Database RLS & Velocity Guard**: All user tables enforce `auth.uid() = user_id` (`portfolio_snapshots` revokes `anon`); `thai_funds_catalog` is client read-only `SELECT` (`010_secure_thai_funds_catalog.sql`); `trg_check_transaction_rate_limit` (`011_anti_spam_velocity_guard.sql`) caps transaction inserts at 500 per 24 hours per user; symbol queries use exact `.eq('symbol', ...)` (never `.ilike()`).
- **CSV Sanitization & Bounds (`csvService.ts`)**: Limits imports (`MAX_CSV_IMPORT_ROWS = 500`, 30-char symbol cap) and escapes leading formula characters (`=`, `+`, `-`, `@`, `\t`, `\r`) on export.

### 5.4 Automated Verification Suite (`scripts/`)
- Runnable via `npm test`: compiles TypeScript (`tsc`) and runs automated test suites in `scripts/`:
  - `test_dividend_logic.js`: Date/timezone math, learned payout lag, cash interest accrual, XD cutoffs, FX locking, CSV sanitization roundtrips, and currency routing.
  - `test_security_hardening.js`: Proxy auth guards, RLS catalog write revocation, rate limits, cooldowns, and velocity triggers.
  - `test_performance_scenarios.js`: Benchmark inception alignment, timeline axes, cash exclusion, and negative-territory chart scaling.

---

## 6. Project File Structure
- `AGENTS.md` & `CLAUDE.md`: Concise AI agent rules, invariants, and verification protocol
- `BRIEF.md`: Current system specification and architecture (Single Source of Truth)
- `CHANGELOG.md`: Chronological release notes and historical development logs
- `App.tsx`: Root Application Component with `RootErrorBoundary`, docked Calm Mint bottom tab navigation (`Overview`, `Portfolio`, `Holdings`), and top dashed divider
- `index.ts`: Application entry point registering Root Component with Expo
- `app.json`: Expo configuration, Android permissions, Calm Mint `#EAF3EE` splash/adaptive icon, and plugin registry
- `eas.json`: Expo Application Services (EAS) Build configuration file for compiling standalone Android APK and AAB packages
- `.gitignore`: Git exclusion rules protecting sensitive files, test builds, and local design prototypes (`calm-bundle/`, `docs/calm/`, `*.html`)
- `src/`
  - `types/database.ts`: TypeScript Database Definitions for Supabase
  - `lib/supabase.ts`: Supabase Client initialization with AsyncStorage persistence
  - `theme/tokens.ts`: Single source of truth for Calm Mint design tokens (colors, typography, radii, borders, shadows, inputStyle)
  - `theme/useCalmFonts.ts`: Font loading hook ensuring all Google Fonts are fully initialized before screen rendering
  - `i18n/`: Bilingual localization engine (`th.ts`, `en.ts`, `core.ts`, `index.tsx`) supporting Thai (`th`) and English (`en`) across UI, dates, notifications, and services
  - `components/ui/`: Reusable Calm Mint UI Kit components (`Card`, `Pill`, `CapsuleButton`, `HardShadow`, `DashedDivider`, `SheetFrame`, `CalmText`, `trend`)
  - `screens/Dashboard.tsx`: Overview Dashboard in Calm Mint theme with net worth hero card, settings sheet (language switcher + sign-out), category summary cards, payday radar, SVG 12-month annual cashflow bar chart with month popout bottom sheet, and passive income goal card
  - `screens/Portfolio.tsx`: Portfolio view in Calm Mint theme with asset allocation donut chart, sector breakdown, top 3 holdings cards, and cumulative performance benchmark comparison
  - `screens/AssetsScreen.tsx`: Holdings and transaction history management screen in Calm Mint theme with responsive header, search, sorting, sparkline cards, and single-row minimal dropdown filters
  - `screens/AuthScreen.tsx`: Authentication screen in Calm Mint theme with top-right `[ TH | EN ]` language toggle, sign in, sign up, 2-second in-app bilingual verification notice, and password reset
  - `components/AddAssetModal.tsx`: Bottom sheet modal in Calm Mint theme for adding assets, stock lookup autocomplete, USD/THB currency toggle, and live DCA detection
  - `components/EditAssetModal.tsx`: Bottom sheet modal in Calm Mint theme for editing asset parameters, soft deletion, and stock split handling, with strict multi-DCA transaction locking and 1-tap navigation to individual lot history
  - `components/SellAssetModal.tsx`: Bottom sheet modal in Calm Mint theme for recording asset sales (SELL) and cash principal withdrawals (WITHDRAW) with 25-100% presets, over-sell validation, and automatic soft deletion upon 100% exit
  - `components/EditTransactionModal.tsx`: Bottom sheet modal in Calm Mint theme for editing individual DCA purchase lots, transaction dates, and prices with zero-destructive lot collapsing
  - `components/ImportCsvModal.tsx`: Bottom sheet modal in Calm Mint theme for CSV portfolio import with file picker, direct paste, smart mapping, and live validation
  - `components/CalendarPickerModal.tsx`: Pure React Native modal calendar picker in Calm Mint theme with month navigation and quick presets for purchase and XD dates
  - `components/SectorPickerModal.tsx`: Bottom sheet modal picker in Calm Mint theme for selecting GICS, AIMC, and deposit sector taxonomy
  - `components/AssetSparklineCard.tsx`: Asset holding card in Calm Mint theme with 7-day closing price sparkline area chart and Once-a-Day EOD caching
  - `components/CashAssetForm.tsx`: Modular form component in Calm Mint theme for bank deposits, interest payout cycles, and pro-rata tax calculations
  - `components/CategoryBreakdownModal.tsx`: Bottom sheet modal in Calm Mint theme displaying segment breakdown donut chart and 20,000 THB tax-free interest quota meter
  - `components/GoalSettingsModal.tsx`: Bottom sheet modal in Calm Mint theme for configuring monthly passive income goal targets and level presets
  - `components/HeroNetWorthCard.tsx`: Zero-jitter hero card in Calm Mint theme displaying total portfolio net worth, unrealized P/L, dual dividend yields (Current & YoC), YoY comparison pill, and privacy masking
  - `components/UpcomingPaydayRadar.tsx`: Compact radar ticker in Calm Mint theme displaying upcoming ex-dividend dates and bank interest payout events within 30 days with 1-click payday confirmation
  - `components/AdjustDividendModal.tsx`: Bottom sheet modal in Calm Mint theme for manual dividend payout adjustments, actual received verification, special dividend tagging, and DPU overrides
  - `components/AnnualComparisonSheet.tsx`: Bottom sheet modal in Calm Mint theme comparing current calendar-year dividend income against prior calendar year with special dividend disambiguation
  - `components/OfflineNoticeToast.tsx`: Floating toast capsule in Calm Mint theme (`#123D2A`, border `#1F7A52`) notifying users when offline cached data is being displayed
  - `services/authService.ts`: Authentication service handling Supabase sessions, password resets, and clean cache invalidation on sign-out
  - `services/userService.ts`: User profile service managing custom display names and dynamic English time-of-day greetings
  - `services/privacyService.ts`: Global privacy state management and cross-screen masking synchronization via AsyncStorage
  - `services/portfolioCacheService.ts`: Local offline snapshot caching and instant retrieval for portfolio assets, transactions, and dividend schedules using AsyncStorage with Stale-While-Revalidate support
  - `services/taxService.ts`: Thai bank deposit interest tax calculation engine (20,000 THB annual exemption threshold)
  - `services/currencyService.ts`: Dynamic multi-currency detection and runtime currency registry without static ticker lists (`resolveIsUSStock`, `registerSymbolCurrency`)
  - `services/sectorService.ts`: Standard GICS, AIMC, and deposit sector taxonomy classification service
  - `services/stockService.ts`: US/Thai stock search, closing price quotes, and FX rate retrieval service
  - `services/fundService.ts`: Thai mutual fund search, daily NAV quotes, and dividend history service via SEC Fund Check API & SEC Open API v2 with direct client fallback
  - `services/csvService.ts`: Portfolio CSV export, import parsing, column mapping, and automated asset creation service
  - `services/notificationService.ts`: Local ex-dividend (XD) notification scheduling service with star symbol `✦`
  - `services/assetConsolidationService.ts`: Position accumulation, duplicate asset consolidation, and schedule deduplication service
  - `services/benchmarkService.ts`: Portfolio cumulative return, alpha calculation, market benchmark comparison service (SET, S&P 500, NASDAQ) with Once-a-Day Caching, and daily portfolio snapshot trajectory plotting
  - `services/historyService.ts`: 7-day historical closing price caching service with Once-a-Day EOD cache and on-demand refresh
  - `services/priceSyncService.ts`: Automated daily market price and NAV synchronization service updating Supabase database with multi-year Same-Month (+1 Year Roll) forward schedule generation (`buildMissingRollingSchedulesForAsset`), missing-cycle filling, and immediate FX auto-lock state sync
  - `services/proxyClient.ts`: Centralized client helper for securely invoking the stock-proxy Supabase Edge Function with automatic authentication headers and timeout control
  - `services/splitService.ts`: Automated stock split detection, market event fetching, and 1-click share & cost adjustments engine with Supabase Cloud persistence (`assets.last_split_date`)
  - `services/returnService.ts`: Realized dividend income calculation and Total Return engine (Capital Gain + Dividends), permanently preserving received dividends from archived/liquidated holdings
  - `services/eventService.ts`: Lightweight pub-sub event emitter for real-time cross-tab portfolio synchronization without unmounting screens
  - `utils/dateUtils.ts`: Timezone-safe local date formatting and manipulation utilities preventing 1-day drift
- `scripts/`
  - `patch-expo-notifications.js`: Patch script resolving Expo Go Android notification crashes
  - `test_dividend_logic.js`: Comprehensive automated unit & integration test suite (63 test cases) runnable via `npm test`
  - `test_security_hardening.js`: Automated security hardening and penetration test suite (27 test cases) verifying auth guards, catalog write revocation, sliding window rate limits, cooldowns, and velocity guards
  - `test_performance_scenarios.js`: Scenario-based portfolio simulation runner (17 test cases across 8 scenarios) validating inception scaling, timeline axis generation, timeframe Baht/percentage harmony, alpha formatting, cash exclusion, drawing from zero for 3M/6M/1Y, and negative territory/bear market scale dynamics (total 107 automated tests across suites)
- `supabase/migrations/`
  - `005_unified_schema_update.sql`: Idempotent migration script adding sector, currency, exchange_rate, and is_special columns
  - `006_thai_funds_catalog.sql`: Master catalog table for 5,790+ registered Thai mutual funds with multi-column B-Tree indexes and public read access
  - `007_portfolio_snapshots_and_splits.sql`: Migration adding `assets.last_split_date` column and creating `portfolio_snapshots` table with RLS for authentic daily portfolio valuation history
  - `008_add_received_fx_rate_to_dividend_schedules.sql`: Migration script adding `received_fx_rate` column to `dividend_schedules` to freeze historical USD/THB exchange rates upon payout confirmation
  - `009_harden_rls_policies.sql`: Migration script hardening RLS policies on thai_funds_catalog (no DELETE for authenticated) and portfolio_snapshots (revoking anon, enforcing auth.uid() = user_id)
  - `010_secure_thai_funds_catalog.sql`: Migration script permanently revoking INSERT, UPDATE, DELETE permissions from public and authenticated on thai_funds_catalog, enforcing strict SELECT read-only access with server-side service role sync
  - `011_anti_spam_velocity_guard.sql`: Migration script creating PostgreSQL trigger `trg_check_transaction_rate_limit` on `transactions` table enforcing rolling velocity limit of 500 inserts per 24 hours per user without lifetime caps
  - `012_dividend_schedules_dpu_precision.sql`: Migration script widening `dividend_schedules.dpu` from `NUMERIC(15, 4)` to `NUMERIC(15, 6)` to preserve 6-decimal precision for monthly cash deposit interest rates
- `supabase/functions/stock-proxy/`: Supabase Edge Function proxying Yahoo Finance and SEC Open API requests with cryptographic JWT verification, sliding window rate limiter (100 req/min), and 5-minute cooldown on sync-funds
