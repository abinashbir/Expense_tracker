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
 * Add a new expense
 */
export async function addExpense(db, expense) {
  const result = await db.runAsync(
    `INSERT INTO expenses (amount, category_id, date, notes)
     VALUES (?, ?, ?, ?)`,
    [expense.amount, expense.category_id, expense.date, expense.notes || '']
  );
  return result.lastInsertRowId;
}

/**
 * Update an existing expense
 */
export async function updateExpense(db, id, expense) {
  await db.runAsync(
    `UPDATE expenses SET
      amount = ?, category_id = ?, date = ?, notes = ?,
      updated_at = datetime('now')
     WHERE id = ?`,
    [
      expense.amount,
      expense.category_id,
      expense.date,
      expense.notes || '',
      id,
    ]
  );
}

/**
 * Delete an expense
 */
export async function deleteExpense(db, id) {
  await db.runAsync('DELETE FROM expenses WHERE id = ?', [id]);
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
    `INSERT INTO incomes (amount, date, source, notes)
     VALUES (?, ?, ?, ?)`,
    [income.amount, income.date, income.source || '', income.notes || '']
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
    `UPDATE incomes SET amount = ?, date = ?, source = ?, notes = ? WHERE id = ?`,
    [income.amount, income.date, income.source || '', income.notes || '', id]
  );
}

/**
 * Delete an income
 */
export async function deleteIncome(db, id) {
  await db.runAsync('DELETE FROM incomes WHERE id = ?', [id]);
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
    await tx.runAsync('DELETE FROM categories WHERE is_default = 0');
    await tx.runAsync(
      "DELETE FROM settings WHERE key GLOB 'budget_[0-9][0-9][0-9][0-9]-[0-9][0-9]'"
    );
    await tx.runAsync(
      "DELETE FROM settings WHERE key GLOB 'budget_carry_forward_disabled_[0-9][0-9][0-9][0-9]-[0-9][0-9]'"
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

/**
 * Close every completed month through the month before currentMonth. This is
 * safe to run on every startup: each source month is recorded transactionally
 * and uniquely, and missed months are processed in sequence.
 */
export async function processMonthlyBudgetRollovers(db, currentMonth) {
  if (!/^\d{4}-\d{2}$/.test(currentMonth || '')) return;

  await db.withExclusiveTransactionAsync(async (tx) => {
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
    if (!earliest?.month) return;

    const endMonth = previousMonth(currentMonth);
    let sourceMonth = earliest.month;

    while (sourceMonth <= endMonth) {
      const existing = await tx.getFirstAsync(
        'SELECT carried_forward FROM monthly_budget_rollovers WHERE source_month = ?',
        [sourceMonth]
      );

      if (!existing) {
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
          `INSERT OR IGNORE INTO monthly_budget_rollovers
            (source_month, target_month, regular_budget, carried_in, expenses, remaining, carried_forward)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
          [sourceMonth, targetMonth, regularBudget, carriedIn, expenses, remaining, carriedForward]
        );
      }

      sourceMonth = nextMonth(sourceMonth);
    }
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
// RECURRING EXPENSE QUERIES
// =====================================================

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
  const settings = await getSettings(db);

  return { expenses, incomes, categories, budgets, rollovers, settings, exportDate: new Date().toISOString() };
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
      `INSERT INTO expenses (id, amount, category_id, date, notes, is_recurring, recurrence_interval, recurring_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [exp.id, exp.amount, exp.category_id, exp.date, exp.notes, exp.is_recurring, exp.recurrence_interval, exp.recurring_id ?? null, exp.created_at, exp.updated_at]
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
      'INSERT INTO incomes (id, amount, date, source, notes, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      [income.id, income.amount, income.date, income.source || '', income.notes || '', income.created_at]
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
