import { Platform } from 'react-native';
import { getBudgetStatus } from '../db/queries';

// expo-notifications throws at import time in Expo Go (SDK 53+ removed Android
// push notifications there). Load it lazily so the rest of the app still works.
// A development build loads it normally and gets full local notifications.
let notifications = null;
let loadFailed = false;

function getNotifications() {
  if (notifications) return notifications;
  if (loadFailed) return null;

  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const mod = require('expo-notifications');
    mod.setNotificationHandler({
      handleNotification: async () => ({
        shouldShowAlert: true,
        shouldPlaySound: true,
        shouldSetBadge: false,
        shouldShowBanner: true,
        shouldShowList: true,
      }),
    });
    notifications = mod;
    return notifications;
  } catch (e) {
    console.warn('Notifications are not available in this build:', e?.message || e);
    loadFailed = true;
    return null;
  }
}

/**
 * Request notification permissions from the user
 */
export async function requestNotificationPermissions() {
  const Notifications = getNotifications();
  if (!Notifications) return false;

  const { status: existingStatus } = await Notifications.getPermissionsAsync();
  let finalStatus = existingStatus;

  if (existingStatus !== 'granted') {
    const { status } = await Notifications.requestPermissionsAsync();
    finalStatus = status;
  }

  if (finalStatus !== 'granted') {
    return false;
  }

  // Create Android notification channels
  if (Platform.OS === 'android') {
    await Notifications.setNotificationChannelAsync('budget-alerts', {
      name: 'Budget Alerts',
      importance: Notifications.AndroidImportance.HIGH,
      vibrationPattern: [0, 250, 250, 250],
      lightColor: '#FFFFFF',
    });
    await Notifications.setNotificationChannelAsync('transaction-alerts', {
      name: 'Transaction Alerts',
      importance: Notifications.AndroidImportance.DEFAULT,
      vibrationPattern: [0, 150, 100, 150],
      lightColor: '#FFFFFF',
    });
  }

  return true;
}

export async function scheduleDailyReminder() {
  const Notifications = getNotifications();
  if (!Notifications) return null;

  const scheduled = await Notifications.getAllScheduledNotificationsAsync();
  const existing = scheduled.filter((notification) => notification.content.data?.type === 'daily-reminder');

  await Promise.all(
    existing.map((notification) => Notifications.cancelScheduledNotificationAsync(notification.identifier))
  );

  return Notifications.scheduleNotificationAsync({
    content: {
      title: 'Log today\'s spending',
      body: 'Keep your expense tracker up to date in a few seconds.',
      data: { type: 'daily-reminder' },
    },
    trigger: {
      type: Notifications.SchedulableTriggerInputTypes.DAILY,
      hour: 20,
      minute: 0,
      ...(Platform.OS === 'android' && { channelId: 'budget-alerts' }),
    },
  });
}

/**
 * Check if a category's budget is nearing the limit and send notification
 * @param {object} db - SQLite database instance
 * @param {number} categoryId - Category ID to check
 * @param {string} yearMonth - Month to check (YYYY-MM)
 * @param {string} categoryName - Category name for the notification
 */
export async function checkBudgetAndNotify(db, categoryId, yearMonth, categoryName) {
  try {
    const status = await getBudgetStatus(db, categoryId, yearMonth);

    if (status.budget <= 0) return; // No budget set

    const percentage = status.percentage;

    if (percentage >= 100) {
      await scheduleNotification(
        '🚨 Budget Exceeded!',
        `You've exceeded your ${categoryName} budget! Spent ${Math.round(percentage)}% of your limit.`,
      );
    } else if (percentage >= 80) {
      await scheduleNotification(
        '⚠️ Budget Warning',
        `You've used ${Math.round(percentage)}% of your ${categoryName} budget. Consider slowing down!`,
      );
    }
  } catch (error) {
    console.error('Budget notification error:', error);
  }
}

/**
 * Schedule a local notification immediately
 */
async function scheduleNotification(title, body, channelId = 'budget-alerts') {
  const Notifications = getNotifications();
  if (!Notifications) return;

  await Notifications.scheduleNotificationAsync({
    content: {
      title,
      body,
      sound: true,
    },
    // A channel-aware trigger is delivered immediately on Android.
    trigger: Platform.OS === 'android' ? { channelId } : null,
  });
}

/**
 * Notify the user when an incoming SMS transaction is auto-recorded or flagged.
 */
export async function notifyTransactionDetected({
  type,
  amount,
  counterparty,
  bankName = 'Bank',
  currency = '₹',
  flaggedForReview = false,
}) {
  try {
    const formattedAmt = Number.isFinite(Number(amount))
      ? `${currency}${Number(amount).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
      : '';
    if (flaggedForReview) {
      await scheduleNotification(
        'Transaction Needs Review',
        `${bankName} ${formattedAmt} transaction detected and saved to your review queue.`,
        'transaction-alerts'
      );
      return;
    }

    const actionWord = type === 'credit' ? 'Received' : 'Spent';
    const party = counterparty ? ` • ${counterparty}` : '';
    await scheduleNotification(
      `Auto-detected ${type === 'credit' ? 'Income' : 'Expense'}`,
      `${actionWord} ${formattedAmt}${party} (${bankName})`,
      'transaction-alerts'
    );
  } catch {
    // Ignore notification errors so transaction storage never fails
  }
}
