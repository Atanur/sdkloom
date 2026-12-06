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
