import { findMatchingBankParser, getDefaultEnabledBankIds } from './bankRegistry';
import { computeSmsFingerprint } from './fingerprint';
import { isIgnoredNonTransactionSms } from './sbiParser';

/**
 * Parse a single SMS message safely without throwing on malformed data.
 * Never logs or persists raw SMS bodies.
 */
export function parseTransactionSms(sms, enabledBankIds = getDefaultEnabledBankIds()) {
  try {
    if (!sms || typeof sms !== 'object') {
      return { status: 'invalid', reason: 'malformed_input', smsFingerprint: null };
    }

    const sender = typeof sms.sender === 'string' ? sms.sender : String(sms.address || '');
    const body = typeof sms.body === 'string' ? sms.body : '';
    const timestamp = Number(sms.timestamp || sms.date || 0);
    const smsFingerprint = computeSmsFingerprint({ sender, body, timestamp });

    if (!body.trim()) {
      return { status: 'ignored', reason: 'empty', smsFingerprint };
    }

    const ignoreCheck = isIgnoredNonTransactionSms(body);
    if (ignoreCheck.ignored) {
      return {
        status: 'ignored',
        reason: ignoreCheck.reason,
        txStatus: ignoreCheck.txStatus || 'ignored',
        smsFingerprint,
      };
    }

    const match = findMatchingBankParser(sender, body, enabledBankIds);
    if (!match) {
      return {
        status: 'unsupported',
        reason: 'unsupported_bank_or_format',
        smsFingerprint,
      };
    }

    if (!match.enabled) {
      return {
        status: 'ignored',
        reason: 'bank_disabled',
        bankName: match.bank.shortName,
        smsFingerprint,
      };
    }

    return match.bank.parser({
      sender,
      body,
      timestamp,
      smsFingerprint,
    });
  } catch {
    return {
      status: 'invalid',
      reason: 'parse_error',
      smsFingerprint: null,
    };
  }
}
