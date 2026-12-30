//! Every capability's objects assembled into the one API f50d publishes.
//!
//! - [`Api::new`] takes the started services and collects their objects, the job object and the AT terminal;
//! - [`status`]: `f50.status`, the dashboard in one call, built by calling the other objects' read methods through
//!   the same dispatch path a client uses (so it never reaches into a crate's internals);
//! - [`meta`]: `f50.meta`, the method table itself (objects, methods, access, fields and their rules), for a
//!   frontend to discover the API and for the generated reference;
//! - [`live`]: `f50.live`, the read methods a page shows live, pushed to subscribers while a page wants them;
//! - [`samples`]: the readings behind the live topics, shared by the topics and `f50.status`;
//! - [`history`]: rolling network summaries sampled even without a console subscription;
//! - [`acl`]: the rpcd ACL generated from the same table, so access can never drift from the code.
//!
//! Objects that are only for the device itself (netifd's protocol handler, hotplug) are kept apart in
//! [`Api::internal`] and never appear in an ACL: uhttpd refuses them to every login.

pub mod acl;
mod history;
pub mod live;
pub mod meta;
pub mod openapi;
pub mod samples;
pub mod status;

use std::sync::Arc;

use f50_at::At;
use f50_core::jobs::Jobs;
use f50_core::paths::Paths;
use f50_core::rpc::Object;
use serde_json::Value;

/// The started services the API is made of.
#[derive(Debug, Clone)]
pub struct Services {
    pub at: At,
    pub jobs: Jobs,
    pub paths: Paths,
    pub modem: f50_modem::Modem,
    pub data: f50_data::Data,
    pub sms: f50_sms::Sms,
    pub net: f50_net::Net,
    pub system: f50_system::System,
    pub hw: f50_hw::Hw,
    pub proxy: f50_proxy::Proxy,
    pub capture: f50_capture::Capture,
    pub assist: f50_assist::Assist,
}

/// The published API: the public objects (in the ACL) and the internal ones (never in it).
#[derive(Debug, Clone)]
pub struct Api {
    public: Arc<Vec<Object>>,
    internal: Arc<Vec<Object>>,
    all: Arc<Vec<Object>>,
    /// The live topics (their producers start in [`Api::run_live`]).
    live: live::Live,
    history: history::History,
}

impl Api {
    /// `internal`: objects for the device's own scripts (netifd's `f50.proto`, hotplug), never granted to a login.
    pub fn new(s: &Services, internal: Vec<Object>) -> Api {
        let mut public = Vec::new();
        public.extend(s.modem.objects());
        public.extend(s.data.objects());
        public.extend(s.sms.objects());
        public.extend(s.net.objects());
        public.extend(s.system.objects());
        public.extend(s.hw.objects());
        public.extend(s.proxy.objects());
        public.extend(s.capture.objects());
        public.extend(s.assist.objects());
        public.push(s.jobs.object());
        public.push(f50_at::terminal::object(s.at.clone(), s.jobs.clone(), &s.paths));
        let snapshot = Arc::new(public.clone());
        let samples = samples::Samples::default();
        let history = history::History::new(s, snapshot.clone(), samples.clone());
        public.push(history.object());
        public.push(status::object(snapshot, samples.clone()));
        // the live topics read through the same table, f50.status included, and the same readings
        let live = live::Live::new(Arc::new(public.clone()), samples);
        public.push(live.object());
        public.push(live.topics_object());
        // last, so the description covers every public object (itself included)
        let described = public.clone();
        public.push(meta::object(described));
        let all = public.iter().chain(internal.iter()).cloned().collect();
        Api { public: Arc::new(public), internal: Arc::new(internal), all: Arc::new(all), live, history }
    }

    pub fn public(&self) -> &[Object] {
        &self.public
    }

    pub fn internal(&self) -> &[Object] {
        &self.internal
    }

    /// Every object, public first: what the ubus server registers.
    pub fn all(&self) -> &[Object] {
        &self.all
    }

    /// One call, through validation, into the envelope.
    pub async fn call(&self, object: &str, method: &str, req: &Value) -> Value {
        f50_core::rpc::envelope(&f50_core::rpc::dispatch(&self.all, object, method, req).await)
    }

    /// Start the passive ledger independently of live feeds or subscriptions.
    pub fn run_history(&self, tracker: &tokio_util::task::TaskTracker, shutdown: tokio_util::sync::CancellationToken) {
        tracker.spawn(self.history.clone().run(shutdown));
    }

    /// Publishes live topics to the subscribed streams (see [`live::Live::run`]).
    pub fn run_live(
        &self,
        publish: live::Publish,
        subscribed: [tokio::sync::watch::Receiver<bool>; live::STREAMS.len()],
        tracker: &tokio_util::task::TaskTracker,
        shutdown: tokio_util::sync::CancellationToken,
    ) {
        self.live.run(publish, subscribed, tracker, shutdown);
    }

    /// The rpcd ACL for the public objects.
    pub fn acl(&self) -> Value {
        acl::generate(&self.public)
    }
}
