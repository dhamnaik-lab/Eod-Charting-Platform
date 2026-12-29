//! Requests to Definedge, one shortly after another.
//!
//! Definedge has a limit of requests and does not say which. After too many it
//! answers 429 and wants a pause of some seconds.

use std::io::Read;
use std::time::{Duration, Instant};

use serde::Deserialize;
use ureq::tls::{RootCerts, TlsConfig, TlsProvider};
use ureq::Agent;

pub const LOGIN_NOT_ACCEPTED: &str =
    "Definedge does not accept this login any more. A login in another program ends it. Log in again.";
const GAP: Duration = Duration::from_millis(350);
const FIRST_PAUSE: Duration = Duration::from_secs(5);
const LONGEST_ANSWER: u64 = 64 * 1024 * 1024;

/// Why something did not work, for the user.
#[derive(Debug)]
pub struct Problem {
    pub text: String,
    /// The user has to log in again.
    pub login_ended: bool,
    /// Definedge does not answer for this period or symbol (HTTP 400).
    pub not_served: bool,
}

impl Problem {
    pub fn login_ended() -> Self {
        Self {
            text: LOGIN_NOT_ACCEPTED.to_string(),
            login_ended: true,
            not_served: false,
        }
    }
}

impl<T: Into<String>> From<T> for Problem {
    fn from(text: T) -> Self {
        Self {
            text: text.into(),
            login_ended: false,
            not_served: false,
        }
    }
}

pub struct Answer {
    pub status: u16,
    pub body: Vec<u8>,
}

/// What Definedge says when something is wrong. It does so with 200 too.
#[derive(Default, Deserialize)]
#[serde(default)]
struct Said {
    status: Option<serde_json::Value>,
    message: Option<String>,
    error_description: Option<String>,
}

impl Answer {
    pub fn read<'a, T: Deserialize<'a>>(&'a self) -> Option<T> {
        serde_json::from_slice(&self.body).ok()
    }

    /// Definedge's own words as a sentence, without anything secret in them.
    pub fn says(&self, secrets: &[&str]) -> String {
        let said: Said = self.read().unwrap_or_default();
        let text = said.message.or(said.error_description).unwrap_or_default();
        let text: String = text.chars().filter(|c| !c.is_control()).take(150).collect();
        let secret = |secret: &&str| !secret.is_empty() && text.contains(*secret);
        if text.trim().is_empty() || secrets.iter().any(secret) {
            String::new()
        } else {
            format!(" It says: {}", text.trim())
        }
    }

    fn refuses(&self) -> bool {
        let said: Said = self.read().unwrap_or_default();
        said.status.is_some_and(|status| status == "ERROR")
    }
}

pub struct Web {
    agent: Agent,
    next: Option<Instant>,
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
            // A login goes to the address that is known here, or nowhere.
            .max_redirects(0)
            .build();
        Self {
            agent: config.into(),
            next: None,
        }
    }
}

impl Web {
    pub fn get(
        &mut self,
        address: &str,
        header: Option<(&str, &str)>,
        until: Instant,
    ) -> Result<Answer, Problem> {
        let mut request = self.agent.get(address);
        if let Some((name, value)) = header {
            request = request.header(name, value);
        }
        let left = time_left(until)?;
        read(request.config().timeout_global(Some(left)).build().call())
    }

    pub fn post(&mut self, address: &str, json: &str, until: Instant) -> Result<Answer, Problem> {
        let request = self
            .agent
            .post(address)
            .header("Content-Type", "application/json")
            .config()
            .timeout_global(Some(time_left(until)?))
            .build();
        read(request.send(json))
    }

    /// A request that needs the login. It waits for its turn.
    pub fn ask(
        &mut self,
        address: &str,
        session_key: &str,
        until: Instant,
    ) -> Result<Answer, Problem> {
        let mut pause = FIRST_PAUSE;
        loop {
            if let Some(next) = self.next {
                std::thread::sleep(next.saturating_duration_since(Instant::now()));
            }
            let answer = self.get(address, Some(("Authorization", session_key)), until);
            self.next = Some(Instant::now() + GAP);
            let answer = answer?;
            match answer.status {
                429 => {
                    self.next = Some(Instant::now() + pause);
                    if Instant::now() + pause >= until {
                        return Err("Definedge says that too many requests were made, by this or another program. Try again in a few minutes.".into());
                    }
                    pause *= 2;
                }
                401 | 403 => return Err(Problem::login_ended()),
                200..=299 if !answer.refuses() => return Ok(answer),
                status => {
                    let says = answer.says(&[session_key]);
                    let about = says.to_lowercase();
                    if about.contains("session") || about.contains("api key") {
                        return Err(Problem::login_ended());
                    }
                    let text = format!("Definedge refused the request (HTTP {status}).{says}");
                    return Err(Problem {
                        not_served: status == 400,
                        ..text.into()
                    });
                }
            }
        }
    }
}

fn time_left(until: Instant) -> Result<Duration, Problem> {
    let left = until.saturating_duration_since(Instant::now());
    if left.is_zero() {
        return Err("Definedge did not answer in time.".into());
    }
    Ok(left)
}

/// The error of the library is not passed on: it can have the address, and the
/// address of a login has the API token in it.
fn read(answer: Result<ureq::http::Response<ureq::Body>, ureq::Error>) -> Result<Answer, Problem> {
    let failed = |error: &ureq::Error| match error {
        ureq::Error::Timeout(_) => "Definedge did not answer in time.",
        ureq::Error::Tls(_) | ureq::Error::NativeTls(_) => {
            "The secure connection to Definedge could not be made."
        }
        _ => "Definedge could not be reached. Check the internet connection.",
    };
    let answer = answer.map_err(|error| Problem::from(failed(&error)))?;
    let status = answer.status().as_u16();
    let mut body = Vec::new();
    answer
        .into_body()
        .into_reader()
        .take(LONGEST_ANSWER)
        .read_to_end(&mut body)
        .map_err(|_| Problem::from("The answer of Definedge broke off."))?;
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
    fn an_answer_is_told_without_a_secret() {
        let answer = |body: &str| Answer {
            status: 200,
            body: body.as_bytes().to_vec(),
        };
        let one = answer(r#"{"status":"ERROR","message":"Invalid\n key abc"}"#);
        assert_eq!(one.says(&["xyz", ""]), " It says: Invalid key abc");
        assert_eq!(one.says(&["abc"]), "");
        assert!(one.refuses());
        assert!(!answer(r#"{"status":"SUCCESS"}"#).refuses());
        assert!(!answer("241220260915,1,1,1,1,1").refuses());
        assert_eq!(answer("<html>").says(&[]), "");
    }

    #[test]
    fn a_text_in_an_address_stays_one_part_of_it() {
        assert_eq!(in_address("aZ9-_.~"), "aZ9-_.~");
        assert_eq!(in_address("a/b?c é"), "a%2Fb%3Fc%20%C3%A9");
    }
}
