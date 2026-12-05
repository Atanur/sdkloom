// @requirement SDKL-HTTP-005
use sdkruntime::runtime::multipart::{boundary_of, MultipartForm};

#[test]
fn encodes_fields_and_files_in_order_with_dispositions_and_the_closing_boundary() {
    let form = MultipartForm::default().field("title", "Q4 \u{fc}").file("report", "q4 \"final\".csv", "text/csv", b"a,b\r\n1,2");
    let want = "--b0undary\r\nContent-Disposition: form-data; name=\"title\"\r\n\r\nQ4 \u{fc}\r\n--b0undary\r\nContent-Disposition: form-data; name=\"report\"; filename=\"q4 %22final%22.csv\"\r\nContent-Type: text/csv\r\n\r\na,b\r\n1,2\r\n--b0undary--\r\n";
    assert_eq!(String::from_utf8(form.encode("b0undary")).unwrap(), want);
}

#[test]
fn a_form_is_immutable_and_its_random_boundary_is_read_back_from_the_body() {
    let empty = MultipartForm::default();
    let one = empty.field("a", "1");
    assert_eq!((empty.parts.len(), one.parts.len()), (0, 1));
    let body = one.to_body();
    let boundary = boundary_of(&body);
    assert!(boundary.starts_with("sdkloom-") && boundary.len() == 44, "{}", boundary);
    assert_ne!(boundary, boundary_of(&one.to_body()));
    assert_eq!(boundary_of(&empty.encode("b")), "b");
}
