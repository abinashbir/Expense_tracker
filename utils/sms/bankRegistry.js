import { isSbiSms, parseSbiSms } from './sbiParser';

/**
 * Extensible bank registry.
 * To support an additional Indian bank, add an entry with:
 * - id: stable identifier stored in settings
 * - name: display name
 * - shortName: concise bank code used on transactions
 * - enabledByDefault: boolean
 * - supportedFormats: human-readable list shown in Settings -> Supported Banks
 * - matcher(sender, body): boolean
 * - parser(sms): parsed transaction result
 */
export const BANK_PARSERS = [
  {
    id: 'SBI',
    name: 'State Bank of India',
    shortName: 'SBI',
    enabledByDefault: true,
    supportedFormats: [
      'UPI debit & credit alerts (GPay, PhonePe, Paytm, BHIM, Samsung Wallet)',
      'YONO / NetBanking & account transfers',
      'SBI Debit Card & ATM spends',
      'UPI refunds, reversals & failed transaction filtering',
    ],
    matcher: isSbiSms,
    parser: parseSbiSms,
  },
];

export function getSupportedBanks() {
  return BANK_PARSERS.map(({ id, name, shortName, enabledByDefault, supportedFormats }) => ({
    id,
    name,
    shortName,
    enabledByDefault,
    supportedFormats,
  }));
}

export function getDefaultEnabledBankIds() {
  return BANK_PARSERS.filter((b) => b.enabledByDefault).map((b) => b.id);
}

export function findMatchingBankParser(sender, body, enabledBankIds = getDefaultEnabledBankIds()) {
  const enabledSet = new Set(enabledBankIds);
  for (const bank of BANK_PARSERS) {
    if (bank.matcher(sender, body)) {
      return { bank, enabled: enabledSet.has(bank.id) };
    }
  }
  return null;
}
