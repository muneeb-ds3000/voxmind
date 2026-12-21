use std::path::{Component, Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::watch;

const KEEP_ALIVE_IDLE_TIMEOUT: Duration = Duration::from_secs(60);
const MAX_REQUEST_LINE_BYTES: usize = 8192;
const MAX_HEADER_LINE_BYTES: usize = 8192;
const MAX_HEADER_COUNT: usize = 64;

enum ReadLineStatus {
    Eof,
    Line(String),
    TooLong,
}

async fn read_bounded_line(
    reader: &mut BufReader<TcpStream>,
    max_bytes: usize,
) -> std::io::Result<ReadLineStatus> {
    let mut buf = Vec::new();
    loop {
        let available = reader.fill_buf().await?;
        if available.is_empty() {
            if buf.is_empty() {
                return Ok(ReadLineStatus::Eof);
            }
            return Ok(ReadLineStatus::Line(
                String::from_utf8_lossy(&buf).into_owned(),
            ));
        }
        if let Some(pos) = available.iter().position(|&b| b == b'\n') {
            let take = pos + 1;
            if buf.len() + take > max_bytes {
                reader.consume(take);
                return Ok(ReadLineStatus::TooLong);
            }
            buf.extend_from_slice(&available[..take]);
            reader.consume(take);
            return Ok(ReadLineStatus::Line(
                String::from_utf8_lossy(&buf).into_owned(),
            ));
        }
        let avail_len = available.len();
        if buf.len() + avail_len > max_bytes {
            reader.consume(avail_len);
            return Ok(ReadLineStatus::TooLong);
        }
        buf.extend_from_slice(available);
        reader.consume(avail_len);
    }
}

pub struct StaticServerHandle {
    pub origin: String,
    #[allow(dead_code)]
    pub port: u16,
    shutdown_tx: watch::Sender<bool>,
}

impl StaticServerHandle {
    pub fn shutdown(&self) {
        let _ = self.shutdown_tx.send(true);
    }
}

fn mime_for_ext(ext: &str) -> &'static str {
    match ext {
        "html" | "htm" => "text/html; charset=utf-8",
        "js" | "mjs" | "cjs" => "application/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "json" | "map" => "application/json; charset=utf-8",
        "txt" => "text/plain; charset=utf-8",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "ico" => "image/x-icon",
        "woff2" => "font/woff2",
        "woff" => "font/woff",
        "ttf" => "font/ttf",
        "otf" => "font/otf",
        "wasm" => "application/wasm",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "ogg" => "audio/ogg",
        _ => "application/octet-stream",
    }
}

fn percent_decode(input: &str) -> Option<String> {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            if i + 2 >= bytes.len() {
                return None;
            }
            let hi = (bytes[i + 1] as char).to_digit(16)?;
            let lo = (bytes[i + 2] as char).to_digit(16)?;
            out.push(((hi << 4) | lo) as u8);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

fn safe_resolve(root_canon: &Path, rel_path: &str) -> Option<PathBuf> {
    if rel_path.contains('\0') || rel_path.contains('\\') {
        return None;
    }
    let cleaned = rel_path.trim_start_matches('/');
    let mut candidate = root_canon.to_path_buf();
    for comp in Path::new(cleaned).components() {
        match comp {
            Component::Normal(seg) => candidate.push(seg),
            Component::CurDir => {}
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => return None,
        }
    }
    if candidate.is_file() {
        if let Ok(canon) = std::fs::canonicalize(&candidate) {
            if canon.starts_with(root_canon) {
                return Some(canon);
            }
        }
    }
    None
}

pub fn resolve_static_target(root_canon: &Path, raw_pathname: &str) -> Option<PathBuf> {
    let decoded = percent_decode(raw_pathname)?;
    if decoded.contains('\0') || decoded.contains('\\') {
        return None;
    }
    if decoded.is_empty() || decoded == "/" {
        return safe_resolve(root_canon, "index.html");
    }
    let trimmed = decoded.trim_end_matches('/');
    if let Some(p) = safe_resolve(root_canon, trimmed) {
        return Some(p);
    }
    let html_cand = format!("{trimmed}.html");
    if let Some(p) = safe_resolve(root_canon, &html_cand) {
        return Some(p);
    }
    let idx_cand = format!("{trimmed}/index.html");
    safe_resolve(root_canon, &idx_cand)
}

fn match_legacy_file_route(pathname: &str) -> Option<&str> {
    let trimmed = pathname.trim_end_matches('/');
    let rest = trimmed.strip_prefix("/app/files/")?;
    if !rest.is_empty() && rest.bytes().all(|b| b.is_ascii_digit()) {
        Some(rest)
    } else {
        None
    }
}

fn build_legacy_redirect_location(id: &str, raw_query: &str) -> String {
    let mut pairs: Vec<(String, String)> = url::form_urlencoded::parse(raw_query.as_bytes())
        .filter(|(k, _)| k != "id")
        .map(|(k, v)| (k.into_owned(), v.into_owned()))
        .collect();
    pairs.push(("id".to_string(), id.to_string()));
    let mut ser = url::form_urlencoded::Serializer::new(String::new());
    for (k, v) in pairs {
        ser.append_pair(&k, &v);
    }
    format!("/app/files/view?{}", ser.finish())
}

async fn write_simple_response(
    stream: &mut TcpStream,
    status: &str,
    content_type: &str,
    body: &[u8],
    extra_headers: &str,
    head_only: bool,
    keep_alive: bool,
) -> std::io::Result<()> {
    let conn = if keep_alive { "keep-alive" } else { "close" };
    let header = format!(
        "HTTP/1.1 {status}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nConnection: {conn}\r\n{extra_headers}\r\n",
        body.len()
    );
    stream.write_all(header.as_bytes()).await?;
    if !head_only && !body.is_empty() {
        stream.write_all(body).await?;
    }
    stream.flush().await
}

async fn handle_connection(stream: TcpStream, root_canon: Arc<PathBuf>) {
    // Keep BufReader alive across HTTP/1.1 keep-alive requests so pipelined bytes
    // already read from the socket are never discarded between loop iterations.
    let mut reader = BufReader::new(stream);
    loop {
        let request_line = match tokio::time::timeout(
            KEEP_ALIVE_IDLE_TIMEOUT,
            read_bounded_line(&mut reader, MAX_REQUEST_LINE_BYTES),
        )
        .await
        {
            Ok(Ok(ReadLineStatus::Line(line))) => line,
            Ok(Ok(ReadLineStatus::TooLong)) => {
                let _ = write_simple_response(
                    reader.get_mut(),
                    "414 URI Too Long",
                    "text/plain; charset=utf-8",
                    b"URI Too Long",
                    "",
                    false,
                    false,
                )
                .await;
                return;
            }
            Ok(Ok(ReadLineStatus::Eof)) | Ok(Err(_)) | Err(_) => return,
        };

        let mut keep_alive = true;
        let mut header_count: usize = 0;
        // Consume request headers with strict line-length and count bounds.
        loop {
            match tokio::time::timeout(
                KEEP_ALIVE_IDLE_TIMEOUT,
                read_bounded_line(&mut reader, MAX_HEADER_LINE_BYTES),
            )
            .await
            {
                Ok(Ok(ReadLineStatus::Line(line))) => {
                    if line == "\r\n" || line == "\n" {
                        break;
                    }
                    header_count += 1;
                    if header_count > MAX_HEADER_COUNT {
                        let _ = write_simple_response(
                            reader.get_mut(),
                            "431 Request Header Fields Too Large",
                            "text/plain; charset=utf-8",
                            b"Request Header Fields Too Large",
                            "",
                            false,
                            false,
                        )
                        .await;
                        return;
                    }
                    if let Some((name, val)) = line.split_once(':') {
                        if name.eq_ignore_ascii_case("connection")
                            && val.trim().eq_ignore_ascii_case("close")
                        {
                            keep_alive = false;
                        }
                    }
                }
                Ok(Ok(ReadLineStatus::TooLong)) => {
                    let _ = write_simple_response(
                        reader.get_mut(),
                        "431 Request Header Fields Too Large",
                        "text/plain; charset=utf-8",
                        b"Request Header Fields Too Large",
                        "",
                        false,
                        false,
                    )
                    .await;
                    return;
                }
                Ok(Ok(ReadLineStatus::Eof)) | Ok(Err(_)) | Err(_) => return,
            }
        }

        let parts: Vec<&str> = request_line.split_whitespace().collect();
        if parts.len() < 2 {
            let _ = write_simple_response(
                reader.get_mut(),
                "400 Bad Request",
                "text/plain; charset=utf-8",
                b"Bad Request",
                "",
                false,
                false,
            )
            .await;
            return;
        }
        let method = parts[0];
        let raw_target = parts[1];
        if parts.get(2).copied() == Some("HTTP/1.0") {
            keep_alive = false;
        }

        if method != "GET" && method != "HEAD" {
            let _ = write_simple_response(
                reader.get_mut(),
                "405 Method Not Allowed",
                "text/plain; charset=utf-8",
                b"Method Not Allowed",
                "",
                false,
                keep_alive,
            )
            .await;
            if !keep_alive {
                return;
            }
            continue;
        }
        let head_only = method == "HEAD";

        let (pathname, raw_query) = match raw_target.split_once('?') {
            Some((p, q)) => (p, q),
            None => (raw_target, ""),
        };

        if let Some(legacy_id) = match_legacy_file_route(pathname) {
            let loc = build_legacy_redirect_location(legacy_id, raw_query);
            let extra = format!("Location: {loc}\r\n");
            let _ = write_simple_response(
                reader.get_mut(),
                "302 Found",
                "text/plain; charset=utf-8",
                b"",
                &extra,
                true,
                keep_alive,
            )
            .await;
            if !keep_alive {
                return;
            }
            continue;
        }

        let (target_path, status_line) = match resolve_static_target(&root_canon, pathname) {
            Some(p) => (Some(p), "200 OK"),
            None => (safe_resolve(&root_canon, "404.html"), "404 Not Found"),
        };

        let Some(file_path) = target_path else {
            let _ = write_simple_response(
                reader.get_mut(),
                "404 Not Found",
                "text/plain; charset=utf-8",
                b"Not Found",
                "",
                head_only,
                keep_alive,
            )
            .await;
            if !keep_alive {
                return;
            }
            continue;
        };

        let ext = file_path
            .extension()
            .and_then(|e| e.to_str())
            .map(|s| s.to_ascii_lowercase())
            .unwrap_or_default();
        let content_type = mime_for_ext(&ext);
        let cache_control = if pathname.starts_with("/_next/static/") {
            "public, max-age=31536000, immutable"
        } else if ext == "html" || ext == "txt" {
            "no-cache"
        } else {
            "public, max-age=3600"
        };

        let extra = format!("Cache-Control: {cache_control}\r\n");
        let meta = match tokio::fs::metadata(&file_path).await {
            Ok(m) if m.is_file() => m,
            _ => {
                let _ = write_simple_response(
                    reader.get_mut(),
                    "404 Not Found",
                    "text/plain; charset=utf-8",
                    b"Not Found",
                    "",
                    head_only,
                    keep_alive,
                )
                .await;
                if !keep_alive {
                    return;
                }
                continue;
            }
        };

        let conn = if keep_alive { "keep-alive" } else { "close" };
        let header = format!(
            "HTTP/1.1 {status_line}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nConnection: {conn}\r\n{extra}\r\n",
            meta.len()
        );
        if reader.get_mut().write_all(header.as_bytes()).await.is_err() {
            return;
        }
        if !head_only {
            match tokio::fs::File::open(&file_path).await {
                Ok(mut f) => {
                    if tokio::io::copy(&mut f, reader.get_mut()).await.is_err() {
                        return;
                    }
                }
                Err(_) => return,
            }
        }
        if reader.get_mut().flush().await.is_err() {
            return;
        }
        if !keep_alive {
            return;
        }
    }
}

pub async fn start_static_server(root_dir: &Path, port: u16) -> Result<StaticServerHandle, String> {
    let index_file = root_dir.join("index.html");
    if !index_file.is_file() {
        return Err(format!(
            "Compiled static frontend missing at {}. Run \"npm run build\" inside frontend/ first.",
            index_file.display()
        ));
    }
    let root_canon = Arc::new(
        std::fs::canonicalize(root_dir)
            .map_err(|e| format!("Failed to canonicalize frontend directory: {e}"))?,
    );
    let listener = TcpListener::bind(("127.0.0.1", port))
        .await
        .map_err(|e| format!("Failed to bind static UI server on 127.0.0.1:{port}: {e}"))?;
    let bound_port = listener
        .local_addr()
        .map_err(|e| format!("Failed to read static server address: {e}"))?
        .port();
    let origin = format!("http://127.0.0.1:{bound_port}");
    let (shutdown_tx, mut shutdown_rx) = watch::channel(false);

    tokio::spawn(async move {
        loop {
            tokio::select! {
                _ = shutdown_rx.changed() => {
                    if *shutdown_rx.borrow() {
                        break;
                    }
                }
                accepted = listener.accept() => {
                    if let Ok((stream, _addr)) = accepted {
                        let _ = stream.set_nodelay(true);
                        let root = Arc::clone(&root_canon);
                        tokio::spawn(handle_connection(stream, root));
                    }
                }
            }
        }
    });

    Ok(StaticServerHandle {
        origin,
        port: bound_port,
        shutdown_tx,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[tokio::test]
    async fn serves_clean_routes_immutable_assets_legacy_redirects_and_blocks_traversal() {
        let dir = std::env::temp_dir().join(format!("voxmind-static-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join("app/files")).unwrap();
        fs::create_dir_all(dir.join("_next/static/chunks")).unwrap();
        fs::write(dir.join("index.html"), "<html>root</html>").unwrap();
        fs::write(dir.join("login.html"), "<html>login</html>").unwrap();
        fs::write(dir.join("404.html"), "<html>404</html>").unwrap();
        fs::write(dir.join("app/files/view.html"), "<html>view</html>").unwrap();
        fs::write(dir.join("_next/static/chunks/app.js"), "console.log(1);").unwrap();

        let srv = start_static_server(&dir, 0).await.unwrap();
        let client = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .no_proxy()
            .build()
            .unwrap();

        let r_login = client.get(format!("{}/login", srv.origin)).send().await.unwrap();
        assert_eq!(r_login.status(), 200);
        assert_eq!(r_login.headers().get("cache-control").unwrap(), "no-cache");
        assert!(r_login.text().await.unwrap().contains("login"));

        let r_view = client
            .get(format!("{}/app/files/view?id=42", srv.origin))
            .send()
            .await
            .unwrap();
        assert_eq!(r_view.status(), 200);
        assert!(r_view.text().await.unwrap().contains("view"));

        let r_legacy = client
            .get(format!("{}/app/files/42?tab=summary", srv.origin))
            .send()
            .await
            .unwrap();
        assert_eq!(r_legacy.status(), 302);
        let loc = r_legacy.headers().get("location").unwrap().to_str().unwrap();
        assert!(loc.starts_with("/app/files/view?"));
        assert!(loc.contains("id=42"));
        assert!(loc.contains("tab=summary"));

        let r_asset = client
            .get(format!("{}/_next/static/chunks/app.js", srv.origin))
            .send()
            .await
            .unwrap();
        assert_eq!(r_asset.status(), 200);
        assert!(r_asset
            .headers()
            .get("cache-control")
            .unwrap()
            .to_str()
            .unwrap()
            .contains("immutable"));

        let r_trav = client
            .get(format!("{}/%2e%2e/%2e%2e/etc/passwd", srv.origin))
            .send()
            .await
            .unwrap();
        assert_eq!(r_trav.status(), 404);

        srv.shutdown();
        let _ = fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn rejects_oversized_request_line_and_headers() {
        use tokio::io::AsyncReadExt;

        let dir = std::env::temp_dir().join(format!("voxmind-static-lim-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("index.html"), "<html>ok</html>").unwrap();

        let srv = start_static_server(&dir, 0).await.unwrap();

        // 1. Oversized request line -> 414 URI Too Long
        let mut stream = TcpStream::connect(("127.0.0.1", srv.port)).await.unwrap();
        let huge_path = "a".repeat(MAX_REQUEST_LINE_BYTES + 256);
        let req = format!("GET /{huge_path} HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n");
        stream.write_all(req.as_bytes()).await.unwrap();
        let mut resp = Vec::new();
        let _ = stream.read_to_end(&mut resp).await;
        let text = String::from_utf8_lossy(&resp);
        assert!(text.starts_with("HTTP/1.1 414"), "got: {text}");

        // 2. Oversized header line -> 431 Request Header Fields Too Large
        let mut stream2 = TcpStream::connect(("127.0.0.1", srv.port)).await.unwrap();
        let huge_hdr = "x".repeat(MAX_HEADER_LINE_BYTES + 256);
        let req2 = format!("GET / HTTP/1.1\r\nX-Pad: {huge_hdr}\r\n\r\n");
        stream2.write_all(req2.as_bytes()).await.unwrap();
        let mut resp2 = Vec::new();
        let _ = stream2.read_to_end(&mut resp2).await;
        let text2 = String::from_utf8_lossy(&resp2);
        assert!(text2.starts_with("HTTP/1.1 431"), "got: {text2}");

        srv.shutdown();
        let _ = fs::remove_dir_all(&dir);
    }
}
