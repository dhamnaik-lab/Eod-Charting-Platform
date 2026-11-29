//! Shared admission for Bhavcopy requests to BSE and configured BSE alternatives.
use super::{
    transport::{candidate_request, create_bse_http_client, fetch_candidate_content},
    types::Candidate,
};
use chrono::{DateTime, NaiveDateTime, Utc};
use reqwest::{blocking::Client, header::RETRY_AFTER, Url};
use std::{
    collections::HashMap,
    sync::{Condvar, LazyLock, Mutex},
    time::{Duration, Instant},
};

const MIN_REQUEST_SPACING: Duration = Duration::from_secs(1);
const DEFAULT_RATE_LIMIT_COOLDOWN: Duration = Duration::from_secs(60);
const CANCEL_POLL: Duration = Duration::from_millis(50);

pub(super) static BSE_GATE: LazyLock<BseGate> = LazyLock::new(|| BseGate::new(MIN_REQUEST_SPACING));

struct Refusal {
    status: u16,
    until: Option<Instant>,
}

#[derive(Default)]
struct GateState {
    in_flight: bool,
    next_start: Option<Instant>,
    refused: HashMap<String, Refusal>,
}

pub(super) struct BseGate {
    state: Mutex<GateState>,
    changed: Condvar,
    spacing: Duration,
}

impl BseGate {
    fn new(spacing: Duration) -> Self {
        Self {
            state: Mutex::default(),
            changed: Condvar::new(),
            spacing,
        }
    }

    pub(super) fn reserve(
        &self,
        hosts: &[&str],
        cancelled: impl Fn() -> bool,
    ) -> Result<BsePermit<'_>, String> {
        let mut state = self
            .state
            .lock()
            .map_err(|_| "BSE request gate unavailable")?;
        loop {
            if cancelled() {
                return Err("Cancelled before BSE request".into());
            }
            let now = Instant::now();
            for host in hosts {
                if let Some(refusal) = state.refused.get(*host) {
                    let reason = match refusal.until {
                        None => Some("for this application session".into()),
                        Some(until) if until > now => Some(format!(
                            "for another {}s",
                            until.duration_since(now).as_secs().saturating_add(1)
                        )),
                        Some(_) => None,
                    };
                    if let Some(reason) = reason {
                        return Err(format!(
                            "Not attempted: {host} circuit open after HTTP {} ({reason})",
                            refusal.status
                        ));
                    }
                }
            }
            if !state.in_flight && state.next_start.is_none_or(|next| next <= now) {
                state.in_flight = true;
                return Ok(BsePermit(self));
            }
            let (next, _) = self
                .changed
                .wait_timeout(state, CANCEL_POLL)
                .map_err(|_| "BSE request gate unavailable")?;
            state = next;
        }
    }

    pub(super) fn refuse(&self, host: &str, status: u16, retry_after: Option<&str>) -> bool {
        let delay = retry_after.and_then(|value| parse_retry_after(value, Utc::now()));
        let delay = match status {
            401 | 403 => delay,
            429 => Some(delay.unwrap_or_default().max(DEFAULT_RATE_LIMIT_COOLDOWN)),
            503 if delay.is_some() => delay,
            _ => return false,
        };
        let until = delay.and_then(|delay| Instant::now().checked_add(delay));
        let mut state = self.state.lock().expect("BSE request gate poisoned");
        state.refused.insert(host.into(), Refusal { status, until });
        self.changed.notify_all();
        true
    }
}

pub(super) struct BsePermit<'a>(&'a BseGate);

impl Drop for BsePermit<'_> {
    fn drop(&mut self) {
        let mut state = self.0.state.lock().expect("BSE request gate poisoned");
        state.in_flight = false;
        state.next_start = Some(Instant::now() + self.0.spacing);
        self.0.changed.notify_all();
    }
}

#[cfg(test)]
mod tests;

fn parse_retry_after(value: &str, now: DateTime<Utc>) -> Option<Duration> {
    let value = value.trim();
    if !value.is_empty() && value.bytes().all(|byte| byte.is_ascii_digit()) {
        return Some(Duration::from_secs(value.parse().unwrap_or(u64::MAX)));
    }
    let date = DateTime::parse_from_rfc2822(value)
        .map(|date| date.with_timezone(&Utc))
        .or_else(|_| {
            ["%a %b %e %H:%M:%S %Y", "%A, %d-%b-%y %H:%M:%S GMT"]
                .iter()
                .find_map(|format| NaiveDateTime::parse_from_str(value, format).ok())
                .map(|date| date.and_utc())
                .ok_or(())
        })
        .ok()?;
    Some(date.signed_duration_since(now).to_std().unwrap_or_default())
}

// Avoid logging credentials, query tokens, or fragments from configured URLs.
pub(super) fn endpoint(raw: &str) -> String {
    Url::parse(raw)
        .map(|url| format!("{}{}", url.origin().ascii_serialization(), url.path()))
        .unwrap_or_else(|_| "<invalid URL>".into())
}

pub(super) fn host_key(url: &Url) -> Option<&str> {
    url.host_str().map(|host| host.trim_end_matches('.'))
}

#[derive(Clone)]
pub(super) struct BseTransport<'a> {
    client: Client,
    gate: &'a BseGate,
}

impl BseTransport<'static> {
    pub(super) fn new() -> Result<Self, String> {
        Ok(Self {
            client: create_bse_http_client()?,
            gate: &BSE_GATE,
        })
    }
}

impl BseTransport<'_> {
    fn request(
        &self,
        raw: &str,
        referer: &str,
        cancelled: &impl Fn() -> bool,
        trace: &mut Vec<String>,
    ) -> Result<Option<Vec<u8>>, String> {
        let url = Url::parse(raw).map_err(|_| "Invalid BSE source URL")?;
        let host = host_key(&url).ok_or("BSE source URL has no host")?;
        let _permit = self.gate.reserve(&[host], cancelled).map_err(|reason| {
            trace.push(format!(
                "endpoint={} status=not-attempted elapsedMs=0",
                endpoint(raw)
            ));
            reason
        })?;
        let started = Instant::now();
        let response = candidate_request(&self.client, raw, referer).send();
        let status = response.as_ref().ok().map(|response| response.status());
        let mut retry_after = None;
        let result = response
            .map_err(|error| error.without_url().to_string())
            .and_then(|response| {
                let status = response.status();
                retry_after = response
                    .headers()
                    .get(RETRY_AFTER)
                    .and_then(|value| value.to_str().ok())
                    .map(str::to_owned);
                if self
                    .gate
                    .refuse(host, status.as_u16(), retry_after.as_deref())
                {
                    return Err(format!(
                        "HTTP {}: BSE source refused the request",
                        status.as_u16()
                    ));
                }
                match status.as_u16() {
                    404 => Ok(None),
                    _ if status.is_success() => response
                        .bytes()
                        .map(|bytes| Some(bytes.to_vec()))
                        .map_err(|error| error.without_url().to_string()),
                    _ => Err(format!("HTTP {status}")),
                }
            });
        trace.push(format!(
            "endpoint={} status={} elapsedMs={} retryAfter={:?}",
            endpoint(raw),
            status.map_or_else(
                || "unavailable".into(),
                |status| status.as_u16().to_string()
            ),
            started.elapsed().as_millis(),
            retry_after.as_deref()
        ));
        result
    }

    pub(super) fn fetch(
        &self,
        candidate: &Candidate,
        referer: &str,
        trade_date: &str,
        cancelled: impl Fn() -> bool,
        trace: &mut Vec<String>,
    ) -> Result<Option<Vec<u8>>, String> {
        fetch_candidate_content(candidate, trade_date, |url| {
            self.request(url, referer, &cancelled, trace)
        })
    }
}
