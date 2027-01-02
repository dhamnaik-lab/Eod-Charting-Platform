//! Tests of the official holidays: the readers of the notices, the saved calendars and the
//! registry of their sources.
use super::*;
use crate::calendar_pure::weekday_name;
use crate::calendar_store::get_exchange_holiday_name;
use crate::holiday_parsers::parse_bse_notice;
use chrono::{Datelike, NaiveDate};

mod hol03_tests {
    use super::*;
    fn fixture_nse() -> Vec<u8> {
        // All entries are synthetic, not purported exchange records.
        let rows:Vec<_> = (1..=16).map(|day| {
            let d=NaiveDate::from_ymd_opt(2026,6,day).unwrap();
            serde_json::json!({"tradingDate":d.format("%d-%b-%Y").to_string(), "weekDay":weekday_name(d.weekday()),"description":format!("Fixture {day}")})
        }).collect();
        serde_json::to_vec(&serde_json::json!({"CM":rows,"CD":[]})).unwrap()
    }
    #[test]
    fn hol03_nse_accepts_only_cm_and_validated_year() {
        assert_eq!(
            parse_nse_cash_market(&fixture_nse(), 2026).unwrap().len(),
            16
        );
        assert!(parse_nse_cash_market(&fixture_nse(), 2027).is_err());
        assert!(parse_nse_cash_market(br#"{"CD":[]}"#, 2026).is_err());
    }
    #[test]
    fn hol03_bse_parses_2026_equity_circular_dates_and_amendment() {
        let weekdays = [
            ("26-Jan-26", "Monday"),
            ("03-Mar-26", "Tuesday"),
            ("26-Mar-26", "Thursday"),
            ("31-Mar-26", "Tuesday"),
            ("03-Apr-26", "Friday"),
            ("14-Apr-26", "Tuesday"),
            ("01-May-26", "Friday"),
            ("28-May-26", "Thursday"),
            ("26-Jun-26", "Friday"),
            ("14-Sep-26", "Monday"),
            ("02-Oct-26", "Friday"),
            ("20-Oct-26", "Tuesday"),
            ("10-Nov-26", "Tuesday"),
            ("24-Nov-26", "Tuesday"),
            ("25-Dec-26", "Friday"),
        ];
        let weekends = [
            ("15-Feb-26", "Sunday"),
            ("21-Mar-26", "Saturday"),
            ("15-Aug-26", "Saturday"),
            ("08-Nov-26", "Sunday"),
        ];
        let mut html=String::from("<html>Notice No. 20251212-8 Subject Trading Holidays for the Calendar Year 2026 for Equity and Equity Derivatives Segments Trading Members are hereby informed Sr.No. Holidays Date Day ");
        for (i, (date, weekday)) in weekdays.iter().enumerate() {
            html.push_str(&format!(
                "<tr><td>{}</td><td>Fixture Holiday</td><td>{date}</td><td>{weekday}</td></tr>",
                i + 1
            ));
        }
        html.push_str(
            " Following Holidays are Falling on Saturday / Sunday Sr.No. Holidays Date Day ",
        );
        for (i, (date, weekday)) in weekends.iter().enumerate() {
            html.push_str(&format!(
                "<tr><td>{}</td><td>Fixture Holiday</td><td>{date}</td><td>{weekday}</td></tr>",
                i + 1
            ));
        }
        html.push_str(" Muhurat Trading</html>");
        let base = parse_bse_base(html.as_bytes(), 2026).unwrap();
        assert_eq!(base.len(), 19);
        let amended = b"Notice No. 20260112-8 Subject Trading Holiday on account of Municipal Corporation Elections in Maharashtra 2026 January 15, 2026 Equity Segment";
        let extra = validate_bse_2026_amendment(amended).unwrap();
        assert_eq!(extra.date, "2026-01-15");
        let mut rows = base;
        rows.push(extra);
        assert_eq!(validate_rows(rows, 2026).unwrap().len(), 20);
    }

    #[test]
    fn hol03_bse_wrong_notice_and_amendment_fail_closed() {
        assert!(parse_bse_base(b"a third-party holiday page", 2026).is_err());
        assert!(validate_bse_2026_amendment(b"An HTML error page").is_err());
        assert!(parse_bse_base(b"test", 2027).is_err());
    }
    #[test]
    fn hol03_snapshot_schema_and_lookup_is_exchange_scoped() {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch("CREATE TABLE market_holidays(date TEXT NOT NULL UNIQUE,name TEXT NOT NULL,source TEXT NOT NULL); CREATE TABLE official_exchange_holiday_snapshots(exchange TEXT,year INTEGER,source_urls TEXT,source_sha256 TEXT,accepted_at TEXT,record_count INTEGER,PRIMARY KEY(exchange,year)); CREATE TABLE official_exchange_holidays(exchange TEXT,year INTEGER,date TEXT,name TEXT,PRIMARY KEY(exchange,year,date));").unwrap();
        db.execute(
            "INSERT INTO market_holidays VALUES('2026-01-15','Legacy','BUILTIN')",
            [],
        )
        .unwrap();
        db.execute(
            "INSERT INTO official_exchange_holiday_snapshots VALUES ('NSE',2026,'u','h','t',1)",
            [],
        )
        .unwrap();
        db.execute("INSERT INTO official_exchange_holidays VALUES ('NSE',2026,'2026-01-15','NSE official')",[]).unwrap();
        assert_eq!(
            get_exchange_holiday_name(&db, "NSE", "2026-01-15").unwrap(),
            Some("NSE official".into())
        );
        assert_eq!(
            get_exchange_holiday_name(&db, "BSE", "2026-01-15").unwrap(),
            Some("NSE official".into())
        );
        assert_eq!(
            get_exchange_holiday_name(&db, "NSE_INDEX", "2026-01-15").unwrap(),
            Some("NSE official".into())
        );
        db.execute(
            "INSERT INTO market_holidays VALUES('2026-01-16','User global','USER')",
            [],
        )
        .unwrap();
        assert_eq!(
            get_exchange_holiday_name(&db, "NSE", "2026-01-16").unwrap(),
            Some("User global".into())
        );
        db.execute(
            "INSERT INTO market_holidays VALUES('2027-01-15','Legacy next year','BUILTIN')",
            [],
        )
        .unwrap();
        // PHASE-1: a year without an accepted official snapshot no longer reads
        // unverified BUILTIN seed rows; only manual USER rows apply.
        assert_eq!(
            get_exchange_holiday_name(&db, "NSE", "2027-01-15").unwrap(),
            None
        );
        db.execute("INSERT INTO official_exchange_holidays VALUES ('NSE',2026,'2026-11-08','Muhurat holiday')",[]).unwrap();
        assert_eq!(
            get_exchange_holiday_name(&db, "NSE", "2026-11-08").unwrap(),
            None
        );
    }
    #[test]
    fn hol03_fk_parent_first_acceptance_and_idempotent_reaccept() {
        let mut db = Connection::open_in_memory().unwrap();
        db.execute_batch("PRAGMA foreign_keys=ON; CREATE TABLE official_exchange_holiday_snapshots (exchange TEXT NOT NULL CHECK(exchange IN ('NSE','BSE')), year INTEGER NOT NULL, source_urls TEXT NOT NULL, source_sha256 TEXT NOT NULL, accepted_at TEXT NOT NULL, record_count INTEGER NOT NULL, PRIMARY KEY(exchange,year)); CREATE TABLE official_exchange_holidays (exchange TEXT NOT NULL CHECK(exchange IN ('NSE','BSE')), year INTEGER NOT NULL, date TEXT NOT NULL, name TEXT NOT NULL, PRIMARY KEY(exchange,year,date), FOREIGN KEY(exchange,year) REFERENCES official_exchange_holiday_snapshots(exchange,year));").unwrap();
        let make_preview = |name: &str| OfficialHolidayExchangePreview {
            exchange: "NSE".into(),
            verified: true,
            message: String::new(),
            source_urls: vec![NSE_URL.into()],
            source_sha256: Some("fixture-sha".into()),
            holidays: vec![OfficialHolidayRow {
                date: "2026-01-15".into(),
                name: name.into(),
            }],
            new_dates: vec![],
            legacy_only_dates: vec![],
            changed_names: vec![],
        };
        let tx = db.transaction().unwrap();
        assert_eq!(
            write_verified_exchange_snapshot(&tx, &make_preview("Fixture A"), 2026).unwrap(),
            1
        );
        tx.commit().unwrap();
        let mut fk_check = db.prepare("PRAGMA foreign_key_check").unwrap();
        let mut violations = fk_check.query([]).unwrap();
        assert!(violations.next().unwrap().is_none());
        drop(violations);
        drop(fk_check);
        let tx = db.transaction().unwrap();
        assert_eq!(
            write_verified_exchange_snapshot(&tx, &make_preview("Fixture B"), 2026).unwrap(),
            1
        );
        tx.commit().unwrap();
        let rows: i64 = db.query_row("SELECT COUNT(*) FROM official_exchange_holidays WHERE exchange='NSE' AND year=2026",[],|row|row.get(0)).unwrap();
        let name: String = db
            .query_row(
                "SELECT name FROM official_exchange_holidays WHERE exchange='NSE' AND year=2026",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!((rows, name), (1, "Fixture B".into()));
        let mut invalid = make_preview("bad");
        invalid.verified = false;
        let tx = db.transaction().unwrap();
        assert!(write_verified_exchange_snapshot(&tx, &invalid, 2026).is_err());
        tx.rollback().unwrap();
    }
}

mod hol06_tests {
    use super::*;

    #[test]
    fn hol06_source_url_policy_is_https_and_host_pinned() {
        assert!(validate_holiday_source_url(
            "https://www.nseindia.com/api/holiday-master?type=trading"
        )
        .is_ok());
        assert!(validate_holiday_source_url(
            "https://www.bseindia.com/markets/MarketInfo/DispNewNoticesCirculars.aspx?page=20251212-8"
        )
        .is_ok());
        assert!(validate_holiday_source_url("http://www.nseindia.com/api").is_err());
        assert!(validate_holiday_source_url("https://evil.example.com/holidays").is_err());
        assert!(validate_holiday_source_url("https://www.nseindia.com.evil.example/h").is_err());
        assert!(validate_holiday_source_url("not a url").is_err());
        assert!(validate_holiday_source_url("").is_err());
    }

    #[test]
    fn hol06_parser_is_derived_from_exchange_not_user_input() {
        assert_eq!(parser_for_exchange("NSE").unwrap(), "NSE_JSON");
        assert_eq!(parser_for_exchange("BSE").unwrap(), "BSE_NOTICE_HTML");
        assert!(parser_for_exchange("NSE_INDEX").is_err());
        assert!(parser_for_exchange("bse").is_err());
    }

    #[test]
    fn hol06_registry_presence_is_the_year_gate() {
        // A year without a registered document fails closed before any network
        // call, so an unsupported year can never silently return an empty calendar.
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch(crate::migration::SCHEMA).unwrap();
        let client = source_client().unwrap();
        let error = fetch_exchange_from_registry(&client, &db, "NSE", 2023).unwrap_err();
        assert!(
            error.contains("No official holiday source is registered"),
            "{error}"
        );
        let error = fetch_exchange_from_registry(&client, &db, "BSE", 2025).unwrap_err();
        assert!(
            error.contains("No official holiday source is registered"),
            "{error}"
        );
        // 2026 is registered for both exchanges, so it must not fail on registry.
        assert!(registry_documents(&db, "NSE", 2026).unwrap().len() == 1);
        assert!(registry_documents(&db, "BSE", 2026).unwrap().len() == 2);
    }

    /// A new year is added as data: the window saves its link, and the sync then finds it.
    #[test]
    fn a_saved_source_link_adds_a_year_and_a_second_save_replaces_it() {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch(crate::migration::SCHEMA).unwrap();
        let link = "https://www.nseindia.com/api/holiday-master?type=trading";
        let saved =
            upsert_holiday_source_url_to_connection(&db, "NSE", 2027, link, Vec::new(), None)
                .unwrap();
        assert_eq!((saved.year, saved.document_index), (2027, 0));
        assert_eq!(saved.url, link);
        assert_eq!(saved.parser, "NSE_JSON");
        assert_eq!(registry_documents(&db, "NSE", 2027).unwrap().len(), 1);

        let notice = "https://www.bseindia.com/markets/MarketInfo/DispNewNoticesCirculars.aspx?page=20251212-9";
        let fragments = vec!["Notice No. 20251212-9".to_string()];
        let saved = upsert_holiday_source_url_to_connection(
            &db,
            "BSE",
            2026,
            notice,
            fragments.clone(),
            Some("Corrected"),
        )
        .unwrap();
        assert_eq!((saved.url.as_str(), saved.document_index), (notice, 0));
        assert_eq!(saved.required_fragments, fragments);
        assert_eq!(saved.operator_note.as_deref(), Some("Corrected"));
        // The amendment, a second document of the same year, is not touched.
        let documents = registry_documents(&db, "BSE", 2026).unwrap();
        assert_eq!(documents.len(), 2);
        assert_eq!(documents[1].parser, "BSE_AMENDMENT_2026");

        for (exchange, year, url) in [
            ("NSE", 1980, link),
            ("NFO", 2027, link),
            ("NSE", 2027, "https://example.com/holidays"),
        ] {
            assert!(upsert_holiday_source_url_to_connection(
                &db,
                exchange,
                year,
                url,
                Vec::new(),
                None
            )
            .is_err());
        }
        assert!(upsert_holiday_source_url_to_connection(
            &db,
            "NSE",
            2027,
            link,
            vec![" ".to_string()],
            None
        )
        .is_err());
    }
}

mod hol06_bse_date_formats {
    use super::*;

    fn long_form_notice(dates: &[&str]) -> Vec<u8> {
        let mut body = String::from("Trading Members are hereby informed ");
        for (index, iso) in dates.iter().enumerate() {
            let date = NaiveDate::parse_from_str(iso, "%Y-%m-%d").unwrap();
            let weekday = weekday_name(date.weekday());
            body.push_str(&format!(
                "{} Holiday {} {:02},{} {} ", // N Holiday <MonthName> <DD>,<YYYY> <Weekday>
                index + 1,
                date.format("%B"),
                date.day(),
                date.year(),
                weekday,
            ));
        }
        format!("<html>{body}</html>").into_bytes()
    }

    const Y2023: &[&str] = &[
        "2023-01-26",
        "2023-03-07",
        "2023-03-30",
        "2023-04-04",
        "2023-04-07",
        "2023-04-14",
        "2023-05-01",
        "2023-06-29",
        "2023-08-15",
        "2023-09-19",
        "2023-10-02",
        "2023-10-24",
        "2023-11-14",
        "2023-11-27",
        "2023-12-25",
    ];

    #[test]
    fn parses_the_older_long_date_notice_layout() {
        let rows = parse_bse_notice(&long_form_notice(Y2023), 2023, &[], Some(15)).unwrap();
        assert_eq!(rows.len(), 15);
        assert_eq!(rows[0].date, "2023-01-26");
        // The month token belongs to the date, so it is not part of the name.
        assert_eq!(rows[0].name, "Holiday");
        assert_eq!(rows[14].date, "2023-12-25");
        // A row-count mismatch still fails closed.
        assert!(parse_bse_notice(&long_form_notice(Y2023), 2023, &[], Some(19)).is_err());
        // A wrong year fails closed.
        assert!(parse_bse_notice(&long_form_notice(Y2023), 2024, &[], Some(15)).is_err());
    }

    #[test]
    fn still_parses_the_2026_short_date_layout() {
        let mut body = String::from("Trading Members are hereby informed ");
        for (index, iso) in Y2023.iter().enumerate() {
            let date = NaiveDate::parse_from_str(iso, "%Y-%m-%d").unwrap();
            let weekday = weekday_name(date.weekday());
            body.push_str(&format!(
                "{} Holiday {} {} ",
                index + 1,
                date.format("%d-%b-%y"),
                weekday
            ));
        }
        let html = format!("<html>{body}</html>").into_bytes();
        let rows = parse_bse_notice(&html, 2023, &[], Some(15)).unwrap();
        assert_eq!(rows.len(), 15);
        assert_eq!(rows[0].date, "2023-01-26");
    }

    #[test]
    fn weekday_mismatch_fails_closed() {
        let good = String::from_utf8(long_form_notice(Y2023)).unwrap();
        let broken = good.replacen("Thursday", "Friday", 1);
        assert!(parse_bse_notice(broken.as_bytes(), 2023, &[], Some(15)).is_err());
    }
}

mod hol06_bse_third_layout {
    use super::*;

    // The 2024 BSE notice writes "26 January 2024", a three-token date.
    fn notice_2024(rows: usize) -> Vec<u8> {
        let mut body = String::from("Trading Members are hereby informed ");
        for day in 1..=rows {
            let date = NaiveDate::from_ymd_opt(2024, 1, day as u32).unwrap();
            let weekday = weekday_name(date.weekday());
            body.push_str(&format!(
                "{} Holiday {:02} {} {} ",
                day,
                date.day(),
                date.format("%B"),
                date.year()
            ));
            body.push_str(&format!("{} ", weekday));
        }
        format!("<html>{body}</html>").into_bytes()
    }

    #[test]
    fn parses_day_month_year_notices() {
        let rows = parse_bse_notice(&notice_2024(12), 2024, &[], Some(12)).unwrap();
        assert_eq!(rows.len(), 12);
        assert_eq!(rows[0].date, "2024-01-01");
        // The day token belongs to the date, so it is not part of the name.
        assert_eq!(rows[0].name, "Holiday");
        // Weekday mismatch still fails closed for this layout too.
        let broken = String::from_utf8(notice_2024(12))
            .unwrap()
            .replacen("Monday", "Tuesday", 1);
        assert!(parse_bse_notice(broken.as_bytes(), 2024, &[], Some(12)).is_err());
        // A wrong row count is still refused.
        assert!(parse_bse_notice(&notice_2024(12), 2024, &[], Some(19)).is_err());
    }
}

mod hol06_csv_import {
    use super::*;

    fn csv_of(exchange: &str, year: i32, count: usize) -> String {
        let mut text = String::from(
            "exchange,year,date,name,source_urls,source_sha256
",
        );
        for day in 1..=count {
            text.push_str(&format!(
                "{exchange},{year},{year}-01-{day:02},Holiday {day},https://example.org/n,ABC
"
            ));
        }
        text
    }

    #[test]
    fn accepts_a_well_formed_block() {
        let rows = parse_official_holiday_csv(&csv_of("BSE", 2027, 12)).unwrap();
        assert_eq!(rows.len(), 12);
        assert_eq!(rows[0].exchange, "BSE");
        assert_eq!(rows[0].year, 2027);
        assert_eq!(
            rows[0].source_urls.as_deref(),
            Some("https://example.org/n")
        );
    }

    #[test]
    fn rejects_bad_exchange_year_and_date() {
        assert!(parse_official_holiday_csv(&csv_of("NSEX", 2027, 12)).is_err());
        // date must belong to the declared year
        let mut text = csv_of("NSE", 2027, 12);
        text = text.replace("NSE,2027,2027-01-03", "NSE,2027,2026-01-03");
        assert!(parse_official_holiday_csv(&text).is_err());
        // duplicate (exchange, date)
        let mut text = csv_of("NSE", 2027, 12);
        text = text.replace("NSE,2027,2027-01-05", "NSE,2027,2027-01-04");
        assert!(parse_official_holiday_csv(&text).is_err());
        // malformed date
        let mut text = csv_of("NSE", 2027, 12);
        text = text.replace("NSE,2027,2027-01-06", "NSE,2027,06-01-2027");
        assert!(parse_official_holiday_csv(&text).is_err());
    }

    #[test]
    fn rejects_missing_columns_and_implausible_counts() {
        assert!(parse_official_holiday_csv(
            "date,name
2027-01-01,Holi
"
        )
        .is_err());
        // too few rows for an annual calendar
        assert!(parse_official_holiday_csv(&csv_of("NSE", 2027, 5)).is_err());
        // empty file
        assert!(parse_official_holiday_csv(
            "exchange,year,date,name
"
        )
        .is_err());
    }
}

mod accepting_a_preview {
    use super::*;
    use std::cell::Cell;

    fn pending(db: &Connection, folder: &Path) -> String {
        let preview = |exchange: &str, verified: bool| OfficialHolidayExchangePreview {
            exchange: exchange.into(),
            verified,
            message: String::new(),
            source_urls: vec![NSE_URL.into()],
            source_sha256: verified.then(|| "fixture-sha".into()),
            holidays: vec![OfficialHolidayRow {
                date: "2026-01-15".into(),
                name: "Fixture".into(),
            }],
            new_dates: vec![],
            legacy_only_dates: vec![],
            changed_names: vec![],
        };
        *preview_slot().lock().unwrap() = Some(PendingPreview {
            created: Instant::now(),
            db_folder: folder.to_path_buf(),
            legacy_hash: legacy_hash(db).unwrap(),
            original_snapshot_hash: snapshot_hash(db).unwrap(),
            data: OfficialHolidaySyncPreview {
                token: "token".into(),
                year: 2026,
                exchanges: vec![preview("NSE", true), preview("BSE", false)],
            },
        });
        "token".into()
    }

    /// The app used to do this with its own state, so no test could reach it.
    #[test]
    fn it_is_saved_once_and_only_in_the_database_that_it_was_made_for() {
        let file = std::env::temp_dir().join(format!("holiday-accept-{}.db", std::process::id()));
        let _ = std::fs::remove_file(&file);
        let db = Connection::open(&file).unwrap();
        db.execute_batch(crate::migration::SCHEMA).unwrap();
        let count = || -> i64 {
            db.query_row("SELECT COUNT(*) FROM official_exchange_holidays", [], |r| {
                r.get(0)
            })
            .unwrap()
        };
        let here = PathBuf::from("here");
        let open = |_: &PathBuf| Connection::open(&file).map_err(|e| e.to_string());
        let accept = |token: &str, exchange: &str, active: &dyn Fn() -> PathBuf| {
            accept_official_holidays(
                token.to_string(),
                vec![exchange.to_string()],
                || Ok(active()),
                open,
            )
        };
        let token = pending(&db, &here);

        assert!(accept("another", "NSE", &|| here.clone()).is_err());
        assert!(accept(&token, "BSE", &|| here.clone()).is_err());
        assert!(accept(&token, "NSE", &|| PathBuf::from("there")).is_err());
        // The user opens another database while the calendar is being written.
        let calls = Cell::new(0);
        let changing = || {
            calls.set(calls.get() + 1);
            PathBuf::from(if calls.get() == 1 { "here" } else { "there" })
        };
        assert!(accept(&token, "NSE", &changing).is_err());
        assert_eq!((calls.get(), count()), (2, 0));

        let saved = accept(&token, "NSE", &|| here.clone()).unwrap();
        assert_eq!((saved.year, saved.records, count()), (2026, 1, 1));
        assert!(accept(&token, "NSE", &|| here.clone()).is_err());

        // A holiday that was saved after the preview makes it out of date.
        let token = pending(&db, &here);
        db.execute(
            "INSERT INTO market_holidays (date,name,source) VALUES ('2026-05-02','Mine','USER')",
            [],
        )
        .unwrap();
        assert!(accept(&token, "NSE", &|| here.clone()).is_err());

        drop(db);
        let _ = std::fs::remove_file(&file);
    }
}
