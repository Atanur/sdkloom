// sdkloom Rust kit: request lifecycle events, W3C trace context and a tracer hook. Standard library only.

use super::client::Next;
use super::context::{emit, panic_text, Clock, EventListener, OperationInfo, LISTENER_ERROR};
use super::errors::{request_id_of, Error};
use super::http::{Request, Response};
use super::json::Json;
use std::cell::{Cell, RefCell};
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::Arc;

// @block       observe.lifecycle
// @summary     Built-in request lifecycle events (request.start, request.retry, request.end, request.error) with operation, method, path, query-free url, attempt, status, durationMs and requestId, a W3C traceparent formatter and parser, and a Tracer hook that adapts to OpenTelemetry or any logger without a dependency.
// @versions    >=1.70
// @source      [1] https://www.w3.org/TR/trace-context/
// @quote       [1] "The traceparent HTTP header field identifies the incoming request in a tracing system."
// @source      [2] https://doc.rust-lang.org/std/panic/fn.catch_unwind.html
// @quote       [2] "Invokes a closure, capturing the cause of an unwinding panic if one occurs."
// @retrieved   2026-12-08
// @tests       tests/observe.rs
// @requirement SDKL-OBS-001
// @requirement SDKL-OBS-002

pub const REQUEST_START: &str = "request.start";
pub const REQUEST_RETRY: &str = "request.retry";
pub const REQUEST_END: &str = "request.end";
pub const REQUEST_ERROR: &str = "request.error";

const TRACE_ID_LENGTH: usize = 32;
const SPAN_ID_LENGTH: usize = 16;
const FLAGS_LENGTH: usize = 2;
const SAMPLED_FLAG: u8 = 1;
const PARTS: usize = 4;

/// What a span learns when its call finishes. `status` and `request_id` are None without a response, `error` is None unless the call failed.
#[derive(Clone, Debug, PartialEq)]
pub struct SpanResult {
    pub status: Option<u16>,
    pub request_id: Option<String>,
    pub attempts: u32,
    pub duration_ms: i64,
    pub error: Option<String>,
}

/// One traced call.
pub trait Span {
    /// Sent as the traceparent header when it is Some.
    fn traceparent(&self) -> Option<String> {
        None
    }

    fn end(&self, result: &SpanResult);
}

/// Starts a span per call; adapts to OpenTelemetry (a span builder with the attributes) or to a logger.
pub trait Tracer: Send + Sync {
    fn start_span(&self, name: &str, attributes: &Json) -> Box<dyn Span>;
}

/// The parts of a traceparent header.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Traceparent {
    pub trace_id: String,
    pub span_id: String,
    pub sampled: bool,
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{:02x}", byte)).collect()
}

fn random_id(length: usize) -> String {
    let bytes = super::lang::random_bytes();
    let text = hex(&bytes[..length / 2]);
    if text.bytes().all(|digit| digit == b'0') {
        format!("{}1", &text[..length - 1])
    } else {
        text
    }
}

/// A random 32-hex-digit trace id that is not all zeros.
pub fn new_trace_id() -> String {
    random_id(TRACE_ID_LENGTH)
}

/// A random 16-hex-digit span id that is not all zeros.
pub fn new_span_id() -> String {
    random_id(SPAN_ID_LENGTH)
}

fn is_lower_hex(text: &str) -> bool {
    !text.is_empty() && text.bytes().all(|digit| digit.is_ascii_digit() || (b'a'..=b'f').contains(&digit))
}

fn is_id(value: &str, length: usize) -> bool {
    value.len() == length && is_lower_hex(value) && value.bytes().any(|digit| digit != b'0')
}

/// "00-<trace id>-<span id>-<flags>"; the ids must be lower-case hex of the right length and not all zeros.
pub fn format_traceparent(trace_id: &str, span_id: &str, sampled: bool) -> Result<String, String> {
    if !is_id(trace_id, TRACE_ID_LENGTH) {
        return Err("trace id must be 32 lower-case hex digits and not all zeros".to_string());
    }
    if !is_id(span_id, SPAN_ID_LENGTH) {
        return Err("span id must be 16 lower-case hex digits and not all zeros".to_string());
    }
    Ok(format!("00-{}-{}-{}", trace_id, span_id, if sampled { "01" } else { "00" }))
}

/// A new sampled traceparent with random ids.
pub fn new_traceparent() -> String {
    format!("00-{}-{}-01", new_trace_id(), new_span_id())
}

/// Reads a traceparent header; None when it is malformed (so a caller starts a new trace).
pub fn parse_traceparent(value: &str) -> Option<Traceparent> {
    let parts: Vec<&str> = value.trim().split('-').collect();
    if parts.len() < PARTS {
        return None;
    }
    let (version, trace_id, span_id, flags) = (parts[0], parts[1], parts[2], parts[3]);
    if version.len() != FLAGS_LENGTH || !is_lower_hex(version) || version == "ff" {
        return None;
    }
    if version == "00" && parts.len() != PARTS {
        return None;
    }
    if !is_id(trace_id, TRACE_ID_LENGTH) || !is_id(span_id, SPAN_ID_LENGTH) || flags.len() != FLAGS_LENGTH || !is_lower_hex(flags) {
        return None;
    }
    let bits = u8::from_str_radix(flags, 16).ok()?;
    Some(Traceparent { trace_id: trace_id.to_string(), span_id: span_id.to_string(), sampled: bits & SAMPLED_FLAG == SAMPLED_FLAG })
}

/// A URL without its query string and fragment: both can carry credentials.
pub fn safe_url(url: &str) -> &str {
    match url.find(['?', '#']) {
        Some(cut) => &url[..cut],
        None => url,
    }
}

/// A listener that writes every event to `log(level, name, fields)`: "error" for request.error, "warn" for request.retry, else "info".
pub fn log_listener(log: impl Fn(&str, &str, &Json) + Send + Sync + 'static) -> EventListener {
    Arc::new(move |name, fields| {
        let level = match name {
            REQUEST_ERROR => "error",
            REQUEST_RETRY => "warn",
            _ => "info",
        };
        log(level, name, fields);
    })
}

/// Reports the lifecycle of one call to the listeners and the tracer; neither can break the call.
pub struct CallObserver<'a> {
    listeners: &'a [EventListener],
    clock: &'a dyn Clock,
    operation: &'a OperationInfo,
    started_at: i64,
    span: Option<Box<dyn Span>>,
    request: Request,
    attempts: Cell<u32>,
    previous: RefCell<Vec<(&'static str, Json)>>,
}

fn report(listeners: &[EventListener], event: &str, cause: &(dyn std::any::Any + Send)) {
    emit(listeners, LISTENER_ERROR, &Json::object(vec![("event", Json::str(event)), ("error", Json::String(panic_text(cause)))]));
}

/// Starts observing one call: emits request.start and asks the tracer for a span.
pub fn observe_call<'a>(listeners: &'a [EventListener], clock: &'a dyn Clock, tracer: Option<&Arc<dyn Tracer>>, operation: &'a OperationInfo, first: Request) -> CallObserver<'a> {
    let mut span = None;
    if let Some(tracer) = tracer {
        let attributes = Json::object(vec![
            ("http.request.method", Json::str(&operation.method)),
            ("url.full", Json::str(safe_url(&first.url))),
            ("sdkloom.operation", Json::str(&operation.name)),
            ("sdkloom.path", Json::str(&operation.path)),
        ]);
        match catch_unwind(AssertUnwindSafe(|| tracer.start_span(&format!("{} {}", operation.method, operation.path), &attributes))) {
            Ok(started) => span = Some(started),
            Err(cause) => report(listeners, "tracer.startSpan", cause.as_ref()),
        }
    }
    let mut request = first;
    if let Some(started) = &span {
        match catch_unwind(AssertUnwindSafe(|| started.traceparent())) {
            Ok(Some(parent)) if request.header("traceparent").is_none() => request = request.with_header("traceparent", &parent),
            Ok(_) => {}
            Err(cause) => report(listeners, "tracer.traceparent", cause.as_ref()),
        }
    }
    let observer = CallObserver { listeners, clock, operation, started_at: clock.now(), span, request, attempts: Cell::new(0), previous: RefCell::new(Vec::new()) };
    emit(listeners, REQUEST_START, &observer.base(&observer.request, 1));
    observer
}

impl<'a> CallObserver<'a> {
    /// The request, with a traceparent header when the tracer's span has one and the request has none.
    pub fn request(&self) -> Request {
        self.request.clone()
    }

    fn base(&self, request: &Request, attempt: u32) -> Json {
        Json::object(vec![
            ("operation", Json::str(&self.operation.name)),
            ("method", Json::str(&self.operation.method)),
            ("path", Json::str(&self.operation.path)),
            ("url", Json::str(safe_url(&request.url))),
            ("attempt", Json::int(i64::from(attempt))),
        ])
    }

    /// Counts transport attempts; every attempt after the first reports request.retry.
    pub fn attempt(&self, send: Next, request: Request) -> Result<Response, Error> {
        self.attempts.set(self.attempts.get() + 1);
        let attempt = self.attempts.get();
        let previous = self.previous.replace(Vec::new());
        if attempt > 1 {
            let mut fields = self.base(&request, attempt);
            for (name, value) in previous {
                fields.set(name, value);
            }
            emit(self.listeners, REQUEST_RETRY, &fields);
        }
        let result = send(request);
        *self.previous.borrow_mut() = match &result {
            Ok(response) => vec![("status", Json::int(i64::from(response.status)))],
            Err(error) => vec![("error", Json::String(error.to_string()))],
        };
        result
    }

    fn finish(&self, event: &str, extra: Vec<(&'static str, Json)>, result: SpanResult) {
        let mut fields = self.base(&self.request, result.attempts);
        for (name, value) in extra {
            fields.set(name, value);
        }
        fields.set("durationMs", Json::int(result.duration_ms));
        emit(self.listeners, event, &fields);
        if let Some(span) = &self.span {
            if let Err(cause) = catch_unwind(AssertUnwindSafe(|| span.end(&result))) {
                report(self.listeners, "tracer.end", cause.as_ref());
            }
        }
    }

    /// The final response was a 2xx.
    pub fn ok(&self, response: &Response) {
        let request_id = request_id_of(response);
        let mut extra = vec![("status", Json::int(i64::from(response.status)))];
        if let Some(id) = &request_id {
            extra.push(("requestId", Json::str(id)));
        }
        let result = SpanResult { status: Some(response.status), request_id, attempts: self.attempts.get(), duration_ms: self.clock.now() - self.started_at, error: None };
        self.finish(REQUEST_END, extra, result);
    }

    /// The call failed: an HTTP error for a non-2xx response, or any error returned on the way.
    pub fn fail(&self, error: &Error) {
        let message = error.to_string();
        let mut extra = Vec::new();
        let (status, request_id) = match error.api() {
            Some(api) => (Some(api.status), api.request_id.clone()),
            None => (None, None),
        };
        if let Some(status) = status {
            extra.push(("status", Json::int(i64::from(status))));
        }
        if let Some(id) = &request_id {
            extra.push(("requestId", Json::str(id)));
        }
        extra.push(("error", Json::str(&message)));
        let result = SpanResult { status, request_id, attempts: self.attempts.get(), duration_ms: self.clock.now() - self.started_at, error: Some(message) };
        self.finish(REQUEST_ERROR, extra, result);
    }
}

// @end
