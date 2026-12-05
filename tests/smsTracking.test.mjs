import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import { migrateDbIfNeeded } from '../db/database.js';
import * as queries from '../db/queries.js';
import { categorizeTransaction } from '../utils/sms/categorizer.js';
import { parseTransactionSms } from '../utils/sms/smsParser.js';
import {
  approveSmsReviewItem,
  commitHistoricalImport,
  processIncomingSmsBatch,
  scanHistoricalSmsForPreview,
} from '../utils/sms/smsSync.js';

/**
 * Wraps Node's built-in DatabaseSync with the async API used by expo-sqlite.
 */
function createTestDb() {
  const sqlite = new DatabaseSync(':memory:');
  let txDepth = 0;

  const wrapper = {
    async execAsync(sql) {
      sqlite.exec(sql);
    },
    async runAsync(sql, params = []) {
      const stmt = sqlite.prepare(sql);
      const info = stmt.run(...params);
      return {
        lastInsertRowId: Number(info.lastInsertRowid ?? info.lastInsertRowId),
        changes: Number(info.changes),
      };
    },
    async getFirstAsync(sql, params = []) {
      const stmt = sqlite.prepare(sql);
      return stmt.get(...params) ?? null;
    },
    async getAllAsync(sql, params = []) {
      const stmt = sqlite.prepare(sql);
      return stmt.all(...params);
    },
    async withExclusiveTransactionAsync(fn) {
      if (txDepth > 0) {
        return fn(wrapper);
      }
      txDepth += 1;
      sqlite.exec('BEGIN IMMEDIATE');
      try {
        const res = await fn(wrapper);
        sqlite.exec('COMMIT');
        return res;
      } catch (err) {
        sqlite.exec('ROLLBACK');
        throw err;
      } finally {
        txDepth -= 1;
      }
    },
  };

  return { sqlite, db: wrapper };
}

async function setupMigratedDb() {
  const { sqlite, db } = createTestDb();
  await migrateDbIfNeeded(db);
  return { sqlite, db };
}

describe('SMS Parser & Categorizer (SBI + Extensible Rules)', () => {
  it('parses standard SBI UPI debit SMS across UPI apps', () => {
    const parsed = parseTransactionSms({
      sender: 'AX-SBIUPI',
      body: 'Dear UPI user A/C X1234 debited by 250.00 on date 05Dec26 trf to ZOMATO Refno 634012345678. If not u? call 1800111109. -SBI',
      timestamp: Date.UTC(2026, 11, 5, 8, 30),
    });

    assert.equal(parsed.status, 'parsed');
    assert.equal(parsed.txStatus, 'success');
    assert.equal(parsed.transactionNature, 'expense');
    assert.equal(parsed.type, 'debit');
    assert.equal(parsed.amount, 250);
    assert.equal(parsed.date, '2026-12-05');
    assert.equal(parsed.counterparty, 'ZOMATO');
    assert.equal(parsed.bankName, 'SBI');
    assert.equal(parsed.upiRef, '634012345678');
    assert.equal(parsed.paymentMethod, 'UPI');
    assert.equal(parsed.accountNumberMasked, 'X1234');
    assert.equal(parsed.needsReview, false);
  });

  it('parses alternative SBI formats (VPA, YONO UPI/DR, UPI/CR, Debit Card)', () => {
    const vpaDebit = parseTransactionSms({
      sender: 'VM-SBIBNK',
      body: 'Rs.1,250.50 debited from A/c **4321 on 05-12-26 to VPA swiggy@okicici (UPI Ref No 412345678901). -SBI',
      timestamp: 1796450000000,
    });
    assert.equal(vpaDebit.status, 'parsed');
    assert.equal(vpaDebit.amount, 1250.5);
    assert.equal(vpaDebit.type, 'debit');
    assert.equal(vpaDebit.counterparty, 'swiggy@okicici');
    assert.equal(vpaDebit.upiRef, '412345678901');
    assert.equal(vpaDebit.accountNumberMasked, 'X4321');

    const yonoDebit = parseTransactionSms({
      sender: 'SBIINB',
      body: 'Your AC XXXXX123456 Debited INR 499.00 on 05/12/2026 14:32:10 -UPI/DR/634011122233/AIRTEL PREPAID. Avl Bal INR 10,000.00-SBI',
      timestamp: 1796450000000,
    });
    assert.equal(yonoDebit.status, 'parsed');
    assert.equal(yonoDebit.amount, 499);
    assert.equal(yonoDebit.time, '14:32:10');
    assert.equal(yonoDebit.counterparty, 'AIRTEL PREPAID');
    assert.equal(yonoDebit.upiRef, '634011122233');

    const creditUpi = parseTransactionSms({
      sender: 'JD-SBIUPI',
      body: 'Dear SBI User, your A/c X1234-credited by Rs.5,000.00 on 05Dec26 transfer from RAHUL SHARMA Ref No 634055667788 -SBI',
      timestamp: 1796450000000,
    });
    assert.equal(creditUpi.status, 'parsed');
    assert.equal(creditUpi.type, 'credit');
    assert.equal(creditUpi.transactionNature, 'income');
    assert.equal(creditUpi.amount, 5000);
    assert.equal(creditUpi.counterparty, 'RAHUL SHARMA');
    assert.equal(creditUpi.upiRef, '634055667788');

    const cardSpend = parseTransactionSms({
      sender: 'BP-SBICRD',
      body: 'Thank you for using SBI Debit Card XX9876 for Rs. 750.00 at UBER INDIA on 05-12-2026.',
      timestamp: 1796450000000,
    });
    assert.equal(cardSpend.status, 'parsed');
    assert.equal(cardSpend.type, 'debit');
    assert.equal(cardSpend.amount, 750);
    assert.equal(cardSpend.paymentMethod, 'Card');
    assert.equal(cardSpend.counterparty, 'UBER INDIA');
  });

  it('flags missing recipient without fabricating data', () => {
    const parsed = parseTransactionSms({
      sender: 'AD-SBIINB',
      body: 'Your A/C XXXXX123456 has a debit by transfer of Rs 399.00 on 05/12/26. Avl Bal Rs 12,345.67 -SBI',
      timestamp: 1796450000000,
    });
    assert.equal(parsed.status, 'parsed');
    assert.equal(parsed.counterparty, null);
    assert.equal(parsed.needsReview, true);
    assert.equal(parsed.reviewReason, 'missing_recipient');
  });

  it('ignores OTPs, promotional messages, failed and pending payments', () => {
    const otp = parseTransactionSms({
      sender: 'AX-SBIINB',
      body: 'Your OTP for SBI UPI txn of Rs 500.00 is 482910. Do not share OTP with anyone.',
      timestamp: 1796450000000,
    });
    assert.equal(otp.status, 'ignored');
    assert.equal(otp.reason, 'otp');

    const failed = parseTransactionSms({
      sender: 'AX-SBIUPI',
      body: 'Dear UPI user, your transaction of Rs 250.00 has failed due to insufficient balance. -SBI',
      timestamp: 1796450000000,
    });
    assert.equal(failed.status, 'ignored');
    assert.equal(failed.reason, 'failed');

    const pending = parseTransactionSms({
      sender: 'AX-SBIUPI',
      body: 'You have a payment request of Rs 900.00 from unknown@oksbi. Transaction pending approval. -SBI',
      timestamp: 1796450000000,
    });
    assert.equal(pending.status, 'ignored');
    assert.equal(pending.reason, 'pending');

    const promo = parseTransactionSms({
      sender: 'AX-SBICRD',
      body: 'Congratulations! Pre-approved loan offer up to Rs 5,00,000. Apply now!',
      timestamp: 1796450000000,
    });
    assert.equal(promo.status, 'ignored');
    assert.equal(promo.reason, 'promotional');
  });

  it('detects refunds, reversals, and self-transfers for review', () => {
    const refund = parseTransactionSms({
      sender: 'AX-SBIUPI',
      body: 'Your A/C X1234 is credited with Rs.250.00 on 05Dec26 towards refund of failed UPI txn Ref No 634012345678. -SBI',
      timestamp: 1796450000000,
    });
    assert.equal(refund.status, 'parsed');
    assert.equal(refund.transactionNature, 'refund');
    assert.equal(refund.needsReview, true);

    const reversal = parseTransactionSms({
      sender: 'AX-SBIUPI',
      body: 'Rs 499.00 has been reversed to your A/c **1234 on 05-12-26 against UPI Ref 412345678901. -SBI',
      timestamp: 1796450000000,
    });
    assert.equal(reversal.status, 'parsed');
    assert.equal(reversal.transactionNature, 'reversal');
    assert.equal(reversal.needsReview, true);

    const selfTransfer = parseTransactionSms({
      sender: 'AX-SBIINB',
      body: 'Your A/C X1234 debited by Rs 2,000.00 on 05Dec26 trf to own account Ref No 634088889999. -SBI',
      timestamp: 1796450000000,
    });
    assert.equal(selfTransfer.status, 'parsed');
    assert.equal(selfTransfer.transactionNature, 'self_transfer');
    assert.equal(selfTransfer.needsReview, true);
  });

  it('rejects invalid amounts, unsupported formats, and malformed SMS without crashing', () => {
    const zeroAmt = parseTransactionSms({
      sender: 'AX-SBIUPI',
      body: 'Dear UPI user A/C X1234 debited by 0.00 on date 05Dec26 trf to TEST Refno 123456789012 -SBI',
      timestamp: 1796450000000,
    });
    assert.equal(zeroAmt.status, 'invalid');

    const unsupported = parseTransactionSms({
      sender: 'AX-HDFCBK',
      body: 'Rs 500 debited from HDFC Bank A/c 1234 on 05-12-26 via UPI.',
      timestamp: 1796450000000,
    });
    assert.equal(unsupported.status, 'unsupported');

    assert.equal(parseTransactionSms(null).status, 'invalid');
    assert.equal(parseTransactionSms({ sender: 123, body: null }).status, 'ignored');
  });

  it('categorizes known merchants and falls back to Other', () => {
    const categories = [
      { id: 1, name: 'Food', is_default: 1 },
      { id: 2, name: 'Transport', is_default: 1 },
      { id: 3, name: 'Bills', is_default: 1 },
      { id: 4, name: 'Shopping', is_default: 1 },
      { id: 7, name: 'Other', is_default: 1 },
    ];

    assert.equal(categorizeTransaction({ counterparty: 'ZOMATO' }, categories).categoryName, 'Food');
    assert.equal(categorizeTransaction({ counterparty: 'Amazon Pay' }, categories).categoryName, 'Shopping');
    assert.equal(categorizeTransaction({ counterparty: 'RAPIDO' }, categories).categoryName, 'Transport');
    assert.equal(categorizeTransaction({ counterparty: 'Jio Prepaid' }, categories).categoryName, 'Bills');
    assert.equal(categorizeTransaction({ counterparty: 'LOCAL KIRANA' }, categories).categoryName, 'Other');
  });
});

describe('SQLite Integration: Migration, Tracking, Deduplication, Rollover, Edit & Delete', () => {
  it('migrates v7 database to v8 safely while preserving existing manual data', async () => {
    const { sqlite, db } = createTestDb();
    // Simulate a v7 schema with existing user data
    sqlite.exec(`
      CREATE TABLE categories (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE, icon TEXT, color TEXT, is_default INTEGER DEFAULT 0, created_at TEXT DEFAULT (datetime('now')));
      INSERT INTO categories (id, name, icon, color, is_default) VALUES (1, 'Food', 'fast-food', '#E76F51', 1);
      INSERT INTO categories (id, name, icon, color, is_default) VALUES (7, 'Other', 'ellipsis-horizontal', '#334155', 1);
      CREATE TABLE expenses (id INTEGER PRIMARY KEY AUTOINCREMENT, amount REAL NOT NULL, category_id INTEGER NOT NULL, date TEXT NOT NULL, notes TEXT DEFAULT '', is_recurring INTEGER DEFAULT 0, recurrence_interval TEXT DEFAULT NULL, recurring_id INTEGER DEFAULT NULL, created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now')));
      INSERT INTO expenses (amount, category_id, date, notes) VALUES (500, 1, '2026-12-01', 'Manual lunch');
      CREATE TABLE incomes (id INTEGER PRIMARY KEY AUTOINCREMENT, amount REAL NOT NULL, date TEXT NOT NULL, source TEXT DEFAULT '', notes TEXT DEFAULT '', created_at TEXT DEFAULT (datetime('now')));
      INSERT INTO incomes (amount, date, source, notes) VALUES (10000, '2026-12-01', 'Salary', 'Dec salary');
      CREATE TABLE budgets (id INTEGER PRIMARY KEY AUTOINCREMENT, category_id INTEGER NOT NULL, month TEXT NOT NULL, amount REAL NOT NULL, UNIQUE(category_id, month));
      CREATE TABLE monthly_budget_rollovers (source_month TEXT PRIMARY KEY, target_month TEXT NOT NULL UNIQUE, regular_budget REAL NOT NULL DEFAULT 0, carried_in REAL NOT NULL DEFAULT 0, expenses REAL NOT NULL DEFAULT 0, remaining REAL NOT NULL DEFAULT 0, carried_forward REAL NOT NULL DEFAULT 0, processed_at TEXT NOT NULL DEFAULT (datetime('now')));
      CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      INSERT INTO settings (key, value) VALUES ('budget_2026-12', '5000');
      PRAGMA user_version = 7;
    `);

    await migrateDbIfNeeded(db);

    const versionRow = await db.getFirstAsync('PRAGMA user_version');
    assert.equal(versionRow.user_version, 8);

    const expenses = await queries.getAllExpenses(db);
    assert.equal(expenses.length, 1);
    assert.equal(expenses[0].notes, 'Manual lunch');
    assert.equal(expenses[0].source, 'manual');

    const incomes = await queries.getMonthlyIncomes(db, '2026-12');
    assert.equal(incomes.length, 1);
    assert.equal(incomes[0].source_type, 'manual');
  });

  it('auto-records debit/credit, prevents duplicates, respects budget rules & manual matches', async () => {
    const { db } = await setupMigratedDb();
    await queries.setSetting(db, 'sms_tracking_enabled', 'true');
    await queries.setTotalMonthlyBudget(db, '2026-12', 5000);

    // Pre-existing manual expense matching one SMS in amount & date
    await queries.addExpense(db, {
      amount: 300,
      category_id: 1,
      date: '2026-12-05',
      notes: 'Manual coffee',
    });

    const smsBatch = [
      // 1. Valid debit (Swiggy -> Food)
      {
        sender: 'AX-SBIUPI',
        body: 'Dear UPI user A/C X1234 debited by 250.00 on date 05Dec26 trf to SWIGGY Refno 634012345678. -SBI',
        timestamp: 1796450000000,
      },
      // 2. Duplicate of #1 (same UPI ref & content)
      {
        sender: 'AX-SBIUPI',
        body: 'Dear UPI user A/C X1234 debited by 250.00 on date 05Dec26 trf to SWIGGY Refno 634012345678. -SBI',
        timestamp: 1796450005000,
      },
      // 3. Valid credit (Income)
      {
        sender: 'JD-SBIUPI',
        body: 'Dear SBI User, your A/c X1234-credited by Rs.2,000.00 on 05Dec26 transfer from ANANYA Ref No 634077889900 -SBI',
        timestamp: 1796451000000,
      },
      // 4. Possible duplicate of existing manual expense (Rs 300 on 2026-12-05)
      {
        sender: 'AX-SBIUPI',
        body: 'Dear UPI user A/C X1234 debited by 300.00 on date 05Dec26 trf to STARBUCKS Refno 634099112233. -SBI',
        timestamp: 1796452000000,
      },
      // 5. Refund (must go to review queue, not ordinary income)
      {
        sender: 'AX-SBIUPI',
        body: 'Your A/C X1234 is credited with Rs.250.00 on 05Dec26 towards refund of failed UPI txn Ref No 634012345678. -SBI',
        timestamp: 1796453000000,
      },
    ];

    const summary = await processIncomingSmsBatch(db, smsBatch, {
      currentMonth: '2026-12',
      notify: false,
    });

    assert.equal(summary.importedExpenses, 1);
    assert.equal(summary.importedIncomes, 1);
    assert.equal(summary.duplicates, 1);
    assert.equal(summary.flaggedForReview, 2);

    // Budget rule: credit must NOT increase regular monthly budget (remains 5000)
    const monthlyBudget = await queries.getTotalMonthlyBudget(db, '2026-12');
    assert.equal(monthlyBudget, 5000);

    // Monthly spending includes manual 300 + SMS 250 = 550
    const monthlyTotal = await queries.getMonthlyTotal(db, '2026-12');
    assert.equal(monthlyTotal, 550);

    // Monthly income = 2000
    const monthlyIncome = await queries.getMonthlyIncome(db, '2026-12');
    assert.equal(monthlyIncome, 2000);

    // Review queue has the possible duplicate + refund
    const reviewItems = await queries.getSmsReviewItems(db, 'pending');
    assert.equal(reviewItems.length, 2);
  });

  it('prevents deleted SMS transactions from being recreated and updates rollovers accurately', async () => {
    const { db } = await setupMigratedDb();
    await queries.setSetting(db, 'sms_tracking_enabled', 'true');
    await queries.setTotalMonthlyBudget(db, '2026-11', 2000);
    await queries.setTotalMonthlyBudget(db, '2026-12', 3000);

    // Close November initially (no expenses yet -> 2000 carried into Dec)
    await queries.processMonthlyBudgetRollovers(db, '2026-12');
    assert.equal(await queries.getMonthlyCarriedForwardBudget(db, '2026-12'), 2000);

    // Historical import of a November expense (Rs 500 on 2026-11-15)
    const pastSms = [
      {
        sender: 'AX-SBIUPI',
        body: 'Dear UPI user A/C X1234 debited by 500.00 on date 15Nov26 trf to FLIPKART Refno 632011223344. -SBI',
        timestamp: Date.UTC(2026, 10, 15, 10, 0),
      },
    ];

    const preview = await scanHistoricalSmsForPreview(
      db,
      { sinceTimestampMs: 0, untilTimestampMs: Date.now() },
      async () => ({ scannedCount: 1, messages: pastSms })
    );
    assert.equal(preview.items.length, 1);
    assert.equal(preview.items[0].selected, true);

    const commitRes = await commitHistoricalImport(db, preview.items, { currentMonth: '2026-12' });
    assert.equal(commitRes.importedExpenses, 1);

    // Re-importing the exact same items must be idempotent (0 imported)
    const secondCommit = await commitHistoricalImport(db, preview.items, { currentMonth: '2026-12' });
    assert.equal(secondCommit.importedExpenses, 0);
    assert.equal(secondCommit.skippedDuplicates, 1);

    // November rollover must now reflect 2000 - 500 = 1500 carried into December (no double counting!)
    assert.equal(await queries.getMonthlyCarriedForwardBudget(db, '2026-12'), 1500);
    // December regular budget itself remains untouched (3000)
    assert.equal(await queries.getTotalMonthlyBudget(db, '2026-12'), 3000);

    // Edit the imported November expense from 500 -> 800
    const allExpenses = await queries.getAllExpenses(db);
    assert.equal(allExpenses.length, 1);
    await queries.updateExpense(
      db,
      allExpenses[0].id,
      {
        amount: 800,
        category_id: allExpenses[0].category_id,
        date: '2026-11-15',
        notes: 'Updated Flipkart',
      },
      { currentMonth: '2026-12' }
    );
    assert.equal(await queries.getMonthlyCarriedForwardBudget(db, '2026-12'), 1200);

    // Delete the imported SMS expense -> rollover restores to 2000 AND SMS cannot be auto-recreated
    await queries.deleteExpense(db, allExpenses[0].id, { currentMonth: '2026-12' });
    assert.equal(await queries.getMonthlyCarriedForwardBudget(db, '2026-12'), 2000);

    const retry = await processIncomingSmsBatch(db, pastSms, { currentMonth: '2026-12', notify: false });
    assert.equal(retry.importedExpenses, 0);
    assert.equal(retry.deletedSkipped, 1);
  });

  it('remembers user merchant-category preference when approved or edited', async () => {
    const { db } = await setupMigratedDb();
    await queries.setSetting(db, 'sms_tracking_enabled', 'true');

    // Approve a flagged transaction with rememberMerchant = true -> Food (id 1)
    const unknownBatch = [
      {
        sender: 'AX-SBIUPI',
        body: 'Your A/C X1234 debited by Rs 120.00 on 05Dec26 trf to CHAI POINT Ref No 634011119999. -SBI',
        timestamp: 1796450000000,
      },
    ];
    // Manually test approving from review queue for a custom merchant -> Shopping (id 4)
    await queries.upsertSmsReviewItem(db, {
      tx_type: 'debit',
      transaction_nature: 'expense',
      amount: 150,
      date: '2026-12-05',
      counterparty: 'LOCAL BOUTIQUE',
      suggested_category_id: 7,
      bank_name: 'SBI',
      payment_method: 'UPI',
      upi_ref: '634000001111',
      sms_fingerprint: 'fp_boutique_1',
      review_reason: 'missing_recipient',
    });

    const pending = await queries.getSmsReviewItems(db, 'pending');
    assert.equal(pending.length, 1);

    const categories = await queries.getAllCategories(db);
    const shoppingCat = categories.find((c) => c.name === 'Shopping');
    await approveSmsReviewItem(db, pending[0], {
      targetType: 'expense',
      categoryId: shoppingCat.id,
      rememberMerchant: true,
    });

    // Future SMS from LOCAL BOUTIQUE should auto-categorize to Shopping
    const futureRes = await processIncomingSmsBatch(
      db,
      [
        {
          sender: 'AX-SBIUPI',
          body: 'Dear UPI user A/C X1234 debited by 450.00 on date 05Dec26 trf to LOCAL BOUTIQUE Refno 634000002222. -SBI',
          timestamp: 1796459000000,
        },
      ],
      { currentMonth: '2026-12', notify: false }
    );
    assert.equal(futureRes.importedExpenses, 1);

    const expenses = await queries.getAllExpenses(db);
    const secondExpense = expenses.find((e) => e.upi_ref === '634000002222');
    assert.equal(secondExpense.category_name, 'Shopping');
  });

  it('supports backup & restore round-trip including v7 backups', async () => {
    const { db } = await setupMigratedDb();
    await queries.addExpense(db, {
      amount: 99,
      category_id: 1,
      date: '2026-12-05',
      notes: 'SMS item',
      source: 'sms',
      upi_ref: '634011223344',
      bank_name: 'SBI',
      sms_fingerprint: 'fp_backup_1',
    });

    const backup = await queries.getAllData(db);
    assert.equal(backup.expenses.length, 1);
    assert.equal(backup.expenses[0].upi_ref, '634011223344');

    // Restore older v7 backup (missing new arrays/columns)
    await queries.restoreData(db, {
      categories: backup.categories,
      expenses: [
        {
          id: 1,
          amount: 42,
          category_id: 1,
          date: '2026-12-01',
          notes: 'Legacy',
          is_recurring: 0,
          recurrence_interval: null,
          created_at: '2026-12-01',
          updated_at: '2026-12-01',
        },
      ],
      incomes: [],
      budgets: [],
      rollovers: [],
      settings: { currency: '₹', onboarding_completed: 'true' },
    });

    const restored = await queries.getAllExpenses(db);
    assert.equal(restored.length, 1);
    assert.equal(restored[0].source, 'manual');
    assert.equal(restored[0].amount, 42);
  });

  it('continues manual tracking normally when SMS tracking is disabled / permission denied', async () => {
    const { db } = await setupMigratedDb();
    // sms_tracking_enabled defaults to 'false'
    const skipped = await processIncomingSmsBatch(
      db,
      [
        {
          sender: 'AX-SBIUPI',
          body: 'Dear UPI user A/C X1234 debited by 100.00 on date 05Dec26 trf to ZOMATO Refno 634055551111. -SBI',
          timestamp: 1796450000000,
        },
      ],
      { currentMonth: '2026-12', notify: false }
    );
    assert.equal(skipped.importedExpenses, 0);

    // Manual expense entry still works normally
    const manualId = await queries.addExpense(db, {
      amount: 100,
      category_id: 1,
      date: '2026-12-05',
      notes: 'Manual entry',
    });
    assert.ok(manualId > 0);
    assert.equal((await queries.getAllExpenses(db)).length, 1);
  });

  it('prevents deleted auto-detected income from recreation and recalculates multi-month rollovers without double counting', async () => {
    const { db } = await setupMigratedDb();
    await queries.setSetting(db, 'sms_tracking_enabled', 'true');
    await queries.setTotalMonthlyBudget(db, '2026-10', 1000);
    await queries.setTotalMonthlyBudget(db, '2026-11', 1000);
    await queries.setTotalMonthlyBudget(db, '2026-12', 1000);

    await queries.processMonthlyBudgetRollovers(db, '2026-12');
    // Oct 1000 -> Nov (1000+1000=2000) -> Dec (2000)
    assert.equal(await queries.getMonthlyCarriedForwardBudget(db, '2026-12'), 2000);

    // Import an October expense of 300 and a December credit income of 500
    const res = await processIncomingSmsBatch(
      db,
      [
        {
          sender: 'AX-SBIUPI',
          body: 'Dear UPI user A/C X1234 debited by 300.00 on date 10Oct26 trf to UBER Refno 628300001111. -SBI',
          timestamp: Date.UTC(2026, 9, 10, 9, 0),
        },
        {
          sender: 'JD-SBIUPI',
          body: 'Dear SBI User, your A/c X1234-credited by Rs.500.00 on 05Dec26 transfer from AMIT Ref No 634000009999 -SBI',
          timestamp: Date.UTC(2026, 11, 5, 9, 0),
        },
      ],
      { currentMonth: '2026-12', notify: false }
    );
    assert.equal(res.importedExpenses, 1);
    assert.equal(res.importedIncomes, 1);

    // Oct remaining = 700 -> Nov total = 1700 -> Dec carried in = 1700 (never double-counted)
    assert.equal(await queries.getMonthlyCarriedForwardBudget(db, '2026-11'), 700);
    assert.equal(await queries.getMonthlyCarriedForwardBudget(db, '2026-12'), 1700);

    // Delete the auto-detected income and verify it is not recreated on re-scan
    const decIncomes = await queries.getMonthlyIncomes(db, '2026-12');
    assert.equal(decIncomes.length, 1);
    await queries.deleteIncome(db, decIncomes[0].id);
    assert.equal((await queries.getMonthlyIncomes(db, '2026-12')).length, 0);

    const retry = await processIncomingSmsBatch(
      db,
      [
        {
          sender: 'JD-SBIUPI',
          body: 'Dear SBI User, your A/c X1234-credited by Rs.500.00 on 05Dec26 transfer from AMIT Ref No 634000009999 -SBI',
          timestamp: Date.UTC(2026, 11, 5, 9, 0),
        },
      ],
      { currentMonth: '2026-12', notify: false }
    );
    assert.equal(retry.importedIncomes, 0);
    assert.equal(retry.deletedSkipped, 1);
  });
});
