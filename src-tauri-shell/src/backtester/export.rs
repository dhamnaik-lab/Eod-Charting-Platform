//! Streaming CSV and standalone offline HTML tearsheet exports (Backtester V2, Phase V2).
//!
//! - Validates output paths strictly so exports can NEVER overwrite files inside the active
//!   database folder or any `.eod` / `.sqlite` / `.db` / `.journal` file.
//! - Streams CSV rows via `BufWriter` (< 1 MB heap overhead even at 1,000,000 trades).
//! - Applies formula-injection neutralization ONLY on text fields (`=`, `+`, `-`, `@`, `\t`, `\r`);
//!   numeric columns remain clean raw decimals.
//! - HTML tearsheet is 100% self-contained offline (inline CSS + inline SVG, zero external URLs).

use super::contract::{
    codes, BacktestAnalyticsV1, BacktestCompleteEventV1, BacktestErrorV1, BacktestRequestV1,
    ExitReasonV1, ExportBacktestResultV1, RawPriceOfV1, TradeV1,
};
use super::job::{error, KeptRun};
use super::saved_runs::{get_saved_analytics_in_folder, open_verified_read_only, runs_file_path};
use rusqlite::{params, OptionalExtension};
use std::collections::BTreeMap;
use std::fmt::Write as FmtWrite;
use std::fs::{self, File};
use std::io::{BufWriter, Write};
use std::path::{Path, PathBuf};

const PROHIBITED_EXTENSIONS: &[&str] = &[
    "eod", "sqlite", "sqlite3", "db", "db-wal", "db-shm", "journal",
];
const MAX_HTML_TRADE_ROWS: usize = 500;
const CSV_HEADER: &str = "Exchange,Symbol,BuiltBars,SignalDate,EntryDate,EntryTimeUs,EntryPrice,EntryRawPrice,ExitSignalDate,ExitDate,ExitTimeUs,ExitPrice,ExitRawPrice,ExitRawPriceOf,Reason,BarsHeld,WaitedBars,MaePct,MfePct,ReturnPct,Profit,DividendCash,DividendDuringTrade,Note\r\n";

/// Refuses paths inside the active database folder or targeting prohibited database/price extensions.
pub fn validate_export_path(path: &Path, database_folder: &Path) -> Result<(), BacktestErrorV1> {
    if path.as_os_str().is_empty() {
        return Err(error(codes::REFUSED, "Choose an export file path."));
    }
    let file_name = path
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    for ext in PROHIBITED_EXTENSIONS {
        if file_name.ends_with(&format!(".{ext}")) {
            return Err(error(
                codes::REFUSED,
                format!("Exports cannot overwrite .{ext} database or price files."),
            ));
        }
    }
    let db_canon = database_folder.canonicalize().map_err(|err| {
        error(
            codes::DATABASE_UNAVAILABLE,
            format!("The active database folder cannot be checked: {err}"),
        )
    })?;
    let resolved = resolve_with_existing_ancestor(path)?;
    if resolved.starts_with(&db_canon) {
        return Err(error(
            codes::REFUSED,
            "Choose a folder outside the active database folder for exports.",
        ));
    }
    Ok(())
}

fn resolve_with_existing_ancestor(path: &Path) -> Result<PathBuf, BacktestErrorV1> {
    let absolute = if path.is_absolute() {
        path.to_path_buf()
    } else {
        std::env::current_dir()
            .map_err(|err| error(codes::FAILED, format!("Cannot resolve export path: {err}")))?
            .join(path)
    };
    let mut suffix = Vec::new();
    let mut cursor = absolute.as_path();
    while !cursor.exists() {
        let Some(name) = cursor.file_name() else {
            break;
        };
        suffix.push(name.to_os_string());
        let Some(parent) = cursor.parent() else {
            break;
        };
        cursor = parent;
    }
    let mut base = if cursor.exists() {
        cursor
            .canonicalize()
            .map_err(|err| error(codes::FAILED, format!("Cannot resolve export path: {err}")))?
    } else {
        absolute
    };
    for part in suffix.into_iter().rev() {
        base.push(part);
    }
    Ok(base)
}

/// Neutralizes spreadsheet formula injection on text fields only.
pub fn sanitize_csv_text(text: &str) -> String {
    let dangerous = text.starts_with(['=', '+', '-', '@', '\t', '\r']);
    if dangerous {
        format!("'{text}")
    } else {
        text.to_string()
    }
}

/// RFC-4180 field escaping (applied after `sanitize_csv_text` for text columns).
pub fn csv_field(value: &str) -> String {
    if value.contains([',', '"', '\n', '\r']) {
        let escaped = value.replace('"', "\"\"");
        format!("\"{escaped}\"")
    } else {
        value.to_string()
    }
}

fn csv_text_cell(text: &str) -> String {
    csv_field(&sanitize_csv_text(text))
}

fn exit_reason_label(reason: ExitReasonV1) -> &'static str {
    match reason {
        ExitReasonV1::Signal => "signal",
        ExitReasonV1::Time => "time",
        ExitReasonV1::Stop => "stop",
        ExitReasonV1::StopGap => "stop-gap",
        ExitReasonV1::Target => "target",
        ExitReasonV1::TargetGap => "target-gap",
        ExitReasonV1::TrailingStop => "trailing-stop",
        ExitReasonV1::TrailingStopGap => "trailing-stop-gap",
        ExitReasonV1::BreakevenStop => "breakeven-stop",
        ExitReasonV1::BreakevenStopGap => "breakeven-stop-gap",
        ExitReasonV1::AtrStop => "atr-stop",
        ExitReasonV1::AtrStopGap => "atr-stop-gap",
        ExitReasonV1::AtrTarget => "atr-target",
        ExitReasonV1::AtrTargetGap => "atr-target-gap",
        ExitReasonV1::OpenAtEnd => "open-at-end",
        ExitReasonV1::StoppedTrading => "stopped-trading",
        ExitReasonV1::DayEnd => "day-end",
    }
}

fn raw_price_of_label(kind: RawPriceOfV1) -> &'static str {
    match kind {
        RawPriceOfV1::Open => "open",
        RawPriceOfV1::Close => "close",
    }
}

fn opt_f64(value: Option<f64>) -> String {
    value
        .filter(|v| v.is_finite())
        .map(|v| format!("{v:.6}"))
        .unwrap_or_default()
}

fn opt_u32(value: Option<u32>) -> String {
    value.map(|v| v.to_string()).unwrap_or_default()
}

fn opt_i64(value: Option<i64>) -> String {
    value.map(|v| v.to_string()).unwrap_or_default()
}

fn trade_note(trade: &TradeV1) -> String {
    let mut parts = Vec::new();
    if let Some(cash) = trade.dividend_cash {
        parts.push(format!("Dividend cash included: {cash:.4}/share."));
    } else if trade.dividend_during_trade {
        parts.push("Dividend paid during trade (not in return).".to_string());
    }
    if trade.waited_bars > 0 {
        parts.push(format!("Exit waited {} bars.", trade.waited_bars));
    }
    parts.join(" ")
}

fn write_csv_row(
    writer: &mut BufWriter<File>,
    exchange: &str,
    symbol: &str,
    built_bars: bool,
    trade: &TradeV1,
) -> Result<(), BacktestErrorV1> {
    let line = format!(
        "{},{},{},{},{},{},{},{},{},{},{},{},{},{},{},{},{},{},{},{},{},{},{},{}\r\n",
        csv_text_cell(exchange),
        csv_text_cell(symbol),
        built_bars,
        trade.signal_date,
        trade.entry_date,
        opt_i64(trade.entry_time_us),
        format!("{:.6}", trade.entry_price),
        opt_f64(trade.entry_raw_price),
        opt_u32(trade.exit_signal_date),
        trade.exit_date,
        opt_i64(trade.exit_time_us),
        format!("{:.6}", trade.exit_price),
        opt_f64(trade.exit_raw_price),
        csv_text_cell(raw_price_of_label(trade.exit_raw_price_of)),
        csv_text_cell(exit_reason_label(trade.reason)),
        trade.bars_held,
        trade.waited_bars,
        opt_f64(trade.mae_pct),
        opt_f64(trade.mfe_pct),
        opt_f64(trade.return_pct),
        opt_f64(trade.profit),
        opt_f64(trade.dividend_cash),
        trade.dividend_during_trade,
        csv_text_cell(&trade_note(trade)),
    );
    writer
        .write_all(line.as_bytes())
        .map_err(|err| error(codes::FAILED, format!("Cannot write CSV export: {err}")))
}

fn create_export_writer(output_path: &Path) -> Result<BufWriter<File>, BacktestErrorV1> {
    if let Some(parent) = output_path.parent() {
        if !parent.as_os_str().is_empty() && !parent.exists() {
            fs::create_dir_all(parent).map_err(|err| {
                error(codes::FAILED, format!("Cannot create export folder: {err}"))
            })?;
        }
    }
    let file = File::create(output_path)
        .map_err(|err| error(codes::FAILED, format!("Cannot create export file: {err}")))?;
    Ok(BufWriter::with_capacity(64 * 1024, file))
}

/// Streams all kept trades from a live `KeptRun` into a UTF-8 RFC-4180 CSV file.
pub fn write_trades_csv_from_kept(
    kept: &KeptRun,
    database_folder: &Path,
    output_path: &Path,
) -> Result<ExportBacktestResultV1, BacktestErrorV1> {
    validate_export_path(output_path, database_folder)?;
    let mut writer = create_export_writer(output_path)?;
    writer
        .write_all(CSV_HEADER.as_bytes())
        .map_err(|err| error(codes::FAILED, format!("Cannot write CSV header: {err}")))?;
    let mut rows = 0_usize;
    for sym in &kept.symbols {
        for trade in &sym.trades {
            write_csv_row(
                &mut writer,
                &sym.target.exchange,
                &sym.target.symbol,
                sym.built_bars,
                trade,
            )?;
            rows += 1;
        }
    }
    writer
        .flush()
        .map_err(|err| error(codes::FAILED, format!("Cannot flush CSV export: {err}")))?;
    Ok(ExportBacktestResultV1 {
        cancelled: false,
        file_path: Some(output_path.to_string_lossy().to_string()),
        exported_rows: rows,
        trades_cut: kept.trades_cut,
    })
}

/// Streams all saved trades from `backtest_runs.sqlite` read-only into a UTF-8 RFC-4180 CSV file.
pub fn write_trades_csv_from_saved(
    database_folder: &Path,
    saved_run_id: &str,
    output_path: &Path,
) -> Result<ExportBacktestResultV1, BacktestErrorV1> {
    validate_export_path(output_path, database_folder)?;
    let db_path = runs_file_path(database_folder)?;
    if !db_path.exists() {
        return Err(error(
            codes::SAVED_RUN_NOT_FOUND,
            "This saved run does not exist.",
        ));
    }
    let conn = open_verified_read_only(&db_path)?;
    let cut: Option<i64> = conn
        .query_row(
            "SELECT saved_trades_cut FROM runs WHERE id = ?1",
            params![saved_run_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(|err| error(codes::SAVED_RUNS_DAMAGED, err.to_string()))?;
    let Some(saved_trades_cut) = cut else {
        return Err(error(
            codes::SAVED_RUN_NOT_FOUND,
            "This saved run does not exist.",
        ));
    };
    let mut writer = create_export_writer(output_path)?;
    writer
        .write_all(CSV_HEADER.as_bytes())
        .map_err(|err| error(codes::FAILED, format!("Cannot write CSV header: {err}")))?;
    let mut stmt = conn
        .prepare(
            "SELECT exchange, symbol, built_bars, trade_json
             FROM run_trades
             WHERE run_id = ?1
             ORDER BY place ASC",
        )
        .map_err(|err| error(codes::SAVED_RUNS_DAMAGED, err.to_string()))?;
    let mut query_rows = stmt
        .query(params![saved_run_id])
        .map_err(|err| error(codes::SAVED_RUNS_DAMAGED, err.to_string()))?;
    let mut rows = 0_usize;
    while let Some(row) = query_rows
        .next()
        .map_err(|err| error(codes::SAVED_RUNS_DAMAGED, err.to_string()))?
    {
        let exchange: String = row
            .get(0)
            .map_err(|err| error(codes::SAVED_RUNS_DAMAGED, err.to_string()))?;
        let symbol: String = row
            .get(1)
            .map_err(|err| error(codes::SAVED_RUNS_DAMAGED, err.to_string()))?;
        let built_bars: i64 = row
            .get(2)
            .map_err(|err| error(codes::SAVED_RUNS_DAMAGED, err.to_string()))?;
        let trade_json: String = row
            .get(3)
            .map_err(|err| error(codes::SAVED_RUNS_DAMAGED, err.to_string()))?;
        let trade: TradeV1 = serde_json::from_str(&trade_json)
            .map_err(|err| error(codes::SAVED_RUNS_DAMAGED, err.to_string()))?;
        write_csv_row(&mut writer, &exchange, &symbol, built_bars != 0, &trade)?;
        rows += 1;
    }
    writer
        .flush()
        .map_err(|err| error(codes::FAILED, format!("Cannot flush CSV export: {err}")))?;
    Ok(ExportBacktestResultV1 {
        cancelled: false,
        file_path: Some(output_path.to_string_lossy().to_string()),
        exported_rows: rows,
        trades_cut: saved_trades_cut != 0,
    })
}

/// Escapes text safely for HTML body and attribute contexts.
pub fn escape_html(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for ch in text.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            _ => out.push(ch),
        }
    }
    out
}

fn format_date_u32(date: u32) -> String {
    let y = date / 10_000;
    let m = (date / 100) % 100;
    let d = date % 100;
    format!("{y:04}-{m:02}-{d:02}")
}

fn format_money(value: f64) -> String {
    if value < 0.0 {
        format!("-&#8377;{:.2}", value.abs())
    } else {
        format!("&#8377;{value:.2}")
    }
}

fn format_opt_pct(value: Option<f64>) -> String {
    value
        .map(|v| format!("{v:.2}%"))
        .unwrap_or_else(|| "&ndash;".to_string())
}

fn format_opt_num(value: Option<f64>) -> String {
    value
        .map(|v| format!("{v:.2}"))
        .unwrap_or_else(|| "&ndash;".to_string())
}

fn render_equity_svg(analytics: &BacktestAnalyticsV1) -> String {
    if analytics.equity_curve.is_empty() {
        return "<p class=\"muted\">No closed trades to chart.</p>".to_string();
    }
    let width = 760.0_f64;
    let eq_h = 180.0_f64;
    let dd_h = 90.0_f64;
    let pad_l = 76.0_f64;
    let pad_r = 16.0_f64;
    let pad_t = 14.0_f64;
    let pad_b = 22.0_f64;
    let plot_w = width - pad_l - pad_r;
    let eq = &analytics.equity_curve;
    let dd = &analytics.drawdown_curve;

    let mut eq_min = 0.0_f64;
    let mut eq_max = 0.0_f64;
    for pt in eq {
        eq_min = eq_min.min(pt.value);
        eq_max = eq_max.max(pt.value);
    }
    if (eq_max - eq_min).abs() < 1e-9 {
        eq_min -= 100.0;
        eq_max += 100.0;
    }
    let mut dd_min = 0.0_f64;
    for pt in dd {
        dd_min = dd_min.min(pt.value);
    }
    if dd_min == 0.0 {
        dd_min = -100.0;
    }
    let x_of = |i: usize| {
        if eq.len() == 1 {
            pad_l + plot_w / 2.0
        } else {
            pad_l + (i as f64 / (eq.len() - 1) as f64) * plot_w
        }
    };
    let eq_y = |v: f64| pad_t + ((eq_max - v) / (eq_max - eq_min)) * (eq_h - pad_t - pad_b);
    let dd_y = |v: f64| pad_t + ((0.0 - v) / (0.0 - dd_min)) * (dd_h - pad_t - pad_b);
    let mut eq_path = String::new();
    for (i, pt) in eq.iter().enumerate() {
        let cmd = if i == 0 { 'M' } else { 'L' };
        let _ = write!(eq_path, "{cmd}{:.1},{:.1} ", x_of(i), eq_y(pt.value));
    }
    let dd_base = dd_y(0.0);
    let mut dd_path = String::new();
    for (i, pt) in dd.iter().enumerate() {
        let cmd = if i == 0 { 'M' } else { 'L' };
        let _ = write!(dd_path, "{cmd}{:.1},{:.1} ", x_of(i), dd_y(pt.value));
    }
    let dd_area = format!(
        "{dd_path}L{:.1},{:.1} L{:.1},{:.1} Z",
        x_of(dd.len() - 1),
        dd_base,
        x_of(0),
        dd_base
    );
    let zero_y = eq_y(0.0);
    format!(
        "<svg viewBox=\"0 0 {width} {}\" class=\"chart\" role=\"img\" aria-label=\"Running profit and drawdown\">\
         <line x1=\"{pad_l}\" x2=\"{}\" y1=\"{zero_y:.1}\" y2=\"{zero_y:.1}\" stroke=\"#475569\" stroke-dasharray=\"3 3\"/>\
         <text x=\"{}\" y=\"{:.1}\" text-anchor=\"end\" font-size=\"10\" fill=\"#94a3b8\">{:.0}</text>\
         <text x=\"{}\" y=\"{:.1}\" text-anchor=\"end\" font-size=\"10\" fill=\"#94a3b8\">{:.0}</text>\
         <path d=\"{eq_path}\" fill=\"none\" stroke=\"#60a5fa\" stroke-width=\"1.8\"/>\
         <text x=\"{pad_l}\" y=\"{:.1}\" font-size=\"10\" fill=\"#94a3b8\">{}</text>\
         <text x=\"{}\" y=\"{:.1}\" text-anchor=\"end\" font-size=\"10\" fill=\"#94a3b8\">{}</text>\
         <g transform=\"translate(0,{eq_h})\">\
         <line x1=\"{pad_l}\" x2=\"{}\" y1=\"{dd_base:.1}\" y2=\"{dd_base:.1}\" stroke=\"#475569\"/>\
         <path d=\"{dd_area}\" fill=\"#ef4444\" opacity=\"0.24\"/>\
         <path d=\"{dd_path}\" fill=\"none\" stroke=\"#f87171\" stroke-width=\"1.2\"/>\
         <text x=\"{}\" y=\"{:.1}\" text-anchor=\"end\" font-size=\"10\" fill=\"#94a3b8\">{:.0}</text>\
         <text x=\"{pad_l}\" y=\"{:.1}\" font-size=\"10\" fill=\"#94a3b8\">Drawdown from peak</text>\
         </g></svg>",
        eq_h + dd_h,
        width - pad_r,
        pad_l - 6.0,
        eq_y(eq_max) + 4.0,
        eq_max,
        pad_l - 6.0,
        eq_y(eq_min) + 4.0,
        eq_min,
        eq_h - 4.0,
        format_date_u32(eq[0].date),
        width - pad_r,
        eq_h - 4.0,
        format_date_u32(eq[eq.len() - 1].date),
        width - pad_r,
        pad_l - 6.0,
        dd_y(dd_min) + 4.0,
        dd_min,
        dd_h - 4.0,
    )
}

fn render_monthly_table(analytics: &BacktestAnalyticsV1) -> String {
    if analytics.monthly_returns.is_empty() {
        return String::new();
    }
    let mut by_year: BTreeMap<u32, BTreeMap<u32, (u64, f64)>> = BTreeMap::new();
    let mut max_abs = 0.0_f64;
    for row in &analytics.monthly_returns {
        max_abs = max_abs.max(row.total_profit.abs());
        by_year
            .entry(row.year)
            .or_default()
            .insert(row.month, (row.trade_count, row.total_profit));
    }
    let denom = if max_abs > 0.0 { max_abs } else { 1.0 };
    let mut html = String::from(
        "<h2>Monthly P&amp;L Heatmap</h2><table><thead><tr><th>Year</th><th>Jan</th><th>Feb</th><th>Mar</th><th>Apr</th><th>May</th><th>Jun</th><th>Jul</th><th>Aug</th><th>Sep</th><th>Oct</th><th>Nov</th><th>Dec</th><th>Total</th></tr></thead><tbody>",
    );
    let cell_style = |val: f64| {
        if val == 0.0 {
            String::new()
        } else {
            let alpha = 0.14 + 0.42 * (val.abs() / denom).min(1.0);
            if val > 0.0 {
                format!(" style=\"background:rgba(34,197,94,{alpha:.2})\"")
            } else {
                format!(" style=\"background:rgba(239,68,68,{alpha:.2})\"")
            }
        }
    };
    for (year, months) in by_year {
        let mut total = 0.0_f64;
        let _ = write!(html, "<tr><td><strong>{year}</strong></td>");
        for m in 1_u32..=12 {
            if let Some((_, profit)) = months.get(&m) {
                total += *profit;
                let _ = write!(html, "<td{}>{profit:.0}</td>", cell_style(*profit));
            } else {
                html.push_str("<td class=\"muted\">&ndash;</td>");
            }
        }
        let _ = write!(
            html,
            "<td{}><strong>{total:.0}</strong></td></tr>",
            cell_style(total)
        );
    }
    html.push_str("</tbody></table>");
    html
}

#[allow(clippy::too_many_arguments)]
fn build_tearsheet_html(
    strategy_name: &str,
    scope_text: &str,
    request: &BacktestRequestV1,
    complete: &BacktestCompleteEventV1,
    analytics: &BacktestAnalyticsV1,
    sample_trades: &[(String, String, TradeV1)],
    output_path: &Path,
) -> Result<ExportBacktestResultV1, BacktestErrorV1> {
    let mut html = String::with_capacity(16 * 1024);
    let date_from = request
        .from_date
        .map(format_date_u32)
        .unwrap_or_else(|| "first bar".to_string());
    let date_to = request
        .to_date
        .map(format_date_u32)
        .unwrap_or_else(|| "last bar".to_string());
    let _ = write!(
        html,
        "<!DOCTYPE html><html lang=\"en\"><head><meta charset=\"utf-8\"><title>{} — Backtester Tearsheet</title>\
         <style>\
         body{{font-family:system-ui,-apple-system,sans-serif;background:#0f172a;color:#e2e8f0;margin:24px;line-height:1.45}}\
         h1,h2{{margin:16px 0 8px}} h1{{font-size:20px}} h2{{font-size:15px;border-bottom:1px solid #334155;padding-bottom:4px}}\
         .muted{{color:#94a3b8;font-size:12px}} .warn{{background:#1e293b;border:1px solid #64748b;padding:8px 10px;border-radius:4px;margin:8px 0;font-size:12px}}\
         .grid{{display:grid;grid-template-columns:repeat(auto-fill,minmax(175px,1fr));gap:8px;margin:10px 0}}\
         .card{{background:#1e293b;border:1px solid #334155;border-radius:4px;padding:8px}}\
         .card .k{{font-size:11px;color:#94a3b8}} .card .v{{font-size:14px;font-weight:700;margin-top:2px}}\
         table{{width:100%;border-collapse:collapse;font-size:12px;margin:8px 0;font-variant-numeric:tabular-nums}}\
         th,td{{padding:5px 7px;border-bottom:1px solid #334155;text-align:right;white-space:nowrap}}\
         th{{color:#94a3b8;background:#1e293b}} td:first-child,th:first-child{{text-align:left}}\
         svg.chart{{width:100%;max-width:900px;height:auto;background:#1e293b;border:1px solid #334155;border-radius:4px;margin:8px 0}}\
         </style></head><body>\
         <h1>{}</h1>\
         <p class=\"muted\">Scope: {} &middot; Dates: {} to {} &middot; {}</p>\
         <p class=\"muted\">{}</p>\
         <p class=\"muted\">Sum of fixed-amount closed trades (not compounded portfolio equity).</p>",
        escape_html(strategy_name),
        escape_html(strategy_name),
        escape_html(scope_text),
        escape_html(&date_from),
        escape_html(&date_to),
        escape_html(complete.time_frame.as_deref().unwrap_or("D")),
        escape_html(&complete.price_label),
    );
    if complete.cancelled {
        html.push_str(
            "<div class=\"warn\">Cancelled run: figures reflect completed symbols only.</div>",
        );
    }
    if complete.trades_cut {
        let _ = write!(
            html,
            "<div class=\"warn\">Kept trades truncated at {} of {}. Summary figures count every trade.</div>",
            complete.kept_trades, complete.trade_count
        );
    }
    for note in &complete.notes {
        let _ = write!(html, "<div class=\"warn\">{}</div>", escape_html(note));
    }
    let fig = &complete.figures;
    let card = |buf: &mut String, k: &str, v: String| {
        let _ = write!(
            buf,
            "<div class=\"card\"><div class=\"k\">{}</div><div class=\"v\">{v}</div></div>",
            escape_html(k)
        );
    };
    html.push_str("<h2>Summary Figures</h2><div class=\"grid\">");
    card(&mut html, "Closed trades", fig.closed_trades.to_string());
    card(
        &mut html,
        "Wins / Losses",
        format!("{} / {}", fig.wins, fig.losses),
    );
    card(&mut html, "Total profit", format_money(fig.total_profit));
    if let Some(gross) = complete.total_gross_profit {
        card(&mut html, "Gross profit", format_money(gross));
    }
    if let Some(charges) = complete.total_charges_paid {
        card(&mut html, "Charges & brokerage", format_money(charges));
    }
    if let Some(slip) = complete.total_slippage_cost {
        card(&mut html, "Slippage drag", format_money(slip));
    }
    card(
        &mut html,
        "Avg bars held",
        format_opt_num(fig.average_bars_held),
    );
    card(
        &mut html,
        "Bars in position",
        format_opt_pct(fig.bars_in_position_pct),
    );
    if let Some(rates) = &fig.rates {
        card(
            &mut html,
            "Win rate (95% range)",
            format!(
                "{:.2}% ({:.2}%&ndash;{:.2}%)",
                rates.win_rate_pct, rates.win_rate_low_pct, rates.win_rate_high_pct
            ),
        );
        card(
            &mut html,
            "Expectancy",
            format!("{:.2}%", rates.expectancy_pct),
        );
        card(&mut html, "Max drawdown", format_money(rates.largest_fall));
        card(
            &mut html,
            "Profit factor",
            format_opt_num(rates.profit_factor),
        );
        card(
            &mut html,
            "Payoff ratio",
            format_opt_num(rates.payoff_ratio),
        );
        card(
            &mut html,
            "Median return",
            format_opt_pct(rates.median_return_pct),
        );
        card(
            &mut html,
            "Max win / loss streak",
            format!(
                "{} / {}",
                rates.max_win_streak.unwrap_or(0),
                rates.max_loss_streak.unwrap_or(0)
            ),
        );
        card(&mut html, "SQN", format_opt_num(rates.sqn));
        card(
            &mut html,
            "Avg MAE / MFE (before costs)",
            format!(
                "{} / {}",
                format_opt_pct(rates.average_mae_pct),
                format_opt_pct(rates.average_mfe_pct)
            ),
        );
    } else {
        card(
            &mut html,
            "Rates",
            escape_html(fig.note.as_deref().unwrap_or("too few to judge")),
        );
    }
    html.push_str("</div><h2>Running Profit &amp; Drawdown</h2>");
    html.push_str(&render_equity_svg(analytics));
    html.push_str(&render_monthly_table(analytics));
    if !fig.exit_breakdown.is_empty() {
        html.push_str("<h2>Exit-Reason Breakdown</h2><table><thead><tr><th>Reason</th><th>Trades</th><th>Wins</th><th>Avg Return</th><th>Total Profit</th></tr></thead><tbody>");
        for entry in &fig.exit_breakdown {
            let _ = write!(
                html,
                "<tr><td>{}</td><td>{}</td><td>{}</td><td>{:.2}%</td><td>{}</td></tr>",
                escape_html(exit_reason_label(entry.reason)),
                entry.count,
                entry.win_count,
                entry.average_return_pct,
                format_money(entry.total_profit),
            );
        }
        html.push_str("</tbody></table>");
    }
    let _ = write!(
        html,
        "<h2>Trades (first {} of {} kept)</h2>",
        sample_trades.len(),
        complete.kept_trades
    );
    if sample_trades.is_empty() {
        html.push_str("<p class=\"muted\">No trades.</p>");
    } else {
        html.push_str("<table><thead><tr><th>Symbol</th><th>Entry</th><th>Exit</th><th>Reason</th><th>Bars</th><th>MAE %</th><th>MFE %</th><th>Return</th><th>Profit</th></tr></thead><tbody>");
        for (exchange, symbol, trade) in sample_trades {
            let _ = write!(
                html,
                "<tr><td>{}:{}</td><td>{}</td><td>{}</td><td>{}</td><td>{}</td><td>{}</td><td>{}</td><td>{}</td><td>{}</td></tr>",
                escape_html(exchange),
                escape_html(symbol),
                format_date_u32(trade.entry_date),
                format_date_u32(trade.exit_date),
                escape_html(exit_reason_label(trade.reason)),
                trade.bars_held,
                format_opt_pct(trade.mae_pct),
                format_opt_pct(trade.mfe_pct),
                format_opt_pct(trade.return_pct),
                trade.profit.map(format_money).unwrap_or_else(|| "&ndash;".to_string()),
            );
        }
        html.push_str("</tbody></table>");
    }
    html.push_str("</body></html>");

    let mut writer = create_export_writer(output_path)?;
    writer
        .write_all(html.as_bytes())
        .map_err(|err| error(codes::FAILED, format!("Cannot write HTML tearsheet: {err}")))?;
    writer
        .flush()
        .map_err(|err| error(codes::FAILED, format!("Cannot flush HTML tearsheet: {err}")))?;
    Ok(ExportBacktestResultV1 {
        cancelled: false,
        file_path: Some(output_path.to_string_lossy().to_string()),
        exported_rows: sample_trades.len(),
        trades_cut: complete.trades_cut,
    })
}

/// Writes a self-contained offline HTML tearsheet from a live `KeptRun`.
pub fn write_tearsheet_html_from_kept(
    kept: &KeptRun,
    database_folder: &Path,
    strategy_name: &str,
    scope_text: &str,
    output_path: &Path,
) -> Result<ExportBacktestResultV1, BacktestErrorV1> {
    validate_export_path(output_path, database_folder)?;
    let analytics = kept.analytics();
    let sample_trades: Vec<(String, String, TradeV1)> = kept
        .symbols
        .iter()
        .flat_map(|sym| {
            sym.trades.iter().map(move |trade| {
                (
                    sym.target.exchange.clone(),
                    sym.target.symbol.clone(),
                    *trade,
                )
            })
        })
        .take(MAX_HTML_TRADE_ROWS)
        .collect();
    build_tearsheet_html(
        strategy_name,
        scope_text,
        &kept.request,
        &kept.complete,
        &analytics,
        &sample_trades,
        output_path,
    )
}

/// Writes a self-contained offline HTML tearsheet from a saved run (read-only).
pub fn write_tearsheet_html_from_saved(
    database_folder: &Path,
    saved_run_id: &str,
    strategy_name_override: &str,
    scope_text_override: &str,
    output_path: &Path,
) -> Result<ExportBacktestResultV1, BacktestErrorV1> {
    validate_export_path(output_path, database_folder)?;
    let db_path = runs_file_path(database_folder)?;
    if !db_path.exists() {
        return Err(error(
            codes::SAVED_RUN_NOT_FOUND,
            "This saved run does not exist.",
        ));
    }
    let conn = open_verified_read_only(&db_path)?;
    let row: Option<(String, String, String, String, i64, i64)> = conn
        .query_row(
            "SELECT name, scope_text, request_json, complete_json, saved_trades_count, saved_trades_cut
             FROM runs WHERE id = ?1",
            params![saved_run_id],
            |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                    row.get(5)?,
                ))
            },
        )
        .optional()
        .map_err(|err| error(codes::SAVED_RUNS_DAMAGED, err.to_string()))?;
    let Some((name, scope_text, request_json, complete_json, saved_count, saved_cut)) = row else {
        return Err(error(
            codes::SAVED_RUN_NOT_FOUND,
            "This saved run does not exist.",
        ));
    };
    let request: BacktestRequestV1 = serde_json::from_str(&request_json)
        .map_err(|err| error(codes::SAVED_RUNS_DAMAGED, err.to_string()))?;
    let mut complete: BacktestCompleteEventV1 = serde_json::from_str(&complete_json)
        .map_err(|err| error(codes::SAVED_RUNS_DAMAGED, err.to_string()))?;
    complete.kept_trades = saved_count as usize;
    complete.trades_cut = saved_cut != 0;
    let analytics = get_saved_analytics_in_folder(database_folder, saved_run_id)?;
    let mut stmt = conn
        .prepare(
            "SELECT exchange, symbol, trade_json
             FROM run_trades
             WHERE run_id = ?1
             ORDER BY place ASC
             LIMIT ?2",
        )
        .map_err(|err| error(codes::SAVED_RUNS_DAMAGED, err.to_string()))?;
    let rows = stmt
        .query_map(params![saved_run_id, MAX_HTML_TRADE_ROWS as i64], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
            ))
        })
        .map_err(|err| error(codes::SAVED_RUNS_DAMAGED, err.to_string()))?;
    let mut sample_trades = Vec::new();
    for row in rows {
        let (exchange, symbol, trade_json) =
            row.map_err(|err| error(codes::SAVED_RUNS_DAMAGED, err.to_string()))?;
        let trade: TradeV1 = serde_json::from_str(&trade_json)
            .map_err(|err| error(codes::SAVED_RUNS_DAMAGED, err.to_string()))?;
        sample_trades.push((exchange, symbol, trade));
    }
    let title = if strategy_name_override.trim().is_empty() {
        name.as_str()
    } else {
        strategy_name_override
    };
    let scope = if scope_text_override.trim().is_empty() {
        scope_text.as_str()
    } else {
        scope_text_override
    };
    build_tearsheet_html(
        title,
        scope,
        &request,
        &complete,
        &analytics,
        &sample_trades,
        output_path,
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::backtester::contract::{
        BacktestRequestV1, FiguresV1, SignalSourceV1, SymbolCountsV1, TargetV1, TradeRulesV1,
    };
    use crate::backtester::job::KeptSymbol;
    use serde_json::json;

    fn sample_kept(db_id: &str) -> KeptRun {
        let request = BacktestRequestV1 {
            version: 1,
            run_id: "r1".to_string(),
            targets: vec![TargetV1 {
                exchange: "NSE".to_string(),
                symbol: "=CMD|test".to_string(),
            }],
            universe: None,
            from_date: Some(20260101),
            to_date: Some(20260131),
            entry: SignalSourceV1::Expression {
                expression: json!({}),
            },
            exit: None,
            short_entry: None,
            short_exit: None,
            rules: TradeRulesV1 {
                stop_loss_pct: None,
                target_pct: None,
                max_holding_bars: None,
                cost_pct_per_side: 0.1,
                trade_amount: 100_000.0,
                include_dividends: None,
                trailing_stop_pct: None,
                atr_period: None,
                atr_stop_mult: None,
                atr_target_mult: None,
                atr_trailing_mult: None,
                breakeven_trigger_pct: None,
                breakeven_offset_pct: None,
                cost_model: None,
                slippage_pct_per_side: None,
                side: Default::default(),
                allow_daily_cash_short: None,
            },
            filters: None,
            time_frame: None,
            square_off_minute: None,
            secondary_symbol: None,
        };
        let trade_loss = TradeV1 {
            signal_date: 20260102,
            entry_date: 20260103,
            entry_price: 100.0,
            entry_raw_price: Some(100.0),
            exit_signal_date: Some(20260104),
            exit_date: 20260105,
            exit_price: 98.5,
            exit_raw_price: Some(98.5),
            exit_raw_price_of: RawPriceOfV1::Open,
            reason: ExitReasonV1::Stop,
            side: Default::default(),
            bars_held: 2,
            waited_bars: 0,
            return_pct: Some(-1.5),
            profit: Some(-1500.0),
            dividend_cash: None,
            dividend_during_trade: false,
            signal_time_us: None,
            entry_time_us: None,
            exit_time_us: None,
            mae_pct: Some(-2.0),
            mfe_pct: Some(0.5),
        };
        let complete = BacktestCompleteEventV1 {
            version: 1,
            run_id: "r1".to_string(),
            sequence: 1,
            database_identity: db_id.to_string(),
            cancelled: false,
            duration_ms: 5,
            workers_used: 1,
            price_label: "Adjusted <prices>".to_string(),
            time_frame: None,
            square_off_minute: None,
            notes: vec!["Note with <script>alert(1)</script>".to_string()],
            symbols: SymbolCountsV1 {
                requested: 1,
                tested: 1,
                no_bars: 0,
                refused: 0,
            },
            figures: FiguresV1 {
                closed_trades: 1,
                open_at_end: 0,
                wins: 0,
                losses: 1,
                unchanged: 0,
                entries_without_range: 0,
                signals_on_last_bar: 0,
                signals_while_in_position: 0,
                exits_that_waited: 0,
                waited_bars: 0,
                total_profit: -1500.0,
                average_bars_held: Some(2.0),
                bars_in_position_pct: Some(10.0),
                exit_breakdown: Vec::new(),
                rates: None,
                note: Some("too few to judge".to_string()),
            },
            baselines: None,
            entries_under_turnover: 0,
            entries_blocked_by_regime: 0,
            entries_outside_price_filter: 0,
            entries_missing_atr: 0,
            conflicting_long_short_signals: 0,
            entries_after_square_off: 0,
            unclosed_day_trades: 0,
            unclosed_day_value: 0.0,
            trades_with_dividend: 0,
            dividends_unpriced: 0,
            price_only_average_return_pct: None,
            calculated_symbols: 0,
            built_symbols: 0,
            built_symbols_excluded: 0,
            symbols_without_bars: 0,
            cut_symbols: 0,
            inactive_without_series_skipped: 0,
            stopped_trading_trades: 0,
            stopped_trading_profit: 0.0,
            total_profit_if_stopped_worthless: None,
            total_gross_profit: None,
            total_charges_paid: None,
            total_slippage_cost: None,
            trade_count: 1,
            kept_trades: 1,
            trades_cut: false,
        };
        KeptRun {
            run_id: "r1".to_string(),
            database_identity: db_id.to_string(),
            price_label: "Adjusted",
            include_dividends: false,
            is_intraday: false,
            request,
            complete,
            symbol_results: Vec::new(),
            symbols: vec![KeptSymbol {
                target: TargetV1 {
                    exchange: "NSE".to_string(),
                    symbol: "=CMD|test,quoted\"".to_string(),
                },
                built_bars: false,
                trades: vec![trade_loss],
            }],
            trades_cut: false,
            cancelled: false,
        }
    }

    #[test]
    fn csv_export_neutralizes_text_formulas_keeps_negative_numbers_clean_and_escapes_rfc4180() {
        let db_dir = tempfile::tempdir().unwrap();
        let out_dir = tempfile::tempdir().unwrap();
        let out_path = out_dir.path().join("trades.csv");
        let kept = sample_kept("db-1");
        let res = write_trades_csv_from_kept(&kept, db_dir.path(), &out_path).unwrap();
        assert_eq!(res.exported_rows, 1);
        assert!(!res.trades_cut);
        let text = fs::read_to_string(&out_path).unwrap();
        let lines: Vec<&str> = text.lines().collect();
        assert_eq!(lines.len(), 2);
        assert!(lines[0].starts_with("Exchange,Symbol,BuiltBars,"));
        // Text formula neutralized and RFC-4180 quoted.
        assert!(lines[1].contains("\"'=CMD|test,quoted\"\"\""));
        // Negative numbers remain clean decimals without leading apostrophe.
        assert!(lines[1].contains(",-2.000000,0.500000,-1.500000,-1500.000000,"));
        assert!(!lines[1].contains("'-1.5"));
        assert!(!lines[1].contains("'-1500"));
        assert_eq!(sanitize_csv_text("+1+1"), "'+1+1");
        assert_eq!(sanitize_csv_text("-cmd"), "'-cmd");
        assert_eq!(sanitize_csv_text("@SUM"), "'@SUM");
        assert_eq!(sanitize_csv_text("TCS"), "TCS");
    }

    #[test]
    fn export_path_guard_refuses_database_folder_and_protected_extensions() {
        let db_dir = tempfile::tempdir().unwrap();
        let out_dir = tempfile::tempdir().unwrap();
        assert!(validate_export_path(&db_dir.path().join("trades.csv"), db_dir.path()).is_err());
        assert!(
            validate_export_path(&db_dir.path().join("nested/report.html"), db_dir.path()).is_err()
        );
        for name in [
            "RELIANCE.eod",
            "market-data.sqlite3",
            "backtest_runs.sqlite",
            "data.db",
            "data.db-wal",
            "data.journal",
        ] {
            assert!(
                validate_export_path(&out_dir.path().join(name), db_dir.path()).is_err(),
                "must refuse {name}"
            );
        }
        assert!(validate_export_path(&out_dir.path().join("safe.csv"), db_dir.path()).is_ok());
    }

    #[test]
    fn html_tearsheet_is_standalone_offline_and_escapes_html() {
        let db_dir = tempfile::tempdir().unwrap();
        let out_dir = tempfile::tempdir().unwrap();
        let out_path = out_dir.path().join("tearsheet.html");
        let kept = sample_kept("db-1");
        let res = write_tearsheet_html_from_kept(
            &kept,
            db_dir.path(),
            "<b>My Strategy</b>",
            "NSE:TCS",
            &out_path,
        )
        .unwrap();
        assert_eq!(res.exported_rows, 1);
        let html = fs::read_to_string(&out_path).unwrap();
        let lower = html.to_ascii_lowercase();
        assert!(!lower.contains("http://"));
        assert!(!lower.contains("https://"));
        assert!(!lower.contains("<script"));
        assert!(!lower.contains("<link"));
        assert!(html.contains("&lt;b&gt;My Strategy&lt;/b&gt;"));
        assert!(html.contains("&lt;script&gt;alert(1)&lt;/script&gt;"));
        assert!(html.contains("not compounded portfolio equity"));
        assert!(html.contains("<svg"));
    }
}
