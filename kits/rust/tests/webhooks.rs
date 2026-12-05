// @requirement SDKL-HOOK-001
use sdkruntime::runtime::crypto::{hmac_sha256, sha256};
use sdkruntime::runtime::webhooks::{verify_webhook, WebhookSignature};
use sdkruntime::runtime::Error;

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{:02x}", byte)).collect()
}

const STANDARD: WebhookSignature = WebhookSignature {
    header: "webhook-signature",
    encoding: "base64",
    prefix: "v1,",
    separator: Some(" "),
    signed: "{webhook-id}.{webhook-timestamp}.{body}",
    timestamp: Some(("webhook-timestamp", 300)),
    secret: "base64",
    secret_prefix: "whsec_",
};
const SECRET: &str = "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw";

fn headers(pairs: &[(&str, &str)]) -> Vec<(String, String)> {
    pairs.iter().map(|(name, value)| (name.to_string(), value.to_string())).collect()
}

fn standard_headers() -> Vec<(String, String)> {
    headers(&[("Webhook-Id", "msg_p5jXN8AQM9LWM0D4loKWxJek"), ("webhook-timestamp", "1614265330"), ("webhook-signature", "v1,bad v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=")])
}

#[test]
fn sha256_and_hmac_match_the_published_test_vectors() {
    assert_eq!(hex(&sha256(b"")), "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    assert_eq!(hex(&sha256(b"abc")), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    assert_eq!(hex(&sha256(&[b'a'; 1000])), "41edece42d63e8d9bf515a9ba6932e1c20cbc9f5a5d134645adb5db1b9737ea3");
    // RFC 4231 test cases 1, 2 and 6 (a key longer than a block).
    assert_eq!(hex(&hmac_sha256(&[0x0b; 20], b"Hi There")), "b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7");
    assert_eq!(hex(&hmac_sha256(b"Jefe", b"what do ya want for nothing?")), "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843");
    assert_eq!(hex(&hmac_sha256(&[0xaa; 131], b"Test Using Larger Than Block-Size Key - Hash Key First")), "60e431591ee0b67f0d8a26aacbf5b77f8e0bc6213728c5140546040f0ee37f54");
}

#[test]
fn verifies_the_standard_webhooks_example() {
    let body = br#"{"test": 2432232314}"#;
    verify_webhook(&STANDARD, body, &standard_headers(), SECRET, 1614265330).unwrap();
    verify_webhook(&STANDARD, body, &standard_headers(), SECRET, 1614265330 + 300).unwrap();
}

#[test]
fn refuses_changes_wrong_secrets_old_timestamps_and_missing_headers() {
    let body = br#"{"test": 2432232314}"#;
    let forged = verify_webhook(&STANDARD, br#"{"test": 3432232314}"#, &standard_headers(), SECRET, 1614265330).unwrap_err();
    assert_eq!(forged, Error::WebhookSignature("no signature matches: the webhook was not signed with this secret, or was changed after signing".to_string()));
    assert_eq!(forged.name(), "WebhookSignatureError");
    assert!(verify_webhook(&STANDARD, body, &standard_headers(), "whsec_AAAA", 1614265330).is_err());
    assert_eq!(
        verify_webhook(&STANDARD, body, &standard_headers(), SECRET, 1614265330 + 301).unwrap_err().to_string(),
        "the webhook was signed at 1614265330, more than 300 s from now"
    );
    assert_eq!(
        verify_webhook(&STANDARD, body, &headers(&[("webhook-signature", "v1,x")]), SECRET, 1614265330).unwrap_err().to_string(),
        "missing or invalid webhook-timestamp header"
    );
    assert_eq!(verify_webhook(&STANDARD, body, &standard_headers(), "whsec_!!!", 1614265330).unwrap_err().to_string(), "the secret is not valid base64");
}

#[test]
fn verifies_a_hex_signature_of_the_body_with_a_text_secret() {
    let github = WebhookSignature { header: "x-hub-signature-256", encoding: "hex", prefix: "sha256=", separator: None, signed: "{body}", timestamp: None, secret: "text", secret_prefix: "" };
    let body = br#"{"zen":"Design for failure."}"#;
    let signature = "sha256=fb962995c1234ec94fb7a13c015a044d2d0ef7e076c0b619d419a8bf068cc218";
    verify_webhook(&github, body, &headers(&[("X-Hub-Signature-256", signature)]), "It is a secret", 0).unwrap();
    assert!(verify_webhook(&github, body, &headers(&[("x-hub-signature-256", &signature.replace("sha256=", "sha1="))]), "It is a secret", 0).is_err());
}
