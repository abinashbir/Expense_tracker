import React, { createContext, useContext, useState, useEffect, useCallback } from 'react';
import { useSQLiteContext } from 'expo-sqlite';
import { CURRENCIES } from '../utils/constants';
import { getSettings, setSetting } from '../db/queries';
import { getDefaultEnabledBankIds } from '../utils/sms/bankRegistry';
import { syncNativeSmsPreferences } from '../utils/sms/nativeBridge';

const SettingsContext = createContext(null);

const DEFAULT_SMS_SETTINGS = {
  trackingEnabled: false,
  autoRecordExpenses: true,
  autoRecordIncome: true,
  notificationsEnabled: true,
  supportedBanks: getDefaultEnabledBankIds(),
  lastSyncAt: '',
  lastSyncSummary: '',
  lastProcessedTs: 0,
};

function parseSmsSettings(settings) {
  let supportedBanks = getDefaultEnabledBankIds();
  try {
    const parsed = JSON.parse(settings.sms_supported_banks || '[]');
    if (Array.isArray(parsed)) supportedBanks = parsed;
  } catch {
    // keep default
  }

  return {
    trackingEnabled: settings.sms_tracking_enabled === 'true',
    autoRecordExpenses: settings.sms_auto_record_expenses !== 'false',
    autoRecordIncome: settings.sms_auto_record_income !== 'false',
    notificationsEnabled: settings.sms_notifications_enabled !== 'false',
    supportedBanks,
    lastSyncAt: settings.sms_last_sync_at || '',
    lastSyncSummary: settings.sms_last_sync_summary || '',
    lastProcessedTs: Number(settings.sms_last_processed_ts || 0),
  };
}

export function SettingsProvider({ children }) {
  const db = useSQLiteContext();
  const [currency, setCurrencyState] = useState('₹');
  const [smsSettings, setSmsSettings] = useState(DEFAULT_SMS_SETTINGS);
  const [isLoaded, setIsLoaded] = useState(false);

  const reloadSettings = useCallback(async () => {
    try {
      const settings = await getSettings(db);
      if (settings.currency) {
        setCurrencyState(settings.currency);
      }
      const nextSms = parseSmsSettings(settings);
      setSmsSettings(nextSms);
      await syncNativeSmsPreferences({
        trackingEnabled: nextSms.trackingEnabled,
        notificationsEnabled: nextSms.notificationsEnabled,
        autoRecordExpenses: nextSms.autoRecordExpenses,
        autoRecordIncome: nextSms.autoRecordIncome,
      });
    } catch (e) {
      console.error('Failed to load settings:', e);
    }
  }, [db]);

  useEffect(() => {
    (async () => {
      await reloadSettings();
      setIsLoaded(true);
    })();
  }, [reloadSettings]);

  const setCurrency = useCallback(async (symbol) => {
    setCurrencyState(symbol);
    try {
      await setSetting(db, 'currency', symbol);
    } catch (e) {
      console.error('Failed to save currency:', e);
    }
  }, [db]);

  const updateSmsSetting = useCallback(async (key, value) => {
    const dbKeyMap = {
      trackingEnabled: 'sms_tracking_enabled',
      autoRecordExpenses: 'sms_auto_record_expenses',
      autoRecordIncome: 'sms_auto_record_income',
      notificationsEnabled: 'sms_notifications_enabled',
      supportedBanks: 'sms_supported_banks',
    };

    const dbKey = dbKeyMap[key];
    if (!dbKey) return;

    const serialized = Array.isArray(value) ? JSON.stringify(value) : String(Boolean(value));

    let nextState = null;
    setSmsSettings((prev) => {
      nextState = { ...prev, [key]: value };
      return nextState;
    });

    try {
      await setSetting(db, dbKey, serialized);
      if (nextState) {
        await syncNativeSmsPreferences({
          trackingEnabled: nextState.trackingEnabled,
          notificationsEnabled: nextState.notificationsEnabled,
          autoRecordExpenses: nextState.autoRecordExpenses,
          autoRecordIncome: nextState.autoRecordIncome,
        });
      }
    } catch (e) {
      console.error('Failed to save SMS setting:', e);
    }
  }, [db]);

  const getCurrencyInfo = useCallback(() => {
    return CURRENCIES.find((c) => c.symbol === currency) || CURRENCIES[0];
  }, [currency]);

  if (!isLoaded) return null;

  return (
    <SettingsContext.Provider
      value={{
        currency,
        setCurrency,
        getCurrencyInfo,
        smsSettings,
        updateSmsSetting,
        reloadSettings,
      }}
    >
      {children}
    </SettingsContext.Provider>
  );
}

export function useSettings() {
  const ctx = useContext(SettingsContext);
  if (!ctx) throw new Error('useSettings must be used within SettingsProvider');
  return ctx;
}
