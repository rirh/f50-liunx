//! Wall-clock, monotonic, civil calendar, and POSIX TZ time helpers.

use std::path::Path;
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use crate::fsx;

/// Seconds since the Unix epoch (0 when the clock is before it: a device without NTP yet).
pub fn unix_now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs())
}

/// Milliseconds elapsed since `t`, saturating.
pub fn age_ms(t: Instant) -> u64 {
    u64::try_from(t.elapsed().as_millis()).unwrap_or(u64::MAX)
}

/// The day number of a civil date (`1970-01-01` is `0`).
pub fn days_from_civil(y: i64, m: u32, d: u32) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let mp = i64::from((m + 9) % 12);
    let doy = (153 * mp + 2) / 5 + i64::from(d) - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

/// The civil date `(year, month, day)` of a day number.
pub fn civil_from_days(z: i64) -> (i64, u32, u32) {
    let z = z + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = u32::try_from(doy - (153 * mp + 2) / 5 + 1).unwrap_or(1);
    let m = u32::try_from(if mp < 10 { mp + 3 } else { mp - 9 }).unwrap_or(1);
    (yoe + era * 400 + i64::from(m <= 2), m, d)
}

/// `YYYY-MM-DD` of a day number.
pub fn date(day: i64) -> String {
    let (y, m, d) = civil_from_days(day);
    format!("{y:04}-{m:02}-{d:02}")
}

/// The day number of `YYYY-MM-DD`.
pub fn parse_date(s: &str) -> Option<i64> {
    let b = s.as_bytes();
    if b.len() != 10 || b[4] != b'-' || b[7] != b'-' {
        return None;
    }
    let y: i64 = s[..4].parse().ok()?;
    let m: u32 = s[5..7].parse().ok()?;
    let d: u32 = s[8..].parse().ok()?;
    ((1..=12).contains(&m) && d >= 1 && d <= days_in_month(y, m)).then(|| days_from_civil(y, m, d))
}

pub fn days_in_month(y: i64, m: u32) -> u32 {
    match m {
        2 if (y % 4 == 0 && y % 100 != 0) || y % 400 == 0 => 29,
        2 => 28,
        4 | 6 | 9 | 11 => 30,
        _ => 31,
    }
}

/// The local day of a Unix time at UTC offset `off` (seconds).
pub fn day_of(t: i64, off: i64) -> i64 {
    (t + off).div_euclid(86_400)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Rule {
    /// Month, week 1-5 (5: the last), weekday 0 (Sunday) - 6.
    M(u32, u32, u32),
    /// Day 1-365, February 29 never counted.
    J(u32),
    /// Day 0-365, February 29 counted.
    N(u32),
}

/// A parsed POSIX TZ (`/etc/TZ`): offsets in seconds east of UTC.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Tz {
    std: i64,
    dst: Option<(i64, Rule, i64, Rule, i64)>,
}

fn tz_name(s: &str) -> Option<&str> {
    if let Some(r) = s.strip_prefix('<') {
        return r.find('>').map(|i| &r[i + 1..]);
    }
    let n = s.find(|c: char| !c.is_ascii_alphabetic()).unwrap_or(s.len());
    (n >= 3).then(|| &s[n..])
}

/// `[+-]hh[:mm[:ss]]` -> seconds (as written: west positive) and the rest.
fn tz_hms(s: &str) -> Option<(i64, &str)> {
    let (sign, s) = match s.as_bytes().first() {
        Some(b'-') => (-1, &s[1..]),
        Some(b'+') => (1, &s[1..]),
        _ => (1, s),
    };
    let end = s.find(|c: char| !c.is_ascii_digit() && c != ':').unwrap_or(s.len());
    let mut total = 0i64;
    for (i, p) in s[..end].split(':').enumerate() {
        if i > 2 || p.is_empty() || p.len() > 3 {
            return None;
        }
        total += p.parse::<i64>().ok()? * [3600, 60, 1][i];
    }
    (end > 0).then_some((sign * total, &s[end..]))
}

fn tz_rule(s: &str) -> Option<(Rule, i64)> {
    let (r, time) = match s.split_once('/') {
        Some((r, t)) => (r, tz_hms(t).filter(|(_, rest)| rest.is_empty())?.0),
        None => (s, 7200),
    };
    let rule = if let Some(m) = r.strip_prefix('M') {
        let v: Vec<u32> = m.split('.').filter_map(|x| x.parse().ok()).collect();
        match v.as_slice() {
            [mo @ 1..=12, w @ 1..=5, d @ 0..=6] => Rule::M(*mo, *w, *d),
            _ => return None,
        }
    } else if let Some(j) = r.strip_prefix('J') {
        Rule::J(j.parse().ok().filter(|n| (1..=365).contains(n))?)
    } else {
        Rule::N(r.parse().ok().filter(|n| *n <= 365)?)
    };
    Some((rule, time))
}

impl Tz {
    pub fn parse(s: &str) -> Option<Tz> {
        let s = s.trim();
        let rest = tz_name(s)?;
        let (west, rest) = tz_hms(rest)?;
        let std = -west;
        if rest.is_empty() {
            return Some(Tz { std, dst: None });
        }
        let rest = tz_name(rest)?;
        let (dst, rest) = match tz_hms(rest) {
            Some((w, r)) => (-w, r),
            None => (std + 3600, rest),
        };
        let rules = rest.strip_prefix(',').unwrap_or("M3.2.0,M11.1.0");
        let (a, b) = rules.split_once(',')?;
        let ((r1, t1), (r2, t2)) = (tz_rule(a)?, tz_rule(b)?);
        Some(Tz { std, dst: Some((dst, r1, t1, r2, t2)) })
    }

    /// The offset in force at Unix time `t`.
    pub fn offset(&self, t: i64) -> i64 {
        let Some((dst, r1, t1, r2, t2)) = self.dst else { return self.std };
        let (y, _, _) = civil_from_days((t + self.std).div_euclid(86_400));
        // the start is given in standard time, the end in daylight time
        let start = start_of(y, r1) * 86_400 + t1 - self.std;
        let end = start_of(y, r2) * 86_400 + t2 - dst;
        let in_dst = if start < end { t >= start && t < end } else { t >= start || t < end };
        if in_dst { dst } else { self.std }
    }
}

/// The day number a rule names in year `y`.
fn start_of(y: i64, r: Rule) -> i64 {
    let jan1 = days_from_civil(y, 1, 1);
    match r {
        Rule::N(n) => jan1 + i64::from(n),
        Rule::J(n) => {
            let leap = days_in_month(y, 2) == 29;
            jan1 + i64::from(n) - 1 + i64::from(leap && n >= 60)
        }
        Rule::M(m, w, d) => {
            let first = days_from_civil(y, m, 1);
            // 1970-01-01 was a Thursday (4)
            let wd = (first + 4).rem_euclid(7);
            let mut day = first + (i64::from(d) - wd).rem_euclid(7) + 7 * (i64::from(w) - 1);
            while day >= first + i64::from(days_in_month(y, m)) {
                day -= 7;
            }
            day
        }
    }
}

/// Local UTC offset in seconds from an OpenWrt `/etc/TZ` file, defaulting to `0` (UTC).
pub fn local_offset(unix_secs: i64, tz_file: &Path) -> i64 {
    fsx::read_opt(tz_file).ok().flatten().and_then(|s| Tz::parse(&s)).map_or(0, |z| z.offset(unix_secs))
}

/// Local `(day_num, year, month, day, hour, minute)` for `unix_secs` using `tz_file`.
pub fn local_parts(unix_secs: u64, tz_file: &Path) -> (i64, i64, u32, u32, u32, u32) {
    let secs = i64::try_from(unix_secs).unwrap_or(0);
    let off = local_offset(secs, tz_file);
    let local = secs + off;
    let day_num = local.div_euclid(86_400);
    let sec_of_day = local.rem_euclid(86_400);
    let hour = u32::try_from(sec_of_day / 3600).unwrap_or(0);
    let minute = u32::try_from((sec_of_day % 3600) / 60).unwrap_or(0);
    let (year, month, day) = civil_from_days(day_num);
    (day_num, year, month, day, hour, minute)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn civil_round_trip() {
        assert_eq!(days_from_civil(1970, 1, 1), 0);
        assert_eq!(date(days_from_civil(2024, 2, 29)), "2024-02-29");
        assert_eq!(parse_date("2026-11-12").map(date).as_deref(), Some("2026-11-12"));
        assert_eq!(parse_date("2025-02-29"), None);
        for z in [-1000, 0, 19_000, 20_000] {
            let (y, m, d) = civil_from_days(z);
            assert_eq!(days_from_civil(y, m, d), z);
        }
    }

    #[test]
    fn fixed_and_daylight_zones() {
        assert_eq!(Tz::parse("<+03>-3").map(|z| z.offset(0)), Some(10_800));
        assert_eq!(Tz::parse("UTC0").map(|z| z.offset(0)), Some(0));
        assert_eq!(Tz::parse("IST-5:30").map(|z| z.offset(0)), Some(19_800));
        let cet = Tz::parse("CET-1CEST,M3.5.0,M10.5.0/3").expect("cet");
        let at = |y, m, d, h: i64| days_from_civil(y, m, d) * 86_400 + h * 3600;
        assert_eq!(cet.offset(at(2026, 1, 15, 12)), 3600);
        assert_eq!(cet.offset(at(2026, 7, 1, 12)), 7200);
        assert_eq!(cet.offset(at(2026, 3, 29, 1)), 7200);
        assert_eq!(cet.offset(at(2026, 3, 29, 1) - 60), 3600);
        assert_eq!(cet.offset(at(2026, 10, 25, 1)), 3600);
        let syd = Tz::parse("AEST-10AEDT,M10.1.0,M4.1.0/3").expect("syd");
        assert_eq!(syd.offset(at(2026, 1, 15, 0)), 39_600);
        assert_eq!(syd.offset(at(2026, 6, 15, 0)), 36_000);
        assert_eq!(Tz::parse("x"), None);
    }

    #[test]
    fn local_parts_reads_tz_file() {
        let dir = std::env::temp_dir().join("f50_core_time_tz_test");
        let _ = std::fs::create_dir_all(&dir);
        let tz_file = dir.join("TZ");
        std::fs::write(&tz_file, "CST-8\n").expect("write tz");
        // 2026-03-01 16:30:00 UTC -> 2026-03-02 00:30:00 +08:00
        let ts = u64::try_from(days_from_civil(2026, 3, 1) * 86_400 + 16 * 3600 + 30 * 60).expect("ts");
        let (day_num, y, m, d, h, min) = local_parts(ts, &tz_file);
        assert_eq!(date(day_num), "2026-03-02");
        assert_eq!((y, m, d, h, min), (2026, 3, 2, 0, 30));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
