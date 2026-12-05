package com.abinashbir.ExpenseTracker.sms

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import java.security.MessageDigest

object SmsPrefsHelper {
  private const val PREFS_NAME = "sms_tracking_prefs"
  private const val KEY_AUTO_TRACKING = "auto_tracking_enabled"
  private const val KEY_NOTIFICATIONS = "notifications_enabled"
  private const val KEY_AUTO_EXPENSES = "auto_record_expenses"
  private const val KEY_AUTO_INCOME = "auto_record_income"
  private const val KEY_PENDING_QUEUE = "pending_sms_queue"
  private const val MAX_PENDING_ITEMS = 100

  private fun prefs(context: Context) =
    context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

  fun isAutoTrackingEnabled(context: Context): Boolean =
    prefs(context).getBoolean(KEY_AUTO_TRACKING, false)

  fun isNotificationsEnabled(context: Context): Boolean =
    prefs(context).getBoolean(KEY_NOTIFICATIONS, true)

  fun setPreferences(
    context: Context,
    trackingEnabled: Boolean,
    notificationsEnabled: Boolean,
    autoRecordExpenses: Boolean,
    autoRecordIncome: Boolean
  ) {
    prefs(context).edit()
      .putBoolean(KEY_AUTO_TRACKING, trackingEnabled)
      .putBoolean(KEY_NOTIFICATIONS, notificationsEnabled)
      .putBoolean(KEY_AUTO_EXPENSES, autoRecordExpenses)
      .putBoolean(KEY_AUTO_INCOME, autoRecordIncome)
      .apply()
  }

  @Synchronized
  fun enqueuePendingSms(context: Context, sender: String, body: String, timestamp: Long) {
    val raw = prefs(context).getString(KEY_PENDING_QUEUE, "[]") ?: "[]"
    val array = try {
      JSONArray(raw)
    } catch (_: Exception) {
      JSONArray()
    }

    val dedupeKey = quickHash("${sender.trim().uppercase()}|${timestamp / 60000}|${body.trim()}")
    for (i in 0 until array.length()) {
      val existing = array.optJSONObject(i)
      if (existing?.optString("key") == dedupeKey) {
        return
      }
    }

    val item = JSONObject().apply {
      put("key", dedupeKey)
      put("sender", sender)
      put("body", body)
      put("timestamp", timestamp)
    }
    array.put(item)

    // Cap pending buffer so storage stays bounded
    val bounded = if (array.length() > MAX_PENDING_ITEMS) {
      val trimmed = JSONArray()
      for (i in (array.length() - MAX_PENDING_ITEMS) until array.length()) {
        trimmed.put(array.get(i))
      }
      trimmed
    } else {
      array
    }

    prefs(context).edit().putString(KEY_PENDING_QUEUE, bounded.toString()).apply()
  }

  @Synchronized
  fun drainPendingSms(context: Context): JSONArray {
    val raw = prefs(context).getString(KEY_PENDING_QUEUE, "[]") ?: "[]"
    prefs(context).edit().remove(KEY_PENDING_QUEUE).apply()
    return try {
      JSONArray(raw)
    } catch (_: Exception) {
      JSONArray()
    }
  }

  private fun quickHash(input: String): String {
    val digest = MessageDigest.getInstance("SHA-256").digest(input.toByteArray(Charsets.UTF_8))
    return digest.joinToString("") { "%02x".format(it) }
  }
}

object SmsPreFilter {
  private val OTP_REGEX = Regex(
    "\\b(?:otp|one[\\s-]*time[\\s-]*password|verification\\s*code|cvv|mpin|pin\\s+is|do\\s+not\\s+share)\\b",
    RegexOption.IGNORE_CASE
  )
  private val FINANCIAL_ACTION_REGEX = Regex(
    "\\b(?:debited|debit|credited|credit|spent|withdrawn|deposited|reversed|refunded|upi/dr|upi/cr)\\b",
    RegexOption.IGNORE_CASE
  )
  private val ACCOUNT_OR_CURRENCY_REGEX = Regex(
    "(?:rs\\.?|inr|₹|a/?c|account|card|upi|refno|ref\\s*no)",
    RegexOption.IGNORE_CASE
  )
  private val PERSONAL_PHONE_SENDER_REGEX = Regex("^\\+?\\d{10,15}$")

  /**
   * Fast privacy filter in native code so OTPs, personal conversations, and
   * non-financial messages are never queued or sent across the bridge.
   */
  fun isPotentialBankSms(sender: String?, body: String?): Boolean {
    val cleanSender = sender?.trim().orEmpty()
    val cleanBody = body?.trim().orEmpty()
    if (cleanBody.isEmpty()) return false
    if (PERSONAL_PHONE_SENDER_REGEX.matches(cleanSender)) return false
    if (OTP_REGEX.containsMatchIn(cleanBody)) return false
    return FINANCIAL_ACTION_REGEX.containsMatchIn(cleanBody) &&
      ACCOUNT_OR_CURRENCY_REGEX.containsMatchIn(cleanBody)
  }

  fun guessBankLabel(sender: String?, body: String?): String {
    val combined = "${sender.orEmpty()} ${body.orEmpty()}".uppercase()
    return if (combined.contains("SBI") || combined.contains("STATE BANK OF INDIA")) {
      "SBI"
    } else {
      "Bank"
    }
  }
}
