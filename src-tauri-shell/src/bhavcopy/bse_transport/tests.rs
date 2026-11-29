use super::*;
use crate::bhavcopy::{
    bhavcopy_referer_for_exchange, build_bse_index_archive_url, decode_candidate_csv,
    parse_download_csv, parse_trade_date, stage_single_download_with_evidence, BatchStop,
    DownloadOutcome, DownloadTask, StagedDownloadOutcome, BSE_INDEX_ARCHIVE_PAGE_URL,
};
use std::{
    io::{BufRead, BufReader, Write},
    net::TcpListener,
    sync::atomic::{AtomicBool, Ordering},
    thread,
};

const DATE: &str = "1991-01-02";
const VALID: &str = r#"{"Table":[{"I_name":"BSE SENSEX","date":"1991-01-02","I_open":100,"I_high":110,"I_low":90,"I_close":105}]}"#;

struct Fixture {
    listener: TcpListener,
    client: Client,
}

impl Fixture {
    fn new() -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let addr = listener.local_addr().unwrap();
        let client = super::super::transport::bse_http_client_builder()
            .no_proxy()
            .timeout(Duration::from_secs(3))
            .resolve("archive.test", addr)
            .resolve("alternative.test", addr)
            .build()
            .unwrap();
        Self { listener, client }
    }

    fn candidate(&self, host: &str, route: &str) -> Candidate {
        Candidate::bse_index_archive(format!(
            "http://{host}:{}/{route}",
            self.listener.local_addr().unwrap().port()
        ))
    }

    fn serve(&self, responses: &[(&str, &str, &str, &str)]) -> Vec<Instant> {
        responses
            .iter()
            .map(|(route, status, headers, body)| {
                let deadline = Instant::now() + Duration::from_secs(3);
                let mut stream = loop {
                    match self.listener.accept() {
                        Ok((stream, _)) => break stream,
                        Err(error)
                            if error.kind() == std::io::ErrorKind::WouldBlock
                                && Instant::now() < deadline =>
                        {
                            thread::sleep(Duration::from_millis(2));
                        }
                        Err(error) => panic!("Expected {route}: {error}"),
                    }
                };
                let at = Instant::now();
                stream.set_nonblocking(false).unwrap();
                stream
                    .set_read_timeout(Some(Duration::from_secs(3)))
                    .unwrap();
                let mut request = BufReader::new(&mut stream);
                let mut line = String::new();
                request.read_line(&mut line).unwrap();
                assert_eq!(line, format!("GET /{route} HTTP/1.1\r\n"));
                while line != "\r\n" {
                    line.clear();
                    assert_ne!(request.read_line(&mut line).unwrap(), 0);
                }
                write!(
                    stream,
                    "HTTP/1.1 {status}\r\n{headers}Content-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                )
                .unwrap();
                at
            })
            .collect()
    }

    fn assert_no_more_requests(&self) {
        assert_eq!(
            self.listener.accept().unwrap_err().kind(),
            std::io::ErrorKind::WouldBlock
        );
    }

    fn stage(
        &self,
        gate: &BseGate,
        candidates: Vec<Candidate>,
    ) -> (StagedDownloadOutcome, Vec<String>) {
        let bse = BseTransport {
            client: self.client.clone(),
            gate,
        };
        let task = DownloadTask {
            exchange: "BSE_INDEX".into(),
            trade_date: DATE.into(),
            candidates,
            nse_index_history: None,
        };
        let mut diagnostics = Vec::new();
        let result = stage_single_download_with_evidence(
            &self.client,
            &task,
            &BatchStop::default(),
            None,
            Some(&bse),
            |detail| diagnostics.push(detail.to_string()),
        )
        .unwrap();
        (result, diagnostics)
    }
}

#[test]
fn bse_403_blocks_queued_workers_and_browser_host_set() {
    let fixture = Fixture::new();
    let gate = BseGate::new(Duration::ZERO);
    let candidate = fixture.candidate("archive.test", "denied");
    thread::scope(|scope| {
        let server = scope.spawn(|| fixture.serve(&[("denied", "403 Forbidden", "", "")]));
        let workers: Vec<_> = (0..8)
            .map(|_| scope.spawn(|| fixture.stage(&gate, vec![candidate.clone()])))
            .collect();
        let diagnostics: Vec<_> = workers
            .into_iter()
            .map(|worker| {
                let (result, diagnostics) = worker.join().unwrap();
                assert!(matches!(result, StagedDownloadOutcome::Result(result)
                    if result.outcome == DownloadOutcome::SourceError));
                diagnostics.into_iter().next().unwrap()
            })
            .collect();
        assert_eq!(
            diagnostics
                .iter()
                .filter(|row| row.contains("status=403"))
                .count(),
            1
        );
        assert_eq!(
            diagnostics
                .iter()
                .filter(|row| row.contains("status=not-attempted"))
                .count(),
            7
        );
        assert!(gate
            .reserve(&["alternative.test", "archive.test"], || false)
            .is_err());
        server.join().unwrap();
    });
    fixture.assert_no_more_requests();
}

#[test]
fn bse_429_honors_retry_after_and_leaves_other_host_eligible() {
    let fixture = Fixture::new();
    let gate = BseGate::new(Duration::ZERO);
    thread::scope(|scope| {
        let server = scope.spawn(|| {
            fixture.serve(&[
                (
                    "limited",
                    "429 Too Many Requests",
                    "Retry-After: 600\r\n",
                    "",
                ),
                ("valid", "200 OK", "", VALID),
            ])
        });
        let (outcome, details) = fixture.stage(
            &gate,
            vec![
                fixture.candidate("archive.test", "limited"),
                fixture.candidate("archive.test", "queued"),
                fixture.candidate("alternative.test", "valid"),
            ],
        );
        assert!(matches!(outcome, StagedDownloadOutcome::Ready(_)));
        assert!(details[0].contains("status=429"));
        assert!(details[0].contains("retryAfter=Some(\"600\")"));
        assert!(details[1].contains("status=not-attempted"));
        assert!(details[2].contains("outcome=accepted"));
        assert!(
            gate.state.lock().unwrap().refused["archive.test"]
                .until
                .unwrap()
                > Instant::now() + Duration::from_secs(590)
        );
        server.join().unwrap();
    });
    fixture.assert_no_more_requests();
}

#[test]
fn bse_paces_404_and_malformed_candidates_then_accepts_valid_fallback() {
    let fixture = Fixture::new();
    let spacing = Duration::from_millis(80);
    let gate = BseGate::new(spacing);
    thread::scope(|scope| {
        let server = scope.spawn(|| {
            fixture.serve(&[
                ("missing", "404 Not Found", "", ""),
                ("malformed", "200 OK", "", "<html>unexpected</html>"),
                ("valid", "200 OK", "", VALID),
            ])
        });
        let candidates = ["missing", "malformed", "valid"]
            .into_iter()
            .map(|route| fixture.candidate("archive.test", route))
            .collect();
        let (outcome, details) = fixture.stage(&gate, candidates);
        assert!(matches!(outcome, StagedDownloadOutcome::Ready(_)));
        assert!(details[0].contains("status=404") && details[0].contains("outcome=absent"));
        assert!(details[1].contains("status=200") && details[1].contains("outcome=rejected"));
        assert!(details[2].contains("outcome=accepted"));
        assert!(details.iter().all(|detail| detail.contains("elapsedMs=")));
        let times = server.join().unwrap();
        assert!(times.windows(2).all(|pair| pair[1] - pair[0] >= spacing));
    });
    fixture.assert_no_more_requests();
}

#[test]
fn bse_waiting_request_cancels_with_no_http_attempt() {
    let fixture = Fixture::new();
    let gate = BseGate::new(Duration::from_secs(5));
    let transport = BseTransport {
        client: fixture.client.clone(),
        gate: &gate,
    };
    let permit = gate.reserve(&["archive.test"], || false).unwrap();
    let stop = AtomicBool::new(false);
    let notified = AtomicBool::new(false);
    thread::scope(|scope| {
        let worker = scope.spawn(|| {
            let mut trace = Vec::new();
            let error = transport
                .fetch(
                    &fixture.candidate("archive.test", "cancelled"),
                    BSE_INDEX_ARCHIVE_PAGE_URL,
                    DATE,
                    || {
                        notified.store(true, Ordering::Release);
                        stop.load(Ordering::Acquire)
                    },
                    &mut trace,
                )
                .unwrap_err();
            assert!(error.contains("Cancelled"));
            assert!(trace[0].contains("status=not-attempted"));
        });
        while !notified.load(Ordering::Acquire) {
            thread::yield_now();
        }
        stop.store(true, Ordering::Release);
        worker.join().unwrap();
    });
    drop(permit);
    fixture.assert_no_more_requests();
}

#[test]
fn bse_retry_after_accepts_seconds_and_http_dates() {
    let now = DateTime::parse_from_rfc3339("2026-11-28T00:00:00Z")
        .unwrap()
        .with_timezone(&Utc);
    for header in [
        "45",
        "Sat, 28 Nov 2026 00:00:45 GMT",
        "Sat Nov 28 00:00:45 2026",
        "Saturday, 28-Nov-26 00:00:45 GMT",
    ] {
        assert_eq!(
            parse_retry_after(header, now),
            Some(Duration::from_secs(45))
        );
    }
    assert_eq!(
        parse_retry_after("Sun, 06 Nov 1994 08:49:37 GMT", now),
        Some(Duration::ZERO)
    );
    assert_eq!(parse_retry_after("not a date", now), None);
}

#[test]
fn bse_all_404_is_absent_but_redirect_stays_unresolved() {
    let fixture = Fixture::new();
    let gate = BseGate::new(Duration::ZERO);
    thread::scope(|scope| {
        let server = scope.spawn(|| {
            fixture.serve(&[
                ("absent", "404 Not Found", "", ""),
                ("redirect", "302 Found", "Location: /unapproved\r\n", ""),
            ])
        });
        let (outcome, _) = fixture.stage(&gate, vec![fixture.candidate("archive.test", "absent")]);
        assert!(matches!(outcome, StagedDownloadOutcome::Result(result)
            if result.outcome == DownloadOutcome::ConfirmedAbsent));
        let (outcome, details) =
            fixture.stage(&gate, vec![fixture.candidate("archive.test", "redirect")]);
        assert!(matches!(outcome, StagedDownloadOutcome::Result(result)
            if result.outcome == DownloadOutcome::SourceError));
        assert!(details[0].contains("status=302"));
        server.join().unwrap();
    });
    fixture.assert_no_more_requests();
}

#[test]
#[ignore = "operator-authorized source-only probe; at most four BSE requests"]
fn bse_index_native_source_only_probe() {
    let transport = BseTransport::new().unwrap();
    let mut incomplete = Vec::new();
    for date in [DATE, "2010-01-04", "2024-07-08", "2026-11-26"] {
        let candidate = Candidate::bse_index_archive(build_bse_index_archive_url(
            parse_trade_date(date).unwrap(),
        ));
        let mut trace = Vec::new();
        let fetched = transport.fetch(
            &candidate,
            bhavcopy_referer_for_exchange("BSE_INDEX"),
            date,
            || false,
            &mut trace,
        );
        println!("{date} {}", trace.join("; "));
        let bytes = match fetched {
            Ok(Some(bytes)) => bytes,
            Ok(None) => {
                println!("{date} unresolved: archive HTTP 404");
                incomplete.push(date);
                continue;
            }
            Err(error) => panic!("{date} stopped; later dates unattempted: {error}"),
        };
        let validation = (|| -> Result<(), String> {
            let csv = decode_candidate_csv(&candidate, bytes, "BSE_INDEX", date)?
                .ok_or("Empty archive table")?;
            let (parsed, held) = parse_download_csv(&csv, "BSE_INDEX", date)?;
            let sensex = parsed
                .rows
                .iter()
                .find(|row| row.symbol == "SENSEX")
                .ok_or("SENSEX identity not admitted")?;
            for row in &parsed.rows {
                let [open, high, low, close] = [row.open, row.high, row.low, row.close];
                if ![open, high, low, close]
                    .iter()
                    .all(|value| value.is_finite() && *value > 0.0)
                    || high < open.max(close)
                    || low > open.min(close)
                {
                    return Err(format!("Invalid OHLC for {}", row.symbol));
                }
            }
            println!(
                "{date} verified rows={} held={} identity={} OHLC={}/{}/{}/{}",
                parsed.rows.len(),
                held.len(),
                sensex.symbol,
                sensex.open,
                sensex.high,
                sensex.low,
                sensex.close
            );
            Ok(())
        })();
        if let Err(error) = validation {
            println!("{date} unresolved: {error}");
            incomplete.push(date);
        }
    }
    assert!(
        incomplete.is_empty(),
        "Unresolved source-only dates: {incomplete:?}"
    );
}
