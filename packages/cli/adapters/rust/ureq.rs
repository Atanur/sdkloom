//! A TLS transport for the generated SDK, built on `ureq` (rustls). Written by `sdkloom adapter rust ureq`; it is your
//! source now: change it freely, `sdkloom build` never touches it.
//!
//! ```no_run
//! use std::sync::Arc;
//! use {{lib}}::{Client, Options};
//! use {{adapter_lib}}::UreqTransport;
//!
//! let client = Client::new(Options { transport: Some(Arc::new(UreqTransport::new())), ..Options::default() })?;
//! # Ok::<(), {{lib}}::Error>(())
//! ```
//!
//! It behaves like the SDK's own `StdTransport`: every HTTP status comes back as a response (the SDK turns 4xx and 5xx
//! into errors), redirects are not followed, and only a request that got no response fails.
//! Certificates are checked against the bundled Mozilla roots; to trust your own CA or use a proxy, build the agent
//! yourself and pass it to `UreqTransport::with_agent`. Timeouts: `timeout_ms` bounds the whole call; for an event
//! stream it bounds connecting and the response head, and the body then flows as the server sends it.

use std::io::{ErrorKind, Read};
use std::time::Duration;

use {{lib}}::runtime::{BodyStream, SendOptions};
use {{lib}}::{Error, Request, Response, Transport};

/// Sends the SDK's requests with a `ureq::Agent`.
#[derive(Clone, Debug)]
pub struct UreqTransport {
    agent: ureq::Agent,
}

impl UreqTransport {
    /// An agent with ureq's defaults: rustls and the Mozilla root certificates.
    pub fn new() -> UreqTransport {
        UreqTransport { agent: ureq::Agent::new_with_defaults() }
    }

    /// Your own agent, e.g. with extra root certificates, a proxy or a different TLS backend. Per request this transport
    /// still sets the timeout, turns HTTP status errors off and turns redirects off.
    pub fn with_agent(agent: ureq::Agent) -> UreqTransport {
        UreqTransport { agent }
    }
}

impl Default for UreqTransport {
    fn default() -> UreqTransport {
        UreqTransport::new()
    }
}

fn failure(error: ureq::Error) -> Error {
    match error {
        ureq::Error::Timeout(_) => Error::transport("timeout", error),
        ureq::Error::Io(ref io) if matches!(io.kind(), ErrorKind::TimedOut | ErrorKind::WouldBlock) => Error::transport("timeout", error),
        // A request the SDK built that ureq cannot send (bad URL, header or method) is a bug in the call, not the network.
        ureq::Error::BadUri(_) | ureq::Error::Http(_) => Error::thrown(error.to_string()),
        _ => Error::transport("network", error),
    }
}

fn io_failure(error: std::io::Error) -> Error {
    match error.kind() {
        ErrorKind::TimedOut | ErrorKind::WouldBlock => Error::transport("timeout", error),
        _ => Error::transport("network", error),
    }
}

fn build(request: &Request) -> Result<ureq::http::Request<Vec<u8>>, Error> {
    let mut builder = ureq::http::Request::builder().method(request.method.as_bytes()).uri(&request.url);
    for (name, value) in &request.headers {
        builder = builder.header(name.as_bytes(), value.as_bytes());
    }
    builder.body(request.body.clone().unwrap_or_default()).map_err(|error| Error::thrown(format!("invalid request: {}", error)))
}

impl Transport for UreqTransport {
    fn send(&self, request: &Request, options: &SendOptions) -> Result<Response, Error> {
        let timeout = options.timeout_ms.map(|ms| Duration::from_millis(ms.max(1) as u64));
        let configured = self.agent.configure_request(build(request)?).http_status_as_error(false).max_redirects(0);
        let configured = match (timeout, options.stream) {
            (None, _) => configured,
            (Some(limit), false) => configured.timeout_global(Some(limit)),
            // A stream outlives the timeout: it bounds getting the head, not the events after it.
            (Some(limit), true) => configured.timeout_connect(Some(limit)).timeout_send_request(Some(limit)).timeout_recv_response(Some(limit)),
        };
        let response = self.agent.run(configured.build()).map_err(failure)?;

        let status = response.status().as_u16();
        let headers = response.headers().iter().map(|(name, value)| (name.as_str().to_string(), String::from_utf8_lossy(value.as_bytes()).into_owned())).collect();
        let bodyless = request.method == "HEAD" || status == 204 || status == 304;
        let mut reader = response.into_body().into_reader();
        if options.stream && (200..300).contains(&status) && !bodyless {
            return Ok(Response { stream: Some(BodyStream::new(reader)), ..Response::new(status, headers, Vec::new()) });
        }
        let mut body = Vec::new();
        if !bodyless {
            reader.read_to_end(&mut body).map_err(io_failure)?;
        }
        Ok(Response::new(status, headers, body))
    }
}
