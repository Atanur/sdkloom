// sdkloom Rust kit: JavaScript semantics that transpiled middleware relies on.

use super::errors::Error;
use super::http::path_segment;
use super::json::{number_string, Json};

// @block       lang.js
// @summary     String(value), Number(text), btoa(text), encodeURIComponent(text), ===, /, **, the % remainder, error.message and JSON field reads with JavaScript's results, so transpiled middleware behaves like its TypeScript source.
// @versions    >=1.70
// @source      [1] https://tc39.es/ecma262/multipage/ecmascript-data-types-and-values.html#sec-numeric-types-number-tostring
// @quote       [1] "The abstract operation Number::toString takes arguments x (a Number) and radix (an integer in the inclusive interval from 2 to 36) and returns a String."
// @source      [2] https://tc39.es/ecma262/multipage/abstract-operations.html#sec-stringtonumber
// @quote       [2] "The abstract operation StringToNumber specifies how to convert a String value to a Number value, using the following grammar."
// @source      [3] https://tc39.es/ecma262/multipage/ecmascript-data-types-and-values.html#sec-numeric-types-number-remainder
// @quote       [3] "The sign of the result is the sign of the dividend."
// @source      [4] https://developer.mozilla.org/en-US/docs/Web/API/Window/btoa
// @quote       [4] "The string contained a character that did not fit in a single byte."
// @retrieved   2026-12-05
// @tests       tests/lang.rs
// @requirement SDKL-XPILE-001

impl From<i64> for Json {
    fn from(value: i64) -> Json {
        Json::int(value)
    }
}

impl From<f64> for Json {
    /// A non-finite number keeps its text ("NaN", "Infinity") so String() still prints it.
    fn from(value: f64) -> Json {
        Json::Number(number_string(value))
    }
}

impl From<bool> for Json {
    fn from(value: bool) -> Json {
        Json::Bool(value)
    }
}

impl From<&str> for Json {
    fn from(value: &str) -> Json {
        Json::String(value.to_string())
    }
}

impl From<String> for Json {
    fn from(value: String) -> Json {
        Json::String(value)
    }
}

impl From<Vec<Json>> for Json {
    fn from(value: Vec<Json>) -> Json {
        Json::Array(value)
    }
}

impl From<Option<String>> for Json {
    fn from(value: Option<String>) -> Json {
        value.map(Json::String).unwrap_or(Json::Null)
    }
}

/// String(value). Absent values (null) become "null", arrays join with commas, objects are "[object Object]".
pub fn js_str(value: &Json) -> String {
    match value {
        Json::Null => "null".to_string(),
        Json::Bool(flag) => flag.to_string(),
        Json::String(text) => text.clone(),
        Json::Number(text) => match text.parse::<i64>() {
            Ok(integer) if !text.contains(['.', 'e', 'E']) => integer.to_string(),
            _ => match text.parse::<f64>() {
                Ok(number) => number_string(number),
                Err(_) => text.clone(),
            },
        },
        Json::Array(items) => items.iter().map(|item| if item.is_null() { String::new() } else { js_str(item) }).collect::<Vec<_>>().join(","),
        Json::Object(_) => "[object Object]".to_string(),
    }
}

/// What String.prototype.trim removes: white space and line terminators, including no-break space and BOM.
fn js_space(c: char) -> bool {
    matches!(c, '\t' | '\n' | '\u{b}' | '\u{c}' | '\r' | ' ' | '\u{a0}' | '\u{1680}' | '\u{2028}' | '\u{2029}' | '\u{202f}' | '\u{205f}' | '\u{3000}' | '\u{feff}') || ('\u{2000}'..='\u{200a}').contains(&c)
}

/// Number(text): trimmed, "" is 0, hex is allowed, anything else is NaN.
pub fn js_number(text: &str) -> f64 {
    let trimmed = text.trim_matches(js_space);
    if trimmed.is_empty() {
        return 0.0;
    }
    if let Some(hex) = trimmed.strip_prefix("0x").or_else(|| trimmed.strip_prefix("0X")) {
        return if !hex.is_empty() && hex.bytes().all(|b| b.is_ascii_hexdigit()) { u64::from_str_radix(hex, 16).map(|v| v as f64).unwrap_or(f64::INFINITY) } else { f64::NAN };
    }
    match trimmed {
        "Infinity" | "+Infinity" => return f64::INFINITY,
        "-Infinity" => return f64::NEG_INFINITY,
        _ => {}
    }
    let body = trimmed.strip_prefix(['+', '-']).unwrap_or(trimmed);
    let (mantissa, exponent) = body.split_once(['e', 'E']).unwrap_or((body, ""));
    let exponent_ok = exponent.is_empty() && !body.contains(['e', 'E']) || {
        let digits = exponent.strip_prefix(['+', '-']).unwrap_or(exponent);
        !digits.is_empty() && digits.bytes().all(|b| b.is_ascii_digit())
    };
    let (whole, fraction) = mantissa.split_once('.').unwrap_or((mantissa, ""));
    let mantissa_ok = (!whole.is_empty() || !fraction.is_empty()) && whole.bytes().all(|b| b.is_ascii_digit()) && fraction.bytes().all(|b| b.is_ascii_digit());
    if !mantissa_ok || !exponent_ok {
        return f64::NAN;
    }
    trimmed.parse::<f64>().unwrap_or(f64::NAN)
}

/// Math.random(): a number in [0, 1). The standard library has no random numbers, so this is a xorshift generator
/// seeded from the clock and a counter; good enough for jitter, not for secrets.
pub fn js_random() -> f64 {
    use std::sync::atomic::{AtomicU64, Ordering};
    static STATE: AtomicU64 = AtomicU64::new(0);
    let step = |mut x: u64| {
        if x == 0 {
            x = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos() as u64).unwrap_or(0x9E37_79B9_7F4A_7C15) | 1;
        }
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        x
    };
    // One atomic update, so two threads never draw the same number.
    let mut current = STATE.load(Ordering::Relaxed);
    loop {
        let next = step(current);
        match STATE.compare_exchange_weak(current, next, Ordering::Relaxed, Ordering::Relaxed) {
            Ok(_) => return (next >> 11) as f64 / (1u64 << 53) as f64,
            Err(actual) => current = actual,
        }
    }
}

/// a % b for integers: the result takes the sign of the dividend; % 0 fails.
pub fn js_rem(left: i64, right: i64) -> Result<i64, Error> {
    left.checked_rem(right).ok_or_else(|| Error::thrown("division by zero"))
}

/// encodeURIComponent(text): letters, digits and - _ . ! ~ * ' ( ) stay; everything else is UTF-8 percent-encoded.
pub fn js_encode_uri_component(text: &str) -> String {
    path_segment(text)
}

/// btoa(text): Base64 of a string whose characters each fit in one byte.
pub fn js_btoa(text: &str) -> Result<String, Error> {
    const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut bytes = Vec::new();
    for c in text.chars() {
        let code = c as u32;
        if code > 0xFF {
            return Err(Error::thrown("InvalidCharacterError: the string contains a character that does not fit in a single byte"));
        }
        bytes.push(code as u8);
    }
    let mut out = String::new();
    for chunk in bytes.chunks(3) {
        let n = (u32::from(chunk[0]) << 16) | (u32::from(*chunk.get(1).unwrap_or(&0)) << 8) | u32::from(*chunk.get(2).unwrap_or(&0));
        out.push(ALPHABET[(n >> 18) as usize & 63] as char);
        out.push(ALPHABET[(n >> 12) as usize & 63] as char);
        out.push(if chunk.len() > 1 { ALPHABET[(n >> 6) as usize & 63] as char } else { '=' });
        out.push(if chunk.len() > 2 { ALPHABET[n as usize & 63] as char } else { '=' });
    }
    Ok(out)
}

/// left === right on JSON values: numbers compare by value, booleans never equal numbers, null equals null.
pub fn js_same(left: &Json, right: &Json) -> bool {
    match (left, right) {
        (Json::Number(_), Json::Number(_)) => left.as_f64() == right.as_f64(),
        _ => left == right,
    }
}

/// left / right with IEEE results.
pub fn js_div(left: f64, right: f64) -> f64 {
    left / right
}

/// base ** exponent as JavaScript computes it.
pub fn js_pow(base: f64, exponent: f64) -> f64 {
    if exponent.is_nan() || (base.abs() == 1.0 && exponent.is_infinite()) {
        f64::NAN
    } else {
        base.powf(exponent)
    }
}

/// value.name for a JSON value: a missing field is null; reading from null fails like JavaScript.
pub fn js_get(value: &Json, name: &str) -> Result<Json, Error> {
    match value {
        Json::Null => Err(Error::thrown(format!("Cannot read properties of null (reading '{}')", name))),
        Json::Object(_) => Ok(value.get(name).cloned().unwrap_or(Json::Null)),
        _ => Ok(Json::Null),
    }
}

/// error.message.
pub fn js_message(error: &Error) -> String {
    error.to_string()
}

fn type_error(expected: &str, value: &Json) -> Error {
    Error::thrown(format!("TypeError: expected {}, got {}", expected, value.to_json_string()))
}

/// A value that must be an integer (a config field, a JSON number).
pub fn to_i64(value: &Json) -> Result<i64, Error> {
    value.as_i64().ok_or_else(|| type_error("an integer", value))
}

pub fn to_f64(value: &Json) -> Result<f64, Error> {
    value.as_f64().ok_or_else(|| type_error("a number", value))
}

pub fn to_string(value: &Json) -> Result<String, Error> {
    value.as_str().map(str::to_string).ok_or_else(|| type_error("a string", value))
}

pub fn to_bool(value: &Json) -> Result<bool, Error> {
    value.as_bool().ok_or_else(|| type_error("a boolean", value))
}

/// A value that must be a JSON object.
pub fn to_object(value: &Json) -> Result<Json, Error> {
    match value {
        Json::Object(_) => Ok(value.clone()),
        _ => Err(type_error("an object", value)),
    }
}

/// `for (const item of list)`.
pub fn to_list(value: &Json) -> Result<Vec<Json>, Error> {
    match value {
        Json::Array(items) => Ok(items.clone()),
        Json::Null => Err(Error::thrown("TypeError: null is not iterable")),
        _ => Err(type_error("an array", value)),
    }
}

// @end

// @block       middleware.helpers
// @summary     js_random_uuid makes a version 4 UUID from /dev/urandom where it exists, else from SipHash keyed by the standard library's random per-process keys (not for secrets); the HMAC helpers sign UTF-8 text with a UTF-8 key, in hex or Base64.
// @versions    >=1.70
// @source      [1] https://doc.rust-lang.org/std/collections/hash_map/struct.RandomState.html
// @quote       [1] "A particular instance RandomState will create the same instances of Hasher, but the hashers created by two different RandomState instances are unlikely to produce the same result for the same values."
// @source      [2] https://www.rfc-editor.org/rfc/rfc9562#section-5.4
// @quote       [2] "UUIDv4 is meant for generating UUIDs from truly random or pseudorandom numbers."
// @retrieved   2026-12-06
// @tests       tests/lang.rs
// @requirement SDKL-HELP-001

fn random_bytes() -> [u8; 16] {
    use std::io::Read;
    let mut bytes = [0u8; 16];
    if std::fs::File::open("/dev/urandom").and_then(|mut file| file.read_exact(&mut bytes)).is_ok() {
        return bytes;
    }
    use std::hash::{BuildHasher, Hasher};
    static COUNTER: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    for half in 0..2 {
        let mut hasher = std::collections::hash_map::RandomState::new().build_hasher();
        hasher.write_u64(COUNTER.fetch_add(1, std::sync::atomic::Ordering::Relaxed));
        hasher.write_u128(std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|elapsed| elapsed.as_nanos()).unwrap_or(0));
        bytes[half * 8..half * 8 + 8].copy_from_slice(&hasher.finish().to_be_bytes());
    }
    bytes
}

/// randomUUID(): a random version 4 UUID in lower case.
pub fn js_random_uuid() -> String {
    let mut bytes = random_bytes();
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    let text = super::webhooks::hex(&bytes);
    format!("{}-{}-{}-{}-{}", &text[..8], &text[8..12], &text[12..16], &text[16..20], &text[20..])
}

/// hmacSha256Hex(key, text): HMAC-SHA256 of UTF-8 text with a UTF-8 key, in lower-case hex.
pub fn js_hmac_sha256_hex(key: &str, text: &str) -> String {
    super::webhooks::hex(&super::crypto::hmac_sha256(key.as_bytes(), text.as_bytes()))
}

/// hmacSha256Base64(key, text): HMAC-SHA256 of UTF-8 text with a UTF-8 key, in Base64.
pub fn js_hmac_sha256_base64(key: &str, text: &str) -> String {
    super::webhooks::base64_encode(&super::crypto::hmac_sha256(key.as_bytes(), text.as_bytes()))
}

// @end
