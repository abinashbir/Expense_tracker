/**
 * SBI (State Bank of India) SMS parsing rules.
 * Handles UPI (GPay, PhonePe, Paytm, BHIM, Samsung Wallet, YONO),
 * Debit Card, IMPS/NEFT/Transfer, Refunds/Reversals, and Self-Transfers.
 */

const MONTHS = {
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  may: 5,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  sept: 9,
  oct: 10,
  nov: 11,
  dec: 12,
};

const MAX_REASONABLE_AMOUNT = 100000000; // 10 crore safeguard against parsing reference numbers as amounts

const SBI_SENDER_REGEX = /^(?:[A-Z]{2}-)?(?:SBI[A-Z0-9]*|[A-Z0-9]*SBI)$/i;

const OTP_OR_SECURITY_REGEX =
  /\b(?:otp|one[\s-]*time[\s-]*password|verification\s*code|cvv|mpin|pin\s+is|do\s+not\s+share)\b/i;

const FAILED_OR_PENDING_REGEX =
  /\b(?:failed|failure|declined|unsuccessful|rejected|timed\s*out|timeout|pending|initiated|in\s+progress|could\s+not\s+be\s+processed|unable\s+to\s+process|insufficient\s+(?:funds|balance)|collect\s+request|has\s+requested\s+(?:money|rs|inr)|payment\s+request|mandate\s+(?:created|paused|revoked))\b/i;

const PROMO_REGEX =
  /\b(?:pre-?approved|loan\s+offer|apply\s+now|cashback\s+offer|win\s+(?:upto|up\s+to)|congratulations|emi\s+available|credit\s+card\s+offer|upgrade\s+now|limited\s+period)\b/i;

const REFUND_OR_REVERSAL_REGEX =
  /\b(?:refund|refunded|reversal|reversed|reversing|chargeback|failed\s+upi\s+txn)\b/i;

const SELF_TRANSFER_REGEX =
  /\b(?:self[\s-]*transfer|own\s+a\/?c|own\s+account|trf\s+to\s+self|transfer\s+to\s+self|from\s+self|to\s+self\s+a\/?c)\b/i;

export function isSbiSms(sender = '', body = '') {
  const cleanSender = String(sender || '').trim();
  const cleanBody = String(body || '');
  if (SBI_SENDER_REGEX.test(cleanSender)) return true;

  // Fallback for forwarded/testing messages where sender ID is non-standard
  // but the message clearly identifies SBI and contains bank transaction terms.
  const mentionsSbi =
    /(?:^|[\s\-–(])(?:SBI|State\s+Bank\s+of\s+India)(?:$|[\s.)])/i.test(cleanBody);
  const hasOtherBankSignature =
    /\b(?:HDFC|ICICI|AXIS\s*BANK|KOTAK|PNB|BOB|CANARA|INDUSIND|YES\s*BANK|IDFC)\b/i.test(cleanBody) ||
    /^(?:[A-Z]{2}-)?(?:HDFC|ICICI|AXIS|KOTAK|PNB|BOB|INDUS|YESBNK|IDFC)/i.test(cleanSender);

  return mentionsSbi && !hasOtherBankSignature;
}

export function isIgnoredNonTransactionSms(body = '') {
  const text = String(body || '');
  if (!text.trim()) return { ignored: true, reason: 'empty' };
  if (OTP_OR_SECURITY_REGEX.test(text)) {
    return { ignored: true, reason: 'otp' };
  }

  // Completed refunds/reversals often mention "failed UPI txn" as the reason for
  // the credit; do not drop them as failed payments when the account was credited.
  const isCompletedRefundOrReversal =
    REFUND_OR_REVERSAL_REGEX.test(text) &&
    /\b(?:credited|refunded|reversed)\b/i.test(text) &&
    !/\b(?:refund|reversal)\s+(?:has\s+)?(?:failed|declined|pending)\b/i.test(text);

  if (!isCompletedRefundOrReversal && FAILED_OR_PENDING_REGEX.test(text)) {
    const isPending = /\b(?:pending|initiated|in\s+progress|request|mandate)\b/i.test(text);
    return {
      ignored: true,
      reason: isPending ? 'pending' : 'failed',
      txStatus: isPending ? 'pending' : 'failed',
    };
  }
  const hasDebitOrCredit =
    /\b(?:debited|debit|credited|credit|spent|withdrawn|deposited|paid)\b/i.test(text);
  if (PROMO_REGEX.test(text) && !hasDebitOrCredit) {
    return { ignored: true, reason: 'promotional' };
  }
  return { ignored: false };
}

function toIsoDate(year, month, day) {
  if (!year || !month || !day) return null;
  const fullYear = year < 100 ? 2000 + year : year;
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const dt = new Date(fullYear, month - 1, day);
  if (
    dt.getFullYear() !== fullYear ||
    dt.getMonth() !== month - 1 ||
    dt.getDate() !== day
  ) {
    return null;
  }
  return `${fullYear}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function timestampToIsoDateAndTime(timestamp) {
  const ts = Number(timestamp);
  const dt = Number.isFinite(ts) && ts > 0 ? new Date(ts) : new Date();
  const date = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
  const time = `${String(dt.getHours()).padStart(2, '0')}:${String(dt.getMinutes()).padStart(2, '0')}:${String(dt.getSeconds()).padStart(2, '0')}`;
  return { date, time };
}

export function extractDateAndTime(body = '', smsTimestamp = 0) {
  const text = String(body || '');
  let parsedDate = null;
  let dateSource = 'sms_timestamp';

  // 1. DDMonYY or DDMonYYYY (e.g. 05Dec26, 05 Dec 2026)
  const monTextMatch = text.match(
    /\b(\d{1,2})[\s-]*(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*[\s,-]*(\d{2,4})\b/i
  );
  if (monTextMatch) {
    const day = parseInt(monTextMatch[1], 10);
    const month = MONTHS[monTextMatch[2].toLowerCase()];
    const year = parseInt(monTextMatch[3], 10);
    parsedDate = toIsoDate(year, month, day);
    if (parsedDate) dateSource = 'sms_body';
  }

  // 2. YYYY-MM-DD
  if (!parsedDate) {
    const isoMatch = text.match(/\b(20\d{2})[-/](\d{1,2})[-/](\d{1,2})\b/);
    if (isoMatch) {
      parsedDate = toIsoDate(
        parseInt(isoMatch[1], 10),
        parseInt(isoMatch[2], 10),
        parseInt(isoMatch[3], 10)
      );
      if (parsedDate) dateSource = 'sms_body';
    }
  }

  // 3. DD-MM-YY or DD/MM/YYYY or DD-MM-YYYY
  if (!parsedDate) {
    const dmyMatch = text.match(/\b(\d{1,2})[-/](\d{1,2})[-/](\d{2,4})\b/);
    if (dmyMatch) {
      parsedDate = toIsoDate(
        parseInt(dmyMatch[3], 10),
        parseInt(dmyMatch[2], 10),
        parseInt(dmyMatch[1], 10)
      );
      if (parsedDate) dateSource = 'sms_body';
    }
  }

  // Extract optional time (HH:mm:ss or hh:mm AM/PM)
  let parsedTime = null;
  const timeMatch = text.match(/\b(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?\b/i);
  if (timeMatch) {
    let hour = parseInt(timeMatch[1], 10);
    const minute = parseInt(timeMatch[2], 10);
    const second = timeMatch[3] ? parseInt(timeMatch[3], 10) : 0;
    const meridiem = timeMatch[4]?.toUpperCase();
    if (meridiem === 'PM' && hour < 12) hour += 12;
    if (meridiem === 'AM' && hour === 12) hour = 0;
    if (hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59 && second >= 0 && second <= 59) {
      parsedTime = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:${String(second).padStart(2, '0')}`;
    }
  }

  const fallback = timestampToIsoDateAndTime(smsTimestamp);
  return {
    date: parsedDate || fallback.date,
    time: parsedTime || (Number(smsTimestamp) > 0 ? fallback.time : null),
    dateSource,
  };
}

export function extractAmount(body = '') {
  // Strip available balance clauses so balance is never confused with txn amount
  const cleaned = String(body || '')
    .replace(/(?:avl\.?|avail(?:able)?)\s*bal(?:ance)?[^.;\n]*/gi, '')
    .replace(/\bbal(?:ance)?\s*(?:is|:)?\s*(?:rs\.?|inr|₹)?\s*[\d,.]+/gi, '');

  const patterns = [
    /(?:rs\.?|inr|₹)\s*([0-9,]+(?:\.[0-9]{1,2})?)/i,
    /(?:debited|credited|debit|credit)\s+(?:by|with|for|of)\s+(?:rs\.?|inr|₹)?\s*([0-9,]+(?:\.[0-9]{1,2})?)/i,
    /\b([0-9,]+(?:\.[0-9]{1,2})?)\s+(?:has\s+been\s+)?(?:debited|credited)\b/i,
  ];

  for (const regex of patterns) {
    const match = cleaned.match(regex);
    if (match?.[1]) {
      const numeric = Number.parseFloat(match[1].replace(/,/g, ''));
      if (Number.isFinite(numeric) && numeric > 0 && numeric <= MAX_REASONABLE_AMOUNT) {
        return Math.round(numeric * 100) / 100;
      }
      return null;
    }
  }

  return null;
}

export function extractTransactionType(body = '') {
  const text = String(body || '');
  // Remove trailing "MERCHANT credited" when the SMS is clearly describing a user account debit
  const hasAccountDebit =
    /(?:a\/?c|account|card)\s*[^\n.;]*?\b(?:debited|debit|spent|withdrawn)\b/i.test(text) ||
    /\bdebited\s+(?:by|from|for)\b/i.test(text) ||
    /\bhas\s+a\s+debit\b/i.test(text) ||
    /\bspent\s+on\s+your\b/i.test(text) ||
    /\bThank\s+you\s+for\s+using\b/i.test(text) ||
    /\bUPI\/DR\//i.test(text);

  const hasAccountCredit =
    /(?:a\/?c|account)\s*[^\n.;]*?\b(?:credited|deposited)\b/i.test(text) ||
    /\b(?:is|has\s+been)\s+credited\b/i.test(text) ||
    /\bcredited\s+(?:by|with|to)\b/i.test(text) ||
    /\b(?:reversed|refunded)\s+to\s+(?:your\s+)?a\/?c\b/i.test(text) ||
    /\bUPI\/CR\//i.test(text);

  if (hasAccountDebit && !hasAccountCredit) return 'debit';
  if (hasAccountCredit && !hasAccountDebit) return 'credit';

  // Tie-breaker based on earlier occurrence in text
  const debitIdx = text.search(/\b(?:debited|debit|spent|withdrawn)\b/i);
  const creditIdx = text.search(/\b(?:credited|credit|deposited|refunded|reversed)\b/i);
  if (debitIdx !== -1 && (creditIdx === -1 || debitIdx < creditIdx)) return 'debit';
  if (creditIdx !== -1) return 'credit';

  return null;
}

export function extractUpiRef(body = '') {
  const text = String(body || '');
  const patterns = [
    /\bUPI\/(?:DR|CR)\/(\d{9,18})\b/i,
    /\b(?:UPI\s*Ref(?:\s*No)?|Ref(?:\s*No)?|Refno|RRN|UTR)\s*[:.#-]?\s*(\d{9,18})\b/i,
    /\bUPI\s*[:#-]\s*(\d{9,18})\b/i,
  ];
  for (const regex of patterns) {
    const match = text.match(regex);
    if (match?.[1]) return match[1].trim();
  }
  return null;
}

export function extractAccountMasked(body = '') {
  const text = String(body || '');
  const patterns = [
    /\b(?:A\/?C|Account)\s*(?:No\.?)?\s*([X*x]+\d{3,6}|\d{0,2}[X*x]+\d{3,6})\b/i,
    /\b(?:Card)\s*(?:ending(?:\s+with)?|No\.?)?\s*([X*x]*\d{4})\b/i,
  ];
  for (const regex of patterns) {
    const match = text.match(regex);
    if (match?.[1]) {
      const raw = match[1].toUpperCase().replace(/\*/g, 'X');
      const last4 = raw.match(/(\d{3,6})$/)?.[1];
      return last4 ? `X${last4}` : raw;
    }
  }
  return null;
}

export function extractPaymentMethod(body = '') {
  const text = String(body || '');
  if (/\bUPI\b|@[a-z0-9._-]+/i.test(text)) return 'UPI';
  if (/\b(?:Debit\s+Card|Credit\s+Card|ATM\s+Card|POS)\b/i.test(text)) return 'Card';
  if (/\bATM\b/i.test(text)) return 'ATM';
  if (/\bIMPS\b/i.test(text)) return 'IMPS';
  if (/\bNEFT\b/i.test(text)) return 'NEFT';
  if (/\bRTGS\b/i.test(text)) return 'RTGS';
  if (/\bYONO|NetBanking|INB\b/i.test(text)) return 'NetBanking';
  return 'Transfer';
}

function cleanCounterparty(raw = '') {
  const cleaned = String(raw || '')
    .replace(/\b(?:Ref(?:\s*No)?|Refno|UPI\s*Ref|RRN|UTR|Avl\s*Bal|If\s+not|Call)\b.*$/i, '')
    .replace(/\bcredited\b.*$/i, '')
    .replace(/[.;:,()\s-]+$/g, '')
    .replace(/^[.;:,()\s-]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned || cleaned.length < 2) return null;
  if (/^(?:UPI|SBI|INR|RS|REF|NO|DATE|ON|TO|FROM|A\/C|ACCOUNT)$/i.test(cleaned)) return null;
  return cleaned;
}

export function extractCounterparty(body = '') {
  const text = String(body || '');
  const vpaMatch = text.match(/\b([a-zA-Z0-9._-]+@[a-zA-Z0-9.-]+)\b/);
  const vpa = vpaMatch?.[1] || null;

  const patterns = [
    // UPI/DR/123456789012/MERCHANT NAME
    /\bUPI\/(?:DR|CR)\/\d+\/([A-Za-z0-9 &._@-]{2,60}?)(?:\.|;|\s+Avl|\s+-?SBI|$)/i,
    // trf to ZOMATO Refno ... / transfer to SWIGGY MEDIA Ref No ...
    /\b(?:trf\s+to|transfer\s+to|paid\s+to|sent\s+to)\s+([A-Za-z0-9 &._@-]{2,60}?)(?=\s+(?:Ref|Refno|UPI|on\s+\d|Avl|If\s+not|-?SBI)|[.;]|$)/i,
    // to VPA merchant@okicici
    /\bto\s+VPA\s+([a-zA-Z0-9._-]+@[a-zA-Z0-9.-]+)/i,
    // via UPI to AMAZON PAY.
    /\bvia\s+UPI\s+to\s+([A-Za-z0-9 &._@-]{2,60}?)(?=\s*(?:\.|Ref|UPI|Avl|-?SBI|$))/i,
    // ; MERCHANT NAME credited.
    /;\s*([A-Za-z0-9 &._@-]{2,60}?)\s+credited\b/i,
    // Card spend: at UBER INDIA on 05-12-2026
    /\bat\s+([A-Za-z0-9 &._'-]{2,60}?)\s+on\s+\d{1,2}[-/]\d{1,2}[-/]\d{2,4}/i,
    // Credit from: transfer from RAHUL SHARMA Ref No ... / by UPI from john@oksbi
    /\b(?:transfer\s+from|by\s+UPI\s+from|UPI\s+from|from)\s+([A-Za-z0-9 &._@-]{2,60}?)(?=\s+(?:Ref|Refno|UPI|\(UPI|on\s+\d|Avl|-?SBI)|[.;()]|$)/i,
  ];

  for (const regex of patterns) {
    const match = text.match(regex);
    if (match?.[1]) {
      const cleaned = cleanCounterparty(match[1]);
      if (cleaned) {
        return { counterparty: cleaned, vpa };
      }
    }
  }

  if (vpa) {
    return { counterparty: vpa, vpa };
  }

  return { counterparty: null, vpa: null };
}

/**
 * Parse an SBI transaction SMS into normalized structured metadata.
 */
export function parseSbiSms({ sender = '', body = '', timestamp = 0, smsFingerprint }) {
  const ignoreCheck = isIgnoredNonTransactionSms(body);
  if (ignoreCheck.ignored) {
    return {
      status: 'ignored',
      reason: ignoreCheck.reason,
      txStatus: ignoreCheck.txStatus || 'ignored',
      bankName: 'SBI',
      smsFingerprint,
    };
  }

  const type = extractTransactionType(body);
  const amount = extractAmount(body);

  if (!type) {
    return {
      status: 'unsupported',
      reason: 'unrecognized_sbi_template',
      bankName: 'SBI',
      smsFingerprint,
    };
  }

  if (amount === null) {
    return {
      status: 'invalid',
      reason: 'invalid_amount',
      bankName: 'SBI',
      smsFingerprint,
    };
  }

  const { date, time, dateSource } = extractDateAndTime(body, timestamp);
  const upiRef = extractUpiRef(body);
  const accountNumberMasked = extractAccountMasked(body);
  const paymentMethod = extractPaymentMethod(body);
  const { counterparty, vpa } = extractCounterparty(body);

  const isRefundOrReversal = REFUND_OR_REVERSAL_REGEX.test(body);
  const isSelfTransfer = SELF_TRANSFER_REGEX.test(body);

  let transactionNature = type === 'debit' ? 'expense' : 'income';
  let needsReview = false;
  let reviewReason = null;

  if (isSelfTransfer) {
    transactionNature = 'self_transfer';
    needsReview = true;
    reviewReason = 'self_transfer';
  } else if (isRefundOrReversal) {
    transactionNature = /\breversal|reversed|reversing\b/i.test(body) ? 'reversal' : 'refund';
    needsReview = true;
    reviewReason = transactionNature;
  } else if (!counterparty) {
    needsReview = true;
    reviewReason = 'missing_recipient';
  }

  return {
    status: 'parsed',
    txStatus: 'success',
    transactionNature,
    amount,
    type,
    counterparty,
    vpa,
    date,
    time,
    dateSource,
    bankName: 'SBI',
    upiRef,
    paymentMethod,
    accountNumberMasked,
    smsFingerprint,
    needsReview,
    reviewReason,
  };
}
