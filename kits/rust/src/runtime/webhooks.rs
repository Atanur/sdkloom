// sdkloom Rust kit: verifying the signature of a webhook the API sent.

use super::crypto::hmac;
use super::errors::Error;

// @block       webhooks.verify
// @summary     Verifies a webhook's HMAC signature (SHA-1, SHA-256 or SHA-512) as the definition describes it (signed text from the body, headers and composite-header parameters; several signatures in one header, or a composite header like Stripe's t=...,v1=...; an optional timestamp tolerance against replays; one secret or a list of them for rotation), comparing in constant time, and fails with Error::WebhookSignature.
// @versions    >=1.70
// @source      [1] https://github.com/standard-webhooks/standard-webhooks/blob/main/spec/standard-webhooks.md
// @quote       [1] "When verifying symmetric signatures, use a constant time comparison function to compare the calculated with the expected signature."
// @quote       [1] "The signature header is a space delimited list of signatures associated with this webhook."
// @source      [2] https://docs.stripe.com/webhooks
// @quote       [2] "To mitigate such attacks, Stripe includes a timestamp in the Stripe-Signature header."
// @source      [3] https://doc.rust-lang.org/std/hint/fn.black_box.html
// @quote       [3] "An identity function that hints to the compiler to be maximally pessimistic about what black_box could do."
// @retrieved   2026-12-05
// @tests       tests/webhooks.rs
// @requirement SDKL-HOOK-001

/// Where a webhook's timestamp is, and how many seconds it may differ from now.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum WebhookTimestamp {
    /// In this request header.
    Header(&'static str, i64),
    /// In this parameter of the composite signature header.
    Parameter(&'static str, i64),
}

/// How a webhook is signed; the same fields as the definition's hmacSignature().
#[derive(Clone, Debug, PartialEq)]
pub struct WebhookSignature {
    /// "sha1", "sha256" or "sha512".
    pub algorithm: &'static str,
    pub header: &'static str,
    /// "hex" or "base64".
    pub encoding: &'static str,
    pub prefix: &'static str,
    /// None when the header holds one signature.
    pub separator: Option<&'static str>,
    /// For a composite header of `key=value` parameters (Stripe's t=...,v1=...): the parameter separator and the name of the signature parameter.
    pub composite: Option<(&'static str, &'static str)>,
    /// e.g. "{webhook-id}.{webhook-timestamp}.{body}", or "{@t}.{body}" with a composite header.
    pub signed: &'static str,
    /// None when the webhook carries no timestamp.
    pub timestamp: Option<WebhookTimestamp>,
    /// "text" or "base64".
    pub secret: &'static str,
    pub secret_prefix: &'static str,
}

/// One secret, or a list of them (the current and previous ones while the sender rotates its secret): `&str`, `String`, slices, arrays and vectors of them.
pub trait WebhookSecrets {
    fn secrets(&self) -> Vec<&str>;
}

impl WebhookSecrets for str {
    fn secrets(&self) -> Vec<&str> {
        vec![self]
    }
}

impl WebhookSecrets for String {
    fn secrets(&self) -> Vec<&str> {
        vec![self.as_str()]
    }
}

impl<S: AsRef<str>> WebhookSecrets for [S] {
    fn secrets(&self) -> Vec<&str> {
        self.iter().map(|secret| secret.as_ref()).collect()
    }
}

impl<S: AsRef<str>, const N: usize> WebhookSecrets for [S; N] {
    fn secrets(&self) -> Vec<&str> {
        self.iter().map(|secret| secret.as_ref()).collect()
    }
}

impl<S: AsRef<str>> WebhookSecrets for Vec<S> {
    fn secrets(&self) -> Vec<&str> {
        self.iter().map(|secret| secret.as_ref()).collect()
    }
}

impl<T: WebhookSecrets + ?Sized> WebhookSecrets for &T {
    fn secrets(&self) -> Vec<&str> {
        (**self).secrets()
    }
}

fn header<'h>(headers: &'h [(String, String)], name: &str) -> Option<&'h str> {
    headers.iter().find(|(key, _)| key.eq_ignore_ascii_case(name)).map(|(_, value)| value.as_str())
}

fn fail(message: impl Into<String>) -> Error {
    Error::WebhookSignature(message.into())
}

const BASE64: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

pub(crate) fn base64_encode(bytes: &[u8]) -> String {
    let mut out = String::new();
    for chunk in bytes.chunks(3) {
        let triple = (u32::from(chunk[0]) << 16) | (u32::from(*chunk.get(1).unwrap_or(&0)) << 8) | u32::from(*chunk.get(2).unwrap_or(&0));
        for index in 0..4 {
            if index <= chunk.len() {
                out.push(BASE64[((triple >> (18 - 6 * index)) & 63) as usize] as char);
            } else {
                out.push('=');
            }
        }
    }
    out
}

fn base64_decode(text: &str) -> Option<Vec<u8>> {
    let bytes = text.as_bytes();
    if bytes.len() % 4 != 0 {
        return None;
    }
    let mut out = Vec::new();
    for (number, chunk) in bytes.chunks(4).enumerate() {
        let last = number == bytes.len() / 4 - 1;
        let padding = chunk.iter().rev().take_while(|byte| **byte == b'=').count();
        if padding > 2 || (padding > 0 && !last) {
            return None;
        }
        let mut triple = 0u32;
        for byte in &chunk[..4 - padding] {
            let value = BASE64.iter().position(|candidate| candidate == byte)? as u32;
            triple = (triple << 6) | value;
        }
        triple <<= 6 * padding as u32;
        out.extend_from_slice(&triple.to_be_bytes()[1..4 - padding]);
    }
    Some(out)
}

pub(crate) fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{:02x}", byte)).collect()
}

/// Compares in constant time for equal lengths: every byte is looked at, and black_box keeps the optimizer from
/// turning the loop into one that stops at the first difference.
fn same(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in a.iter().zip(b) {
        diff |= std::hint::black_box(x ^ y);
    }
    std::hint::black_box(diff) == 0
}

/// The timestamp must be digits and within the tolerance of now.
fn check_timestamp(stamp: &str, label: &str, tolerance: i64, now_seconds: i64) -> Result<(), Error> {
    let stamp = stamp.trim();
    if stamp.is_empty() || stamp.len() > 15 || !stamp.bytes().all(|byte| byte.is_ascii_digit()) {
        return Err(fail(format!("missing or invalid {}", label)));
    }
    let signed: i64 = stamp.parse().unwrap_or(0);
    if (now_seconds - signed).abs() > tolerance {
        return Err(fail(format!("the webhook was signed at {}, more than {} s from now", stamp, tolerance)));
    }
    Ok(())
}

/// The `key=value` parameters of a composite header, in order; items without "=" are ignored.
fn parameters<'h>(given: &'h str, separator: &str) -> Vec<(&'h str, &'h str)> {
    given.split(separator).filter_map(|item| item.find('=').map(|at| (item[..at].trim(), item[at + 1..].trim()))).collect()
}

/// Fails with Error::WebhookSignature unless one of the header's signatures is the HMAC of the signed text for one of the
/// secrets, made in time.
pub fn verify_webhook(signature: &WebhookSignature, body: &[u8], headers: &[(String, String)], secret: impl WebhookSecrets, now_seconds: i64) -> Result<(), Error> {
    let secrets = secret.secrets();
    if secrets.is_empty() {
        return Err(fail("no secret was given to verify the webhook with"));
    }
    if let Some(WebhookTimestamp::Header(name, tolerance)) = signature.timestamp {
        check_timestamp(header(headers, name).unwrap_or(""), &format!("{} header", name), tolerance, now_seconds)?;
    }
    let given = header(headers, signature.header).ok_or_else(|| fail(format!("missing {} header", signature.header)))?;
    let parts = match signature.composite {
        Some((separator, _)) => parameters(given, separator),
        None => Vec::new(),
    };
    let parameter = |name: &str| parts.iter().find(|(key, _)| *key == name).map(|(_, value)| *value);
    if let Some(WebhookTimestamp::Parameter(name, tolerance)) = signature.timestamp {
        check_timestamp(parameter(name).unwrap_or(""), &format!("{} in the {} header", name, signature.header), tolerance, now_seconds)?;
    }
    let mut message = Vec::new();
    let mut rest = signature.signed;
    while let Some(open) = rest.find('{') {
        let close = match rest[open..].find('}') {
            Some(close) => open + close,
            None => break,
        };
        message.extend_from_slice(rest[..open].as_bytes());
        let name = &rest[open + 1..close];
        if name == "body" {
            message.extend_from_slice(body);
        } else if let Some(key) = name.strip_prefix('@') {
            message.extend_from_slice(parameter(key).ok_or_else(|| fail(format!("missing {} in the {} header", key, signature.header)))?.as_bytes());
        } else {
            message.extend_from_slice(header(headers, name).ok_or_else(|| fail(format!("missing {} header", name)))?.as_bytes());
        }
        rest = &rest[close + 1..];
    }
    message.extend_from_slice(rest.as_bytes());
    let candidates: Vec<&str> = match signature.composite {
        Some((_, key)) => parts.iter().filter(|(name, _)| *name == key).map(|(_, value)| *value).collect(),
        None => {
            let pieces: Vec<&str> = match signature.separator {
                Some(separator) => given.split(separator).collect(),
                None => vec![given],
            };
            pieces.into_iter().filter_map(|piece| piece.strip_prefix(signature.prefix)).collect()
        }
    };
    let mut matched = false;
    let mut unusable = 0;
    for text in &secrets {
        let key_text = text.strip_prefix(signature.secret_prefix).unwrap_or(text);
        let key = if signature.secret == "base64" {
            match base64_decode(key_text) {
                Some(key) => key,
                None => {
                    unusable += 1;
                    continue;
                }
            }
        } else {
            key_text.as_bytes().to_vec()
        };
        let digest = hmac(signature.algorithm, &key, &message).ok_or_else(|| fail(format!("unsupported signature algorithm {}", signature.algorithm)))?;
        let expected = if signature.encoding == "hex" { hex(&digest) } else { base64_encode(&digest) };
        // Every candidate is compared with every secret, and black_box keeps the accumulation from being cut short.
        for candidate in &candidates {
            matched = std::hint::black_box(matched | same(candidate.as_bytes(), expected.as_bytes()));
        }
    }
    if matched {
        Ok(())
    } else if unusable == secrets.len() {
        Err(fail("the secret is not valid base64"))
    } else {
        Err(fail("no signature matches: the webhook was not signed with this secret, or was changed after signing"))
    }
}

// @end
