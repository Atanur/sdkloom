// @requirement SDKL-HTTP-001
// @requirement SDKL-HTTP-002
// @requirement SDKL-HTTP-003
use sdkruntime::runtime::http::build_url;
use sdkruntime::runtime::{Decimal, Json, Request, Response, ToJson};

#[test]
fn headers_are_case_insensitive_and_requests_values() {
    let original = Request::new("GET", "https://a.test").with_header("Accept", "a");
    let changed = original.with_header("accept", "b").with_url("https://b.test");
    assert_eq!(changed.header("ACCEPT").as_deref(), Some("b"));
    assert_eq!(changed.headers.len(), 1);
    assert_eq!(original.header("accept").as_deref(), Some("a"));
    assert_eq!(changed.without_header("Accept").header("accept"), None);
}

#[test]
fn urls_are_built_like_the_typescript_kit() {
    let url = build_url("https://api.test/v1/", "/orders/{id}/items", &[("id", Json::str("a b/c"))], &[("expand", Json::Array(vec![Json::str("x"), Json::str("y")])), ("skip", Json::Null), ("flag", Json::Bool(true))]).unwrap();
    assert_eq!(url, "https://api.test/v1/orders/a%20b%2Fc/items?expand=x&expand=y&flag=true");
    let url = build_url("https://a.test", "/p/{v}", &[("v", Json::str("!'()*~-_."))], &[("q", Json::str("a b*~!"))]).unwrap();
    assert_eq!(url, "https://a.test/p/!'()*~-_.?q=a+b*%7E%21");
    let url = build_url("https://a.test", "/n/{id}", &[("id", Json::int(7))], &[("x", 1.5.to_json()), ("y", 2.0.to_json()), ("z", 1e-7.to_json()), ("w", 1e23.to_json()), ("d", Decimal::new("1000").to_json())]).unwrap();
    assert_eq!(url, "https://a.test/n/7?x=1.5&y=2&z=1e-7&w=1e%2B23&d=1000");
    assert!(build_url("https://a.test", "/x/{id}", &[], &[]).unwrap_err().to_string().contains("missing path parameter id"));
}

#[test]
fn responses_read_as_text_and_json_any_number_of_times() {
    let response = Response::new(200, vec![("Content-Type".into(), "application/json".into())], br#"{"a":1}"#.to_vec());
    assert_eq!(response.json().unwrap(), response.json().unwrap());
    assert_eq!(response.text(), r#"{"a":1}"#);
    assert_eq!(response.header("content-type").as_deref(), Some("application/json"));
    assert_eq!(Response::new(204, vec![], vec![]).json().unwrap(), Json::Null);
}

#[test]
fn a_path_parameter_of_dots_is_refused() {
    for value in [".", ".."] {
        let error = build_url("https://a.test", "/f/{id}", &[("id", Json::str(value))], &[]).unwrap_err();
        assert_eq!(error.name(), "ArgumentError");
    }
    assert_eq!(build_url("https://a.test", "/f/{id}", &[("id", Json::str("a..b"))], &[]).unwrap(), "https://a.test/f/a..b");
}
