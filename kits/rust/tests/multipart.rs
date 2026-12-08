// @requirement SDKL-HTTP-005
// @requirement SDKL-HTTP-013
use sdkruntime::runtime::multipart::{boundary_of, MultipartForm, MultipartPart, PartSpec};
use sdkruntime::runtime::Error;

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

const PARTS: [PartSpec; 2] = [PartSpec { name: "caption", file: false, optional: true, content_type: None }, PartSpec { name: "file", file: true, optional: false, content_type: Some("text/csv") }];

fn message(form: &MultipartForm) -> String {
    match form.check_parts(&PARTS) {
        Err(Error::Argument(message)) => message,
        other => panic!("{:?}", other.map(|_| ())),
    }
}

#[test]
fn a_typed_form_is_checked_required_parts_files_and_fields_and_unknown_parts() {
    let ok = MultipartForm::default().file("file", "a.csv", "text/csv", b"");
    assert!(ok.check_parts(&PARTS).is_ok());
    assert!(message(&MultipartForm::default().field("caption", "x")).contains("part file is required"));
    assert!(message(&ok.field("extra", "x")).contains("part extra is not one of caption, file"));
    assert!(message(&MultipartForm::default().field("file", "x")).contains("part file must be a file"));
    assert!(message(&MultipartForm::default().file("caption", "c.txt", "text/plain", b"").file("file", "a.csv", "text/csv", b"")).contains("part caption is a text field"));
}

#[test]
fn a_file_without_a_content_type_takes_the_one_its_part_declares() {
    let form = MultipartForm { parts: vec![MultipartPart { name: "file".into(), value: vec![], filename: Some("a.csv".into()), content_type: None }] };

    assert_eq!(form.check_parts(&PARTS).unwrap().parts[0].content_type.as_deref(), Some("text/csv"));
    assert_eq!(MultipartForm::default().file("file", "a.csv", "", b"").check_parts(&PARTS).unwrap().parts[0].content_type.as_deref(), Some("text/csv"));
    assert_eq!(MultipartForm::default().file("file", "a.csv", "text/plain", b"").check_parts(&PARTS).unwrap().parts[0].content_type.as_deref(), Some("text/plain"));
}
