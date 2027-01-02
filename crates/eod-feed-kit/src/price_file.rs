//! Reading the `.eod` price files of the app.
//!
//! A feed checks here what the store already holds. Writing these files is the work of the
//! app alone, so there is nothing in this crate that changes one.

// Version 1 of the Binary EOD File Format.
//
// Header (128 bytes):
// - 0..4: Magic "EOD1"
// - 4..6: Version (u16)
// - 6..8: Record size (u16, always 64)
// - 8..12: Record count (u32)
// - 12..16: Price scale (u32)
// - 16..48: Symbol (32 bytes, null-padded)
// - 48..64: Exchange (16 bytes, null-padded)
// - 64..128: Reserved (64 bytes)
//
// Record (64 bytes):
// - 0..4: Date (u32, YYYYMMDD)
// - 4..8: Flags (u32)
// - 8..16: Open (i64, scaled)
// - 16..24: High (i64, scaled)
// - 24..32: Low (i64, scaled)
// - 32..40: Close (i64, scaled)
// - 40..48: Prev Close (i64, scaled)
// - 48..56: Volume (u64)
// - 56..64: Open Interest (u64)

use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;

pub const HEADER_SIZE: usize = 128;
pub const RECORD_SIZE: usize = 64;
pub const MAGIC: &[u8; 4] = b"EOD1";
pub const CURRENT_VERSION: u16 = 1;
pub const DEFAULT_SCALE: u32 = 10000;

#[derive(Debug, Clone, PartialEq)]
pub struct EodHeader {
    pub version: u16,
    pub record_count: u32,
    pub price_scale: u32,
    pub symbol: String,
    pub exchange: String,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct EodRecord {
    pub date: u32,
    pub flags: u32,
    pub open: i64,
    pub high: i64,
    pub low: i64,
    pub close: i64,
    pub prev_close: i64,
    pub volume: u64,
    pub oi: u64,
}

/// One price file, opened for reading.
pub struct PriceFile {
    pub header: EodHeader,
    file: File,
}

impl PriceFile {
    /// Opens a file and reads its header.
    pub fn open(path: &Path) -> Result<Self, String> {
        let mut file = open_ro_with_retry(path).map_err(|e| e.to_string())?;
        let header = read_header(&mut file)?;
        Ok(Self { header, file })
    }

    /// All records, one after the other.
    pub fn into_forward_records(self) -> Result<ForwardBinaryRecords, String> {
        ForwardBinaryRecords::from_file(self.file, self.header.record_count)
    }

    /// The records from `start_date` to `end_date`.
    pub fn into_range(mut self, start_date: u32, end_date: u32) -> Result<Vec<EodRecord>, String> {
        read_range(
            &mut self.file,
            self.header.record_count,
            start_date,
            end_date,
        )
    }

    /// The opened file itself, for a search of its own.
    pub fn into_file(self) -> File {
        self.file
    }
}

/// The records of a file in the order of their dates.
pub struct ForwardBinaryRecords {
    reader: std::io::BufReader<File>,
    remaining: u32,
    last_date: Option<u32>,
}

impl ForwardBinaryRecords {
    /// The file must hold `count` records and nothing after them.
    pub fn from_file(mut file: File, count: u32) -> Result<Self, String> {
        let expected = HEADER_SIZE as u64 + u64::from(count) * RECORD_SIZE as u64;
        if file.metadata().map_err(|error| error.to_string())?.len() != expected {
            return Err("Canonical binary history length disagrees with its header.".into());
        }
        file.seek(SeekFrom::Start(HEADER_SIZE as u64))
            .map_err(|error| error.to_string())?;
        Ok(Self {
            reader: std::io::BufReader::new(file),
            remaining: count,
            last_date: None,
        })
    }

    /// The next record, or an error when its date is not after the one before.
    pub fn next_record(&mut self) -> Result<Option<EodRecord>, String> {
        if self.remaining == 0 {
            return Ok(None);
        }
        let mut buffer = [0; RECORD_SIZE];
        self.reader
            .read_exact(&mut buffer)
            .map_err(|error| error.to_string())?;
        let record = decode_record(&buffer);
        if self.last_date.is_some_and(|last| record.date <= last) {
            return Err(
                "Canonical binary history contains a duplicate or out-of-order date.".into(),
            );
        }
        self.last_date = Some(record.date);
        self.remaining -= 1;
        Ok(Some(record))
    }
}

pub fn read_header(file: &mut File) -> Result<EodHeader, String> {
    file.seek(SeekFrom::Start(0)).map_err(|e| e.to_string())?;
    let mut buffer = [0u8; HEADER_SIZE];
    file.read_exact(&mut buffer).map_err(|e| e.to_string())?;

    if &buffer[0..4] != MAGIC {
        return Err("Invalid magic bytes in EOD file".to_string());
    }

    let version = u16::from_le_bytes(buffer[4..6].try_into().unwrap());
    if version != CURRENT_VERSION {
        return Err(format!("Unsupported EOD file version: {}", version));
    }

    let record_size = u16::from_le_bytes(buffer[6..8].try_into().unwrap());
    if record_size != RECORD_SIZE as u16 {
        return Err(format!(
            "Invalid record size: expected {}, found {}",
            RECORD_SIZE, record_size
        ));
    }

    let record_count = u32::from_le_bytes(buffer[8..12].try_into().unwrap());
    let price_scale = u32::from_le_bytes(buffer[12..16].try_into().unwrap());
    // AUD-A-09: a zero scale would turn every stored price into inf/NaN.
    if price_scale == 0 {
        return Err("Invalid EOD file price scale 0".to_string());
    }

    let symbol = String::from_utf8_lossy(&buffer[16..48])
        .trim_matches('\0')
        .to_string();
    let exchange = String::from_utf8_lossy(&buffer[48..64])
        .trim_matches('\0')
        .to_string();

    Ok(EodHeader {
        version,
        record_count,
        price_scale,
        symbol,
        exchange,
    })
}

pub fn read_date_at(file: &mut File, index: usize) -> Result<u32, String> {
    let offset = (HEADER_SIZE + index * RECORD_SIZE) as u64;
    file.seek(SeekFrom::Start(offset))
        .map_err(|e| e.to_string())?;
    let mut buf = [0u8; 4];
    file.read_exact(&mut buf).map_err(|e| e.to_string())?;
    Ok(u32::from_le_bytes(buf))
}

/// The records from `start_date` to `end_date`. Uses binary search to find the start.
pub fn read_range(
    file: &mut File,
    record_count: u32,
    start_date: u32,
    end_date: u32,
) -> Result<Vec<EodRecord>, String> {
    let total_records = record_count as usize;

    if total_records == 0 {
        return Ok(Vec::new());
    }

    // Binary search for the first record >= start_date
    let mut low = 0;
    let mut high = total_records - 1;
    let mut first_index = None;

    while low <= high {
        let mid = low + (high - low) / 2;
        let date = read_date_at(file, mid)?;

        if date >= start_date {
            first_index = Some(mid);
            if mid == 0 {
                break;
            }
            high = mid - 1;
        } else {
            low = mid + 1;
        }
    }

    let Some(start_idx) = first_index else {
        return Ok(Vec::new());
    };

    // Read records until end_date or EOF
    let mut records = Vec::new();
    file.seek(SeekFrom::Start(
        (HEADER_SIZE + start_idx * RECORD_SIZE) as u64,
    ))
    .map_err(|e| e.to_string())?;

    for _ in start_idx..total_records {
        let mut buf = [0u8; RECORD_SIZE];
        file.read_exact(&mut buf).map_err(|e| e.to_string())?;
        let record = decode_record(&buf);

        if record.date > end_date {
            break;
        }
        records.push(record);
    }

    Ok(records)
}

pub fn date_to_u32(date: &str) -> u32 {
    date.replace("-", "").parse().unwrap_or(0)
}

pub fn u32_to_date(date: u32) -> String {
    let s = format!("{:08}", date);
    format!("{}-{}-{}", &s[0..4], &s[4..6], &s[6..8])
}

pub fn decode_record(buf: &[u8; RECORD_SIZE]) -> EodRecord {
    EodRecord {
        date: u32::from_le_bytes(buf[0..4].try_into().unwrap()),
        flags: u32::from_le_bytes(buf[4..8].try_into().unwrap()),
        open: i64::from_le_bytes(buf[8..16].try_into().unwrap()),
        high: i64::from_le_bytes(buf[16..24].try_into().unwrap()),
        low: i64::from_le_bytes(buf[24..32].try_into().unwrap()),
        close: i64::from_le_bytes(buf[32..40].try_into().unwrap()),
        prev_close: i64::from_le_bytes(buf[40..48].try_into().unwrap()),
        volume: u64::from_le_bytes(buf[48..56].try_into().unwrap()),
        oi: u64::from_le_bytes(buf[56..64].try_into().unwrap()),
    }
}

fn is_transient_windows_io_error(err: &std::io::Error) -> bool {
    matches!(err.raw_os_error(), Some(32) | Some(5))
        || err.kind() == std::io::ErrorKind::PermissionDenied
}

pub fn retry_fs_op<T, F: FnMut() -> std::io::Result<T>>(mut op: F) -> std::io::Result<T> {
    let mut delay_ms = 2_u64;
    for attempt in 0..8 {
        match op() {
            Ok(val) => return Ok(val),
            Err(err) if attempt < 7 && is_transient_windows_io_error(&err) => {
                std::thread::sleep(std::time::Duration::from_millis(delay_ms));
                delay_ms = (delay_ms * 2).min(40);
            }
            Err(err) => return Err(err),
        }
    }
    op()
}

pub fn open_ro_with_retry<P: AsRef<Path>>(path: P) -> std::io::Result<File> {
    let p = path.as_ref();
    retry_fs_op(|| File::open(p))
}

/// Whether an exchange or a symbol can be the name of a folder or a file.
pub fn validate_component(name: &str) -> Result<(), String> {
    let stem = name
        .split('.')
        .next()
        .unwrap_or_default()
        .trim_end()
        .to_ascii_uppercase();
    let device = matches!(
        stem.as_str(),
        "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
    ) || ["COM", "LPT"].iter().any(|&prefix| {
        stem.strip_prefix(prefix).is_some_and(|suffix| {
            matches!(
                suffix,
                "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"
            )
        })
    });
    if name.is_empty()
        || name.ends_with(['.', ' '])
        || name.chars().any(|c| {
            c.is_control() || matches!(c, '/' | '\\' | ':' | '<' | '>' | '"' | '|' | '?' | '*')
        })
        || device
    {
        return Err(format!("Invalid storage path component: {name:?}"));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::TestFolder;

    fn file(records: &[(u32, i64)], count: u32) -> (TestFolder, std::path::PathBuf) {
        let folder = TestFolder::new();
        let path = folder.path().join("ABC.eod");
        let mut bytes = vec![0u8; HEADER_SIZE];
        bytes[0..4].copy_from_slice(MAGIC);
        bytes[4..6].copy_from_slice(&CURRENT_VERSION.to_le_bytes());
        bytes[6..8].copy_from_slice(&(RECORD_SIZE as u16).to_le_bytes());
        bytes[8..12].copy_from_slice(&count.to_le_bytes());
        bytes[12..16].copy_from_slice(&DEFAULT_SCALE.to_le_bytes());
        bytes[16..19].copy_from_slice(b"ABC");
        bytes[48..51].copy_from_slice(b"XCH");
        for (date, close) in records {
            let mut record = [0u8; RECORD_SIZE];
            record[0..4].copy_from_slice(&date.to_le_bytes());
            record[32..40].copy_from_slice(&close.to_le_bytes());
            bytes.extend_from_slice(&record);
        }
        std::fs::write(&path, bytes).unwrap();
        (folder, path)
    }

    #[test]
    fn a_file_gives_its_header_a_range_and_every_record_in_order() {
        let (_folder, path) = file(&[(20261101, 10), (20261102, 20), (20261104, 30)], 3);
        let opened = PriceFile::open(&path).unwrap();
        assert_eq!(opened.header.symbol, "ABC");
        assert_eq!(opened.header.exchange, "XCH");
        assert_eq!(opened.header.price_scale, DEFAULT_SCALE);
        let range = opened.into_range(20261102, 20261103).unwrap();
        assert_eq!(range.len(), 1);
        assert_eq!((range[0].date, range[0].close), (20261102, 20));
        let mut records = PriceFile::open(&path)
            .unwrap()
            .into_forward_records()
            .unwrap();
        let mut dates = Vec::new();
        while let Some(record) = records.next_record().unwrap() {
            dates.push(u32_to_date(record.date));
        }
        assert_eq!(dates, ["2026-11-01", "2026-11-02", "2026-11-04"]);
    }

    #[test]
    fn a_damaged_file_is_an_error_and_not_an_empty_history() {
        let (_folder, path) = file(&[(20261102, 10), (20261102, 20)], 2);
        let mut records = PriceFile::open(&path)
            .unwrap()
            .into_forward_records()
            .unwrap();
        assert!(records.next_record().unwrap().is_some());
        assert!(records.next_record().is_err());
        // The header promises one record more than there is.
        let (_folder, path) = file(&[(20261102, 10)], 2);
        assert!(PriceFile::open(&path)
            .unwrap()
            .into_forward_records()
            .is_err());
        assert!(PriceFile::open(&path)
            .unwrap()
            .into_range(0, 99999999)
            .is_err());
        std::fs::write(&path, b"EOD1").unwrap();
        assert!(PriceFile::open(&path).is_err());
    }
}
