// @requirement SDKL-XPILE-001
// @requirement SDKL-HELP-001
use sdkruntime::runtime::lang::{
    js_btoa, js_div, js_get, js_index_of, js_join, js_length, js_number, js_pow, js_rem, js_replace_first, js_same, js_slice, js_sort_numbers, js_sort_strings, js_split, js_str, js_trim,
};
use sdkruntime::runtime::Json;

#[test]
fn string_converts_values_like_javascript() {
    let tenth = 0.1_f64;
    let cases: Vec<(Json, &str)> = vec![
        (Json::Null, "null"), (Json::Bool(true), "true"), (Json::int(2), "2"), (Json::from(2.0), "2"), (Json::from(-0.0), "0"), (Json::from(0.5), "0.5"),
        (Json::from(1e21), "1e+21"), (Json::from(1e-7), "1e-7"), (Json::from(1e-5), "0.00001"), (Json::from(-2.5e-6), "-0.0000025"),
        (Json::from(123456789012.5), "123456789012.5"), (Json::from(tenth + 0.2), "0.30000000000000004"), (Json::from(1e23), "1e+23"),
        (Json::from(8.700326121778885e16), "87003261217788850"), (Json::from(2f64.powi(-44)), "5.684341886080802e-14"),
        (Json::from(f64::NAN), "NaN"), (Json::from(f64::INFINITY), "Infinity"), (Json::Array(vec![Json::int(1), Json::str("a"), Json::Null]), "1,a,"),
        (Json::object(vec![("a", Json::int(1))]), "[object Object]"),
    ];
    for (value, want) in cases {
        assert_eq!(js_str(&value), want, "String({:?})", value);
    }
}

#[test]
fn number_parses_text_like_javascript() {
    for (text, want) in [(" 12 ", 12.0), ("", 0.0), ("0x1F", 31.0), ("-1.5", -1.5), ("1e3", 1000.0), ("Infinity", f64::INFINITY), ("\u{a0} 7 \u{feff}", 7.0), (".5", 0.5)] {
        assert_eq!(js_number(text), want, "Number({:?})", text);
    }
    for text in ["12px", "1e", "--1", "0x", "."] {
        assert!(js_number(text).is_nan(), "Number({:?}) is NaN", text);
    }
}

#[test]
fn operators_follow_javascript() {
    assert_eq!((js_rem(-7, 3).unwrap(), js_rem(7, -3).unwrap()), (-1, 1));
    assert!(js_rem(1, 0).is_err());
    assert_eq!((js_div(1.0, 0.0), js_div(-1.0, 0.0)), (f64::INFINITY, f64::NEG_INFINITY));
    assert!(js_div(0.0, 0.0).is_nan() && js_pow(-8.0, 1.0 / 3.0).is_nan() && js_pow(1.0, f64::INFINITY).is_nan());
    assert_eq!(js_pow(0.0, -1.0), f64::INFINITY);
    assert!(js_same(&Json::int(2), &Json::from(2.0)) && !js_same(&Json::Bool(true), &Json::int(1)) && js_same(&Json::Null, &Json::Null) && !js_same(&Json::str("1"), &Json::int(1)));
}

#[test]
fn base64_and_field_reads() {
    assert_eq!(js_btoa("user:pä").unwrap(), "dXNlcjpw5A==");
    assert!(js_btoa("ş").is_err());
    assert_eq!(js_get(&Json::object(vec![("token", Json::str("t"))]), "token").unwrap(), Json::str("t"));
    assert_eq!(js_get(&Json::Array(vec![]), "token").unwrap(), Json::Null);
    assert_eq!(js_get(&Json::Null, "token").unwrap_err().to_string(), "Cannot read properties of null (reading 'token')");
}

#[test]
fn random_numbers_stay_in_range() {
    for _ in 0..1000 {
        let value = sdkruntime::runtime::lang::js_random();
        assert!((0.0..1.0).contains(&value));
    }
}

#[test]
fn middleware_helpers_make_uuids_and_hmacs_and_read_request_bodies() {
    use sdkruntime::runtime::lang::{js_hmac_sha256_base64, js_hmac_sha256_hex, js_random_uuid};
    let ids: std::collections::HashSet<String> = (0..100).map(|_| js_random_uuid()).collect();
    assert_eq!(ids.len(), 100);
    for id in &ids {
        let bytes = id.as_bytes();
        assert_eq!((id.len(), bytes[8], bytes[14], bytes[23]), (36, b'-', b'4', b'-'), "{}", id);
        assert!(matches!(bytes[19], b'8' | b'9' | b'a' | b'b'), "{}", id);
    }
    assert_eq!(js_hmac_sha256_hex("Jefe", "what do ya want for nothing?"), "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843");
    assert_eq!(js_hmac_sha256_base64("Jefe", "what do ya want for nothing?"), "W9zBRr9gdU5qBCQmCJV1x1oAPwidJzmDnexYuWTsOEM=");
    let request = sdkruntime::runtime::Request::new("POST", "https://a.example").with_body(Some("{\"\u{e9}\":1}".as_bytes().to_vec()));
    assert_eq!(request.text(), "{\"\u{e9}\":1}");
    assert_eq!(sdkruntime::runtime::Request::new("GET", "https://a.example").text(), "");
}

fn strings(items: &[&str]) -> Vec<Json> {
    items.iter().map(|item| Json::str(item)).collect()
}

#[test]
fn string_positions_count_utf16_units_like_javascript() {
    let text = "a\u{1F600}bc";
    assert_eq!(js_length(text), 5);
    assert_eq!(js_index_of(text, "c"), 4);
    assert_eq!(js_index_of(text, "nope"), -1);
    assert_eq!(js_index_of(text, ""), 0);
    assert_eq!(js_slice(text, 3, None), "bc");
    assert_eq!(js_slice(text, 0, Some(1)), "a");
    assert_eq!(js_slice("hello", -3, Some(-1)), "ll");
    assert_eq!(js_slice("hello", 2, Some(1)), "");
    assert_eq!(js_slice("hello", -100, Some(100)), "hello");
}

#[test]
fn trim_strips_exactly_the_javascript_white_space() {
    assert_eq!(js_trim("\u{a0}\u{feff}\u{2028} x y \u{3000}\t\n"), "x y");
    // U+180E and U+200B are not white space in JavaScript.
    assert_eq!(js_length(&js_trim("\u{180e}\u{200b}x\u{200b}\u{180e}")), 5);
}

#[test]
fn split_keeps_every_piece_and_replace_changes_the_first_match_only() {
    assert_eq!(js_split("a,,b,", ","), strings(&["a", "", "b", ""]));
    assert_eq!(js_split("", ","), strings(&[""]));
    assert_eq!(js_replace_first("Mixed-Case e", "e", "E"), "MixEd-Case e");
}

#[test]
fn sorts_strings_by_utf16_units_and_numbers_by_value() {
    assert_eq!(js_sort_strings(&strings(&["b", "\u{ff61}", "\u{1F600}", "a", "B"])).unwrap(), strings(&["B", "a", "b", "\u{1F600}", "\u{ff61}"]));
    let numbers = vec![Json::int(10), Json::int(9), Json::from(1.5), Json::int(-2)];
    assert_eq!(js_sort_numbers(&numbers, false).unwrap(), vec![Json::int(-2), Json::from(1.5), Json::int(9), Json::int(10)]);
    assert_eq!(js_sort_numbers(&numbers, true).unwrap(), numbers);
    assert!(js_sort_numbers(&[Json::int(1), Json::str("2")], false).is_err());
    assert!(js_join(&[Json::str("a"), Json::int(1)], ",").is_err());
    assert_eq!(js_join(&strings(&["a", "b"]), "|").unwrap(), "a|b");
}
