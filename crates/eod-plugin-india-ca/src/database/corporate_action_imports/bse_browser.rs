//! The exact BSE request that the browser of the app may make, and what its answer must be.

use super::{format_bse_api_date, parse_official_date, BSE_ACTIONS_API_URL, BSE_ACTIONS_PAGE_URL};
use serde_json::Value;
use std::collections::BTreeMap;

pub const MAX_BYTES: usize = 8 * 1024 * 1024;
// The legacy .html URL now redirects here. Start at the verified canonical
// page; do not broaden the collector's navigation policy to follow redirects.
const BSE_IDENTITY_PAGE_URL: &str = "https://www.bseindia.com/corporates/List_Scrips";

#[derive(Clone)]
pub struct Scope {
    pub from: String,
    pub to: String,
    pub url: String,
    identity_master: bool,
}

impl Scope {
    pub fn new(from: &str, to: &str) -> Result<Self, String> {
        let from =
            chrono::NaiveDate::parse_from_str(from, "%Y-%m-%d").map_err(|e| e.to_string())?;
        let to = chrono::NaiveDate::parse_from_str(to, "%Y-%m-%d").map_err(|e| e.to_string())?;
        if to < from || (to - from).num_days() >= 7 {
            return Err("BSE collection requires one to seven calendar days per window.".into());
        }
        let from = from.to_string();
        let to = to.to_string();
        let url = format!(
            "{BSE_ACTIONS_API_URL}?scripcode=&Fdate={}&Purposecode=&TDate={}&ddlcategorys=E&ddlindustrys=&segment=0&strSearch=S",
            format_bse_api_date(&from)?, format_bse_api_date(&to)?
        );
        Ok(Self {
            from,
            to,
            url,
            identity_master: false,
        })
    }

    // A single fixed official endpoint, not a generic browser fetch capability.
    pub fn identity_master() -> Self {
        Self {
            from: "identity".into(),
            to: "active".into(),
            url: format!(
                "{}Active",
                crate::database::official_source_urls::DEFAULT_BSE_LIST_SCRIPS_URL_PREFIX
            ),
            identity_master: true,
        }
    }

    pub fn is_identity_master(&self) -> bool {
        self.identity_master
    }

    pub fn page_url(&self) -> &'static str {
        if self.identity_master {
            BSE_IDENTITY_PAGE_URL
        } else {
            BSE_ACTIONS_PAGE_URL
        }
    }

    pub fn matches(&self, raw: &str) -> bool {
        fn parts(raw: &str) -> Option<(String, BTreeMap<String, String>)> {
            let mut url = reqwest::Url::parse(raw).ok()?;
            if !url.username().is_empty() || url.password().is_some() || url.fragment().is_some() {
                return None;
            }
            let mut query = BTreeMap::new();
            for (key, value) in url.query_pairs() {
                if query.insert(key.to_string(), value.to_string()).is_some() {
                    return None;
                }
            }
            url.set_query(None);
            Some((url.to_string(), query))
        }
        matches!((parts(raw), parts(&self.url)), (Some(a), Some(b)) if a == b)
    }

    pub fn permits_resource(&self, raw: &str) -> bool {
        if self.matches(raw) {
            return true;
        }
        let Ok(url) = reqwest::Url::parse(raw) else {
            return false;
        };
        url.scheme() == "https"
            && url.host_str() == Some("www.bseindia.com")
            && url.port_or_known_default() == Some(443)
            && url.username().is_empty()
            && url.password().is_none()
            && (raw == self.page_url()
                || url.path().starts_with("/assets/")
                || url.path() == "/env.js")
    }

    pub fn validate(&self, status: i32, bytes: &[u8]) -> Result<usize, String> {
        if status != 200 {
            return Err(format!("BSE browser API returned HTTP {status}."));
        }
        if bytes.len() > MAX_BYTES {
            return Err("BSE browser response exceeded the byte limit.".into());
        }
        if self.identity_master {
            let count =
                crate::database::bse_identity_imports::validate_bse_master_bytes_for_health(
                    bytes,
                    "BSE official active identity master",
                )?;
            crate::database::bse_identity_imports::validate_bse_active_population_for_health(
                count,
            )?;
            return Ok(count);
        }
        let value: Value =
            serde_json::from_slice(bytes).map_err(|e| format!("BSE browser JSON: {e}"))?;
        let rows = value
            .as_array()
            .ok_or("BSE browser response is not an array.")?;
        // A complete HTTP 200 array for the exact requested URL can be empty
        // (weekends, holidays, early history). Refusal/HTML/partial JSON fail above.
        for row in rows {
            let date = row
                .get("Ex_date")
                .and_then(Value::as_str)
                .ok_or("BSE browser row has no ex-date.")?;
            let date = parse_official_date(date)?;
            if date < self.from || date > self.to {
                return Err(format!("BSE browser returned out-of-scope ex-date {date}."));
            }
            let code = row
                .get("scrip_code")
                .and_then(|v| match v {
                    Value::String(s) => Some(s.clone()),
                    Value::Number(n) => Some(n.to_string()),
                    _ => None,
                })
                .ok_or("BSE browser row has no official security code.")?;
            if code.len() != 6
                || !code.bytes().all(|b| b.is_ascii_digit())
                || row
                    .get("Purpose")
                    .and_then(Value::as_str)
                    .is_none_or(|s| s.trim().is_empty())
            {
                return Err("BSE browser row has an invalid security code or purpose.".into());
            }
        }
        Ok(rows.len())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bse_browser_proof_rejects_unbounded_or_invalid_dates() {
        assert!(Scope::new("1990-01-01", "2026-10-24").is_err());
        assert!(Scope::new("2026-10-24", "2026-10-23").is_err());
        assert!(Scope::new("bad", "2026-10-23").is_err());
        assert!(Scope::new("2026-10-17", "2026-10-23").is_ok());
    }

    #[test]
    fn bse_identity_master_scope_is_fixed_and_rejects_refusal_or_small_populations() {
        let scope = Scope::identity_master();
        assert!(scope.matches(&scope.url));
        assert!(scope.permits_resource(scope.page_url()));
        assert!(!scope.permits_resource(BSE_ACTIONS_PAGE_URL));
        assert!(!scope.permits_resource(
            crate::database::official_source_urls::DEFAULT_BSE_LIST_SCRIPS_REFERER
        ));
        for bad in [
            scope.url.replace("status=Active", "status=Delisted"),
            scope.url.replace("segment=Equity", "segment=Debt"),
            format!("{}&status=Active", scope.url),
            scope.url.replace("https://", "http://"),
            scope.url.replace("api.bseindia.com", "example.com"),
        ] {
            assert!(!scope.permits_resource(&bad));
        }
        assert!(!scope.permits_resource(&Scope::new("2026-10-23", "2026-10-23").unwrap().url));
        assert!(scope.validate(403, b"Access denied").is_err());
        assert!(scope.validate(200, b"<html>Access denied</html>").is_err());
        assert!(scope.validate(200, b"[]").is_err());
        assert!(scope.validate(200,b"Security Code,Security Id,Security Name,Group,ISIN\n544131,GPTHEALTH,GPT Healthcare Ltd,A,INE486R01017\n").is_err());
        let mut valid = String::from("Security Code,Security Id,Security Name,Group,ISIN\n");
        for n in 0..1000 {
            valid.push_str(&format!("{},TEST{n},Test {n},A,INE000A01001\n", 500000 + n));
        }
        assert_eq!(scope.validate(200, valid.as_bytes()).unwrap(), 1000);
    }

    #[test]
    fn bse_browser_proof_requires_exact_official_request() {
        let scope = Scope::new("2026-10-23", "2026-10-23").unwrap();
        assert!(scope.matches(&scope.url));
        for bad in [
            scope.url.replace("https://", "http://"),
            scope
                .url
                .replace("api.bseindia.com", "api.bseindia.com.example.com"),
            scope.url.replace("Fdate=20261023", "Fdate=20261022"),
            format!("{}&Fdate=20261023", scope.url),
            format!("{}#fragment", scope.url),
        ] {
            assert!(!scope.matches(&bad), "{bad}");
        }
        assert!(scope.permits_resource(BSE_ACTIONS_PAGE_URL));
        assert!(scope.permits_resource("https://www.bseindia.com/assets/site.js"));
        for bad in [
            "https://example.com/",
            "http://www.bseindia.com/assets/site.js",
            "https://www.bseindia.com:444/assets/site.js",
            "https://user@www.bseindia.com/assets/site.js",
            "https://api.bseindia.com/BseIndiaAPI/api/DefaultData/w",
        ] {
            assert!(!scope.permits_resource(bad), "{bad}");
        }
    }

    #[test]
    fn bse_browser_proof_rejects_refusal_empty_html_and_wrong_dates() {
        let scope = Scope::new("2026-10-23", "2026-10-23").unwrap();
        let good = br#"[{"scrip_code":"500052","Ex_date":"23 Oct 2026","Purpose":"Interim Dividend - Rs. - 1.0000"}]"#;
        assert_eq!(scope.validate(200, good).unwrap(), 1);
        assert!(scope.validate(403, good).is_err());
        assert_eq!(scope.validate(200, b"[]").unwrap(), 0);
        assert!(scope.validate(200, b"<html>Access denied</html>").is_err());
        assert!(scope.validate(200, &vec![b' '; MAX_BYTES + 1]).is_err());
        assert!(scope
            .validate(
                200,
                String::from_utf8(good.to_vec())
                    .unwrap()
                    .replace("23 Oct", "22 Oct")
                    .as_bytes()
            )
            .is_err());
        assert!(scope
            .validate(200, br#"[{"Purpose":"Dividend","Ex_date":"23 Oct 2026"}]"#)
            .is_err());
    }
}
