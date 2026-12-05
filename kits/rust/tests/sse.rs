// @requirement SDKL-SSE-001
use sdkruntime::runtime::sse::encode_events;
use sdkruntime::runtime::{BodyStream, DecodeError, Error, EventStream, Json, Response, ServerSentEvent};
use std::io::Read;

/// Hands over the given parts one read at a time, like a network stream, then fails or ends.
struct Pieces {
    parts: Vec<Vec<u8>>,
    fail: bool,
}

impl Read for Pieces {
    fn read(&mut self, buffer: &mut [u8]) -> std::io::Result<usize> {
        if self.parts.is_empty() {
            return if self.fail { Err(std::io::Error::new(std::io::ErrorKind::ConnectionReset, "reset")) } else { Ok(0) };
        }
        let part = &mut self.parts[0];
        let count = buffer.len().min(part.len());
        buffer[..count].copy_from_slice(&part[..count]);
        part.drain(..count);
        if part.is_empty() {
            self.parts.remove(0);
        }
        Ok(count)
    }
}

fn streamed(parts: &[&[u8]], fail: bool) -> Response {
    Response { stream: Some(BodyStream::new(Pieces { parts: parts.iter().map(|part| part.to_vec()).collect(), fail })), ..Response::new(200, vec![], vec![]) }
}

fn event(event: &str, id: &str, data: &str) -> ServerSentEvent<String> {
    ServerSentEvent { event: event.to_string(), id: id.to_string(), data: data.to_string() }
}

fn texts(response: &Response) -> Vec<ServerSentEvent<String>> {
    EventStream::text(response).collect::<Result<Vec<_>, Error>>().unwrap()
}

#[test]
fn parses_types_multi_line_data_ids_comments_and_every_line_ending() {
    let stream = "\u{FEFF}: comment\r\nevent: created\r\ndata: {\"a\":1}\r\nid: 7\r\n\r\ndata:first\ndata: second\n\nretry: 10\rdata:  spaced\r\r";
    assert_eq!(texts(&streamed(&[stream.as_bytes()], false)), vec![event("created", "7", "{\"a\":1}"), event("message", "7", "first\nsecond"), event("message", "7", " spaced")]);
}

#[test]
fn splits_across_reads_and_drops_an_unfinished_event() {
    let euro = "data: \u{20ac}\r\n\r\n".as_bytes();
    assert_eq!(texts(&streamed(&[&euro[..7], &euro[7..10], &euro[10..], b"data: dropped\n"], false)), vec![event("message", "", "\u{20ac}")]);
    assert_eq!(texts(&streamed(&[b"event: ping\n\ndata\n\nid\ndata: x\n\n"], false)), vec![event("message", "", ""), event("message", "", "x")]);
}

#[test]
fn yields_an_event_before_the_stream_ends_and_reports_read_errors() {
    let response = streamed(&[b"data: one\n\n"], true);
    let mut events = EventStream::text(&response);
    assert_eq!(events.next().unwrap().unwrap().data, "one");
    assert_eq!(events.next().unwrap().unwrap_err().name(), "TransportError");
    assert!(events.next().is_none());
}

#[test]
fn decodes_json_data_and_fails_on_data_that_is_not_json() {
    fn amount(value: &Json, path: &str) -> Result<i64, DecodeError> {
        value.get("n").and_then(Json::as_i64).map(|n| n * 10).ok_or_else(|| DecodeError::new(path, "expected n"))
    }
    let typed: Vec<_> = EventStream::json(&Response::new(200, vec![], b"data: {\"n\": 2}\n\n".to_vec()), amount).collect::<Result<_, _>>().unwrap();
    assert_eq!(typed, vec![ServerSentEvent { event: "message".to_string(), id: String::new(), data: 20 }]);
    let broken = EventStream::json(&Response::new(200, vec![], b"data: {nope\n\n".to_vec()), amount).next().unwrap().unwrap_err();
    assert!(broken.to_string().starts_with("$: the event data is not JSON"), "{}", broken);
}

#[test]
fn encode_events_writes_what_the_parser_reads_back() {
    let text = encode_events(&[event("created", "1", "{\"note\":\"two\\nlines\"}"), event("message", "", "first line\nsecond line")]);
    assert_eq!(texts(&Response::new(200, vec![], text.into_bytes())), vec![event("created", "1", "{\"note\":\"two\\nlines\"}"), event("message", "1", "first line\nsecond line")]);
}
