// sdkloom Rust kit: errors.

use super::http::Response;
use super::json::Json;
use std::fmt;

// @block       errors.api_error
// @summary     One error type for every failure: an HTTP error response (with status, decoded body, request id from x-request-id, request-id or x-amzn-requestid, and whether a retry may succeed: 408, 429 and 5xx), a failed request, an unexpected response body, an argument the SDK cannot send, a webhook whose signature does not match, a wait that timed out, or an error a middleware threw; each implements std::error::Error and Error reports its inner error through source().
// @versions    >=1.70
// @source      [1] https://www.rfc-editor.org/rfc/rfc9110#section-15.5
// @quote       [1] "The 4xx (Client Error) class of status code indicates that the client seems to have erred."
// @source      [2] https://www.rfc-editor.org/rfc/rfc9110#section-15.6
// @quote       [2] "The 5xx (Server Error) class of status code indicates that the server is aware that it has erred or is incapable of performing the requested method."
// @source      [3] https://doc.rust-lang.org/std/error/trait.Error.html
// @quote       [3] "Error is a trait representing the basic expectations for error values, i.e., values of type E in Result<T, E>."
// @retrieved   2026-12-05
// @tests       tests/client.rs
// @requirement SDKL-ERR-001
// @requirement SDKL-ERR-002
// @requirement SDKL-ERR-003
// @requirement SDKL-ERR-004

const REQUEST_ID_HEADERS: [&str; 3] = ["x-request-id", "request-id", "x-amzn-requestid"];
const REQUEST_TIMEOUT: u16 = 408;
const TOO_MANY_REQUESTS: u16 = 429;
const FIRST_SERVER_ERROR: u16 = 500;

/// Whether a status says sending the same request again may succeed: 408, 429 and every 5xx.
pub fn retryable_status(status: u16) -> bool {
    status == REQUEST_TIMEOUT || status == TOO_MANY_REQUESTS || status >= FIRST_SERVER_ERROR
}

/// The request id a response carries: x-request-id, request-id or x-amzn-requestid (first found, any letter case).
pub fn request_id_of(response: &Response) -> Option<String> {
    REQUEST_ID_HEADERS.iter().find_map(|name| response.header(name).filter(|value| !value.is_empty()))
}

/// A non-2xx response. `name` is the declared error's name, e.g. "PaymentNotFound", or "ApiError".
#[derive(Clone, Debug, PartialEq)]
pub struct ApiError {
    pub name: String,
    pub status: u16,
    pub body: Json,
    pub response: Response,
    pub request_id: Option<String>,
}

impl ApiError {
    pub fn new(name: &str, status: u16, body: Json, response: Response) -> ApiError {
        let request_id = request_id_of(&response);
        ApiError { name: name.to_string(), status, body, response, request_id }
    }

    /// True for 408, 429 and 5xx: sending the same request again may succeed.
    pub fn retryable(&self) -> bool {
        retryable_status(self.status)
    }
}

impl fmt::Display for ApiError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}: HTTP {}", self.name, self.status)?;
        match &self.request_id {
            Some(id) => write!(f, " (request id {})", id),
            None => Ok(()),
        }
    }
}

impl std::error::Error for ApiError {}

/// A request that got no response; `reason` is "timeout", "network" or "cancelled".
#[derive(Clone, Debug, PartialEq)]
pub struct TransportError {
    pub reason: String,
    pub cause: String,
}

impl TransportError {
    /// True for the reasons "network" and "timeout"; a cancellation is never retried.
    pub fn retryable(&self) -> bool {
        self.reason == "network" || self.reason == "timeout"
    }
}

impl fmt::Display for TransportError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        if self.cause.is_empty() {
            write!(f, "TransportError: request failed: {}", self.reason)
        } else {
            write!(f, "TransportError: request failed: {} ({})", self.reason, self.cause)
        }
    }
}

impl std::error::Error for TransportError {}

/// A JSON value that did not match the expected type, e.g. at "$.items[0].amount".
#[derive(Clone, Debug, PartialEq)]
pub struct DecodeError {
    pub path: String,
    pub message: String,
}

impl fmt::Display for DecodeError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}: {}", self.path, self.message)
    }
}

impl std::error::Error for DecodeError {}

impl DecodeError {
    pub fn new(path: &str, message: &str) -> DecodeError {
        DecodeError { path: path.to_string(), message: message.to_string() }
    }
}

/// Every way a call can fail.
#[derive(Clone, Debug, PartialEq)]
pub enum Error {
    /// Boxed: an HTTP error carries its response, and errors travel in every Result.
    Api(Box<ApiError>),
    Transport(TransportError),
    Decode(DecodeError),
    /// An error a middleware threw, with its message.
    Thrown(String),
    /// A call argument the SDK cannot send (a missing path parameter, a path parameter of "." or ".."), found before
    /// any request is made.
    Argument(String),
    /// A webhook that was not signed with the secret, or is too old or too new.
    WebhookSignature(String),
    /// A long-running operation that did not finish within its wait's timeout.
    WaitTimeout(String),
}

impl Error {
    pub fn transport(reason: &str, cause: impl fmt::Display) -> Error {
        Error::Transport(TransportError { reason: reason.to_string(), cause: cause.to_string() })
    }

    /// The error for an HTTP error response.
    pub fn api_error(name: &str, status: u16, body: Json, response: Response) -> Error {
        Error::Api(Box::new(ApiError::new(name, status, body, response)))
    }

    /// The error of a call that was cancelled (its async future was dropped): never retried.
    pub fn cancelled() -> Error {
        Error::transport("cancelled", "the call was cancelled")
    }

    pub fn thrown(message: impl Into<String>) -> Error {
        Error::Thrown(message.into())
    }

    /// The declared error's name for an HTTP error, else the kind of error: "TransportError", "DecodeError", "ArgumentError", "WebhookSignatureError", "WaitTimeoutError" or "Error".
    pub fn name(&self) -> &str {
        match self {
            Error::Api(error) => &error.name,
            Error::Transport(_) => "TransportError",
            Error::Decode(_) => "DecodeError",
            Error::Thrown(_) => "Error",
            Error::Argument(_) => "ArgumentError",
            Error::WebhookSignature(_) => "WebhookSignatureError",
            Error::WaitTimeout(_) => "WaitTimeoutError",
        }
    }

    /// The HTTP error, if this is one.
    pub fn api(&self) -> Option<&ApiError> {
        match self {
            Error::Api(error) => Some(error.as_ref()),
            _ => None,
        }
    }

    /// Whether this is the HTTP error with the declared name, e.g. "PaymentNotFound".
    pub fn is(&self, name: &str) -> bool {
        matches!(self, Error::Api(error) if error.name == name)
    }
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Error::Api(error) => error.fmt(f),
            Error::Transport(error) => error.fmt(f),
            Error::Decode(error) => error.fmt(f),
            Error::Thrown(message) | Error::Argument(message) | Error::WebhookSignature(message) | Error::WaitTimeout(message) => f.write_str(message),
        }
    }
}

impl std::error::Error for Error {
    /// The inner error of an HTTP error, a failed request or an unexpected response body; the other kinds have none.
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Error::Api(error) => Some(error.as_ref()),
            Error::Transport(error) => Some(error),
            Error::Decode(error) => Some(error),
            Error::Thrown(_) | Error::Argument(_) | Error::WebhookSignature(_) | Error::WaitTimeout(_) => None,
        }
    }
}

impl From<DecodeError> for Error {
    fn from(error: DecodeError) -> Error {
        Error::Decode(error)
    }
}

/// Builds the declared error for a status.
pub type ErrorFactory = fn(status: u16, body: Json, response: Response) -> Error;

// @end
