import * as queries from '../../db/queries';
import { getCurrentMonth } from '../formatters';
import { checkBudgetAndNotify, notifyTransactionDetected } from '../notifications';
import { getDefaultEnabledBankIds } from './bankRegistry';
import { categorizeTransaction, normalizeMerchantKey } from './categorizer';
import { drainPendingNativeSms, getSmsPermissionStatus, readInboxSmsRange } from './nativeBridge';
import { parseTransactionSms } from './smsParser';

export function parseSupportedBanksSetting(rawValue) {
  try {
    const parsed = JSON.parse(rawValue || '[]');
    if (Array.isArray(parsed) && parsed.length > 0) return parsed;
  } catch {
    // fallback below
  }
  return getDefaultEnabledBankIds();
}

function buildTransactionNotes(parsed) {
  const parts = [];
  if (parsed.counterparty) parts.push(parsed.counterparty);
  if (parsed.paymentMethod) parts.push(parsed.paymentMethod);
  if (parsed.bankName) parts.push(parsed.bankName);
  return parts.join(' • ');
}

function buildIncomeSource(parsed) {
  if (parsed.counterparty) return parsed.counterparty;
  if (parsed.paymentMethod && parsed.bankName) return `${parsed.bankName} ${parsed.paymentMethod}`;
  return parsed.bankName || 'Bank Credit';
}

/**
 * Process an array of incoming SMS objects ({ sender, body, timestamp })
 * locally: parse -> deduplicate -> categorize -> record or queue for review.
 */
export async function processIncomingSmsBatch(db, smsMessages = [], options = {}) {
  const summary = {
    importedExpenses: 0,
    importedIncomes: 0,
    flaggedForReview: 0,
    duplicates: 0,
    deletedSkipped: 0,
    ignored: 0,
    unsupported: 0,
    invalid: 0,
    earliestAffectedPastMonth: null,
  };

  if (!Array.isArray(smsMessages) || smsMessages.length === 0) {
    return summary;
  }

  const settings = await queries.getSettings(db);
  if (!options.skipTrackingEnabledCheck && settings.sms_tracking_enabled !== 'true') {
    return summary;
  }

  const enabledBanks = parseSupportedBanksSetting(settings.sms_supported_banks);
  const autoRecordExpenses = settings.sms_auto_record_expenses !== 'false';
  const autoRecordIncome = settings.sms_auto_record_income !== 'false';
  const notificationsEnabled = settings.sms_notifications_enabled !== 'false';
  const currency = settings.currency || '₹';

  const [categories, merchantRules] = await Promise.all([
    queries.getAllCategories(db),
    queries.getMerchantCategoryRules(db),
  ]);

  const currentMonth = options.currentMonth || getCurrentMonth();
  let maxTimestamp = Number(settings.sms_last_processed_ts || 0);
  const seenInBatch = new Set();

  for (const sms of smsMessages) {
    const ts = Number(sms?.timestamp || 0);
    if (ts > maxTimestamp) maxTimestamp = ts;

    const parsed = parseTransactionSms(sms, enabledBanks);
    if (parsed.status === 'ignored') {
      summary.ignored += 1;
      continue;
    }
    if (parsed.status === 'unsupported') {
      summary.unsupported += 1;
      continue;
    }
    if (parsed.status !== 'parsed') {
      summary.invalid += 1;
      continue;
    }

    const batchKey = parsed.upiRef
      ? `ref:${parsed.type}:${parsed.upiRef}`
      : `fp:${parsed.smsFingerprint}`;
    if (seenInBatch.has(batchKey) || seenInBatch.has(`fp:${parsed.smsFingerprint}`)) {
      summary.duplicates += 1;
      continue;
    }
    seenInBatch.add(batchKey);
    seenInBatch.add(`fp:${parsed.smsFingerprint}`);

    if (parsed.type === 'debit' && !autoRecordExpenses && !parsed.needsReview) {
      summary.ignored += 1;
      continue;
    }
    if (parsed.type === 'credit' && !autoRecordIncome && !parsed.needsReview) {
      summary.ignored += 1;
      continue;
    }

    const dupCheck = await queries.checkSmsDuplicateStatus(db, parsed);
    if (dupCheck.status === 'deleted') {
      summary.deletedSkipped += 1;
      continue;
    }
    if (dupCheck.status === 'exact_duplicate') {
      summary.duplicates += 1;
      continue;
    }

    const catMatch = categorizeTransaction(parsed, categories, merchantRules);
    const shouldFlagForReview =
      dupCheck.status === 'possible_duplicate' || Boolean(parsed.needsReview);

    if (shouldFlagForReview) {
      const reviewReason =
        dupCheck.status === 'possible_duplicate' ? 'possible_duplicate' : parsed.reviewReason;
      await queries.upsertSmsReviewItem(db, {
        tx_type: parsed.type,
        transaction_nature: parsed.transactionNature,
        amount: parsed.amount,
        date: parsed.date,
        time: parsed.time,
        counterparty: parsed.counterparty,
        suggested_category_id: catMatch.categoryId,
        bank_name: parsed.bankName,
        account_masked: parsed.accountNumberMasked,
        payment_method: parsed.paymentMethod,
        upi_ref: parsed.upiRef,
        sms_fingerprint: parsed.smsFingerprint,
        review_reason: reviewReason,
        matched_existing_id: dupCheck.matchedId || null,
      });
      summary.flaggedForReview += 1;

      if (notificationsEnabled && options.notify !== false) {
        await notifyTransactionDetected({
          type: parsed.type,
          amount: parsed.amount,
          counterparty: parsed.counterparty,
          bankName: parsed.bankName,
          currency,
          flaggedForReview: true,
        });
      }
      continue;
    }

    const nowIso = new Date().toISOString();
    const txMonth = parsed.date.slice(0, 7);

    if (parsed.type === 'debit') {
      if (!catMatch.categoryId) {
        summary.invalid += 1;
        continue;
      }

      await queries.addExpense(
        db,
        {
          amount: parsed.amount,
          category_id: catMatch.categoryId,
          date: parsed.date,
          notes: buildTransactionNotes(parsed),
          source: 'sms',
          upi_ref: parsed.upiRef,
          bank_name: parsed.bankName,
          account_masked: parsed.accountNumberMasked,
          payment_method: parsed.paymentMethod,
          counterparty: parsed.counterparty,
          sms_fingerprint: parsed.smsFingerprint,
          import_timestamp: nowIso,
          review_status: 'approved',
        },
        { skipRolloverRecalc: true, currentMonth }
      );
      summary.importedExpenses += 1;

      if (txMonth < currentMonth) {
        if (!summary.earliestAffectedPastMonth || txMonth < summary.earliestAffectedPastMonth) {
          summary.earliestAffectedPastMonth = txMonth;
        }
      } else if (txMonth === currentMonth && notificationsEnabled && options.notify !== false) {
        await checkBudgetAndNotify(db, catMatch.categoryId, txMonth, catMatch.categoryName);
      }
    } else {
      await queries.addIncome(db, {
        amount: parsed.amount,
        date: parsed.date,
        source: buildIncomeSource(parsed),
        notes: buildTransactionNotes(parsed),
        source_type: 'sms',
        upi_ref: parsed.upiRef,
        bank_name: parsed.bankName,
        account_masked: parsed.accountNumberMasked,
        payment_method: parsed.paymentMethod,
        counterparty: parsed.counterparty,
        sms_fingerprint: parsed.smsFingerprint,
        import_timestamp: nowIso,
        review_status: 'approved',
      });
      summary.importedIncomes += 1;
    }

    if (notificationsEnabled && options.notify !== false) {
      await notifyTransactionDetected({
        type: parsed.type,
        amount: parsed.amount,
        counterparty: parsed.counterparty,
        bankName: parsed.bankName,
        currency,
        flaggedForReview: false,
      });
    }
  }

  if (summary.earliestAffectedPastMonth) {
    await queries.recalculateBudgetRollovers(db, currentMonth, summary.earliestAffectedPastMonth);
  }

  const totalRecorded = summary.importedExpenses + summary.importedIncomes;
  await queries.setSetting(db, 'sms_last_processed_ts', String(maxTimestamp));
  if (totalRecorded > 0 || summary.flaggedForReview > 0) {
    await queries.setSetting(db, 'sms_last_sync_at', new Date().toISOString());
    await queries.setSetting(
      db,
      'sms_last_sync_summary',
      `Auto-detected ${totalRecorded} transaction${totalRecorded === 1 ? '' : 's'}${summary.flaggedForReview > 0 ? `, ${summary.flaggedForReview} for review` : ''}`
    );
  }

  return summary;
}

/**
 * Drain queued background SMS from native SharedPreferences and also catch up
 * from the device inbox since last_processed_ts (bounded to 7 days on first run).
 */
export async function syncPendingAndRecentSms(db) {
  const settings = await queries.getSettings(db);
  if (settings.sms_tracking_enabled !== 'true') {
    return null;
  }

  const queued = await drainPendingNativeSms();
  let combined = [...queued];

  try {
    const perm = await getSmsPermissionStatus();
    if (perm.readSms) {
      const lastTs = Number(settings.sms_last_processed_ts || 0);
      const sevenDaysAgo = Date.now() - 7 * 24 * 60 * 60 * 1000;
      const sinceTs = lastTs > 0 ? Math.max(lastTs - 60000, sevenDaysAgo) : sevenDaysAgo;
      const inbox = await readInboxSmsRange({
        sinceTimestampMs: sinceTs,
        untilTimestampMs: Date.now(),
        limit: 300,
      });
      if (Array.isArray(inbox?.messages) && inbox.messages.length > 0) {
        combined = [...combined, ...inbox.messages];
      }
    }
  } catch {
    // Continue with whatever was drained from the broadcast queue
  }

  if (combined.length === 0) return null;
  return processIncomingSmsBatch(db, combined, { notify: true });
}

/**
 * Scan historical SMS for preview without writing to the database.
 */
export async function scanHistoricalSmsForPreview(
  db,
  { sinceTimestampMs = 0, untilTimestampMs = Date.now(), limit = 2500 } = {},
  readInboxFn = readInboxSmsRange
) {
  const [settings, categories, merchantRules] = await Promise.all([
    queries.getSettings(db),
    queries.getAllCategories(db),
    queries.getMerchantCategoryRules(db),
  ]);

  const enabledBanks = parseSupportedBanksSetting(settings.sms_supported_banks);
  const inboxResult = await readInboxFn({ sinceTimestampMs, untilTimestampMs, limit });
  const rawMessages = Array.isArray(inboxResult?.messages) ? inboxResult.messages : [];

  const counts = {
    scannedCount: inboxResult?.scannedCount ?? rawMessages.length,
    ready: 0,
    duplicates: 0,
    deleted: 0,
    flagged: 0,
    ignored: 0,
    unsupported: 0,
    invalid: 0,
  };

  const items = [];
  const seenKeys = new Set();

  for (const sms of rawMessages) {
    const parsed = parseTransactionSms(sms, enabledBanks);
    if (parsed.status === 'ignored') {
      counts.ignored += 1;
      continue;
    }
    if (parsed.status === 'unsupported') {
      counts.unsupported += 1;
      continue;
    }
    if (parsed.status !== 'parsed') {
      counts.invalid += 1;
      continue;
    }

    const batchKey = parsed.upiRef
      ? `ref:${parsed.type}:${parsed.upiRef}`
      : `fp:${parsed.smsFingerprint}`;
    const inBatchDuplicate =
      seenKeys.has(batchKey) || seenKeys.has(`fp:${parsed.smsFingerprint}`);
    seenKeys.add(batchKey);
    seenKeys.add(`fp:${parsed.smsFingerprint}`);

    const dupCheck = inBatchDuplicate
      ? { status: 'exact_duplicate', reason: 'same_scan_batch' }
      : await queries.checkSmsDuplicateStatus(db, parsed);

    const catMatch = categorizeTransaction(parsed, categories, merchantRules);
    const isSpecialNature = ['refund', 'reversal', 'self_transfer'].includes(
      parsed.transactionNature
    );

    let defaultSelected = false;
    if (dupCheck.status === 'exact_duplicate') {
      counts.duplicates += 1;
    } else if (dupCheck.status === 'deleted') {
      counts.deleted += 1;
    } else if (dupCheck.status === 'possible_duplicate' || isSpecialNature || parsed.needsReview) {
      counts.flagged += 1;
      // Missing recipient without duplicate can still be selected or deselected by user,
      // while refunds, reversals, self-transfers, and possible duplicates default to unchecked.
      defaultSelected =
        dupCheck.status === 'unique' && !isSpecialNature && parsed.reviewReason === 'missing_recipient';
    } else {
      counts.ready += 1;
      defaultSelected = true;
    }

    items.push({
      id: parsed.smsFingerprint,
      parsed,
      targetType: parsed.type === 'debit' ? 'expense' : 'income',
      amount: parsed.amount,
      date: parsed.date,
      categoryId: catMatch.categoryId,
      categoryName: catMatch.categoryName,
      notes: buildTransactionNotes(parsed),
      incomeSource: buildIncomeSource(parsed),
      duplicateStatus: dupCheck.status,
      duplicateReason: dupCheck.reason || null,
      matchedExistingId: dupCheck.matchedId || null,
      selected: defaultSelected,
      rememberMerchant: false,
    });
  }

  return { counts, items };
}

/**
 * Commit user-confirmed historical import items idempotently, updating past
 * monthly rollovers accurately without affecting current month incorrectly.
 */
export async function commitHistoricalImport(db, previewItems = [], options = {}) {
  const selectedItems = previewItems.filter((item) => item.selected);
  const currentMonth = options.currentMonth || getCurrentMonth();

  let importedExpenses = 0;
  let importedIncomes = 0;
  let skippedDuplicates = 0;
  let earliestPastMonth = null;
  const nowIso = new Date().toISOString();

  for (const item of selectedItems) {
    const parsed = item.parsed;
    const amount = Number(item.amount);
    if (!Number.isFinite(amount) || amount <= 0) continue;

    // Re-check DB idempotently before inserting
    const dupCheck = await queries.checkSmsDuplicateStatus(db, {
      ...parsed,
      type: item.targetType === 'expense' ? 'debit' : 'credit',
      amount,
      date: item.date,
    });

    if (dupCheck.status === 'exact_duplicate') {
      skippedDuplicates += 1;
      continue;
    }

    if (dupCheck.status === 'deleted') {
      // Only re-import if the user explicitly checked a previously-deleted row
      if (item.duplicateStatus !== 'deleted') {
        skippedDuplicates += 1;
        continue;
      }
      await db.runAsync(
        'DELETE FROM deleted_sms_transactions WHERE sms_fingerprint = ?',
        [parsed.smsFingerprint]
      );
    }

    if (item.targetType === 'expense') {
      if (!item.categoryId) continue;
      await queries.addExpense(
        db,
        {
          amount,
          category_id: item.categoryId,
          date: item.date,
          notes: item.notes || buildTransactionNotes(parsed),
          source: 'sms',
          upi_ref: parsed.upiRef,
          bank_name: parsed.bankName,
          account_masked: parsed.accountNumberMasked,
          payment_method: parsed.paymentMethod,
          counterparty: parsed.counterparty,
          sms_fingerprint: parsed.smsFingerprint,
          import_timestamp: nowIso,
          review_status: 'approved',
        },
        { skipRolloverRecalc: true, currentMonth }
      );
      importedExpenses += 1;

      const txMonth = item.date.slice(0, 7);
      if (txMonth < currentMonth) {
        if (!earliestPastMonth || txMonth < earliestPastMonth) {
          earliestPastMonth = txMonth;
        }
      }

      if (item.rememberMerchant && parsed.counterparty) {
        const key = normalizeMerchantKey(parsed.counterparty, parsed.vpa);
        if (key) {
          await queries.upsertMerchantCategoryRule(
            db,
            key,
            parsed.counterparty,
            item.categoryId
          );
        }
      }
    } else {
      await queries.addIncome(db, {
        amount,
        date: item.date,
        source: item.incomeSource || buildIncomeSource(parsed),
        notes: item.notes || buildTransactionNotes(parsed),
        source_type: 'sms',
        upi_ref: parsed.upiRef,
        bank_name: parsed.bankName,
        account_masked: parsed.accountNumberMasked,
        payment_method: parsed.paymentMethod,
        counterparty: parsed.counterparty,
        sms_fingerprint: parsed.smsFingerprint,
        import_timestamp: nowIso,
        review_status: 'approved',
      });
      importedIncomes += 1;
    }
  }

  if (earliestPastMonth) {
    await queries.recalculateBudgetRollovers(db, currentMonth, earliestPastMonth);
  }

  const totalImported = importedExpenses + importedIncomes;
  await queries.setSetting(db, 'sms_last_sync_at', nowIso);
  await queries.setSetting(
    db,
    'sms_last_sync_summary',
    `Imported ${totalImported} historical transaction${totalImported === 1 ? '' : 's'}${skippedDuplicates > 0 ? `, ${skippedDuplicates} duplicate skipped` : ''}`
  );

  return {
    importedExpenses,
    importedIncomes,
    totalImported,
    skippedDuplicates,
    skippedCount: previewItems.length - selectedItems.length,
  };
}

/**
 * Approve a flagged item from the Review Queue as either an expense or income.
 */
export async function approveSmsReviewItem(
  db,
  item,
  { targetType, categoryId, amount, notes, incomeSource, rememberMerchant = false } = {}
) {
  const finalAmount = Number(amount ?? item.amount);
  const finalType = targetType || (item.tx_type === 'debit' ? 'expense' : 'income');
  const nowIso = new Date().toISOString();
  const currentMonth = getCurrentMonth();

  if (finalType === 'expense') {
    await queries.addExpense(
      db,
      {
        amount: finalAmount,
        category_id: categoryId || item.suggested_category_id,
        date: item.date,
        notes: notes ?? `${item.counterparty || item.payment_method || 'SMS'} • ${item.bank_name || 'Bank'}`,
        source: 'sms',
        upi_ref: item.upi_ref,
        bank_name: item.bank_name,
        account_masked: item.account_masked,
        payment_method: item.payment_method,
        counterparty: item.counterparty,
        sms_fingerprint: item.sms_fingerprint,
        import_timestamp: nowIso,
        review_status: 'approved',
      },
      { currentMonth }
    );

    if (rememberMerchant && item.counterparty && (categoryId || item.suggested_category_id)) {
      const key = normalizeMerchantKey(item.counterparty);
      if (key) {
        await queries.upsertMerchantCategoryRule(
          db,
          key,
          item.counterparty,
          categoryId || item.suggested_category_id
        );
      }
    }
  } else {
    await queries.addIncome(db, {
      amount: finalAmount,
      date: item.date,
      source: incomeSource || item.counterparty || item.bank_name || 'Bank Credit',
      notes: notes ?? `${item.payment_method || 'SMS'} • ${item.bank_name || 'Bank'}`,
      source_type: 'sms',
      upi_ref: item.upi_ref,
      bank_name: item.bank_name,
      account_masked: item.account_masked,
      payment_method: item.payment_method,
      counterparty: item.counterparty,
      sms_fingerprint: item.sms_fingerprint,
      import_timestamp: nowIso,
      review_status: 'approved',
    });
  }

  await queries.resolveSmsReviewItem(db, item.id, 'approved');
}
