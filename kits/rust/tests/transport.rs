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
    match transport.send(&Request::new("GET", &format!("{}/slow", base)), &SendOptions { timeout_ms: Some(50), ..SendOptions::default() }) {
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

/// A server that answers the first request on a connection with `reply` as raw bytes, then closes; returns its URL and
/// the request it received.
fn raw_server(reply: &'static [u8]) -> (String, thread::JoinHandle<String>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let handle = thread::spawn(move || {
        let (mut stream, _) = listener.accept().unwrap();
        let mut reader = BufReader::new(stream.try_clone().unwrap());
        let mut head = String::new();
        loop {
            let mut line = String::new();
            if reader.read_line(&mut line).unwrap() == 0 || line.trim().is_empty() {
                break;
            }
            head.push_str(&line);
        }
        let _ = stream.write_all(reply);
        head
    });
    (format!("http://127.0.0.1:{}", port), handle)
}

fn get(url: &str) -> Result<sdkruntime::runtime::Response, Error> {
    StdTransport::default().send(&Request::new("GET", url), &SendOptions { timeout_ms: Some(5000), ..SendOptions::default() })
}

#[test]
fn a_huge_content_length_fails_without_allocating_it() {
    let (url, _) = raw_server(b"HTTP/1.1 200 OK\r\ncontent-length: 900000000000000\r\n\r\nshort");

    let error = get(&format!("{}/", url)).unwrap_err();

    assert_eq!(error.name(), "TransportError");
    assert!(error.to_string().contains("ended early"), "{}", error);
}

#[test]
fn head_and_304_responses_have_no_body_and_interim_responses_are_skipped() {
    let (url, _) = raw_server(b"HTTP/1.1 200 OK\r\ncontent-length: 120\r\ntransfer-encoding: chunked\r\n\r\n");
    let head = StdTransport::default().send(&Request::new("HEAD", &format!("{}/", url)), &SendOptions { timeout_ms: Some(5000), ..SendOptions::default() }).unwrap();
    assert_eq!((head.status, head.body.len()), (200, 0));

    let (url, _) = raw_server(b"HTTP/1.1 304 Not Modified\r\ncontent-length: 50\r\n\r\n");
    assert_eq!(get(&format!("{}/", url)).unwrap().status, 304);

    let (url, _) = raw_server(b"HTTP/1.1 100 Continue\r\n\r\nHTTP/1.1 201 Created\r\ncontent-length: 2\r\nx-name: caf\xe9\r\n\r\nok");
    let created = get(&format!("{}/", url)).unwrap();
    assert_eq!((created.status, created.text()), (201, "ok".to_string()));
    assert_eq!(created.header("x-name").as_deref(), Some("caf\u{FFFD}"));
}

#[test]
fn ipv6_hosts_and_urls_without_a_path_are_understood() {
    let listener = TcpListener::bind("[::1]:0");
    if let Ok(listener) = listener {
        let port = listener.local_addr().unwrap().port();
        let handle = thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            let mut head = String::new();
            loop {
                let mut line = String::new();
                if reader.read_line(&mut line).unwrap() == 0 || line.trim().is_empty() {
                    break;
                }
                head.push_str(&line);
            }
            let _ = stream.write_all(b"HTTP/1.1 204 No Content\r\n\r\n");
            head
        });
        assert_eq!(get(&format!("http://[::1]:{}?x=1", port)).unwrap().status, 204);
        let head = handle.join().unwrap();
        assert!(head.starts_with("GET /?x=1 HTTP/1.1\r\n"), "{}", head);
        assert!(head.contains(&format!("host: [::1]:{}\r\n", port)), "{}", head);
    }
}

#[test]
fn line_breaks_in_headers_are_refused() {
    let request = Request::new("GET", "http://127.0.0.1:1/").with_header("x-a", "1\r\nx-injected: yes");

    let error = StdTransport::default().send(&request, &SendOptions::default()).unwrap_err();

    assert!(error.to_string().contains("line break"), "{}", error);
}

#[test]
fn stream_hands_over_a_chunked_body_as_it_arrives_past_the_whole_response_timeout() {
    use sdkruntime::runtime::EventStream;
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let address = listener.local_addr().unwrap();
    thread::spawn(move || {
        let (mut stream, _) = listener.accept().unwrap();
        let mut reader = BufReader::new(stream.try_clone().unwrap());
        let mut line = String::new();
        while reader.read_line(&mut line).unwrap() > 0 && line != "\r\n" {
            line.clear();
        }
        stream.write_all(b"HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\ntransfer-encoding: chunked\r\n\r\nb\r\ndata: one\n\n\r\n").unwrap();
        stream.flush().unwrap();
        // Each wait is shorter than the timeout, together they are longer: only a whole-response deadline would end it.
        for _ in 0..3 {
            thread::sleep(Duration::from_millis(100));
            stream.write_all(b"1\r\n:\r\n1\r\n\n\r\n").unwrap();
            stream.flush().unwrap();
        }
        stream.write_all(b"b\r\ndata: two\n\n\r\n0\r\n\r\n").unwrap();
    });
    let response = StdTransport::default()
        .send(&Request::new("GET", &format!("http://{}/events", address)), &SendOptions { timeout_ms: Some(250), stream: true })
        .unwrap();
    let events: Vec<String> = EventStream::text(&response).map(|event| event.unwrap().data).collect();

    assert_eq!(response.body, Vec::<u8>::new());
    assert_eq!(events, vec!["one".to_string(), "two".to_string()]);
}
