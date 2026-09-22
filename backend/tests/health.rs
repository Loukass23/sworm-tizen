mod common;

use axum::http::StatusCode;
use common::{get, harness};

#[tokio::test]
async fn health_returns_ok() {
    let h = harness().await;
    let (status, body) = get(&h.router, "/health").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body.as_ref(), b"ok");
}
