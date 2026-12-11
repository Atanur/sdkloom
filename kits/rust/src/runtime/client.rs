// sdkloom Rust kit: calling one operation.

use super::context::{Clock, Context, Credential, EventListener, OperationInfo, SdkInfo, State};
use super::errors::{Error, ErrorFactory};
use super::observe::{observe_call, Tracer};
use super::http::{build_url, redact_headers, scalar, Request, Response, StreamBody};
use super::redirect::follow_redirects;
use super::retry::{send_with_retry, RetryPolicy};
use super::json::Json;
use super::transport::{SendOptions, Transport};
use std::collections::HashMap;
use std::fmt;
use std::sync::Arc;

// @block       client.call
// @summary     Sends one operation: refuses one newer than the pinned API version, builds URL, headers (with the API version and the call's idempotency key) and body, runs the middleware chain, then sends the request through the retry policy (each attempt follows redirects and is one attempt for the observer) and turns a non-2xx response into the declared error. A stream body is handed to the transport unread and a stream result is asked for as a stream, so neither is collected in memory. Middleware sees the call's timeout as ctx.timeout_ms.
// @versions    >=1.70
// @source      [1] https://www.rfc-editor.org/rfc/rfc9110#section-15.5
// @quote       [1] "The 4xx (Client Error) class of status code indicates that the client seems to have erred."
// @source      [2] https://doc.rust-lang.org/std/sync/struct.Arc.html
// @quote       [2] "A thread-safe reference-counting pointer."
// @retrieved   2026-12-05
// @tests       tests/client.rs
// @tests       tests/streaming.rs
// @requirement SDKL-ERR-001
// @requirement SDKL-PIPE-001
// @requirement SDKL-OBS-001
// @requirement SDKL-HTTP-016
// @requirement SDKL-CALL-001

/// Sends a request on to the rest of the chain.
pub type Next<'a> = &'a dyn Fn(Request) -> Result<Response, Error>;

/// Wraps every call: change the request, call next zero or more times, change the response.
pub type Middleware = Arc<dyn Fn(Request, Next, &Context) -> Result<Response, Error> + Send + Sync>;

/// A middleware with its configuration bound.
#[derive(Clone)]
pub struct MiddlewareEntry {
    pub name: String,
    pub run: Middleware,
}

/// Binds a middleware function to its configuration.
pub fn entry(name: &str, middleware: fn(Request, Next, &Context) -> Result<Response, Error>, config: Vec<(String, Json)>) -> MiddlewareEntry {
    MiddlewareEntry { name: name.to_string(), run: Arc::new(move |request, next, ctx| middleware(request, next, &ctx.with_config(config.clone()))) }
}

/// Like entry, for a middleware with credential config fields: each request resolves them first (a field that is None is
/// null) and hands the middleware their plain text. A provider that fails fails the call with an error naming the
/// middleware and the field, never the value.
pub fn entry_with_credentials(name: &str, middleware: fn(Request, Next, &Context) -> Result<Response, Error>, config: Vec<(String, Json)>, credentials: Vec<(String, Option<Credential>)>) -> MiddlewareEntry {
    let owner = name.to_string();
    MiddlewareEntry {
        name: name.to_string(),
        run: Arc::new(move |request, next, ctx| {
            let mut resolved = config.clone();
            for (field, credential) in &credentials {
                let value = match credential {
                    None => Json::Null,
                    Some(credential) => Json::String(credential.resolve().map_err(|message| Error::thrown(format!("middleware {}: credential {} failed: {}", owner, field, message)))?),
                };
                resolved.push((field.clone(), value));
            }
            middleware(request, next, &ctx.with_config(resolved))
        }),
    }
}

/// What a request body or result is.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    Json,
    Bytes,
    Stream,
    /// Server-sent events, read with EventStream.
    Events,
    /// A multipart/form-data body (MultipartForm::to_body).
    Multipart,
    /// An application/x-www-form-urlencoded body (encode_form); only a request body.
    Form,
    /// A result read as text (text/plain, text/csv, application/xml); only a result.
    Text,
}

/// What generated code knows about one operation.
pub struct OperationSpec {
    pub name: &'static str,
    pub method: &'static str,
    pub path: &'static str,
    pub body: Option<Kind>,
    pub result: Option<Kind>,
    pub errors: &'static [(u16, ErrorFactory)],
    pub uses: &'static [&'static str],
    /// The first API version that has the operation; None for every version.
    pub since: Option<&'static str>,
    /// Replaces the default Content-Type of a JSON, bytes or stream body (application/merge-patch+json).
    pub content_type: Option<&'static str>,
    /// Replaces the default Accept header of the result kind.
    pub accept: Option<&'static str>,
}

/// One call's parameters; Null query and header values are left out.
#[derive(Default)]
pub struct Args<'a> {
    pub path: Vec<(&'a str, Json)>,
    pub query: Vec<(&'a str, Json)>,
    pub headers: Vec<(&'a str, Json)>,
    pub body: Option<Vec<u8>>,
    /// A stream body, read as it is sent (Kind::Stream); body is None then.
    pub stream: Option<StreamBody>,
}

/// Changes one call.
#[derive(Clone, Default)]
pub struct CallOptions {
    pub timeout_ms: Option<i64>,
    pub headers: Vec<(String, String)>,
    pub base_url: Option<String>,
    /// Called instead of the URL the path and query make (the next page a Link header named); see resolve_url.
    pub url: Option<String>,
    /// Replaces the client's retry policy for this call.
    pub retry: Option<RetryPolicy>,
    /// Sent in the retry policy's idempotency header on every attempt of this call.
    pub idempotency_key: Option<String>,
}

impl fmt::Debug for CallOptions {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("CallOptions")
            .field("timeout_ms", &self.timeout_ms)
            .field("headers", &redact_headers(&self.headers))
            .field("base_url", &self.base_url)
            .field("url", &self.url)
            .field("retry", &self.retry)
            .field("idempotency_key", &self.idempotency_key)
            .finish()
    }
}

/// Everything a client shares between calls. Thread-safe.
#[derive(Clone)]
pub struct Runtime {
    pub base_url: String,
    pub transport: Arc<dyn Transport>,
    pub clock: Arc<dyn Clock>,
    pub state: Arc<State>,
    pub middleware: Vec<MiddlewareEntry>,
    pub registry: HashMap<String, MiddlewareEntry>,
    pub user_middleware: Vec<MiddlewareEntry>,
    pub listeners: Vec<EventListener>,
    pub timeout_ms: Option<i64>,
    /// How retryable failures are repeated; RetryPolicy::default() does not retry.
    pub retry: RetryPolicy,
    /// Redirects followed per attempt; 0 follows none (DEFAULT_MAX_REDIRECTS is 5).
    pub max_redirects: u32,
    /// Extra origins (scheme://host[:port]) a Link pagination URL may leave base_url for; same-origin is always allowed.
    pub allowed_pagination_origins: Vec<String>,
    pub sdk: SdkInfo,
    /// The API version the client is pinned to, or None when the API has none.
    pub api_version: Option<ApiVersion>,
    /// Starts a span per call and sends its traceparent; None for none.
    pub tracer: Option<Arc<dyn Tracer>>,
}

/// The API version a client is pinned to (value), the header that carries it and every version, oldest first.
#[derive(Clone, Debug, PartialEq)]
pub struct ApiVersion {
    pub header: String,
    pub value: String,
    pub values: Vec<String>,
}

impl ApiVersion {
    /// Refuses an operation newer than the pinned version, or a version the SDK does not know.
    pub fn check(&self, operation: &str, since: Option<&str>) -> Result<(), Error> {
        let pinned = self.values.iter().position(|value| *value == self.value).ok_or_else(|| Error::Argument(format!("unknown API version {}; this SDK knows {}", self.value, self.values.join(", "))))?;
        if let Some(since) = since {
            if self.values.iter().position(|value| value == since).map(|at| at > pinned).unwrap_or(false) {
                return Err(Error::Argument(format!("{} needs API version {} or later; this client uses {}", operation, since, self.value)));
            }
        }
        Ok(())
    }
}

/// A call's decoded data and the response it came from.
#[derive(Clone, Debug, PartialEq)]
pub struct RawResult<T> {
    pub data: T,
    pub response: Response,
}

/// A response with nothing to read: a 204 or 205, or an empty body that was not streamed. A result that is optional is absent then; a
/// required one is a decode error (see no_body_error) and a text result is the empty string.
pub fn no_content(response: &Response) -> bool {
    response.status == 204 || response.status == 205 || (response.stream.is_none() && response.body.is_empty())
}

/// The DecodeError of a required JSON result whose response has no body.
pub fn no_body_error(response: &Response) -> Error {
    Error::Decode(super::errors::DecodeError::new("$", &format!("expected a JSON body, got none (status {})", response.status)))
}

fn build_request(runtime: &Runtime, policy: &RetryPolicy, spec: &OperationSpec, args: Args, options: &CallOptions) -> Result<Request, Error> {
    let base = options.base_url.as_deref().unwrap_or(&runtime.base_url);
    let url = match &options.url {
        Some(url) => super::pagination::resolve_url(base, url),
        None => build_url(base, spec.path, &args.path, &args.query)?,
    };
    let accept = spec.accept.unwrap_or(match spec.result {
        Some(Kind::Events) => "text/event-stream",
        Some(Kind::Bytes) | Some(Kind::Stream) => "*/*",
        _ => "application/json",
    });
    let mut request = Request::new(spec.method, &url).with_header("accept", accept);
    if let Some(version) = &runtime.api_version {
        request = request.with_header(&version.header, &version.value);
    }
    if let Some(kind) = spec.body {
        if args.body.is_some() || args.stream.is_some() {
            let content_type = match kind {
                Kind::Json => spec.content_type.unwrap_or("application/json").to_string(),
                Kind::Form => super::form::FORM_TYPE.to_string(),
                Kind::Multipart => format!("multipart/form-data; boundary={}", super::multipart::boundary_of(args.body.as_deref().unwrap_or(&[]))),
                _ => spec.content_type.unwrap_or("application/octet-stream").to_string(),
            };
            request = request.with_header("content-type", &content_type);
        }
    }
    for (name, value) in &args.headers {
        if !value.is_null() {
            request = request.with_header(name, &scalar(value));
        }
    }
    for (name, value) in &options.headers {
        request = request.with_header(name, value);
    }
    if let Some(key) = &options.idempotency_key {
        request = request.with_header(&policy.idempotency_header, key);
    }
    Ok(Request { body: args.body, stream: args.stream, ..request })
}

fn error_for(spec: &OperationSpec, response: Response) -> Error {
    let body = response.json().unwrap_or_else(|_| Json::String(response.text()));
    match spec.errors.iter().find(|(status, _)| *status == response.status) {
        Some((status, factory)) => factory(*status, body, response),
        None => Error::api_error("ApiError", response.status, body, response),
    }
}

fn run_chain(handlers: &[Middleware], index: usize, request: Request, ctx: &Context, last: Next) -> Result<Response, Error> {
    match handlers.get(index) {
        None => last(request),
        Some(handler) => handler(request, &|next| run_chain(handlers, index + 1, next, ctx, last), ctx),
    }
}

/// Sends one operation through the middleware chain; returns the 2xx response, or the error for any other.
pub fn call(runtime: &Runtime, spec: &OperationSpec, args: Args, options: &CallOptions) -> Result<Response, Error> {
    call_skipping(runtime, spec, &[], args, options)
}

/// Like call, for an operation that does not run the SDK-wide middleware named in `skip` (op-level and user
/// middleware are unaffected).
pub fn call_skipping(runtime: &Runtime, spec: &OperationSpec, skip: &[&str], args: Args, options: &CallOptions) -> Result<Response, Error> {
    if let Some(version) = &runtime.api_version {
        version.check(spec.name, spec.since)?;
    }
    let policy = options.retry.as_ref().unwrap_or(&runtime.retry);
    let request = build_request(runtime, policy, spec, args, options)?;
    let operation = OperationInfo { name: spec.name.to_string(), method: spec.method.to_string(), path: spec.path.to_string() };
    let observer = observe_call(&runtime.listeners, runtime.clock.as_ref(), runtime.tracer.as_ref(), &operation, request);
    let timeout_ms = options.timeout_ms.or(runtime.timeout_ms);
    let send_options = SendOptions { timeout_ms, stream: matches!(spec.result, Some(Kind::Events) | Some(Kind::Stream)) };
    let transport = runtime.transport.clone();
    let max_redirects = runtime.max_redirects;
    let send = move |current: Request| follow_redirects(&|hop: Request| transport.send(&hop, &send_options), current, max_redirects);
    let ctx = Context {
        config: Vec::new(),
        operation: operation.clone(),
        clock: runtime.clock.clone(),
        state: runtime.state.clone(),
        sdk: runtime.sdk.clone(),
        listeners: runtime.listeners.clone(),
        send: Arc::new(send.clone()),
        timeout_ms,
    };
    let mut handlers: Vec<Middleware> = runtime.middleware.iter().filter(|entry| !skip.contains(&entry.name.as_str())).map(|entry| entry.run.clone()).collect();
    for name in spec.uses {
        let found = runtime.registry.get(*name).ok_or_else(|| Error::thrown(format!("unknown middleware {}", name)))?;
        handlers.push(found.run.clone());
    }
    handlers.extend(runtime.user_middleware.iter().map(|entry| entry.run.clone()));
    let attempt = |current: Request| send_with_retry(policy, runtime.clock.as_ref(), current, &|again: Request| observer.attempt(&send, again));
    let response = match run_chain(&handlers, 0, observer.request(), &ctx, &attempt) {
        Ok(response) => response,
        Err(error) => {
            observer.fail(&error);
            return Err(error);
        }
    };
    if !(200..=299).contains(&response.status) {
        let error = error_for(spec, response);
        observer.fail(&error);
        return Err(error);
    }
    observer.ok(&response);
    Ok(response)
}

// @end
