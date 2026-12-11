// sdkloom Rust kit: decoding JSON into typed values and writing them back.

use super::errors::DecodeError;
use super::json::Json;
use std::collections::BTreeMap;

// @block       models.decode
// @summary     Checks decoded JSON against the expected type; keeps object fields and enum values it does not know. Absent optional fields are None, null is None for nullable ones; optional and nullable together is Option<Option<T>>. Null for an optional field that cannot be null reads as absent: many servers send null for a field they leave out.
// @versions    >=1.70
// @source      [1] https://www.rfc-editor.org/rfc/rfc8259#section-4
// @quote       [1] "An object structure is represented as a pair of curly brackets surrounding zero or more name/value pairs (or members)."
// @source      [2] https://doc.rust-lang.org/std/option/index.html
// @quote       [2] "Type Option represents an optional value: every Option is either Some and contains a value, or None, and does not."
// @retrieved   2026-12-05
// @tests       tests/json.rs
// @requirement SDKL-JSON-001
// @requirement SDKL-JSON-002
// @requirement SDKL-JSON-003

/// An exact decimal number in plain notation, e.g. "10.50". It travels as a JSON string.
#[derive(Clone, Debug, Default, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct Decimal(pub String);

impl Decimal {
    pub fn new(text: &str) -> Decimal {
        Decimal(text.to_string())
    }
}

fn describe(value: &Json) -> String {
    match value {
        Json::Null => "null".to_string(),
        Json::Bool(flag) => format!("boolean {}", flag),
        Json::String(_) => format!("string {}", value.to_json_string()),
        Json::Number(text) => format!("number {}", text),
        Json::Array(_) => "array".to_string(),
        Json::Object(_) => "object".to_string(),
    }
}

fn mismatch(path: &str, expected: &str, value: &Json) -> DecodeError {
    DecodeError::new(path, &format!("expected {}, got {}", expected, describe(value)))
}

/// What JSON calls a value: "string", "number", "boolean", "array", "object" or "null". A oneOf is read by it.
pub fn json_kind(value: &Json) -> &'static str {
    match value {
        Json::Null => "null",
        Json::Bool(_) => "boolean",
        Json::Number(_) => "number",
        Json::String(_) => "string",
        Json::Array(_) => "array",
        Json::Object(_) => "object",
    }
}

/// The error for a value whose JSON kind is none of a oneOf's variants.
pub fn one_of_mismatch(path: &str, kinds: &[&str], value: &Json) -> DecodeError {
    mismatch(path, &format!("a value of one of these JSON kinds: {}", kinds.join(", ")), value)
}

pub fn as_object<'a>(value: &'a Json, path: &str) -> Result<&'a Vec<(String, Json)>, DecodeError> {
    match value {
        Json::Object(fields) => Ok(fields),
        _ => Err(mismatch(path, "an object", value)),
    }
}

pub fn as_string(value: &Json, path: &str) -> Result<String, DecodeError> {
    value.as_str().map(str::to_string).ok_or_else(|| mismatch(path, "a string", value))
}

/// Any string, so a value the server adds later does not break the SDK.
pub fn as_enum(value: &Json, path: &str, known: &[&str]) -> Result<String, DecodeError> {
    value.as_str().map(str::to_string).ok_or_else(|| mismatch(path, &format!("one of {}", known.join(", ")), value))
}

pub fn as_boolean(value: &Json, path: &str) -> Result<bool, DecodeError> {
    value.as_bool().ok_or_else(|| mismatch(path, "a boolean", value))
}

pub fn as_number(value: &Json, path: &str) -> Result<f64, DecodeError> {
    value.as_f64().ok_or_else(|| mismatch(path, "a number", value))
}

/// A number without a fraction (2.0 included) that fits in 64 bits.
pub fn as_integer(value: &Json, path: &str) -> Result<i64, DecodeError> {
    value.as_i64().ok_or_else(|| mismatch(path, "an integer", value))
}

fn is_decimal_text(text: &str) -> bool {
    let digits = text.strip_prefix('-').unwrap_or(text);
    let (whole, fraction) = digits.split_once('.').unwrap_or((digits, "0"));
    !whole.is_empty() && !fraction.is_empty() && whole.bytes().all(|b| b.is_ascii_digit()) && fraction.bytes().all(|b| b.is_ascii_digit())
}

/// Exponents a decimal may have: beyond this, writing the number out would take unbounded memory.
const MAX_DECIMAL_EXPONENT: i64 = 400;

/// "1E+3" → "1000", "1.5e-2" → "0.015": exponent notation written out, digit for digit. Exponents are bounded by the
/// caller (as_decimal).
pub fn plain_number(text: &str) -> String {
    let (mantissa, exponent) = match text.find(['e', 'E']) {
        Some(index) => (&text[..index], text[index + 1..].parse::<i64>().unwrap_or(0)),
        None => (text, 0),
    };
    let negative = mantissa.starts_with('-');
    let mantissa = mantissa.trim_start_matches('-');
    let (whole, fraction) = mantissa.split_once('.').unwrap_or((mantissa, ""));
    let mut digits = format!("{}{}", whole, fraction);
    let mut point = whole.len() as i64 + exponent;
    if point <= 0 {
        digits = format!("{}{}", "0".repeat((1 - point) as usize), digits);
        point = 1;
    }
    if point as usize > digits.len() {
        digits.push_str(&"0".repeat(point as usize - digits.len()));
    }
    let (head, rest) = digits.split_at(point as usize);
    let mut result = head.trim_start_matches('0').to_string();
    if result.is_empty() {
        result.push('0');
    }
    if !rest.is_empty() {
        result.push('.');
        result.push_str(rest);
    }
    if negative && result.chars().any(|c| c != '0' && c != '.') {
        result.insert(0, '-');
    }
    result
}

fn exponent_of(text: &str) -> i64 {
    text.find(['e', 'E']).map(|index| text[index + 1..].parse::<i64>().unwrap_or(i64::MAX)).unwrap_or(0)
}

/// A decimal string ("10.50") or a JSON number; every digit is kept.
pub fn as_decimal(value: &Json, path: &str) -> Result<Decimal, DecodeError> {
    match value {
        Json::String(text) if is_decimal_text(text) => Ok(Decimal(text.clone())),
        Json::Number(text) if exponent_of(text).abs() <= MAX_DECIMAL_EXPONENT => Ok(Decimal(plain_number(text))),
        _ => Err(mismatch(path, "a decimal", value)),
    }
}

pub fn as_list<T>(value: &Json, path: &str, item: impl Fn(&Json, &str) -> Result<T, DecodeError>) -> Result<Vec<T>, DecodeError> {
    match value {
        Json::Array(items) => items.iter().enumerate().map(|(index, entry)| item(entry, &format!("{}[{}]", path, index))).collect(),
        _ => Err(mismatch(path, "an array", value)),
    }
}

pub fn as_map<T>(value: &Json, path: &str, item: impl Fn(&Json, &str) -> Result<T, DecodeError>) -> Result<BTreeMap<String, T>, DecodeError> {
    as_object(value, path)?.iter().map(|(key, entry)| Ok((key.clone(), item(entry, &format!("{}.{}", path, key))?))).collect()
}

/// null as None, anything else decoded.
pub fn nullable<T>(value: &Json, path: &str, item: impl Fn(&Json, &str) -> Result<T, DecodeError>) -> Result<Option<T>, DecodeError> {
    if value.is_null() {
        Ok(None)
    } else {
        item(value, path).map(Some)
    }
}

/// A field that must be present.
pub fn required<T>(object: &Json, name: &str, path: &str, decode: impl Fn(&Json, &str) -> Result<T, DecodeError>) -> Result<T, DecodeError> {
    let at = format!("{}.{}", path, name);
    match object.get(name) {
        Some(value) => decode(value, &at),
        None => Err(DecodeError::new(&at, "is required")),
    }
}

/// A field that may be absent.
/// Many servers send null for a field they leave out: null that the decoder does not accept (the field cannot be null)
/// reads as absent.
pub fn optional<T>(object: &Json, name: &str, path: &str, decode: impl Fn(&Json, &str) -> Result<T, DecodeError>) -> Result<Option<T>, DecodeError> {
    match object.get(name) {
        Some(Json::Null) => Ok(decode(&Json::Null, &format!("{}.{}", path, name)).ok()),
        Some(value) => decode(value, &format!("{}.{}", path, name)).map(Some),
        None => Ok(None),
    }
}

/// The fields the SDK does not know, kept so they can be sent back unchanged.
pub fn extra(object: &Json, known: &[&str]) -> Vec<(String, Json)> {
    match object {
        Json::Object(fields) => fields.iter().filter(|(key, _)| !known.contains(&key.as_str())).cloned().collect(),
        _ => Vec::new(),
    }
}

// @end

// @block       models.types
// @summary     Decoders for dates, date-times, UUIDs (checked, kept as the received string), base64 bytes inside JSON (padding optional on read, always written) and unknown values (any JSON, kept as received); has_fields tells a oneOf's object variants apart by their required fields.
// @versions    >=1.70
// @source      [1] https://www.rfc-editor.org/rfc/rfc3339#section-5.6
// @quote       [1] "full-date       = date-fullyear "-" date-month "-" date-mday"
// @source      [2] https://www.rfc-editor.org/rfc/rfc4648#section-4
// @quote       [2] "The Base 64 encoding is designed to represent arbitrary sequences of octets in a form that allows the use of both upper- and lowercase letters but that need not be human readable."
// @retrieved   2026-12-11
// @tests       tests/json.rs
// @requirement SDKL-JSON-001
// @requirement SDKL-JSON-002

fn digits(text: &[u8], from: usize, count: usize) -> Option<u32> {
    let part = text.get(from..from + count)?;
    part.iter().try_fold(0u32, |sum, byte| if byte.is_ascii_digit() { Some(sum * 10 + u32::from(byte - b'0')) } else { None })
}

fn days_in_month(year: u32, month: u32) -> u32 {
    match month {
        2 if (year % 4 == 0 && year % 100 != 0) || year % 400 == 0 => 29,
        2 => 28,
        4 | 6 | 9 | 11 => 30,
        _ => 31,
    }
}

/// YYYY-MM-DD with a real month and a day that month has.
fn is_full_date(text: &[u8]) -> bool {
    if text.len() != 10 || text[4] != b'-' || text[7] != b'-' {
        return false;
    }
    match (digits(text, 0, 4), digits(text, 5, 2), digits(text, 8, 2)) {
        (Some(year), Some(month), Some(day)) => (1..=12).contains(&month) && day >= 1 && day <= days_in_month(year, month),
        _ => false,
    }
}

/// full-date, T or t, hh:mm:ss, an optional fraction, then Z or a numeric offset.
fn is_date_time(text: &[u8]) -> bool {
    if text.len() < 20 || !is_full_date(&text[..10]) || !matches!(text[10], b'T' | b't') || text[13] != b':' || text[16] != b':' {
        return false;
    }
    let clock = (digits(text, 11, 2), digits(text, 14, 2), digits(text, 17, 2));
    if !matches!(clock, (Some(hour), Some(minute), Some(second)) if hour <= 23 && minute <= 59 && second <= 60) {
        return false;
    }
    let mut at = 19;
    if text[at] == b'.' {
        let start = at + 1;
        at = start;
        while at < text.len() && text[at].is_ascii_digit() {
            at += 1;
        }
        if at == start {
            return false;
        }
    }
    match &text[at..] {
        [b'Z' | b'z'] => true,
        [b'+' | b'-', ..] if text.len() == at + 6 && text[at + 3] == b':' => matches!((digits(text, at + 1, 2), digits(text, at + 4, 2)), (Some(hour), Some(minute)) if hour <= 23 && minute <= 59),
        _ => false,
    }
}

fn is_uuid(text: &[u8]) -> bool {
    text.len() == 36 && text.iter().enumerate().all(|(index, byte)| if matches!(index, 8 | 13 | 18 | 23) { *byte == b'-' } else { byte.is_ascii_hexdigit() })
}

fn checked_string(value: &Json, path: &str, expected: &str, valid: fn(&[u8]) -> bool) -> Result<String, DecodeError> {
    match value.as_str() {
        Some(text) if valid(text.as_bytes()) => Ok(text.to_string()),
        _ => Err(mismatch(path, expected, value)),
    }
}

/// An RFC 3339 date-time, kept exactly as received.
pub fn as_datetime(value: &Json, path: &str) -> Result<String, DecodeError> {
    checked_string(value, path, "an RFC 3339 date-time", is_date_time)
}

/// An RFC 3339 full-date (YYYY-MM-DD), kept exactly as received.
pub fn as_date(value: &Json, path: &str) -> Result<String, DecodeError> {
    checked_string(value, path, "an RFC 3339 date", is_full_date)
}

/// A UUID in its 8-4-4-4-12 hex form, any case, kept exactly as received.
pub fn as_uuid(value: &Json, path: &str) -> Result<String, DecodeError> {
    checked_string(value, path, "a UUID", is_uuid)
}

const BASE64: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/// Standard base64 with padding.
pub fn base64_encode(bytes: &[u8]) -> String {
    let mut out = String::with_capacity((bytes.len() + 2) / 3 * 4);
    for chunk in bytes.chunks(3) {
        let group = (u32::from(chunk[0]) << 16) | (u32::from(*chunk.get(1).unwrap_or(&0)) << 8) | u32::from(*chunk.get(2).unwrap_or(&0));
        for step in 0..4 {
            if step <= chunk.len() {
                out.push(char::from(BASE64[((group >> (18 - 6 * step)) & 63) as usize]));
            } else {
                out.push('=');
            }
        }
    }
    out
}

/// Standard-alphabet base64; the padding may be left out. None for anything else.
pub fn base64_decode(text: &str) -> Option<Vec<u8>> {
    let mut data = text.as_bytes();
    if data.len() % 4 == 0 {
        for _ in 0..2 {
            if let Some((b'=', rest)) = data.split_last() {
                data = rest;
            }
        }
    }
    if data.len() % 4 == 1 {
        return None;
    }
    let mut out = Vec::with_capacity(data.len() / 4 * 3 + 2);
    let mut buffer = 0u32;
    let mut bits = 0;
    for byte in data {
        let sextet = BASE64.iter().position(|candidate| candidate == byte)? as u32;
        buffer = (buffer << 6) | sextet;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((buffer >> bits) as u8);
            buffer &= (1 << bits) - 1;
        }
    }
    Some(out)
}

/// Bytes inside JSON: a base64 string.
pub fn as_bytes(value: &Json, path: &str) -> Result<Vec<u8>, DecodeError> {
    value.as_str().and_then(base64_decode).ok_or_else(|| mismatch(path, "base64 bytes", value))
}

/// Any JSON value, null included, kept as received.
pub fn as_unknown(value: &Json, _path: &str) -> Result<Json, DecodeError> {
    Ok(value.clone())
}

/// Any JSON value but null: what a model field of type unknown that cannot be null reads.
pub fn as_unknown_not_null(value: &Json, path: &str) -> Result<Json, DecodeError> {
    if value.is_null() {
        Err(mismatch(path, "a value other than null", value))
    } else {
        Ok(value.clone())
    }
}

/// Whether a JSON object has every one of the named fields (a null value counts); a oneOf reads an object as the first variant this holds for.
pub fn has_fields(value: &Json, names: &[&str]) -> bool {
    names.iter().all(|name| value.get(name).is_some())
}

impl ToJson for Vec<u8> {
    fn to_json(&self) -> Json {
        Json::String(base64_encode(self))
    }
}

// @end

// @block       models.encode
// @summary     The JSON form of typed values: models implement ToJson, decimals become strings, None is null, numbers are written like JavaScript.
// @versions    >=1.70
// @source      [1] https://doc.rust-lang.org/std/fmt/trait.LowerExp.html
// @quote       [1] "e formatting."
// @retrieved   2026-12-05
// @tests       tests/json.rs
// @requirement SDKL-JSON-004

/// The JSON form of a value; every generated model implements it.
pub trait ToJson {
    fn to_json(&self) -> Json;
}

impl ToJson for Json {
    fn to_json(&self) -> Json {
        self.clone()
    }
}

impl ToJson for String {
    fn to_json(&self) -> Json {
        Json::String(self.clone())
    }
}

impl ToJson for str {
    fn to_json(&self) -> Json {
        Json::String(self.to_string())
    }
}

impl ToJson for i64 {
    fn to_json(&self) -> Json {
        Json::int(*self)
    }
}

impl ToJson for f64 {
    fn to_json(&self) -> Json {
        Json::float(*self)
    }
}

impl ToJson for bool {
    fn to_json(&self) -> Json {
        Json::Bool(*self)
    }
}

impl ToJson for Decimal {
    fn to_json(&self) -> Json {
        Json::String(self.0.clone())
    }
}

impl<T: ToJson> ToJson for Vec<T> {
    fn to_json(&self) -> Json {
        Json::Array(self.iter().map(ToJson::to_json).collect())
    }
}

impl<T: ToJson> ToJson for BTreeMap<String, T> {
    fn to_json(&self) -> Json {
        Json::Object(self.iter().map(|(key, value)| (key.clone(), value.to_json())).collect())
    }
}

impl<T: ToJson> ToJson for Option<T> {
    fn to_json(&self) -> Json {
        self.as_ref().map(ToJson::to_json).unwrap_or(Json::Null)
    }
}

impl<T: ToJson + ?Sized> ToJson for Box<T> {
    fn to_json(&self) -> Json {
        (**self).to_json()
    }
}

impl<T: ToJson + ?Sized> ToJson for &T {
    fn to_json(&self) -> Json {
        (**self).to_json()
    }
}

// @end
