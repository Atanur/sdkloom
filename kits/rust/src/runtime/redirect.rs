// sdkloom Rust kit: following redirects.

use super::errors::Error;
use super::http::{Request, Response};

// @block       client.redirect
// @summary     Follows 301, 302, 303, 307 and 308 responses that have a Location, in one place for every transport (the default transport never follows): up to max_redirects redirects per attempt (default 5, 0 is off), Location resolved against the request's URL by a hand-written RFC 3986 section 5 reference resolver, never from https to http, 303 (and 301 or 302 for a method other than GET or HEAD) becoming a GET without body, Content-Type or Content-Length, and Authorization, Cookie and Proxy-Authorization removed for good once the origin (scheme, host, port) changes. At the limit the last 3xx is the response.
// @versions    >=1.70
// @source      [1] https://www.rfc-editor.org/rfc/rfc9110#section-15.4
// @quote       [1] "The 3xx (Redirection) class of status code indicates that further action needs to be taken by the user agent in order to fulfill the request."
// @source      [2] https://www.rfc-editor.org/rfc/rfc3986#section-5
// @quote       [2] "This section defines the process of resolving a URI reference within a context that allows relative references"
// @retrieved   2026-12-11
// @tests       tests/redirect.rs
// @requirement SDKL-HTTP-014

/// Redirects followed per attempt unless the client says otherwise.
pub const DEFAULT_MAX_REDIRECTS: u32 = 5;

const FOLLOWED: [u16; 5] = [301, 302, 303, 307, 308];
const CREDENTIAL_HEADERS: [&str; 3] = ["authorization", "cookie", "proxy-authorization"];

/// The five parts of a URI reference (RFC 3986 appendix B); an absent part is None, an empty one Some("").
struct Parts<'a> {
    scheme: Option<&'a str>,
    authority: Option<&'a str>,
    path: &'a str,
    query: Option<&'a str>,
    fragment: Option<&'a str>,
}

fn is_scheme(text: &str) -> bool {
    let mut bytes = text.bytes();
    bytes.next().is_some_and(|first| first.is_ascii_alphabetic()) && bytes.all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'+' | b'-' | b'.'))
}

fn split(reference: &str) -> Parts<'_> {
    let (rest, fragment) = match reference.split_once('#') {
        Some((rest, fragment)) => (rest, Some(fragment)),
        None => (reference, None),
    };
    let (rest, query) = match rest.split_once('?') {
        Some((rest, query)) => (rest, Some(query)),
        None => (rest, None),
    };
    let (scheme, rest) = match rest.split_once(':') {
        Some((scheme, after)) if is_scheme(scheme) => (Some(scheme), after),
        _ => (None, rest),
    };
    let (authority, path) = match rest.strip_prefix("//") {
        Some(after) => match after.find('/') {
            Some(end) => (Some(&after[..end]), &after[end..]),
            None => (Some(after), ""),
        },
        None => (None, rest),
    };
    Parts { scheme, authority, path, query, fragment }
}

/// RFC 3986 section 5.2.4: "." and ".." segments removed.
fn remove_dot_segments(path: &str) -> String {
    let mut output: Vec<&str> = Vec::new();
    let segments: Vec<&str> = path.split('/').collect();
    for (index, segment) in segments.iter().enumerate() {
        let last = index + 1 == segments.len();
        match *segment {
            "." => {
                if last {
                    output.push("");
                }
            }
            ".." => {
                if output.len() > 1 || output.first().is_some_and(|first| !first.is_empty()) {
                    output.pop();
                }
                if last {
                    output.push("");
                }
            }
            other => output.push(other),
        }
    }
    let joined = output.join("/");
    if path.starts_with('/') && !joined.starts_with('/') {
        format!("/{}", joined)
    } else {
        joined
    }
}

fn merge(base: &Parts, reference_path: &str) -> String {
    if base.authority.is_some() && base.path.is_empty() {
        return format!("/{}", reference_path);
    }
    match base.path.rfind('/') {
        Some(at) => format!("{}{}", &base.path[..=at], reference_path),
        None => reference_path.to_string(),
    }
}

fn compose(scheme: Option<&str>, authority: Option<&str>, path: &str, query: Option<&str>, fragment: Option<&str>) -> String {
    let mut out = String::new();
    if let Some(scheme) = scheme {
        out.push_str(scheme);
        out.push(':');
    }
    if let Some(authority) = authority {
        out.push_str("//");
        out.push_str(authority);
    }
    out.push_str(path);
    if let Some(query) = query {
        out.push('?');
        out.push_str(query);
    }
    if let Some(fragment) = fragment {
        out.push('#');
        out.push_str(fragment);
    }
    out
}

/// A URI reference (absolute, "//authority/path", "/path", "relative/path", "?query", "#fragment") resolved against
/// a base URL, as RFC 3986 section 5.2 says.
pub fn resolve_reference(base: &str, reference: &str) -> String {
    let base = split(base);
    let target = split(reference);
    if target.scheme.is_some() {
        return compose(target.scheme, target.authority, &remove_dot_segments(target.path), target.query, target.fragment);
    }
    if target.authority.is_some() {
        return compose(base.scheme, target.authority, &remove_dot_segments(target.path), target.query, target.fragment);
    }
    if target.path.is_empty() {
        return compose(base.scheme, base.authority, base.path, target.query.or(base.query), target.fragment);
    }
    let path = if target.path.starts_with('/') { remove_dot_segments(target.path) } else { remove_dot_segments(&merge(&base, target.path)) };
    compose(base.scheme, base.authority, &path, target.query, target.fragment)
}

/// scheme, host and port of a URL, lower-cased, the port being the scheme's default when the URL names none.
fn origin(url: &str) -> Option<(String, String, u16)> {
    let parts = split(url);
    let scheme = parts.scheme?.to_ascii_lowercase();
    let authority = parts.authority?;
    let host_port = authority.rsplit_once('@').map(|(_, rest)| rest).unwrap_or(authority);
    let (host, port) = match host_port.strip_prefix('[') {
        Some(inner) => {
            let (address, after) = inner.split_once(']')?;
            (format!("[{}]", address), after.strip_prefix(':').map(str::to_string))
        }
        None => match host_port.rsplit_once(':') {
            Some((host, port)) => (host.to_string(), Some(port.to_string())),
            None => (host_port.to_string(), None),
        },
    };
    let default = if scheme == "https" { 443 } else { 80 };
    let port = match port {
        Some(text) if !text.is_empty() => text.parse::<u16>().ok()?,
        _ => default,
    };
    Some((scheme, host.to_ascii_lowercase(), port))
}

/// The request a redirect asks for, or None when the response is not to be followed.
fn redirected(request: &Request, response: &Response) -> Option<Request> {
    let location = response.header("location")?;
    let target = resolve_reference(&request.url, location.trim());
    let from = origin(&request.url)?;
    let to = origin(&target)?;
    if from.0 == "https" && to.0 != "https" {
        return None;
    }
    let method = request.method.to_ascii_uppercase();
    let to_get = response.status == 303 || ((response.status == 301 || response.status == 302) && method != "GET" && method != "HEAD");
    let mut next = request.with_url(&target);
    if to_get {
        next = Request { method: "GET".to_string(), ..next.with_body(None).without_header("content-type").without_header("content-length") };
    }
    if from != to {
        next = CREDENTIAL_HEADERS.iter().fold(next, |current, name| current.without_header(name));
    }
    Some(next)
}

/// Sends the request with `send`, and the request each redirect asks for, up to `max_redirects` times; the last
/// response is the result (a 3xx when the limit is reached).
pub fn follow_redirects(send: &dyn Fn(Request) -> Result<Response, Error>, request: Request, max_redirects: u32) -> Result<Response, Error> {
    let mut current = request;
    let mut followed = 0u32;
    loop {
        let response = send(current.clone())?;
        if followed >= max_redirects || !FOLLOWED.contains(&response.status) {
            return Ok(response);
        }
        match redirected(&current, &response) {
            Some(next) => current = next,
            None => return Ok(response),
        }
        followed += 1;
    }
}

// @end
