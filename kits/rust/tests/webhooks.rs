// @requirement SDKL-HOOK-001
use sdkruntime::runtime::crypto::{hmac, hmac_sha256, sha1, sha256, sha512};
use sdkruntime::runtime::webhooks::{verify_webhook, WebhookSignature, WebhookTimestamp};
use sdkruntime::runtime::Error;

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{:02x}", byte)).collect()
}

const STANDARD: WebhookSignature = WebhookSignature {
    algorithm: "sha256",
    header: "webhook-signature",
    encoding: "base64",
    prefix: "v1,",
    separator: Some(" "),
    composite: None,
    signed: "{webhook-id}.{webhook-timestamp}.{body}",
    timestamp: Some(WebhookTimestamp::Header("webhook-timestamp", 300)),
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
    let github = WebhookSignature { algorithm: "sha256", header: "x-hub-signature-256", encoding: "hex", prefix: "sha256=", separator: None, composite: None, signed: "{body}", timestamp: None, secret: "text", secret_prefix: "" };
    let body = br#"{"zen":"Design for failure."}"#;
    let signature = "sha256=fb962995c1234ec94fb7a13c015a044d2d0ef7e076c0b619d419a8bf068cc218";
    verify_webhook(&github, body, &headers(&[("X-Hub-Signature-256", signature)]), "It is a secret", 0).unwrap();
    assert!(verify_webhook(&github, body, &headers(&[("x-hub-signature-256", &signature.replace("sha256=", "sha1="))]), "It is a secret", 0).is_err());
}

#[test]
fn sha1_sha512_and_hmac_over_all_three_match_the_published_test_vectors() {
    assert_eq!(hex(&sha1(b"abc")), "a9993e364706816aba3e25717850c26c9cd0d89d");
    assert_eq!(hex(&sha1(&[b'a'; 1000])), "291e9a6c66994949b57ba5e650361e98fc36b1ba");
    assert_eq!(hex(&sha512(b"abc")), "ddaf35a193617abacc417349ae20413112e6fa4e89a97ea20a9eeee64b55d39a2192992a274fc1a836ba3c23a3feebbd454d4423643ce80e2a9ac94fa54ca49f");
    // RFC 2202 test case 1 and RFC 4231 test cases 1 and 6 (a key longer than a block).
    assert_eq!(hex(&hmac("sha1", &[0x0b; 20], b"Hi There").unwrap()), "b617318655057264e28bc0b6fb378c8ef146be00");
    assert_eq!(hex(&hmac("sha512", &[0x0b; 20], b"Hi There").unwrap()), "87aa7cdea5ef619d4ff0b4241a1d6cb02379f4e2ce4ec2787ad0b30545e17cdedaa833b7d6b8a702038b274eaea3f4e4be9d914eeb61f1702e696c203a126854");
    assert_eq!(
        hex(&hmac("sha512", &[0xaa; 131], b"Test Using Larger Than Block-Size Key - Hash Key First").unwrap()),
        "80b24263c7c1a3ebb71493c1dd7be8b49b46d1f41b4aeec1121b013783f8f3526b56d037e05f2598bd0fd2215d6a1e5295e64f73f63f0aec8b915a985d786598"
    );
    assert_eq!(hex(&hmac("sha256", b"Jefe", b"what do ya want for nothing?").unwrap()), hex(&hmac_sha256(b"Jefe", b"what do ya want for nothing?")));
    assert!(hmac("md5", b"key", b"text").is_none());
}

const STRIPE: WebhookSignature = WebhookSignature {
    algorithm: "sha256",
    header: "stripe-signature",
    encoding: "hex",
    prefix: "",
    separator: None,
    composite: Some((",", "v1")),
    signed: "{@t}.{body}",
    timestamp: Some(WebhookTimestamp::Parameter("t", 300)),
    secret: "text",
    secret_prefix: "",
};
const STRIPE_BODY: &[u8] = br#"{"id":"evt_1"}"#;
const LIVE: &str = "t=1700000000,v1=8f7e473b20336a334b618226f0319d0ee3554cf629ab56844465b4530910ce21";
const PREVIOUS: &str = "t=1700000000,v1=05ef06fe3c42008abd51f061b6d4ba9978c831cf95e5e8988bc3209c62793cc0";

fn stripe(value: &str) -> Vec<(String, String)> {
    headers(&[("Stripe-Signature", value)])
}

#[test]
fn verifies_a_composite_header_with_any_v1_signature_and_ignores_other_versions() {
    verify_webhook(&STRIPE, STRIPE_BODY, &stripe(LIVE), "whsec_live", 1700000100).unwrap();
    verify_webhook(&STRIPE, STRIPE_BODY, &stripe(&format!("{},v0=deadbeef", LIVE)), "whsec_live", 1700000000).unwrap();
    verify_webhook(&STRIPE, STRIPE_BODY, &stripe(&LIVE.replace(",v1=", ",v1=00,v1=")), "whsec_live", 1700000000).unwrap();
    let only_v0 = LIVE.replace("v1=", "v0=");
    assert!(verify_webhook(&STRIPE, STRIPE_BODY, &stripe(&only_v0), "whsec_live", 1700000000).unwrap_err().to_string().starts_with("no signature matches"));
}

#[test]
fn refuses_stale_composite_headers_without_a_timestamp_changed_bodies_and_wrong_secrets() {
    let refused = |value: &str, body: &[u8], secret: &str, now: i64| verify_webhook(&STRIPE, body, &stripe(value), secret, now).unwrap_err().to_string();
    assert_eq!(refused(LIVE, STRIPE_BODY, "whsec_live", 1700000301), "the webhook was signed at 1700000000, more than 300 s from now");
    assert_eq!(refused(LIVE, STRIPE_BODY, "whsec_live", 1699999699), "the webhook was signed at 1700000000, more than 300 s from now");
    assert_eq!(refused(&LIVE.replace("t=1700000000,", ""), STRIPE_BODY, "whsec_live", 1700000000), "missing or invalid t in the stripe-signature header");
    assert_eq!(refused(&LIVE.replace("t=1700000000", "t=abc"), STRIPE_BODY, "whsec_live", 1700000000), "missing or invalid t in the stripe-signature header");
    assert!(refused(LIVE, br#"{"id":"evt_2"}"#, "whsec_live", 1700000000).starts_with("no signature matches"));
    assert!(refused(LIVE, STRIPE_BODY, "whsec_other", 1700000000).starts_with("no signature matches"));
    assert!(refused(&LIVE.replace("t=1700000000", "t=1700000200"), STRIPE_BODY, "whsec_live", 1700000200).starts_with("no signature matches"));
    assert_eq!(verify_webhook(&STRIPE, STRIPE_BODY, &[], "whsec_live", 1700000000).unwrap_err().to_string(), "missing stripe-signature header");
}

#[test]
fn accepts_any_of_several_secrets_and_refuses_an_empty_list() {
    verify_webhook(&STRIPE, STRIPE_BODY, &stripe(PREVIOUS), ["whsec_live", "whsec_previous"], 1700000000).unwrap();
    verify_webhook(&STRIPE, STRIPE_BODY, &stripe(PREVIOUS), &["whsec_live", "whsec_previous"][..], 1700000000).unwrap();
    verify_webhook(&STRIPE, STRIPE_BODY, &stripe(PREVIOUS), vec!["whsec_live".to_string(), "whsec_previous".to_string()], 1700000000).unwrap();
    verify_webhook(&STRIPE, STRIPE_BODY, &stripe(PREVIOUS), String::from("whsec_previous"), 1700000000).unwrap();
    assert!(verify_webhook(&STRIPE, STRIPE_BODY, &stripe(PREVIOUS), ["whsec_live", "whsec_older"], 1700000000).unwrap_err().to_string().starts_with("no signature matches"));
    assert_eq!(verify_webhook(&STRIPE, STRIPE_BODY, &stripe(PREVIOUS), Vec::<String>::new(), 1700000000).unwrap_err().to_string(), "no secret was given to verify the webhook with");
    // A secret that is not valid base64 does not stop the others from being tried.
    let body = br#"{"test": 2432232314}"#;
    verify_webhook(&STANDARD, body, &standard_headers(), ["whsec_!!!", SECRET], 1614265330).unwrap();
    assert!(verify_webhook(&STANDARD, body, &standard_headers(), ["whsec_!!!", "whsec_AAAA"], 1614265330).unwrap_err().to_string().starts_with("no signature matches"));
}

#[test]
fn verifies_webhooks_signed_with_hmac_sha1_and_sha512() {
    let body = br#"{"hello":"world"}"#;
    let cases = [
        ("sha1", "hex", "sha1=", "3774a10b725bed2347928357a452df18e162e32e"),
        ("sha512", "base64", "v1,", "qQHCJbyb8cXvoBKlfG0c23lIIf7Wg0xy1gJ+LImHLG5LlH5tXEjnNOmT+GbqL9IcHHofNGAFvB96CAlFdxdB+A=="),
        ("sha512", "hex", "", "a901c225bc9bf1c5efa012a57c6d1cdb794821fed6834c72d6027e2c89872c6e4b947e6d5c48e734e993f866ea2fd21c1c7a1f346005bc1f7a080945771741f8"),
    ];
    for (algorithm, encoding, prefix, digest) in cases {
        let signature = WebhookSignature { algorithm, header: "x-signature", encoding, prefix, separator: None, composite: None, signed: "{body}", timestamp: None, secret: "text", secret_prefix: "" };
        let sent = headers(&[("x-signature", &format!("{}{}", prefix, digest))]);
        verify_webhook(&signature, body, &sent, "s3cret", 0).unwrap();
        assert!(verify_webhook(&signature, body, &sent, "other", 0).is_err(), "{} {}", algorithm, encoding);
    }
    // The algorithm matters: a SHA-256 signature does not verify as SHA-1 or SHA-512.
    let sha256_signature = "sha256=d5d644dccc0b0763243db8acd3c44bab4adda9a2511ed24f2ba86379ff0f8a66";
    for algorithm in ["sha1", "sha512"] {
        let signature = WebhookSignature { algorithm, header: "x-signature", encoding: "hex", prefix: "sha256=", separator: None, composite: None, signed: "{body}", timestamp: None, secret: "text", secret_prefix: "" };
        assert!(verify_webhook(&signature, body, &headers(&[("x-signature", sha256_signature)]), "s3cret", 0).is_err());
    }
    let unknown = WebhookSignature { algorithm: "md5", header: "x-signature", encoding: "hex", prefix: "", separator: None, composite: None, signed: "{body}", timestamp: None, secret: "text", secret_prefix: "" };
    assert_eq!(verify_webhook(&unknown, body, &headers(&[("x-signature", "00")]), "s3cret", 0).unwrap_err().to_string(), "unsupported signature algorithm md5");
}
