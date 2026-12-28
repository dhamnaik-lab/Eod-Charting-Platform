//! What may be asked for of the past: how far back, and for which symbols. The
//! broker's program says it for each exchange and kind. Nothing is taken for
//! granted that it does not say.

use eod_plugin_sdk::broker::{BrokerHistoryV1, BrokerSymbolKindV1, BrokerVolumeUnitV1};

/// For a program that offers history and names no limit. The app has none of
/// its own: it asks until nothing older comes.
const NO_LIMIT_DAYS: u32 = 36_500;

/// What a broker has of the past for one symbol.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PastLimits {
    /// How many days back its 1-minute bars go. Zero for none.
    pub minute_days: u32,
    /// How many days back its 1-second bars go. Zero for none.
    pub second_days: u32,
    /// How many days back its daily bars go. Zero for none.
    pub daily_days: u32,
    pub daily_adjusted: bool,
    pub expired_contracts: bool,
    /// False when the volume of the past counts something else than the live
    /// one. The two cannot be in one chart then.
    pub same_volume: bool,
}

impl PastLimits {
    /// `kind` is known for a contract. A share or an index needs none: each
    /// has an exchange of its own in the app. `None` when the broker has
    /// nothing of the past for this symbol.
    pub fn of(
        history: &[BrokerHistoryV1],
        exchange: &str,
        kind: Option<BrokerSymbolKindV1>,
    ) -> Option<Self> {
        if history.is_empty() {
            return Some(Self {
                minute_days: NO_LIMIT_DAYS,
                second_days: 0,
                daily_days: 0,
                daily_adjusted: false,
                expired_contracts: false,
                same_volume: true,
            });
        }
        let fits = |one: &&BrokerHistoryV1| {
            one.exchange == exchange
                && (one.kinds.is_empty()
                    || match kind {
                        Some(kind) => one.kinds.contains(&kind),
                        None => one.kinds.iter().any(|kind| !kind.is_contract()),
                    })
        };
        let one = history.iter().find(fits)?;
        let same_volume = one.volume == one.live_volume
            || one.volume == BrokerVolumeUnitV1::NotKnown
            || one.live_volume == BrokerVolumeUnitV1::NotKnown;
        let has_any = one.minute_days > 0 || one.second_days > 0 || one.daily_days > 0;
        has_any.then_some(Self {
            minute_days: one.minute_days,
            second_days: one.second_days,
            daily_days: one.daily_days,
            daily_adjusted: one.daily_adjusted,
            expired_contracts: one.expired_contracts,
            same_volume,
        })
    }
}

const MINUTE_US: i64 = 60_000_000;
const DAY_US: i64 = 1_440 * MINUTE_US;
/// Of our own, so that one answer stays small and holds up no other question
/// for long. It is no limit: the next question asks for the days before.
const MINUTES_AT_ONCE_US: i64 = 60 * DAY_US;
/// Even where trading never stops, these are less bars than an answer may have.
const SECONDS_AT_ONCE_US: i64 = 3 * DAY_US;
/// The last minutes are asked for once more. A closing price can come late.
const OVERLAP_US: i64 = 5 * MINUTE_US;
/// A minute is over for this long before its bar counts as finished.
const FINISHED_FOR_US: i64 = 2 * MINUTE_US;

/// A time from its first microsecond to the first one after it: what a broker
/// was asked for, without a hole, whether it had bars there or not. So a
/// holiday is not asked for again.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct AskedPeriod {
    pub from_us: i64,
    pub to_us: i64,
}

impl AskedPeriod {
    /// The end of the last minute that is finished at `now_us`. The bar of a
    /// minute that still runs would be half a bar, and stay.
    pub fn finished_minutes(now_us: i64) -> i64 {
        (now_us - FINISHED_FOR_US).div_euclid(MINUTE_US) * MINUTE_US
    }

    /// What to ask for next, when `known` was asked for before and the broker
    /// has minutes from `oldest_us` on. First the new end, then further back,
    /// the newest part first. `None` when nothing is missing.
    pub fn next_minutes(known: Option<Self>, oldest_us: i64, newest_us: i64) -> Option<Self> {
        Self::next(known, oldest_us, newest_us, MINUTES_AT_ONCE_US)
    }

    /// The same for 1-second bars. The period is one of whole minutes too.
    pub fn next_seconds(known: Option<Self>, oldest_us: i64, newest_us: i64) -> Option<Self> {
        Self::next(known, oldest_us, newest_us, SECONDS_AT_ONCE_US)
    }

    fn next(known: Option<Self>, oldest_us: i64, newest_us: i64, at_once_us: i64) -> Option<Self> {
        let oldest_us = oldest_us.div_euclid(MINUTE_US) * MINUTE_US;
        let period = |from_us: i64, to_us: i64| {
            let from_us = from_us.max(oldest_us);
            (from_us < to_us).then_some(Self { from_us, to_us })
        };
        let Some(known) = known else {
            return period(newest_us - at_once_us, newest_us);
        };
        if newest_us > known.to_us {
            let from_us = (known.to_us - OVERLAP_US).max(oldest_us);
            return period(from_us, newest_us.min(from_us + at_once_us));
        }
        // The oldest day moves on by itself, so a part of a day is no reason.
        if known.from_us > oldest_us + DAY_US {
            return period(known.from_us - at_once_us, known.from_us);
        }
        None
    }

    /// Both together. What lies between them cannot be had any more.
    pub fn with(self, known: Option<Self>) -> Self {
        known.map_or(self, |known| Self {
            from_us: self.from_us.min(known.from_us),
            to_us: self.to_us.max(known.to_us),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Everything that is asked for until nothing is missing.
    fn all(known: Option<AskedPeriod>, oldest: i64, newest: i64) -> (Vec<(i64, i64)>, AskedPeriod) {
        let (mut known, mut asked) = (known, Vec::new());
        while let Some(next) = AskedPeriod::next_minutes(known, oldest, newest) {
            asked.push((next.from_us, next.to_us));
            known = Some(next.with(known));
            assert!(asked.len() < 20, "it has no end: {asked:?}");
        }
        (asked, known.unwrap())
    }

    #[test]
    fn a_new_symbol_gets_everything_and_the_newest_part_first() {
        let newest = 1_000 * DAY_US;
        let (asked, known) = all(None, newest - 149 * DAY_US, newest);
        let day = |days: i64| newest - days * DAY_US;
        assert_eq!(
            asked,
            [(day(60), day(0)), (day(120), day(60)), (day(149), day(120))]
        );
        assert_eq!((known.from_us, known.to_us), (day(149), day(0)));
    }

    #[test]
    fn a_known_symbol_gets_only_what_is_missing() {
        let to_us = 1_000 * DAY_US;
        let from_us = to_us - 149 * DAY_US;
        let known = Some(AskedPeriod { from_us, to_us });
        // At once again: nothing.
        assert_eq!(AskedPeriod::next_minutes(known, from_us, to_us), None);
        // A day later the oldest day has moved on, and only the end is new.
        let (asked, after) = all(known, from_us + DAY_US, to_us + DAY_US);
        assert_eq!(asked, [(to_us - OVERLAP_US, to_us + DAY_US)]);
        assert_eq!(after.from_us, from_us);
        // After a year, the broker has not everything since then any more.
        let newest = to_us + 365 * DAY_US;
        let (asked, after) = all(known, newest - 149 * DAY_US, newest);
        assert_eq!(asked.len(), 3);
        assert_eq!(asked[0].0, newest - 149 * DAY_US);
        assert_eq!((after.from_us, after.to_us), (from_us, newest));
        // A newer plugin has more years.
        let (asked, _) = all(known, to_us - 200 * DAY_US, to_us);
        assert_eq!(asked, [(to_us - 200 * DAY_US, from_us)]);
    }

    #[test]
    fn seconds_are_asked_for_in_smaller_parts() {
        let newest = 1_000 * DAY_US;
        let day = |days: i64| newest - days * DAY_US;
        let first = AskedPeriod::next_seconds(None, day(7), newest).unwrap();
        assert_eq!((first.from_us, first.to_us), (day(3), newest));
        let next = AskedPeriod::next_seconds(Some(first), day(7), newest).unwrap();
        assert_eq!((next.from_us, next.to_us), (day(6), day(3)));
        let last = AskedPeriod::next_seconds(Some(next.with(Some(first))), day(7), newest);
        // Less than a day is no reason for one more question.
        assert_eq!(last, None);
    }

    #[test]
    fn a_minute_counts_only_when_it_is_over() {
        let ten = 1_000 * DAY_US;
        // At 10:02:59 the bar of 10:00 is over since 10:01, not long enough.
        let at = |seconds: i64| AskedPeriod::finished_minutes(ten + seconds * 1_000_000);
        assert_eq!(at(179), ten);
        // At 10:03 it is in.
        assert_eq!(at(180), ten + MINUTE_US);
    }
    use eod_plugin_sdk::broker::BrokerVolumeUnitV1::{Lots, NotKnown, Units};

    fn says(exchange: &str, kinds: &[BrokerSymbolKindV1], minute_days: u32) -> BrokerHistoryV1 {
        BrokerHistoryV1 {
            exchange: exchange.to_string(),
            kinds: kinds.to_vec(),
            minute_days,
            second_days: 0,
            daily_days: 0,
            daily_adjusted: false,
            expired_contracts: false,
            volume: Units,
            live_volume: Units,
        }
    }

    #[test]
    fn each_kind_has_what_the_broker_says_and_nothing_more() {
        use BrokerSymbolKindV1::{Call, Future};
        let history = [
            says("A", &[], 100),
            says("F", &[Future], 50),
            says("G", &[], 0),
        ];
        let days = |exchange: &str, kind| {
            PastLimits::of(&history, exchange, kind).map(|limits| limits.minute_days)
        };
        assert_eq!(days("A", None), Some(100));
        assert_eq!(days("F", Some(Future)), Some(50));
        for (exchange, kind) in [("F", Some(Call)), ("F", None), ("G", None), ("X", None)] {
            assert_eq!(days(exchange, kind), None, "{exchange} {kind:?}");
        }
        // A program of today offers history and says nothing about it.
        // Its minutes have no limit. Whether its days are adjusted is not known.
        let silent = PastLimits::of(&[], "A", None).unwrap();
        assert_eq!((silent.minute_days, silent.daily_days), (NO_LIMIT_DAYS, 0));
        assert_eq!(silent.second_days, 0);
        assert!(!silent.expired_contracts);
    }

    #[test]
    fn two_volumes_that_count_different_things_are_not_the_same() {
        for (volume, live_volume, same) in [
            (Units, Units, true),
            (Units, Lots, false),
            (Lots, Units, false),
            (NotKnown, Units, true),
            (Units, NotKnown, true),
        ] {
            let one = BrokerHistoryV1 {
                volume,
                live_volume,
                ..says("A", &[], 1)
            };
            assert_eq!(PastLimits::of(&[one], "A", None).unwrap().same_volume, same);
        }
    }
}
