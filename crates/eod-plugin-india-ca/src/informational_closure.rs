// ---- Backend wording rules; each rule matches the WHOLE purpose,
// so "AGM/Dividend Rs 2" or "AGM + Bonus" stay in the financial flow.

// Legacy non-grammar notices remain exact; meeting spelling uses the grammar below.
const MEETING_BODIES: [&str; 5] = [
    "AGM",
    "EGM",
    "ANNUALGENERAL MEETING",
    "ADJOURNED ANNUAL GENERAL MEETING",
    "MEETING OF EQUITY SHAREHOLDERS",
];
const CLOSURE_BODIES: [&str; 4] = [
    "ANNUAL CLOSURE",
    "ANNUAL BOOK CLOSURE",
    "ANNUAL BOOK CLOSING",
    "ANNUAL BOOK CLSOURE",
];
// "-" is an official row with no purpose text and no terms.
const NOTICE_BODIES: [&str; 27] = [
    "INTEREST PAYMENT",
    "INTEREST PAYEMENT",
    "E VOTING",
    "E-VOTING",
    "E - VOTING",
    "EVOTING",
    "NIL",
    "BUY-BACK",
    "BUYBACK",
    "BUY BACK",
    "BUYBACK OF SHARES",
    "BUY BACK OF SHARES",
    "BUY-BACK OF SHARES",
    "BUY BACK - TENDER OFFER",
    "BUY BACK-TENDER OFFER",
    "BUYBACK-TENDER OFFER",
    "BUYBACK- TENDER OFFER",
    "REDEMPTION",
    "ELECTION OF DIRECTORS",
    "ELECTION OF DIRECTOR",
    "ELCTN OF SH. DIRECTOR",
    "EGM-ELECTION OF DIRECTORS",
    "ACCOUNTS",
    "GENERAL PURPOSE",
    "GENERAL CORPORATE PURPOSES",
    "UPDATION OF RECORDS",
    "-",
];
const REVISED_TOKENS: [&str; 12] = [
    "PURPOSE", "BC", "BOOK", "CLOSURE", "DATE", "DATES", "DT", "START", "END", "RECORD", "AGM",
    "AND",
];

/// Optional "(Purpose Revised)", "[Start/End Date Revised]" or "RD changed to BC" note.
fn is_revised_note(rest: &str) -> bool {
    let cleaned = rest
        .chars()
        .map(|ch| {
            if matches!(ch, '(' | ')' | '[' | ']' | '/' | '&') {
                ' '
            } else {
                ch
            }
        })
        .collect::<String>();
    let words = cleaned.split_whitespace().collect::<Vec<_>>();
    if words == ["RD", "CHANGED", "TO", "BC"] {
        return true;
    }
    match words.split_last() {
        Some((last, before)) => {
            *last == "REVISED"
                && !before.is_empty()
                && before.iter().all(|word| REVISED_TOKENS.contains(word))
        }
        None => false,
    }
}

fn matches_bodies(text: &str, bodies: &[&str], allow_revised: bool) -> bool {
    bodies.iter().any(|body| {
        text.strip_prefix(body).is_some_and(|rest| {
            let rest = rest.strip_prefix('.').unwrap_or(rest);
            rest.is_empty() || (allow_revised && is_revised_note(rest))
        })
    })
}

/// "25TH AGM" -> "AGM". One to three digits, an ordinal suffix and a space.
fn strip_ordinal(text: &str) -> Option<&str> {
    let digits = text.bytes().take_while(u8::is_ascii_digit).count();
    if !(1..=3).contains(&digits) {
        return None;
    }
    let rest = &text[digits..];
    let rest = ["ST", "ND", "RD", "TH"]
        .iter()
        .find_map(|suffix| rest.strip_prefix(suffix))?;
    rest.strip_prefix(' ')
}

fn is_single_informational_notice(text: &str) -> bool {
    let meeting =
        |value: &str| is_meeting_purpose(value) || matches_bodies(value, &MEETING_BODIES, true);
    meeting(text)
        || strip_ordinal(text).is_some_and(meeting)
        || matches_bodies(text, &CLOSURE_BODIES, true)
        || matches_bodies(text, &NOTICE_BODIES, true)
        || is_bond_notice(text)
}

// Whole notices only. Never interpret an amount-bearing payment as price-free.
fn is_bond_notice(text: &str) -> bool {
    let cleaned = meeting_text(text);
    if cleaned.chars().any(char::is_numeric)
        || cleaned.contains('₹')
        || cleaned
            .split_whitespace()
            .any(|word| matches!(word, "RS" | "RE" | "INR"))
    {
        return false;
    }
    matches!(
        cleaned.as_str(),
        "BUYBACK OF BONDS"
            | "BUY BACK OF BONDS"
            | "PAYMENT OF AMT OF BUYBACK"
            | "PAYMENT OF AMOUNT OF BUYBACK"
            | "PAYMENT OF AMT OF BUYBACK TO BONDHOLDERS"
            | "PAYMENT OF AMOUNT OF BUYBACK TO BONDHOLDERS"
            | "PAYMENT OF INTEREST BUYBACK AMOUNT TO BONDHOLDERS"
            | "PAYMENT OF INTEREST AND BUYBACK AMOUNT TO BONDHOLDERS"
    )
}

pub fn is_informational_purpose(purpose: &str) -> bool {
    let text = purpose
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_uppercase();
    // Financial-word rejection belongs to the fuzzy meeting grammar. Exact
    // whole-purpose notices (including Interest Payment) retain their policy.
    if meeting_text(&text) == "BUY BACK OF SHARE" {
        return true;
    }
    if is_single_informational_notice(&text) {
        return true;
    }
    // "Annual Book Closure / AGM": every part must be informational on its own,
    // so "AGM/Dividend Rs 0.50" stays in the financial flow.
    let parts = text.split('/').map(str::trim).collect::<Vec<_>>();
    parts.len() > 1
        && parts
            .iter()
            .all(|part| !part.is_empty() && is_single_informational_notice(part))
}

fn has_financial_word(text: &str) -> bool {
    text.split(|c: char| !c.is_alphabetic()).any(|word| {
        matches!(
            word,
            "RS" | "RE"
                | "INR"
                | "BONUS"
                | "BON"
                | "SPLIT"
                | "SPL"
                | "RIGHT"
                | "RIGHTS"
                | "MERGER"
                | "REDUCTION"
                | "DISTRIBUTION"
                | "INTEREST"
                | "REDEMPTION"
        ) || ["DIV", "DEMERG", "AMALGAM", "CONSOLID"]
            .iter()
            .any(|prefix| word.starts_with(prefix))
    }) || text.contains('₹')
}

/// Bounded Levenshtein distance, shared with the parser's contextual dividend rule.
pub fn within_two_edits(word: &str, expected: &str) -> bool {
    if !word.is_ascii() || word.len().abs_diff(expected.len()) > 2 {
        return false;
    }
    let mut previous = (0..=expected.len()).collect::<Vec<_>>();
    for (i, a) in word.bytes().enumerate() {
        let mut next = vec![i + 1];
        for (j, b) in expected.bytes().enumerate() {
            next.push(
                (previous[j + 1] + 1)
                    .min(next[j] + 1)
                    .min(previous[j] + usize::from(a != b)),
            );
        }
        previous = next;
    }
    previous[expected.len()] <= 2
}

fn meeting_like(word: &str, expected: &str) -> bool {
    word.as_bytes().first() == expected.as_bytes().first() && within_two_edits(word, expected)
}

fn meeting_text(value: &str) -> String {
    value
        .chars()
        .map(|c| if c.is_ascii_punctuation() { ' ' } else { c })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_ascii_uppercase()
}

fn is_meeting_note(rest: &str, bracketed_revised: bool) -> bool {
    let cleaned = meeting_text(rest);
    if cleaned == "REVISED" {
        return bracketed_revised;
    }
    if is_revised_note(rest) {
        return true;
    }
    let words = cleaned.split_whitespace().collect::<Vec<_>>();
    words.windows(2).any(|pair| pair == ["BOOK", "CLOSURE"])
        && words.iter().all(|word| REVISED_TOKENS.contains(word))
}

/// Whole-purpose grammar; punctuation separates words, never permits extra clauses.
pub fn is_meeting_purpose(value: &str) -> bool {
    // A dangling slash denotes an incomplete purpose, not harmless punctuation.
    if value.split('/').any(|part| part.trim().is_empty()) {
        return false;
    }
    let compact = value
        .chars()
        .filter(|ch| !ch.is_whitespace())
        .collect::<String>()
        .to_ascii_uppercase();
    let bracketed_revised = compact.ends_with("(REVISED)") || compact.ends_with("[REVISED]");
    let cleaned = meeting_text(value);
    let text = strip_ordinal(&cleaned).unwrap_or(&cleaned);
    if text.chars().any(char::is_numeric) || has_financial_word(text) {
        return false;
    }
    let words = text.split_whitespace().collect::<Vec<_>>();
    for end in 1..=words.len() {
        if end < words.len() && !is_meeting_note(&words[end..].join(" "), bracketed_revised) {
            continue;
        }
        let mut core = words[..end].to_vec();
        if matches!(core.last(), Some(&"AGM" | &"EGM")) {
            core.pop();
            if core.is_empty() {
                return true;
            }
        }
        let Some(last) = core.pop() else {
            continue;
        };
        let last = last
            .strip_suffix("AGM")
            .or_else(|| last.strip_suffix("EGM"))
            .unwrap_or(last);
        if !meeting_like(last, "MEETING")
            || !core.pop().is_some_and(|word| meeting_like(word, "GENERAL"))
        {
            continue;
        }
        if core.last().is_some_and(|word| meeting_like(word, "ANNUAL")) {
            core.pop();
        }
        if core
            .last()
            .is_some_and(|word| meeting_like(word, "ORDINARY"))
        {
            core.pop();
            if !core.last().is_some_and(|word| meeting_like(word, "EXTRA")) {
                continue;
            }
            core.pop();
        } else if core
            .last()
            .is_some_and(|word| meeting_like(word, "EXTRA") || meeting_like(word, "EXTRAORDINARY"))
        {
            core.pop();
        }
        if core.is_empty() {
            return true;
        }
    }
    false
}
