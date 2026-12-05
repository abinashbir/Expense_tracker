package com.abinashbir.ExpenseTracker.sms

import android.Manifest
import android.content.pm.PackageManager
import android.os.Build
import android.provider.Telephony
import androidx.core.content.ContextCompat
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod

class SmsTrackingModule(reactContext: ReactApplicationContext) :
  ReactContextBaseJavaModule(reactContext) {

  override fun getName(): String = "SmsTransactionModule"

  @ReactMethod
  fun getPermissionStatus(promise: Promise) {
    try {
      val ctx = reactApplicationContext
      val readSms = ContextCompat.checkSelfPermission(
        ctx,
        Manifest.permission.READ_SMS
      ) == PackageManager.PERMISSION_GRANTED
      val receiveSms = ContextCompat.checkSelfPermission(
        ctx,
        Manifest.permission.RECEIVE_SMS
      ) == PackageManager.PERMISSION_GRANTED
      val postNotifications = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        ContextCompat.checkSelfPermission(
          ctx,
          Manifest.permission.POST_NOTIFICATIONS
        ) == PackageManager.PERMISSION_GRANTED
      } else {
        true
      }

      val map = Arguments.createMap().apply {
        putBoolean("readSms", readSms)
        putBoolean("receiveSms", receiveSms)
        putBoolean("postNotifications", postNotifications)
      }
      promise.resolve(map)
    } catch (e: Exception) {
      promise.reject("PERMISSION_CHECK_ERROR", e.message, e)
    }
  }

  @ReactMethod
  fun syncPreferences(
    trackingEnabled: Boolean,
    notificationsEnabled: Boolean,
    autoRecordExpenses: Boolean,
    autoRecordIncome: Boolean,
    promise: Promise
  ) {
    try {
      SmsPrefsHelper.setPreferences(
        reactApplicationContext,
        trackingEnabled,
        notificationsEnabled,
        autoRecordExpenses,
        autoRecordIncome
      )
      promise.resolve(true)
    } catch (e: Exception) {
      promise.reject("SYNC_PREFS_ERROR", e.message, e)
    }
  }

  @ReactMethod
  fun drainPendingSms(promise: Promise) {
    try {
      val pending = SmsPrefsHelper.drainPendingSms(reactApplicationContext)
      val result = Arguments.createArray()
      for (i in 0 until pending.length()) {
        val obj = pending.optJSONObject(i) ?: continue
        val map = Arguments.createMap().apply {
          putString("sender", obj.optString("sender", ""))
          putString("body", obj.optString("body", ""))
          putDouble("timestamp", obj.optLong("timestamp", 0L).toDouble())
        }
        result.pushMap(map)
      }
      promise.resolve(result)
    } catch (e: Exception) {
      promise.reject("DRAIN_PENDING_ERROR", e.message, e)
    }
  }

  @ReactMethod
  fun readInboxSms(
    sinceTimestampMs: Double,
    untilTimestampMs: Double,
    limit: Int,
    promise: Promise
  ) {
    try {
      val ctx = reactApplicationContext
      val hasPermission = ContextCompat.checkSelfPermission(
        ctx,
        Manifest.permission.READ_SMS
      ) == PackageManager.PERMISSION_GRANTED
      if (!hasPermission) {
        promise.reject("PERMISSION_DENIED", "READ_SMS permission is not granted")
        return
      }

      val since = sinceTimestampMs.toLong().coerceAtLeast(0L)
      val until = if (untilTimestampMs > 0) untilTimestampMs.toLong() else System.currentTimeMillis()
      val maxItems = limit.coerceIn(1, 5000)

      val projection = arrayOf(
        Telephony.Sms._ID,
        Telephony.Sms.ADDRESS,
        Telephony.Sms.BODY,
        Telephony.Sms.DATE
      )
      val selection = "${Telephony.Sms.DATE} >= ? AND ${Telephony.Sms.DATE} <= ?"
      val selectionArgs = arrayOf(since.toString(), until.toString())
      val sortOrder = "${Telephony.Sms.DATE} DESC"

      val results = Arguments.createArray()
      var scannedCount = 0

      ctx.contentResolver.query(
        Telephony.Sms.Inbox.CONTENT_URI,
        projection,
        selection,
        selectionArgs,
        sortOrder
      )?.use { cursor ->
        val addrIdx = cursor.getColumnIndex(Telephony.Sms.ADDRESS)
        val bodyIdx = cursor.getColumnIndex(Telephony.Sms.BODY)
        val dateIdx = cursor.getColumnIndex(Telephony.Sms.DATE)

        while (cursor.moveToNext() && scannedCount < maxItems) {
          scannedCount += 1
          val sender = if (addrIdx >= 0) cursor.getString(addrIdx) ?: "" else ""
          val body = if (bodyIdx >= 0) cursor.getString(bodyIdx) ?: "" else ""
          val dateMs = if (dateIdx >= 0) cursor.getLong(dateIdx) else 0L

          // Pre-filter OTPs and personal conversations before crossing the JS bridge
          if (!SmsPreFilter.isPotentialBankSms(sender, body)) continue

          val map = Arguments.createMap().apply {
            putString("sender", sender)
            putString("body", body)
            putDouble("timestamp", dateMs.toDouble())
          }
          results.pushMap(map)
        }
      }

      val payload = Arguments.createMap().apply {
        putInt("scannedCount", scannedCount)
        putArray("messages", results)
      }
      promise.resolve(payload)
    } catch (e: SecurityException) {
      promise.reject("PERMISSION_DENIED", e.message, e)
    } catch (e: Exception) {
      promise.reject("READ_SMS_ERROR", e.message, e)
    }
  }

  @ReactMethod
  fun addListener(eventName: String) {
    // Required by React Native NativeEventEmitter
  }

  @ReactMethod
  fun removeListeners(count: Int) {
    // Required by React Native NativeEventEmitter
  }
}
