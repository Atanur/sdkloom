// sdkloom Rust kit: reading a stream of server-sent events.

use super::errors::{DecodeError, Error};
use super::http::{BodyStream, Response};
use super::json::Json;
use std::io::{ErrorKind, Read};

// @block       sse.parse
// @summary     Reads a text/event-stream response as it arrives as an Iterator of Result: splits lines on CRLF, LF or CR (also across reads), collects event, data and id fields, dispatches on a blank line, drops an unfinished event at the end, and decodes each event's data (JSON for a typed stream, text for a string stream).
// @versions    >=1.70
// @source      [1] https://html.spec.whatwg.org/multipage/server-sent-events.html
// @quote       [1] "Event streams in this format must always be encoded as UTF-8."
// @quote       [1] "Once the end of the file is reached, any pending data must be discarded."
// @quote       [1] "If value starts with a U+0020 SPACE"
// @source      [2] https://doc.rust-lang.org/std/io/trait.Read.html#tymethod.read
// @quote       [2] "Pull some bytes from this source into the specified buffer, returning how many bytes were read."
// @retrieved   2026-12-06
// @tests       tests/sse.rs
// @requirement SDKL-SSE-001

/// One server-sent event: its type ("message" unless the server named one), the last event ID and its data.
#[derive(Clone, Debug, PartialEq)]
pub struct ServerSentEvent<T> {
    pub event: String,
    pub id: String,
    pub data: T,
}

type ReadData<T> = Box<dyn Fn(String) -> Result<T, Error> + Send>;

/// Events as they arrive: `for event in client.watch_events(&params)? { let event = event?; … }`. Dropping it ends
/// the request.
pub struct EventStream<T> {
    body: BodyStream,
    read: ReadData<T>,
    chunk: Vec<u8>,
    buffer: Vec<u8>,
    position: usize,
    line: Vec<u8>,
    cr_last: bool,
    first: bool,
    kind: String,
    data: Option<String>,
    last_id: String,
    done: bool,
}

impl EventStream<String> {
    /// Events whose data stays text.
    pub fn text(response: &Response) -> EventStream<String> {
        EventStream::with(response, Box::new(Ok))
    }
}

impl<T: 'static> EventStream<T> {
    /// Events whose data is JSON read with decode.
    pub fn json(response: &Response, decode: fn(&Json, &str) -> Result<T, DecodeError>) -> EventStream<T> {
        EventStream::with(
            response,
            Box::new(move |data: String| {
                let value = Json::parse(&data).map_err(|message| DecodeError::new("$", &format!("the event data is not JSON: {}", message)))?;
                Ok(decode(&value, "$")?)
            }),
        )
    }

    fn with(response: &Response, read: ReadData<T>) -> EventStream<T> {
        EventStream {
            body: response.body_reader(),
            read,
            chunk: vec![0; 8192],
            buffer: Vec::new(),
            position: 0,
            line: Vec::new(),
            cr_last: false,
            first: true,
            kind: String::new(),
            data: None,
            last_id: String::new(),
            done: false,
        }
    }

    fn text_of_line(&mut self) -> String {
        let mut line = std::mem::take(&mut self.line);
        if self.first {
            self.first = false;
            // One leading byte order mark is not part of the stream.
            if line.starts_with(&[0xEF, 0xBB, 0xBF]) {
                line.drain(..3);
            }
        }
        String::from_utf8_lossy(&line).into_owned()
    }

    /// Handles one line; Some when it was the blank line ending an event.
    fn handle(&mut self, text: String) -> Option<Result<ServerSentEvent<T>, Error>> {
        if text.is_empty() {
            let data = match self.data.take() {
                Some(data) => data,
                None => {
                    self.kind.clear();
                    return None;
                }
            };
            let data = data.strip_suffix('\n').map(str::to_string).unwrap_or(data);
            let event = if self.kind.is_empty() { "message".to_string() } else { std::mem::take(&mut self.kind) };
            return Some((self.read)(data).map(|data| ServerSentEvent { event, id: self.last_id.clone(), data }));
        }
        if text.starts_with(':') {
            return None;
        }
        let (field, value) = match text.split_once(':') {
            Some((field, value)) => (field.to_string(), value.strip_prefix(' ').unwrap_or(value).to_string()),
            None => (text, String::new()),
        };
        match field.as_str() {
            "event" => self.kind = value,
            "data" => {
                let data = self.data.get_or_insert_with(String::new);
                data.push_str(&value);
                data.push('\n');
            }
            "id" if !value.contains('\0') => self.last_id = value,
            _ => {}
        }
        None
    }
}

impl<T: 'static> Iterator for EventStream<T> {
    type Item = Result<ServerSentEvent<T>, Error>;

    fn next(&mut self) -> Option<Self::Item> {
        while !self.done {
            if self.position == self.buffer.len() {
                let count = match self.body.read(&mut self.chunk) {
                    Ok(count) => count,
                    Err(error) => {
                        self.done = true;
                        let reason = if matches!(error.kind(), ErrorKind::TimedOut | ErrorKind::WouldBlock) { "timeout" } else { "network" };
                        return Some(Err(Error::transport(reason, error)));
                    }
                };
                if count == 0 {
                    self.done = true;
                    return None;
                }
                self.buffer = self.chunk[..count].to_vec();
                self.position = 0;
            }
            let value = self.buffer[self.position];
            self.position += 1;
            if self.cr_last {
                self.cr_last = false;
                if value == b'\n' {
                    continue;
                }
            }
            if value == b'\r' || value == b'\n' {
                self.cr_last = value == b'\r';
                let text = self.text_of_line();
                if let Some(event) = self.handle(text) {
                    if event.is_err() {
                        self.done = true;
                    }
                    return Some(event);
                }
                continue;
            }
            self.line.push(value);
        }
        None
    }
}

/// Writes events in the event-stream format (mocks and tests); each data is already text (JSON for a typed stream).
pub fn encode_events(events: &[ServerSentEvent<String>]) -> String {
    let mut out = String::new();
    for event in events {
        if event.event != "message" && !event.event.is_empty() {
            out.push_str(&format!("event: {}\n", event.event));
        }
        if !event.id.is_empty() {
            out.push_str(&format!("id: {}\n", event.id));
        }
        for part in event.data.replace("\r\n", "\n").replace('\r', "\n").split('\n') {
            out.push_str(&format!("data: {}\n", part));
        }
        out.push('\n');
    }
    out
}

// @end
