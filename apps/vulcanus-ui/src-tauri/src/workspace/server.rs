use super::{names, Inner};
use axum::{
    body::Body,
    extract::State,
    http::{header, HeaderMap, HeaderValue, Method, StatusCode, Uri},
    response::Response,
};
use std::{
    io,
    sync::{atomic::Ordering, Arc},
};
use tokio::io::{AsyncReadExt, AsyncSeekExt};

/// Served with every HTML response. The `sandbox` directive with `allow-scripts` (and without
/// `allow-same-origin`) gives the page an opaque origin: it cannot read the app, other files,
/// storage or the network. Inline scripts/styles and data URLs are enough for generated charts.
/// `connect-src 'none'` also blocks fetch/XHR to the loopback file server itself.
const HTML_CSP: &str = "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' blob:; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; connect-src 'none'; form-action 'none'; base-uri 'none'";

fn response(status: StatusCode, body: Body) -> Response {
    let mut response = Response::new(body);
    *response.status_mut() = status;
    let headers = response.headers_mut();
    headers.insert(
        header::ACCESS_CONTROL_ALLOW_ORIGIN,
        HeaderValue::from_static("*"),
    );
    headers.insert(
        header::ACCESS_CONTROL_ALLOW_HEADERS,
        HeaderValue::from_static("Range"),
    );
    headers.insert(
        header::ACCESS_CONTROL_ALLOW_METHODS,
        HeaderValue::from_static("GET, HEAD, OPTIONS"),
    );
    headers.insert(
        header::ACCESS_CONTROL_EXPOSE_HEADERS,
        HeaderValue::from_static("Content-Range, Accept-Ranges, Content-Length"),
    );
    response
}

// Invalid syntax is ignored (matching the original desktop); a syntactically
// valid but impossible range must return 416, including empty-file suffixes.
fn byte_range(header: Option<&str>, size: u64) -> Result<Option<(u64, u64)>, ()> {
    let Some(header) = header.and_then(|value| value.strip_prefix("bytes=")) else {
        return Ok(None);
    };
    let Some((start, end)) = header.split_once('-') else {
        return Ok(None);
    };
    if start.is_empty() && end.is_empty() {
        return Ok(None);
    }
    if !start
        .bytes()
        .chain(end.bytes())
        .all(|byte| byte.is_ascii_digit())
    {
        return Ok(None);
    }
    let (start, end) = if start.is_empty() {
        let suffix = end.parse::<u64>().unwrap_or(u64::MAX);
        if suffix == 0 || size == 0 {
            return Err(());
        }
        (size.saturating_sub(suffix), size - 1)
    } else {
        let start = start.parse::<u64>().map_err(|_| ())?;
        let end = if end.is_empty() {
            size.saturating_sub(1)
        } else {
            end.parse::<u64>()
                .unwrap_or(u64::MAX)
                .min(size.saturating_sub(1))
        };
        (start, end)
    };
    if start >= size || start > end {
        return Err(());
    }
    Ok(Some((start, end)))
}

pub(super) async fn serve(
    State(inner): State<Arc<Inner>>,
    method: Method,
    uri: Uri,
    headers: HeaderMap,
) -> Response {
    if method == Method::OPTIONS {
        return response(StatusCode::NO_CONTENT, Body::empty());
    }
    if method != Method::GET && method != Method::HEAD {
        return response(
            StatusCode::METHOD_NOT_ALLOWED,
            Body::from("Method not allowed"),
        );
    }
    let prefix = format!("/{}/", inner.token);
    let Some(encoded) = uri.path().strip_prefix(&prefix) else {
        return response(StatusCode::NOT_FOUND, Body::from("Not found"));
    };
    // percent_decode deliberately leaves malformed '%' unchanged, so validate first.
    let bytes = encoded.as_bytes();
    for index in 0..bytes.len() {
        if bytes[index] == b'%'
            && (index + 2 >= bytes.len()
                || !bytes[index + 1].is_ascii_hexdigit()
                || !bytes[index + 2].is_ascii_hexdigit())
        {
            return response(StatusCode::BAD_REQUEST, Body::from("Bad path"));
        }
    }
    let relative = match percent_encoding::percent_decode_str(encoded).decode_utf8() {
        Ok(path) => path.into_owned(),
        Err(_) => return response(StatusCode::BAD_REQUEST, Body::from("Bad path")),
    };
    let generation = inner.generation.load(Ordering::SeqCst);
    let open_inner = inner.clone();
    let opened = tokio::task::spawn_blocking(move || {
        let guard = open_inner.root.read().ok()?;
        if open_inner.generation.load(Ordering::SeqCst) != generation {
            return None;
        }
        let root = guard.as_ref()?;
        let path = root.resolve(&relative).ok()?;
        let file = root.open_file(&path).ok()?;
        let metadata = file.metadata().ok()?;
        Some((file, metadata.len(), names::mime(&relative), generation))
    })
    .await;
    let Ok(Some((file, size, mime, generation))) = opened else {
        return response(StatusCode::NOT_FOUND, Body::from("Not found"));
    };
    let range = byte_range(
        headers
            .get(header::RANGE)
            .and_then(|value| value.to_str().ok()),
        size,
    );
    let mut response = response(StatusCode::OK, Body::empty());
    response
        .headers_mut()
        .insert(header::CONTENT_TYPE, HeaderValue::from_static(mime));
    if mime.starts_with("text/html") {
        response.headers_mut().insert(
            header::CONTENT_SECURITY_POLICY,
            HeaderValue::from_static(HTML_CSP),
        );
    }
    response
        .headers_mut()
        .insert(header::ACCEPT_RANGES, HeaderValue::from_static("bytes"));
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    response.headers_mut().insert(
        "x-content-type-options",
        HeaderValue::from_static("nosniff"),
    );
    let range = match range {
        Ok(range) => range,
        Err(()) => {
            *response.status_mut() = StatusCode::RANGE_NOT_SATISFIABLE;
            response.headers_mut().insert(
                header::CONTENT_RANGE,
                HeaderValue::from_str(&format!("bytes */{size}")).expect("numeric content range"),
            );
            return response;
        }
    };
    let (start, length) = match range {
        Some((start, end)) => {
            *response.status_mut() = StatusCode::PARTIAL_CONTENT;
            response.headers_mut().insert(
                header::CONTENT_RANGE,
                HeaderValue::from_str(&format!("bytes {start}-{end}/{size}"))
                    .expect("numeric content range"),
            );
            (start, end - start + 1)
        }
        None => (0, size),
    };
    response.headers_mut().insert(
        header::CONTENT_LENGTH,
        HeaderValue::from_str(&length.to_string()).expect("numeric content length"),
    );
    if method == Method::HEAD || length == 0 {
        return response;
    }
    let mut file = tokio::fs::File::from_std(file);
    if file.seek(io::SeekFrom::Start(start)).await.is_err() {
        *response.status_mut() = StatusCode::INTERNAL_SERVER_ERROR;
        response.headers_mut().remove(header::CONTENT_LENGTH);
        return response;
    }
    // One fixed-size chunk per poll; neither a full file nor a requested range
    // is buffered in RAM. Root changes/disposal also invalidate in-flight streams.
    let stream = futures_util::stream::try_unfold(
        (file, length, inner),
        move |(mut file, remaining, inner)| async move {
            if remaining == 0 {
                return Ok::<_, io::Error>(None);
            }
            if inner.cancellation.is_cancelled()
                || inner.generation.load(Ordering::SeqCst) != generation
            {
                return Err(io::Error::new(
                    io::ErrorKind::Interrupted,
                    "Workspace changed",
                ));
            }
            let mut buffer = vec![0_u8; remaining.min(64 * 1024) as usize];
            let count = tokio::select! {
                _ = inner.cancellation.cancelled() => return Err(io::Error::new(io::ErrorKind::Interrupted, "Workspace closed")),
                count = file.read(&mut buffer) => count?
            };
            if count == 0 {
                return Err(io::Error::new(
                    io::ErrorKind::UnexpectedEof,
                    "File changed during streaming",
                ));
            }
            buffer.truncate(count);
            Ok(Some((buffer, (file, remaining - count as u64, inner))))
        },
    );
    *response.body_mut() = Body::from_stream(stream);
    response
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::workspace::Workspace;
    use serde_json::Value;
    #[test]
    fn range_boundaries() {
        assert_eq!(byte_range(Some("bytes=2-4"), 10), Ok(Some((2, 4))));
        assert_eq!(byte_range(Some("bytes=-3"), 10), Ok(Some((7, 9))));
        assert_eq!(byte_range(Some("bytes=-30"), 10), Ok(Some((0, 9))));
        assert_eq!(byte_range(Some("bytes=8-99"), 10), Ok(Some((8, 9))));
        for range in ["bytes=10-", "bytes=9-2", "bytes=-0"] {
            assert!(byte_range(Some(range), 10).is_err());
        }
        assert!(byte_range(Some("bytes=-3"), 0).is_err());
        assert_eq!(byte_range(Some("bytes=0-2,4-8"), 10), Ok(None));
    }
    #[tokio::test]
    async fn token_ranges_head_and_root_change() {
        let temp = tempfile::tempdir().unwrap();
        std::fs::write(temp.path().join("hello.txt"), "0123456789").unwrap();
        std::fs::write(temp.path().join("page.html"), "<script>1</script>").unwrap();
        let ws = Workspace::new(Arc::new(|_: Value| {}));
        ws.set_root(temp.path().to_str()).unwrap();
        let base = ws.file_server().await.unwrap()["base"]
            .as_str()
            .unwrap()
            .to_owned();
        let client = reqwest::Client::new();
        let part = client
            .get(format!("{base}/hello.txt"))
            .header("Range", "bytes=2-4")
            .send()
            .await
            .unwrap();
        assert_eq!(part.status(), 206);
        assert_eq!(part.headers()["content-range"], "bytes 2-4/10");
        assert_eq!(part.text().await.unwrap(), "234");
        let head = client
            .head(format!("{base}/hello.txt"))
            .header("Range", "bytes=-3")
            .send()
            .await
            .unwrap();
        assert_eq!(head.status(), 206);
        assert_eq!(head.headers()["content-length"], "3");
        assert!(head.bytes().await.unwrap().is_empty());
        let page = client
            .get(format!("{base}/page.html"))
            .send()
            .await
            .unwrap();
        assert_eq!(page.headers()["content-type"], "text/html; charset=utf-8");
        assert!(
            page.headers()["content-security-policy"]
                .to_str()
                .unwrap()
                .starts_with("sandbox allow-scripts"),
            "HTML must be sandboxed: {:?}",
            page.headers()["content-security-policy"]
        );
        assert!(page.text().await.unwrap().contains("<script>1</script>"));
        assert_eq!(
            client
                .get(format!("{base}/..%2Foutside"))
                .send()
                .await
                .unwrap()
                .status(),
            404
        );
        let origin = base.rsplit_once('/').unwrap().0;
        assert_eq!(
            client
                .get(format!("{origin}/wrong/hello.txt"))
                .send()
                .await
                .unwrap()
                .status(),
            404
        );
        ws.set_root(None).unwrap();
        assert_eq!(
            client
                .get(format!("{base}/hello.txt"))
                .send()
                .await
                .unwrap()
                .status(),
            404
        );
        ws.dispose();
    }
}
