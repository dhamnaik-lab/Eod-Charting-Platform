// Tests of the live tick log's file format (scanner roadmap, phase 9).

use super::*;
use eod_plugin_sdk::live_feed::{LiveFeedKindV1, LiveSequenceScopeV1, LiveSymbolV1};

fn feed() -> LiveFeedInfoV1 {
    LiveFeedInfoV1 {
        feed_id: "test".to_string(),
        name: "Test feed".to_string(),
        kind: LiveFeedKindV1::Live,
        symbols: vec![LiveSymbolV1 {
            exchange: "X".to_string(),
            symbol: "ABC".to_string(),
        }],
        utc_offset_minutes: 330,
        time_precision_us: 1,
        size_decimals: 0,
        sequence: LiveSequenceScopeV1::PerSymbol,
        heartbeat_ms: 1_000,
    }
}

fn trade(symbol_index: u32, time_us: i64, size: u64) -> LiveTradeV1 {
    LiveTradeV1 {
        symbol_index,
        time_us,
        price: 250_000_000,
        size,
        side: LiveSideV1::Sell,
        sequence: Some(size),
    }
}

type Frames = Vec<(u64, LogFrame)>;

fn read(path: &Path) -> (Frames, LogEnd) {
    let mut frames = Vec::new();
    let end = read_live_log(path, None, &mut |at, frame| {
        frames.push((at, frame));
        Ok(())
    })
    .unwrap();
    (frames, end)
}

fn sample(directory: &Path) -> LiveLogWriter {
    let mut log = LiveLogWriter::create(directory, 7, 0, &feed(), &[]).unwrap();
    log.trades(1, &[trade(0, 100, 1), trade(0, 101, 2)])
        .unwrap();
    log.gap(GapEvent::Started { start_us: 101 }).unwrap();
    log.gap(GapEvent::Ended { end_us: 150 }).unwrap();
    log.gap(GapEvent::Filled {
        start_us: 101,
        end_us: 150,
    })
    .unwrap();
    log.trades(2, &[trade(0, 160, 3)]).unwrap();
    log.end().unwrap();
    log
}

#[test]
fn a_log_gives_back_what_was_written_to_it() {
    let folder = tempfile::tempdir().unwrap();
    let log = sample(folder.path());
    let (frames, end) = read(log.path());
    assert_eq!(end, LogEnd::Whole);
    let own = |trade| LoggedTrade {
        trade,
        carried: false,
    };
    assert_eq!(
        frames
            .into_iter()
            .map(|(_, frame)| frame)
            .collect::<Vec<_>>(),
        vec![
            LogFrame::Feed(feed()),
            LogFrame::Trades(vec![own(trade(0, 100, 1)), own(trade(0, 101, 2))]),
            LogFrame::Gap(GapEvent::Started { start_us: 101 }),
            LogFrame::Gap(GapEvent::Ended { end_us: 150 }),
            LogFrame::Gap(GapEvent::Filled {
                start_us: 101,
                end_us: 150
            }),
            LogFrame::Trades(vec![own(trade(0, 160, 3))]),
            LogFrame::End,
        ]
    );
    assert_eq!(read_live_log_feed(log.path()), Some(feed()));
}

#[test]
fn a_log_cut_at_any_byte_gives_every_whole_frame_before_the_cut() {
    let folder = tempfile::tempdir().unwrap();
    let log = sample(folder.path());
    let bytes = fs::read(log.path()).unwrap();
    let (whole, _) = read(log.path());
    let cut = folder.path().join("cut.tlg");
    let ends: Vec<u64> = whole
        .iter()
        .skip(1)
        .map(|(at, _)| *at)
        .chain([bytes.len() as u64])
        .collect();
    for length in 0..bytes.len() {
        fs::write(&cut, &bytes[..length]).unwrap();
        let (frames, end) = read(&cut);
        let kept = ends.iter().filter(|&&end| end <= length as u64).count();
        assert_eq!(frames.len(), kept, "cut at {length}");
        assert_eq!(frames[..], whole[..kept]);
        let on_a_frame = length >= LOG_HEADER_SIZE
            && (length == LOG_HEADER_SIZE || ends.contains(&(length as u64)));
        assert_eq!(
            matches!(end, LogEnd::Whole),
            on_a_frame,
            "cut at {length}: {end:?}"
        );
        assert!(!matches!(end, LogEnd::Damaged { .. }), "cut at {length}");
    }
}

#[test]
fn a_changed_byte_in_the_middle_is_damage_and_never_a_wrong_trade() {
    let folder = tempfile::tempdir().unwrap();
    let log = sample(folder.path());
    let bytes = fs::read(log.path()).unwrap();
    let (whole, _) = read(log.path());
    let changed = folder.path().join("changed.tlg");
    for at in 0..bytes.len() {
        let mut wrong = bytes.clone();
        wrong[at] ^= 0x10;
        fs::write(&changed, &wrong).unwrap();
        let (frames, end) = read(&changed);
        assert_ne!(end, LogEnd::Whole, "byte {at}");
        assert!(frames.len() < whole.len(), "byte {at}");
        assert_eq!(frames[..], whole[..frames.len()], "byte {at}");
    }
    // In the middle of the file, with whole frames after it, it is damage.
    let (at, _) = whole[1];
    let mut wrong = bytes.clone();
    wrong[at as usize + FRAME_HEAD_SIZE] ^= 1;
    fs::write(&changed, &wrong).unwrap();
    assert_eq!(read(&changed).1, LogEnd::Damaged { at });
    // Zeros in the place of the last frame, as a power cut leaves them.
    let (at, _) = whole[whole.len() - 2];
    let mut zeros = bytes[..at as usize].to_vec();
    zeros.resize(at as usize + 90, 0);
    fs::write(&changed, &zeros).unwrap();
    assert!(matches!(
        read(&changed).1,
        LogEnd::CutShort { .. } | LogEnd::Damaged { .. }
    ));
}

#[test]
fn a_log_of_a_newer_version_is_refused_and_left_alone() {
    let folder = tempfile::tempdir().unwrap();
    let log = sample(folder.path());
    let mut bytes = fs::read(log.path()).unwrap();
    bytes[4] = 2;
    let mut crc = Crc32::new();
    crc.update(&bytes[..LOG_HEADER_CRC_OFFSET]);
    bytes[LOG_HEADER_CRC_OFFSET..LOG_HEADER_SIZE].copy_from_slice(&crc.finish().to_le_bytes());
    fs::write(log.path(), &bytes).unwrap();
    let error = read_live_log(log.path(), None, &mut |_, _| Ok(())).unwrap_err();
    assert!(error.contains("newer version"), "{error}");
}

#[test]
fn the_next_file_of_a_delivery_starts_with_the_last_30_seconds_of_each_symbol() {
    let folder = tempfile::tempdir().unwrap();
    let mut log = LiveLogWriter::create(folder.path(), 7, 0, &feed(), &[]).unwrap();
    log.trades(
        1,
        &[
            trade(1, 90, 9),
            trade(0, 100, 1),
            trade(0, 101 + CARRIED_US, 2),
            trade(0, 99, 3),
            trade(0, 101, 4),
        ],
    )
    .unwrap();
    let carried = log.carry_over();
    assert_eq!(
        carried,
        [
            trade(0, 101 + CARRIED_US, 2),
            trade(0, 101, 4),
            trade(1, 90, 9)
        ]
    );
    let next = LiveLogWriter::create(folder.path(), 7, 1, &feed(), &carried).unwrap();
    let (frames, _) = read(next.path());
    let LogFrame::Trades(trades) = &frames[1].1 else {
        panic!("carried trades expected");
    };
    assert_eq!(trades.len(), 3);
    assert!(trades.iter().all(|logged| logged.carried));
    // They are carried on once more when nothing newer came.
    assert_eq!(next.carry_over(), carried);
}

#[test]
fn a_log_that_still_grows_is_read_as_far_as_it_was_written() {
    let folder = tempfile::tempdir().unwrap();
    let mut log = LiveLogWriter::create(folder.path(), 7, 0, &feed(), &[]).unwrap();
    log.trades(1, &[trade(0, 100, 1)]).unwrap();
    let length = log.length();
    log.trades(1, &[trade(0, 101, 2)]).unwrap();
    let mut frames = 0;
    let end = read_live_log(log.path(), Some(length), &mut |_, _| {
        frames += 1;
        Ok(())
    });
    assert_eq!((frames, end), (2, Ok(LogEnd::Whole)));
}

#[test]
fn only_one_writer_or_joiner_holds_the_logs_of_a_database() {
    let folder = tempfile::tempdir().unwrap();
    let held = LiveLogLock::acquire(folder.path()).unwrap();
    let error = LiveLogLock::acquire(folder.path()).unwrap_err();
    assert!(error.contains("is running"), "{error}");
    assert!(live_log_files(folder.path()).unwrap().is_empty());
    drop(held);
    LiveLogLock::acquire(folder.path()).unwrap();
}
