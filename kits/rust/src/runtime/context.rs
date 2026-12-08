// sdkloom Rust kit: the capabilities a middleware receives as ctx.

use super::errors::Error;
use super::http::{Request, Response};
use super::json::Json;
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

// @block       context.create
// @summary     The capabilities a middleware gets through ctx: a clock, thread-safe per-client state with expiry, and events whose listeners can never break a call.
// @versions    >=1.70
// @source      [1] https://doc.rust-lang.org/std/time/struct.Instant.html
// @quote       [1] "A measurement of a monotonically nondecreasing clock."
// @source      [2] https://doc.rust-lang.org/std/sync/struct.Mutex.html
// @quote       [2] "A mutual exclusion primitive useful for protecting shared data"
// @source      [3] https://doc.rust-lang.org/std/panic/fn.catch_unwind.html
// @quote       [3] "Invokes a closure, capturing the cause of an unwinding panic if one occurs."
// @retrieved   2026-12-05
// @tests       tests/client.rs
// @requirement SDKL-PIPE-002

/// Time in milliseconds and a way to wait; tests use FakeClock.
pub trait Clock: Send + Sync {
    fn now(&self) -> i64;
    fn sleep(&self, ms: i64);
}

/// Milliseconds on the monotonic clock.
pub struct SystemClock {
    start: Instant,
}

impl SystemClock {
    pub fn new() -> SystemClock {
        SystemClock { start: Instant::now() }
    }
}

impl Default for SystemClock {
    fn default() -> SystemClock {
        SystemClock::new()
    }
}

impl Clock for SystemClock {
    fn now(&self) -> i64 {
        self.start.elapsed().as_millis() as i64
    }

    fn sleep(&self, ms: i64) {
        std::thread::sleep(Duration::from_millis(ms.max(0) as u64));
    }
}

/// Per-client storage shared by all calls, e.g. for a cached token. Thread-safe.
pub struct State {
    clock: Arc<dyn Clock>,
    entries: Mutex<HashMap<String, (Json, Option<i64>)>>,
}

impl State {
    pub fn new(clock: Arc<dyn Clock>) -> State {
        State { clock, entries: Mutex::new(HashMap::new()) }
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, HashMap<String, (Json, Option<i64>)>> {
        self.entries.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// The value, or null when it is absent or expired.
    pub fn get(&self, key: &str) -> Json {
        let mut entries = self.lock();
        match entries.get(key) {
            Some((_, Some(expires))) if self.clock.now() >= *expires => {
                entries.remove(key);
                Json::Null
            }
            Some((value, _)) => value.clone(),
            None => Json::Null,
        }
    }

    pub fn set(&self, key: &str, value: Json, ttl_ms: Option<i64>) {
        let expires = ttl_ms.map(|ttl| self.clock.now() + ttl);
        self.lock().insert(key.to_string(), (value, expires));
    }

    pub fn delete(&self, key: &str) {
        self.lock().remove(key);
    }
}

/// Receives every event a middleware emits.
pub type EventListener = Arc<dyn Fn(&str, &Json) + Send + Sync>;

/// The event that reports a listener that panicked; it is never delivered to that listener.
pub const LISTENER_ERROR: &str = "sdkloom.listener_error";

pub(crate) fn panic_text(cause: &(dyn std::any::Any + Send)) -> String {
    cause.downcast_ref::<&str>().map(|text| text.to_string()).or_else(|| cause.downcast_ref::<String>().cloned()).unwrap_or_else(|| "panic".to_string())
}

/// Delivers an event to every listener; a listener that panics is reported, never propagated.
pub fn emit(listeners: &[EventListener], name: &str, fields: &Json) {
    deliver(listeners, name, fields, None);
}

fn deliver(listeners: &[EventListener], name: &str, fields: &Json, skip: Option<usize>) {
    let mut failures = Vec::new();
    for (index, listener) in listeners.iter().enumerate() {
        if Some(index) == skip {
            continue;
        }
        if let Err(cause) = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| listener(name, fields))) {
            failures.push((index, panic_text(cause.as_ref())));
        }
    }
    if name == LISTENER_ERROR {
        return;
    }
    for (index, message) in failures {
        deliver(listeners, LISTENER_ERROR, &Json::object(vec![("event", Json::str(name)), ("error", Json::String(message))]), Some(index));
    }
}

/// Names the operation being called.
#[derive(Clone, Debug, PartialEq)]
pub struct OperationInfo {
    pub name: String,
    pub method: String,
    pub path: String,
}

/// Which generated SDK a middleware runs in, e.g. for a User-Agent such as "acme-rust/1.2.0".
#[derive(Clone, Debug, PartialEq)]
pub struct SdkInfo {
    pub name: String,
    pub version: String,
    pub language: String,
}

/// Sends a request without the middleware chain.
pub type SendFn = Arc<dyn Fn(Request) -> Result<Response, Error> + Send + Sync>;

/// What a middleware gets as ctx.
#[derive(Clone)]
pub struct Context {
    pub config: Vec<(String, Json)>,
    pub operation: OperationInfo,
    pub clock: Arc<dyn Clock>,
    pub state: Arc<State>,
    pub sdk: SdkInfo,
    pub listeners: Vec<EventListener>,
    pub send: SendFn,
}

impl Context {
    /// A config value; null when the field is not set.
    pub fn config(&self, name: &str) -> Json {
        self.config.iter().find(|(key, _)| key == name).map(|(_, value)| value.clone()).unwrap_or(Json::Null)
    }

    pub fn emit(&self, name: &str, fields: Json) {
        emit(&self.listeners, name, &fields);
    }

    /// Sends a request through the transport, without the middleware chain (e.g. to fetch a token).
    pub fn send(&self, request: Request) -> Result<Response, Error> {
        (self.send)(request)
    }

    pub fn request(&self, method: &str, url: &str) -> Request {
        Request::new(method, url)
    }

    pub fn with_config(&self, config: Vec<(String, Json)>) -> Context {
        Context { config, ..self.clone() }
    }
}

// @end
