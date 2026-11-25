import React, { createContext, useContext, useState, useEffect, useCallback } from 'react';
import {
  Language,
  TranslationKey,
  getLanguage,
  loadSavedLanguage,
  setLanguage as setCoreLanguage,
  subscribeLanguage,
  translate,
  getShortMonthNames,
  getLongMonthNames,
  getShortMonthName,
  getLongMonthName,
  getLocaleCode,
  formatCalendarMonthYear,
  formatDisplayDate,
  localizeFrequencyLabel,
} from './core';
import { th, TranslationDictionary } from './th';
import { en } from './en';

interface LanguageContextValue {
  language: Language;
  setLanguage: (lang: Language) => Promise<void>;
  t: (key: TranslationKey | string, params?: Record<string, string | number>) => string;
  dict: TranslationDictionary;
}

const LanguageContext = createContext<LanguageContextValue>({
  language: 'th',
  setLanguage: setCoreLanguage,
  t: (key, params) => translate(key, params, 'th'),
  dict: th,
});

export const LanguageProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [language, setLanguageState] = useState<Language>(getLanguage());

  useEffect(() => {
    const unsubscribe = subscribeLanguage((lang) => {
      setLanguageState(lang);
    });
    return unsubscribe;
  }, []);

  const handleSetLanguage = useCallback(async (lang: Language) => {
    await setCoreLanguage(lang);
  }, []);

  const t = useCallback(
    (key: TranslationKey | string, params?: Record<string, string | number>) => {
      return translate(key, params, language);
    },
    [language]
  );

  const dict = language === 'en' ? en : th;

  return (
    <LanguageContext.Provider value={{ language, setLanguage: handleSetLanguage, t, dict }}>
      {children}
    </LanguageContext.Provider>
  );
};

export function useTranslation() {
  return useContext(LanguageContext);
}

export {
  Language,
  TranslationKey,
  getLanguage,
  loadSavedLanguage,
  setCoreLanguage as setLanguage,
  subscribeLanguage,
  translate,
  getShortMonthNames,
  getLongMonthNames,
  getShortMonthName,
  getLongMonthName,
  getLocaleCode,
  formatCalendarMonthYear,
  formatDisplayDate,
  localizeFrequencyLabel,
};
