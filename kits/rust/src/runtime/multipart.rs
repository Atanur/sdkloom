// sdkloom Rust kit: multipart/form-data request bodies.

use super::errors::Error;

// @block       http.multipart
// @summary     A multipart/form-data body (RFC 7578) built from text fields and files, immutable; encoded with a random boundary, one part per field with a Content-Disposition naming it (and the file name for files), quotes and line breaks in names percent-encoded.
// @versions    >=1.70
// @source      [1] https://www.rfc-editor.org/rfc/rfc7578#section-4.2
// @quote       [1] "Each part MUST contain a Content-Disposition header field"
// @source      [2] https://www.rfc-editor.org/rfc/rfc7578#section-4.1
// @quote       [2] "As with other multipart types, the parts are delimited with a boundary delimiter"
// @retrieved   2026-12-06
// @tests       tests/multipart.rs
// @requirement SDKL-HTTP-005
// @requirement SDKL-HTTP-013

/// A text field, or a file when filename is set.
#[derive(Clone, Debug, PartialEq)]
pub struct MultipartPart {
    pub name: String,
    pub value: Vec<u8>,
    pub filename: Option<String>,
    pub content_type: Option<String>,
}

/// Text fields and files in order: `MultipartForm::default().field("title", "Q4").file("report", "q4.pdf", "application/pdf", data)`.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct MultipartForm {
    pub parts: Vec<MultipartPart>,
}

/// One named part of a typed multipart body: a text field or a file, required unless optional. `content_type` is what
/// a file is sent with when the form gives none.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct PartSpec {
    pub name: &'static str,
    pub file: bool,
    pub optional: bool,
    pub content_type: Option<&'static str>,
}

fn quoted(text: &str) -> String {
    format!("\"{}\"", text.replace('"', "%22").replace('\r', "%0D").replace('\n', "%0A"))
}

impl MultipartForm {
    /// A copy with a text field added.
    pub fn field(&self, name: &str, value: &str) -> MultipartForm {
        self.with(MultipartPart { name: name.to_string(), value: value.as_bytes().to_vec(), filename: None, content_type: None })
    }

    /// A copy with a file added; an empty content type is none (a typed form then gives the declared one).
    pub fn file(&self, name: &str, filename: &str, content_type: &str, data: &[u8]) -> MultipartForm {
        self.with(MultipartPart { name: name.to_string(), value: data.to_vec(), filename: Some(filename.to_string()), content_type: if content_type.is_empty() { None } else { Some(content_type.to_string()) } })
    }

    /// Checks the form against the parts its operation names: every part must be named, a required one present, a text
    /// field without a file name and a file with one; each problem is an Error::Argument. Returns the form with the
    /// declared content type on files that have none.
    pub fn check_parts(&self, specs: &[PartSpec]) -> Result<MultipartForm, Error> {
        let names: Vec<&str> = specs.iter().map(|spec| spec.name).collect();
        let mut parts = Vec::new();
        for part in &self.parts {
            let spec = specs.iter().find(|spec| spec.name == part.name).ok_or_else(|| Error::Argument(format!("multipart part {} is not one of {}", part.name, names.join(", "))))?;
            if spec.file && part.filename.is_none() {
                return Err(Error::Argument(format!("multipart part {} must be a file", part.name)));
            }
            if !spec.file && part.filename.is_some() {
                return Err(Error::Argument(format!("multipart part {} is a text field, not a file", part.name)));
            }
            let mut part = part.clone();
            if part.filename.is_some() && part.content_type.is_none() {
                part.content_type = spec.content_type.map(str::to_string);
            }
            parts.push(part);
        }
        if let Some(missing) = specs.iter().find(|spec| !spec.optional && !self.parts.iter().any(|part| part.name == spec.name)) {
            return Err(Error::Argument(format!("multipart part {} is required", missing.name)));
        }
        Ok(MultipartForm { parts })
    }

    fn with(&self, part: MultipartPart) -> MultipartForm {
        let mut parts = self.parts.clone();
        parts.push(part);
        MultipartForm { parts }
    }

    /// The body for this boundary.
    pub fn encode(&self, boundary: &str) -> Vec<u8> {
        let mut out = Vec::new();
        for part in &self.parts {
            let mut head = format!("--{}\r\nContent-Disposition: form-data; name={}", boundary, quoted(&part.name));
            if let Some(filename) = &part.filename {
                head.push_str(&format!("; filename={}\r\nContent-Type: {}", quoted(filename), part.content_type.as_deref().unwrap_or("application/octet-stream")));
            }
            head.push_str("\r\n\r\n");
            out.extend_from_slice(head.as_bytes());
            out.extend_from_slice(&part.value);
            out.extend_from_slice(b"\r\n");
        }
        out.extend_from_slice(format!("--{}--\r\n", boundary).as_bytes());
        out
    }

    /// The body with a random boundary; the client reads the boundary back from its first line.
    pub fn to_body(&self) -> Vec<u8> {
        self.encode(&format!("sdkloom-{}", super::lang::js_random_uuid()))
    }
}

/// The boundary of an encoded body: its first line without the leading "--" (and the trailing "--" of an empty form).
pub fn boundary_of(body: &[u8]) -> String {
    let first = body.split(|byte| *byte == b'\r').next().unwrap_or(&[]);
    let text = String::from_utf8_lossy(first);
    let text = text.strip_prefix("--").unwrap_or(&text);
    text.strip_suffix("--").unwrap_or(text).to_string()
}

// @end
