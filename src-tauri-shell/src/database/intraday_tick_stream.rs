// One tick file read in parts (IEOD-01, design section 9).
//
// `read_tick_partition` reads a tick file whole. A day with millions of
// trades is too large for that, so this reader gives the same records a
// part at a time, and makes the same checks on the way: the header, the
// file length, every record and, at the end of the file, the checksum.
//
// A caller reads to the end of the file. The checksum is only known there,
// so records taken from a file that was not read to its end are not checked.

use std::fs::File;
use std::io::{BufReader, ErrorKind, Read};
use std::path::{Path, PathBuf};

use super::intraday_format::{
    decode_intraday_header, decode_tick_record, Crc32, IntradayHeader, IntradayStore,
    TickOrderCheck, TickRecord, INTRADAY_HEADER_SIZE, TICK_RECORD_SIZE,
};

/// A tick file that is open and read from its start.
pub struct TickFileStream {
    path: PathBuf,
    reader: BufReader<File>,
    header: IntradayHeader,
    remaining: u64,
    crc: Crc32,
    order: TickOrderCheck,
    bytes: Vec<u8>,
    checked: bool,
}

impl TickFileStream {
    /// Opens a tick file and checks its header and its length. `None` means
    /// that the file does not exist.
    pub fn open(path: &Path) -> Result<Option<TickFileStream>, String> {
        let unreadable = |error: std::io::Error| format!("Cannot read {}: {error}", path.display());
        let damaged =
            |error: String| format!("The tick file {} is damaged. {error}", path.display());
        let file = match File::open(path) {
            Ok(file) => file,
            Err(error) if error.kind() == ErrorKind::NotFound => return Ok(None),
            Err(error) => return Err(unreadable(error)),
        };
        let length = file.metadata().map_err(unreadable)?.len();
        let mut reader = BufReader::with_capacity(1 << 16, file);
        let mut head = Vec::with_capacity(INTRADAY_HEADER_SIZE);
        reader
            .by_ref()
            .take(INTRADAY_HEADER_SIZE as u64)
            .read_to_end(&mut head)
            .map_err(unreadable)?;
        let header = decode_intraday_header(&head).map_err(damaged)?;
        if header.store != IntradayStore::Ticks {
            return Err(damaged(format!(
                "Expected a {} partition; found a {} partition.",
                IntradayStore::Ticks.label(),
                header.store.label()
            )));
        }
        if header.record_count == 0 {
            return Err(damaged(format!(
                "A {} partition needs at least one record.",
                IntradayStore::Ticks.label()
            )));
        }
        let expected_length = header
            .record_count
            .checked_mul(TICK_RECORD_SIZE as u64)
            .ok_or_else(|| {
                damaged("Intraday record count overflows the file length.".to_string())
            })?;
        let record_bytes = length.saturating_sub(INTRADAY_HEADER_SIZE as u64);
        if record_bytes != expected_length {
            return Err(damaged(format!(
                "Intraday file length does not match its record count: {record_bytes} record bytes, expected {expected_length}."
            )));
        }
        Ok(Some(TickFileStream {
            path: path.to_path_buf(),
            reader,
            remaining: header.record_count,
            header,
            crc: Crc32::new(),
            order: TickOrderCheck::new(),
            bytes: Vec::new(),
            checked: false,
        }))
    }

    pub fn header(&self) -> &IntradayHeader {
        &self.header
    }

    fn damaged(&self, error: String) -> String {
        format!("The tick file {} is damaged. {error}", self.path.display())
    }

    /// Puts the next records of the file into `records`, at most `most` of
    /// them, in place of what it held. `false` means that the file is read to
    /// its end and that its checksum is right; `records` is then empty.
    pub fn next_part(
        &mut self,
        most: usize,
        records: &mut Vec<TickRecord>,
    ) -> Result<bool, String> {
        records.clear();
        if self.remaining == 0 {
            if !self.checked {
                let actual = self.crc.finish();
                if actual != self.header.records_crc32 {
                    return Err(self.damaged(format!(
                        "Intraday record CRC-32 mismatch: header {:#010x}, records {actual:#010x}.",
                        self.header.records_crc32
                    )));
                }
                self.checked = true;
            }
            return Ok(false);
        }
        let count = self.remaining.min(most.max(1) as u64) as usize;
        self.bytes.resize(count * TICK_RECORD_SIZE, 0);
        self.reader.read_exact(&mut self.bytes).map_err(|error| {
            if error.kind() == ErrorKind::UnexpectedEof {
                // The file became shorter after it was opened.
                self.damaged("Intraday file length does not match its record count.".to_string())
            } else {
                format!("Cannot read {}: {error}", self.path.display())
            }
        })?;
        self.crc.update(&self.bytes);
        records.reserve(count);
        for chunk in self.bytes.chunks_exact(TICK_RECORD_SIZE) {
            let mut raw = [0u8; TICK_RECORD_SIZE];
            raw.copy_from_slice(chunk);
            let record = decode_tick_record(&raw);
            self.order
                .check(&self.header.spec, &record)
                .map_err(|error| self.damaged(error))?;
            records.push(record);
        }
        self.remaining -= count as u64;
        Ok(true)
    }
}

#[cfg(test)]
#[path = "intraday_tick_stream_tests.rs"]
mod tests;
