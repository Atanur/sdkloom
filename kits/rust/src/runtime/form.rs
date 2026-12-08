// sdkloom Rust kit: application/x-www-form-urlencoded request bodies.

use super::errors::Error;
use super::http::{form, scalar};
use super::json::Json;

// @block       http.form
// @summary     Encodes a model as an application/x-www-form-urlencoded body: fields under their wire names sorted by name, each as name=value percent-encoded like a query string, a list repeating its name, absent and null fields left out.
// @versions    >=1.70
// @source      [1] https://url.spec.whatwg.org/#concept-urlencoded-serializer
// @quote       [1] "The application/x-www-form-urlencoded serializer, given tuples (a list of name-value tuples) and encoding (an encoding) with default UTF-8, runs these steps."
// @source      [2] https://url.spec.whatwg.org/#application-x-www-form-urlencoded-percent-encode-set
// @quote       [2] "The application/x-www-form-urlencoded percent-encode set contains all code points, except the ASCII alphanumeric, U+002A (*), U+002D (-), U+002E (.), and U+005F (_)."
// @retrieved   2026-12-08
// @tests       tests/form.rs
// @requirement SDKL-HTTP-007

/// The Content-Type of a form body.
pub const FORM_TYPE: &str = "application/x-www-form-urlencoded";

/// The form body for a model's JSON (an object of scalars and lists of scalars).
pub fn encode_form(value: &Json) -> Result<Vec<u8>, Error> {
    let fields = match value {
        Json::Object(fields) => fields,
        _ => return Err(Error::Argument("a form body must be an object".to_string())),
    };
    let mut sorted: Vec<&(String, Json)> = fields.iter().collect();
    sorted.sort_by(|a, b| a.0.cmp(&b.0));
    let mut pairs = Vec::new();
    for (name, field) in sorted {
        let items: Vec<&Json> = match field {
            Json::Null => continue,
            Json::Array(items) => items.iter().collect(),
            other => vec![other],
        };
        for item in items {
            if matches!(item, Json::Object(_) | Json::Array(_)) {
                return Err(Error::Argument(format!("form field {} must be text, a number, a bool or a list of them", name)));
            }
            if !matches!(item, Json::Null) {
                pairs.push(format!("{}={}", form(name), form(&scalar(item))));
            }
        }
    }
    Ok(pairs.join("&").into_bytes())
}
// @end
