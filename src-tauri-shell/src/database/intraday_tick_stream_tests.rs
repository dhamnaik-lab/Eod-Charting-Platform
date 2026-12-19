// Tests of a tick file read in parts: the same records and the same refusals
// as a read of the whole file.

use super::*;
use crate::database::intraday_format::{
    crc32, encode_bar_partition, encode_tick_partition, BarRecord, IntradayPartitionSpec,
    BAR_FLAG_IMPORTED, MICROS_PER_DAY,
};
use crate::database::intraday_store::read_tick_partition;
use std::fs;

// 1 October 2026, 00:00:00 UTC, in microseconds.
const OCT_1: i64 = 1_790_812_800_000_000;

fn spec(end_us: i64) -> IntradayPartitionSpec {
    IntradayPartitionSpec {
        symbol: "ABC".to_string(),
        exchange: "XCH".to_string(),
        price_scale: 100,
        size_scale: 1,
        partition_start_us: OCT_1,
        partition_end_us: end_us,
    }
}

/// `count` trades. Every third trade shares its time with the one before, so
/// sequence numbers are checked across the edge of a part too.
fn trades(count: usize) -> Vec<TickRecord> {
    let mut records: Vec<TickRecord> = Vec::new();
    for index in 0..count {
        let shares_time = index % 3 == 2;
        let (time_us, sequence) = match records.last() {
            Some(last) if shares_time => (last.time_us, last.sequence + 1),
            Some(last) => (last.time_us + 1_000_000 + index as i64, 0),
            None => (OCT_1, 0),
        };
        records.push(TickRecord {
            time_us,
            price: 10_000 + (index as i64 * 37) % 500,
            size: 1 + index as u64 % 4,
            flags: (index % 3) as u32,
            sequence,
        });
    }
    records
}

fn write_ticks(folder: &tempfile::TempDir, count: usize) -> (std::path::PathBuf, Vec<TickRecord>) {
    let records = trades(count);
    let path = folder.path().join(format!("{count}.tkt"));
    let bytes = encode_tick_partition(&spec(OCT_1 + MICROS_PER_DAY), &records).unwrap();
    fs::write(&path, bytes).unwrap();
    (path, records)
}

fn read_in_parts(path: &std::path::Path, most: usize) -> Result<Vec<TickRecord>, String> {
    let mut stream = TickFileStream::open(path)?.expect("the file exists");
    let (mut all, mut part) = (Vec::new(), Vec::new());
    while stream.next_part(most, &mut part)? {
        assert!(!part.is_empty() && part.len() <= most.max(1));
        all.extend_from_slice(&part);
    }
    // The end of the file is told again when asked again.
    assert!(!stream.next_part(most, &mut part)?);
    assert!(part.is_empty());
    Ok(all)
}

#[test]
fn a_file_read_in_parts_gives_the_records_of_a_whole_read() {
    let folder = tempfile::tempdir().unwrap();
    for count in [1, 2, 5, 6, 23, 100] {
        let (path, records) = write_ticks(&folder, count);
        let (header, whole) = read_tick_partition(&path).unwrap().unwrap();
        assert_eq!(whole, records);
        for most in [0, 1, 2, 5, 7, 23, 1_000] {
            assert_eq!(
                read_in_parts(&path, most).unwrap(),
                records,
                "{count} by {most}"
            );
        }
        let stream = TickFileStream::open(&path).unwrap().unwrap();
        assert_eq!(stream.header(), &header);
    }
}

#[test]
fn a_missing_file_is_no_file() {
    let folder = tempfile::tempdir().unwrap();
    assert!(TickFileStream::open(&folder.path().join("none.tkt"))
        .unwrap()
        .is_none());
}

#[test]
fn a_damaged_file_is_refused_like_a_whole_read_refuses_it() {
    let folder = tempfile::tempdir().unwrap();
    let (path, _) = write_ticks(&folder, 23);
    let good = fs::read(&path).unwrap();
    let whole_error = |path: &std::path::Path| read_tick_partition(path).unwrap_err();

    // One changed byte in a record: the checksum at the end of the file.
    let mut changed = good.clone();
    let middle = INTRADAY_HEADER_SIZE + 11 * TICK_RECORD_SIZE + 9;
    changed[middle] ^= 0x01;
    fs::write(&path, &changed).unwrap();
    for most in [1, 5, 1_000] {
        let error = read_in_parts(&path, most).unwrap_err();
        assert!(error.contains("CRC-32 mismatch"), "{error}");
    }
    assert!(whole_error(&path).contains("CRC-32 mismatch"));

    // A file cut short, and one with bytes after its last record.
    for bytes in [
        &good[..good.len() - 5],
        &[good.as_slice(), &[0u8; 32]].concat()[..],
    ] {
        fs::write(&path, bytes).unwrap();
        let error = TickFileStream::open(&path).err().unwrap();
        assert!(error.contains("does not match its record count"), "{error}");
        assert_eq!(error, whole_error(&path));
    }

    // Less than a header.
    fs::write(&path, &good[..40]).unwrap();
    let error = TickFileStream::open(&path).err().unwrap();
    assert!(error.contains("is damaged"), "{error}");
    assert_eq!(error, whole_error(&path));

    // A changed header.
    let mut changed = good.clone();
    changed[20] ^= 0x01;
    fs::write(&path, &changed).unwrap();
    let error = TickFileStream::open(&path).err().unwrap();
    assert_eq!(error, whole_error(&path));

    // A 1-minute bar file where a tick file is expected.
    let bar = BarRecord {
        start_us: OCT_1,
        open: 100,
        high: 110,
        low: 90,
        close: 105,
        volume: 7,
        open_interest: 0,
        trade_count: 0,
        flags: BAR_FLAG_IMPORTED,
    };
    let month_end = OCT_1 + 31 * MICROS_PER_DAY;
    fs::write(
        &path,
        encode_bar_partition(&spec(month_end), &[bar]).unwrap(),
    )
    .unwrap();
    let error = TickFileStream::open(&path).err().unwrap();
    assert!(
        error.contains("Expected a tick partition; found a 1-minute bar partition"),
        "{error}"
    );
    assert_eq!(error, whole_error(&path));
}

#[test]
fn a_checksum_taken_in_parts_is_the_checksum_of_the_whole() {
    let bytes: Vec<u8> = (0..1_000u32)
        .map(|index| (index * 31 % 251) as u8)
        .collect();
    for size in [1, 3, 32, 999, 1_000, 5_000] {
        let mut crc = Crc32::new();
        for part in bytes.chunks(size) {
            crc.update(part);
        }
        assert_eq!(crc.finish(), crc32(&bytes), "parts of {size}");
    }
    assert_eq!(Crc32::default().finish(), crc32(&[]));
}
