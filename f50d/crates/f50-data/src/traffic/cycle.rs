//! Local days and billing cycles, as day numbers (1970-01-01 is 0). The UTC offset is given, never looked up here
//! (see [`super::tz`]). A billing cycle starts on its reset day, or on the month's last day when the month is
//! shorter (reset day 31 in February is the 28th or 29th).

pub use f50_core::time::{civil_from_days, date, day_of, days_from_civil, days_in_month, parse_date};

/// The next local midnight after `t`.
pub fn next_midnight(t: i64, off: i64) -> i64 {
    t - (t + off).rem_euclid(86_400) + 86_400
}

fn reset_in(reset: u32, y: i64, m: u32) -> u32 {
    reset.min(days_in_month(y, m))
}

/// The first day of the billing cycle `day` is in.
pub fn cycle_start(day: i64, reset: u32) -> i64 {
    let (y, m, d) = civil_from_days(day);
    if d >= reset_in(reset, y, m) {
        return days_from_civil(y, m, reset_in(reset, y, m));
    }
    let (y, m) = if m == 1 { (y - 1, 12) } else { (y, m - 1) };
    days_from_civil(y, m, reset_in(reset, y, m))
}

/// The first day of the cycle after the one starting on `start`.
pub fn cycle_next(start: i64, reset: u32) -> i64 {
    let (y, m, _) = civil_from_days(start);
    let (y, m) = if m == 12 { (y + 1, 1) } else { (y, m + 1) };
    days_from_civil(y, m, reset_in(reset, y, m))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cycles_and_midnights() {
        let d = |s| parse_date(s).expect("date");
        assert_eq!(cycle_start(d("2026-03-10"), 15), d("2026-02-15"));
        assert_eq!(cycle_start(d("2026-03-15"), 15), d("2026-03-15"));
        assert_eq!(cycle_start(d("2026-01-05"), 15), d("2025-12-15"));
        assert_eq!(cycle_start(d("2026-02-28"), 31), d("2026-02-28"));
        assert_eq!(cycle_next(d("2026-01-31"), 31), d("2026-02-28"));
        assert_eq!(cycle_next(d("2026-12-01"), 1), d("2027-01-01"));
        // 23:30 at +03:00 is the next local day's 02:30
        let t = days_from_civil(2026, 1, 1) * 86_400 + 23 * 3600 + 1800;
        assert_eq!(date(day_of(t, 10_800)), "2026-01-02");
        assert_eq!(next_midnight(t, 0), days_from_civil(2026, 1, 2) * 86_400);
    }
}
