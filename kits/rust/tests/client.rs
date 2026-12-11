// @requirement SDKL-ERR-001
// @requirement SDKL-VERSION-001
// @requirement SDKL-PIPE-001
// @requirement SDKL-PIPE-002
// @requirement SDKL-JSON-002
// @requirement SDKL-HTTP-007
// @requirement SDKL-HTTP-008
// @requirement SDKL-HTTP-010
use sdkruntime::runtime::context::{emit, LISTENER_ERROR};
use sdkruntime::runtime::*;
use std::collections::HashMap;
use std::sync::{Arc, Mutex};

fn not_found(status: u16, body: Json, response: Response) -> Error {
    Error::api_error("NotFound", status, body, response)
}

static GET_ITEM: OperationSpec = OperationSpec { name: "getItem", method: "GET", path: "/v1/items/{id}", body: None, result: Some(Kind::Json), errors: &[(404, not_found)], uses: &[], since: None, content_type: None, accept: None };

fn runtime(transport: Arc<MockTransport>, middleware: Vec<MiddlewareEntry>) -> Runtime {
    let clock: Arc<dyn Clock> = FakeClock::new(0);
    Runtime {
        base_url: "https://api.test".into(),
        transport,
        clock: clock.clone(),
        state: Arc::new(State::new(clock)),
        middleware,
        registry: HashMap::new(),
        user_middleware: vec![],
        listeners: vec![],
        timeout_ms: None,
        retry: RetryPolicy::default(),
        max_redirects: 5,
        allowed_pagination_origins: vec![],
        sdk: SdkInfo { name: "acme".into(), version: "1.0.0".into(), language: "rust".into() },
        api_version: None,
        tracer: None,
    }
}

#[test]
fn a_call_sends_url_headers_and_body() {
    let transport = MockTransport::new();
    transport.route("POST", "/v1/items/{id}", None).reply_json(201, &Json::object(vec![("ok", Json::Bool(true))]));
    let spec = OperationSpec { name: "putItem", method: "POST", path: "/v1/items/{id}", body: Some(Kind::Json), result: Some(Kind::Json), errors: &[], uses: &[], since: None, content_type: None, accept: None };
    let args = Args { path: vec![("id", Json::str("a 1"))], query: vec![("expand", Json::Array(vec![Json::str("x"), Json::str("y")]))], headers: vec![("x-trace", Json::str("t1")), ("x-none", Json::Null)], body: Some(r#"{"name":"ş"}"#.as_bytes().to_vec()) };
    let options = CallOptions { headers: vec![("x-extra".into(), "e".into())], ..CallOptions::default() };

    let response = call(&runtime(transport.clone(), vec![]), &spec, args, &options).unwrap();

    assert_eq!(response.status, 201);
    let sent = &transport.calls()[0];
    assert_eq!(sent.url, "https://api.test/v1/items/a%201?expand=x&expand=y");
    assert_eq!(sent.body.as_deref(), Some(r#"{"name":"ş"}"#.as_bytes()));
    for (name, want) in [("accept", "application/json"), ("content-type", "application/json"), ("x-trace", "t1"), ("x-extra", "e")] {
        assert_eq!(sent.header(name).as_deref(), Some(want), "{}", name);
    }
    assert_eq!(sent.header("x-none"), None);
}

#[test]
fn statuses_become_declared_or_generic_errors() {
    let transport = MockTransport::new();
    transport.route("GET", "/v1/items/{id}", Some(Arc::new(|r: &Request| r.url.ends_with("/missing")))).reply_json(404, &Json::object(vec![("message", Json::str("no"))]));
    transport.route("GET", "/v1/items/{id}", Some(Arc::new(|r: &Request| r.url.ends_with("/down")))).reply(503, b"down".to_vec(), vec![("X-Request-Id".into(), "req_1".into())]);
    let rt = runtime(transport, vec![]);

    let missing = call(&rt, &GET_ITEM, Args { path: vec![("id", Json::str("missing"))], ..Args::default() }, &CallOptions::default()).unwrap_err();
    assert!(missing.is("NotFound"));
    let api = missing.api().unwrap();
    assert_eq!((api.status, api.body.get("message").cloned(), api.retryable()), (404, Some(Json::str("no")), false));
    let down = call(&rt, &GET_ITEM, Args { path: vec![("id", Json::str("down"))], ..Args::default() }, &CallOptions::default()).unwrap_err();
    let api = down.api().unwrap();
    assert_eq!((down.name(), &api.body, api.retryable(), api.request_id.as_deref()), ("ApiError", &Json::str("down"), true, Some("req_1")));
}

fn tag(request: Request, next: Next, ctx: &Context) -> Result<Response, Error> {
    let label = sdkruntime::runtime::lang::to_string(&ctx.config("label"))?;
    next(request.with_header(&format!("x-{}", label), &format!("{}:{}:{}", label, ctx.operation.name, ctx.sdk.language)))
}

fn retry(request: Request, next: Next, ctx: &Context) -> Result<Response, Error> {
    let response = next(request.clone())?;
    if response.status == 503 {
        ctx.clock.sleep(100);
        ctx.emit("retry", Json::object(vec![("attempt", Json::int(1))]));
        return next(request);
    }
    Ok(response)
}

#[test]
fn middleware_runs_in_order_with_config_and_context() {
    let transport = MockTransport::new();
    transport.route("GET", "/v1/items/{id}", None).reply(503, vec![], vec![]).reply(200, b"{}".to_vec(), vec![]);
    let events = Arc::new(Mutex::new(Vec::new()));
    let seen = events.clone();
    let config = |label: &str| vec![("label".to_string(), Json::str(label))];
    let mut rt = runtime(transport.clone(), vec![entry("sdk", tag, config("sdk")), entry("retry", retry, vec![])]);
    rt.registry.insert("op".into(), entry("op", tag, config("op")));
    rt.user_middleware = vec![entry("user", tag, config("user"))];
    rt.listeners = vec![Arc::new(move |name: &str, _: &Json| seen.lock().unwrap().push(name.to_string()))];
    static WITH_OP: OperationSpec = OperationSpec { name: "getItem", method: "GET", path: "/v1/items/{id}", body: None, result: Some(Kind::Json), errors: &[], uses: &["op"], since: None, content_type: None, accept: None };

    let response = call(&rt, &WITH_OP, Args { path: vec![("id", Json::str("1"))], ..Args::default() }, &CallOptions::default()).unwrap();

    assert_eq!(response.status, 200);
    let second = &transport.calls()[1];
    assert_eq!((second.header("x-sdk").as_deref(), second.header("x-op").as_deref(), second.header("x-user").as_deref()), (Some("sdk:getItem:rust"), Some("op:getItem:rust"), Some("user:getItem:rust")));
    assert_eq!((rt.clock.now(), events.lock().unwrap().clone()), (100, ["request.start", "retry", "request.retry", "request.end"].iter().map(|name| name.to_string()).collect::<Vec<_>>()));
}

#[test]
fn listeners_that_panic_are_reported_not_propagated() {
    let seen = Arc::new(Mutex::new(Vec::new()));
    let log = seen.clone();
    let listeners: Vec<EventListener> = vec![
        Arc::new(|name: &str, _: &Json| {
            if name != LISTENER_ERROR {
                panic!("boom")
            }
        }),
        Arc::new(move |name: &str, fields: &Json| log.lock().unwrap().push(format!("{} {}", name, sdkruntime::runtime::lang::js_str(&fields.get("error").cloned().unwrap_or(Json::Null))))),
    ];
    let hook = std::panic::take_hook();
    std::panic::set_hook(Box::new(|_| {}));
    emit(&listeners, "http.request", &Json::Object(vec![]));
    std::panic::set_hook(hook);
    assert_eq!(seen.lock().unwrap().clone(), vec!["http.request null".to_string(), "sdkloom.listener_error boom".to_string()]);
}

#[test]
fn state_is_shared_between_threads_and_expires() {
    let clock = FakeClock::new(0);
    let state = Arc::new(State::new(clock.clone()));
    let threads: Vec<_> = (0..8).map(|i| {
        let state = state.clone();
        std::thread::spawn(move || {
            state.set("k", Json::int(i), None);
            let _ = state.get("k");
        })
    }).collect();
    threads.into_iter().for_each(|thread| thread.join().unwrap());
    state.set("token", Json::str("t"), Some(1000));
    clock.advance(999);
    assert_eq!(state.get("token"), Json::str("t"));
    clock.advance(1);
    assert_eq!(state.get("token"), Json::Null);
}

#[test]
fn an_operation_newer_than_the_pinned_api_version_is_refused_and_unknown_versions_too() {
    use sdkruntime::runtime::ApiVersion;
    let version = ApiVersion { header: "api-version".into(), value: "2024-06-20".into(), values: vec!["2024-06-20".into(), "2025-01-01".into()] };
    assert!(version.check("getOrder", Some("2024-06-20")).is_ok());
    assert!(version.check("getOrder", None).is_ok());
    assert_eq!(version.check("refundOrder", Some("2025-01-01")).unwrap_err().to_string(), "refundOrder needs API version 2025-01-01 or later; this client uses 2024-06-20");
    assert_eq!(ApiVersion { value: "1999".into(), ..version }.check("getOrder", None).unwrap_err().name(), "ArgumentError");
}

fn send(spec: &OperationSpec, args: Args) -> Request {
    let transport = MockTransport::new();
    transport.route(spec.method, spec.path, None).reply(204, Vec::new(), Vec::new());
    call(&runtime(transport.clone(), vec![]), spec, args, &CallOptions::default()).unwrap();
    transport.calls().remove(0)
}

fn spec(method: &'static str, body: Option<Kind>, result: Option<Kind>, content_type: Option<&'static str>, accept: Option<&'static str>) -> OperationSpec {
    OperationSpec { name: "op", method, path: "/op", body, result, errors: &[], uses: &[], since: None, content_type, accept }
}

#[test]
fn a_form_body_is_sent_urlencoded() {
    let sent = send(&spec("POST", Some(Kind::Form), None, None, None), Args { body: Some(b"grant_type=x+y".to_vec()), ..Args::default() });

    assert_eq!(sent.header("content-type").as_deref(), Some("application/x-www-form-urlencoded"));
}

#[test]
fn content_type_and_accept_replace_the_defaults() {
    let json = send(&spec("POST", Some(Kind::Json), Some(Kind::Json), Some("application/merge-patch+json"), Some("application/vnd.api+json")), Args { body: Some(b"{}".to_vec()), ..Args::default() });
    let bytes = send(&spec("POST", Some(Kind::Bytes), None, Some("image/png"), None), Args { body: Some(b"1".to_vec()), ..Args::default() });
    let text = send(&spec("GET", None, Some(Kind::Text), None, Some("text/csv")), Args::default());

    assert_eq!(json.header("content-type").as_deref(), Some("application/merge-patch+json"));
    assert_eq!(json.header("accept").as_deref(), Some("application/vnd.api+json"));
    assert_eq!(bytes.header("content-type").as_deref(), Some("image/png"));
    assert_eq!(text.header("accept").as_deref(), Some("text/csv"));
}

#[test]
fn no_content_is_a_204_a_205_or_an_empty_body() {
    assert!(client::no_content(&Response::new(204, vec![], b"x".to_vec())));
    assert!(client::no_content(&Response::new(205, vec![], b"x".to_vec())));
    assert!(client::no_content(&Response::new(200, vec![], vec![])));
    assert!(!client::no_content(&Response::new(200, vec![], b"x".to_vec())));
    match client::no_body_error(&Response::new(204, vec![], vec![])) {
        Error::Decode(error) => assert_eq!(error.message, "expected a JSON body, got none (status 204)"),
        other => panic!("{:?}", other),
    }
}
