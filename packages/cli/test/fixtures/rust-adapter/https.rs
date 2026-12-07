// Integration test of the generated TLS adapters: a local HTTPS server with a throw-away certificate (made by rcgen at
// run time) answers calls made through the SDK's own Client, once per adapter.

use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use petstore_sdk::runtime::SendOptions;
use petstore_sdk::{Client, Error, Options, Request, Transport};
use rustls::pki_types::{CertificateDer, PrivateKeyDer, PrivatePkcs8KeyDer};
use rustls::{ServerConfig, ServerConnection, StreamOwned};

struct Server {
    base: String,
    cert: Vec<u8>,
    /// The request lines and authorization headers the server saw.
    seen: Arc<Mutex<Vec<String>>>,
}

fn reply(stream: &mut StreamOwned<ServerConnection, TcpStream>, head: &str, body: &str) {
    let text = format!("HTTP/1.1 {}\r\ncontent-length: {}\r\nconnection: close\r\n{}", head, body.len(), if body.is_empty() { "\r\n" } else { "\r\n" });
    let _ = stream.write_all(text.as_bytes());
    let _ = stream.write_all(body.as_bytes());
    stream.conn.send_close_notify();
    let _ = stream.flush();
}

fn serve(stream: TcpStream, config: Arc<ServerConfig>, seen: Arc<Mutex<Vec<String>>>) {
    let mut tls = StreamOwned::new(ServerConnection::new(config).unwrap(), stream);
    let mut reader = BufReader::new(&mut tls);
    let mut request_line = String::new();
    if reader.read_line(&mut request_line).unwrap_or(0) == 0 {
        return; // a client that rejected the certificate hangs up before sending anything
    }
    let mut length = 0;
    let mut authorization = String::new();
    loop {
        let mut line = String::new();
        reader.read_line(&mut line).unwrap();
        if line.trim().is_empty() {
            break;
        }
        let (name, value) = line.split_once(':').unwrap();
        match name.to_ascii_lowercase().as_str() {
            "content-length" => length = value.trim().parse().unwrap(),
            "authorization" => authorization = value.trim().to_string(),
            _ => {}
        }
    }
    let mut body = vec![0; length];
    reader.read_exact(&mut body).unwrap();
    drop(reader);
    let target = request_line.split_whitespace().nth(1).unwrap_or("/").to_string();
    seen.lock().unwrap().push(format!("{} {}", request_line.trim(), authorization));
    match target.as_str() {
        "/pets/p1" => reply(&mut tls, "200 OK\r\ncontent-type: application/json", r#"{"id":"p1","name":"Rex"}"#),
        "/pets/none" => reply(&mut tls, "404 Not Found\r\ncontent-type: application/json", r#"{"message":"no such pet"}"#),
        "/pets" => reply(&mut tls, "201 Created\r\ncontent-type: application/json", &format!(r#"{{"id":"p2","name":{}}}"#, String::from_utf8_lossy(&body).split("\"name\":").nth(1).unwrap_or("\"?\"}").trim_end_matches('}'))),
        "/redirect" => reply(&mut tls, "302 Found\r\nlocation: /pets/p1", ""),
        "/slow" => {
            thread::sleep(Duration::from_millis(1500));
            reply(&mut tls, "200 OK", "late");
        }
        "/events" => {
            let _ = tls.write_all(b"HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\nconnection: close\r\n\r\ndata: one\n\n");
            let _ = tls.flush();
            thread::sleep(Duration::from_millis(300));
            let _ = tls.write_all(b"data: two\n\n");
            tls.conn.send_close_notify();
            let _ = tls.flush();
        }
        _ => reply(&mut tls, "404 Not Found", ""),
    }
}

fn server() -> Server {
    let certified = rcgen::generate_simple_self_signed(vec!["127.0.0.1".to_string()]).unwrap();
    let cert = certified.cert.der().to_vec();
    let key = PrivateKeyDer::Pkcs8(PrivatePkcs8KeyDer::from(certified.signing_key.serialize_der()));
    let config = Arc::new(ServerConfig::builder().with_no_client_auth().with_single_cert(vec![CertificateDer::from(cert.clone())], key).unwrap());
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let base = format!("https://{}", listener.local_addr().unwrap());
    let seen = Arc::new(Mutex::new(Vec::new()));
    let log = seen.clone();
    thread::spawn(move || {
        for stream in listener.incoming() {
            let (config, log) = (config.clone(), log.clone());
            thread::spawn(move || serve(stream.unwrap(), config, log));
        }
    });
    Server { base, cert, seen }
}

fn client(server: &Server, transport: Arc<dyn Transport>) -> Client {
    Client::new(Options { base_url: Some(server.base.clone()), api_key: "k".to_string(), transport: Some(transport), ..Options::default() }).unwrap()
}

/// What every adapter must do, given a transport that trusts the server's certificate.
fn contract(server: &Server, transport: Arc<dyn Transport>) {
    let sdk = client(server, transport.clone());

    let pet = sdk.get_pet("p1").unwrap();
    assert_eq!(pet.name, "Rex");
    assert!(server.seen.lock().unwrap().contains(&"GET /pets/p1 HTTP/1.1 Bearer k".to_string()));

    match sdk.get_pet("none") {
        Err(Error::Api(error)) => assert_eq!(error.status, 404),
        other => panic!("a 404 is an ApiError, got {:?}", other.map(|pet| pet.name)),
    }

    let url = |path: &str| format!("{}{}", server.base, path);
    let redirected = transport.send(&Request::new("GET", &url("/redirect")), &SendOptions::default()).unwrap();
    assert_eq!((redirected.status, redirected.header("location").as_deref()), (302, Some("/pets/p1")));

    let posted = transport.send(&Request::new("POST", &url("/pets")).with_header("content-type", "application/json").with_body(Some(br#"{"name":"Tom"}"#.to_vec())), &SendOptions::default()).unwrap();
    assert_eq!((posted.status, posted.text()), (201, r#"{"id":"p2","name":"Tom"}"#.to_string()));

    match transport.send(&Request::new("GET", &url("/slow")), &SendOptions { timeout_ms: Some(300), stream: false }) {
        Err(Error::Transport(error)) => assert_eq!(error.reason, "timeout"),
        other => panic!("a slow server is a timeout, got {:?}", other.map(|response| response.status)),
    }

    let events = transport.send(&Request::new("GET", &url("/events")), &SendOptions { timeout_ms: Some(5000), stream: true }).unwrap();
    let mut text = String::new();
    events.body_reader().read_to_string(&mut text).unwrap();
    assert_eq!(text, "data: one\n\ndata: two\n\n");
}

/// A transport that does not trust the certificate must fail, not skip the check.
fn rejects_unknown_certificates(server: &Server, transport: Arc<dyn Transport>) {
    match client(server, transport).get_pet("p1") {
        Err(Error::Transport(error)) => assert_eq!(error.reason, "network"),
        other => panic!("an untrusted certificate must fail the call, got {:?}", other.map(|pet| pet.name)),
    }
}

#[test]
fn ureq_adapter_calls_an_https_server() {
    use petstore_sdk_ureq::UreqTransport;
    use ureq::tls::{Certificate, RootCerts, TlsConfig};
    let server = server();
    let trusted = ureq::Agent::config_builder().tls_config(TlsConfig::builder().root_certs(RootCerts::new_with_certs(&[Certificate::from_der(&server.cert).to_owned()])).build()).build();
    contract(&server, Arc::new(UreqTransport::with_agent(trusted.into())));
    rejects_unknown_certificates(&server, Arc::new(UreqTransport::new()));
}

#[test]
fn reqwest_adapter_calls_an_https_server() {
    use petstore_sdk_reqwest::ReqwestTransport;
    let server = server();
    let trusted = reqwest::blocking::Client::builder().tls_certs_only([reqwest::Certificate::from_der(&server.cert).unwrap()]);
    contract(&server, Arc::new(ReqwestTransport::from_builder(trusted).unwrap()));
    rejects_unknown_certificates(&server, Arc::new(ReqwestTransport::new().unwrap()));
}
