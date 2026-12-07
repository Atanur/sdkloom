//! A TLS transport for the generated SDK, built on `reqwest`'s blocking client (rustls). Written by
//! `sdkloom adapter rust reqwest`; it is your source now: change it freely, `sdkloom build` never touches it.
//!
//! ```no_run
//! use std::sync::Arc;
//! use {{lib}}::{Client, Options};
//! use {{adapter_lib}}::ReqwestTransport;
//!
//! let client = Client::new(Options { transport: Some(Arc::new(ReqwestTransport::new()?)), ..Options::default() })?;
//! # Ok::<(), {{lib}}::Error>(())
//! ```
//!
//! It behaves like the SDK's own `StdTransport`: every HTTP status comes back as a response (the SDK turns 4xx and 5xx
//! into errors), redirects are not followed, and only a request that got no response fails.
//! To trust your own CA, set a proxy or tune the client, start from `ReqwestTransport::from_builder`. Timeouts:
//! `timeout_ms` bounds the whole call; for an event stream reqwest cannot apply a per-request limit to the head alone,
//! so set `connect_timeout` and `read_timeout` on your builder instead.
//!
//! reqwest's blocking client must not run on an async runtime's own threads (it panics there). The SDK's `AsyncClient`
//! runs each call on a thread of its own, so it is fine; from your own async code use `spawn_blocking`.

use std::time::Duration;

use {{lib}}::runtime::{BodyStream, SendOptions};
use {{lib}}::{Error, Request, Response, Transport};
use reqwest::blocking::{Client, ClientBuilder};
use reqwest::header::{HeaderMap, HeaderName, HeaderValue};
use reqwest::redirect::Policy;
use reqwest::Method;

/// Sends the SDK's requests with a `reqwest::blocking::Client`.
#[derive(Clone, Debug)]
pub struct ReqwestTransport {
    client: Client,
}

impl ReqwestTransport {
    /// A client with reqwest's defaults: rustls and the platform's or Mozilla's root certificates.
    pub fn new() -> Result<ReqwestTransport, Error> {
        ReqwestTransport::from_builder(Client::builder())
    }

    /// Your own builder, e.g. with extra root certificates, a proxy or `connect_timeout`. This transport turns redirects
    /// off itself, so that a credential header is never sent on to another host, and removes reqwest's default 30 second
    /// limit on a whole call: each request gets the SDK's `timeout_ms` instead (event streams get none).
    pub fn from_builder(builder: ClientBuilder) -> Result<ReqwestTransport, Error> {
        let client = builder.redirect(Policy::none()).timeout(None::<Duration>).build().map_err(|error| Error::thrown(format!("cannot build the HTTP client: {}", error)))?;
        Ok(ReqwestTransport { client })
    }
}

fn failure(error: reqwest::Error) -> Error {
    if error.is_timeout() {
        return Error::transport("timeout", error);
    }
    if error.is_builder() {
        return Error::thrown(error.to_string());
    }
    Error::transport("network", error)
}

fn headers_of(request: &Request) -> Result<HeaderMap, Error> {
    let mut headers = HeaderMap::new();
    for (name, value) in &request.headers {
        let name = HeaderName::from_bytes(name.as_bytes()).map_err(|_| Error::thrown(format!("invalid header name {:?}", name)))?;
        let value = HeaderValue::from_bytes(value.as_bytes()).map_err(|_| Error::thrown(format!("invalid value for header {}", name)))?;
        headers.append(name, value);
    }
    Ok(headers)
}

impl Transport for ReqwestTransport {
    fn send(&self, request: &Request, options: &SendOptions) -> Result<Response, Error> {
        let method = Method::from_bytes(request.method.as_bytes()).map_err(|_| Error::thrown(format!("invalid method {:?}", request.method)))?;
        let mut builder = self.client.request(method, &request.url).headers(headers_of(request)?);
        if let Some(body) = &request.body {
            builder = builder.body(body.clone());
        }
        if let (Some(ms), false) = (options.timeout_ms, options.stream) {
            builder = builder.timeout(Duration::from_millis(ms.max(1) as u64));
        }
        let response = builder.send().map_err(failure)?;

        let status = response.status().as_u16();
        let headers = response.headers().iter().map(|(name, value)| (name.as_str().to_string(), String::from_utf8_lossy(value.as_bytes()).into_owned())).collect();
        let bodyless = request.method == "HEAD" || status == 204 || status == 304;
        if options.stream && (200..300).contains(&status) && !bodyless {
            return Ok(Response { stream: Some(BodyStream::new(response)), ..Response::new(status, headers, Vec::new()) });
        }
        let body = if bodyless { Vec::new() } else { response.bytes().map_err(failure)?.to_vec() };
        Ok(Response::new(status, headers, body))
    }
}
