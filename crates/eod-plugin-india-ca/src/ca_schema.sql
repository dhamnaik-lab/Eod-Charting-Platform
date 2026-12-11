-- India CA staging, reviewed apply receipts, and workflow indexes.

CREATE TABLE IF NOT EXISTS corporate_action_imports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  dedupe_key TEXT NOT NULL UNIQUE,
  exchange TEXT NOT NULL DEFAULT 'NSE',
  source TEXT NOT NULL,
  source_file TEXT,
  symbol TEXT,
  isin TEXT,
  bse_scrip_code TEXT,
  company_name TEXT,
  purpose_raw TEXT NOT NULL,
  ex_date TEXT,
  record_date TEXT,
  action_type TEXT NOT NULL DEFAULT 'OTHER',
  ratio_num REAL,
  ratio_den REAL,
  old_face_value REAL,
  new_face_value REAL,
  cash_amount REAL,
  factor REAL,
  price_factor REAL,
  parse_status TEXT NOT NULL DEFAULT 'NEEDS_REVIEW',
  review_status TEXT NOT NULL DEFAULT 'PENDING',
  message TEXT,
  approved_corporate_action_id INTEGER REFERENCES corporate_actions(id),
  imported_at TEXT NOT NULL DEFAULT (datetime('now')),
  approved_at TEXT
);

CREATE TABLE IF NOT EXISTS corporate_action_import_evidence (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  import_id INTEGER NOT NULL REFERENCES corporate_action_imports(id) ON DELETE CASCADE,
  source_code TEXT NOT NULL,
  source_locator TEXT,
  captured_at TEXT NOT NULL DEFAULT (datetime('now')),
  symbol_seen TEXT,
  isin_seen TEXT,
  company_name_seen TEXT,
  action_type_seen TEXT,
  event_date_seen TEXT,
  factor_seen REAL,
  raw_reference TEXT,
  note TEXT
);

CREATE TABLE IF NOT EXISTS corporate_action_split_bonus_chain_proofs (
  import_id INTEGER PRIMARY KEY REFERENCES corporate_action_imports(id) ON DELETE CASCADE,
  proof_json TEXT NOT NULL,
  fingerprint TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS corporate_action_import_decisions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  import_id INTEGER NOT NULL REFERENCES corporate_action_imports(id) ON DELETE CASCADE,
  decision_type TEXT NOT NULL,
  previous_symbol TEXT,
  previous_exchange TEXT,
  previous_isin TEXT,
  resolved_symbol TEXT,
  resolved_exchange TEXT,
  resolved_isin TEXT,
  reason TEXT NOT NULL,
  decided_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS corporate_action_fetch_coverage (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  exchange TEXT NOT NULL DEFAULT 'NSE',
  source TEXT NOT NULL,
  from_date TEXT NOT NULL,
  to_date TEXT NOT NULL,
  fetched_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (exchange, source, from_date, to_date)
);

CREATE TABLE IF NOT EXISTS historical_capital_action_backfill_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  exchange TEXT NOT NULL DEFAULT 'NSE',
  from_date TEXT NOT NULL,
  to_date TEXT NOT NULL,
  requested_symbols TEXT NOT NULL,
  stop_on_error INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'RUNNING',
  total_symbols INTEGER NOT NULL DEFAULT 0,
  completed_symbols INTEGER NOT NULL DEFAULT 0,
  failed_symbols INTEGER NOT NULL DEFAULT 0,
  rows_read INTEGER NOT NULL DEFAULT 0,
  rows_inserted INTEGER NOT NULL DEFAULT 0,
  rows_duplicate INTEGER NOT NULL DEFAULT 0,
  rows_evidence_attached INTEGER NOT NULL DEFAULT 0,
  rows_error INTEGER NOT NULL DEFAULT 0,
  rows_unresolved INTEGER NOT NULL DEFAULT 0,
  rows_parsed INTEGER NOT NULL DEFAULT 0,
  rows_unsupported INTEGER NOT NULL DEFAULT 0,
  parse_status_counts TEXT NOT NULL DEFAULT '{}',
  review_status_counts TEXT NOT NULL DEFAULT '{}',
  started_at TEXT NOT NULL DEFAULT (datetime('now')),
  completed_at TEXT,
  message TEXT
);

CREATE TABLE IF NOT EXISTS historical_capital_action_backfill_run_symbols (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id INTEGER NOT NULL REFERENCES historical_capital_action_backfill_runs(id) ON DELETE CASCADE,
  symbol TEXT NOT NULL,
  canonical_symbol TEXT,
  bse_scrip_code TEXT,
  status TEXT NOT NULL DEFAULT 'RUNNING',
  rows_read INTEGER NOT NULL DEFAULT 0,
  rows_inserted INTEGER NOT NULL DEFAULT 0,
  rows_duplicate INTEGER NOT NULL DEFAULT 0,
  rows_evidence_attached INTEGER NOT NULL DEFAULT 0,
  rows_error INTEGER NOT NULL DEFAULT 0,
  rows_unresolved INTEGER NOT NULL DEFAULT 0,
  rows_parsed INTEGER NOT NULL DEFAULT 0,
  rows_unsupported INTEGER NOT NULL DEFAULT 0,
  parse_status_counts TEXT NOT NULL DEFAULT '{}',
  review_status_counts TEXT NOT NULL DEFAULT '{}',
  warning_count INTEGER NOT NULL DEFAULT 0,
  error_message TEXT,
  started_at TEXT NOT NULL DEFAULT (datetime('now')),
  completed_at TEXT,
  message TEXT,
  UNIQUE (run_id, symbol)
);

CREATE TABLE IF NOT EXISTS historical_capital_action_backfill_run_outcomes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_symbol_id INTEGER NOT NULL REFERENCES historical_capital_action_backfill_run_symbols(id) ON DELETE CASCADE,
  source TEXT NOT NULL,
  requested_symbol TEXT,
  source_locator TEXT,
  outcome TEXT NOT NULL,
  import_id INTEGER REFERENCES corporate_action_imports(id) ON DELETE SET NULL,
  evidence_id INTEGER REFERENCES corporate_action_import_evidence(id) ON DELETE SET NULL,
  action_type TEXT,
  parse_status TEXT,
  review_status TEXT,
  message TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS scan_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  scope TEXT NOT NULL,
  action_types TEXT NOT NULL,
  started_at TEXT NOT NULL DEFAULT (datetime('now')),
  completed_at TEXT,
  status TEXT NOT NULL DEFAULT 'RUNNING',
  message TEXT,
  total_results INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS corporate_action_scan_results (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  scan_run_id INTEGER NOT NULL REFERENCES scan_runs(id) ON DELETE CASCADE,
  corporate_action_import_id INTEGER REFERENCES corporate_action_imports(id),
  corporate_action_id INTEGER REFERENCES corporate_actions(id),
  symbol TEXT,
  exchange TEXT NOT NULL DEFAULT 'NSE',
  scan_status TEXT NOT NULL,
  prev_trade_date TEXT,
  ex_trade_date TEXT,
  prev_close REAL,
  ex_open REAL,
  ex_close REAL,
  expected_factor REAL,
  actual_open_factor REAL,
  actual_close_factor REAL,
  confidence REAL,
  message TEXT,
  scanned_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS corporate_action_history_metadata (
  singleton_id INTEGER PRIMARY KEY CHECK (singleton_id = 1),
  database_instance_id TEXT NOT NULL UNIQUE DEFAULT (lower(hex(randomblob(16)))),
  schema_version INTEGER NOT NULL DEFAULT 1,
  created_at_utc TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS corporate_action_dividend_validation_checkpoints (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  import_id INTEGER NOT NULL,
  dependency_hash TEXT NOT NULL,
  result_json TEXT NOT NULL,
  result_hash TEXT NOT NULL,
  checked_at_utc TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS corporate_action_dividend_validation_current (
  import_id INTEGER PRIMARY KEY,
  checkpoint_id INTEGER NOT NULL REFERENCES corporate_action_dividend_validation_checkpoints(id)
);

CREATE TABLE IF NOT EXISTS corporate_action_activity_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  database_instance_id TEXT NOT NULL,
  operation_kind TEXT NOT NULL,
  requested_scope_json TEXT NOT NULL DEFAULT '{}',
  started_at_utc TEXT NOT NULL,
  completed_at_utc TEXT,
  outcome TEXT NOT NULL,
  requested_count INTEGER NOT NULL DEFAULT 0,
  checked_count INTEGER NOT NULL DEFAULT 0,
  eligible_count INTEGER NOT NULL DEFAULT 0,
  ineligible_count INTEGER NOT NULL DEFAULT 0,
  already_approved_count INTEGER NOT NULL DEFAULT 0,
  stale_count INTEGER NOT NULL DEFAULT 0,
  missing_count INTEGER NOT NULL DEFAULT 0,
  failed_count INTEGER NOT NULL DEFAULT 0,
  reused_count INTEGER NOT NULL DEFAULT 0,
  error_message TEXT,
  app_version TEXT NOT NULL,
  policy_version TEXT,
  scope_version TEXT,
  scope_fingerprint TEXT,
  created_at_utc TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS corporate_action_validation_report_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id INTEGER NOT NULL REFERENCES corporate_action_activity_runs(id) ON DELETE CASCADE,
  import_id INTEGER NOT NULL,
  result_code TEXT NOT NULL,
  reason_snapshot TEXT NOT NULL,
  current_action_type TEXT,
  current_parse_status TEXT,
  current_review_status TEXT,
  stored_approval_state TEXT,
  evidence_json TEXT,
  dependency_json TEXT,
  checked_at_utc TEXT NOT NULL,
  policy_version TEXT NOT NULL,
  UNIQUE (run_id, import_id)
);

INSERT OR IGNORE INTO corporate_action_history_metadata (singleton_id)
VALUES (1);

CREATE INDEX IF NOT EXISTS idx_corporate_action_imports_status
  ON corporate_action_imports(review_status, parse_status, action_type, ex_date);

CREATE INDEX IF NOT EXISTS idx_corporate_action_imports_symbol
  ON corporate_action_imports(exchange, symbol, ex_date);

CREATE INDEX IF NOT EXISTS idx_corporate_action_imports_isin
  ON corporate_action_imports(isin, ex_date);

CREATE INDEX IF NOT EXISTS idx_corporate_action_import_evidence_import
  ON corporate_action_import_evidence(import_id, captured_at DESC);

CREATE INDEX IF NOT EXISTS idx_corporate_action_import_decisions_import
  ON corporate_action_import_decisions(import_id, decided_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_corporate_action_import_evidence_source
  ON corporate_action_import_evidence(source_code, event_date_seen);

CREATE INDEX IF NOT EXISTS idx_corporate_action_fetch_coverage_range
  ON corporate_action_fetch_coverage(exchange, source, from_date, to_date);

CREATE INDEX IF NOT EXISTS idx_historical_backfill_runs_started_at
  ON historical_capital_action_backfill_runs(started_at DESC);

CREATE INDEX IF NOT EXISTS idx_historical_backfill_run_symbols_run
  ON historical_capital_action_backfill_run_symbols(run_id, status);

CREATE INDEX IF NOT EXISTS idx_historical_backfill_run_symbols_symbol
  ON historical_capital_action_backfill_run_symbols(symbol, status);

CREATE INDEX IF NOT EXISTS idx_historical_backfill_run_outcomes_symbol
  ON historical_capital_action_backfill_run_outcomes(run_symbol_id, outcome, id);

CREATE INDEX IF NOT EXISTS idx_historical_backfill_run_outcomes_import
  ON historical_capital_action_backfill_run_outcomes(import_id, evidence_id);

CREATE INDEX IF NOT EXISTS idx_scan_runs_started_at
  ON scan_runs(started_at DESC);

CREATE INDEX IF NOT EXISTS idx_corporate_action_scan_results_run
  ON corporate_action_scan_results(scan_run_id, scan_status);

CREATE INDEX IF NOT EXISTS idx_corporate_action_scan_results_import_latest
  ON corporate_action_scan_results(corporate_action_import_id, scanned_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_corporate_action_activity_runs_started
  ON corporate_action_activity_runs(started_at_utc DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_corporate_action_validation_items_run
  ON corporate_action_validation_report_items(run_id, id);

CREATE INDEX IF NOT EXISTS idx_corporate_action_validation_items_import
  ON corporate_action_validation_report_items(import_id, run_id DESC);

CREATE TABLE IF NOT EXISTS historical_identity_apply_runs (
  run_id TEXT PRIMARY KEY,
  completed_at TEXT NOT NULL,
  result_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS historical_identity_apply_run_rows (
  history_id INTEGER PRIMARY KEY,
  run_id TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS identity_apply_runs (
  run_id TEXT PRIMARY KEY,
  completed_at TEXT NOT NULL,
  result_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS bse_identity_apply_runs (
  run_id TEXT PRIMARY KEY,
  completed_at TEXT NOT NULL,
  result_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS bse_name_history_keys (
  event_key TEXT PRIMARY KEY,
  history_id INTEGER NOT NULL UNIQUE
);

CREATE TABLE IF NOT EXISTS bse_name_history_apply_runs (
  run_id TEXT PRIMARY KEY,
  completed_at TEXT NOT NULL,
  new_name_changes INTEGER NOT NULL,
  result_json TEXT NOT NULL
);
