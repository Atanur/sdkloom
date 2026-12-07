// @requirement SDKL-HTTP-001
// @requirement SDKL-HTTP-003
// @requirement SDKL-ERR-001
use sdkruntime::runtime::{is_sensitive_header, redact_headers, CallOptions, Error, Json, Redacted, Request, Response};

const SENTINEL: &str = "sk_live_SENTINEL_9f2c";

fn credentials() -> Vec<(String, String)> {
    [
        ("Authorization", format!("Bearer {}", SENTINEL)),
        ("COOKIE", format!("sid={}", SENTINEL)),
        ("Set-Cookie", format!("sid={}", SENTINEL)),
        ("Proxy-Authorization", format!("Basic {}", SENTINEL)),
        ("X-API-KEY", SENTINEL.to_string()),
        ("Accept", "application/json".to_string()),
    ]
    .into_iter()
    .map(|(name, value)| (name.to_string(), value))
    .collect()
}

fn assert_hidden(what: &str, text: String) {
    assert!(!text.contains(SENTINEL), "{} leaks: {}", what, text);
    assert!(text.contains("[REDACTED]"), "{} does not say it redacted: {}", what, text);
    assert!(text.contains("application/json"), "{} lost a plain header: {}", what, text);
}

#[test]
fn redacted_debug_is_the_marker() {
    assert_eq!(format!("{:?}", Redacted), "[REDACTED]");
    assert_eq!(format!("{:?}", Some(Redacted)), "Some([REDACTED])");
}

#[test]
fn every_credential_header_is_redacted_whatever_its_case() {
    let redacted = redact_headers(&credentials());
    assert_eq!(redacted.iter().filter(|(_, value)| value == "[REDACTED]").count(), 5);
    assert_eq!(redacted.last().map(|(_, value)| value.as_str()), Some("application/json"));
    assert!(is_sensitive_header("x-api-key") && is_sensitive_header("PROXY-AUTHORIZATION"));
    assert!(!is_sensitive_header("Accept"));
}

#[test]
fn a_request_and_a_response_never_show_credentials() {
    let mut request = Request::new("GET", "https://a.test/x").with_body(Some(SENTINEL.as_bytes().to_vec()));
    request.headers = credentials();
    let mut response = Response::new(401, Vec::new(), SENTINEL.as_bytes().to_vec());
    response.headers = credentials();

    assert_hidden("request", format!("{:?}", request));
    assert_hidden("request pretty", format!("{:#?}", request));
    assert_hidden("response", format!("{:?}", response));
    assert!(format!("{:?}", request).contains("21 bytes"));
    assert_eq!(request.header("authorization").as_deref(), Some(format!("Bearer {}", SENTINEL).as_str()));
}

#[test]
fn call_options_never_show_credential_headers() {
    let options = CallOptions { headers: credentials(), ..CallOptions::default() };
    assert_hidden("call options", format!("{:?}", options));
}

#[test]
fn an_error_never_shows_the_credentials_of_its_response() {
    let mut response = Response::new(401, Vec::new(), Vec::new());
    response.headers = credentials();
    let error = Error::api_error("ApiError", 401, Json::Null, response);

    for text in [format!("{}", error), format!("{:?}", error), format!("{:#?}", error)] {
        assert!(!text.contains(SENTINEL), "{}", text);
    }
    assert!(format!("{:?}", error).contains("[REDACTED]"));
}
