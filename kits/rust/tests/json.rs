// @requirement SDKL-JSON-001
// @requirement SDKL-JSON-002
// @requirement SDKL-JSON-003
// @requirement SDKL-JSON-004
use sdkruntime::runtime::models::{as_bytes, as_date, as_datetime, as_decimal, as_unknown, as_unknown_not_null, as_uuid, base64_encode, has_fields, as_enum, as_integer, as_list, as_string, extra, json_kind, nullable, one_of_mismatch, optional, required, Decimal, ToJson};
use sdkruntime::runtime::Json;

fn parse(text: &str) -> Json {
    Json::parse(text).unwrap()
}

#[test]
fn parsing_keeps_numbers_exact_and_fields_in_order() {
    let value = parse(r#"{"b":9007199254740993,"a":"şç😀","c":[true,null,1.50]}"#);
    assert_eq!(value.to_json_string(), r#"{"b":9007199254740993,"a":"şç😀","c":[true,null,1.50]}"#);
    for bad in ["", "{", "[1,]", "{\"a\" 1}", "01", "tru", "\"x", "1 2"] {
        assert!(Json::parse(bad).is_err(), "{} must not parse", bad);
    }
}

#[test]
fn decoders_check_types_and_name_paths() {
    let object = parse(r#"{"n":2.0,"big":9007199254740993,"d":"10.50","e":"brand_new","x":"s"}"#);
    assert_eq!(required(&object, "n", "$", as_integer).unwrap(), 2);
    assert_eq!(required(&object, "big", "$", as_integer).unwrap(), 9007199254740993);
    assert_eq!(required(&object, "d", "$", as_decimal).unwrap(), Decimal::new("10.50"));
    assert_eq!(required(&object, "e", "$", |v, p| as_enum(v, p, &["a", "b"])).unwrap(), "brand_new");
    let error = required(&object, "x", "$", as_integer).unwrap_err();
    assert_eq!(format!("{}: {}", error.path, error.message), r#"$.x: expected an integer, got string "s""#);
    let missing = required(&object, "missing", "$", as_string).unwrap_err();
    assert_eq!((missing.path.as_str(), missing.message.as_str()), ("$.missing", "is required"));
    let list = as_list(&parse(r#"["1"]"#), "$.items", as_integer).unwrap_err();
    assert_eq!(list.path, "$.items[0]");
}

#[test]
fn int64_keeps_every_digit_and_refuses_what_does_not_fit() {
    let object = parse(r#"{"max":9223372036854775807,"min":-9223372036854775808,"over":9223372036854775808,"under":-9223372036854775809}"#);
    assert_eq!(required(&object, "max", "$", as_integer).unwrap(), i64::MAX);
    assert_eq!(required(&object, "min", "$", as_integer).unwrap(), i64::MIN);
    assert!(required(&object, "over", "$", as_integer).is_err());
    assert!(required(&object, "under", "$", as_integer).is_err());
}

#[test]
fn optional_nullable_and_extra_fields() {
    let object = parse(r#"{"a":null,"b":"x"}"#);
    assert_eq!(optional(&object, "missing", "$", as_string).unwrap(), None);
    // Many servers send null for a field they leave out: for an optional field that cannot be null it reads as absent,
    // while a nullable one keeps the null.
    let nulls = parse(r#"{"n":null}"#);
    assert_eq!(optional(&nulls, "n", "$", as_string).unwrap(), None);
    assert_eq!(optional(&nulls, "n", "$", |v, p| nullable(v, p, as_string)).unwrap(), Some(None));
    assert_eq!(required(&object, "a", "$", |v, p| nullable(v, p, as_string)).unwrap(), None);
    assert_eq!(optional(&object, "b", "$", |v, p| nullable(v, p, as_string)).unwrap(), Some(Some("x".to_string())));
    assert_eq!(extra(&object, &["a"]), vec![("b".to_string(), Json::str("x"))]);
}

#[test]
fn decimals_are_plain_and_exact() {
    for (text, want) in [("1E+3", "1000"), ("1.5e-2", "0.015"), ("-0.0", "0.0"), ("12.30", "12.30")] {
        assert_eq!(as_decimal(&parse(text), "$").unwrap(), Decimal::new(want), "{}", text);
    }
}

#[test]
fn values_write_back_as_json_like_javascript() {
    let tenth = 0.1_f64;
    let value = Json::object(vec![("a", 1_i64.to_json()), ("c", "ş<&>".to_json()), ("d", Decimal::new("1.50").to_json()), ("e", Option::<String>::None.to_json()), ("f", (tenth + 0.2).to_json()), ("g", vec![1e21, 1e-7].to_json())]);
    assert_eq!(value.to_json_string(), r#"{"a":1,"c":"ş<&>","d":"1.50","e":null,"f":0.30000000000000004,"g":[1e+21,1e-7]}"#);
}

#[test]
fn duplicates_and_surrogates_are_handled_like_javascript() {
    assert_eq!(parse(r#"{"a":1,"b":2,"a":3}"#).to_json_string(), r#"{"b":2,"a":3}"#);
    assert_eq!(parse(r#""\ud800A""#), Json::str("\u{FFFD}A"));
    assert_eq!(parse(r#""😀""#), Json::str("😀"));
    assert!(Json::parse(r#""\u+041""#).is_err());
    let fields: String = (0..50000).map(|index| format!("\"k{}\":{},", index, index)).collect();
    let started = std::time::Instant::now();
    let big = parse(&format!("{{{}\"end\":0}}", fields));
    assert!(started.elapsed().as_secs() < 5, "50000 fields took {:?}", started.elapsed());
    assert!(matches!(big, Json::Object(ref items) if items.len() == 50001));
}

#[test]
fn non_finite_numbers_are_written_as_null_and_decimal_exponents_are_bounded() {
    assert_eq!(Json::object(vec![("x", Json::from(f64::NAN))]).to_json_string(), r#"{"x":null}"#);
    assert_eq!(as_decimal(&parse("1.5e-2"), "$").unwrap(), Decimal::new("0.015"));
    assert!(as_decimal(&parse("1e999999999999"), "$").is_err());
}

#[test]
fn json_kind_names_what_json_calls_a_value_and_one_of_mismatch_lists_the_accepted_kinds() {
    let kinds: Vec<&str> = ["null", "\"a\"", "true", "1.5", "[1]", "{}"].iter().map(|text| json_kind(&parse(text))).collect();
    assert_eq!(kinds, ["null", "string", "boolean", "number", "array", "object"]);
    let error = one_of_mismatch("$.to", &["string", "array"], &parse("5"));
    assert_eq!(error.path, "$.to");
    assert_eq!(error.message, "expected a value of one of these JSON kinds: string, array, got number 5");
}

fn text(value: &str) -> Json {
    Json::str(value)
}

#[test]
fn dates_and_date_times_are_checked_and_kept_as_received() {
    for good in ["2026-01-01T00:00:00Z", "2024-02-29t23:59:60.123456+23:59", "2000-02-29T00:00:00-00:30"] {
        assert_eq!(as_datetime(&text(good), "$").unwrap(), good);
    }
    for bad in ["", "2026-01-01", "2026-01-01 00:00:00Z", "2026-13-01T00:00:00Z", "2023-02-29T00:00:00Z", "1900-02-29T00:00:00Z", "2026-04-31T00:00:00Z", "2026-01-01T24:00:00Z", "2026-01-01T00:60:00Z", "2026-01-01T00:00:61Z", "2026-01-01T00:00:00", "2026-01-01T00:00:00.Z", "2026-01-01T00:00:00+24:00", "2026-01-01T00:00:00+01:60", "2026-01-01T00:00:00+0100", "2026-01-01T00:00:00Zx"] {
        assert!(as_datetime(&text(bad), "$.at").is_err(), "{} must be refused", bad);
    }
    assert_eq!(as_datetime(&text("x"), "$.at").unwrap_err().message, r#"expected an RFC 3339 date-time, got string "x""#);
    assert!(as_datetime(&Json::int(1), "$").is_err());
    assert_eq!(as_date(&text("2000-02-29"), "$").unwrap(), "2000-02-29");
    for bad in ["2023-02-29", "2026-00-10", "2026-01-32", "2026-1-01", "2026-01-01T00:00:00Z"] {
        assert!(as_date(&text(bad), "$").is_err(), "{} must be refused", bad);
    }
}

#[test]
fn uuids_are_hex_and_dash_in_either_case() {
    for good in ["00000000-0000-4000-8000-000000000000", "AAAAAAAA-bbbb-Cccc-8000-00000000000F"] {
        assert_eq!(as_uuid(&text(good), "$").unwrap(), good);
    }
    for bad in ["", "00000000000040008000000000000000", "00000000-0000-4000-8000-00000000000", "00000000-0000-4000-8000-00000000000g", "{00000000-0000-4000-8000-000000000000}"] {
        assert!(as_uuid(&text(bad), "$").is_err(), "{} must be refused", bad);
    }
}

#[test]
fn bytes_are_base64_with_optional_padding_on_read() {
    assert_eq!(base64_encode(&[]), "");
    assert_eq!(base64_encode(b"a"), "YQ==");
    assert_eq!(base64_encode(b"ab"), "YWI=");
    assert_eq!(base64_encode(&[0xfb, 0xff]), "+/8=");
    for (encoded, expected) in [("", vec![]), ("YQ==", b"a".to_vec()), ("YQ", b"a".to_vec()), ("YWI", b"ab".to_vec()), ("YWJj", b"abc".to_vec()), ("+/8", vec![0xfb, 0xff])] {
        assert_eq!(as_bytes(&text(encoded), "$").unwrap(), expected, "{}", encoded);
    }
    for bad in ["-_8", "YQ=", "YQ===", "====", "Y", "YQQQQ", "YQ ==", "YQ\n", "Y=Q="] {
        let error = as_bytes(&text(bad), "$.blob").unwrap_err();
        assert!(error.message.starts_with("expected base64 bytes"), "{} gave {}", bad, error.message);
    }
    assert_eq!(vec![1u8, 2, 3].to_json(), text("AQID"));
}

#[test]
fn unknown_keeps_any_value_and_fields_refuse_null() {
    let value = parse(r#"{"a":[1,null,{"b":1.50}]}"#);
    assert_eq!(as_unknown(&value, "$").unwrap(), value);
    assert_eq!(as_unknown(&Json::Null, "$").unwrap(), Json::Null);
    assert!(as_unknown_not_null(&Json::Null, "$.data").is_err());
    assert_eq!(as_unknown_not_null(&value, "$").unwrap().to_json_string(), r#"{"a":[1,null,{"b":1.50}]}"#);
}

#[test]
fn object_variants_are_told_apart_by_required_fields() {
    let object = parse(r#"{"field":"a","equals":null}"#);
    assert!(has_fields(&object, &["field", "equals"]));
    assert!(!has_fields(&object, &["op"]));
    assert!(has_fields(&object, &[]));
}
