// sdkloom Rust kit: errors.

use super::http::Response;
use super::json::Json;
use std::fmt;

// @block       errors.api_error
// @summary     One error type for every failure: an HTTP error response (with status, decoded body, request id and whether a retry may succeed), a failed request, an unexpected response body, an argument the SDK cannot send, a webhook whose signature does not match, a wait that timed out, or an error a middleware threw.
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

const TOO_MANY_REQUESTS: u16 = 429;
const FIRST_SERVER_ERROR: u16 = 500;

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
        let request_id = response.header("x-request-id");
        ApiError { name: name.to_string(), status, body, response, request_id }
    }

    /// True for 429 and 5xx: sending the same request again may succeed.
    pub fn retryable(&self) -> bool {
        self.status == TOO_MANY_REQUESTS || self.status >= FIRST_SERVER_ERROR
    }
}

/// A request that got no response; `reason` is "timeout" or "network".
#[derive(Clone, Debug, PartialEq)]
pub struct TransportError {
    pub reason: String,
    pub cause: String,
}

/// A JSON value that did not match the expected type, e.g. at "$.items[0].amount".
#[derive(Clone, Debug, PartialEq)]
pub struct DecodeError {
    pub path: String,
    pub message: String,
}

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
            Error::Api(error) => write!(f, "{}: HTTP {}", error.name, error.status),
            Error::Transport(error) if error.cause.is_empty() => write!(f, "TransportError: request failed: {}", error.reason),
            Error::Transport(error) => write!(f, "TransportError: request failed: {} ({})", error.reason, error.cause),
            Error::Decode(error) => write!(f, "{}: {}", error.path, error.message),
            Error::Thrown(message) | Error::Argument(message) | Error::WebhookSignature(message) | Error::WaitTimeout(message) => f.write_str(message),
        }
    }
}

impl std::error::Error for Error {}

impl From<DecodeError> for Error {
    fn from(error: DecodeError) -> Error {
        Error::Decode(error)
    }
}

/// Builds the declared error for a status.
pub type ErrorFactory = fn(status: u16, body: Json, response: Response) -> Error;

// @end
