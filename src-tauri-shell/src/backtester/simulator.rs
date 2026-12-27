//! Bars and flags to trades. Pure: it uses nothing but the types in this file.
//!
//! One position at a time, buy side. A signal on the close of a bar fills at the open of
//! the next one, never on its own bar. A stop counts before a target when one bar holds
//! both. A bar with one single price (high equal to low) fills nothing, because a share
//! locked at its price band cannot be traded. The rules are those of section 6.5 of the
//! Backtester plan, and the step numbers below are its numbers.

/// A finished bar. `date` is `YYYYMMDD`.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct SimBar {
    pub date: u32,
    pub open: f64,
    pub high: f64,
    pub low: f64,
    pub close: f64,
}

/// Allowed trade direction (Phase V6).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum TradeSide {
    #[default]
    Long,
    Short,
    Both,
}

/// Direction of an individual executed trade (Phase V6).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum PositionSide {
    #[default]
    Long,
    Short,
}

/// One value for each bar: yes, no, or `None` while it is not known yet.
/// An entry is an event on one bar, an exit is a state.
#[derive(Debug, Clone, Copy)]
pub struct SimFlags<'a> {
    pub entry: &'a [Option<bool>],
    pub exit: &'a [Option<bool>],
    /// Optional short entry events aligned with `bars` (Phase V6).
    pub short_entry: Option<&'a [Option<bool>]>,
    /// Optional short exit states aligned with `bars` (Phase V6).
    pub short_exit: Option<&'a [Option<bool>]>,
    /// Optional precomputed Wilder ATR aligned with `bars` (Phase V3).
    pub atr: Option<&'a [Option<f64>]>,
}

/// Pure cost model inside `simulator.rs` (Phase V4).
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum CostModel {
    Flat {
        cost_pct_per_side: f64,
    },
    Itemized {
        brokerage_pct: f64,
        brokerage_flat_per_order: f64,
        brokerage_cap_per_order: Option<f64>,
        stt_buy_pct: f64,
        stt_sell_pct: f64,
        exchange_txn_pct: f64,
        sebi_pct: f64,
        stamp_buy_pct: f64,
        gst_pct: f64,
        dp_charge_per_sell: f64,
        slippage_pct_per_side: f64,
    },
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct SimRules {
    /// Percent below the entry price.
    pub stop_loss_pct: Option<f64>,
    /// Percent above the entry price.
    pub target_pct: Option<f64>,
    /// The entry bar counts as 1.
    pub max_holding_bars: Option<u32>,
    /// 0.10 means 0.10%.
    pub cost_pct_per_side: f64,
    /// The same amount for each trade.
    pub trade_amount: f64,
    /// Optional trailing stop percent below highest high seen through prior bar close (F2).
    pub trailing_stop_pct: Option<f64>,
    /// Shared Wilder ATR period for ATR stop/target/trailing rules (defaults to 14 when omitted).
    pub atr_period: Option<u32>,
    /// Initial stop at `entry_price - mult * atr[signal_bar]`.
    pub atr_stop_mult: Option<f64>,
    /// Initial target at `entry_price + mult * atr[signal_bar]`.
    pub atr_target_mult: Option<f64>,
    /// Trailing stop at `highest_high_to_bar_i - mult * atr[i]`, active on bar `i + 1` (F2).
    pub atr_trailing_mult: Option<f64>,
    /// Profit % above entry reached at/before bar close to arm the breakeven stop (F2).
    pub breakeven_trigger_pct: Option<f64>,
    /// Offset % from entry price when breakeven stop arms (default 0.0).
    pub breakeven_offset_pct: Option<f64>,
    /// Optional itemized India statutory cost model (Phase V4, F4).
    pub cost_model: Option<CostModel>,
    /// Optional adverse slippage percent per side usable with Flat too (Phase V4).
    pub slippage_pct_per_side: Option<f64>,
    /// Allowed trade direction (Phase V6; default Long).
    pub side: TradeSide,
}

impl SimRules {
    /// True when any ATR-based dynamic stop or target rule is enabled.
    pub fn has_atr_rule(&self) -> bool {
        self.atr_stop_mult.is_some()
            || self.atr_target_mult.is_some()
            || self.atr_trailing_mult.is_some()
    }

    /// Effective adverse slippage % per side across `cost_model` and `slippage_pct_per_side`.
    pub fn effective_slippage_pct(&self) -> f64 {
        match self.cost_model {
            Some(CostModel::Itemized {
                slippage_pct_per_side,
                ..
            }) => slippage_pct_per_side,
            _ => self.slippage_pct_per_side.unwrap_or(0.0),
        }
    }

    /// True when itemized statutory costs or non-zero slippage are active.
    pub fn has_detailed_costs(&self) -> bool {
        matches!(self.cost_model, Some(CostModel::Itemized { .. }))
            || self.effective_slippage_pct() > 0.0
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum StopKind {
    Fixed,
    Atr,
    Trailing,
    Breakeven,
}

impl StopKind {
    fn reason(self, is_gap: bool) -> ExitReason {
        match (self, is_gap) {
            (Self::Fixed, false) => ExitReason::Stop,
            (Self::Fixed, true) => ExitReason::StopGap,
            (Self::Atr, false) => ExitReason::AtrStop,
            (Self::Atr, true) => ExitReason::AtrStopGap,
            (Self::Trailing, false) => ExitReason::TrailingStop,
            (Self::Trailing, true) => ExitReason::TrailingStopGap,
            (Self::Breakeven, false) => ExitReason::BreakevenStop,
            (Self::Breakeven, true) => ExitReason::BreakevenStopGap,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum TargetKind {
    Fixed,
    Atr,
}

impl TargetKind {
    fn reason(self, is_gap: bool) -> ExitReason {
        match (self, is_gap) {
            (Self::Fixed, false) => ExitReason::Target,
            (Self::Fixed, true) => ExitReason::TargetGap,
            (Self::Atr, false) => ExitReason::AtrTarget,
            (Self::Atr, true) => ExitReason::AtrTargetGap,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ExitReason {
    Signal,
    Time,
    Stop,
    StopGap,
    Target,
    TargetGap,
    TrailingStop,
    TrailingStopGap,
    BreakevenStop,
    BreakevenStopGap,
    AtrStop,
    AtrStopGap,
    AtrTarget,
    AtrTargetGap,
    OpenAtEnd,
}

impl ExitReason {
    /// Whether the exit was filled at the open of its bar.
    pub fn is_at_the_open(self) -> bool {
        matches!(
            self,
            Self::Signal
                | Self::Time
                | Self::StopGap
                | Self::TargetGap
                | Self::TrailingStopGap
                | Self::BreakevenStopGap
                | Self::AtrStopGap
                | Self::AtrTargetGap
        )
    }
}

/// The gain of a closed trade, after costs.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Gain {
    pub return_pct: f64,
    pub profit: f64,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Trade {
    /// The bar on whose close the entry signal came.
    pub signal_bar: usize,
    pub entry_bar: usize,
    pub entry_price: f64,
    /// The bar on whose close the exit was decided. A stop or a target needs none.
    pub exit_signal_bar: Option<usize>,
    /// For a trade that is still open, the last bar.
    pub exit_bar: usize,
    /// For a trade that is still open, the last close.
    pub exit_price: f64,
    pub reason: ExitReason,
    /// Position direction (Long or Short, Phase V6).
    pub side: PositionSide,
    /// The bars the position was held on, the entry bar among them. A bar at whose open it
    /// was sold does not count.
    pub bars_held: u32,
    /// The bars on which an exit waited because nothing could be filled.
    pub waited_bars: u32,
    /// Worst adverse price excursion from entry fill while held, in percent (before costs, `<= 0`).
    pub mae_pct: Option<f64>,
    /// Best favorable price excursion from entry fill while held, in percent (before costs, `>= 0`).
    pub mfe_pct: Option<f64>,
    /// `None` while the trade is still open.
    pub gain: Option<Gain>,
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct SimResult {
    /// In time order. Only the last one can be open.
    pub trades: Vec<Trade>,
    /// Entries dropped because their bar had no range.
    pub entries_without_range: u32,
    /// Entries skipped because an ATR exit rule was active and `atr[signal_bar]` was missing.
    pub entries_missing_atr: u32,
    /// An entry signal on the last bar. There is no next bar to fill it.
    pub signals_on_last_bar: u32,
    /// Entry signals on a bar on which a position was held.
    pub signals_while_in_position: u32,
    /// Bars in `Both` mode where both long and short entry triggered simultaneously (skipped).
    pub conflicting_long_short_signals: u64,
}

/// Detailed P&L decomposition for itemized costs and slippage (Phase V4).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct GainBreakdown {
    pub return_pct: f64,
    pub profit: f64,
    pub gross_profit: f64,
    pub charges_paid: f64,
    pub slippage_cost: f64,
}

/// Computes exact net gain, gross P&L, statutory/brokerage charges, and slippage drag
/// for a long position. Legacy `Flat` with `slippage == 0` preserves bit-for-bit B1–B9 math.
pub fn gain_breakdown(entry_price: f64, exit_price: f64, rules: &SimRules) -> GainBreakdown {
    gain_breakdown_for_side(PositionSide::Long, entry_price, exit_price, rules)
}

/// Side-aware gain breakdown supporting both long and short trades (Phase V6).
/// Short losses are intentionally uncapped (may exceed 100% of trade amount).
pub fn gain_breakdown_for_side(
    side: PositionSide,
    entry_price: f64,
    exit_price: f64,
    rules: &SimRules,
) -> GainBreakdown {
    let amount = rules.trade_amount;
    if side == PositionSide::Short {
        return match rules.cost_model {
            Some(CostModel::Itemized {
                brokerage_pct,
                brokerage_flat_per_order,
                brokerage_cap_per_order,
                stt_buy_pct,
                stt_sell_pct,
                exchange_txn_pct,
                sebi_pct,
                stamp_buy_pct,
                gst_pct,
                dp_charge_per_sell,
                slippage_pct_per_side,
            }) => {
                let eff_entry = entry_price * (1.0 - slippage_pct_per_side / 100.0);
                let eff_exit = exit_price * (1.0 + slippage_pct_per_side / 100.0);
                let sell_turnover = amount;
                let qty = sell_turnover / eff_entry;
                let buy_turnover = qty * eff_exit;
                let gross_profit = qty * (entry_price - exit_price);
                let slipped_profit = sell_turnover - buy_turnover;
                let slippage_cost = gross_profit - slipped_profit;
                let brok_side = |turnover: f64| {
                    let raw = brokerage_flat_per_order + turnover * brokerage_pct / 100.0;
                    match brokerage_cap_per_order {
                        Some(cap) => raw.min(cap),
                        None => raw,
                    }
                };
                let brok = brok_side(sell_turnover) + brok_side(buy_turnover);
                let stt = buy_turnover * stt_buy_pct / 100.0 + sell_turnover * stt_sell_pct / 100.0;
                let txn = (buy_turnover + sell_turnover) * exchange_txn_pct / 100.0;
                let sebi = (buy_turnover + sell_turnover) * sebi_pct / 100.0;
                let stamp = buy_turnover * stamp_buy_pct / 100.0;
                let gst = (brok + txn + sebi) * gst_pct / 100.0;
                let charges_paid = brok + stt + txn + sebi + stamp + gst + dp_charge_per_sell;
                let profit = slipped_profit - charges_paid;
                GainBreakdown {
                    return_pct: (profit / amount) * 100.0,
                    profit,
                    gross_profit,
                    charges_paid,
                    slippage_cost,
                }
            }
            _ => {
                let cost = match rules.cost_model {
                    Some(CostModel::Flat { cost_pct_per_side }) => cost_pct_per_side,
                    _ => rules.cost_pct_per_side,
                };
                let slip = rules.slippage_pct_per_side.unwrap_or(0.0);
                let eff_entry = entry_price * (1.0 - slip / 100.0);
                let eff_exit = exit_price * (1.0 + slip / 100.0);
                let qty = amount / eff_entry;
                let gross_profit = qty * (entry_price - exit_price);
                let slipped_profit = qty * (eff_entry - eff_exit);
                let sell_net = eff_entry * (1.0 - cost / 100.0);
                let buy_gross = eff_exit * (1.0 + cost / 100.0);
                let profit = qty * (sell_net - buy_gross);
                GainBreakdown {
                    return_pct: (profit / amount) * 100.0,
                    profit,
                    gross_profit,
                    charges_paid: slipped_profit - profit,
                    slippage_cost: gross_profit - slipped_profit,
                }
            }
        };
    }
    match rules.cost_model {
        Some(CostModel::Itemized {
            brokerage_pct,
            brokerage_flat_per_order,
            brokerage_cap_per_order,
            stt_buy_pct,
            stt_sell_pct,
            exchange_txn_pct,
            sebi_pct,
            stamp_buy_pct,
            gst_pct,
            dp_charge_per_sell,
            slippage_pct_per_side,
        }) => {
            let eff_entry = entry_price * (1.0 + slippage_pct_per_side / 100.0);
            let eff_exit = exit_price * (1.0 - slippage_pct_per_side / 100.0);
            let buy_turnover = amount;
            let qty = buy_turnover / eff_entry;
            let sell_turnover = qty * eff_exit;
            let gross_profit = amount * (exit_price / entry_price - 1.0);
            let slipped_profit = sell_turnover - buy_turnover;
            let slippage_cost = gross_profit - slipped_profit;
            let brok_side = |turnover: f64| {
                let raw = brokerage_flat_per_order + turnover * brokerage_pct / 100.0;
                match brokerage_cap_per_order {
                    Some(cap) => raw.min(cap),
                    None => raw,
                }
            };
            let brok = brok_side(buy_turnover) + brok_side(sell_turnover);
            let stt = buy_turnover * stt_buy_pct / 100.0 + sell_turnover * stt_sell_pct / 100.0;
            let txn = (buy_turnover + sell_turnover) * exchange_txn_pct / 100.0;
            let sebi = (buy_turnover + sell_turnover) * sebi_pct / 100.0;
            let stamp = buy_turnover * stamp_buy_pct / 100.0;
            // Indian contract-note rule: GST applies ONLY to brokerage + exchange txn + SEBI.
            let gst = (brok + txn + sebi) * gst_pct / 100.0;
            let charges_paid = brok + stt + txn + sebi + stamp + gst + dp_charge_per_sell;
            let profit = slipped_profit - charges_paid;
            let return_pct = (profit / amount) * 100.0;
            GainBreakdown {
                return_pct,
                profit,
                gross_profit,
                charges_paid,
                slippage_cost,
            }
        }
        _ => {
            let cost = match rules.cost_model {
                Some(CostModel::Flat { cost_pct_per_side }) => cost_pct_per_side,
                _ => rules.cost_pct_per_side,
            };
            let slip = rules.slippage_pct_per_side.unwrap_or(0.0);
            if slip == 0.0 {
                let buy = entry_price * (1.0 + cost / 100.0);
                let sell = exit_price * (1.0 - cost / 100.0);
                let return_pct = (sell / buy - 1.0) * 100.0;
                let profit = amount * return_pct / 100.0;
                let gross_profit = amount * (exit_price / entry_price - 1.0);
                GainBreakdown {
                    return_pct,
                    profit,
                    gross_profit,
                    charges_paid: gross_profit - profit,
                    slippage_cost: 0.0,
                }
            } else {
                let eff_entry = entry_price * (1.0 + slip / 100.0);
                let eff_exit = exit_price * (1.0 - slip / 100.0);
                let gross_profit = amount * (exit_price / entry_price - 1.0);
                let slipped_profit = amount * (eff_exit / eff_entry - 1.0);
                let buy = eff_entry * (1.0 + cost / 100.0);
                let sell = eff_exit * (1.0 - cost / 100.0);
                let return_pct = (sell / buy - 1.0) * 100.0;
                let profit = amount * return_pct / 100.0;
                GainBreakdown {
                    return_pct,
                    profit,
                    gross_profit,
                    charges_paid: slipped_profit - profit,
                    slippage_cost: gross_profit - slipped_profit,
                }
            }
        }
    }
}

/// What a long trade of `trade_amount` gains between two prices, after the cost on each side.
pub fn gain_between(entry_price: f64, exit_price: f64, rules: &SimRules) -> Gain {
    gain_between_for_side(PositionSide::Long, entry_price, exit_price, rules)
}

/// Side-aware gain calculation after costs and slippage (Phase V6).
pub fn gain_between_for_side(
    side: PositionSide,
    entry_price: f64,
    exit_price: f64,
    rules: &SimRules,
) -> Gain {
    let bd = gain_breakdown_for_side(side, entry_price, exit_price, rules);
    Gain {
        return_pct: bd.return_pct,
        profit: bd.profit,
    }
}

struct Position {
    side: PositionSide,
    signal_bar: usize,
    entry_bar: usize,
    entry_price: f64,
    stop: Option<(f64, StopKind)>,
    target: Option<(f64, TargetKind)>,
    /// Highest high (Long) or lowest low (Short) reached through the prior finished close (F2).
    extreme_since_entry: f64,
    breakeven_armed: bool,
    /// The bar an exit was decided on, and why. It fills at the next open that can fill.
    leaving: Option<(usize, ExitReason)>,
    waited_bars: u32,
    /// Lowest and highest traded prices seen while the position was held (decision F3).
    min_price_seen: f64,
    max_price_seen: f64,
}

fn tighten_stop(
    side: PositionSide,
    current: &mut Option<(f64, StopKind)>,
    level: f64,
    kind: StopKind,
) {
    if !level.is_finite() {
        return;
    }
    let tighter = match side {
        PositionSide::Long => current.is_none_or(|(existing, _)| level > existing),
        PositionSide::Short => current.is_none_or(|(existing, _)| level < existing),
    };
    if tighter {
        *current = Some((level, kind));
    }
}

fn tighten_target(
    side: PositionSide,
    current: &mut Option<(f64, TargetKind)>,
    level: f64,
    kind: TargetKind,
) {
    if !level.is_finite() {
        return;
    }
    let tighter = match side {
        PositionSide::Long => current.is_none_or(|(existing, _)| level < existing),
        PositionSide::Short => current.is_none_or(|(existing, _)| level > existing),
    };
    if tighter {
        *current = Some((level, kind));
    }
}

impl Position {
    fn enter(
        side: PositionSide,
        signal_bar: usize,
        entry_bar: usize,
        entry_price: f64,
        signal_atr: Option<f64>,
        rules: &SimRules,
    ) -> Self {
        let mut stop = None;
        if let Some(percent) = rules.stop_loss_pct {
            // Multiplied before divided, so that 10% above 100 is 110 and not a hair more:
            // a bar that touches the price must reach it.
            let level = match side {
                PositionSide::Long => entry_price * (100.0 - percent) / 100.0,
                PositionSide::Short => entry_price * (100.0 + percent) / 100.0,
            };
            tighten_stop(side, &mut stop, level, StopKind::Fixed);
        }
        if let (Some(mult), Some(atr)) = (rules.atr_stop_mult, signal_atr) {
            let level = match side {
                PositionSide::Long => entry_price - mult * atr,
                PositionSide::Short => entry_price + mult * atr,
            };
            tighten_stop(side, &mut stop, level, StopKind::Atr);
        }
        let mut target = None;
        if let Some(percent) = rules.target_pct {
            let level = match side {
                PositionSide::Long => entry_price * (100.0 + percent) / 100.0,
                PositionSide::Short => entry_price * (100.0 - percent) / 100.0,
            };
            tighten_target(side, &mut target, level, TargetKind::Fixed);
        }
        if let (Some(mult), Some(atr)) = (rules.atr_target_mult, signal_atr) {
            let level = match side {
                PositionSide::Long => entry_price + mult * atr,
                PositionSide::Short => entry_price - mult * atr,
            };
            tighten_target(side, &mut target, level, TargetKind::Atr);
        }
        Self {
            side,
            signal_bar,
            entry_bar,
            entry_price,
            stop,
            target,
            extreme_since_entry: entry_price,
            breakeven_armed: false,
            leaving: None,
            waited_bars: 0,
            min_price_seen: entry_price,
            max_price_seen: entry_price,
        }
    }

    /// Goes through one bar. Answers with the price and the reason when the position is
    /// left on it.
    fn hold(
        &mut self,
        index: usize,
        bar: &SimBar,
        bar_atr: Option<f64>,
        exit_value: Option<bool>,
        rules: &SimRules,
    ) -> Option<(f64, ExitReason)> {
        // 1. Nothing fills on a bar without a range. An exit can still be decided on its close.
        if !has_range(bar) {
            self.waited_bars += u32::from(self.leaving.is_some());
        } else if let Some((price, reason)) = self.fill(index, bar) {
            // Decision F3: on any exit bar, fold only the fill price (never post-fill high/low).
            self.min_price_seen = self.min_price_seen.min(price);
            self.max_price_seen = self.max_price_seen.max(price);
            return Some((price, reason));
        }
        // Position stayed open through this bar; include its full low/high range.
        self.min_price_seen = self.min_price_seen.min(bar.low);
        self.max_price_seen = self.max_price_seen.max(bar.high);
        self.extreme_since_entry = match self.side {
            PositionSide::Long => self.extreme_since_entry.max(bar.high),
            PositionSide::Short => self.extreme_since_entry.min(bar.low),
        };

        // Decision F2: ratchet dynamic stops at bar `index`'s CLOSE (active starting bar `index + 1`).
        if let Some(pct) = rules.trailing_stop_pct {
            let level = match self.side {
                PositionSide::Long => self.extreme_since_entry * (100.0 - pct) / 100.0,
                PositionSide::Short => self.extreme_since_entry * (100.0 + pct) / 100.0,
            };
            tighten_stop(self.side, &mut self.stop, level, StopKind::Trailing);
        }
        if let (Some(mult), Some(atr)) = (rules.atr_trailing_mult, bar_atr) {
            let level = match self.side {
                PositionSide::Long => self.extreme_since_entry - mult * atr,
                PositionSide::Short => self.extreme_since_entry + mult * atr,
            };
            tighten_stop(self.side, &mut self.stop, level, StopKind::Trailing);
        }
        if let Some(trigger_pct) = rules.breakeven_trigger_pct {
            let triggered = match self.side {
                PositionSide::Long => {
                    self.extreme_since_entry >= self.entry_price * (100.0 + trigger_pct) / 100.0
                }
                PositionSide::Short => {
                    self.extreme_since_entry <= self.entry_price * (100.0 - trigger_pct) / 100.0
                }
            };
            if !self.breakeven_armed && triggered {
                self.breakeven_armed = true;
                let offset = rules.breakeven_offset_pct.unwrap_or(0.0);
                let level = match self.side {
                    PositionSide::Long => self.entry_price * (100.0 + offset) / 100.0,
                    PositionSide::Short => self.entry_price * (100.0 - offset) / 100.0,
                };
                tighten_stop(self.side, &mut self.stop, level, StopKind::Breakeven);
            }
        }

        // 6. and 7. are decided on the close, so they wait for the next open that can fill.
        //    What was decided first stays.
        if self.leaving.is_none() {
            let held = index - self.entry_bar + 1;
            if exit_value == Some(true) {
                self.leaving = Some((index, ExitReason::Signal));
            } else if rules
                .max_holding_bars
                .is_some_and(|most| held >= most as usize)
            {
                self.leaving = Some((index, ExitReason::Time));
            }
        }
        None
    }

    /// What is closed on a bar with a range, if anything.
    fn fill(&self, index: usize, bar: &SimBar) -> Option<(f64, ExitReason)> {
        // 2. An exit decided on an earlier bar fills at the open.
        if let Some((_, reason)) = self.leaving {
            return Some((bar.open, reason));
        }
        // 3. A gap past the stop or the target fills at the open. The entry itself was at
        //    the open of its bar, so there is no gap on that one.
        if index > self.entry_bar {
            let gap_stop = self.stop.filter(|(stop, _)| match self.side {
                PositionSide::Long => bar.open <= *stop,
                PositionSide::Short => bar.open >= *stop,
            });
            if let Some((_, kind)) = gap_stop {
                return Some((bar.open, kind.reason(true)));
            }
            let gap_target = self.target.filter(|(target, _)| match self.side {
                PositionSide::Long => bar.open >= *target,
                PositionSide::Short => bar.open <= *target,
            });
            if let Some((_, kind)) = gap_target {
                return Some((bar.open, kind.reason(true)));
            }
        }
        // 4. The stop comes before the target: a bar does not say which came first.
        let hit_stop = self.stop.filter(|(stop, _)| match self.side {
            PositionSide::Long => bar.low <= *stop,
            PositionSide::Short => bar.high >= *stop,
        });
        if let Some((stop, kind)) = hit_stop {
            return Some((stop, kind.reason(false)));
        }
        // 5.
        let hit_target = self.target.filter(|(target, _)| match self.side {
            PositionSide::Long => bar.high >= *target,
            PositionSide::Short => bar.low <= *target,
        });
        if let Some((target, kind)) = hit_target {
            return Some((target, kind.reason(false)));
        }
        None
    }

    fn close(self, exit_bar: usize, price: f64, reason: ExitReason, rules: &SimRules) -> Trade {
        let still_open = reason == ExitReason::OpenAtEnd;
        let held = exit_bar - self.entry_bar + usize::from(!reason.is_at_the_open());
        let (raw_mae, raw_mfe) = match self.side {
            PositionSide::Long => (
                ((self.min_price_seen.min(self.entry_price) / self.entry_price) - 1.0) * 100.0,
                ((self.max_price_seen.max(self.entry_price) / self.entry_price) - 1.0) * 100.0,
            ),
            PositionSide::Short => (
                (1.0 - (self.max_price_seen.max(self.entry_price) / self.entry_price)) * 100.0,
                (1.0 - (self.min_price_seen.min(self.entry_price) / self.entry_price)) * 100.0,
            ),
        };
        let mae_pct = if raw_mae == 0.0 { 0.0 } else { raw_mae };
        let mfe_pct = if raw_mfe == 0.0 { 0.0 } else { raw_mfe };
        Trade {
            signal_bar: self.signal_bar,
            entry_bar: self.entry_bar,
            entry_price: self.entry_price,
            exit_signal_bar: self.leaving.map(|(bar, _)| bar),
            exit_bar,
            exit_price: price,
            reason,
            side: self.side,
            bars_held: held as u32,
            waited_bars: self.waited_bars,
            mae_pct: Some(mae_pct),
            mfe_pct: Some(mfe_pct),
            gain: (!still_open)
                .then(|| gain_between_for_side(self.side, self.entry_price, price, rules)),
        }
    }
}

enum State {
    Flat,
    /// An entry decided on the close of this bar waits for the next open (carrying its side and signal ATR).
    EntryWaits(PositionSide, usize, Option<f64>),
    Held(Position),
}

/// Whether anything can be bought or sold on a bar.
pub fn has_range(bar: &SimBar) -> bool {
    bar.high > bar.low
}

/// Runs a strategy over the bars. No entry signal before `first_entry_index` counts; the
/// bars before it are there for the flags to warm up.
pub fn simulate(
    bars: &[SimBar],
    flags: SimFlags<'_>,
    rules: &SimRules,
    first_entry_index: usize,
) -> SimResult {
    simulate_unless(bars, flags, rules, first_entry_index, || false)
        .expect("a run that nobody stops comes to its end")
}

/// The same, but it asks before each bar whether to stop. `None` when it was stopped.
pub fn simulate_unless(
    bars: &[SimBar],
    flags: SimFlags<'_>,
    rules: &SimRules,
    first_entry_index: usize,
    stopped: impl Fn() -> bool,
) -> Option<SimResult> {
    let value = |values: &[Option<bool>], index: usize| values.get(index).copied().flatten();
    let atr_value = |index: usize| {
        flags
            .atr
            .and_then(|series| series.get(index).copied().flatten())
            .filter(|v| v.is_finite() && *v > 0.0)
    };
    let need_atr = rules.has_atr_rule();
    let mut result = SimResult::default();
    let mut state = State::Flat;
    for (index, bar) in bars.iter().enumerate() {
        if stopped() {
            return None;
        }
        let (long_signal, short_signal) = if index < first_entry_index {
            (false, false)
        } else {
            match rules.side {
                TradeSide::Long => (value(flags.entry, index) == Some(true), false),
                TradeSide::Short => (
                    false,
                    value(flags.short_entry.unwrap_or(flags.entry), index) == Some(true),
                ),
                TradeSide::Both => (
                    value(flags.entry, index) == Some(true),
                    flags
                        .short_entry
                        .is_some_and(|s| value(s, index) == Some(true)),
                ),
            }
        };
        let any_signal = long_signal || short_signal;
        let mut position = match state {
            State::Flat => {
                if long_signal && short_signal {
                    result.conflicting_long_short_signals += 1;
                    continue;
                }
                if any_signal && index + 1 < bars.len() {
                    let sig_atr = atr_value(index);
                    if need_atr && sig_atr.is_none() {
                        result.entries_missing_atr += 1;
                    } else {
                        let pos_side = if short_signal {
                            PositionSide::Short
                        } else {
                            PositionSide::Long
                        };
                        state = State::EntryWaits(pos_side, index, sig_atr);
                    }
                } else if any_signal {
                    result.signals_on_last_bar += 1;
                }
                continue;
            }
            // The flags give an entry on the bar a condition becomes true, so the bar after
            // a signal never has one of its own that this could lose.
            State::EntryWaits(_, _, _) if !has_range(bar) => {
                result.entries_without_range += 1;
                state = State::Flat;
                continue;
            }
            State::EntryWaits(pos_side, signal_bar, sig_atr) => {
                Position::enter(pos_side, signal_bar, index, bar.open, sig_atr, rules)
            }
            State::Held(position) => position,
        };
        // 8. No second position, and no new entry on the bar on which one was left.
        result.signals_while_in_position += u32::from(any_signal);
        let exit_slice = match position.side {
            PositionSide::Long => flags.exit,
            PositionSide::Short => flags.short_exit.unwrap_or(flags.exit),
        };
        let left = position.hold(
            index,
            bar,
            atr_value(index),
            value(exit_slice, index),
            rules,
        );
        state = match left {
            Some((price, reason)) => {
                result
                    .trades
                    .push(position.close(index, price, reason, rules));
                State::Flat
            }
            None => State::Held(position),
        };
    }
    if let (State::Held(position), Some(last)) = (state, bars.last()) {
        result.trades.push(position.close(
            bars.len() - 1,
            last.close,
            ExitReason::OpenAtEnd,
            rules,
        ));
    }
    Some(result)
}

#[cfg(test)]
#[path = "simulator_tests.rs"]
mod tests;
