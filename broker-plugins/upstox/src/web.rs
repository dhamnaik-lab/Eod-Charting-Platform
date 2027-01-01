//! Requests to Upstox, one after another.
//!
//! Upstox allows 50 requests a second, 500 a minute and 2,000 in 30 minutes,
//! for all programs of a user together. **One each second keeps to all three,**
//! also over a new start of this program, and leaves some for the others.

use std::io::Read;
use std::time::{Duration, Instant};

use serde::Deserialize;
use ureq::tls::{RootCerts, TlsConfig, TlsProvider};
use ureq::Agent;

const TOO_MANY: &str = "Upstox says that too many requests were made, by this or another program of yours. It counts those of 30 minutes. Try again later.";
const TOO_LATE: &str = "Upstox did not answer in time.";
pub const TOKEN_NOT_ACCEPTED: &str = "Upstox does not accept this Analytics Token. Copy it again from Upstox, or make a new one there, and log in again.";
const GAP: Duration = Duration::from_secs(1);
const FIRST_PAUSE: Duration = Duration::from_secs(5);
const LONGEST_ANSWER: u64 = 64 * 1024 * 1024;

/// Why something did not work, for the user.
#[derive(Debug)]
pub struct Problem {
    pub text: String,
    /// The user has to log in again.
    pub login_ended: bool,
}

impl Problem {
    pub fn login_ended() -> Self {
        Self {
            text: TOKEN_NOT_ACCEPTED.to_string(),
            login_ended: true,
        }
    }
}

impl<T: Into<String>> From<T> for Problem {
    fn from(text: T) -> Self {
        Self {
            text: text.into(),
            login_ended: false,
        }
    }
}

#[derive(Debug)]
pub struct Answer {
    pub status: u16,
    pub body: Vec<u8>,
}

/// What Upstox says when something is wrong.
#[derive(Default, Deserialize)]
#[serde(default)]
struct Said {
    status: Option<String>,
    errors: Vec<Wrong>,
}

#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct Wrong {
    error_code: Option<String>,
    message: Option<String>,
}

impl Answer {
    pub fn read<'a, T: Deserialize<'a>>(&'a self) -> Option<T> {
        serde_json::from_slice(&self.body).ok()
    }

    /// Upstox's own words as a sentence, without the token in them.
    fn says(&self, token: &str) -> String {
        let said: Said = self.read().unwrap_or_default();
        let Some(wrong) = said.errors.into_iter().next() else {
            return String::new();
        };
        let words = [wrong.message, wrong.error_code].into_iter().flatten();
        shown(&words.collect::<Vec<_>>().join(" "), token)
    }

    /// 401, or one of the two codes for a token that is wrong.
    fn refuses_the_token(&self) -> bool {
        let said: Said = self.read().unwrap_or_default();
        let wrong = ["UDAPI100050", "UDAPI100016"];
        let codes = said
            .errors
            .iter()
            .filter_map(|one| one.error_code.as_deref());
        self.status == 401 || codes.into_iter().any(|code| wrong.contains(&code))
    }

    fn is_good(&self) -> bool {
        let said: Said = self.read().unwrap_or_default();
        (200..300).contains(&self.status) && said.status.as_deref() != Some("error")
    }
}

/// Words of Upstox as a sentence. Nothing when something secret is in them.
pub fn shown(words: &str, secret: &str) -> String {
    let words: String = words.chars().filter(|c| !c.is_control()).collect();
    if words.trim().is_empty() || (!secret.is_empty() && words.contains(secret)) {
        return String::new();
    }
    let words: String = words.trim().chars().take(150).collect();
    format!(" It says: {words}")
}

pub struct Web {
    agent: Agent,
    /// When the next request may be made.
    next: Option<Instant>,
    /// The last answer was "too many", so `next` is the end of a pause.
    too_many: bool,
}

impl Default for Web {
    fn default() -> Self {
        let tls = TlsConfig::builder()
            .provider(TlsProvider::NativeTls)
            // The certificates that Windows trusts.
            .root_certs(RootCerts::PlatformVerifier)
            .build();
        let config = Agent::config_builder()
            .tls_config(tls)
            .http_status_as_error(false)
            // The token goes to the address that is known here, or nowhere.
            .max_redirects(0)
            .user_agent(concat!("TickAnvil-Upstox/", env!("CARGO_PKG_VERSION")))
            .build();
        Self {
            agent: config.into(),
            next: None,
            too_many: false,
        }
    }
}

impl Web {
    /// A public file. It needs no token and does not count as a request.
    pub fn file(&self, address: &str, until: Instant) -> Result<Answer, Problem> {
        self.get(address, None, until)
    }

    fn get(&self, address: &str, token: Option<&str>, until: Instant) -> Result<Answer, Problem> {
        let mut request = self.agent.get(address);
        if let Some(token) = token {
            request = request
                .header("Authorization", format!("Bearer {token}"))
                .header("Accept", "application/json");
        }
        let left = time_left(until)?;
        read(request.config().timeout_global(Some(left)).build().call())
    }

    /// A request with the token. It waits for its turn, but not when that comes
    /// too late: the app would end the program, and nobody would learn why.
    pub fn ask(&mut self, address: &str, token: &str, until: Instant) -> Result<Answer, Problem> {
        let mut pause = FIRST_PAUSE;
        loop {
            if let Some(next) = self.next {
                if next >= until {
                    return Err(if self.too_many { TOO_MANY } else { TOO_LATE }.into());
                }
                std::thread::sleep(next.saturating_duration_since(Instant::now()));
            }
            self.next = Some(Instant::now() + GAP);
            let answer = self.get(address, Some(token), until)?;
            self.too_many = answer.status == 429;
            if self.too_many {
                self.next = Some(Instant::now() + pause);
                pause *= 2;
                continue;
            }
            if answer.refuses_the_token() {
                return Err(Problem::login_ended());
            }
            if answer.is_good() {
                return Ok(answer);
            }
            let (status, says) = (answer.status, answer.says(token));
            return Err(format!("Upstox refused the request (HTTP {status}).{says}").into());
        }
    }
}

fn time_left(until: Instant) -> Result<Duration, Problem> {
    let left = until.saturating_duration_since(Instant::now());
    if left.is_zero() {
        return Err(TOO_LATE.into());
    }
    Ok(left)
}

/// The error of the library is not passed on, because it can have an address in it.
fn read(answer: Result<ureq::http::Response<ureq::Body>, ureq::Error>) -> Result<Answer, Problem> {
    let failed = |error: &ureq::Error| match error {
        ureq::Error::Timeout(_) => TOO_LATE,
        ureq::Error::Tls(_) | ureq::Error::NativeTls(_) => {
            "The secure connection to Upstox could not be made."
        }
        _ => "Upstox could not be reached. Check the internet connection.",
    };
    let answer = answer.map_err(|error| Problem::from(failed(&error)))?;
    let status = answer.status().as_u16();
    let mut body = Vec::new();
    answer
        .into_body()
        .into_reader()
        .take(LONGEST_ANSWER)
        .read_to_end(&mut body)
        .map_err(|_| Problem::from("The answer of Upstox broke off."))?;
    Ok(Answer { status, body })
}

/// A text as part of an address.
pub fn in_address(text: &str) -> String {
    text.bytes()
        .map(|byte| match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                char::from(byte).to_string()
            }
            _ => format!("%{byte:02X}"),
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::{in_address, Answer};

    #[test]
    fn an_answer_is_told_without_the_token() {
        let answer = |status: u16, body: &str| Answer {
            status,
            body: body.as_bytes().to_vec(),
        };
        let wrong = r#"{"status":"error","errors":[{"errorCode":"UDAPI100036","message":"Invalid\n input abc","propertyPath":null}]}"#;
        let one = answer(400, wrong);
        assert_eq!(one.says("xyz"), " It says: Invalid input abc UDAPI100036");
        assert_eq!(one.says("abc"), "");
        assert!(!one.refuses_the_token() && !one.is_good());
        assert!(!answer(200, wrong).is_good());
        assert!(answer(401, "").refuses_the_token());
        assert!(answer(400, &wrong.replace("100036", "100050")).refuses_the_token());
        assert!(answer(200, r#"{"status":"success","data":{}}"#).is_good());
        // A page of something between this PC and Upstox.
        let page = answer(403, "<html>");
        assert!(!page.refuses_the_token() && !page.is_good());
        assert_eq!(page.says("abc"), "");
    }

    #[test]
    fn a_symbol_in_an_address_stays_one_part_of_it() {
        assert_eq!(in_address("NSE_EQ|INE002A01018"), "NSE_EQ%7CINE002A01018");
        assert_eq!(in_address("NSE_INDEX|Nifty 50"), "NSE_INDEX%7CNifty%2050");
        assert_eq!(in_address("a/b?c é"), "a%2Fb%3Fc%20%C3%A9");
    }
}
