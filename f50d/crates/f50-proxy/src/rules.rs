//! The engine owns every rule format. Only its YAML result goes to the editor, storage and /v1/start.

use std::time::Duration;

use f50_core::{Code, Error, Result};
use serde_json::{Value, json};

use crate::Proxy;
use crate::client::is_unreachable;
use crate::profile::MAX_RULE_CHARS;
use crate::request;
use crate::service::{Inner, Ops, SHORT};

const RULES_TIMEOUT: Duration = Duration::from_secs(20);
const FETCH_TIMEOUT: Duration = Duration::from_secs(35);

impl Proxy {
    pub(crate) async fn config_import(
        &self,
        text: Option<&str>,
        url: Option<&str>,
        default_outbound: Option<&str>,
    ) -> Result<Value> {
        let mut source = match (text, url) {
            (Some(text), None) if !text.trim().is_empty() => json!({ "text": text }),
            (None, Some(url)) => json!({ "url": url }),
            _ => return Err(Error::new(Code::BadRequest, "provide either rule text or a config URL")),
        };
        source["default_outbound"] = json!(default_outbound.map(str::trim).filter(|s| !s.is_empty()).unwrap_or("proxy"));
        let yaml = self.inner.convert_rules(&source).await?;
        Ok(json!({ "text": yaml }))
    }

    pub(crate) async fn rules_check(&self, text: &str) -> Result<Value> {
        let (_, info) = self.inner.validate_editor_yaml(text).await?;
        Ok(info)
    }

    /// Preview the draft with the same node names and catalogue as a check. The config ID selects
    /// only the remembered group picks. The target and HTTP header stay in this request.
    pub(crate) async fn rules_explain(
        &self,
        text: &str,
        target: &str,
        user_agent: Option<&str>,
        id: Option<&str>,
    ) -> Result<Value> {
        if target.trim().is_empty() {
            return Err(Error::bad_value("target"));
        }
        let yaml = self.inner.editor_yaml(text).await?;
        let mut body = {
            let st = self.inner.lock();
            let p = &st.profile;
            let mut body = request::rules_check(p, &yaml);
            let picks = p.group_selections.get(id.unwrap_or(&p.active_config));
            body["selections"] = picks.map_or_else(|| json!({}), |s| json!(s));
            body
        };
        body["target"] = json!(target.trim());
        body["dns_mode"] = json!(request::GATEWAY_DNS_MODE);
        if let Some(ua) = user_agent {
            body["user_agent"] = json!(ua);
        }
        self.inner.engine.post("/v1/rules/explain", &body, RULES_TIMEOUT).await
    }

    /// Opening the editor also migrates inactive configs, even with the proxy switched off.
    /// Keep the original text accessible for recovery when an engine is missing or rejects a document.
    pub(crate) async fn config_profile(&self) -> Value {
        let pending: Vec<_> = self
            .inner
            .lock()
            .profile
            .configs
            .iter()
            .filter(|c| c.pending_import)
            .map(|c| c.id.clone())
            .collect();
        for id in pending {
            let ops = self.inner.ops.lock().await;
            if let Err(e) = self.inner.prepare_config(&ops, &id).await {
                tracing::warn!(config = %id, "could not migrate the rule config; keeping its original text");
                if is_unreachable(&e) || e.code() == Code::Timeout {
                    break;
                }
            }
        }
        self.profile_view()
    }
}

impl Inner {
    async fn convert_rules(&self, source: &Value) -> Result<String> {
        let timeout = if source.get("url").is_some() { FETCH_TIMEOUT } else { SHORT };
        let data = self.engine.post("/v1/rules/convert", source, timeout).await?;
        let text = data["yaml"]
            .as_str()
            .filter(|text| !text.trim().is_empty())
            .ok_or_else(|| Error::failed("the proxy engine returned no YAML"))?;
        // ubus Body accepts LF and tabs. URL imports can have Windows line endings.
        let yaml = text.replace("\r\n", "\n").replace('\r', "\n");
        if yaml.chars().count() > MAX_RULE_CHARS {
            return Err(Error::failed("the converted YAML is too large for the device"));
        }
        Ok(yaml)
    }

    pub(crate) async fn check_yaml(&self, yaml: &str) -> Result<Value> {
        let body = request::rules_check(&self.lock().profile, yaml);
        self.engine.post("/v1/rules/check", &body, RULES_TIMEOUT).await
    }

    /// Preview, check and save use the same YAML-only editor input.
    async fn editor_yaml(&self, text: &str) -> Result<String> {
        if text.trim().is_empty() {
            return Err(Error::bad_value("text"));
        }
        self.convert_rules(&json!({ "text": text, "yaml_only": true })).await
    }

    pub(crate) async fn validate_editor_yaml(&self, text: &str) -> Result<(String, Value)> {
        let yaml = self.editor_yaml(text).await?;
        let info = self.check_yaml(&yaml).await?;
        Ok((yaml, info))
    }

    /// Under ops, project a stored config without imposing the defaults of a new external import.
    /// A failed conversion, check or atomic write leaves both the original and its pending flag intact.
    pub(crate) async fn prepare_config(&self, ops: &Ops<'_>, id: &str) -> Result<()> {
        let text = {
            let st = self.lock();
            let Some(c) = st.profile.config(id).filter(|c| c.pending_import) else { return Ok(()) };
            c.text.clone()
        };
        let yaml = self.convert_rules(&json!({ "text": text, "projection": true })).await?;
        let info = self.check_yaml(&yaml).await?;
        self.commit(ops, |p| {
            let c = p.configs.iter_mut().find(|c| c.id == id).ok_or_else(|| Error::not_found("config"))?;
            c.text = yaml;
            c.info = Some(info);
            c.pending_import = false;
            Ok(())
        })
        .await
    }
}
