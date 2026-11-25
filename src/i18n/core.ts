import AsyncStorage from '@react-native-async-storage/async-storage';
import { th, TranslationDictionary } from './th';
import { en } from './en';

export type Language = 'th' | 'en';
export const LANGUAGE_STORAGE_KEY = '@my_dividend_language';

type LanguageListener = (lang: Language) => void;

let currentLanguage: Language = 'th';
let isInitialized = false;
const listeners = new Set<LanguageListener>();

const dictionaries: Record<Language, TranslationDictionary> = { th, en };

const SHORT_MONTHS_TH = [
  'ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.',
  'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.',
];

const SHORT_MONTHS_EN = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
];

const LONG_MONTHS_TH = [
  'มกราคม', 'กุมภาพันธ์', 'มีนาคม', 'เมษายน', 'พฤษภาคม', 'มิถุนายน',
  'กรกฎาคม', 'สิงหาคม', 'กันยายน', 'ตุลาคม', 'พฤศจิกายน', 'ธันวาคม',
];

const LONG_MONTHS_EN = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

// Initialize from AsyncStorage once on load
(async () => {
  try {
    const stored = await AsyncStorage.getItem(LANGUAGE_STORAGE_KEY);
    if (stored === 'en' || stored === 'th') {
      currentLanguage = stored;
    }
  } catch {
    // ignore in restricted/test environments
  } finally {
    isInitialized = true;
    listeners.forEach((l) => {
      try {
        l(currentLanguage);
      } catch {
        // ignore listener errors
      }
    });
  }
})();

export function getLanguage(): Language {
  return currentLanguage;
}

export async function loadSavedLanguage(): Promise<Language> {
  if (isInitialized) return currentLanguage;
  try {
    const stored = await AsyncStorage.getItem(LANGUAGE_STORAGE_KEY);
    if (stored === 'en' || stored === 'th') {
      currentLanguage = stored;
    }
  } catch {
    // ignore
  }
  isInitialized = true;
  return currentLanguage;
}

export async function setLanguage(lang: Language): Promise<void> {
  if (lang !== 'th' && lang !== 'en') return;
  currentLanguage = lang;
  isInitialized = true;
  try {
    await AsyncStorage.setItem(LANGUAGE_STORAGE_KEY, lang);
  } catch {
    // ignore
  }
  listeners.forEach((listener) => {
    try {
      listener(lang);
    } catch {
      // ignore
    }
  });
}

export function subscribeLanguage(listener: LanguageListener): () => void {
  listeners.add(listener);
  listener(currentLanguage);
  return () => {
    listeners.delete(listener);
  };
}

type NestedKeyOf<T> = {
  [K in keyof T & string]: T[K] extends readonly string[]
    ? K
    : T[K] extends object
    ? `${K}.${NestedKeyOf<T[K]>}`
    : K;
}[keyof T & string];

export type TranslationKey = NestedKeyOf<TranslationDictionary>;

export function translate(
  key: TranslationKey | string,
  params?: Record<string, string | number>,
  lang: Language = currentLanguage
): string {
  const dict = dictionaries[lang] || dictionaries.th;
  const parts = key.split('.');
  let cur: any = dict;
  for (const p of parts) {
    if (cur && typeof cur === 'object' && p in cur) {
      cur = cur[p];
    } else {
      cur = undefined;
      break;
    }
  }

  let text = typeof cur === 'string' ? cur : key;
  if (params) {
    Object.entries(params).forEach(([k, v]) => {
      text = text.replace(new RegExp(`\\{\\{${k}\\}\\}`, 'g'), String(v));
    });
  }
  return text;
}

export function getShortMonthNames(lang: Language = currentLanguage): string[] {
  return lang === 'en' ? SHORT_MONTHS_EN : SHORT_MONTHS_TH;
}

export function getLongMonthNames(lang: Language = currentLanguage): string[] {
  return lang === 'en' ? LONG_MONTHS_EN : LONG_MONTHS_TH;
}

export function getShortMonthName(monthIndex: number, lang: Language = currentLanguage): string {
  const list = getShortMonthNames(lang);
  return list[monthIndex] ?? '';
}

export function getLongMonthName(monthIndex: number, lang: Language = currentLanguage): string {
  const list = getLongMonthNames(lang);
  return list[monthIndex] ?? '';
}

export function getLocaleCode(lang: Language = currentLanguage): string {
  return lang === 'en' ? 'en-US' : 'th-TH';
}

export function formatCalendarMonthYear(date: Date, lang: Language = currentLanguage): string {
  const monthName = getLongMonthName(date.getMonth(), lang);
  const year = lang === 'en' ? date.getFullYear() : date.getFullYear() + 543;
  return `${monthName} ${year}`;
}

export function formatDisplayDate(
  dateStr?: string | null,
  lang: Language = currentLanguage
): string {
  if (!dateStr) return '-';
  const parts = dateStr.split('T')[0].split('-');
  if (parts.length !== 3) return dateStr;
  const y = parseInt(parts[0], 10);
  const m = parseInt(parts[1], 10) - 1;
  const d = parseInt(parts[2], 10);
  if (isNaN(y) || isNaN(m) || isNaN(d)) return dateStr;

  const monthName = getShortMonthName(m, lang);
  if (lang === 'en') {
    return `${monthName} ${d}, ${y}`;
  }
  return `${d} ${monthName} ${y + 543}`;
}

export function localizeFrequencyLabel(rawLabel?: string | null, lang: Language = currentLanguage): string {
  if (!rawLabel) return '';
  if (lang === 'th') return rawLabel;
  if (rawLabel.includes('Monthly') || rawLabel.includes('รายเดือน')) return en.services.freqMonthly;
  if (rawLabel.includes('Quarterly') || rawLabel.includes('ไตรมาส')) return en.services.freqQuarterly;
  if (rawLabel.includes('Semi-Annual') || rawLabel.includes('Semi-annual') || rawLabel.includes('2 ครั้ง')) return en.services.freqSemiAnnual;
  if (rawLabel.includes('ประมาณการ')) return en.services.freqAnnualEst;
  if (rawLabel.includes('Annual') || rawLabel.includes('ปีละ')) return en.services.freqAnnual;
  if (rawLabel.includes('ไม่มีประวัติ')) return en.services.freqNoHistory;
  return rawLabel;
}
