use axum::{
    body::Body,
    extract::{Path, State},
    http::{header, HeaderMap, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    routing::get,
    Router,
};
use std::path::PathBuf;
use tokio::{
    fs::File,
    io::{AsyncReadExt, AsyncSeekExt, SeekFrom},
};
use tokio_util::io::ReaderStream;
use tower_http::services::{ServeDir, ServeFile};

#[derive(Clone)]
struct AppState {
    media_root: PathBuf,
}

#[tokio::main]
async fn main() {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "info".into()),
        )
        .init();

    let media_root: PathBuf = std::env::var("SWORM_MEDIA_ROOT")
        .unwrap_or_else(|_| "/data/media".to_owned())
        .into();

    let client_dist =
        std::env::var("SWORM_CLIENT_DIST").unwrap_or_else(|_| "/app/client/dist".to_owned());
    let index_html = format!("{client_dist}/index.html");

    // Static SPA assets from the Vite build; unknown routes fall back to index.html.
    let serve_client =
        ServeDir::new(&client_dist).not_found_service(ServeFile::new(index_html));

    let app = Router::new()
        .route("/media/{*path}", get(stream_media))
        .route("/health", get(health))
        .fallback_service(serve_client)
        .with_state(AppState { media_root });

    let addr = std::env::var("SWORM_BIND").unwrap_or_else(|_| "0.0.0.0:8080".to_owned());

    let listener = tokio::net::TcpListener::bind(&addr)
        .await
        .expect("failed to bind listener");

    tracing::info!("sworm backend listening on {addr}");
    axum::serve(listener, app)
        .await
        .expect("failed to run server");
}

async fn health() -> &'static str {
    "ok"
}

/// Direct-play streaming endpoint. Emits `206 Partial Content` with a correct
/// `Content-Range` when a `Range` header is present; otherwise streams the full
/// file. No decoding/encoding is ever performed, so CPU stays near zero.
async fn stream_media(
    Path(path): Path<String>,
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Response, Response> {
    // Canonicalize to defeat `../` traversal, then verify containment in the root.
    let resolved = tokio::fs::canonicalize(state.media_root.join(&path))
        .await
        .map_err(|_| StatusCode::NOT_FOUND.into_response())?;

    let root = tokio::fs::canonicalize(&state.media_root)
        .await
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())?;

    if !resolved.starts_with(&root) {
        return Err(StatusCode::FORBIDDEN.into_response());
    }

    let mut file = File::open(&resolved)
        .await
        .map_err(|_| StatusCode::NOT_FOUND.into_response())?;

    let len = file
        .metadata()
        .await
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())?
        .len();

    let content_type = mime_guess::from_path(&resolved)
        .first_or_octet_stream()
        .to_string();

    let (status, content_range, length) = match parse_range(&headers, len) {
        Some((start, end)) => {
            file.seek(SeekFrom::Start(start))
                .await
                .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())?;
            (
                StatusCode::PARTIAL_CONTENT,
                Some(format!("bytes {start}-{end}/{len}")),
                end - start + 1,
            )
        }
        None => (StatusCode::OK, None, len),
    };

    let body = Body::from_stream(ReaderStream::new(file.take(length)));

    let mut resp = Response::new(body);
    *resp.status_mut() = status;
    let h = resp.headers_mut();
    h.insert(header::ACCEPT_RANGES, HeaderValue::from_static("bytes"));
    h.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_str(&content_type)
            .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())?,
    );
    h.insert(header::CONTENT_LENGTH, HeaderValue::from(length));
    if let Some(cr) = content_range {
        h.insert(
            header::CONTENT_RANGE,
            HeaderValue::from_str(&cr)
                .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())?,
        );
    }

    Ok(resp)
}

/// Parses a single-range `Range: bytes=...` header. Returns an inclusive
/// `(start, end)` pair, or `None` to request the full representation.
///
/// Supported forms:
///   - `bytes=start-end`
///   - `bytes=start-`   (open-ended)
///   - `bytes=-suffix`  (final N bytes)
/// Multi-range requests and unsatisfiable ranges return `None` (full body).
fn parse_range(headers: &HeaderMap, len: u64) -> Option<(u64, u64)> {
    if len == 0 {
        return None;
    }

    let value = headers.get(header::RANGE)?.to_str().ok()?;
    let spec = value.strip_prefix("bytes=")?;
    if spec.contains(',') {
        return None;
    }

    let (start, end) = spec.split_once('-')?;

    if start.is_empty() {
        let suffix: u64 = end.parse().ok()?;
        if suffix == 0 {
            return None;
        }
        return if suffix >= len {
            Some((0, len - 1))
        } else {
            Some((len - suffix, len - 1))
        };
    }

    let start: u64 = start.parse().ok()?;
    if start >= len {
        return None;
    }

    let end: u64 = if end.is_empty() {
        len - 1
    } else {
        end.parse::<u64>().ok()?.min(len - 1)
    };

    if start > end {
        return None;
    }

    Some((start, end))
}
