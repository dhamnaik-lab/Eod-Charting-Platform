use serde::Serialize;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum KeepReason {
    /// The copy whose previous close equals the close of the last kept row.
    PrevCloseChain,
    /// Several or no copies continue the chain: the close nearest the last
    /// kept close wins, then the higher volume.
    NearestClose,
    /// The file starts with a duplicate date: the higher volume wins.
    HighestVolume,
}

pub struct DuplicateDateCandidate {
    pub prev_close: i64,
    pub close: i64,
    pub volume: u64,
}

/// Select a winning row in file order from a non-empty duplicate-date group.
pub fn select_duplicate_row(
    group: &[DuplicateDateCandidate],
    previous_close: Option<i64>,
) -> (usize, KeepReason) {
    match previous_close {
        Some(previous_close) => {
            let chain: Vec<usize> = (0..group.len())
                .filter(|&i| group[i].prev_close == previous_close)
                .collect();
            if chain.len() == 1 {
                (chain[0], KeepReason::PrevCloseChain)
            } else {
                let pool: Vec<usize> = if chain.is_empty() {
                    (0..group.len()).collect()
                } else {
                    chain
                };
                let pick = pool
                    .into_iter()
                    .min_by_key(|&i| {
                        (
                            group[i].close.abs_diff(previous_close),
                            std::cmp::Reverse(group[i].volume),
                            i,
                        )
                    })
                    .expect("non-empty duplicate group");
                (pick, KeepReason::NearestClose)
            }
        }
        None => {
            let pick = (0..group.len())
                .min_by_key(|&i| (std::cmp::Reverse(group[i].volume), i))
                .expect("non-empty duplicate group");
            (pick, KeepReason::HighestVolume)
        }
    }
}
