mod common;

use axum::http::{header, StatusCode};
use common::{get, get_with_range, harness};

#[tokio::test]
async fn stream_serves_full_file() {
    let h = harness().await;
    let movies = h.media.path().join("Movies");
    std::fs::create_dir_all(&movies).unwrap();
    std::fs::write(movies.join("sample.mp4"), b"hello world").unwrap();

    let (status, body) = get(&h.router, "/media/Movies/sample.mp4").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body.as_ref(), b"hello world");
}

#[tokio::test]
async fn stream_honours_byte_ranges() {
    let h = harness().await;
    let movies = h.media.path().join("Movies");
    std::fs::create_dir_all(&movies).unwrap();
    std::fs::write(movies.join("sample.mp4"), b"hello world").unwrap();

    let (status, body, headers) =
        get_with_range(&h.router, "/media/Movies/sample.mp4", "bytes=0-4").await;
    assert_eq!(status, StatusCode::PARTIAL_CONTENT);
    assert_eq!(body.as_ref(), b"hello");
    assert_eq!(
        headers.get(header::CONTENT_RANGE).unwrap(),
        "bytes 0-4/11"
    );

    let (status, body, _) =
        get_with_range(&h.router, "/media/Movies/sample.mp4", "bytes=-5").await;
    assert_eq!(status, StatusCode::PARTIAL_CONTENT);
    assert_eq!(body.as_ref(), b"world");
}

#[tokio::test]
async fn stream_blocks_path_traversal() {
    let h = harness().await;

    // A secret file OUTSIDE the media root (in the temp parent directory).
    let secret_name = format!("swormharbor_secret_{}.txt", std::process::id());
    let secret_path = h.media.path().parent().unwrap().join(&secret_name);
    std::fs::write(&secret_path, b"top secret").unwrap();

    let uri = format!("/media/..%2F{secret_name}");
    let (status, _body) = get(&h.router, &uri).await;
    assert_eq!(status, StatusCode::FORBIDDEN);
}
