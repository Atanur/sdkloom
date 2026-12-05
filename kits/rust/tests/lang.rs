// @requirement SDKL-XPILE-001
use sdkruntime::runtime::lang::{js_btoa, js_div, js_get, js_number, js_pow, js_rem, js_same, js_str};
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
