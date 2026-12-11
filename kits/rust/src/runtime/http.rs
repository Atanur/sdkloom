// sdkloom Rust kit: HTTP request and response values, URL building.

use super::errors::Error;
use super::json::Json;
use super::lang::js_str;
use std::fmt;
use std::io::Read;
use std::sync::{Arc, Mutex};

// @block       http.request
// @summary     An HTTP request value whose header names are matched case-insensitively; its with_ methods return changed copies. A stream body (StreamBody) is read once, as it is sent, never collected first; a second send of it (a retry) fails instead of sending an empty body.
// @versions    >=1.70
// @source      [1] https://www.rfc-editor.org/rfc/rfc9110#section-5.1
// @quote       [1] "Field names are case-insensitive"
// @source      [2] https://doc.rust-lang.org/std/io/trait.Read.html
// @quote       [2] "The Read trait allows for reading bytes from a source."
// @retrieved   2026-12-11
// @tests       tests/http.rs
// @tests       tests/streaming.rs
// @requirement SDKL-HTTP-001
// @requirement SDKL-HTTP-014

fn find_header(headers: &[(String, String)], name: &str) -> Option<String> {
    headers.iter().find(|(key, _)| key.eq_ignore_ascii_case(name)).map(|(_, value)| value.clone())
}

fn without_header(headers: &[(String, String)], name: &str) -> Vec<(String, String)> {
    headers.iter().filter(|(key, _)| !key.eq_ignore_ascii_case(name)).cloned().collect()
}

/// Stands for a secret value: `{:?}` of it is `[REDACTED]`. Generated models and options write it in place of every
/// t.secret() field in their Debug output.
#[derive(Clone, Copy, PartialEq, Eq)]
pub struct Redacted;

impl fmt::Debug for Redacted {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("[REDACTED]")
    }
}

/// Whether a header carries credentials: Authorization, Cookie, Set-Cookie, Proxy-Authorization or X-Api-Key, in any case.
pub fn is_sensitive_header(name: &str) -> bool {
    ["authorization", "cookie", "set-cookie", "proxy-authorization", "x-api-key"].iter().any(|sensitive| name.eq_ignore_ascii_case(sensitive))
}

/// The headers with the value of every credential header replaced by `[REDACTED]`; the others stay as they are.
pub fn redact_headers(headers: &[(String, String)]) -> Vec<(String, String)> {
    headers.iter().map(|(name, value)| (name.clone(), if is_sensitive_header(name) { "[REDACTED]".to_string() } else { value.clone() })).collect()
}

/// A request body read as it is sent: the transport takes the reader once and writes it in chunks, so it is never held
/// in memory whole. The copies of a request share it; a second send (a retry) fails because the bytes are gone.
#[derive(Clone)]
pub struct StreamBody(Arc<Mutex<Option<Box<dyn Read + Send>>>>);

impl StreamBody {
    pub fn new(reader: impl Read + Send + 'static) -> StreamBody {
        StreamBody(Arc::new(Mutex::new(Some(Box::new(reader)))))
    }

    /// The reader, once; after that an error: a streamed body can be sent only once.
    pub fn take(&self) -> Result<Box<dyn Read + Send>, Error> {
        self.0
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .take()
            .ok_or_else(|| Error::thrown("the request body is a stream that was already sent; a streamed body can be sent only once"))
    }
}

impl fmt::Debug for StreamBody {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("StreamBody")
    }
}

impl PartialEq for StreamBody {
    fn eq(&self, other: &StreamBody) -> bool {
        Arc::ptr_eq(&self.0, &other.0)
    }
}

/// An HTTP request. Headers keep their order; with_header replaces any value the header had. The body is either bytes
/// (body) or a stream read as it is sent (stream), not both.
/// Its Debug output hides the value of credential headers and shows the size of the body, never its bytes.
#[derive(Clone, PartialEq)]
pub struct Request {
    pub method: String,
    pub url: String,
    pub headers: Vec<(String, String)>,
    pub body: Option<Vec<u8>>,
    pub stream: Option<StreamBody>,
}

impl Request {
    pub fn new(method: &str, url: &str) -> Request {
        Request { method: method.to_string(), url: url.to_string(), headers: Vec::new(), body: None, stream: None }
    }

    /// A copy whose body is read from reader as it is sent.
    pub fn with_stream(&self, reader: impl Read + Send + 'static) -> Request {
        Request { body: None, stream: Some(StreamBody::new(reader)), ..self.clone() }
    }

    /// A copy with a stream body read whole into body (for mocks and tests); the stream is used up.
    pub fn collected(&self) -> Result<Request, Error> {
        match &self.stream {
            None => Ok(self.clone()),
            Some(stream) => {
                let mut bytes = Vec::new();
                stream.take()?.read_to_end(&mut bytes).map_err(|error| Error::thrown(format!("reading the request body failed: {}", error)))?;
                Ok(Request { body: Some(bytes), stream: None, ..self.clone() })
            }
        }
    }

    pub fn header(&self, name: &str) -> Option<String> {
        find_header(&self.headers, name)
    }

    pub fn with_header(&self, name: &str, value: &str) -> Request {
        let mut headers = without_header(&self.headers, name);
        headers.push((name.to_string(), value.to_string()));
        Request { headers, ..self.clone() }
    }

    pub fn without_header(&self, name: &str) -> Request {
        Request { headers: without_header(&self.headers, name), ..self.clone() }
    }

    pub fn with_url(&self, url: &str) -> Request {
        Request { url: url.to_string(), ..self.clone() }
    }

    pub fn with_body(&self, body: Option<Vec<u8>>) -> Request {
        Request { body, stream: None, ..self.clone() }
    }

    /// The body as UTF-8 text (invalid bytes become U+FFFD), "" without one or for a stream body (it is not read).
    pub fn text(&self) -> String {
        self.body.as_deref().map(|body| String::from_utf8_lossy(body).into_owned()).unwrap_or_default()
    }
}

impl fmt::Debug for Request {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Request")
            .field("method", &self.method)
            .field("url", &self.url)
            .field("headers", &redact_headers(&self.headers))
            .field("body", &self.body.as_ref().map(|body| format!("{} bytes", body.len())))
            .field("stream", &self.stream)
            .finish()
    }
}

// @end

// @block       http.response
// @summary     A received HTTP response whose body can be read as bytes, text or JSON any number of times, or as a stream as it arrives when the transport streamed it (event streams and stream results, which are never collected in memory).
// @versions    >=1.70
// @source      [1] https://doc.rust-lang.org/std/string/struct.String.html#method.from_utf8_lossy
// @quote       [1] "Converts a slice of bytes to a string, including invalid characters."
// @retrieved   2026-12-05
// @tests       tests/http.rs
// @requirement SDKL-HTTP-003

/// A body read as it arrives, shared by the copies of its response: whoever reads first gets the bytes.
#[derive(Clone)]
pub struct BodyStream(Arc<Mutex<Box<dyn Read + Send>>>);

impl BodyStream {
    pub fn new(reader: impl Read + Send + 'static) -> BodyStream {
        BodyStream(Arc::new(Mutex::new(Box::new(reader))))
    }
}

impl Read for BodyStream {
    fn read(&mut self, buffer: &mut [u8]) -> std::io::Result<usize> {
        self.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).read(buffer)
    }
}

impl fmt::Debug for BodyStream {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("BodyStream")
    }
}

impl PartialEq for BodyStream {
    fn eq(&self, other: &BodyStream) -> bool {
        Arc::ptr_eq(&self.0, &other.0)
    }
}

/// A received HTTP response; body holds all of it, except for a streamed response (an event stream), whose body is
/// empty and whose bytes are read from stream as they arrive.
/// Its Debug output hides the value of credential headers and shows the size of the body, never its bytes.
#[derive(Clone, PartialEq)]
pub struct Response {
    pub status: u16,
    pub headers: Vec<(String, String)>,
    pub body: Vec<u8>,
    pub stream: Option<BodyStream>,
}

impl fmt::Debug for Response {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Response")
            .field("status", &self.status)
            .field("headers", &redact_headers(&self.headers))
            .field("body", &format!("{} bytes", self.body.len()))
            .field("stream", &self.stream)
            .finish()
    }
}

impl Response {
    pub fn new(status: u16, headers: Vec<(String, String)>, body: Vec<u8>) -> Response {
        Response { status, headers, body, stream: None }
    }

    /// The body as it arrives: the stream of a streamed response, else the buffered body.
    pub fn body_reader(&self) -> BodyStream {
        match &self.stream {
            Some(stream) => stream.clone(),
            None => BodyStream::new(std::io::Cursor::new(self.body.clone())),
        }
    }

    pub fn header(&self, name: &str) -> Option<String> {
        find_header(&self.headers, name)
    }

    pub fn text(&self) -> String {
        String::from_utf8_lossy(&self.body).into_owned()
    }

    /// The body as JSON; an empty body is null.
    pub fn json(&self) -> Result<Json, Error> {
        let text = self.text();
        if text.trim().is_empty() {
            return Ok(Json::Null);
        }
        Json::parse(&text).map_err(Error::thrown)
    }
}

// @end

// @block       http.url
// @summary     Builds a request URL: percent-encodes path parameters like encodeURIComponent and appends query parameters in order as browsers encode forms, like the TypeScript kit. A path parameter of "." or ".." is refused with an ArgumentError: URL parsers read it as a step up the path, even percent-encoded. A {+name} placeholder (RFC 6570 reserved expansion, limited to "/") takes a value that spans segments, each encoded on its own.
// @versions    >=1.70
// @source      [1] https://www.rfc-editor.org/rfc/rfc3986#section-2.1
// @quote       [1] "A percent-encoding mechanism is used to represent a data octet in a component when that octet's corresponding character is outside the allowed set or is being used as a delimiter of, or within, the component."
// @source      [2] https://url.spec.whatwg.org/#application-x-www-form-urlencoded-percent-encode-set
// @quote       [2] "The application/x-www-form-urlencoded percent-encode set contains all code points, except the ASCII alphanumeric, U+002A (*), U+002D (-), U+002E (.), and U+005F (_)."
// @source      [3] https://www.rfc-editor.org/rfc/rfc3986#section-3.3
// @quote       [3] "also known as dot-segments, are defined for relative reference within the path name hierarchy."
// @source      [4] https://www.rfc-editor.org/rfc/rfc6570#section-3.2.3
// @quote       [4] "is identical to simple string expansion except that the substituted values may also contain pct-encoded triplets and characters in the reserved set."
// @retrieved   2026-12-05
// @tests       tests/http.rs
// @requirement SDKL-HTTP-002

fn percent(text: &str, keep: impl Fn(u8) -> bool, space_as_plus: bool) -> String {
    let mut out = String::new();
    for byte in text.bytes() {
        if byte == b' ' && space_as_plus {
            out.push('+');
        } else if byte.is_ascii_alphanumeric() || keep(byte) {
            out.push(byte as char);
        } else {
            out.push_str(&format!("%{:02X}", byte));
        }
    }
    out
}

/// encodeURIComponent: letters, digits and - _ . ! ~ * ' ( ) stay.
pub fn path_segment(text: &str) -> String {
    percent(text, |b| b"-_.!~*'()".contains(&b), false)
}

/// A path parameter as one encoded segment. "." and ".." are refused: URL parsers treat them, even percent-encoded, as
/// steps up the path, so the request would reach another resource.
pub fn path_parameter(name: &str, text: &str) -> Result<String, Error> {
    if text == "." || text == ".." {
        return Err(Error::Argument(format!("path parameter {} cannot be \"{}\": a URL would read it as a step up the path", name, text)));
    }
    Ok(path_segment(text))
}

/// application/x-www-form-urlencoded: space is "+", "*" - . _ stay, everything else is encoded.
pub fn form(text: &str) -> String {
    percent(text, |b| b"*-._".contains(&b), true)
}

/// A parameter value as text, like the other kits: true/false, 2 (not 2.0), 1e-7.
pub fn scalar(value: &Json) -> String {
    js_str(value)
}

/// Joins base and template, fills {name} and {+name} from path (absent names fail) and appends the query; Null values are left out
/// and arrays repeat the name.
pub fn build_url(base: &str, template: &str, path: &[(&str, Json)], query: &[(&str, Json)]) -> Result<String, Error> {
    let mut filled = String::new();
    let mut rest = template;
    while let Some(start) = rest.find('{') {
        let end = rest[start..].find('}').map(|offset| start + offset).ok_or_else(|| Error::thrown(format!("invalid path template {}", template)))?;
        filled.push_str(&rest[..start]);
        // {+name} (RFC 6570 reserved expansion, limited to "/"): the value may span segments, each encoded on its own.
        let placeholder = &rest[start + 1..end];
        let (reserved, name) = match placeholder.strip_prefix('+') {
            Some(name) => (true, name),
            None => (false, placeholder),
        };
        let value = path.iter().find(|(key, _)| *key == name).map(|(_, value)| value).ok_or_else(|| Error::Argument(format!("missing path parameter {}", name)))?;
        let text = scalar(value);
        if reserved {
            let segments: Result<Vec<String>, Error> = text.split('/').map(|segment| path_parameter(name, segment)).collect();
            filled.push_str(&segments?.join("/"));
        } else {
            filled.push_str(&path_parameter(name, &text)?);
        }
        rest = &rest[end + 1..];
    }
    filled.push_str(rest);
    let mut pairs = Vec::new();
    for (name, value) in query {
        let items = match value {
            Json::Null => Vec::new(),
            Json::Array(items) => items.iter().collect(),
            other => vec![other],
        };
        for item in items {
            pairs.push(format!("{}={}", form(name), form(&scalar(item))));
        }
    }
    let mut url = format!("{}{}", base.trim_end_matches('/'), filled);
    if !pairs.is_empty() {
        url.push('?');
        url.push_str(&pairs.join("&"));
    }
    Ok(url)
}

// @end
