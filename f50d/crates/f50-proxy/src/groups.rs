//! 策略组 (one-node's `pc/src-tauri/src/groups.rs`): `[{name, type, selected, nodes: [{name, delay_ms, alive}]}]`.
//!
//! While the engine runs it runs the groups (tests urltest/fallback members and picks) and they come from its
//! status; otherwise from the active config's last check, select groups on the saved pick, delays from the last
//! tests made here. A select group's pick is saved per config id and group name (`group_selections`).

use std::collections::HashMap;
use std::time::Duration;

use f50_core::jobs::{JobCtx, JobSpec};
use f50_core::{Error, Result};
use serde_json::{Value, json};
use tokio::task::JoinSet;

use crate::Proxy;
use crate::nodes;
use crate::probes::GROUP_PROBE_CONCURRENCY;
use crate::profile::Profile;
use crate::request::{self, PROBE_TIMEOUT_MS};

/// With the engine off, a group of more members than this is tested as a background job rather than inside the
/// request (each member is a temporary node connection in the engine, a few at a time).
pub(crate) const GROUP_TEST_INLINE_MAX: usize = 4;
/// The engine status call can take another 5 seconds within the 30-second ubus request.
const GROUP_TEST_INLINE_WAIT: Duration = Duration::from_secs(22);

/// The job of a large group's test: its own kind, so it never waits on (or blocks) a subscription update.
const GROUP_TEST_JOB: JobSpec = JobSpec::new("f50.proxy group_test", "proxy-probe", Duration::from_secs(300));

/// The active config's checked groups.
fn checked(p: &Profile) -> Vec<Value> {
    p.active().info.as_ref().and_then(|i| i["groups"].as_array()).cloned().unwrap_or_default()
}

fn members(g: &Value) -> Vec<String> {
    g["nodes"].as_array().map(|n| n.iter().filter_map(Value::as_str).map(str::to_owned).collect()).unwrap_or_default()
}

fn is_builtin_member(name: &str) -> bool {
    matches!(name, "direct" | "block" | "proxy")
}

/// The groups as they stand without the engine.
pub(crate) fn idle(p: &Profile, delays: &HashMap<String, Option<i64>>) -> Vec<Value> {
    let picks = p.selections();
    checked(p)
        .iter()
        .map(|g| {
            let members = members(g);
            let delay = |n: &str| if is_builtin_member(n) { None } else { delays.get(n).copied() };
            let alive = |n: &str| is_builtin_member(n) || delay(n).is_none_or(|d| d.is_some());
            let first = members.first().cloned().unwrap_or_default();
            let selected = match g["type"].as_str() {
                Some("select") => g["name"]
                    .as_str()
                    .and_then(|name| picks.get(name))
                    .filter(|pick| members.contains(pick))
                    .cloned()
                    .unwrap_or(first),
                Some("urltest") => members
                    .iter()
                    .filter(|n| !is_builtin_member(n))
                    .filter_map(|n| delay(n).flatten().map(|ms| (ms, n)))
                    .min_by_key(|(ms, _)| *ms)
                    .map(|(_, n)| n.clone())
                    .unwrap_or_else(|| {
                        let proxies: Vec<&String> = members.iter().filter(|n| !is_builtin_member(n)).collect();
                        let all_failed = !proxies.is_empty() && proxies.iter().all(|n| delay(n) == Some(None));
                        if all_failed {
                            members.iter().find(|n| is_builtin_member(n)).cloned().unwrap_or(first)
                        } else {
                            proxies.first().map(|n| (*n).clone()).unwrap_or(first)
                        }
                    }),
                _ => members.iter().find(|n| alive(n)).cloned().unwrap_or(first),
            };
            json!({
                "name": g["name"],
                "type": g["type"],
                "selected": selected,
                "nodes": members.iter().map(|n| json!({
                    "name": n, "delay_ms": delay(n).flatten(), "alive": alive(n),
                })).collect::<Vec<_>>(),
            })
        })
        .collect()
}

impl Proxy {
    fn idle_groups(&self) -> Value {
        let st = self.inner.lock();
        json!(idle(&st.profile, &st.delays))
    }

    /// Points a select group at a node and remembers the pick for the active config.
    pub(crate) async fn group_select(&self, group: &str, node: &str) -> Result<Value> {
        let running = self.inner.engine_running().await;
        let groups = if running {
            self.inner
                .engine
                .post("/v1/groups/select", &json!({ "group": group, "node": node }), Duration::from_secs(5))
                .await?
        } else {
            let p = self.inner.profile();
            let g = checked(&p)
                .into_iter()
                .find(|g| g["name"] == json!(group))
                .ok_or_else(|| Error::not_found(format!("group {group}")))?;
            if g["type"] != json!("select") {
                return Err(Error::failed(format!("the group {group} picks its node itself")));
            }
            if !members(&g).iter().any(|m| m == node) {
                return Err(Error::failed(format!("{node} is not in the group {group}")));
            }
            Value::Null
        };
        let ops = self.inner.ops.lock().await;
        let (g, n) = (group.to_owned(), node.to_owned());
        self.inner
            .commit(&ops, move |p| {
                let id = p.active_config.clone();
                p.group_selections.entry(id).or_default().insert(g, n);
                Ok(())
            })
            .await?;
        drop(ops);
        Ok(if groups.is_array() { groups } else { self.idle_groups() })
    }

    /// Tests a group's members: the engine's own test while it runs, else a probe through each member here,
    /// a few at a time ([`crate::probes`]). A group of more than [`GROUP_TEST_INLINE_MAX`] members is then tested
    /// as a job (`{"job": id}`, its result the groups) instead of holding the request for the whole run.
    pub(crate) async fn group_test(&self, group: &str) -> Result<Value> {
        if self.inner.engine_running().await {
            return self
                .inner
                .engine
                .post("/v1/groups/test", &json!({ "group": group }), Duration::from_millis(PROBE_TIMEOUT_MS + 15_000))
                .await;
        }
        let bodies = self.member_probes(group)?;
        let permit = self.inner.probes.begin_idle_group()?;
        if bodies.len() <= GROUP_TEST_INLINE_MAX {
            tokio::time::timeout(GROUP_TEST_INLINE_WAIT, self.probe_members(bodies, None))
                .await
                .map_err(|_| Error::timeout("the group test"))?;
            return Ok(self.idle_groups());
        }
        let me = self.clone();
        let job = self.inner.jobs.start(GROUP_TEST_JOB, move |ctx: JobCtx| async move {
            let _permit = permit;
            ctx.log(format!("testing {} nodes, {GROUP_PROBE_CONCURRENCY} at a time", bodies.len()));
            me.probe_members(bodies, Some(&ctx)).await;
            Ok(me.idle_groups())
        })?;
        Ok(json!({ "job": job }))
    }

    /// The probe request of each usable member of `group` in the active config, by node name.
    fn member_probes(&self, group: &str) -> Result<Vec<(String, Value)>> {
        let st = self.inner.lock();
        let p = &st.profile;
        let g = checked(p)
            .into_iter()
            .find(|g| g["name"] == json!(group))
            .ok_or_else(|| Error::not_found(format!("group {group}")))?;
        let names = members(&g);
        Ok(p.nodes()
            .filter(|n| n.usable() && names.contains(&n.name))
            .filter_map(|n| {
                let via = nodes::via_links(p, n).ok()?;
                Some((n.name.clone(), request::probe_body(&n.link, &via, "url", &p.settings.probe_url)))
            })
            .collect())
    }

    /// Keeps only the next few members in the shared probe queue, leaving room for other callers.
    async fn probe_members(&self, bodies: Vec<(String, Value)>, job: Option<&JobCtx>) {
        let mut bodies = bodies.into_iter();
        let mut set = JoinSet::new();
        loop {
            for (name, body) in bodies.by_ref().take(GROUP_PROBE_CONCURRENCY - set.len()) {
                let inner = self.inner.clone();
                set.spawn(async move {
                    let ms = inner.probes.ms(&inner.engine, &body).await;
                    (name, ms)
                });
            }
            let next = match job {
                Some(ctx) => tokio::select! {
                    () = ctx.cancelled() => break,
                    r = set.join_next() => r,
                },
                None => set.join_next().await,
            };
            let Some(r) = next else { break };
            if let Ok((name, ms)) = r {
                self.inner.record_delay(&name, ms);
                if let Some(ctx) = job {
                    ctx.log(match ms {
                        Some(ms) => format!("{name}: {ms} ms"),
                        None => format!("{name}: no answer"),
                    });
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::profile::Config;
    use std::collections::BTreeMap;

    #[test]
    fn idle_groups_follow_picks_and_delays() {
        let mut p = Profile::default();
        let info = json!({"groups": [
            {"name": "手选", "type": "select", "nodes": ["HK", "US"]},
            {"name": "自动", "type": "urltest", "nodes": ["HK", "US", "JP"]},
            {"name": "备用", "type": "fallback", "nodes": ["HK", "US"]},
        ]});
        p.configs.push(Config { id: "c1".into(), info: Some(info), ..Config::default() });
        p.active_config = "c1".into();
        p.group_selections.insert("c1".into(), BTreeMap::from([("手选".to_owned(), "US".to_owned())]));
        let delays =
            HashMap::from([("HK".to_owned(), None), ("US".to_owned(), Some(120)), ("JP".to_owned(), Some(90))]);
        let g = idle(&p, &delays);
        assert_eq!(g[0]["selected"], "US");
        assert_eq!(g[1]["selected"], "JP");
        assert_eq!(g[2]["selected"], "US", "the first alive");
        assert_eq!(g[0]["nodes"][0], json!({"name": "HK", "delay_ms": null, "alive": false}));
        assert_eq!(g[1]["nodes"][2], json!({"name": "JP", "delay_ms": 90, "alive": true}));
        p.group_selections.clear();
        assert_eq!(idle(&p, &HashMap::new())[0]["selected"], "HK");
    }

    #[test]
    fn idle_groups_support_builtin_fallback_actions() {
        let mut p = Profile::default();
        let info = json!({"groups": [
            {"name": "断网保底", "type": "fallback", "nodes": ["HK", "block"]},
            {"name": "测速直连", "type": "urltest", "nodes": ["HK", "direct"]},
        ]});
        p.configs.push(Config { id: "c1".into(), info: Some(info), ..Config::default() });
        p.active_config = "c1".into();

        // Untested or healthy proxy node stays selected.
        let up = HashMap::from([("HK".to_owned(), Some(80))]);
        let g_up = idle(&p, &up);
        assert_eq!(g_up[0]["selected"], "HK");
        assert_eq!(g_up[1]["selected"], "HK");
        assert_eq!(g_up[0]["nodes"][1], json!({"name": "block", "delay_ms": null, "alive": true}));

        // Failed proxy node falls back to block / direct.
        let down = HashMap::from([("HK".to_owned(), None)]);
        let g_down = idle(&p, &down);
        assert_eq!(g_down[0]["selected"], "block");
        assert_eq!(g_down[1]["selected"], "direct");
        assert_eq!(g_down[0]["nodes"][1], json!({"name": "block", "delay_ms": null, "alive": true}));
    }
}
