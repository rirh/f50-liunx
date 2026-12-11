//! SMS bearer indications from 3GPP TS 27.007 (+CIREG, +CREG and +C5GUSMS).
//!
//! On the F50 (China Mobile SA, 2026-11) the readings were +CIREG:0,0,0, +CREG:2,8,... and +C5GUSMS:2,1.
//! Data worked while IMS was unregistered, CS was emergency-only and the network did not allow NAS SMS for the UE.

use std::time::Duration;

use f50_at::{At, SendOpts, parse};
use f50_core::time::unix_now;
use serde::Serialize;

const T_READ: Duration = Duration::from_secs(5);

/// Last modem indications. A positive indication is not a delivery receipt.
#[derive(Debug, Clone, Default, Serialize, PartialEq, Eq)]
pub(crate) struct Transport {
    pub ims: Option<bool>,
    pub ims_reg: Option<u8>,
    /// Hexadecimal CIREG functionality mask, decoded to a number. Bit 0x4 is SMS over IMS.
    pub ims_ext: Option<u32>,
    pub cs: Option<bool>,
    pub cs_stat: Option<u8>,
    pub nas: Option<bool>,
    /// C5GUSMS availability and permission: 0 unknown, 1 no, 2 yes, null if unreadable.
    pub nas_available: Option<u8>,
    pub nas_allowed: Option<u8>,
    pub ready: Option<bool>,
    /// When the sample was taken (Unix seconds).
    pub at: u64,
}

impl Transport {
    fn new(cireg: &str, creg: &str, c5gusms: &str, at: u64) -> Self {
        let code = |items: &[parse::Item<'_>], index| parse::int_at(items, index).and_then(|n| u8::try_from(n).ok());
        let fields = parse::split(cireg);
        let ims_reg = code(&fields, 1);
        let ims_ext = parse::hex_at(&fields, 2).and_then(|n| u32::try_from(n).ok());
        let ims = match ims_reg {
            Some(0) => Some(false),
            // TS 27.007 gives ext_info the range 1..FFFFFFFF. Some firmware also emits zero.
            Some(1) => ims_ext.filter(|mask| *mask != 0).map(|mask| mask & 0x4 != 0),
            _ => None,
        };

        let cs_stat = code(&parse::split(creg), 1);
        let cs = match cs_stat {
            Some(1 | 5 | 6 | 7 | 9 | 10) => Some(true),
            Some(0 | 2 | 3 | 8) => Some(false),
            _ => None,
        };

        let fields = parse::split(c5gusms);
        let nas_available = code(&fields, 0);
        let nas_allowed = code(&fields, 1);
        let nas = match (nas_available, nas_allowed) {
            (Some(1), _) | (_, Some(1)) => Some(false),
            (Some(2), Some(2)) => Some(true),
            _ => None,
        };

        let paths = [ims, cs, nas];
        let ready = if paths.contains(&Some(true)) {
            Some(true)
        } else if paths.iter().all(|p| *p == Some(false)) {
            Some(false)
        } else {
            None
        };
        Self { ims, ims_reg, ims_ext, cs, cs_stat, nas, nas_available, nas_allowed, ready, at }
    }

    pub(crate) fn describe(&self) -> String {
        let state = |v| match v {
            Some(true) => "available",
            Some(false) => "unavailable",
            None => "unknown",
        };
        let raw = |v: Option<u8>| v.map_or_else(|| "?".to_owned(), |n| n.to_string());
        let mask = self.ims_ext.map_or_else(|| "?".to_owned(), |n| format!("0x{n:X}"));
        format!(
            "SMS paths: IMS {} (reg {}, mask {mask}), CS {} (stat {}), 5G NAS {} (availability {}, permission {})",
            state(self.ims),
            raw(self.ims_reg),
            state(self.cs),
            raw(self.cs_stat),
            state(self.nas),
            raw(self.nas_available),
            raw(self.nas_allowed),
        )
    }
}

/// Read independently so a refused or busy command leaves just its own indications unknown.
pub(crate) async fn read(at: &At) -> Transport {
    let field = |cmd: &'static str, prefix: &'static str| async move {
        match at.send(cmd, SendOpts::poll(T_READ)).await {
            Ok(r) if r.is_ok() => r.value(prefix).map(str::to_owned),
            _ => None,
        }
    };
    let ims = field("AT+CIREG?", "+CIREG").await;
    let cs = field("AT+CREG?", "+CREG").await;
    let nas = field("AT+C5GUSMS?", "+C5GUSMS").await;
    Transport::new(
        ims.as_deref().unwrap_or_default(),
        cs.as_deref().unwrap_or_default(),
        nas.as_deref().unwrap_or_default(),
        unix_now(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn answers() {
        let state = Transport::new("0,0,0", "2,8,\"0000\",\"0B726003\",11", "2,1", 0);
        assert_eq!((state.ims, state.cs_stat, state.nas), (Some(false), Some(8), Some(false)));
        assert_eq!(
            (state.ims_reg, state.ims_ext, state.nas_available, state.nas_allowed),
            (Some(0), Some(0), Some(2), Some(1))
        );
        let state = Transport::new("2,1,0", "0,1", "2,2", 0);
        assert_eq!((state.ims, state.cs, state.nas), (None, Some(true), Some(true)));
        assert_eq!(Transport::new("x", "1", "0,0", 0).ready, None);
        assert_eq!(Transport::new("2,1", "", "2", 0).ready, None);
    }

    #[test]
    fn readiness() {
        let sa = Transport::new("0,0,0", "2,8", "2,1", 0);
        assert_eq!((sa.cs, sa.ready), (Some(false), Some(false)));
        assert_eq!(
            sa.describe(),
            "SMS paths: IMS unavailable (reg 0, mask 0x0), CS unavailable (stat 8), 5G NAS unavailable (availability 2, permission 1)"
        );
        assert_eq!(Transport::new("0,0,0", "2,1", "2,1", 0).ready, Some(true));
        assert_eq!(Transport::new("0,0,0", "2,6", "", 0).ready, Some(true));
        assert_eq!(Transport::new("2,1,5", "", "", 0).ready, Some(true));
        assert_eq!(Transport::new("0,0,0", "2,8", "0,0", 0).ready, None);
    }
}
