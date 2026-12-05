// sdkloom Rust kit: JSON values, parsing and writing. Rust's standard library has no JSON, so the kit has its own.

use std::fmt::Write as _;

// @block       json.value
// @summary     A JSON value that keeps numbers exactly as written and object fields in order, with a strict parser and a compact writer that prints numbers like JavaScript.
// @versions    >=1.70
// @source      [1] https://www.rfc-editor.org/rfc/rfc8259#section-4
// @quote       [1] "An object structure is represented as a pair of curly brackets surrounding zero or more name/value pairs (or members)."
// @source      [2] https://doc.rust-lang.org/std/fmt/trait.LowerExp.html
// @quote       [2] "e formatting."
// @retrieved   2026-12-05
// @tests       tests/json.rs
// @requirement SDKL-JSON-001
// @requirement SDKL-JSON-004

/// A JSON value. Numbers keep their text so 64-bit integers and decimals stay exact; objects keep field order.
#[derive(Clone, Debug, PartialEq)]
pub enum Json {
    Null,
    Bool(bool),
    Number(String),
    String(String),
    Array(Vec<Json>),
    Object(Vec<(String, Json)>),
}

impl Json {
    /// An integer value.
    pub fn int(value: i64) -> Json {
        Json::Number(value.to_string())
    }

    /// A number written like JavaScript's String(number); NaN and infinities become null.
    pub fn float(value: f64) -> Json {
        if value.is_finite() {
            Json::Number(number_string(value))
        } else {
            Json::Null
        }
    }

    pub fn str(value: &str) -> Json {
        Json::String(value.to_string())
    }

    /// An object from (name, value) pairs, in order.
    pub fn object(fields: Vec<(&str, Json)>) -> Json {
        Json::Object(fields.into_iter().map(|(name, value)| (name.to_string(), value)).collect())
    }

    /// The value of an object field; None for a missing field or a non-object.
    pub fn get(&self, name: &str) -> Option<&Json> {
        match self {
            Json::Object(fields) => fields.iter().rev().find(|(key, _)| key == name).map(|(_, value)| value),
            _ => None,
        }
    }

    /// Sets an object field, replacing an existing one.
    pub fn set(&mut self, name: &str, value: Json) {
        if let Json::Object(fields) = self {
            if let Some(entry) = fields.iter_mut().find(|(key, _)| key == name) {
                entry.1 = value;
            } else {
                fields.push((name.to_string(), value));
            }
        }
    }

    pub fn is_null(&self) -> bool {
        matches!(self, Json::Null)
    }

    pub fn as_str(&self) -> Option<&str> {
        match self {
            Json::String(text) => Some(text),
            _ => None,
        }
    }

    pub fn as_f64(&self) -> Option<f64> {
        match self {
            Json::Number(text) => text.parse::<f64>().ok(),
            _ => None,
        }
    }

    /// The value as a 64-bit integer: exact digits, or a float without a fraction (2.0).
    pub fn as_i64(&self) -> Option<i64> {
        match self {
            Json::Number(text) => text.parse::<i64>().ok().or_else(|| {
                let value = text.parse::<f64>().ok()?;
                if value.fract() == 0.0 && value.abs() < 9.223_372_036_854_776e18 {
                    Some(value as i64)
                } else {
                    None
                }
            }),
            _ => None,
        }
    }

    pub fn as_bool(&self) -> Option<bool> {
        match self {
            Json::Bool(flag) => Some(*flag),
            _ => None,
        }
    }

    /// Compact JSON text: no spaces, characters outside ASCII as they are, numbers as they were read.
    pub fn to_json_string(&self) -> String {
        let mut out = String::new();
        write_value(&mut out, self);
        out
    }

    /// Parses JSON text; the whole input must be one value.
    pub fn parse(text: &str) -> Result<Json, String> {
        let mut parser = Parser { bytes: text.as_bytes(), at: 0 };
        parser.space();
        let value = parser.value(0)?;
        parser.space();
        if parser.at != parser.bytes.len() {
            return Err(format!("invalid JSON: unexpected text at {}", parser.at));
        }
        Ok(value)
    }
}

/// String(number) as JavaScript writes it: shortest digits, plain between 1e-7 and 1e21, exponent form otherwise.
pub fn number_string(value: f64) -> String {
    if value.is_nan() {
        return "NaN".to_string();
    }
    if value.is_infinite() {
        return if value > 0.0 { "Infinity" } else { "-Infinity" }.to_string();
    }
    if value == 0.0 {
        return "0".to_string();
    }
    let sign = if value < 0.0 { "-" } else { "" };
    let magnitude = value.abs();
    // {:e} gives the shortest digits that read back as the same value, e.g. "1.2345e-7".
    let scientific = format!("{:e}", magnitude);
    let (mantissa, exponent) = scientific.split_once('e').unwrap_or((&scientific, "0"));
    let digits: String = mantissa.chars().filter(|c| *c != '.').collect();
    let exponent: i32 = exponent.parse().unwrap_or(0);
    if magnitude >= 1e21 || magnitude < 1e-6 {
        let mut text = String::from(&digits[..1]);
        if digits.len() > 1 {
            text.push('.');
            text.push_str(&digits[1..]);
        }
        return format!("{}{}e{}{}", sign, text, if exponent >= 0 { "+" } else { "-" }, exponent.abs());
    }
    let point = exponent + 1;
    if point <= 0 {
        return format!("{}0.{}{}", sign, "0".repeat((-point) as usize), digits);
    }
    let point = point as usize;
    if point >= digits.len() {
        return format!("{}{}{}", sign, digits, "0".repeat(point - digits.len()));
    }
    format!("{}{}.{}", sign, &digits[..point], &digits[point..])
}

fn write_string(out: &mut String, text: &str) {
    out.push('"');
    for c in text.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            '\u{8}' => out.push_str("\\b"),
            '\u{c}' => out.push_str("\\f"),
            c if (c as u32) < 0x20 => {
                let _ = write!(out, "\\u{:04x}", c as u32);
            }
            c => out.push(c),
        }
    }
    out.push('"');
}

fn write_value(out: &mut String, value: &Json) {
    match value {
        Json::Null => out.push_str("null"),
        Json::Bool(flag) => out.push_str(if *flag { "true" } else { "false" }),
        // JSON.stringify writes NaN and the infinities (kept as text for String()) as null.
        Json::Number(text) if matches!(text.as_str(), "NaN" | "Infinity" | "-Infinity") => out.push_str("null"),
        Json::Number(text) => out.push_str(text),
        Json::String(text) => write_string(out, text),
        Json::Array(items) => {
            out.push('[');
            for (i, item) in items.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                write_value(out, item);
            }
            out.push(']');
        }
        Json::Object(fields) => {
            out.push('{');
            for (i, (key, item)) in fields.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                write_string(out, key);
                out.push(':');
                write_value(out, item);
            }
            out.push('}');
        }
    }
}

const MAX_DEPTH: usize = 512;

struct Parser<'a> {
    bytes: &'a [u8],
    at: usize,
}

impl<'a> Parser<'a> {
    fn space(&mut self) {
        while self.at < self.bytes.len() && matches!(self.bytes[self.at], b' ' | b'\t' | b'\n' | b'\r') {
            self.at += 1;
        }
    }

    fn fail<T>(&self, what: &str) -> Result<T, String> {
        Err(format!("invalid JSON: {} at {}", what, self.at))
    }

    fn literal(&mut self, word: &str, value: Json) -> Result<Json, String> {
        if self.bytes[self.at..].starts_with(word.as_bytes()) {
            self.at += word.len();
            Ok(value)
        } else {
            self.fail("unexpected character")
        }
    }

    fn value(&mut self, depth: usize) -> Result<Json, String> {
        if depth > MAX_DEPTH {
            return self.fail("too deeply nested");
        }
        match self.bytes.get(self.at) {
            None => self.fail("unexpected end"),
            Some(b'n') => self.literal("null", Json::Null),
            Some(b't') => self.literal("true", Json::Bool(true)),
            Some(b'f') => self.literal("false", Json::Bool(false)),
            Some(b'"') => Ok(Json::String(self.string()?)),
            Some(b'[') => self.array(depth),
            Some(b'{') => self.object(depth),
            Some(_) => self.number(),
        }
    }

    fn array(&mut self, depth: usize) -> Result<Json, String> {
        self.at += 1;
        let mut items = Vec::new();
        self.space();
        if self.bytes.get(self.at) == Some(&b']') {
            self.at += 1;
            return Ok(Json::Array(items));
        }
        loop {
            self.space();
            items.push(self.value(depth + 1)?);
            self.space();
            match self.bytes.get(self.at) {
                Some(b',') => self.at += 1,
                Some(b']') => {
                    self.at += 1;
                    return Ok(Json::Array(items));
                }
                _ => return self.fail("expected , or ]"),
            }
        }
    }

    fn object(&mut self, depth: usize) -> Result<Json, String> {
        self.at += 1;
        let mut fields: Vec<Option<(String, Json)>> = Vec::new();
        let mut seen: std::collections::HashMap<String, usize> = std::collections::HashMap::new();
        self.space();
        if self.bytes.get(self.at) == Some(&b'}') {
            self.at += 1;
            return Ok(Json::Object(Vec::new()));
        }
        loop {
            self.space();
            if self.bytes.get(self.at) != Some(&b'"') {
                return self.fail("expected a field name");
            }
            let key = self.string()?;
            self.space();
            if self.bytes.get(self.at) != Some(&b':') {
                return self.fail("expected :");
            }
            self.at += 1;
            self.space();
            let value = self.value(depth + 1)?;
            // A later duplicate replaces the earlier one and moves to the end; the index keeps this linear.
            if let Some(index) = seen.insert(key.clone(), fields.len()) {
                fields[index] = None;
            }
            fields.push(Some((key, value)));
            self.space();
            match self.bytes.get(self.at) {
                Some(b',') => self.at += 1,
                Some(b'}') => {
                    self.at += 1;
                    return Ok(Json::Object(fields.into_iter().flatten().collect()));
                }
                _ => return self.fail("expected , or }"),
            }
        }
    }

    fn number(&mut self) -> Result<Json, String> {
        let start = self.at;
        if self.bytes.get(self.at) == Some(&b'-') {
            self.at += 1;
        }
        let digits = |parser: &mut Parser| {
            let begin = parser.at;
            while parser.at < parser.bytes.len() && parser.bytes[parser.at].is_ascii_digit() {
                parser.at += 1;
            }
            parser.at - begin
        };
        let whole_start = self.at;
        let whole = digits(self);
        if whole == 0 || (whole > 1 && self.bytes[whole_start] == b'0') {
            return self.fail("invalid number");
        }
        if self.bytes.get(self.at) == Some(&b'.') {
            self.at += 1;
            if digits(self) == 0 {
                return self.fail("invalid number");
            }
        }
        if matches!(self.bytes.get(self.at), Some(b'e') | Some(b'E')) {
            self.at += 1;
            if matches!(self.bytes.get(self.at), Some(b'+') | Some(b'-')) {
                self.at += 1;
            }
            if digits(self) == 0 {
                return self.fail("invalid number");
            }
        }
        Ok(Json::Number(String::from_utf8_lossy(&self.bytes[start..self.at]).into_owned()))
    }

    fn hex(&mut self) -> Result<u32, String> {
        let text = self.bytes.get(self.at..self.at + 4).ok_or_else(|| "invalid JSON: short \\u escape".to_string())?;
        if !text.iter().all(u8::is_ascii_hexdigit) {
            return Err("invalid JSON: bad \\u escape".to_string());
        }
        let value = u32::from_str_radix(&String::from_utf8_lossy(text), 16).map_err(|_| "invalid JSON: bad \\u escape".to_string())?;
        self.at += 4;
        Ok(value)
    }

    fn string(&mut self) -> Result<String, String> {
        self.at += 1;
        let mut out = String::new();
        loop {
            let start = self.at;
            while self.at < self.bytes.len() && self.bytes[self.at] != b'"' && self.bytes[self.at] != b'\\' && self.bytes[self.at] >= 0x20 {
                self.at += 1;
            }
            out.push_str(std::str::from_utf8(&self.bytes[start..self.at]).map_err(|_| "invalid JSON: not UTF-8".to_string())?);
            match self.bytes.get(self.at) {
                Some(b'"') => {
                    self.at += 1;
                    return Ok(out);
                }
                Some(b'\\') => {
                    self.at += 1;
                    let escape = *self.bytes.get(self.at).ok_or_else(|| "invalid JSON: unexpected end".to_string())?;
                    self.at += 1;
                    match escape {
                        b'"' => out.push('"'),
                        b'\\' => out.push('\\'),
                        b'/' => out.push('/'),
                        b'b' => out.push('\u{8}'),
                        b'f' => out.push('\u{c}'),
                        b'n' => out.push('\n'),
                        b'r' => out.push('\r'),
                        b't' => out.push('\t'),
                        b'u' => {
                            let high = self.hex()?;
                            let mut code = high;
                            // A high surrogate combines only with a following low one; otherwise it is U+FFFD and
                            // the next escape is read on its own.
                            if (0xD800..0xDC00).contains(&high) && self.bytes[self.at..].starts_with(b"\\u") {
                                let saved = self.at;
                                self.at += 2;
                                let low = self.hex()?;
                                if (0xDC00..0xE000).contains(&low) {
                                    code = 0x10000 + ((high - 0xD800) << 10) + (low - 0xDC00);
                                } else {
                                    self.at = saved;
                                }
                            }
                            out.push(char::from_u32(code).unwrap_or('\u{FFFD}'));
                        }
                        _ => return self.fail("bad escape"),
                    }
                }
                _ => return self.fail("unterminated string"),
            }
        }
    }
}

// @end
