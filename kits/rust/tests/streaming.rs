// @requirement SDKL-HTTP-014
// A stream request body is sent as it is read and a stream result is handed over as it arrives: the tests interlock
// the two sides (one cannot finish before the other has seen the start) and move 64 MiB without holding it.
use sdkruntime::runtime::*;
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Cursor, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::mpsc::{channel, Receiver, Sender};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

const WAIT: Duration = Duration::from_secs(10);
const LARGE: u64 = 64 * 1024 * 1024;
const PIECE: usize = 64 * 1024;

/// Serves one connection with handler; returns the base URL.
fn serve_once(handler: impl FnOnce(BufReader<TcpStream>, TcpStream) + Send + 'static) -> String {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let address = listener.local_addr().unwrap();
    thread::spawn(move || {
        let (stream, _) = listener.accept().unwrap();
        handler(BufReader::new(stream.try_clone().unwrap()), stream);
    });
    format!("http://{}", address)
}

/// The request's header lines, lower-cased names.
fn read_head(reader: &mut impl BufRead) -> Vec<(String, String)> {
    let mut headers = Vec::new();
    let mut line = String::new();
    reader.read_line(&mut line).unwrap();
    loop {
        let mut line = String::new();
        reader.read_line(&mut line).unwrap();
        if line.trim().is_empty() {
            return headers;
        }
        let (name, value) = line.split_once(':').unwrap();
        headers.push((name.trim().to_ascii_lowercase(), value.trim().to_string()));
    }
}

/// Reads one chunk of a chunked body; None at the last (empty) chunk.
fn read_chunk(reader: &mut impl BufRead) -> Option<Vec<u8>> {
    let mut size = String::new();
    reader.read_line(&mut size).unwrap();
    let size = usize::from_str_radix(size.trim(), 16).unwrap();
    let mut chunk = vec![0; size + 2];
    if size == 0 {
        reader.read_line(&mut String::new()).unwrap();
        return None;
    }
    reader.read_exact(&mut chunk).unwrap();
    chunk.truncate(size);
    Some(chunk)
}

fn runtime(base_url: String) -> Runtime {
    let clock: Arc<dyn Clock> = Arc::new(SystemClock::new());
    Runtime {
        base_url,
        transport: Arc::new(StdTransport::default()),
        clock: clock.clone(),
        state: Arc::new(State::new(clock)),
        middleware: vec![],
        registry: HashMap::new(),
        user_middleware: vec![],
        listeners: vec![],
        timeout_ms: Some(30_000),
        allowed_pagination_origins: vec![],
        sdk: SdkInfo { name: "acme".into(), version: "1.0.0".into(), language: "rust".into() },
        api_version: None,
        tracer: None,
        retry: sdkruntime::runtime::RetryPolicy::default(),
        max_redirects: 5,
    }
}

static UPLOAD: OperationSpec = OperationSpec { name: "upload", method: "POST", path: "/upload", body: Some(Kind::Stream), result: None, errors: &[], uses: &[], since: None, content_type: None, accept: None };
static DOWNLOAD: OperationSpec = OperationSpec { name: "download", method: "GET", path: "/download", body: None, result: Some(Kind::Stream), errors: &[], uses: &[], since: None, content_type: None, accept: None };

/// Yields "first", then waits until the server says it has it before yielding "last": a body collected before sending
/// would wait forever (the test fails after WAIT).
struct Interlocked {
    step: usize,
    server_has_first: Receiver<()>,
}

impl Read for Interlocked {
    fn read(&mut self, buffer: &mut [u8]) -> std::io::Result<usize> {
        self.step += 1;
        let piece: &[u8] = match self.step {
            1 => b"first",
            2 => {
                self.server_has_first.recv_timeout(WAIT).map_err(|_| std::io::Error::new(std::io::ErrorKind::TimedOut, "the server never saw the first chunk: the body was buffered"))?;
                b"last"
            }
            _ => return Ok(0),
        };
        buffer[..piece.len()].copy_from_slice(piece);
        Ok(piece.len())
    }
}

#[test]
fn a_stream_body_reaches_the_server_before_it_is_read_to_the_end() {
    let (signal, server_has_first): (Sender<()>, Receiver<()>) = channel();
    let seen = Arc::new(Mutex::new((Vec::new(), Vec::new())));
    let record = seen.clone();
    let base = serve_once(move |mut reader, mut stream| {
        let headers = read_head(&mut reader);
        let first = read_chunk(&mut reader).unwrap();
        signal.send(()).unwrap();
        let mut body = first.clone();
        while let Some(chunk) = read_chunk(&mut reader) {
            body.extend(chunk);
        }
        *record.lock().unwrap() = (headers, body);
        stream.write_all(b"HTTP/1.1 204 No Content\r\n\r\n").unwrap();
    });
    let args = Args { stream: Some(StreamBody::new(Interlocked { step: 0, server_has_first })), ..Args::default() };

    let response = call(&runtime(base), &UPLOAD, args, &CallOptions::default()).unwrap();

    let (headers, body) = seen.lock().unwrap().clone();
    assert_eq!(response.status, 204);
    assert_eq!(body, b"firstlast");
    assert!(headers.contains(&("transfer-encoding".to_string(), "chunked".to_string())));
    assert!(!headers.iter().any(|(name, _)| name == "content-length"));
    assert!(headers.contains(&("content-type".to_string(), "application/octet-stream".to_string())));
}

#[test]
fn a_stream_result_is_handed_over_before_the_body_ends() {
    let (signal, client_has_first) = channel::<()>();
    let base = serve_once(move |mut reader, mut stream| {
        read_head(&mut reader);
        stream.write_all(b"HTTP/1.1 200 OK\r\ntransfer-encoding: chunked\r\n\r\n5\r\nfirst\r\n").unwrap();
        stream.flush().unwrap();
        // The rest is sent only once the client has read the start: a buffered result would never get it.
        if client_has_first.recv_timeout(WAIT).is_ok() {
            stream.write_all(b"4\r\nlast\r\n0\r\n\r\n").unwrap();
        }
    });

    let response = call(&runtime(base), &DOWNLOAD, Args::default(), &CallOptions::default()).unwrap();
    let mut body = response.body_reader();
    let mut first = [0u8; 5];
    body.read_exact(&mut first).unwrap();
    signal.send(()).unwrap();
    let mut rest = Vec::new();
    body.read_to_end(&mut rest).unwrap();

    assert_eq!((&first, rest.as_slice()), (b"first", b"last".as_slice()));
    assert!(response.body.is_empty());
}

/// LARGE bytes of a fixed pattern, made as they are read; remembers the largest read asked of it.
struct Generated {
    left: u64,
    largest_read: Arc<Mutex<usize>>,
}

impl Read for Generated {
    fn read(&mut self, buffer: &mut [u8]) -> std::io::Result<usize> {
        let mut largest = self.largest_read.lock().unwrap();
        *largest = (*largest).max(buffer.len());
        let count = buffer.len().min(self.left.min(usize::MAX as u64) as usize);
        let start = LARGE - self.left;
        buffer[..count].iter_mut().enumerate().for_each(|(index, byte)| *byte = ((start + index as u64) % 251) as u8);
        self.left -= count as u64;
        Ok(count)
    }
}

/// The count and a position-weighted checksum of what reader gives, read a piece at a time.
fn tally(mut reader: impl Read) -> (u64, u64) {
    let mut piece = vec![0u8; PIECE];
    let (mut count, mut sum) = (0u64, 0u64);
    loop {
        let read = reader.read(&mut piece).unwrap();
        if read == 0 {
            return (count, sum);
        }
        piece[..read].iter().for_each(|byte| {
            sum = sum.wrapping_mul(31).wrapping_add(u64::from(*byte));
            count += 1;
        });
    }
}

#[test]
fn sixty_four_mebibytes_go_up_and_come_down_a_piece_at_a_time() {
    let expected = tally(Generated { left: LARGE, largest_read: Arc::new(Mutex::new(0)) });
    let received = Arc::new(Mutex::new((0u64, 0u64)));
    let record = received.clone();
    let upload = serve_once(move |mut reader, mut stream| {
        read_head(&mut reader);
        let (mut count, mut sum) = (0u64, 0u64);
        while let Some(chunk) = read_chunk(&mut reader) {
            assert!(chunk.len() <= PIECE, "a chunk of {} bytes", chunk.len());
            chunk.iter().for_each(|byte| {
                sum = sum.wrapping_mul(31).wrapping_add(u64::from(*byte));
                count += 1;
            });
        }
        *record.lock().unwrap() = (count, sum);
        stream.write_all(b"HTTP/1.1 204 No Content\r\n\r\n").unwrap();
    });
    let largest_read = Arc::new(Mutex::new(0));
    let body = Generated { left: LARGE, largest_read: largest_read.clone() };

    call(&runtime(upload), &UPLOAD, Args { stream: Some(StreamBody::new(body)), ..Args::default() }, &CallOptions::default()).unwrap();

    assert_eq!(*received.lock().unwrap(), expected);
    assert!(*largest_read.lock().unwrap() <= PIECE, "the transport read {} bytes at once", largest_read.lock().unwrap());

    let download = serve_once(move |mut reader, mut stream| {
        read_head(&mut reader);
        stream.write_all(format!("HTTP/1.1 200 OK\r\ncontent-length: {}\r\n\r\n", LARGE).as_bytes()).unwrap();
        let mut source = Generated { left: LARGE, largest_read: Arc::new(Mutex::new(0)) };
        let mut piece = vec![0u8; PIECE];
        loop {
            let read = source.read(&mut piece).unwrap();
            if read == 0 || stream.write_all(&piece[..read]).is_err() {
                return;
            }
        }
    });
    let response = call(&runtime(download), &DOWNLOAD, Args::default(), &CallOptions::default()).unwrap();

    assert!(response.body.is_empty());
    assert_eq!(tally(response.body_reader()), expected);
}

#[test]
fn a_stream_body_is_sent_once_and_a_second_send_fails() {
    let base = serve_once(|mut reader, mut stream| {
        read_head(&mut reader);
        while read_chunk(&mut reader).is_some() {}
        stream.write_all(b"HTTP/1.1 503 Service Unavailable\r\ncontent-length: 0\r\n\r\n").unwrap();
    });
    let request = Request::new("PUT", &format!("{}/once", base)).with_stream(Cursor::new(b"data".to_vec()));
    let transport = StdTransport::default();

    assert_eq!(transport.send(&request, &SendOptions::default()).unwrap().status, 503);
    let again = transport.send(&request.clone(), &SendOptions::default()).unwrap_err();

    assert!(again.to_string().contains("can be sent only once"), "{}", again);
}

#[test]
fn a_mock_reads_a_stream_body_whole_so_its_calls_show_the_bytes() {
    let collected = Request::new("POST", "http://x/up").with_stream(Cursor::new(b"abc".to_vec())).collected().unwrap();
    assert_eq!((collected.body.as_deref(), collected.stream.is_none()), (Some(b"abc".as_slice()), true));

    let transport = MockTransport::new();
    transport.route("POST", "/up", None).reply(204, Vec::new(), Vec::new());
    transport.send(&Request::new("POST", "http://x/up").with_stream(Cursor::new(b"xyz".to_vec())), &SendOptions::default()).unwrap();
    assert_eq!(transport.calls()[0].text(), "xyz");
}
