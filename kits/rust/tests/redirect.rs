// @requirement SDKL-HTTP-014
use sdkruntime::runtime::redirect::follow_redirects;
use sdkruntime::runtime::*;
use std::collections::HashMap;
use std::sync::{Arc, Mutex};

static GET_ITEM: OperationSpec = OperationSpec { name: "getItem", method: "GET", path: "/items/{id}", body: None, result: Some(Kind::Json), errors: &[], uses: &[], since: None, content_type: None, accept: None };
static POST_ITEM: OperationSpec = OperationSpec { name: "postItem", method: "POST", path: "/items", body: Some(Kind::Json), result: Some(Kind::Json), errors: &[], uses: &[], since: None, content_type: None, accept: None };

fn redirect(status: u16, location: &str) -> Response {
    Response::new(status, vec![("Location".into(), location.into())], vec![])
}

fn done() -> Response {
    Response::new(200, vec![("content-type".into(), "application/json".into())], b"{}".to_vec())
}

/// Answers with the scripted responses in order and records the requests.
fn scripted(answers: Vec<Response>) -> (impl Fn(Request) -> Result<Response, Error>, Arc<Mutex<Vec<Request>>>) {
    let sent = Arc::new(Mutex::new(Vec::new()));
    let log = sent.clone();
    let send = move |request: Request| {
        let mut sent = log.lock().unwrap();
        sent.push(request);
        Ok(answers[(sent.len() - 1).min(answers.len() - 1)].clone())
    };
    (send, sent)
}

fn urls(sent: &Arc<Mutex<Vec<Request>>>) -> Vec<String> {
    sent.lock().unwrap().iter().map(|request| request.url.clone()).collect()
}

fn credentials(url: &str) -> Request {
    Request::new("GET", url).with_header("Authorization", "Bearer t").with_header("COOKIE", "a=b").with_header("proxy-authorization", "Basic x").with_header("x-stamp", "s")
}

#[test]
fn resolves_references_like_rfc_3986_section_5_4() {
    let base = "http://a/b/c/d;p?q";
    for (reference, want) in [
        ("g:h", "g:h"),
        ("g", "http://a/b/c/g"),
        ("./g", "http://a/b/c/g"),
        ("g/", "http://a/b/c/g/"),
        ("/g", "http://a/g"),
        ("//g", "http://g"),
        ("?y", "http://a/b/c/d;p?y"),
        ("g?y", "http://a/b/c/g?y"),
        ("#s", "http://a/b/c/d;p?q#s"),
        ("g#s", "http://a/b/c/g#s"),
        ("g;x?y#s", "http://a/b/c/g;x?y#s"),
        ("", "http://a/b/c/d;p?q"),
        (".", "http://a/b/c/"),
        ("./", "http://a/b/c/"),
        ("..", "http://a/b/"),
        ("../g", "http://a/b/g"),
        ("../..", "http://a/"),
        ("../../g", "http://a/g"),
        ("../../../g", "http://a/g"),
        ("/./g", "http://a/g"),
        ("/../g", "http://a/g"),
        ("g.", "http://a/b/c/g."),
        ("./../g", "http://a/b/g"),
        ("g/./h", "http://a/b/c/g/h"),
        ("g/../h", "http://a/b/c/h"),
        ("https://other.test/x/../y", "https://other.test/y"),
    ] {
        assert_eq!(resolve_reference(base, reference), want, "{}", reference);
    }
    assert_eq!(resolve_reference("https://api.test", "/v2/items"), "https://api.test/v2/items");
    assert_eq!(resolve_reference("https://api.test", "items"), "https://api.test/items");
    assert_eq!(resolve_reference("https://api.test:8443/a/b", "//cdn.test/x"), "https://cdn.test/x");
}

#[test]
fn a_302_to_a_path_on_the_same_origin_is_followed_and_keeps_every_header() {
    let (send, sent) = scripted(vec![redirect(302, "/items/i2"), done()]);

    let response = follow_redirects(&send, credentials("https://api.test/items/i1"), 5).unwrap();

    assert_eq!(response.status, 200);
    assert_eq!(urls(&sent), ["https://api.test/items/i1", "https://api.test/items/i2"]);
    let second = sent.lock().unwrap()[1].clone();
    assert_eq!(second.header("authorization").as_deref(), Some("Bearer t"));
    assert_eq!(second.header("cookie").as_deref(), Some("a=b"));
    assert_eq!(second.header("x-stamp").as_deref(), Some("s"));
}

#[test]
fn a_default_port_written_out_is_the_same_origin() {
    let (send, sent) = scripted(vec![redirect(301, "HTTPS://API.test:443/next"), done()]);

    follow_redirects(&send, credentials("https://api.test/items"), 5).unwrap();

    assert_eq!(sent.lock().unwrap()[1].header("authorization").as_deref(), Some("Bearer t"));
}

#[test]
fn another_origin_loses_the_credentials_for_good() {
    let (send, sent) = scripted(vec![redirect(307, "https://cdn.test/x"), redirect(307, "https://api.test/back"), done()]);

    follow_redirects(&send, credentials("https://api.test/items"), 5).unwrap();

    let sent = sent.lock().unwrap();
    assert_eq!(sent.len(), 3);
    assert!(sent[0].header("authorization").is_some());
    for hop in &sent[1..] {
        assert_eq!((hop.header("authorization"), hop.header("cookie"), hop.header("proxy-authorization")), (None, None, None), "{}", hop.url);
        assert_eq!(hop.header("x-stamp").as_deref(), Some("s"));
    }
    // A different port is a different origin too.
    let (send, sent) = scripted(vec![redirect(302, "https://api.test:8443/x"), done()]);
    follow_redirects(&send, credentials("https://api.test/items"), 5).unwrap();
    assert_eq!(sent.lock().unwrap()[1].header("cookie"), None);
}

#[test]
fn https_is_never_redirected_to_http() {
    let (send, sent) = scripted(vec![redirect(302, "http://api.test/plain"), done()]);

    let response = follow_redirects(&send, credentials("https://api.test/items"), 5).unwrap();

    assert_eq!(response.status, 302);
    assert_eq!(sent.lock().unwrap().len(), 1);
    // The other way round is fine.
    let (send, sent) = scripted(vec![redirect(302, "https://api.test/secure"), done()]);
    assert_eq!(follow_redirects(&send, credentials("http://api.test/items"), 5).unwrap().status, 200);
    assert_eq!(sent.lock().unwrap().len(), 2);
}

#[test]
fn a_303_makes_a_get_without_body_content_type_or_length() {
    let (send, sent) = scripted(vec![redirect(303, "/done"), done()]);
    let request = Request::new("POST", "https://api.test/items").with_header("Content-Type", "application/json").with_header("content-length", "2").with_header("x-stamp", "s").with_body(Some(b"{}".to_vec()));

    follow_redirects(&send, request, 5).unwrap();

    let second = sent.lock().unwrap()[1].clone();
    assert_eq!((second.method.as_str(), second.body.clone()), ("GET", None));
    assert_eq!((second.header("content-type"), second.header("content-length")), (None, None));
    assert_eq!(second.header("x-stamp").as_deref(), Some("s"));
}

#[test]
fn a_301_or_302_turns_anything_but_get_and_head_into_a_get() {
    for (status, method, want) in [(301, "POST", "GET"), (302, "PUT", "GET"), (302, "DELETE", "GET"), (301, "GET", "GET"), (302, "HEAD", "HEAD")] {
        let (send, sent) = scripted(vec![redirect(status, "/n"), done()]);
        follow_redirects(&send, Request::new(method, "https://api.test/a").with_body(Some(b"x".to_vec())), 5).unwrap();
        assert_eq!(sent.lock().unwrap()[1].method, want, "{} {}", status, method);
    }
}

#[test]
fn a_307_and_a_308_keep_the_method_and_the_body() {
    for status in [307, 308] {
        let (send, sent) = scripted(vec![redirect(status, "/v2/items"), done()]);
        let request = Request::new("POST", "https://api.test/items").with_header("content-type", "application/json").with_body(Some(b"{\"a\":1}".to_vec()));

        follow_redirects(&send, request, 5).unwrap();

        let second = sent.lock().unwrap()[1].clone();
        assert_eq!((second.method.as_str(), second.url.as_str(), second.text()), ("POST", "https://api.test/v2/items", "{\"a\":1}".to_string()));
        assert_eq!(second.header("content-type").as_deref(), Some("application/json"));
    }
}

#[test]
fn the_limit_ends_with_the_last_redirect_and_zero_follows_none() {
    let (send, sent) = scripted(vec![redirect(302, "/loop")]);
    let response = follow_redirects(&send, Request::new("GET", "https://api.test/loop"), 3).unwrap();
    assert_eq!(response.status, 302);
    assert_eq!(sent.lock().unwrap().len(), 4);

    let (send, sent) = scripted(vec![redirect(302, "/elsewhere"), done()]);
    assert_eq!(follow_redirects(&send, Request::new("GET", "https://api.test/a"), 0).unwrap().status, 302);
    assert_eq!(sent.lock().unwrap().len(), 1);
}

#[test]
fn a_redirect_without_location_or_with_another_status_is_returned_as_it_is() {
    let (send, _) = scripted(vec![Response::new(302, vec![], vec![])]);
    assert_eq!(follow_redirects(&send, Request::new("GET", "https://api.test/a"), 5).unwrap().status, 302);
    let (send, _) = scripted(vec![Response::new(304, vec![("location".into(), "/x".into())], vec![])]);
    assert_eq!(follow_redirects(&send, Request::new("GET", "https://api.test/a"), 5).unwrap().status, 304);
}

fn runtime(transport: Arc<dyn Transport>, max_redirects: u32) -> Runtime {
    let clock: Arc<dyn Clock> = FakeClock::new(0);
    Runtime {
        base_url: "https://api.test".into(),
        transport,
        clock: clock.clone(),
        state: Arc::new(State::new(clock)),
        middleware: vec![],
        registry: HashMap::new(),
        user_middleware: vec![],
        listeners: vec![],
        timeout_ms: None,
        retry: RetryPolicy::default(),
        max_redirects,
        allowed_pagination_origins: vec![],
        sdk: SdkInfo { name: "acme".into(), version: "1.0.0".into(), language: "rust".into() },
        api_version: None,
        tracer: None,
    }
}

#[test]
fn the_client_follows_redirects_with_the_headers_middleware_added_and_counts_one_attempt() {
    let (send, sent) = scripted(vec![redirect(302, "/items/i2"), done()]);
    let transport: Arc<dyn Transport> = Arc::new(move |request: &Request, _: &SendOptions| send(request.clone()));
    let events: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(vec![]));
    let log = events.clone();
    let mut rt = runtime(transport, 5);
    rt.listeners = vec![Arc::new(move |name: &str, _: &Json| log.lock().unwrap().push(name.to_string()))];
    rt.user_middleware = vec![MiddlewareEntry { name: "stamp".into(), run: Arc::new(|request, next, _| next(request.with_header("x-stamp", "sdk"))) }];

    let response = call(&rt, &GET_ITEM, Args { path: vec![("id", Json::str("i1"))], ..Args::default() }, &CallOptions::default()).unwrap();

    assert_eq!(response.status, 200);
    assert_eq!(urls(&sent), ["https://api.test/items/i1", "https://api.test/items/i2"]);
    assert!(sent.lock().unwrap().iter().all(|request| request.header("x-stamp").as_deref() == Some("sdk")));
    assert_eq!(*events.lock().unwrap(), ["request.start", "request.end"]);
}

#[test]
fn at_the_limit_the_client_fails_with_the_redirect_as_an_api_error() {
    let (send, sent) = scripted(vec![redirect(302, "/loop")]);
    let transport: Arc<dyn Transport> = Arc::new(move |request: &Request, _: &SendOptions| send(request.clone()));
    let rt = runtime(transport, 2);

    let error = call(&rt, &POST_ITEM, Args { body: Some(b"{}".to_vec()), ..Args::default() }, &CallOptions::default()).unwrap_err();

    assert_eq!(error.api().unwrap().status, 302);
    assert_eq!(sent.lock().unwrap().len(), 3);
}
