import { DEFAULT_CATEGORIES } from '../utils/constants';

const DATABASE_VERSION = 8;

/**
 * Initialize and migrate the database schema.
 * Called by SQLiteProvider's onInit callback.
 */
export async function migrateDbIfNeeded(db) {
  // Enable WAL mode for better performance
  await db.execAsync(`PRAGMA journal_mode = 'wal';`);

  // Check current version
  const result = await db.getFirstAsync('PRAGMA user_version');
  let currentVersion = result?.user_version ?? 0;

  if (currentVersion >= DATABASE_VERSION) {
    return;
  }

  if (currentVersion === 0) {
    // --- Categories table ---
    await db.execAsync(`
      CREATE TABLE IF NOT EXISTS categories (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL UNIQUE,
        icon TEXT DEFAULT 'ellipsis-horizontal',
        color TEXT DEFAULT '#888888',
        is_default INTEGER DEFAULT 0,
        created_at TEXT DEFAULT (datetime('now'))
      );
    `);

    // --- Expenses table ---
    await db.execAsync(`
      CREATE TABLE IF NOT EXISTS expenses (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        amount REAL NOT NULL,
        category_id INTEGER NOT NULL,
        date TEXT NOT NULL,
        notes TEXT DEFAULT '',
        is_recurring INTEGER DEFAULT 0,
        recurrence_interval TEXT DEFAULT NULL,
        created_at TEXT DEFAULT (datetime('now')),
        updated_at TEXT DEFAULT (datetime('now')),
        FOREIGN KEY (category_id) REFERENCES categories(id)
      );
    `);

    await db.execAsync(`
      CREATE TABLE IF NOT EXISTS incomes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        amount REAL NOT NULL,
        date TEXT NOT NULL,
        source TEXT DEFAULT '',
        notes TEXT DEFAULT '',
        created_at TEXT DEFAULT (datetime('now'))
      );
    `);

    // --- Budgets table ---
    await db.execAsync(`
      CREATE TABLE IF NOT EXISTS budgets (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        category_id INTEGER NOT NULL,
        month TEXT NOT NULL,
        amount REAL NOT NULL,
        UNIQUE(category_id, month),
        FOREIGN KEY (category_id) REFERENCES categories(id)
      );
    `);

    // --- Settings table ---
    await db.execAsync(`
      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `);

    // --- Create indices for performance ---
    await db.execAsync(`
      CREATE INDEX IF NOT EXISTS idx_expenses_date ON expenses(date);
      CREATE INDEX IF NOT EXISTS idx_expenses_category ON expenses(category_id);
      CREATE INDEX IF NOT EXISTS idx_budgets_month ON budgets(month);
    `);

    // --- Seed default categories ---
    for (const cat of DEFAULT_CATEGORIES) {
      await db.runAsync(
        'INSERT OR IGNORE INTO categories (name, icon, color, is_default) VALUES (?, ?, ?, ?)',
        [cat.name, cat.icon, cat.color, cat.is_default]
      );
    }

    // --- Seed default settings ---
    await db.runAsync(
      'INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)',
      ['currency', '₹']
    );
    await db.runAsync(
      'INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)',
      ['darkMode', 'system']
    );
    await db.runAsync(
      'INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)',
      ['onboarding_completed', 'false']
    );

    currentVersion = 1;
  }

  if (currentVersion === 1) {
    // Migration 2: Update default categories to refined monochrome shades
    for (const cat of DEFAULT_CATEGORIES) {
      await db.runAsync(
        'UPDATE categories SET color = ?, icon = ? WHERE name = ? AND is_default = 1',
        [cat.color, cat.icon, cat.name]
      );
    }
    currentVersion = 2;
  }

  if (currentVersion === 2) {
    // Migration 3: Give default categories distinct solid colors
    for (const cat of DEFAULT_CATEGORIES) {
      await db.runAsync(
        'UPDATE categories SET color = ? WHERE name = ? AND is_default = 1',
        [cat.color, cat.name]
      );
    }
    currentVersion = 3;
  }

  if (currentVersion === 3) {
    // Migration 4: Add income tracking
    await db.execAsync(`
      CREATE TABLE IF NOT EXISTS incomes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        amount REAL NOT NULL,
        date TEXT NOT NULL,
        source TEXT DEFAULT '',
        notes TEXT DEFAULT '',
        created_at TEXT DEFAULT (datetime('now'))
      );
      CREATE INDEX IF NOT EXISTS idx_incomes_date ON incomes(date);
    `);
    currentVersion = 4;
  }

  if (currentVersion === 4) {
    // Migration 5: Replace the old teal category palette
    for (const cat of DEFAULT_CATEGORIES) {
      await db.runAsync(
        'UPDATE categories SET color = ? WHERE name = ? AND is_default = 1',
        [cat.color, cat.name]
      );
    }
    currentVersion = 5;
  }

  if (currentVersion === 5) {
    // Migration 6: Link auto-generated recurring entries back to their template
    // so they are not themselves treated as recurring templates.
    const columns = await db.getAllAsync('PRAGMA table_info(expenses)');
    if (!columns.some((column) => column.name === 'recurring_id')) {
      await db.execAsync(
        'ALTER TABLE expenses ADD COLUMN recurring_id INTEGER DEFAULT NULL'
      );
    }

    // Backfill existing recurring rows: the earliest row in each series becomes
    // the template (linked to itself); later rows become its instances.
    await db.execAsync(`
      UPDATE expenses
      SET recurring_id = (
        SELECT MIN(e2.id) FROM expenses e2
        WHERE e2.is_recurring = 1
          AND e2.category_id = expenses.category_id
          AND e2.amount = expenses.amount
          AND e2.recurrence_interval = expenses.recurrence_interval
      )
      WHERE is_recurring = 1;
    `);
    currentVersion = 6;
  }

  if (currentVersion === 6) {
    // Migration 7: Persist completed monthly budget rollovers independently
    // from regular monthly budgets so they can be audited and never duplicated.
    await db.execAsync(`
      CREATE TABLE IF NOT EXISTS monthly_budget_rollovers (
        source_month TEXT PRIMARY KEY,
        target_month TEXT NOT NULL UNIQUE,
        regular_budget REAL NOT NULL DEFAULT 0,
        carried_in REAL NOT NULL DEFAULT 0,
        expenses REAL NOT NULL DEFAULT 0,
        remaining REAL NOT NULL DEFAULT 0,
        carried_forward REAL NOT NULL DEFAULT 0,
        processed_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE INDEX IF NOT EXISTS idx_budget_rollovers_target
        ON monthly_budget_rollovers(target_month);
    `);
    currentVersion = 7;
  }

  if (currentVersion === 7) {
    // Migration 8: Add SMS transaction metadata, review queue, deletion
    // tracking, and merchant-category memory tables without altering existing rows.
    const addMissingColumns = async (tableName, definitions) => {
      const existingCols = await db.getAllAsync(`PRAGMA table_info(${tableName})`);
      const existingNames = new Set(existingCols.map((c) => c.name));
      for (const [colName, colDef] of definitions) {
        if (!existingNames.has(colName)) {
          await db.execAsync(`ALTER TABLE ${tableName} ADD COLUMN ${colName} ${colDef}`);
        }
      }
    };

    await addMissingColumns('expenses', [
      ['source', "TEXT NOT NULL DEFAULT 'manual'"],
      ['upi_ref', 'TEXT DEFAULT NULL'],
      ['bank_name', 'TEXT DEFAULT NULL'],
      ['account_masked', 'TEXT DEFAULT NULL'],
      ['payment_method', 'TEXT DEFAULT NULL'],
      ['counterparty', 'TEXT DEFAULT NULL'],
      ['sms_fingerprint', 'TEXT DEFAULT NULL'],
      ['import_timestamp', 'TEXT DEFAULT NULL'],
      ['review_status', 'TEXT DEFAULT NULL'],
    ]);

    await addMissingColumns('incomes', [
      ['source_type', "TEXT NOT NULL DEFAULT 'manual'"],
      ['upi_ref', 'TEXT DEFAULT NULL'],
      ['bank_name', 'TEXT DEFAULT NULL'],
      ['account_masked', 'TEXT DEFAULT NULL'],
      ['payment_method', 'TEXT DEFAULT NULL'],
      ['counterparty', 'TEXT DEFAULT NULL'],
      ['sms_fingerprint', 'TEXT DEFAULT NULL'],
      ['import_timestamp', 'TEXT DEFAULT NULL'],
      ['review_status', 'TEXT DEFAULT NULL'],
    ]);

    await db.execAsync(`
      CREATE INDEX IF NOT EXISTS idx_expenses_sms_fingerprint ON expenses(sms_fingerprint);
      CREATE INDEX IF NOT EXISTS idx_expenses_upi_ref ON expenses(upi_ref);
      CREATE INDEX IF NOT EXISTS idx_incomes_sms_fingerprint ON incomes(sms_fingerprint);
      CREATE INDEX IF NOT EXISTS idx_incomes_upi_ref ON incomes(upi_ref);

      CREATE TABLE IF NOT EXISTS sms_review_items (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        tx_type TEXT NOT NULL,
        transaction_nature TEXT NOT NULL,
        amount REAL NOT NULL,
        date TEXT NOT NULL,
        time TEXT DEFAULT NULL,
        counterparty TEXT DEFAULT NULL,
        suggested_category_id INTEGER DEFAULT NULL,
        bank_name TEXT DEFAULT NULL,
        account_masked TEXT DEFAULT NULL,
        payment_method TEXT DEFAULT NULL,
        upi_ref TEXT DEFAULT NULL,
        sms_fingerprint TEXT NOT NULL UNIQUE,
        review_reason TEXT NOT NULL,
        matched_existing_id INTEGER DEFAULT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        created_at TEXT DEFAULT (datetime('now'))
      );

      CREATE INDEX IF NOT EXISTS idx_sms_review_status ON sms_review_items(status);

      CREATE TABLE IF NOT EXISTS deleted_sms_transactions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        sms_fingerprint TEXT NOT NULL UNIQUE,
        upi_ref TEXT DEFAULT NULL,
        tx_type TEXT DEFAULT NULL,
        amount REAL DEFAULT NULL,
        tx_date TEXT DEFAULT NULL,
        deleted_at TEXT DEFAULT (datetime('now'))
      );

      CREATE INDEX IF NOT EXISTS idx_deleted_sms_upi_ref ON deleted_sms_transactions(upi_ref);

      CREATE TABLE IF NOT EXISTS merchant_category_rules (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        merchant_key TEXT NOT NULL UNIQUE,
        display_name TEXT NOT NULL,
        category_id INTEGER NOT NULL,
        updated_at TEXT DEFAULT (datetime('now')),
        FOREIGN KEY (category_id) REFERENCES categories(id) ON DELETE CASCADE
      );
    `);

    const smsDefaultSettings = [
      ['sms_tracking_enabled', 'false'],
      ['sms_auto_record_expenses', 'true'],
      ['sms_auto_record_income', 'true'],
      ['sms_notifications_enabled', 'true'],
      ['sms_supported_banks', '["SBI"]'],
      ['sms_last_sync_at', ''],
      ['sms_last_sync_summary', ''],
      ['sms_last_processed_ts', '0'],
    ];
    for (const [key, value] of smsDefaultSettings) {
      await db.runAsync(
        'INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)',
        [key, value]
      );
    }

    currentVersion = 8;
  }

  await db.execAsync(`PRAGMA user_version = ${DATABASE_VERSION}`);
}
