//! Parses exchange-published corporate action terms and classifies their stated effects.
use chrono::NaiveDate;
use std::collections::HashMap;

use crate::{informational_closure, split_bonus_terms};

#[derive(Clone, Debug)]
pub struct ParsedAction {
    pub action_type: String,
    pub ratio_num: Option<f64>,
    pub ratio_den: Option<f64>,
    pub old_face_value: Option<f64>,
    pub new_face_value: Option<f64>,
    pub cash_amount: Option<f64>,
    pub factor: Option<f64>,
    pub price_factor: Option<f64>,
    pub parse_status: String,
    pub message: Option<String>,
}

pub fn detected_corporate_action_families(normalized: &str) -> Vec<String> {
    let expanded = expand_legacy_abbreviations(normalized);
    let normalized = expanded.as_str();
    let split_position = ["SPLIT", "SUB DIVISION", "SUBDIVISION"]
        .iter()
        .filter_map(|marker| normalized.find(marker))
        .min();
    let mut detected = [
        ("BONUS", normalized.find("BONUS")),
        ("SPLIT", split_position),
        ("DIVIDEND", normalized_dividend_position(normalized)),
        (
            "RIGHTS",
            [
                "RIGHT", "RIGHTS", "RHT", "RHTS", "RGHT", "RGTS", "RHGT", "RHS", "RIGTHS", "RIGTS",
            ]
            .iter()
            .filter_map(|token| normalized_token_position(normalized, token))
            .min(),
        ),
    ]
    .into_iter()
    .filter_map(|(action_type, position)| position.map(|position| (action_type, position)))
    .collect::<Vec<_>>();
    detected.sort_by_key(|(_, position)| *position);
    detected
        .into_iter()
        .map(|(action_type, _)| action_type.to_string())
        .collect()
}

pub fn parse_compound_action_components(purpose: &str, families: &[String]) -> Vec<ParsedAction> {
    let mut parsed_by_family = HashMap::<String, Vec<ParsedAction>>::new();
    for segment in split_compound_action_segments(purpose) {
        let parsed = parse_corporate_action_purpose(segment.trim());
        if parsed.parse_status == "PARSED" && families.contains(&parsed.action_type) {
            parsed_by_family
                .entry(parsed.action_type.clone())
                .or_default()
                .push(parsed);
        }
    }

    let mut result = Vec::new();
    for family in families {
        let Some(mut parsed) = parsed_by_family.remove(family) else {
            continue;
        };
        if family == "DIVIDEND" && parsed.len() > 1 {
            let amounts = parsed
                .iter()
                .map(|item| item.cash_amount)
                .collect::<Option<Vec<_>>>();
            if let Some(amounts) = amounts {
                let total = amounts.into_iter().sum::<f64>();
                if total.is_finite() && total > 0.0 {
                    let mut combined = parsed.remove(0);
                    combined.cash_amount = Some(total);
                    combined.message = Some(
                        "Combined explicit dividend components into one separate dividend review proposal."
                            .to_string(),
                    );
                    result.push(combined);
                }
            }
        } else {
            result.push(parsed.remove(0));
        }
    }
    result
}

pub fn split_compound_action_segments(value: &str) -> Vec<String> {
    let chars = value.chars().collect::<Vec<_>>();
    let mut segments = Vec::new();
    let mut current = String::new();
    let mut index = 0usize;
    while index < chars.len() {
        let ch = chars[index];
        let slash_delimiter = ch == '/' && chars.get(index + 1) != Some(&'-');
        let symbol_delimiter = matches!(ch, '&' | ';' | '+') || slash_delimiter;
        let word_delimiter = if index + 5 <= chars.len() {
            chars[index..index + 5]
                .iter()
                .collect::<String>()
                .eq_ignore_ascii_case(" AND ")
        } else {
            false
        };
        if symbol_delimiter || word_delimiter {
            let segment = current.trim();
            if !segment.is_empty() {
                segments.push(segment.to_string());
            }
            current.clear();
            index += if word_delimiter { 5 } else { 1 };
            continue;
        }
        current.push(ch);
        index += 1;
    }
    let tail = current.trim();
    if !tail.is_empty() {
        segments.push(tail.to_string());
    }
    segments
}

pub fn parse_corporate_action_purpose(purpose: &str) -> ParsedAction {
    let canonical = canonical_purpose(purpose);
    let purpose = canonical.as_str();
    let normalized = normalize_text(purpose);
    if let Some((action, reason)) = split_bonus_terms::blocker(purpose) {
        return needs_review_action(action, reason);
    }
    if let Some(action_type) = compound_action_primary_type(&normalized) {
        return needs_review_action(
            action_type,
            "Multiple corporate-action types were detected; split the purpose into separate review rows before approval.",
        );
    }

    if normalized.contains("BONUS") {
        if let Some((ratio_num, ratio_den)) = extract_ratio_pair(purpose) {
            let factor = (ratio_num + ratio_den) / ratio_den;
            return parsed_price_action(
                "BONUS",
                Some(ratio_num),
                Some(ratio_den),
                None,
                None,
                factor,
                None,
            );
        }
        return needs_review_action("BONUS", "Bonus ratio was not parsed.");
    }

    let is_consolidation = normalized.contains("CONSOLIDATION")
        || normalized.contains("CONSOLIDATE")
        || normalized.contains("REVERSE SPLIT");
    if normalized.contains("SPLIT")
        || normalized.contains("SUB DIVISION")
        || normalized.contains("SUBDIVISION")
        || normalized.contains("SUB-DIVISION")
        || is_consolidation
    {
        let numbers = extract_numbers(purpose);
        if has_explicit_split_value_context(&normalized) && numbers.len() == 2 {
            let old_face_value = numbers[0];
            let new_face_value = numbers[1];
            if old_face_value > 0.0 && new_face_value > 0.0 {
                let factor = old_face_value / new_face_value;
                if factor.is_finite() && factor > 0.0 && (factor - 1.0).abs() > f64::EPSILON {
                    return parsed_price_action(
                        "SPLIT",
                        None,
                        None,
                        Some(old_face_value),
                        Some(new_face_value),
                        factor,
                        None,
                    );
                }
            }
        }
        if let Some((mut ratio_num, mut ratio_den)) = extract_ratio_pair(purpose) {
            if is_consolidation && ratio_num > ratio_den {
                // In Indian/global consolidation announcements, "10:1" means 10 existing shares consolidated
                // into 1 new share (ratio 1:10, factor 0.1). Normalize to num=1, den=10 so num/den == factor.
                std::mem::swap(&mut ratio_num, &mut ratio_den);
            }
            let factor = ratio_num / ratio_den;
            if factor.is_finite() && factor > 0.0 && (factor - 1.0).abs() > f64::EPSILON {
                return parsed_price_action(
                    "SPLIT",
                    Some(ratio_num),
                    Some(ratio_den),
                    None,
                    None,
                    factor,
                    None,
                );
            }
        }
        let fallback_msg = if is_consolidation {
            "Consolidation face-value/ratio was not parsed."
        } else {
            "Split face-value/ratio was not parsed."
        };
        return needs_review_action("SPLIT", fallback_msg);
    }

    if has_dividend_marker(&normalized) || looks_like_unit_distribution(&normalized) {
        return parse_dividend_action(purpose, &normalized);
    }

    if normalized.contains("RIGHT")
        || [
            "RHT", "RHTS", "RGHT", "RGTS", "RHGT", "RHS", "RIGTHS", "RIGTS",
        ]
        .iter()
        .any(|token| normalized_token_position(&normalized, token).is_some())
    {
        let ratio = extract_ratio_pair(purpose);
        let issue_price = extract_rights_issue_price(purpose);
        if let (Some((ratio_num, ratio_den)), Some(price)) = (ratio, issue_price) {
            return ParsedAction {
                action_type: "RIGHTS".to_string(),
                ratio_num: Some(ratio_num),
                ratio_den: Some(ratio_den),
                old_face_value: None,
                new_face_value: None,
                cash_amount: Some(price),
                factor: None,
                price_factor: None,
                parse_status: "PARSED".to_string(),
                message: Some(
                    "Rights issue TERP factor will be derived from the local previous close at approval time."
                        .to_string(),
                ),
            };
        }
        return needs_review_action(
            "RIGHTS",
            "Rights ratio and issue price were not both parsed.",
        );
    }

    if normalized.contains("DEMERGER")
        || normalized.contains("DE MERGER")
        || normalized.contains("SPIN OFF")
        || normalized.contains("SPINOFF")
        || normalized.contains("ARRANGEMENT")
    {
        // A name/ratio alone does not establish cost allocation or an adjustment.
        // Keep any stated ratio for display, but never guess a price factor.
        let ratio = extract_ratio_pair(purpose);
        return ParsedAction {
            action_type: "DEMERGER".to_string(),
            ratio_num: ratio.map(|(num, _)| num),
            ratio_den: ratio.map(|(_, den)| den),
            old_face_value: None,
            new_face_value: None,
            cash_amount: None,
            factor: None,
            price_factor: None,
            parse_status: "NEEDS_REVIEW".to_string(),
            message: Some(
                "Demerger detected; verified cost-allocation evidence is required. No adjustment applied."
                    .to_string(),
            ),
        };
    }

    ParsedAction {
        action_type: "OTHER".to_string(),
        ratio_num: None,
        ratio_den: None,
        old_face_value: None,
        new_face_value: None,
        cash_amount: None,
        factor: None,
        price_factor: None,
        parse_status: "NEEDS_REVIEW".to_string(),
        message: Some("Unsupported official purpose.".to_string()),
    }
}

pub fn compound_action_primary_type(normalized: &str) -> Option<&'static str> {
    let expanded = expand_legacy_abbreviations(normalized);
    let normalized = expanded.as_str();
    let split_position = [
        "SPLIT",
        "SUB DIVISION",
        "SUBDIVISION",
        "SUB-DIVISION",
        "CONSOLIDATION",
        "CONSOLIDATE",
        "REVERSE SPLIT",
    ]
    .iter()
    .filter_map(|marker| normalized.find(marker))
    .min();
    let mut detected = [
        ("BONUS", normalized.find("BONUS")),
        ("SPLIT", split_position),
        ("DIVIDEND", normalized_dividend_position(normalized)),
        (
            "RIGHTS",
            [
                "RIGHT", "RIGHTS", "RHT", "RHTS", "RGHT", "RGTS", "RHGT", "RHS", "RIGTHS", "RIGTS",
            ]
            .iter()
            .filter_map(|token| normalized_token_position(normalized, token))
            .min(),
        ),
    ]
    .into_iter()
    .filter_map(|(action_type, position)| position.map(|position| (action_type, position)))
    .collect::<Vec<_>>();

    if detected.len() < 2 {
        return None;
    }
    detected.sort_by_key(|(_, position)| *position);
    Some(detected[0].0)
}

pub fn normalized_token_position(normalized: &str, token: &str) -> Option<usize> {
    normalized.match_indices(token).find_map(|(position, _)| {
        let end = position + token.len();
        let bytes = normalized.as_bytes();
        let has_left_boundary = position == 0 || bytes[position - 1] == b' ';
        let has_right_boundary = end == bytes.len() || bytes[end] == b' ';
        (has_left_boundary && has_right_boundary).then_some(position)
    })
}

fn normalized_dividend_position(normalized: &str) -> Option<usize> {
    ["DIVIDEND", "DIV", "INTDIVIDEND"]
        .iter()
        .filter_map(|token| normalized_token_position(normalized, token))
        .chain(
            looks_like_unit_distribution(normalized)
                .then(|| normalized_token_position(normalized, "DISTRIBUTION"))
                .flatten(),
        )
        .min()
}

fn has_dividend_marker(normalized: &str) -> bool {
    normalized_dividend_marker_count(normalized) > 0
}

pub fn normalized_dividend_marker_count(normalized: &str) -> usize {
    normalized
        .split_whitespace()
        .filter(|token| matches!(*token, "DIVIDEND" | "DIV" | "INTDIVIDEND"))
        .count()
}

pub(crate) fn has_explicit_split_value_context(normalized: &str) -> bool {
    normalized.contains("FACE VALUE")
        || normalized
            .split_whitespace()
            .any(|token| matches!(token, "FV" | "RS" | "RE" | "RUPEE" | "RUPEES"))
}

fn parsed_price_action(
    action_type: &str,
    ratio_num: Option<f64>,
    ratio_den: Option<f64>,
    old_face_value: Option<f64>,
    new_face_value: Option<f64>,
    factor: f64,
    message: Option<String>,
) -> ParsedAction {
    ParsedAction {
        action_type: action_type.to_string(),
        ratio_num,
        ratio_den,
        old_face_value,
        new_face_value,
        cash_amount: None,
        factor: Some(factor),
        price_factor: Some(1.0 / factor),
        parse_status: "PARSED".to_string(),
        message,
    }
}

fn parse_dividend_action(purpose: &str, normalized: &str) -> ParsedAction {
    if looks_like_unit_distribution(normalized) {
        return parse_unit_distribution_action(purpose);
    }
    if purpose.contains('%') {
        return needs_review_action("DIVIDEND",
            "Percentage dividend requires verified historical face value or explicit cash-per-share evidence; a percentage is not a cash amount.");
    }

    let dividend_mentions = normalized_dividend_marker_count(normalized);
    if dividend_mentions > 1 {
        if contains_inclusive_dividend_total(normalized) {
            return needs_review_action(
                "DIVIDEND",
                "Multiple dividend mentions include an inclusive total; review the cash amount manually to avoid double counting.",
            );
        }
        let dividend_segments = split_dividend_segments(purpose)
            .into_iter()
            .filter(|segment| has_dividend_marker(&normalize_text(segment)))
            .collect::<Vec<_>>();
        if dividend_segments.len() > 1 {
            let amounts = dividend_segments
                .iter()
                .map(|segment| extract_dividend_segment_amount(segment))
                .collect::<Option<Vec<_>>>();
            if let Some(amounts) = amounts {
                let total_amount = amounts.into_iter().sum::<f64>();
                if let Some(value) = positive_number(total_amount) {
                    return ParsedAction {
                        action_type: "DIVIDEND".to_string(),
                        ratio_num: None,
                        ratio_den: None,
                        old_face_value: None,
                        new_face_value: None,
                        cash_amount: Some(value),
                        factor: None,
                        price_factor: None,
                        parse_status: "PARSED".to_string(),
                        message: Some(
                            "Dividend adjustment factor will be derived from the local previous close at approval time. Combined multiple per-share dividend cash components."
                                .to_string(),
                        ),
                    };
                }
            }
        }
        return needs_review_action(
            "DIVIDEND",
            "Multiple dividend components were detected; review the total cash amount manually.",
        );
    }

    if let Some(value) = extract_dividend_segment_amount(purpose) {
        return ParsedAction {
            action_type: "DIVIDEND".to_string(),
            ratio_num: None,
            ratio_den: None,
            old_face_value: None,
            new_face_value: None,
            cash_amount: Some(value),
            factor: None,
            price_factor: None,
            parse_status: "PARSED".to_string(),
            message: Some(
                "Dividend adjustment factor will be derived from the local previous close at approval time."
                    .to_string(),
            ),
        };
    }

    needs_review_action("DIVIDEND", "Dividend amount was not parsed safely.")
}

pub fn contains_inclusive_dividend_total(normalized: &str) -> bool {
    normalized.contains("INCLUDING")
        || normalized.contains("INCLUSIVE OF")
        || normalized.contains("INCLUDES")
}

pub fn looks_like_unit_distribution(normalized: &str) -> bool {
    if !normalized.contains("PER UNIT") {
        return false;
    }
    normalized_token_position(normalized, "DISTRIBUTION").is_some()
        || normalized_token_position(normalized, "DISTRITBUTION").is_some()
        || unit_distribution_component_marker_count(normalized) > 1
}

fn parse_unit_distribution_action(purpose: &str) -> ParsedAction {
    if let Some(value) = extract_headline_unit_distribution_amount(purpose) {
        return parsed_dividend_cash_action(
            value,
            "Dividend adjustment factor will be derived from the local previous close at approval time. Used the explicit headline cash distribution per unit.",
        );
    }

    if let Some(value) = extract_unit_distribution_component_total(purpose) {
        return parsed_dividend_cash_action(
            value,
            "Dividend adjustment factor will be derived from the local previous close at approval time. Combined labelled cash distribution components per unit.",
        );
    }

    needs_review_action(
        "DIVIDEND",
        "Unit distribution total was not parsed safely; review every cash component manually.",
    )
}

fn parsed_dividend_cash_action(value: f64, message: &str) -> ParsedAction {
    ParsedAction {
        action_type: "DIVIDEND".to_string(),
        ratio_num: None,
        ratio_den: None,
        old_face_value: None,
        new_face_value: None,
        cash_amount: Some(value),
        factor: None,
        price_factor: None,
        parse_status: "PARSED".to_string(),
        message: Some(message.to_string()),
    }
}

fn extract_headline_unit_distribution_amount(purpose: &str) -> Option<f64> {
    if !normalize_text(purpose).contains("PER UNIT") {
        return None;
    }
    let (distribution_start, distribution_marker_len) = first_unit_distribution_marker(purpose)?;
    let after_marker_start = distribution_start + distribution_marker_len;
    let after_marker = purpose.get(after_marker_start..)?;
    let comprising_start = ascii_token_positions(after_marker, "COMPRISING")
        .into_iter()
        .next();
    let per_unit_end = after_marker
        .to_ascii_uppercase()
        .find("PER UNIT")
        .map(|position| position + "PER UNIT".len());
    let headline_end = match (comprising_start, per_unit_end) {
        (Some(comprising), Some(per_unit)) => comprising.min(per_unit),
        (Some(comprising), None) => comprising,
        (None, Some(per_unit)) => per_unit,
        (None, None) => return None,
    };
    let headline = after_marker.get(..headline_end)?;
    if unit_distribution_component_marker_count(&normalize_text(headline)) > 0 {
        return None;
    }
    extract_first_currency_amount(headline)
}

fn first_unit_distribution_marker(value: &str) -> Option<(usize, usize)> {
    ["DISTRIBUTION", "DISTRITBUTION"]
        .into_iter()
        .flat_map(|marker| {
            ascii_token_positions(value, marker)
                .into_iter()
                .map(move |position| (position, marker.len()))
        })
        .min_by_key(|(position, _)| *position)
}

fn extract_unit_distribution_component_total(purpose: &str) -> Option<f64> {
    let mut amounts = Vec::new();
    for segment in split_unit_distribution_segments(purpose) {
        let normalized = normalize_text(segment);
        if normalized.is_empty() {
            continue;
        }
        if has_unit_distribution_component_label(&normalized) {
            amounts.push(extract_first_currency_amount(segment)?);
        } else if extract_first_currency_amount(segment).is_some()
            || normalized.contains("PER UNIT")
        {
            return None;
        }
    }
    if amounts.len() < 2 {
        return None;
    }
    positive_number(amounts.into_iter().sum::<f64>())
}

fn unit_distribution_component_marker_count(normalized: &str) -> usize {
    [
        has_dividend_marker(normalized),
        normalized_token_position(normalized, "INTEREST").is_some(),
        normalized.contains("RETURN ON CAPITAL") || normalized.contains("RETURN OF CAPITAL"),
        normalized.contains("REPAYMENT"),
        normalized.contains("PROCEEDS"),
        normalized.contains("OTHER INCOME"),
        normalized.contains("TREASURY INCOME"),
        normalized.contains("SPV DEBT") || normalized.contains("SPV LOAN"),
        normalized.contains("AMORTIZATION"),
        normalized.contains("TAX REFUND"),
    ]
    .into_iter()
    .filter(|detected| *detected)
    .count()
}

fn has_unit_distribution_component_label(normalized: &str) -> bool {
    unit_distribution_component_marker_count(normalized) > 0
}

fn needs_review_action(action_type: &str, message: &str) -> ParsedAction {
    ParsedAction {
        action_type: action_type.to_string(),
        ratio_num: None,
        ratio_den: None,
        old_face_value: None,
        new_face_value: None,
        cash_amount: None,
        factor: None,
        price_factor: None,
        parse_status: "NEEDS_REVIEW".to_string(),
        message: Some(message.to_string()),
    }
}

pub fn build_header_map(headers: &csv::StringRecord) -> HashMap<String, usize> {
    headers
        .iter()
        .enumerate()
        .map(|(index, header)| (normalize_header(header), index))
        .collect()
}

pub fn pick_csv_field(
    header_map: &HashMap<String, usize>,
    record: &csv::StringRecord,
    candidates: &[&str],
) -> Option<String> {
    candidates.iter().find_map(|candidate| {
        header_map
            .get(*candidate)
            .and_then(|index| record.get(*index))
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(|value| value.to_string())
    })
}

fn normalize_header(value: &str) -> String {
    value
        .chars()
        .filter(|ch| ch.is_ascii_alphanumeric())
        .flat_map(|ch| ch.to_lowercase())
        .collect()
}

pub fn parse_official_date(value: &str) -> Result<String, String> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return Err("Date is empty.".to_string());
    }
    let title_case_month = title_case_month_date(trimmed);
    for candidate in [trimmed.to_string(), title_case_month] {
        for format in [
            "%Y-%m-%d", "%Y%m%d", "%d/%m/%Y", "%d-%m-%Y", "%d-%b-%Y", "%d-%B-%Y", "%d %b %Y",
            "%d %B %Y",
        ] {
            if let Ok(date) = NaiveDate::parse_from_str(&candidate, format) {
                return Ok(date.format("%Y-%m-%d").to_string());
            }
        }
    }
    Err(format!("Invalid official date: {value}"))
}

fn title_case_month_date(value: &str) -> String {
    value
        .split('-')
        .map(|part| {
            if part.chars().any(|ch| ch.is_ascii_alphabetic()) {
                let lower = part.to_ascii_lowercase();
                let mut chars = lower.chars();
                match chars.next() {
                    Some(first) => format!("{}{}", first.to_ascii_uppercase(), chars.as_str()),
                    None => part.to_string(),
                }
            } else {
                part.to_string()
            }
        })
        .collect::<Vec<_>>()
        .join("-")
}

pub fn normalize_isin(value: Option<&str>) -> Option<String> {
    value
        .map(str::trim)
        .filter(|raw| !raw.is_empty())
        .map(|text| text.to_uppercase())
}

/// Older NSE purposes abbreviate terms, for example `Fv Splt Frm Rs 10 To Rs 2`
/// or `Fv Spl-Rs10tors2/Bon-1:2`. Only two exact shapes count: `FV` followed by
/// `SPL`/`SPLT`, and `BON` followed by an `a:b` ratio. `Spl` alone (special) and
/// `Bon 1 Dvr : 20` do not count.
pub fn legacy_purpose_tokens(value: &str) -> Vec<String> {
    let chars = value.chars().collect::<Vec<_>>();
    let mut tokens = Vec::new();
    let mut index = 0usize;
    while index < chars.len() {
        let ch = chars[index];
        if ch.is_whitespace() {
            index += 1;
        } else if ch.is_ascii_alphabetic() {
            let start = index;
            while index < chars.len() && chars[index].is_ascii_alphabetic() {
                index += 1;
            }
            tokens.push(chars[start..index].iter().collect());
        } else if ch.is_ascii_digit() {
            let start = index;
            while index < chars.len()
                && (chars[index].is_ascii_digit()
                    || (chars[index] == '.'
                        && chars
                            .get(index + 1)
                            .is_some_and(|next| next.is_ascii_digit())))
            {
                index += 1;
            }
            tokens.push(chars[start..index].iter().collect());
        } else {
            tokens.push(ch.to_string());
            index += 1;
        }
    }
    tokens
}

fn is_legacy_split_token(tokens: &[String], index: usize) -> bool {
    index > 0
        && matches!(tokens[index].to_ascii_uppercase().as_str(), "SPL" | "SPLT")
        && tokens[index - 1].eq_ignore_ascii_case("FV")
}

fn is_legacy_bonus_token(tokens: &[String], index: usize) -> bool {
    if !tokens[index].eq_ignore_ascii_case("BON") {
        return false;
    }
    let mut next = index + 1;
    while tokens.get(next).is_some_and(|token| token == "-") {
        next += 1;
    }
    let numeric = |token: Option<&String>| {
        token.is_some_and(|token| token.chars().all(|ch| ch.is_ascii_digit() || ch == '.'))
    };
    numeric(tokens.get(next))
        && tokens.get(next + 1).is_some_and(|token| token == ":")
        && numeric(tokens.get(next + 2))
}

/// Only attested glued words and spelling shapes; never mutate stored source text.
fn canonical_dividend_wording(value: &str) -> String {
    let mut corrected = value.to_string();
    for (start, matched) in value
        .to_ascii_uppercase()
        .match_indices("ANNUAL GENERAL ME0ETINGDIVIDEND")
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
    {
        let end = start + matched.len();
        if (start == 0 || !value[..start].ends_with(|c: char| c.is_alphanumeric()))
            && (end == value.len() || !value[end..].starts_with(|c: char| c.is_alphanumeric()))
        {
            corrected.replace_range(start..end, "Annual General Meetingdividend");
        }
    }
    let value = corrected.as_str();
    let mut output = String::new();
    let mut copied = 0;
    let mut previous: Option<(usize, usize)> = None;
    let mut words = value.char_indices().peekable();
    while let Some((start, ch)) = words.next() {
        if !ch.is_ascii_alphabetic() {
            continue;
        }
        let mut end = start + ch.len_utf8();
        while let Some(&(index, next)) = words.peek() {
            if !next.is_ascii_alphabetic() {
                break;
            }
            end = index + next.len_utf8();
            words.next();
        }
        let word = value[start..end].to_ascii_uppercase();
        let preceding = previous
            .filter(|(_, prev_end)| value[*prev_end..start].chars().all(char::is_whitespace));
        let after_interim = preceding.is_some_and(|(prev_start, prev_end)| {
            value[prev_start..prev_end].eq_ignore_ascii_case("INTERIM")
        });
        let replacement = match word.as_str() {
            "INTERIMDIVIDEND" => Some((start, "Interim Dividend")),
            "MEETINGDIVIDEND"
                if normalize_text(&value[..start])
                    .split_whitespace()
                    .rev()
                    .take(2)
                    .eq(["GENERAL", "ANNUAL"]) =>
            {
                Some((start, "Meeting Dividend"))
            }
            "LDIVIDEND"
                if preceding.is_some_and(|(a, b)| value[a..b].eq_ignore_ascii_case("SPECIA")) =>
            {
                Some((preceding.unwrap().0, "Special Dividend"))
            }
            "DIVDEND" | "DIVIDNED" | "DIVIDED" | "DIVIDEN" if after_interim => {
                Some((start, "Dividend"))
            }
            "DIVIDND" => Some((start, "Dividend")),
            _ => None,
        };
        if let Some((replace_start, text)) = replacement {
            output.push_str(&value[copied..replace_start]);
            output.push_str(text);
            copied = end;
        }
        previous = Some((start, end));
    }
    output.push_str(&value[copied..]);
    output
}

/// Expand the legacy abbreviations into ordinary wording for the canonical parser.
/// Text without a legacy shape is returned unchanged. `purpose_raw` is never rewritten.
pub fn canonical_purpose(value: &str) -> String {
    let meeting_wording = canonical_meeting_dividend(value);
    let dividend_wording = canonical_dividend_wording(&meeting_wording);
    let value = dividend_wording.as_str();
    let tokens = legacy_purpose_tokens(value);
    let triggered = (0..tokens.len()).any(|index| {
        is_legacy_split_token(&tokens, index) || is_legacy_bonus_token(&tokens, index)
    });
    if !triggered {
        return value.to_string();
    }
    (0..tokens.len())
        .map(|index| {
            if is_legacy_split_token(&tokens, index) {
                return "Split".to_string();
            }
            if is_legacy_bonus_token(&tokens, index) {
                return "Bonus".to_string();
            }
            match tokens[index].to_ascii_uppercase().as_str() {
                "FRM" => "From".to_string(),
                "TORS" => "to Rs".to_string(),
                "TORE" => "to Re".to_string(),
                _ => tokens[index].clone(),
            }
        })
        .collect::<Vec<_>>()
        .join(" ")
        // Keep the `/-` currency suffix ("Rs 10/- Per Share") together, so
        // `split_compound_action_segments` does not treat its `/` as a delimiter.
        .replace(" / -", "/-")
}

/// Interpret only a whole meeting prefix and an explicitly separated cash clause.
/// This is parser input only: the official `purpose_raw` remains untouched.
pub fn canonical_meeting_dividend(value: &str) -> String {
    for (index, separator) in value
        .char_indices()
        .filter(|(_, ch)| matches!(ch, '/' | '-'))
    {
        if !informational_closure::is_meeting_purpose(value[..index].trim()) {
            continue;
        }
        let suffix = value[index + separator.len_utf8()..].trim();
        let word_end = suffix
            .find(|c: char| !c.is_ascii_alphabetic())
            .unwrap_or(suffix.len());
        let word = suffix[..word_end].to_ascii_uppercase();
        if informational_closure::within_two_edits(&word, "DIVIDEND") {
            // Drop the meeting prefix from parser input so an ordinal can never
            // be mistaken for a missing dividend amount by the numeric fallback.
            return format!("Dividend{}", &suffix[word_end..]);
        }
        let normalized = normalize_text(suffix);
        let words = normalized.split_whitespace().collect::<Vec<_>>();
        if words.len() >= 4
            && matches!(words[0], "RE" | "RS")
            && words[words.len() - 2..] == ["PER", "SHARE"]
            && words[1..words.len() - 2]
                .iter()
                .all(|word| word.bytes().all(|c| c.is_ascii_digit()))
            && !suffix.contains('%')
            && extract_first_currency_amount(suffix).is_some()
            && extract_numbers(suffix).len() == 1
        {
            return format!("Dividend {suffix}");
        }
    }
    value.to_string()
}

/// Normalized-text form of `canonical_purpose` for family detection.
pub fn expand_legacy_abbreviations(normalized: &str) -> String {
    let dividend_wording = normalize_text(&canonical_dividend_wording(normalized));
    let normalized = dividend_wording.as_str();
    let tokens = normalized.split_whitespace().collect::<Vec<_>>();
    let numeric = |index: usize| {
        tokens
            .get(index)
            .is_some_and(|token| token.chars().all(|ch| ch.is_ascii_digit()))
    };
    tokens
        .iter()
        .enumerate()
        .map(|(index, token)| {
            if matches!(*token, "SPL" | "SPLT") && index > 0 && tokens[index - 1] == "FV" {
                "SPLIT"
            } else if *token == "BON" && numeric(index + 1) && numeric(index + 2) {
                "BONUS"
            } else {
                token
            }
        })
        .collect::<Vec<_>>()
        .join(" ")
}

pub fn normalize_text(value: &str) -> String {
    value
        .chars()
        .map(|ch| if ch.is_ascii_alphanumeric() { ch } else { ' ' })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_uppercase()
}

fn normalize_key_part(value: Option<&str>) -> String {
    value
        .map(normalize_text)
        .unwrap_or_default()
        .trim()
        .to_string()
}

pub fn build_dedupe_key(
    source: &str,
    exchange: &str,
    symbol: Option<&str>,
    isin: Option<&str>,
    action_type: &str,
    ex_date: Option<&str>,
    record_date: Option<&str>,
    purpose_raw: &str,
) -> String {
    [
        source.to_string(),
        exchange.to_string(),
        normalize_key_part(symbol),
        normalize_key_part(isin),
        action_type.to_string(),
        ex_date.unwrap_or("").to_string(),
        record_date.unwrap_or("").to_string(),
        normalize_text(purpose_raw),
    ]
    .join("|")
}

fn extract_ratio_pair(value: &str) -> Option<(f64, f64)> {
    let chars = value.chars().collect::<Vec<_>>();
    for (index, ch) in chars.iter().enumerate() {
        if *ch != ':' {
            continue;
        }
        let left = read_number_left(&chars, index)?;
        let right = read_number_right(&chars, index + 1)?;
        if left > 0.0 && right > 0.0 {
            return Some((left, right));
        }
    }
    None
}

pub(crate) fn read_number_left(chars: &[char], end: usize) -> Option<f64> {
    let mut index = end;
    while index > 0 && chars[index - 1].is_whitespace() {
        index -= 1;
    }
    let mut start = index;
    while start > 0 && (chars[start - 1].is_ascii_digit() || chars[start - 1] == '.') {
        start -= 1;
    }
    if start == index {
        return None;
    }
    chars[start..index].iter().collect::<String>().parse().ok()
}

pub(crate) fn read_number_right(chars: &[char], start: usize) -> Option<f64> {
    let mut index = start;
    while index < chars.len() && chars[index].is_whitespace() {
        index += 1;
    }
    let number_start = index;
    while index < chars.len() && (chars[index].is_ascii_digit() || chars[index] == '.') {
        index += 1;
    }
    if number_start == index {
        return None;
    }
    chars[number_start..index]
        .iter()
        .collect::<String>()
        .parse()
        .ok()
}

pub(crate) fn extract_numbers(value: &str) -> Vec<f64> {
    let mut numbers = Vec::new();
    let mut buffer = String::new();
    for ch in value.chars() {
        if ch.is_ascii_digit() {
            buffer.push(ch);
            continue;
        }
        if ch == '.' && !buffer.is_empty() && !buffer.contains('.') {
            buffer.push(ch);
            continue;
        }
        push_number(&mut numbers, &mut buffer);
    }
    push_number(&mut numbers, &mut buffer);
    numbers
}

fn split_dividend_segments(value: &str) -> Vec<&str> {
    let mut segments = Vec::new();
    let mut start = 0usize;
    for (index, ch) in value.char_indices() {
        let word_delimiter_len = ["AND", "PLUS"]
            .into_iter()
            .find(|token| ascii_token_at(value, index, token))
            .map(str::len);
        let character_delimiter = matches!(ch, '&' | ',' | ';' | '+')
            || (ch == '/' && !value[index + ch.len_utf8()..].starts_with('-'));
        if character_delimiter || word_delimiter_len.is_some() {
            let segment = value[start..index].trim();
            if !segment.is_empty() {
                segments.push(segment);
            }
            start = index + word_delimiter_len.unwrap_or(ch.len_utf8());
        }
    }
    let tail = value[start..].trim();
    if !tail.is_empty() {
        segments.push(tail);
    }
    segments
        .into_iter()
        .flat_map(split_repeated_dividend_markers)
        .collect()
}

fn split_repeated_dividend_markers(value: &str) -> Vec<&str> {
    let positions = ascii_token_positions(value, "DIVIDEND");
    if positions.len() <= 1 {
        return vec![value];
    }

    let mut segments = Vec::with_capacity(positions.len());
    let mut start = 0usize;
    for position in positions.into_iter().skip(1) {
        let segment = value[start..position].trim();
        if !segment.is_empty() {
            segments.push(segment);
        }
        start = position;
    }
    let tail = value[start..].trim();
    if !tail.is_empty() {
        segments.push(tail);
    }
    segments
}

fn ascii_token_positions(value: &str, token: &str) -> Vec<usize> {
    value
        .char_indices()
        .filter_map(|(index, _)| ascii_token_at(value, index, token).then_some(index))
        .collect()
}

fn ascii_token_at(value: &str, start: usize, token: &str) -> bool {
    let bytes = value.as_bytes();
    let token_bytes = token.as_bytes();
    if start + token_bytes.len() > bytes.len()
        || !bytes[start..start + token_bytes.len()].eq_ignore_ascii_case(token_bytes)
    {
        return false;
    }
    let left_boundary = start == 0 || !bytes[start - 1].is_ascii_alphanumeric();
    let end = start + token_bytes.len();
    let right_boundary = end == bytes.len() || !bytes[end].is_ascii_alphanumeric();
    left_boundary && right_boundary
}

fn split_unit_distribution_segments(value: &str) -> Vec<&str> {
    let mut segments = Vec::new();
    let mut start = 0usize;
    for (index, ch) in value.char_indices() {
        let delimiter = matches!(ch, '&' | ';' | '+')
            || (ch == '/' && !value[index + ch.len_utf8()..].starts_with('-'));
        if delimiter {
            let segment = value[start..index].trim();
            if !segment.is_empty() {
                segments.push(segment);
            }
            start = index + ch.len_utf8();
        }
    }
    let tail = value[start..].trim();
    if !tail.is_empty() {
        segments.push(tail);
    }
    segments
}

fn extract_dividend_segment_amount(value: &str) -> Option<f64> {
    // A percentage is not cash per share. Never reinterpret the lone number
    // as money without an independently established historical face-value basis.
    if value.contains('%') {
        return None;
    }
    extract_first_currency_amount(value).or_else(|| {
        let numbers = extract_numbers(value)
            .into_iter()
            .filter_map(positive_number)
            .collect::<Vec<_>>();
        if numbers.len() == 1 {
            numbers.first().copied()
        } else {
            None
        }
    })
}

fn extract_first_currency_amount(value: &str) -> Option<f64> {
    let chars = value.chars().collect::<Vec<_>>();
    let markers = [
        vec!['R', 'S', '.'],
        vec!['R', 'S'],
        vec!['R', 'E', '.'],
        vec!['R', 'E'],
        vec!['I', 'N', 'R'],
        vec!['₹'],
    ];

    for index in 0..chars.len() {
        for marker in &markers {
            if matches_marker_at(&chars, index, marker) {
                if let Some(value) = read_currency_amount_right(&chars, index + marker.len()) {
                    if let Some(positive) = positive_number(value) {
                        return Some(positive);
                    }
                }
            }
        }
    }
    None
}

fn matches_marker_at(chars: &[char], start: usize, marker: &[char]) -> bool {
    if start + marker.len() > chars.len() {
        return false;
    }
    if !marker
        .iter()
        .enumerate()
        .all(|(offset, expected)| chars[start + offset].eq_ignore_ascii_case(expected))
    {
        return false;
    }
    if start > 0 && chars[start - 1].is_ascii_alphanumeric() {
        return false;
    }
    true
}

fn read_currency_amount_right(chars: &[char], start: usize) -> Option<f64> {
    let mut index = start;
    while index < chars.len()
        && (chars[index].is_whitespace()
            || matches!(chars[index], '.' | '-' | '/' | ':' | '(' | ')' | '[' | ']'))
    {
        index += 1;
    }
    let number_start = index;
    while index < chars.len() && (chars[index].is_ascii_digit() || chars[index] == '.') {
        index += 1;
    }
    if number_start == index {
        return None;
    }
    chars[number_start..index]
        .iter()
        .collect::<String>()
        .parse()
        .ok()
}

fn extract_rights_issue_price(value: &str) -> Option<f64> {
    let uppercase = value.to_uppercase();
    for marker in [
        "ISSUE PRICE",
        "AT RS",
        "@ RS",
        "AT RE",
        "@ RE",
        "PRICE OF RS",
        "PRICE RS",
    ] {
        if let Some(index) = uppercase.find(marker) {
            let suffix = &value[index..];
            return extract_numbers(suffix)
                .into_iter()
                .find_map(positive_number);
        }
    }
    None
}

fn push_number(numbers: &mut Vec<f64>, buffer: &mut String) {
    if !buffer.is_empty() {
        if let Ok(value) = buffer.parse::<f64>() {
            if value.is_finite() {
                numbers.push(value);
            }
        }
        buffer.clear();
    }
}

pub fn positive_number(value: f64) -> Option<f64> {
    if value.is_finite() && value > 0.0 {
        Some(value)
    } else {
        None
    }
}
