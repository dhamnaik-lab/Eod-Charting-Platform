//! When the Analytics Token ends. Upstox's tokens are JSON Web Tokens, and the
//! second of their three parts says it. Nothing else is read, and a token of
//! another form is used as it is: only Upstox decides whether it is good.

use serde::Deserialize;

/// In seconds since 1970.
pub fn end_of(token: &str) -> Option<i64> {
    #[derive(Deserialize)]
    struct Said {
        exp: i64,
    }
    let mut parts = token.split('.');
    let (_, said, _) = (parts.next()?, parts.next()?, parts.next()?);
    let said: Said = serde_json::from_slice(&base64url(said)?).ok()?;
    (1_000_000_000..100_000_000_000)
        .contains(&said.exp)
        .then_some(said.exp)
}

fn base64url(text: &str) -> Option<Vec<u8>> {
    let (mut bytes, mut bits, mut count) = (Vec::new(), 0_u32, 0);
    for letter in text.trim_end_matches('=').bytes() {
        let value = match letter {
            b'A'..=b'Z' => letter - b'A',
            b'a'..=b'z' => letter - b'a' + 26,
            b'0'..=b'9' => letter - b'0' + 52,
            b'-' => 62,
            b'_' => 63,
            _ => return None,
        };
        bits = bits << 6 | u32::from(value);
        count += 6;
        if count >= 8 {
            count -= 8;
            bytes.push((bits >> count) as u8);
            bits &= (1 << count) - 1;
        }
    }
    Some(bytes)
}

#[cfg(test)]
mod tests {
    use super::{base64url, end_of};

    #[test]
    fn the_end_of_a_token_is_read() {
        assert_eq!(base64url("eyJhIjoxfQ").unwrap(), br#"{"a":1}"#);
        assert_eq!(base64url("_-8").unwrap(), [0xFF, 0xEF]);
        // {"sub":"made-up","exp":1830000000}
        let said = "eyJzdWIiOiJtYWRlLXVwIiwiZXhwIjoxODMwMDAwMDAwfQ";
        assert_eq!(end_of(&format!("x.{said}.y")), Some(1_830_000_000));
        for other in ["", "made-up", "a.b.c", "x.eyJhIjoxfQ.y", "x.é.y", said] {
            assert_eq!(end_of(other), None, "{other}");
        }
    }
}
