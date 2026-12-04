# My dividend

แอปพลิเคชันติดตามพอร์ตการลงทุนและคาดการณ์กระแสเงินสดจากเงินปันผลและดอกเบี้ยล่วงหน้า 12 เดือนสำหรับนักลงทุนสาย Buy & Hold (หุ้นไทย, หุ้นสหรัฐฯ, กองทุนรวมไทย และเงินฝากธนาคาร) พร้อมระบบแจ้งเตือนวันขึ้นเครื่องหมาย XD

---

## ฟีเจอร์หลัก (Key Features)
- **Multi-Asset Tracking**: ติดตามหุ้นไทย (SET), หุ้นสหรัฐฯ (NYSE/NASDAQ), กองทุนรวมไทย (พร้อมแยก Class ปันผล `D`, สะสมมูลค่า `A`, ลดหย่อนภาษี `SSF/RMF/TESG`) และบัญชีเงินฝากธนาคาร (รองรับเกณฑ์ภาษีดอกเบี้ย 20,000 บาท/ปี)
- **12-Month Cashflow Forecast**: คาดการณ์เงินปันผลและดอกเบี้ยสุทธิหลังหักภาษี ณ ที่จ่ายล่วงหน้า 12 เดือน ทั้งแบบปีปฏิทินและ Rolling 12M พร้อม Payday Radar และบันทึกวันแตกพาร์อัตโนมัติ
- **Dual-Currency (`THB` / `USD`)**: แปลงมูลค่าตามอัตราแลกเปลี่ยนและล็อกอัตราแลกเปลี่ยนที่ได้รับจริง (`received_fx_rate`) สำหรับเงินปันผลต่างประเทศ
- **Advance XD Reminders**: ตั้งเวลาแจ้งเตือนบนอุปกรณ์ Android ล่วงหน้า 1 วันก่อนวันขึ้นเครื่องหมาย XD เวลา 08:30 น.
- **Benchmark & Performance**: เปรียบเทียบผลตอบแทนสะสมของพอร์ตกับดัชนีอ้างอิง (`SET`, `S&P 500`, `NASDAQ`) พร้อมบันทึก Valuation Snapshot รายวัน
- **Offline-First & Privacy Mode**: เปิดใช้งานไวจากแคชในเครื่อง (Stale-While-Revalidate) และซ่อนตัวเลขมูลค่าพอร์ต/จำนวนหุ้นเมื่อเปิดใช้งานในที่สาธารณะ
- **CSV Backup & Bilingual (`TH` / `EN`)**: นำเข้าและส่งออกข้อมูลพอร์ตระดับธุรกรรมผ่านไฟล์ CSV (พร้อมป้องกัน Formula Injection) และสลับภาษาไทย/อังกฤษได้ทันที

---

## เทคโนโลยีที่ใช้ (Tech Stack)
- **Mobile & Web**: React Native (`0.88.1`), Expo SDK 58 (`^58.0.0`), TypeScript (`~6.0.3`)
- **Backend & Auth**: Supabase (PostgreSQL, Row Level Security, Edge Functions)
- **Market Data APIs**: สำนักงานคณะกรรมการกำกับหลักทรัพย์และตลาดหลักทรัพย์ (SEC Fund Check & Open API v2) และ Public Equity & FX Market Data Feeds (เรียกผ่าน Supabase Edge Function `stock-proxy`)
- **UI & Charts**: `react-native-gifted-charts`, `react-native-svg`, Calm Mint Design System (`src/theme/tokens.ts`)

---

## การติดตั้งและเริ่มต้นใช้งาน (Getting Started)

### 1. ติดตั้ง Dependencies
```bash
git clone https://github.com/DiaHyeon/My-dividend.git
cd My-dividend
npm install
```

### 2. ตั้งค่า Environment Variables
คัดลอกไฟล์ `.env.example` เป็น `.env` แล้วใส่ค่าจาก Supabase Project ของคุณ:
```env
EXPO_PUBLIC_SUPABASE_URL=https://your-project.supabase.co
EXPO_PUBLIC_SUPABASE_ANON_KEY=your-anon-key
```
*(หมายเหตุ: `SEC_API_KEY` สำหรับเชื่อมต่อ SEC Open API v2 ต้องตั้งค่าไว้ใน Supabase Edge Function Secrets เท่านั้น ห้ามใส่ใน `.env` ฝั่งไคลเอนต์)*

### 3. ตั้งค่าฐานข้อมูลและ Edge Function (กรณี Deploy ใหม่)
- รันไฟล์ SQL ใน `supabase/migrations/` ตามลำดับ (`001_init.sql` ถึง `012_dividend_schedules_dpu_precision.sql`)
- Deploy Edge Function ที่ `supabase/functions/stock-proxy/`

### 4. รันแอปพลิเคชันและชุดทดสอบ
- **รันโหมดพัฒนา (Tunnel Mode รองรับเครือข่ายที่เปิด AP/Client Isolation):**
  ```bash
  node ./node_modules/expo/bin/cli start --tunnel --go --web
  ```
  *(หรือ `npm start`)*
- **รันตรวจสอบ TypeScript และชุดทดสอบอัตโนมัติ (Dividend Logic, Security Hardening, Performance Scenarios):**
  ```bash
  npm test
  ```

---

## โครงสร้างโปรเจกต์ (Project Structure)
- `src/` — หน้าจอ, คอมโพเนนต์ Calm UI Kit, ระบบแปลภาษา (`i18n/`), และ Services คำนวณ/ซิงก์ข้อมูล
- `supabase/` — ไฟล์ SQL Migrations (`migrations/`) และ Edge Function (`functions/stock-proxy/`)
- `scripts/` — สคริปต์แพตช์ Expo Go และชุดทดสอบอัตโนมัติ
- `assets/` — ไอคอนแอปและรูป Splash Screen โทน Calm Mint
- เอกสารประกอบ: [BRIEF.md](./BRIEF.md) (สเปกสถาปัตยกรรม), [CHANGELOG.md](./CHANGELOG.md) (ประวัติการเปลี่ยนแปลง), [AGENTS.md](./AGENTS.md) (กติกาพัฒนา)

---

## ข้อความปฏิเสธความรับผิดชอบ (Investment Disclaimer)

> **คำเตือนความเสี่ยงสำคัญ / Important Disclaimer**:
>
> 1. **วัตถุประสงค์เพื่อการศึกษาและการติดตามพอร์ตส่วนบุคคลเท่านั้น (Educational & Personal Tracking Only)**: แอปพลิเคชัน **My dividend** ได้รับการพัฒนาขึ้นเพื่อเป็นโครงงานการศึกษาและใช้ในการบันทึก ติดตามสินทรัพย์ และประเมินกระแสเงินสดจากเงินปันผล/ดอกเบี้ยส่วนบุคคลเท่านั้น
> 2. **ไม่ใช่คำแนะนำทางการเงินหรือการลงทุน (Not Financial or Investment Advice)**: เนื้อหา ตัวเลข การคำนวณคาดการณ์เงินปันผลล่วงหน้า และอัตราผลตอบแทนทั้งหมดที่แสดงในแอปพลิเคชันนี้ **ไม่ใช่และต้องไม่ถือเป็น** คำแนะนำทางการเงิน คำแนะนำด้านการลงทุน การชี้ชวน หรือการเสนอซื้อขายหลักทรัพย์ กองทุนรวม หรือผลิตภัณฑ์ทางการเงินใดๆ ทั้งสิ้น
> 3. **ความถูกต้องและความล่าช้าของข้อมูลตลาด (Market Data Accuracy & Latency)**: ข้อมูลราคาหุ้น กองทุนรวม อัตราแลกเปลี่ยน และเงินปันผลประวัติศาสตร์ ได้รับการดึงมาจากแหล่งข้อมูลภายนอก (ได้แก่ สำนักงาน ก.ล.ต. / SEC Open API และแหล่งข้อมูลราคาตลาดสาธารณะภายนอก) ซึ่งอาจมีความล่าช้า ไม่สมบูรณ์ หรือคลาดเคลื่อนได้ ไม่ควรนำไปใช้อ้างอิงสำหรับการตัดสินใจซื้อขายจริงในตลาด
> 4. **การจำกัดความรับผิด (Limitation of Liability)**: ผู้พัฒนา (**DiaHyeon**) ไม่รับผิดชอบต่อความสูญเสีย ความเสียหาย หรือผลขาดทุนใดๆ ไม่ว่าทางตรงหรือทางอ้อม ที่อาจเกิดขึ้นจากการใช้ข้อมูลหรือฟังก์ชันต่างๆ ในแอปพลิเคชันนี้ การลงทุนมีความเสี่ยง ผู้ลงทุนควรศึกษาข้อมูลและตัดสินใจด้วยตนเอง

---

## เครดิตและแหล่งข้อมูล (Credits & Data Sources)
- **สำนักงานคณะกรรมการกำกับหลักทรัพย์และตลาดหลักทรัพย์ (ก.ล.ต. / SEC Thailand)**: ข้อมูลมูลค่าทรัพย์สินสุทธิ (NAV), ประวัติเงินปันผล และข้อมูลกองทุนรวมไทย ผ่านบริการ SEC Open API
- **Public Market Data Feeds (`stock-proxy`)**: ข้อมูลราคาหลักทรัพย์, ประวัติเงินปันผลหุ้น, ดัชนีเปรียบเทียบตลาด และอัตราแลกเปลี่ยนสกุลเงิน (USD/THB) สำหรับใช้ประกอบการศึกษาและติดตามพอร์ตส่วนบุคคล
- **Expo & React Native**: เฟรมเวิร์กและระบบโครงสร้างหลักสำหรับการพัฒนาแอปพลิเคชันมือถือ
- **Ionicons (Ionic)**: ชุดไอคอนส่วนต่อประสานผู้ใช้ (UI Icons) ภายใต้ลิขสิทธิ์ MIT License
- **รูปภาพและกราฟิก (Graphic Assets)**:
  - `assets/icon.png`, `assets/android-icon-foreground.png`, `assets/splash-icon.png`, `assets/play-store-icon-512.png`, `assets/favicon.png`: ไอคอนแบรนด์ **My dividend** (Calm Mint Sprout-on-Coin)

---

## เอกสารทางกฎหมายและลิขสิทธิ์
- รายการไลบรารีโอเพนซอร์ส: [THIRD_PARTY_LICENSES.md](./THIRD_PARTY_LICENSES.md)
- นโยบายความเป็นส่วนตัว: [PRIVACY_POLICY.md](./PRIVACY_POLICY.md) | หน้าเว็บสาธารณะ: https://diahyeon.github.io/My-dividend/ (ขอลบบัญชี: [#data-deletion](https://diahyeon.github.io/My-dividend/#data-deletion))
- ลิขสิทธิ์โครงการ: เผยแพร่ภายใต้ **MIT License** — ดูรายละเอียดใน [LICENSE](./LICENSE)

Copyright (c) 2026 DiaHyeon

