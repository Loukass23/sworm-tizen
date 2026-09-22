use axum::body::Body;
use axum::extract::{Path, State};
use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use tokio::io::{AsyncReadExt, AsyncSeekExt, SeekFrom};
use tokio_util::io::ReaderStream;

use crate::AppState;

/// Direct-play streaming endpoint (RFC 9110 byte ranges).
///
/// No transcoding, no buffering: the file handle is wrapped in a
/// `ReaderStream` and piped straight into the Axum response body. CPU stays
/// near zero regardless of bitrate.
pub async fn stream(
    State(state): State<AppState>,
    Path(path): Path<String>,
    headers: HeaderMap,
) -> Result<Response, Response> {
    let resolved = tokio::fs::canonicalize(state.config.media_root.join(&path))
        .await
        .map_err(|_| StatusCode::NOT_FOUND.into_response())?;

    let root = tokio::fs::canonicalize(&state.config.media_root)
        .await
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())?;

    if !resolved.starts_with(&root) {
        return Err(StatusCode::FORBIDDEN.into_response());
    }

    let mut file = tokio::fs::File::open(&resolved)
        .await
        .map_err(|_| StatusCode::NOT_FOUND.into_response())?;

    let len = file
        .metadata()
        .await
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())?
        .len();

    let content_type = mime_guess::from_path(&resolved).first_or_octet_stream().to_string();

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
    let headers = resp.headers_mut();
    headers.insert(header::ACCEPT_RANGES, HeaderValue::from_static("bytes"));
    headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_str(&content_type)
            .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())?,
    );
    headers.insert(header::CONTENT_LENGTH, HeaderValue::from(length));
    if let Some(cr) = content_range {
        headers.insert(
            header::CONTENT_RANGE,
            HeaderValue::from_str(&cr)
                .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())?,
        );
    }

    Ok(resp)
}

/// Parses a single-range `Range: bytes=...` header into an inclusive
/// `(start, end)` pair, or `None` for the full representation.
///
/// Supported forms: `bytes=start-end`, `bytes=start-`, `bytes=-suffix`.
/// Multi-range and unsatisfiable ranges fall back to `None` (full body).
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
