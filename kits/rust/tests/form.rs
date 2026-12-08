// @requirement SDKL-HTTP-007
use sdkruntime::runtime::form::{encode_form, FORM_TYPE};
use sdkruntime::runtime::*;

fn text(value: &Json) -> String {
    String::from_utf8(encode_form(value).unwrap()).unwrap()
}

#[test]
fn sorts_fields_repeats_lists_and_leaves_out_null_fields() {
    let body = Json::object(vec![
        ("scope", Json::Array(vec![Json::str("read"), Json::str("write")])),
        ("grant_type", Json::str("client_credentials")),
        ("gone", Json::Null),
        ("client_id", Json::str("app 1")),
    ]);

    assert_eq!(FORM_TYPE, "application/x-www-form-urlencoded");
    assert_eq!(text(&body), "client_id=app+1&grant_type=client_credentials&scope=read&scope=write");
}

#[test]
fn percent_encodes_like_a_query_and_writes_numbers_and_bools_as_text() {
    let body = Json::object(vec![
        ("a", Json::str("a&b=c~d \u{fc}")),
        ("n", Json::int(3600)),
        ("big", Json::Number("9223372036854775807".into())),
        ("on", Json::Bool(true)),
        ("off", Json::Bool(false)),
        ("ratio", Json::float(0.5)),
    ]);

    assert_eq!(text(&body), "a=a%26b%3Dc%7Ed+%C3%BC&big=9223372036854775807&n=3600&off=false&on=true&ratio=0.5");
}

#[test]
fn refuses_what_is_not_an_object_and_nested_values() {
    assert!(matches!(encode_form(&Json::str("x")), Err(Error::Argument(_))));
    assert!(matches!(encode_form(&Json::Array(vec![])), Err(Error::Argument(_))));
    assert!(matches!(encode_form(&Json::object(vec![("nested", Json::object(vec![("a", Json::int(1))]))])), Err(Error::Argument(_))));
    assert!(matches!(encode_form(&Json::object(vec![("nested", Json::Array(vec![Json::Array(vec![])]))])), Err(Error::Argument(_))));
}
