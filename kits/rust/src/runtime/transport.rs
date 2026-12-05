// sdkloom Rust kit: the transport that sends requests.

use super::errors::Error;
use super::http::{Request, Response};
use std::io::{BufRead, BufReader, ErrorKind, Read, Write};
use std::net::{TcpStream, ToSocketAddrs};
use std::time::Duration;

// @block       transport.std
// @summary     The default transport: HTTP/1.1 over std::net with connect, read and write timeouts, an optional HTTP proxy, chunked and sized bodies, and no redirects; non-2xx responses are returned, not errors. The standard library has no TLS: https URLs need a Transport built on a TLS-capable HTTP library (sdkloom adapter rust).
// @versions    >=1.70
// @source      [1] https://doc.rust-lang.org/std/net/struct.TcpStream.html#method.connect_timeout
// @quote       [1] "Opens a TCP connection to a remote host with a timeout."
// @source      [2] https://www.rfc-editor.org/rfc/rfc9112#section-7.1
// @quote       [2] "The chunked transfer coding wraps content in order to transfer it as a series of chunks, each with its own size indicator, followed by an OPTIONAL trailer section containing trailer fields."
// @source      [3] https://www.rfc-editor.org/rfc/rfc9112#section-3.2.2
// @quote       [3] "A server MUST accept the absolute-form in requests even though most HTTP/1.1 clients will only send the absolute-form to a proxy."
// @retrieved   2026-12-05
// @tests       tests/transport.rs
// @requirement SDKL-HTTP-004

/// How one request is sent.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct SendOptions {
    pub timeout_ms: Option<i64>,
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

/// HTTP/1.1 with the standard library; one connection per request.
#[derive(Clone, Debug, Default)]
pub struct StdTransport {
    /// "http://host:port" of an HTTP proxy.
    pub proxy: Option<String>,
}

struct Target {
    host: String,
    port: u16,
    path: String,
}

fn parse(url: &str) -> Result<Target, Error> {
    let rest = if let Some(rest) = url.strip_prefix("http://") {
        rest
    } else if url.starts_with("https://") {
        return Err(Error::transport("network", "https needs a transport with TLS; the standard library has none (see sdkloom adapter rust)"));
    } else {
        return Err(Error::transport("network", format!("unsupported URL {}", url)));
    };
    let (authority, path) = match rest.find('/') {
        Some(index) => (&rest[..index], &rest[index..]),
        None => (rest, "/"),
    };
    let (host, port) = match authority.rsplit_once(':') {
        Some((host, port)) if !host.ends_with(']') || authority.starts_with('[') => (host, port.parse::<u16>().map_err(|_| Error::transport("network", format!("bad port in {}", url)))?),
        _ => (authority, 80),
    };
    Ok(Target { host: host.trim_start_matches('[').trim_end_matches(']').to_string(), port, path: path.to_string() })
}

fn failure(error: std::io::Error) -> Error {
    match error.kind() {
        ErrorKind::TimedOut | ErrorKind::WouldBlock => Error::transport("timeout", error),
        _ => Error::transport("network", error),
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

fn read_chunked(reader: &mut impl BufRead) -> Result<Vec<u8>, Error> {
    let mut body = Vec::new();
    loop {
        let mut line = String::new();
        reader.read_line(&mut line).map_err(failure)?;
        let size = usize::from_str_radix(line.trim().split(';').next().unwrap_or("0"), 16).map_err(|_| Error::transport("network", "bad chunk size"))?;
        if size == 0 {
            // Trailer fields end with an empty line.
            loop {
                let mut trailer = String::new();
                if reader.read_line(&mut trailer).map_err(failure)? == 0 || trailer.trim().is_empty() {
                    return Ok(body);
                }
            }
        }
        let mut chunk = vec![0; size];
        reader.read_exact(&mut chunk).map_err(failure)?;
        body.extend_from_slice(&chunk);
        let mut end = String::new();
        reader.read_line(&mut end).map_err(failure)?;
    }
}

impl Transport for StdTransport {
    fn send(&self, request: &Request, options: &SendOptions) -> Result<Response, Error> {
        let target = parse(&request.url)?;
        let timeout = options.timeout_ms.map(|ms| Duration::from_millis(ms.max(1) as u64));
        let (connect_host, connect_port, request_target) = match &self.proxy {
            Some(proxy) => {
                let via = parse(proxy)?;
                (via.host, via.port, request.url.clone())
            }
            None => (target.host.clone(), target.port, target.path.clone()),
        };
        let mut stream = connect(&connect_host, connect_port, timeout)?;
        stream.set_read_timeout(timeout).map_err(failure)?;
        stream.set_write_timeout(timeout).map_err(failure)?;
        let host = if target.port == 80 { target.host.clone() } else { format!("{}:{}", target.host, target.port) };
        let mut head = format!("{} {} HTTP/1.1\r\nhost: {}\r\nconnection: close\r\n", request.method, request_target, host);
        for (name, value) in &request.headers {
            if !["host", "connection", "content-length", "transfer-encoding"].contains(&name.to_ascii_lowercase().as_str()) {
                head.push_str(&format!("{}: {}\r\n", name, value));
            }
        }
        let body = request.body.clone().unwrap_or_default();
        if request.body.is_some() || ["POST", "PUT", "PATCH"].contains(&request.method.as_str()) {
            head.push_str(&format!("content-length: {}\r\n", body.len()));
        }
        head.push_str("\r\n");
        stream.write_all(head.as_bytes()).map_err(failure)?;
        stream.write_all(&body).map_err(failure)?;
        stream.flush().map_err(failure)?;

        let mut reader = BufReader::new(stream);
        let mut status_line = String::new();
        reader.read_line(&mut status_line).map_err(failure)?;
        let status = status_line.split_whitespace().nth(1).and_then(|code| code.parse::<u16>().ok()).ok_or_else(|| Error::transport("network", format!("bad status line {:?}", status_line.trim())))?;
        let mut headers = Vec::new();
        loop {
            let mut line = String::new();
            if reader.read_line(&mut line).map_err(failure)? == 0 || line.trim().is_empty() {
                break;
            }
            if let Some((name, value)) = line.split_once(':') {
                headers.push((name.trim().to_string(), value.trim().to_string()));
            }
        }
        let response = Response::new(status, headers, Vec::new());
        let chunked = response.header("transfer-encoding").map(|value| value.to_ascii_lowercase().contains("chunked")).unwrap_or(false);
        let body = if chunked {
            read_chunked(&mut reader)?
        } else if let Some(length) = response.header("content-length").and_then(|value| value.parse::<usize>().ok()) {
            let mut data = vec![0; length];
            reader.read_exact(&mut data).map_err(failure)?;
            data
        } else if request.method == "HEAD" || status == 204 || status == 304 {
            Vec::new()
        } else {
            let mut data = Vec::new();
            reader.read_to_end(&mut data).map_err(failure)?;
            data
        };
        Ok(Response { body, ..response })
    }
}

// @end
