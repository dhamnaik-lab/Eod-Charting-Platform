CREATE TABLE IF NOT EXISTS official_source_url_versions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  schema_version INTEGER NOT NULL CHECK (schema_version = 1),
  source_key TEXT NOT NULL,
  exchange TEXT NOT NULL,
  source_id TEXT,
  source_role TEXT,
  source_revision INTEGER NOT NULL CHECK (source_revision >= 1),
  url TEXT NOT NULL,
  parent_version_id INTEGER REFERENCES official_source_url_versions(id),
  batch_id TEXT NOT NULL,
  change_kind TEXT NOT NULL CHECK (
    change_kind IN ('BASELINE_IMPORT','MANUAL_OVERRIDE','CANDIDATE_PROMOTION','ROLLBACK')
  ),
  candidate_content_sha256 TEXT,
  validation_report_sha256 TEXT,
  operator_note TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (source_key, source_revision)
);

CREATE INDEX IF NOT EXISTS idx_official_source_url_versions_source_revision
  ON official_source_url_versions (source_key, source_revision DESC);
CREATE INDEX IF NOT EXISTS idx_official_source_url_versions_batch_id
  ON official_source_url_versions (batch_id);
CREATE INDEX IF NOT EXISTS idx_official_source_url_versions_parent_version_id
  ON official_source_url_versions (parent_version_id);

CREATE TABLE IF NOT EXISTS official_source_url_current (
  source_key TEXT PRIMARY KEY,
  current_version_id INTEGER NOT NULL REFERENCES official_source_url_versions(id),
  revision INTEGER NOT NULL CHECK (revision >= 1),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS official_source_review_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  schema_version INTEGER NOT NULL CHECK (schema_version = 1),
  source_key TEXT NOT NULL,
  source_id TEXT NOT NULL,
  source_role TEXT NOT NULL,
  base_version_id INTEGER NOT NULL REFERENCES official_source_url_versions(id),
  base_revision INTEGER NOT NULL,
  current_url TEXT NOT NULL,
  candidate_url TEXT,
  candidate_final_url TEXT,
  candidate_content_sha256 TEXT,
  validation_report_json TEXT,
  validation_report_sha256 TEXT,
  review_fingerprint TEXT NOT NULL,
  decision TEXT NOT NULL CHECK (
    decision IN ('KEEP_CURRENT','REJECT_CANDIDATE','APPROVE_PROMOTION','ROLLBACK_APPROVED')
  ),
  result_version_id INTEGER REFERENCES official_source_url_versions(id),
  result_status TEXT NOT NULL CHECK (
    result_status IN (
      'RECORDED',
      'PROMOTED',
      'PROMOTED_HEALTHY',
      'PROMOTED_HEALTH_CHECK_FAILED',
      'ROLLBACK_COMPLETED',
      'ROLLBACK_HEALTHY',
      'ROLLBACK_HEALTH_CHECK_FAILED'
    )
  ),
  operator_note TEXT,
  post_health_configuration_fingerprint TEXT,
  post_health_report_json TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  completed_at TEXT
);
