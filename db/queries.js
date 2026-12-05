import { getCurrentMonth } from '../utils/formatters';

// =====================================================
// EXPENSE QUERIES
// =====================================================

/**
 * Get all expenses with optional filters.
 * Joins with categories to get category name, icon, and color.
 */
export async function getAllExpenses(db, filters = {}) {
  let query = `
    SELECT e.*, c.name as category_name, c.icon as category_icon, c.color as category_color
    FROM expenses e
    JOIN categories c ON e.category_id = c.id
    WHERE 1=1
  `;
  const params = [];

  if (filters.startDate) {
    query += ` AND e.date >= ?`;
    params.push(filters.startDate);
  }
  if (filters.endDate) {
    query += ` AND e.date <= ?`;
    params.push(filters.endDate);
  }
  if (filters.categoryId) {
    query += ` AND e.category_id = ?`;
    params.push(filters.categoryId);
  }
  if (filters.minAmount !== undefined && filters.minAmount !== null) {
    query += ` AND e.amount >= ?`;
    params.push(filters.minAmount);
  }
  if (filters.maxAmount !== undefined && filters.maxAmount !== null) {
    query += ` AND e.amount <= ?`;
    params.push(filters.maxAmount);
  }
  if (filters.searchText) {
    query += ` AND (e.notes LIKE ? OR c.name LIKE ?)`;
    params.push(`%${filters.searchText}%`, `%${filters.searchText}%`);
  }

  query += ` ORDER BY e.date DESC, e.created_at DESC`;

  if (filters.limit) {
    query += ` LIMIT ?`;
    params.push(filters.limit);
  }

  return await db.getAllAsync(query, params);
}

/**
 * Get a single expense by ID
 */
export async function getExpenseById(db, id) {
  return await db.getFirstAsync(
    `SELECT e.*, c.name as category_name, c.icon as category_icon, c.color as category_color
     FROM expenses e
     JOIN categories c ON e.category_id = c.id
     WHERE e.id = ?`,
    [id]
  );
}

/**
 * Add a new expense (manual or SMS-detected)
 */
export async function addExpense(db, expense, options = {}) {
  const result = await db.runAsync(
    `INSERT INTO expenses (
      amount, category_id, date, notes,
      source, upi_ref, bank_name, account_masked, payment_method,
      counterparty, sms_fingerprint, import_timestamp, review_status
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      expense.amount,
      expense.category_id,
      expense.date,
      expense.notes || '',
      expense.source || 'manual',
      expense.upi_ref || null,
      expense.bank_name || null,
      expense.account_masked || null,
      expense.payment_method || null,
      expense.counterparty || null,
      expense.sms_fingerprint || null,
      expense.import_timestamp || null,
      expense.review_status || null,
    ]
  );

  const txMonth = typeof expense.date === 'string' ? expense.date.slice(0, 7) : '';
  const currentMonth = options.currentMonth || getCurrentMonth();
  if (!options.skipRolloverRecalc && txMonth && txMonth < currentMonth) {
    await recalculateBudgetRollovers(db, currentMonth, txMonth);
  }

  return result.lastInsertRowId;
}

/**
 * Update an existing expense
 */
export async function updateExpense(db, id, expense, options = {}) {
  const existing = await db.getFirstAsync('SELECT date FROM expenses WHERE id = ?', [id]);
  await db.runAsync(
    `UPDATE expenses SET
      amount = ?, category_id = ?, date = ?, notes = ?,
      review_status = COALESCE(?, review_status),
      updated_at = datetime('now')
     WHERE id = ?`,
    [
      expense.amount,
      expense.category_id,
      expense.date,
      expense.notes || '',
      expense.review_status ?? null,
      id,
    ]
  );

  const currentMonth = options.currentMonth || getCurrentMonth();
  const oldMonth = existing?.date ? existing.date.slice(0, 7) : '';
  const newMonth = typeof expense.date === 'string' ? expense.date.slice(0, 7) : '';
  const affectedMonths = [oldMonth, newMonth].filter((m) => m && m < currentMonth).sort();
  if (!options.skipRolloverRecalc && affectedMonths.length > 0) {
    await recalculateBudgetRollovers(db, currentMonth, affectedMonths[0]);
  }
}

/**
 * Delete an expense and remember deleted SMS fingerprints so they are not recreated
 */
export async function deleteExpense(db, id, options = {}) {
  let deletedRow = null;
  await db.withExclusiveTransactionAsync(async (tx) => {
    deletedRow = await tx.getFirstAsync(
      'SELECT id, amount, date, source, sms_fingerprint, upi_ref FROM expenses WHERE id = ?',
      [id]
    );
    if (deletedRow && (deletedRow.source === 'sms' || deletedRow.sms_fingerprint)) {
      if (deletedRow.sms_fingerprint) {
        await tx.runAsync(
          `INSERT OR IGNORE INTO deleted_sms_transactions
            (sms_fingerprint, upi_ref, tx_type, amount, tx_date)
           VALUES (?, ?, 'debit', ?, ?)`,
          [deletedRow.sms_fingerprint, deletedRow.upi_ref || null, deletedRow.amount, deletedRow.date]
        );
      }
    }
    await tx.runAsync('DELETE FROM expenses WHERE id = ?', [id]);
  });

  const txMonth = deletedRow?.date ? deletedRow.date.slice(0, 7) : '';
  const currentMonth = options.currentMonth || getCurrentMonth();
  if (!options.skipRolloverRecalc && txMonth && txMonth < currentMonth) {
    await recalculateBudgetRollovers(db, currentMonth, txMonth);
  }
}

// =====================================================
// AGGREGATION QUERIES
// =====================================================

/**
 * Get total spending for a month (YYYY-MM)
 */
export async function getMonthlyTotal(db, yearMonth) {
  const result = await db.getFirstAsync(
    `SELECT COALESCE(SUM(amount), 0) as total
     FROM expenses
     WHERE date LIKE ?`,
    [`${yearMonth}%`]
  );
  return result?.total ?? 0;
}

export async function getMonthlyIncome(db, yearMonth) {
  const result = await db.getFirstAsync(
    `SELECT COALESCE(SUM(amount), 0) as total
     FROM incomes
     WHERE date LIKE ?`,
    [`${yearMonth}%`]
  );
  return result?.total ?? 0;
}

export async function addIncome(db, income) {
  const result = await db.runAsync(
    `INSERT INTO incomes (
      amount, date, source, notes,
      source_type, upi_ref, bank_name, account_masked, payment_method,
      counterparty, sms_fingerprint, import_timestamp, review_status
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      income.amount,
      income.date,
      income.source || '',
      income.notes || '',
      income.source_type || 'manual',
      income.upi_ref || null,
      income.bank_name || null,
      income.account_masked || null,
      income.payment_method || null,
      income.counterparty || null,
      income.sms_fingerprint || null,
      income.import_timestamp || null,
      income.review_status || null,
    ]
  );
  return result.lastInsertRowId;
}

/**
 * Get all incomes for a given month
 */
export async function getMonthlyIncomes(db, yearMonth) {
  return await db.getAllAsync(
    `SELECT * FROM incomes
     WHERE date LIKE ?
     ORDER BY date DESC, created_at DESC`,
    [`${yearMonth}%`]
  );
}

/**
 * Get a single income by ID
 */
export async function getIncomeById(db, id) {
  return await db.getFirstAsync(
    'SELECT * FROM incomes WHERE id = ?',
    [id]
  );
}

/**
 * Update an existing income
 */
export async function updateIncome(db, id, income) {
  await db.runAsync(
    `UPDATE incomes SET
      amount = ?, date = ?, source = ?, notes = ?,
      review_status = COALESCE(?, review_status)
     WHERE id = ?`,
    [
      income.amount,
      income.date,
      income.source || '',
      income.notes || '',
      income.review_status ?? null,
      id,
    ]
  );
}

/**
 * Delete an income and remember deleted SMS fingerprints so they are not recreated
 */
export async function deleteIncome(db, id) {
  await db.withExclusiveTransactionAsync(async (tx) => {
    const deletedRow = await tx.getFirstAsync(
      'SELECT id, amount, date, source_type, sms_fingerprint, upi_ref FROM incomes WHERE id = ?',
      [id]
    );
    if (deletedRow && (deletedRow.source_type === 'sms' || deletedRow.sms_fingerprint)) {
      if (deletedRow.sms_fingerprint) {
        await tx.runAsync(
          `INSERT OR IGNORE INTO deleted_sms_transactions
            (sms_fingerprint, upi_ref, tx_type, amount, tx_date)
           VALUES (?, ?, 'credit', ?, ?)`,
          [deletedRow.sms_fingerprint, deletedRow.upi_ref || null, deletedRow.amount, deletedRow.date]
        );
      }
    }
    await tx.runAsync('DELETE FROM incomes WHERE id = ?', [id]);
  });
}

/**
 * Get total spending for a date range
 */
export async function getRangeTotal(db, startDate, endDate) {
  const result = await db.getFirstAsync(
    `SELECT COALESCE(SUM(amount), 0) as total
     FROM expenses
     WHERE date >= ? AND date <= ?`,
    [startDate, endDate]
  );
  return result?.total ?? 0;
}

/**
 * Get daily spending for a date range (for bar charts)
 */
export async function getDailySpending(db, startDate, endDate) {
  return await db.getAllAsync(
    `SELECT date, COALESCE(SUM(amount), 0) as total
     FROM expenses
     WHERE date >= ? AND date <= ?
     GROUP BY date
     ORDER BY date ASC`,
    [startDate, endDate]
  );
}

/**
 * Get category-wise breakdown for a month
 */
export async function getCategoryBreakdown(db, yearMonth) {
  return await db.getAllAsync(
    `SELECT c.id, c.name, c.icon, c.color, COALESCE(SUM(e.amount), 0) as total
     FROM categories c
     LEFT JOIN expenses e ON e.category_id = c.id AND e.date LIKE ?
     GROUP BY c.id
     HAVING total > 0
     ORDER BY total DESC`,
    [`${yearMonth}%`]
  );
}

/**
 * Get spending per category for a date range
 */
export async function getCategoryBreakdownRange(db, startDate, endDate) {
  return await db.getAllAsync(
    `SELECT c.id, c.name, c.icon, c.color, COALESCE(SUM(e.amount), 0) as total
     FROM categories c
     LEFT JOIN expenses e ON e.category_id = c.id AND e.date >= ? AND e.date <= ?
     GROUP BY c.id
     HAVING total > 0
     ORDER BY total DESC`,
    [startDate, endDate]
  );
}

/**
 * Get expense count
 */
export async function getExpenseCount(db) {
  const result = await db.getFirstAsync('SELECT COUNT(*) as count FROM expenses');
  return result?.count ?? 0;
}

// =====================================================
// CATEGORY QUERIES
// =====================================================

/**
 * Get all categories
 */
export async function getAllCategories(db) {
  return await db.getAllAsync(
    'SELECT * FROM categories ORDER BY is_default DESC, name ASC'
  );
}

/**
 * Add a custom category
 */
export async function addCategory(db, name, icon, color) {
  const result = await db.runAsync(
    'INSERT INTO categories (name, icon, color, is_default) VALUES (?, ?, ?, 0)',
    [name, icon, color]
  );
  return result.lastInsertRowId;
}

/**
 * Delete a custom category (only non-default)
 */
export async function deleteCategory(db, id) {
  // Check if it's default
  const cat = await db.getFirstAsync(
    'SELECT is_default FROM categories WHERE id = ?',
    [id]
  );
  if (cat?.is_default) {
    throw new Error('Cannot delete default categories');
  }

  // Check for existing expenses
  const expenseCount = await db.getFirstAsync(
    'SELECT COUNT(*) as count FROM expenses WHERE category_id = ?',
    [id]
  );
  if (expenseCount?.count > 0) {
    // Move expenses to "Other" category
    const other = await db.getFirstAsync(
      "SELECT id FROM categories WHERE name = 'Other'"
    );
    if (other) {
      await db.runAsync(
        'UPDATE expenses SET category_id = ? WHERE category_id = ?',
        [other.id, id]
      );
    }
  }

  await db.runAsync('DELETE FROM categories WHERE id = ?', [id]);
}

// =====================================================
// BUDGET QUERIES
// =====================================================

/**
 * Get budgets for a month
 */
export async function getBudgets(db, yearMonth) {
  return await db.getAllAsync(
    `SELECT b.*, c.name as category_name, c.icon as category_icon, c.color as category_color,
            COALESCE((SELECT SUM(e.amount) FROM expenses e
                      WHERE e.category_id = b.category_id AND e.date LIKE ?), 0) as spent
     FROM budgets b
     JOIN categories c ON b.category_id = c.id
     WHERE b.month = ?
     ORDER BY c.name ASC`,
    [`${yearMonth}%`, yearMonth]
  );
}

/**
 * Set (upsert) a budget for a category+month
 */
export async function setBudget(db, categoryId, yearMonth, amount) {
  await db.runAsync(
    `INSERT INTO budgets (category_id, month, amount)
     VALUES (?, ?, ?)
     ON CONFLICT(category_id, month)
     DO UPDATE SET amount = excluded.amount`,
    [categoryId, yearMonth, amount]
  );
}

/**
 * Delete a budget
 */
export async function deleteBudget(db, categoryId, yearMonth) {
  await db.runAsync(
    'DELETE FROM budgets WHERE category_id = ? AND month = ?',
    [categoryId, yearMonth]
  );
}

/**
 * Delete financial/user-managed data while keeping built-in categories and
 * app preferences so the app remains ready to use after the operation.
 */
export async function clearAllUserData(db) {
  await db.withExclusiveTransactionAsync(async (tx) => {
    await tx.runAsync('DELETE FROM expenses');
    await tx.runAsync('DELETE FROM incomes');
    await tx.runAsync('DELETE FROM budgets');
    await tx.runAsync('DELETE FROM monthly_budget_rollovers');
    await tx.runAsync('DELETE FROM sms_review_items');
    await tx.runAsync('DELETE FROM deleted_sms_transactions');
    await tx.runAsync('DELETE FROM merchant_category_rules');
    await tx.runAsync('DELETE FROM categories WHERE is_default = 0');
    await tx.runAsync(
      "DELETE FROM settings WHERE key GLOB 'budget_[0-9][0-9][0-9][0-9]-[0-9][0-9]'"
    );
    await tx.runAsync(
      "DELETE FROM settings WHERE key GLOB 'budget_carry_forward_disabled_[0-9][0-9][0-9][0-9]-[0-9][0-9]'"
    );
    await tx.runAsync(
      "UPDATE settings SET value = '' WHERE key IN ('sms_last_sync_at', 'sms_last_sync_summary')"
    );
    await tx.runAsync(
      "UPDATE settings SET value = '0' WHERE key = 'sms_last_processed_ts'"
    );
  });
}

/**
 * Get budget status for a category in a month (spent / budget)
 */
export async function getBudgetStatus(db, categoryId, yearMonth) {
  const budget = await db.getFirstAsync(
    'SELECT amount FROM budgets WHERE category_id = ? AND month = ?',
    [categoryId, yearMonth]
  );
  const spent = await db.getFirstAsync(
    `SELECT COALESCE(SUM(amount), 0) as total FROM expenses
     WHERE category_id = ? AND date LIKE ?`,
    [categoryId, `${yearMonth}%`]
  );

  return {
    budget: budget?.amount ?? 0,
    spent: spent?.total ?? 0,
    percentage: budget?.amount ? ((spent?.total ?? 0) / budget.amount) * 100 : 0,
  };
}

export async function getTotalMonthlyBudget(db, yearMonth) {
  const result = await db.getFirstAsync(
    "SELECT value FROM settings WHERE key = ?",
    [`budget_${yearMonth}`]
  );
  return result ? parseFloat(result.value) : 0;
}

/**
 * Get the amount carried into a month from the previous completed month.
 */
export async function getMonthlyCarriedForwardBudget(db, yearMonth) {
  const disabled = await db.getFirstAsync(
    'SELECT value FROM settings WHERE key = ?',
    [`budget_carry_forward_disabled_${yearMonth}`]
  );
  if (disabled?.value === 'true') return 0;

  const result = await db.getFirstAsync(
    'SELECT carried_forward FROM monthly_budget_rollovers WHERE target_month = ?',
    [yearMonth]
  );
  return result?.carried_forward ?? 0;
}

async function computeRolloversInTx(tx, currentMonth, { fromMonth = null, forceRecalculate = false } = {}) {
  const earliest = await tx.getFirstAsync(`
    SELECT MIN(month) AS month FROM (
      SELECT substr(date, 1, 7) AS month FROM expenses
      UNION ALL
      SELECT substr(key, 8, 7) AS month FROM settings
        WHERE key GLOB 'budget_[0-9][0-9][0-9][0-9]-[0-9][0-9]'
      UNION ALL
      SELECT source_month AS month FROM monthly_budget_rollovers
    )
  `);
  if (!earliest?.month) {
    if (forceRecalculate) {
      await tx.runAsync('DELETE FROM monthly_budget_rollovers');
    }
    return;
  }

  const endMonth = previousMonth(currentMonth);
  let sourceMonth = earliest.month;
  if (fromMonth && /^\d{4}-\d{2}$/.test(fromMonth) && fromMonth > earliest.month) {
    sourceMonth = fromMonth;
  }

  while (sourceMonth <= endMonth) {
    const existing = await tx.getFirstAsync(
      'SELECT carried_forward FROM monthly_budget_rollovers WHERE source_month = ?',
      [sourceMonth]
    );

    if (forceRecalculate || !existing) {
      const carriedInRow = await tx.getFirstAsync(
        'SELECT carried_forward FROM monthly_budget_rollovers WHERE target_month = ?',
        [sourceMonth]
      );
      const carryDisabled = await tx.getFirstAsync(
        'SELECT value FROM settings WHERE key = ?',
        [`budget_carry_forward_disabled_${sourceMonth}`]
      );
      const regularRow = await tx.getFirstAsync(
        'SELECT value FROM settings WHERE key = ?',
        [`budget_${sourceMonth}`]
      );
      const expenseRow = await tx.getFirstAsync(
        `SELECT COALESCE(SUM(amount), 0) AS total FROM expenses WHERE date LIKE ?`,
        [`${sourceMonth}%`]
      );
      const regularBudget = Math.max(0, Number.parseFloat(regularRow?.value) || 0);
      const carriedIn = carryDisabled?.value === 'true'
        ? 0
        : Math.max(0, Number(carriedInRow?.carried_forward) || 0);
      const expenses = Number(expenseRow?.total) || 0;
      const remaining = Math.max(0, regularBudget + carriedIn - expenses);
      const carriedForward = remaining > 0 ? remaining : 0;
      const targetMonth = nextMonth(sourceMonth);

      await tx.runAsync(
        `INSERT INTO monthly_budget_rollovers
          (source_month, target_month, regular_budget, carried_in, expenses, remaining, carried_forward)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(source_month) DO UPDATE SET
           target_month = excluded.target_month,
           regular_budget = excluded.regular_budget,
           carried_in = excluded.carried_in,
           expenses = excluded.expenses,
           remaining = excluded.remaining,
           carried_forward = excluded.carried_forward,
           processed_at = datetime('now')`,
        [sourceMonth, targetMonth, regularBudget, carriedIn, expenses, remaining, carriedForward]
      );
    }

    sourceMonth = nextMonth(sourceMonth);
  }
}

/**
 * Close every completed month through the month before currentMonth. This is
 * safe to run on every startup: each source month is recorded transactionally
 * and uniquely, and missed months are processed in sequence.
 */
export async function processMonthlyBudgetRollovers(db, currentMonth) {
  if (!/^\d{4}-\d{2}$/.test(currentMonth || '')) return;

  await db.withExclusiveTransactionAsync(async (tx) => {
    await computeRolloversInTx(tx, currentMonth, { forceRecalculate: false });
  });
}

/**
 * Recalculate completed monthly budget rollovers from `fromMonth` (or earliest)
 * through the month before `currentMonth`. Used after historical SMS imports or
 * edits/deletions of past-month expenses so rollovers never double-count or go stale.
 */
export async function recalculateBudgetRollovers(db, currentMonth, fromMonth = null) {
  if (!/^\d{4}-\d{2}$/.test(currentMonth || '')) return;

  await db.withExclusiveTransactionAsync(async (tx) => {
    await computeRolloversInTx(tx, currentMonth, { fromMonth, forceRecalculate: true });
  });
}

function previousMonth(yearMonth) {
  const [year, month] = yearMonth.split('-').map(Number);
  return month === 1
    ? `${year - 1}-12`
    : `${year}-${String(month - 1).padStart(2, '0')}`;
}

function nextMonth(yearMonth) {
  const [year, month] = yearMonth.split('-').map(Number);
  return month === 12
    ? `${year + 1}-01`
    : `${year}-${String(month + 1).padStart(2, '0')}`;
}

/**
 * Save a month's regular budget. A zero budget also clears that month's carry-in;
 * entering a positive amount re-enables the normal carry-forward behavior.
 */
export async function setTotalMonthlyBudget(db, yearMonth, amount) {
  const carryDisabledKey = `budget_carry_forward_disabled_${yearMonth}`;
  await db.withExclusiveTransactionAsync(async (tx) => {
    await tx.runAsync(
      `INSERT INTO settings (key, value) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      [`budget_${yearMonth}`, amount.toString()]
    );

    if (Number(amount) === 0) {
      await tx.runAsync(
        `INSERT INTO settings (key, value) VALUES (?, 'true')
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
        [carryDisabledKey]
      );
    } else {
      await tx.runAsync('DELETE FROM settings WHERE key = ?', [carryDisabledKey]);
    }
  });
}

// =====================================================
// SETTINGS QUERIES
// =====================================================

/**
 * Get all settings as key-value object
 */
export async function getSettings(db) {
  const rows = await db.getAllAsync('SELECT * FROM settings');
  const settings = {};
  rows.forEach((row) => {
    settings[row.key] = row.value;
  });
  return settings;
}

/**
 * Set a setting value
 */
export async function setSetting(db, key, value) {
  await db.runAsync(
    `INSERT INTO settings (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    [key, value]
  );
}

// =====================================================
// SMS TRANSACTION TRACKING QUERIES
// =====================================================

/**
 * Get SMS review queue items (pending by default) joined with suggested category info.
 */
export async function getSmsReviewItems(db, status = 'pending') {
  return await db.getAllAsync(
    `SELECT r.*, c.name as suggested_category_name, c.icon as suggested_category_icon, c.color as suggested_category_color
     FROM sms_review_items r
     LEFT JOIN categories c ON r.suggested_category_id = c.id
     WHERE r.status = ?
     ORDER BY r.date DESC, r.created_at DESC`,
    [status]
  );
}

/**
 * Count pending SMS review items.
 */
export async function getPendingSmsReviewCount(db) {
  const row = await db.getFirstAsync(
    "SELECT COUNT(*) as count FROM sms_review_items WHERE status = 'pending'"
  );
  return row?.count ?? 0;
}

/**
 * Queue a flagged SMS transaction for user review (idempotent on sms_fingerprint).
 */
export async function upsertSmsReviewItem(db, item) {
  await db.runAsync(
    `INSERT OR IGNORE INTO sms_review_items (
      tx_type, transaction_nature, amount, date, time, counterparty,
      suggested_category_id, bank_name, account_masked, payment_method,
      upi_ref, sms_fingerprint, review_reason, matched_existing_id, status
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      item.tx_type,
      item.transaction_nature,
      item.amount,
      item.date,
      item.time || null,
      item.counterparty || null,
      item.suggested_category_id || null,
      item.bank_name || null,
      item.account_masked || null,
      item.payment_method || null,
      item.upi_ref || null,
      item.sms_fingerprint,
      item.review_reason,
      item.matched_existing_id || null,
      item.status || 'pending',
    ]
  );
}

/**
 * Mark a review item as approved or dismissed.
 */
export async function resolveSmsReviewItem(db, id, status = 'approved') {
  await db.runAsync('UPDATE sms_review_items SET status = ? WHERE id = ?', [status, id]);
}

/**
 * Dismiss a review item and record its fingerprint so it is not re-queued.
 */
export async function dismissSmsReviewItem(db, id) {
  await db.withExclusiveTransactionAsync(async (tx) => {
    const row = await tx.getFirstAsync('SELECT * FROM sms_review_items WHERE id = ?', [id]);
    if (row?.sms_fingerprint) {
      await tx.runAsync(
        `INSERT OR IGNORE INTO deleted_sms_transactions
          (sms_fingerprint, upi_ref, tx_type, amount, tx_date)
         VALUES (?, ?, ?, ?, ?)`,
        [row.sms_fingerprint, row.upi_ref || null, row.tx_type, row.amount, row.date]
      );
    }
    await tx.runAsync("UPDATE sms_review_items SET status = 'dismissed' WHERE id = ?", [id]);
  });
}

/**
 * Record a deleted SMS transaction fingerprint manually.
 */
export async function recordDeletedSmsTransaction(db, entry) {
  if (!entry?.sms_fingerprint) return;
  await db.runAsync(
    `INSERT OR IGNORE INTO deleted_sms_transactions
      (sms_fingerprint, upi_ref, tx_type, amount, tx_date)
     VALUES (?, ?, ?, ?, ?)`,
    [
      entry.sms_fingerprint,
      entry.upi_ref || null,
      entry.tx_type || null,
      entry.amount ?? null,
      entry.tx_date || null,
    ]
  );
}

/**
 * Check duplicate and deleted status for a parsed SMS transaction.
 * Returns { status: 'unique' | 'exact_duplicate' | 'deleted' | 'possible_duplicate', matchedId?: number }.
 */
export async function checkSmsDuplicateStatus(db, candidate) {
  const { smsFingerprint, upiRef, type, amount, date } = candidate;
  const isDebit = type === 'debit';
  const table = isDebit ? 'expenses' : 'incomes';

  // 1. Deleted previously by user
  const deletedByFp = await db.getFirstAsync(
    'SELECT id FROM deleted_sms_transactions WHERE sms_fingerprint = ?',
    [smsFingerprint]
  );
  if (deletedByFp) {
    return { status: 'deleted', reason: 'fingerprint' };
  }

  if (upiRef) {
    const deletedByRef = await db.getFirstAsync(
      'SELECT id FROM deleted_sms_transactions WHERE upi_ref = ? AND (tx_type = ? OR tx_type IS NULL)',
      [upiRef, type]
    );
    if (deletedByRef) {
      return { status: 'deleted', reason: 'upi_ref' };
    }
  }

  // 2. Exact SMS fingerprint already stored in expenses, incomes, or review queue
  const existingByFp = await db.getFirstAsync(
    `SELECT id FROM ${table} WHERE sms_fingerprint = ?`,
    [smsFingerprint]
  );
  if (existingByFp) {
    return { status: 'exact_duplicate', matchedId: existingByFp.id, reason: 'fingerprint' };
  }

  const existingInReview = await db.getFirstAsync(
    'SELECT id, status FROM sms_review_items WHERE sms_fingerprint = ?',
    [smsFingerprint]
  );
  if (existingInReview) {
    return { status: 'exact_duplicate', matchedId: existingInReview.id, reason: 'review_queue' };
  }

  // 3. Same UPI ref + same transaction direction (debit vs credit)
  if (upiRef) {
    const existingByRef = await db.getFirstAsync(
      `SELECT id FROM ${table} WHERE upi_ref = ?`,
      [upiRef]
    );
    if (existingByRef) {
      return { status: 'exact_duplicate', matchedId: existingByRef.id, reason: 'upi_ref' };
    }

    const reviewByRef = await db.getFirstAsync(
      'SELECT id FROM sms_review_items WHERE upi_ref = ? AND tx_type = ?',
      [upiRef, type]
    );
    if (reviewByRef) {
      return { status: 'exact_duplicate', matchedId: reviewByRef.id, reason: 'upi_ref_review' };
    }
  }

  // 4. Possible duplicate against an already-recorded transaction (e.g. manual entry)
  // within +/- 1 day and matching amount (or same SMS imported with different format).
  if (date && amount > 0) {
    const prevDay = shiftDateISO(date, -1);
    const nextDay = shiftDateISO(date, 1);
    const possible = await db.getFirstAsync(
      `SELECT id, date, notes FROM ${table}
       WHERE ABS(amount - ?) < 0.01
         AND date >= ? AND date <= ?
       ORDER BY CASE WHEN date = ? THEN 0 ELSE 1 END, id DESC
       LIMIT 1`,
      [amount, prevDay, nextDay, date]
    );
    if (possible) {
      return {
        status: 'possible_duplicate',
        matchedId: possible.id,
        matchedDate: possible.date,
        reason: 'amount_and_date',
      };
    }
  }

  return { status: 'unique' };
}

function shiftDateISO(dateStr, deltaDays) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(y, m - 1, d + deltaDays);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
}

/**
 * Get all user-learned merchant -> category rules.
 */
export async function getMerchantCategoryRules(db) {
  return await db.getAllAsync(
    `SELECT r.*, c.name as category_name, c.icon as category_icon, c.color as category_color
     FROM merchant_category_rules r
     JOIN categories c ON r.category_id = c.id
     ORDER BY r.updated_at DESC`
  );
}

/**
 * Save or update a merchant -> category preference.
 */
export async function upsertMerchantCategoryRule(db, merchantKey, displayName, categoryId) {
  if (!merchantKey || !categoryId) return;
  await db.runAsync(
    `INSERT INTO merchant_category_rules (merchant_key, display_name, category_id, updated_at)
     VALUES (?, ?, ?, datetime('now'))
     ON CONFLICT(merchant_key) DO UPDATE SET
       display_name = excluded.display_name,
       category_id = excluded.category_id,
       updated_at = datetime('now')`,
    [merchantKey, displayName || merchantKey, categoryId]
  );
}

/**
 * Delete a merchant -> category rule.
 */
export async function deleteMerchantCategoryRule(db, id) {
  await db.runAsync('DELETE FROM merchant_category_rules WHERE id = ?', [id]);
}

// =====================================================
// EXPORT / BACKUP QUERIES
// =====================================================

/**
 * Get all data for backup
 */
export async function getAllData(db) {
  const expenses = await db.getAllAsync('SELECT * FROM expenses ORDER BY date DESC');
  const incomes = await db.getAllAsync('SELECT * FROM incomes ORDER BY date DESC');
  const categories = await db.getAllAsync('SELECT * FROM categories ORDER BY id');
  const budgets = await db.getAllAsync('SELECT * FROM budgets ORDER BY month DESC');
  const rollovers = await db.getAllAsync('SELECT * FROM monthly_budget_rollovers ORDER BY source_month DESC');
  const merchantRules = await db.getAllAsync('SELECT * FROM merchant_category_rules ORDER BY id');
  const deletedSms = await db.getAllAsync('SELECT * FROM deleted_sms_transactions ORDER BY id');
  const smsReviewItems = await db.getAllAsync('SELECT * FROM sms_review_items ORDER BY id');
  const settings = await getSettings(db);

  return {
    expenses,
    incomes,
    categories,
    budgets,
    rollovers,
    merchantRules,
    deletedSms,
    smsReviewItems,
    settings,
    exportDate: new Date().toISOString(),
  };
}

/**
 * Restore data from backup
 */
export async function restoreData(db, data) {
  // Keep the onboarding flag so restoring an older backup doesn't replay onboarding.
  const previousSettings = await getSettings(db);

  // Clear existing data
  await db.execAsync('DELETE FROM expenses');
  await db.execAsync('DELETE FROM incomes');
  await db.execAsync('DELETE FROM budgets');
  await db.execAsync('DELETE FROM monthly_budget_rollovers');
  await db.execAsync('DELETE FROM sms_review_items');
  await db.execAsync('DELETE FROM deleted_sms_transactions');
  await db.execAsync('DELETE FROM merchant_category_rules');
  await db.execAsync('DELETE FROM categories');
  await db.execAsync('DELETE FROM settings');

  // Restore categories
  for (const cat of data.categories) {
    await db.runAsync(
      'INSERT INTO categories (id, name, icon, color, is_default, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      [cat.id, cat.name, cat.icon, cat.color, cat.is_default, cat.created_at]
    );
  }

  // Restore expenses
  for (const exp of data.expenses) {
    await db.runAsync(
      `INSERT INTO expenses (
        id, amount, category_id, date, notes, is_recurring, recurrence_interval,
        recurring_id, source, upi_ref, bank_name, account_masked, payment_method,
        counterparty, sms_fingerprint, import_timestamp, review_status, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        exp.id,
        exp.amount,
        exp.category_id,
        exp.date,
        exp.notes,
        exp.is_recurring ?? 0,
        exp.recurrence_interval ?? null,
        exp.recurring_id ?? null,
        exp.source || 'manual',
        exp.upi_ref ?? null,
        exp.bank_name ?? null,
        exp.account_masked ?? null,
        exp.payment_method ?? null,
        exp.counterparty ?? null,
        exp.sms_fingerprint ?? null,
        exp.import_timestamp ?? null,
        exp.review_status ?? null,
        exp.created_at,
        exp.updated_at,
      ]
    );
  }

  // Older backups have no recurring_id; rebuild the template/instance links so
  // generated entries are not mistaken for recurring templates.
  await db.execAsync(`
    UPDATE expenses
    SET recurring_id = (
      SELECT MIN(e2.id) FROM expenses e2
      WHERE e2.is_recurring = 1
        AND e2.category_id = expenses.category_id
        AND e2.amount = expenses.amount
        AND e2.recurrence_interval = expenses.recurrence_interval
    )
    WHERE is_recurring = 1 AND recurring_id IS NULL;
  `);

  for (const income of data.incomes || []) {
    await db.runAsync(
      `INSERT INTO incomes (
        id, amount, date, source, notes, source_type, upi_ref, bank_name,
        account_masked, payment_method, counterparty, sms_fingerprint,
        import_timestamp, review_status, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        income.id,
        income.amount,
        income.date,
        income.source || '',
        income.notes || '',
        income.source_type || 'manual',
        income.upi_ref ?? null,
        income.bank_name ?? null,
        income.account_masked ?? null,
        income.payment_method ?? null,
        income.counterparty ?? null,
        income.sms_fingerprint ?? null,
        income.import_timestamp ?? null,
        income.review_status ?? null,
        income.created_at,
      ]
    );
  }

  // Restore budgets
  for (const bud of data.budgets || []) {
    await db.runAsync(
      'INSERT INTO budgets (id, category_id, month, amount) VALUES (?, ?, ?, ?)',
      [bud.id, bud.category_id, bud.month, bud.amount]
    );
  }

  // Restore rollover history when available (older backups won't have it).
  for (const rollover of data.rollovers || []) {
    await db.runAsync(
      `INSERT INTO monthly_budget_rollovers
        (source_month, target_month, regular_budget, carried_in, expenses, remaining, carried_forward, processed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [rollover.source_month, rollover.target_month, rollover.regular_budget, rollover.carried_in,
        rollover.expenses, rollover.remaining, rollover.carried_forward, rollover.processed_at]
    );
  }

  // Restore merchant category rules, deleted SMS tracking, and review queue if present
  for (const rule of data.merchantRules || []) {
    await db.runAsync(
      `INSERT OR IGNORE INTO merchant_category_rules (id, merchant_key, display_name, category_id, updated_at)
       VALUES (?, ?, ?, ?, ?)`,
      [rule.id, rule.merchant_key, rule.display_name, rule.category_id, rule.updated_at]
    );
  }

  for (const del of data.deletedSms || []) {
    await db.runAsync(
      `INSERT OR IGNORE INTO deleted_sms_transactions (id, sms_fingerprint, upi_ref, tx_type, amount, tx_date, deleted_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [del.id, del.sms_fingerprint, del.upi_ref ?? null, del.tx_type ?? null, del.amount ?? null, del.tx_date ?? null, del.deleted_at]
    );
  }

  for (const item of data.smsReviewItems || []) {
    await db.runAsync(
      `INSERT OR IGNORE INTO sms_review_items (
        id, tx_type, transaction_nature, amount, date, time, counterparty,
        suggested_category_id, bank_name, account_masked, payment_method,
        upi_ref, sms_fingerprint, review_reason, matched_existing_id, status, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        item.id, item.tx_type, item.transaction_nature, item.amount, item.date,
        item.time ?? null, item.counterparty ?? null, item.suggested_category_id ?? null,
        item.bank_name ?? null, item.account_masked ?? null, item.payment_method ?? null,
        item.upi_ref ?? null, item.sms_fingerprint, item.review_reason,
        item.matched_existing_id ?? null, item.status || 'pending', item.created_at,
      ]
    );
  }

  // Restore settings
  if (data.settings) {
    for (const [key, value] of Object.entries(data.settings)) {
      await db.runAsync(
        'INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)',
        [key, value]
      );
    }
  }

  if (!data.settings?.onboarding_completed) {
    await db.runAsync(
      'INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)',
      ['onboarding_completed', previousSettings.onboarding_completed || 'true']
    );
  }
}
