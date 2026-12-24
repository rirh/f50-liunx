//! The `f50.capture` ubus object.
//!
//! `status` is `Access::Read`; every other method changes capture state, exposes captured traffic,
//! or accesses/rotates the capture CA and is `Access::Write`.

use std::future::Future;

use f50_core::Result;
use f50_core::rpc::{Access, Field, Object, ObjectBuilder, Params, Rule};
use serde::Serialize;

use crate::Capture;
use crate::config::{ConfigPatch, MODES, parse_macs, parse_ports};

const CONFIG_SET: &[Field] = &[
    Field::opt("mode", Rule::Enum(MODES)),
    Field::opt("explicit_port", Rule::Int { min: 1024, max: 65535 }),
    Field::opt("mitm_https", Rule::Bool),
    Field::opt("block_quic", Rule::Bool),
    Field::opt("use_proxy", Rule::Bool),
    Field::opt("target_macs", Rule::Word { re: r"[0-9A-Fa-f:, -]{0,1600}", max: 1600 }),
    Field::opt("ports", Rule::Word { re: r"[0-9, ]{0,256}", max: 256 }),
    Field::opt("host_filter", Rule::Text { max_bytes: 512, max_chars: 256 }),
    Field::opt("max_flows", Rule::Int { min: 10, max: 10_000 }),
];

const FLOWS: &[Field] = &[
    Field::opt("since", Rule::Int { min: 0, max: i64::MAX }),
    Field::opt("limit", Rule::Int { min: 1, max: 500 }),
    Field::opt("wait_ms", Rule::Int { min: 0, max: 15_000 }),
];

const FLOW_ID: &[Field] = &[Field::req("id", Rule::Int { min: 1, max: i64::MAX })];

fn m<F, Fut, T>(
    b: ObjectBuilder,
    capture: &Capture,
    name: &'static str,
    access: Access,
    fields: &'static [Field],
    doc: &'static str,
    f: F,
) -> ObjectBuilder
where
    F: Fn(Capture, Params) -> Fut + Send + Sync + 'static,
    Fut: Future<Output = Result<T>> + Send + 'static,
    T: Serialize,
{
    let capture = capture.clone();
    b.method(name, access, fields, doc, move |p: Params| f(capture.clone(), p))
}

pub(crate) fn object(capture: &Capture) -> Object {
    use Access::{Read, Write};
    let b = Object::builder("f50.capture");
    let b = m(
        b,
        capture,
        "status",
        Read,
        &[],
        "Capture state, configuration, flow counters, and CA status.",
        |x, _| async move { Ok(x.status().await) },
    );
    let b = m(
        b,
        capture,
        "config_set",
        Write,
        CONFIG_SET,
        "Updates and persists capture configuration; applies immediately if running.",
        |x, p| async move {
            let target_macs = p.str("target_macs").map(parse_macs).transpose()?;
            let ports = p.str("ports").map(parse_ports).transpose()?;
            let patch = ConfigPatch {
                mode: p.str("mode").map(str::to_owned),
                explicit_port: p.int("explicit_port").and_then(|v| u16::try_from(v).ok()),
                mitm_https: p.bool("mitm_https"),
                block_quic: p.bool("block_quic"),
                use_proxy: p.bool("use_proxy"),
                target_macs,
                ports,
                host_filter: p.str("host_filter").map(str::to_owned),
                max_flows: p.int("max_flows").and_then(|v| u32::try_from(v).ok()),
            };
            x.config_set(patch).await
        },
    );
    let b = m(
        b,
        capture,
        "start",
        Write,
        &[],
        "Starts the capture engine and installs transparent nftables redirection when configured.",
        |x, _| async move { x.start_capture().await },
    );
    let b = m(
        b,
        capture,
        "stop",
        Write,
        &[],
        "Removes transparent nftables redirection and stops packet capture.",
        |x, _| async move { x.stop_capture().await },
    );
    let b = m(
        b,
        capture,
        "flows",
        Write,
        FLOWS,
        "Lists captured HTTP/HTTPS flows with optional long-polling.",
        |x, p| async move {
            let since = p.int("since").and_then(|v| u64::try_from(v).ok());
            let limit = p.int("limit").and_then(|v| u32::try_from(v).ok());
            let wait_ms = p.int("wait_ms").and_then(|v| u64::try_from(v).ok());
            x.flows(since, limit, wait_ms).await
        },
    );
    let b = m(
        b,
        capture,
        "flow_get",
        Write,
        FLOW_ID,
        "Returns full details for a single captured flow.",
        |x, p| async move { x.flow_get(p.need_int("id")?).await },
    );
    let b = m(b, capture, "flows_clear", Write, &[], "Clears all captured flows from memory.", |x, _| async move {
        x.flows_clear().await
    });
    let b = m(b, capture, "flow_replay", Write, FLOW_ID, "Replays a captured HTTP/HTTPS flow.", |x, p| async move {
        x.flow_replay(p.need_int("id")?).await
    });
    let b = m(
        b,
        capture,
        "ca_get",
        Write,
        &[],
        "Returns the capture root CA certificate and fingerprint.",
        |x, _| async move { x.ca_get().await },
    );
    let b = m(
        b,
        capture,
        "ca_regenerate",
        Write,
        &[],
        "Regenerates the capture root CA certificate and private key.",
        |x, _| async move { x.ca_regenerate().await },
    );
    b.build()
}

#[cfg(test)]
mod tests {
    use super::*;
    use f50_core::rpc::validate;
    use serde_json::json;

    #[test]
    fn validates_capture_fields() {
        assert!(
            validate(
                CONFIG_SET,
                &json!({
                    "mode": "both",
                    "explicit_port": 8888,
                    "mitm_https": true,
                    "block_quic": false,
                    "use_proxy": true,
                    "target_macs": "aa:bb:cc:dd:ee:ff, 11-22-33-44-55-66",
                    "ports": "80, 443, 8080",
                    "host_filter": "api.example.com",
                    "max_flows": 2000
                })
            )
            .is_ok()
        );
        assert!(validate(CONFIG_SET, &json!({"mode": "invalid"})).is_err());
        assert!(validate(CONFIG_SET, &json!({"explicit_port": 80})).is_err());
        assert!(validate(CONFIG_SET, &json!({"max_flows": 5})).is_err());

        assert!(validate(FLOWS, &json!({"since": 0, "limit": 100, "wait_ms": 5000})).is_ok());
        assert!(validate(FLOWS, &json!({"limit": 501})).is_err());
        assert!(validate(FLOWS, &json!({"wait_ms": 20000})).is_err());

        assert!(validate(FLOW_ID, &json!({"id": 1})).is_ok());
        assert!(validate(FLOW_ID, &json!({"id": 0})).is_err());
    }
}
