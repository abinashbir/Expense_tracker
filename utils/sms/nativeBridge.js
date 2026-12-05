import { NativeEventEmitter, NativeModules, PermissionsAndroid, Platform } from 'react-native';

const { SmsTransactionModule } = NativeModules;

const isAndroidNativeAvailable = Platform.OS === 'android' && Boolean(SmsTransactionModule);

let emitter = null;
function getEmitter() {
  if (!isAndroidNativeAvailable) return null;
  if (!emitter) {
    emitter = new NativeEventEmitter(SmsTransactionModule);
  }
  return emitter;
}

export function isSmsNativeSupported() {
  return isAndroidNativeAvailable;
}

export async function getSmsPermissionStatus() {
  if (!isAndroidNativeAvailable) {
    return { readSms: false, receiveSms: false, postNotifications: false, supported: false };
  }
  const status = await SmsTransactionModule.getPermissionStatus();
  return { ...status, supported: true };
}

/**
 * Request READ_SMS and RECEIVE_SMS at runtime on Android.
 * Only call this after showing the user an explanation modal.
 */
export async function requestSmsPermissions() {
  if (Platform.OS !== 'android') {
    return { granted: false, readSms: false, receiveSms: false };
  }

  const permissions = [
    PermissionsAndroid.PERMISSIONS.READ_SMS,
    PermissionsAndroid.PERMISSIONS.RECEIVE_SMS,
  ];

  const results = await PermissionsAndroid.requestMultiple(permissions);
  const readSms = results[PermissionsAndroid.PERMISSIONS.READ_SMS] === PermissionsAndroid.RESULTS.GRANTED;
  const receiveSms = results[PermissionsAndroid.PERMISSIONS.RECEIVE_SMS] === PermissionsAndroid.RESULTS.GRANTED;

  return {
    granted: readSms && receiveSms,
    readSms,
    receiveSms,
  };
}

export async function syncNativeSmsPreferences({
  trackingEnabled = false,
  notificationsEnabled = true,
  autoRecordExpenses = true,
  autoRecordIncome = true,
}) {
  if (!isAndroidNativeAvailable) return false;
  return SmsTransactionModule.syncPreferences(
    Boolean(trackingEnabled),
    Boolean(notificationsEnabled),
    Boolean(autoRecordExpenses),
    Boolean(autoRecordIncome)
  );
}

export async function drainPendingNativeSms() {
  if (!isAndroidNativeAvailable) return [];
  const items = await SmsTransactionModule.drainPendingSms();
  return Array.isArray(items) ? items : [];
}

export async function readInboxSmsRange({ sinceTimestampMs = 0, untilTimestampMs = 0, limit = 2000 } = {}) {
  if (!isAndroidNativeAvailable) {
    return { scannedCount: 0, messages: [] };
  }
  return SmsTransactionModule.readInboxSms(sinceTimestampMs, untilTimestampMs, limit);
}

export function subscribeToIncomingSms(callback) {
  const eventEmitter = getEmitter();
  if (!eventEmitter) return () => {};
  const sub = eventEmitter.addListener('onSmsTransactionPending', callback);
  return () => sub.remove();
}
