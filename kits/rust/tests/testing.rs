// @requirement SDKL-MOCK-001
// @requirement SDKL-MOCK-002
use sdkruntime::runtime::models::{as_string, required};
use sdkruntime::runtime::*;
use std::sync::Arc;

fn get(transport: &MockTransport, url: &str) -> Result<Response, Error> {
    transport.send(&Request::new("GET", url), &SendOptions::default())
}

#[test]
fn routes_match_path_templates_and_record_calls() {
    let transport = MockTransport::new();
    let route = transport.route("GET", "/orders/{id}", None);
    route.reply_json(200, &Json::object(vec![("id", Json::str("1"))]));
    assert_eq!(get(&transport, "https://a.test/orders/42?x=1").unwrap().text(), r#"{"id":"1"}"#);
    assert_eq!(route.calls().len(), 1);
    assert!(get(&transport, "https://a.test/orders/42/items").unwrap_err().to_string().contains("no mock for GET /orders/42/items"));
}

fn decode(value: &Json, path: &str) -> Result<Json, DecodeError> {
    required(value, "id", path, as_string)?;
    Ok(value.clone())
}

fn encode(value: &Json) -> Json {
    value.clone()
}

#[test]
fn operation_mocks_check_values_and_answer_in_order() {
    let transport = MockTransport::new();
    let mock = OperationMock::new("getOrder", transport.route("GET", "/orders/{id}", None), Some(decode), Some(encode));
    mock.fails(404, Some(Json::object(vec![("message", Json::str("no"))]))).then().raises(Error::transport("network", "down")).then().returns(Json::object(vec![("id", Json::str("1"))]));

    assert_eq!(get(&transport, "https://a.test/orders/1").unwrap().status, 404);
    assert!(matches!(get(&transport, "https://a.test/orders/1"), Err(Error::Transport(_))));
    assert_eq!(get(&transport, "https://a.test/orders/1").unwrap().text(), r#"{"id":"1"}"#);
    assert_eq!(get(&transport, "https://a.test/orders/1").unwrap().text(), r#"{"id":"1"}"#);
    assert_eq!(mock.calls().len(), 4);
    let refused = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        mock.returns(Json::object(vec![("name", Json::str("x"))]));
    }));
    assert!(refused.is_err(), "a value that does not decode is refused");
}

#[test]
fn when_narrows_a_mock_to_matching_requests() {
    let transport = MockTransport::new();
    let mock = OperationMock::new("who", transport.route("GET", "/who/{id}", None), None, Some(encode));
    mock.returns(Json::object(vec![("who", Json::str("anyone"))]));
    mock.when(|request: &Request| request.url.ends_with("/vip")).returns(Json::object(vec![("who", Json::str("vip"))]));
    assert_eq!(get(&transport, "https://a.test/who/vip").unwrap().text(), r#"{"who":"vip"}"#);
    assert_eq!(get(&transport, "https://a.test/who/x").unwrap().text(), r#"{"who":"anyone"}"#);
}

#[test]
fn bytes_and_the_fake_clock() {
    let transport = MockTransport::new();
    OperationMock::<Vec<u8>>::new("download", transport.route("GET", "/f", None), None, None).returns_bytes(vec![1, 2]);
    assert_eq!(get(&transport, "https://a.test/f").unwrap().body, vec![1, 2]);
    let clock = FakeClock::new(5);
    clock.sleep(10);
    clock.advance(1);
    assert_eq!(clock.now(), 16);
    let _shared: Arc<dyn Clock> = clock;
}

#[test]
fn a_route_with_answers_beats_a_later_one_without() {
    let transport = MockTransport::new();
    transport.route("GET", "/users/me", None).reply(200, Vec::new(), Vec::new());
    let by_id = transport.route("GET", "/users/{id}", None);

    assert_eq!(get(&transport, "http://a.test/users/me").unwrap().status, 200);
    assert!(get(&transport, "http://a.test/users/7").unwrap_err().to_string().contains("has no answer"));
    by_id.reply(204, Vec::new(), Vec::new());
    assert_eq!(get(&transport, "http://a.test/users/me").unwrap().status, 204);
}

#[test]
fn a_reserved_placeholder_spans_segments_in_urls_and_routes() {
    let transport = MockTransport::new();
    transport.route("GET", "/files/{+path}/meta", None).reply(200, Vec::new(), Vec::new());
    assert_eq!(get(&transport, "https://a.test/files/a/b/meta").unwrap().status, 200);
    assert!(get(&transport, "https://a.test/files/meta").is_err());
    let url = sdkruntime::runtime::http::build_url("https://a.test", "/files/{+path}", &[("path", sdkruntime::runtime::Json::str("docs/a b/\u{e7}.txt"))], &[]).unwrap();
    assert_eq!(url, "https://a.test/files/docs/a%20b/%C3%A7.txt");
    assert!(sdkruntime::runtime::http::build_url("https://a.test", "/files/{+path}", &[("path", sdkruntime::runtime::Json::str("docs/../secret"))], &[]).is_err());
}

#[test]
fn a_text_mock_answers_the_text_as_text_plain_and_returns_nothing_as_an_empty_success() {
    let transport = MockTransport::new();
    let export: OperationMock<String> = OperationMock::new("export", transport.route("GET", "/export", None), None, None);
    export.returns_text("id,name\r\n");
    let latest: OperationMock<String> = OperationMock::new("latest", transport.route("GET", "/latest", None), None, None);
    latest.returns_nothing();

    let text = get(&transport, "https://a.test/export").unwrap();
    let none = get(&transport, "https://a.test/latest").unwrap();

    assert_eq!(text.text(), "id,name\r\n");
    assert_eq!(text.header("content-type").as_deref(), Some("text/plain; charset=utf-8"));
    assert!(none.body.is_empty());
}
