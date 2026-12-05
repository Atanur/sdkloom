// @requirement SDKL-HTTP-004
use sdkruntime::runtime::{Error, Request, SendOptions, StdTransport, Transport};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpListener;
use std::thread;
use std::time::Duration;

/// A one-request-per-connection HTTP server answering by path; returns its base URL.
fn server() -> String {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let address = listener.local_addr().unwrap();
    thread::spawn(move || {
        for stream in listener.incoming() {
            let mut stream = stream.unwrap();
            thread::spawn(move || {
                let mut reader = BufReader::new(stream.try_clone().unwrap());
                let mut request_line = String::new();
                reader.read_line(&mut request_line).unwrap();
                let mut length = 0;
                let mut test = String::new();
                loop {
                    let mut line = String::new();
                    reader.read_line(&mut line).unwrap();
                    if line.trim().is_empty() {
                        break;
                    }
                    let (name, value) = line.split_once(':').unwrap();
                    match name.to_ascii_lowercase().as_str() {
                        "content-length" => length = value.trim().parse().unwrap(),
                        "x-test" => test = value.trim().to_string(),
                        _ => {}
                    }
                }
                let mut body = vec![0; length];
                reader.read_exact(&mut body).unwrap();
                let parts: Vec<&str> = request_line.split_whitespace().collect();
                let (method, target) = (parts[0], parts[1]);
                let reply = match target {
                    "/slow" => {
                        thread::sleep(Duration::from_millis(500));
                        "HTTP/1.1 200 OK\r\ncontent-length: 0\r\n\r\n".to_string()
                    }
                    "/missing" => "HTTP/1.1 404 Not Found\r\ncontent-length: 16\r\n\r\n{\"message\":\"no\"}".to_string(),
                    "/redirect" => "HTTP/1.1 302 Found\r\nlocation: /elsewhere\r\ncontent-length: 0\r\n\r\n".to_string(),
                    "/chunked" => "HTTP/1.1 200 OK\r\ntransfer-encoding: chunked\r\n\r\n4\r\nWiki\r\n5\r\npedia\r\n0\r\n\r\n".to_string(),
                    _ => {
                        let text = format!("got:{}:{}", target, String::from_utf8_lossy(&body));
                        format!("HTTP/1.1 201 Created\r\nx-echo: {}\r\nx-method: {}\r\nx-length: {}\r\ncontent-length: {}\r\n\r\n{}", test, method, length, text.len(), text)
                    }
                };
                let _ = stream.write_all(reply.as_bytes());
            });
        }
    });
    format!("http://{}", address)
}

#[test]
fn sends_method_headers_and_body() {
    let base = server();
    let request = Request::new("PATCH", &format!("{}/echo", base)).with_header("x-test", "1").with_body(Some(b"hi".to_vec()));
    let response = StdTransport::default().send(&request, &SendOptions::default()).unwrap();
    assert_eq!((response.status, response.header("x-echo").as_deref(), response.header("X-Method").as_deref(), response.text()), (201, Some("1"), Some("PATCH"), "got:/echo:hi".to_string()));
    let empty = StdTransport::default().send(&Request::new("POST", &format!("{}/empty", base)), &SendOptions::default()).unwrap();
    assert_eq!(empty.header("x-length").as_deref(), Some("0"));
}

#[test]
fn error_statuses_redirects_and_chunked_bodies_are_responses() {
    let base = server();
    let transport = StdTransport::default();
    let missing = transport.send(&Request::new("GET", &format!("{}/missing", base)), &SendOptions::default()).unwrap();
    assert_eq!((missing.status, missing.text()), (404, r#"{"message":"no"}"#.to_string()));
    assert_eq!(transport.send(&Request::new("GET", &format!("{}/redirect", base)), &SendOptions::default()).unwrap().status, 302);
    assert_eq!(transport.send(&Request::new("GET", &format!("{}/chunked", base)), &SendOptions::default()).unwrap().text(), "Wikipedia");
}

#[test]
fn reports_timeouts_network_failures_and_https() {
    let base = server();
    let transport = StdTransport::default();
    match transport.send(&Request::new("GET", &format!("{}/slow", base)), &SendOptions { timeout_ms: Some(50) }) {
        Err(Error::Transport(error)) => assert_eq!(error.reason, "timeout"),
        other => panic!("{:?}", other),
    }
    let closed = TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap();
    match transport.send(&Request::new("GET", &format!("http://{}/", closed)), &SendOptions::default()) {
        Err(Error::Transport(error)) => assert_eq!(error.reason, "network"),
        other => panic!("{:?}", other),
    }
    let https = transport.send(&Request::new("GET", "https://example.com/"), &SendOptions::default()).unwrap_err();
    assert!(https.to_string().contains("network"));
}

#[test]
fn routes_requests_through_a_proxy() {
    let base = server();
    let transport = StdTransport { proxy: Some(base) };
    let response = transport.send(&Request::new("GET", "http://api.example.invalid/proxied"), &SendOptions::default()).unwrap();
    assert_eq!(response.text(), "got:http://api.example.invalid/proxied:");
}
