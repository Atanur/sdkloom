// @requirement SDKL-HTTP-012
use sdkruntime::runtime::headers::{parse_bool, parse_decimal, parse_integer, parse_number, parse_text, read_header, require_header};
use sdkruntime::runtime::*;

fn response(headers: &[(&str, &str)]) -> Response {
    Response::new(200, headers.iter().map(|(name, value)| (name.to_string(), value.to_string())).collect(), Vec::new())
}

#[test]
fn converts_headers_case_insensitively() {
    let response = response(&[("ETag", "\"v1\""), ("X-RateLimit-Remaining", "41"), ("x-ratio", "0.5"), ("x-cached", "true"), ("x-price", "10.50")]);

    assert_eq!(require_header(&response, "etag", parse_text).unwrap(), "\"v1\"");
    assert_eq!(read_header(&response, "X-RATELIMIT-REMAINING", parse_integer).unwrap(), Some(41));
    assert_eq!(read_header(&response, "x-ratio", parse_number).unwrap(), Some(0.5));
    assert_eq!(read_header(&response, "x-cached", parse_bool).unwrap(), Some(true));
    assert_eq!(read_header(&response, "x-price", parse_decimal).unwrap(), Some(Decimal("10.50".into())));
}

#[test]
fn an_absent_optional_header_is_none_and_a_required_one_is_a_decode_error() {
    let response = response(&[]);

    assert_eq!(read_header(&response, "x-left", parse_integer).unwrap(), None);
    match require_header(&response, "x-left", parse_integer) {
        Err(Error::Decode(error)) => assert_eq!((error.path.as_str(), error.message.as_str()), ("header x-left", "the response has no such header")),
        other => panic!("{:?}", other),
    }
}

#[test]
fn text_that_does_not_convert_is_a_decode_error() {
    assert!(parse_integer("many", "p").is_err());
    assert!(parse_number("fast", "p").is_err());
    assert!(parse_bool("yes", "p").is_err());
    assert!(parse_decimal("ten", "p").is_err());
}
