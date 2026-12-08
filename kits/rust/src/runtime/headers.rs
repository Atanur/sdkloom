// sdkloom Rust kit: typed response headers.

use super::errors::{DecodeError, Error};
use super::http::Response;
use super::models::Decimal;

// @block       http.response-headers
// @summary     Reads a response header an operation declares: matched case-insensitively, converted to the declared type (text, integer, number, bool or decimal), absent when an optional one is not sent; a required header that is missing or does not convert is a DecodeError.
// @versions    >=1.70
// @source      [1] https://www.rfc-editor.org/rfc/rfc9110#section-5.1
// @quote       [1] "Field names are case-insensitive"
// @retrieved   2026-12-08
// @tests       tests/headers.rs
// @requirement SDKL-HTTP-012

/// Converts the text of a header found at path (`header <name>`).
pub type HeaderParser<T> = fn(&str, &str) -> Result<T, DecodeError>;

/// The header named wire converted by parse; None when the response does not carry it.
pub fn read_header<T>(response: &Response, wire: &str, parse: HeaderParser<T>) -> Result<Option<T>, Error> {
    match response.header(wire) {
        None => Ok(None),
        Some(text) => parse(&text, &format!("header {}", wire)).map(Some).map_err(Error::Decode),
    }
}

/// Like read_header for a required header: a response without it is a DecodeError.
pub fn require_header<T>(response: &Response, wire: &str, parse: HeaderParser<T>) -> Result<T, Error> {
    read_header(response, wire, parse)?.ok_or_else(|| Error::Decode(DecodeError::new(&format!("header {}", wire), "the response has no such header")))
}

fn mismatch(path: &str, expected: &str, text: &str) -> DecodeError {
    DecodeError::new(path, &format!("expected {}, got {:?}", expected, text))
}

pub fn parse_text(text: &str, _path: &str) -> Result<String, DecodeError> {
    Ok(text.to_string())
}

pub fn parse_integer(text: &str, path: &str) -> Result<i64, DecodeError> {
    text.parse::<i64>().map_err(|_| mismatch(path, "an integer", text))
}

pub fn parse_number(text: &str, path: &str) -> Result<f64, DecodeError> {
    text.trim().parse::<f64>().map_err(|_| mismatch(path, "a number", text))
}

pub fn parse_bool(text: &str, path: &str) -> Result<bool, DecodeError> {
    match text {
        "true" => Ok(true),
        "false" => Ok(false),
        _ => Err(mismatch(path, "true or false", text)),
    }
}

pub fn parse_decimal(text: &str, path: &str) -> Result<Decimal, DecodeError> {
    super::models::as_decimal(&super::json::Json::String(text.to_string()), path)
}
// @end
