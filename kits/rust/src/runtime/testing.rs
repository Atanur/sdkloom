// sdkloom Rust kit: test helpers shipped inside every generated SDK.

use super::context::Clock;
use super::errors::{DecodeError, Error};
use super::http::{Request, Response};
use super::json::Json;
use super::sse::{encode_events, ServerSentEvent};
use super::transport::{SendOptions, Transport};
use std::sync::{Arc, Mutex};

// @block       testing.mock_transport
// @summary     A transport for tests: answers requests from routes registered by method and path template, records every call (a stream body read whole, so calls show its bytes) and fails requests no route answers.
// @versions    >=1.70
// @source      [1] https://doc.rust-lang.org/std/sync/struct.Mutex.html
// @quote       [1] "A mutual exclusion primitive useful for protecting shared data"
// @retrieved   2026-12-05
// @tests       tests/testing.rs
// @tests       tests/streaming.rs
// @requirement SDKL-MOCK-001

enum Answer {
    Response(Response),
    Error(Error),
}

type Predicate = Arc<dyn Fn(&Request) -> bool + Send + Sync>;

struct Route {
    method: String,
    template: String,
    predicate: Option<Predicate>,
    answers: Vec<Answer>,
    calls: Vec<Request>,
}

/// Answers requests from routes; routes added later take priority. Thread-safe.
#[derive(Default)]
pub struct MockTransport {
    routes: Mutex<Vec<Route>>,
    calls: Mutex<Vec<Request>>,
}

/// A route of a MockTransport, by its index.
#[derive(Clone)]
pub struct MockRoute {
    transport: Arc<MockTransport>,
    index: usize,
}

fn path_of(url: &str) -> &str {
    let rest = url.split_once("://").map(|(_, rest)| rest).unwrap_or(url);
    let path = rest.find('/').map(|index| &rest[index..]).unwrap_or("/");
    path.split('?').next().unwrap_or(path)
}

/// {name} matches one non-empty segment, {+name} one or more.
fn matches_segments(wanted: &[&str], actual: &[&str]) -> bool {
    match wanted.split_first() {
        None => actual.is_empty(),
        Some((want, rest)) if want.starts_with("{+") && want.ends_with('}') => (1..=actual.len()).any(|taken| matches_segments(rest, &actual[taken..])),
        Some((want, rest)) => match actual.split_first() {
            Some((have, others)) => ((want.starts_with('{') && want.ends_with('}') && !have.is_empty()) || want == have) && matches_segments(rest, others),
            None => false,
        },
    }
}

fn matches_template(template: &str, path: &str) -> bool {
    let wanted: Vec<&str> = template.split('/').collect();
    let actual: Vec<&str> = path.split('/').collect();
    matches_segments(&wanted, &actual)
}

impl MockTransport {
    pub fn new() -> Arc<MockTransport> {
        Arc::new(MockTransport::default())
    }

    /// Registers a route; predicate None answers every matching request.
    pub fn route(self: &Arc<Self>, method: &str, template: &str, predicate: Option<Predicate>) -> MockRoute {
        let mut routes = self.routes.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        routes.push(Route { method: method.to_string(), template: template.to_string(), predicate, answers: Vec::new(), calls: Vec::new() });
        MockRoute { transport: self.clone(), index: routes.len() - 1 }
    }

    /// Every request sent.
    pub fn calls(&self) -> Vec<Request> {
        self.calls.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).clone()
    }
}

impl Transport for MockTransport {
    fn send(&self, request: &Request, _options: &SendOptions) -> Result<Response, Error> {
        // A stream body is read whole here, so calls() shows its bytes.
        let collected = request.collected()?;
        let request = &collected;
        self.calls.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).push(request.clone());
        let mut routes = self.routes.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let path = path_of(&request.url);
        // Routes added later take priority, and a route with answers beats one without.
        let matching: Vec<usize> = (0..routes.len()).rev().filter(|&index| {
            let route = &routes[index];
            route.method == request.method && matches_template(&route.template, path) && route.predicate.as_ref().map(|test| test(request)).unwrap_or(true)
        }).collect();
        let chosen = matching.iter().copied().find(|&index| !routes[index].answers.is_empty()).or_else(|| matching.first().copied());
        let found = chosen.map(|index| &mut routes[index]);
        let route = found.ok_or_else(|| Error::thrown(format!("no mock for {} {}", request.method, path)))?;
        route.calls.push(request.clone());
        if route.answers.is_empty() {
            return Err(Error::thrown(format!("mock for {} {} has no answer", route.method, route.template)));
        }
        let index = (route.calls.len() - 1).min(route.answers.len() - 1);
        match &route.answers[index] {
            Answer::Response(response) => Ok(response.clone()),
            Answer::Error(error) => Err(error.clone()),
        }
    }
}

impl MockRoute {
    fn with_route<T>(&self, change: impl FnOnce(&mut Route) -> T) -> T {
        let mut routes = self.transport.routes.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        change(&mut routes[self.index])
    }

    /// Adds an answer with a raw body; answers are used in order and the last one repeats.
    pub fn reply(&self, status: u16, body: Vec<u8>, headers: Vec<(String, String)>) -> &MockRoute {
        self.with_route(|route| route.answers.push(Answer::Response(Response::new(status, headers, body))));
        self
    }

    /// Adds an answer with a JSON body.
    pub fn reply_json(&self, status: u16, value: &Json) -> &MockRoute {
        self.reply(status, value.to_json_string().into_bytes(), vec![("content-type".to_string(), "application/json".to_string())])
    }

    /// Makes the call fail without a response.
    pub fn reply_error(&self, error: Error) -> &MockRoute {
        self.with_route(|route| route.answers.push(Answer::Error(error)));
        self
    }

    /// The requests this route answered.
    pub fn calls(&self) -> Vec<Request> {
        self.with_route(|route| route.calls.clone())
    }

    fn narrow(&self, predicate: Predicate) -> MockRoute {
        let (method, template) = self.with_route(|route| (route.method.clone(), route.template.clone()));
        self.transport.route(&method, &template, Some(predicate))
    }
}

// @end

// @block       testing.operation_mock
// @summary     A typed mock for one operation: returns() turns values into their wire form and checks them against the response type, fails() and raises() simulate errors, calls() records requests.
// @versions    >=1.70
// @source      [1] https://doc.rust-lang.org/std/sync/struct.Arc.html
// @quote       [1] "A thread-safe reference-counting pointer."
// @retrieved   2026-12-05
// @tests       tests/testing.rs
// @requirement SDKL-MOCK-002

/// Decodes a JSON value at a path into T; generated per model.
pub type DecodeFn<T> = fn(&Json, &str) -> Result<T, DecodeError>;

/// Mocks one operation whose result is T.
pub struct OperationMock<T> {
    pub name: &'static str,
    route: MockRoute,
    decode: Option<DecodeFn<T>>,
    encode: Option<fn(&T) -> Json>,
}

impl<T> OperationMock<T> {
    /// Used by generated mocks: decode checks values given to returns(), encode writes them (with a union tag, say).
    pub fn new(name: &'static str, route: MockRoute, decode: Option<DecodeFn<T>>, encode: Option<fn(&T) -> Json>) -> OperationMock<T> {
        OperationMock { name, route, decode, encode }
    }

    /// Answers with a success; the value is checked against the operation's response type first.
    pub fn returns(&self, value: T) -> &Self {
        match self.encode {
            None => {
                self.route.reply(200, Vec::new(), Vec::new());
            }
            Some(encode) => {
                let wire = encode(&value);
                if let Some(decode) = self.decode {
                    if let Err(error) = decode(&wire, "$") {
                        panic!("{} mock: {}: {}", self.name, error.path, error.message);
                    }
                }
                self.route.reply_json(200, &wire);
            }
        }
        self
    }

    /// Answers a text result (text/plain, text/csv, application/xml) with this text.
    pub fn returns_text(&self, text: &str) -> &Self {
        self.route.reply(200, text.as_bytes().to_vec(), vec![("content-type".to_string(), "text/plain; charset=utf-8".to_string())]);
        self
    }

    /// Answers with raw bytes, for operations that return bytes.
    pub fn returns_bytes(&self, body: Vec<u8>) -> &Self {
        self.route.reply(200, body, Vec::new());
        self
    }

    /// Answers an event stream with these events. Each data is checked and written as JSON; a stream without a decoder
    /// (string data) writes the text as it is.
    pub fn emits(&self, events: Vec<ServerSentEvent<T>>) -> &Self {
        let written: Vec<ServerSentEvent<String>> = events
            .iter()
            .map(|event| {
                let wire = self.encode.map(|encode| encode(&event.data)).unwrap_or(Json::Null);
                let data = match (self.decode, &wire) {
                    (None, Json::String(text)) => text.clone(),
                    (Some(decode), _) => {
                        if let Err(error) = decode(&wire, "$") {
                            panic!("{} mock: {}: {}", self.name, error.path, error.message);
                        }
                        wire.to_json_string()
                    }
                    (None, _) => wire.to_json_string(),
                };
                ServerSentEvent { event: event.event.clone(), id: event.id.clone(), data }
            })
            .collect();
        self.route.reply(200, encode_events(&written).into_bytes(), vec![("content-type".to_string(), "text/event-stream".to_string())]);
        self
    }

    /// Answers with an empty success, for operations without a result (and for an optional one that has none: no content).
    pub fn returns_nothing(&self) -> &Self {
        self.route.reply(200, Vec::new(), Vec::new());
        self
    }

    /// Answers with an HTTP error status and an optional JSON body.
    pub fn fails(&self, status: u16, body: Option<Json>) -> &Self {
        match body {
            Some(value) => self.route.reply_json(status, &value),
            None => self.route.reply(status, Vec::new(), Vec::new()),
        };
        self
    }

    /// Makes the call fail without a response, e.g. a network error.
    pub fn raises(&self, error: Error) -> &Self {
        self.route.reply_error(error);
        self
    }

    /// Reads naturally between answers: mock.get_payment.fails(503, None).then().returns(value).
    pub fn then(&self) -> &Self {
        self
    }

    /// A mock for the same operation that only answers requests matching predicate.
    pub fn when(&self, predicate: impl Fn(&Request) -> bool + Send + Sync + 'static) -> OperationMock<T> {
        OperationMock { name: self.name, route: self.route.narrow(Arc::new(predicate)), decode: self.decode, encode: self.encode }
    }

    /// The requests this operation received.
    pub fn calls(&self) -> Vec<Request> {
        self.route.calls()
    }
}

// @end

// @block       testing.fake_clock
// @summary     A clock for tests that moves only when slept or advanced, so retries and expiries run instantly.
// @versions    >=1.70
// @source      [1] https://doc.rust-lang.org/std/thread/fn.sleep.html
// @quote       [1] "Puts the current thread to sleep for at least the specified amount of time."
// @retrieved   2026-12-05
// @tests       tests/testing.rs
// @requirement SDKL-MOCK-002

/// Moves only when slept or advanced. Thread-safe.
#[derive(Default)]
pub struct FakeClock {
    now: Mutex<i64>,
}

impl FakeClock {
    pub fn new(start: i64) -> Arc<FakeClock> {
        Arc::new(FakeClock { now: Mutex::new(start) })
    }

    pub fn advance(&self, ms: i64) {
        *self.now.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) += ms;
    }
}

impl Clock for FakeClock {
    fn now(&self) -> i64 {
        *self.now.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn sleep(&self, ms: i64) {
        self.advance(ms);
    }
}

/// One event a mock client recorded.
#[derive(Clone, Debug, PartialEq)]
pub struct RecordedEvent {
    pub name: String,
    pub fields: Json,
}

// @end
