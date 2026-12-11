// sdkloom Rust kit: the transport that sends requests.

use super::errors::Error;
use super::http::{BodyStream, Request, Response};
use std::collections::HashMap;
use std::fmt;
use std::io::{BufRead, BufReader, ErrorKind, Read, Write};
use std::net::{TcpStream, ToSocketAddrs};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

// @block       transport.std
// @summary     The default transport: HTTP/1.1 over std::net with persistent connections (idle connections are kept per host and port and reused when the previous response was read in full by its Content-Length or chunked framing and the server did not send connection: close; a reused connection that fails before any response byte is replaced once by a fresh one); the timeout bounds connecting, each write and the whole response (name resolution is not bounded: std has no timeout for it), an optional HTTP proxy, chunked and sized bodies, and no redirects; non-2xx responses are returned, not errors. A stream request body is sent with chunked transfer coding as it is read, a bounded piece at a time, and a successful body is handed over as it arrives when the caller asks for a stream; neither is collected in memory. The standard library has no TLS: https URLs need a Transport built on a TLS-capable HTTP library (sdkloom adapter rust).
// @versions    >=1.70
// @source      [1] https://doc.rust-lang.org/std/net/struct.TcpStream.html#method.connect_timeout
// @quote       [1] "Opens a TCP connection to a remote host with a timeout."
// @source      [2] https://www.rfc-editor.org/rfc/rfc9112#section-7.1
// @quote       [2] "The chunked transfer coding wraps content in order to transfer it as a series of chunks, each with its own size indicator, followed by an OPTIONAL trailer section containing trailer fields."
// @source      [4] https://www.rfc-editor.org/rfc/rfc9112#section-9.3
// @quote       [4] "HTTP/1.1 defaults to the use of "persistent connections", allowing multiple requests and responses to be carried over a single connection."
// @source      [3] https://www.rfc-editor.org/rfc/rfc9112#section-3.2.2
// @quote       [3] "A server MUST accept the absolute-form in requests even though most HTTP/1.1 clients will only send the absolute-form to a proxy."
// @source      [5] https://doc.rust-lang.org/std/io/trait.Write.html#method.write_all
// @quote       [5] "Attempts to write an entire buffer into this writer."
// @retrieved   2026-12-11
// @tests       tests/transport.rs
// @tests       tests/streaming.rs
// @requirement SDKL-HTTP-004
// @requirement SDKL-HTTP-015
// @requirement SDKL-HTTP-016
// @requirement SDKL-LIFE-001

/// How one request is sent.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct SendOptions {
    /// Bounds the whole exchange; for a stream, the response head and then each wait for more of the body.
    pub timeout_ms: Option<i64>,
    /// Hand a successful response's body over as it arrives, in Response::stream (event streams).
    pub stream: bool,
}

/// Sends one request and returns its response, whatever the status; it fails only without a response.
pub trait Transport: Send + Sync {
    fn send(&self, request: &Request, options: &SendOptions) -> Result<Response, Error>;
}

impl<F> Transport for F
where
    F: Fn(&Request, &SendOptions) -> Result<Response, Error> + Send + Sync,
{
    fn send(&self, request: &Request, options: &SendOptions) -> Result<Response, Error> {
        self(request, options)
    }
}

/// HTTP/1.1 with the standard library, reusing idle connections. Clones share the idle connections; dropping the last
/// clone (or calling `close`) closes them.
#[derive(Clone, Default)]
pub struct StdTransport {
    /// "http://host:port" of an HTTP proxy.
    pub proxy: Option<String>,
    pool: Arc<Pool>,
}

impl StdTransport {
    pub fn new() -> StdTransport {
        StdTransport::default()
    }

    /// A transport that sends through an HTTP proxy ("http://host:port").
    pub fn with_proxy(proxy: Option<String>) -> StdTransport {
        StdTransport { proxy, pool: Arc::default() }
    }

    /// Closes the idle connections now.
    pub fn close(&self) {
        self.pool.clear();
    }
}

impl fmt::Debug for StdTransport {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("StdTransport").field("proxy", &self.proxy).field("idle", &self.pool.len()).finish()
    }
}

/// Idle connections kept per host and port.
const MAX_IDLE_PER_HOST: usize = 8;
/// A connection idle for longer is not reused: servers close idle connections after a while.
const IDLE_LIMIT: Duration = Duration::from_secs(30);

type HostKey = (String, u16);

#[derive(Default)]
struct Pool {
    idle: Mutex<HashMap<HostKey, Vec<(TcpStream, Instant)>>>,
}

/// Whether an idle connection is still open: nothing to read and the server has not closed it.
fn alive(stream: &TcpStream) -> bool {
    if stream.set_nonblocking(true).is_err() {
        return false;
    }
    let mut byte = [0u8; 1];
    let open = matches!(stream.peek(&mut byte), Err(ref error) if error.kind() == ErrorKind::WouldBlock);
    open && stream.set_nonblocking(false).is_ok()
}

impl Pool {
    fn lock(&self) -> std::sync::MutexGuard<'_, HashMap<HostKey, Vec<(TcpStream, Instant)>>> {
        self.idle.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// The most recently used idle connection to the host that is still open.
    fn take(&self, key: &HostKey) -> Option<TcpStream> {
        let mut idle = self.lock();
        let list = idle.get_mut(key)?;
        while let Some((stream, since)) = list.pop() {
            if since.elapsed() < IDLE_LIMIT && alive(&stream) {
                return Some(stream);
            }
        }
        None
    }

    fn put(&self, key: HostKey, stream: TcpStream) {
        let mut idle = self.lock();
        let list = idle.entry(key).or_default();
        if list.len() < MAX_IDLE_PER_HOST {
            list.push((stream, Instant::now()));
        }
    }

    fn len(&self) -> usize {
        self.lock().values().map(Vec::len).sum()
    }

    fn clear(&self) {
        self.lock().clear();
    }
}

struct Target {
    host: String,
    port: u16,
    /// The Host header: brackets kept for IPv6, the port when it is not 80.
    authority: String,
    path: String,
}

/// Longest status or header line accepted; a longer one is a broken or hostile server.
const MAX_LINE: u64 = 64 * 1024;

/// The most of a stream request body read, and sent as one chunk, at a time.
const CHUNK_SIZE: usize = 64 * 1024;

/// Writes a stream body with chunked transfer coding as it is read: one bounded piece in memory at a time.
fn write_chunked(stream: &mut TcpStream, body: &mut dyn Read) -> Result<(), Error> {
    let mut buffer = vec![0u8; CHUNK_SIZE];
    loop {
        let count = match body.read(&mut buffer) {
            Ok(count) => count,
            Err(error) if error.kind() == ErrorKind::Interrupted => continue,
            Err(error) => return Err(Error::thrown(format!("reading the request body failed: {}", error))),
        };
        if count == 0 {
            return stream.write_all(b"0\r\n\r\n").map_err(failure);
        }
        stream.write_all(format!("{:x}\r\n", count).as_bytes()).map_err(failure)?;
        stream.write_all(&buffer[..count]).map_err(failure)?;
        stream.write_all(b"\r\n").map_err(failure)?;
    }
}

fn parse(url: &str) -> Result<Target, Error> {
    let rest = if let Some(rest) = url.strip_prefix("http://") {
        rest
    } else if url.starts_with("https://") {
        return Err(Error::transport("network", "https needs a transport with TLS; the standard library has none (see sdkloom adapter rust)"));
    } else {
        return Err(Error::transport("network", format!("unsupported URL {}", url)));
    };
    let end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
    let authority = &rest[..end];
    let path = match &rest[end..] {
        "" => "/".to_string(),
        tail if tail.starts_with('/') => tail.to_string(),
        tail => format!("/{}", tail),
    };
    let bad_port = || Error::transport("network", format!("bad port in {}", url));
    let (host, port) = if let Some(inner) = authority.strip_prefix('[') {
        let (address, after) = inner.split_once(']').ok_or_else(|| Error::transport("network", format!("bad IPv6 address in {}", url)))?;
        let port = match after.strip_prefix(':') {
            Some(port) => port.parse::<u16>().map_err(|_| bad_port())?,
            None if after.is_empty() => 80,
            None => return Err(bad_port()),
        };
        (address.to_string(), port)
    } else {
        match authority.rsplit_once(':') {
            Some((host, port)) => (host.to_string(), port.parse::<u16>().map_err(|_| bad_port())?),
            None => (authority.to_string(), 80),
        }
    };
    let shown = if host.contains(':') { format!("[{}]", host) } else { host.clone() };
    let authority = if port == 80 { shown } else { format!("{}:{}", shown, port) };
    Ok(Target { host, port, authority, path })
}

fn failure(error: std::io::Error) -> Error {
    match error.kind() {
        ErrorKind::TimedOut | ErrorKind::WouldBlock => Error::transport("timeout", error),
        _ => Error::transport("network", error),
    }
}

/// A stream whose reads share one deadline: a server that sends a byte now and then cannot hold a call past its timeout.
struct DeadlineStream {
    stream: TcpStream,
    deadline: Option<Instant>,
}

impl Read for DeadlineStream {
    fn read(&mut self, buffer: &mut [u8]) -> std::io::Result<usize> {
        if let Some(deadline) = self.deadline {
            let left = deadline.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return Err(std::io::Error::new(ErrorKind::TimedOut, "the call's timeout elapsed"));
            }
            self.stream.set_read_timeout(Some(left))?;
        }
        self.stream.read(buffer)
    }
}

fn connect(host: &str, port: u16, timeout: Option<Duration>) -> Result<TcpStream, Error> {
    let addresses = (host, port).to_socket_addrs().map_err(failure)?;
    let mut last = None;
    for address in addresses {
        let attempt = match timeout {
            Some(limit) => TcpStream::connect_timeout(&address, limit),
            None => TcpStream::connect(address),
        };
        match attempt {
            Ok(stream) => return Ok(stream),
            Err(error) => last = Some(error),
        }
    }
    Err(last.map(failure).unwrap_or_else(|| Error::transport("network", format!("{} has no address", host))))
}

/// One line, decoded leniently (a Latin-1 header value must not fail the call); None at the end of the stream.
fn read_line(reader: &mut impl BufRead) -> Result<Option<String>, Error> {
    let mut bytes = Vec::new();
    reader.take(MAX_LINE).read_until(b'\n', &mut bytes).map_err(failure)?;
    if bytes.is_empty() {
        return Ok(None);
    }
    if !bytes.ends_with(b"\n") && bytes.len() as u64 >= MAX_LINE {
        return Err(Error::transport("network", "response line too long"));
    }
    Ok(Some(String::from_utf8_lossy(&bytes).trim_end_matches(['\r', '\n']).to_string()))
}

/// Exactly length bytes; memory grows only with what arrives, so a huge Content-Length cannot exhaust it up front.
fn read_exact_len(reader: &mut impl BufRead, length: u64) -> Result<Vec<u8>, Error> {
    let mut data = Vec::new();
    reader.take(length).read_to_end(&mut data).map_err(failure)?;
    if (data.len() as u64) < length {
        return Err(Error::transport("network", "the response ended early"));
    }
    Ok(data)
}

fn read_chunked(reader: &mut impl BufRead) -> Result<Vec<u8>, Error> {
    let mut body = Vec::new();
    loop {
        let line = read_line(reader)?.ok_or_else(|| Error::transport("network", "the response ended early"))?;
        let size = u64::from_str_radix(line.trim().split(';').next().unwrap_or("0"), 16).map_err(|_| Error::transport("network", "bad chunk size"))?;
        if size == 0 {
            // Trailer fields end with an empty line.
            while let Some(trailer) = read_line(reader)? {
                if trailer.trim().is_empty() {
                    break;
                }
            }
            return Ok(body);
        }
        body.extend(read_exact_len(reader, size)?);
        read_line(reader)?;
    }
}

/// A chunked body read as it arrives: each read returns bytes of the current chunk.
struct ChunkedReader<R: BufRead> {
    inner: R,
    left: u64,
    done: bool,
}

fn io_failure(error: Error) -> std::io::Error {
    std::io::Error::new(ErrorKind::InvalidData, error.to_string())
}

impl<R: BufRead> Read for ChunkedReader<R> {
    fn read(&mut self, buffer: &mut [u8]) -> std::io::Result<usize> {
        if self.done || buffer.is_empty() {
            return Ok(0);
        }
        if self.left == 0 {
            let line = read_line(&mut self.inner).map_err(io_failure)?.ok_or_else(|| std::io::Error::new(ErrorKind::UnexpectedEof, "the response ended early"))?;
            let size = u64::from_str_radix(line.trim().split(';').next().unwrap_or("0"), 16).map_err(|_| std::io::Error::new(ErrorKind::InvalidData, "bad chunk size"))?;
            if size == 0 {
                while let Some(trailer) = read_line(&mut self.inner).map_err(io_failure)? {
                    if trailer.trim().is_empty() {
                        break;
                    }
                }
                self.done = true;
                return Ok(0);
            }
            self.left = size;
        }
        let most = buffer.len().min(self.left.min(usize::MAX as u64) as usize);
        let count = self.inner.read(&mut buffer[..most])?;
        if count == 0 {
            return Err(std::io::Error::new(ErrorKind::UnexpectedEof, "the response ended early"));
        }
        self.left -= count as u64;
        if self.left == 0 {
            read_line(&mut self.inner).map_err(io_failure)?;
        }
        Ok(count)
    }
}

/// A status line and its header fields; the flag tells whether the response is HTTP/1.1 (persistent by default).
fn read_head(reader: &mut impl BufRead) -> Result<(u16, Vec<(String, String)>, bool), Error> {
    let status_line = read_line(reader)?.unwrap_or_default();
    let http11 = status_line.starts_with("HTTP/1.1");
    let status = status_line.split_whitespace().nth(1).and_then(|code| code.parse::<u16>().ok()).ok_or_else(|| Error::transport("network", format!("bad status line {:?}", status_line.trim())))?;
    let mut headers = Vec::new();
    while let Some(line) = read_line(reader)? {
        if line.trim().is_empty() {
            break;
        }
        if let Some((name, value)) = line.split_once(':') {
            headers.push((name.trim().to_string(), value.trim().to_string()));
        }
    }
    Ok((status, headers, http11))
}

/// CR, LF and NUL in a request line or header would let a value add headers of its own.
fn check_field(what: &str, text: &str) -> Result<(), Error> {
    if text.contains(['\r', '\n', '\0']) {
        return Err(Error::thrown(format!("invalid {}: it contains a line break", what)));
    }
    Ok(())
}

/// Why one exchange on a connection failed.
enum Failure {
    /// A reused connection that the server had already closed: nothing was answered, so a fresh one may be tried.
    Stale,
    Error(Error),
}

impl From<Error> for Failure {
    fn from(error: Error) -> Failure {
        Failure::Error(error)
    }
}

/// An error that says the peer closed the connection.
fn closed(error: &std::io::Error) -> bool {
    matches!(error.kind(), ErrorKind::BrokenPipe | ErrorKind::ConnectionReset | ErrorKind::ConnectionAborted | ErrorKind::UnexpectedEof | ErrorKind::NotConnected)
}

fn wants_close(response: &Response) -> bool {
    response.header("connection").map(|value| value.split(',').any(|token| token.trim().eq_ignore_ascii_case("close"))).unwrap_or(false)
}

struct Exchange<'a> {
    key: &'a HostKey,
    bytes: &'a [u8],
    method: &'a str,
    options: &'a SendOptions,
    timeout: Option<Duration>,
}

impl StdTransport {
    /// Writes the request on the connection and reads the response; a connection whose response was read in full
    /// goes back to the pool.
    fn exchange(&self, stream: TcpStream, reused: bool, plan: &Exchange) -> Result<Response, Failure> {
        let options = plan.options;
        let timeout = plan.timeout;
        stream.set_read_timeout(timeout).map_err(failure)?;
        stream.set_write_timeout(timeout).map_err(failure)?;
        let mut writer = &stream;
        if let Err(error) = writer.write_all(plan.bytes).and_then(|_| writer.flush()) {
            return Err(if reused && closed(&error) { Failure::Stale } else { Failure::Error(failure(error)) });
        }
        let mut reader = BufReader::new(DeadlineStream { stream, deadline: timeout.map(|limit| Instant::now() + limit) });
        if reused {
            match reader.fill_buf() {
                Ok(bytes) if bytes.is_empty() => return Err(Failure::Stale),
                Err(error) if closed(&error) => return Err(Failure::Stale),
                _ => {}
            }
        }
        // Interim responses (100 Continue, 103 Early Hints) come before the final one.
        let (status, headers, http11) = loop {
            let (status, headers, http11) = read_head(&mut reader)?;
            if !(100..200).contains(&status) || status == 101 {
                break (status, headers, http11);
            }
        };
        let response = Response::new(status, headers, Vec::new());
        let bodyless = plan.method == "HEAD" || status == 204 || status == 304 || (100..200).contains(&status);
        let chunked = response.header("transfer-encoding").map(|value| value.to_ascii_lowercase().contains("chunked")).unwrap_or(false);
        if options.stream && (200..300).contains(&status) && !bodyless {
            // The whole-response deadline ends here; the read timeout still bounds each wait for more of the body.
            // A streamed body is read by the caller, so its connection is never pooled.
            reader.get_mut().deadline = None;
            reader.get_ref().stream.set_read_timeout(timeout).map_err(failure)?;
            let length = response.header("content-length").and_then(|value| value.trim().parse::<u64>().ok());
            let stream = if chunked {
                BodyStream::new(ChunkedReader { inner: reader, left: 0, done: false })
            } else if let Some(length) = length {
                BodyStream::new(reader.take(length))
            } else {
                BodyStream::new(reader)
            };
            return Ok(Response { stream: Some(stream), ..response });
        }
        let length = response.header("content-length").and_then(|value| value.trim().parse::<u64>().ok());
        let framed = bodyless || chunked || length.is_some();
        let body = if bodyless {
            Vec::new()
        } else if chunked {
            read_chunked(&mut reader)?
        } else if let Some(length) = length {
            read_exact_len(&mut reader, length)?
        } else {
            let mut data = Vec::new();
            reader.read_to_end(&mut data).map_err(failure)?;
            data
        };
        if framed && http11 && !wants_close(&response) && reader.buffer().is_empty() {
            self.pool.put(plan.key.clone(), reader.into_inner().stream);
        }
        Ok(Response { body, ..response })
    }
}

impl Transport for StdTransport {
    fn send(&self, request: &Request, options: &SendOptions) -> Result<Response, Error> {
        check_field("method", &request.method)?;
        check_field("URL", &request.url)?;
        for (name, value) in &request.headers {
            check_field("header name", name)?;
            check_field("header value", value)?;
        }
        let target = parse(&request.url)?;
        let timeout = options.timeout_ms.map(|ms| Duration::from_millis(ms.max(1) as u64));
        let (connect_host, connect_port, request_target) = match &self.proxy {
            Some(proxy) => {
                let via = parse(proxy)?;
                (via.host, via.port, format!("http://{}{}", target.authority, target.path))
            }
            None => (target.host.clone(), target.port, target.path.clone()),
        };
        let mut head = format!("{} {} HTTP/1.1\r\nhost: {}\r\n", request.method, request_target, target.authority);
        for (name, value) in &request.headers {
            if !["host", "connection", "content-length", "transfer-encoding"].contains(&name.to_ascii_lowercase().as_str()) {
                head.push_str(&format!("{}: {}\r\n", name, value));
            }
        }
        // Taken before connecting: a stream that was already sent (a retry) fails without a request.
        let mut streamed = request.stream.as_ref().map(|body| body.take()).transpose()?;
        if let Some(mut body) = streamed.take() {
            head.push_str("connection: close\r\ntransfer-encoding: chunked\r\n\r\n");
            let mut stream = connect(&connect_host, connect_port, timeout)?;
            stream.set_read_timeout(timeout).map_err(failure)?;
            stream.set_write_timeout(timeout).map_err(failure)?;
            stream.write_all(head.as_bytes()).map_err(failure)?;
            write_chunked(&mut stream, body.as_mut())?;
            stream.flush().map_err(failure)?;
            let mut reader = BufReader::new(DeadlineStream { stream, deadline: timeout.map(|limit| Instant::now() + limit) });
            // Interim responses (100 Continue, 103 Early Hints) come before the final one.
            let (status, headers) = loop {
                let (status, headers, _http11) = read_head(&mut reader)?;
                if !(100..200).contains(&status) || status == 101 {
                    break (status, headers);
                }
            };
            let response = Response::new(status, headers, Vec::new());
            let bodyless = request.method == "HEAD" || status == 204 || status == 304 || (100..200).contains(&status);
            let chunked = response.header("transfer-encoding").map(|value| value.to_ascii_lowercase().contains("chunked")).unwrap_or(false);
            if options.stream && (200..300).contains(&status) && !bodyless {
                reader.get_mut().deadline = None;
                reader.get_ref().stream.set_read_timeout(timeout).map_err(failure)?;
                let length = response.header("content-length").and_then(|value| value.trim().parse::<u64>().ok());
                let body_stream = if chunked {
                    BodyStream::new(ChunkedReader { inner: reader, left: 0, done: false })
                } else if let Some(length) = length {
                    BodyStream::new(reader.take(length))
                } else {
                    BodyStream::new(reader)
                };
                return Ok(Response { stream: Some(body_stream), ..response });
            }
            let length = response.header("content-length").and_then(|value| value.trim().parse::<u64>().ok());
            let body = if bodyless {
                Vec::new()
            } else if chunked {
                read_chunked(&mut reader)?
            } else if let Some(length) = length {
                read_exact_len(&mut reader, length)?
            } else {
                let mut data = Vec::new();
                reader.read_to_end(&mut data).map_err(failure)?;
                data
            };
            return Ok(Response { body, ..response });
        }
        let body = request.body.as_deref().unwrap_or(&[]);
        if request.body.is_some() || ["POST", "PUT", "PATCH"].contains(&request.method.as_str()) {
            head.push_str(&format!("content-length: {}\r\n", body.len()));
        }
        head.push_str("\r\n");
        // One write for the head and the body: two small writes would wait for the peer's delayed acknowledgement.
        let mut bytes = head.into_bytes();
        bytes.extend_from_slice(body);
        let key = (connect_host.clone(), connect_port);
        let plan = Exchange { key: &key, bytes: &bytes, method: &request.method, options, timeout };
        // A reused connection may have been closed by the server since; then one fresh connection is tried.
        let mut idle = self.pool.take(&key);
        loop {
            let reused = idle.is_some();
            let stream = match idle.take() {
                Some(stream) => stream,
                None => {
                    let stream = connect(&connect_host, connect_port, timeout)?;
                    // Errors here only cost latency: the request is sent in one write.
                    let _ = stream.set_nodelay(true);
                    stream
                }
            };
            match self.exchange(stream, reused, &plan) {
                Err(Failure::Stale) => continue,
                Err(Failure::Error(error)) => return Err(error),
                Ok(response) => return Ok(response),
            }
        }
    }
}

// @end
