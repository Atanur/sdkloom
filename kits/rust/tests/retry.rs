// @requirement SDKL-RETRY-001
// @requirement SDKL-RETRY-002
// @requirement SDKL-RETRY-003
// @requirement SDKL-ERR-004
// @requirement SDKL-CALL-001
// @requirement SDKL-LIFE-002
use sdkruntime::runtime::errors::retryable_status;
use sdkruntime::runtime::retry::{delay_ms, parse_http_date, retry_after_ms, send_with_retry, with_cancellation};
use sdkruntime::runtime::*;
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

static GET_ITEM: OperationSpec = OperationSpec { name: "getItem", method: "GET", path: "/items/{id}", body: None, result: Some(Kind::Json), errors: &[], uses: &[], since: None, content_type: None, accept: None };
static POST_ITEM: OperationSpec = OperationSpec { name: "postItem", method: "POST", path: "/items", body: None, result: Some(Kind::Json), errors: &[], uses: &[], since: None, content_type: None, accept: None };

/// Wed, 21 Oct 2015 07:28:00 GMT
const DATE_MS: i64 = 1_445_412_480_000;
const DATE: &str = "Wed, 21 Oct 2015 07:28:00 GMT";

fn runtime(transport: Arc<MockTransport>, clock: Arc<FakeClock>, retry: RetryPolicy) -> Runtime {
    let shared: Arc<dyn Clock> = clock;
    Runtime {
        base_url: "https://api.test".into(),
        transport,
        clock: shared.clone(),
        state: Arc::new(State::new(shared)),
        middleware: vec![],
        registry: HashMap::new(),
        user_middleware: vec![],
        listeners: vec![],
        timeout_ms: None,
        retry,
        max_redirects: 5,
        allowed_pagination_origins: vec![],
        sdk: SdkInfo { name: "acme".into(), version: "1.0.0".into(), language: "rust".into() },
        api_version: None,
        tracer: None,
    }
}

fn policy(max_retries: u32) -> RetryPolicy {
    RetryPolicy { max_retries, initial_delay_ms: 100, jitter: false, ..RetryPolicy::default() }
}

fn get(runtime: &Runtime, options: &CallOptions) -> Result<Response, Error> {
    call(runtime, &GET_ITEM, Args { path: vec![("id", Json::str("i1"))], ..Args::default() }, options)
}

fn post(runtime: &Runtime, options: &CallOptions) -> Result<Response, Error> {
    call(runtime, &POST_ITEM, Args::default(), options)
}

fn ok() -> Json {
    Json::object(vec![("id", Json::str("i1"))])
}

#[test]
fn the_default_policy_does_not_retry() {
    let transport = MockTransport::new();
    transport.route("GET", "/items/{id}", None).reply(503, vec![], vec![]).reply_json(200, &ok());
    let rt = runtime(transport.clone(), FakeClock::new(0), RetryPolicy::default());

    let error = get(&rt, &CallOptions::default()).unwrap_err();

    assert_eq!(error.api().unwrap().status, 503);
    assert_eq!(transport.calls().len(), 1);
    assert_eq!(RetryPolicy::default(), RetryPolicy { max_retries: 0, initial_delay_ms: 500, max_delay_ms: 30_000, jitter: true, retry_non_idempotent: false, idempotency_header: "Idempotency-Key".into(), auto_idempotency_key: false });
}

#[test]
fn a_503_get_is_retried_after_the_backoff_on_the_clients_clock() {
    let transport = MockTransport::new();
    transport.route("GET", "/items/{id}", None).reply(503, vec![], vec![]).reply(503, vec![], vec![]).reply_json(200, &ok());
    let clock = FakeClock::new(1000);
    let rt = runtime(transport.clone(), clock.clone(), policy(3));

    let response = get(&rt, &CallOptions::default()).unwrap();

    assert_eq!(response.status, 200);
    assert_eq!(transport.calls().len(), 3);
    // 100 ms, then 200 ms.
    assert_eq!(clock.now(), 1300);
}

#[test]
fn it_gives_up_after_max_retries_with_the_last_error() {
    let transport = MockTransport::new();
    transport.route("GET", "/items/{id}", None).reply(500, vec![], vec![]);
    let clock = FakeClock::new(0);
    let rt = runtime(transport.clone(), clock.clone(), policy(2));

    let error = get(&rt, &CallOptions::default()).unwrap_err();

    assert_eq!(error.api().unwrap().status, 500);
    assert_eq!(transport.calls().len(), 3);
    assert_eq!(clock.now(), 300);
}

#[test]
fn the_backoff_is_capped_and_jitter_scales_it_into_half_to_full() {
    let capped = RetryPolicy { max_delay_ms: 250, ..policy(9) };
    assert_eq!([1, 2, 3, 4, 40].map(|n| delay_ms(&capped, n, None, 0)), [100, 200, 250, 250, 250]);
    let jittered = RetryPolicy { jitter: true, ..policy(9) };
    for _ in 0..200 {
        let wait = delay_ms(&jittered, 2, None, 0);
        assert!((100..200).contains(&wait), "{}", wait);
    }
}

#[test]
fn a_408_is_retryable_and_a_404_is_not() {
    let transport = MockTransport::new();
    transport.route("GET", "/items/{id}", None).reply(408, vec![], vec![]).reply_json(200, &ok());
    let rt = runtime(transport.clone(), FakeClock::new(0), policy(1));
    assert_eq!(get(&rt, &CallOptions::default()).unwrap().status, 200);
    assert_eq!(transport.calls().len(), 2);

    let missing = MockTransport::new();
    missing.route("GET", "/items/{id}", None).reply(404, vec![], vec![]).reply_json(200, &ok());
    let rt = runtime(missing.clone(), FakeClock::new(0), policy(3));
    assert_eq!(get(&rt, &CallOptions::default()).unwrap_err().api().unwrap().status, 404);
    assert_eq!(missing.calls().len(), 1);

    assert!([408, 429, 500, 503, 599].iter().all(|status| retryable_status(*status)));
    assert!([200, 301, 400, 404, 499].iter().all(|status| !retryable_status(*status)));
}

#[test]
fn transport_errors_retry_for_network_and_timeout_but_never_for_a_cancellation() {
    for (reason, attempts) in [("network", 2), ("timeout", 2), ("cancelled", 1)] {
        let transport = MockTransport::new();
        transport.route("GET", "/items/{id}", None).reply_error(Error::transport(reason, "boom")).reply_json(200, &ok());
        let rt = runtime(transport.clone(), FakeClock::new(0), policy(2));

        let outcome = get(&rt, &CallOptions::default());

        assert_eq!(transport.calls().len(), attempts, "{}", reason);
        assert_eq!(outcome.is_ok(), attempts == 2, "{}", reason);
    }
    assert!(TransportError { reason: "network".into(), cause: String::new() }.retryable());
    assert!(TransportError { reason: "timeout".into(), cause: String::new() }.retryable());
    assert!(!TransportError { reason: "cancelled".into(), cause: String::new() }.retryable());
}

#[test]
fn retry_after_in_seconds_replaces_the_backoff_and_is_capped() {
    let transport = MockTransport::new();
    transport.route("GET", "/items/{id}", None).reply(429, vec![], vec![("Retry-After".into(), "2".into())]).reply_json(200, &ok());
    let clock = FakeClock::new(0);
    let rt = runtime(transport, clock.clone(), RetryPolicy { max_delay_ms: 30_000, ..policy(1) });
    get(&rt, &CallOptions::default()).unwrap();
    assert_eq!(clock.now(), 2000);

    let transport = MockTransport::new();
    transport.route("GET", "/items/{id}", None).reply(429, vec![], vec![("retry-after".into(), "120".into())]).reply_json(200, &ok());
    let clock = FakeClock::new(0);
    let rt = runtime(transport, clock.clone(), RetryPolicy { max_delay_ms: 5000, ..policy(1) });
    get(&rt, &CallOptions::default()).unwrap();
    assert_eq!(clock.now(), 5000);
}

#[test]
fn retry_after_as_an_http_date_is_compared_with_the_clock() {
    let transport = MockTransport::new();
    transport.route("GET", "/items/{id}", None).reply(503, vec![], vec![("Retry-After".into(), DATE.into())]).reply_json(200, &ok());
    let clock = FakeClock::new(DATE_MS - 3000);
    let rt = runtime(transport, clock.clone(), policy(1));
    get(&rt, &CallOptions::default()).unwrap();
    assert_eq!(clock.now(), DATE_MS);

    // A date in the past waits 0 ms; the 100 ms backoff is not used either.
    let transport = MockTransport::new();
    transport.route("GET", "/items/{id}", None).reply(503, vec![], vec![("Retry-After".into(), DATE.into())]).reply_json(200, &ok());
    let clock = FakeClock::new(DATE_MS + 60_000);
    let rt = runtime(transport, clock.clone(), policy(1));
    get(&rt, &CallOptions::default()).unwrap();
    assert_eq!(clock.now(), DATE_MS + 60_000);
}

#[test]
fn an_unreadable_retry_after_is_ignored() {
    let transport = MockTransport::new();
    transport.route("GET", "/items/{id}", None).reply(503, vec![], vec![("Retry-After".into(), "soon".into())]).reply_json(200, &ok());
    let clock = FakeClock::new(0);
    let rt = runtime(transport, clock.clone(), policy(1));
    get(&rt, &CallOptions::default()).unwrap();
    assert_eq!(clock.now(), 100);
}

#[test]
fn http_dates_and_retry_after_values_are_read_by_hand() {
    assert_eq!(parse_http_date(DATE), Some(DATE_MS));
    assert_eq!(parse_http_date("Thu, 01 Jan 1970 00:00:00 GMT"), Some(0));
    assert_eq!(parse_http_date("Sun, 29 Feb 2004 12:30:15 GMT"), Some(1_078_057_815_000));
    assert_eq!(parse_http_date("Wed, 21 Oct 2015 07:28:00 PST"), None);
    assert_eq!(parse_http_date("21 Oct 2015 07:28:00 GMT"), None);
    assert_eq!(parse_http_date("Wed, 32 Oct 2015 07:28:00 GMT"), None);
    assert_eq!(parse_http_date("Wed, 21 Foo 2015 07:28:00 GMT"), None);
    assert_eq!(retry_after_ms("0", 5), Some(0));
    assert_eq!(retry_after_ms(" 7 ", 5), Some(7000));
    assert_eq!(retry_after_ms(DATE, DATE_MS - 1500), Some(1500));
    assert_eq!(retry_after_ms(DATE, DATE_MS + 1500), Some(0));
    assert_eq!(retry_after_ms("-3", 0), None);
    assert_eq!(retry_after_ms("1.5", 0), None);
    assert_eq!(retry_after_ms("", 0), None);
}

#[test]
fn a_post_without_a_key_is_not_repeated_unless_the_policy_allows_it() {
    let transport = MockTransport::new();
    transport.route("POST", "/items", None).reply(503, vec![], vec![]).reply_json(200, &ok());
    let rt = runtime(transport.clone(), FakeClock::new(0), policy(2));
    assert_eq!(post(&rt, &CallOptions::default()).unwrap_err().api().unwrap().status, 503);
    assert_eq!(transport.calls().len(), 1);

    let allowed = RetryPolicy { retry_non_idempotent: true, ..policy(2) };
    let rt = runtime(transport.clone(), FakeClock::new(0), allowed);
    // The mock's route keeps counting: its first answer was used already, so the next one is the 200.
    assert_eq!(post(&rt, &CallOptions::default()).unwrap().status, 200);
}

#[test]
fn a_post_with_a_call_key_is_repeated_with_the_same_key_on_every_attempt() {
    let transport = MockTransport::new();
    transport.route("POST", "/items", None).reply(503, vec![], vec![]).reply(503, vec![], vec![]).reply_json(200, &ok());
    let rt = runtime(transport.clone(), FakeClock::new(0), policy(3));
    let options = CallOptions { idempotency_key: Some("key-1".into()), ..CallOptions::default() };

    assert_eq!(post(&rt, &options).unwrap().status, 200);

    let sent = transport.calls();
    assert_eq!(sent.len(), 3);
    assert!(sent.iter().all(|request| request.header("idempotency-key").as_deref() == Some("key-1")));
}

#[test]
fn a_custom_idempotency_header_is_used_for_the_key() {
    let transport = MockTransport::new();
    transport.route("PATCH", "/items", None).reply(500, vec![], vec![]).reply_json(200, &ok());
    let spec = OperationSpec { name: "patchItem", method: "PATCH", path: "/items", ..clone_spec() };
    let rt = runtime(transport.clone(), FakeClock::new(0), RetryPolicy { idempotency_header: "X-Request-Key".into(), ..policy(1) });
    let options = CallOptions { idempotency_key: Some("k".into()), ..CallOptions::default() };

    assert_eq!(call(&rt, &spec, Args::default(), &options).unwrap().status, 200);

    assert!(transport.calls().iter().all(|request| request.header("x-request-key").as_deref() == Some("k") && request.header("idempotency-key").is_none()));
}

fn clone_spec() -> OperationSpec {
    OperationSpec { name: "", method: "", path: "", body: None, result: Some(Kind::Json), errors: &[], uses: &[], since: None, content_type: None, accept: None }
}

#[test]
fn an_automatic_key_is_one_uuid_for_all_attempts_and_only_for_post_and_patch() {
    let transport = MockTransport::new();
    transport.route("POST", "/items", None).reply(503, vec![], vec![]).reply(503, vec![], vec![]).reply_json(200, &ok());
    transport.route("GET", "/items/{id}", None).reply_json(200, &ok());
    let rt = runtime(transport.clone(), FakeClock::new(0), RetryPolicy { auto_idempotency_key: true, ..policy(3) });

    assert_eq!(post(&rt, &CallOptions::default()).unwrap().status, 200);
    get(&rt, &CallOptions::default()).unwrap();

    let sent = transport.calls();
    let keys: Vec<String> = sent[..3].iter().map(|request| request.header("idempotency-key").unwrap()).collect();
    assert_eq!(keys[0], keys[1]);
    assert_eq!(keys[1], keys[2]);
    assert_eq!(keys[0].len(), 36);
    assert_eq!(keys[0].as_bytes()[14], b'4');
    assert_eq!(sent[3].header("idempotency-key"), None);
}

#[test]
fn a_call_policy_replaces_the_clients_policy() {
    let transport = MockTransport::new();
    transport.route("GET", "/items/{id}", None).reply(503, vec![], vec![]).reply_json(200, &ok());
    let rt = runtime(transport.clone(), FakeClock::new(0), RetryPolicy::default());
    let options = CallOptions { retry: Some(policy(1)), ..CallOptions::default() };

    assert_eq!(get(&rt, &options).unwrap().status, 200);

    assert_eq!(transport.calls().len(), 2);
}

#[test]
fn retries_run_after_middleware_once_and_each_extra_attempt_is_a_retry_event() {
    let transport = MockTransport::new();
    transport.route("GET", "/items/{id}", None).reply(503, vec![], vec![]).reply_json(200, &ok());
    let events: Arc<Mutex<Vec<(String, Json)>>> = Arc::new(Mutex::new(vec![]));
    let log = events.clone();
    let seen = Arc::new(AtomicUsize::new(0));
    let counter = seen.clone();
    let mut rt = runtime(transport, FakeClock::new(0), policy(2));
    rt.listeners = vec![Arc::new(move |name: &str, fields: &Json| log.lock().unwrap().push((name.to_string(), fields.clone())))];
    rt.middleware = vec![MiddlewareEntry { name: "count".into(), run: Arc::new(move |request, next, _ctx| {
        counter.fetch_add(1, Ordering::SeqCst);
        next(request)
    }) }];

    get(&rt, &CallOptions::default()).unwrap();

    assert_eq!(seen.load(Ordering::SeqCst), 1);
    let names: Vec<String> = events.lock().unwrap().iter().map(|(name, _)| name.clone()).collect();
    assert_eq!(names, ["request.start", "request.retry", "request.end"]);
    let end = events.lock().unwrap()[2].1.clone();
    assert_eq!(end.get("attempt"), Some(&Json::int(2)));
}

#[test]
fn middleware_sees_the_calls_timeout() {
    let transport = MockTransport::new();
    transport.route("GET", "/items/{id}", None).reply_json(200, &ok());
    let seen: Arc<Mutex<Vec<Option<i64>>>> = Arc::new(Mutex::new(vec![]));
    let log = seen.clone();
    let mut rt = runtime(transport, FakeClock::new(0), RetryPolicy::default());
    rt.user_middleware = vec![MiddlewareEntry { name: "watch".into(), run: Arc::new(move |request, next, ctx| {
        log.lock().unwrap().push(ctx.timeout_ms);
        next(request)
    }) }];

    get(&rt, &CallOptions { timeout_ms: Some(1234), ..CallOptions::default() }).unwrap();
    get(&rt, &CallOptions::default()).unwrap();
    rt.timeout_ms = Some(60_000);
    get(&rt, &CallOptions::default()).unwrap();

    assert_eq!(*seen.lock().unwrap(), vec![Some(1234), None, Some(60_000)]);
}

#[test]
fn a_cancelled_call_stops_waiting_and_is_not_retried() {
    struct Sleeper(FakeClock);
    impl Clock for Sleeper {
        fn now(&self) -> i64 {
            self.0.now()
        }
        fn sleep(&self, ms: i64) {
            self.0.advance(ms);
            std::thread::sleep(std::time::Duration::from_millis(ms.min(30) as u64));
        }
    }
    let clock = Sleeper(FakeClock::default());
    let flag = Arc::new(AtomicBool::new(false));
    let attempts = Arc::new(AtomicUsize::new(0));
    let (count, trip) = (attempts.clone(), flag.clone());
    let attempt = move |_request: Request| -> Result<Response, Error> {
        count.fetch_add(1, Ordering::SeqCst);
        trip.store(true, Ordering::SeqCst);
        Ok(Response::new(503, vec![], vec![]))
    };

    let outcome = with_cancellation(flag, || send_with_retry(&policy(5), &clock, Request::new("GET", "https://api.test/x"), &attempt));

    assert_eq!(attempts.load(Ordering::SeqCst), 1);
    match outcome {
        Err(Error::Transport(failure)) => assert_eq!(failure.reason, "cancelled"),
        other => panic!("expected a cancellation, got {:?}", other),
    }
}
