// @requirement SDKL-OBS-001
// @requirement SDKL-OBS-002
// @requirement SDKL-OBS-003
// @requirement SDKL-ERR-002
// @requirement SDKL-ERR-003
use sdkruntime::runtime::errors::request_id_of;
use sdkruntime::runtime::observe::{log_listener, new_span_id, new_trace_id, safe_url};
use sdkruntime::runtime::*;
use std::collections::HashMap;
use std::error::Error as StdError;
use std::sync::{Arc, Mutex};

const TRACE_ID: &str = "0af7651916cd43dd8448eb211c80319c";
const SPAN_ID: &str = "b7ad6b7169203331";

static GET_ORDER: OperationSpec = OperationSpec { name: "getOrder", method: "GET", path: "/orders/{id}", body: None, result: Some(Kind::Json), errors: &[], uses: &[], since: None, content_type: None, accept: None };

type Seen = Arc<Mutex<Vec<(String, Json)>>>;

fn respond(status: u16, headers: &[(&str, &str)]) -> Response {
    Response::new(status, headers.iter().map(|(name, value)| (name.to_string(), value.to_string())).collect(), b"{}".to_vec())
}

fn runtime(transport: Arc<dyn Transport>, clock: Arc<dyn Clock>) -> (Runtime, Seen) {
    let seen: Seen = Arc::new(Mutex::new(Vec::new()));
    let sink = seen.clone();
    let runtime = Runtime {
        base_url: "https://api.test/v1".into(),
        transport,
        clock: clock.clone(),
        state: Arc::new(State::new(clock)),
        middleware: vec![],
        registry: HashMap::new(),
        user_middleware: vec![],
        listeners: vec![Arc::new(move |name: &str, fields: &Json| sink.lock().unwrap().push((name.to_string(), fields.clone())))],
        timeout_ms: None,
        retry: RetryPolicy::default(),
        max_redirects: 5,
        allowed_pagination_origins: vec![],
        sdk: SdkInfo { name: String::new(), version: String::new(), language: "rust".into() },
        api_version: None,
        tracer: None,
    };
    (runtime, seen)
}

fn run(runtime: &Runtime) -> Result<Response, Error> {
    let args = Args { path: vec![("id", Json::str("o1"))], query: vec![("key", Json::str("secret"))], ..Args::default() };
    call(runtime, &GET_ORDER, args, &CallOptions::default())
}

fn names(seen: &Seen) -> Vec<String> {
    seen.lock().unwrap().iter().map(|(name, _)| name.clone()).collect()
}

fn named(seen: &Seen, name: &str) -> Vec<Json> {
    seen.lock().unwrap().iter().filter(|(event, _)| event == name).map(|(_, fields)| fields.clone()).collect()
}

#[test]
fn a_successful_call_reports_start_and_end_with_request_id_and_duration() {
    let clock = FakeClock::new(100);
    let ticking = clock.clone();
    let transport = Arc::new(move |_: &Request, _: &SendOptions| {
        ticking.advance(42);
        Ok(respond(200, &[("X-Amzn-RequestId", "amz-1")]))
    });
    let (rt, seen) = runtime(transport, clock);

    run(&rt).unwrap();

    let base = vec![("operation", Json::str("getOrder")), ("method", Json::str("GET")), ("path", Json::str("/orders/{id}")), ("url", Json::str("https://api.test/v1/orders/o1"))];
    let with = |extra: Vec<(&str, Json)>| Json::object(base.iter().cloned().chain(extra).collect());
    assert_eq!(
        *seen.lock().unwrap(),
        vec![
            ("request.start".to_string(), with(vec![("attempt", Json::int(1))])),
            ("request.end".to_string(), with(vec![("attempt", Json::int(1)), ("status", Json::int(200)), ("requestId", Json::str("amz-1")), ("durationMs", Json::int(42))])),
        ]
    );
}

#[test]
fn a_non_2xx_response_reports_request_error() {
    let (rt, seen) = runtime(Arc::new(|_: &Request, _: &SendOptions| Ok(respond(503, &[("request-id", "r-9")]))), FakeClock::new(0));

    let error = run(&rt).unwrap_err();

    assert_eq!(error.to_string(), "ApiError: HTTP 503 (request id r-9)");
    assert_eq!(names(&seen), ["request.start", "request.error"]);
    let failed = &named(&seen, "request.error")[0];
    assert_eq!((failed.get("status"), failed.get("requestId"), failed.get("error")), (Some(&Json::int(503)), Some(&Json::str("r-9")), Some(&Json::str("ApiError: HTTP 503 (request id r-9)"))));
}

#[test]
fn a_transport_failure_reports_request_error_without_a_status() {
    let (rt, seen) = runtime(Arc::new(|_: &Request, _: &SendOptions| Err(Error::transport("network", "socket closed"))), FakeClock::new(0));

    assert_eq!(run(&rt).unwrap_err().name(), "TransportError");

    let failed = &named(&seen, "request.error")[0];
    assert!(failed.get("status").is_none());
    assert_eq!(failed.get("error"), Some(&Json::str("TransportError: request failed: network (socket closed)")));
}

fn retry(request: Request, next: Next, ctx: &Context) -> Result<Response, Error> {
    ctx.send(request.with_header("x-token", "1"))?;
    for _ in 0..3 {
        if let Ok(response) = next(request.clone()) {
            if response.status < 500 {
                return Ok(response);
            }
        }
    }
    Err(Error::thrown("gave up"))
}

#[test]
fn every_further_attempt_reports_request_retry_and_ctx_send_is_no_attempt() {
    let calls = Arc::new(Mutex::new(0));
    let counted = calls.clone();
    let transport = Arc::new(move |request: &Request, _: &SendOptions| {
        if request.header("x-token").is_some() {
            return Ok(respond(200, &[]));
        }
        let mut calls = counted.lock().unwrap();
        *calls += 1;
        match *calls {
            1 => Err(Error::transport("network", "reset")),
            2 => Ok(respond(500, &[])),
            _ => Ok(respond(200, &[])),
        }
    });
    let (mut rt, seen) = runtime(transport, FakeClock::new(0));
    rt.middleware = vec![entry("retry", retry, vec![])];

    run(&rt).unwrap();

    let retries = named(&seen, "request.retry");
    assert_eq!(retries.len(), 2);
    assert_eq!(retries[0].get("attempt"), Some(&Json::int(2)));
    assert_eq!(retries[0].get("error"), Some(&Json::str("TransportError: request failed: network (reset)")));
    assert_eq!((retries[1].get("attempt"), retries[1].get("status")), (Some(&Json::int(3)), Some(&Json::int(500))));
    assert_eq!(named(&seen, "request.end")[0].get("attempt"), Some(&Json::int(3)));
}

struct Recording {
    traceparent: Option<String>,
    fail_start: bool,
    fail_end: bool,
    started: Mutex<Vec<(String, Json)>>,
    ended: Arc<Mutex<Vec<SpanResult>>>,
}

struct RecordingSpan {
    traceparent: Option<String>,
    fail_end: bool,
    ended: Arc<Mutex<Vec<SpanResult>>>,
}

impl Tracer for Recording {
    fn start_span(&self, name: &str, attributes: &Json) -> Box<dyn Span> {
        if self.fail_start {
            panic!("no collector");
        }
        self.started.lock().unwrap().push((name.to_string(), attributes.clone()));
        Box::new(RecordingSpan { traceparent: self.traceparent.clone(), fail_end: self.fail_end, ended: self.ended.clone() })
    }
}

impl Span for RecordingSpan {
    fn traceparent(&self) -> Option<String> {
        self.traceparent.clone()
    }

    fn end(&self, result: &SpanResult) {
        if self.fail_end {
            panic!("end failed");
        }
        self.ended.lock().unwrap().push(result.clone());
    }
}

fn tracer(traceparent: Option<String>, fail_start: bool, fail_end: bool) -> Arc<Recording> {
    Arc::new(Recording { traceparent, fail_start, fail_end, started: Mutex::new(vec![]), ended: Arc::new(Mutex::new(vec![])) })
}

#[test]
fn the_span_traceparent_is_sent_and_the_span_ends_with_the_result() {
    let sent = Arc::new(Mutex::new(Vec::new()));
    let record = sent.clone();
    let transport = Arc::new(move |request: &Request, _: &SendOptions| {
        record.lock().unwrap().push(request.header("traceparent"));
        Ok(respond(200, &[]))
    });
    let (mut rt, _) = runtime(transport, FakeClock::new(0));
    let recording = tracer(Some(format_traceparent(TRACE_ID, SPAN_ID, true).unwrap()), false, false);
    rt.tracer = Some(recording.clone());

    run(&rt).unwrap();

    assert_eq!(*sent.lock().unwrap(), vec![Some(format!("00-{}-{}-01", TRACE_ID, SPAN_ID))]);
    let started = recording.started.lock().unwrap();
    assert_eq!(started[0].0, "GET /orders/{id}");
    assert_eq!(started[0].1.get("url.full"), Some(&Json::str("https://api.test/v1/orders/o1")));
    assert_eq!(started[0].1.get("sdkloom.operation"), Some(&Json::str("getOrder")));
    assert_eq!(*recording.ended.lock().unwrap(), vec![SpanResult { status: Some(200), request_id: None, attempts: 1, duration_ms: 0, error: None }]);
}

#[test]
fn a_failed_call_ends_the_span_with_the_error() {
    let (mut rt, _) = runtime(Arc::new(|_: &Request, _: &SendOptions| Ok(respond(404, &[("x-request-id", "r1")]))), FakeClock::new(0));
    let recording = tracer(None, false, false);
    rt.tracer = Some(recording.clone());

    assert!(run(&rt).is_err());

    let ended = recording.ended.lock().unwrap();
    assert_eq!((ended[0].status, ended[0].request_id.as_deref(), ended[0].error.as_deref()), (Some(404), Some("r1"), Some("ApiError: HTTP 404 (request id r1)")));
}

#[test]
fn a_traceparent_the_caller_set_is_kept_and_a_tracer_that_panics_never_breaks_the_call() {
    let sent = Arc::new(Mutex::new(Vec::new()));
    let record = sent.clone();
    let transport = Arc::new(move |request: &Request, _: &SendOptions| {
        record.lock().unwrap().push(request.header("traceparent"));
        Ok(respond(200, &[]))
    });
    let mine = "00-11111111111111111111111111111111-2222222222222222-00";
    let (mut rt, _) = runtime(transport.clone(), FakeClock::new(0));
    rt.tracer = Some(tracer(Some(new_traceparent()), false, false));
    let options = CallOptions { headers: vec![("traceparent".into(), mine.into())], ..CallOptions::default() };
    call(&rt, &GET_ORDER, Args { path: vec![("id", Json::str("o1"))], ..Args::default() }, &options).unwrap();
    assert_eq!(*sent.lock().unwrap(), vec![Some(mine.to_string())]);

    let (mut broken, seen) = runtime(transport.clone(), FakeClock::new(0));
    broken.tracer = Some(tracer(None, true, false));
    run(&broken).unwrap();
    let (mut ending, seen_end) = runtime(transport, FakeClock::new(0));
    ending.tracer = Some(tracer(None, false, true));
    run(&ending).unwrap();
    assert_eq!(named(&seen, LISTENER_ERROR_NAME)[0].get("event"), Some(&Json::str("tracer.startSpan")));
    assert_eq!(named(&seen, LISTENER_ERROR_NAME)[0].get("error"), Some(&Json::str("no collector")));
    assert_eq!(named(&seen_end, LISTENER_ERROR_NAME)[0].get("event"), Some(&Json::str("tracer.end")));
}

const LISTENER_ERROR_NAME: &str = "sdkloom.listener_error";

struct PanickingSpan;

impl Span for PanickingSpan {
    fn traceparent(&self) -> Option<String> {
        panic!("no traceparent")
    }

    fn end(&self, _: &SpanResult) {}
}

struct PanickingTracer;

impl Tracer for PanickingTracer {
    fn start_span(&self, _: &str, _: &Json) -> Box<dyn Span> {
        Box::new(PanickingSpan)
    }
}

#[test]
fn a_span_that_panics_on_its_traceparent_still_sends_the_request() {
    let (mut rt, seen) = runtime(Arc::new(|_: &Request, _: &SendOptions| Ok(respond(200, &[]))), FakeClock::new(0));
    rt.tracer = Some(Arc::new(PanickingTracer));

    run(&rt).unwrap();

    assert_eq!(named(&seen, LISTENER_ERROR_NAME)[0].get("event"), Some(&Json::str("tracer.traceparent")));
}

#[test]
fn traceparent_is_formatted_and_parsed_the_w3c_way() {
    assert_eq!(format_traceparent(TRACE_ID, SPAN_ID, false).unwrap(), format!("00-{}-{}-00", TRACE_ID, SPAN_ID));
    let parsed = parse_traceparent(&format!("00-{}-{}-01", TRACE_ID, SPAN_ID)).unwrap();
    assert_eq!((parsed.trace_id.as_str(), parsed.span_id.as_str(), parsed.sampled), (TRACE_ID, SPAN_ID, true));
    assert!(!parse_traceparent(&format!("00-{}-{}-00", TRACE_ID, SPAN_ID)).unwrap().sampled);
    assert!(parse_traceparent(&format!("01-{}-{}-01-extra", TRACE_ID, SPAN_ID)).is_some());
    let zeros32 = "0".repeat(32);
    let bad = [
        String::new(),
        "garbage".to_string(),
        format!("ff-{}-{}-01", TRACE_ID, SPAN_ID),
        format!("00-{}-{}-01-extra", TRACE_ID, SPAN_ID),
        format!("00-{}-{}-01", zeros32, SPAN_ID),
        format!("00-{}-{}-01", TRACE_ID, "0".repeat(16)),
        format!("00-{}-{}-01", TRACE_ID.to_uppercase(), SPAN_ID),
        format!("00-{}-{}-01", &TRACE_ID[2..], SPAN_ID),
        format!("00-{}-{}-1", TRACE_ID, SPAN_ID),
    ];
    for value in &bad {
        assert!(parse_traceparent(value).is_none(), "{}", value);
    }
    assert!(format_traceparent("zz", SPAN_ID, true).unwrap_err().contains("trace id"));
    assert!(format_traceparent(TRACE_ID, &"0".repeat(16), true).unwrap_err().contains("span id"));
    assert_eq!((new_trace_id().len(), new_span_id().len()), (32, 16));
    assert_ne!(new_trace_id(), new_trace_id());
    assert!(parse_traceparent(&new_traceparent()).is_some());
}

#[test]
fn urls_lose_query_and_fragment_and_log_listener_maps_levels() {
    assert_eq!(safe_url("https://a.test/x?key=secret#top"), "https://a.test/x");
    assert_eq!(safe_url("https://a.test/x#top?x"), "https://a.test/x");
    assert_eq!(safe_url("https://a.test/x"), "https://a.test/x");
    let lines = Arc::new(Mutex::new(Vec::new()));
    let sink = lines.clone();
    let listener = log_listener(move |level, name, _| sink.lock().unwrap().push(format!("{} {}", level, name)));
    for name in ["request.start", "request.retry", "request.error", "request.end"] {
        listener(name, &Json::Null);
    }
    assert_eq!(*lines.lock().unwrap(), ["info request.start", "warn request.retry", "error request.error", "info request.end"]);
}

#[test]
fn the_request_id_is_the_first_of_the_three_headers_in_any_letter_case() {
    let id = |headers: &[(&str, &str)]| request_id_of(&respond(500, headers));
    assert_eq!(id(&[("X-Amzn-RequestId", "c"), ("Request-Id", "b"), ("X-Request-ID", "a")]).as_deref(), Some("a"));
    assert_eq!(id(&[("X-Amzn-RequestId", "c"), ("Request-Id", "b")]).as_deref(), Some("b"));
    assert_eq!(id(&[("x-amzn-requestid", "c")]).as_deref(), Some("c"));
    assert_eq!(id(&[("x-request-id", ""), ("request-id", "b")]).as_deref(), Some("b"));
    assert_eq!(id(&[]), None);
    assert_eq!(Error::api_error("ApiError", 500, Json::Null, respond(500, &[])).to_string(), "ApiError: HTTP 500");
    assert_eq!(Error::api_error("NotFound", 404, Json::Null, respond(404, &[("x-request-id", "r1")])).to_string(), "NotFound: HTTP 404 (request id r1)");
}

#[test]
fn error_source_reports_the_inner_error_and_errors_stay_clone_debug_and_comparable() {
    let api = Error::api_error("NotFound", 404, Json::Null, respond(404, &[("x-request-id", "r1")]));
    let source = api.source().expect("an HTTP error has a source");
    assert_eq!(source.to_string(), "NotFound: HTTP 404 (request id r1)");
    assert!(source.downcast_ref::<ApiError>().is_some());

    let transport = Error::transport("timeout", "deadline");
    assert_eq!(transport.source().unwrap().to_string(), "TransportError: request failed: timeout (deadline)");
    assert!(transport.source().unwrap().downcast_ref::<TransportError>().is_some());
    assert_eq!(Error::transport("network", "").to_string(), "TransportError: request failed: network");

    let decode = Error::from(DecodeError::new("$.id", "expected a string"));
    assert_eq!(decode.source().unwrap().to_string(), "$.id: expected a string");
    assert!(decode.source().unwrap().downcast_ref::<DecodeError>().is_some());

    for plain in [Error::thrown("x"), Error::Argument("x".into()), Error::WebhookSignature("x".into()), Error::WaitTimeout("x".into())] {
        assert!(plain.source().is_none());
        assert_eq!(plain.clone(), plain);
        assert!(!format!("{:?}", plain).is_empty());
    }
    assert_eq!(api.clone(), api);

    let boxed: Box<dyn StdError> = Box::new(api);
    assert_eq!(boxed.source().unwrap().to_string(), "NotFound: HTTP 404 (request id r1)");
}

#[test]
fn every_listener_hears_every_event_in_order() {
    let (mut rt, first) = runtime(Arc::new(|_: &Request, _: &SendOptions| Ok(respond(200, &[]))), FakeClock::new(0));
    let second: Seen = Arc::new(Mutex::new(Vec::new()));
    let sink = second.clone();
    rt.listeners.push(Arc::new(move |name: &str, fields: &Json| sink.lock().unwrap().push((name.to_string(), fields.clone()))));

    run(&rt).unwrap();

    assert_eq!(names(&first), ["request.start", "request.end"]);
    assert_eq!(names(&second), names(&first));
}
