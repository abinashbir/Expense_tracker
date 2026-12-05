package com.abinashbir.ExpenseTracker.sms

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.provider.Telephony
import com.facebook.react.ReactApplication
import com.facebook.react.modules.core.DeviceEventManagerModule

class SmsBroadcastReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    if (intent.action != Telephony.Sms.Intents.SMS_RECEIVED_ACTION) return
    if (!SmsPrefsHelper.isAutoTrackingEnabled(context)) return

    val pendingResult = goAsync()
    try {
      val messages = Telephony.Sms.Intents.getMessagesFromIntent(intent) ?: return
      if (messages.isEmpty()) return

      // Concatenate multi-part SMS PDUs per sender
      val grouped = LinkedHashMap<String, Pair<StringBuilder, Long>>()
      for (sms in messages) {
        val sender = sms.originatingAddress ?: continue
        val bodyPart = sms.displayMessageBody ?: sms.messageBody ?: ""
        val ts = sms.timestampMillis
        val existing = grouped[sender]
        if (existing == null) {
          grouped[sender] = Pair(StringBuilder(bodyPart), ts)
        } else {
          existing.first.append(bodyPart)
        }
      }

      var queuedAny = false
      var lastBankLabel = "Bank"
      for ((sender, pair) in grouped) {
        val fullBody = pair.first.toString()
        val timestamp = pair.second
        if (!SmsPreFilter.isPotentialBankSms(sender, fullBody)) continue

        SmsPrefsHelper.enqueuePendingSms(context, sender, fullBody, timestamp)
        lastBankLabel = SmsPreFilter.guessBankLabel(sender, fullBody)
        queuedAny = true
      }

      if (!queuedAny) return

      val reactApp = context.applicationContext as? ReactApplication
      val reactContext = reactApp?.reactHost?.currentReactContext
      if (reactContext != null && reactContext.hasActiveReactInstance()) {
        reactContext
          .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
          .emit("onSmsTransactionPending", null)
      } else {
        SmsNotificationHelper.showBackgroundDetectionNotification(context, lastBankLabel)
      }
    } catch (_: Exception) {
      // Never crash in BroadcastReceiver on malformed PDUs
    } finally {
      pendingResult.finish()
    }
  }
}
