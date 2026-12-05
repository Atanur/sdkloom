// sdkloom Rust kit: verifying the signature of a webhook the API sent.

use super::crypto::hmac_sha256;
use super::errors::Error;

// @block       webhooks.verify
// @summary     Verifies a webhook's HMAC-SHA256 signature as the definition describes it (signed text from the body and headers, several signatures in one header, an optional timestamp tolerance against replays), comparing in constant time, and fails with Error::WebhookSignature.
// @versions    >=1.70
// @source      [1] https://github.com/standard-webhooks/standard-webhooks/blob/main/spec/standard-webhooks.md
// @quote       [1] "When verifying symmetric signatures, use a constant time comparison function to compare the calculated with the expected signature."
// @quote       [1] "The signature header is a space delimited list of signatures associated with this webhook."
// @retrieved   2026-12-05
// @tests       tests/webhooks.rs
// @requirement SDKL-HOOK-001

/// How a webhook is signed; the same fields as the definition's hmacSignature().
#[derive(Clone, Debug, PartialEq)]
pub struct WebhookSignature {
    pub header: &'static str,
    /// "hex" or "base64".
    pub encoding: &'static str,
    pub prefix: &'static str,
    /// None when the header holds one signature.
    pub separator: Option<&'static str>,
    /// e.g. "{webhook-id}.{webhook-timestamp}.{body}".
    pub signed: &'static str,
    /// The timestamp header and how many seconds it may differ from now; None when the webhook carries no timestamp.
    pub timestamp: Option<(&'static str, i64)>,
    /// "text" or "base64".
    pub secret: &'static str,
    pub secret_prefix: &'static str,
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

/// Compares in constant time for equal lengths: every byte is looked at.
fn same(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0u8, |diff, (x, y)| diff | (x ^ y)) == 0
}

/// Fails with Error::WebhookSignature unless one of the header's signatures is the HMAC of the signed text, made in time.
pub fn verify_webhook(signature: &WebhookSignature, body: &[u8], headers: &[(String, String)], secret: &str, now_seconds: i64) -> Result<(), Error> {
    if let Some((name, tolerance)) = signature.timestamp {
        let stamp = header(headers, name).unwrap_or("").trim();
        if stamp.is_empty() || stamp.len() > 15 || !stamp.bytes().all(|byte| byte.is_ascii_digit()) {
            return Err(fail(format!("missing or invalid {} header", name)));
        }
        let signed: i64 = stamp.parse().unwrap_or(0);
        if (now_seconds - signed).abs() > tolerance {
            return Err(fail(format!("the webhook was signed at {}, more than {} s from now", stamp, tolerance)));
        }
    }
    let given = header(headers, signature.header).ok_or_else(|| fail(format!("missing {} header", signature.header)))?;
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
        } else {
            message.extend_from_slice(header(headers, name).ok_or_else(|| fail(format!("missing {} header", name)))?.as_bytes());
        }
        rest = &rest[close + 1..];
    }
    message.extend_from_slice(rest.as_bytes());
    let key_text = secret.strip_prefix(signature.secret_prefix).unwrap_or(secret);
    let key = if signature.secret == "base64" { base64_decode(key_text).ok_or_else(|| fail("the secret is not valid base64"))? } else { key_text.as_bytes().to_vec() };
    let digest = hmac_sha256(&key, &message);
    let expected = if signature.encoding == "hex" { hex(&digest) } else { base64_encode(&digest) };
    let candidates: Vec<&str> = match signature.separator {
        Some(separator) => given.split(separator).collect(),
        None => vec![given],
    };
    let mut matched = false;
    for candidate in candidates {
        if let Some(value) = candidate.strip_prefix(signature.prefix) {
            matched |= same(value.as_bytes(), expected.as_bytes());
        }
    }
    if matched {
        Ok(())
    } else {
        Err(fail("no signature matches: the webhook was not signed with this secret, or was changed after signing"))
    }
}

// @end
