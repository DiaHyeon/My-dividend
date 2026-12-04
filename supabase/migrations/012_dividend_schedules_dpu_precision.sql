-- Migration: 012_dividend_schedules_dpu_precision.sql
-- เพิ่มความละเอียดทศนิยมของคอลัมน์ dividend_schedules.dpu เป็น NUMERIC(15, 6)
-- เพื่อรองรับอัตราดอกเบี้ยเงินฝากรายเดือน (เช่น 1.50% / 12 = 0.001250) โดยไม่เกิดการปัดเศษคลาดเคลื่อนจากการถูกตัดเป็น 4 ตำแหน่ง

ALTER TABLE public.dividend_schedules
  ALTER COLUMN dpu TYPE NUMERIC(15, 6);
