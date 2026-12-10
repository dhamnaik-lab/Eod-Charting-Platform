//! Compatibility re-export of the promoted Core batch runtime.
//!
//! New Core callers should import `crate::batch_runtime` directly.
#[allow(unused_imports)]
pub(super) use crate::batch_runtime::{
    open_staging_connection, retry_busy, BatchCancellation, BatchRun, BatchStop, DownloadWorkers,
};

#[cfg(test)]
mod tests {
    use rusqlite::Connection;

    #[test]
    fn failed_source_result_is_logged_without_running_schema_bootstrap() {
        let connection = Connection::open_in_memory().unwrap();
        connection.execute_batch("CREATE TABLE download_log (id INTEGER PRIMARY KEY,trade_date TEXT,exchange TEXT,rows_inserted INTEGER,max_volume INTEGER,status TEXT,note TEXT,downloaded_at TEXT,UNIQUE(trade_date,exchange)); CREATE TABLE protected(value TEXT); INSERT INTO protected VALUES('unchanged')").unwrap();
        let result = crate::bhavcopy::calendar::failed_download_result(
            "BSE",
            "1991-02-14",
            "source transport error",
        );
        crate::bhavcopy::ingestion::upsert_download_log_entry(&connection, &result).unwrap();
        let row: (String, String, i64) = connection
            .query_row(
                "SELECT status,note,rows_inserted FROM download_log",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .unwrap();
        assert_eq!(row, ("error".into(), "source transport error".into(), 0));
        assert_eq!(
            connection
                .query_row("SELECT value FROM protected", [], |r| r.get::<_, String>(0))
                .unwrap(),
            "unchanged"
        );
        assert_eq!(
            connection
                .query_row(
                    "SELECT count(*) FROM sqlite_master WHERE type='table'",
                    [],
                    |r| r.get::<_, i64>(0)
                )
                .unwrap(),
            2
        );
    }
}
